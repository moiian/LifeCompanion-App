package io.droyagent.app

import java.io.File
import java.nio.file.Files
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CompanionReminderStoreTest {
    private fun reminder(
        id: String = "rem-1",
        companionId: String = "kaka",
        sourceId: String = "msg-1",
        dueAtUtc: Long = 1_765_800_030_000L,
        text: String = "到点了：喝水",
    ): JSONObject = JSONObject()
        .put("reminderId", id)
        .put("companionId", companionId)
        .put("companionName", "卡卡")
        .put("sourceMessageId", sourceId)
        .put("messageId", "msg-out-$id")
        .put("requestedAtUtc", dueAtUtc - 30_000L)
        .put("dueAtUtc", dueAtUtc)
        .put("topic", "喝水")
        .put("text", text)

    @Test
    fun upsertPersistClaimAndReconcileLifecycle() {
        val dir = Files.createTempDirectory("droy-rem-store").toFile()
        try {
            val file = File(dir, "companion-reminders.json")
            val store = CompanionReminderStore(file)
            val saved = store.upsert(reminder())
            assertEquals("armed", saved.getString("state"))
            assertEquals(1, saved.getInt("generation"))
            assertEquals(1, store.armedCount())

            // Reopen from disk to prove durability.
            val reopened = CompanionReminderStore(file)
            val next = reopened.nextArmed()
            assertNotNull(next)
            assertEquals("rem-1", next!!.getString("reminderId"))

            // Claim within 5-minute grace window commits as due_committed.
            val claimed = reopened.claimDue(1_765_800_032_000L, CompanionReminderStore.DEFAULT_LATE_GRACE_MS)
            assertEquals(1, claimed.size)
            assertEquals("due_committed", claimed[0].getString("state"))
            assertEquals(0, reopened.armedCount())

            // Reclaiming returns empty (single fire).
            assertTrue(reopened.claimDue(1_765_800_033_000L, CompanionReminderStore.DEFAULT_LATE_GRACE_MS).isEmpty())

            // Reconcile marks chat_reconciled and clears unreconciled list.
            assertEquals(1, reopened.listDueUnreconciled().size)
            assertTrue(reopened.markChatReconciled("rem-1", 1_765_800_034_000L))
            assertTrue(reopened.listDueUnreconciled().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun expiredBeyondGraceMarksExpiredAndCancelFencesSource() {
        val dir = Files.createTempDirectory("droy-rem-store-exp").toFile()
        try {
            val file = File(dir, "companion-reminders.json")
            val store = CompanionReminderStore(file)
            store.upsert(reminder(id = "rem-late", dueAtUtc = 1_765_800_000_000L))
            store.upsert(reminder(id = "rem-cancel", sourceId = "msg-del", dueAtUtc = 1_765_800_900_000L))

            // Cancel by sourceMessageId bumps generation and blocks delivery.
            val cancelled = store.cancel("", "kaka", "msg-del", "blocked")
            assertEquals(1, cancelled)

            // Claim 10 minutes after dueAtUtc marks expired (>5 min grace).
            val claimed = store.claimDue(1_765_800_600_000L, CompanionReminderStore.DEFAULT_LATE_GRACE_MS)
            assertEquals(1, claimed.size)
            assertEquals("rem-late", claimed[0].getString("reminderId"))
            assertEquals("expired", claimed[0].getString("state"))
            assertNull(store.nextArmed())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun personalizedPairIsDurableAndCannotBeOverwrittenOrFiredEarly() {
        val dir = Files.createTempDirectory("droy-persona-store").toFile()
        try {
            val file = File(dir, "companion-reminders.json")
            val due = 1_765_800_030_000L
            val input = reminder(dueAtUtc = due)
                .put("appointmentKind", "contact")
                .put("confirmationMessageId", "confirm-1")
                .put("contentState", "pending")
            val store = CompanionReminderStore(file)
            store.upsert(input)
            val pair = JSONObject().put("reminderId", "rem-1").put("companionId", "kaka")
                .put("generation", 1).put("confirmation", "到时候我来找你")
                .put("due", "我来啦").put("kind", "persona")
            assertEquals("pending", store.personalize(pair, due).getString("contentState"))
            assertEquals("persona", store.personalize(pair, due - 2000).getString("contentState"))
            assertEquals("我来啦", store.upsert(input).getString("text"))
            val reopened = CompanionReminderStore(file)
            assertEquals("到时候我来找你", reopened.nextArmed()!!.getString("confirmationText"))
            assertTrue(reopened.claimDue(due - 1, CompanionReminderStore.DEFAULT_LATE_GRACE_MS).isEmpty())
            val claimed = reopened.claimDue(due, CompanionReminderStore.DEFAULT_LATE_GRACE_MS)
            assertEquals("我来啦", claimed.single().getString("text"))
            assertTrue(reopened.claimDue(due + 1, CompanionReminderStore.DEFAULT_LATE_GRACE_MS).isEmpty())
            val replacement = reminder(id = "rem-2", sourceId = "msg-2", dueAtUtc = due + 30000)
                .put("replacesReminderId", "rem-1").put("replacesGeneration", 1)
            reopened.upsert(replacement)
            assertEquals("rem-1", reopened.listDueUnreconciled().single().getString("reminderId"))
            assertEquals(0, reopened.cancel("rem-2", "kaka", "", "cancelled", 2))
            assertEquals(1, reopened.cancel("rem-2", "kaka", "", "cancelled", 1))
        } finally {
            dir.deleteRecursively()
        }
    }
}
