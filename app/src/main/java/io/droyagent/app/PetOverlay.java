package io.droyagent.app;

import android.content.Context;
import android.graphics.Rect;
import java.util.concurrent.CompletableFuture;
import org.json.JSONObject;

/** Compatibility surface only. Never restores preferences, creates a Window, or reads pet assets. */
final class PetOverlay {
    private static final PetOverlay OFF = new PetOverlay();
    static PetOverlay get(Context context) { return OFF; }
    static void refresh(Context context) {}
    static void runtimeStopped() {}
    static void foreground(Context context, boolean visible) {}
    static void conversation(Context context, String taskId, boolean visible) {}
    static JSONObject notificationState(Context context, String taskId) throws Exception {
        return new JSONObject().put("petAvailable", false).put("conversationVisible", false);
    }
    static boolean notify(Context context, String taskId, String noticeId, String text) { return false; }
    static boolean notify(Context context, String taskId, String noticeId, String text, java.util.function.BooleanSupplier authorized) { return false; }
    static void updateNotice(Context context, String id, String text) { throw unavailable(); }
    static String displayMode(Context context, boolean internal) { return "off"; }
    static boolean enabled(Context context) { return false; }
    static String loadError() { return ""; }
    static void select(Context context, String id) { throw unavailable(); }
    static String name(Context context) { return "Droy"; }
    void preview() { throw unavailable(); }
    Rect petBounds() { return new Rect(); }
    CompletableFuture<Void> prepare(Rect area, boolean capture) { return CompletableFuture.completedFuture(null); }
    void finish() {}
    static UnsupportedOperationException unavailable() {
        return new UnsupportedOperationException(NativeLocale.text("桌宠已停用", "Desktop pets are disabled"));
    }
}
