package io.droyagent.app.nativeui.companioncircle

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal enum class CircleTab { FEED, HISTORY, NOTICES, COMPOSE }
internal data class CircleDestination(val tab: CircleTab, val author: String? = null) {
    val key get() = tab.name + ":" + (author ?: "")
}
internal data class CircleIndex(val ids: List<String> = emptyList(), val cursor: String? = null, val loaded: Boolean = false)
internal enum class CircleMessage { OFFLINE, UNAVAILABLE, CONFLICT, LARGE, INVALID, NOT_FOUND, FORBIDDEN, FAILED,
    CHECK_DRAFT, CHECKED_DRAFT, DUPLICATE_PHOTOS, PUBLISHED, GALLERY, PHOTO_LIMIT }
internal data class CircleUi(
    val posts: Map<String,CirclePost> = emptyMap(), val profiles: Map<String,CircleProfile> = emptyMap(),
    val pages: Map<String,CircleIndex> = emptyMap(), val notices: List<CircleNotice> = emptyList(),
    val noticeCursor: String? = null, val noticeLoaded: Boolean = false, val unread: Int? = null,
)
internal val feedRoute = CircleDestination(CircleTab.FEED)

internal class CircleViewModel(app: Application, private val saved: SavedStateHandle) : AndroidViewModel(app) {
    val api = CircleApi()
    val images = CircleImages(app, api)
    var data by mutableStateOf(CircleUi()); private set
    private val gate = Mutex()
    private val grants = saved.get<ArrayList<String>>("circleReadGrants").orEmpty().toMutableSet()
    var loading by mutableStateOf(false); private set
    var message by mutableStateOf<CircleMessage?>(null); private set
    var target by mutableStateOf<String?>(saved["circleTarget"]); private set
    var routes by mutableStateOf(emptyList<CircleDestination>()); private set
    var draft by mutableStateOf(readDraft()); private set

    val route get() = routes.lastOrNull() ?: feedRoute
    var accessStamp by mutableStateOf<Pair<Long, Boolean>?>(null); private set
    fun fence(stamp: Pair<Long, Boolean>) {
        if (accessStamp != stamp) {
            images.invalidate()
            data = CircleUi()
            accessStamp = stamp
        }
    }

    fun start(author: String?, post: String?) {
        if (routes.isNotEmpty()) return
        val old = saved.get<ArrayList<String>>("circleRoutes")?.mapNotNull {
            val tab = CircleTab.entries.find { t -> t.name == it.substringBefore(":") } ?: return@mapNotNull null
            CircleDestination(tab, it.substringAfter(":", "").ifBlank { null })
        }.orEmpty()
        if (old.isEmpty()) {
            navigate(listOf(if (author == null) feedRoute else CircleDestination(CircleTab.HISTORY, author)))
            rememberTarget(post)
        } else navigate(old)
    }
    private fun navigate(stack: List<CircleDestination>) {
        routes = stack
        saved["circleRoutes"] = ArrayList(stack.map { it.key })
    }
    fun open(tab: CircleTab, author: String? = null) {
        val next = CircleDestination(tab, author)
        if (route != next) { clearMessage(); rememberTarget(null); navigate(routes + next) }
    }
    fun pop(): Boolean {
        if (routes.size <= 1) return false
        rememberTarget(null); clearMessage(); navigate(routes.dropLast(1))
        return true
    }
    fun jumpFromNotice(id: String) {
        navigate(routes.takeWhile { it.tab != CircleTab.NOTICES }.let { stack ->
            if (stack.lastOrNull() == feedRoute) stack else stack + feedRoute
        })
        clearMessage(); rememberTarget(id)
    }
    fun rememberTarget(id: String?) { target = id; saved["circleTarget"] = id }
    fun clearMessage() { message = null }
    fun galleryFailed() { message = CircleMessage.GALLERY }
    fun edit(text: String) = saveDraft(draft.withText(text))
    fun select(uris: List<String>) {
        if (draft.editable && (draft.uris + uris).distinct().size > 9) message = CircleMessage.PHOTO_LIMIT
        val updated = draft.withPhotos(uris)
        (updated.uris - draft.uris.toSet()).forEach { uri -> if (images.retain(uri)) grants += uri }
        saved["circleReadGrants"] = ArrayList(grants)
        saveDraft(updated)
    }
    fun remove(uri: String) = saveDraft(draft.without(uri))
    fun discard() { if (!draft.busy) saveDraft(CircleDraft()) }

    private fun readDraft(): CircleDraft {
        val phase = CircleDraft.Phase.entries.firstOrNull { it.name == saved.get<String>("draftPhase") } ?: CircleDraft.Phase.EDITING
        return CircleDraft(saved["draftText"] ?: "", saved.get<ArrayList<String>>("draftUris").orEmpty(), phase,
            saved.get<ArrayList<String>>("uploadedIds").orEmpty(), saved.get<Long>("beforeTime")?.let {
                CircleAnchor(it, saved.get<ArrayList<String>>("beforeIds").orEmpty().toSet())
            }).afterInterruption()
    }
    private fun saveDraft(d: CircleDraft) {
        (grants - d.uris.toSet()).forEach { uri -> images.release(uri); grants -= uri }
        saved["circleReadGrants"] = ArrayList(grants)
        draft = d
        saved["draftText"] = d.text; saved["draftUris"] = ArrayList(d.uris); saved["draftPhase"] = d.phase.name
        saved["uploadedIds"] = ArrayList(d.imageIds); saved["beforeIds"] = d.anchor?.idsAtTime?.let { ArrayList(it) }; saved["beforeTime"] = d.anchor?.time
    }

    override fun onCleared() {
        grants.forEach(images::release)
        super.onCleared()
    }

    private suspend fun page(d: CircleDestination, cursor: String?) = d.author?.let { api.authorPosts(it, cursor) } ?: api.feed(cursor)
    private fun absorb(result: CircleFeed) {
        data = data.copy(posts = data.posts + result.posts.associateBy { it.id },
            profiles = data.profiles + result.profiles.associateBy { it.id }, unread = result.unreadNoticeCount)
    }
    private fun storeIndex(d: CircleDestination, ids: List<String>, cursor: String?) {
        data = data.copy(pages = data.pages + (d.key to CircleIndex(ids.distinct(), cursor, true)))
        prune()
    }
    // Remove references no longer used by a visible/indexed view after refreshing its authoritative pages.
    private fun prune() {
        val visible = data.pages.values.flatMapTo(mutableSetOf()) { it.ids }
        data = data.copy(posts = data.posts.filterKeys { it in visible })
    }
    private suspend fun refreshLocked(d: CircleDestination, markRead: Boolean = false) {
        when (d.tab) {
            CircleTab.COMPOSE -> Unit
            CircleTab.NOTICES -> {
                if (markRead) data = data.copy(unread = api.markNoticesRead())
                val need = data.notices.size
                var result = api.notices()
                val all = result.notices.toMutableList()
                var people = result.profiles.associateBy { it.id }
                val seen = mutableSetOf<String>()
                while (all.size < need) {
                    val next = result.nextCursor ?: break
                    if (!seen.add(next)) break
                    result = api.notices(next); all.addAll(result.notices); people = people + result.profiles.associateBy { it.id }
                }
                data = data.copy(notices = all.distinctBy { it.id }, noticeCursor = result.nextCursor, noticeLoaded = true,
                    profiles = data.profiles + people, unread = result.unreadNoticeCount)
            }
            else -> {
                val need = data.pages[d.key]?.ids?.size ?: 0
                var result = page(d, null)
                val ids = result.posts.map { it.id }.toMutableList()
                absorb(result)
                val seen = mutableSetOf<String>()
                while (ids.size < need) {
                    val next = result.nextCursor ?: break
                    if (!seen.add(next)) break
                    result = page(d, next); absorb(result); ids.addAll(result.posts.map { it.id })
                }
                storeIndex(d, ids, result.nextCursor)
                val owner = d.author ?: "me"
                // A feed with no posts can omit the hero; retrieve its own authoritative profile.
                val p = api.profile(owner); updateProfile(p)
            }
        }
    }
    suspend fun refresh(d: CircleDestination, markRead: Boolean = false): Boolean =
        perform {
            refreshLocked(d, markRead)
            if (message == CircleMessage.OFFLINE || message == CircleMessage.UNAVAILABLE) clearMessage()
        }
    suspend fun next(d: CircleDestination): Boolean = perform {
        if (d.tab == CircleTab.NOTICES) {
            val cursor = data.noticeCursor ?: return@perform
            val n = api.notices(cursor)
            data = data.copy(notices = (data.notices + n.notices).distinctBy { it.id },
                noticeCursor = n.nextCursor.takeUnless { it == cursor }, unread = n.unreadNoticeCount,
                profiles = data.profiles + n.profiles.associateBy { it.id })
        } else extend(d)
    }
    private suspend fun extend(d: CircleDestination) {
        val old = data.pages[d.key] ?: return
        val cursor = old.cursor ?: return
        val page = page(d, cursor); absorb(page)
        storeIndex(d, old.ids + page.posts.map { it.id }, page.nextCursor.takeUnless { it == cursor })
    }
    suspend fun locate(d: CircleDestination, id: String): Int? {
        var index: Int? = null
        val success = perform {
            if (data.pages[d.key]?.loaded != true) refreshLocked(d)
            val seen = mutableSetOf<String>()
            while (id !in data.pages.getValue(d.key).ids) {
                val c = data.pages.getValue(d.key).cursor ?: break
                if (!seen.add(c)) break
                extend(d)
            }
            index = data.pages[d.key]?.ids?.indexOf(id)?.takeIf { it >= 0 }
            if (index == null) message = CircleMessage.NOT_FOUND
        }
        // The UI clears the target only after scrolling; transient errors keep it for an explicit retry.
        return if (success) index else null
    }
    private fun updateProfile(p: CircleProfile) { data = data.copy(profiles = data.profiles + (p.id to p)) }
    private fun replace(p: CirclePost) { data = data.copy(posts = data.posts + (p.id to p)) }
    suspend fun preset(owner: String, id: String) = perform { updateProfile(api.updateCoverPreset(owner, id)) }
    suspend fun cover(owner: String, uri: String) = perform { updateProfile(api.updateCoverMedia(owner, images.upload(uri).id)) }
    suspend fun signature(text: String) = perform { updateProfile(api.updateSignature(circleTruncate(text, 80))) }
    suspend fun like(p: CirclePost) = perform { replace(api.setLiked(p.id, !p.likedByMe)) }
    suspend fun comment(p: CirclePost, text: String, parent: String?) = perform {
        val created = api.addComment(p.id, text, parent)
        data.posts[p.id]?.let { old -> replace(old.copy(comments = (old.comments + created).distinctBy { it.id })) }
    }
    suspend fun dropComment(p: CirclePost, comment: CircleComment) = perform {
        api.deleteComment(p.id, comment.id)
        data.posts[p.id]?.let { old -> replace(old.copy(comments = old.comments.filterNot { it.id == comment.id }.map {
            if (it.replyToCommentId == comment.id) it.copy(parentDeleted = true, parentAuthorId = null) else it
        })) }
        data = data.copy(notices = data.notices.filterNot { it.commentId == comment.id })
    }
    suspend fun dropPost(p: CirclePost) = perform {
        api.deletePost(p.id)
        data = data.copy(posts = data.posts - p.id, pages = data.pages.mapValues { (_, page) -> page.copy(ids = page.ids - p.id) },
            notices = data.notices.filterNot { it.postId == p.id })
    }

    suspend fun publish() {
        if (!draft.canPublish) return
        saveDraft(draft.preparing())
        try { perform {
            try {
                val before = captureHead()
                val ids = draft.uris.map { images.upload(it).id }
                if (ids.distinct().size != ids.size) {
                    saveDraft(draft.editing()); message = CircleMessage.DUPLICATE_PHOTOS; return@perform
                }
                saveDraft(draft.submitting(ids, before))
                val posted = api.createPost(draft.text.trim(), ids)
                accepted(posted)
            } catch (e: CancellationException) {
                saveDraft(draft.afterInterruption()); throw e
            } catch (e: Exception) {
                val definite = (e as? CircleFailure)?.kind in setOf(CircleErrorKind.INVALID, CircleErrorKind.TOO_LARGE,
                    CircleErrorKind.CONFLICT, CircleErrorKind.FORBIDDEN, CircleErrorKind.NOT_FOUND)
                if (draft.phase == CircleDraft.Phase.SUBMITTING && !definite) {
                    saveDraft(draft.copy(phase = CircleDraft.Phase.UNCERTAIN))
                    message = CircleMessage.CHECK_DRAFT
                    reconcileLocked() // no second POST: only GETs after an ambiguous write
                } else { saveDraft(draft.editing()); throw e }
            }
        } } catch (cancel: CancellationException) {
            // Also handles cancellation while queued behind a refresh, before entering perform().
            if (draft.busy) saveDraft(draft.afterInterruption())
            throw cancel
        }
    }
    suspend fun checkDraft() = perform { reconcileLocked() }
    fun allowRetry() { if (draft.phase == CircleDraft.Phase.NOT_FOUND) saveDraft(draft.editing()) }
    private suspend fun captureHead(): CircleAnchor? {
        var page = api.authorPosts("me")
        val head = page.posts.firstOrNull()?.createdAt ?: return null
        val seenIds = linkedSetOf<String>()
        val seenCursors = mutableSetOf<String>()
        while (true) {
            seenIds.addAll(page.posts.takeWhile { it.createdAt == head }.map { it.id })
            val cursor = page.nextCursor ?: break
            if (page.posts.any { it.createdAt < head } || !seenCursors.add(cursor)) break
            page = api.authorPosts("me", cursor)
        }
        return CircleAnchor(head, seenIds)
    }
    private suspend fun reconcileLocked() {
        if (draft.phase != CircleDraft.Phase.UNCERTAIN && draft.phase != CircleDraft.Phase.NOT_FOUND) return
        var cursor: String? = null
        val seen = mutableSetOf<String>()
        do {
            val page = api.authorPosts("me", cursor)
            page.posts.firstOrNull(draft::matches)?.let { accepted(it); return }
            if (draft.anchor?.time?.let { floor -> page.posts.any { it.createdAt < floor } } == true) break
            cursor = page.nextCursor
        } while (cursor != null && seen.add(cursor))
        saveDraft(draft.copy(phase = CircleDraft.Phase.NOT_FOUND)); message = CircleMessage.CHECKED_DRAFT
    }
    private fun accepted(post: CirclePost) {
        val pages = data.pages.mapValues { (key, page) ->
            if (key == feedRoute.key || key == CircleDestination(CircleTab.HISTORY, "me").key)
                page.copy(ids = (listOf(post.id) + page.ids).distinct()) else page
        }
        data = data.copy(posts = data.posts + (post.id to post), pages = pages)
        saveDraft(CircleDraft())
        if (route.tab == CircleTab.COMPOSE) pop()
        if (route != feedRoute && route != CircleDestination(CircleTab.HISTORY, "me")) navigate(routes + feedRoute)
        rememberTarget(post.id); message = CircleMessage.PUBLISHED
    }

    private suspend fun perform(action: suspend () -> Unit): Boolean = gate.withLock {
        loading = true
        try { action(); true }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            val error = (e as? CircleFailure)?.kind
            if (error == CircleErrorKind.UNAVAILABLE) data = CircleUi()
            if (route.tab == CircleTab.HISTORY && error in setOf(CircleErrorKind.FORBIDDEN, CircleErrorKind.NOT_FOUND)) {
                data = data.copy(pages = data.pages - route.key, profiles = data.profiles - (route.author ?: ""))
                prune()
            }
            if (error == CircleErrorKind.CONFLICT) {
                try { refreshLocked(route) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) {}
            }
            message = when (error) {
                CircleErrorKind.UNAVAILABLE -> CircleMessage.UNAVAILABLE
                CircleErrorKind.OFFLINE -> CircleMessage.OFFLINE
                CircleErrorKind.CONFLICT -> CircleMessage.CONFLICT
                CircleErrorKind.TOO_LARGE -> CircleMessage.LARGE
                CircleErrorKind.INVALID -> CircleMessage.INVALID
                CircleErrorKind.NOT_FOUND -> CircleMessage.NOT_FOUND
                CircleErrorKind.FORBIDDEN -> CircleMessage.FORBIDDEN
                else -> CircleMessage.FAILED
            }
            false
        } finally { loading = false }
    }
}
