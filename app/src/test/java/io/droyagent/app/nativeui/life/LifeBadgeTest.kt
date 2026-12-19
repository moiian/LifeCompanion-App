package io.droyagent.app.nativeui.life

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LifeBadgeTest {
    @Test
    fun resolvesOnlyTenApprovedLevelDesigns() {
        for (level in 1..10) {
            assertNotNull("Missing art for level ${level}", lifeBadgeResource(level))
        }
        assertNull(lifeBadgeResource(0))
        assertNull(lifeBadgeResource(11))
        assertNull(lifeBadgeResource(Int.MIN_VALUE))
    }

    @Test
    fun earnedNextAndLockedUseDistinctColorCoverage() {
        assertEquals(1f, BadgeTreatment.Earned.unlockedFraction, 0f)
        assertTrue(BadgeTreatment.Next.unlockedFraction in 0.45f..0.65f)
        assertEquals(0f, BadgeTreatment.Locked.unlockedFraction, 0f)
    }
}
