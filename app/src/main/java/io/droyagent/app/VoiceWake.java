package io.droyagent.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/** Wake-word support was retired. Never registers receivers, claims a microphone or opens model files. */
final class VoiceWake {
    private static VoiceWake off;
    static synchronized VoiceWake get(Context context) {
        if (off == null) {
            SharedPreferences prefs = context.getSharedPreferences("droy-voice-wake", Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            if (prefs.getBoolean("useCompanionName", false)) {
                String name = PetOverlay.name(context);
                editor.putString("chinese", "你好" + name).putString("english", "Hi " + name).remove("useCompanionName");
            }
            editor.putBoolean("enabled", false).apply();
            off = new VoiceWake();
        }
        return off;
    }
    static void stopIfCreated(String reason) {}
    static boolean hasActiveWork(Context ignored) { return false; }
    static void retireIfCreated(String owner) {}
    static void releaseIfCreated(VoiceSessionOwnership.Lease lease) {}
    static void captureReleasedIfCreated(String owner) {}
    static boolean stopFromNotification(String owner) { return false; }
    static void visibilityChangedIfCreated() {}
    static boolean screenAvailable(Context ignored) { return false; }
    static boolean timingAllows(String timing, boolean available, boolean visible) { return false; }
    void claimForVoice() { throw unavailable(); }
    VoiceSessionOwnership.Lease claimForVoice(String owner) { throw unavailable(); }
    void releaseVoice() {}
    void releaseVoice(VoiceSessionOwnership.Lease lease) {}
    void pauseForVoice() {}
    void resumeIfEnabled() {}
    boolean validWakeEvent(long id) { return false; }
    void requireStartingEvent(long id) { throw unavailable(); }
    void requireStartingEvent(long id, String owner) { throw unavailable(); }
    JSONObject request(JSONObject args) throws Exception {
        return switch (args.getString("operation")) {
            case "wake.status", "wake.resume", "wake.pause", "wake.release", "wake.suspend" -> new JSONObject()
                .put("enabled", false).put("available", false).put("state", "disabled").put("eventId", 0)
                .put("preparation", new JSONObject().put("state", "disabled").put("ready", false));
            default -> throw unavailable();
        };
    }
    private static UnsupportedOperationException unavailable() {
        return new UnsupportedOperationException(NativeLocale.text("离线语音唤醒已停用", "Offline wake is disabled"));
    }
    static String cleanKeyword(String input, boolean chinese) {
        String value = input.strip().replaceAll("\\s+", " ");
        if (value.length() > 48) throw new IllegalArgumentException(io.droyagent.app.NativeLocale.text("唤醒词请控制在 48 个字符以内", "Wake word must be at most 48 characters"));
        if (!value.isEmpty() && !(chinese ? value.matches("[\\p{IsHan}a-zA-Z ]+") : value.matches("[a-zA-Z' -]+")))
            throw new IllegalArgumentException(io.droyagent.app.NativeLocale.text("唤醒词请使用文字，不包含标点或数字", "Use words for the wake word, without punctuation or numbers"));
        return value;
    }

}
