package io.droyagent.app.nativeui.companion.ui

import io.droyagent.app.nativeui.companion.data.NativeCompanionExecution
import io.droyagent.app.nativeui.companion.data.NativeCompanionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ChatPresenceTest {
    @Test fun explicitStatesOverrideBusyExecution() {
        val active = NativeCompanionStatus(chatExecution = NativeCompanionExecution(false, false))
        assertEquals(ChatPresence.Typing, chatPresence(active, false, false))
        assertEquals(ChatPresence.Busy, chatPresence(active.copy(phase = "waiting"), false, false))
        assertEquals(ChatPresence.Away, chatPresence(active.copy(error = "failure"), false, true))
        assertFalse(active.canRetryChat)
        assertEquals(ChatPresence.Dnd, chatPresence(active.copy(phase = "stop_pending"), false, false))
        assertEquals(ChatPresence.Dnd, chatPresence(active, true, false))
        assertEquals(ChatPresence.Friendly, chatPresence(NativeCompanionStatus(), false, true))
        assertEquals(ChatPresence.Online, chatPresence(NativeCompanionStatus(), false, false))
    }
}
