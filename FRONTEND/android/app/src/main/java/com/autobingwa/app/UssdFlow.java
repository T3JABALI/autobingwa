package com.autobingwa.app;

import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.regex.Matcher;
import android.content.SharedPreferences;

public class UssdFlow {
    private static final String TAG = "AutoBingwa";
    private static final Object LOCK = new Object();

    // Express: the whole code goes out in one request and the answer comes back without any dialog.
    public static volatile boolean express = true;

    // Quick Bingwa: for *180* offers, everything BEFORE the phone number goes out with the first dial,
    // so the first screen the dialer shows is the phone number prompt. With a signature, the steps after the phone number are still checked.
    public static volatile boolean chainToPhone = false;
    // ---------- USSD Settings page (set by apply) ----------
    public static volatile long executionDelayMs = 0;
    public static volatile long initialDialDelayMs = 0;
    public static volatile long failureCheckDelayMs = 50;
    public static volatile long cleanupDelayMs = 100;

    public static void apply(JSONObject u) {
        if (u == null) return;
        executionDelayMs = Math.max(0, u.optLong("executionDelayMs", 0));
        initialDialDelayMs = Math.max(0, u.optLong("initialDialDelayMs", 0));
        failureCheckDelayMs = Math.max(0, u.optLong("failureCheckDelayMs", 50));
        cleanupDelayMs = Math.max(0, u.optLong("cleanupDelayMs", 100));
        chainToPhone = u.optBoolean("fasten", false); // only used for *180 offers, see run()
        UssdAccessibilityService.configure(u);
        Log.d(TAG, "USSD settings applied: chainToPhone=" + chainToPhone + " execDelay=" + executionDelayMs
            + " dialDelay=" + initialDialDelayMs);
    }

    private static void nap(long ms) {
        if (ms <= 0) return;
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
    // True while a USSD run is in progress. The app never comes forward or goes back during this time.
    public static volatile boolean busy = false;
       public static volatile long lastRunEnd = 0;
        public static void waitForDial(long maxMs) {
        long end = System.currentTimeMillis() + maxMs;
        while (busy && System.currentTimeMillis() < end) {
            try { Thread.sleep(500); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); return; }
        }
    }
       public static boolean awaitIdle(long ms) {
        try {
            if (GATE.tryAcquire(ms, TimeUnit.MILLISECONDS)) { GATE.release(); return true; }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return false;
    }
    // True when the run ended with a menu still open on the network (cancelled mid-flow)
    private static volatile boolean lastLive = false;
        private static volatile boolean lastStepSent = false;
            public interface SoldCheck { boolean soldWithin(long ms); }
    public static volatile SoldCheck soldCheck;
    // ---------- weak network settings ----------
    // How many times a run may be dialed AGAIN when the network dropped it before the last step was sent.
    // Dialing again is only ever done while nothing has been bought.
    public static volatile int redials = 1;
    // False = never dial or send again on our own. The native engine sets this per payment.
    public static volatile boolean allowRetry = true;
    public static volatile boolean checkDial = false;
    public static volatile boolean menuMoved = false;
    // Express: how many extra tries when the network refuses the request
    public static volatile int expressRetries = 1;
    // If Express keeps being refused, finish the purchase through the dialer window instead
    public static volatile boolean dialogAfterExpress = true;
    // A run may take at least this long in total, so a weak network has time to recover
    public static volatile long minBudgetMs = 75000;
    // Before the last step nothing is bought yet. If the phone shows "USSD code running" but no
    // next screen comes for this long, drop the session and dial again.
    public static volatile long progressStallMs = 15000;
    // The network refused or dropped the request (checked on any screen BEFORE the last step is sent)
    private static final Pattern TRANSIENT = Pattern.compile(
        "connection problem|invalid mmi|network (error|busy|unavailable)|unable to connect"
        + "|service (is )?(temporarily )?unavailable|temporarily unavailable|try again later"
        + "|ussd busy|timed? ?out|no service", Pattern.CASE_INSENSITIVE);

    // Express replies: only the phone's own "network refused it" messages count, nothing else
    private static final Pattern NET_DROP = Pattern.compile("connection problem|invalid mmi", Pattern.CASE_INSENSITIVE);

    private static final Pattern SOLD_SCREEN = Pattern.compile(
        "successfully\\s+(?:recommended|purchased|bought)|recommendation\\s+for\\s+\\S+\\s+submitted\\s+successfully",
        Pattern.CASE_INSENSITIVE);



    private static final class Step {
        String status = "error";
        String message = "";
        boolean safeRedial = false; // the last step was NOT sent, so nothing was bought and dialing again is safe
        boolean slowNet = false;    // the network is weak: wait longer before dialing again
        String retryNote = "";
    }

    private static PhoneAccountHandle handleForSlot(Context ctx, int slot) {
        try {
            SubscriptionManager sm = ctx.getSystemService(SubscriptionManager.class);
            SubscriptionInfo info = sm.getActiveSubscriptionInfoForSimSlotIndex(slot);
            if (info == null) return null;
            TelecomManager tc = ctx.getSystemService(TelecomManager.class);
            TelephonyManager tm = ctx.getSystemService(TelephonyManager.class);
            int wanted = info.getSubscriptionId();
            // 1) Android's own link between a calling account and a SIM, checked on every account first
            if (Build.VERSION.SDK_INT >= 30) {
                for (PhoneAccountHandle h : tc.getCallCapablePhoneAccounts()) {
                    if (tm.getSubscriptionId(h) == wanted) return h;
                }
            }
            // 2) older phones: the account id is the subscription id, or starts with the SIM serial number
            String icc = info.getIccId();
            for (PhoneAccountHandle h : tc.getCallCapablePhoneAccounts()) {
                String id = h.getId() == null ? "" : h.getId();
                if (id.equals(String.valueOf(wanted))) return h;
                if (icc != null && !icc.isEmpty() && id.startsWith(icc)) return h;
            }
        } catch (SecurityException e) {
            // no permission to read the SIMs
        }
        return null;
    }

    // Shown on the transaction, so you can see which SIM was used
    private static String simName(Context ctx, int slot) {
        try {
            SubscriptionManager sm = ctx.getSystemService(SubscriptionManager.class);
            SubscriptionInfo info = sm.getActiveSubscriptionInfoForSimSlotIndex(slot);
            if (info == null) return "SIM " + (slot + 1) + " (no SIM found)";
            return "SIM " + (slot + 1) + " (" + info.getCarrierName() + ")";
        } catch (SecurityException e) {
            return "SIM " + (slot + 1);
        }
    }
private static String simMap(Context ctx, int slot) {
    StringBuilder sb = new StringBuilder("SIM map: wanted SIM " + (slot + 1));
    try {
        SubscriptionManager sm = ctx.getSystemService(SubscriptionManager.class);
        for (SubscriptionInfo i : sm.getActiveSubscriptionInfoList()) {
            sb.append(" | SIM ").append(i.getSimSlotIndex() + 1)
              .append(" sub=").append(i.getSubscriptionId())
              .append(' ').append(i.getCarrierName());
        }
        TelecomManager tc = ctx.getSystemService(TelecomManager.class);
        TelephonyManager tm = ctx.getSystemService(TelephonyManager.class);
        PhoneAccountHandle chosen = handleForSlot(ctx, slot);
        for (PhoneAccountHandle h : tc.getCallCapablePhoneAccounts()) {
            String id = String.valueOf(h.getId());
            sb.append(" | account ..").append(id.substring(Math.max(0, id.length() - 4)));
            if (Build.VERSION.SDK_INT >= 30) sb.append(" sub=").append(tm.getSubscriptionId(h));
            if (h.equals(chosen)) sb.append(" CHOSEN");
        }
    } catch (Exception e) {
        sb.append(" | error: ").append(e);
    }
    return sb.toString();
}
    private static void dial(Context ctx, int slot, String code) {
                Log.d(TAG, "TIMING dialing " + code);
        TelecomManager tc = ctx.getSystemService(TelecomManager.class);
        Bundle extras = new Bundle();
        PhoneAccountHandle h = handleForSlot(ctx, slot);
      Log.d(TAG, simMap(ctx, slot));
        if (h != null) extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, h);
        tc.placeCall(Uri.parse("tel:" + Uri.encode(code)), extras);
    }

    private static void add(JSArray list, String input, String text) {
        JSObject o = new JSObject();
        o.put("input", input);
        o.put("text", text);
        list.put(o);
    }

    // *180#  +  5,2,0712345678,1,1   ->   *180*5*2*0712345678*1*1#
    public static String expressCode(String first, String[] steps) {
        String base = first.trim();
        if (base.endsWith("#")) base = base.substring(0, base.length() - 1);
        StringBuilder sb = new StringBuilder(base);
        for (String s : steps) sb.append('*').append(s.trim());
        return sb.append('#').toString();
    }

    // Returns null when NOTHING was sent (not supported / no permission), so the dialog route can take over.
    // Once the request has gone out and an answer (or a hang) came back, the result is final here.
    private static JSObject runExpress(Context ctx, int slot, String first, String[] steps, long totalMs) {
        final String ussd = expressCode(first, steps);
        TelephonyManager tm;
        try {
            tm = ctx.getSystemService(TelephonyManager.class);
            SubscriptionManager sm = ctx.getSystemService(SubscriptionManager.class);
            SubscriptionInfo info = sm.getActiveSubscriptionInfoForSimSlotIndex(slot);
            if (info != null) tm = tm.createForSubscriptionId(info.getSubscriptionId());
        } catch (Exception e) {
            Log.d(TAG, "express: could not pick the SIM: " + e);
            return null;
        }

        final CountDownLatch latch = new CountDownLatch(1);
        final String[] reply = { null };
        final int[] failure = { 0 };
        nap(initialDialDelayMs);
        final long sentAt = System.currentTimeMillis();
        try {
            tm.sendUssdRequest(ussd, new TelephonyManager.UssdResponseCallback() {
                @Override
                public void onReceiveUssdResponse(TelephonyManager t, String request, CharSequence response) {
                    reply[0] = String.valueOf(response);
                    latch.countDown();
                }

                @Override
                public void onReceiveUssdResponseFailed(TelephonyManager t, String request, int failureCode) {
                    failure[0] = failureCode;
                    latch.countDown();
                }
            }, new Handler(Looper.getMainLooper()));
        } catch (SecurityException e) {
            Log.d(TAG, "express: no permission, using the dialog route: " + e);
            return null;
        } catch (Exception e) {
            Log.d(TAG, "express: not available, using the dialog route: " + e);
            return null;
        }
        Log.d(TAG, "express sent: " + ussd);

        JSArray responses = new JSArray();
        String status;
        String message = "";
        try {
            boolean got = latch.await(totalMs, TimeUnit.MILLISECONDS);
            if (!got) {
                status = "no_reply";
                message = "Express request was sent but no answer came back. Check the confirmation SMS before retrying.";
            } else if (reply[0] != null) {
                status = "complete";
                add(responses, ussd, reply[0]);
            } else {
                status = "error";
                message = "Express request failed (code " + failure[0] + "). Check the confirmation SMS before retrying.";
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            status = "no_reply";
            message = "Express request was interrupted after sending. Check the confirmation SMS.";
        }
        if ("error".equals(status) && (failure[0] == -1 || failure[0] == -2)) {
            SoldCheck check = soldCheck;
            String phone = steps.length == 0 ? "" : steps[phoneStepIndex(steps)].trim();
            boolean validPhone = PHONE_STEP.matcher(phone).matches();
            String shown = "";
            boolean popupSold = false;
            long until = System.currentTimeMillis() + 2000;
            while (System.currentTimeMillis() < until) {
                UssdAccessibilityService s = UssdAccessibilityService.instance;
                if (s != null && s.ussdDialogShowing()) {
                    shown = String.valueOf(s.currentText());
                    popupSold = validPhone && shown.contains(phone) && SOLD_SCREEN.matcher(shown).find();
                    if (popupSold) break;
                }
                if (check != null && check.soldWithin(0)) break; // the SMS got here first
                nap(300);
            }
            if (popupSold) {
                status = "complete"; // the window itself says it sold
                message = "";
                add(responses, ussd, shown);
                failure[0] = 0;
            } else {
                status = "no_reply"; // may have sold, so never send again
                message = "Express gave no clear result. Check the confirmation SMS before retrying.";
                failure[0] = 0;
            }
        }
        Log.d(TAG, "express done: " + status + " in " + (System.currentTimeMillis() - sentAt) + "ms " + message);
        JSObject out = new JSObject();
        out.put("status", status);
        out.put("message", message);
        out.put("responses", responses);
        out.put("code", failure[0]);
        return out;
    }
    // ---------- Remembering which SIM refuses Express ----------
    private static final String PREFS = "autobingwa_ussd";
    private static final int BLOCK_AFTER = 4;               // refused runs in a row before Express is skipped
    private static final long REPROBE_MS = 10L * 60000;     // try Express again after this long
// After the LAST step is sent: wait this long for silence, then at most this much longer if the phone shows "USSD code running"
private static final long FINAL_SILENCE_MS = 10_000;
private static final long FINAL_EXTRA_MS = 10_000;
    private static boolean skipExpress(Context ctx, int slot) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (sp.getInt("refused" + slot, 0) < BLOCK_AFTER) return false;
        return System.currentTimeMillis() - sp.getLong("refusedAt" + slot, 0) < REPROBE_MS;
    }

    private static void noteExpress(Context ctx, int slot, boolean refused) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = sp.edit();
        if (refused) {
            ed.putInt("refused" + slot, sp.getInt("refused" + slot, 0) + 1);
            ed.putLong("refusedAt" + slot, System.currentTimeMillis());
        } else {
            ed.putInt("refused" + slot, 0);
        }
        ed.apply();
    }

    // ---------- Quick Bingwa chain: pause after a miss ----------
    // After the chained dial misses the phone number screen, this many Bingwa (*180) purchases
    // are dialed step by step before chaining is tried again.
    private static final int CHAIN_SKIP_RUNS = 3;

    private static int chainSkipLeft(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt("chainSkip", 0);
    }

    private static void setChainSkip(Context ctx, int n) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt("chainSkip", Math.max(0, n)).apply();
    }

    // True when the phone refused the Express request outright (not a real answer, not a hang).
    // A reply that arrived, even "connection problem", may mean the purchase went through, so it is never a refusal.
    private static boolean isExpressRefusal(JSObject r) {
        if ("error".equals(r.optString("status", ""))) {
            int c = r.optInt("code", 0);
            return c == -1 || c == -2;
        }
        return false; // complete or no_reply: never sent again
    }

    // Express with patience: a refused request is sent again after a short, growing pause
    private static JSObject runExpressResilient(Context ctx, int slot, String first, String[] steps,
                                                long totalMs, long budgetMs, long started) {
        JSObject last = null;
        long pause = 1500;
        for (int a = 0; a <= (allowRetry ? expressRetries : 0); a++) {
            if (a > 0) {
                if (budgetMs - (System.currentTimeMillis() - started) < 10000) break;
                Log.d(TAG, "express refused, sending again (" + (a + 1) + ")");
                try {
                    Thread.sleep(pause);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
                pause = Math.min(pause * 2, 8000);
            }
            JSObject r = runExpress(ctx, slot, first, steps, totalMs);
            if (r == null) return last;
            last = r;
            if (!isExpressRefusal(r)) return r;
        }
        return last;
    }

    private static UssdAccessibilityService.Dialog poll(long ms) throws InterruptedException {
        return UssdAccessibilityService.events.poll(ms, TimeUnit.MILLISECONDS);
    }
    private static final Pattern MENU_LINE = Pattern.compile("^(\\d{1,2})(?:\\s*[:.)\\-]\\s*|\\s+)(.+)$");

    // True when the screen lists an option with this number ("5:Bingwa Sokoni", "3. 250MBs")
    private static boolean menuHasOption(String screen, String n) {
        for (String[] o : SigMatch.parseMenu(String.valueOf(screen))) {
            if (o[0].equals(n)) return true;
        }
        return false;
    }

    private static final Pattern PHONE_STEP = Pattern.compile("^(?:\\+?254|0)?[17]\\d{8}$");

    // Index of the step that is the customer's phone number (0 if there is none)
    private static int phoneStepIndex(String[] steps) {
        for (int i = 0; i < steps.length; i++) {
            if (PHONE_STEP.matcher(steps[i].trim()).matches()) return i;
        }
        return 0;
    }

    // How many lines on the screen look like menu options ("1. Daily", "5:Bingwa Sokoni")
    private static int menuLineCount(String screen) {
        int n = 0;
        for (String line : String.valueOf(screen).split("\n")) {
            if (MENU_LINE.matcher(line.trim()).find()) n++;
        }
        return n;
    }

    private static final Pattern STALE_FIRST = Pattern.compile("invalid choice|try again", Pattern.CASE_INSENSITIVE);
      private static final Pattern PROGRESS = Pattern.compile(
        "^((initiated ussd session|ussd code running|running ussd code|ussd running|running|please wait|loading|sending request|sending|connecting)[\\s.\\u2026]*)+$", Pattern.CASE_INSENSITIVE);
    // A "working on it" dialog: no menu, no input, short text. It is not a reply.
    private static boolean isProgress(UssdAccessibilityService.Dialog d) {
        return d != null && !d.hasInput && d.text != null && d.text.length() < 80
            && menuLineCount(d.text) == 0 && PROGRESS.matcher(d.text).find();
    }
    // Closes any USSD window still open from an earlier run, and waits until it is really gone
    private static void clearStaleWindow(Context ctx, boolean afterFailure) {
        UssdAccessibilityService s = UssdAccessibilityService.instance;
        if (s == null) return;
        boolean open = s.ussdDialogShowing();
        if (open) {
            EngineCore.onLateScreen(ctx.getApplicationContext(), s.currentText(), false);
            s.closeAll();
        }
        // Wait only when a window really was open, or when the last try just failed (the network session needs a moment).
      if (open || afterFailure) nap(afterFailure ? 500 : 250);
    }

    // Is this the screen the code expects first? Works for signatures and for any code (*188, *180, ...)
    private static boolean firstScreenOk(String text, JSONArray sig, String[] steps, boolean chained) {
        if (STALE_FIRST.matcher(text).find()) return false;
        if (chained || steps.length == 0) return true;
        if (sig != null) {
            JSONObject st = sig.optJSONObject(0);
            if (st != null && "menu".equals(st.optString("kind"))) {
                return SigMatch.pick(st.optString("label"), text) != null;
            }
            return true;
        }
        String want = steps[0].trim();
        boolean needsOption = want.matches("\\d{1,2}") && !want.equals("0") && !want.equals("00");
        if (!needsOption) return true;
        return menuLineCount(text) >= 2 && menuHasOption(text, want);
    }
    // After sending a MIDDLE step, wait for the next screen. If it comes, it is returned straight away.
    // If nothing comes for 4 seconds and the SAME menu is still showing, the send did not go through,
    // so send again (at most twice).
    private static UssdAccessibilityService.Dialog resendIfStuck(String menuText, String value) throws InterruptedException {
        UssdAccessibilityService s = UssdAccessibilityService.instance;
        for (int r = 0; r < 2 && s != null; r++) {
            UssdAccessibilityService.Dialog d = poll(4000);
            if (d != null) return d;
            // the phone is still working on it ("USSD code running"): that is not a stuck menu
            if (UssdAccessibilityService.sawProgress()) return null;
            if (!menuText.equals(s.currentText())) return null;
            Log.d(TAG, "Same menu still on screen, sending '" + value + "' again (" + (r + 1) + ")");
            s.typeAndSend(value);
        }
        return null;
    }

 

    // One pass through the dialog route. With a signature, each menu option is found by its text.
    private static Step interactiveOnce(Context ctx, int slot, String first, String[] steps, long stepMs,
                                        long keyDelayMs, long budgetMs, long started, JSArray responses,
                                        JSONArray sig, boolean learn, boolean chained)
            throws InterruptedException {
        Step r = new Step();
        if (UssdAccessibilityService.instance == null) {
            r.message = "Turn on the AutoBingwa accessibility service first";
            return r;
        }
        if (sig != null && sig.length() != steps.length) {
            r.status = "sig_mismatch";
            r.message = "The saved signature does not match this USSD code. Learn the signature again.";
            return r;
        }
        // On a dual-SIM phone, never fall back to the default SIM: that could spend the wrong SIM's airtime
        if (handleForSlot(ctx, slot) == null) {
            try {
                SubscriptionManager sm0 = ctx.getSystemService(SubscriptionManager.class);
                if (sm0 != null && sm0.getActiveSubscriptionInfoCount() > 1) {
                    r.status = "error";
                    r.message = "Could not select SIM " + (slot + 1) + " for the dialer, so nothing was dialed. Use Express mode or check the SIM setting.";
                    return r;
                }
            } catch (SecurityException e) {
                // carry on with the default SIM
            }
        }
        nap(initialDialDelayMs);
        UssdAccessibilityService.events.clear();
        add(responses, "-", "Dialing " + first + " on " + simName(ctx, slot)
            + (handleForSlot(ctx, slot) == null ? ", phone default used" : ""));
    add(responses, "-", simMap(ctx, slot));
            dial(ctx, slot, first);
                if (steps.length == 0) lastStepSent = true;
        String sent = first;
        r.status = "complete";
        UssdAccessibilityService.Dialog carry = null; // a screen already received while checking the last send
        String answered = null; // the menu we last typed into
        long sentAt = System.currentTimeMillis();
        for (int i = 0; i <= steps.length; i++) {
            boolean afterLast = i == steps.length;
            // While the last step has not been sent, nothing can have been bought, so dialing again is safe
            boolean beforeLast = !afterLast;
            long left = budgetMs - (System.currentTimeMillis() - started);
            long base = afterLast ? FINAL_SILENCE_MS : (i == 0 ? Math.min(stepMs, 12000) : stepMs);
// hard deadline for the final screen, counted from the moment the last step was sent
long capEnd = afterLast ? sentAt + FINAL_SILENCE_MS + FINAL_EXTRA_MS : Long.MAX_VALUE;
            long wait = afterLast ? base : Math.min(base, Math.max(left, 1000));
            UssdAccessibilityService.Dialog d = carry != null ? carry : poll(wait);
            carry = null;

            // Weak network: the phone still shows "USSD code running", so the request is alive. Keep waiting.
            if (d == null && UssdAccessibilityService.sawProgress()) {
                long hard = afterLast ? Long.MAX_VALUE : started + budgetMs;
                long patience = Math.min(capEnd, System.currentTimeMillis()
    + (beforeLast ? Math.min(base * 2, progressStallMs) : base * 2));
                while (d == null && UssdAccessibilityService.sawProgress()
                        && System.currentTimeMillis() < Math.min(patience, hard)) {
                    d = poll(300);
                }
            }
            // A progress dialog is not an answer: keep waiting for the real screen
            while (isProgress(d)) {
                Log.d(TAG, "progress screen, waiting for the real one: " + d.text.replace('\n', ' '));
                  long hardEnd = afterLast ? Long.MAX_VALUE : started + budgetMs;
   long until = Math.min(Math.min(System.currentTimeMillis()
    + (beforeLast ? Math.max(progressStallMs, base) : base * 2), hardEnd), capEnd);
                 
                UssdAccessibilityService.Dialog nx = null;
                while (nx == null && System.currentTimeMillis() < until) nx = poll(300);
                d = nx; // null falls into the existing timeout handling below
            }
            // The menu we already answered is not the next screen
            long fresh = Math.min(System.currentTimeMillis() + wait, capEnd);
            while (d != null && answered != null
                    && (isProgress(d) || (d.hasInput && d.text.equals(answered)))) {
                d = null;
                while (d == null && System.currentTimeMillis() < fresh) d = poll(300);
            }
            if (d == null) {
                r.status = afterLast ? "no_reply" : "timeout";
                if (afterLast && UssdAccessibilityService.sawProgress()) {
                    r.message = "The last step '" + sent + "' was sent. The phone showed 'USSD code running' but no final message. Check the confirmation SMS.";
                } else if (afterLast) {
                    r.message = "No reply from the network after sending '" + sent + "'. Check the confirmation SMS.";
                } else {
                    r.message = "No reply from the network after sending '" + sent + "' (windows seen: " + UssdAccessibilityService.lastListed + ")";
                    r.safeRedial = beforeLast;
                    r.slowNet = true;
                    r.retryNote = "No reply from the network (weak signal). Nothing was bought. Dialing again";
                }
                return r;
            }
            // A "sold" message before our last step belongs to an earlier payment
            if (!afterLast && SOLD_SCREEN.matcher(d.text).find()) {
                EngineCore.onLateScreen(ctx.getApplicationContext(), d.text, false);
                UssdAccessibilityService old = UssdAccessibilityService.instance;
                if (old != null) old.closeAll();
                nap(500);
                r.status = "ended_early";
                r.safeRedial = true; // the last step was not sent, so nothing was bought
                r.retryNote = "Closed an old USSD window. Dialing again";
                r.message = "An old USSD window was in the way. Nothing was bought.";
                return r;
            }
            Log.d(TAG, "TIMING screen " + i + " came back " + (System.currentTimeMillis() - sentAt) + "ms after sending '" + sent + "'");
          
add(responses, sent, d.text);
            lastLive = d.hasInput && i < steps.length; // a menu is open before the last step: cancelling it leaves a live session
            if (!d.hasInput) {
                if (beforeLast && (i == 0 || TRANSIENT.matcher(d.text).find())) {
                    // The network refused or dropped the session before the last step. Nothing was bought.
                    r.status = "ended_early";
                    r.safeRedial = true;
                    r.slowNet = true;
                    r.message = d.text.replace('\n', ' ').trim();
                    r.retryNote = "The network dropped the session ('" + d.text.replace('\n', ' ').trim() + "'). Waiting, then dialing again";
                    return r;
                }
                if (i < steps.length) r.status = "ended_early";
                return r;
            }
            if (i == steps.length) {
                r.message = "Menu still open after the last step";
                return r;
            }
            // First screen of a fresh dial: it must be the real menu, not a leftover or a different menu.
            // Nothing has been typed yet, so dialing again is safe.
            if (i == 0 && !firstScreenOk(d.text, sig, steps, chained)) {
                Log.d(TAG, "first screen is not the expected menu: " + d.text.replace('\n', ' '));
                // The real menu may still be arriving behind a stale window: give it 3 seconds
                UssdAccessibilityService.Dialog better = null;
                long until = System.currentTimeMillis() + (STALE_FIRST.matcher(d.text).find() ? 0 : 3000);
                while (System.currentTimeMillis() < until) {
                    UssdAccessibilityService.Dialog n = poll(300);
                    if (n != null && !n.text.equals(d.text)) { better = n; break; }
                }
                if (better != null && firstScreenOk(better.text, sig, steps, chained)) {
                    d = better;
                    add(responses, "-", d.text);
                } else {
                    r.status = "ended_early";
                    r.safeRedial = true;   // nothing typed, nothing bought
                    r.slowNet = false;     // a cancelled leftover session ends at once, no long wait needed
                                     UssdAccessibilityService s1 = UssdAccessibilityService.instance;
                    if (s1 != null) s1.closeAll();   // cancel the leftover session right now
                    nap(300);
                    r.retryNote = "The first screen was not the expected menu (an old or wrong window). Nothing was typed. Dialing again";
                    r.message = "The first screen was not the expected menu. Nothing was typed or bought.";
                    return r;
                }
            }
                        // Mid-flow "Invalid choice" means the last value was refused. Typing the next step here would send wrong input.
            if (i > 0 && STALE_FIRST.matcher(d.text).find()) {
                r.status = "ended_early";
                r.safeRedial = true;   // the purchase step was not sent yet
                r.slowNet = true;
                r.retryNote = "The network said 'Invalid choice' at step " + (i + 1) + ". Nothing more was typed. Dialing again";
                r.message = "The network refused an earlier step ('Invalid choice'). Nothing more was typed or bought.";
                return r;
            }
            // Chained dial: the first screen must be the phone number prompt, not a menu.
            if (chained && i == 0 && menuLineCount(d.text) >= 2) {
                r.status = "wrong_path";
                r.safeRedial = true; // only menus were opened: nothing was typed or bought
                r.retryNote = "The chained dial landed on a menu. Nothing was typed. Dialing again";
                r.message = "The chained dial landed on a menu, not the phone number prompt. Nothing was typed or bought. Check the USSD path.";
                return r;
            }

            // What to type: the saved number, or the number the saved option has NOW
            String value = steps[i];
            if (sig != null) {
                JSONObject st = sig.optJSONObject(i);
                if (st != null && "menu".equals(st.optString("kind"))) {
                    String pick = SigMatch.pick(st.optString("label"), d.text);
                    if (pick == null) {
                        r.status = "sig_mismatch";
                        r.message = "Step " + (i + 1) + ": could not find '" + st.optString("label")
                            + "' in the menu. Nothing was bought. Learn the signature again.";
                        r.safeRedial = i < steps.length - 1; // the purchase step has not been sent yet
                        r.retryNote = "The menu did not match the saved signature. Nothing was bought. Dialing again";
                        return r; // nothing was sent for this step
                    }
                    if (!pick.equals(steps[i].trim())) {
                        menuMoved = true;
                        Log.d(TAG, "menu moved at step " + (i + 1) + ": now option " + pick);
                    }
                    value = pick;
                }
            }
            // Learning: if this menu step's number is not on the screen, the path is wrong. Stop, type nothing.
            if (learn && sig == null && value.matches("\\d{1,2}") && !value.equals("0") && !value.equals("00")
                    && !menuHasOption(d.text, value)) {
                r.status = "wrong_path";
                r.message = "Step " + (i + 1) + ": option " + value + " is not on the screen. Nothing was typed. Check the USSD code, then learn again.";
                return r;
            }
                        // Never type an option number that this menu does not show
            if (sig == null && value.matches("\\d{1,2}") && !value.equals("0") && !value.equals("00")
                    && menuLineCount(d.text) >= 2 && !menuHasOption(d.text, value)) {
                r.status = "wrong_path";
                r.safeRedial = true;
                r.retryNote = "Option " + value + " was not on the screen. Dialing again";
                r.message = "Step " + (i + 1) + ": option " + value + " is not on the screen. Nothing was typed or bought.";
                return r;
            }
                        // Before typing a phone number, check that the prompt is still on screen
            if (PHONE_STEP.matcher(value.trim()).matches()) {
                UssdAccessibilityService now = UssdAccessibilityService.instance;
                if (now != null && !d.text.equals(now.currentText())) nap(250);
                if (now == null || !d.text.equals(now.currentText())) {
                    r.status = "ended_early";
                    r.safeRedial = true;
                    r.retryNote = "The screen changed before the number was typed. Dialing again";
                    r.message = "The number prompt was no longer on screen. The number was not typed.";
                    return r;
                }
            }
            // The dialog is already on screen and readable, so type at once (no extra pause)
            long typeStart = System.currentTimeMillis();
            boolean ok = false;
            for (int t = 0; t < 160 && !ok; t++) {   // up to 4 seconds for the dialog to be ready
                ok = UssdAccessibilityService.instance.typeAndSend(value);
                if (!ok) {
                    if ("no USSD window found".equals(UssdAccessibilityService.lastFail) && t >= 40) break; // 1s: the window is gone
                    Thread.sleep(25);
                }
            }
            if (!ok) {
                String why = UssdAccessibilityService.lastFail;
                r.status = "error";
                r.safeRedial = true; // this step was never sent, so dialing again is safe
                r.retryNote = "The USSD window changed before step " + (i + 1) + " could be typed (" + why + "). Dialing again";
                r.message = "Could not type '" + value + "' into the USSD window at step " + (i + 1)
                    + " (" + why + ")";
                return r;
            }
            sent = value;
                        answered = d.text;
            sentAt = System.currentTimeMillis();
                        if (i == steps.length - 1) lastStepSent = true;
            Log.d(TAG, "TIMING step " + i + " typed and sent in " + (sentAt - typeStart) + "ms");
            // A step is typed ONCE. If no screen comes back, the timeout path redials safely
            // (nothing is bought before the last step). Typing again here could land on the next screen.
        }
        return r;
    }

    // status: complete | ended_early | timeout (nothing was bought, safe to retry)
    //         | no_reply (last step sent, result unknown) | error | sig_mismatch
    public static JSObject run(Context ctx, int slot, String first, String[] steps,
                               long stepMs, long keyDelayMs, long totalMs) {
        return run(ctx, slot, first, steps, stepMs, keyDelayMs, totalMs, express);
    }

    public static JSObject run(Context ctx, int slot, String first, String[] steps,
                               long stepMs, long keyDelayMs, long totalMs, boolean useExpress) {
        return run(ctx, slot, first, steps, stepMs, keyDelayMs, totalMs, useExpress, null);
    }

    public static JSObject run(Context ctx, int slot, String first, String[] steps,
                               long stepMs, long keyDelayMs, long totalMs, boolean useExpress, JSONArray sig) {
        return run(ctx, slot, first, steps, stepMs, keyDelayMs, totalMs, useExpress, sig, false);
    }

    // One run at a time. If an earlier run is stuck for good (a phone call to accessibility never returned),
    // wait 8 seconds for it, then go on anyway instead of blocking every payment behind it.
    private static final java.util.concurrent.Semaphore GATE = new java.util.concurrent.Semaphore(1);

    public static JSObject run(Context ctx, int slot, String first, String[] steps,
                               long stepMs, long keyDelayMs, long totalMs, boolean useExpress, JSONArray sig,
                               boolean learn) {
         boolean got = false;
        try {
            // Never dial on top of another run. 170s is longer than any run can last.
            got = GATE.tryAcquire(170, TimeUnit.SECONDS);
        } catch (InterruptedException e) { // cut off while waiting for its turn: dial nothing
            Thread.currentThread().interrupt();
            JSObject cancelled = new JSObject();
            cancelled.put("status", "error");
            cancelled.put("message", "This USSD attempt was cancelled before it started. Nothing was dialed.");
            cancelled.put("responses", new JSArray());
            return cancelled;
        }
        if (!got) {
            Log.w(TAG, "another USSD run never finished; dialing nothing");
            JSObject busyOut = new JSObject();
            busyOut.put("status", "error");
            busyOut.put("message", "Another USSD session was still open. Nothing was dialed.");
            busyOut.put("responses", new JSArray());
            return busyOut;
        }
        try {
            return runBody(ctx, slot, first, steps, stepMs, keyDelayMs, totalMs, useExpress, sig, learn);
        } finally {
            if (got) GATE.release();
        }
    }

    @SuppressWarnings("deprecation")
    private static JSObject runBody(Context ctx, int slot, String first, String[] steps,
                               long stepMs, long keyDelayMs, long totalMs, boolean useExpress, JSONArray sig,
                               boolean learn) {
        {
            if (Thread.interrupted()) { // this attempt was already cut off while waiting for its turn: dial nothing
                JSObject cancelled = new JSObject();
                cancelled.put("status", "error");
                cancelled.put("message", "This USSD attempt was cancelled before it started. Nothing was dialed.");
                cancelled.put("responses", new JSArray());
                return cancelled;
            }
            JSArray responses = new JSArray();
            String status = "error";
            String message = "";
            long started = System.currentTimeMillis();
            // A weak network gets more time than the normal limit
long budget = Math.max(totalMs, 10_000);
            PowerManager pm = ctx.getSystemService(PowerManager.class);
            PowerManager.WakeLock cpu = null;
            PowerManager.WakeLock screen = null;
            boolean usedDialog = false;
            busy = true;
                                  final int oldPriority = android.os.Process.getThreadPriority(android.os.Process.myTid());
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_FOREGROUND);
            lastStepSent = false;
                        lastLive = false;
            try {
                cpu = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AutoBingwa:ussd");
                cpu.acquire(budget + 15000);
                nap(executionDelayMs);
                clearStaleWindow(ctx, false);
                UssdAccessibilityService w = UssdAccessibilityService.instance;
                for (int n = 0; n < 3 && w != null && w.ussdDialogShowing(); n++) {
                    w.closeAll();
                    nap(700);
                }
                if (w != null && w.ussdDialogShowing()) {
                    JSObject blocked = new JSObject();
                    blocked.put("status", "error");
                    blocked.put("message", "An old USSD window is still open. Nothing was dialed.");
                    blocked.put("responses", new JSArray());
                    return blocked;
                }
                // A signature has to be checked against each menu, so it always uses the dialog route.
                if (useExpress && !learn && Build.VERSION.SDK_INT >= 26) {
                    boolean canDialog = dialogAfterExpress && UssdAccessibilityService.instance != null;
                    if (canDialog && skipExpress(ctx, slot)) {
                        add(responses, "-", "Express was refused on this SIM recently, so the dialer window is used.");
                    } else {
                        JSObject fast = runExpressResilient(ctx, slot, first, steps, totalMs, budget, started);
                        if (fast != null) {
                            boolean refused = isExpressRefusal(fast);
                          
                            noteExpress(ctx, slot, refused);
                                                       if (!refused) fast.put("lastSent", true);
                            if (!refused || !canDialog) return fast;
                            add(responses, "-", "The network kept refusing the Express request. Nothing was bought. Using the dialer window.");
                            budget = System.currentTimeMillis() - started + 30_000;
                        }
                    }
                }

                // Dialog route. The screen has to be on for the dialog to be readable.
                usedDialog = true;
                UssdAccessibilityService.keyboard(true); // keep the keyboard hidden for the whole run, including the cleanup
                if (!pm.isInteractive()) {
                    screen = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "AutoBingwa:screen");
                    screen.acquire(budget + 15000);
                }

                // Optional chaining: the first steps ride along with the first dial, the rest are typed.
                String dialFirst = first;
                String[] dialSteps = steps;
                JSONArray dialSig = sig;
                int k = 0;
                // Quick Bingwa: every *180 offer chains up to the phone number, with or without a signature.
                if (chainToPhone && !learn && first.trim().startsWith("*180")) {
                    int idx = phoneStepIndex(steps);
                    if (idx > 0 && (sig == null || sig.length() == steps.length)) k = idx;
                }
                boolean chained = k > 0;
                if (k > 0) {
                    dialFirst = expressCode(first, Arrays.copyOfRange(steps, 0, k));
                    dialSteps = Arrays.copyOfRange(steps, k, steps.length);
                    if (sig != null) {
                        // the signature loses the steps that rode along with the first dial
                        dialSig = new JSONArray();
                        for (int q = k; q < sig.length(); q++) dialSig.put(sig.opt(q));
                    }
                    Log.d(TAG, "chain " + k + " step(s) into the first dial: " + dialFirst);
                }

                clearStaleWindow(ctx, false); // a window from the previous transaction must not be read as screen 1
                UssdAccessibilityService.begin();
                String note = "";
                long pause = 1000;
                int tries = 0;
                boolean gaveUp = false;
                boolean chainMissed = false; // the chained dial landed on the wrong menu in this run
final int maxRedials = !learn && allowRetry ? redials : 0; // auto retry off: only the shortcut fallback dials again
                for (int attempt = 0; attempt <= maxRedials + (chainMissed && !learn ? 1 : 0); attempt++) {
                    if (attempt > 0) {
                        clearStaleWindow(ctx, true);
                        Thread.sleep(pause);
                        add(responses, "-", note + " (attempt " + (attempt + 1) + " of " + (maxRedials + 1 + (chainMissed ? 1 : 0)) + ")");
                        UssdAccessibilityService.begin();
                        // the chained dial missed the phone number screen: the LAST redial goes step by step, full signature
                        if (chainMissed && chained) {
                            dialFirst = first;
                            dialSteps = steps;
                            dialSig = sig;
                            chained = false;
                            add(responses, "-", "The Quick Bingwa shortcut failed. Dialing step by step.");
                        }
                    }
                    tries++;
                    Step r = interactiveOnce(ctx, slot, dialFirst, dialSteps, stepMs, keyDelayMs, budget, started, responses, dialSig, learn, chained);
                    status = r.status;
                    message = r.message;
                    note = r.retryNote;
                    // Any failed shortcut dial where nothing was bought: the next try goes step by step
                    if (chained && r.safeRedial) {
                        chainMissed = true;
                        // waiting for a window that never came can use up the time, so leave room for the fallback
                        budget = Math.max(budget, System.currentTimeMillis() - started + 30_000);
                    }
                    gaveUp = false;

                    long left = budget - (System.currentTimeMillis() - started);
                    if (!r.safeRedial) break;      // finished, or the last step was already sent: never dial again
                    gaveUp = true;                 // safe to dial again, unless the tries or the time run out
                    // The saved option is not in the menu, so dialing again will not change that: one more try, then stop
                    if ("sig_mismatch".equals(r.status) && attempt >= 1) break;
                    if (left < 15000) break;
                    // weak network: wait 2s, then 4s, then 8s. Other failures: 1s.
pause = r.slowNet ? Math.min(4000L, 1500L << Math.min(attempt, 2)) : 300;
                }
                if (gaveUp && !learn && !"complete".equals(status)) {
                    String base = message.isEmpty() ? "The network dropped the request" : message.replaceAll("[.\\s]+$", "");
                    message = base + ". Tried " + tries + (tries == 1 ? " time" : " times") + ". Nothing was bought.";
                }
                Log.d(TAG, "TIMING whole run " + (System.currentTimeMillis() - started) + "ms, status " + status + ", tries " + tries);
            } catch (Exception e) {
                status = "error";
                message = String.valueOf(e.getMessage());
            } finally {
                if (usedDialog) {
                    nap(cleanupDelayMs);
                    UssdAccessibilityService s = UssdAccessibilityService.instance;
                    if (s != null) {
                        boolean closed = s.closeAll();
                        Log.d(TAG, "USSD window closed=" + closed);
                        nap(lastLive ? 1000 : (closed ? 50 : 400)); // closeAll() already confirmed the window is gone
                    }
                    UssdAccessibilityService.end(); // stops reading and gives the keyboard back, only after the window is closed
                }
                                if (!usedDialog) {
                    UssdAccessibilityService s = UssdAccessibilityService.instance;
                    if (s != null && s.ussdDialogShowing()) {
                        EngineCore.onLateScreen(ctx.getApplicationContext(), s.currentText(), true);
                        s.closeAll();
                    }
                }
                lastRunEnd = System.currentTimeMillis();
                if (screen != null && screen.isHeld()) screen.release();
                if (cpu != null && cpu.isHeld()) cpu.release();
                android.os.Process.setThreadPriority(oldPriority);
                busy = false;
            }
            JSObject out = new JSObject();
            out.put("status", status);
            out.put("message", message);
            out.put("responses", responses);
                        out.put("lastSent", lastStepSent);
            return out;
        }
    }
}