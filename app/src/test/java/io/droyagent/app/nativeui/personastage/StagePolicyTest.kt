package io.droyagent.app.nativeui.personastage

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class StagePolicyTest {
    private val now=Instant.parse("2026-12-16T12:00:00Z")
    private val earlier=now.minusSeconds(10).toString()
    private val later=now.plusSeconds(10).toString()
    private val expression=StageExpression("x","synthetic public statement",earlier,later)
    private val event=StageEvent("e","life","virtual","synthetic",earlier)
    private val base=StageView("p","inc",2,"valid","live",earlier,
        mood=StageMood("neutral","synthetic",0.0,0.25),
        emotions=listOf(StageEmotion("joy",.2,"😊"),StageEmotion("warmth",.8,"🥰"),StageEmotion("sadness",.4,"😢"),StageEmotion("anxiety",.1,"😟")),
        focus=expression,signature=expression,dynamic=expression,
        virtual=StageActivity("v","book","synthetic","📖",earlier,later,"active","virtual"),
        digital=StageActivity("d","replyer","","💬",earlier,null,"running","digital"),
        digitalObservedAt=earlier,timeline=StageHistory(listOf(event),null,true))
    @Test fun compactDaylineOnlyGroupsNearbyFeedback() {
        fun entry(n:Long,k:String)=event.copy(id=n.toString(),at=now.plusSeconds(n).toString(),kind=k)
        val original=listOf(entry(0,"checkin"),entry(10,"reward"),entry(602,"checkin"),entry(603,"dynamic"),entry(604,"reward"))
        val groups=StagePolicy.dayline(original.reversed())
        assertEquals(listOf(2,1,1,1),groups.map{it.size})
        assertEquals(original,groups.flatten())
    }
    @Test fun navigationPausesObservationWithoutEvictingOwnerSnapshot() {
        val cache=StageCache()
        assertTrue(cache.put(cache.begin("p"),base))
        for (resumed in listOf(false,true,false)) {
            val access=StagePolicy.access(true,true,false,resumed)
            assertEquals(if(resumed)StageAccess.Observing else StageAccess.DisplayOnly,access)
            assertEquals(base,cache.peek("p"))
        }
        var invalidations=0
        val unsubscribe=cache.onInvalidation("p"){invalidations++}
        cache.invalidate("other")
        assertEquals(0,invalidations)
        cache.invalidate("p")
        assertNull(cache.peek("p"))
        assertEquals(1,invalidations)
        cache.invalidate()
        assertEquals(2,invalidations)
        unsubscribe();cache.invalidate()
        assertEquals(2,invalidations)
        for (resumed in listOf(false,true)) {
            assertEquals(StageAccess.Unavailable,StagePolicy.access(true,false,false,resumed))
            assertEquals(StageAccess.Unavailable,StagePolicy.access(false,true,false,resumed))
            assertEquals(StageAccess.Unavailable,StagePolicy.access(true,true,true,resumed))
        }
    }
    @Test fun cacheFences() {
        var live=true
        val cache=StageCache { live }
        val stale=cache.begin("p")
        assertTrue(cache.put(cache.begin("p"),base))
        assertFalse(cache.put(stale,base.copy(incarnation="older")))
        assertFalse(cache.put(cache.begin("p"),base.copy(revision=1)))
        assertFalse(cache.put(cache.begin("p"),base.copy(personaId="other")))
        assertEquals(base,cache.peek("p"))
        val pending=cache.begin("p")
        cache.invalidate("p")
        assertFalse(cache.put(pending,base))
        assertNull(cache.peek("p"))
        cache.put(cache.begin("p"),base)
        live=false
        assertNull(cache.peek("p"))
        live=true
        assertNull(cache.peek("p"))
        cache.put(cache.begin("p"),base.copy(freshness="stale"))
        assertNull(cache.peek("p"))
    }
    @Test fun mixedEmotionsBoundedAndSorted(){
        assertEquals(listOf("warmth","sadness","joy"),StagePolicy.safe(base,now).emotions.map{it.key})
        assertNull(StagePolicy.safe(base.copy(emotions=listOf(StageEmotion("joy",Double.NaN,"😊"))),now).emotions.firstOrNull())
    }
    @Test fun staleAndExpired(){
        val stale=StagePolicy.safe(base.copy(freshness="stale"),now)
        assertNotNull(stale.mood);assertTrue(stale.emotions.isEmpty());assertNull(stale.focus);assertNull(stale.virtual);assertNull(stale.digital)
        val expired=StagePolicy.safe(base,now.plusSeconds(10))
        assertNull(expired.focus);assertNull(expired.signature);assertNull(expired.dynamic);assertNull(expired.virtual)
        assertNull(StagePolicy.safe(base.copy(digitalObservedAt=now.minusSeconds(61).toString()),now).digital)
    }
    @Test fun fencesAndEmpty(){
        for(v in listOf(base.copy(valid="restoring"),base.copy(valid="dirty"),base.copy(valid="unavailable"),base.copy(clockUncertain=true),base.copy(incarnation=""))){
            val safe=StagePolicy.safe(v,now);assertNull(safe.mood);assertNull(safe.focus);assertNull(safe.signature);assertNull(safe.dynamic);assertNull(safe.digital);assertTrue(safe.timeline.items.isEmpty())
        }
        for(valid in listOf("not_recorded","disabled")){
            val safe=StagePolicy.safe(base.copy(valid=valid),now);assertNull(safe.mood);assertTrue(safe.emotions.isEmpty());assertNull(safe.virtual);assertNotNull(safe.digital)
        }
    }
    @Test fun identityOrderingAndNumbers(){
        assertTrue(StagePolicy.accepts(StageRequest("p",1),StageRequest("p",1),base))
        assertFalse(StagePolicy.accepts(StageRequest("p",1),StageRequest("p",2),base))
        assertFalse(StagePolicy.accepts(StageRequest("p",1),StageRequest("p",1),base.copy(personaId="q")))
        assertEquals(listOf("a","e"),StagePolicy.ordered(listOf(event,event.copy(id="a",at=now.minusSeconds(30).toString()),event,event.copy(id="bad",at="invalid"))).map{it.id})
        assertEquals(0.5f,StagePolicy.fraction(0.0,-1.0,1.0)!!,0.0001f)
        assertNull(StagePolicy.fraction(null,0.0,100.0));assertNull(StagePolicy.fraction(101.0,0.0,100.0))
        assertEquals(listOf("e"),StagePolicy.merge(StageHistory(listOf(event,event.copy(id="old"))),StageHistory(listOf(event)),true).items.map{it.id})
    }
}
