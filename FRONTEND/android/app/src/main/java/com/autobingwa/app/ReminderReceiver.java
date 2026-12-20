package com.autobingwa.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class ReminderReceiver extends BroadcastReceiver {
    static final String STOP = "com.autobingwa.app.REMINDER_STOP";
    static final String SNOOZE = "com.autobingwa.app.REMINDER_SNOOZE";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String act = intent == null ? null : intent.getAction();
        if (SNOOZE.equals(act)) ReminderCheck.snooze(ctx, intent.getStringExtra("key"), 10);
        if (STOP.equals(act) || SNOOZE.equals(act)) ReminderAlarm.stop(ctx);
    }
}