package io.droyagent.app.nativeui.life

import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeHttpErrors
import io.droyagent.app.nativeui.settings.DataRepositoryException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LifeAchievementContractTest {
    private val slot = "2032-W09-small"
    private val cycleKey = "2032-W09"
    private fun gift() = JSONObject()
        .put("slotId", slot).put("cycleKey", cycleKey).put("tier", "weekly_small").put("level", JSONObject.NULL)
        .put("threshold", 3).put("progress", 3).put("remaining", 0)
        .put("eligible", true).put("status", "ready").put("claimed", false)
        .put("preparing", false).put("awaitingPartner", false).put("teaserQuote", "A quiet thought.")
    private fun withLeaks() = gift().put("wishTitle", "Fixture reveal")
        .put("wishIcon", "🌻").put("wishDescription", "Fixture description").put("revealMessage", "Fixture greeting")
        .put("wishId", "fixture-wish").put("fulfillment", "companion").put("claimedAt", "2032-03-01T00:00:00Z")
        .put("binding", JSONObject().put("secret", "Fixture internal state"))
    private fun revealed() = withLeaks().put("claimed", true).put("status", "claimed")
    private fun cycle(slots: JSONArray = JSONArray().put(gift())) = JSONObject().put("cycleKey", cycleKey).put("kind", "week")
        .put("startDay", "2032-02-23").put("endDay", "2032-02-29").put("daysRemaining", 0).put("closed", true)
        .put("completed", 3).put("slots", slots)
    private fun overview() = JSONObject().put("week", JSONObject.NULL).put("month", JSONObject.NULL)
        .put("affect", JSONObject.NULL).put("badgeCollection", JSONArray()).put("historyUnclaimed", 0)
    private fun wish() = JSONObject().put("id", "fixture-wish").put("title", "Fixture wish")
        .put("icon", "🌿").put("tier", "weekly_small").put("description", "Fixture")
        .put("disabled", false)

    @Test fun readyAndLockedProjectionsNeverRetainSecretFields() {
        val unclaimedStatuses = listOf("locked", "ready", "failed", "empty_pool")
        for (status in unclaimedStatuses) {
            val v = LifeAchievementContract.gift(withLeaks().put("status", status))
            assertEquals(status, v.status)
            assertNull(v.reveal)
            assertFalse(v.toString().contains("Fixture reveal") || v.toString().contains("Fixture internal state"))
        }
        assertNull(LifeAchievementContract.gift(withLeaks().put("status", "claimed")).reveal)
        assertNull(LifeAchievementContract.gift(revealed().put("claimed", "true")).reveal)
        assertEquals("locked", LifeAchievementContract.gift(gift().put("preparing", true)).status)
    }

    @Test fun onlyBooleanNewClaimOnARevealedGiftAllowsCelebration() {
        fun parsed(isNew: Any, giftBody: JSONObject = revealed()) =
            LifeAchievementContract.claim(JSONObject().put("newClaim", isNew).put("gift", giftBody))
        assertFalse(parsed(false).newClaim)
        assertFalse(parsed("true").newClaim)
        assertFalse(parsed(true, gift()).newClaim)
        assertTrue(parsed(true).newClaim)
        assertEquals("Fixture greeting", parsed(false).gift.reveal?.revealMessage)
        assertEquals("companion", parsed(false).gift.reveal?.fulfillment)
    }

    @Test fun collectionIsPermanentAndIndependentOfCurrentMonthAndAffectIsNullable() {
        val collection = JSONObject().put("level", 4).put("titleKey", "life_achievement_steady_effort")
            .put("unlocked", true).put("seasonsEarned", 2).put("firstUnlockedAt", "2031-10-01T01:02:03Z")
        val mood = JSONObject().put("key", "calm").put("label", "Calm").put("emoji", "😌")
        val v = LifeAchievementContract.overview(overview().put("badgeCollection", JSONArray().put(collection))
            .put("affect", JSONObject().put("valid", true).put("mood", mood).put("primaryBadge", JSONObject.NULL)))
        assertNull(v.month)
        assertEquals(2, v.badgeCollection.single().seasonsEarned)
        assertEquals("2031-10-01T01:02:03Z", v.badgeCollection.single().firstUnlockedAt)
        assertNull(v.affect?.primaryBadge)
        assertEquals("😌", v.affect?.mood?.emoji)
        assertNull(LifeAchievementContract.overview(overview()).affect)
        assertNotEquals(lifeAchievementTitleResource("unknown"), lifeAchievementTitleResource(v.badgeCollection.single().titleKey))
    }

    @Test fun allV11CallsUseFixedSameOriginPathsAndOnlyDeclaredRequestFields() = runBlocking {
        val requests = mutableListOf<Triple<String, String, Set<String>>>()
        val client = NativeLifeClient { path, method, body ->
            requests += Triple(path.removePrefix("/droy/native/life"), method, body?.keys()?.asSequence()?.toSet().orEmpty())
            assertTrue(path.startsWith("/droy/native/life/"))
            assertFalse(path.contains('?'))
            val result = when (path.substringAfter("/droy/native/life")) {
                "/achievements" -> overview()
                "/wish-pool" -> JSONObject().put("items", JSONArray().put(wish().put("binding", "private").put("cost", 7)))
                "/wish-pool/edit" -> wish().apply { if (body!!.optString("type") == "disable") put("disabled", true) }
                "/achievements/claim" -> JSONObject().put("newClaim", true).put("gift", revealed())
                "/achievements/review", "/achievements/retry" -> withLeaks()
                "/achievements/history" -> JSONObject().put("items", JSONArray()).put("total", 0).put("nextOffset", JSONObject.NULL)
                "/achievements/season" -> cycle()
                else -> error("Unexpected endpoint")
            }
            JSONObject().put("ok", true).put("result", result)
        }
        assertNull(client.achievements().month)
        assertFalse(client.wishPool().single().toString().contains("private"))
        client.editWish("add", title = "Fixture wish", icon = "🌿", tier = "weekly_small", description = "")
        assertTrue(client.editWish("disable", id = "fixture-wish", title = "ignored").disabled)
        assertTrue(client.claimGift(slot).newClaim)
        assertNull(client.reviewGift(slot).reveal)
        assertNull(client.retryGift(slot).reveal)
        assertNull(client.achievementHistory().nextOffset)
        assertTrue(client.achievementSeason(cycleKey).closed)
        assertEquals(listOf(
            Triple("/achievements", "GET", emptySet<String>()),
            Triple("/wish-pool", "GET", emptySet<String>()),
            Triple("/wish-pool/edit", "POST", setOf("type", "title", "icon", "tier", "description")),
            Triple("/wish-pool/edit", "POST", setOf("type", "id")),
            Triple("/achievements/claim", "POST", setOf("slotId")),
            Triple("/achievements/review", "POST", setOf("slotId")),
            Triple("/achievements/retry", "POST", setOf("slotId")),
            Triple("/achievements/history", "POST", setOf("limit", "offset")),
            Triple("/achievements/season", "POST", setOf("cycleKey"))
        ), requests)
    }

    @Test fun errorsUseLocalResourceIdsAndNeverUseRemoteMessage() = runBlocking {
        val client = NativeLifeClient { _, _, _ -> JSONObject("""{"ok":false,"error":{"code":"LIFE_ACHIEVEMENT_NOT_READY","message":"RENDER ME"}}""") }
        try {
            client.claimGift(slot)
            fail("Expected failure")
        } catch (e: NativeApiException) {
            assertEquals("LIFE_ACHIEVEMENT_NOT_READY", e.code)
            assertEquals(R.string.life_error_not_ready, lifeErrorResource(e))
            assertFalse(e.toString().contains("RENDER ME"))
        }
        assertEquals(R.string.life_error_runtime, lifeErrorCodeResource(NativeHttpErrors.code(401, "Unauthorized")))
        assertEquals(R.string.life_error_runtime, lifeErrorCodeResource(NativeHttpErrors.code(503, "not JSON")))
        assertEquals(R.string.life_error_generic, lifeErrorResource(NativeApiException("UNEXPECTED_CODE")))
        assertEquals(R.string.life_error_repository, lifeErrorResource(DataRepositoryException("DATA_RECONNECT")))
        assertEquals(R.string.life_error_pending, lifeErrorResource(LifeSyncException("LIFE_SYNC_PENDING")))
    }
}
