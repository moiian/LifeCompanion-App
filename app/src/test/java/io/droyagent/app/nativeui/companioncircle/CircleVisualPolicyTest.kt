package io.droyagent.app.nativeui.companioncircle

import org.junit.Assert.assertEquals
import org.junit.Test

class CircleVisualPolicyTest {
    @Test fun allSupportedImageCountsFollowPrototypeColumns() {
        assertEquals(listOf(0, 1, 2, 3, 2, 3, 3, 3, 3, 3), (0..9).map(::circlePhotoColumns))
    }

    @Test fun relativeTimeUsesMillisecondsAndTransitionsAtInclusiveBoundaries() {
        val now = 1_800_000_000_000L
        fun age(ms: Long) = circleElapsed(now - ms, now)
        assertEquals(CircleElapsed(CircleTimeBucket.NOW), age(59_999))
        assertEquals(CircleElapsed(CircleTimeBucket.MINUTES, 1), age(60_000))
        assertEquals(CircleElapsed(CircleTimeBucket.MINUTES, 59), age(3_599_999))
        assertEquals(CircleElapsed(CircleTimeBucket.HOURS, 1), age(3_600_000))
        assertEquals(CircleElapsed(CircleTimeBucket.DAYS, 1), age(86_400_000))
        assertEquals(CircleElapsed(CircleTimeBucket.DATE), age(7 * 86_400_000L))
        assertEquals(CircleElapsed(CircleTimeBucket.NOW), age(-1000))
    }

    @Test fun inputLimitsCountCodePointsAndDoNotCutSurrogatePairs() {
        assertEquals("a🪷", "a🪷朵".takeCircleCodePoints(2))
        assertEquals("", "🪷".takeCircleCodePoints(0))
        assertEquals("🪷".repeat(80), "🪷".repeat(81).takeCircleCodePoints(80))
        assertEquals("🪷".repeat(500), "🪷".repeat(501).takeCircleCodePoints(500))
    }
}
