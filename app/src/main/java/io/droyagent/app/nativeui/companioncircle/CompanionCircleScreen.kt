package io.droyagent.app.nativeui.companioncircle

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import io.droyagent.app.R
import io.droyagent.app.nativeui.companion.maintenance.NativeCompanionWriteBarrier
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
internal fun CompanionCircleScreen(
    initialAuthorId: String? = null, initialPostId: String? = null,
    onBack: () -> Unit, onUnreadCount: (Int) -> Unit = {},
) {
    val model: CircleViewModel = viewModel()
    val access by NativeCompanionWriteBarrier.imageAccess.collectAsState()
    val stamp = access.generation to access.frozen
    LaunchedEffect(stamp) {
        model.fence(stamp)
        if (access.frozen) onUnreadCount(0)
    }
    if (access.frozen || model.accessStamp != stamp) {
        Column(Modifier.fillMaxSize().statusBarsPadding().padding(16.dp)) {
            TextButton(onClick = onBack) { Text(stringResource(R.string.circle_ui_back)) }
            if (access.frozen) Text(stringResource(R.string.circle_ui_unavailable))
        }
        return
    }
    key(access.generation) { CircleContent(model, initialAuthorId, initialPostId, onBack, onUnreadCount) }
}

@Composable private fun CircleContent(
    model: CircleViewModel, initialAuthorId: String?, initialPostId: String?,
    onBack: () -> Unit, onUnreadCount: (Int) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val palette = circleColors()
    val unreadCallback by rememberUpdatedState(onUnreadCount)
    val pages = rememberSaveableStateHolder()
    var discard by rememberSaveable { mutableStateOf(false) }
    var retryDraft by rememberSaveable { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    var coverOwner by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(model) { model.start(initialAuthorId, initialPostId) }
    val d = model.route
    val ready = model.routes.isNotEmpty()
    val ui = model.data
    val draft = model.draft
    val coverPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        val owner = coverOwner
        coverOwner = null
        if (owner != null && uri != null) scope.launch { model.cover(owner, uri.toString()) }
    }
    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(9)) { uris ->
        model.select(uris.map { it.toString() })
    }
    val imageRequest = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
    LaunchedEffect(ui.unread) { ui.unread?.let(unreadCallback) }

    LaunchedEffect(d, ready, lifecycle, retry) {
        if (!ready || d.tab == CircleTab.COMPOSE) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            // Always read on entry/resume: the SSE stream is an invalidation hint, not the database.
            model.refresh(d, markRead = d.tab == CircleTab.NOTICES)
            while (isActive) {
                try { model.api.invalidations().conflate().collect { model.refresh(d) } }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { /* A closed host may be starting again. Never retry a write here. */ }
                delay(4000)
            }
        }
    }
    fun back() {
        if (d.tab == CircleTab.COMPOSE && draft.busy) return
        if (d.tab == CircleTab.COMPOSE && draft.dirty) discard = true
        else if (!model.pop()) onBack()
    }
    BackHandler { back() }
    Column(Modifier.fillMaxSize().background(palette.bg).statusBarsPadding().navigationBarsPadding().testTag("native-companion-circle")) {
        val author = ui.profiles[d.author]?.nickname
        val title = when (d.tab) {
            CircleTab.FEED -> stringResource(R.string.circle_ui_feed)
            CircleTab.COMPOSE -> stringResource(R.string.circle_ui_compose)
            CircleTab.NOTICES -> stringResource(R.string.circle_ui_notices)
            CircleTab.HISTORY -> if (d.author == "me") stringResource(R.string.circle_ui_mine)
                else if (!author.isNullOrBlank()) stringResource(R.string.circle_ui_history_of, author)
                else stringResource(R.string.circle_ui_history)
        }
        Row(Modifier.fillMaxWidth().heightIn(min = 58.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { back() }) { Icon(painterResource(R.drawable.native_companion_arrow_back),
                stringResource(R.string.circle_ui_back), tint = palette.ink) }
            Text(title, Modifier.weight(1f), color = palette.ink, fontWeight = FontWeight.SemiBold,
                fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (d.tab == CircleTab.FEED) {
                IconButton(onClick = { model.open(CircleTab.NOTICES) }, modifier = Modifier.testTag("circle-notices")) {
                    Box {
                        Icon(painterResource(R.drawable.native_settings_notifications), stringResource(
                            if ((ui.unread ?: 0) > 0) R.string.circle_ui_notices_unread else R.string.circle_ui_notices), tint = palette.ink)
                        if ((ui.unread ?: 0) > 0) Spacer(Modifier.align(Alignment.TopEnd).size(8.dp).clip(CircleShape).background(palette.red))
                    }
                }
                IconButton(onClick = { model.open(CircleTab.COMPOSE) }, modifier = Modifier.testTag("circle-compose")) {
                    Icon(painterResource(R.drawable.native_schedule_add), stringResource(R.string.circle_ui_compose), tint = palette.accent)
                }
            } else if (d.tab == CircleTab.COMPOSE) {
                Button(onClick = { scope.launch { model.publish() } }, enabled = draft.canPublish && !model.loading,
                    shape = RoundedCornerShape(12.dp), colors = ButtonDefaults.buttonColors(containerColor = palette.accent,
                        contentColor = palette.bg), modifier = Modifier.testTag("circle-submit")) { Text(stringResource(R.string.circle_ui_publish)) }
            }
        }
        HorizontalDivider(color = palette.line)
        if (model.loading) LinearProgressIndicator(Modifier.fillMaxWidth(), color = palette.accent)
        model.message?.let { msg ->
            Row(Modifier.fillMaxWidth().background(palette.interaction).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(messageResource(msg)), Modifier.weight(1f), fontSize = 13.sp, color = palette.ink)
                if (d.tab != CircleTab.COMPOSE && msg !in setOf(CircleMessage.PUBLISHED, CircleMessage.NOT_FOUND)) {
                    TextButton(onClick = { model.clearMessage(); retry++ }) { Text(stringResource(R.string.circle_ui_retry)) }
                }
                IconButton(onClick = model::clearMessage) {
                    Icon(painterResource(R.drawable.native_ui_close), stringResource(R.string.circle_ui_close), tint = palette.muted)
                }
            }
        }
        if (ready) pages.SaveableStateProvider(d.key) {
            when (d.tab) {
                CircleTab.COMPOSE -> CircleComposer(draft, model.images, model::edit, model::remove, {
                    try { photoPicker.launch(imageRequest) } catch (_: RuntimeException) { model.galleryFailed() }
                }, { scope.launch { model.checkDraft() } }, { retryDraft = true })
                CircleTab.NOTICES -> {
                    val list = rememberLazyListState()
                    CircleNotices(ui, list, model.images, model::jumpFromNotice)
                    CirclePagination(list, ui.noticeCursor, d, model, retry)
                }
                else -> {
                    val list = rememberLazyListState()
                    val page = ui.pages[d.key]
                    var highlight by remember { mutableStateOf<String?>(null) }
                    val id = model.target
                    LaunchedEffect(id, retry) {
                        if (id != null) {
                            val index = model.locate(d, id)
                            if (index != null) {
                                // A deep link can append several pages in one turn; wait for LazyColumn to measure
                                // the new items before scrolling, or the old layout may clamp to its former end.
                                val measured = withTimeoutOrNull(4000) {
                                    snapshotFlow { list.layoutInfo.totalItemsCount }.first { it > index + 1 }
                                }
                                val current = model.data.pages[d.key]?.ids?.indexOf(id) ?: -1
                                if (measured != null && current >= 0) {
                                    list.scrollToItem(current + 1) // fixed hero is item 0
                                    highlight = id
                                    model.rememberTarget(null)
                                }
                            } else if (model.message == CircleMessage.NOT_FOUND) model.rememberTarget(null)
                        }
                    }
                    LaunchedEffect(highlight) { if (highlight != null) { delay(2600); highlight = null } }
                    CircleFeed(page?.ids.orEmpty().mapNotNull(ui.posts::get), ui.profiles, ui.profiles[d.author ?: "me"], list,
                        page?.loaded == true && page.cursor == null, highlight, model.images::media, model.images::avatar,
                        { model.open(CircleTab.HISTORY, it) }, { owner ->
                            coverOwner = owner
                            try { coverPicker.launch(imageRequest) } catch (_: RuntimeException) { coverOwner = null; model.galleryFailed() }
                        }, { owner, preset -> scope.launch { model.preset(owner, preset) } }, model::signature,
                        { p -> scope.launch { model.like(p) } }, model::comment,
                        { p -> scope.launch { model.dropPost(p) } }, { p, c -> scope.launch { model.dropComment(p, c) } })
                    CirclePagination(list, page?.cursor, d, model, retry)
                }
            }
        }
    }
    if (discard || retryDraft) {
        val abandon = discard
        AlertDialog(onDismissRequest = { discard = false; retryDraft = false },
            title = { Text(stringResource(if (abandon) R.string.circle_ui_discard_title else R.string.circle_ui_retry_title)) },
            text = { Text(stringResource(if (abandon) R.string.circle_ui_discard_body else R.string.circle_ui_retry_body)) },
            dismissButton = { TextButton(onClick = { discard = false; retryDraft = false }) { Text(stringResource(R.string.circle_ui_cancel)) } },
            confirmButton = { TextButton(onClick = {
                discard = false; retryDraft = false
                if (abandon) { model.discard(); if (!model.pop()) onBack() }
                else model.allowRetry()
            }) { Text(stringResource(if (abandon) R.string.circle_ui_discard else R.string.circle_ui_edit_again)) } })
    }
}

@Composable private fun CirclePagination(list: LazyListState, cursor: String?, d: CircleDestination, model: CircleViewModel, retry: Int) {
    val nearEnd by remember(list) { derivedStateOf {
        val info = list.layoutInfo
        val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
        info.totalItemsCount > 0 && last >= info.totalItemsCount - 3
    } }
    LaunchedEffect(d, cursor, nearEnd, retry) {
        if (cursor != null && nearEnd && model.target == null) model.next(d)
    }
}

private fun messageResource(m: CircleMessage) = when (m) {
    CircleMessage.OFFLINE -> R.string.circle_ui_offline
    CircleMessage.UNAVAILABLE -> R.string.circle_ui_unavailable
    CircleMessage.CONFLICT -> R.string.circle_ui_conflict
    CircleMessage.LARGE -> R.string.circle_ui_large
    CircleMessage.INVALID -> R.string.circle_ui_invalid
    CircleMessage.NOT_FOUND -> R.string.circle_ui_not_found
    CircleMessage.FORBIDDEN -> R.string.circle_ui_forbidden
    CircleMessage.FAILED -> R.string.circle_ui_failed
    CircleMessage.CHECK_DRAFT -> R.string.circle_ui_check_draft
    CircleMessage.CHECKED_DRAFT -> R.string.circle_ui_checked_draft
    CircleMessage.DUPLICATE_PHOTOS -> R.string.circle_ui_duplicate
    CircleMessage.PUBLISHED -> R.string.circle_ui_published
    CircleMessage.GALLERY -> R.string.circle_ui_gallery_failed
    CircleMessage.PHOTO_LIMIT -> R.string.circle_ui_photo_limit
}
