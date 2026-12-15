package io.droyagent.app.nativeui.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.life.*
import io.droyagent.app.nativeui.life.ui.*
import io.droyagent.app.nativeui.settings.DataRepositoryException
import io.droyagent.app.nativeui.settings.DataRepositoryState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

private data class LifeConfirmation(val title:String,val body:String,val label:String,val operation:suspend ()->Unit)
private data class CheckedImport(val document:JSONObject,val expectedRevision:Long)
private fun lifeFailure(e:Exception):String = when(e) {
    is LifeSyncException->e.code
    is NativeApiException->e.code
    is DataRepositoryException->e.code
    is org.json.JSONException->"LIFE_INVALID_DOCUMENT"
    else->"LIFE_INVALID_OR_UNAVAILABLE"
}
private fun currentRevision(v:JSONObject?)=v?.optJSONObject("plan")?.optLong("revision")?:0L
private fun normalizedTask(t:JSONObject)=t.copyJson().apply {
    if(!has("icon"))put("icon","task")
    if(!has("category"))put("category","general")
    if(!has("target"))put("target",1)
    if(!has("enabled"))put("enabled",true)
}

/** Keeps the existing route. C can pass the optional callbacks without changing life business code. */
@Composable
fun NativeCheckInScreen(onSubpageChanged:((Boolean)->Unit)?=null,onOpenDataSettings:(()->Unit)?=null) {
    LifeStyle { LifeScreenBody(onSubpageChanged,onOpenDataSettings) }
}

@Composable private fun LifeScreenBody(onSubpageChanged:((Boolean)->Unit)?,onOpenDataSettings:(()->Unit)?) {
    val context=LocalContext.current.applicationContext
    val androidView=LocalView.current
    val clipboard=LocalClipboardManager.current
    val local=remember {NativeLifeClient()}
    val sync=remember(context){LifeSyncCoordinator(context,local)}
    val scope=rememberCoroutineScope()
    val snackbar=remember {SnackbarHostState()}
    val w=lifeWords();val l=w::t;val colors=LocalLifePalette.current
    val rootPages=listOf("today","shop","records")
    var root by rememberSaveable {mutableStateOf("today")}
    var page by remember {mutableStateOf(root)}
    val stack=remember {mutableStateListOf<String>()}
    var view by remember {mutableStateOf<JSONObject?>(null)}
    var busy by remember {mutableStateOf(false)}
    var error by remember {mutableStateOf<String?>(null)}
    var filter by rememberSaveable {mutableStateOf("all")}
    var recordKind by rememberSaveable {mutableStateOf("all")}
    var activeTask by remember {mutableStateOf<String?>(null)}
    var activeReward by remember {mutableStateOf<String?>(null)}
    var filterDialog by remember {mutableStateOf(false)}
    var detail by remember {mutableStateOf<JSONObject?>(null)}
    var editor by remember {mutableStateOf<LifeEditorState?>(null)}
    var confirm by remember {mutableStateOf<LifeConfirmation?>(null)}
    var discardDialog by remember {mutableStateOf(false)}
    var celebration by remember {mutableStateOf<JSONObject?>(null)}
    var dateDetail by remember {mutableStateOf<JSONObject?>(null)}
    var licenseDialog by remember {mutableStateOf(false)}
    var draftReloadDialog by remember {mutableStateOf(false)}
    var retryCheck by remember {mutableStateOf<JSONObject?>(null)}

    var history by remember {mutableStateOf<JSONObject?>(null)}
    var entries by remember {mutableStateOf(emptyList<JSONObject>())}
    var statId by remember {mutableStateOf<String?>(null)}
    var statData by remember {mutableStateOf<JSONObject?>(null)}
    var statPage by remember {mutableStateOf<JSONObject?>(null)}
    var statEntries by remember {mutableStateOf(emptyList<JSONObject>())}
    var weekOffset by remember {mutableIntStateOf(0)}

    var connection by remember {mutableStateOf<LifeConnectionView?>(null)}
    var syncPreview by remember {mutableStateOf<LifeSyncPreview?>(null)}
    var syncScope by remember {mutableStateOf("all")}
    var choices by remember {mutableStateOf(emptyMap<String,String>())}
    var restorePreview by remember {mutableStateOf<LifeLedgerRestorePreview?>(null)}
    var importPreview by remember {mutableStateOf<CheckedImport?>(null)}
    var paste by remember {mutableStateOf("")}
    var draft by remember {mutableStateOf("")}
    var draftBaseline by remember {mutableStateOf("")}
    var rawDraft by remember {mutableStateOf(false)}
    var syncResult by remember {mutableStateOf<JSONObject?>(null)}
    var lastFeedback by remember {mutableStateOf<JSONObject?>(null)}

    fun notify(text:String) {
        scope.launch { snackbar.currentSnackbarData?.dismiss();snackbar.showSnackbar(text,duration=SnackbarDuration.Short) }
    }
    suspend fun reload() {
        view=local.view()
    }
    suspend fun refreshConnection() {
        val previous=connection?.connection?.repository
        connection=sync.status()
        if(previous!=connection?.connection?.repository)syncResult=null
    }
    fun setDraftFromView() {
        draft=view?.optJSONObject("requirements")?.toString(2).orEmpty()
        draftBaseline=draft
    }
    fun closeLayers(){activeTask=null;activeReward=null;filterDialog=false;detail=null}
    fun go(dest:String) {
        if(page==dest)return
        closeLayers()
        if(dest in rootPages){root=dest;stack.clear()}else stack.add(page)
        page=dest
    }
    fun pop() {
        closeLayers()
        page=if(stack.isNotEmpty()) stack.removeAt(stack.lastIndex) else root
        if(page in rootPages)root=page
    }
    fun returnToSync() {
        if(page=="review"||page=="restore-review")pop()
        if(page!="sync")go("sync")
    }
    fun launchAction(operation:suspend ()->Unit) {
        if(busy)return
        busy=true;error=null
        scope.launch {
            try{operation()}
            catch(e:CancellationException){throw e}
            catch(e:Exception){error=lifeFailure(e)}
            finally{busy=false}
        }
    }
    suspend fun loadHistory(reset:Boolean) {
        val previous=history
        val request=JSONObject().put("kind",recordKind).put("limit",50)
        if(!reset) {
            val next=previous?.nextOffset()?:return
            request.put("offset",next).put("snapshot",previous.getString("snapshot"))
        }
        try {
            val data=local.history(request)
            history=data;entries=if(reset)data.objects("entries") else entries+data.objects("entries")
        } catch(e:NativeApiException) {
            if(e.code!="LIFE_HISTORY_CONFLICT"||reset)throw e
            val data=local.history(JSONObject().put("kind",recordKind).put("limit",50))
            history=data;entries=data.objects("entries")
            notify(l("历史已变化，已刷新第一页。","History changed; refreshed first page."))
        }
    }
    suspend fun loadStats(offset:Int) {
        val id=statId?:return
        val data=local.statistics(JSONObject().put("task_id",id).put("week_offset",offset).put("limit",50))
        statData=data;weekOffset=offset;statPage=data.optJSONObject("history");statEntries=statPage?.objects("entries").orEmpty()
    }
    suspend fun loadMoreStats() {
        val old=statPage?:return;val next=old.nextOffset()?:return
        val id=statId?:return
        try {
            val data=local.history(JSONObject().put("kind","checkin").put("task_id",id).put("offset",next)
                .put("snapshot",old.getString("snapshot")).put("limit",50))
            statPage=data;statEntries=statEntries+data.objects("entries")
        }catch(e:NativeApiException) {
            if(e.code!="LIFE_HISTORY_CONFLICT")throw e
            loadStats(weekOffset);notify(l("历史已变化，已重新读取。","History changed; refreshed."))
        }
    }
    fun openRecords(kind:String=recordKind) {
        recordKind=kind;history=null;entries=emptyList();go("records")
        launchAction{loadHistory(true)}
    }
    fun openStats(row:JSONObject) {
        statId=row.optString("id");statData=null;statPage=null;statEntries=emptyList();weekOffset=0
        go("stats");launchAction{loadStats(0)}
    }
    fun openEditor(task:Boolean,original:JSONObject?=null) {
        if(busy||view==null)return
        val p=view?.optJSONObject("plan")
        if(!task&&p==null){notify(l("请先创建或导入生活计划。","Create or import a life plan first."));return}
        editor=LifeEditorState(task,original?.copyJson(),p?.copyJson(),
            view?.optJSONObject("requirements")?.optBoolean("sample")==true,w)
        go(if(task)"edit-task" else "edit-reward")
    }
    fun editRow(row:JSONObject) {
        val t=view?.optJSONObject("plan")?.objects("tasks")?.firstOrNull{it.optString("id")==row.optString("id")}
        if(t!=null)openEditor(true,t) else {activeTask=null;openStats(row)}
    }
    fun saveEditor() {
        val e=editor?:return
        val invalid=e.validation()
        if(invalid!=null){notify(invalid);return}
        launchAction {
            val result=if(e.task) {
                if(e.needsGoal)local.editPlan(e.planPayload(view?.optJSONObject("requirements")?.optLong("revision")?:1L),e.revision)
                else local.editTask(e.taskPayload(),e.revision)
            } else local.rewardAction(e.rewardPayload())
            view=result.getJSONObject("view");editor=null;pop();notify(l("已保存","Saved"))
        }
    }
    fun archiveEditor() {
        val e=editor?:return;val original=e.original?:return
        val enabled=original.optBoolean("enabled",true)
        confirm=LifeConfirmation(if(enabled)l("确认停用","Confirm archive") else l("恢复启用","Restore"),
            l("此操作保留历史记录；未保存的编辑不会一同提交。","History is retained. Unsaved edits are not included."),
            if(enabled)l("停用","Archive")else l("恢复","Restore")) {
            val result=if(e.task)local.editTask(normalizedTask(original).put("enabled",!enabled),e.revision)
                else local.rewardAction(JSONObject().put("type",if(enabled)"disable" else "restore").put("reward_id",e.id).put("expectedVersion",e.rewardVersion))
            view=result.getJSONObject("view");editor=null;pop();notify(l("已更新","Updated"))
        }
    }
    fun requestForTask(id:String,type:String,targetId:String?=null):JSONObject? {
        val v=view?:return null;val day=v.textOrNull("day")?:return null
        if(v.optJSONObject("plan")==null)return null
        return JSONObject().put("event_id",UUID.randomUUID().toString()).put("task_id",id).put("day",day)
            .put("revision",currentRevision(v)).put("type",type).apply{if(targetId!=null)put("target_event_id",targetId)}
    }
    fun feedbackFor(v:JSONObject,reward:Boolean) {
        val prefs=v.optJSONObject("preferences")
        checkInFeedback(androidView,prefs?.optBoolean("haptic",true)!=false,reward)
        scope.launch{playLifeChime(context,prefs?.optBoolean("sound",true)!=false,reward)}
    }
    // A failed/ambiguous response retains the exact operation id in memory.
    // The same user action can retry without duplicate points; refresh is explicit.
    fun executeCheck(request:JSONObject) {
        if(busy)return
        retryCheck=request
        launchAction {
            val result=local.checkIn(request)
            val updated=result.getJSONObject("view");view=updated
            retryCheck=null;activeTask=null
            val receipt=result.getJSONObject("receipt")
            val event=receipt.optJSONObject("event")
            if(receipt.optBoolean("changed")&&event!=null) {
                if(request.optString("type")=="complete") {
                    feedbackFor(updated,false)
                    val exactId=event.getString("event_id")
                    val taskId=event.getString("task_id")
                    val eventDay=event.getString("day")
                    val msg=event.optString("title")+" "+signed(event.optInt("points"))+" "+l("金币","coins")
                    scope.launch {
                        snackbar.currentSnackbarData?.dismiss()
                        val action=snackbar.showSnackbar(msg,actionLabel=l("撤销","Undo"),duration=SnackbarDuration.Short)
                        if(action==SnackbarResult.ActionPerformed&&!busy&&retryCheck==null) {
                            if(view?.textOrNull("day")==eventDay) {
                                requestForTask(taskId,"undo",exactId)?.let { undo ->
                                    // Use the same receipt handling, but undo never creates a new completion.
                                    retryCheck=undo
                                    launchAction {
                                        val res=local.checkIn(undo);view=res.getJSONObject("view");retryCheck=null
                                        notify(if(res.getJSONObject("receipt").optBoolean("changed"))l("已撤销打卡","Check-in undone")else l("记录未变化","No record change"))
                                    }
                                }
                            } else notify(l("日期已变化，请查看历史。","Date changed; check history."))
                        }
                    }
                } else notify(l("已撤销打卡","Check-in undone"))
            } else notify(l("记录未变化","No record change"))
        }
    }
    fun undoRow(row:JSONObject) {
        if(retryCheck!=null){notify(l("请先核验上一笔打卡。","Verify the previous check-in first."));return}
        val target=row.strings("active_event_ids").lastOrNull()?:return
        requestForTask(row.optString("id"),"undo",target)?.let(::executeCheck)
    }
    fun clickTask(row:JSONObject) {
        if(row.optBoolean("done")||row.optBoolean("archived")){detail=row;return}
        if(retryCheck!=null){notify(l("请先核验上一笔打卡。","Verify the previous check-in first."));return}
        requestForTask(row.optString("id"),"complete")?.let(::executeCheck)
    }
    fun redeemReward(r:JSONObject) {
        val cost=r.optInt("cost")
        val id=UUID.randomUUID().toString()
        val req=JSONObject().put("type","redeem").put("reward_id",r.getString("id"))
            .put("expectedVersion",r.optInt("version",1)).put("expectedCost",cost).put("redemption_id",id)
        confirm=LifeConfirmation(l("确认兑换","Confirm redemption"),
            r.optString("title")+"\n"+l("消耗金币：","Cost: ")+cost+"\n"+l("预计剩余：","Estimated remaining: ")+((view?.optInt("points")?:0)-cost),
            l("确认兑换","Redeem")) {
            val result=local.rewardAction(req);val updated=result.getJSONObject("view");view=updated
            activeReward=null
            if(LifeUiPolicy.celebrate(result.getJSONObject("receipt").optBoolean("changed"),"redeem")) {
                feedbackFor(updated,true)
                celebration=JSONObject().put("title",r.optString("title")).put("balance",updated.optInt("points"))
            }else notify(l("兑换已记录，未重复扣分。","Redemption already recorded; no duplicate charge."))
        }
    }
    fun refundReceipt(r:JSONObject) {
        val cost=if(r.has("cost"))r.optInt("cost") else -r.optInt("points")
        val id=r.optString("id");val req=JSONObject().put("type","refund").put("redemption_id",id).put("refund_id",UUID.randomUUID().toString())
        confirm=LifeConfirmation(l("撤销兑换","Undo redemption"),r.optString("title")+"\n"+l("原兑换时间：","Original redemption: ")+r.optString("at")+
            "\n"+l("返还原扣除金币：","Refund original coins: ")+cost+"\n"+l("原流水保留，新增返还记录。","The original entry is kept; a refund is appended."),
            l("确认返还","Confirm refund")) {
            val result=local.rewardAction(req);view=result.getJSONObject("view");activeReward=null
            if(page=="records")loadHistory(true)
            notify(if(result.getJSONObject("receipt").optBoolean("changed"))l("金币已返还","Coins refunded") else l("记录未变化","No record change"))
        }
    }
    fun savePreference(key:String,value:Any) {
        val p=view?.optJSONObject("preferences")?.copyJson()?:return
        p.put(key,value)
        launchAction{view=local.preferences(p)}
    }
    fun updatePartners(ids:Set<String>,enabled:Boolean) {
        launchAction{view=local.settings(JSONObject().put("companion_ids",JSONArray(ids.toList())).put("enabled",enabled&&ids.isNotEmpty()))}
    }
    fun openRequirements() {
        if(page!="requirements"){setDraftFromView();rawDraft=false;go("requirements");launchAction{reload();setDraftFromView()}}
    }
    fun openSync() {
        go("sync");launchAction{refreshConnection()}
    }
    suspend fun previewSync(scopeName:String,selected:Map<String,String> = emptyMap()) {
        refreshConnection()
        if(connection?.connection?.state!=DataRepositoryState.CONNECTED ||
            connection?.synchronization?.optJSONObject("pending")!=null) {
            syncPreview=null;choices=emptyMap();returnToSync();return
        }
        val payload=JSONObject()
        selected.forEach{(k,v)->payload.put(k,v)}
        val preview=sync.preview(payload,scopeName)
        syncScope=scopeName;choices=selected;syncPreview=preview
        if(page!="review")go("review")
    }
    fun startSync(scopeName:String="all") {
        launchAction{syncResult=null;previewSync(scopeName)}
    }
    suspend fun refreshAfterSync() {
        try{reload();refreshConnection()}catch(e:CancellationException){throw e}catch(e:Exception){error=lifeFailure(e)}
    }
    fun doConfirmSync() {
        val p=syncPreview?:return
        if(!LifeUiPolicy.canConfirmSync(p.ready,busy))return
        // Do not retry a potentially published commit. Durable pending receipts go through recover().
        syncPreview=null;choices=emptyMap();returnToSync()
        launchAction {
            try {syncResult=sync.confirm(p)}
            finally {refreshAfterSync()}
        }
    }
    fun recoverSync() {
        launchAction{syncResult=null;try{syncResult=sync.recover()}finally{refreshAfterSync()}}
    }
    fun abandonSync(p:JSONObject) {
        confirm=LifeConfirmation(l("放弃待核验凭证","Abandon pending receipt"),
            l("上次远端写入结果可能未知。放弃只清除本地凭证，不撤销远端提交，也不删除本地数据。之后必须重新预览比较。","The remote outcome may be unknown. This only clears the local receipt; it does not undo a remote commit or delete local data. A fresh comparison is required."),
            l("我了解并放弃","Acknowledge and abandon")) {
            syncResult=sync.abandonPending(p.getLong("repo_id"),p.getString("target"),true);refreshAfterSync()
        }
    }
    fun previewRestore() {
        launchAction{restorePreview=sync.previewRestore();go("restore-review")}
    }
    fun restoreLedger() {
        val p=restorePreview?:return
        restorePreview=null;returnToSync()
        launchAction{try{view=sync.confirmRestore(p);notify(l("账簿已恢复，请重新全量同步。","Ledger restored; sync all again."))}finally{refreshAfterSync()}}
    }
    fun manualPreview() {
        if(paste.isBlank())return
        val revision=currentRevision(view)
        launchAction {
            importPreview=CheckedImport(local.previewPlanChecked(JSONObject(paste),revision),revision);go("import-review")
        }
    }
    fun confirmImport() {
        val p=importPreview?:return
        launchAction {
            view=local.importPlanChecked(p.document,p.expectedRevision);importPreview=null;paste="";go("today")
            notify(l("生活计划已导入","Life plan imported"))
        }
    }
    fun saveDraft() {
        launchAction{view=local.requirements(JSONObject(draft));setDraftFromView();notify(l("草稿已保存","Draft saved"))}
    }
    fun previewDraftUpload() {
        launchAction {
            if(draft!=draftBaseline){view=local.requirements(JSONObject(draft));setDraftFromView()}
            previewSync("requirements")
        }
    }
    fun discardAndBack() {
        if(page=="edit-task"||page=="edit-reward")editor=null
        if(page=="requirements"){draft=draftBaseline;rawDraft=false}
        pop()
    }
    fun navigateBack() {
        if(busy)return
        when {
            celebration!=null->celebration=null
            confirm!=null->confirm=null
            detail!=null->detail=null
            dateDetail!=null->dateDetail=null
            filterDialog->filterDialog=false
            activeTask!=null||activeReward!=null->closeLayers()
            page=="review"->{syncPreview=null;choices=emptyMap();pop()}
            page=="restore-review"->{restorePreview=null;pop()}
            page=="import-review"->{importPreview=null;pop()}
            (page=="edit-task"||page=="edit-reward")&&editor?.dirty()==true->discardDialog=true
            page=="requirements"&&draft!=draftBaseline->discardDialog=true
            page in rootPages&&page!="today"->go("today")
            else->discardAndBack()
        }
    }

    LaunchedEffect(Unit){launchAction{reload();if(page=="records")loadHistory(true)}}
    val subpage=page !in rootPages
    LaunchedEffect(subpage){onSubpageChanged?.invoke(subpage)}
    DisposableEffect(Unit){onDispose{onSubpageChanged?.invoke(false)}}
    BackHandler(enabled=subpage||page!="today"||activeTask!=null||activeReward!=null||busy){navigateBack()}
    val scroll=rememberScrollState()
    LaunchedEffect(page){scroll.scrollTo(0)}
    val v=view
    val plan=v?.optJSONObject("plan")
    val prefs=v?.optJSONObject("preferences")
    val title=when(page) {
        "today"->l("生活打卡","Life check-in");"shop"->l("心愿商店","Wish shop");"records"->l("历史记录","History")
        "plan"->l("生活计划","Life plan");"settings"->l("打卡设置","Check-in settings");"sync"->l("数据同步","Data sync")
        "requirements"->l("生活需求","Life requirements");"feedback"->l("执行反馈","Execution feedback")
        "advanced"->l("高级导入","Advanced import");"archived"->l("停用与归档","Archived")
        "stats"->l("单项统计","Task statistics");"icons"->l("选择图标","Select icon")
        "review"->l("同步预览","Sync preview");"restore-review"->l("恢复账簿预览","Ledger restore preview")
        "import-review"->l("计划导入预览","Plan import preview")
        "edit-task"->if(editor?.original==null)l("添加任务","Add task")else l("编辑任务","Edit task")
        "edit-reward"->if(editor?.original==null)l("添加心愿","Add wish")else l("编辑心愿","Edit wish")
        else->l("生活打卡","Life check-in")
    }
    Box(Modifier.fillMaxSize().background(colors.bg).statusBarsPadding().testTag("native-check-in")) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxWidth().background(colors.card)) {
                Row(Modifier.fillMaxWidth().padding(horizontal=8.dp).heightIn(min=52.dp),verticalAlignment=Alignment.CenterVertically) {
                    if(subpage)LifeTool("‹",l("返回","Back"),!busy,::navigateBack)
                    Text(title,Modifier.weight(1f).padding(start=4.dp),fontSize=19.sp,fontWeight=FontWeight.SemiBold,maxLines=2,overflow=TextOverflow.Ellipsis)
                    when(page) {
                        "today"->{
                            LifeTool("+",l("添加任务","Add task"),v!=null&&!busy){openEditor(true)}
                            LifeTool(if(prefs?.optString("layout")=="list")"▦" else "☷",l("切换布局","Change layout"),prefs!=null&&!busy){
                                savePreference("layout",if(prefs?.optString("layout")=="list")"grid" else "list")
                            }
                            LifeTool("▽",l("筛选","Filter"),v!=null&&!busy){filterDialog=true}
                            LifeTool("⚙",l("打卡设置","Check-in settings"),v!=null&&!busy){go("settings")}
                        }
                        "shop"->{
                            LifeTool("+",l("添加心愿","Add wish"),v!=null&&!busy){openEditor(false)}
                            LifeTool("▽",l("心愿筛选","Wish filter"),v!=null&&!busy){filterDialog=true}
                            LifeTool("⚙",l("打卡设置","Check-in settings"),v!=null&&!busy){go("settings")}
                        }
                        "records"->LifeTool("⚙",l("打卡设置","Check-in settings"),v!=null&&!busy){go("settings")}
                        "plan"->LifeTool("↻",l("同步生活数据","Sync life data"),v!=null&&!busy){startSync()}
                        "edit-task","edit-reward"->TextButton(onClick=::saveEditor,enabled=!busy){Text(l("保存","Save"))}
                        "sync"->LifeTool("↻",l("刷新状态","Refresh status"),!busy){launchAction{refreshConnection()}}
                    }
                }
                if(!subpage) {
                    Row(Modifier.fillMaxWidth().padding(horizontal=8.dp),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                        listOf(l("今日打卡","Today"),l("心愿商店","Wish shop"),l("记录","Records")).forEachIndexed{i,label->
                            val dest=rootPages[i];val selected=page==dest
                            Column(Modifier.weight(1f).clickable(enabled=!busy) { if(dest=="records")openRecords() else go(dest) },horizontalAlignment=Alignment.CenterHorizontally) {
                                Box(Modifier.heightIn(min=44.dp),contentAlignment=Alignment.Center) {
                                    Text(label,fontSize=14.sp,fontWeight=if(selected)FontWeight.Bold else FontWeight.Normal,color=if(selected)colors.primary else colors.muted)
                                }
                                Box(Modifier.fillMaxWidth().height(3.dp).background(if(selected)colors.primary else Color.Transparent))
                            }
                        }
                    }
                }
                HorizontalDivider(color=colors.line)
                if(busy)LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(start=12.dp,end=12.dp,top=13.dp,bottom=24.dp),
                verticalArrangement=Arrangement.spacedBy(9.dp)) {
                error?.let{code->
                    LifeNote(w.error(code)+" ("+code.takeIf{it.matches(Regex("[A-Z0-9_]{1,80}"))}.orEmpty()+")")
                    if(retryCheck==null)TextButton(enabled=!busy,onClick={launchAction{
                        reload();if(page=="records")loadHistory(true);if(page=="stats")loadStats(weekOffset);if(page=="sync")refreshConnection()
                    }}){Text(l("刷新状态","Refresh state"))}
                }
                if(!busy)retryCheck?.let{req->
                    LifeNote(l("上一笔打卡尚未核验。可用相同操作编号安全重试，或刷新后查看真实进度。","The previous check-in is unverified. Retry with the same id, or refresh to inspect actual progress."))
                    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                        LifeButton(l("重试上一笔","Retry last"),!busy,modifier=Modifier.weight(1f)){executeCheck(req)}
                        LifeButton(l("刷新并核对","Refresh & inspect"),!busy,modifier=Modifier.weight(1f)){launchAction{reload();retryCheck=null}}
                    }
                }
                if(v==null) {
                    if(!busy)LifeButton(l("读取本地生活数据","Load local life data"),primary=true,modifier=Modifier.fillMaxWidth()){launchAction{reload()}}
                } else when(page) {
                    "today"->LifeTodayPage(v,filter,activeTask,busy,onPlan={go("plan")},onShop={go("shop")},onClose=::closeLayers,
                        onTask=::clickTask,onLong={activeTask=if(activeTask==it)null else it},onEdit=::editRow,onStats=::openStats,onUndo=::undoRow,onClearFilter={filter="all"})
                    "shop"->LifeShopPage(v,activeReward,busy,onOpen={activeReward=it},onRecords={openRecords("reward")},
                        onEdit={openEditor(false,it)},onRedeem=::redeemReward,onRefund=::refundReceipt)
                    "records"->{
                        val data=history
                        if(data!=null) {
                            LifePanel{Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                                Column(Modifier.weight(1f)){LifeSmall(l("可用金币","Available coins"));LifeCoins(data.optInt("points"),true)}
                                Column(horizontalAlignment=Alignment.End){LifeSmall(l("今日打卡净收入","Today's net check-ins"));Text(signed(data.optInt("today_income")),fontWeight=FontWeight.SemiBold)}
                            };if(data.optBoolean("sample"))LifeSmall(l("测试数据","Sample data"))}
                        }
                        val kinds=listOf("all","checkin","reward")
                        LifeSegments(listOf(l("全部","All"),l("打卡","Check-ins"),l("兑换","Redemptions")),kinds.indexOf(recordKind),!busy){openRecords(kinds[it])}
                        if(data!=null){
                            LifeRecordRows(entries,data.optString("zone"),data.optString("day"),busy,::refundReceipt)
                            if(data.nextOffset()!=null)LifeButton(l("加载更多","Load more"),!busy,modifier=Modifier.fillMaxWidth()){launchAction{loadHistory(false)}}
                            LifeSmall(entries.size.toString()+"/"+data.optInt("total")+" "+l("条记录","records"))
                        }else if(!busy)LifeButton(l("读取历史","Load history"),modifier=Modifier.fillMaxWidth()){launchAction{loadHistory(true)}}
                    }
                    "plan"->{
                        if(plan==null){
                            LifeNote(l("尚无生活计划，可创建任务、同步或手动导入。","No life plan. Create a task, sync or import manually."))
                            LifeButton(l("创建任务与计划","Create task & plan"),!busy,modifier=Modifier.fillMaxWidth()){openEditor(true)}
                        }else{
                            LifePanel {
                                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                                    Text(plan.optString("title"),Modifier.weight(1f),fontWeight=FontWeight.SemiBold,fontSize=17.sp)
                                    LifeSmall(l("版本","Revision")+" "+plan.optLong("revision"))
                                }
                                LifeSmall(plan.optString("start_date")+" — "+plan.optString("end_date"))
                                LifeSmall(plan.optString("zone"))
                                val day=v.textOrNull("day")
                                LifeSmall(if(day!=null&&day>=plan.optString("start_date")&&day<=plan.optString("end_date"))l("当前生效","Active")else l("不在有效期内","Outside active dates"))
                                if(plan.optBoolean("sample"))LifeSmall(l("测试数据","Sample data"))
                                LifeButton(l("↻ 同步生活数据","↻ Sync life data"),!busy,modifier=Modifier.fillMaxWidth()){startSync()}
                            }
                            plan.objects("goals").forEach{g->
                                LifeHeading(l("计划目标 · ","Goal · ")+g.optString("title"))
                                LifePanel{
                                    Text(g.optString("description"),fontSize=14.sp)
                                    plan.objects("tasks").filter{it.optString("goal_id")==g.optString("id")}.forEach{t->
                                        LifeRow(t.optString("title"),lifeTaskRule(t,w),t.optString("completion")+
                                            if(t.optBoolean("enabled",true))"" else l(" · 已停用"," · Archived"),!busy){detail=t}
                                    }
                                }
                            }
                        }
                        LifeButton(l("查看生活需求","View requirements"),!busy,modifier=Modifier.fillMaxWidth(),onClick=::openRequirements)
                        LifeButton(l("手动导入计划 JSON","Import plan JSON"),!busy,modifier=Modifier.fillMaxWidth()){go("advanced")}
                    }
                    "edit-task","edit-reward"->editor?.let {LifeEditorPage(it,busy,onIcons={go("icons")},onArchive=::archiveEditor)}
                    "icons"->editor?.let{e->LifeIconPicker(e.icon){key->e.icon=key;pop()}}
                    "stats"->{
                        val data=statData
                        if(data!=null){
                        LifeStatsPage(data,statEntries,busy,weekOffset,{offset->launchAction{loadStats(offset)}},{dateDetail=it},
                            {launchAction{loadMoreStats()}},statPage?.nextOffset()!=null)
                    } else if(!busy)LifeButton(l("读取统计","Load statistics"),modifier=Modifier.fillMaxWidth()){launchAction{loadStats(weekOffset)}}
                    }
                    "settings"->{
                        LifeHeading(l("计划与数据","Plan & data"))
                        LifePanel {
                            LifeRow(l("生活计划","Life plan"),plan?.let{l("版本","Rev")+" "+it.optLong("revision")}.orEmpty(),enabled=!busy){go("plan")}
                            LifeRow(l("数据同步","Data sync"),enabled=!busy,onClick=::openSync)
                            LifeRow(l("生活需求","Life requirements"),enabled=!busy,onClick=::openRequirements)
                        }
                        val settings=v.optJSONObject("settings")
                        val profiles=v.objects("companions")
                        val selected=settings?.strings("companion_ids")?.filter{id->profiles.any{it.optString("id")==id}}?.toSet().orEmpty()
                        val enabled=settings?.optBoolean("enabled")==true
                        val hookReady=v.optBoolean("hook_ready")
                        LifeHeading(l("完成后的伙伴鼓励","Companion encouragement"))
                        LifePanel {
                            LifeToggle(l("完成后主动联系","Contact after check-in"),enabled,!busy&&(enabled||hookReady&&selected.isNotEmpty())){updatePartners(selected,it)}
                            if(!hookReady)LifeNote(l("核心唤醒接口尚未就绪。","Companion wake is not ready."))
                            if(profiles.isEmpty())LifeSmall(l("尚无可选伙伴。","No companions available."))
                            profiles.forEach{p->
                                val id=p.getString("id")
                                Row(Modifier.fillMaxWidth().heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically){
                                    Checkbox(id in selected,{checked->updatePartners(if(checked)selected+id else selected-id,enabled)},enabled=!busy,
                                        modifier=Modifier.testTag("life-notify-"+id))
                                    Column(Modifier.weight(1f)){Text(p.optString("name"));if(!p.optBoolean("proactive"))LifeSmall(l("该伙伴主动联系已关闭","Proactive contact is disabled for this companion"))}
                                }
                            }
                            LifeSmall(l("提前多选、即时保存；遵循伙伴的免打扰、主动联系、停止及撤销设置。","Preselect and save immediately; respects each companion's DND, authorization, stop and undo settings."))
                        }
                        LifeHeading(l("声音与显示","Sound & display"))
                        LifePanel {
                            LifeToggle(l("打卡与兑换音效","Check-in and redemption sounds"),prefs?.optBoolean("sound",true)==true,prefs!=null&&!busy){savePreference("sound",it)}
                            LifeToggle(l("触感反馈","Haptic feedback"),prefs?.optBoolean("haptic",true)==true,prefs!=null&&!busy){savePreference("haptic",it)}
                            LifeToggle(l("庆祝动画","Celebration animation"),prefs?.optBoolean("animation",true)==true,prefs!=null&&!busy){savePreference("animation",it)}
                            LifeSmall(l("颜色跟随应用深浅主题；音效尊重系统静音与免打扰。","Follows the app theme; sounds respect silent mode and DND."))
                        }
                        LifeHeading(l("其他","Other"))
                        LifePanel {
                            LifeRow(l("刷新本地状态","Refresh local state"),enabled=!busy){launchAction{reload();retryCheck=null;notify(l("已刷新","Refreshed"))}}
                            LifeRow(l("停用与归档管理","Archived tasks and wishes"),enabled=!busy){go("archived")}
                            LifeRow(l("高级导入与 JSON","Advanced import & JSON"),enabled=!busy){go("advanced")}
                            LifeRow(l("图标与音效许可","Artwork and sound licenses"),enabled=!busy){licenseDialog=true}
                        }
                    }
                    "archived"->{
                        LifeHeading(l("已停用任务","Archived tasks"))
                        val tasks=plan?.objects("tasks").orEmpty().filterNot{it.optBoolean("enabled",true)}
                        if(tasks.isEmpty())LifeNote(l("没有已停用任务","No archived tasks"))
                        tasks.forEach{t->LifePanel{LifeRow(t.optString("title"),enabled=!busy){openEditor(true,t)}}}
                        LifeHeading(l("已停用心愿","Archived wishes"))
                        val archived=v.objects("archived_rewards")
                        if(archived.isEmpty())LifeNote(l("没有已停用心愿","No archived wishes"))
                        archived.forEach{r->LifePanel{
                            Row(verticalAlignment=Alignment.CenterVertically){
                                LifeArtwork(r.optString("icon"),36.dp)
                                Column(Modifier.weight(1f).padding(horizontal=8.dp)){Text(r.optString("title"));LifeCoins(r.optInt("cost"))}
                                LifeTool("⋯",l("编辑","Edit"),!busy){openEditor(false,r)}
                                LifeButton(l("恢复","Restore"),!busy){
                                    confirm=LifeConfirmation(l("恢复心愿","Restore wish"),r.optString("title"),l("确认恢复","Restore")){
                                        view=local.rewardAction(JSONObject().put("type","restore").put("reward_id",r.getString("id")).put("expectedVersion",r.optInt("version",1))).getJSONObject("view")
                                    }
                                }
                            }
                            r.optJSONObject("latest_redemption")?.let{receipt->TextButton(enabled=!busy,onClick={refundReceipt(receipt)}){Text(l("撤销最近兑换","Undo last redemption"))}}
                        }}
                    }
                    "sync"->{
                        syncResult?.let{result->
                            LifePanel{Text(when(result.optString("status")){
                                "success"->l("同步成功","Sync successful");"partial"->l("同步部分完成","Partial sync");"unknown"->l("同步结果未知","Unknown sync result");else->l("同步状态已更新","Sync state updated")
                            },fontWeight=FontWeight.SemiBold);result.textOrNull("reason")?.let{LifeNote(w.syncReason(it))}
                                result.optJSONObject("items")?.let{items->listOf("plan","requirements","feedback","ledger").forEach{key->
                                    items.optJSONObject(key)?.let{LifeSmall(w.documentName(key)+" · "+w.syncAction(it.optString("action")))}
                                }}
                            }
                        }
                        LifeSyncPage(connection,busy,onStatus={launchAction{refreshConnection()}},onOpenSettings=onOpenDataSettings,
                            onSync={startSync()},onRecover=::recoverSync,onAbandon=::abandonSync,onAdvanced={go("advanced")},
                            onRequirements=::openRequirements,onFeedback={lastFeedback=null;go("feedback")},onScope={startSync(it)},onRestore=::previewRestore)
                    }
                    "review"->syncPreview?.let{p->LifeSyncReview(p,busy,choices,{key,value->choices=choices+(key to value)},
                        {launchAction{previewSync(syncScope,choices)}},::doConfirmSync,::navigateBack)}
                    "restore-review"->restorePreview?.let{p->
                        LifePanel{Text(p.repository,fontWeight=FontWeight.SemiBold);LifeSmall(p.file.path)
                            LifeNote(l("恢复仅追加相容历史，不会触发伙伴鼓励或庆祝。","Restore appends compatible history without triggering companions or celebrations."))
                            LifeSmall(l("预计账务余额：","Expected ledger balance: ")+p.balance)
                            LifeDocumentSummary("ledger",p.document);LifeRawDocument(l("查看完整账簿","Full ledger JSON"),p.document)}
                        LifeButton(l("确认恢复账簿","Confirm ledger restore"),!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::restoreLedger)
                        TextButton(onClick=::navigateBack,enabled=!busy){Text(l("取消","Cancel"))}
                    }
                    "requirements"->{
                        LifeNote(l("伙伴可在聊天中整理本地草稿。请审核需求与约束，再确认上传。","Companions can draft requirements in chat. Review goals and constraints before confirming upload."))
                        val doc=remember(draft){runCatching{JSONObject(draft)}.getOrNull()}
                        LifePanel {
                            Text(l("需求摘要","Requirements summary"),fontWeight=FontWeight.SemiBold)
                            if(doc!=null)LifeDocumentSummary("requirements",doc)else LifeSmall(if(draft.isBlank())l("暂无草稿","No draft")else l("JSON 格式不正确","Invalid JSON"))
                            TextButton(onClick={rawDraft=!rawDraft}){Text(l("高级 · 编辑 requirements.json","Advanced · edit requirements.json")+" "+if(rawDraft)"▴" else "▾")}
                            if(rawDraft)LifeField("requirements.json",draft,{draft=it},!busy,true,262144)
                            if(draft.isBlank())LifeButton(l("新建空白草稿","New empty draft"),!busy,modifier=Modifier.fillMaxWidth()){
                                draft=JSONObject().put("schema_version",1).put("revision",1).put("sample",plan?.optBoolean("sample")==true)
                                    .put("updated_at",Instant.now().toString()).put("goals",JSONArray()).put("constraints",JSONArray()).toString(2);rawDraft=true
                            }
                            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(6.dp)){
                                LifeButton(l("读取草稿","Read draft"),!busy,modifier=Modifier.weight(1f)){
                                    if(draft!=draftBaseline)draftReloadDialog=true else launchAction{reload();setDraftFromView()}
                                }
                                LifeButton(l("保存草稿","Save draft"),!busy&&doc!=null,modifier=Modifier.weight(1f),onClick=::saveDraft)
                            }
                            LifeButton(if(draft!=draftBaseline)l("保存并预览上传","Save & preview upload")else l("预览上传需求","Preview requirements upload"),
                                !busy&&doc!=null,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::previewDraftUpload)
                        }
                    }
                    "feedback"->{
                        LifePanel{Text(l("执行反馈","Execution feedback"),fontWeight=FontWeight.SemiBold);LifeCoins(v.optInt("points"),true)
                            LifeSmall(l("按当前数据域生成实际执行记录；上传前可审核完整内容。","Generated from the current domain; review the full data before upload."))
                            LifeButton(l("复制反馈 JSON","Copy feedback JSON"),!busy&&plan!=null,modifier=Modifier.fillMaxWidth()){
                                launchAction{val doc=local.feedback(1);lastFeedback=doc;clipboard.setText(AnnotatedString(doc.toString(2)));notify(l("已复制","Copied"))}
                            }
                            lastFeedback?.let{LifeRawDocument(l("查看反馈 JSON","View feedback JSON"),it)}
                            LifeButton(l("预览上传反馈","Preview feedback upload"),!busy&&plan!=null,primary=true,modifier=Modifier.fillMaxWidth()){startSync("feedback")}
                        }
                    }
                    "advanced"->{
                        LifeNote(l("粘贴 plan.json，校验并审核后再导入。现有历史及积分保留。","Paste plan.json, validate and review before import. Existing history and coins are retained."))
                        LifePanel{LifeField("plan.json",paste,{paste=it},!busy,true,262144)
                            LifeButton(l("预览计划","Preview plan"),!busy&&paste.isNotBlank(),primary=true,modifier=Modifier.fillMaxWidth(),onClick=::manualPreview)}
                    }
                    "import-review"->importPreview?.let{p->
                        LifePanel{LifeDocumentSummary("plan",p.document);LifeRawDocument(l("完整计划 JSON","Full plan JSON"),p.document)}
                        LifeNote(l("确认后才更新当前计划。","The current plan changes only after confirmation."))
                        LifeButton(l("确认导入","Confirm import"),!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::confirmImport)
                        TextButton(onClick=::navigateBack,enabled=!busy){Text(l("取消","Cancel"))}
                    }
                }
            }
        }
        SnackbarHost(snackbar,Modifier.align(Alignment.BottomCenter).padding(12.dp))
    }
    if(filterDialog)AlertDialog(onDismissRequest={filterDialog=false},title={Text(l("筛选","Filter"))},text={
        Column(Modifier.verticalScroll(rememberScrollState())){
            if(page=="shop"){
                LifeRow(l("进行中心愿","Active wishes")){filterDialog=false;activeReward=null}
                LifeRow(l("已停用心愿","Archived wishes")){filterDialog=false;go("archived")}
            }else{
                val groups=view?.objects("rows").orEmpty().map{it.optString("category","general")}.distinct()
                (listOf("all" to l("全部","All"),"todo" to l("未完成","Incomplete"),"done" to l("已完成","Complete"))+
                    groups.map{"group:"+it to w.group(it)}).forEach{(key,label)->
                    LifeRow(label,if(filter==key)"✓" else ""){filter=key;filterDialog=false;activeTask=null}
                }
            }
        }
    },confirmButton={TextButton(onClick={filterDialog=false}){Text(l("关闭","Close"))}})
    detail?.let{row->
        AlertDialog(onDismissRequest={detail=null},title={Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)){LifeArtwork(row.optString("icon","task"),34.dp);Text(row.optString("title"))}},
            text={Column(Modifier.heightIn(max=360.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(6.dp)){
                Text(row.optString("description"));LifeSmall(lifeTaskRule(row,w));LifeCoins(row.optInt("points"))
                if(row.optString("completion").isNotBlank())Text(l("完成条件：","Completion: ")+row.optString("completion"))
                row.optJSONObject("time_window")?.let{LifeSmall(it.optString("start")+"–"+it.optString("end"))}
            }},
            confirmButton={if(view?.optJSONObject("plan")?.objects("tasks")?.any{it.optString("id")==row.optString("id")}==true)TextButton(enabled=!busy,onClick={detail=null;editRow(row)}){Text(l("编辑","Edit"))} else TextButton(onClick={detail=null}){Text(l("关闭","Close"))}},
            dismissButton={TextButton(onClick={detail=null;openStats(row)},enabled=!busy){Text(l("统计","Statistics"))}})
    }
    confirm?.let{c->
        AlertDialog(onDismissRequest={if(!busy)confirm=null},title={Text(c.title)},text={Column(verticalArrangement=Arrangement.spacedBy(6.dp)){
            Text(c.body);if(busy)LinearProgressIndicator(Modifier.fillMaxWidth());error?.let{LifeNote(w.error(it))}
        }},confirmButton={TextButton(enabled=!busy,onClick={launchAction{c.operation();confirm=null}}){Text(c.label)}},
            dismissButton={TextButton(enabled=!busy,onClick={confirm=null}){Text(l("取消","Cancel"))}})
    }
    celebration?.let{c->
        val animate=view?.optJSONObject("preferences")?.optBoolean("animation",true)==true
        val size=remember(c){Animatable(if(animate).3f else 1f)}
        LaunchedEffect(c){if(animate){size.animateTo(1.12f,tween(390));size.animateTo(1f,tween(210))}}
        AlertDialog(onDismissRequest={celebration=null},text={
            Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(12.dp)){
                LifeArtwork("trophy",72.dp,Modifier.scale(size.value));Text(l("心愿达成！","Wish fulfilled!"),fontSize=22.sp,fontWeight=FontWeight.Bold)
                Text(c.optString("title"));LifeSmall(l("剩余金币","Remaining coins"));LifeCoins(c.optInt("balance"),true)
            }
        },confirmButton={LifeButton(l("好的","OK"),primary=true,modifier=Modifier.fillMaxWidth()){celebration=null}})
    }
    dateDetail?.let{d->AlertDialog(onDismissRequest={dateDetail=null},title={Text(w.date(d.optString("day")))},
        text={Column{Text(l("有效打卡次数：","Effective check-ins: ")+d.optInt("count"));LifeSmall(when{
            d.isNull("scheduled")->l("历史排期未知","Historical schedule unknown")
            d.optBoolean("scheduled")->l("有安排或历史记录","Scheduled or recorded")
            else->l("未安排","Not scheduled")
        })}},confirmButton={TextButton(onClick={dateDetail=null}){Text(l("关闭","Close"))}})}
    if(discardDialog)AlertDialog(onDismissRequest={discardDialog=false},title={Text(l("放弃未保存的更改？","Discard unsaved changes?"))},
        text={Text(l("已保存的任务、草稿与历史不会受影响。","Saved tasks, drafts and history will not change."))},
        confirmButton={TextButton(onClick={discardDialog=false;discardAndBack()}){Text(l("放弃","Discard"))}},
        dismissButton={TextButton(onClick={discardDialog=false}){Text(l("继续编辑","Keep editing"))}})
    if(draftReloadDialog)AlertDialog(onDismissRequest={draftReloadDialog=false},title={Text(l("重新读取草稿？","Reload draft?"))},
        text={Text(l("未保存的本页编辑将被放弃。","Unsaved edits on this page will be discarded."))},
        confirmButton={TextButton(onClick={draftReloadDialog=false;launchAction{reload();setDraftFromView()}}){Text(l("读取","Reload"))}},
        dismissButton={TextButton(onClick={draftReloadDialog=false}){Text(l("取消","Cancel"))}})
    if(licenseDialog){
        val notice=remember{context.resources.openRawResource(R.raw.life_tabler_notice).bufferedReader().use{it.readText()}}
        AlertDialog(onDismissRequest={licenseDialog=false},title={Text(l("素材许可","Asset licenses"))},
            text={Column(Modifier.heightIn(max=360.dp).verticalScroll(rememberScrollState())){Text(notice,fontSize=12.sp);Text(l("音效：本应用原创短合成音，无第三方音频素材。","Sound: original short synthesized chimes; no third-party audio assets."),fontSize=13.sp)}},
            confirmButton={TextButton(onClick={licenseDialog=false}){Text(l("关闭","Close"))}})
    }
}
