package com.autobingwa.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

public class SmsReceiver extends BroadcastReceiver {
    private static final String TAG = "AutoBingwa";
    // "UJ12ABC345 Confirmed. You have received ..." from any sender
    private static final Pattern PAYMENT =
        Pattern.compile("^\\s*[A-Z0-9]{10}\\s+Confirmed", Pattern.CASE_INSENSITIVE);

    // Tune SILENT_MS to a bit more than twice how often your JS calls heartbeat()
    private static final long SILENT_MS = 4000;       // web engine counts as asleep after this
    private static final long WAKE_COOLDOWN_MS = 5000; // minimum gap between wake-ups
    private static final long RECHECK_MS = 6000;      // look again if it is still silent

    // One worker keeps messages in the order they arrived
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private static final AtomicInteger QUEUED = new AtomicInteger(0);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        final Context app = context.getApplicationContext();
        final long receivedAt = System.currentTimeMillis();
        final SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (parts == null || parts.length == 0) {
            Log.d(TAG, "no message parts");
            return;
        }

        final PendingResult pending = goAsync();

        // Keep the CPU awake until the message is saved and the engine is told
        PowerManager.WakeLock wl = null;
        try {
            PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "autobingwa:sms");
                wl.acquire(20000);
            }
        } catch (Exception e) {
            Log.w(TAG, "wake lock failed", e);
        }
        final PowerManager.WakeLock lock = wl;

        QUEUED.incrementAndGet();
        WORK.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    handle(app, parts, receivedAt);
                } catch (Exception e) {
                    Log.e(TAG, "SmsReceiver failed", e);
                } finally {
                    QUEUED.decrementAndGet();
                    try { if (lock != null && lock.isHeld()) lock.release(); } catch (Exception ignored) { }
                    if (pending != null) pending.finish();
                }
            }
        });
    }

    private void handle(Context context, SmsMessage[] parts, long receivedAt) {
        String sender = parts[0].getOriginatingAddress();
        if (sender == null) sender = "";

        StringBuilder body = new StringBuilder();
        for (SmsMessage p : parts) {
            String piece = p.getMessageBody();
            if (piece != null) body.append(piece);
        }
        String text = body.toString();

        // Compare letters only, so "M-PESA", "MPESA" and "Mpesa " all match
        String letters = sender.toUpperCase(Locale.ROOT).replaceAll("[^A-Z]", "");
        boolean fromSender = letters.contains("MPESA") || letters.contains("SAFARICOM");
        boolean payment = PAYMENT.matcher(text).find();
        // Bingwa commission messages are kept whoever sends them
        String lower = text.toLowerCase(Locale.ROOT);
        boolean commission = lower.contains("total commission this week")
                || lower.contains("thank you for choosing safaricom")
                || lower.contains("recommendation failed")
                || lower.contains("submitted successfully")
                || lower.contains("already been recommended")
                || lower.contains("line is inactive");
        boolean keep = fromSender || payment || commission;
        Log.d(TAG, "SMS from '" + sender + "' keep=" + keep + " payment=" + payment + " commission=" + commission);
        if (!keep) return;

        // 1. Save and tell the engine first. Nothing slow comes before this.
        SmsStore.add(context, sender, text, parts[0].getTimestampMillis());
        AutoBingwaPlugin.poke();
        Log.d(TAG, "saved to queue " + (System.currentTimeMillis() - receivedAt) + "ms after arrival");

        // 2. If the web engine is not beating, bring the app forward now
        if (payment) wakeIfSilent(context, receivedAt);

        // 3. Safety-net inbox scan, on its own thread: it must never keep the next SMS waiting or hold the broadcast open
        if (QUEUED.get() <= 1) scanSoon(context);
    }

    private static final ExecutorService SCAN = Executors.newSingleThreadExecutor();
    private static final java.util.concurrent.atomic.AtomicBoolean scanning =
        new java.util.concurrent.atomic.AtomicBoolean(false);

    private static void scanSoon(final Context context) {
        if (!scanning.compareAndSet(false, true)) return; // one scan at a time is enough
        SCAN.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    int extra = SmsCatchUp.scan(context);
                    if (extra > 0) AutoBingwaPlugin.poke();
                } catch (Throwable t) {
                    Log.e(TAG, "catch-up scan", t);
                } finally {
                    scanning.set(false);
                }
            }
        });
    }

    private void wakeIfSilent(final Context context, final long receivedAt) {
        if (!KeepAliveService.active || EngineCore.owns(context)) return;

        long now = System.currentTimeMillis();
        if (now - AutoBingwaPlugin.lastBeat > SILENT_MS
                && now - KeepAliveService.lastWakeAt > WAKE_COOLDOWN_MS) {
            Log.w(TAG, "payment arrived, web engine silent, waking the app");
            wake(context);
        }

        // If it still has not beat since this payment arrived, try again
        MAIN.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (AutoBingwaPlugin.lastBeat < receivedAt && !EngineCore.owns(context)) {
                    Log.w(TAG, "web engine still silent, waking again");
                    wake(context);
                }
            }
        }, RECHECK_MS);
    }

    private void wake(final Context context) {
        MAIN.post(new Runnable() {
            @Override
            public void run() { KeepAliveService.wakeNow(context); }
        });
    }
}