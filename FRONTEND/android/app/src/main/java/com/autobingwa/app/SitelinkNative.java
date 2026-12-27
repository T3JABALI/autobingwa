package com.autobingwa.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

// Sitelink while the web view sleeps: keeps the list of orders waiting for a till payment,
// claims a matching payment, and reports how the dial went. Uses the store's device key.
final class SitelinkNative {
    private static final String TAG = "AutoBingwa";
    private static final String BASE = "https://autobingwa-payments-l22u.onrender.com";
    private static final long GRACE_MS = 120_000;
    private static final long STALE_MS = 30_000;
    // One thread for everything here
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Object FILES = new Object();
    private static ScheduledExecutorService loop = null;
    private static volatile JSONArray open = new JSONArray();
    private static volatile long lastRefresh = 0;

    private SitelinkNative() { }

    private static final class Fail extends Exception {
        final int code;
        Fail(int code, String body) { super("HTTP " + code + " " + body); this.code = code; }
    }

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("autobingwa_prefs", Context.MODE_PRIVATE);
    }

    static String key(Context c) { return sp(c).getString("sl_key", ""); }

    static void saveKey(Context c, String k) {
        String key = k == null ? "" : k.trim();
        if (!key.equals(key(c))) {
            sp(c).edit().putString("sl_key", key).apply();
            lastRefresh = 0;
        }
        if (!key.isEmpty()) startLoop(c);
    }

    static synchronized void startLoop(Context ctx) {
        if (loop != null) return;
        final Context c = ctx.getApplicationContext();
        loop = Executors.newSingleThreadScheduledExecutor();
        loop.scheduleWithFixedDelay(new Runnable() {
            @Override public void run() {
                IO.execute(new Runnable() {
                    @Override public void run() {
                        try { tick(c); } catch (Throwable t) { Log.w(TAG, "sitelink tick: " + t.getMessage()); }
                    }
                });
            }
        }, 1, 5, TimeUnit.SECONDS);
    }

    // 0 = no open order has this amount, 1 = the list is out of date so the server decides, 2 = an open order has this amount
    static int check(Context c, double amount) {
        if (key(c).isEmpty()) return 0;
        JSONObject cfg = EngineStore.snapshot(c).optJSONObject("config");
        if (cfg != null && !cfg.optBoolean("processSitelink", true)) return 0;
        startLoop(c);
        long now = System.currentTimeMillis();
        if (now - lastRefresh > STALE_MS) return 1;
        long amt = Math.round(amount);
        JSONArray a = open;
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null && o.optLong("price") == amt && o.optLong("expiresAt") + GRACE_MS > now) return 2;
        }
        return 0;
    }

    // ---------- http ----------
    private static String read(InputStream in) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close();
        return bo.toString("UTF-8");
    }

    private static String http(Context c, String method, String path, JSONObject body) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(BASE + path).openConnection();
        try {
            h.setConnectTimeout(10000);
            h.setReadTimeout(25000);
            h.setRequestMethod(method);
            h.setRequestProperty("X-Sitelink-Key", key(c));
            if (body != null) {
                h.setDoOutput(true);
                h.setRequestProperty("Content-Type", "application/json");
                OutputStream os = h.getOutputStream();
                os.write(body.toString().getBytes("UTF-8"));
                os.close();
            }
            int code = h.getResponseCode();
            InputStream in = (code >= 200 && code < 300) ? h.getInputStream() : h.getErrorStream();
            String txt = in == null ? "" : read(in);
            if (code < 200 || code >= 300) throw new Fail(code, txt);
            return txt;
        } finally {
            h.disconnect();
        }
    }

    private static JSONArray readList(Context c, String k) {
        try { return new JSONArray(sp(c).getString(k, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    private static void writeList(Context c, String k, JSONArray a) {
        sp(c).edit().putString(k, a.toString()).apply();
    }

     // ---------- every 5 seconds ----------
    private static void tick(Context c) {
        if (key(c).isEmpty()) return;
        try {
            JSONObject r = new JSONObject(http(c, "GET", "/sitelink/native/open", null));
            JSONArray a = r.optJSONArray("orders");
            open = a == null ? new JSONArray() : a;
            lastRefresh = System.currentTimeMillis();
        } catch (Exception e) { /* keep the last list */ }
        retryPending(c);
        collectPaid(c);
        flushOut(c);
    }

    // Orders paid online (M-Pesa prompt). Only taken when this engine can dial them.
    private static void collectPaid(Context c) {
        if (!EngineCore.owns(c) || !EngineCore.running(c)) return;
        JSONObject cfg = EngineStore.snapshot(c).optJSONObject("config");
        if (cfg != null && !cfg.optBoolean("processSitelink", true)) return;
        try {
            JSONArray jobs = new JSONObject(http(c, "GET", "/sitelink/native/queue", null)).optJSONArray("jobs");
            for (int i = 0; jobs != null && i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job != null) deliver(c, job, "", job.optString("name"), System.currentTimeMillis());
            }
        } catch (Exception e) {
            Log.w(TAG, "sitelink queue: " + e.getMessage());
        }
    }

    // ---------- a payment to the till that may belong to an order ----------
    // known = an open order has this amount. notMine runs when the payment is an ordinary one.
    static void claim(final Context ctx, final String body, final long smsTime, final double amount,
                      final String phone, final String code, final String name, final boolean known,
                      final Runnable notMine) {
        final Context c = ctx.getApplicationContext();
        IO.execute(new Runnable() {
            @Override public void run() {
                int res = attempt(c, amount, phone, code, name, smsTime, known ? 3 : 1);
                if (res == 1) return;            // belongs to an order: it is being dialed
                if (res == -1 && known) {        // server not reached, but an order was waiting for this amount
                    try {
                        synchronized (FILES) {
                            JSONArray q = readList(c, "sl_pending");
                            q.put(new JSONObject().put("body", body).put("smsTime", smsTime).put("amount", amount)
                                .put("phone", phone == null ? "" : phone).put("code", code)
                                .put("name", name == null ? "" : name).put("at", System.currentTimeMillis()));
                            writeList(c, "sl_pending", q);
                        }
                        EngineCore.note(c, "sitelink: server not reached, payment " + code + " will be retried");
                        return;
                    } catch (Exception e) { /* fall through: treat it as an ordinary payment */ }
                }
                notMine.run();
            }
        });
    }

    // 1 = handled (order found, or already used), 0 = not a Sitelink payment, -1 = server not reached
    private static int attempt(Context c, double amount, String phone, String code, String name, long smsTime, int tries) {
        JSONObject req;
        try {
            req = new JSONObject().put("amount", Math.round(amount)).put("phone", phone == null ? "" : phone)
                .put("receipt", code == null ? "" : code).put("name", name == null ? "" : name);
        } catch (Exception e) { return 0; }
        for (int i = 0; i < tries; i++) {
            try {
                JSONObject r = new JSONObject(http(c, "POST", "/sitelink/native/claim", req));
                if (r.optBoolean("match")) {
                    JSONObject job = r.optJSONObject("job");
                    if (job != null) deliver(c, job, code, name, smsTime);
                    return 1;
                }
                return r.optBoolean("duplicate") ? 1 : 0;
            } catch (Fail f) {
                if (f.code < 500 && f.code != 429) return 0;
            } catch (Exception e) { /* no network: try again */ }
            if (i + 1 < tries) {
                try { Thread.sleep(1500); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); return -1; }
            }
        }
        return -1;
    }

    private static void deliver(Context c, JSONObject job, String code, String name, long smsTime) {
        String err = EngineCore.ingestSitelink(c, job, code, name, smsTime);
        if (err != null) report(c, job.optString("id"), false, err);
    }

    private static void retryPending(Context c) {
        JSONArray q;
        synchronized (FILES) { q = readList(c, "sl_pending"); }
        if (q.length() == 0) return;
        JSONArray keep = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < q.length(); i++) {
            JSONObject x = q.optJSONObject(i);
            if (x == null) continue;
            int r = now - x.optLong("at") > 30 * 60_000L ? 0
                : attempt(c, x.optDouble("amount"), x.optString("phone"), x.optString("code"), x.optString("name"), x.optLong("smsTime"), 1);
            if (r == -1) keep.put(x);
            else if (r == 0) EngineCore.ingestChecked(c, x.optString("body"), x.optLong("smsTime")); // not an order after all
        }
        synchronized (FILES) { writeList(c, "sl_pending", keep); }
    }

    // ---------- how the dial went (called by EngineCore.update while it holds its lock: only queues) ----------
    static void onTx(Context c, JSONObject tx) {
        try {
            String order = tx.optString("sitelinkOrderId", "");
            if (order.isEmpty() || tx.optBoolean("slReported", false)) return;
            String st = tx.optString("status");
            if ("Completed".equals(st)) {
                tx.put("slReported", true);
                report(c, order, true, "");
            } else if ("Failed".equals(st) && !tx.optBoolean("hasFallback", false)) {
                tx.put("slReported", true); // a failure with a backup offer is reported by the backup
                report(c, order, false, lastText(tx));
            }
        } catch (Exception ignored) { }
    }

    private static String lastText(JSONObject tx) {
        JSONArray rs = tx.optJSONArray("responses");
        for (int i = (rs == null ? -1 : rs.length() - 1); i >= 0; i--) {
            JSONObject r = rs.optJSONObject(i);
            if (r != null && !r.optString("text", "").isEmpty()) {
                String t = r.optString("text");
                return t.length() > 300 ? t.substring(0, 300) : t;
            }
        }
        return "The purchase failed.";
    }

    static void report(final Context ctx, String order, boolean ok, String msg) {
        final Context c = ctx.getApplicationContext();
        try {
            synchronized (FILES) {
                JSONArray q = readList(c, "sl_out");
                q.put(new JSONObject().put("id", order).put("ok", ok).put("msg", msg == null ? "" : msg).put("tries", 0));
                writeList(c, "sl_out", q);
            }
        } catch (Exception e) { Log.w(TAG, "sitelink report: " + e.getMessage()); return; }
        IO.execute(new Runnable() { @Override public void run() { flushOut(c); } });
    }

    private static void flushOut(Context c) {
        if (key(c).isEmpty()) return;
        for (;;) {
            JSONObject it;
            synchronized (FILES) { it = readList(c, "sl_out").optJSONObject(0); }
            if (it == null) return;
            boolean drop = false;
            try {
                http(c, "POST", "/sitelink/native/result", new JSONObject()
                    .put("id", it.optString("id")).put("ok", it.optBoolean("ok")).put("msg", it.optString("msg")));
                drop = true;
            } catch (Fail f) {
                drop = f.code < 500 && f.code != 429; // refused for good (for example already updated)
            } catch (Exception e) {
                return; // no network: next tick
            }
            synchronized (FILES) {
                JSONArray q = readList(c, "sl_out");
                JSONArray rest = new JSONArray();
                for (int i = 1; i < q.length(); i++) rest.put(q.opt(i));
                if (!drop) {
                    int tries = it.optInt("tries", 0) + 1;
                    try { if (tries < 20) rest.put(new JSONObject(it.toString()).put("tries", tries)); } catch (Exception ignored) { }
                }
                writeList(c, "sl_out", rest);
            }
            if (!drop) return;
        }
    }
}