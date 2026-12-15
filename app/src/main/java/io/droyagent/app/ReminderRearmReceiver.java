package io.droyagent.app;

import android.app.AlarmManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import java.util.Set;

/** Re-arms the next explicit companion reminder after reboot, update, clock change or exact-alarm grant. */
public final class ReminderRearmReceiver extends BroadcastReceiver {
    private static final Set<String> ACTIONS = Set.of(
        Intent.ACTION_BOOT_COMPLETED,
        Intent.ACTION_MY_PACKAGE_REPLACED,
        Intent.ACTION_TIME_CHANGED,
        Intent.ACTION_TIMEZONE_CHANGED,
        AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED
    );

    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTIONS.contains(intent.getAction())) return;
        PendingResult pending = goAsync();
        Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                // Deliver any reminder that became due within grace window, then re-arm next due.
                ReminderScheduler.deliverDueLocally(app, "rearm");
                ReminderScheduler.rearm(app);
            } finally {
                pending.finish();
            }
        }, "droy-reminder-rearm").start();
    }
}
