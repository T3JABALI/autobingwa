package com.autobingwa.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Log;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

// Auto replies sent by the background engine
final class ReplyNative {
    private static final ExecutorService SENDER = Executors.newSingleThreadExecutor();
    private ReplyNative() {}

    // Called while EngineCore holds its lock, before the row is saved
    static void onTx(Context c, JSONObject tx) {
        BotNative.record(c, tx);
        try {
            notifyOffer(c, tx); // must run first: it also covers Quick Dial and renewals
            JSONObject cfg = EngineStore.snapshot(c).optJSONObject("replies");
            String phone = tx.optString("phone");
            String type = tx.optString("messageType");
            if (cfg == null || phone.isEmpty() || "direct".equals(type)) return;
            if (System.currentTimeMillis() - tx.optLong("createdAt") > 24L * 3600000) return;

            String status = tx.optString("status");
            boolean blacklisted = tx.optBoolean("blacklisted");

            if (!"mpesa".equals(type) && firstTime(c, cfg, phone) && !blacklisted) send(c, cfg, tx, "newclient");

            if ("Skipped".equals(status) && blacklisted) send(c, cfg, tx, "blacklisted");
            else if ("Unmatched".equals(status)) send(c, cfg, tx, "unavailable");
            else if ("Paused".equals(status)) send(c, cfg, tx, "paused");
            else if ("Completed".equals(status)) {
                if (!(tx.optBoolean("isFallback") && tx.optBoolean("fallbackNotify"))) send(c, cfg, tx, "success");
            } else if ("Failed".equals(status) && !tx.optBoolean("hasFallback")) {
                StringBuilder all = new StringBuilder();
                JSONArray rs = tx.optJSONArray("responses");
                for (int i = 0; rs != null && i < rs.length(); i++) {
                    JSONObject r = rs.optJSONObject(i);
                    if (r != null) all.append(r.optString("text")).append(' ');
                }
                String log = all.toString().toLowerCase();
                if (log.matches("(?s).*already\\s+been\\s+recommended.*")) send(c, cfg, tx, "recommended");
                // unknown result: the plan may have sold, so never say it failed
                else if (!"pending".equals(tx.optString("outcome"))) send(c, cfg, tx, "failed");
            }
        } catch (Exception e) {
            Log.e("AutoBingwa", "auto reply", e);
        }
    }

    // The offer's "Notify the customer" SMS and the time-window SMS, after a completed purchase
    private static void notifyOffer(Context ctx, JSONObject tx) throws Exception {
        String phone = tx.optString("phone");
        if (!"Completed".equals(tx.optString("status")) || tx.optBoolean("notifySent") || phone.isEmpty()) return;
        long at = tx.optLong("completedAt", tx.optLong("createdAt"));
        if (System.currentTimeMillis() - at > 24L * 3600000) return;

        JSONObject snap = EngineStore.snapshot(ctx);
        JSONArray offers = snap.optJSONArray("offers");
        JSONObject offer = byId(offers, tx.opt("offerId"));
        if (offer == null) return;

        String[] w = tx.optString("name").trim().split("\\s+");
        String name = title(w[0]);
        final JSONArray texts = new JSONArray();
        if (tx.optBoolean("isFallback") && tx.optBoolean("fallbackNotify")) {
            String first = tx.optString("fallbackFromName", "");
            texts.put(merge("Hi {name}, " + (first.isEmpty() ? "your offer" : first)
                + " could not be given, so we sent you {offer} instead. Thank you for buying!", name, offer, tx));
        } else if (offer.optBoolean("notifyOn") && !offer.optString("notifyMsg").isEmpty()) {
            texts.put(merge(offer.optString("notifyMsg"), name, offer, tx));
        }
        JSONObject primary = byId(offers, tx.opt("fallbackOf"));
        JSONObject tw = primary == null ? null : primary.optJSONObject("tw");
        if (tw != null && tw.optBoolean("notify") && !tw.optString("msg").isEmpty()) {
            texts.put(merge(tw.optString("msg"), name, offer, tx));
        }
        if (texts.length() == 0) return;

        tx.put("notifySent", true);
        JSONObject config = snap.optJSONObject("config");
        final int slot = config != null && "SIM 1".equals(config.optString("replySim")) ? 0 : 1;
        final String to = phone;
        final String id = tx.optString("id");
        final Context c = ctx.getApplicationContext();
        SENDER.execute(new Runnable() {
            @Override public void run() {
                for (int i = 0; i < texts.length(); i++) {
                    String text = texts.optString(i);
                    EngineCore.logReply(c, id, text, sendSim(c, slot, to, text) ? "SMS sent" : "SMS failed");
                }
            }
        });
    }

    private static JSONObject byId(JSONArray offers, Object id) {
        for (int i = 0; offers != null && i < offers.length(); i++) {
            JSONObject o = offers.optJSONObject(i);
            if (o != null && String.valueOf(o.opt("id")).equals(String.valueOf(id))) return o;
        }
        return null;
    }

    private static String merge(String text, String name, JSONObject offer, JSONObject tx) {
        String amount = number(tx.optDouble("amount", 0));
        return text.replace("{name}", name)
            .replace("{phone}", tx.optString("phone"))
            .replace("{offer}", offer.optString("name"))
            .replace("{amount}", amount)
            .replace("{price}", amount)
            .replaceFirst("^Hi ,", "Hi,");
    }

    private static boolean sendSim(Context c, int slot, String to, String text) {
        try {
            SmsManager sm = SmsManager.getDefault();
            try {
                SubscriptionInfo s = SubscriptionManager.from(c).getActiveSubscriptionInfoForSimSlotIndex(slot);
                if (s != null) sm = SmsManager.getSmsManagerForSubscriptionId(s.getSubscriptionId());
            } catch (SecurityException ignored) { }
            sm.sendMultipartTextMessage(to, null, sm.divideMessage(text), null, null);
            return true;
        } catch (Exception e) {
            Log.e("AutoBingwa", "customer SMS", e);
            return false;
        }
    }

    // True only the first time a number pays. A customer's own earlier rows were recorded here too.
    private static boolean firstTime(Context c, JSONObject cfg, String phone) {
        String d = phone.replaceAll("\\D", "");
        if (d.length() < 9) return false;
        String id = d.substring(d.length() - 9);
        SharedPreferences sp = c.getSharedPreferences("autobingwa_replies", Context.MODE_PRIVATE);
        String seen = sp.getString("seen", "|");
        if (seen.contains("|" + id + "|")) return false;
        sp.edit().putString("seen", seen + id + "|").apply();
        JSONArray old = cfg.optJSONArray("seen"); // customers the app already knows
        for (int i = 0; old != null && i < old.length(); i++) if (id.equals(old.optString(i))) return false;
        return true;
    }

    private static JSONObject offerRule(Context c, JSONObject tx, String trigger) {
        JSONArray offers = EngineStore.snapshot(c).optJSONArray("offers");
        JSONObject offer = byId(offers, tx.opt("offerId"));
        for (int i = 0; offer == null && offers != null && i < offers.length(); i++) {
            JSONObject o = offers.optJSONObject(i);
            if (o != null && o.optDouble("price") == tx.optDouble("amount")) offer = o;
        }
        JSONObject all = offer == null ? null : offer.optJSONObject("replies");
        JSONObject r = all == null ? null : all.optJSONObject(trigger);
        return r != null && r.optBoolean("on") && !r.optString("message").isEmpty() ? r : null;
    }

    private static JSONObject rule(JSONObject cfg, String trigger, double amount) {
        JSONArray list = cfg.optJSONArray("list");
        JSONObject any = null;
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject r = list.optJSONObject(i);
            if (r == null || !r.optBoolean("enabled") || !trigger.equals(r.optString("trigger"))) continue;
            JSONArray a = r.optJSONArray("amounts");
            if (a == null || a.length() == 0) { if (any == null) any = r; continue; }
            for (int k = 0; k < a.length(); k++) if (a.optDouble(k) == amount) return r;
        }
        return any;
    }

    private static String number(double v) {
        return v == Math.floor(v) ? String.valueOf((long) v) : String.valueOf(v);
    }

    private static String title(String s) {
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase() + s.substring(1).toLowerCase();
    }

    private static String fill(String text, JSONObject tx) {
        String[] w = tx.optString("name").trim().split("\\s+");
        JSONObject v = new JSONObject();
        try {
            v.put("firstName", w[0].isEmpty() ? "Customer" : title(w[0]));
            v.put("surname", w.length > 1 ? title(w[w.length - 1]) : "");
            v.put("mpesaCode", tx.optString("mpesaId"));
            v.put("amount", number(tx.optDouble("amount", 0)));
            v.put("offerName", tx.optString("offerName"));
            v.put("offerPrice", number(tx.optDouble("cost", 0)));
        } catch (Exception ignored) { }
        Matcher m = Pattern.compile("<(\\w+)>").matcher(text);
        StringBuffer out = new StringBuffer();
        while (m.find()) m.appendReplacement(out, Matcher.quoteReplacement(v.optString(m.group(1), m.group())));
        m.appendTail(out);
        return out.toString();
    }

    private static void send(final Context c, final JSONObject cfg, JSONObject tx, String trigger) throws Exception {
        JSONArray sent = tx.optJSONArray("repliesSent");
        if (sent == null) sent = new JSONArray();
        for (int i = 0; i < sent.length(); i++) if (trigger.equals(sent.optString(i))) return;
        JSONObject r = offerRule(c, tx, trigger);
        if (r == null) r = rule(cfg, trigger, tx.optDouble("amount", 0));
        if (r == null) return;
        tx.put("repliesSent", sent.put(trigger)); // stops the app sending it again
        final String text = fill(r.optString("message"), tx);
        final String to = tx.optString("phone");
        final String id = tx.optString("id");
        final Context app = c.getApplicationContext();
        SENDER.execute(new Runnable() {
            @Override public void run() {
                EngineCore.logReply(app, id, text, deliver(app, cfg, to, text));
            }
        });
    }

    static String deliver(Context c, JSONObject cfg, String to, String text) {
        if ("credit".equals(cfg.optString("via"))) {
            if (sendCredit(cfg, to, text)) return "Auto reply sent (SMS credit)";
            if (!"sim".equals(cfg.optString("fallback"))) return "Auto reply not sent";
        }
        return sendSim(c, cfg.optInt("slot", 0), to, text) ? "Auto reply sent" : "Auto reply failed";
    }

    private static boolean sendCredit(JSONObject cfg, String to, String text) {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection) new URL(cfg.optString("api") + "/sms/reply").openConnection();
            h.setConnectTimeout(10000);
            h.setReadTimeout(10000);
            h.setRequestMethod("POST");
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", "application/json");
            JSONObject body = new JSONObject().put("deviceId", cfg.optString("deviceId")).put("to", to).put("text", text);
            try (OutputStream os = h.getOutputStream()) { os.write(body.toString().getBytes("UTF-8")); }
            return h.getResponseCode() / 100 == 2;
        } catch (Exception e) {
            return false;
        } finally {
            if (h != null) h.disconnect();
        }
    }
}
