package io.droyagent.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.File;
import java.io.FileOutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Single next-due AlarmManager adapter for explicit user-authorized reminders.
 * Delivers due simple reminders locally without waking Basalt or starting FGS.
 */
final class ReminderScheduler {
    static final String ACTION_ALARM_DUE = "io.droyagent.REMINDER_ALARM_DUE";
    private static final Object LOCK = new Object();
    private static volatile CompanionReminderStore storeInstance;

    private ReminderScheduler() {}

    static CompanionReminderStore store(Context context) {
        synchronized (LOCK) {
            if (storeInstance == null) {
                File dir = context.getApplicationContext().getNoBackupFilesDir();
                storeInstance = new CompanionReminderStore(new File(dir, "companion-reminders.json"));
            }
            return storeInstance;
        }
    }

    static int currentBootCount(Context context) {
        try {
            return Settings.Global.getInt(context.getApplicationContext().getContentResolver(), Settings.Global.BOOT_COUNT, -1);
        } catch (SecurityException ignored) {
            return -1;
        }
    }

    static boolean canScheduleExact(Context context) {
        AlarmManager am = context.getApplicationContext().getSystemService(AlarmManager.class);
        if (am == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return am.canScheduleExactAlarms();
        }
        return true;
    }

    private static PendingIntent alarmIntent(Context context) {
        // Explicit, immutable, fixed identity without plaintext body or secrets.
        Intent intent = new Intent(context.getApplicationContext(), ReminderAlarmReceiver.class)
            .setAction(ACTION_ALARM_DUE);
        return PendingIntent.getBroadcast(context.getApplicationContext(), 7001, intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static JSONObject rearm(Context context) {
        Context app = context.getApplicationContext();
        JSONObject status = new JSONObject();
        synchronized (LOCK) {
            CompanionReminderStore store = store(app);
            AlarmManager am = app.getSystemService(AlarmManager.class);
            PendingIntent pi = alarmIntent(app);
            JSONObject next = store.nextArmed();
            boolean exactAllowed = canScheduleExact(app);
            try {
                status.put("exactAllowed", exactAllowed).put("pendingCount", store.armedCount());
            } catch (Exception ignored) {}
            if (am == null || next == null) {
                if (am != null) am.cancel(pi);
                try { status.put("alarmMode", "none"); } catch (Exception ignored) {}
                return status;
            }
            long nowUtc = System.currentTimeMillis();
            long dueAtUtc = next.optLong("dueAtUtc", nowUtc);
            int bootCount = currentBootCount(app);
            boolean useElapsed = bootCount >= 0 && next.optInt("bootCount", -2) == bootCount && next.has("elapsedDue");
            long triggerAt = useElapsed ? next.optLong("elapsedDue", SystemClock.elapsedRealtime()) : dueAtUtc;
            if (useElapsed) {
                long projectedUtc = nowUtc + (triggerAt - SystemClock.elapsedRealtime());
                if (Math.abs(projectedUtc - dueAtUtc) > 60_000L
                        || (triggerAt <= SystemClock.elapsedRealtime() && nowUtc < dueAtUtc)) {
                    useElapsed = false;
                    triggerAt = dueAtUtc;
                }
            }
            int type = useElapsed ? AlarmManager.ELAPSED_REALTIME_WAKEUP : AlarmManager.RTC_WAKEUP;
            String mode = "inexact";
            if (exactAllowed) {
                try {
                    am.setExactAndAllowWhileIdle(type, triggerAt, pi);
                    mode = "exact";
                } catch (SecurityException revoked) {
                    am.setAndAllowWhileIdle(type, triggerAt, pi);
                    mode = "inexact";
                    exactAllowed = false;
                }
            } else {
                am.setAndAllowWhileIdle(type, triggerAt, pi);
                mode = "inexact";
            }
            try {
                store.updateAlarmMode(next.getString("reminderId"), mode, exactAllowed);
                status.put("alarmMode", mode).put("exactAllowed", exactAllowed);
            } catch (Exception ignored) {}
            emitAnonymousTrace(app, "armed", mode, exactAllowed, 0L, store.armedCount(), "completed");
            return status;
        }
    }

    static void cancelCompanion(Context context, String companionId) {
        if (!CompanionIdentity.isValid(companionId)) return;
        Context app = context.getApplicationContext();
        synchronized (LOCK) {
            try {
                int removed = store(app).cancel(null, companionId, null, "blocked");
                if (removed > 0) {
                    rearm(app);
                    emitAnonymousTrace(app, "cancelled", "none", canScheduleExact(app), 0L, store(app).armedCount(), "completed");
                }
            } catch (Exception ignored) {}
        }
        try { ProactiveNotifications.get(app).clearCompanionReminders(companionId); } catch (Exception ignored) {}
    }

    static JSONObject handleBridgeRequest(Context context, JSONObject request) throws Exception {
        Context app = context.getApplicationContext();
        String op = request.getString("operation");
        CompanionReminderStore store = store(app);
        // Serialize bridge mutations with the receiver's durable claim and
        // notification receipt; never let a late update replace a fired body.
        synchronized (LOCK) {
        return switch (op) {
            case "status" -> new JSONObject()
                .put("exactAllowed", canScheduleExact(app))
                .put("pendingCount", store.armedCount())
                .put("bootCount", currentBootCount(app));
            case "upsert" -> {
                JSONObject saved = store.upsert(request.getJSONObject("reminder"));
                JSONObject armed = rearm(app);
                String mode = armed.optString("alarmMode", "inexact");
                boolean exact = armed.optBoolean("exactAllowed", false);
                saved.put("alarmMode", mode).put("exactAllowed", exact);
                yield new JSONObject().put("reminder", saved).put("alarmMode", mode).put("exactAllowed", exact);
            }
            case "personalize" -> {
                JSONObject saved = store.personalize(request, System.currentTimeMillis());
                yield new JSONObject().put("reminder", saved == null ? JSONObject.NULL : saved);
            }
            case "cancel" -> {
                int count = store.cancel(
                    request.optString("reminderId", ""),
                    request.optString("companionId", ""),
                    request.optString("sourceMessageId", ""),
                    request.optString("reason", "cancelled"),
                    request.optInt("generation", -1));
                rearm(app);
                emitAnonymousTrace(app, "cancelled", "none", canScheduleExact(app), 0L, store.armedCount(), "completed");
                yield new JSONObject().put("cancelled", count);
            }
            case "list" -> {
                JSONArray items = new JSONArray();
                for (JSONObject row : store.listAll(request.optString("companionId", ""))) items.put(row);
                yield new JSONObject().put("items", items).put("exactAllowed", canScheduleExact(app));
            }
            case "sync", "reconcileList" -> {
                // The runtime's timer may wake before the Android broadcast.
                // Both use the same native claim/notification owner. Do not
                // callback into the runtime while it awaits this bridge call.
                deliverDueLocally(app, "bridge", false);
                JSONArray items = new JSONArray();
                for (JSONObject row : store.listAll("")) {
                    String state = row.optString("state");
                    if ("armed".equals(state) || "cancelled".equals(state) || "blocked".equals(state)
                            || (("due_committed".equals(state) || "expired".equals(state)) && !row.has("chatCommittedAtUtc"))) {
                        items.put(row);
                    }
                }
                yield new JSONObject().put("records", items).put("items", items).put("exactAllowed", canScheduleExact(app));
            }
            case "reconciled", "markReconciled" -> {
                boolean updated = store.markChatReconciled(
                    request.getString("reminderId"),
                    request.optInt("generation", -1),
                    request.optLong("chatCommittedAtUtc", System.currentTimeMillis()));
                yield new JSONObject().put("updated", updated);
            }
            default -> throw new IllegalArgumentException("REMINDER_UNKNOWN_OPERATION");
        };
        }
    }

    static void deliverDueLocally(Context context, String trigger) {
        deliverDueLocally(context, trigger, true);
    }

    private static void deliverDueLocally(Context context, String trigger, boolean notifyRuntime) {
        Context app = context.getApplicationContext();
        // Never bypass explicit stop or active offline maintenance.
        if (BackgroundRuntime.explicitlyStopped(app) || ProductPermissions.stopped(app)
                || NativeCompanionDeletion.pending(app) || NativeCompanionMemoryPurge.pending(app)) {
            emitAnonymousTrace(app, "fired", "none", canScheduleExact(app), 0L, store(app).armedCount(), "blocked");
            return;
        }
        List<JSONObject> claimed;
        long nowUtc = System.currentTimeMillis();
        synchronized (LOCK) {
            try {
                claimed = store(app).claimDue(nowUtc, CompanionReminderStore.DEFAULT_LATE_GRACE_MS);
            } catch (Exception failure) {
                emitAnonymousTrace(app, "fired", "none", canScheduleExact(app), 0L, 0, "error");
                return;
            }
            if (!claimed.isEmpty() || !"bridge".equals(trigger)) rearm(app);
            // Recover a claim persisted before the notification receipt. The
            // existing ProactiveNoticeStore handles stable-ID replay quietly.
            // Do not retry a recorded failed/unknown external side effect.
            for (JSONObject row : store(app).listDueUnreconciled()) {
                if ("due_committed".equals(row.optString("state")) && !row.has("noticeOutcome")
                        && claimed.stream().noneMatch(item -> item.optString("reminderId").equals(row.optString("reminderId"))))
                    claimed.add(row);
            }
            if (claimed.isEmpty()) return;
        for (JSONObject row : claimed) {
            String reminderId = row.optString("reminderId");
            long latenessMs = Math.max(0L, nowUtc - row.optLong("dueAtUtc", nowUtc));
            String mode = row.optString("alarmMode", "inexact");
            boolean exact = row.optBoolean("exactAllowed", canScheduleExact(app));
            if ("expired".equals(row.optString("state"))) {
                emitAnonymousTrace(app, "expired", mode, exact, latenessMs, store(app).armedCount(), "completed");
                continue;
            }
            emitAnonymousTrace(app, "due_committed", mode, exact, latenessMs, store(app).armedCount(), "completed");
            String outcome = "unknown";
            try {
                JSONObject notice = ProactiveNotifications.get(app).deliverReminder(row);
                outcome = notice.optString("status", "unknown");
            } catch (Exception failure) {
                outcome = "failed";
            }
            try { store(app).markNotified(reminderId, outcome); } catch (Exception ignored) {}
            emitAnonymousTrace(app, "notified", mode, exact, latenessMs, store(app).armedCount(),
                "published".equals(outcome) || "suppressed".equals(outcome) || "disabled".equals(outcome) ? "completed" : "error");
        }
        }
        // Best-effort live reconcile if Node runtime is already awake. Never start FGS or Basalt.
        // Outside LOCK: the runtime's bridge sync needs the same lock.
        if (notifyRuntime && RuntimeService.ready) {
            notifyRuntimeReconcile();
        }
    }

    private static void notifyRuntimeReconcile() {
        NativeRuntimeHost.Endpoint endpoint = NativeRuntimeHost.connection();
        if (endpoint == null) return;
        HttpURLConnection conn = null;
        try {
            conn = endpoint.open("/droy/companions/reminders/reconcile");
            conn.setRequestMethod("POST");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(1500);
            conn.setReadTimeout(2500);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setDoOutput(true);
            try (var out = conn.getOutputStream()) { out.write("{}".getBytes(StandardCharsets.UTF_8)); }
            conn.getResponseCode();
        } catch (Exception ignored) {
            // Next startup/foreground visit will reconcile durably.
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void emitAnonymousTrace(Context context, String stage, String alarmMode,
            boolean exactAllowed, long latenessMs, int pendingCount, String finish) {
        try {
            File base = context.getFilesDir().getCanonicalFile();
            File logs = new File(base, "dsh-home/logs");
            File marker = new File(logs, "context-trace.enabled");
            if (!marker.isFile()) return;
            File logFile = new File(logs, "context-trace.jsonl");
            if (logFile.exists() && logFile.length() >= 512 * 1024) return;
            PowerManager pm = context.getSystemService(PowerManager.class);
            JSONObject entry = new JSONObject()
                .put("event", "reminder")
                .put("time", System.currentTimeMillis())
                .put("reminderStage", stage)
                .put("alarmMode", alarmMode)
                .put("exactAllowed", exactAllowed)
                .put("finish", finish)
                .put("latenessMs", Math.max(0L, latenessMs))
                .put("pending", Math.max(0, pendingCount))
                .put("appForeground", BackgroundRuntime.visible());
            if (pm != null) {
                entry.put("deviceInteractive", pm.isInteractive());
                entry.put("deviceIdle", pm.isDeviceIdleMode());
                entry.put("powerSave", pm.isPowerSaveMode());
            }
            try (FileOutputStream out = new FileOutputStream(logFile, true)) {
                out.write((entry.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
            // Diagnostics cannot affect reminder delivery.
        }
    }
}
