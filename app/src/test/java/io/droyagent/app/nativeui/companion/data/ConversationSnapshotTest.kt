package io.droyagent.app.nativeui.companion.data

import org.junit.Assert.*
import org.junit.Test

class ConversationSnapshotTest {
    @Test fun projectionOmitsHiddenRowsAndPrivateFields() {
        val row = NativeCompanion("a", "Test", "/avatar?secret", personality = "secret",
            lastMessage = NativeCompanionMessage("secret", "assistant", "text", "a\nb", "time", "sent"))
        val json = ConversationSnapshot.encode(listOf(row, row.copy(hidden = true, name = "secret")))
        assertFalse(json.contains("secret"))
        val preview = ConversationSnapshot.decode(json).single()
        assertEquals("a b", preview.lastMessage?.text)
        assertEquals("time", preview.lastActivityAt)
        assertTrue(ConversationSnapshot.decode("invalid").isEmpty())
        assertTrue(ConversationSnapshot.decode("[]").isEmpty())
    }
}
