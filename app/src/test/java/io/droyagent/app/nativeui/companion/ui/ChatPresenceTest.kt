package io.droyagent.app.nativeui.companion.ui

import io.droyagent.app.nativeui.companion.data.NativeCompanionExecution
import io.droyagent.app.nativeui.companion.data.NativeCompanionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ChatPresenceTest {
    @Test fun idleSlotsAndPreviews() {
        val (first, left) = idlePresence("alice", 0)
        assertEquals(first, idlePresence("alice", left - 1).first)
        assertEquals(!first to 10800000L, idlePresence("alice", left))
        assertEquals(first, idlePresence("alice", left + 10800000L).first)
        assertEquals("早安 hello", singleLinePreview(" 早安\r\n \n\thello\u2028"))
    }

    @Test fun explicitStatesOverrideBusyExecution() {
        val active = NativeCompanionStatus(chatExecution = NativeCompanionExecution(false, false))
        assertEquals(ChatPresence.Online, chatPresence(active, false, false))
        assertEquals(ChatPresence.Friendly, chatPresence(active.copy(phase = "working"), false, true))
        for (friendly in listOf(false, true)) {
            val idle = if (friendly) ChatPresence.Friendly else ChatPresence.Online
            assertEquals(idle, chatPresence(active.copy(phase = "thinking"), false, friendly))
            assertEquals(ChatPresence.Typing, chatPresence(active.copy(phase = "typing"), false, friendly))
            assertEquals(idle, chatPresence(active.copy(phase = "idle"), false, friendly))
        }
        assertEquals(ChatPresence.Busy, chatPresence(active.copy(phase = "waiting"), false, false))
        assertEquals(ChatPresence.Away, chatPresence(active.copy(error = "failure"), false, true))
        assertFalse(active.canRetryChat)
        assertEquals(ChatPresence.Dnd, chatPresence(active.copy(phase = "stop_pending"), false, false))
        assertEquals(ChatPresence.Dnd, chatPresence(active, true, false))
        assertEquals(ChatPresence.Friendly, chatPresence(NativeCompanionStatus(), false, true))
        assertEquals(ChatPresence.Online, chatPresence(NativeCompanionStatus(), false, false))
    }
}
