package com.autobingwa.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.Collections;
// Wi-Fi backup: asks the reader phone for jobs over the local network and reports each result back to it.
final class LanClient {
    private static final ExecutorService NET = Executors.newSingleThreadExecutor();
    private static final Object OUT = new Object();
 

    private LanClient() { }

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("autobingwa_prefs", Context.MODE_PRIVATE);
    }

    /** Saves the reader's address (like 192.168.43.1:8765) and Wi-Fi key shown on the reader's Wi-Fi backup page. */
    static void save(Context c, String addr, String key) {
        String a = addr == null ? "" : addr.trim().replace("http://", "");
        while (a.endsWith("/")) a = a.substring(0, a.length() - 1);
        if (!a.isEmpty() && a.indexOf(':') < 0) a = a + ":8765";
        String k = key == null ? "" : key.trim().toUpperCase(Locale.US);
        sp(c).edit().putString("lan_addr", a).putString("lan_key", k).apply();
    }

    static String addr(Context c) { return sp(c).getString("lan_addr", ""); }
    static String key(Context c) { return sp(c).getString("lan_key", ""); }
  static boolean configured(Context c) { return !key(c).isEmpty(); }

static void saveKey(Context c, String key) {
    String k = key == null ? "" : key.trim().toUpperCase(Locale.US);
    if (!k.isEmpty()) sp(c).edit().putString("lan_key", k).apply();
}

private static volatile int misses = 0;

// True when this phone is on Wi-Fi or is running a hotspot
private static boolean haveLan() {
    try {
        for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            String name = n.getName() == null ? "" : n.getName();
            if (!n.isUp() || n.isLoopback()) continue;
            if (!(name.startsWith("wlan") || name.startsWith("ap") || name.startsWith("swlan"))) continue;
            for (InetAddress a : Collections.list(n.getInetAddresses())) {
                if (a instanceof Inet4Address && a.isSiteLocalAddress()) return true;
            }
        }
    } catch (Exception ignored) { }
    return false;
}

private static String gateway(Context c) {
    try {
        android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager)
            c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        int g = wm.getDhcpInfo().gateway;
        if (g == 0) return "";
        return (g & 0xff) + "." + ((g >> 8) & 0xff) + "." + ((g >> 16) & 0xff) + "." + ((g >> 24) & 0xff);
    } catch (Throwable t) { return ""; }
}

private static boolean ping(Context c, String a) {
    try {
        return get(c, "http://" + a + "/ping?key=" + enc(key(c)), 1500).contains("true");
    } catch (Exception e) { return false; }
}

// Asks every device on the Wi-Fi / hotspot "who is the reader?"
private static String discover() {
    DatagramSocket s = null;
    try {
        s = new DatagramSocket();
        s.setBroadcast(true);
        s.setSoTimeout(1500);
        byte[] msg = "ABLAN?".getBytes("UTF-8");
        for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            String name = n.getName() == null ? "" : n.getName();
            if (!n.isUp() || n.isLoopback()) continue;
            if (!(name.startsWith("wlan") || name.startsWith("ap") || name.startsWith("swlan"))) continue;
            for (InterfaceAddress ia : n.getInterfaceAddresses()) {
                InetAddress b = ia.getBroadcast();
                if (b == null) continue;
                try { s.send(new DatagramPacket(msg, msg.length, b, 8766)); } catch (Exception ignored) { }
            }
        }
        DatagramPacket p = new DatagramPacket(new byte[64], 64);
        s.receive(p);
        String r = new String(p.getData(), 0, p.getLength(), "UTF-8");
        if (r.startsWith("ABLAN:")) return p.getAddress().getHostAddress() + ":" + r.substring(6).trim();
    } catch (Exception ignored) {
    } finally {
        if (s != null) s.close();
    }
    return "";
}

private static boolean ensureAddr(Context c) {
    if (!addr(c).isEmpty() && misses < 2) return true;
    java.util.ArrayList<String> tries = new java.util.ArrayList<>();
    String saved = addr(c);
    if (!saved.isEmpty()) tries.add(saved);
    String gw = gateway(c);
    if (!gw.isEmpty() && !(gw + ":8765").equals(saved)) tries.add(gw + ":8765");
    String found = "";
    for (String a : tries) if (ping(c, a)) { found = a; break; }
    if (found.isEmpty()) {
        String d = discover();
        if (!d.isEmpty() && ping(c, d)) found = d;
    }
    if (found.isEmpty()) return false;
    sp(c).edit().putString("lan_addr", found).apply();
    misses = 0;
    return true;
}
    private static String enc(String s) {
        try { return URLEncoder.encode(s == null ? "" : s, "UTF-8"); } catch (Exception e) { return ""; }
    }

    private static String url(Context c, String path, String... kv) {
        StringBuilder b = new StringBuilder("http://").append(addr(c)).append(path)
            .append("?key=").append(enc(key(c)));
        for (int i = 0; i + 1 < kv.length; i += 2) b.append('&').append(kv[i]).append('=').append(enc(kv[i + 1]));
        return b.toString();
    }

    // Uses the Wi-Fi network directly, so it still works when mobile data is the phone's default connection
    private static String get(Context c, String u) throws Exception {
        return get(c, u, 4000);
    }

    private static String get(Context c, String u, int readMs) throws Exception {
        URL url = new URL(u);
        HttpURLConnection h = null;
        try {
            ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                for (Network n : cm.getAllNetworks()) {
                    NetworkCapabilities nc = cm.getNetworkCapabilities(n);
                    if (nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        h = (HttpURLConnection) n.openConnection(url);
                        break;
                    }
                }
            }
        } catch (Throwable ignored) { }
        if (h == null) h = (HttpURLConnection) url.openConnection();
        try {
            h.setConnectTimeout(2000);
            h.setReadTimeout(readMs);
            int code = h.getResponseCode();
            if (code != 200) throw new Exception("HTTP " + code);
            InputStream in = h.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            return bo.toString("UTF-8");
        } finally {
            h.disconnect();
        }
    }

    private static volatile boolean loopOn = false;

    /** Called on every beat. Starts the fast listener once; later calls do nothing while it runs. */
    static void poll(final Context ctx) {
        final Context c = ctx.getApplicationContext();
        if (loopOn) return;
        loopOn = true;
        Thread t = new Thread(new Runnable() {
            @Override public void run() {
                try { loop(c); } finally { loopOn = false; }
            }
        }, "ab-lan");
        t.setDaemon(true);
        t.start();
    }
private static String lastProblem = "";

private static void problem(Context c, String m) {
    if (m.equals(lastProblem)) return;
    lastProblem = m;
    EngineCore.note(c, m);
}


private static void loop(Context c) {
    for (;;) {
        try {
            if (!CloudSync.paired(c) || "reader".equals(CloudSync.role(c)) || !configured(c)
                    || EngineCore.cloudBlocker(c) != null) {
                Thread.sleep(2000); // not set up, or this phone cannot dial right now
                continue;
            }
            if (!haveLan()) { Thread.sleep(5000); continue; }      // not on Wi-Fi or a hotspot
            if (!ensureAddr(c)) { problem(c, "Wi-Fi backup: reader not found"); Thread.sleep(8000); continue; }
            sendOutbox(c);
            String dialer = sp(c).getString("cloud_device_id", "");
            // The reader holds this request for up to 8 seconds and answers the moment a job exists
            JSONArray jobs = new JSONArray(get(c, url(c, "/jobs", "dialer", dialer, "wait", "8"), 12000));
            misses = 0;
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.optJSONObject(i);
                if (j == null) continue;
                String code = j.optString("code");
                String jobId = "lan:" + code;
                if (code.isEmpty() || EngineCore.hasCloudJob(c, jobId)) continue;
String[] problem = EngineCore.ingestCloud(c, jobId, code, j.optDouble("amount", 0),
    j.optString("phone"), j.optString("name", ""), j.optString("paid_at", ""),
    j.optString("raw", ""));
                if (problem != null) report(c, code, false, problem[1]);
                else EngineCore.note(c, "Wi-Fi backup job " + code + " taken from the reader");
            }
        } catch (InterruptedException e) {
            return;
        } catch (Throwable e) {
            problem(c, "Wi-Fi backup error: " + e);
            misses++; // after 2 misses the address is searched for again (the reader's IP may have changed)
            try { Thread.sleep(3000); } catch (InterruptedException ie) { return; }
        }
    }
}

    /** Tells the reader how a job ended. Kept on the phone and retried until the reader answers. */
    static void report(final Context ctx, String code, boolean ok, String msg) {
        final Context c = ctx.getApplicationContext();
        synchronized (OUT) {
            try {
                JSONArray q = new JSONArray(sp(c).getString("lan_outbox", "[]"));
                q.put(new JSONObject().put("code", code).put("ok", ok).put("msg", msg == null ? "" : msg));
                JSONArray keep = new JSONArray();
                for (int i = Math.max(0, q.length() - 2000); i < q.length(); i++) keep.put(q.get(i));
                sp(c).edit().putString("lan_outbox", keep.toString()).apply();
            } catch (Exception ignored) { }
        }
        NET.execute(new Runnable() {
            @Override public void run() { try { sendOutbox(c); } catch (Throwable ignored) { } }
        });
    }

    private static void sendOutbox(Context c) {
        JSONArray q;
        synchronized (OUT) {
            try { q = new JSONArray(sp(c).getString("lan_outbox", "[]")); } catch (Exception e) { return; }
        }
        String dialer = sp(c).getString("cloud_device_id", "");
        for (int i = 0; i < q.length(); i++) {
            JSONObject it = q.optJSONObject(i);
            if (it == null) continue;
            String code = it.optString("code");
            boolean sent = false;
            try {
                get(c, url(c, "/done", "code", code, "dialer", dialer,
                    "ok", it.optBoolean("ok") ? "1" : "0", "msg", it.optString("msg")));
                sent = true;
            } catch (Exception e) {
                String m = e.getMessage();
                if (m != null && m.startsWith("HTTP")) sent = true; // the reader refused it: do not retry forever
                else return; // reader not reachable: try again on the next beat
            }
            if (sent) drop(c, code);
        }
    }

    private static void drop(Context c, String code) {
        synchronized (OUT) {
            try {
                JSONArray q = new JSONArray(sp(c).getString("lan_outbox", "[]"));
                JSONArray keep = new JSONArray();
                boolean removed = false;
                for (int i = 0; i < q.length(); i++) {
                    JSONObject o = q.optJSONObject(i);
                    if (!removed && o != null && code.equals(o.optString("code"))) { removed = true; continue; }
                    keep.put(q.get(i));
                }
                sp(c).edit().putString("lan_outbox", keep.toString()).apply();
            } catch (Exception ignored) { }
        }
    }
}