package io.droyagent.app.nativeui.companioncircle

import org.junit.Assert.*
import org.junit.Test

class CircleDraftTest {
    private fun post(id: String, t: Long, text: String, images: List<String> = emptyList(), own: Boolean = true) =
        CirclePost(id, if (own) "me" else "peer", text, images.map { CircleMedia(it, "image/png", 1, 1, 18, false) },
            "user", t, emptyList(), emptyList(), false, own)

    @Test fun emptyTextImagesAndDiscardAreDistinct() {
        val empty = CircleDraft()
        assertFalse(empty.dirty); assertFalse(empty.canPublish)
        assertTrue(empty.withText(" ").dirty); assertFalse(empty.withText(" ").canPublish)
        val withPicture = empty.withPhotos(listOf("local-a"))
        assertTrue(withPicture.canPublish); assertFalse(withPicture.without("local-a").dirty)
        assertTrue(empty.withText("hello").canPublish)
    }
    @Test fun draftUsesUnicodeCodepointsAndOrderedDeduplicatedSelection() {
        val long = "🌱".repeat(2001)
        val d = CircleDraft().withText(long).withPhotos(listOf("3","1","3","9") + (10..20).map { it.toString() })
        assertEquals(2000, circleCodePoints(d.text))
        assertEquals(listOf("3","1","9","10","11","12","13","14","15"), d.uris)
        assertEquals(8, d.without("9").uris.size)
    }
    @Test fun interruptedUploadIsEditableButInterruptedPostNeverAutoResends() {
        val d = CircleDraft().withText("  shared  ").withPhotos(listOf("a","b"))
        val preparing = d.preparing()
        assertFalse(preparing.canPublish); assertEquals(d, preparing.afterInterruption())
        val submitted = preparing.submitting(listOf("first","second"), CircleAnchor(1234,setOf("h")))
        val pending = submitted.afterInterruption()
        assertEquals(CircleDraft.Phase.UNCERTAIN, pending.phase)
        assertFalse(pending.canPublish); assertEquals(pending, pending.preparing())
        assertEquals(pending, pending.withText("different")); assertEquals(pending, pending.without("b"))
        assertFalse(pending.copy(phase = CircleDraft.Phase.NOT_FOUND).canPublish)
        assertTrue(pending.editing().canPublish)
    }
    @Test fun reconciliationUsesOwnershipServerHeadAndExactUploadedImageOrder() {
        val older = post("h", 1234, "same", listOf("a","b"))
        val pending = CircleDraft("  same  ").submitting(listOf("a","b"), CircleAnchor(older.createdAt, setOf("h", "x"))).afterInterruption()
        assertFalse(pending.matches(older)); assertFalse(pending.matches(older.copy(id="x"))); assertTrue(pending.matches(older.copy(id="g")))
        assertTrue(pending.matches(older.copy(id="j")))
        assertFalse(pending.matches(older.copy(id="j", ownedByMe=false)))
        assertFalse(pending.matches(post("j", 1235, "same", listOf("b","a"))))
        assertTrue(pending.matches(post("new", 1235, "same", listOf("a","b"))))
        assertFalse(pending.matches(post("new", 1235, "a different post", listOf("a","b"))))
    }
}
