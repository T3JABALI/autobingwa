package com.autobingwa.app;

import android.accessibilityservice.AccessibilityService;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.AtomicFile;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

// The native engine: SMS in, USSD out, with no web view. Port of engine.js process() and ingest().
//
// What changed in this version (the "everything went to Pending" fix):
//  1. A USSD attempt can no longer hang the queue. Every attempt runs on its own thread with a hard time limit.
//     If it does not finish, the USSD dialog is closed, the payment is marked "check the customer", and the queue moves on.
//  2. A payment has a total time budget, so 10 retries can no longer block the queue for half an hour.
//  3. The transaction list lives in memory and is saved to its own file in the background. Before, every
//     update parsed and rewrote the whole list (up to 4000 rows) on the calling thread, while holding the lock.
//  4. A "Processing" row left behind by a dead worker is cleaned up on every pump, not only after a restart.
//  5. A small diagnostics log (and Android's own record of why the app last died) is kept for support.
final class EngineCore {
    private static final String TAG = "AutoBingwa";
    private static final String FILE = "autobingwa_native";
    private static final Object LOCK = new Object();
    private static final Object WAIT = new Object();
    private static final Object DIAG = new Object();
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private static final ScheduledExecutorService WRITER = Executors.newSingleThreadScheduledExecutor();
    private static final AtomicBoolean pumping = new AtomicBoolean(false);
    private static volatile boolean recovered = false;
    private static final java.util.ArrayList<Waiter> waiters = new java.util.ArrayList<>();

    // The transaction list, kept in memory. Every access below holds LOCK.
    private static JSONArray txCache = null;
    private static boolean flushQueued = false;
    private static final long FLUSH_DELAY_MS = 300;

    // One USSD attempt may run its own timeout plus this much longer before it is cut off.
    private static final long ATTEMPT_GRACE_MS = 30_000;
    // One payment (all its retries) may use this long. No retry starts if it could not finish inside it.
    private static final long TX_BUDGET_MS = 90_000;
    // The longest one USSD attempt may take. Settings can override it with "ussdTimeoutSec".
    private static final long DEFAULT_USSD_TIMEOUT_SEC = 60;
    private static volatile Thread lastUssdThread = null;
    private static volatile boolean held = false; // a token payment is using the phone's USSD and airtime
private static final long RENEW_GRACE_MS = 6L * 3600000;
private static final int PENDING_MAX_TRIES = 2;
static void setHeld(Context c, boolean on) { held = on; if (!on) pump(c); }
    // How many payments in a row ended with no reply from the phone (cut-off or timed out)
    private static int stallStreak = 0;
    // After this many in a row, the queue waits STALL_PAUSE_MS before dialing the next payment
    private static final int STALL_LIMIT = 2;
private static final long STALL_PAUSE_MS = 2_000;
    private static final Pattern SUCCESS_SCREEN = Pattern.compile(
        "successfully\\s+(purchased|bought|subscribed|activated|recommended)|recommendation\\s+for\\s+\\S+\\s+submitted\\s+successfully",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern FAIL_SCREEN = Pattern.compile(
        "not\\s+successful|unsuccessful|not\\s+been\\s+successful|failed", Pattern.CASE_INSENSITIVE);
    private static final Pattern EXPRESS_REFUSED = Pattern.compile("code -[12]\\)");
    private static final Pattern CONN_SCREEN = Pattern.compile(
        "connection\\s+problem|invalid\\s+mmi|mmi\\s+code", Pattern.CASE_INSENSITIVE);
    private EngineCore() {}

    // ---------- AutoBot: inactive customer line ----------
    private static final Pattern LINE_INACTIVE = Pattern.compile(
        "\\bline\\b.{0,60}?\\binactive\\b|\\binactive\\b.{0,30}?\\bline\\b", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
     private static final Pattern TOPUP_REFUSED = Pattern.compile(
        "insufficient|not\\s+enough|failed|unable|not\\s+successful|sorry|incorrect", Pattern.CASE_INSENSITIVE);
    private static boolean lineInactive(String text) {
        return text != null && LINE_INACTIVE.matcher(text).find();
    }

    // Puts the payment back in the queue to get airtime first. False means: stop here.
    private static boolean queueTopUp(Context c, String id, JSONArray rs) {
        JSONObject now = row(c, id);
        if (now != null && now.optBoolean("toppedUp", false)) {
            rs.put(resp("-", "AutoBot: the line is still inactive after the top-up. Stopped."));
            return false;
        }
        JSONObject cfg = EngineStore.snapshot(c).optJSONObject("config");
        if (cfg == null || !cfg.optBoolean("botTopUp", false)) {
            diag(c, "AutoBot: line inactive, top-up " + (cfg != null && cfg.has("botTopUp") ? "is off" : "setting not received"));
            return false;
        }
        if (wasReleased(c, id)) return false;
        rs.put(resp("-", "AutoBot: the line is inactive. Sending KES 5 airtime, then retrying."));
        clearDialed(c, id);
        update(c, id, obj("status", "Pending", "needsTopUp", true,
            "completedAt", JSONObject.NULL, "responses", copyOf(rs)));
        pump(c);
        return true;
    }

    // ---------- small helpers ----------
    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    private static JSONObject obj(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(String.valueOf(kv[i]), kv[i + 1]);
        } catch (Exception e) {
            Log.e(TAG, "obj", e);
        }
        return o;
    }

    private static JSONObject resp(String input, String text) {
        return obj("input", input, "text", text);
    }

    private static boolean sameId(Object a, Object b) {
        return String.valueOf(a).equals(String.valueOf(b));
    }

    private static String money(double amount) {
        return amount == Math.floor(amount) ? String.valueOf((long) amount) : String.valueOf(amount);
    }

    private static long positive(long v, long fallback) {
        return v > 0 ? v : fallback;
    }

    private static JSONArray copyOf(JSONArray a) {
        try {
            return new JSONArray(a == null ? "[]" : a.toString());
        } catch (Exception e) {
            return new JSONArray();
        }
    }
    // ---------- payments already dialed (saved at once, survives a restart) ----------
    private static boolean wasDialed(Context c, String id) {
        return sp(c).getString("dialed", "|").contains("|" + id + "|");
    }

    private static void markDialed(Context c, String id) {
        synchronized (DIAG) {
            String s = sp(c).getString("dialed", "|");
            if (s.contains("|" + id + "|")) return;
            s = s + id + "|";
            if (s.length() > 40000) s = s.substring(s.indexOf('|', s.length() - 30000));
            sp(c).edit().putString("dialed", s).commit();
        }
    }

    private static void clearDialed(Context c, String id) {
        synchronized (DIAG) {
            String s = sp(c).getString("dialed", "|").replace("|" + id + "|", "|");
            sp(c).edit().putString("dialed", s).commit();
        }
    }
        private static boolean wasReleased(Context c, String id) {
        return sp(c).getString("released", "|").contains("|" + id + "|");
    }

    private static void setReleased(Context c, String id, boolean on) {
        synchronized (DIAG) {
            String s = sp(c).getString("released", "|").replace("|" + id + "|", "|");
            if (on) s = s + id + "|";
            if (s.length() > 40000) s = s.substring(s.indexOf('|', s.length() - 30000));
            sp(c).edit().putString("released", s).commit();
        }
    }
    // ---------- diagnostics (kept on the phone, newest 60 lines) ----------
    // Short one-line version of a message for the diagnostics log
    private static String brief(String s) {
        if (s == null) return "";
        String t = s.replaceAll("\\s+", " ").trim();
        return t.length() > 120 ? t.substring(0, 120) + "..." : t;
    }

    private static void diag(Context c, String line) {
        Log.w(TAG, "diag " + line);
        synchronized (DIAG) {
            try {
                JSONArray old = new JSONArray(sp(c).getString("diag", "[]"));
                JSONArray out = new JSONArray();
                for (int i = Math.max(0, old.length() - 59); i < old.length(); i++) out.put(old.get(i));
                String stamp = new java.text.SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date());
                out.put(stamp + " " + line);
                sp(c).edit().putString("diag", out.toString()).apply();
            } catch (Exception ignored) { }
        }
    }

    private static String reasonName(int r) {
        switch (r) {
            case ApplicationExitInfo.REASON_ANR: return "ANR";
            case ApplicationExitInfo.REASON_CRASH: return "CRASH";
            case ApplicationExitInfo.REASON_CRASH_NATIVE: return "NATIVE CRASH";
            case ApplicationExitInfo.REASON_LOW_MEMORY: return "LOW MEMORY";
            case ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE: return "EXCESSIVE RESOURCE USAGE";
            case ApplicationExitInfo.REASON_USER_REQUESTED: return "USER REQUESTED";
            case ApplicationExitInfo.REASON_USER_STOPPED: return "USER STOPPED";
            case ApplicationExitInfo.REASON_PERMISSION_CHANGE: return "PERMISSION CHANGE";
            case ApplicationExitInfo.REASON_SIGNALED: return "SIGNALED";
            case ApplicationExitInfo.REASON_EXIT_SELF: return "EXIT SELF";
            case ApplicationExitInfo.REASON_DEPENDENCY_DIED: return "DEPENDENCY DIED";
            case ApplicationExitInfo.REASON_INITIALIZATION_FAILURE: return "INIT FAILURE";
            case ApplicationExitInfo.REASON_OTHER: return "OTHER";
            default: return "reason " + r;
        }
    }

    // Android keeps a short record of why this app's process last ended (Android 11+). An ANR shows up here with its cause.
    private static void logExitReasons(Context c) {
        if (Build.VERSION.SDK_INT < 30) return;
        try {
            ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return;
            List<ApplicationExitInfo> list = am.getHistoricalProcessExitReasons(c.getPackageName(), 0, 6);
            long seen = sp(c).getLong("exitSeen", 0);
            long newest = seen;
            for (int i = list.size() - 1; i >= 0; i--) { // oldest first
                ApplicationExitInfo e = list.get(i);
                if (e.getTimestamp() <= seen) continue;
                newest = Math.max(newest, e.getTimestamp());
                String when = new java.text.SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date(e.getTimestamp()));
                diag(c, "LAST EXIT " + when + " " + reasonName(e.getReason()) + " | " + e.getDescription());
            }
            if (newest > seen) sp(c).edit().putLong("exitSeen", newest).apply();
        } catch (Throwable t) {
            Log.e(TAG, "exit reasons", t);
        }
    }

    // ---------- switches (kept on the phone, so they survive the app being closed) ----------
    static boolean owns(Context c) { return sp(c).getBoolean("owner", false); }
    static boolean running(Context c) { return sp(c).getBoolean("running", false); }

    static void setOwner(Context c, boolean on) {
        boolean was = owns(c);
        SharedPreferences.Editor ed = sp(c).edit().putBoolean("owner", on);
        if (on && !was) ed.putLong("ownerSince", System.currentTimeMillis());
        ed.commit();
        if (on) pump(c);
    }

    static long ownerSince(Context c) { return sp(c).getLong("ownerSince", 0); }

    // True while a native transaction is waiting or being dialed
    static boolean busy(Context c) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                String s = o.optString("status");
                if ("Pending".equals(s) || "Processing".equals(s)) return true;
            }
            return false;
        }
    }
static void setRunning(Context c, boolean on) {
    sp(c).edit().putBoolean("running", on).commit();
    if (on) {
        try {
            androidx.core.content.ContextCompat.startForegroundService(c,
                new android.content.Intent(c, KeepAliveService.class));
        } catch (Exception e) { Log.w(TAG, "could not start the service: " + e.getMessage()); }
        pump(c);
    }
}

    // ---------- transactions (same field names as the app's transactions:list) ----------
    // The list is kept in memory and saved to its own file by a background thread.
    // All of load, save, flush and the code that touches txCache must hold LOCK.
    private static File txFile(Context c) {
        return new File(c.getFilesDir(), "autobingwa_tx.json");
    }

    private static JSONArray readFromDisk(Context c) {
        JSONArray fromDb = TxDb.get(c).loadAll();
        if (fromDb != null) return fromDb; // normal start: the database has the rows
        // First start after this update: read the old file once. The first save moves it into the database.
        try {
            AtomicFile af = new AtomicFile(txFile(c));
            if (af.getBaseFile().exists()) {
                return new JSONArray(new String(af.readFully(), StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            Log.e(TAG, "tx file read", e);
        }
        // First start after this update: the rows used to live in the preferences file.
        try {
            String old = sp(c).getString("tx", null);
            if (old != null) return new JSONArray(old);
        } catch (Exception ignored) { }
        return new JSONArray();
    }

    private static JSONArray load(Context c) {
        if (txCache == null) txCache = readFromDisk(c.getApplicationContext());
        return txCache;
    }

    private static void save(Context c, JSONArray a) {
        txCache = a;
        if (flushQueued) return;
        flushQueued = true;
        final Context app = c.getApplicationContext();
        WRITER.schedule(new Runnable() {
            @Override public void run() { flush(app); }
        }, FLUSH_DELAY_MS, TimeUnit.MILLISECONDS);
    }

    // Runs on the writer thread. The list is turned into text under the lock; the slow disk write happens outside it.
    private static boolean legacyCleaned = false;

    // Runs on the writer thread. Under the lock it only works out WHICH rows changed (a few at a time);
    // the disk write happens outside the lock, so payments, SMS and the app never wait on it.
    private static void flush(Context c) {
        TxDb.Batch batch;
        synchronized (LOCK) {
            flushQueued = false;
            if (txCache == null) return;
            batch = TxDb.get(c).diff(txCache);
        }
        if (batch.isEmpty()) return;
        if (TxDb.get(c).apply(batch) && !legacyCleaned) {
            legacyCleaned = true;
            try {
                new AtomicFile(txFile(c)).delete(); // the old whole-list file, now in the database
                if (sp(c).contains("tx")) sp(c).edit().remove("tx").apply();
            } catch (Exception ignored) { }
        }
    }

    private static boolean hasCode(Context c, String code) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && code.equals(o.optString("mpesaId", ""))) return true;
            }
            return false;
        }
    }

    private static boolean terminal(String s) {
        return "Completed".equals(s) || "Failed".equals(s) || "Skipped".equals(s) || "Unmatched".equals(s);
    }
    private static final int KEEP_SAVED = 300;    // finished rows the app has saved: newest 300 kept
    private static final int KEEP_UNSAVED = 4000; // finished rows the app has NOT saved yet: never dropped before this

    // True when the app has saved this row exactly as it is now
    private static boolean saved(JSONObject o) {
        return o.optLong("appRev", -1) >= o.optLong("rev", 1);
    }

    // Open transactions are never dropped. Finished ones the app already saved go first, oldest first.
    private static JSONArray trimRows(JSONArray a) {
        int savedN = 0, unsavedN = 0;
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o == null || !terminal(o.optString("status"))) continue;
            if (saved(o)) savedN++; else unsavedN++;
        }
        int dropSaved = Math.max(0, savedN - KEEP_SAVED);
        int dropUnsaved = Math.max(0, unsavedN - KEEP_UNSAVED);
        if (dropSaved == 0 && dropUnsaved == 0) return a;
        JSONArray t = new JSONArray();
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && terminal(o.optString("status"))) {
                if (saved(o)) {
                    if (dropSaved > 0) { dropSaved--; continue; }
                } else if (dropUnsaved > 0) {
                    dropUnsaved--;
                    continue;
                }
            }
            t.put(a.opt(i));
        }
        return t;
    }

    private static void add(Context c, JSONObject tx) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            try { tx.put("rev", 1); } catch (Exception ignored) { }
            a.put(tx);
            ReplyNative.onTx(c, tx);
            a = trimRows(a);
                       save(c, a);
            AutoBingwaPlugin.pokeState();
        }
    }

    private static JSONObject update(Context c, String id, JSONObject patch) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !id.equals(o.optString("id"))) continue;
                try {
                    Iterator<String> it = patch.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        o.put(k, patch.get(k));
                    }
                    o.put("rev", o.optLong("rev", 1) + 1);
                } catch (Exception e) {
                    Log.e(TAG, "update", e);
                }
                CloudSync.onTx(c, o);
                SitelinkNative.onTx(c, o);
                ReplyNative.onTx(c, o);
                              save(c, a);
                if (patch.has("status")) AutoBingwaPlugin.pokeState();
                return o;
            }
            return null;
        }
    }

    // What the app reads: the switches, the token charge counter and the transactions the app still needs.
    // Finished rows the app has already saved are NOT sent again. At most 300 finished rows go in one call,
    // oldest first; the app asks again every 3 seconds, so a big backlog arrives in pieces.
    private static final int MAX_SYNC = 300;
    private static final int MAX_OPEN = 100;
    static JSONObject state(Context c) {
        synchronized (LOCK) {
            JSONArray log = new JSONArray();
            if (!UssdFlow.busy) {
                try { log = new JSONArray(sp(c).getString("diag", "[]")); } catch (Exception ignored) { }
            }
            JSONArray a = load(c);
            JSONArray out = new JSONArray();
            int finished = 0;
            int opened = 0;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                boolean open = !terminal(o.optString("status"));
                if (saved(o)) continue; // the app already has this exact revision
                if (open) {
                    if (opened >= MAX_OPEN) continue;
                    opened++;
                } else {
                    if (finished >= (UssdFlow.busy ? 5 : MAX_SYNC)) continue;
                    finished++;
                }
                try { out.put(new JSONObject(o.toString())); } catch (Exception ignored) { }
            }
            return obj("owner", owns(c), "running", running(c),
                "chargesTotal", sp(c).getLong("chargesTotal", 0), "transactions", out, "diag", log);
        }
    }

    // null when the native engine may be switched on, otherwise the reason it may not
    static String cannotOwn(Context c) {
        JSONObject snap = EngineStore.snapshot(c);
        if (snap.optJSONArray("offers") == null || snap.optJSONObject("wallet") == null) {
            return "The service has no copy of the app's data yet. Open Settings and check that it matches.";
        }
        return null;
    }

    // True the first time an SMS id is seen. Native keeps its own list and never touches the app's SMS queue.
    // (The payment code check in ingest() is the real guard against a double sale, so this save need not wait for the disk.)
    private static boolean markHandled(Context c, String id) {
        synchronized (LOCK) {
            try {
                JSONArray h = new JSONArray(sp(c).getString("handled", "[]"));
                for (int i = 0; i < h.length(); i++) if (id.equals(h.getString(i))) return false;
                h.put(id);
                if (h.length() > 500) {
                    JSONArray t = new JSONArray();
                    for (int i = h.length() - 500; i < h.length(); i++) t.put(h.get(i));
                    h = t;
                }
                sp(c).edit().putString("handled", h.toString()).apply();
                return true;
            } catch (Exception e) {
                diag(c, "handled list unreadable, resetting it: " + e);
                sp(c).edit().remove("handled").apply();
                return true; // never drop a payment over this list: the code check in ingest() blocks a double sale
            }
        }
    }

    // ---------- tokens ----------
    // The app's wallet copy minus the charges native made that the app has not applied yet
    private static long effectiveUnits(Context c) {
        JSONObject w = EngineStore.snapshot(c).optJSONObject("wallet");
        long units = w == null ? 0 : w.optLong("units", 0);
        long total = sp(c).getLong("chargesTotal", 0);
        // no counter in the wallet means nothing is owed yet
        long applied = w == null ? 0 : w.optLong("chargesApplied", total);
        return units - Math.max(0, total - applied);
    }
    static boolean hasToken(Context c) {
        JSONObject w = EngineStore.snapshot(c).optJSONObject("wallet");
        long until = w == null ? 0 : w.optLong("unlimitedUntil", 0);
        return until > System.currentTimeMillis() || effectiveUnits(c) > 0;
    }

    // One token per dialed transaction, whatever the outcome (unlimited plans are not charged)
    private static void charge(Context c) {
        synchronized (LOCK) {
            JSONObject w = EngineStore.snapshot(c).optJSONObject("wallet");
            long until = w == null ? 0 : w.optLong("unlimitedUntil", 0);
            if (until > System.currentTimeMillis()) return;
            if (effectiveUnits(c) > 0) {
                sp(c).edit().putLong("chargesTotal", sp(c).getLong("chargesTotal", 0) + 1).apply();
            }
        }
    }

    // ---------- incoming SMS ----------
    // Called for every message SmsStore saves. Does nothing unless the native engine is switched on.
    static void onSms(Context c, String id, String sender, String body, long time) {
        if (!owns(c)) return;
        try {
            if (id == null || !markHandled(c, id)) return; // the same SMS twice
            String text = body == null ? "" : body;
                       if (text.toLowerCase(Locale.ROOT).contains("inactive")) diag(c, "INACTIVE SMS from " + sender + ": " + text);
            boolean isPayment = Pattern.compile("^[A-Z0-9]{10}\\s+Confirmed", Pattern.CASE_INSENSITIVE)
                .matcher(text.trim()).find();
            EngineRules.Conf conf = isPayment ? null : EngineRules.classifyConfirmation(text);
            if (!isPayment && lineInactive(text)) conf = new EngineRules.Conf("failed", null, null);
            if (conf != null) {
                boolean used = confirm(c, conf, text);
                Log.d(TAG, "native confirmation " + conf.status + (used ? " used" : " no transaction waiting"));
                return;
            }
            // Same rule as the app: only a sender that looks like M-PESA can start a purchase
            String letters = (sender == null ? "" : sender).toLowerCase().replaceAll("[^a-z]", "");
            if (!letters.contains("mpesa") && !AuthorizedSenders.has(c, sender)) return; // numbers on the Authorized senders list also count
            if (time < ownerSince(c)) return; // older payments stay with the app's engine
            ingest(c, text, time);
        } catch (Exception e) {
            Log.e(TAG, "native onSms", e);
        }
    }

    // Used by SitelinkNative for a payment that turned out not to be a Sitelink order
    static void ingestChecked(Context c, String body, long smsTime) { ingest(c, body, smsTime, true); }

    private static void ingest(Context c, String body, long smsTime) { ingest(c, body, smsTime, false); }

    private static void ingest(final Context c, final String body, final long smsTime, boolean sitelinkChecked) {
        EngineRules.Mpesa p = EngineRules.parseMpesa(body);
        if (!p.ok || p.code.isEmpty()) {
            // A payment that was received but could not be read: show it, so it is never lost silently
            if (!p.code.isEmpty() && body != null && body.toLowerCase(Locale.ROOT).contains("received")) {
                diag(c, "payment SMS could not be read (no amount found): " + brief(body));
                if (!hasCode(c, p.code)) {
                    long t = System.currentTimeMillis();
                    add(c, obj(
                        "id", p.code + "-" + t, "mpesaId", p.code, "name", "", "phone", "",
                        "account", "", "messageType", "till", "blacklisted", false, "amount", 0,
                        "rawMessage", p.raw, "status", "Unmatched",
                        "offerId", JSONObject.NULL, "fallbackOf", JSONObject.NULL,
                        "offerName", "Could not read this message", "ussd", "", "verified", false,
                        "cost", 0, "attempts", 0, "responses", new JSONArray(), "createdAt", t,
                        "smsAt", smsTime > 0 ? smsTime : t, "engine", "native"));
                }
            }
            return;
        }
                // The same payment code is already on this phone: never create a second transaction
        if (hasCode(c, p.code)) {
            diag(c, "duplicate payment code ignored: " + p.code);
            return;
        }

        JSONObject snap = EngineStore.snapshot(c);
        JSONArray offers = snap.optJSONArray("offers");
        JSONObject cfg = snap.optJSONObject("config");
        if (cfg == null) cfg = new JSONObject();
        long now = System.currentTimeMillis();
        String unmaskNote = "";
        if (p.masked && p.phone.isEmpty() && cfg.optBoolean("unmaskPhones", false)) {
            PhoneUnmasker.Result u = PhoneUnmasker.resolve(c, p.maskedPhone, p.name, cfg.optString("saveSuffix", ""));
            if (!u.phone.isEmpty()) {
                p.phone = u.phone;
                unmaskNote = "Number unmasked from saved contact " + u.name + ": " + p.maskedPhone + " -> " + u.phone;
                diag(c, "unmasked " + p.maskedPhone);
            } else {
                unmaskNote = "Hidden number " + p.maskedPhone + " was not unmasked: " + u.reason;
                diag(c, "unmask failed for " + p.maskedPhone + ": " + u.reason);
            }
        }
        boolean typeOn;
        if ("mpesa".equals(p.type)) typeOn = cfg.optBoolean("processMpesa", true);
        else if ("paybill".equals(p.type)) typeOn = cfg.optBoolean("processPaybill", true);
        else typeOn = cfg.optBoolean("processTill", true);

        boolean blacklisted = false;
        if (!p.phone.isEmpty()) {
            String key = p.phone.replaceAll("\\D", "");
            key = key.length() > 9 ? key.substring(key.length() - 9) : key;
            JSONArray bl = snap.optJSONArray("blacklist");
            for (int i = 0; bl != null && key.length() == 9 && i < bl.length(); i++) {
                if (key.equals(bl.optString(i))) blacklisted = true;
            }
        }

        String skip = "";
        if (!typeOn) skip = "This message type is switched off in Settings";
        else if (blacklisted) skip = "Customer is blacklisted";

        EngineRules.Pick hit = (skip.isEmpty() && !p.phone.isEmpty()) ? EngineRules.pickOffer(offers, p.amount, now) : null;
        JSONObject offer = hit == null ? null : hit.offer;
        String status = !skip.isEmpty() ? "Skipped" : offer == null ? "Unmatched" : running(c) ? "Pending" : "Paused";

        String offerName;
        if (!skip.isEmpty()) offerName = skip;
        else if (offer != null) offerName = offer.optString("name", "");
        else offerName = p.phone.isEmpty()
            ? (p.masked ? "Hidden number, not found in contacts" : "No customer number in message")
            : "No matching offer";

        boolean verified = offer != null && (offer.optBoolean("smart", false)
            || (offer.has("signature") && !offer.isNull("signature") && !Boolean.FALSE.equals(offer.opt("signature")))
            || offer.optBoolean("sigEnabled", false));

        JSONObject tx = obj(
            "id", p.code + "-" + now, "mpesaId", p.code, "name", p.name, "phone", p.phone,
            "account", p.account, "messageType", p.type, "blacklisted", blacklisted, "amount", p.amount,
            "rawMessage", p.raw, "status", status,
            "offerId", offer == null ? JSONObject.NULL : offer.opt("id"),
            "fallbackOf", (hit != null && hit.primary != null) ? hit.primary.opt("id") : JSONObject.NULL,
            "offerName", offerName,
            "ussd", offer == null ? "" : EngineRules.fillPhone(offer.optString("ussd", ""), p.phone),
            "verified", verified,
            "cost", offer == null ? 0 : offer.optDouble("safPrice", 0),
            "attempts", 0, "responses", unmaskNote.isEmpty() ? new JSONArray() : new JSONArray().put(resp("-", unmaskNote)),
            "createdAt", now, "maskedPhone", p.maskedPhone,
            "smsAt", smsTime > 0 ? smsTime : now,
            "engine", "native");
        add(c, tx);
                diag(c, "queued " + p.code + ", " + (smsTime > 0 ? (System.currentTimeMillis() - smsTime) / 1000 : -1) + "s after the SMS time");
        saveCustomerContact(c, cfg, p, blacklisted);
        Log.d(TAG, "native ingest " + p.code + " " + status);
        pump(c);
    }
        // A Sitelink order whose payment was just confirmed: dial it like any other transaction.
    // Returns null when it was queued, otherwise the reason it could not be.
      static String ingestSitelink(Context c, JSONObject job, String code, String payerName, long smsTime) {
        String orderId = job.optString("id", "");
        if (orderId.isEmpty()) return "The order had no id.";
        String txId = "sl-" + orderId;
        JSONObject existing = null;
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && txId.equals(o.optString("id"))) {
                    existing = obj("status", o.optString("status"), "hasFallback", o.optBoolean("hasFallback", false));
                    break;
                }
            }
        }
        if (existing != null) {
            String was = existing.optString("status");
            if ("Completed".equals(was)) { SitelinkNative.report(c, orderId, true, ""); return null; }
            if (!"Failed".equals(was)) return null; // already waiting or being dialed
            if (existing.optBoolean("hasFallback")) return "A fallback plan was already started for this one.";
            if (!hasToken(c)) return "No active token. Buy a token, then tap Retry.";
            // The seller tapped Retry: dial the same row again and report the new result
            clearDialed(c, txId);
            update(c, txId, obj("slReported", false, "status", "Pending"));
            retry(c, txId);
            return null;
        }
        if (!hasToken(c)) return "No active token. Buy a token, then tap Retry.";
        JSONObject snap = EngineStore.snapshot(c);
        JSONObject offer = findOffer(snap.optJSONArray("offers"), job.opt("offerId"));
        if (offer == null) return "That offer is no longer on this phone.";
        EngineRules.Phone n = EngineRules.normalizePhone(job.optString("phone"));
        String phone = n != null ? n.phone : job.optString("phone").trim();
        if (phone.isEmpty()) return "The order had no customer number.";
        long now = System.currentTimeMillis();
        boolean verified = offer.optBoolean("smart", false)
            || (offer.has("signature") && !offer.isNull("signature") && !Boolean.FALSE.equals(offer.opt("signature")))
            || offer.optBoolean("sigEnabled", false);
        JSONObject tx = obj(
            "id", txId, "mpesaId", code == null ? "" : code, "name", payerName == null ? "" : payerName.trim(), "phone", phone,
            "account", "", "messageType", "direct", "blacklisted", false, "amount", job.optDouble("price", 0),
            "rawMessage", "Sitelink order " + orderId, "status", running(c) ? "Pending" : "Paused",
            "offerId", offer.opt("id"), "fallbackOf", JSONObject.NULL, "fixedOffer", true,
            "offerName", offer.optString("name", ""),
            "ussd", EngineRules.fillPhone(offer.optString("ussd", ""), phone),
            "verified", verified, "cost", offer.optDouble("safPrice", 0),
            "attempts", 0,
            "responses", new JSONArray().put(resp("-", "Sitelink order, payment received" + (code == null || code.isEmpty() ? "" : " (" + code + ")") + ".")),
            "createdAt", now, "smsAt", smsTime > 0 ? smsTime : now,
            "engine", "native", "source", "sitelink", "label", "Sitelink", "sitelinkOrderId", orderId);
        add(c, tx);
        pump(c);
        return null;
    }
    private static String titleCase(String s) {
        StringBuilder sb = new StringBuilder();
        boolean up = true;
        for (char ch : s.toLowerCase(Locale.ROOT).toCharArray()) {
            sb.append(up ? Character.toUpperCase(ch) : ch);
            up = ch == ' ' || ch == '\'' || ch == '-';
        }
        return sb.toString();
    }

    // Saves the customer to the phone's contacts. It runs on its own thread, so it can never slow the payment queue.
    private static void saveCustomerContact(Context ctx, JSONObject cfg, EngineRules.Mpesa p, boolean blacklisted) {
        if (blacklisted || p.phone.isEmpty()) return;
        if (!cfg.has("autoSave")) {
            diag(ctx, "contacts: the service copy has no autoSave setting, so nothing was saved");
            return;
        }
        if (!cfg.optBoolean("autoSave", false)) return;
        String raw = (p.name == null ? "" : p.name).replaceAll("\\s+", " ").trim();
        if (raw.isEmpty()) raw = p.phone;
        String base = raw.matches(".*[a-z].*") ? raw : titleCase(raw);
        String suffix = cfg.optString("saveSuffix", "").trim();
        final String name = suffix.isEmpty() ? base : base + " " + suffix;
        final String phone = p.phone;
        final Context c = ctx.getApplicationContext();
        new Thread(new Runnable() {
            @Override public void run() {
                try { Thread.sleep(1000); } catch (InterruptedException ignored) { }
                UssdFlow.waitForDial(120_000);
                String r = ContactSaver.save(c, name, phone);
                if (!"exists".equals(r)) diag(c, "contacts: " + name + " -> " + r);
            }
        }, "ab-contact").start();
    }
    // ---------- waiting for Safaricom's SMS ----------
    private static final class Waiter {
        final String phone;
        volatile EngineRules.Conf got = null;
        volatile String text = "";
        volatile boolean strict = false;   // only an SMS naming this customer's number may be accepted
        volatile boolean numbered = false; // the accepted SMS named this customer's number
        Waiter(String phone) { this.phone = phone; }
    }

 private static Waiter arm(String phone) {
    synchronized (WAIT) {
        Waiter w = new Waiter(phone);
        waiters.add(w);
        return w;
    }
}

private static void disarm(Waiter w) {
    synchronized (WAIT) {
        waiters.remove(w);
    }
}

  private static boolean confirm(Context ctx, EngineRules.Conf cf, String text) {
    if (lineInactive(text) && lateInactive(ctx, text)) return true;
    if (text != null && SUCCESS_SCREEN.matcher(text).find() && !FAIL_SCREEN.matcher(text).find()) {
        cf = new EngineRules.Conf("success", cf.phone, null);
    }
    Waiter hit = null;
    boolean hitNumbered = false;
    synchronized (WAIT) {
        // With several payments waiting, only an SMS that names the customer's number may confirm one
        boolean several = waiters.size() > 1;
        for (Waiter w : waiters) {
            if (w.got != null && !lineInactive(text)) continue; // "inactive" overrides an earlier "successful"
            boolean mine = true;
            boolean numbered = false;
            if (cf.phone != null && !w.phone.isEmpty()) {
                EngineRules.Phone n = EngineRules.normalizePhone(cf.phone);
                if (n != null && !n.phone.equals(w.phone)) mine = false; // a reply about another customer
                else if (n != null) numbered = true;
            }
            // "Thank you for choosing Safaricom" has no phone field: check the numbers inside the text
            if (mine && cf.phone == null && text != null && !w.phone.isEmpty()) {
                java.util.List<EngineRules.Phone> named = EngineRules.phonesIn(text);
                boolean found = false;
                for (EngineRules.Phone p : named) if (p.phone.equals(w.phone)) found = true;
                if (!named.isEmpty() && !found) mine = false; // names a different customer
                else if (found) numbered = true;
            }
            if (mine && (w.strict || several) && !numbered) mine = false;
            if (mine) { hit = w; hitNumbered = numbered; break; } // oldest waiter first
        }
    }
    if (hit != null) {
        synchronized (hit) {
            hit.got = cf;
            hit.text = text;
            hit.numbered = hitNumbered;
            hit.notifyAll();
        }
        return true;
    }
    return completeLate(ctx, cf, text) || cancelPendingFallback(ctx, cf, text)
        || ("success".equals(cf.status) && onLateScreen(ctx, text, false));
}
    // "Inactive" SMS. It has no number, so act only if one payment was dialed in the last 2 minutes.
    private static final Pattern RECOMMENDED = Pattern.compile(
        "recommendation\\s+for\\s+\\S+\\s+submitted\\s+successfully", Pattern.CASE_INSENSITIVE);

    // The inactive SMS has no number. It follows the recommendation screen by a few seconds,
    // so it belongs to the newest payment that got that screen.
    private static boolean lateInactive(Context ctx, String text) {
        long cutoff = System.currentTimeMillis() - 20_000;
        String id = null;
        long newest = 0;
        synchronized (LOCK) {
            JSONArray a = load(ctx);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !"Completed".equals(o.optString("status"))) continue;
                long done = o.optLong("completedAt", 0);
                if (done < cutoff || done <= newest) continue;
                JSONArray r = o.optJSONArray("responses");
                for (int k = 0; r != null && k < r.length(); k++) {
                    JSONObject s = r.optJSONObject(k);
                    if (s != null && RECOMMENDED.matcher(s.optString("text", "")).find()) {
                        newest = done;
                        id = o.optString("id");
                        break;
                    }
                }
            }
        }
        if (id == null) return false; // still dialing: the waiting payment takes the SMS
        JSONObject hit = row(ctx, id);
        if (hit == null) return false;
        JSONArray rs = copyOf(hit.optJSONArray("responses"));
        rs.put(resp("SMS", text));
        diag(ctx, "inactive SMS belongs to " + hit.optString("phone"));
        if (!queueTopUp(ctx, id, rs)) {
            update(ctx, id, obj("status", "Failed", "outcome", "failed", "responses", rs));
        }
        return true;
    }
    // Safaricom sometimes reports the sale as a popup after the app has stopped waiting
    private static final Pattern LATE_SOLD = Pattern.compile(
        "(?:successfully\\s+(?:purchased|bought|recommended)\\b.{0,90}?\\b(?:for|to)|your\\s+gift\\s+of\\b.{0,90}?\\bto|recommendation\\s+for(?=\\s+\\+?\\d{9,12}\\s+submitted\\s+successfully))\\s+((?:\\+?254|0)?[17]\\d{8})",
        Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

    // tellWaiting = false for a window left over from earlier, so it cannot confirm the payment about to be dialed
    static boolean onLateScreen(Context ctx, String screen, boolean tellWaiting) {
        if (screen == null) return false;
        java.util.regex.Matcher m = LATE_SOLD.matcher(screen);
        if (!m.find()) return false;
        EngineRules.Phone n = EngineRules.normalizePhone(m.group(1));
        if (n == null) return false;

        if (tellWaiting) {
            Waiter hit = null;
            synchronized (WAIT) {
                for (Waiter w : waiters) {
                    if (w.got == null && n.phone.equals(w.phone)) { hit = w; break; }
                }
            }
            if (hit != null) {
                synchronized (hit) {
                    hit.got = new EngineRules.Conf("success", null, null);
                    hit.text = screen;
                    hit.numbered = true;
                    hit.notifyAll();
                }
                return true;
            }
        }

        long cutoff = System.currentTimeMillis() - 30 * 60_000;
        String id = null;
        JSONArray prev = new JSONArray();
        synchronized (LOCK) {
            JSONArray a = load(ctx);
            for (int i = a.length() - 1; i >= 0; i--) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !n.phone.equals(o.optString("phone"))) continue;
                boolean failed = "Failed".equals(o.optString("status")) && "pending".equals(o.optString("outcome"))
                    && o.optLong("completedAt", 0) > cutoff;
                boolean requeued = "Pending".equals(o.optString("status")) && o.optInt("pendingRetries", 0) > 0;
                if (failed || requeued) {
                    id = o.optString("id");
                    prev = copyOf(o.optJSONArray("responses"));
                    break;
                }
            }
        }
        if (id == null) return false;
        prev.put(resp("Popup", screen));
        update(ctx, id, obj("status", "Completed", "outcome", "ok",
            "completedAt", System.currentTimeMillis(), "responses", prev));
        diag(ctx, "late popup confirmed the sale for " + n.phone);
        return true;
    }
    // A success SMS that arrives after the timeout: the purchase did go through
    private static boolean completeLate(Context ctx, EngineRules.Conf cf, String text) {
        if (!"success".equals(cf.status) || cf.phone == null) return false;
        EngineRules.Phone n = EngineRules.normalizePhone(cf.phone);
        if (n == null) return false;
        long cutoff = System.currentTimeMillis() - 10 * 60_000;
        String id = null;
        JSONArray prev = new JSONArray();
        synchronized (LOCK) {
            JSONArray a = load(ctx);
            for (int i = a.length() - 1; i >= 0; i--) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && "Failed".equals(o.optString("status")) && "pending".equals(o.optString("outcome"))
                        && n.phone.equals(o.optString("phone")) && o.optLong("completedAt", 0) > cutoff) {
                    id = o.optString("id");
                    prev = copyOf(o.optJSONArray("responses"));
                    break;
                }
            }
        }
        if (id == null) return false;
        prev.put(resp("SMS", text == null ? "" : text));
        update(ctx, id, obj("status", "Completed", "outcome", "ok", "responses", prev));
        return true;
    }
    // A late success SMS cancels a backup that is still waiting out its delay
    private static boolean cancelPendingFallback(Context ctx, EngineRules.Conf cf, String text) {
        if (!"success".equals(cf.status) || cf.phone == null) return false;
        EngineRules.Phone n = EngineRules.normalizePhone(cf.phone);
        if (n == null) return false;
        String fbId = null, fromId = "", trigger = "";
        JSONArray prev = new JSONArray();
        synchronized (LOCK) {
            JSONArray a = load(ctx);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && o.optBoolean("fallbackPending", false) && "Scheduled".equals(o.optString("status"))
                        && n.phone.equals(o.optString("phone"))) {
                    fbId = o.optString("id");
                    fromId = o.optString("fallbackFromId", "");
                    trigger = o.optString("fallbackTrigger", "");
                    prev = copyOf(o.optJSONArray("responses")); // a copy: the live list changes under the lock
                    break;
                }
            }
        }
        if (fbId == null) return false;
        JSONArray rs = new JSONArray();
        for (int i = 0; i < prev.length(); i++) rs.put(prev.opt(i));
        if (text != null && !text.isEmpty()) rs.put(resp("SMS", text));
        rs.put(resp("-", "Fallback cancelled: the original purchase was confirmed."));
        update(ctx, fbId, obj("status", "Skipped", "fallbackPending", false, "scheduledFor", JSONObject.NULL, "responses", rs));
        if ("failed".equals(trigger) && !fromId.isEmpty()) update(ctx, fromId, obj("status", "Completed"));
        pump(ctx);
        return true;
    }

    private static EngineRules.Conf awaitConfirm(Waiter w, long ms) {
        long end = System.currentTimeMillis() + ms;
        synchronized (w) {
            try {
                while (w.got == null) {
                    long left = end - System.currentTimeMillis();
                    if (left <= 0) break;
                    w.wait(left);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        disarm(w);
        return w.got;
    }

    // ---------- the queue ----------
    static void pump(final Context ctx) {
        final Context c = ctx.getApplicationContext();
        if (!pumping.compareAndSet(false, true)) return;
        WORKER.execute(new Runnable() {
            @Override
            public void run() {
                boolean crashed = false;
                try {
                    if (!recovered) { logExitReasons(c); recovered = true; }
                    recoverOrphans(c); // nothing is being processed at this point, so a "Processing" row is left over
                    for (;;) {
                        if (!running(c) || held || !hasToken(c)) break;
                        JSONObject next = oldestPending(c);
                        if (next == null) break;
                        try {
                            process(c, next);
                        } catch (Throwable e) {
                            Log.e(TAG, "native process", e);
                            diag(c, "process error for " + next.optString("phone") + ": " + e);
                            update(c, next.optString("id"), obj("status", "Failed", "completedAt", System.currentTimeMillis(),
                                "outcome", "pending",
                                "responses", new JSONArray().put(resp("-",
                                    "The native engine hit an error. Check your balance, then retry. " + e))));
                            Notifier.alert(c, "idle", "", "");
                        }
                        if (stallStreak >= STALL_LIMIT) {
                            diag(c, stallStreak + " stalled payments in a row, pausing " + (STALL_PAUSE_MS / 1000) + "s so the phone can recover");
                            Thread.sleep(STALL_PAUSE_MS);
                        }
                        JSONObject usGap = EngineStore.snapshot(c).optJSONObject("ussd");
                        long gap = usGap != null ? usGap.optLong("betweenMs", 250)
                            : (EngineStore.snapshot(c).optJSONObject("config") == null ? 400
                            : EngineStore.snapshot(c).optJSONObject("config").optLong("gapMs", 400));
                        Thread.sleep(Math.max(0, gap));
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } catch (Throwable t) {
                    crashed = true;
                    Log.e(TAG, "native pump", t);
                    diag(c, "queue stopped: " + t);
                } finally {
                    UssdFlow.allowRetry = true;
                    pumping.set(false);
                }
                // something may have arrived just as the loop ended
                if (!crashed && running(c) && !held && hasToken(c) && oldestPending(c) != null) pump(c);
            }
        });
    }

    // A "Processing" row with no worker behind it (phone restarted, app killed, worker died) is marked Failed so it is checked before a retry
    private static void recoverOrphans(Context c) {
        int n = 0;
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && "Processing".equals(o.optString("status")) && !awaiting.contains(o.optString("id"))) {
                    try {
                        o.put("status", "Failed");
                        o.put("rev", o.optLong("rev", 1) + 1);
                        o.put("completedAt", System.currentTimeMillis());
                        o.put("responses", new JSONArray().put(resp("-",
                            "The app closed while this was processing. Check your balance, then retry.")));
                        o.put("outcome", "pending");
                        CloudSync.onTx(c, o);
                        SitelinkNative.onTx(c, o);
                        n++;
                    } catch (Exception ignored) { }
                }
            }
            if (n > 0) save(c, a);
        }
        if (n > 0) {
            diag(c, "cleared " + n + " payment(s) left in Processing");
            Notifier.alert(c, "idle", "", "");
        }
    }

    // The payment whose SMS arrived first goes first. A backup (fallback) keeps its original customer's place.
    private static long orderKey(JSONObject o) {
        long k = o.optLong("smsAt", 0);
        return k > 0 ? k : o.optLong("createdAt", 0);
    }
    // A waiting fallback no longer holds the queue. tick() makes it Pending when it is due.
    // Returns a copy, so the worker never reads a row that another thread is changing.
    private static JSONObject oldestPending(Context c) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            JSONObject best = null;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !"Pending".equals(o.optString("status"))) continue;
                if (best == null || orderKey(o) < orderKey(best)) best = o;
            }
            if (best == null) return null;
            try {
                return new JSONObject(best.toString());
            } catch (Exception e) {
                return best;
            }
        }
    }

    private static JSONObject findOffer(JSONArray offers, Object id) {
        for (int i = 0; offers != null && i < offers.length(); i++) {
            JSONObject o = offers.optJSONObject(i);
            if (o != null && sameId(o.opt("id"), id)) return o;
        }
        return null;
    }

    private static long nextDayAt(String hhmm, long from) {
        int h = 6, m = 0;
        try {
            String[] p = (hhmm == null || hhmm.isEmpty() ? "06:00" : hhmm).split(":");
            h = Integer.parseInt(p[0].trim());
            m = p.length > 1 ? Integer.parseInt(p[1].trim()) : 0;
        } catch (Exception ignored) { }
        Calendar d = Calendar.getInstance();
        d.setTimeInMillis(from);
        d.add(Calendar.DAY_OF_YEAR, 1);
        d.set(Calendar.HOUR_OF_DAY, h);
        d.set(Calendar.MINUTE, m);
        d.set(Calendar.SECOND, 0);
        d.set(Calendar.MILLISECOND, 0);
        return d.getTimeInMillis();
    }

    // "*180*5*2*0712345678*1*1#" -> first "*180#", steps [5, 2, 0712345678, 1, 1]
    private static String[] splitUssd(String ussd) {
        String t = (ussd == null ? "" : ussd).trim().replaceAll("\\s+", "");
        t = t.replaceFirst("^\\*", "").replaceFirst("#$", "");
        java.util.ArrayList<String> parts = new java.util.ArrayList<>();
        for (String p : t.split("\\*")) if (!p.isEmpty()) parts.add(p);
        if (parts.isEmpty()) return null;
        String[] out = new String[parts.size()];
        out[0] = "*" + parts.get(0) + "#";
        for (int i = 1; i < parts.size(); i++) out[i] = parts.get(i);
        return out;
    }

    // Same decisions as realBridge.runUssd in index.js
    private static JSONObject runUssd(Context c, String ussd, String mode, JSONObject offer, int slot,
                                      long stepMs, long keyMs, long totalMs) {
        // Sambaza (*140*amount*number#) must be dialed as one code, not typed into menus
        String[] parts = ussd.startsWith("*140*") ? new String[] { ussd } : splitUssd(ussd);
        if (parts == null) return obj("status", "error", "message", "This offer has no USSD code", "responses", new JSONArray());
        String first = parts[0];
        String[] steps = new String[parts.length - 1];
        System.arraycopy(parts, 1, steps, 0, steps.length);

        // A complete, switched-on signature always uses the dialer window
        JSONObject sigObj = offer.optJSONObject("sig");
        boolean sigOn = !"Express".equals(mode) && sigObj != null && sigObj.optBoolean("complete", false)
            && (offer.optBoolean("smart", false) || offer.optBoolean("sigEnabled", false));
        if (sigOn) {
            JSONArray st = sigObj.optJSONArray("steps");
            if (st == null) return obj("status", "error", "message",
                "The saved signature could not be used. Nothing was sent. Learn it again.", "responses", new JSONArray());
            return UssdFlow.run(c, slot, first, steps, stepMs, keyMs, totalMs, false, st);
        }

        if ("Express".equals(mode)) {
            JSONArray backup = null;
            if (sigObj != null && sigObj.optBoolean("complete", false)
                    && (offer.optBoolean("smart", false) || offer.optBoolean("sigEnabled", false))) {
                backup = sigObj.optJSONArray("steps");
            }
            JSONObject r = UssdFlow.run(c, slot, first, steps, stepMs, keyMs, totalMs, true, backup);
            String msg = r.optString("message", "");
            if (UssdFlow.allowRetry && "error".equals(r.optString("status")) && EXPRESS_REFUSED.matcher(msg).find()) {
                // refused: try once more, then use the dialer window
                try { Thread.sleep(1500); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                r = UssdFlow.run(c, slot, first, steps, stepMs, keyMs, totalMs, true, backup);
                msg = r.optString("message", "");
                if ("error".equals(r.optString("status")) && EXPRESS_REFUSED.matcher(msg).find()
                        && UssdAccessibilityService.instance != null) {
                    r = UssdFlow.run(c, slot, first, steps, stepMs, keyMs, totalMs, false, backup);
                }
            }
            return r;
        }

        return UssdFlow.run(c, slot, first, steps, stepMs, keyMs, totalMs, false, null);
    }
    // Presses Back on whatever USSD dialog is still open, so the next payment starts from a clean screen
     private static void closeUssdDialog() {
        try {
            UssdAccessibilityService s = UssdAccessibilityService.instance;
            if (s != null) s.closeAll();
        } catch (Throwable ignored) { }
    }

    // runUssd with a hard time limit. If the USSD session hangs (a dialog that never answers, a lost accessibility
    // event) the attempt is cut off, the dialog is closed and the queue moves on. A cut-off attempt is reported as
    // "no_reply": the purchase may have gone through, so no backup offer is started and the customer must be checked.
    private static JSONObject runUssdGuarded(final Context c, final String ussd, final String mode, final JSONObject offer,
                                             final int slot, final long stepMs, final long keyMs, final long totalMs)
            throws Exception {
        final long limit = totalMs + 30_000;   // the attempt's own timeout, plus time for its cleanup

        // A previous attempt that would not stop: give it a moment, then carry on regardless
        Thread old = lastUssdThread;
        if (old != null && old.isAlive()) {
            old.join(3_000);
            if (old.isAlive()) diag(c, "a previous USSD attempt is still stuck; starting the next one anyway");
        }
        // Wait until no other USSD run (the app's or an earlier cut-off one) holds the dialer
        if (!UssdFlow.awaitIdle(100_000)) {
            diag(c, "USSD still busy after 100s");
        }
                closeUssdDialog(); // clear any window left from earlier before dialing
        final JSONObject[] out = new JSONObject[1];
        final Throwable[] err = new Throwable[1];
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    out[0] = runUssd(c, ussd, mode, offer, slot, stepMs, keyMs, totalMs);
                } catch (Throwable e) {
                    err[0] = e;
                }
            }
        }, "ab-ussd");
        t.setDaemon(true);
        lastUssdThread = t;
        t.start();
        t.join(limit);

        if (t.isAlive()) {
            diag(c, "USSD attempt hung for " + (limit / 1000) + "s, cutting it off (" + ussd + ")");
            t.interrupt();
            closeUssdDialog();
            UssdAccessibilityService.end(); // stop the polling and give the keyboard back, even if the stuck thread never exits
            t.join(3_000);
            return obj("status", "no_reply",
                "message", "The USSD session stopped responding after " + (limit / 1000) + " seconds and was closed.",
                "responses", new JSONArray());
        }
                // The steps are over and the screens are saved: never leave the window open
        closeUssdDialog();
        if (err[0] != null) {
            if (err[0] instanceof Exception) throw (Exception) err[0];
            throw new Exception(err[0]);
        }
        return out[0] != null ? out[0] : obj("status", "error", "message", "The USSD attempt returned nothing.",
            "responses", new JSONArray());
    }
private static int pendingCount(Context c) {
    synchronized (LOCK) {
        JSONArray a = load(c);
        int n = 0;
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && "Pending".equals(o.optString("status"))) n++;
        }
        return n;
    }
}
    // Runs ONE transaction to its final state (port of process() in engine.js, without fallbacks yet)
    private static void process(Context c, JSONObject startTx) throws Exception {
        final String id = startTx.optString("id");
        final String phone = startTx.optString("phone");
        final double amount = startTx.optDouble("amount", 0);
        final String label = "KES " + money(amount) + " \u00b7 " + phone;
        final long t0 = System.currentTimeMillis();

        JSONObject snap = EngineStore.snapshot(c);
        JSONArray offers = snap.optJSONArray("offers");
        JSONObject cfg = snap.optJSONObject("config");
        if (cfg == null) cfg = new JSONObject();
        JSONObject us = snap.optJSONObject("ussd"); // the USSD Settings page
        UssdFlow.apply(us);
                if (wasReleased(c, id)) {
            update(c, id, obj("status", "Skipped", "scheduledFor", JSONObject.NULL));
            return;
        }
                if (wasDialed(c, id)) {
            JSONArray keep = copyOf(startTx.optJSONArray("responses"));
            keep.put(resp("-", "Blocked: this payment was already dialed. Check the SMS before retrying."));
            update(c, id, obj("status", "Failed", "outcome", "pending",
                "completedAt", System.currentTimeMillis(), "responses", keep));
            diag(c, "BLOCKED second dial " + id + " " + phone);
            return;
        }
        update(c, id, obj("status", "Processing", "startedAt", System.currentTimeMillis()));
        Notifier.alert(c, "processing", "Processing", label);

        JSONObject offer = findOffer(offers, startTx.opt("offerId"));
        if (offer == null) { failNow(c, id, label, "The offer was deleted."); return; }
        String ussd = EngineRules.fillPhone(offer.optString("ussd", ""), phone);
if (!ussd.equals(startTx.optString("ussd"))) {
    update(c, id, obj("ussd", ussd, "cost", offer.optDouble("safPrice", 0)));
}

        // Re-check the time window just before dialing (a payment can wait in the queue past closing time)
        JSONObject tw = offer.optJSONObject("tw");
        Object fbOf = startTx.opt("fallbackOf");
        boolean twOn = tw != null && tw.optBoolean("on", false);
        boolean viaAlt = fbOf != null && fbOf != JSONObject.NULL;
        boolean fixed = startTx.optBoolean("fixedOffer", false);
        long nowMs = System.currentTimeMillis();
        // When the customer paid. If that was inside the window, a late dial must not fail.
        long arrivedAt = startTx.optLong("smsAt", startTx.optLong("createdAt", nowMs));
        if (fixed) {
            // A backup or direct transaction: the offer is fixed. Only its own time window applies.
            if (twOn && !EngineRules.inWindow(tw, nowMs)) {
                Object altId = tw.opt("altId");
                JSONObject alt = (altId == null || altId == JSONObject.NULL || "".equals(altId)) ? null : findOffer(offers, altId);
                boolean altOpen = alt != null && alt.optBoolean("enabled", true)
                    && EngineRules.inWindow(alt.optJSONObject("tw"), nowMs);
                if (altOpen) {
                    Object primaryId = offer.opt("id");
                    offer = alt;
                    ussd = EngineRules.fillPhone(offer.optString("ussd", ""), phone);
                    update(c, id, obj("offerId", offer.opt("id"), "offerName", offer.optString("name", ""), "ussd", ussd,
                        "cost", offer.optDouble("safPrice", 0), "fallbackOf", primaryId));
                                } else if (!EngineRules.inWindow(tw, arrivedAt)
                        || !(offer.optBoolean("smart", false) || offer.optBoolean("sigEnabled", false))) {
                    failNow(c, id, label, "This offer is outside its time window and has no alternative offer.");
                    return;
                } else {
                    diag(c, "window closed while queued, but the payment arrived in time: keeping " + offer.optString("name", ""));
                }
            }
        } else if (twOn || viaAlt) {
            EngineRules.Pick hit = EngineRules.pickOffer(offers, amount, nowMs);
            if (hit == null) {
                boolean guarded = offer.optBoolean("smart", false) || offer.optBoolean("sigEnabled", false);
                if (!EngineRules.inWindow(tw, arrivedAt) || !guarded) {
                    failNow(c, id, label, "This offer is outside its time window and has no alternative offer.");
                    return;
                }
                // Nothing else is open now, but the customer paid inside the window: keep the original offer
                diag(c, "window closed while queued, but the payment arrived in time: keeping " + offer.optString("name", ""));
                hit = new EngineRules.Pick(offer, null);
            }
            if (!sameId(hit.offer.opt("id"), offer.opt("id"))) {
                offer = hit.offer;
                ussd = EngineRules.fillPhone(offer.optString("ussd", ""), phone);
                update(c, id, obj("offerId", offer.opt("id"), "offerName", offer.optString("name", ""), "ussd", ussd,
                    "cost", offer.optDouble("safPrice", 0),
                    "fallbackOf", hit.primary == null ? JSONObject.NULL : hit.primary.opt("id")));
            }
        }

        // The offer's own mode wins. Nothing saved uses the mode from the app settings.
        String offerType = offer.optString("type", "");
        String mode = ("Express".equals(offerType) || "Advanced".equals(offerType))
            ? offerType
            : cfg.optString("mode", "Advanced");
        // The offer's own SIM wins. "Default" (or nothing saved) uses the SIM from the app settings.
        String simPref = offer.optString("execSim", "Default");
        String simName = ("SIM 1".equals(simPref) || "SIM 2".equals(simPref))
            ? simPref
            : cfg.optString("bingwaSim", "SIM 2");
if (us != null && us.optBoolean("expressBusy", false)
        && ussd.startsWith("*180") && pendingCount(c) >= 2) {
    mode = "Express";
}
        if (startTx.optBoolean("forceAdvanced", false)) mode = "Advanced";
        JSONObject savedSig = offer.optJSONObject("sig");
        boolean hasSig = savedSig != null && savedSig.optBoolean("complete", false)
            && (offer.optBoolean("smart", false) || offer.optBoolean("sigEnabled", false));
        UssdFlow.checkDial = false;
        UssdFlow.menuMoved = false;
        if (hasSig && "Express".equals(mode)) {
            String oid = offer.optString("id");
            String version = offer.optString("ussd") + savedSig.toString();
            int sent = sp(c).getInt("exp_" + oid, 0);
            if (version.equals(sp(c).getString("changed_" + oid, "")) || sent >= 5) {
                mode = "Advanced";
                UssdFlow.checkDial = true;
                sp(c).edit().putInt("exp_" + oid, 0).apply();
            } else {
                sp(c).edit().putInt("exp_" + oid, sent + 1).apply();
            }
        }
        int slot = "SIM 1".equals(simName) ? 0 : 1;
        long stepMs = positive(cfg.optLong("stepTimeoutSec", 20), 20) * 1000;
        long keyMs = positive(cfg.optLong("keyDelayMs", 80), 80);
        long totalMs = positive(cfg.optLong("totalTimeoutSec", 90), 90) * 1000;
        long retryMs = 5000L;
        long confirmMs = positive(cfg.optLong("confirmWaitSec", 25), 25) * 1000;
        if (us != null) {
            stepMs = positive(us.optLong("advancedTimeoutSec", 30), 30) * 1000;
            keyMs = us.optLong("keyInputDelayMs", 50);
            if ("Express".equals(mode)) totalMs = positive(us.optLong("expressTimeoutSec", 20), 20) * 1000;
        }
        long hardMs = positive(us != null ? us.optLong("ussdTimeoutSec", 0) : 0,
      
        positive(cfg.optLong("ussdTimeoutSec", 0), DEFAULT_USSD_TIMEOUT_SEC)) * 1000;
             // A long path (e.g. *544#, 15 screens) on a slow network cannot fit a flat 40s.
        // Allow about 6s per screen, up to 90s. Short paths keep the Settings value. Express is not affected.
        if (!"Express".equals(mode)) {
            String[] pathParts = splitUssd(ussd);
            int screens = pathParts == null ? 1 : pathParts.length;
            hardMs = Math.max(hardMs, Math.min(90_000L, 6_000L * (screens + 1)));
        }
        totalMs = "Express".equals(mode) ? Math.min(totalMs, hardMs) : hardMs;
        stepMs = Math.min(stepMs, hardMs);
        boolean ownRetry = offer.optBoolean("autoRetry", false);
        boolean globalRetry = us != null && us.optBoolean("autoRetry", false);
        int maxRetries = ownRetry ? Math.max(0, offer.optInt("retryCount", 0)) : globalRetry ? 1 : 0;
        maxRetries = Math.max(0, maxRetries - startTx.optInt("failedRetries", 0));
        boolean retryFailed = ownRetry ? offer.optBoolean("retryFailed", true) : globalRetry;
        boolean retryPending = ownRetry && offer.optBoolean("retryPending", false);
        boolean retryConn = ownRetry && offer.optBoolean("retryConn", false);
      long graceMs = positive(cfg.optLong("pendingWaitSec", 150), 150) * 1000;
int pendingTries = 0;
boolean afterPending = startTx.optInt("pendingRetries", 0) > 0; // this is a requeued retry
long budgetMs = TX_BUDGET_MS + (retryPending ? graceMs * PENDING_MAX_TRIES : 0);
int attempt = 0;
        boolean switchedAlt = false; // the offer may be swapped for its alternative only once per payment
        JSONArray carry = startTx.optBoolean("needsTopUp") || startTx.optInt("pendingRetries", 0) + startTx.optInt("failedRetries", 0) > 0
            ? copyOf(startTx.optJSONArray("responses")) : new JSONArray(); // screens and notes from a dial that was abandoned
        Log.d(TAG, "SIM check: offer=" + offer.optString("execSim", "not set")
            + ", settings=" + cfg.optString("bingwaSim", "not set")
            + ", using=" + simName);
      boolean ok = false;
        boolean alreadyRec = false;
        String kind = "failed"; // ok | failed (nothing bought) | pending (may have sold) | stop (retrying cannot help)
        JSONArray rs = new JSONArray();
          // set when the SMS will be awaited in the background
        if (startTx.optBoolean("needsTopUp", false)) {
            // Marked before dialing, so one payment can never send airtime twice
            update(c, id, obj("needsTopUp", false, "toppedUp", true));
            diag(c, "AutoBot: sending KES 5 airtime to " + phone);
            UssdFlow.allowRetry = false;
            UssdFlow.soldCheck = null;
            JSONObject sent = runUssdGuarded(c, "*140*5*" + phone + "#", "Advanced", new JSONObject(),
                slot, stepMs, keyMs, totalMs);
            JSONArray screens = sent.optJSONArray("responses");
            String last = "";
            for (int n = 0; screens != null && n < screens.length(); n++) {
                carry.put(screens.opt(n));
                JSONObject s = screens.optJSONObject(n);
                if (s != null) last = s.optString("text", "");
            }
            if ("error".equals(sent.optString("status", "error")) || TOPUP_REFUSED.matcher(last).find()) {
                carry.put(resp("-", "AutoBot: airtime was not sent, so the purchase was not retried. "
                    + sent.optString("message", "")));
                update(c, id, obj("status", "Failed", "outcome", "failed",
                    "completedAt", System.currentTimeMillis(), "responses", copyOf(carry)));
                Notifier.alert(c, "failed", "Failed: " + label, "AutoBot could not send airtime");
                return;
            }
            carry.put(resp("-", "AutoBot: airtime request dialed. Retrying the purchase once."));
            update(c, id, obj("responses", copyOf(carry)));
            Thread.sleep(8000); // give the airtime time to arrive
            closeUssdDialog();
            UssdAccessibilityService popup = UssdAccessibilityService.instance;
            if (popup != null) popup.closeTransferPopup();
        }
Waiter deferred = null;      // set when the SMS will be awaited in the background
long deferWaitMs = 0;
boolean deferConn = false;
        for (;;) {
            attempt++;
            Waiter w = arm(phone);
            UssdFlow.allowRetry = maxRetries > 0;   // hidden re-dials only when auto-retry is on
            final Waiter armed = w;
            UssdFlow.soldCheck = new UssdFlow.SoldCheck() {
                @Override public boolean soldWithin(long ms) {
                    long end = System.currentTimeMillis() + ms;
                    synchronized (armed) {
                        try {
                            while (armed.got == null && System.currentTimeMillis() < end) {
                                armed.wait(Math.max(1, end - System.currentTimeMillis()));
                            }
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                        return armed.got != null && armed.numbered && "success".equals(armed.got.status);
                    }
                }
            };
                        markDialed(c, id);
            diag(c, "DIAL " + id + " attempt " + attempt + " " + mode + " " + ussd);
            JSONObject result = runUssdGuarded(c, ussd, mode, offer, slot, stepMs, keyMs, totalMs);
            UssdFlow.soldCheck = null;
            String status = result.optString("status", "error");
            JSONObject usedSig = offer.optJSONObject("sig");
            if (usedSig != null && (UssdFlow.menuMoved || "sig_mismatch".equals(status))) {
                sp(c).edit().putString("changed_" + offer.optString("id"),
                    offer.optString("ussd") + usedSig.toString()).apply();
                diag(c, "menu changed for " + offer.optString("name") + ", using Advanced");
            }
            boolean confirmed = w.got != null && "success".equals(w.got.status);
            if ("no_reply".equals(status) && !confirmed) stallStreak++; else stallStreak = 0;
            String message = result.optString("message", "");

            // The window closed while this was dialing (e.g. 6:59:50 -> 7:00): the offer is no longer in the menu.
            // Nothing was bought, so dial the alternative offer's own USSD path instead of failing.
            if (!switchedAlt && ("sig_mismatch".equals(status) || "wrong_path".equals(status)
                    || "ended_early".equals(status) || "timeout".equals(status))) {
                long nowDial = System.currentTimeMillis() + 10_000; // treat the last 10 seconds as closed
                JSONObject twNow = offer.optJSONObject("tw");
                boolean closedNow = twNow != null && twNow.optBoolean("on", false) && !EngineRules.inWindow(twNow, nowDial);
                if (closedNow) {
                    JSONObject alt = null;
                    Object altId = twNow.opt("altId");
                    if (altId != null && altId != JSONObject.NULL && !"".equals(altId)) {
                        JSONObject x = findOffer(offers, altId);
                        if (x != null && x.optBoolean("enabled", true) && EngineRules.inWindow(x.optJSONObject("tw"), nowDial)) alt = x;
                    }
                    if (alt == null && !fixed) {
                        EngineRules.Pick pk = EngineRules.pickOffer(offers, amount, nowDial);
                        if (pk != null && !sameId(pk.offer.opt("id"), offer.opt("id"))) alt = pk.offer;
                    }
                    if (alt != null) {
                        disarm(w);
                        Object primaryId = offer.opt("id");
                        String oldName = offer.optString("name", "");
                        JSONArray failedScreens = result.optJSONArray("responses");
                        for (int k = 0; failedScreens != null && k < failedScreens.length(); k++) carry.put(failedScreens.opt(k));
                        carry.put(resp("-", oldName + " closed while dialing. Dialing " + alt.optString("name", "") + " instead."));
                        offer = alt;
                        ussd = EngineRules.fillPhone(offer.optString("ussd", ""), phone);
                        String ot = offer.optString("type", "");
                        mode = ("Express".equals(ot) || "Advanced".equals(ot)) ? ot : cfg.optString("mode", "Advanced");
                        String sp2 = offer.optString("execSim", "Default");
                        String sn2 = ("SIM 1".equals(sp2) || "SIM 2".equals(sp2)) ? sp2 : cfg.optString("bingwaSim", "SIM 2");
                        slot = "SIM 1".equals(sn2) ? 0 : 1;
                        update(c, id, obj("offerId", offer.opt("id"), "offerName", offer.optString("name", ""), "ussd", ussd,
                            "cost", offer.optDouble("safPrice", 0), "fallbackOf", primaryId));
                        diag(c, "window closed while dialing " + oldName + ", switching to " + offer.optString("name", ""));
                        switchedAlt = true;
                        attempt--; // this switch is not a retry
                        continue;
                    }
                }
            }

            boolean resultOk = "complete".equals(status);
            diag(c, "attempt " + attempt + " status=" + status + " msg=" + brief(message));

            // If the last step was never sent, nothing was bought. An SMS without this customer's
            // number (e.g. "Thank you for choosing Safaricom" for the previous customer) must not count.
boolean sentLast = resultOk || "no_reply".equals(status) || result.optBoolean("lastSent", false);
            if (!sentLast) {
                synchronized (w) {
                    if (w.got != null && !w.numbered) { w.got = null; w.text = ""; }
                }
            }

            rs = new JSONArray();
            for (int k = 0; k < carry.length(); k++) rs.put(carry.opt(k));
            JSONArray src = result.optJSONArray("responses");
            for (int i = 0; src != null && i < src.length(); i++) rs.put(src.opt(i));
            if (!message.isEmpty() && !resultOk) rs.put(resp("-", message));

            // 1) the final USSD screen
            String lastText = "";
            if (rs.length() > 0) {
                JSONObject last = rs.optJSONObject(rs.length() - 1);
                if (last != null) lastText = last.optString("text", "");
            }
            // A "connection problem" after the last step may still have bought the plan: wait for the SMS.
            // A success SMS that already arrived wins over any screen.
boolean connAfterSend = sentLast && CONN_SCREEN.matcher(lastText).find();
            if (connAfterSend || "no_reply".equals(status)) {
                synchronized (w) {
                    w.strict = true;
                    if (w.got != null && !w.numbered) { w.got = null; w.text = ""; }
                }
            }
            EngineRules.Conf conf;
            String smsText = "";
            if (w.got != null && "success".equals(w.got.status)) {
                conf = w.got;
                smsText = w.text;
            } else {
                boolean soldText = SUCCESS_SCREEN.matcher(lastText).find() && !FAIL_SCREEN.matcher(lastText).find();
                conf = connAfterSend ? null : soldText ? new EngineRules.Conf("success", null, null)
                    : EngineRules.classifyScreen(lastText);
            }
            if (conf == null && SUCCESS_SCREEN.matcher(lastText).find() && !FAIL_SCREEN.matcher(lastText).find()) {
                conf = new EngineRules.Conf("success", null, null);
            }
            boolean inactive = lineInactive(smsText);
                     if (w.got != null && !"success".equals(w.got.status) && lineInactive(w.text)) {
                inactive = true;
                smsText = w.text;
            }
            for (int n = 0; src != null && n < src.length(); n++) {
                JSONObject s = src.optJSONObject(n);
                if (s != null && lineInactive(s.optString("text", ""))) inactive = true;
            }
            if (inactive && !(w.got != null && "success".equals(w.got.status))) {
                conf = new EngineRules.Conf("failed", null, null);
            }
            // 2) otherwise Safaricom's SMS decides

if (conf == null && (resultOk || "no_reply".equals(status) || result.optBoolean("lastSent", false))) {
    deferred = w; // keep the waiter armed; the SMS is awaited in the background
    deferConn = connAfterSend;
    deferWaitMs = connAfterSend ? confirmMs
        : "no_reply".equals(status) ? 20_000L : confirmMs;
} else {
    disarm(w);
}
if (deferred != null) {
    rs.put(resp("-", "No final reply yet. Waiting for Safaricom's SMS in the background. The queue moves on."));
    update(c, id, obj("attempts", attempt, "responses", rs));
    break;
}

            ok = false;
            alreadyRec = conf != null && "Already recommended".equals(conf.reason);
            if (conf != null) {
                ok = "success".equals(conf.status);
                if (!smsText.isEmpty()) rs.put(resp("SMS", smsText));
                kind = ok ? "ok" : conf.reason != null ? "stop" : "failed";
            } else if (connAfterSend) {
                kind = "conn";
                rs.put(resp("-", "Connection problem after the purchase was sent. Check the customer before retrying."));
            } else if ("sig_mismatch".equals(status) || "wrong_path".equals(status) || message.toLowerCase().contains("accessibility")) {
                kind = "stop";
            } else if ("no_reply".equals(status) || resultOk) {
                kind = "pending";
                rs.put(resp("-", "No final reply or success message came back. Check the customer before retrying."));
            } else {
                kind = "failed";
            }
            if (inactive && !ok) kind = "inactive";
if (alreadyRec && afterPending) { // "already recommended" after an unknown result: the first try sold
    StringBuilder all = new StringBuilder();
    for (int q = 0; q < rs.length(); q++) {
        JSONObject r0 = rs.optJSONObject(q);
        if (r0 != null) all.append(r0.optString("text", "")).append(' ');
    }
    if (Pattern.compile("already\\s+been\\s+recommended", Pattern.CASE_INSENSITIVE).matcher(all).find()) {
        ok = true; alreadyRec = false; kind = "ok";
        rs.put(resp("-", "Safaricom says the customer already has this offer, so the earlier attempt sold. Marked Completed. No second purchase was made."));
    }
}
            update(c, id, obj("attempts", attempt, "responses", rs));
            JSONObject lastScreen = src == null || src.length() == 0 ? null : src.optJSONObject(src.length() - 1);
            boolean connBefore = !sentLast && !ok && lastScreen != null
                && CONN_SCREEN.matcher(lastScreen.optString("text", "")).find();
            boolean again = ("failed".equals(kind) && retryFailed) || (connBefore && retryConn);
            if ("ok".equals(kind) || !again || attempt > maxRetries || wasReleased(c, id)) break;
            // One payment may not hold the queue for ever: no retry starts if it could not finish inside the time budget
            long spent = System.currentTimeMillis() - t0;
            // no retry unless the pause plus a dial (counted at most 30s) still fits in what is left of the 90s
            if (spent + retryMs + Math.min(hardMs, 30_000) + 5_000 > budgetMs) {
                rs.put(resp("-", "Stopped retrying: this payment used its time limit so the next customers are not kept waiting."));
                update(c, id, obj("responses", rs));
                diag(c, "retry budget used up for " + phone + " after " + attempt + " attempt(s)");
                break;
            }
if ("pending".equals(kind) || "conn".equals(kind)) {
  if ("pending".equals(kind)) pendingTries++;
afterPending = true;
    JSONArray more = new JSONArray();
    for (int i = 0; i < rs.length(); i++) more.put(rs.opt(i));
    more.put(resp("-", ("conn".equals(kind) ? "Retry connection problem" : "Retry pending")
        + " is on, so the app is trying again. The first attempt may already have sold."));
    update(c, id, obj("responses", more));
}
            // Keep listening during the pause, so a late success SMS stops the retry
            Waiter guard = arm(phone);
            guard.strict = true; // only an SMS naming this customer counts
            EngineRules.Conf late = awaitConfirm(guard, retryMs);
            if (late != null && "success".equals(late.status)) {
                ok = true; alreadyRec = false; kind = "ok";
                rs.put(resp("SMS", guard.text));
                rs.put(resp("-", "The first attempt was confirmed by SMS, so no retry was made."));
                break;
            }
                        carry = rs;
        }
        if (!startTx.optBoolean("needsTopUp", false)) charge(c); // one token per payment, the AutoBot retry is free
        if (deferred != null) {
            finishLater(c, startTx, offer, id, label, deferred, deferWaitMs, deferConn, rs);
            return; // the row stays Processing; the queue dials the next payment now
        }
        finish(c, startTx, offer, id, label, ok, alreadyRec, kind, rs);
    }
    // Payments that are Processing only because they wait for their SMS. recoverOrphans must leave them alone.
    private static final java.util.Set<String> awaiting =
        java.util.Collections.synchronizedSet(new java.util.HashSet<String>());
    // Waits for the SMS and also watches the screen for Safaricom's sale pop-up
    private static EngineRules.Conf awaitSaleOrPopup(Waiter w, long ms) {
        long end = System.currentTimeMillis() + ms;
        while (w.got == null && System.currentTimeMillis() < end) {
            try {
                UssdAccessibilityService s = UssdAccessibilityService.instance;
                if (s != null && s.ussdDialogShowing()) {
                    String screen = String.valueOf(s.currentText());
                    java.util.regex.Matcher m = LATE_SOLD.matcher(screen);
                    EngineRules.Phone n = m.find() ? EngineRules.normalizePhone(m.group(1)) : null;
                    if (n != null && n.phone.equals(w.phone)) { // only this customer's pop-up counts
                        synchronized (w) {
                            w.got = new EngineRules.Conf("success", n.phone, null);
                            w.text = screen;
                            w.numbered = true;
                        }
                        break;
                    }
                }
                    Thread.sleep(500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                Log.w(TAG, "popup check: " + e.getMessage());
                break;
            }
        }
        return awaitConfirm(w, Math.max(0, end - System.currentTimeMillis()));
    }
    // Waits for the SMS on its own thread, then finishes the payment. The queue is already on the next one.
    private static void finishLater(final Context c, final JSONObject startTx, final JSONObject offer,
                                    final String id, final String label, final Waiter w, final long waitMs,
                                    final boolean conn, JSONArray rsIn) {
        final JSONArray rs = copyOf(rsIn);
        awaiting.add(id);
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                try {
                    EngineRules.Conf conf = awaitSaleOrPopup(w, waitMs);
                    boolean ok = false, alreadyRec = false;
                    String kind;
                    if (conf != null) {
                        ok = "success".equals(conf.status);
                        alreadyRec = "Already recommended".equals(conf.reason);
                        if (w.text != null && !w.text.isEmpty()) rs.put(resp("SMS", w.text));
                        kind = ok ? "ok" : conf.reason != null ? "stop" : "failed";
                        if (alreadyRec && startTx.optInt("pendingRetries", 0) > 0 && w.text != null
                                && w.text.toLowerCase(Locale.ROOT).contains("already been recommended")) {
                            ok = true; alreadyRec = false; kind = "ok";
                            rs.put(resp("-", "The customer already has this offer, so the first attempt sold."));
                        }
                        if (!ok && lineInactive(w.text)) kind = "inactive";
                        if ("failed".equals(kind)) {
                            JSONObject us = EngineStore.snapshot(c).optJSONObject("ussd");
                            boolean own = offer.optBoolean("autoRetry", false);
                            boolean global = us != null && us.optBoolean("autoRetry", false);
                            int max = own ? (offer.optBoolean("retryFailed", true) ? offer.optInt("retryCount", 0) : 0)
                                : global ? 1 : 0;
                            JSONObject now = row(c, id);
                            int used = startTx.optInt("failedRetries", 0)
                                + Math.max(0, (now == null ? 1 : now.optInt("attempts", 1)) - 1);
                            if (used < max) {
                                rs.put(resp("-", "Safaricom says it failed. Trying again (retry " + (used + 1) + ")."));
                              clearDialed(c, id);
                                update(c, id, obj("status", "Pending", "failedRetries", used + 1,
                                    "completedAt", JSONObject.NULL, "responses", rs));
                                return;
                            }
                        }
                    } else {
                        int done = startTx.optInt("pendingRetries", 0);
                        JSONObject us = EngineStore.snapshot(c).optJSONObject("ussd");
                        boolean autoOn = offer.optBoolean("autoRetry", false)
                            || (us != null && us.optBoolean("autoRetry", false));
                        String log = rs.toString();
                        boolean fromExpress = log.contains("Express gave no clear result")
                            || log.contains("Express request was");
boolean wantRetry = autoOn && done < 1 && fromExpress; // one retry; may sell twice
                        if (wantRetry) {
                            rs.put(resp("-", "No confirmation SMS came. Sending it again (retry " + (done + 1)
                                + "). It goes next. The first attempt may already have sold."));
                        clearDialed(c, id);
                                update(c, id, obj("status", "Pending", "forceAdvanced", true, "pendingRetries", done + 1,
                                "completedAt", JSONObject.NULL, "responses", rs));
                            return; // the finally block below clears the wait and starts the queue
                        }
             String lastScreen = "";
for (int i = rs.length() - 1; i >= 0; i--) {
    JSONObject x = rs.optJSONObject(i);
    if (x != null && !"-".equals(x.optString("input"))) { lastScreen = x.optString("text", ""); break; }
}
if (lastScreen.replaceAll("\\s+", " ").toLowerCase(Locale.ROOT).contains("wait while we process your request")) {
    ok = true; kind = "ok";
    rs.put(resp("-", "Safaricom accepted the request. Marked Completed."));
} else {
    kind = "pending";
                            rs.put(resp("-", "Response not recognised. Check the SMS before retrying. Not retried automatically."));
                        }
                    }
                    finish(c, startTx, offer, id, label, ok, alreadyRec, kind, rs);
                } catch (Throwable e) {
                    Log.e(TAG, "finishLater", e);
                    diag(c, "background confirm error for " + id + ": " + e);
                    update(c, id, obj("status", "Failed", "completedAt", System.currentTimeMillis(), "outcome", "pending",
                        "responses", copyOf(rs).put(resp("-", "Error while waiting for the SMS. Check the customer before retrying."))));
                } finally {
                    awaiting.remove(id);
                    pump(c); // a backup offer may have been queued
                }
            }
        }, "ab-confirm");
        t.setDaemon(true);
        t.start();
    }

    // Everything that used to run after the retry loop: backup offer, reschedule, final status
    private static void finish(Context c, JSONObject startTx, JSONObject offer, String id, String label,
                               boolean ok, boolean alreadyRec, String kind, JSONArray rs) throws Exception {
        if ("conn".equals(kind)) kind = "pending";
        if ("inactive".equals(kind)) {
            if (queueTopUp(c, id, rs)) return;
            kind = "stop";
        }
if (!ok && !alreadyRec && !"stop".equals(kind) && !"pending".equals(kind)) {
    JSONObject us = EngineStore.snapshot(c).optJSONObject("ussd");
    boolean own = offer.optBoolean("autoRetry", false);
    boolean global = us != null && us.optBoolean("autoRetry", false);
    int max = own ? (offer.optBoolean("retryFailed", true) ? offer.optInt("retryCount", 0) : 0)
        : global ? 1 : 0;
    JSONObject now = row(c, id);
    int used = Math.max(startTx.optInt("failedRetries", 0), startTx.optInt("pendingRetries", 0))
        + Math.max(0, (now == null ? 1 : now.optInt("attempts", 1)) - 1);
    if (used < max) {
        rs.put(resp("-", "Failed. Auto retry is on, so trying again (retry " + (used + 1) + ")."));
        JSONObject again = obj("status", "Pending", "failedRetries", used + 1,
            "completedAt", JSONObject.NULL, "responses", rs);
        if ("pending".equals(kind)) again.put("pendingRetries", startTx.optInt("pendingRetries", 0) + 1);
       clearDialed(c, id);
        update(c, id, again);
        return;
    }
}
        if (!ok) {
            String trigger = alreadyRec ? "recommended" : "failed".equals(kind) ? "failed" : "";
            if (!trigger.isEmpty()) {
                JSONObject fb = startFallback(c, startTx, offer, trigger);
                if (fb != null) {
                    String t = fb.optBoolean("fallbackPending", false)
                        ? "Fallback queued: " + fb.optString("offerName") + " in " + fb.optLong("delayMin") + " min, unless a success SMS arrives first."
                        : "Fallback started: " + fb.optString("offerName") + ".";
                    rs.put(resp("-", t));
                    update(c, id, obj("status", "Failed", "completedAt", System.currentTimeMillis(),
                        "hasFallback", true, "responses", rs));
                    Notifier.alert(c, "idle", "", "");
                    return;
                }
            }
        }
        long end = System.currentTimeMillis();
        boolean already = startTx.optBoolean("autoRescheduled", false);
        if (!ok && "failed".equals(kind) && !alreadyRec && offer.optBoolean("autoReschedule", false) && !already) {
          clearDialed(c, id);
            update(c, id, obj("status", "Scheduled",
                "scheduledFor", nextDayAt(offer.optString("rescheduleTime", "06:00"), end),
                "autoRescheduled", true, "completedAt", JSONObject.NULL));
            Notifier.alert(c, "idle", "", "");
            return;
        }
        JSONObject patch = obj("status", ok ? "Completed" : "Failed", "completedAt", end,
            "outcome", ok ? "ok" : kind, "responses", rs);
        if (!ok) {
            String trigger = alreadyRec ? "recommended" : "failed".equals(kind) ? "failed" : "";
            if (!trigger.isEmpty()) patch.put("fallbackTrigger", trigger);
        }
        update(c, id, patch);
        if (ok) {
            Notifier.alert(c, "idle", "", "");
        } else {
            String text = "The transaction failed";
            if (rs.length() > 0) {
                JSONObject last = rs.optJSONObject(rs.length() - 1);
                if (last != null && !last.optString("text", "").isEmpty()) text = last.optString("text");
            }
            Notifier.alert(c, "failed", "Failed: " + label, text);
        }
    }
    // Creates the backup transaction for a failed one. Returns null when there is no usable mapping.
    private static JSONObject startFallback(Context c, JSONObject tx, JSONObject offer, String trigger) {
             if (wasReleased(c, tx.optString("id"))) return null;
        JSONObject snap = EngineStore.snapshot(c);
        JSONObject cfg = snap.optJSONObject("fallback");
        if (cfg == null || !cfg.optBoolean("active", true)) return null;
        JSONArray maps = cfg.optJSONArray("mappings");
        JSONObject m = null;
        for (int i = 0; maps != null && i < maps.length(); i++) {
            JSONObject x = maps.optJSONObject(i);
            if (x != null && sameId(x.opt("primaryId"), offer.opt("id")) && trigger.equals(x.optString("trigger"))) { m = x; break; }
        }
        if (m == null) return null;

        JSONArray chain = tx.optJSONArray("fallbackChain");
        JSONArray newChain = new JSONArray();
        if (chain == null) newChain.put(offer.opt("id"));
        else for (int i = 0; i < chain.length(); i++) newChain.put(chain.opt(i));
        for (int i = 0; i < newChain.length(); i++) {
            if (sameId(newChain.opt(i), m.opt("fallbackId"))) return null; // never loop A -> B -> A
        }
        JSONObject target = findOffer(snap.optJSONArray("offers"), m.opt("fallbackId"));
        if (target == null || !target.optBoolean("enabled", true)) return null;
        newChain.put(target.opt("id"));

        int depth = tx.optInt("fallbackDepth", 0) + 1;
        // "Already recommended" is final, so there is nothing to wait for
        long delayMin = "recommended".equals(trigger) ? 0 : Math.max(0, cfg.optLong("delay", 0));
        boolean wait = delayMin > 0;
        long now = System.currentTimeMillis();
        String phone = tx.optString("phone");
        String note = "Fallback for " + offer.optString("name", "") + ": "
            + ("recommended".equals(trigger) ? "Already recommended" : "Purchase failed");
        String code = tx.optString("mpesaId", "");

        JSONObject fb = obj(
            "id", (code.isEmpty() ? "FB" : code) + "-FB" + depth + "-" + now,
            "mpesaId", code, "name", tx.optString("name"), "phone", phone,
            "account", tx.optString("account"), "messageType", tx.optString("messageType"),
            "blacklisted", false, "amount", tx.optDouble("amount", 0), "rawMessage", tx.optString("rawMessage"),
            "status", wait ? "Scheduled" : running(c) ? "Pending" : "Paused",
            "scheduledFor", wait ? (Object) (now + delayMin * 60000) : JSONObject.NULL,
            "offerId", target.opt("id"), "fallbackOf", JSONObject.NULL, "fixedOffer", true,
            "offerName", target.optString("name", ""),
            "ussd", EngineRules.fillPhone(target.optString("ussd", ""), phone),
            "cost", target.optDouble("safPrice", 0),
            "attempts", 0, "responses", new JSONArray().put(resp("-", note)), "createdAt", now,
            "isFallback", true, "fallbackDepth", depth, "fallbackChain", newChain,
            "fallbackNote", note, "fallbackTrigger", trigger, "fallbackFromId", tx.optString("id"),
            "fallbackFromName", offer.optString("name", ""), "fallbackNotify", m.optBoolean("notify", false),
            "fallbackPending", wait, "delayMin", delayMin, "engine", "native",
            "smsAt", tx.optLong("smsAt", tx.optLong("createdAt", now)),
            "cloudJobId", tx.optString("cloudJobId", ""), "sitelinkOrderId", tx.optString("sitelinkOrderId", ""),
            "autoRescheduled", !tx.optString("cloudJobId", "").isEmpty());
        add(c, fb);
        return fb;
    }

    // Scheduled transactions whose time has come become Pending (or Paused if automation is off)
    static void tick(Context ctx) {
        final Context c = ctx.getApplicationContext();
        if (!owns(c)) return;
        long now = System.currentTimeMillis();
        BotNative.tick(c);
        java.util.ArrayList<String> due = new java.util.ArrayList<>();
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !"Scheduled".equals(o.optString("status"))) continue;
                long at = o.optLong("scheduledFor", 0);
                if (at > 0 && at <= now) due.add(o.optString("id"));
            }
        }
     for (String id : due) {
    JSONObject r = row(c, id);
    if (r == null) continue;
    JSONObject rn = r.optJSONObject("renewal");
    long at = r.optLong("scheduledFor", 0);
    if (rn != null && !r.optBoolean("renewalNext", false)) {
        update(c, id, obj("renewalNext", true));
        spawnNextRenewal(c, r, rn);
    }
    if (rn != null && now - at > RENEW_GRACE_MS) { // missed by more than 6h: skipped, never bought late
        JSONArray rs = copyOf(r.optJSONArray("responses"));
        rs.put(resp("-", "Missed: the phone was not running at the renewal time."));
        update(c, id, obj("status", "Skipped", "scheduledFor", JSONObject.NULL, "responses", rs));
        continue;
    }
    update(c, id, obj("status", running(c) ? "Pending" : "Paused",
        "scheduledFor", JSONObject.NULL, "fallbackPending", false));
}
        pump(c);
    }

    // The native transactions, for the service's own portal sync (a copy)
    static JSONArray recent(Context c) {
        synchronized (LOCK) { return copyOf(load(c)); }
    }

    // Tokens left after native charges the app has not applied yet
    static long unitsLeft(Context c) { return effectiveUnits(c); }
// Paused payments (they arrived while automation was off): process them in the native queue, or skip them.
// The queue dials them in the order their SMS arrived.
static int pausedCount(Context c) {
    int n = 0;
    synchronized (LOCK) {
        JSONArray a = load(c);
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && "Paused".equals(o.optString("status"))) n++;
        }
    }
    return n;
}

static int resumePaused(Context c, boolean process) {
    java.util.ArrayList<String> ids = new java.util.ArrayList<>();
    synchronized (LOCK) {
        JSONArray a = load(c);
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && "Paused".equals(o.optString("status"))) ids.add(o.optString("id"));
        }
    }
    for (String id : ids) {
        update(c, id, obj("status", process ? "Pending" : "Skipped", "scheduledFor", JSONObject.NULL));
    }
    if (process && !ids.isEmpty()) pump(c);
    return ids.size();
}
    // The app hands over a transaction it made itself (Quick Dial, auto renewal, Retry, SMS older than the switch).
    // From here on only the native queue dials it. Returns "ok", "duplicate" or "error: ...".
    static String adopt(Context c, JSONObject tx) {
        String id = tx.optString("id", "");
        if (id.isEmpty()) return "error: the transaction has no id";
             setReleased(c, id, false);
        String code = tx.optString("mpesaId", "");
        boolean exists = false;
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                if (id.equals(o.optString("id"))) {
                    if ("Processing".equals(o.optString("status"))) return "ok"; // being dialed right now
                    exists = true;
                    break;
                }
            }
            // The same payment SMS was already taken by native: never make a second transaction
            if (!exists && !code.isEmpty() && !tx.optBoolean("isFallback", false)) {
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.optJSONObject(i);
                    if (o != null && code.equals(o.optString("mpesaId", ""))) return "duplicate";
                }
            }
            if (!exists) {
                try {
                    JSONObject row = new JSONObject(tx.toString());
                    row.put("engine", "native");
row.put("status", "Scheduled".equals(tx.optString("status")) && tx.optLong("scheduledFor", 0) > 0 ? "Scheduled" : "Pending");
                    if (id.startsWith("sl-") && row.optString("sitelinkOrderId", "").isEmpty()) {
                        row.put("sitelinkOrderId", id.substring(3));
                    }
                    if (row.optLong("smsAt", 0) <= 0) row.put("smsAt", row.optLong("createdAt", System.currentTimeMillis()));
                    if (row.optLong("rev", 0) <= 0) row.put("rev", 1);
                    a.put(row);
                    save(c, trimRows(a));
                } catch (Exception e) {
                    return "error: " + e.getMessage();
                }
            }
        }
        if (exists) { // a Retry of a row native already has
                      JSONObject old = row(c, id);
            if (old != null && "Completed".equals(old.optString("status"))) {
                diag(c, "adopt: " + id + " already completed, not dialed again");
                return "ok";
            }
            clearDialed(c, id);

            update(c, id, obj("status", "Pending", "engine", "native", "scheduledFor", JSONObject.NULL,
                "fallbackPending", false, "completedAt", JSONObject.NULL, "toppedUp", false, "needsTopUp", false));
        }
        pump(c);
        return "ok";
    }
    // The app is taking this transaction over (a retry or a release): the background engine lets go of it
    static void release(Context c, String id) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            java.util.LinkedHashSet<String> ids = new java.util.LinkedHashSet<>();
            ids.add(id);
            boolean grew = true;
            while (grew) {
                grew = false;
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.optJSONObject(i);
                    if (o != null && ids.contains(o.optString("fallbackFromId")) && ids.add(o.optString("id"))) grew = true;
                }
            }
            for (String one : ids) {
                setReleased(c, one, true);
                JSONObject o = row(c, one);
                if (o == null) continue;
                String s = o.optString("status");
                if ("Scheduled".equals(s) || "Paused".equals(s) || "Pending".equals(s)) {
                    update(c, one, obj("status", "Skipped", "scheduledFor", JSONObject.NULL, "fallbackPending", false,
                        "responses", new JSONArray().put(resp("-", "Handed over to the app."))));
                }
            }
        }
    }

    // The app has saved these transactions (id and the revision it saved). Only the revision is marked,
    // so a later change on this side makes the row count as unsaved again.
       // Marks saved rows as unsaved, so the app receives them again
    static void resync(Context c) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null || !saved(o)) continue;
                try { o.put("recovered", true); o.remove("appRev"); } catch (Exception ignored) { }
            }
            save(c, a);
        }
    }
    static void ack(Context c, JSONArray items) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            java.util.HashMap<String, Long> got = new java.util.HashMap<>();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it != null) got.put(it.optString("id"), it.optLong("rev", 0));
            }
            boolean changed = false;
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o == null) continue;
                Long r = got.get(o.optString("id"));
                if (r == null) continue;
                if (r >= o.optLong("rev", 1) && o.optLong("appRev", -1) < r) {
                    try { o.put("appRev", r); changed = true; } catch (Exception ignored) { }
                }
            }
            if (changed) save(c, a);
        }
    }

    // ---------- Jobs from the cloud (Connect reader -> backend -> this phone) ----------
    static boolean hasCloudJob(Context c, String jobId) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && jobId.equals(o.optString("cloudJobId", ""))) return true;
            }
            return false;
        }
    }

    // The phone always takes a cloud job; the queue itself decides whether it can dial it
    static String cloudBlocker(Context c) {
        return null;
    }

    static void note(Context c, String line) { diag(c, line); }

    static void logReply(Context c, String id, String text, String result) {
        synchronized (LOCK) {
            JSONObject r = row(c, id);
            if (r == null) return;
            JSONArray rs = copyOf(r.optJSONArray("responses"));
            rs.put(resp(result, text));
            update(c, id, obj("responses", rs));
        }
    }

    // Returns null when the transaction was created. Otherwise { result, message } to report back:
    // rejected = no offer here (the backend reassigns), unclear = the owner checks, failed = nothing was bought.
static String[] ingestCloud(Context c, String jobId, String code, double amount, String rawPhone) {
    return ingestCloud(c, jobId, code, amount, rawPhone, "", "");
}

static String[] ingestCloud(Context c, String jobId, String code, double amount, String rawPhone, String payerName) {
    return ingestCloud(c, jobId, code, amount, rawPhone, payerName, "");
}

static String[] ingestCloud(Context c, String jobId, String code, double amount, String rawPhone, String payerName, String paidAt) {
    return ingestCloud(c, jobId, code, amount, rawPhone, payerName, paidAt, "");
}

static String[] ingestCloud(Context c, String jobId, String code, double amount, String rawPhone, String payerName, String paidAt, String rawSms) {
    String clean = code == null ? "" : code.trim().toUpperCase(Locale.US);
    if (clean.isEmpty() || amount <= 0) return new String[] { "failed", "The job had no code or amount." };
    if (hasCode(c, clean)) {
        return new String[] { "unclear", "This payment code was already handled on this phone. Check the customer before retrying." };
    }
    EngineRules.Phone n = EngineRules.normalizePhone(rawPhone);
    String phone = n != null ? n.phone : (rawPhone == null ? "" : rawPhone.trim());
    if (phone.isEmpty()) return new String[] { "failed", "The job had no customer number." };

    JSONObject snap = EngineStore.snapshot(c);
    long now = System.currentTimeMillis();
    EngineRules.Pick hit = EngineRules.pickOffer(snap.optJSONArray("offers"), amount, now);
    if (hit == null) return new String[] { "rejected", "No offer for KES " + money(amount) + " on this phone." };
    JSONObject offer = hit.offer;
    boolean verified = offer.optBoolean("smart", false)
        || (offer.has("signature") && !offer.isNull("signature") && !Boolean.FALSE.equals(offer.opt("signature")))
        || offer.optBoolean("sigEnabled", false);

    JSONObject tx = obj(
        "id", clean + "-" + now, "mpesaId", clean, "name", payerName == null ? "" : payerName.trim(), "phone", phone,
        "account", "", "messageType", "direct", "blacklisted", false, "amount", amount,
        "rawMessage", rawSms == null || rawSms.trim().isEmpty() ? cloudText(clean, payerName, paidAt) : rawSms.trim(), "status", running(c) ? "Pending" : "Paused",
        "offerId", offer.opt("id"),
        "fallbackOf", hit.primary != null ? hit.primary.opt("id") : JSONObject.NULL,
        "offerName", offer.optString("name", ""),
        "ussd", EngineRules.fillPhone(offer.optString("ussd", ""), phone),
        "verified", verified, "cost", offer.optDouble("safPrice", 0),
        "attempts", 0, "responses", new JSONArray(), "createdAt", now,
        "engine", "native", "cloudJobId", jobId, "autoRescheduled", true);
    add(c, tx);
    pump(c);
    return null;
}

private static String cloudText(String code, String name, String paidAt) {
    String who = name == null || name.trim().isEmpty() ? "" : " \u00b7 " + name.trim();
    String when = paidAtText(paidAt);
    return "Cloud job\n" + code + who + (when.isEmpty() ? "" : "\n" + when);
}

// "2026-12-31T07:15:00+00:00" -> "31/12/26 10:15 AM" in the phone's time zone
private static String paidAtText(String iso) {
    if (iso == null || iso.length() < 19) return "";
    try {
        java.text.SimpleDateFormat in = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
        java.util.regex.Matcher z = Pattern.compile("[+-]\\d{2}(:?\\d{2})?$").matcher(iso);
        in.setTimeZone(java.util.TimeZone.getTimeZone(z.find() ? "GMT" + z.group() : "GMT"));
        Date d = in.parse(iso.substring(0, 19).replace(' ', 'T'));
        return new java.text.SimpleDateFormat("dd/MM/yy h:mm a", Locale.US).format(d);
    } catch (Exception e) {
        return "";
    }
}
static JSONObject exportForMove(Context c) {
    return obj("chargesTotal", sp(c).getLong("chargesTotal", 0), "dialed", sp(c).getString("dialed", "|"));
}

static void importFromMove(Context c, long charges, String dialed) {
    sp(c).edit().putLong("chargesTotal", charges).putString("dialed", dialed).commit();
}

// null = done, otherwise why this phone cannot log out yet
static String signOutPhone(Context c) {
    synchronized (LOCK) {
        JSONArray a = load(c);
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o == null) continue;
            String s = o.optString("status");
            if ("Pending".equals(s) || "Processing".equals(s)) return "A payment is still being processed.";
            if (owns(c) && !saved(o)) return "Still saving transactions. Try again in a few seconds.";
        }
        setRunning(c, false);
        setOwner(c, false);
        save(c, new JSONArray());
        return null;
    }
}
    // A copy of one row, or null
    private static JSONObject row(Context c, String id) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && id.equals(o.optString("id"))) {
                    try { return new JSONObject(o.toString()); } catch (Exception e) { return o; }
                }
            }
            return null;
        }
    }

    // A transaction for ONE offer and phone (Quick Dial, auto renewal). Built from the service's own offer copy.
    // Safe to call twice with the same id. Returns "ok", "duplicate" or "error: reason".
    static String createDirect(Context c, JSONObject req) {
        long now = System.currentTimeMillis();
        String raw = req.optString("phone", "").trim();
        EngineRules.Phone n = EngineRules.normalizePhone(raw);
        String phone = n != null ? n.phone : raw;
        if (phone.isEmpty()) return "error: The order had no customer number.";
        JSONObject offer = findOffer(EngineStore.snapshot(c).optJSONArray("offers"), req.opt("offerId"));
        if (offer == null) return "error: That offer is not on this phone. Open Settings and check that it matches.";
        String id = req.optString("id", "");
        if (id.isEmpty()) id = "QD-" + now + "-" + Integer.toString((int) (Math.random() * 46656), 36);

        long at = req.optLong("scheduledFor", 0);
        JSONObject renewal = req.optJSONObject("renewal");
        boolean sched = at > 0 && (at > now || renewal != null); // a renewal always passes through tick(), which applies the grace rule
        String status = sched ? "Scheduled" : running(c) ? "Pending" : "Paused";
        double amount = req.optDouble("amount", 0);
        if (amount <= 0) amount = offer.optDouble("price", 0);
        boolean verified = offer.optBoolean("smart", false)
            || (offer.has("signature") && !offer.isNull("signature") && !Boolean.FALSE.equals(offer.opt("signature")))
            || offer.optBoolean("sigEnabled", false);
        JSONArray rs = new JSONArray();
        if (renewal != null) rs.put(resp("-", "Auto renewal, day " + renewal.optInt("day", 1) + " of " + renewal.optInt("of", 1)));

        JSONObject tx = obj(
            "id", id, "mpesaId", "", "name", req.optString("name", "").trim(), "phone", phone,
            "account", "", "messageType", "direct", "blacklisted", false, "amount", amount,
            "rawMessage", "", "status", status,
            "scheduledFor", sched ? (Object) at : JSONObject.NULL,
            "offerId", offer.opt("id"), "fallbackOf", JSONObject.NULL, "fixedOffer", true,
            "offerName", offer.optString("name", ""),
            "ussd", EngineRules.fillPhone(offer.optString("ussd", ""), phone),
            "verified", verified, "cost", offer.optDouble("safPrice", 0),
            "attempts", 0, "responses", rs, "createdAt", now, "smsAt", sched ? at : now,
            "engine", "native", "source", req.optString("source", "quickdial"));
        try {
            String label = req.optString("label", "");
            if (!label.isEmpty()) tx.put("label", label);
            if (renewal != null) tx.put("renewal", new JSONObject(renewal.toString()));
            if (id.startsWith("sl-")) tx.put("sitelinkOrderId", id.substring(3));
        } catch (Exception ignored) { }

        synchronized (LOCK) { // check and add under one lock, so two callers can never both create it
            JSONArray a = load(c);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && id.equals(o.optString("id"))) return "duplicate";
            }
            add(c, tx);
        }
        if ("Pending".equals(status)) pump(c);
        return "ok";
    }

    // Retry on ANY status. "missing" = native never had this row, so the app adopts it instead.
    static String retry(Context c, String id) {
        JSONObject r = row(c, id);
        if (r == null) return "missing";
        if ("Processing".equals(r.optString("status"))) return "ok";
              setReleased(c, id, false);
        clearDialed(c, id);
        update(c, id, obj("status", "Pending", "scheduledFor", JSONObject.NULL, "fallbackPending", false,
            "completedAt", JSONObject.NULL, "outcome", JSONObject.NULL, "failedRetries", 0, "toppedUp", false, "needsTopUp", false,
            "verify", JSONObject.NULL, "verifySince", JSONObject.NULL, "sorryAt", JSONObject.NULL));
        pump(c);
        return "ok";
    }

    static String reschedule(Context c, String id, long at) {
        JSONObject rr = row(c, id);
if (rr == null) return "missing";
if ("Processing".equals(rr.optString("status"))) return "ok";
          setReleased(c, id, false);
clearDialed(c, id);
update(c, id, obj("status", "Scheduled", "scheduledFor", at, "engine", "native", "fallbackPending", false));
        return "ok";
    }

    // The next day of an auto renewal. The id is fixed, so a second call can never double it.
    private static void spawnNextRenewal(Context c, JSONObject r, JSONObject rn) {
        try {
            int day = rn.optInt("day", 1), of = rn.optInt("of", 1);
            long start = rn.optLong("startAtMs", 0);
            if (day >= of || start <= 0) return;
            Calendar cal = Calendar.getInstance();
            cal.setTimeInMillis(start);
            cal.add(Calendar.DAY_OF_YEAR, day); // same clock time, one day later per step
            JSONObject next = new JSONObject(rn.toString());
            next.put("day", day + 1);
            createDirect(c, obj("id", "RN-" + rn.optString("id") + "-d" + (day + 1), "offerId", rn.opt("offerId"),
                "phone", r.optString("phone"), "scheduledFor", cal.getTimeInMillis(), "renewal", next, "source", "renewal"));
        } catch (Exception e) {
            Log.e(TAG, "next renewal", e);
        }
    }
    private static void failNow(Context c, String id, String label, String text) {
        update(c, id, obj("status", "Failed", "completedAt", System.currentTimeMillis(),
            "responses", new JSONArray().put(resp("-", text))));
        Notifier.alert(c, "failed", "Failed: " + label, text);
    }
}
