package io.droyagent.app.nativeui.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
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
import io.droyagent.app.nativeui.settings.DataRepositoryState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

private data class LifeConfirmation(val title:String,val body:String,val label:String,val operation:suspend ()->Unit)
private data class CheckedImport(val document:JSONObject,val expectedRevision:Long)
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
    val w=lifeWords();val l=w::r;val colors=LocalLifePalette.current
    val rootPages=LifeUiPolicy.rootPages
    var trail by rememberSaveable(stateSaver=listSaver<List<String>,String>(
        save={ LifeUiPolicy.restorableTrail(it) },restore={ LifeUiPolicy.restorableTrail(it) }
    )) {mutableStateOf(listOf("today"))}
    // Read the live trail even when pop() and go() run before the next composition.
    val page by remember { derivedStateOf { trail.last() } }
    var view by remember {mutableStateOf<JSONObject?>(null)}
    var busy by remember {mutableStateOf(false)}
    var error by remember {mutableStateOf<Int?>(null)}
    var recordKind by rememberSaveable {mutableStateOf("all")}
    var activeTask by remember {mutableStateOf<String?>(null)}
    var activeReward by remember {mutableStateOf<String?>(null)}
    var filterDialog by remember {mutableStateOf(false)} // Shop-only catalog filter.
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
    var historyKind by remember {mutableStateOf<String?>(null)}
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
        closeLayers();error=null
        trail=if(dest in rootPages) listOf(dest) else trail+dest
    }
    fun pop() {
        closeLayers()
        if(trail.size>1)trail=trail.dropLast(1)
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
            catch(e:Exception){error=lifeErrorResource(e)}
            finally{busy=false}
        }
    }
    suspend fun loadHistory(reset:Boolean) {
        val previous=history
        val kind=recordKind
        val request=JSONObject().put("kind",kind).put("limit",50)
        if(!reset) {
            if(kind!=historyKind)return
            val next=previous?.nextOffset()?:return
            request.put("offset",next).put("snapshot",previous.getString("snapshot"))
        }
        try {
            val data=local.history(request)
            history=data;historyKind=kind;entries=if(reset)data.objects("entries") else entries+data.objects("entries")
        } catch(e:NativeApiException) {
            if(e.code!="LIFE_HISTORY_CONFLICT"||reset)throw e
            val data=local.history(JSONObject().put("kind",kind).put("limit",50))
            history=data;historyKind=kind;entries=data.objects("entries")
            notify(l(R.string.life_u_63fa1d65))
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
            val data=local.history(JSONObject().put("kind","check_in").put("task_id",id).put("offset",next)
                .put("snapshot",old.getString("snapshot")).put("limit",50))
            statPage=data;statEntries=statEntries+data.objects("entries")
        }catch(e:NativeApiException) {
            if(e.code!="LIFE_HISTORY_CONFLICT")throw e
            loadStats(weekOffset);notify(l(R.string.life_u_f7076ff6))
        }
    }
    val achievement=rememberLifeAchievementController(local,view?.optJSONObject("preferences"),
        onMutated={reload();history=null;entries=emptyList()},onError={error=lifeErrorResource(it)})
    val inputBlocked=busy||achievement.busy
    fun openRecords(kind:String=recordKind) {
        if(inputBlocked)return
        recordKind=kind;go("records")
        launchAction{loadHistory(true)}
    }
    fun openStats(row:JSONObject) {
        statId=row.optString("id");statData=null;statPage=null;statEntries=emptyList();weekOffset=0
        go("stats");launchAction{loadStats(0)}
    }
    fun openEditor(task:Boolean,original:JSONObject?=null) {
        if(busy||view==null)return
        val p=view?.optJSONObject("plan")
        if(!task&&p==null){notify(l(R.string.life_u_b1552fa1));return}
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
                else local.editTask(e.taskPayload(),e.revision,resetXp=e.resetXp)
            } else local.rewardAction(e.rewardPayload())
            view=result.getJSONObject("view");editor=null;pop();notify(l(R.string.life_u_d44ad77b))
        }
    }
    fun archiveEditor() {
        val e=editor?:return;val original=e.original?:return
        val enabled=original.optBoolean("enabled",true)
        confirm=LifeConfirmation(if(enabled)l(R.string.life_u_c22f19b9) else l(R.string.life_u_bd7a21d1),
            l(R.string.life_u_b1061b91),
            if(enabled)l(R.string.life_u_c6f294d3)else l(R.string.life_u_157d79ca)) {
            val result=if(e.task)local.editTask(normalizedTask(original).put("enabled",!enabled),e.revision)
                else local.rewardAction(JSONObject().put("type",if(enabled)"disable" else "restore").put("reward_id",e.id).put("expectedVersion",e.rewardVersion))
            view=result.getJSONObject("view");editor=null;pop();notify(l(R.string.life_u_81173a3a))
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
        playLifeChime(context,prefs?.optBoolean("sound",true)!=false,reward)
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
                    val msg=w.format(R.string.life_v11_task_change,event.optString("title"),signed(event.optInt("points")),signed(event.optInt("xp")))
                    scope.launch {
                        snackbar.currentSnackbarData?.dismiss()
                        val action=snackbar.showSnackbar(msg,actionLabel=l(R.string.life_u_75df9085),duration=SnackbarDuration.Short)
                        if(action==SnackbarResult.ActionPerformed&&!busy&&retryCheck==null) {
                            launchAction {
                                // Midnight can fall inside a Snackbar. Re-read the plan-local day and
                                // require the original event to still be active in this exact period.
                                val fresh=local.view();view=fresh
                                val row=fresh.objects("rows").firstOrNull{it.optString("id")==taskId}
                                if(row!=null && exactId in row.strings("active_event_ids") &&
                                    LifeUiPolicy.canUndoOnDay(eventDay,fresh.optString("day"),row.optString("repeat"))) {
                                    requestForTask(taskId,"undo",exactId)?.let { undo ->
                                        retryCheck=undo
                                        val res=local.checkIn(undo);view=res.getJSONObject("view");retryCheck=null
                                        notify(if(res.getJSONObject("receipt").optBoolean("changed"))l(R.string.life_u_de27cb76) else l(R.string.life_u_1de502ca))
                                    }
                                } else notify(l(R.string.life_u_5acbc8c1))
                            }
                        }
                    }
                } else notify(l(R.string.life_u_de27cb76))
            } else notify(l(R.string.life_u_1de502ca))
        }
    }
    fun undoRow(row:JSONObject) {
        if(retryCheck!=null){notify(l(R.string.life_u_4ed77d49));return}
        val id=row.optString("id")
        val target=row.strings("active_event_ids").lastOrNull()?:return
        launchAction {
            val fresh=local.view();view=fresh
            val current=fresh.objects("rows").firstOrNull { it.optString("id")==id }
            if(current==null||target !in current.strings("active_event_ids")) {
                notify(l(R.string.life_u_5acbc8c1))
            } else requestForTask(id,"undo",target)?.let { undo ->
                retryCheck=undo
                val response=local.checkIn(undo)
                view=response.getJSONObject("view");retryCheck=null;activeTask=null
                notify(if(response.getJSONObject("receipt").optBoolean("changed"))l(R.string.life_u_de27cb76) else l(R.string.life_u_1de502ca))
            }
        }
    }
    fun clickTask(row:JSONObject) {
        if(row.optBoolean("done")||row.optBoolean("archived")){detail=row;return}
        if(retryCheck!=null){notify(l(R.string.life_u_4ed77d49));return}
        requestForTask(row.optString("id"),"complete")?.let(::executeCheck)
    }
    fun redeemReward(r:JSONObject) {
        val cost=r.optInt("cost")
        val id=UUID.randomUUID().toString()
        val req=JSONObject().put("type","redeem").put("reward_id",r.getString("id"))
            .put("expectedVersion",r.optInt("version",1)).put("expectedCost",cost).put("redemption_id",id)
        confirm=LifeConfirmation(l(R.string.life_u_15f3a7c5),
            r.optString("title")+"\n"+l(R.string.life_u_ee518b73)+cost+"\n"+l(R.string.life_u_c89a5c42)+((view?.optInt("balance")?:0)-cost),
            l(R.string.life_u_b0199bb4)) {
            val result=local.rewardAction(req);val updated=result.getJSONObject("view");view=updated
            activeReward=null
            if(LifeUiPolicy.celebrate(result.getJSONObject("receipt").optBoolean("changed"),"redeem")) {
                feedbackFor(updated,true)
                celebration=JSONObject().put("title",r.optString("title")).put("balance",updated.optInt("balance"))
            }else notify(l(R.string.life_u_dc6ce6cc))
        }
    }
    fun refundReceipt(r:JSONObject) {
        val cost=if(r.has("cost"))r.optInt("cost") else -r.optInt("points")
        val id=r.optString("id");val req=JSONObject().put("type","refund").put("redemption_id",id).put("refund_id",UUID.randomUUID().toString())
        confirm=LifeConfirmation(l(R.string.life_u_3b47aff5),r.optString("title")+"\n"+l(R.string.life_u_2e572525)+r.optString("at")+
            "\n"+l(R.string.life_u_618a47ce)+cost+"\n"+l(R.string.life_u_c15cf86b),
            l(R.string.life_u_982ffc0b)) {
            val result=local.rewardAction(req);view=result.getJSONObject("view");activeReward=null
            if(page=="records")loadHistory(true)
            notify(if(result.getJSONObject("receipt").optBoolean("changed"))l(R.string.life_u_65b38458) else l(R.string.life_u_1de502ca))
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
    suspend fun refreshAfterSync(synced:Boolean=false) {
        // Read only. No check-in, redeem, gift claim or celebration callback here.
        suspend fun read(block:suspend ()->Unit) {
            try { block() } catch(e:CancellationException){throw e} catch(e:Exception){error=lifeErrorResource(e)}
        }
        if(synced) {
            history=null; entries=emptyList(); activeTask=null; activeReward=null
            retryCheck=null; celebration=null
        }
        read { reload() }
        if(synced) {
            read { achievement.refreshAfterRestore() }
            read { loadHistory(true) }
        }
        read { refreshConnection() }
    }
    fun doConfirmSync() {
        val p=syncPreview?:return
        if(!LifeSyncDisplay.canConfirm(p.document,p.reviewedChoices,choices,inputBlocked))return
        // No replay on ambiguous publish; recover only the original durable receipt.
        syncPreview=null;choices=emptyMap();returnToSync()
        launchAction {
            syncResult=null
            try { syncResult=sync.confirm(p) }
            finally {refreshAfterSync(LifeSyncDisplay.successful(syncResult))}
        }
    }
    fun recoverSync() {
        launchAction {
            syncResult=null
            try {syncResult=sync.recover()}
            finally {refreshAfterSync(LifeSyncDisplay.successful(syncResult))}
        }
    }
    fun abandonSync(p:JSONObject) {
        confirm=LifeConfirmation(l(R.string.life_u_377f486d),
            l(R.string.life_u_2ff1b5dd),
            l(R.string.life_u_8d631c70)) {
            syncResult=sync.abandonPending(p.getLong("repo_id"),p.getString("target"),true);refreshAfterSync()
        }
    }
    fun previewRestore() {
        launchAction{restorePreview=sync.previewRestore();go("restore-review")}
    }
    fun restoreLedger() {
        val p=restorePreview?:return
        restorePreview=null;returnToSync()
        launchAction {
            var restored=false
            try {view=sync.confirmRestore(p);restored=true;notify(l(R.string.life_u_b81f7a35))}
            finally {refreshAfterSync(restored)}
        }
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
            notify(l(R.string.life_u_8bfdc448))
        }
    }
    fun saveDraft() {
        launchAction{view=local.requirements(JSONObject(draft));setDraftFromView();notify(l(R.string.life_u_8fbaa744))}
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
        if(inputBlocked)return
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

    LaunchedEffect(Unit){launchAction{
        reload()
        if(page=="records")loadHistory(true)
        if(page=="sync")refreshConnection()
    }}
    val subpage=page !in rootPages
    SideEffect { onSubpageChanged?.invoke(subpage) }
    BackHandler(enabled=subpage||page!="today"||activeTask!=null||activeReward!=null||inputBlocked){navigateBack()}
    val scroll=rememberScrollState()
    LaunchedEffect(page){scroll.scrollTo(0)}
    val v=view
    val plan=v?.optJSONObject("plan")
    val prefs=v?.optJSONObject("preferences")
    val title=when(page) {
        in rootPages->l(R.string.life_v11_life_title)
        in lifeAchievementDestinations->l(lifeAchievementPageTitle(page,achievement.wishEdit!=null))
        "plan"->l(R.string.life_u_da0472c5);"settings"->l(R.string.life_u_0c36fe98);"sync"->l(R.string.life_u_2bc3df8b)
        "requirements"->l(R.string.life_u_50791133);"feedback"->l(R.string.life_u_d03ea3f8)
        "advanced"->l(R.string.life_u_82f80754);"archived"->l(R.string.life_u_e83e7070)
        "stats"->l(R.string.life_u_b0d9e697);"icons"->l(R.string.life_u_892ee2ed)
        "review"->l(R.string.life_u_37eead7d);"restore-review"->l(R.string.life_u_1ca49daa)
        "import-review"->l(R.string.life_u_b445516d)
        "edit-task"->if(editor?.original==null)l(R.string.life_u_c231c20e)else l(R.string.life_u_91cc72b1)
        "edit-reward"->if(editor?.original==null)l(R.string.life_u_7788e3ca)else l(R.string.life_u_de0688cd)
        else->l(R.string.life_u_bc9061b1)
    }
    Box(Modifier.fillMaxSize().background(colors.bg).statusBarsPadding().testTag("native-check-in")) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxWidth().background(colors.bg)) {
                Row(Modifier.fillMaxWidth().padding(horizontal=8.dp).heightIn(min=52.dp),verticalAlignment=Alignment.CenterVertically) {
                    if(subpage)LifeTool("‹",l(R.string.life_u_b1d257a2),!inputBlocked,::navigateBack)
                    Text(title,Modifier.weight(1f).padding(start=4.dp),fontSize=if(subpage)20.sp else 28.sp,fontWeight=FontWeight.SemiBold,maxLines=2,overflow=TextOverflow.Ellipsis)
                    when(page) {
                        "today"->{
                            LifeTool("+",l(R.string.life_u_c231c20e),v!=null&&!busy){openEditor(true)}
                            LifeTool("⚙",l(R.string.life_u_0c36fe98),v!=null&&!inputBlocked){go("settings")}
                        }
                        "shop"->{
                            LifeTool("+",l(R.string.life_u_7788e3ca),v!=null&&!busy){openEditor(false)}
                            LifeTool("▽",l(R.string.life_u_4866918c),v!=null&&!busy){filterDialog=true}
                            LifeTool("⚙",l(R.string.life_u_0c36fe98),v!=null&&!inputBlocked){go("settings")}
                        }
                        "records","achievements"->LifeTool("⚙",l(R.string.life_u_0c36fe98),v!=null&&!inputBlocked){go("settings")}
                        "plan"->LifeTool("↻",l(R.string.life_u_62543bcb),v!=null&&!busy){startSync()}
                        "edit-task","edit-reward"->TextButton(onClick=::saveEditor,enabled=!busy){Text(l(R.string.life_u_db11d3ed))}
                        "sync"->LifeTool("↻",l(R.string.life_u_152c1856),!busy){launchAction{refreshConnection()}}
                    }
                }
                if(!subpage) {
                    Row(Modifier.fillMaxWidth().selectableGroup().padding(horizontal=8.dp),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                        listOf(l(R.string.life_u_82433601),l(R.string.life_a_tab),l(R.string.life_u_c12ab1e5),l(R.string.life_u_aa76e484)).forEachIndexed{i,label->
                            val dest=rootPages[i];val selected=page==dest
                            Column(Modifier.weight(1f).selectable(selected=selected,enabled=!inputBlocked,role=Role.Tab) { if(dest=="records")openRecords() else go(dest) },horizontalAlignment=Alignment.CenterHorizontally) {
                                Box(Modifier.heightIn(min=44.dp),contentAlignment=Alignment.Center) {
                                    Text(label,fontSize=14.sp,fontWeight=if(selected)FontWeight.Bold else FontWeight.Normal,color=if(selected)colors.primary else colors.muted)
                                }
                                Box(Modifier.fillMaxWidth().height(2.dp).background(if(selected)colors.primary else Color.Transparent))
                            }
                        }
                    }
                }
                HorizontalDivider(color=colors.line)
                if(busy)LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(start=16.dp,end=16.dp,top=14.dp,bottom=24.dp),
                verticalArrangement=Arrangement.spacedBy(9.dp)) {
                error?.let{resource->
                    LifeNote(l(resource))
                    if(retryCheck==null)TextButton(enabled=!busy,onClick={launchAction{
                        reload();if(page=="records")loadHistory(true);if(page=="stats")loadStats(weekOffset);if(page=="sync")refreshConnection()
                    }}){Text(l(R.string.life_u_1a917b31))}
                }
                if(!busy)retryCheck?.let{req->
                    LifeNote(l(R.string.life_u_8e5143ad))
                    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                        LifeButton(l(R.string.life_u_698ba73f),!busy,modifier=Modifier.weight(1f)){executeCheck(req)}
                        LifeButton(l(R.string.life_u_a9b1bab6),!busy,modifier=Modifier.weight(1f)){launchAction{reload();retryCheck=null}}
                    }
                }
                if(v==null) {
                    if(!busy)LifeButton(l(R.string.life_u_ea4c8c55),primary=true,modifier=Modifier.fillMaxWidth()){launchAction{reload()}}
                } else when(page) {
                    "today"->LifeTodayPage(v,activeTask,busy,onShop={go("shop")},onClose=::closeLayers,
                        onTask=::clickTask,onLong={activeTask=if(activeTask==it)null else it},onEdit=::editRow,onStats=::openStats,onUndo=::undoRow)
                    "shop"->LifeShopPage(v,activeReward,busy,onOpen={activeReward=it},onRecords={openRecords("redeem")},
                        onEdit={openEditor(false,it)},onRedeem=::redeemReward,onRefund=::refundReceipt)
                    "records"->LifeRecordsPage(history,entries,recordKind,historyKind,busy,onSelect=::openRecords,
                        onMore={launchAction{loadHistory(false)}},onReload={launchAction{loadHistory(true)}},onRefund=::refundReceipt)
                    in lifeAchievementDestinations->LifeAchievementDestination(page,achievement,::go,::pop,System.identityHashCode(v))
                    "plan"->{
                        if(plan==null){
                            LifeNote(l(R.string.life_u_924ec20e))
                            LifeButton(l(R.string.life_u_30c562fd),!busy,modifier=Modifier.fillMaxWidth()){openEditor(true)}
                        }else{
                            LifePanel {
                                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                                    Text(plan.optString("title"),Modifier.weight(1f),fontWeight=FontWeight.SemiBold,fontSize=17.sp)
                                    LifeSmall(l(R.string.life_u_403a8ca2)+" "+plan.optLong("revision"))
                                }
                                LifeSmall(plan.optString("start_date")+" — "+plan.optString("end_date"))
                                LifeSmall(plan.optString("zone"))
                                val day=v.textOrNull("day")
                                LifeSmall(if(day!=null&&day>=plan.optString("start_date")&&day<=plan.optString("end_date"))l(R.string.life_u_8697a898)else l(R.string.life_u_4bd494ed))
                                if(plan.optBoolean("sample"))LifeSmall(l(R.string.life_u_92022371))
                                LifeButton(l(R.string.life_u_53520fa5),!busy,modifier=Modifier.fillMaxWidth()){startSync()}
                            }
                            plan.objects("goals").forEach{g->
                                LifeHeading(l(R.string.life_u_d0f493f2)+g.optString("title"))
                                LifePanel{
                                    Text(g.optString("description"),fontSize=14.sp)
                                    plan.objects("tasks").filter{it.optString("goal_id")==g.optString("id")}.forEach{t->
                                        LifeRow(t.optString("title"),lifeTaskRule(t,w),t.optString("completion")+
                                            if(t.optBoolean("enabled",true))"" else l(R.string.life_u_a5367353),!busy){detail=t}
                                    }
                                }
                            }
                        }
                        LifeButton(l(R.string.life_u_63e7ea02),!busy,modifier=Modifier.fillMaxWidth(),onClick=::openRequirements)
                        LifeButton(l(R.string.life_u_0f77ae6e),!busy,modifier=Modifier.fillMaxWidth()){go("advanced")}
                    }
                    "edit-task","edit-reward"->editor?.let {LifeEditorPage(it,busy,onIcons={go("icons")},onArchive=::archiveEditor)}
                    "icons"->editor?.let{e->LifeIconPicker(e.icon){key->e.icon=key;pop()}}
                    "stats"->{
                        val data=statData
                        if(data!=null){
                        LifeStatsPage(data,statEntries,busy,weekOffset,{offset->launchAction{loadStats(offset)}},{dateDetail=it},
                            {launchAction{loadMoreStats()}},statPage?.nextOffset()!=null)
                    } else if(!busy)LifeButton(l(R.string.life_u_d91dc707),modifier=Modifier.fillMaxWidth()){launchAction{loadStats(weekOffset)}}
                    }
                    "settings"->{
                        LifeHeading(l(R.string.life_u_8edde39d))
                        LifePanel {
                            LifeRow(l(R.string.life_u_da0472c5),plan?.let{l(R.string.life_u_4b9b6d5c)+" "+it.optLong("revision")}.orEmpty(),enabled=!busy){go("plan")}
                            LifeRow(l(R.string.life_u_2bc3df8b),enabled=!busy,onClick=::openSync)
                            LifeRow(l(R.string.life_u_50791133),enabled=!busy,onClick=::openRequirements)
                        }
                        val settings=v.optJSONObject("settings")
                        val profiles=v.objects("companions")
                        val selected=settings?.strings("companion_ids")?.filter{id->profiles.any{it.optString("id")==id}}?.toSet().orEmpty()
                        val enabled=settings?.optBoolean("enabled")==true
                        val hookReady=v.optBoolean("hook_ready")
                        LifeHeading(l(R.string.life_u_4a64cb29))
                        LifePanel {
                            LifeToggle(l(R.string.life_u_92e12f3b),enabled,!busy&&(enabled||hookReady&&selected.isNotEmpty())){updatePartners(selected,it)}
                            if(!hookReady)LifeNote(l(R.string.life_u_3e924771))
                            if(profiles.isEmpty())LifeSmall(l(R.string.life_u_0eef453d))
                            profiles.forEach{p->
                                val id=p.getString("id")
                                Row(Modifier.fillMaxWidth().heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically){
                                    Checkbox(id in selected,{checked->updatePartners(if(checked)selected+id else selected-id,enabled)},enabled=!busy,
                                        modifier=Modifier.testTag("life-notify-"+id))
                                    Column(Modifier.weight(1f)){Text(p.optString("name"));if(!p.optBoolean("proactive"))LifeSmall(l(R.string.life_u_1d415491))}
                                }
                            }
                            LifeSmall(l(R.string.life_u_3911e97e))
                        }
                        LifeHeading(l(R.string.life_u_b7f71ffd))
                        LifePanel {
                            LifeToggle(l(R.string.life_u_37d92571),prefs?.optBoolean("sound",true)==true,prefs!=null&&!busy){savePreference("sound",it)}
                            LifeToggle(l(R.string.life_u_044721dd),prefs?.optBoolean("haptic",true)==true,prefs!=null&&!busy){savePreference("haptic",it)}
                            LifeToggle(l(R.string.life_u_00da4b2b),prefs?.optBoolean("animation",true)==true,prefs!=null&&!busy){savePreference("animation",it)}
                            LifeSmall(l(R.string.life_u_aa3fa138))
                        }
                        LifeHeading(l(R.string.life_u_99c4e463))
                        LifePanel {
                            LifeRow(l(R.string.life_u_85a55622),enabled=!busy){launchAction{reload();retryCheck=null;notify(l(R.string.life_u_ca5fccb4))}}
                            LifeRow(l(R.string.life_u_9a8b0319),enabled=!busy){go("archived")}
                            LifeRow(l(R.string.life_u_cd4cfa84),enabled=!busy){go("advanced")}
                            LifeRow(l(R.string.life_u_9833e57c),enabled=!busy){licenseDialog=true}
                        }
                    }
                    "archived"->{
                        LifeHeading(l(R.string.life_u_760dbf43))
                        val tasks=plan?.objects("tasks").orEmpty().filterNot{it.optBoolean("enabled",true)}
                        if(tasks.isEmpty())LifeNote(l(R.string.life_u_c3952e36))
                        tasks.forEach{t->LifePanel{LifeRow(t.optString("title"),enabled=!busy){openEditor(true,t)}}}
                        LifeHeading(l(R.string.life_u_910ccc06))
                        val archived=v.objects("archived_rewards")
                        if(archived.isEmpty())LifeNote(l(R.string.life_u_5dc198c1))
                        archived.forEach{r->LifePanel{
                            Row(verticalAlignment=Alignment.CenterVertically){
                                LifeArtwork(r.optString("icon"),36.dp)
                                Column(Modifier.weight(1f).padding(horizontal=8.dp)){Text(r.optString("title"));LifeCoins(r.optInt("cost"))}
                                LifeTool("⋯",l(R.string.life_u_24dfbf6c),!busy){openEditor(false,r)}
                                LifeButton(l(R.string.life_u_157d79ca),!busy){
                                    confirm=LifeConfirmation(l(R.string.life_u_d9bb7f23),r.optString("title"),l(R.string.life_u_69f2e250)){
                                        view=local.rewardAction(JSONObject().put("type","restore").put("reward_id",r.getString("id")).put("expectedVersion",r.optInt("version",1))).getJSONObject("view")
                                    }
                                }
                            }
                            r.optJSONObject("latest_redemption")?.let{receipt->TextButton(enabled=!busy,onClick={refundReceipt(receipt)}){Text(l(R.string.life_u_8cd26004))}}
                        }}
                    }
                    "sync"->{
                        syncResult?.let{result->
                            LifePanel{Text(when(result.optString("status")){
                                "success"->l(R.string.life_u_c66adbd8);"partial"->l(R.string.life_u_cb708218);"unknown"->l(R.string.life_u_ea614756);else->l(R.string.life_u_c962f5f8)
                            },fontWeight=FontWeight.SemiBold);if(LifeSyncDisplay.restored(result))LifeNote(l(R.string.life_v11_restored))
                                result.textOrNull("reason")?.let{LifeNote(w.syncReason(it))}
                                result.optJSONObject("items")?.let{items->listOf("plan","requirements","feedback","ledger").forEach{key->
                                    items.optJSONObject(key)?.let{LifeSmall(w.documentName(key)+" · "+w.syncAction(it.optString("action")))}
                                }}
                            }
                        }
                        LifeSyncPage(connection,plan!=null,busy,onStatus={launchAction{refreshConnection()}},onOpenSettings=onOpenDataSettings,
                            onSync={startSync()},onRecover=::recoverSync,onAbandon=::abandonSync,onAdvanced={go("advanced")},
                            onRequirements=::openRequirements,onFeedback={lastFeedback=null;go("feedback")},onScope={startSync(it)},onRestore=::previewRestore)
                    }
                    "review"->syncPreview?.let{p->LifeSyncReview(p,busy,choices,{key,value->choices=choices+(key to value)},
                        {launchAction{previewSync(syncScope,choices)}},::doConfirmSync,::navigateBack)}
                    "restore-review"->restorePreview?.let{p->
                        LifePanel{Text(p.repository,fontWeight=FontWeight.SemiBold);LifeSmall(p.file.path)
                            LifeNote(l(R.string.life_u_54e1c767))
                            LifeSmall(l(R.string.life_u_be2c58b6)+p.balance)
                            LifeDocumentSummary("ledger",p.document)}
                        LifeButton(l(R.string.life_u_a3d5c14c),!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::restoreLedger)
                        TextButton(onClick=::navigateBack,enabled=!busy){Text(l(R.string.life_u_e2f391e7))}
                    }
                    "requirements"->{
                        LifeNote(l(R.string.life_u_3de6ca61))
                        val doc=remember(draft){runCatching{JSONObject(draft)}.getOrNull()}
                        LifePanel {
                            Text(l(R.string.life_u_0220309c),fontWeight=FontWeight.SemiBold)
                            if(doc!=null)LifeDocumentSummary("requirements",doc)else LifeSmall(if(draft.isBlank())l(R.string.life_u_cc40b17d)else l(R.string.life_u_1a7c1a39))
                            TextButton(onClick={rawDraft=!rawDraft}){Text(l(R.string.life_u_69c52d27)+" "+if(rawDraft)"▴" else "▾")}
                            if(rawDraft)LifeField("requirements.json",draft,{draft=it},!busy,true,262144)
                            if(draft.isBlank())LifeButton(l(R.string.life_u_74b74dea),!busy,modifier=Modifier.fillMaxWidth()){
                                draft=JSONObject().put("schema_version",1).put("revision",1).put("sample",plan?.optBoolean("sample")==true)
                                    .put("updated_at",Instant.now().toString()).put("goals",JSONArray()).put("constraints",JSONArray()).toString(2);rawDraft=true
                            }
                            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(6.dp)){
                                LifeButton(l(R.string.life_u_4f12d9b7),!busy,modifier=Modifier.weight(1f)){
                                    if(draft!=draftBaseline)draftReloadDialog=true else launchAction{reload();setDraftFromView()}
                                }
                                LifeButton(l(R.string.life_u_fbb8591e),!busy&&doc!=null,modifier=Modifier.weight(1f),onClick=::saveDraft)
                            }
                            LifeButton(if(draft!=draftBaseline)l(R.string.life_u_8d31e48c)else l(R.string.life_u_66b800d8),
                                !busy&&doc!=null,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::previewDraftUpload)
                        }
                    }
                    "feedback"->{
                        LifePanel{Text(l(R.string.life_u_d03ea3f8),fontWeight=FontWeight.SemiBold);LifeCoins(v.optInt("points"),true)
                            LifeSmall(l(R.string.life_u_cc7cec6f))
                            LifeButton(l(R.string.life_u_a7a7a4a3),!busy&&plan!=null,modifier=Modifier.fillMaxWidth()){
                                launchAction{val doc=local.feedback(1);lastFeedback=doc;clipboard.setText(AnnotatedString(doc.toString(2)));notify(l(R.string.life_u_0efa2232))}
                            }
                            lastFeedback?.let{LifeRawDocument(l(R.string.life_u_5379bd2c),it)}
                            LifeButton(l(R.string.life_u_deed5756),!busy&&plan!=null,primary=true,modifier=Modifier.fillMaxWidth()){startSync("feedback")}
                        }
                    }
                    "advanced"->{
                        LifeNote(l(R.string.life_u_49582491))
                        LifePanel{LifeField("plan.json",paste,{paste=it},!busy,true,262144)
                            LifeButton(l(R.string.life_u_9ae53621),!busy&&paste.isNotBlank(),primary=true,modifier=Modifier.fillMaxWidth(),onClick=::manualPreview)}
                    }
                    "import-review"->importPreview?.let{p->
                        LifePanel{LifeDocumentSummary("plan",p.document);LifeRawDocument(l(R.string.life_u_844b51aa),p.document)}
                        LifeNote(l(R.string.life_u_cc124464))
                        LifeButton(l(R.string.life_u_5ec455d1),!busy,primary=true,modifier=Modifier.fillMaxWidth(),onClick=::confirmImport)
                        TextButton(onClick=::navigateBack,enabled=!busy){Text(l(R.string.life_u_e2f391e7))}
                    }
                }
            }
        }
        SnackbarHost(snackbar,Modifier.align(Alignment.BottomCenter).padding(12.dp))
    }
    if(filterDialog&&page=="shop")AlertDialog(onDismissRequest={filterDialog=false},title={Text(l(R.string.life_u_4866918c))},text={
        Column {
            LifeRow(l(R.string.life_u_e3196bae)){filterDialog=false;activeReward=null}
            LifeRow(l(R.string.life_u_910ccc06)){filterDialog=false;go("archived")}
        }
    },confirmButton={TextButton(onClick={filterDialog=false}){Text(l(R.string.life_u_2bb2cb1d))}})
    detail?.let{row->
        AlertDialog(onDismissRequest={detail=null},title={Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)){LifeArtwork(row.optString("icon","task"),34.dp);Text(row.optString("title"))}},
            text={Column(Modifier.heightIn(max=360.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(6.dp)){
                Text(row.optString("description"));LifeSmall(lifeTaskRule(row,w));LifeCoins(row.optInt("points"));LifeSmall(w.format(R.string.life_v11_detail_xp,row.optInt("xp",row.optInt("points")*10)))
                if(row.optString("completion").isNotBlank())Text(l(R.string.life_u_564bbefc)+row.optString("completion"))
                row.optJSONObject("time_window")?.let{LifeSmall(it.optString("start")+"–"+it.optString("end"))}
            }},
            confirmButton={if(view?.optJSONObject("plan")?.objects("tasks")?.any{it.optString("id")==row.optString("id")}==true)TextButton(enabled=!busy,onClick={detail=null;editRow(row)}){Text(l(R.string.life_u_24dfbf6c))} else TextButton(onClick={detail=null}){Text(l(R.string.life_u_2bb2cb1d))}},
            dismissButton={TextButton(onClick={detail=null;openStats(row)},enabled=!busy){Text(l(R.string.life_u_c7df90e4))}})
    }
    confirm?.let{c->
        AlertDialog(onDismissRequest={if(!busy)confirm=null},title={Text(c.title)},text={Column(verticalArrangement=Arrangement.spacedBy(6.dp)){
            Text(c.body);if(busy)LinearProgressIndicator(Modifier.fillMaxWidth());error?.let{LifeNote(l(it))}
        }},confirmButton={TextButton(enabled=!busy,onClick={launchAction{c.operation();confirm=null}}){Text(c.label)}},
            dismissButton={TextButton(enabled=!busy,onClick={confirm=null}){Text(l(R.string.life_u_e2f391e7))}})
    }
    celebration?.let{c->
        val animate=view?.optJSONObject("preferences")?.optBoolean("animation",true)==true
        val size=remember(c){Animatable(if(animate).3f else 1f)}
        LaunchedEffect(c){if(animate){size.animateTo(1.12f,tween(390));size.animateTo(1f,tween(210))}}
        AlertDialog(onDismissRequest={celebration=null},text={
            Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(12.dp)){
                LifeArtwork("trophy",72.dp,Modifier.scale(size.value));Text(l(R.string.life_u_2564a203),fontSize=22.sp,fontWeight=FontWeight.Bold)
                Text(c.optString("title"));LifeSmall(l(R.string.life_u_a731a273));LifeCoins(c.optInt("balance"),true)
            }
        },confirmButton={LifeButton(l(R.string.life_u_f8ef3eb6),primary=true,modifier=Modifier.fillMaxWidth()){celebration=null}})
    }
    dateDetail?.let{d->AlertDialog(onDismissRequest={dateDetail=null},title={Text(w.date(d.optString("day")))},
        text={Column{Text(l(R.string.life_u_c56732b7)+d.optInt("count"));LifeSmall(when{
            d.isNull("scheduled")->l(R.string.life_u_fafcc82c)
            d.optBoolean("scheduled")->l(R.string.life_u_8515e0bc)
            else->l(R.string.life_u_3a65493c)
        })}},confirmButton={TextButton(onClick={dateDetail=null}){Text(l(R.string.life_u_2bb2cb1d))}})}
    if(discardDialog)AlertDialog(onDismissRequest={discardDialog=false},title={Text(l(R.string.life_u_de014055))},
        text={Text(l(R.string.life_u_34c80b8e))},
        confirmButton={TextButton(onClick={discardDialog=false;discardAndBack()}){Text(l(R.string.life_u_fea26394))}},
        dismissButton={TextButton(onClick={discardDialog=false}){Text(l(R.string.life_u_5b3fb5d5))}})
    if(draftReloadDialog)AlertDialog(onDismissRequest={draftReloadDialog=false},title={Text(l(R.string.life_u_3ce187e5))},
        text={Text(l(R.string.life_u_a60dc679))},
        confirmButton={TextButton(onClick={draftReloadDialog=false;launchAction{reload();setDraftFromView()}}){Text(l(R.string.life_u_f16e5f71))}},
        dismissButton={TextButton(onClick={draftReloadDialog=false}){Text(l(R.string.life_u_e2f391e7))}})
    if(licenseDialog){
        val notice=remember{context.resources.openRawResource(R.raw.life_tabler_notice).bufferedReader().use{it.readText()}}
        AlertDialog(onDismissRequest={licenseDialog=false},title={Text(l(R.string.life_u_3aef3b90))},
            text={Column(Modifier.heightIn(max=360.dp).verticalScroll(rememberScrollState())){Text(notice,fontSize=12.sp);Text(l(R.string.life_u_1f7b0eec),fontSize=13.sp)}},
            confirmButton={TextButton(onClick={licenseDialog=false}){Text(l(R.string.life_u_2bb2cb1d))}})
    }
}
