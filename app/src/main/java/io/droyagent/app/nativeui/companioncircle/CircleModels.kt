package io.droyagent.app.nativeui.companioncircle

import org.json.JSONException
import org.json.JSONObject

internal data class CircleMedia(
    val id: String, val mime: String, val width: Int, val height: Int, val bytes: Int, val missing: Boolean,
)
internal data class CircleProfile(
    val id: String, val ownerId: String, val nickname: String, val avatar: String?,
    val coverPresetId: String?, val coverMedia: CircleMedia?, val signature: String,
)
internal data class CircleLike(val authorId: String, val createdAt: Long)
internal data class CircleComment(
    val id: String, val postId: String, val authorId: String, val text: String,
    val replyToCommentId: String?, val parentDeleted: Boolean, val parentAuthorId: String?,
    val createdAt: Long, val ownedByMe: Boolean,
)
internal data class CirclePost(
    val id: String, val authorId: String, val text: String, val images: List<CircleMedia>, val source: String,
    val createdAt: Long, val likes: List<CircleLike>, val comments: List<CircleComment>,
    val likedByMe: Boolean, val ownedByMe: Boolean,
)
internal data class CircleFeed(
    val posts: List<CirclePost>, val nextCursor: String?, val unreadNoticeCount: Int, val profiles: List<CircleProfile>,
)
internal data class CircleNotice(
    val id: String, val type: String, val postId: String, val commentId: String?, val authorId: String,
    val createdAt: Long, val readAt: Long?, val commentText: String?, val postText: String, val thumbnail: CircleMedia?,
)
internal data class CircleNoticeFeed(
    val notices: List<CircleNotice>, val nextCursor: String?, val unreadNoticeCount: Int, val profiles: List<CircleProfile>,
)
internal data class CircleModel(val provider: String, val model: String)
internal data class CircleSettings(val backupModel: CircleModel?)

internal enum class CircleErrorKind { UNAVAILABLE, OFFLINE, CONFLICT, TOO_LARGE, INVALID, NOT_FOUND, FORBIDDEN, FAILED, MALFORMED }
internal class CircleFailure(val kind: CircleErrorKind) : Exception(kind.name)

internal object CircleJson {
    fun media(j: JSONObject) = CircleMedia(j.getString("id"), j.getString("mime"), j.getInt("width"),
        j.getInt("height"), j.getInt("bytes"), j.getBoolean("missing"))
    fun profile(j: JSONObject) = CircleProfile(j.getString("id"), j.getString("ownerId"), j.getString("nickname"),
        j.nullableString("avatar"), j.nullableString("coverPresetId"), j.nullableObject("coverMedia", ::media), j.getString("signature"))
    fun comment(j: JSONObject) = CircleComment(j.getString("id"), j.getString("postId"),
        j.getString("authorId"), j.getString("text"), j.nullableString("replyToCommentId"), j.getBoolean("parentDeleted"),
        j.nullableString("parentAuthorId"), j.getLong("createdAt"), j.getBoolean("ownedByMe"))
    fun post(j: JSONObject) = CirclePost(j.getString("id"), j.getString("authorId"), j.getString("text"),
        j.list("images", ::media), j.getString("source"), j.getLong("createdAt"),
        j.list("likes") { CircleLike(it.getString("authorId"), it.getLong("createdAt")) },
        j.list("comments", ::comment), j.getBoolean("likedByMe"), j.getBoolean("ownedByMe"))
    fun feed(j: JSONObject) = CircleFeed(j.list("posts", ::post), j.nullableString("nextCursor"),
        j.getInt("unreadNoticeCount"), j.list("profiles", ::profile))
    fun notices(j: JSONObject) = CircleNoticeFeed(j.list("notices", ::notice), j.nullableString("nextCursor"),
        j.getInt("unreadNoticeCount"), j.list("profiles", ::profile))
    fun settings(j: JSONObject) = CircleSettings(j.nullableObject("backupModel") {
        CircleModel(it.getString("provider"), it.getString("model"))
    })

    private fun notice(j: JSONObject) = CircleNotice(j.getString("id"), j.getString("type"), j.getString("postId"),
        j.nullableString("commentId"), j.getString("authorId"), j.getLong("createdAt"),
        if (j.isNull("readAt")) null else j.getLong("readAt"), j.nullableString("commentText"),
        j.getString("postText"), j.nullableObject("thumbnail", ::media))

    private fun JSONObject.nullableString(key: String): String? = if (isNull(key)) null else getString(key)
    private fun <T> JSONObject.nullableObject(key: String, parse: (JSONObject) -> T): T? =
        if (isNull(key)) null else parse(getJSONObject(key))
    private fun <T> JSONObject.list(key: String, parse: (JSONObject) -> T): List<T> = getJSONArray(key).let { array ->
        List(array.length()) { i -> parse(array.getJSONObject(i)) }
    }
    fun <T> decode(block: () -> T): T = try { block() }
    catch (_: JSONException) { throw CircleFailure(CircleErrorKind.MALFORMED) }
}
