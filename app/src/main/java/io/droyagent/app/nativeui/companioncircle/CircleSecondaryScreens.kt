package io.droyagent.app.nativeui.companioncircle

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.droyagent.app.R

@Composable
internal fun CircleComposer(draft: CircleDraft, images: CircleImages, edit: (String) -> Unit, remove: (String) -> Unit,
    select: () -> Unit, inspect: () -> Unit, retry: () -> Unit) {
    val c = circleColors()
    var preview by remember { mutableIntStateOf(-1) }
    val textHint = stringResource(R.string.circle_ui_write)
    Column(Modifier.fillMaxSize().background(c.paper).imePadding().verticalScroll(rememberScrollState())
        .padding(horizontal = 18.dp, vertical = 20.dp)) {
        BasicTextField(value = draft.text, onValueChange = edit, enabled = draft.editable, textStyle =
            TextStyle(color = c.ink, fontSize = 16.sp, lineHeight = 28.sp), cursorBrush = SolidColor(c.accent),
            modifier = Modifier.fillMaxWidth().heightIn(min = 145.dp).testTag("circle-draft-text")
                .semantics { contentDescription = textHint }, decorationBox = { inner ->
                Box { if (draft.text.isEmpty()) Text(textHint, color = c.muted, fontSize = 16.sp); inner() }
            })
        Spacer(Modifier.height(14.dp))
        val tiles = draft.uris.size + if (draft.uris.size < 9) 1 else 0
        for (row in 0 until (tiles + 2) / 3) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(3) { column ->
                    val i = row * 3 + column
                    Box(Modifier.weight(1f).aspectRatio(1f)) {
                        if (i < draft.uris.size) {
                            val uri = draft.uris[i]
                            CircleDraftImage(uri, images, false, Modifier.fillMaxSize().clip(RoundedCornerShape(9.dp))
                                .clickable { preview = i })
                            if (draft.editable) IconButton(onClick = { remove(uri) }, modifier = Modifier.align(Alignment.TopEnd)) {
                                Box(Modifier.size(26.dp).clip(CircleShape).background(Color.Black.copy(alpha = .67f)),
                                    contentAlignment = Alignment.Center) {
                                    Icon(painterResource(R.drawable.native_ui_close), stringResource(R.string.circle_ui_remove_photo, i + 1),
                                        Modifier.size(17.dp), tint = Color.White)
                                }
                            }
                        } else if (i == draft.uris.size && i < 9) {
                            Column(Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)).background(c.bg)
                                .clickable(enabled = draft.editable, onClick = select).testTag("circle-pick-photos"),
                                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                                Icon(painterResource(R.drawable.native_schedule_add), null, tint = c.accent)
                                Text(stringResource(R.string.circle_ui_add_photos), fontSize = 11.sp, color = c.accent)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        HorizontalDivider(color = c.line)
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(stringResource(R.string.circle_ui_photo_count, draft.uris.size), color = c.muted, fontSize = 12.sp)
            Text(stringResource(R.string.circle_ui_text_count, circleCodePoints(draft.text)), color = c.muted, fontSize = 12.sp)
        }
        if (draft.phase == CircleDraft.Phase.UNCERTAIN || draft.phase == CircleDraft.Phase.NOT_FOUND) {
            Spacer(Modifier.height(12.dp))
            Text(stringResource(if (draft.phase == CircleDraft.Phase.UNCERTAIN) R.string.circle_ui_check_draft else R.string.circle_ui_checked_draft),
                color = c.ink, style = MaterialTheme.typography.bodyMedium)
            Row {
                TextButton(onClick = inspect) { Text(stringResource(R.string.circle_ui_check_again)) }
                if (draft.phase == CircleDraft.Phase.NOT_FOUND) TextButton(onClick = retry) { Text(stringResource(R.string.circle_ui_edit_again)) }
            }
        }
    }
    if (preview in draft.uris.indices) CircleImageViewer(draft.uris.size, preview, { preview = -1 }) { i ->
        CircleDraftImage(draft.uris[i], images, true, Modifier.fillMaxSize())
    }
}

@Composable private fun CircleDraftImage(uri: String, images: CircleImages, large: Boolean, modifier: Modifier) {
    val bitmap by produceState<android.graphics.Bitmap?>(null, uri, large) { value = images.preview(uri, large) }
    val current = bitmap
    if (current == null) CircleMissingImage(modifier) else Image(current.asImageBitmap(), stringResource(R.string.circle_ui_photo),
        modifier, contentScale = if (large) ContentScale.Fit else ContentScale.Crop)
}

@Composable internal fun CircleNotices(data: CircleUi, list: LazyListState, images: CircleImages, open: (String) -> Unit) {
    val c = circleColors()
    LazyColumn(Modifier.fillMaxSize().background(c.paper), state = list, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 3.dp)) {
        if (data.noticeLoaded && data.notices.isEmpty()) item {
            Box(Modifier.fillMaxWidth().padding(vertical = 50.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.circle_ui_empty_notices), fontSize = 13.sp, color = c.muted)
            }
        }
        items(data.notices, key = { it.id }) { n ->
            val actor = data.profiles[n.authorId]
            val name = actor?.nickname?.takeIf(String::isNotBlank) ?: stringResource(R.string.circle_feed_unknown)
            Row(Modifier.fillMaxWidth().clickable { open(n.postId) }.padding(vertical = 17.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CircleAvatar(actor?.avatar, name, images::avatar, Modifier.size(43.dp))
                Column(Modifier.weight(1f)) {
                    Text(name, color = c.accent, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    val headline = stringResource(when (n.type) {
                        "like" -> R.string.circle_ui_like_notice
                        "reply" -> R.string.circle_ui_reply_notice
                        else -> R.string.circle_ui_comment_notice
                    })
                    Text(if (n.commentText.isNullOrEmpty()) headline else stringResource(R.string.circle_ui_notice_body, headline, n.commentText),
                        fontSize = 13.sp, lineHeight = 20.sp, color = c.ink)
                    Text(CircleRelativeTime(n.createdAt), Modifier.padding(top = 5.dp), fontSize = 11.sp, color = c.muted)
                }
                Box(Modifier.size(67.dp).clip(RoundedCornerShape(8.dp)).background(c.interaction), contentAlignment = Alignment.Center) {
                    if (n.thumbnail != null) CircleMediaTile(n.thumbnail, images::media, Modifier.fillMaxSize(), ContentScale.Crop)
                    else Text(n.postText.ifBlank { stringResource(R.string.circle_ui_photo) }, Modifier.padding(6.dp), maxLines = 3,
                        overflow = TextOverflow.Ellipsis, fontSize = 11.sp, lineHeight = 15.sp, color = c.muted)
                }
            }
            HorizontalDivider(color = c.line)
        }
    }
}
