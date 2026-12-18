package io.droyagent.app.nativeui.companion.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import io.droyagent.app.nativeui.companion.maintenance.NativeCompanionWriteBarrier
import io.droyagent.app.nativeui.companion.ui.companionImageSampleSize
import io.droyagent.app.nativeui.companion.ui.singleLinePreview
import java.io.ByteArrayOutputStream
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Display-only projection. Never populate selection, message history, or drafts from disk. */
internal object ConversationSnapshot {
    const val KEY = "conversation-preview-v1"
    const val ICON = "conversation-icon:"
    const val LIMIT = 32
    @Volatile var generation = 0L
        private set

    fun clear(context: Context) {
        generation++
        val prefs = context.getSharedPreferences("native_companions", 0)
        val editor = prefs.edit().remove(KEY)
        prefs.all.keys.filter { it.startsWith(ICON) }.forEach { editor.remove(it) }
        editor.apply()
    }

    fun encode(rows: List<NativeCompanion>): String {
        val array = JSONArray()
        rows.filterNot { it.hidden }.take(LIMIT).forEach { row ->
            val msg = row.lastMessage
            val type = when {
                msg == null -> null
                msg.text.isBlank() && msg.attachments.any { it.mediaType.startsWith("image/") } -> "image"
                msg.text.isBlank() && msg.attachments.isNotEmpty() -> "file"
                else -> msg.type
            }
            array.put(JSONObject().put("id", row.id).put("name", row.name.take(128))
                .put("avatar", row.avatarUrl.substringBefore('?').take(512))
                .put("time", row.lastActivityAt ?: msg?.createdAt).put("type", type)
                .put("text", if (type == "text") singleLinePreview(msg?.text.orEmpty().take(512)).take(120) else ""))
        }
        return array.toString()
    }

    fun decode(raw: String?): List<NativeCompanion> = try {
        val rows = JSONArray(raw ?: "[]")
        require(rows.length() <= LIMIT)
        List(rows.length()) { i ->
            val row = rows.getJSONObject(i)
            val time = row.optString("time")
            val message = if (!row.has("type")) null else NativeCompanionMessage(
                "", "", row.getString("type"), row.getString("text"), time, "")
            NativeCompanion(row.getString("id"), row.getString("name"), row.getString("avatar"),
                lastMessage = message, lastActivityAt = time)
        }.distinctBy { it.id }
    } catch (_: Exception) { emptyList() }

    fun thumbnail(data: ByteArray): String? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        if (bounds.outWidth !in 1..32768 || bounds.outHeight !in 1..32768) return null
        val options = BitmapFactory.Options().apply {
            inSampleSize = companionImageSampleSize(bounds.outWidth, bounds.outHeight, 128)
        }
        val bitmap = BitmapFactory.decodeByteArray(data, 0, data.size, options) ?: return null
        val bytes = ByteArrayOutputStream()
        return try {
            if (bitmap.compress(Bitmap.CompressFormat.JPEG, 78, bytes) && bytes.size() <= 12288)
                Base64.getEncoder().encodeToString(bytes.toByteArray()) else null
        } finally { bitmap.recycle() }
    }
}
