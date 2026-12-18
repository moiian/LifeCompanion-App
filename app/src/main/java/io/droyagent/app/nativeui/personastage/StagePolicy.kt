package io.droyagent.app.nativeui.personastage

import java.time.Instant

internal enum class StagePage { HOME, MOOD, FOCUS, LIFE, ACTUAL, SIGNATURE, DYNAMIC, RELATION, GROWTH, CHANGES, HISTORY }
internal data class StagePerson(val id:String,val name:String,val avatarUrl:String?)
internal data class StageMood(val key:String,val label:String,val valence:Double,val arousal:Double)
internal data class StageEmotion(val key:String,val strength:Double,val emoji:String)
internal data class StageAxis(val key:String,val semantic:String,val value:Double?,val min:Double,val max:Double)
internal data class StageGrowth(val id:String,val label:String,val at:String?)
internal data class StageExpression(val id:String,val body:String,val at:String,val expiresAt:String?=null)
internal data class StageActivity(val id:String,val kind:String,val label:String,val emoji:String,val start:String?,val end:String?,val status:String,val source:String)
internal data class StageEvent(val id:String,val kind:String,val source:String,val title:String,val at:String,val emoji:String="",val detail:String?=null,val status:String?=null)
internal data class StageHistory(val items:List<StageEvent> = emptyList(),val nextCursor:String?=null,val supported:Boolean=false)
internal data class StageView(
    val personaId:String,val incarnation:String,val revision:Int,val valid:String,val freshness:String,
    val computedAt:String?,val clockUncertain:Boolean=false,val modelAvailable:Boolean?=null,
    val mood:StageMood?=null,val emotions:List<StageEmotion> = emptyList(),
    val relation:List<StageAxis> = emptyList(),val growth:List<StageGrowth> = emptyList(),
    val focus:StageExpression?=null,val focusEmoji:String="📝",
    val signature:StageExpression?=null,val dynamic:StageExpression?=null,
    val virtual:StageActivity?=null,val digital:StageActivity?=null,
    val digitalObservedAt:String?=null,val lastCompleted:StageActivity?=null,
    val timeline:StageHistory=StageHistory(),val changes:StageHistory=StageHistory()
)
internal data class StageRequest(val personaId:String,val generation:Long)
// A navigation transition suspends IO but does not revoke permission to show this owner.
internal enum class StageAccess { Unavailable, DisplayOnly, Observing }
internal object StagePolicy {
    fun access(runtimeReady:Boolean,ownerPresent:Boolean,frozen:Boolean,resumed:Boolean) = when {
        !runtimeReady || !ownerPresent || frozen -> StageAccess.Unavailable
        resumed -> StageAccess.Observing
        else -> StageAccess.DisplayOnly
    }
    fun time(s:String?):Instant?=try { s?.let(Instant::parse) } catch(_:Exception){null}
    fun accepts(request:StageRequest,current:StageRequest,view:StageView):Boolean =
        request==current && view.personaId==current.personaId && view.incarnation.isNotBlank()
    fun fraction(value:Double?,min:Double,max:Double):Float? =
        if(value==null||!value.isFinite()||!min.isFinite()||!max.isFinite()||max<=min||value<min||value>max) null
        else ((value-min)/(max-min)).toFloat()
    fun ordered(items:List<StageEvent>):List<StageEvent> = items.filter{it.id.isNotBlank()&&time(it.at)!=null}
        .distinctBy{it.id}.sortedWith(compareBy<StageEvent>{time(it.at)}.thenBy{it.id})
    // Projection only. The history and individual detail records stay intact.
    fun dayline(events:List<StageEvent>):List<List<StageEvent>> {
        val groups = mutableListOf<MutableList<StageEvent>>()
        val feedback = setOf("checkin", "reward")
        for (event in ordered(events)) {
            val group = groups.lastOrNull()
            if (group != null && event.kind in feedback && group.last().kind in feedback &&
                time(event.at)!! <= time(group.first().at)!!.plusSeconds(600)) group.add(event)
            else groups.add(mutableListOf(event))
        }
        return groups
    }
    fun merge(old:StageHistory,next:StageHistory,reset:Boolean):StageHistory {
        val merged=ordered(if(reset)next.items else old.items+next.items)
        return if(merged.size>250) next.copy(items=merged.takeLast(250),nextCursor=null)
        else next.copy(items=merged)
    }
    fun activeExpression(x:StageExpression?,now:Instant):StageExpression? = x?.takeIf{
        it.id.isNotBlank()&&it.body.isNotBlank()&&time(it.at)?.let{t->t<=now}==true &&
        (it.expiresAt==null||time(it.expiresAt)?.let{t->t>now}==true)
    }
    fun safe(v:StageView,now:Instant):StageView {
        if(v.incarnation.isBlank()||v.clockUncertain||v.valid !in setOf("valid","not_recorded","disabled")||
            v.freshness !in setOf("live","cached","stale"))
            return v.copy(mood=null,emotions=emptyList(),relation=emptyList(),growth=emptyList(),focus=null,
                signature=null,dynamic=null,virtual=null,digital=null,lastCompleted=null,timeline=StageHistory(),changes=StageHistory())
        val live=v.freshness=="live"
        val recorded=v.valid=="valid"
        val observed=time(v.digitalObservedAt)
        // Conservative client-side freshness guard; I must also signal invalidation.
        val digitalFresh=live&&observed!=null&&observed<=now&&observed>=now.minusSeconds(60)
        val virtual=v.virtual?.takeIf{live&&it.source=="virtual"&&it.status=="active"&&
            time(it.start)?.let{t->t<=now}==true&&time(it.end)?.let{t->t>now}==true}
        return v.copy(
            mood=v.mood.takeIf{recorded},
            emotions=if(recorded&&live)v.emotions.filter{it.key.isNotBlank()&&it.emoji.isNotBlank()&&it.strength.isFinite()&&it.strength in 0.000001..1.0}
                .distinctBy{it.key}.sortedByDescending{it.strength}.take(3) else emptyList(),
            relation=if(recorded)v.relation else emptyList(),growth=if(recorded)v.growth else emptyList(),
            focus=if(recorded&&live&&v.focus?.expiresAt!=null)activeExpression(v.focus,now) else null,
            signature=if(recorded)activeExpression(v.signature,now) else null,
            dynamic=if(recorded)activeExpression(v.dynamic,now) else null,
            virtual=virtual.takeIf{recorded},digital=v.digital.takeIf{digitalFresh},lastCompleted=v.lastCompleted.takeIf{digitalFresh},
            timeline=if(recorded)v.timeline.copy(items=ordered(v.timeline.items)) else StageHistory(),
            changes=if(recorded)v.changes.copy(items=ordered(v.changes.items)) else StageHistory())
    }
}
