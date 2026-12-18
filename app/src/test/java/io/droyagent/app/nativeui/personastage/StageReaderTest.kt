package io.droyagent.app.nativeui.personastage

import io.droyagent.app.nativeui.companion.data.NativeCompanionObservationJson
import io.droyagent.app.nativeui.companion.data.NativePersonaChangeItem
import io.droyagent.app.nativeui.companion.data.NativePersonaTimelinePage
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class StageReaderTest {
    private val t0 = Instant.parse("2026-12-16T10:00:00Z")
    private val tStart = t0.minusSeconds(60).toString()
    private val tEnd = t0.plusSeconds(840).toString()

    @Test
    fun affectHistoryDetailDoesNotRenderInternalReasonCode() {
        val event = change(NativePersonaChangeItem(
            id = "ev:1", kind = "emotion", at = t0.toString(),
            publicLabel = "Felt a little down", reasonCode = "appraisal",
        ))
        assertEquals("Felt a little down", event?.title)
        assertNull(event?.detail)
    }

    private fun baseJson(virtualActivity: JSONObject? = null): JSONObject = JSONObject().apply {
        put("version", 1)
        put("personaId", "kaka")
        put("incarnation", "space-1:p1:m0:on")
        put("enabled", true)
        put("affectMode", "appraisal")
        put("revision", 7)
        put("growthRevision", 1)
        put("valid", "valid")
        put("reasonCode", "ok")
        put("freshness", "live")
        put("computedAt", t0.toString())
        put("lastEventAt", tStart)
        put("clockUncertain", false)
        put("modelAvailable", true)
        put("modelActivity", JSONObject().apply {
            put("kind", "idle")
            put("state", "idle")
            put("observedAt", t0.toString())
            put("queuedCount", 0)
        })
        put("simulated", JSONObject().apply {
            put("mood", JSONObject().apply {
                put("key", "calm_positive")
                put("label", "Calm & Positive")
                put("valence", 0.35)
                put("arousal", 0.4)
            })
            put("emotions", JSONArray().apply {
                put(JSONObject().put("key", "sadness").put("strength", 0.42))
                put(JSONObject().put("key", "selfBlame").put("strength", 0.18))
            })
            put("relation", JSONArray().apply {
                put(JSONObject().put("key", "affection").put("value", 60.0).put("min", 0.0).put("max", 100.0).put("semanticKey", "warm"))
            })
            put("growth", JSONArray())
            put("recentChanges", JSONArray())
            put("changesHasMore", false)
        })
        if (virtualActivity != null) put("virtualActivity", virtualActivity)
        put("signature", JSONObject().apply {
            put("id", "evt_sig1")
            put("kind", "signature")
            put("body", "Quiet evening focus")
            put("createdAt", tStart)
            put("expiresAt", tEnd)
            put("emoji", "✨")
        })
        put("dynamic", JSONObject().apply {
            put("id", "evt_dyn1")
            put("kind", "dynamic")
            put("body", "Wrapped up notes")
            put("createdAt", tStart)
            put("expiresAt", tEnd)
            put("emoji", "💭")
        })
        put("publicFocus", JSONObject().apply {
            put("id", "evt_foc1")
            put("kind", "focus")
            put("focus", "work")
            put("body", "Organizing tasks")
            put("createdAt", tStart)
            put("expiresAt", tEnd)
            put("emoji", "📂")
        })
        put("timeline", JSONObject().apply {
            put("items", JSONArray().apply {
                put(JSONObject().apply {
                    put("id", "evt_tl1")
                    put("kind", "chat")
                    put("source", "interaction")
                    put("status", "visible")
                    put("label", "Completed a chat reply")
                    put("emoji", "💬")
                    put("at", tStart)
                })
            })
            put("nextCursor", "cursor-1")
            put("hasMore", true)
            put("cursorInvalid", false)
        })
    }

    @Test
    fun parsesV31ObservationAndRejectsMoodOnlyVirtualActivity() {
        val realVirtual = JSONObject().apply {
            put("id", "evt_act1")
            put("kind", "reading")
            put("label", "Reading quietly")
            put("emoji", "📖")
            put("source", "virtual")
            put("status", "active")
            put("startAt", tStart)
            put("endAt", tEnd)
            put("asOf", t0.toString())
        }
        val obs = NativeCompanionObservationJson.observation(baseJson(realVirtual))
        val view = StagePolicy.safe(fromObservation(obs), t0)

        assertNotNull(view.virtual)
        assertEquals("evt_act1", view.virtual!!.id)
        assertEquals("reading", view.virtual!!.kind)
        assertEquals("📖", view.virtual!!.emoji)
        assertEquals("Quiet evening focus", view.signature?.body)
        assertEquals("Wrapped up notes", view.dynamic?.body)
        assertEquals("Organizing tasks", view.focus?.body)
        assertEquals("📂", view.focusEmoji)
        assertEquals(listOf("😔", "😞"), view.emotions.map { it.emoji })
        assertTrue(view.timeline.supported)
        assertEquals("cursor-1", view.timeline.nextCursor)
        assertEquals(1, view.timeline.items.size)

        // Legacy mood-derived virtualActivity without source="virtual" and start/end bounds must never surface.
        val legacySimulatedVirtual = JSONObject().apply {
            put("kind", "simulated")
            put("label", "Mood derived")
            put("asOf", t0.toString())
        }
        val rejectedView = StagePolicy.safe(fromObservation(NativeCompanionObservationJson.observation(baseJson(legacySimulatedVirtual))), t0)
        assertNull(rejectedView.virtual)
    }

    @Test
    fun circleProjectionUsesPublicPostIdAndKeepsAffectAndPeerRelationsSeparate() {
        val json = baseJson()
        val simulated = json.getJSONObject("simulated")
        simulated.getJSONObject("mood").put("key", "reflective_mixed").put("baseKey", "low_quiet")
        simulated.put("primaryBadge", JSONObject().put("source", "emotion").put("key", "warmth")
            .put("tier", 3).put("label", "overflowing with tenderness"))
        val keys = listOf("warmth", "sadness", "anxiety", "joy")
        simulated.put("activeEmotions", JSONArray().apply {
            keys.forEachIndexed { index, key ->
                put(JSONObject().put("key", key).put("strength", 0.9 - index * 0.1)
                    .put("tier", 3 - index.coerceAtMost(2)).put("label", "label-$key"))
            }
        })
        simulated.put("peerRelations", JSONArray().put(JSONObject()
            .put("targetId", "peer").put("nickname", "Peer").put("avatar", "/droy/companions/peer/avatar")
            .put("axes", JSONObject().apply {
                listOf("affection", "intimacy", "trust").forEachIndexed { index, axis ->
                    put(axis, JSONObject().put("value", 40 + index).put("key", "opening").put("label", "Friendly"))
                }
            }).put("trend", JSONObject().put("label", "Breaking the ice"))))
        json.getJSONObject("dynamic").put("body", "").put("expiresAt", JSONObject.NULL).put("circlePostId", "real-post")
        val projected = fromObservation(NativeCompanionObservationJson.observation(json))
        val view = StagePolicy.safe(projected, t0)
        assertEquals("evt_dyn1", view.dynamic?.id)
        assertEquals("real-post", view.dynamic?.circlePostId)
        assertEquals("low_quiet", view.mood?.baseKey)
        assertEquals("reflective_mixed", view.mood?.key)
        assertEquals("overflowing with tenderness", view.primaryBadge?.label)
        assertEquals(3, view.primaryBadge?.tier)
        assertEquals(keys.take(3), view.emotions.map { it.key })
        assertEquals(keys, view.activeEmotions.map { it.key })
        assertEquals("label-joy", view.activeEmotions.last().label)
        assertEquals(60.0, view.relation.single().value!!, 0.0)
        val peer = view.peerRelations.single()
        assertEquals("peer", peer.person.id)
        assertEquals("Breaking the ice", peer.trendLabel)
        assertEquals(listOf("affection", "intimacy", "trust"), peer.axes.map { it.key })
        assertEquals("Friendly", peer.axes.first().label)
        val stale = StagePolicy.safe(projected.copy(freshness = "cached"), t0)
        assertNull(stale.primaryBadge)
        assertTrue(stale.activeEmotions.isEmpty())
        val unavailable = StagePolicy.safe(projected.copy(valid = "dirty"), t0)
        assertNull(unavailable.dynamic)
        assertTrue(unavailable.peerRelations.isEmpty())
        val notRecorded = StagePolicy.safe(projected.copy(valid = "not_recorded"), t0)
        assertEquals("peer", notRecorded.peerRelations.single().person.id)
        assertNull(notRecorded.primaryBadge)
    }

    @Test
    fun absentCircleFieldsUseLegacyMoodEmotionsAndNeverUseMaskedDynamicId() {
        val json = baseJson()
        val legacy = StagePolicy.safe(fromObservation(NativeCompanionObservationJson.observation(json)), t0)
        assertNull(legacy.primaryBadge)
        assertNull(legacy.dynamic?.circlePostId)
        assertEquals(legacy.mood?.key, legacy.mood?.baseKey)
        assertEquals(legacy.emotions, legacy.activeEmotions)
        assertTrue(legacy.peerRelations.isEmpty())
        json.getJSONObject("simulated").put("primaryBadge", JSONObject().put("source", "mood")
            .put("key", "calm_positive").put("tier", JSONObject.NULL).put("label", "At ease"))
        val mood = StagePolicy.safe(fromObservation(NativeCompanionObservationJson.observation(json)), t0)
        assertNull(mood.primaryBadge?.tier)
        assertEquals("At ease", mood.primaryBadge?.label)
    }

    @Test
    fun timelineResultEnforcesOwnerIncarnationRevisionResetAnd250Cap() {
        val view = fromObservation(NativeCompanionObservationJson.observation(baseJson()))
        val pageJson = JSONObject().apply {
            put("version", 1)
            put("personaId", "kaka")
            put("incarnation", "space-1:p1:m0:on")
            put("revision", 7)
            put("valid", "valid")
            put("reasonCode", "ok")
            put("kind", "public")
            put("items", JSONArray().apply {
                put(JSONObject().apply {
                    put("id", "evt_pub_focus")
                    put("kind", "focus")
                    put("source", "public")
                    put("status", "published")
                    put("label", "Updated public focus")
                    put("emoji", "📝")
                    put("at", t0.toString())
                    put("body", "Reviewing notes")
                    put("focus", "learning")
                })
            })
            put("nextCursor", "cursor-2")
            put("hasMore", true)
            put("cursorInvalid", false)
            put("reset", false)
        }

        val parsedPage = NativeCompanionObservationJson.timelinePage(pageJson)
        val result = toTimelineResult(view, parsedPage)
        assertFalse(result.reset)
        assertEquals("cursor-2", result.history.nextCursor)
        assertEquals(1, result.history.items.size)
        assertEquals("Reviewing notes", result.history.items.first().title)

        // Revision mismatch or live-expiry cursorInvalid triggers reset=true.
        val staleRev = parsedPage.copy(revision = 8)
        assertTrue(toTimelineResult(view, staleRev).reset)
        val liveExpired = parsedPage.copy(cursorInvalid = true, reset = true)
        assertTrue(toTimelineResult(view, liveExpired).reset)

        // Wrong owner or incarnation or invalid state must fail closed.
        assertThrows(IllegalArgumentException::class.java) {
            toTimelineResult(view, parsedPage.copy(personaId = "other"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            toTimelineResult(view, parsedPage.copy(incarnation = "other-inc"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            toTimelineResult(view, NativePersonaTimelinePage(1, "kaka", "space-1:p1:m0:on", 7, "dirty", "rebuilding", "all", emptyList(), null, false, false, false))
        }

        // StagePolicy.merge caps at 250 items and clears nextCursor so paging terminates cleanly.
        val oldItems = (1..245).map { idx ->
            StageEvent("evt_old_$idx", "chat", "interaction", "Reply $idx", t0.minusSeconds(300L - idx).toString())
        }
        val nextItems = (1..10).map { idx ->
            StageEvent("evt_new_$idx", "chat", "interaction", "New $idx", t0.plusSeconds(idx.toLong()).toString())
        }
        val capped = StagePolicy.merge(
            StageHistory(oldItems, "old-cur", true),
            StageHistory(nextItems, "should-clear-cursor", true),
            reset = false,
        )
        assertEquals(250, capped.items.size)
        assertNull(capped.nextCursor)
    }
}
