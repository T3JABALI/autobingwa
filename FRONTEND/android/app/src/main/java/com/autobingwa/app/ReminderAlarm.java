package com.autobingwa.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

public class ReminderAlarm {
    static volatile boolean ringing = false;
    static volatile String curKey = "";
    static volatile String curTitle = "";
    static volatile String curText = "";

    private static Context appCtx;
    private static AudioTrack track;
    private static Vibrator vib;
    private static short[] chime;
    private static final Handler h = new Handler(Looper.getMainLooper());
    private static final Runnable autoStop = new Runnable() {
        @Override public void run() { stop(appCtx); }
    };

    // A soft three-note bell (E5, G5, C6), 2.4 seconds, silent at the end so it loops cleanly
    private static short[] buildChime() {
        final int sr = 44100;
        final int n = (int) (sr * 2.4);
        double[] f = { 659.25, 783.99, 1046.50 };
        double[] at = { 0.0, 0.20, 0.40 };
        double[] mix = new double[n];
        for (int k = 0; k < f.length; k++) {
            int start = (int) (at[k] * sr);
            for (int i = start; i < n; i++) {
                double t = (i - start) / (double) sr;
                double env = Math.exp(-t * 3.2);
                if (env < 0.002) break;
                double attack = Math.min(1.0, t / 0.005);
                double s = Math.sin(2 * Math.PI * f[k] * t)
                    + 0.35 * Math.sin(2 * Math.PI * f[k] * 2 * t) * Math.exp(-t * 3)
                    + 0.12 * Math.sin(2 * Math.PI * f[k] * 3.01 * t);
                mix[i] += s * env * attack;
            }
        }
        double peak = 0.0001;
        for (double v : mix) peak = Math.max(peak, Math.abs(v));
        short[] out = new short[n];
        for (int i = 0; i < n; i++) out[i] = (short) (mix[i] / peak * 0.8 * 32767);
        return out;
    }

    // Starts the alarm: sound and vibration by mode, plus the notification with Turn off / Snooze
    static synchronized void fire(Context ctx, String key, String title, String text, String mode) {
        appCtx = ctx.getApplicationContext();
        stopSound();
        curKey = key == null ? "" : key;
        curTitle = title == null ? "" : title;
        curText = text == null ? "" : text;
        ringing = true;
        startSound(appCtx, mode);
        Notifier.reminder(appCtx, curKey, curTitle, curText);
        h.removeCallbacks(autoStop);
        h.postDelayed(autoStop, 300000); // 5 minutes, then it goes quiet and asks again later
    }

    static synchronized void stop(Context ctx) {
        if (ctx != null) appCtx = ctx.getApplicationContext();
        h.removeCallbacks(autoStop);
        stopSound();
        ringing = false;
        if (appCtx != null) Notifier.clearReminder(appCtx);
    }

    private static void startSound(Context ctx, String mode) {
        boolean ring = !"vibrate".equals(mode);
        boolean shake = !"ring".equals(mode);
        try {
            if (ring) {
                if (chime == null) chime = buildChime();
                AudioAttributes aa = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
                AudioFormat af = new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(44100)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build();
                track = new AudioTrack(aa, af, chime.length * 2, AudioTrack.MODE_STATIC,
                    AudioManager.AUDIO_SESSION_ID_GENERATE);
                track.write(chime, 0, chime.length);
                track.setLoopPoints(0, chime.length, -1);
                track.play();
            }
        } catch (Throwable t) {
            track = null;
        }
        try {
            if (shake) {
                vib = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
                if (vib != null && vib.hasVibrator()) {
                    long[] t = { 0, 140, 110, 140, 2010 }; // two quick taps, then a pause (2.4 s cycle)
                    if (Build.VERSION.SDK_INT >= 26) {
                        int[] a = { 0, 255, 0, 255, 0 };
                        AudioAttributes va = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM).build();
                        vib.vibrate(VibrationEffect.createWaveform(t, a, 0), va);
                    } else {
                        vib.vibrate(t, 0);
                    }
                }
            }
        } catch (Throwable ignored) { }
    }

    private static void stopSound() {
        try { if (track != null) { track.stop(); track.release(); } } catch (Throwable ignored) { }
        track = null;
        try { if (vib != null) vib.cancel(); } catch (Throwable ignored) { }
        vib = null;
    }
}