package com.autobingwa.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import androidx.core.app.NotificationCompat;

public class Notifier {
    static final String CH_RUN = "ab_running";
    static final String CH_ALERT = "ab_alerts";
    static final String CH_POP = "ab_popups"; // silent heads-up: processing and motivation
    static final int ID_RUN = 1001;
    static final int ID_FAIL = 1002;
    static final int ID_PROC = 1003;
    static final int ID_MOTIVE = 1004;
    static final int ID_SMS = 1005;
    static final String CH_REM = "ab_reminder"; // silent channel, the alarm class makes the sound
    static final int ID_REM = 1006;
    // Each line must stay short so it fits the small pill on one line
    private static final String[][] MOTIVE = {
        { "Discipline, Consistency; Blueprints of Success", "" },
        { "AutoBingwa", "Speed meets Automation" },
        { "AutoBingwa", "AutoBingwa = Profits" },
    };
    private static int motiveIdx = 0;

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel run = new NotificationChannel(CH_RUN, "Automation status", NotificationManager.IMPORTANCE_LOW);
        run.setShowBadge(false);
        run.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationChannel alert = new NotificationChannel(CH_ALERT, "Transaction alerts", NotificationManager.IMPORTANCE_HIGH);
        alert.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationChannel pop = new NotificationChannel(CH_POP, "Pop-ups", NotificationManager.IMPORTANCE_HIGH);
        pop.setSound(null, null);
        pop.enableVibration(false);
        pop.setShowBadge(false);
                NotificationChannel rem = new NotificationChannel(CH_REM, "Reminder alarms", NotificationManager.IMPORTANCE_HIGH);
        rem.setSound(null, null);
        rem.enableVibration(false);
        rem.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(rem);
        nm.createNotificationChannel(run);
        nm.createNotificationChannel(alert);
        nm.createNotificationChannel(pop);
    }

    private static PendingIntent open(Context c) {
        Intent i = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (i == null) return null;
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static Bitmap logo(Context c) {
        try { return BitmapFactory.decodeResource(c.getResources(), c.getApplicationInfo().icon); }
        catch (Exception e) { return null; }
    }

    // Compact heads-up: logo on the left, one line of text, no expanded view
    private static Notification popup(Context c, String ch, String title, String text, long timeoutMs, int cat) {
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, ch)
            .setSmallIcon(c.getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(text)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setTimeoutAfter(timeoutMs)
            .setContentIntent(open(c));
        if (cat == 1) b.setCategory(NotificationCompat.CATEGORY_ERROR);
        Bitmap big = logo(c);
        if (big != null) b.setLargeIcon(big);
        return b.build();
    }

    // Same small pill, but it pops up every time it is posted
    private static Notification pill(Context c, String title, String text, long timeoutMs) {
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_POP)
            .setSmallIcon(c.getApplicationInfo().icon)
            .setContentTitle(title)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(false)
            .setWhen(System.currentTimeMillis())
            .setAutoCancel(true)
            .setTimeoutAfter(timeoutMs)
            .setContentIntent(open(c));
        if (text != null && !text.isEmpty()) b.setContentText(text);
        Bitmap big = logo(c);
        if (big != null) b.setLargeIcon(big);
        return b.build();
    }

    // The ongoing notification that keeps the app alive
    static Notification running(Context c, String text) {
        return new NotificationCompat.Builder(c, CH_RUN)
            .setSmallIcon(c.getApplicationInfo().icon)
            .setContentTitle("AutoBingwa is running")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(open(c))
            .build();
    }

    // Shows a motivation line as one pill
    private static void showMotive(Context c, String[] m) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.cancel(ID_MOTIVE);
        nm.notify(ID_MOTIVE, pill(c, m[0], m[1], 6000));
    }

    // Shown every time the app is opened: always the Discipline line
    static void motivateOnOpen(Context c) {
        try {
            channels(c);
            showMotive(c, MOTIVE[0]);
        } catch (Exception e) {
            // notifications may be switched off
        }
    }

    // Motivation pop-up, called every 5 minutes by the keep-alive service
    static void motivate(Context c) {
        try {
            channels(c);
            showMotive(c, MOTIVE[motiveIdx++ % MOTIVE.length]);
        } catch (Exception e) {
            // notifications may be switched off
        }
    }

    // Short pop-up when a new M-Pesa message arrives, before processing starts
    static void smsWaiting(Context c) {
        try {
            channels(c);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            nm.cancel(ID_SMS);
            nm.notify(ID_SMS, pill(c, "AutoBingwa", "Waiting For New SMS...", 2500));
            android.util.Log.i("AutoBingwa", "waiting pop-up posted");
        } catch (Exception e) {
            // notifications may be switched off
        }
    }
    // The ringing reminder: tap opens the app, with Turn off and Snooze buttons right on it
    static void reminder(Context c, String key, String title, String text) {
        try {
            channels(c);
            PendingIntent open = open(c);
            Intent st = new Intent(c, ReminderReceiver.class).setAction(ReminderReceiver.STOP).putExtra("key", key);
            Intent sn = new Intent(c, ReminderReceiver.class).setAction(ReminderReceiver.SNOOZE).putExtra("key", key);
            int fl = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pStop = PendingIntent.getBroadcast(c, 1, st, fl);
            PendingIntent pSnooze = PendingIntent.getBroadcast(c, 2, sn, fl);
            NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_REM)
                .setSmallIcon(c.getApplicationInfo().icon)
                .setContentTitle("\u23F0 " + title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setContentIntent(open)
                .setFullScreenIntent(open, true)
                .addAction(0, "Turn off", pStop)
                .addAction(0, "Snooze 10 min", pSnooze);
            c.getSystemService(NotificationManager.class).notify(ID_REM, b.build());
        } catch (Exception e) {
            // notifications may be switched off
        }
    }

    static void clearReminder(Context c) {
        try { c.getSystemService(NotificationManager.class).cancel(ID_REM); } catch (Exception e) { }
    }
    // kind: processing | idle | failed
    static void alert(Context c, String kind, String title, String text) {
        try {
            channels(c);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if ("failed".equals(kind)) {
                nm.cancel(ID_PROC);
                nm.notify(ID_FAIL, popup(c, CH_ALERT, title, text, 8000, 1)); // same id: replaces the last one
            } else if ("processing".equals(kind)) {
                nm.notify(ID_PROC, popup(c, CH_POP, (title == null || title.isEmpty()) ? "Processing" : title, text, 40000, 0));
                if (KeepAliveService.active) nm.notify(ID_RUN, running(c, text));
            } else {
                nm.cancel(ID_PROC); // idle: the transaction finished
                if (KeepAliveService.active) nm.notify(ID_RUN, running(c, "Waiting for payments"));
            }
        } catch (Exception e) {
            // notifications may be switched off; nothing to do
        }
    }
}