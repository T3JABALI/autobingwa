package com.autobingwa.app;

import android.content.Context;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

final class ReminderCheck {
    private static final Map<String, Long> last = new HashMap<>();
    private static int offCount = 0;
    private ReminderCheck() {}

    private static JSONObject cfg(Context ctx) {
        try {
            return new JSONObject(ctx.getSharedPreferences("autobingwa_prefs", Context.MODE_PRIVATE)
                .getString("reminders", "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static double num(String s) {
        try { return Double.parseDouble(s == null || s.isEmpty() ? "0" : s); } catch (Exception e) { return 0; }
    }
    private static String span(long ms) {
        long m = ms / 60000, h = m / 60, d = h / 24;
        if (d >= 1) return d + (d == 1 ? " day " : " days ") + (h % 24) + " hr";
        if (h >= 1) return h + " hr " + (m % 60) + " min";
        return Math.max(1, m) + " min";
    }
    // Quiet for this alarm until `min` minutes from now
    static synchronized void snooze(Context ctx, String key, int min) {
        long repeat = cfg(ctx).optLong("repeatMin", 30) * 60000L;
        last.put(key, System.currentTimeMillis() + min * 60000L - repeat);
    }

    // Called from the service every 30 seconds
    static synchronized void tick(Context ctx) {
        JSONObject r = cfg(ctx);
        if (r.length() == 0) return;
        long now = System.currentTimeMillis();
        long repeat = r.optLong("repeatMin", 30) * 60000L;
        List<String[]> hits = new ArrayList<>(); // key, title, text

        JSONObject a = r.optJSONObject("airtime");
        if (a != null && a.optBoolean("on", true)) {
            double bal = r.optDouble("airtimeBalance", Double.NaN);
            if (!Double.isNaN(bal) && bal <= num(a.optString("threshold", "0"))) {
                String bs = (bal == Math.floor(bal)) ? String.valueOf((long) bal) : String.valueOf(bal);
                hits.add(new String[] { "airtime", bal <= 0 ? "Airtime is finished" : "Airtime is running low",
                    "Your airtime balance is KES " + bs + ". Top up so purchases keep going." });
            }
        }

          JSONObject t = r.optJSONObject("tokens");
        JSONObject u = r.optJSONObject("unlimited");
        try {
            JSONObject e = EngineStore.status(ctx);
            if (e.optBoolean("synced", false)) {
                long units = e.optLong("units", 0);
                long until = e.optLong("unlimitedUntil", 0);
                boolean unlimitedNow = until > now;
                boolean planEnded = until > 0 && until <= now && units <= 0;
                boolean uOn = u == null || u.optBoolean("on", true);

                if (uOn && planEnded) {
                    hits.add(new String[] { "unlimited", "Unlimited plan has ended",
                        "Your subscription has expired. Renew it so payments keep being processed." });
                } else if (uOn && unlimitedNow) {
                    long amt = (long) num(u == null ? "1" : u.optString("amount", "1"));
                    String unit = u == null ? "days" : u.optString("unit", "days");
                    long unitMs = "minutes".equals(unit) ? 60000L : "hours".equals(unit) ? 3600000L : 86400000L;
                    long left = until - now;
                    if (amt > 0 && left <= amt * unitMs) {
                        hits.add(new String[] { "unlimited", "Unlimited plan ending soon",
                            "Your unlimited plan ends in " + span(left) + ". Renew it so payments keep being processed." });
                    }
                }

                if (t != null && t.optBoolean("on", true) && !unlimitedNow && !(uOn && planEnded)
                        && units <= num(t.optString("threshold", "0"))) {
                    hits.add(new String[] { "tokens", units <= 0 ? "Tokens are finished" : "Tokens are running low",
                        "You have " + units + " tokens left. Buy more so payments keep being processed." });
                }
            }
        } catch (Exception ignored) { }
        JSONObject x = r.optJSONObject("accessibility");
        if (x != null && x.optBoolean("on", true)) {
            if (UssdAccessibilityService.instance == null) offCount++; else offCount = 0;
            if (offCount >= 2) { // two readings in a row, so a quick restart does not trigger it
                hits.add(new String[] { "accessibility", "Accessibility is off",
                    "USSD purchases cannot run. Switch the AutoBingwa accessibility service back on." });
            }
        } else {
            offCount = 0;
        }

        // A problem that is fixed can ring again next time it happens
        List<String> keys = new ArrayList<>();
        for (String[] h : hits) keys.add(h[0]);
        last.keySet().retainAll(keys);

        if (ReminderAlarm.ringing) return;
        for (String[] h : hits) {
            Long l = last.get(h[0]);
            if (l == null || now - l >= repeat) {
                last.put(h[0], now);
                ReminderAlarm.fire(ctx, h[0], h[1], h[2], r.optString("mode", "both"));
                return;
            }
        }
    }
}