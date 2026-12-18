package io.droyagent.app.nativeui.personastage

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import io.droyagent.app.NativeRuntimeHost
import io.droyagent.app.R
import io.droyagent.app.nativeui.companion.data.NativeCompanionClient
import io.droyagent.app.nativeui.companion.data.NativeCompanionState
import io.droyagent.app.nativeui.companion.maintenance.NativeCompanionWriteBarrier
import io.droyagent.app.nativeui.data.NativeTransportEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.collect
import java.time.Instant
import java.time.ZoneId

/**
 * Independent read-only route. Selection is local to this route, never selectCompanion.
 * V3.1 life data will be supplied atomically by I in StageReader, not by simulated fallback.
 * Network errors and owner changes fail closed; do not retain a persistent cache.
 */
@Composable internal fun PersonaStageRoute(
    initialId:String,state:NativeCompanionState,onBack:()->Unit,
    avatar:@Composable (StagePerson,Dp)->Unit,
    animationAllowed:Boolean=true,source:StageSource?=null,cache:StageCache?=null,
    onOpenCircleHistory:(String,String?)->Unit={_,_->}
){
    val context=LocalContext.current
    val api=remember(context.applicationContext){NativeCompanionClient(context.applicationContext.assets)}
    val defaultReader=remember(api){StageReader(api)}
    val reader=source?:defaultReader
    var selected by rememberSaveable(initialId){mutableStateOf(initialId)}
    val people=state.companions.filterNot{it.hidden&&it.id!=selected}.map{StagePerson(it.id,it.name,it.avatarUrl)}
    val person=people.firstOrNull{it.id==selected}
    val life=LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val resumed=life.value.isAtLeast(Lifecycle.State.RESUMED)
    val guard by NativeCompanionWriteBarrier.imageAccess.collectAsState()
    val access=StagePolicy.access(state.runtime.ready,person!=null,guard.frozen,resumed)
    val available=access!=StageAccess.Unavailable
    val ready=access==StageAccess.Observing
    var generation by remember(selected){mutableLongStateOf(0)}
    var connected by remember(selected){mutableStateOf(false)}
    var raw by remember(selected){mutableStateOf(if(available)cache?.peek(selected) else null)}
    var loading by remember(selected){mutableStateOf(true)}
    var now by remember{mutableStateOf(Instant.now())}
    var kind by remember(selected){mutableStateOf<String?>(null)}
    var changes by remember(selected){mutableStateOf<StageHistory?>(null)}
    var paging by remember(selected){mutableStateOf(false)}
    var pageRequest by remember(selected){mutableIntStateOf(0)}
    var cursor by remember(selected){mutableStateOf<String?>(null)}
    var timelineKind by remember(selected){mutableStateOf<String?>(null)}
    var timelineCursor by remember(selected){mutableStateOf<String?>(null)}
    var timelinePage by remember(selected){mutableStateOf<StageHistory?>(null)}
    var timelineRequest by remember(selected){mutableIntStateOf(0)}
    var timelineLoading by remember(selected){mutableStateOf(false)}
    val zone=ZoneId.systemDefault()
    fun clearSnapshot(){
        loading=true;raw=null;changes=null;cursor=null;timelinePage=null;timelineCursor=null;generation+=1
    }
    DisposableEffect(selected,cache) {
        val unsubscribe=cache?.onInvalidation(selected){clearSnapshot()}
        onDispose { unsubscribe?.invoke() }
    }
    fun invalidate(){
        if(cache==null)clearSnapshot() else cache.invalidate(selected)
    }
    LaunchedEffect(selected,available){
        if(!available)invalidate()
    }
    // UI only ticks for expiry and freshness; this never triggers IO or simulation.
    LaunchedEffect(resumed){while(resumed){now=Instant.now();delay(1000)}}
    LaunchedEffect(selected,ready){
        if(!ready){connected=false;return@LaunchedEffect}
        // Follow the existing authenticated companion SSE; no independent heartbeat.
        var reconnect = false
        while(ready){
        try{
            api.events().collect{event->
                when(event){
                    NativeTransportEvent.Opened->{connected=true;if(reconnect){reconnect=false;invalidate()}}
                    is NativeTransportEvent.Frame->{
                        val frame=event.value
                        val id=frame.optString("companionId")
                        val type=frame.optString("kind",frame.optString("type"))
                        if(type=="circle") generation++
                        else if(id==selected||id.isBlank()) {
                            // A status update changes the activity badge, not the owner.
                            if(type=="status") generation++
                            else if(type in setOf("affect","profile","restore","purge","memory","deleted","persona-life"))invalidate()
                        }
                    }
                }
            }
        }catch(e:CancellationException){throw e}
        catch(_:Exception){ /* reconnect only; no model wake */ }
        finally {connected=false;reconnect=true;if(kotlinx.coroutines.currentCoroutineContext().isActive)invalidate()}
        delay(1000)
        }
    }
    LaunchedEffect(selected,ready,generation){
        if(!ready)return@LaunchedEffect
        loading=true
        val request=StageRequest(selected,generation)
        val connection=NativeRuntimeHost.connection()
        val ticket=cache?.begin(request.personaId)
        try{
            val result=reader.read(request.personaId)
            if(isActive&&connection!=null&&connection.isCurrent()&&StagePolicy.accepts(request,StageRequest(selected,generation),result)
                && (raw?.incarnation!=result.incarnation || result.revision >= (raw?.revision ?: 0))){
                if(ticket!=null && !cache.put(ticket,result))return@LaunchedEffect
                if(raw?.incarnation!=result.incarnation || raw?.revision!=result.revision){changes=null;timelinePage=null}
                raw=result;now=Instant.now()
                if(kind!=null){cursor=null;pageRequest++}
                if(timelineKind!=null){timelineCursor=null;timelineRequest++}
            } else if(isActive&&request==StageRequest(selected,generation)){raw=null;if(ticket!=null)cache.discard(ticket)}
        }catch(e:CancellationException){throw e}
        catch(_:Exception){if(request==StageRequest(selected,generation)){raw=null;changes=null;if(ticket!=null)cache.discard(ticket)}}
        finally{if(isActive&&request==StageRequest(selected,generation))loading=false}
    }
    LaunchedEffect(selected,ready,connected,generation,kind,pageRequest){
        val view=raw?:return@LaunchedEffect
        val k=kind?:return@LaunchedEffect
        if(!ready||!connected||view.valid !in setOf("valid","not_recorded")||view.freshness!="live")return@LaunchedEffect
        val request=StageRequest(selected,generation)
        val connection=NativeRuntimeHost.connection()
        val requestedCursor=cursor
        paging=true
        try{
            val result=reader.changes(view,if(k=="mood")"all" else k,requestedCursor)
            if(connected&&connection!=null&&connection.isCurrent()&&request==StageRequest(selected,generation)&&kind==k){
                if(result.revision!=view.revision){invalidate()}
                else changes=StagePolicy.merge(changes?:StageHistory(),result.history,result.reset||requestedCursor==null)
            }
        }catch(e:CancellationException){throw e}
        catch(_:Exception){if(request==StageRequest(selected,generation))changes=null}
        finally{paging=false}
    }
    LaunchedEffect(selected,ready,connected,generation,timelineKind,timelineRequest){
        val view=raw?:return@LaunchedEffect
        val k=timelineKind?:return@LaunchedEffect
        if(!ready||!connected||view.valid!="valid"||view.freshness!="live")return@LaunchedEffect
        val request=StageRequest(selected,generation);val connection=NativeRuntimeHost.connection();val requested=timelineCursor
        timelineLoading=true
        try{
            val result=reader.timeline(view,k,requested)
            if(connection!=null&&connection.isCurrent()&&request==StageRequest(selected,generation)&&timelineKind==k){
                if(result!=null&&result.revision!=view.revision)invalidate()
                else if(result!=null)timelinePage=StagePolicy.merge(timelinePage?:StageHistory(),result.history,result.reset||requested==null)
            }
        }catch(e:CancellationException){throw e}
        catch(_:Exception){if(request==StageRequest(selected,generation))timelinePage=null}
        finally{timelineLoading=false}
    }
    if(person==null){
        Column(Modifier.fillMaxSize().statusBarsPadding().padding(16.dp),horizontalAlignment=Alignment.CenterHorizontally){
            TextButton(onClick=onBack){Text(stringResource(R.string.stage_back))}
            Text(stringResource(R.string.stage_unavailable))
        }
    }else{
        val view=raw?.takeIf{available&&it.personaId==selected}?.let{StagePolicy.safe(it,now)}
        PersonaStageScreen(person,people,view,zone,avatar,
            onSelect={if(it!=selected&&people.any{p->p.id==it}){selected=it;kind=null;timelineKind=null}},
            onBack=onBack,changes=changes.takeIf{view?.valid=="valid"&&view.freshness=="live"&&!view.clockUncertain},
            loading=(available && view==null && loading)||paging||timelineLoading,
            detailTimeline=timelinePage.takeIf{view?.valid=="valid"&&view.freshness=="live"&&!view.clockUncertain},
            onTimelineFilter={timelineKind=it;timelineCursor=null;timelinePage=null;timelineRequest++},
            onMoreTimeline={(timelinePage?:view?.timeline)?.nextCursor?.let{timelineCursor=it;timelineRequest++}},
            onChangesFilter={kind=it;cursor=null;changes=null;pageRequest++},
            onMoreChanges={changes?.nextCursor?.let{cursor=it;pageRequest++}},
            onRefresh={invalidate()},animationAllowed=animationAllowed,
            onOpenCircleHistory={postId->onOpenCircleHistory(selected,postId)})
    }
}
