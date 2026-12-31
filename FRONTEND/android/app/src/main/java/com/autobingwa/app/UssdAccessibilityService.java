package com.autobingwa.app;

import android.accessibilityservice.AccessibilityService;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.regex.Pattern;

public class UssdAccessibilityService extends AccessibilityService {
    private static final String TAG = "AutoBingwa";
    public static volatile UssdAccessibilityService instance;
    public static final LinkedBlockingQueue<Dialog> events = new LinkedBlockingQueue<>();
    private static volatile String lastText = "";
    private static volatile String lastLogged = "";
    private static volatile boolean active = false;
    private static volatile boolean progressSeen = false;
    // The reason the last typeAndSend failed. The flow puts it in the transaction's response.
    public static volatile String lastFail = "";
    public static volatile String lastListed = "";
    // ---------- USSD Settings page (set by configure) ----------
    private static volatile long keyDelayMs = 50;
    private static volatile long okDelayMs = 10;
    private static volatile long stabilityMs = 150;
    private static volatile int inputRetries = 2;
    private static volatile long inputSearchMs = 200;
    private static volatile long rootWaitMs = 0;
    private static volatile long stepWaitMs = 100;
    private static volatile long pollMs = 30;
    private long pendingSince = 0;

    public static void configure(org.json.JSONObject u) {
        if (u == null) return;
        keyDelayMs = Math.max(0, u.optLong("keyInputDelayMs", 50));
        okDelayMs = Math.max(0, u.optLong("okButtonDelayMs", 10));
        stabilityMs = Math.max(0, u.optLong("screenStabilityMs", 150));
        inputRetries = (int) Math.max(0, Math.min(6, u.optLong("inputRetries", 2)));
        inputSearchMs = Math.max(0, u.optLong("inputSearchMs", 200));
        rootWaitMs = Math.max(0, u.optLong("rootNodeMs", 0));
        stepWaitMs = Math.max(20, u.optLong("stepTimeoutMs", 100));
        pollMs = Math.max(30, u.optLong("checkIntervalMs", 30));
    }

    private static void pause(long ms) {
        if (ms <= 0) return;
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
    // The last USSD window that was found, reused if Android stops listing it for a moment
    private volatile AccessibilityNodeInfo lastRoot = null;
    private volatile long lastNoWinLog = 0;

    // The input box and Send button of the newest dialog, found while reading it.
    // typeAndSend uses them directly so it does not have to search the screen again.
    private volatile AccessibilityNodeInfo cachedBox = null;
    private volatile AccessibilityNodeInfo cachedSend = null;
    private volatile String cachedFor = "";
    // A screen that did not look fully drawn yet; it must look the same on the next scan to count
    private volatile String pendingText = "";

    // Only a pure progress window counts as progress. A real message that merely contains "please wait" does not.
     private static final Pattern PROGRESS = Pattern.compile(
        "^((initiated ussd session|ussd code running|running ussd code|ussd running|running|please wait|loading|sending request|sending|connecting)[\\s.\\u2026]*)+$");
    // While a transaction runs, also look at the USSD window this often
    private static final long POLL_MS = 30;
    // Phone popups that are not USSD replies
    private static final Pattern PHONE_NOTICE = Pattern.compile(
        "mobile data (is |was |has been )?(turned |switched )?off", Pattern.CASE_INSENSITIVE);
    // The USSD window is read on its OWN thread, never the main thread. Reading it walks the window tree
    // many times a second; on the main thread that starved the app's screen ("isn't responding").
    private volatile android.os.HandlerThread scanThread;
    private volatile Handler handler;
       private volatile android.os.HandlerThread eventThread;
    private volatile Handler eventHandler;
    private final Object readLock = new Object();
    private final java.util.concurrent.atomic.AtomicLong readSeq = new java.util.concurrent.atomic.AtomicLong();
    private long appliedSeq = 0;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
     // The keyboard is only given back this long after the LAST payment, not after every payment
    private static final long KEYBOARD_RESTORE_MS = 3_000;
    private long lastKbCheck = 0;
    private final Runnable restoreKeyboard = new Runnable() {
        @Override public void run() { if (!active) keyboardHidden(false); }
    };

    // Called while a USSD window is being read. If something turned the keyboard back on, hide it again.
    private void ensureKeyboardHidden() {
        if (Build.VERSION.SDK_INT < 24) return;
        long now = System.currentTimeMillis();
        if (now - lastKbCheck < 1000) return; // check at most once a second
        lastKbCheck = now;
        try {
            AccessibilityService.SoftKeyboardController kc = getSoftKeyboardController();
            if (kc != null && kc.getShowMode() != AccessibilityService.SHOW_MODE_HIDDEN) {
                mainHandler.post(new Runnable() {
                    @Override public void run() { keyboardHidden(true); }
                });
            }
        } catch (Exception ignored) { }
    }
    private void safeScan() {
        try { scanNow(); } catch (Throwable t) { Log.d(TAG, "scan error: " + t); }
    }
    private final Runnable scan = new Runnable() {
        @Override public void run() { safeScan(); }
    };
        // Reads popups that arrive after a run has ended. It only reads, it never taps anything.
    private volatile String lastLate = "";
    private final Runnable lateScan = new Runnable() {
        @Override public void run() {
            try {
                for (AccessibilityWindowInfo w : getWindows()) {
                    AccessibilityNodeInfo r = w.getRoot();
                    if (r == null || r.getPackageName() == null) continue;
                    CharSequence pkg = r.getPackageName();
                    if (!isPhonePkg(pkg) && !isSimPkg(pkg)) continue;
                    StringBuilder sb = new StringBuilder();
                    walk(r, sb, new boolean[] { false });
                    String text = sb.toString().trim();
if (text.isEmpty()) continue;
                    lastLate = text;
                    Log.d(TAG, "popup from " + pkg + ": " + text.replace('\n', ' '));
                    checkSale(text);
                                        // Close it only if it follows one of our own dials, not one you dialed by hand
                    if (!active && (UssdFlow.busy || System.currentTimeMillis() - UssdFlow.lastRunEnd < 30_000)
                            && dialogShowing(r)) {
                        closeAll();
                    }
                }
            } catch (Throwable t) {
                Log.d(TAG, "late scan error: " + t);
            }
        }
    };

    // SIM Toolkit popups ("Safaricom Message") can come from their own app
    private boolean isSimPkg(CharSequence p) {
        return p != null && p.toString().toLowerCase(Locale.ROOT).contains("stk");
    }
    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (!active) return;
            safeScan();
            handler.postDelayed(this, Math.max(pollMs, 100));
        }
    };
    private String lastSale = "";
    private long lastSaleAt = 0;

    // Hands a pop-up to the engine, which checks whether it confirms a sale
    private void checkSale(String text) {
        if (text == null || text.isEmpty()) return;
        synchronized (events) {
            long now = System.currentTimeMillis();
            if (text.equals(lastSale) && now - lastSaleAt < 60_000) return; // already handled
            lastSale = text;
            lastSaleAt = now;
        }
        EngineCore.onLateScreen(getApplicationContext(), text, true);
    }

    // Reads phone and SIM pop-ups, even while another payment is dialing. It never taps anything.
    private final Runnable saleScan = new Runnable() {
        @Override public void run() {
            try {
                for (AccessibilityWindowInfo w : getWindows()) {
                    AccessibilityNodeInfo r = w.getRoot();
                    if (r == null) continue;
                    CharSequence pkg = r.getPackageName();
                    if (!isPhonePkg(pkg) && !isSimPkg(pkg)) continue;
                    StringBuilder sb = new StringBuilder();
                    walk(r, sb, new boolean[] { false });
                    checkSale(sb.toString().trim());
                }
            } catch (Throwable t) {
                Log.d(TAG, "sale scan error: " + t);
            }
        }
    };
    public static class Dialog {
        public final String text;
        public final boolean hasInput;
        Dialog(String t, boolean i) { text = t; hasInput = i; }
    }

    // Called when a USSD run starts and ends
    public static void begin() {
        events.clear();
        lastText = "";
        lastLogged = "";
        lastFail = "";
        progressSeen = false;
        active = true;
        final UssdAccessibilityService s = instance;
        if (s != null) {
            s.mainHandler.removeCallbacks(s.restoreKeyboard); // the next payment cancels the pending keyboard restore
            s.lastRoot = null;
            s.cachedBox = null;
            s.cachedSend = null;
            s.cachedFor = "";
            s.pendingText = "";
            s.handler.removeCallbacks(s.poll); // never run two polling loops at once
                       s.handler.removeCallbacks(s.lateScan);
            s.mainHandler.post(new Runnable() {
                @Override public void run() { s.keyboardHidden(true); }
            });
            s.handler.post(s.poll);
        }
    }

    public static void end() {
        active = false;
        final UssdAccessibilityService s = instance;
        if (s != null) {
            s.handler.removeCallbacks(s.poll);
            s.handler.removeCallbacks(s.scan);
            s.cachedBox = null;
            s.cachedSend = null;
            s.mainHandler.removeCallbacks(s.restoreKeyboard);
            s.mainHandler.postDelayed(s.restoreKeyboard, KEYBOARD_RESTORE_MS); // keyboard returns only after the last payment
        }
    }
    // True if a "USSD code running" window was seen since the last value was sent
    public static boolean sawProgress() {
        return progressSeen;
    }

    // Keeps the on-screen keyboard from opening over the USSD dialog while a purchase runs.
    // It is switched back to normal as soon as the run ends.
    private void keyboardHidden(boolean hide) {
        if (Build.VERSION.SDK_INT < 24) return;
        try {
            AccessibilityService.SoftKeyboardController c = getSoftKeyboardController();
            if (c != null) {
                c.setShowMode(hide ? AccessibilityService.SHOW_MODE_HIDDEN : AccessibilityService.SHOW_MODE_AUTO);
            }
        } catch (Exception e) {
            Log.d(TAG, "keyboard mode not changed: " + e);
        }
    }

    @Override protected void onServiceConnected() {
        android.os.HandlerThread t = new android.os.HandlerThread("ab-ussd-scan",
            android.os.Process.THREAD_PRIORITY_FOREGROUND);
        t.start();
        scanThread = t;
        handler = new Handler(t.getLooper());
             eventThread = new android.os.HandlerThread("ab-ussd-event",
            android.os.Process.THREAD_PRIORITY_FOREGROUND);
        eventThread.start();
        eventHandler = new Handler(eventThread.getLooper());
        instance = this;
    }
    @Override public void onInterrupt() {}
    @Override public boolean onUnbind(android.content.Intent i) {
       mainHandler.removeCallbacks(restoreKeyboard);
        keyboardHidden(false);
        instance = null;
        android.os.HandlerThread t = scanThread;
        if (t != null) t.quitSafely();
               if (eventThread != null) eventThread.quitSafely();
        return super.onUnbind(i);
    }

    private boolean isOwnPkg(CharSequence p) {
        return p != null && p.toString().equalsIgnoreCase(getPackageName());
    }

    // The phone's own USSD window. AutoBingwa's own screens never count.
private static final java.util.List<String> PHONE_APPS = java.util.Arrays.asList(
    "com.android.phone", "com.android.server.telecom", "com.android.dialer",
    "com.google.android.dialer", "com.android.incallui",
    "com.samsung.android.dialer", "com.samsung.android.incallui");

private boolean isPhonePkg(CharSequence p) {
    return p != null && PHONE_APPS.contains(p.toString());
}

    // A window from an unknown package still counts if it looks like a USSD dialog:
    // an input box and Android's own positive (Send) button.
// Never search other apps' screens for a USSD window
private boolean looksLikeUssd(AccessibilityNodeInfo r) {
    return false;
}
    // Like phoneRoot(), but may keep looking for a while. Worker thread only, never the main thread.
    private AccessibilityNodeInfo phoneRootWait(long waitMs) {
        AccessibilityNodeInfo r = phoneRoot();
        long end = System.currentTimeMillis() + waitMs;
        while (r == null && System.currentTimeMillis() < end) {
            pause(20);
            r = phoneRoot();
        }
        return r;
    }
        private boolean isPhoneNotice(AccessibilityNodeInfo r) {
        StringBuilder sb = new StringBuilder();
        boolean[] input = { false };
        walk(r, sb, input);
        return !input[0] && PHONE_NOTICE.matcher(sb.toString().replace('\n', ' ')).find();
    }
     private long lap(String what, long since) {
        long now = System.currentTimeMillis();
        if (now - since > 150) Log.d(TAG, "SLOW window lookup part " + what + " " + (now - since) + "ms");
        return now;
    }
    private final java.util.Set<Integer> otherWindows =
        java.util.Collections.synchronizedSet(new java.util.HashSet<Integer>());

    private AccessibilityNodeInfo rootIfPhone(AccessibilityWindowInfo w) {
        if (otherWindows.contains(w.getId())) return null;
        AccessibilityNodeInfo r = w.getRoot();
        if (r == null || r.getPackageName() == null) return null;
        if (!isPhonePkg(r.getPackageName()) && !isSimPkg(r.getPackageName())) {
            otherWindows.add(w.getId());
            return null;
        }
        return r;
    }
        // True when the active window is one already known not to be the phone's (e.g. our own app)
    private boolean activeIsOther() {
        try {
            for (AccessibilityWindowInfo w : getWindows()) {
                if (w.isActive()) return otherWindows.contains(w.getId());
            }
        } catch (Exception ignored) { }
        return false;
    }
    private AccessibilityNodeInfo phoneRoot() {
        long t = System.currentTimeMillis();
        try {
            AccessibilityNodeInfo a = activeIsOther() ? null : getRootInActiveWindow();
            t = lap("activeRoot", t);
            boolean usable = a != null && isPhonePkg(a.getPackageName()) && checkDialog(a, true);
            t = lap("dialogShowing", t);
            if (usable) { lastRoot = a; return a; }
        } catch (Exception ignored) { }

        StringBuilder seen = new StringBuilder();
        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            t = lap("getWindows", t);
            for (AccessibilityWindowInfo w : windows) {
                AccessibilityNodeInfo r = rootIfPhone(w);
                t = lap("windowRoot", t);
                if (r == null) continue;
                seen.append(r.getPackageName()).append(' ');
                boolean match = (isPhonePkg(r.getPackageName()) || looksLikeUssd(r)) && !isPhoneNotice(r);
                t = lap("windowNotice " + r.getPackageName(), t);
                if (match) { lastRoot = r; return r; }
            }
        } catch (Exception e) {
            // fall through to the active window
        }

        AccessibilityNodeInfo r = activeIsOther() ? null : getRootInActiveWindow();
        t = lap("activeRoot2", t);
        if (r != null) {
            seen.append("active=").append(r.getPackageName());
            if ((isPhonePkg(r.getPackageName()) || looksLikeUssd(r)) && !isPhoneNotice(r)) { lastRoot = r; return r; }
        }
        AccessibilityNodeInfo last = lastRoot;
        if (last != null) {
            try {
                boolean alive = last.refresh();
                t = lap("refreshLast", t);
                if (alive) return last;
            } catch (Exception e) {
                // the window is gone
            }
        }
        long nowMs = System.currentTimeMillis();
        lastListed = seen.length() == 0 ? "nothing" : seen.toString().trim();
        if (active && nowMs - lastNoWinLog > 1500) {
            lastNoWinLog = nowMs;
            Log.d(TAG, "no USSD window; Android listed: " + lastListed);
        }
        return null;
    }

       @Override
    public void onAccessibilityEvent(AccessibilityEvent e) {
        CharSequence from = e.getPackageName();
if (isSimPkg(from) || (!active && isPhonePkg(from))) {
            handler.removeCallbacks(saleScan);
            handler.postDelayed(saleScan, 150);
        }
        // While a run is active, the phone's windows belong to that run, so only SIM popups are read here
        if (isSimPkg(from) || (!active && isPhonePkg(from))) {
            handler.removeCallbacks(lateScan);
            handler.postDelayed(lateScan, 400); // give the popup time to finish drawing
        }
        if (!active) return;
        if (e.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            Log.d(TAG, "window changed to " + e.getPackageName() + " / " + e.getClassName());
        }
        if (!isPhonePkg(e.getPackageName())) return;
final AccessibilityNodeInfo source = e.getSource();
if (source != null) {
    eventHandler.post(new Runnable() {
        @Override public void run() {
            try {
                if (!active) return;
                long e0 = System.currentTimeMillis();
                AccessibilityNodeInfo top = source;
                while (top.getParent() != null) top = top.getParent();
                Log.d(TAG, "EVENT climb " + (System.currentTimeMillis() - e0) + "ms win=" + top.getWindowId());
                if (top.refresh() && isPhonePkg(top.getPackageName())
                        && checkDialog(top, true)) {
                    lastRoot = top;
                    readRoot(top);
                }
            } catch (Throwable t) {
                Log.d(TAG, "event scan error: " + t);
            }
        }
    });
}
   // Look right away. A burst of events collapses into one look.
        if (source == null) {
            handler.removeCallbacks(scan);
            handler.post(scan);
        }
    }

    private static boolean isButtonWord(String t) {
        String s = t.trim().toLowerCase(Locale.ROOT);
        return s.equals("send") || s.equals("cancel") || s.equals("ok") || s.equals("reply") || s.equals("dismiss");
    }

    private void scanNow() {
        if (!active) return;
        long t0 = System.currentTimeMillis();
AccessibilityNodeInfo root = phoneRoot();
long t1 = System.currentTimeMillis();
if (root != null) readRoot(root);
Log.d(TAG, "SCAN find=" + (t1 - t0) + "ms read=" + (System.currentTimeMillis() - t1)
        + "ms win=" + (root == null ? -1 : root.getWindowId()));
}
    private void readRoot(AccessibilityNodeInfo root) {
        long seq = readSeq.incrementAndGet();
        ensureKeyboardHidden();
        StringBuilder sb = new StringBuilder();
        boolean[] input = { false };
        walk(root, sb, input);
        String text = sb.toString().trim();
        if (text.isEmpty()) return;
        String norm = text.replace('\n', ' ').trim().toLowerCase(Locale.ROOT);
        boolean progress = !input[0] && PROGRESS.matcher(norm).matches();
        AccessibilityNodeInfo box = input[0] ? findEditable(root) : null;
        AccessibilityNodeInfo send = progress ? null : sendButton(root);

        synchronized (readLock) {
            if (seq < appliedSeq) return; // a newer read already finished
            appliedSeq = seq;
            if (!text.equals(lastLogged)) {
                lastLogged = text;
                Log.d(TAG, "USSD window input=" + input[0] + " progress=" + progress + " text=" + text.replace('\n', ' '));
            }
            if (progress) { progressSeen = true; pendingText = ""; return; }
            if (text.equals(lastText)) return;

            if (!(send != null && input[0] && box != null)) {
                long now = System.currentTimeMillis();
                if (!text.equals(pendingText)) {
                    pendingText = text;
                    pendingSince = now;
                    handler.postDelayed(scan, Math.max(20, stabilityMs));
                    return;
                }
                if (now - pendingSince < stabilityMs) {
                    handler.postDelayed(scan, Math.max(20, stabilityMs - (now - pendingSince)));
                    return;
                }
            }
            pendingText = "";
            lastText = text;
            cachedBox = box;
            cachedSend = send;
            cachedFor = text;
            events.offer(new Dialog(text, input[0]));
        }
    }

    // True when a USSD window is on screen right now
    public boolean windowOpen() {
        return phoneRoot() != null;
    }
    // The text of the USSD window on screen right now ("" if none)
    public String currentText() {
        AccessibilityNodeInfo root = phoneRoot();
        if (root == null) return "";
        StringBuilder sb = new StringBuilder();
        walk(root, sb, new boolean[] { false });
        return sb.toString().trim();
    }

    private void walk(AccessibilityNodeInfo n, StringBuilder sb, boolean[] input) {
        if (n == null) return;
        String cls = n.getClassName() == null ? "" : n.getClassName().toString();
        if (cls.endsWith("EditText") || n.isEditable()) input[0] = true;
        else if (!cls.endsWith("Button") && n.getText() != null && n.getChildCount() == 0
                 && !isButtonWord(n.getText().toString())) {
            sb.append(n.getText()).append('\n');
        }
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), sb, input);
    }

    private AccessibilityNodeInfo findEditable(AccessibilityNodeInfo n) {
        if (n == null) return null;
        String cls = n.getClassName() == null ? "" : n.getClassName().toString();
        if (cls.endsWith("EditText") || n.isEditable()) return n;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo r = findEditable(n.getChild(i));
            if (r != null) return r;
        }
        return null;
    }

    private AccessibilityNodeInfo byId(AccessibilityNodeInfo root, String id) {
        try {
            List<AccessibilityNodeInfo> l = root.findAccessibilityNodeInfosByViewId(id);
            if (l != null && !l.isEmpty()) return l.get(0);
        } catch (Exception e) {
            // fall back to text matching
        }
        return null;
    }

    private AccessibilityNodeInfo byText(AccessibilityNodeInfo n, String... names) {
        if (n == null) return null;
        CharSequence t = n.getText() != null ? n.getText() : n.getContentDescription();
        if (t != null && (n.isClickable() || (n.getClassName() != null && n.getClassName().toString().endsWith("Button")))) {
            String s = t.toString().trim().toLowerCase(Locale.ROOT);
            for (String name : names) if (s.equals(name)) return n;
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo r = byText(n.getChild(i), names);
            if (r != null) return r;
        }
        return null;
    }

    // Last resort: the first enabled Button that is not Cancel / Dismiss / Close
    private AccessibilityNodeInfo anyPositiveButton(AccessibilityNodeInfo n) {
        if (n == null) return null;
        String cls = n.getClassName() == null ? "" : n.getClassName().toString();
        if (cls.endsWith("Button") && n.isEnabled()) {
            String s = n.getText() == null ? "" : n.getText().toString().trim().toLowerCase(Locale.ROOT);
            if (!s.equals("cancel") && !s.equals("dismiss") && !s.equals("close")) return n;
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo r = anyPositiveButton(n.getChild(i));
            if (r != null) return r;
        }
        return null;
    }

    private AccessibilityNodeInfo sendButton(AccessibilityNodeInfo root) {
        AccessibilityNodeInfo b = byId(root, "android:id/button1"); // the positive button: Send / OK
        if (b == null) b = byText(root, "send", "ok", "reply");
        if (b == null) b = anyPositiveButton(root);
        return b;
    }

    private boolean click(AccessibilityNodeInfo n) {
        AccessibilityNodeInfo cur = n;
        for (int i = 0; i < 4 && cur != null; i++) {
            if (cur.isClickable() && cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
            cur = cur.getParent();
        }
        return n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    private String boxText(AccessibilityNodeInfo box) {
        try { box.refresh(); } catch (Exception e) { /* keep going */ }
        CharSequence t = box.getText();
        return t == null ? "" : t.toString().trim();
    }

    // Puts the value straight into the box WITHOUT focusing it, so the keyboard never opens.
    // Only if that is refused does it focus the box and paste (the keyboard is hidden anyway during a run).
    private boolean setText(AccessibilityNodeInfo box, String value) {
        Bundle b = new Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        if (box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) return true;
        try {
            box.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("ab", value));
            return box.performAction(AccessibilityNodeInfo.ACTION_PASTE);
        } catch (Exception e) {
            return false;
        }
    }

    // Fast path: the box and button were found while the dialog was read, so use them directly.
    // Returns false when anything looks off, and the normal path then searches the screen again.
    private boolean fastTypeAndSend(String value) {
        AccessibilityNodeInfo box = cachedBox;
        AccessibilityNodeInfo send = cachedSend;
        if (box == null || send == null || !cachedFor.equals(lastText)) return false;
        long t0 = System.currentTimeMillis();
        Bundle b = new Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        if (!box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) return false; // old node, dialog moved on
        if (!boxText(box).equals(value)) return false; // the normal path waits for it properly
                pause(keyDelayMs);
        if (!click(send)) return false;
        progressSeen = false;
        lastFail = "";
        Log.d(TAG, "typeAndSend fast '" + value + "' took " + (System.currentTimeMillis() - t0) + "ms");
        return true;
    }

    // Types the value into the USSD dialog and presses Send. On failure, lastFail says why.
    public boolean typeAndSend(String value) {
        if (fastTypeAndSend(value)) return true;

        AccessibilityNodeInfo root = phoneRootWait(rootWaitMs);
        if (root == null) { lastFail = "no USSD window found"; return false; }
        AccessibilityNodeInfo box = findEditable(root);
        AccessibilityNodeInfo send = sendButton(root);
                if (box == null && inputSearchMs > 0) {
            long endSearch = System.currentTimeMillis() + inputSearchMs;
            while (box == null && System.currentTimeMillis() < endSearch) {
                pause(20);
                AccessibilityNodeInfo r2 = phoneRoot();
                if (r2 == null) continue;
                root = r2;
                box = findEditable(root);
                if (box != null) send = sendButton(root);
            }
        }
        Log.d(TAG, "typeAndSend pkg=" + root.getPackageName() + "/" + root.getClassName() + " box=" + (box != null) + " send=" + (send != null));
        if (box == null) { lastFail = "input box not found"; return false; }
        if (send == null) { lastFail = "Send button not found"; return false; }

        boolean set = setText(box, value);
        Log.d(TAG, "typeAndSend setText=" + set);
        if (!set) { lastFail = "the input box refused the text"; return false; }
        // The text must be in the box within the Step Timeout. If not, enter it again (Input Retries times).
        for (int tryNo = 0; tryNo <= inputRetries && !boxText(box).equals(value); tryNo++) {
            if (tryNo > 0) setText(box, value);
            long endWait = System.currentTimeMillis() + stepWaitMs;
            while (!boxText(box).equals(value) && System.currentTimeMillis() < endWait) {
                pause(10);
            }
        }
        pause(keyDelayMs);

        // Press Send right away. Only if that fails, look the button up again (the dialog may have redrawn).
        boolean clicked = click(send);
        if (!clicked) {
            AccessibilityNodeInfo root2 = phoneRoot();
            AccessibilityNodeInfo send2 = root2 != null ? sendButton(root2) : null;
            clicked = send2 != null && click(send2);
        }
        Log.d(TAG, "typeAndSend clicked=" + clicked);
        if (!clicked) { lastFail = "the Send button did not respond"; return false; }
        progressSeen = false; // from here, any progress window belongs to this step
        lastFail = "";
        return true;
    }

    // Closes whatever USSD window is open. Never touches AutoBingwa's own screens.
    public void dismiss() {
        AccessibilityNodeInfo root = phoneRoot();
        if (root == null) return;
        AccessibilityNodeInfo b = byId(root, "android:id/button2"); // Cancel, when there is an input box
        if (b == null) b = byId(root, "android:id/button1");        // OK on a final message
        if (b == null) b = byText(root, "cancel", "ok", "dismiss", "close");
                pause(okDelayMs);
        if (b == null || !click(b)) performGlobalAction(GLOBAL_ACTION_BACK);
    }
        // True when a USSD dialog (menu, message or progress window) is really on screen
    private boolean dialogShowing(AccessibilityNodeInfo r) {
        return checkDialog(r, false);
    }

    // Reads the window once. With skipNotice, phone popups that are not USSD replies are rejected.
    private boolean checkDialog(AccessibilityNodeInfo r, boolean skipNotice) {
        if (r == null) return false;
        StringBuilder sb = new StringBuilder();
        boolean[] found = { false, false }; // input box, dialog button
        inspect(r, sb, found);
        String norm = sb.toString().replace('\n', ' ').trim().toLowerCase(Locale.ROOT);
        if (skipNotice && !found[0] && PHONE_NOTICE.matcher(norm).find()) return false;
        return found[0] || found[1] || (!norm.isEmpty() && PROGRESS.matcher(norm).matches());
    }

    private void inspect(AccessibilityNodeInfo n, StringBuilder sb, boolean[] found) {
        if (n == null) return;
        String id = n.getViewIdResourceName();
        if ("android:id/button1".equals(id) || "android:id/button2".equals(id)) found[1] = true;
        String cls = n.getClassName() == null ? "" : n.getClassName().toString();
        if (cls.endsWith("EditText") || n.isEditable()) found[0] = true;
        else if (!cls.endsWith("Button") && n.getText() != null && n.getChildCount() == 0
                 && !isButtonWord(n.getText().toString())) {
            sb.append(n.getText()).append('\n');
        }
        for (int i = 0; i < n.getChildCount(); i++) inspect(n.getChild(i), sb, found);
    }
    // True when a USSD dialog is on screen right now
    public boolean ussdDialogShowing() {
        return dialogShowing(phoneRoot());
    }
    // Closes the USSD window and checks that it is really gone. Returns true when it is closed.
    public boolean closeAll() {
        lastRoot = null; // never trust an old window
        for (int i = 0; i < 6; i++) {
            AccessibilityNodeInfo root = phoneRoot();
            if (!dialogShowing(root)) { lastRoot = null; return true; }
                      StringBuilder seen = new StringBuilder();
            walk(root, seen, new boolean[] { false });
            checkSale(seen.toString().trim());
            AccessibilityNodeInfo b = byId(root, "android:id/button2"); // Cancel
            if (b == null) b = byId(root, "android:id/button1");        // OK
            if (b == null) b = byText(root, "cancel", "ok", "dismiss", "close");
            boolean clicked = b != null && click(b);
            if (!clicked || i >= 2) performGlobalAction(GLOBAL_ACTION_BACK); // Back as a fallback
            long until = System.currentTimeMillis() + 400;
            while (System.currentTimeMillis() < until) {
                pause(40);
                lastRoot = null;
                if (!dialogShowing(phoneRoot())) break; // gone already, no need to wait the rest
            }
            lastRoot = null;
        }
        return !dialogShowing(phoneRoot());
    }
        // Presses OK on the airtime "transferred" pop-up, whichever app shows it
    public void closeTransferPopup() {
        Pattern sent = Pattern.compile("success[a-z]*\\s+transfer|you\\s+have\\s+transferred",
            Pattern.CASE_INSENSITIVE);
        try {
            for (AccessibilityWindowInfo w : getWindows()) {
                AccessibilityNodeInfo r = w.getRoot();
                if (r == null || isOwnPkg(r.getPackageName())) continue;
                StringBuilder sb = new StringBuilder();
                walk(r, sb, new boolean[] { false });
                String text = sb.toString().replace('\n', ' ');
                if (!sent.matcher(text).find()) continue;
                AccessibilityNodeInfo b = byText(r, "ok", "dismiss", "close");
                if (b == null) b = byId(r, "android:id/button1");
                boolean clicked = b != null && click(b);
                Log.d(TAG, "transfer pop-up from " + r.getPackageName() + " closed=" + clicked);
            }
        } catch (Exception e) {
            Log.d(TAG, "transfer pop-up: " + e);
        }
    }
        // Hides or restores the on-screen keyboard right now (used around a USSD run)
    public static void keyboard(final boolean hide) {
        final UssdAccessibilityService s = instance;
        if (s == null) return;
        s.mainHandler.post(new Runnable() {
            @Override public void run() { s.keyboardHidden(hide); }
        });
    }
}