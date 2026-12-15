package io.droyagent.app.nativeui.settings

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContextTraceSanitizerTest {
    @Test fun retainsOnlyKnownEnumsNumbersBooleansAndAnonymousAliases() {
        val alias = "a7654321-1234-4abc-8abc-123456789abc"
        val raw = JSONObject().put("event", "delivery").put("session", alias)
            .put("route", "private-route").put("time", 1_234L).put("committed", 3)
            .put("uncovered", 1).put("recovery", true).put("action", "reply")
            .put("error", "private message").put("provider", "private-provider")
            .put("text", "private chat").put("token", "github_pat_example")
            .put("estimatedInput", "123").put("pending", -1)
            .put("kind", "private-kind").toString() + "\n"
        val result = ContextTraceSanitizer.sanitize(raw.toByteArray()).toString(Charsets.UTF_8)
        val row = JSONObject(result.trim())
        assertEquals("delivery", row.getString("event"))
        assertEquals(alias, row.getString("session"))
        assertEquals(3, row.getInt("committed"))
        assertEquals(1, row.getInt("uncovered"))
        assertTrue(row.getBoolean("recovery"))
        assertEquals("reply", row.getString("action"))
        assertEquals("unknown", row.getString("error"))
        assertFalse(result.contains("private"))
        assertFalse(result.contains("github_pat"))
        assertFalse(row.has("estimatedInput"))
        assertFalse(row.has("pending"))
        assertFalse(row.has("route"))
    }

    @Test fun unknownMalformedAndIncompleteRowsAreNotExported() {
        val raw = "{\"event\":\"unknown-private\",\"text\":\"secret\"}\n" +
            "malformed\n{\"event\":\"receive\",\"time\":12}\n" +
            "{\"event\":\"request-end\",\"text\":\"unfinished"
        val result = ContextTraceSanitizer.sanitize(raw.toByteArray()).toString(Charsets.UTF_8)
        assertEquals(1, result.lineSequence().count { it.isNotBlank() })
        assertEquals("receive", JSONObject(result.trim()).getString("event"))
        assertFalse(result.contains("secret"))
        assertFalse(result.contains("unfinished"))
    }

    @Test fun emptyOversizedAndNoCompleteRecordsAreRejected() {
        for (data in listOf(ByteArray(0), ByteArray(ContextTraceSanitizer.MAX_BYTES + 1),
            "{\"event\":\"receive\"}".toByteArray(), "{\"event\":\"unknown\"}\n".toByteArray())) {
            assertThrows(IllegalArgumentException::class.java) { ContextTraceSanitizer.sanitize(data) }
        }
    }
}
