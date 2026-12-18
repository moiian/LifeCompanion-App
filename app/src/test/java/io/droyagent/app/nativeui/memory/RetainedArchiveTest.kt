package io.droyagent.app.nativeui.memory

import org.junit.Assert.*
import org.junit.Test

class RetainedArchiveTest {
    @Test fun confirmationBindsOnlyLocalSelection() {
        val operationId = "memory-management-00000000-0000-4000-8000-000000000001"
        val request = RetainedArchive("a", "Test", "revision").confirmedRequest(operationId)
        assertEquals("purge-retained", request.getString("operation"))
        assertTrue(request.getBoolean("confirmed"))
        assertEquals("a", request.getString("id"))
        assertEquals("revision", request.getString("choice"))
        assertEquals(operationId, request.getString("operationId"))
        assertEquals(5, request.length())
    }
}
