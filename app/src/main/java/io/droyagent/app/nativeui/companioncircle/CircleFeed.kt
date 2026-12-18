package io.droyagent.app.nativeui.companioncircle

import android.content.ClipData
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import io.droyagent.app.R
import kotlinx.coroutines.launch

private data class CommentTarget(val post: CirclePost, val comment: CircleComment? = null)
private data class CoverPreset(val id: String, val label: Int, val stops: List<Color>)
private val coverPresets = listOf(
    CoverPreset("lake", R.string.circle_feed_preset_lake, listOf(Color(0xFFD9E2CE), Color(0xFF8FA99E), Color(0xFF526F68))),
    CoverPreset("sunset", R.string.circle_feed_preset_sunset, listOf(Color(0xFFF0D0A5), Color(0xFFC8827D), Color(0xFF795A71))),
    CoverPreset("ocean", R.string.circle_feed_preset_ocean, listOf(Color(0xFFB9D3D8), Color(0xFF7297A7), Color(0xFF375369)))
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CircleFeed(
    posts: List<CirclePost>,
    profiles: Map<String, CircleProfile>,
    hero: CircleProfile?,
    listState: LazyListState,
    endReached: Boolean,
    highlightPostId: String?,
    loadMedia: suspend (CircleMedia) -> Bitmap?,
    loadAvatar: suspend (String) -> Bitmap?,
    onAuthor: (String) -> Unit,
    onAlbumCover: (String) -> Unit,
    onPresetCover: (String, String) -> Unit,
    onSignature: suspend (String) -> Boolean,
    onLike: (CirclePost) -> Unit,
    onComment: suspend (CirclePost, String, String?) -> Boolean,
    onDeletePost: (CirclePost) -> Unit,
    onDeleteComment: (CirclePost, CircleComment) -> Unit
) {
    val palette = circleColors()
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboard.current
    val unknown = stringResource(R.string.circle_feed_unknown)
    val me = stringResource(R.string.circle_feed_me)
    val nameOf: (String?) -> String = { id ->
        profiles[id]?.nickname?.takeIf { it.isNotBlank() } ?: if (id == "me") me else unknown
    }

    var cover by remember { mutableStateOf<CircleProfile?>(null) }
    var editingSignature by remember { mutableStateOf(false) }
    var signatureBusy by remember { mutableStateOf(false) }
    var options by remember { mutableStateOf<CommentTarget?>(null) }
    var reply by remember { mutableStateOf<CommentTarget?>(null) }
    var commentBusy by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<CommentTarget?>(null) }
    var viewer by remember { mutableStateOf<Pair<List<CircleMedia>, Int>?>(null) }

    Column(Modifier.fillMaxSize().background(palette.paper)) {
        LazyColumn(Modifier.weight(1f), state = listState) {
            item(key = "circle-feed-hero") {
                if (hero != null) {
                    CircleHero(hero, nameOf(hero.id), loadMedia, loadAvatar, { onAuthor(hero.ownerId) },
                        { cover = hero }, { editingSignature = true })
                }
            }
            items(posts, key = { "post:" + it.id }) { post ->
                CirclePostRow(
                    post, profiles, nameOf, loadMedia, loadAvatar, post.id == highlightPostId, onAuthor,
                    { onLike(post) }, { reply = CommentTarget(post) }, { reply = CommentTarget(post, it) },
                    { options = CommentTarget(post, it) }, { deleting = CommentTarget(post) },
                    { viewer = post.images to it }
                )
            }
            if (endReached) item(key = "circle-feed-end") {
                Row(Modifier.fillMaxWidth().padding(top = if (posts.isEmpty()) 46.dp else 24.dp, bottom = 32.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (posts.isNotEmpty()) Spacer(Modifier.size(width = 18.dp, height = 1.dp).background(palette.line))
                    Text(stringResource(if (posts.isEmpty()) R.string.circle_feed_empty else R.string.circle_feed_end),
                        color = palette.muted, fontSize = if (posts.isEmpty()) 13.sp else 11.sp)
                    if (posts.isNotEmpty()) Spacer(Modifier.size(width = 18.dp, height = 1.dp).background(palette.line))
                }
            }
        }
        reply?.let { target ->
            key(target.post.id, target.comment?.id) {
                CircleReplyBox(
                    title = if (target.comment == null) stringResource(R.string.circle_feed_reply_post, nameOf(target.post.authorId))
                    else stringResource(R.string.circle_feed_reply_person, nameOf(target.comment.authorId)),
                    busy = commentBusy,
                    close = { reply = null },
                    send = { body ->
                        commentBusy = true
                        scope.launch {
                            try {
                                if (onComment(target.post, body, target.comment?.id)) reply = null
                            } finally {
                                commentBusy = false
                            }
                        }
                    }
                )
            }
        }
    }

    cover?.let { owner ->
        ModalBottomSheet(onDismissRequest = { cover = null }, containerColor = palette.paper) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp)) {
                Text(stringResource(R.string.circle_feed_change_cover), color = palette.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                TextButton(onClick = { cover = null; onAlbumCover(owner.ownerId) }) {
                    Text(stringResource(R.string.circle_feed_local_cover), color = palette.accent)
                }
                coverPresets.forEach { preset ->
                    val shape = RoundedCornerShape(12.dp)
                    val selected = preset.id == owner.coverPresetId && owner.coverMedia == null
                    Box(Modifier.fillMaxWidth().height(83.dp).clip(shape).background(Brush.linearGradient(preset.stops))
                        .border(2.dp, if (selected) palette.accent else Color.Transparent, shape)
                        .clickable { cover = null; onPresetCover(owner.ownerId, preset.id) }) {
                        val name = stringResource(preset.label)
                        Text(if (selected) stringResource(R.string.circle_feed_current_preset, name) else name,
                            Modifier.align(Alignment.BottomStart).padding(8.dp)
                                .background(Color(0x9916281E), RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 4.dp),
                            color = Color.White, fontSize = 12.sp)
                    }
                }
            }
        }
    }
    if (editingSignature && hero != null) {
        var text by remember(hero.ownerId) { mutableStateOf(hero.signature) }
        AlertDialog(
            onDismissRequest = { if (!signatureBusy) editingSignature = false }, containerColor = palette.paper,
            title = { Text(stringResource(R.string.circle_feed_edit_signature), color = palette.ink) },
            text = {
                OutlinedTextField(text, { text = it.takeCircleCodePoints(80) }, enabled = !signatureBusy, modifier = Modifier.fillMaxWidth(),
                    minLines = 2, maxLines = 4, label = { Text(stringResource(R.string.circle_feed_signature_label)) })
            },
            confirmButton = {
                TextButton(enabled = !signatureBusy, onClick = {
                    signatureBusy = true
                    scope.launch {
                        try {
                            if (onSignature(text.trim())) editingSignature = false
                        } finally { signatureBusy = false }
                    }
                }) { Text(stringResource(R.string.circle_feed_save), color = palette.accent) }
            },
            dismissButton = { TextButton(enabled = !signatureBusy, onClick = { editingSignature = false }) { Text(stringResource(R.string.circle_feed_cancel)) } }
        )
    }
    options?.let { target ->
        val comment = target.comment
        if (comment != null) {
            ModalBottomSheet(onDismissRequest = { options = null }, containerColor = palette.paper) {
                Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 20.dp)) {
                    Text(stringResource(R.string.circle_feed_comment_actions), color = palette.ink, fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold)
                    Text(comment.text, Modifier.padding(vertical = 10.dp), color = palette.muted, maxLines = 6, overflow = TextOverflow.Ellipsis)
                    HorizontalDivider(color = palette.line)
                    TextButton(onClick = {
                        options = null
                        scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(null, comment.text))) }
                    }) {
                        Text(stringResource(R.string.circle_feed_copy), color = palette.accent)
                    }
                    if (comment.ownedByMe) {
                        HorizontalDivider(color = palette.line)
                        TextButton(onClick = { options = null; deleting = target }) {
                            Text(stringResource(R.string.circle_feed_delete_comment), color = palette.danger)
                        }
                    }
                }
            }
        }
    }
    deleting?.let { target ->
        AlertDialog(
            onDismissRequest = { deleting = null }, containerColor = palette.paper,
            title = { Text(stringResource(if (target.comment == null) R.string.circle_feed_delete_post_question
                else R.string.circle_feed_delete_comment_question), color = palette.ink) },
            text = { Text(stringResource(if (target.comment == null) R.string.circle_feed_delete_post_note
                else R.string.circle_feed_delete_comment_note), color = palette.muted) },
            confirmButton = { TextButton(onClick = {
                deleting = null
                if (target.comment == null) onDeletePost(target.post) else onDeleteComment(target.post, target.comment)
            }) { Text(stringResource(R.string.circle_feed_delete), color = palette.danger) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.circle_feed_cancel)) } }
        )
    }
    viewer?.let { (images, start) ->
        CircleImageViewer(images.size, start, onClose = { viewer = null }) { index ->
            CircleMediaTile(images[index], loadMedia, Modifier.fillMaxWidth().heightIn(min = 180.dp, max = 600.dp),
                ContentScale.Fit)
        }
    }
}

@Composable
private fun CircleHero(
    profile: CircleProfile, fallbackName: String, loadMedia: suspend (CircleMedia) -> Bitmap?,
    loadAvatar: suspend (String) -> Bitmap?, openProfile: () -> Unit, editCover: () -> Unit, editSignature: () -> Unit
) {
    val colors = circleColors()
    val preset = coverPresets.firstOrNull { it.id == profile.coverPresetId } ?: coverPresets.first()
    val nickname = profile.nickname.ifBlank { fallbackName }
    Column(Modifier.fillMaxWidth().background(colors.paper)) {
        Box(Modifier.fillMaxWidth().height(197.dp)) {
            Box(Modifier.fillMaxWidth().height(178.dp).background(Brush.linearGradient(preset.stops))) {
                profile.coverMedia?.let { CircleMediaTile(it, loadMedia, Modifier.fillMaxSize()) }
                Box(Modifier.matchParentSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0x6016281E)), startY = 90f)))
                val shape = RoundedCornerShape(20.dp)
                Text(stringResource(R.string.circle_feed_cover), Modifier.align(Alignment.TopEnd).padding(13.dp)
                    .clip(shape).background(Color(0x3812251C)).border(1.dp, Color.White.copy(alpha = .38f), shape)
                    .clickable(onClick = editCover).padding(horizontal = 10.dp, vertical = 6.dp),
                    color = Color.White, fontSize = 10.sp)
            }
            Text(nickname, Modifier.align(Alignment.BottomEnd).padding(start = 16.dp, end = 93.dp, bottom = 22.dp)
                .clickable(onClick = openProfile), color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = LocalTextStyle.current.copy(shadow = Shadow(Color(0x9510221D), Offset(0f, 2f), 5f)))
            CircleAvatar(profile.avatar, nickname, loadAvatar,
                Modifier.align(Alignment.TopEnd).padding(top = 131.dp, end = 17.dp).size(66.dp)
                    .clip(RoundedCornerShape(24.dp)).clickable(onClick = openProfile), large = true)
        }
        val signature = profile.signature.ifBlank {
            if (profile.ownerId == "me") stringResource(R.string.circle_feed_add_signature) else ""
        }
        if (signature.isNotEmpty()) {
            val click = if (profile.ownerId == "me") Modifier.clickable(onClick = editSignature) else Modifier
            Text(signature, Modifier.fillMaxWidth().then(click).padding(start = 19.dp, end = 19.dp, top = 2.dp, bottom = 10.dp),
                textAlign = TextAlign.End, color = colors.muted, fontSize = 12.sp, lineHeight = 18.sp)
        }
    }
}

@Composable
private fun CirclePostRow(
    post: CirclePost, profiles: Map<String, CircleProfile>, nameOf: (String?) -> String,
    loadMedia: suspend (CircleMedia) -> Bitmap?, loadAvatar: suspend (String) -> Bitmap?,
    highlight: Boolean, onAuthor: (String) -> Unit, onLike: () -> Unit, onNewComment: () -> Unit,
    onReply: (CircleComment) -> Unit, onCommentOptions: (CircleComment) -> Unit, onDelete: () -> Unit,
    onImage: (Int) -> Unit
) {
    val palette = circleColors()
    var openMenu by remember(post.id) { mutableStateOf(false) }
    val author = nameOf(post.authorId)
    val openAuthor = { onAuthor(post.authorId) }
    Column(Modifier.fillMaxWidth().background(if (highlight) palette.accentSoft else palette.paper).padding(horizontal = 17.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 19.dp, bottom = 18.dp), horizontalArrangement = Arrangement.spacedBy(11.dp)) {
            CircleAvatar(profiles[post.authorId]?.avatar, author, loadAvatar,
                Modifier.size(43.dp).clip(RoundedCornerShape(16.dp)).semantics { contentDescription = author }.clickable(onClick = openAuthor))
            Column(Modifier.weight(1f)) {
                Text(author, Modifier.heightIn(min = 23.dp).clickable(onClick = openAuthor),
                    color = palette.ink, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 21.sp)
                if (post.text.isNotBlank()) Text(post.text, Modifier.padding(top = 3.dp, bottom = 7.dp),
                    color = palette.ink, fontSize = 14.sp, lineHeight = 24.sp)
                if (post.images.isNotEmpty()) CirclePostPhotos(post.images, loadMedia, onImage)
                Row(Modifier.fillMaxWidth().padding(bottom = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(CircleRelativeTime(post.createdAt), color = palette.muted, fontSize = 11.sp)
                    if (post.ownedByMe) Text(stringResource(R.string.circle_feed_delete),
                        Modifier.padding(start = 11.dp).clickable(onClick = onDelete).padding(vertical = 7.dp),
                        color = palette.accent, fontSize = 11.sp)
                    Spacer(Modifier.weight(1f))
                    Box {
                        val label = stringResource(R.string.circle_feed_post_actions)
                        Box(Modifier.size(41.dp, 33.dp).clip(RoundedCornerShape(9.dp)).background(
                            if (openMenu) palette.accentSoft else palette.bg
                        ).semantics { contentDescription = label }.clickable { openMenu = !openMenu },
                            contentAlignment = Alignment.Center) { Text("⋯", color = palette.accent, fontSize = 20.sp) }
                        if (openMenu) {
                            Popup(alignment = Alignment.CenterEnd,
                                offset = with(androidx.compose.ui.platform.LocalDensity.current) {
                                    androidx.compose.ui.unit.IntOffset(-48.dp.roundToPx(), 0)
                                }, onDismissRequest = { openMenu = false },
                                properties = androidx.compose.ui.window.PopupProperties(focusable = true)) {
                                Surface(shape = RoundedCornerShape(11.dp), color = palette.raised, border = androidx.compose.foundation.BorderStroke(1.dp, palette.line),
                                    shadowElevation = 5.dp) {
                                    Row(Modifier.padding(2.dp), verticalAlignment = Alignment.CenterVertically) {
                                        TextButton(onClick = { openMenu = false; onLike() }) {
                                            Text(stringResource(if (post.likedByMe) R.string.circle_feed_unlike else R.string.circle_feed_like),
                                                color = palette.accent, fontSize = 12.sp)
                                        }
                                        Spacer(Modifier.size(width = 1.dp, height = 25.dp).background(palette.line))
                                        TextButton(onClick = { openMenu = false; onNewComment() }) {
                                            Text(stringResource(R.string.circle_feed_comment), color = palette.accent, fontSize = 12.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (post.likes.isNotEmpty() || post.comments.isNotEmpty()) {
                    Column(Modifier.fillMaxWidth().background(palette.interaction, RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 7.dp)) {
                        if (post.likes.isNotEmpty()) {
                            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                                Text(if (post.likedByMe) "♥" else "♡", color = if (post.likedByMe) palette.red else palette.accent, fontSize = 15.sp)
                                Text(post.likes.joinToString(stringResource(R.string.circle_feed_list_separator)) { nameOf(it.authorId) },
                                    color = palette.accent, fontSize = 12.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                        if (post.likes.isNotEmpty() && post.comments.isNotEmpty()) HorizontalDivider(Modifier.padding(vertical = 5.dp), color = palette.line)
                        post.comments.forEach { comment ->
                            key(comment.id) {
                                CircleCommentRow(comment, nameOf, { onReply(comment) }, { onCommentOptions(comment) })
                            }
                        }
                    }
                }
            }
        }
        HorizontalDivider(color = palette.line)
    }
}

@Composable
private fun CirclePostPhotos(images: List<CircleMedia>, loadMedia: suspend (CircleMedia) -> Bitmap?, onImage: (Int) -> Unit) {
    val count = images.size.coerceAtMost(9)
    val columns = circlePhotoColumns(count)
    val shape = RoundedCornerShape(7.dp)
    if (columns == 1) {
        val media = images.first()
        val aspect = if (!media.missing && media.width > 0 && media.height > 0) media.width.toFloat() / media.height else 184f / 126f
        val rawWidth = if (media.missing) 184f else minOf(240f, 260f * aspect, media.width.toFloat().coerceAtLeast(80f))
        val title = stringResource(R.string.circle_feed_image_action, 1)
        CircleMediaTile(media, loadMedia,
            Modifier.padding(top = 5.dp, bottom = 11.dp).width(rawWidth.coerceAtLeast(1f).dp)
                .heightIn(max = 260.dp).aspectRatio(aspect).clip(shape).semantics { contentDescription = title }
                .clickable { onImage(0) }, ContentScale.Fit)
    } else if (columns in 2..3) {
        Column(Modifier.padding(top = 5.dp, bottom = 11.dp).width(if (columns == 2) 216.dp else 272.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            (0 until count).chunked(columns).forEach { indexes ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    indexes.forEach { index ->
                        val label = stringResource(R.string.circle_feed_image_action, index + 1)
                        CircleMediaTile(images[index], loadMedia, Modifier.weight(1f).aspectRatio(1f).clip(shape)
                            .semantics { contentDescription = label }.clickable { onImage(index) })
                    }
                    repeat(columns - indexes.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun CircleCommentRow(
    comment: CircleComment, nameOf: (String?) -> String, onReply: () -> Unit, onOptions: () -> Unit
) {
    val palette = circleColors()
    val author = nameOf(comment.authorId)
    val parentName = nameOf(comment.parentAuthorId)
    val replyWord = stringResource(R.string.circle_feed_reply_word)
    val deletedParent = stringResource(R.string.circle_feed_deleted_parent)
    val colon = stringResource(R.string.circle_feed_comment_colon)
    val actions = stringResource(R.string.circle_feed_comment_actions)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        Text(buildAnnotatedString {
            withStyle(SpanStyle(color = palette.accent, fontWeight = FontWeight.SemiBold)) { append(author) }
            if (comment.parentDeleted || comment.replyToCommentId != null) {
                withStyle(SpanStyle(color = palette.muted, fontSize = 11.sp)) { append(replyWord) }
                withStyle(SpanStyle(color = if (comment.parentDeleted) palette.muted else palette.accent, fontWeight = FontWeight.SemiBold)) {
                    append(if (comment.parentDeleted) deletedParent else parentName)
                }
            }
            append(colon)
            append(comment.text)
        }, Modifier.weight(1f).combinedClickable(onClick = onReply, onLongClickLabel = actions, onLongClick = onOptions)
            .padding(vertical = 4.dp), color = palette.ink, fontSize = 12.5.sp, lineHeight = 20.sp)
        Box(Modifier.size(28.dp, 30.dp).semantics { contentDescription = actions }.clickable(onClick = onOptions),
            contentAlignment = Alignment.Center) { Text("⋯", color = palette.muted, fontSize = 15.sp) }
    }
}

@Composable
private fun CircleReplyBox(title: String, busy: Boolean, close: () -> Unit, send: (String) -> Unit) {
    val palette = circleColors()
    var draft by remember { mutableStateOf("") }
    val requester = remember { FocusRequester() }
    val closeLabel = stringResource(R.string.circle_feed_close)
    LaunchedEffect(Unit) { requester.requestFocus() }
    Column(Modifier.fillMaxWidth().background(palette.paper).imePadding().padding(horizontal = 12.dp, vertical = 5.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), color = palette.accent, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            IconButton(onClick = close, enabled = !busy, modifier = Modifier.size(36.dp).semantics { contentDescription = closeLabel }) {
                Text("×", color = palette.muted, fontSize = 24.sp)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(draft, { draft = it.takeCircleCodePoints(500) }, modifier = Modifier.weight(1f).focusRequester(requester),
                enabled = !busy, maxLines = 4, placeholder = { Text(stringResource(R.string.circle_feed_comment_placeholder)) })
            Button(onClick = { send(draft.trim()) }, enabled = !busy && draft.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = palette.accent, contentColor = palette.paper)) {
                Text(stringResource(R.string.circle_feed_send))
            }
        }
    }
}
