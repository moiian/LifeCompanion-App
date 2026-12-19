package io.droyagent.app.nativeui.companioncircle

import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeHttpErrors
import io.droyagent.app.nativeui.data.NativeTransportEvent
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CircleApiTest {
    private data class Request(val path: String, val method: String, val body: JSONObject?)
    private val mediaId = "0".repeat(64)
    private val time = 1_798_000_000_000L
    private fun media() = JSONObject().put("id", mediaId).put("width", 2).put("height", 3)
        .put("bytes", 114).put("missing", true).put("mime", "image/png")
    private fun profile() = JSONObject().put("id", "me").put("ownerId", "me").put("nickname", "我")
        .put("avatar", JSONObject.NULL).put("coverPresetId", JSONObject.NULL).put("coverMedia", media()).put("signature", "")
    private fun comment() = JSONObject().put("id", "comment-3").put("postId", "post-1").put("authorId", "me")
        .put("text", "回复").put("replyToCommentId", "deleted-parent").put("parentDeleted", true)
        .put("parentAuthorId", JSONObject.NULL).put("createdAt", time).put("ownedByMe", true)
    private fun post() = JSONObject().put("id", "post-1").put("authorId", "me").put("text", "✨")
        .put("images", JSONArray().put(media())).put("source", "user").put("createdAt", time)
        .put("likes", JSONArray().put(JSONObject().put("authorId", "me").put("createdAt", time)))
        .put("comments", JSONArray().put(comment())).put("likedByMe", true).put("ownedByMe", true)
    private fun feed() = JSONObject().put("posts", JSONArray().put(post())).put("nextCursor", "older+/?=&")
        .put("unreadNoticeCount", 2).put("profiles", JSONArray().put(profile()))
    private fun noticeFeed() = JSONObject().put("nextCursor", JSONObject.NULL).put("unreadNoticeCount", 2)
        .put("profiles", JSONArray().put(profile())).put("notices", JSONArray().put(
            JSONObject().put("id", "n1").put("type", "reply").put("postId", "post-1")
                .put("commentId", "comment-3").put("authorId", "ai").put("createdAt", time)
                .put("readAt", JSONObject.NULL).put("commentText", "回复").put("postText", "✨").put("thumbnail", media()),
        ))

    @Test fun listDecodesUnknownFieldsNullsEpochMillisAndMissingMedia() = runBlocking {
        val calls = mutableListOf<Request>()
        val api = CircleApi(request = { path, method, body ->
            calls += Request(path, method, body)
            if (path.contains("notices")) noticeFeed() else feed().put("futureField", JSONObject())
        })
        val result = api.feed()
        assertEquals("older+/?=&", result.nextCursor)
        assertEquals(2, result.unreadNoticeCount)
        assertNull(result.profiles.single().avatar)
        assertTrue(result.profiles.single().coverMedia!!.missing)
        val post = result.posts.single()
        assertEquals(time, post.createdAt)
        assertEquals(time, post.likes.single().createdAt)
        assertTrue(post.images.single().missing)
        assertTrue(post.comments.single().parentDeleted)
        assertNull(post.comments.single().parentAuthorId)
        assertTrue(post.likedByMe)
        assertTrue(post.ownedByMe)
        api.authorPosts("persona:A1", result.nextCursor, 120)
        val notices = api.notices()
        assertNull(notices.nextCursor)
        assertEquals("comment-3", notices.notices.single().commentId)
        assertNull(notices.notices.single().readAt)
        assertTrue(notices.notices.single().thumbnail!!.missing)
        assertEquals(listOf(
            Request("/droy/circle/feed?limit=20", "GET", null),
            Request("/droy/circle/authors/persona:A1/posts?limit=100&cursor=older%2B%2F%3F%3D%26", "GET", null),
            Request("/droy/circle/notices?limit=20", "GET", null),
        ), calls)
    }

    @Test fun exactWriteRoutesBodyShapesAndReturnedDtos() = runBlocking {
        val calls = mutableListOf<Request>()
        val api = CircleApi(request = { path, method, body ->
            calls += Request(path, method, body)
            when {
                "/profiles/" in path -> profile()
                path.endsWith("/read") -> JSONObject().put("unreadNoticeCount", 0)
                path.endsWith("/settings") -> JSONObject().put("backupModel", body?.opt("backupModel") ?: JSONObject.NULL)
                path.endsWith("/uploads") -> JSONObject().put("media", media())
                path.endsWith("/comments") -> JSONObject().put("comment", comment())
                path.endsWith("/posts") || path.endsWith("/like") -> JSONObject().put("post", post())
                else -> JSONObject().put("deleted", true)
            }
        })
        assertEquals(mediaId, api.upload("image/png", byteArrayOf(1, 2)).id)
        assertEquals("post-1", api.createPost("✨", listOf(mediaId)).id)
        assertTrue(api.setLiked("post-1", true).likedByMe)
        api.setLiked("post-1", false)
        assertEquals("comment-3", api.addComment("post-1", "回复", "comment-2").id)
        api.deleteComment("post-1", "comment-3")
        api.deletePost("post-1")
        assertEquals(0, api.markNoticesRead())
        api.profile("me")
        api.updateCoverPreset("ai", "soft-green")
        api.updateCoverMedia("me", null)
        api.updateSignature("新签名")
        assertNull(api.settings().backupModel)
        val choice = CircleModel("local", "fixture")
        assertEquals(choice, api.updateBackupModel(choice).backupModel)
        assertNull(api.updateBackupModel(null).backupModel)
        assertEquals(listOf(
            "/uploads" to "POST", "/posts" to "POST", "/posts/post-1/like" to "POST", "/posts/post-1/like" to "DELETE",
            "/posts/post-1/comments" to "POST", "/posts/post-1/comments/comment-3" to "DELETE", "/posts/post-1" to "DELETE",
            "/notices/read" to "POST", "/profiles/me" to "GET", "/profiles/ai" to "PATCH", "/profiles/me" to "PATCH",
            "/profiles/me" to "PATCH", "/settings" to "GET", "/settings" to "PATCH", "/settings" to "PATCH",
        ), calls.map { it.path.removePrefix("/droy/circle") to it.method })
        assertEquals("AQI=", calls[0].body!!.getString("base64"))
        assertEquals(setOf("mime", "base64"), calls[0].body!!.keys().asSequence().toSet())
        assertEquals(mediaId, calls[1].body!!.getJSONArray("imageIds").getString(0))
        assertEquals(setOf("text", "imageIds"), calls[1].body!!.keys().asSequence().toSet())
        for (i in listOf(2, 7)) assertEquals("{}", calls[i].body!!.toString())
        for (i in listOf(3, 5, 6)) assertNull(calls[i].body)
        assertEquals("comment-2", calls[4].body!!.getString("replyToCommentId"))
        assertEquals(setOf("coverPresetId"), calls[9].body!!.keys().asSequence().toSet())
        assertTrue(calls[10].body!!.has("coverMediaId") && calls[10].body!!.isNull("coverMediaId"))
        assertEquals("新签名", calls[11].body!!.getString("signature"))
        assertEquals(setOf("provider", "model"), calls[13].body!!.getJSONObject("backupModel").keys().asSequence().toSet())
        assertTrue(calls[14].body!!.has("backupModel") && calls[14].body!!.isNull("backupModel"))
    }

    @Test fun untrustedPathsNeverReachTransportAndMissingImageDoesNotFailPage() = runBlocking {
        val reads = mutableListOf<String>()
        val api = CircleApi(readBytes = { path ->
            reads.add(path)
            if (path.contains("circle/media")) throw NativeApiException("CIRCLE_MEDIA_MISSING")
            byteArrayOf(1)
        })
        assertNull(api.media(mediaId))
        assertArrayEquals(byteArrayOf(1), api.avatar("/droy/companions/user-profile/attachments/avatar-1"))
        assertArrayEquals(byteArrayOf(1), api.avatar("/droy/companions/assets/kaka.webp?v=valid"))
        for (path in listOf(
            "https://example.com/droy/companions/assets/a.png", "//127.0.0.1/droy/companions/assets/a.png",
            "/droy/companions/events", "/droy/companions/assets/%2e%2e.png", "/droy/companions/%2e%2e/attachments/a",
            "/droy/companions/assets/a.png?cookie=secret", "/droy/companions/assets/a.png#frag",
        )) expectFailure(CircleErrorKind.INVALID) { api.avatar(path) }
        expectFailure(CircleErrorKind.INVALID) { api.media("https://example.com") }
        expectFailure(CircleErrorKind.INVALID) { api.deletePost("../settings") }
        assertEquals(3, reads.size)
    }

    @Test fun partialResponseAndHttpFailuresAreClassifiedWithoutExposingBodies() = runBlocking {
        val cases = listOf(
            NativeHttpErrors.code(401, "Unauthorized") to CircleErrorKind.UNAVAILABLE,
            NativeHttpErrors.code(409, """{"error":"CIRCLE_ACTION_CONFLICT"}""") to CircleErrorKind.CONFLICT,
            NativeHttpErrors.code(413, """{"error":"CIRCLE_IMAGE_TOO_LARGE"}""") to CircleErrorKind.TOO_LARGE,
            NativeHttpErrors.code(422, """{"error":"CIRCLE_IMAGE_ENCODING"}""") to CircleErrorKind.INVALID,
            NativeHttpErrors.code(503, """{"error":"CIRCLE_IMAGE_CODEC_UNAVAILABLE"}""") to CircleErrorKind.UNAVAILABLE,
            "network_error" to CircleErrorKind.OFFLINE,
        )
        for ((code, kind) in cases) {
            val api = CircleApi(request = { _, _, _ -> throw NativeApiException(code) })
            expectFailure(kind) { api.feed() }
        }
        expectFailure(CircleErrorKind.MALFORMED) { CircleApi(request = { _, _, _ -> JSONObject() }).feed() }
    }

    @Test fun eventsOnlySignalOnOpenAndCircleFrames() = runBlocking {
        val api = CircleApi(events = { flowOf(NativeTransportEvent.Opened,
            NativeTransportEvent.Frame(JSONObject().put("kind", "message")),
            NativeTransportEvent.Frame(JSONObject().put("kind", "circle")), NativeTransportEvent.Opened,
        ) })
        assertEquals(listOf(Unit, Unit, Unit), api.invalidations().toList())
    }

    private suspend fun expectFailure(kind: CircleErrorKind, block: suspend () -> Any?) {
        try { block(); fail("Expected CircleFailure") }
        catch (failure: CircleFailure) { assertEquals(kind, failure.kind) }
    }
}
