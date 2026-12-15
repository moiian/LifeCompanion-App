package io.droyagent.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;

/** Non-exported receiver for explicit user-authorized companion reminders. */
public final class ReminderAlarmReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || !ReminderScheduler.ACTION_ALARM_DUE.equals(intent.getAction())) return;
        PendingResult pending = goAsync();
        Context app = context.getApplicationContext();
        PowerManager pm = app.getSystemService(PowerManager.class);
        PowerManager.WakeLock wakeLock = pm != null
            ? pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "droy:reminder-local-delivery")
            : null;
        if (wakeLock != null) {
            try { wakeLock.acquire(8_000L); } catch (Exception ignored) { wakeLock = null; }
        }
        final PowerManager.WakeLock lock = wakeLock;
        new Thread(() -> {
            try {
                ReminderScheduler.deliverDueLocally(app, "alarm");
            } finally {
                if (lock != null && lock.isHeld()) {
                    try { lock.release(); } catch (Exception ignored) {}
                }
                pending.finish();
            }
        }, "droy-reminder-alarm").start();
    }
}
