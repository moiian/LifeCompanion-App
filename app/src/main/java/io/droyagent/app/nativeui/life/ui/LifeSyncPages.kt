package io.droyagent.app.nativeui.life.ui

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
import io.droyagent.app.nativeui.life.LifeSyncPreview
import io.droyagent.app.nativeui.settings.DataRepositoryState
import org.json.JSONObject

internal fun LifeWords.documentName(key:String):String = when(key) {
    "plan" -> t("生活计划","Life plan")
    "requirements" -> t("生活需求","Life requirements")
    "feedback" -> t("执行反馈","Check-in feedback")
    "ledger" -> t("金币与奖励账簿","Coins & rewards ledger")
    else -> key
}
internal fun LifeWords.syncAction(key:String):String = when(key) {
    "upload" -> t("上传","Upload")
    "download" -> t("下载","Download")
    "download_publish" -> t("采用远端并发布新版本","Adopt remote and publish new revision")
    "unchanged" -> t("无变化","Unchanged")
    "conflict" -> t("冲突","Conflict")
    "blocked" -> t("阻塞","Blocked")
    "restore_required" -> t("需恢复账簿","Ledger restore required")
    "not_selected" -> t("未选择","Not selected")
    else -> key
}
internal fun LifeWords.syncReason(key:String):String = when(key) {
    "no_common_baseline" -> t("本地与云端内容不同，尚无共同基线。","Local and remote differ; no common baseline.")
    "both_changed" -> t("两端均已修改。","Both sides have changed.")
    "remote_revision_conflict" -> t("远端版本倒退或内容异常。","Remote revision or content conflict.")
    "remote_deleted","local_missing" -> t("原有文件缺失。","Previously known document is missing.")
    "sample_domain" -> t("正式和测试数据不能混合。","Real and sample data cannot be mixed.")
    "unknown_feedback" -> t("云端反馈含本地账簿无法证明的历史。","Remote feedback includes unverified history.")
    "ledger_diverged" -> t("账簿历史分叉，需人工核查原始数据。","Ledger histories diverged; inspect original data.")
    "sync_plan_first","no_compatible_plan" -> t("请先同步兼容的生活计划。","Sync a compatible life plan first.")
    "choice_unavailable" -> t("该选择目前不可用。","This choice is not available.")
    "plan_or_requirements" -> t("先处理生活计划或需求冲突。","Resolve plan or requirements conflicts first.")
    "local_changed" -> t("同步期间本地数据有新变化。","Local data changed during sync.")
    "remote_changed" -> t("同步期间云端发生变化。","Remote changed during sync.")
    "restore_required" -> t("需要明确确认恢复云端账簿。","Explicit ledger restore is required.")
    "abandoned_unconfirmed" -> t("已放弃待核验凭证，云端结果未知。","Pending receipt abandoned; remote outcome unknown.")
    "" -> ""
    else -> if(key.startsWith("LIFE_"))error(key) else t("需要核对数据后重试。","Review the data and try again.")
}

@Composable internal fun LifeSyncPage(
    connection:LifeConnectionView?,busy:Boolean,onStatus:()->Unit,onOpenSettings:(()->Unit)?,
    onSync:()->Unit,onRecover:()->Unit,onAbandon:(JSONObject)->Unit,onAdvanced:()->Unit,
    onRequirements:()->Unit,onFeedback:()->Unit,onScope:(String)->Unit,onRestore:()->Unit
) {
    val w=lifeWords();val l=w::t
    val state=connection?.connection?.state
    val connected=state==DataRepositoryState.CONNECTED
    val info=connection?.synchronization
    val pending=info?.optJSONObject("pending")
    LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Text(l("数据仓库","Data repository"),Modifier.weight(1f),fontWeight=FontWeight.SemiBold)
            LifeSmall(when(state) {
                DataRepositoryState.CONNECTED->l("已配置","Configured")
                DataRepositoryState.RECONNECT->l("需要重新连接","Reconnect required")
                DataRepositoryState.UNCONFIGURED->l("未连接","Not connected")
                else->l("状态待刷新","Status not loaded")
            })
        }
        if(connected) Text(connection?.connection?.repository.orEmpty(),fontSize=14.sp)
        if(connection?.connection?.cleanupWarning==true)LifeNote(l("旧授权清理待处理，请查看应用设置。","Legacy authorization cleanup is pending; check app settings."))
        LifeSmall(l("生活与人格记忆共用应用设置中的仓库授权，分别同步。","Life and memory share the app repository authorization and sync separately."))
        if(onOpenSettings!=null)LifeRow(l("管理数据仓库","Manage data repository"),enabled=!busy,onClick=onOpenSettings)
        else if(!connected)LifeNote(l("请返回应用底部「设置 → 数据仓库」连接，再回到此页刷新。","Open the app's Settings → Data repository, then return and refresh."))
        if(connection==null || !connected)LifeButton(l("刷新连接状态","Refresh connection"),!busy,modifier=Modifier.fillMaxWidth(),onClick=onStatus)
    }
    LifePanel {
        Text(l("生活数据同步","Life data sync"),fontWeight=FontWeight.SemiBold)
        LifeSmall(l("最近全量成功：","Last full success: ")+(info?.textOrNull("last_success_at")?:l("尚无","None")))
        if(info!=null)LifeSmall(if(info.optBoolean("dirty"))l("本地有待同步状态","Local changes pending") else l("本地与已确认基线一致","Local matches confirmed baseline"))
        if(info?.optBoolean("sample")==true)LifeSmall(l("当前为测试数据域","Current domain is sample"))
        info?.optJSONObject("last")?.let { result ->
            LifeSmall(l("上次结果：","Last result: ")+when(result.optString("status")) {
                "success"->l("成功","Success");"partial"->l("部分完成","Partial");"unknown"->l("未知","Unknown");else->result.optString("status")
            })
            result.textOrNull("reason")?.let { LifeNote(w.syncReason(it)) }
            result.optJSONObject("items")?.let { items -> listOf("plan","requirements","feedback","ledger").forEach { key ->
                items.optJSONObject(key)?.let { LifeSmall(w.documentName(key)+" · "+w.syncAction(it.optString("action"))) }
            }}
        }
        if(pending!=null) {
            LifeNote(l("上次已确认的同步结果尚未核验。核验不会重复上传，也不会删除本地数据。","A confirmed sync is still unverified. Verification will not upload again or delete local data."))
            LifeSmall(pending.optString("started_at"))
            LifeButton(l("核验上次同步","Verify previous sync"),connected&&!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=onRecover)
            TextButton(onClick={onAbandon(pending)},enabled=!busy,modifier=Modifier.fillMaxWidth()){Text(l("放弃待核验凭证（结果未知）","Abandon pending receipt (unknown result)"))}
        } else {
            LifeButton(l("同步生活数据","Sync life data"),connected&&!busy,primary=true,modifier=Modifier.fillMaxWidth().testTag("life-sync-all"),onClick=onSync)
            LifeSmall(l("先比较全部数据，确认后才执行；不会同步人格记忆。","Compare all life data first, then confirm. Companion memory is not included."))
        }
    }
    LifeHeading(l("高级操作","Advanced"))
    LifePanel {
        LifeRow(l("生活需求草稿","Requirements draft"),enabled=!busy,onClick=onRequirements)
        LifeRow(l("执行反馈","Execution feedback"),enabled=!busy,onClick=onFeedback)
        LifeRow(l("仅同步生活计划","Sync plan only"),enabled=connected&&pending==null&&!busy){onScope("plan")}
        LifeRow(l("仅同步金币与奖励","Sync ledger only"),enabled=connected&&pending==null&&!busy){onScope("ledger")}
        LifeRow(l("恢复云端金币与奖励","Restore cloud ledger"),enabled=connected&&pending==null&&!busy,onClick=onRestore)
        LifeRow(l("手动导入计划 JSON","Import plan JSON manually"),enabled=!busy,onClick=onAdvanced)
    }
}

@Composable internal fun LifeRawDocument(label:String,doc:JSONObject?) {
    if(doc==null)return
    val w=lifeWords();var expanded by remember(doc,label){mutableStateOf(false)}
    TextButton(onClick={expanded=!expanded}){Text(label+" "+if(expanded)"▴" else "▾")}
    if(expanded) {
        OutlinedTextField(value=doc.toString(2),onValueChange={},modifier=Modifier.fillMaxWidth(),readOnly=true,maxLines=10,
            label={Text(w.t("完整 JSON","Full JSON"))})
    }
}
@Composable internal fun LifeDocumentSummary(key:String,doc:JSONObject?) {
    val w=lifeWords();val l=w::t
    if(doc==null){LifeSmall(l("无文档","No document"));return}
    LifeSmall(l("版本","Revision")+" "+doc.optLong("revision")+" · "+if(doc.optBoolean("sample"))l("测试","Sample") else l("正式","Real"))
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
                        if(!t.optBoolean("enabled",true))LifeSmall(l("已停用","Archived"))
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
        "feedback" -> LifeSmall(l("执行事件：","Events: ")+(doc.optJSONArray("events")?.length()?:0))
        "ledger" -> {
            val events=doc.opt("events");val rewards=doc.opt("rewards");val red=doc.opt("redemptions");val refunds=doc.opt("refunds")
            fun count(value:Any?):Int = when(value){is org.json.JSONArray->value.length();is Number->value.toInt();else->0}
            LifeSmall(l("打卡流水","Check-in entries")+" "+count(events)+" · "+l("奖励","Rewards")+" "+count(rewards))
            LifeSmall(l("兑换","Redemptions")+" "+count(red)+" · "+l("退款","Refunds")+" "+count(refunds))
            if(doc.has("balance"))LifeCoins(doc.optInt("balance"))
            doc.objects("rewards").forEach { r -> LifeSmall(r.optString("title")+" · "+r.optInt("cost")+" · "+if(r.optBoolean("enabled",true))l("启用","Active") else l("停用","Archived")) }
        }
    }
}
internal fun lifeTaskRule(t:JSONObject,w:LifeWords):String {
    val l=w::t
    val schedule=when(t.optString("repeat")) {
        "weekly" -> l("每周","Weekly")+" "+(t.optJSONArray("weekdays")?.let { a -> (0 until a.length()).map { i ->
            val d=a.optInt(i);if(w.chinese)listOf("一","二","三","四","五","六","日").getOrElse(d-1){d.toString()}
            else listOf("Mon","Tue","Wed","Thu","Fri","Sat","Sun").getOrElse(d-1){d.toString()}
        }.joinToString(",") }.orEmpty())
        "once"->t.optString("date")
        else->l("每天","Daily")
    }
    return schedule+" · "+t.optInt("target",1)+" "+l("次/日","/day")
}
@Composable internal fun LifeSyncReview(p:LifeSyncPreview,busy:Boolean,choices:Map<String,String>,
    onChoice:(String,String)->Unit,onRepreview:()->Unit,onConfirm:()->Unit,onCancel:()->Unit) {
    val w=lifeWords();val l=w::t
    val d=p.document;val items=d.optJSONObject("items")
    LifePanel {
        Text(p.repository,fontWeight=FontWeight.SemiBold)
        LifeSmall(if(p.sample)l("测试数据域","Sample domain") else l("正式数据域","Real domain"))
        LifeSmall(l("远端提交：","Remote commit: ")+p.head.take(12))
        LifeNote(l("确认前不会修改本地或云端数据。若两端或仓库授权发生变化，须重新预览。","Nothing is changed until confirmed. Changes to either side or authorization require a new preview."))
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
                    Text(l("本地版本","Local version"),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,local);LifeRawDocument(l("查看本地 JSON","Local JSON"),local)
                    HorizontalDivider()
                    Text(l("云端版本","Remote version"),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,remote);LifeRawDocument(l("查看云端 JSON","Remote JSON"),remote)
                    if(action=="conflict"&&item.optString("reason")!="sample_domain") {
                        if(local!=null) Row(verticalAlignment=Alignment.CenterVertically) {
                            RadioButton(choices[key]=="local",{onChoice(key,"local")},enabled=!busy)
                            Text(l("保留本地（重新预览）","Keep local (preview again)"))
                        }
                        if(remote!=null) Row(verticalAlignment=Alignment.CenterVertically) {
                            RadioButton(choices[key]=="remote",{onChoice(key,"remote")},enabled=!busy)
                            Text(l("采用远端（重新预览）","Adopt remote (preview again)"))
                        }
                    }
                }
                if(action in listOf("download","download_publish","upload")) {
                    Text(l("拟生效版本","Proposed version"),fontWeight=FontWeight.Medium)
                    LifeDocumentSummary(key,proposed);LifeRawDocument(l("查看拟生效 JSON","Proposed JSON"),proposed)
                }
            } else if(key=="ledger") {
                Text(l("本地账簿","Local ledger"),fontWeight=FontWeight.Medium);LifeDocumentSummary(key,d.optJSONObject("local_ledger"))
                Text(l("云端账簿","Remote ledger"),fontWeight=FontWeight.Medium);LifeDocumentSummary(key,d.optJSONObject("remote_ledger"))
            }
            d.optJSONObject("upload_documents")?.optJSONObject(key)?.let{upload ->
                Text(l("拟上传数据","Data to upload"),fontWeight=FontWeight.Medium)
                LifeDocumentSummary(key,upload);LifeRawDocument(l("审核完整上传内容","Review exact upload JSON"),upload)
            }
        }
    }
    if(d.optBoolean("requires_restore"))LifeNote(l("计划或需求可先同步；随后需高级入口确认恢复账簿，再进行全量同步。","Plan or requirements may sync first; then explicitly restore the ledger and sync all again."))
    if(choices.isNotEmpty()&&!p.ready)LifeButton(l("根据选择重新预览","Preview selected resolution"),!busy,modifier=Modifier.fillMaxWidth(),onClick=onRepreview)
    LifeButton(l("确认同步","Confirm sync"),LifeUiPolicy.canConfirmSync(p.ready,busy),primary=true,modifier=Modifier.fillMaxWidth().testTag("life-sync-confirm"),onClick=onConfirm)
    TextButton(onClick=onCancel,enabled=!busy,modifier=Modifier.fillMaxWidth()){Text(l("取消","Cancel"))}
}
