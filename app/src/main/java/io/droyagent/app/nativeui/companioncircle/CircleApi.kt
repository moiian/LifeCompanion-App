package io.droyagent.app.nativeui.companioncircle

import io.droyagent.app.nativeui.data.NativeApiClient
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeLocalTransport
import io.droyagent.app.nativeui.data.NativeTransportEvent
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private const val BASE = "/droy/circle"
private const val MAX_IMAGE_BYTES = 8 * 1024 * 1024

/** No endpoint or cookie is stored in Circle state; every call uses the current native host session. */
internal class CircleApi(
    private val transport: NativeLocalTransport = NativeLocalTransport(),
    private val request: suspend (String, String, JSONObject?) -> JSONObject = { path, method, body ->
        transport.json(path, method, body)
    },
    private val readBytes: suspend (String) -> ByteArray = { path -> transport.bytes(path, MAX_IMAGE_BYTES) },
    private val events: () -> Flow<NativeTransportEvent> = { transport.events("/droy/companions/events") },
) {
    suspend fun feed(cursor: String? = null, limit: Int = 20): CircleFeed =
        json(page("feed", cursor, limit), parse = CircleJson::feed)
    suspend fun authorPosts(authorId: String, cursor: String? = null, limit: Int = 20): CircleFeed =
        json(page("authors/${id(authorId)}/posts", cursor, limit), parse = CircleJson::feed)
    suspend fun notices(cursor: String? = null, limit: Int = 20): CircleNoticeFeed =
        json(page("notices", cursor, limit), parse = CircleJson::notices)
    suspend fun markNoticesRead(): Int = json("notices/read", "POST", JSONObject()) { it.getInt("unreadNoticeCount") }
    suspend fun profile(ownerId: String): CircleProfile = json("profiles/${id(ownerId)}", parse = CircleJson::profile)
    suspend fun updateCoverPreset(ownerId: String, presetId: String?): CircleProfile =
        patchProfile(ownerId, "coverPresetId", presetId)
    suspend fun updateCoverMedia(ownerId: String, mediaId: String?): CircleProfile =
        patchProfile(ownerId, "coverMediaId", mediaId)
    suspend fun updateSignature(signature: String): CircleProfile = patchProfile("me", "signature", signature)

    suspend fun upload(mime: String, bytes: ByteArray): CircleMedia = withContext(Dispatchers.IO) {
        if (bytes.isEmpty()) throw CircleFailure(CircleErrorKind.INVALID)
        if (bytes.size > MAX_IMAGE_BYTES) throw CircleFailure(CircleErrorKind.TOO_LARGE)
        val body = JSONObject().put("mime", mime).put("base64", Base64.getEncoder().encodeToString(bytes))
        json("uploads", "POST", body) { CircleJson.media(it.getJSONObject("media")) }
    }

    suspend fun media(mediaId: String): ByteArray? {
        if (!mediaId.matches(Regex("[0-9a-f]{64}"))) throw CircleFailure(CircleErrorKind.INVALID)
        return try { readBytes("$BASE/media/$mediaId") }
        catch (e: NativeApiException) {
            if (e.code == "CIRCLE_MEDIA_MISSING") null else throw CircleFailure(circleErrorKind(e.code))
        }
    }

    suspend fun avatar(url: String): ByteArray {
        if (!isCircleAvatarPath(url)) throw CircleFailure(CircleErrorKind.INVALID)
        return try { readBytes(url) }
        catch (e: NativeApiException) { throw CircleFailure(circleErrorKind(e.code)) }
    }

    suspend fun createPost(text: String, imageIds: List<String>): CirclePost = json(
        "posts", "POST", JSONObject().put("text", text).put("imageIds", JSONArray(imageIds)),
    ) { CircleJson.post(it.getJSONObject("post")) }
    suspend fun deletePost(postId: String) = json("posts/${id(postId)}", "DELETE") { Unit }
    suspend fun setLiked(postId: String, liked: Boolean): CirclePost =
        json("posts/${id(postId)}/like", if (liked) "POST" else "DELETE", if (liked) JSONObject() else null) {
            CircleJson.post(it.getJSONObject("post"))
        }
    suspend fun addComment(postId: String, text: String, replyToCommentId: String? = null): CircleComment =
        json("posts/${id(postId)}/comments", "POST", JSONObject().put("text", text).apply {
            if (replyToCommentId != null) put("replyToCommentId", id(replyToCommentId))
        }) { CircleJson.comment(it.getJSONObject("comment")) }
    suspend fun deleteComment(postId: String, commentId: String) =
        json("posts/${id(postId)}/comments/${id(commentId)}", "DELETE") { Unit }

    suspend fun settings(): CircleSettings = json("settings", parse = CircleJson::settings)
    suspend fun updateBackupModel(model: CircleModel?): CircleSettings =
        json("settings", "PATCH", JSONObject().put("backupModel", model?.let {
            JSONObject().put("provider", it.provider).put("model", it.model)
        } ?: JSONObject.NULL), CircleJson::settings)

    /** Treat stream frames only as invalidation signals, never as page data. */
    fun invalidations(): Flow<Unit> = events().catch { e ->
        if (e is NativeApiException) throw CircleFailure(circleErrorKind(e.code))
        throw e
    }.transform { event ->
        if (event is NativeTransportEvent.Opened ||
            event is NativeTransportEvent.Frame && event.value.optString("kind") == "circle") emit(Unit)
    }

    private suspend fun patchProfile(ownerId: String, key: String, value: String?) =
        json("profiles/${id(ownerId)}", "PATCH", JSONObject().put(key, value ?: JSONObject.NULL), CircleJson::profile)

    private suspend fun <T> json(
        path: String, method: String = "GET", body: JSONObject? = null, parse: (JSONObject) -> T,
    ): T = try {
        val result = request("$BASE/$path", method, body)
        CircleJson.decode { parse(result) }
    } catch (e: NativeApiException) { throw CircleFailure(circleErrorKind(e.code)) }

    private fun page(path: String, cursor: String?, limit: Int): String =
        "$path?limit=${limit.coerceIn(1, 100)}" +
            (cursor?.let { "&cursor=${NativeApiClient.encodeSegment(it)}" } ?: "")

    private fun id(value: String): String {
        if (!value.matches(Regex("[-a-zA-Z0-9_.:]{1,160}")) || value == "." || value == "..") {
            throw CircleFailure(CircleErrorKind.INVALID)
        }
        return value
    }
}

/** Only public artwork and the actual profile attachment route are valid avatar paths. */
internal fun isCircleAvatarPath(value: String): Boolean =
    Regex("/droy/companions/assets/[A-Za-z0-9_-]+\\.(?:png|webp)(?:\\?v=[A-Za-z0-9_.-]+)?").matches(value) ||
        Regex("/droy/companions/[-A-Za-z0-9_:]{1,160}/attachments/[-A-Za-z0-9_:]{1,160}").matches(value)

internal fun circleErrorKind(code: String): CircleErrorKind = when (code) {
    // Shared native transport maps 401 here before attempting JSON decoding.
    "runtime_unavailable", "CIRCLE_UNAVAILABLE", "CIRCLE_IMAGE_CODEC_UNAVAILABLE",
    "service_temporarily_unavailable" -> CircleErrorKind.UNAVAILABLE
    "network_error", "stream_disconnected" -> CircleErrorKind.OFFLINE
    "CIRCLE_ACTION_CONFLICT", "CIRCLE_DUPLICATE_REPLY", "CIRCLE_REPLY_LIMIT",
    "CIRCLE_REPLY_SELF", "CIRCLE_USER_REPLY_NOT_GRANTED" -> CircleErrorKind.CONFLICT
    "CIRCLE_IMAGE_TOO_LARGE", "CIRCLE_REQUEST_TOO_LARGE", "response_too_large" -> CircleErrorKind.TOO_LARGE
    "CIRCLE_MEDIA_MISSING", "CIRCLE_POST_NOT_FOUND", "CIRCLE_COMMENT_NOT_FOUND",
    "CIRCLE_AUTHOR_NOT_FOUND", "CIRCLE_ROUTE_NOT_FOUND" -> CircleErrorKind.NOT_FOUND
    "CIRCLE_NOT_OWNER" -> CircleErrorKind.FORBIDDEN
    "malformed_response" -> CircleErrorKind.MALFORMED
    else -> if (code.startsWith("CIRCLE_INVALID_") || code in setOf(
        "CIRCLE_EMPTY_POST", "CIRCLE_IMAGE_ENCODING", "CIRCLE_IMAGE_INVALID", "CIRCLE_IMAGE_MISSING",
        "CIRCLE_IMAGE_REFS", "CIRCLE_IMAGE_TYPE", "CIRCLE_JSON_REQUIRED",
    )) CircleErrorKind.INVALID else CircleErrorKind.FAILED
}
