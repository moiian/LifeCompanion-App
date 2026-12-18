package io.droyagent.app.nativeui.companioncircle

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.droyagent.app.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal data class CircleColors(
    val bg: Color, val paper: Color, val ink: Color, val muted: Color, val line: Color,
    val accent: Color, val accentSoft: Color, val interaction: Color, val raised: Color,
    val danger: Color, val red: Color
)

@Composable
internal fun circleColors(): CircleColors =
    if (MaterialTheme.colorScheme.background.luminance() < .4f) CircleColors(
        Color(0xFF182321), Color(0xFF23312E), Color(0xFFE6EEE8), Color(0xFFA4B6AD), Color(0xFF354640),
        Color(0xFF9ACBB1), Color(0xFF304C40), Color(0xFF293B34), Color(0xFF2B3C35), Color(0xFFF0A3A4), Color(0xFFEF9496)
    ) else CircleColors(
        Color(0xFFF4F5F1), Color.White, Color(0xFF263733), Color(0xFF6A7770), Color(0xFFE5E9E3),
        Color(0xFF427664), Color(0xFFE6F0E8), Color(0xFFF1F4EF), Color.White, Color(0xFFB66565), Color(0xFFD16A73)
    )

@Composable
internal fun CircleRelativeTime(millis: Long): String {
    val elapsed = circleElapsed(millis, System.currentTimeMillis())
    return when (elapsed.bucket) {
        CircleTimeBucket.NOW -> stringResource(R.string.circle_feed_just_now)
        CircleTimeBucket.MINUTES -> pluralStringResource(R.plurals.circle_feed_minutes, elapsed.count, elapsed.count)
        CircleTimeBucket.HOURS -> pluralStringResource(R.plurals.circle_feed_hours, elapsed.count, elapsed.count)
        CircleTimeBucket.DAYS -> pluralStringResource(R.plurals.circle_feed_days, elapsed.count, elapsed.count)
        CircleTimeBucket.DATE -> java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, LocalConfiguration.current.locales[0]).format(java.util.Date(millis))
    }
}

private suspend fun mediaOrNull(block: suspend () -> Bitmap?): Bitmap? = try {
    block()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

@Composable
internal fun CircleAvatar(
    url: String?, nickname: String, loadAvatar: suspend (String) -> Bitmap?,
    modifier: Modifier = Modifier, large: Boolean = false
) {
    var bitmap by remember(url) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(url) { bitmap = url?.takeIf { it.isNotBlank() }?.let { mediaOrNull { loadAvatar(it) } } }
    val palette = circleColors()
    val shape = RoundedCornerShape(if (large) 24.dp else 16.dp)
    Box(modifier.clip(shape).background(palette.accentSoft).border(
        if (large) 4.dp else 1.dp, if (large) palette.paper else Color.White.copy(alpha = .38f), shape
    ), contentAlignment = Alignment.Center) {
        val image = bitmap
        if (image != null) {
            Image(remember(image) { image.asImageBitmap() }, null, Modifier.fillMaxSize().padding(if (large) 4.dp else 0.dp)
                .clip(RoundedCornerShape(if (large) 20.dp else 16.dp)), contentScale = ContentScale.Crop)
        } else if (nickname.isNotBlank()) {
            Text(nickname.substring(0, nickname.offsetByCodePoints(0, 1)), color = palette.accent,
                fontSize = if (large) 26.sp else 18.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
internal fun CircleMediaTile(
    media: CircleMedia, loadMedia: suspend (CircleMedia) -> Bitmap?,
    modifier: Modifier = Modifier, contentScale: ContentScale = ContentScale.Crop
) {
    var bitmap by remember(media.id, media.missing) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(media.id, media.missing) { mutableStateOf(!media.missing) }
    LaunchedEffect(media.id, media.missing) {
        if (!media.missing) bitmap = mediaOrNull { loadMedia(media) }
        loading = false
    }
    val colors = circleColors()
    val image = bitmap
    when {
        image != null -> Image(remember(image) { image.asImageBitmap() }, null, modifier, contentScale = contentScale)
        loading -> Box(modifier.background(colors.interaction), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(19.dp), color = colors.accent, strokeWidth = 2.dp)
        }
        else -> CircleMissingImage(modifier)
    }
}

@Composable
internal fun CircleMissingImage(modifier: Modifier = Modifier) {
    val colors = circleColors()
    val shape = RoundedCornerShape(7.dp)
    BoxWithConstraints(modifier.clip(shape).background(colors.interaction), contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            var x = -size.height
            while (x <= size.width) {
                drawLine(colors.line.copy(alpha = .52f), Offset(x, size.height), Offset(x + size.height, 0f),
                    strokeWidth = 1.dp.toPx())
                x += 12.dp.toPx()
            }
            val stroke = 1.dp.toPx()
            drawRoundRect(colors.muted.copy(alpha = .45f), topLeft = Offset(stroke, stroke),
                size = Size((size.width - 2 * stroke).coerceAtLeast(0f), (size.height - 2 * stroke).coerceAtLeast(0f)),
                cornerRadius = CornerRadius(7.dp.toPx()),
                style = Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))))
        }
        Text(stringResource(R.string.circle_feed_missing), Modifier.padding(4.dp), color = colors.muted,
            textAlign = TextAlign.Center, fontSize = (if (maxWidth < 90.dp) 9 else 11).sp, lineHeight = 13.sp)
    }
}

@Composable
internal fun CircleImageViewer(
    count: Int, initialIndex: Int, onClose: () -> Unit, content: @Composable (Int) -> Unit
) {
    if (count < 1) return
    val pager = rememberPagerState(initialPage = initialIndex.coerceIn(0, count - 1)) { count }
    val scope = rememberCoroutineScope()
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color(0xFF101815)).systemBarsPadding()) {
            HorizontalPager(pager, Modifier.fillMaxSize().padding(vertical = 60.dp)) { page ->
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { content(page) }
            }
            Row(Modifier.align(Alignment.TopCenter).fillMaxWidth().padding(8.dp),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                CircleViewerButton("×", stringResource(R.string.circle_feed_close), onClick = onClose)
                Text(stringResource(R.string.circle_feed_image_count, pager.currentPage + 1, count), color = Color.White)
                Spacer(Modifier.size(48.dp))
            }
            Row(Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(18.dp)) {
                CircleViewerButton("‹", stringResource(R.string.circle_feed_previous), enabled = pager.currentPage > 0) {
                    val next = (pager.currentPage - 1).coerceAtLeast(0)
                    scope.launch { pager.animateScrollToPage(next) }
                }
                CircleViewerButton("›", stringResource(R.string.circle_feed_next), enabled = pager.currentPage < count - 1) {
                    val next = (pager.currentPage + 1).coerceAtMost(count - 1)
                    scope.launch { pager.animateScrollToPage(next) }
                }
            }
        }
    }
}

@Composable
private fun CircleViewerButton(
    glyph: String, title: String, enabled: Boolean = true, onClick: () -> Unit
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.semantics { contentDescription = title }) {
        Box(Modifier.size(40.dp).background(Color.White.copy(alpha = .13f), CircleShape),
            contentAlignment = Alignment.Center) {
            Text(glyph, color = Color.White.copy(alpha = if (enabled) 1f else .34f), fontSize = 28.sp)
        }
    }
}
