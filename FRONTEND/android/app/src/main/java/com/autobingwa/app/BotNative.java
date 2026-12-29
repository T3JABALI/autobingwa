package com.autobingwa.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.Calendar;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

// AutoBot: one reminder SMS to customers who have stopped buying
final class BotNative {
    private static final Object DATA = new Object();
    private static final ExecutorService SENDER = Executors.newSingleThreadExecutor();
    private static final long EVERY_MS = 10 * 60_000L;
    private static final int PER_ROUND = 5;
    private static final String DEFAULT_MSG =
        "Hi <firstName>, we miss you! Pay to till <till> any time for data, minutes and SMS offers.";
    private static long lastRun = 0;
    private BotNative() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("autobingwa_bot", Context.MODE_PRIVATE);
    }

    private static String last9(String phone) {
        String d = phone.replaceAll("\\D", "");
        return d.length() < 9 ? "" : d.substring(d.length() - 9);
    }

    // Remembers each customer's latest completed purchase
    static void record(Context c, JSONObject tx) {
        try {
            if (!"Completed".equals(tx.optString("status"))) return;
            String id = last9(tx.optString("phone"));
            if (id.isEmpty()) return;
            long at = tx.optLong("completedAt", tx.optLong("createdAt"));
            synchronized (DATA) {
                JSONObject old = new JSONObject(prefs(c).getString("c_" + id, "{}"));
                if (at <= old.optLong("t", 0)) return;
                String name = tx.optString("name").trim();
                JSONObject now = new JSONObject().put("t", at).put("p", tx.optString("phone"))
                    .put("n", name.isEmpty() ? old.optString("n") : name).put("r", false);
                prefs(c).edit().putString("c_" + id, now.toString()).apply();
            }
        } catch (Exception e) {
            EngineCore.note(c, "AutoBot record: " + e);
        }
    }

    private static String title(String s) {
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase(Locale.ROOT) + s.substring(1).toLowerCase(Locale.ROOT);
    }

    static synchronized void tick(Context ctx) {
        final Context c = ctx.getApplicationContext();
        long now = System.currentTimeMillis();
        if (now - lastRun < EVERY_MS) return;
        lastRun = now;
        try {
            SharedPreferences sp = prefs(c);
            if (!sp.getBoolean("seeded", false)) {
                JSONArray history = EngineCore.recent(c);
                for (int i = 0; i < history.length(); i++) {
                    JSONObject row = history.optJSONObject(i);
                    if (row != null) record(c, row);
                }
                sp.edit().putBoolean("seeded", true).apply();
            }
            JSONObject snap = EngineStore.snapshot(c);
            JSONObject cfg = snap.optJSONObject("config");
            if (cfg == null || !cfg.optBoolean("botRemind", false)) return;
            int hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
            if (hour < 8 || hour >= 20) return; // no messages at night
            String message = cfg.optString("botRemindMsg", DEFAULT_MSG).trim();
            String till = cfg.optString("botTill", "").trim();
            if (message.isEmpty()) return;
            if (message.contains("<till>") && till.isEmpty()) {
                EngineCore.note(c, "AutoBot: enter the till number to send reminders");
                return;
            }
            int days = Math.max(1, cfg.optInt("botRemindDays", 5));
            JSONArray blocked = snap.optJSONArray("blacklist");
            JSONObject replies = snap.optJSONObject("replies");
            final JSONObject via = replies == null ? new JSONObject() : replies;

            int count = 0;
            for (Map.Entry<String, ?> entry : sp.getAll().entrySet()) {
                String key = entry.getKey();
                if (!key.startsWith("c_")) continue;
                boolean isBlocked = false;
                for (int i = 0; blocked != null && i < blocked.length(); i++) {
                    if (key.equals("c_" + blocked.optString(i))) isBlocked = true;
                }
                if (isBlocked) continue;
                JSONObject who;
                synchronized (DATA) {
                    who = new JSONObject(sp.getString(key, "{}"));
                    if (who.optBoolean("r") || now - who.optLong("t", now) < days * 86_400_000L) continue;
                    who.put("r", true); // marked first, so nobody gets it twice
                    sp.edit().putString(key, who.toString()).commit();
                }
                String[] w = who.optString("n").trim().split("\\s+");
                final String phone = who.optString("p");
                final String text = message
                    .replace("<firstName>", w[0].isEmpty() ? "Customer" : title(w[0]))
                    .replace("<surname>", w.length > 1 ? title(w[w.length - 1]) : "")
                    .replace("<till>", till)
                    .replace("<days>", String.valueOf(days));
                SENDER.execute(new Runnable() {
                    @Override public void run() {
                        EngineCore.note(c, "AutoBot reminder to " + phone + ": "
                            + ReplyNative.deliver(c, via, phone, text));
                    }
                });
                if (++count >= PER_ROUND) break;
            }
        } catch (Exception e) {
            EngineCore.note(c, "AutoBot reminder: " + e);
        }
    }
}