package io.droyagent.app.nativeui.memory

import org.junit.Assert.*
import org.junit.Test

class RetainedArchiveTest {
    @Test fun confirmationBindsOnlyLocalSelection() {
        val request = RetainedArchive("a", "Test", "revision").confirmedRequest()
        assertEquals("purge-retained", request.getString("operation"))
        assertTrue(request.getBoolean("confirmed"))
        assertEquals("a", request.getString("id"))
        assertEquals("revision", request.getString("choice"))
        assertEquals(4, request.length())
    }
}
