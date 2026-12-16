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
}
internal data class StageChangeResult(val revision:Int,val reset:Boolean,val history:StageHistory)
internal fun change(x:NativePersonaChangeItem):StageEvent? =
    x.at?.let{StageEvent(x.id,x.kind,"affect",x.publicLabel,it,detail=x.reasonCode)}
internal fun emotionEmoji(key:String):String=when(key){
    "joy"->"😊";"warmth"->"🥰";"sadness"->"😢";"selfBlame"->"😔";"irritation"->"😠";"anxiety"->"😟";"shyness"->"☺️";else->"💭"
}
internal fun activityEmoji(key:String):String=when(key){
    "planner","replyer"->"💬";"maintenance"->"📚";"scheduled_persona"->"📝";"work"->"💻";else->"💭"
}
internal fun fromObservation(o:NativePersonaObservation):StageView {
    val s=o.simulated
    val a=o.modelActivity
    return StageView(o.personaId,o.incarnation,o.revision,o.valid,o.freshness,o.computedAt,o.clockUncertain,o.modelAvailable,
        mood=s?.mood?.let{StageMood(it.key,it.label,it.valence,it.arousal)},
        emotions=s?.emotions.orEmpty().map{StageEmotion(it.key,it.strength,emotionEmoji(it.key))},
        relation=s?.relation.orEmpty().map{StageAxis(it.key,it.semanticKey,it.value,it.min,it.max)},
        growth=s?.growth.orEmpty().map{StageGrowth(it.changeId,it.shortLabel,it.updatedAt)},
        // This is the already public role-intention, not internal planner reasoning.
        focus=o.lastPublicIntention?.takeIf{it.kind=="role-intention"&&it.status=="recent"}?.let{
            StageExpression("focus:"+it.createdAt,it.summary,it.createdAt,it.expiresAt)
        },
        digital=StageActivity("digital:"+a.kind,a.kind,"",activityEmoji(a.kind),a.since,null,a.state,"digital"),
        digitalObservedAt=a.observedAt,
        lastCompleted=a.lastCompleted?.let{StageActivity("completed:"+it.at,it.kind,"",activityEmoji(it.kind),null,it.at,"completed","digital")},
        // No stage timeline from affectChanges: it is not a real life receipt.
        // No virtualActivity: frozen API is a mood-derived label rather than V simulation.
        changes=StageHistory(s?.recentChanges.orEmpty().mapNotNull(::change),null,true))
}
