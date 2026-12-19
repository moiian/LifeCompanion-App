package io.droyagent.app.nativeui.life.ui

import org.junit.Assert.*
import org.junit.Test

class AchievementPolicyTest {
    @Test fun permanentCollectionKeepsPastBadgesAndOneDistinctNextGoal() {
        val art=io.droyagent.app.nativeui.life.BadgeTreatment.Earned
        assertEquals(art,AchievementPolicy.collectionTreatment(true,8,4))
        assertEquals(io.droyagent.app.nativeui.life.BadgeTreatment.Next,AchievementPolicy.collectionTreatment(false,4,4))
        assertEquals(io.droyagent.app.nativeui.life.BadgeTreatment.Locked,AchievementPolicy.collectionTreatment(false,5,4))
        assertEquals(io.droyagent.app.nativeui.life.BadgeTreatment.Locked,AchievementPolicy.collectionTreatment(false,4,null))
    }
    @Test fun milestoneHasFourLooks() {
        assertEquals(AchievementLook.Claimed, AchievementPolicy.look("claimed", true))
        assertEquals(AchievementLook.Ready, AchievementPolicy.look("ready", false))
        assertEquals(AchievementLook.Next, AchievementPolicy.look("locked", true))
        assertEquals(AchievementLook.Locked, AchievementPolicy.look("locked", false))
        assertEquals(AchievementLook.Next, AchievementPolicy.look("failed", true))
        assertEquals(AchievementLook.Next, AchievementPolicy.look("empty_pool", true))
    }

    @Test fun currentBranchTracksFractionalProgressAndRollsBack() {
        assertEquals(.75f, AchievementPolicy.branchFill(4, 6, 5, 50), .0001f)
        assertEquals(.625f, AchievementPolicy.branchFill(4, 6, 5, 25), .0001f)
        assertEquals(.225f, AchievementPolicy.branchFill(4, 6, 4, 45), .0001f)
        assertEquals(1f, AchievementPolicy.branchFill(4, 6, 6, 0), .0001f)
        assertEquals(0f, AchievementPolicy.branchFill(4, 6, 3, 90), .0001f)
        assertEquals(0f, AchievementPolicy.branchFill(6, 6, 6, 100), .0001f)
    }

    @Test fun onlyAuthoritativeFirstClaimGetsOneCelebration() {
        assertTrue(AchievementPolicy.canCelebrate(newClaim = true, revealed = true))
        assertFalse(AchievementPolicy.canCelebrate(newClaim = false, revealed = true))
        assertFalse(AchievementPolicy.canCelebrate(newClaim = true, revealed = false))
        assertFalse(AchievementPolicy.canCelebrate(newClaim = false, revealed = false))
    }

    @Test fun moodFallsBackWithoutInventingHappiness() {
        assertEquals("😔", AchievementPolicy.emotion("😔", "🌙"))
        assertEquals("🌙", AchievementPolicy.emotion(" ", "🌙"))
        assertNull(AchievementPolicy.emotion(null, null))
        assertNull(AchievementPolicy.emotion("", " "))
    }
}
