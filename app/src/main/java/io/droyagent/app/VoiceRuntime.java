package io.droyagent.app;

import android.content.Context;
import android.app.NotificationManager;
import org.json.JSONObject;

/** Connects Voice's native consumers to the existing shared microphone. */
final class VoiceRuntime {
    private static final int WAKE_NOTIFICATION = 43;
    private VoiceRuntime() {}

    static JSONObject request(Context context, JSONObject args) throws Exception {
        String operation = args.optString("operation");
        if (operation.startsWith("wake.")) return VoiceWake.get(context).request(args);
        if (operation.equals("dispose")) {
            VoiceWake.stopIfCreated("plugin_disabled");
            VoiceWake.get(context).request(new JSONObject().put("operation", "wake.suspend"));
            return VoiceMedia.get(context).request(args);
        }
        if (operation.equals("start")) throw new UnsupportedOperationException(NativeLocale.text("普通语音对话已停用", "Voice calls are disabled"));
        if ((operation.equals("speak") || operation.equals("play")) && args.has("wakeEventId"))
            VoiceWake.get(context).requireStartingEvent(args.getLong("wakeEventId"), VoiceSessionOwnership.owner(args.has("voiceOperationId") ? args.get("voiceOperationId") : null));
        return VoiceMedia.get(context).request(args);
    }

    static void stop(String reason) {
        VoiceWake.stopIfCreated(reason);
        VoiceMedia.stopIfCreated(reason);
    }

    static boolean active(Context context) {
        return VoiceMedia.hasActiveWork(context) || VoiceWake.hasActiveWork(context);
    }

    static void resume(Context context) {
        resume(context, NativeAppActivity.class);
    }

    static void resume(Context context, Class<? extends android.app.Activity> activityClass) {
        VoiceWake.get(context);
        clearWakeNotification(context);
    }

    static void clearWakeNotification(Context context) {
        context.getSystemService(NotificationManager.class).cancel(WAKE_NOTIFICATION);
    }
}
