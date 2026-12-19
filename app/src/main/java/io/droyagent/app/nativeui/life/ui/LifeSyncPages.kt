package io.droyagent.app.nativeui.life.ui

import io.droyagent.app.R
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.droyagent.app.nativeui.life.LifeConnectionView
import io.droyagent.app.nativeui.life.lifeErrorCodeResource
import io.droyagent.app.nativeui.life.LifeSyncDisplay
import io.droyagent.app.nativeui.life.LifeSyncPreview
import io.droyagent.app.nativeui.settings.DataRepositoryState
import org.json.JSONObject

internal fun LifeWords.documentName(key:String):String = when(key) {
    "plan" -> r(R.string.life_u_da0472c5)
    "requirements" -> r(R.string.life_u_50791133)
    "feedback" -> r(R.string.life_u_24c83e8c)
    "ledger" -> r(R.string.life_u_85b1d6de)
    else -> r(R.string.life_v11_unknown_status)
}
internal fun LifeWords.syncAction(key:String):String = when(key) {
    "restore" -> r(R.string.life_v11_restore_action)
    "keep_separate" -> r(R.string.life_v11_keep_action)
    "upload" -> r(R.string.life_u_d3f73c7c)
    "download" -> r(R.string.life_u_bda6127b)
    "download_publish" -> r(R.string.life_u_c46abce0)
    "unchanged" -> r(R.string.life_u_59b65a38)
    "conflict" -> r(R.string.life_u_206a88fe)
    "blocked" -> r(R.string.life_u_fe8862e4)
    "restore_required" -> r(R.string.life_u_8aee77c1)
    "not_selected" -> r(R.string.life_u_ef9ddb8f)
    else -> r(R.string.life_v11_unknown_status)
}
internal fun LifeWords.syncReason(key:String):String = when(key) {
    "no_common_baseline" -> r(R.string.life_u_1abc9f46)
    "both_changed" -> r(R.string.life_u_c8b11675)
    "remote_revision_conflict" -> r(R.string.life_u_a53490ab)
    "remote_deleted","local_missing" -> r(R.string.life_u_38cf45d5)
    "sample_domain" -> r(R.string.life_u_7f68c3ea)
    "unknown_feedback" -> r(R.string.life_u_e3fa3445)
    "achievements_diverged" -> r(R.string.life_v11_achievements_diverged)
    "ledger_kept_separate" -> r(R.string.life_v11_kept_detail)
    "ledger" -> r(R.string.life_v11_ledger_blocked)
    "ledger_diverged" -> r(R.string.life_u_80909c10)
    "sync_plan_first","no_compatible_plan" -> r(R.string.life_u_3649e5d8)
    "choice_unavailable" -> r(R.string.life_u_5a789376)
    "plan_or_requirements" -> r(R.string.life_u_1deda090)
    "local_changed" -> r(R.string.life_u_4b71c287)
    "remote_changed" -> r(R.string.life_u_cf4ccdbf)
    "restore_required" -> r(R.string.life_u_72bc4918)
    "abandoned_unconfirmed" -> r(R.string.life_u_5896f93f)
    "" -> ""
    else -> if(key.startsWith("LIFE_"))r(lifeErrorCodeResource(key)) else r(R.string.life_u_f274745a)
}

@Composable internal fun LifeSyncPage(
    connection:LifeConnectionView?,busy:Boolean,onStatus:()->Unit,onOpenSettings:(()->Unit)?,
    onSync:()->Unit,onRecover:()->Unit,onAbandon:(JSONObject)->Unit,onAdvanced:()->Unit,
    onRequirements:()->Unit,onFeedback:()->Unit,onScope:(String)->Unit,onRestore:()->Unit
) {
    val w=lifeWords();val l=w::r
    val state=connection?.connection?.state
    val connected=state==DataRepositoryState.CONNECTED
    val info=connection?.synchronization
    val pending=info?.optJSONObject("pending")
    LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Text(l(R.string.life_u_6dcc3969),Modifier.weight(1f),fontWeight=FontWeight.SemiBold)
            LifeSmall(when(state) {
                DataRepositoryState.CONNECTED->l(R.string.life_u_41bf3736)
                DataRepositoryState.RECONNECT->l(R.string.life_u_25dbbb48)
                DataRepositoryState.UNCONFIGURED->l(R.string.life_u_212c4b4a)
                else->l(R.string.life_u_e3e5f2ac)
            })
        }
        if(connected) Text(connection?.connection?.repository.orEmpty(),fontSize=14.sp)
        if(connection?.connection?.cleanupWarning==true)LifeNote(l(R.string.life_u_68ba1eda))
        LifeSmall(l(R.string.life_u_a9eb2858))
        if(onOpenSettings!=null)LifeRow(l(R.string.life_u_b88a3aad),enabled=!busy,onClick=onOpenSettings)
        else if(!connected)LifeNote(l(R.string.life_u_f6c60704))
        if(connection==null || !connected)LifeButton(l(R.string.life_u_483fcc87),!busy,modifier=Modifier.fillMaxWidth(),onClick=onStatus)
    }
    LifePanel {
        Text(l(R.string.life_u_79c0caa3),fontWeight=FontWeight.SemiBold)
        LifeSmall(l(R.string.life_u_9696c308)+(info?.textOrNull("last_success_at")?:l(R.string.life_u_4341f56b)))
        if(info!=null)LifeSmall(if(info.optBoolean("dirty"))l(R.string.life_u_f02e32c4) else l(R.string.life_u_fee07646))
        if(info?.optBoolean("sample")==true)LifeSmall(l(R.string.life_u_d0c0f76d))
        info?.optJSONObject("last")?.let { result ->
            LifeSmall(l(R.string.life_u_6ea58854)+when(result.optString("status")) {
                "success"->l(R.string.life_u_5ebc9ab3);"partial"->l(R.string.life_u_a189f50a);"unknown"->l(R.string.life_u_a2688e12);else->l(R.string.life_v11_unknown_status)
            })
            if(LifeSyncDisplay.restored(result)) LifeNote(l(R.string.life_v11_restored))
            result.textOrNull("reason")?.let { LifeNote(w.syncReason(it)) }
            result.optJSONObject("items")?.let { items -> listOf("plan","requirements","feedback","ledger").forEach { key ->
                items.optJSONObject(key)?.let { LifeSmall(w.documentName(key)+" · "+w.syncAction(it.optString("action"))) }
            }}
        }
        if(pending!=null) {
            LifeNote(l(R.string.life_u_56261e19))
            LifeSmall(pending.optString("started_at"))
            LifeButton(l(R.string.life_u_174ff628),connected&&!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=onRecover)
            TextButton(onClick={onAbandon(pending)},enabled=!busy,modifier=Modifier.fillMaxWidth()){Text(l(R.string.life_u_436a897e))}
        } else {
            LifeButton(l(R.string.life_u_62543bcb),connected&&!busy,primary=true,modifier=Modifier.fillMaxWidth().testTag("life-sync-all"),onClick=onSync)
            LifeSmall(l(R.string.life_u_eefbc648))
        }
    }
    LifeHeading(l(R.string.life_u_d7abb8ad))
    LifePanel {
        LifeRow(l(R.string.life_u_f82083c4),enabled=!busy,onClick=onRequirements)
        LifeRow(l(R.string.life_u_d03ea3f8),enabled=!busy,onClick=onFeedback)
        LifeRow(l(R.string.life_u_8c88b69a),enabled=connected&&pending==null&&!busy){onScope("plan")}
        LifeRow(l(R.string.life_u_35b3562e),enabled=connected&&pending==null&&!busy){onScope("ledger")}
        LifeRow(l(R.string.life_u_fb9386bb),enabled=connected&&pending==null&&!busy,onClick=onRestore)
        LifeRow(l(R.string.life_u_ce93882b),enabled=!busy,onClick=onAdvanced)
    }
}

@Composable internal fun LifeRawDocument(label:String,doc:JSONObject?) {
    if(doc==null)return
    val w=lifeWords();var expanded by remember(doc,label){mutableStateOf(false)}
    TextButton(onClick={expanded=!expanded}){Text(label+" "+if(expanded)"▴" else "▾")}
    if(expanded) {
        OutlinedTextField(value=doc.toString(2),onValueChange={},modifier=Modifier.fillMaxWidth(),readOnly=true,maxLines=10,
            label={Text(w.r(R.string.life_u_ed135238))})
    }
}
@Composable internal fun LifeDocumentSummary(key:String,doc:JSONObject?) {
    val w=lifeWords();val l=w::r
    if(doc==null){LifeSmall(l(R.string.life_u_53458891));return}
    if(doc.has("revision")) {
        val tag=if(!doc.has("sample")) "" else " · "+if(doc.optBoolean("sample"))l(R.string.life_u_03d87245) else l(R.string.life_u_5616949d)
        LifeSmall(l(R.string.life_u_403a8ca2)+" "+doc.optLong("revision")+tag)
    }
    when(key) {
        "plan" -> {
            Text(doc.optString("title"),fontWeight=FontWeight.SemiBold)
            LifeSmall(doc.optString("start_date")+" — "+doc.optString("end_date")+" · "+doc.optString("zone"))
            doc.objects("goals").forEach { goal ->
                Text(goal.optString("title"),fontWeight=FontWeight.Medium);LifeSmall(goal.optString("description"))
            }
            doc.objects("tasks").forEach { t ->
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(7.dp)) {
                    LifeArtwork(t.optString("icon","task"),30.dp)
                    Column(Modifier.weight(1f)) {
                        Text(t.optString("title"),fontSize=14.sp)
                        LifeSmall(t.optString("completion"))
                        LifeSmall(lifeTaskRule(t,w))
                        if(!t.optBoolean("enabled",true))LifeSmall(l(R.string.life_u_bfc2a6a5))
                        t.optJSONObject("time_window")?.let { LifeSmall(it.optString("start")+"–"+it.optString("end")) }
                        if(t.optString("description").isNotBlank())LifeSmall(t.optString("description"))
                    }
                    LifeCoins(t.optInt("points"))
                }
            }
        }
        "requirements" -> {
            doc.objects("goals").forEach { g ->
                Text(g.optString("title"),fontWeight=FontWeight.Medium);LifeSmall(g.optString("details"))
            }
            doc.strings("constraints").forEach { LifeSmall("• "+it) }
        }
        "feedback" -> LifeSmall(l(R.string.life_u_bead96fa)+(doc.optJSONArray("events")?.length()?:doc.optInt("events")))
        "ledger" -> {
            val events=doc.opt("events");val rewards=doc.opt("rewards");val red=doc.opt("redemptions");val refunds=doc.opt("refunds")
            fun count(value:Any?):Int = when(value){is org.json.JSONArray->value.length();is Number->value.toInt();else->0}
            LifeSmall(l(R.string.life_u_68a33c28)+" "+count(events)+" · "+l(R.string.life_u_e714a8b4)+" "+count(rewards))
            LifeSmall(l(R.string.life_u_7571522c)+" "+count(red)+" · "+l(R.string.life_u_1ce8dc48)+" "+count(refunds))
            if(doc.has("balance"))LifeCoins(doc.optInt("balance"))
            doc.objects("rewards").forEach { r -> LifeSmall(r.optString("title")+" · "+r.optInt("cost")+" · "+if(r.optBoolean("enabled",true))l(R.string.life_u_98d24810) else l(R.string.life_u_e6e01c15)) }
        }
    }
}
internal fun lifeTaskRule(t:JSONObject,w:LifeWords):String {
    val l=w::r
    val schedule=when(t.optString("repeat")) {
        "weekly" -> l(R.string.life_u_d6951da1)+" "+(t.optJSONArray("weekdays")?.let { a -> (0 until a.length()).map { i ->
            val d=a.optInt(i);if(w.chinese)listOf("一","二","三","四","五","六","日").getOrElse(d-1){d.toString()}
            else listOf("Mon","Tue","Wed","Thu","Fri","Sat","Sun").getOrElse(d-1){d.toString()}
        }.joinToString(",") }.orEmpty())
        "weekly_count"->l(R.string.life_daily_repeat_week_count)
        "once"->t.optString("date")
        else->l(R.string.life_u_7e7ba704)
    }
    return schedule+" · "+t.optInt("target",1)+" "+l(R.string.life_u_4e59f601)
}
@Composable internal fun LifeSyncReview(p:LifeSyncPreview,busy:Boolean,choices:Map<String,String>,
    onChoice:(String,String)->Unit,onRepreview:()->Unit,onConfirm:()->Unit,onCancel:()->Unit) {
    val w=lifeWords();val l=w::r
    val d=p.document;val items=d.optJSONObject("items")
    LifePanel {
        Text(p.repository,fontWeight=FontWeight.SemiBold)
        LifeSmall(if(p.sample)l(R.string.life_u_d3ee199e) else l(R.string.life_u_4a504a7e))
        LifeSmall(l(R.string.life_u_b891585f)+p.head.take(12))
        LifeNote(l(R.string.life_u_2ab4b01b))
    }
    listOf("plan","requirements","feedback","ledger").forEach { key ->
        val item=items?.optJSONObject(key)?:return@forEach
        val action=item.optString("action")
        if(action=="not_selected")return@forEach
        LifeHeading(w.documentName(key))
        LifePanel {
            Text(w.syncAction(action),fontWeight=FontWeight.SemiBold)
            item.textOrNull("reason")?.let{LifeNote(w.syncReason(it))}
            if(key=="plan"||key=="requirements") {
                val local=d.optJSONObject("local_"+key);val remote=d.optJSONObject("remote_"+key);val proposed=d.optJSONObject("proposed_"+key)
                if(action=="conflict"||action=="download"||action=="download_publish") {
                    Text(l(R.string.life_u_28cf2f26),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,local);LifeRawDocument(l(R.string.life_u_0d7a96dc),local)
                    HorizontalDivider()
                    Text(l(R.string.life_u_c418f041),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,remote);LifeRawDocument(l(R.string.life_u_e0c6d595),remote)
                    if(action=="conflict"&&item.optString("reason")!="sample_domain") {
                        if(local!=null) Row(verticalAlignment=Alignment.CenterVertically) {
                            RadioButton(choices[key]=="local",{onChoice(key,"local")},enabled=!busy)
                            Text(l(R.string.life_u_4813c6c4))
                        }
                        if(remote!=null) Row(verticalAlignment=Alignment.CenterVertically) {
                            RadioButton(choices[key]=="remote",{onChoice(key,"remote")},enabled=!busy)
                            Text(l(R.string.life_u_0c26ff4e))
                        }
                    }
                }
                if(action in listOf("download","download_publish","upload")) {
                    Text(l(R.string.life_u_403c07c9),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,proposed);LifeRawDocument(l(R.string.life_u_b305054d),proposed)
                }
            } else if(key=="ledger") {
                Text(l(R.string.life_u_dffa34e2),fontWeight=FontWeight.Medium);LifeDocumentSummary(key,d.optJSONObject("local_ledger"))
                Text(l(R.string.life_u_b0ac5409),fontWeight=FontWeight.Medium);LifeDocumentSummary(key,d.optJSONObject("remote_ledger"))
                if(LifeSyncDisplay.offersKeepSeparate(d)&&action=="conflict") {
                    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                        RadioButton(choices["ledger"]=="keep_separate",{onChoice("ledger","keep_separate")},enabled=!busy)
                        TextButton(onClick={onChoice("ledger","keep_separate")},enabled=!busy){Text(l(R.string.life_v11_keep_action))}
                    }
                    LifeSmall(l(R.string.life_v11_keep_help))
                }
                if(action=="keep_separate")LifeNote(l(R.string.life_v11_keep_review))
            }
            d.optJSONObject("upload_documents")?.optJSONObject(key)?.let{upload ->
                Text(l(R.string.life_u_9a576c98),fontWeight=FontWeight.Medium)
                LifeDocumentSummary(key,upload)
                if(key=="plan"||key=="requirements")LifeRawDocument(l(R.string.life_u_39c80c9e),upload)
            }
        }
    }
    when(LifeSyncDisplay.action(d)) {
        "restore" -> if(p.ready) {
            d.optJSONObject("restore_summary")?.let { LifeRestoreCounts(it) }
            LifeNote(l(R.string.life_v11_restore_confirm))
        } else if(d.optBoolean("ready")) LifeNote(l(R.string.life_v11_restore_missing))
        "restore_required" -> LifeNote(l(R.string.life_u_ca9f3da3))
    }
    if(choices.isNotEmpty()&&choices!=p.reviewedChoices)LifeButton(l(R.string.life_u_57b12c8c),!busy,modifier=Modifier.fillMaxWidth(),onClick=onRepreview)
    LifeButton(l(R.string.life_u_1ddbe4af),LifeSyncDisplay.canConfirm(d,p.reviewedChoices,choices,busy),primary=true,modifier=Modifier.fillMaxWidth().testTag("life-sync-confirm"),onClick=onConfirm)
    TextButton(onClick=onCancel,enabled=!busy,modifier=Modifier.fillMaxWidth()){Text(l(R.string.life_u_e2f391e7))}
}

@Composable internal fun LifeRestoreCounts(summary:JSONObject) {
    val w=lifeWords()
    LifeHeading(w.r(R.string.life_v11_restore_summary))
    LifePanel(modifier=Modifier.testTag("life-restore-summary")) {
        Text(w.format(R.string.life_v11_restore_account,summary.getLong("balance"),summary.getLong("xp")),fontWeight=FontWeight.SemiBold)
        LifeSmall(w.format(R.string.life_v11_restore_events,summary.getLong("check_ins"),summary.getLong("redemptions"),summary.getLong("refunds")))
        LifeSmall(w.format(R.string.life_v11_restore_periods,summary.getLong("wishes"),summary.getLong("achievement_weeks"),summary.getLong("achievement_months")))
        LifeSmall(w.format(R.string.life_v11_restore_awards,summary.getLong("achievement_badges"),summary.getLong("achievement_gifts")))
    }
}
