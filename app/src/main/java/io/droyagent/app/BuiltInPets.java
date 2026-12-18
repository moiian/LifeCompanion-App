package io.droyagent.app;

import android.content.Context;
import org.json.JSONArray;

/** Legacy catalog interface for clients of the retired desktop pet feature. */
final class BuiltInPets {
    private BuiltInPets() {}
    static String directory(String id) { return null; }
    static boolean contains(String id) { return false; }
    static JSONArray catalog(Context ignored) { return new JSONArray(); }
}
