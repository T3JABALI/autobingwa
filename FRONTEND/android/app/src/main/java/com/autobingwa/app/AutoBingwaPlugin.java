package com.autobingwa.app;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import android.Manifest;
import android.content.ContentProviderOperation;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONException;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "AutoBingwa",
    permissions = {
        @Permission(strings = { Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS, Manifest.permission.SEND_SMS }, alias = "sms"),
        @Permission(strings = { Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE }, alias = "phone"),
        @Permission(strings = { Manifest.permission.READ_CONTACTS, Manifest.permission.WRITE_CONTACTS }, alias = "contacts"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class AutoBingwaPlugin extends Plugin {
    private static AutoBingwaPlugin instance;
    static volatile long lastBeat = 0;
static volatile long lastPortalBeat = 0;
    private final Handler portalTickHandler = new Handler(Looper.getMainLooper());
    private final Runnable portalTickLoop = new Runnable() {
        @Override public void run() {
            notifyListeners("portalTick", new JSObject());
            portalTickHandler.postDelayed(this, 8000);
        }
    };

    private void portalNative(boolean on) {
        portalTickHandler.removeCallbacks(portalTickLoop);
        if (on) portalTickHandler.postDelayed(portalTickLoop, 8000);
    }
    @Override
    public void load() {
        instance = this;
        CloudSync.startLoop(getContext());
        portalNative(getContext().getSharedPreferences("autobingwa_prefs",
            android.content.Context.MODE_PRIVATE).getBoolean("portal_on", false));
    }
        // Tells the screen that a transaction was added or changed status
    static void pokeState() {
        AutoBingwaPlugin p = instance;
        if (p != null) p.notifyListeners("nativeChanged", new JSObject());
    }
    // Called by the SMS receiver when a new message has been saved
    static void poke() {
        AutoBingwaPlugin p = instance;
        if (p != null) p.notifyListeners("smsStored", new JSObject());
    }

    // ---------- App updates ----------
    // Downloads the APK into the app's cache and checks its SHA-256 before it can be installed
    @PluginMethod
    public void downloadApk(final PluginCall call) {
        final String url = call.getString("url", "");
        final String sha = call.getString("sha256", "") == null ? "" : call.getString("sha256", "").toLowerCase();
        if (url == null || !url.startsWith("https://")) {
            call.reject("The update link must use https");
            return;
        }
        if (!sha.matches("[0-9a-f]{64}")) {
            call.reject("The update has no valid checksum");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                InputStream in = null;
                FileOutputStream fos = null;
                File out = null;
                try {
                    File dir = new File(getContext().getCacheDir(), "updates");
                    if (!dir.exists()) dir.mkdirs();
                    File[] old = dir.listFiles();
                    if (old != null) for (File f : old) f.delete();
                    out = new File(dir, "update.apk");

                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    int code = conn.getResponseCode();
                    if (code != 200) throw new Exception("The server answered " + code);
                    long total = conn.getContentLengthLong();

                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    in = conn.getInputStream();
                    fos = new FileOutputStream(out);
                    byte[] buf = new byte[32768];
                    long done = 0;
                    int last = -1;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                        md.update(buf, 0, n);
                        done += n;
                        if (total > 0) {
                            int pct = (int) (done * 100 / total);
                            if (pct != last) {
                                last = pct;
                                JSObject p = new JSObject();
                                p.put("percent", pct);
                                notifyListeners("updateProgress", p);
                            }
                        }
                    }
                    fos.close();
                    fos = null;

                    StringBuilder hex = new StringBuilder();
                    for (byte b : md.digest()) hex.append(String.format("%02x", b));
                    if (!hex.toString().equals(sha)) {
                        out.delete();
                        throw new Exception("The download does not match its checksum, so it was discarded");
                    }
                    call.resolve();
                } catch (Exception e) {
                    if (out != null) out.delete();
                    call.reject("Download failed: " + e.getMessage());
                } finally {
                    try { if (fos != null) fos.close(); } catch (Exception ignored) { }
                    try { if (in != null) in.close(); } catch (Exception ignored) { }
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    // ---------- Background engine: the service's copy of the app's data ----------
    @PluginMethod
    public void syncSnapshot(PluginCall call) {
        String json = call.getString("json", "");
        if (json == null || json.isEmpty()) {
            call.reject("Nothing to save");
            return;
        }
        try {
                     EngineStore.save(getContext(), json);
            CloudSync.syncAmounts(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not save the copy: " + e.getMessage());
        }
    }
    // The customers the app knows (saved contacts and people who bought), used to unmask hidden numbers
    @PluginMethod
    public void saveCustomers(PluginCall call) {
        String json = call.getString("json", "");
        if (json == null || json.isEmpty()) {
            call.reject("Nothing to save");
            return;
        }
        try {
            PhoneUnmasker.saveKnown(getContext(), json);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not save the customer list: " + e.getMessage());
        }
    }
    @PluginMethod
    public void engineStatus(PluginCall call) {
        try {
            call.resolve(new JSObject(EngineStore.status(getContext()).toString()));
        } catch (Exception e) {
            call.reject("Could not read the copy: " + e.getMessage());
        }
    }

    @PluginMethod
    public void heartbeat(PluginCall call) {
        lastBeat = System.currentTimeMillis();
        call.resolve();
    }

    // The portal login details, so the service can keep the phone showing Connected while the web view sleeps
    @PluginMethod
    public void savePortal(PluginCall call) {
        android.content.Context ctx = getContext();
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        android.content.SharedPreferences sp = ctx.getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE);
        sp.edit()
            .putString("portal_id", call.getString("id", ""))
            .putString("portal_secret", call.getString("secret", ""))
            .putBoolean("portal_on", on)
            .apply();
        portalNative(on);
        try {
            if (on) {
                ContextCompat.startForegroundService(ctx, new Intent(ctx, KeepAliveService.class));
            } else if (!sp.getBoolean("keepalive", false) && !EngineCore.running(ctx)) {
                ctx.stopService(new Intent(ctx, KeepAliveService.class));
            }
        } catch (Exception e) {
            call.reject("Could not start the service: " + e.getMessage());
            return;
        }
        call.resolve();
    }
// JS calls this on every portal sync, so native knows the web view is alive
@PluginMethod
public void portalBeat(PluginCall call) {
    lastPortalBeat = System.currentTimeMillis();
    call.resolve();
}
    // Gives the web part its portal password back if it lost its copy
    @PluginMethod
    public void getPortalSecret(PluginCall call) {
        android.content.SharedPreferences sp = getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE);
        boolean same = sp.getString("portal_id", "").equals(call.getString("id", ""));
        JSObject out = new JSObject();
        out.put("secret", same ? sp.getString("portal_secret", "") : "");
        call.resolve(out);
    }
    // JS hands over its newest snapshot, so the service can send it while the web view sleeps
    @PluginMethod
    public void savePortalSnapshot(PluginCall call) {
        String json = call.getString("json", "");
        if (json != null && !json.isEmpty()) {
            getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE)
                .edit().putString("portal_snapshot", json).apply();
        }
        call.resolve();
    }

    // Commands the service fetched while the web view was asleep
    @PluginMethod
    public void peekPortalCommands(PluginCall call) {
        JSObject out = new JSObject();
        try {
            out.put("commands", new JSArray(PortalQueue.peek(getContext()).toString()));
        } catch (JSONException e) {
            out.put("commands", new JSArray());
        }
        call.resolve(out);
    }

    // JS confirms it has taken these commands, so they are removed from the queue
    @PluginMethod
    public void ackPortalCommands(PluginCall call) {
        JSArray ids = call.getArray("ids");
        if (ids != null) PortalQueue.ack(getContext(), ids);
        call.resolve();
    }

    // Called by the service when new commands are queued
    static void pokeCommands() {
        AutoBingwaPlugin p = instance;
        if (p != null) p.notifyListeners("portalCommands", new JSObject());
    }
    // Opens the Android installer for the downloaded APK
    @PluginMethod
    public void installApk(PluginCall call) {
        try {
            File apk = new File(new File(getContext().getCacheDir(), "updates"), "update.apk");
            if (!apk.exists()) {
                call.reject("Download the update first");
                return;
            }
            if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(s);
                call.reject("needs_permission");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not start the installer: " + e.getMessage());
        }
    }

    @PluginMethod
    public void peekSms(PluginCall call) {
        JSObject out = new JSObject();
        try {
            out.put("items", new JSArray(SmsStore.peek(getContext()).toString()));
        } catch (JSONException e) {
            out.put("items", new JSArray());
        }
        call.resolve(out);
    }

    @PluginMethod
    public void ackSms(PluginCall call) {
        JSArray ids = call.getArray("ids");
        if (ids != null) SmsStore.ack(getContext(), ids);
        call.resolve();
    }

    // ---------- Contacts ----------
    private boolean contactExists(String phone) {
        Uri uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(phone));
        Cursor c = null;
        try {
            c = getContext().getContentResolver().query(
                uri, new String[] { ContactsContract.PhoneLookup._ID }, null, null, null);
            return c != null && c.moveToFirst();
        } finally {
            if (c != null) c.close();
        }
    }

    // Saves a customer to the phone's contacts. A number that is already saved is left alone.
    @PluginMethod
    public void saveContact(PluginCall call) {
        String name = call.getString("name", "");
        String phone = call.getString("phone", "");
        if (name == null || name.trim().isEmpty() || phone == null || phone.trim().isEmpty()) {
            call.reject("Name and phone are required");
            return;
        }
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            call.reject("Contacts permission not granted");
            return;
        }
        try {
            JSObject out = new JSObject();
            if (contactExists(phone)) {
                out.put("saved", false);
                out.put("reason", "exists");
                call.resolve(out);
                return;
            }
            ArrayList<ContentProviderOperation> ops = new ArrayList<>();
            ops.add(ContentProviderOperation.newInsert(ContactsContract.RawContacts.CONTENT_URI)
                .withValue(ContactsContract.RawContacts.ACCOUNT_TYPE, null)
                .withValue(ContactsContract.RawContacts.ACCOUNT_NAME, null)
                .build());
            ops.add(ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
                .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
                .withValue(ContactsContract.Data.MIMETYPE,
                    ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE)
                .withValue(ContactsContract.CommonDataKinds.StructuredName.DISPLAY_NAME, name.trim())
                .build());
            ops.add(ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
                .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
                .withValue(ContactsContract.Data.MIMETYPE,
                    ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE)
                .withValue(ContactsContract.CommonDataKinds.Phone.NUMBER, phone.trim())
                .withValue(ContactsContract.CommonDataKinds.Phone.TYPE,
                    ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE)
                .build());
            getContext().getContentResolver().applyBatch(ContactsContract.AUTHORITY, ops);
            out.put("saved", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Could not save contact: " + e.getMessage());
        }
    }

    // Every phone contact that has a number: [{ name, phone }]
    @PluginMethod
    public void listContacts(final PluginCall call) {
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            call.reject("Contacts permission not granted");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                Cursor c = null;
                try {
                    JSArray arr = new JSArray();
                    c = getContext().getContentResolver().query(
                        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                        new String[] {
                            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                            ContactsContract.CommonDataKinds.Phone.NUMBER
                        },
                        null, null,
                        ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC");
                    if (c != null) {
                        while (c.moveToNext()) {
                            JSObject o = new JSObject();
                            String n = c.getString(0);
                            String p = c.getString(1);
                            o.put("name", n == null ? "" : n);
                            o.put("phone", p == null ? "" : p);
                            arr.put(o);
                        }
                    }
                    JSObject out = new JSObject();
                    out.put("contacts", arr);
                    call.resolve(out);
                } catch (Exception e) {
                    call.reject("Could not read contacts: " + e.getMessage());
                } finally {
                    if (c != null) c.close();
                }
            }
        }).start();
    }

    // ---------- SIMs and USSD ----------
    // Lists the SIMs in the phone. slot 0 is SIM 1, slot 1 is SIM 2.
    @PluginMethod
    public void getSims(PluginCall call) {
        if (getPermissionState("phone") != PermissionState.GRANTED) {
            call.reject("Phone permission not granted");
            return;
        }
        try {
            SubscriptionManager sm = getContext().getSystemService(SubscriptionManager.class);
            List<SubscriptionInfo> list = sm.getActiveSubscriptionInfoList();
            JSArray arr = new JSArray();
            if (list != null) {
                for (SubscriptionInfo info : list) {
                    JSObject o = new JSObject();
                    o.put("slot", info.getSimSlotIndex());
                    o.put("subId", info.getSubscriptionId());
                    CharSequence carrier = info.getCarrierName();
                    o.put("carrier", carrier == null ? "" : carrier.toString());
                    arr.put(o);
                }
            }
            JSObject out = new JSObject();
            out.put("sims", arr);
            call.resolve(out);
        } catch (SecurityException e) {
            call.reject("Could not read SIMs: " + e.getMessage());
        }
    }

    // Runs a short USSD code (like *144#) and returns the reply text.
    // It goes through UssdFlow, so it waits behind any payment that is dialing,
    // and if the phone refuses the silent request it uses the dialer window instead.
    @PluginMethod
    public void runUssd(final PluginCall call) {
        final String code = call.getString("code", "");
        final Integer slotArg = call.getInt("slot", 0);
        final int slot = slotArg == null ? 0 : slotArg;
        final long timeoutMs = call.getLong("timeoutMs", 60000L);
        if (code == null || code.trim().isEmpty()) {
            call.reject("No USSD code given");
            return;
        }
        if (getPermissionState("phone") != PermissionState.GRANTED) {
            call.reject("Phone permission not granted");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSObject r = null;
                    String text = "";
                    for (int tryNo = 0; tryNo < 4; tryNo++) {
                        r = UssdFlow.run(getContext(), slot, code.trim(), new String[0],
                            20000L, 80L, timeoutMs, true);
                        text = "";
                        JSONArray rs = r.optJSONArray("responses");
                        if (rs != null && rs.length() > 0) {
                            JSONObject last = rs.optJSONObject(rs.length() - 1);
                            if (last != null) text = last.optString("text", "");
                        }
                        // "Invalid choice" means the dial hit an old session: wait for it to end, then ask again
                        if (!text.toLowerCase().contains("invalid choice")) break;
                        text = "";
                        try { Thread.sleep(800); } catch (InterruptedException e) { Thread.currentThread().interrupt(); break; }
                    }
                    if (text.isEmpty()) {
                        String msg = r.optString("message", "");
                        call.reject(msg.isEmpty() ? "No answer came back (" + r.optString("status", "error") + ")" : msg);
                        return;
                    }
                    JSObject out = new JSObject();
                    out.put("ok", true);
                    out.put("text", text);
                    call.resolve(out);
                } catch (Exception e) {
                    call.reject("USSD error: " + e.getMessage());
                }
            }
        }).start();
    }
        @PluginMethod
    public void reenableAccessibility(PluginCall call) {
        try {
            android.content.Context ctx = getContext();
            String me = ctx.getPackageName() + "/" + UssdAccessibilityService.class.getName();
            String cur = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (cur == null) cur = "";
            if (!cur.contains(me)) {
                String next = cur.isEmpty() ? me : cur + ":" + me;
                Settings.Secure.putString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, next);
            }
            Settings.Secure.putString(ctx.getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, "1");
            call.resolve();
        } catch (SecurityException e) {
            call.reject("needs_permission");
        }
    }
    // True when the accessibility service is switched on
    @PluginMethod
    public void ussdServiceStatus(PluginCall call) {
        JSObject out = new JSObject();
        out.put("enabled", UssdAccessibilityService.instance != null);
        call.resolve(out);
    }

    // Opens the Android screen where the user switches the service on
    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    // Runs a full multi-step USSD in the real dialer window, step by step, to the end.
    // With "sig", each menu option is found by what it says instead of its number.
    @PluginMethod
    public void runUssdFlow(final PluginCall call) {
        if (getPermissionState("phone") != PermissionState.GRANTED) {
            call.reject("Phone permission not granted");
            return;
        }
        final String first = call.getString("first", "");
        final JSArray stepArr = call.getArray("steps");
        final Integer slotArg = call.getInt("slot", 0);
        final int slot = slotArg == null ? 0 : slotArg;
        final long stepMs = call.getLong("stepTimeoutMs", 20000L);
        final long keyMs = call.getLong("keyDelayMs", 80L);
        final long totalMs = call.getLong("totalTimeoutMs", 90000L);
        Boolean exArg = call.getBoolean("express", true);
        final boolean useExpress = exArg == null || exArg;
        Boolean learnArg = call.getBoolean("learn", false);
final boolean learn = learnArg != null && learnArg;
        if (first == null || first.isEmpty()) {
            call.reject("No USSD code given");
            return;
        }

        // The signature arrives as { steps: [...], complete: true } (or just the steps array).
        // If one was sent but cannot be read, stop. Running without it could buy the wrong plan.
        JSONArray sigTmp = null;
        Object rawSig = call.getData().opt("sig");
        if (rawSig instanceof JSONArray) {
            sigTmp = (JSONArray) rawSig;
        } else if (rawSig instanceof JSONObject) {
            JSONObject so = (JSONObject) rawSig;
            if (so.optBoolean("complete", true)) sigTmp = so.optJSONArray("steps");
        }
        if (rawSig != null && rawSig != JSONObject.NULL && sigTmp == null) {
            call.reject("The saved signature could not be used. Nothing was sent. Learn it again.");
            return;
        }
        final JSONArray sigArr = sigTmp;

        final String[] steps;
        try {
            int n = stepArr == null ? 0 : stepArr.length();
            steps = new String[n];
            for (int i = 0; i < n; i++) steps[i] = String.valueOf(stepArr.get(i));
        } catch (JSONException e) {
            call.reject("Bad steps");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                call.resolve(UssdFlow.run(getContext(), slot, first, steps, stepMs, keyMs, totalMs, useExpress, sigArr, learn));
            }
        }).start();
    }

    // The other accessibility apps that are switched on
    @PluginMethod
    public void accessibilityConflicts(PluginCall call) {
        call.resolve(AccessibilityGuard.toJson(getContext()));
    }

    // Reads the SMS inbox for payments the live receiver may have missed
    @PluginMethod
    public void scanInbox(final PluginCall call) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                int n = SmsCatchUp.scan(getContext());
                if (n > 0) poke();
                JSObject out = new JSObject();
                out.put("added", n);
                call.resolve(out);
            }
        }).start();
    }

    // Sends an SMS from one SIM (used for customer notifications). slot 0 is SIM 1, slot 1 is SIM 2.
    @PluginMethod
    public void sendSms(PluginCall call) {
        String to = call.getString("to", "");
        String text = call.getString("text", "");
        Integer slotArg = call.getInt("slot", 0);
        int slot = slotArg == null ? 0 : slotArg;
        if (to == null || to.trim().isEmpty() || text == null || text.trim().isEmpty()) {
            call.reject("Number and message are required");
            return;
        }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.SEND_SMS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            call.reject("SMS permission not granted");
            return;
        }
        try {
            SmsManager sm = null;
            try {
                SubscriptionManager subs = getContext().getSystemService(SubscriptionManager.class);
                SubscriptionInfo info = subs.getActiveSubscriptionInfoForSimSlotIndex(slot);
                if (info != null) sm = SmsManager.getSmsManagerForSubscriptionId(info.getSubscriptionId());
            } catch (SecurityException e) {
                // falls back to the default SIM
            }
            if (sm == null) sm = SmsManager.getDefault();
            ArrayList<String> parts = sm.divideMessage(text);
            sm.sendMultipartTextMessage(to.trim(), null, parts, null, null);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not send SMS: " + e.getMessage());
        }
    }

    // ---------- Setup helpers ----------
    // Opens this app's own "App info" page, where "Allow restricted settings" lives
    @PluginMethod
    public void openAppInfo(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    // True when the app may open screens from the background ("Display over other apps")
    @PluginMethod
    public void overlayStatus(PluginCall call) {
        JSObject out = new JSObject();
        out.put("granted", Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(getContext()));
        call.resolve(out);
    }

    // Opens the "Display over other apps" screen for this app
    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            // some phones do not offer this screen
        }
        call.resolve();
    }

    // Best guess whether Android is still blocking accessibility for this sideloaded app
    @PluginMethod
    public void restrictedStatus(PluginCall call) {
        boolean blocked = false;
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                android.app.AppOpsManager ops = (android.app.AppOpsManager)
                    getContext().getSystemService(android.content.Context.APP_OPS_SERVICE);
                int mode = ops.unsafeCheckOpNoThrow("android:access_restricted_settings",
                    android.os.Process.myUid(), getContext().getPackageName());
                blocked = mode != android.app.AppOpsManager.MODE_ALLOWED;
            } catch (Exception e) {
                blocked = false;
            }
        }
        JSObject out = new JSObject();
        out.put("blocked", blocked);
        call.resolve(out);
    }

    // Asks Android to let the app run in the background without battery limits
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            // some phones do not offer this screen
        }
        call.resolve();
    }

    // True when Android is not limiting this app's battery use
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        boolean exempt = true;
        try {
            android.os.PowerManager pm = (android.os.PowerManager)
                getContext().getSystemService(android.content.Context.POWER_SERVICE);
            if (pm != null && Build.VERSION.SDK_INT >= 23) {
                exempt = pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
            }
        } catch (Exception e) {
            exempt = false;
        }
        JSObject out = new JSObject();
        out.put("exempt", exempt);
        call.resolve(out);
    }

    // Phone brand, model and Android version, so the app can show the right setup steps
    @PluginMethod
    public void deviceInfo(PluginCall call) {
        JSObject out = new JSObject();
        out.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
        out.put("brand", Build.BRAND == null ? "" : Build.BRAND);
        out.put("model", Build.MODEL == null ? "" : Build.MODEL);
        out.put("sdk", Build.VERSION.SDK_INT);
        out.put("release", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
        call.resolve(out);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) {
            call.resolve();
            return;
        }
        requestPermissionForAlias("notifications", call, "notifDone");
    }

    @PermissionCallback
    private void notifDone(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void startKeepAlive(PluginCall call) {
        getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE)
            .edit().putBoolean("keepalive", true).apply();
        ContextCompat.startForegroundService(getContext(), new Intent(getContext(), KeepAliveService.class));
        call.resolve();
    }

@PluginMethod
public void stopKeepAlive(PluginCall call) {
    android.content.SharedPreferences sp = getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE);
    sp.edit().putBoolean("keepalive", false).apply();
    if (!sp.getBoolean("portal_on", false) && !EngineCore.running(getContext())) {
        getContext().stopService(new Intent(getContext(), KeepAliveService.class));
    }
    call.resolve();
}

    @PluginMethod
    public void phoneAlert(PluginCall call) {
        Notifier.alert(getContext(), call.getString("kind", ""), call.getString("title", ""), call.getString("text", ""));
        call.resolve();
    }

    // ---------- Native engine switches ----------
    @PluginMethod
    public void setNativeEngine(PluginCall call) {
        android.content.Context ctx = getContext();
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        JSObject out = new JSObject();
        String why = on ? EngineCore.cannotOwn(ctx)
            : (EngineCore.busy(ctx)
                ? "Payments are still waiting or running in the background engine. Wait for them to finish, then switch it off."
                : null);
        if (why != null) {
            out.put("ok", false);
            out.put("reason", why);
            call.resolve(out);
            return;
        }
        EngineCore.setOwner(ctx, on);
        out.put("ok", true);
        out.put("owner", EngineCore.owns(ctx));
        call.resolve(out);
    }

    @PluginMethod
    public void nativeOwner(PluginCall call) {
        JSObject out = new JSObject();
        out.put("owner", EngineCore.owns(getContext()));
        out.put("since", EngineCore.ownerSince(getContext()));
        out.put("running", EngineCore.running(getContext()));
        call.resolve(out);
    }

    @PluginMethod
    public void setNativeRunning(PluginCall call) {
        EngineCore.setRunning(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }

    @PluginMethod
    public void nativeState(PluginCall call) {
        try {
            call.resolve(new JSObject(EngineCore.state(getContext()).toString()));
        } catch (Exception e) {
            call.reject("Could not read the native state: " + e.getMessage());
        }
    }

    @PluginMethod
    public void nativeRelease(PluginCall call) {
        String id = call.getString("id", "");
        if (id != null && !id.isEmpty()) EngineCore.release(getContext(), id);
        call.resolve();
    }
        @PluginMethod
    public void nativeResync(PluginCall call) {
        EngineCore.resync(getContext());
        call.resolve();
    }
        // The app tells the background engine which finished transactions it has saved
    @PluginMethod
    public void nativeAck(PluginCall call) {
        JSArray items = call.getArray("items");
        if (items != null) EngineCore.ack(getContext(), items);
        call.resolve();
    }
    @PluginMethod
public void nativeResumePaused(PluginCall call) {
    boolean process = !"skip".equals(call.getString("choice", "process"));
    int n = EngineCore.resumePaused(getContext(), process);
    JSObject out = new JSObject();
    out.put("count", n);
    out.put("left", EngineCore.pausedCount(getContext()));
    call.resolve(out);
}
    // The app hands a transaction to the native engine, which is then the only thing that dials it
    @PluginMethod
    public void nativeAdopt(PluginCall call) {
        android.content.Context ctx = getContext();
        String json = call.getString("json", "");
        if (json == null || json.isEmpty()) {
            call.reject("Nothing to hand over");
            return;
        }
        try {
            if (!EngineCore.owns(ctx)) {
                String why = EngineCore.cannotOwn(ctx);
                if (why != null) {
                    call.reject(why);
                    return;
                }
                EngineCore.setOwner(ctx, true);
            }
            JSObject out = new JSObject();
            out.put("result", EngineCore.adopt(ctx, new JSONObject(json)));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Could not hand over: " + e.getMessage());
        }
    }
        @PluginMethod
    public void nativeCreateDirect(PluginCall call) {
        android.content.Context ctx = getContext();
        try {
            if (!EngineCore.owns(ctx)) {
                String why = EngineCore.cannotOwn(ctx);
                if (why != null) { call.reject(why); return; }
                EngineCore.setOwner(ctx, true);
            }
            JSObject out = new JSObject();
            out.put("result", EngineCore.createDirect(ctx, call.getData()));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Could not create it: " + e.getMessage());
        }
    }

    @PluginMethod
    public void nativeRetry(PluginCall call) {
        JSObject out = new JSObject();
        out.put("result", EngineCore.retry(getContext(), call.getString("id", "")));
        call.resolve(out);
    }

    @PluginMethod
    public void nativeReschedule(PluginCall call) {
        JSObject out = new JSObject();
        out.put("result", EngineCore.reschedule(getContext(), call.getString("id", ""), call.getLong("at", 0L)));
        call.resolve(out);
    }

    @PluginMethod
    public void nativeHold(PluginCall call) {
        EngineCore.setHeld(getContext(), Boolean.TRUE.equals(call.getBoolean("on", false)));
        call.resolve();
    }
       @PluginMethod
    public void alarmStart(PluginCall call) {
        ReminderAlarm.fire(getContext(), call.getString("key", "test"), call.getString("title", "Reminder"),
            call.getString("text", ""), call.getString("mode", "both"));
        call.resolve();
    }

    @PluginMethod
    public void alarmStop(PluginCall call) {
        ReminderAlarm.stop(getContext());
        call.resolve();
    }

    // The app asks what is ringing, so its popup matches the alarm
    @PluginMethod
    public void alarmState(PluginCall call) {
        JSObject o = new JSObject();
        o.put("ringing", ReminderAlarm.ringing);
        o.put("key", ReminderAlarm.curKey);
        o.put("title", ReminderAlarm.curTitle);
        o.put("text", ReminderAlarm.curText);
        call.resolve(o);
    }

    @PluginMethod
    public void alarmSnooze(PluginCall call) {
        Integer m = call.getInt("minutes", 10);
        ReminderCheck.snooze(getContext(), call.getString("key", ""), m == null ? 10 : m);
        ReminderAlarm.stop(getContext());
        call.resolve();
    }

    // The app's reminder settings plus the latest airtime balance, for the background checker
    @PluginMethod
    public void saveReminders(PluginCall call) {
        String json = call.getString("json", "{}");
        getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE)
            .edit().putString("reminders", json == null ? "{}" : json).apply();
        call.resolve();
    }
    // ---------- USSD Settings page ----------
    @PluginMethod
    public void setUssdSettings(PluginCall call) {
        UssdFlow.apply(call.getData());
        call.resolve();
    }

    // ---------- Push (FCM) ----------
    static void pokeJob() {
        AutoBingwaPlugin p = instance;
        if (p != null) p.notifyListeners("jobPush", new JSObject());
    }

    static void pokeToken() {
        AutoBingwaPlugin p = instance;
        if (p != null) p.notifyListeners("pushToken", new JSObject());
    }

    // This phone's push address, to be sent to the backend with the heartbeat
    @PluginMethod
    public void getPushToken(final PluginCall call) {
        try {
            com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken()
                .addOnCompleteListener(new com.google.android.gms.tasks.OnCompleteListener<String>() {
                    @Override
                    public void onComplete(com.google.android.gms.tasks.Task<String> task) {
                        JSObject out = new JSObject();
                        String t = (task.isSuccessful() && task.getResult() != null) ? task.getResult() : "";
                        if (!t.isEmpty()) {
                            getContext().getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE)
                                .edit().putString("fcm_token", t).apply();
                        }
                        out.put("token", t);
                        call.resolve(out);
                    }
                });
        } catch (Exception e) {
            call.reject("Push is not set up: " + e.getMessage());
        }
    }

    // Jobs that arrived by push and are waiting to be handled
    @PluginMethod
    public void peekPushJobs(PluginCall call) {
        JSObject out = new JSObject();
        try {
            out.put("jobs", new JSArray(PushJobs.peek(getContext()).toString()));
        } catch (JSONException e) {
            out.put("jobs", new JSArray());
        }
        call.resolve(out);
    }

    @PluginMethod
    public void ackPushJobs(PluginCall call) {
        JSArray ids = call.getArray("ids");
        if (ids != null) PushJobs.ack(getContext(), ids);
        call.resolve();
    }

    // ---------- Connect backend ----------
    @PluginMethod
    public void saveCloudDevice(PluginCall call) {
        String id = call.getString("deviceId", "");
        String secret = call.getString("secret", "");
        if (id == null || id.isEmpty() || secret == null || secret.isEmpty()) {
            call.reject("Device id and secret are required");
            return;
        }
               CloudSync.saveDevice(getContext(), id, secret, call.getString("role", "dialer"));
        CloudSync.startLoop(getContext());
               SitelinkNative.startLoop(getContext());
        CloudSync.beat(getContext());
        call.resolve();
    }
    // Wi-Fi backup: the reader phone's address and key, typed on the Connect page
    @PluginMethod
    public void saveLan(PluginCall call) {
        LanClient.save(getContext(), call.getString("addr", ""), call.getString("key", ""));
        call.resolve();
    }
    // The store's key, so the background service can claim Sitelink payments while the web view sleeps
    @PluginMethod
    public void saveSitelinkKey(PluginCall call) {
        SitelinkNative.saveKey(getContext(), call.getString("key", ""));
        call.resolve();
    }
    @PluginMethod
    public void lanInfo(PluginCall call) {
        JSObject out = new JSObject();
        out.put("addr", LanClient.addr(getContext()));
        out.put("key", LanClient.key(getContext()));
        call.resolve(out);
    }
    @PluginMethod
    public void cloudStatus(PluginCall call) {
        JSObject out = new JSObject();
        out.put("paired", CloudSync.paired(getContext()));
        out.put("outbox", CloudSync.outboxSize(getContext()));
                out.put("role", CloudSync.role(getContext()));
        call.resolve(out);
    }
    @PluginMethod
public void moveExport(PluginCall call) {
    try { call.resolve(new JSObject(EngineCore.exportForMove(getContext()).toString())); }
    catch (Exception e) { call.reject(e.getMessage()); }
}

@PluginMethod
public void moveImport(PluginCall call) {
    EngineCore.importFromMove(getContext(), call.getData().optLong("chargesTotal", 0),
        call.getData().optString("dialed", "|"));
    call.resolve();
}

@PluginMethod
public void signOutPhone(PluginCall call) {
    android.content.Context ctx = getContext();
    if (CloudSync.outboxSize(ctx) > 0) { call.reject("Results are still being sent. Try again shortly."); return; }
    String why = EngineCore.signOutPhone(ctx);
    if (why != null) { call.reject(why); return; }
    CloudSync.forget(ctx);
    EngineStore.clear(ctx);
    SitelinkNative.saveKey(ctx, "");
    ctx.getSharedPreferences("autobingwa_prefs", android.content.Context.MODE_PRIVATE).edit()
        .putBoolean("portal_on", false).putBoolean("keepalive", false)
        .remove("portal_id").remove("portal_secret").remove("portal_snapshot").apply();
    portalNative(false);
    ctx.stopService(new Intent(ctx, KeepAliveService.class));
    call.resolve();
}
    // One buzz that still works on silent, because it uses the alarm channel
    @PluginMethod
    public void buzz(PluginCall call) {
        Integer msArg = call.getInt("ms", 400);
        long ms = msArg == null ? 400 : msArg;
        android.os.Vibrator v = (android.os.Vibrator) getContext().getSystemService(android.content.Context.VIBRATOR_SERVICE);
        if (v == null || !v.hasVibrator()) {
            call.resolve();
            return;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            v.vibrate(
                android.os.VibrationEffect.createOneShot(ms, android.os.VibrationEffect.DEFAULT_AMPLITUDE),
                android.os.VibrationAttributes.createForUsage(android.os.VibrationAttributes.USAGE_ALARM));
        } else if (Build.VERSION.SDK_INT >= 26) {
            v.vibrate(
                android.os.VibrationEffect.createOneShot(ms, android.os.VibrationEffect.DEFAULT_AMPLITUDE),
                new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ALARM).build());
        } else {
            v.vibrate(ms);
        }
        call.resolve();
    }
}