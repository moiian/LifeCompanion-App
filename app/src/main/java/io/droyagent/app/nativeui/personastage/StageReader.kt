package io.droyagent.app.nativeui.personastage

import io.droyagent.app.nativeui.companion.data.*

/** Only the I-owned frozen D5 client is used. No virtualActivity fallback from mood.
 * I will supply V's verified extension through the same typed StageView contract.
 */
internal interface StageSource {
    suspend fun read(id:String):StageView
    suspend fun changes(view:StageView,kind:String,cursor:String?):StageChangeResult
    // I supplies the V timeline endpoint with owner/incarnation/revision validation.
    // Null means the endpoint is not available, never fabricate a page.
    suspend fun timeline(view:StageView,kind:String,cursor:String?):StageChangeResult? = null
}
internal class StageReader(private val client:NativeCompanionClient):StageSource {
    override suspend fun read(id:String):StageView = fromObservation(client.affect(id))
    override suspend fun changes(view:StageView,kind:String,cursor:String?):StageChangeResult {
        val p=client.affectChanges(view.personaId,kind,cursor)
        require(p.personaId==view.personaId && p.incarnation==view.incarnation)
        require(p.valid=="valid" || p.valid=="not_recorded")
        require(p.revision==view.revision || p.cursorInvalid)
        return StageChangeResult(p.revision,p.cursorInvalid,StageHistory(p.items.mapNotNull(::change),
            p.nextCursor.takeIf{p.hasMore},true))
    }
    override suspend fun timeline(view:StageView,kind:String,cursor:String?):StageChangeResult =
        toTimelineResult(view,client.affectTimeline(view.personaId,kind,cursor))
}
internal fun toTimelineResult(view:StageView,p:NativePersonaTimelinePage):StageChangeResult {
    require(p.personaId==view.personaId && p.incarnation==view.incarnation)
    require(p.valid=="valid" || p.valid=="not_recorded")
    val reset=p.cursorInvalid || p.reset || p.revision!=view.revision
    return StageChangeResult(p.revision,reset,StageHistory(p.items.mapNotNull(::timelineEvent),
        p.nextCursor.takeIf{p.hasMore},true))
}
internal data class StageChangeResult(val revision:Int,val reset:Boolean,val history:StageHistory)
internal fun change(x:NativePersonaChangeItem):StageEvent? =
    x.at?.let{StageEvent(x.id,x.kind,"affect",x.publicLabel,it)}
internal fun timelineEvent(x:NativePersonaTimelineItem):StageEvent? {
    val at=x.at?:return null
    val title=if(!x.body.isNullOrBlank())x.body else x.label
    if(title.isBlank())return null
    return StageEvent(x.id,x.kind,x.source,title,at,x.emoji.orEmpty(),detail=if(!x.body.isNullOrBlank())x.label else null,status=x.status)
}
internal fun emotionEmoji(key:String):String=when(key){
    "joy"->"😊";"warmth"->"🥰";"sadness"->"😔";"selfBlame"->"😞";"irritation"->"😠";"anxiety"->"😟";"shyness"->"☺️";else->"💭"
}
internal fun activityEmoji(key:String):String=when(key){
    "planner","replyer"->"💬";"maintenance"->"📚";"scheduled_persona"->"📝";"work"->"💻";else->"💭"
}
private fun publicExpression(p:NativePersonaPublicItem?):StageExpression? =
    p?.takeIf{it.id.isNotBlank()&&(it.body.isNotBlank()||it.circlePostId!=null)&&it.createdAt.isNotBlank()}?.let{
        StageExpression(it.id,it.body,it.createdAt,it.expiresAt,it.circlePostId)
    }
private fun stageEmotion(x:NativePersonaEmotion) = StageEmotion(x.key,x.strength,emotionEmoji(x.key),x.label,x.tier)
private fun stageAxis(x:NativePersonaRelationAxis) = StageAxis(x.key,x.semanticKey,x.value,x.min,x.max,x.label)
internal fun fromObservation(o:NativePersonaObservation):StageView {
    val s=o.simulated
    val a=o.modelActivity
    val virtual=o.virtualActivity?.takeIf{
        it.source=="virtual" && !it.id.isNullOrBlank() && !it.startAt.isNullOrBlank() && !it.endAt.isNullOrBlank()
    }?.let{
        StageActivity(it.id!!,it.kind,it.label,it.emoji.orEmpty(),it.startAt,it.endAt,it.status?:"active","virtual")
    }
    val focus=publicExpression(o.publicFocus) ?: o.lastPublicIntention?.takeIf{
        it.kind=="role-intention"&&it.status=="recent"
    }?.let{StageExpression("focus:"+it.createdAt,it.summary,it.createdAt,it.expiresAt)}
    return StageView(o.personaId,o.incarnation,o.revision,o.valid,o.freshness,o.computedAt,o.clockUncertain,o.modelAvailable,
        mood=s?.mood?.let{StageMood(it.key,it.label,it.valence,it.arousal,it.baseKey)},
        emotions=s?.emotions.orEmpty().map(::stageEmotion),
        activeEmotions=s?.activeEmotions.orEmpty().map(::stageEmotion),
        primaryBadge=s?.primaryBadge?.let{StageBadge(it.source,it.label,it.key,it.tier)},
        peerRelations=s?.peerRelations.orEmpty().map{StagePeer(StagePerson(it.targetId,it.nickname,it.avatar),it.axes.map(::stageAxis),it.trendLabel)},
        relation=s?.relation.orEmpty().map(::stageAxis),
        growth=s?.growth.orEmpty().map{StageGrowth(it.changeId,it.shortLabel,it.updatedAt)},
        focus=focus,
        focusEmoji=o.publicFocus?.emoji?.takeIf{it.isNotBlank()}?:"📝",
        signature=publicExpression(o.signature),
        dynamic=publicExpression(o.dynamic),
        virtual=virtual,
        digital=StageActivity("digital:"+a.kind,a.kind,"",activityEmoji(a.kind),a.since,null,a.state,"digital"),
        digitalObservedAt=a.observedAt,
        lastCompleted=a.lastCompleted?.let{StageActivity("completed:"+it.at,it.kind,"",activityEmoji(it.kind),null,it.at,"completed","digital")},
        timeline=StageHistory(o.timeline?.items.orEmpty().mapNotNull(::timelineEvent),o.timeline?.nextCursor?.takeIf{o.timeline?.hasMore==true},true),
        changes=StageHistory(s?.recentChanges.orEmpty().mapNotNull(::change),null,true))
}
