package io.droyagent.app.nativeui.companioncircle

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CircleSyncPolicyTest {
    private val restore = CircleSyncCheck(123L, false, true, CircleSyncDirection.RESTORE, listOf(2, 3, 4, 5, 6), "a".repeat(64))
    private val upload = CircleSyncCheck(123L, true, false, CircleSyncDirection.UPLOAD, null, null)

    @Test fun restoreIsPinnedToTheExactChoiceAndRepository() {
        assertTrue(restore.allows(restore.copy(), 123L))
        assertFalse(restore.allows(restore.copy(restoreChoice = "b".repeat(64)), 123L))
        assertFalse(restore.allows(restore.copy(repositoryId = 456L), 456L))
        assertFalse(restore.allows(restore, 456L))
        assertFalse(restore.copy(restoreChoice = "stale").confirmable)
        assertFalse(restore.copy(restoreChoice = null).confirmable)
        assertFalse(restore.copy(localExists = true).confirmable)
    }

    @Test fun aChangedUploadDirectionOrRemoteCountsRequiresReinspection() {
        assertTrue(upload.allows(upload.copy(), 123L))
        assertFalse(upload.allows(upload.copy(remoteExists = true), 123L))
        assertFalse(upload.allows(restore, 123L))
        assertFalse(restore.allows(restore.copy(remoteCounts = null), 123L))
    }

    @Test fun nonActionableStatesCannotBeConfirmed() {
        listOf(CircleSyncDirection.UNCHANGED, CircleSyncDirection.CONFLICT, CircleSyncDirection.MISSING).forEach {
            val status = upload.copy(direction = it)
            assertFalse(status.confirmable)
            assertFalse(status.allows(status, 123L))
        }
    }
}
