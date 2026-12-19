package io.droyagent.app.nativeui.life

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.res.painterResource
import io.droyagent.app.R

enum class BadgeTreatment {
    Earned, Next, Locked;

    internal val unlockedFraction: Float
        get() = when (this) {
            Earned -> 1f
            Next -> 0.57f
            Locked -> 0f
        }
}

internal fun lifeBadgeResource(level: Int): Int? = when (level) {
    1 -> R.drawable.life_badge_lv01
    2 -> R.drawable.life_badge_lv02
    3 -> R.drawable.life_badge_lv03
    4 -> R.drawable.life_badge_lv04
    5 -> R.drawable.life_badge_lv05
    6 -> R.drawable.life_badge_lv06
    7 -> R.drawable.life_badge_lv07
    8 -> R.drawable.life_badge_lv08
    9 -> R.drawable.life_badge_lv09
    10 -> R.drawable.life_badge_lv10
    else -> null
}

/**
 * Decorative art: the caller supplies the localized title and state as part of
 * its surrounding card's semantics. All three treatments reuse the same vector.
 */
@Composable
fun LifeBadge(level: Int, treatment: BadgeTreatment, modifier: Modifier = Modifier) {
    val resource = lifeBadgeResource(level) ?: return
    val art = painterResource(resource)
    // Matrix multiplication and painter allocation are kept out of the frame loop.
    val grayscale = remember {
        ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) })
    }
    val ratio = 100f / 108f
    Canvas(modifier.aspectRatio(ratio)) {
        // A tightly constrained host (e.g. a square collection tile) may not
        // honor aspectRatio. Fit without distorting the etched geometry.
        val width = minOf(size.width, size.height * ratio)
        val badgeSize = Size(width, width / ratio)
        val split = treatment.unlockedFraction * width
        translate((size.width - width) / 2f, (size.height - badgeSize.height) / 2f) {
            if (treatment != BadgeTreatment.Earned) {
                clipRect(left = split, right = width, bottom = badgeSize.height) {
                    with(art) { draw(badgeSize, alpha = 0.68f, colorFilter = grayscale) }
                }
            }
            if (treatment != BadgeTreatment.Locked) {
                clipRect(right = split, bottom = badgeSize.height) {
                    with(art) { draw(badgeSize) }
                }
            }
        }
    }
}
