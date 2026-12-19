package io.droyagent.app.nativeui.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.json.JSONObject
import org.junit.Test

class LifeUiPolicyTest {
    @Test fun onlyFourTopLevelPagesOwnTheBottomBar() {
        assertEquals(listOf("today","achievements","shop","records"),LifeUiPolicy.rootPages)
        for(sub in listOf("wishes","edit-wish","badges","seasons","season-detail","sync","review","restore-review",
            "settings","plan","requirements","edit-task","edit-reward","icons","archived","stats"))
            assertFalse(sub in LifeUiPolicy.rootPages)
    }
    @Test fun adaptiveGrid() {
        assertEquals(3,LifeUiPolicy.gridColumns(380f,1f))
        assertEquals(2,LifeUiPolicy.gridColumns(320f,1f))
        assertEquals(1,LifeUiPolicy.gridColumns(260f,1f))
        assertEquals(2,LifeUiPolicy.gridColumns(380f,1.4f))
        assertEquals(1,LifeUiPolicy.gridColumns(380f,1.8f))
        assertEquals(3,LifeUiPolicy.gridColumns(600f,1f))
    }

    @Test fun weeklyRowsUseOnlyRealWeeklyTargetsAndPlanLocalDays() {
        assertTrue(LifeUiPolicy.isWeeklyCard("weekly_count"))
        for(period in listOf("daily","weekly","once","monthly")) assertFalse(LifeUiPolicy.isWeeklyCard(period))
        assertEquals(1,LifeUiPolicy.weekDaysRemaining(JSONObject().put("week_days_remaining",1).put("daysRemaining",0)))
        assertEquals(7,LifeUiPolicy.weekDaysRemaining(JSONObject().put("week_days_remaining",7)))
        assertEquals(null,LifeUiPolicy.weekDaysRemaining(JSONObject().put("daysRemaining",6)))
        assertEquals(null,LifeUiPolicy.weekDaysRemaining(JSONObject().put("week_days_remaining",0)))
        assertEquals(0.5f,LifeUiPolicy.progress(1,2),0.001f)
        assertEquals(1f,LifeUiPolicy.progress(4,3),0.001f)
        assertEquals(0f,LifeUiPolicy.progress(5,0),0.001f)
    }

    @Test fun restoreTrailKeepsRepositoryDetourButNotTransientPayloadPages() {
        val trail=listOf("achievements","settings","sync")
        assertEquals(trail,LifeUiPolicy.restorableTrail(trail))
        assertEquals(listOf("achievements","settings"),LifeUiPolicy.restorableTrail(trail).dropLast(1))
        assertEquals(trail,LifeUiPolicy.restorableTrail(trail+"review"))
        assertEquals(listOf("shop"),LifeUiPolicy.restorableTrail(listOf("shop","edit-reward","icons")))
        assertEquals(listOf("today"),LifeUiPolicy.restorableTrail(emptyList()))
    }

    @Test fun weekdayPreviewUsesLocalizedIsoWeekOrder() {
        val days=listOf(7,3,1,7,0)
        assertEquals("一、三、日",LifeUiPolicy.weekdayLabels(days,true))
        assertEquals("Mon, Wed, Sun",LifeUiPolicy.weekdayLabels(days,false))
    }

    @Test fun crossDayUndoStaysInPlanLocalIsoWeek() {
        assertTrue(LifeUiPolicy.canUndoOnDay("2026-12-31","2027-01-01","weekly_count"))
        assertTrue(LifeUiPolicy.canUndoOnDay("2027-01-04","2027-01-04","daily"))
        assertFalse(LifeUiPolicy.canUndoOnDay("2027-01-03","2027-01-04","weekly_count"))
        assertFalse(LifeUiPolicy.canUndoOnDay("2027-01-05","2027-01-04","weekly_count"))
        assertFalse(LifeUiPolicy.canUndoOnDay("2027-01-04","2027-01-05","weekly"))
        assertFalse(LifeUiPolicy.canUndoOnDay("","2027-01-05","weekly_count"))
    }

    @Test fun editorOmitsLegacyZeroButKeepsExplicitXpAcrossCoinEdits() {
        assertEquals(0,LifeUiPolicy.defaultXp(0))
        assertEquals(70,LifeUiPolicy.defaultXp(7))
        val legacy=JSONObject().put("points",0)
        LifeUiPolicy.writeXp(legacy,null)
        assertFalse(legacy.has("xp"))
        val independent=JSONObject().put("points",0)
        LifeUiPolicy.writeXp(independent,"45")
        assertEquals(45,independent.getInt("xp"))
        assertTrue(LifeUiPolicy.validXpEdit("100000"))
        for(invalid in listOf("0","-5","100001","inf")) assertFalse(LifeUiPolicy.validXpEdit(invalid))
        val cleared=LifeUiPolicy.xpInput("")
        assertEquals(null,cleared)
        assertTrue(LifeUiPolicy.validXpEdit(cleared))
        LifeUiPolicy.writeXp(independent,cleared)
        assertFalse(independent.has("xp"))
        assertEquals("0",LifeUiPolicy.previewXp(cleared,"0"))
        assertEquals("80",LifeUiPolicy.previewXp(cleared,"8"))
        assertEquals("45",LifeUiPolicy.previewXp(LifeUiPolicy.xpInput("45"),"8"))
        assertFalse(LifeUiPolicy.validXpEdit("0"))
    }

    @Test fun editorDoesNotPersistStaleWrongPeriodFields() {
        assertEquals(listOf("daily","weekly","weekly_count","once"),LifeUiPolicy.periods)
        val draft=JSONObject()
        LifeUiPolicy.writePeriod(draft,"weekly",setOf(4,1),"2026-12-30")
        assertEquals("weekly",draft.getString("repeat"))
        assertEquals(1,draft.getJSONArray("weekdays").getInt(0))
        assertFalse(draft.has("date"))
        LifeUiPolicy.writePeriod(draft,"once",setOf(4,1),"2026-12-30")
        assertEquals("2026-12-30",draft.getString("date"))
        assertFalse(draft.has("weekdays"))
        for(period in listOf("weekly_count","daily")) {
            LifeUiPolicy.writePeriod(draft,period,setOf(4,1),"2026-12-30")
            assertEquals(period,draft.getString("repeat"))
            assertFalse(draft.has("date"))
            assertFalse(draft.has("weekdays"))
        }
    }

    @Test fun recordsGroupByPlanDayAcrossPagesAndRetainServerTieOrder() {
        assertEquals(listOf("all","check_in","redeem","achievement"),LifeUiPolicy.recordKinds)
        fun row(day:String,id:String,kind:String)=JSONObject().put("day",day).put("id",id).put("kind",kind)
        val groups=LifeUiPolicy.recordGroups(listOf(row("2026-12-29","old","complete"),
            row("2026-12-31","reversal","undo"),row("2026-12-31","gift","achievement_gift")))
        assertEquals(listOf("2026-12-31","2026-12-29"),groups.keys.toList())
        assertEquals(listOf("reversal","gift"),groups.getValue("2026-12-31").map { it.getString("id") })
    }

    @Test fun onlyNewRedemptionsCelebrate() {
        assertTrue(LifeUiPolicy.celebrate(true,"redeem"))
        assertFalse(LifeUiPolicy.celebrate(false,"redeem"))
        assertFalse(LifeUiPolicy.celebrate(true,"refund"))
        assertFalse(LifeUiPolicy.celebrate(true,"complete"))
    }

    @Test fun soundFollowsAppPreference() {
        assertEquals(null,LifeUiPolicy.soundBlock(true))
        assertEquals("app_disabled",LifeUiPolicy.soundBlock(false))
    }

    @Test fun onlyReadyIdlePreviewCanConfirm() {
        for(ready in listOf(false,true)) for(busy in listOf(false,true))
            assertEquals(ready&&!busy,LifeUiPolicy.canConfirmSync(ready,busy))
    }
}
