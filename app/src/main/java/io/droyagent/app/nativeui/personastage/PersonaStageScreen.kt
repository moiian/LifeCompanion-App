package io.droyagent.app.nativeui.personastage

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import io.droyagent.app.R
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal data class StagePalette(val bg:Color,val paper:Color,val ink:Color,val muted:Color,val line:Color,
    val accent:Color,val soft:Color,val hero:Color,val hero2:Color,val scene:Color,val art:Color,val mood:Color,val moodBg:Color,val dark:Boolean)
private fun c(n:Long)=Color(n)
private fun palette(dark:Boolean,key:String?,night:Boolean):StagePalette {
    val b=if(dark)StagePalette(c(0xff182321),c(0xff23312e),c(0xffe6eee8),c(0xffa4b6ad),c(0xff354640),c(0xff9acbb1),c(0xff304c40),c(0xff483e32),c(0xff302e29),c(0xff78604a),c(0xffc79572),c(0xffefc17c),c(0xff53442d),true)
    else StagePalette(c(0xfff4f5f1),Color.White,c(0xff263733),c(0xff6a7770),c(0xffe5e9e3),c(0xff427664),c(0xffe6f0e8),c(0xfff5e8d3),c(0xfff9f3e8),c(0xffe2c7a0),c(0xffad805c),c(0xffb8752d),c(0xfffff3d9),false)
    return when {
        night -> b.copy(hero=c(0xff8497b3).copy(alpha=.32f),hero2=c(0xff7589a1).copy(alpha=.15f),scene=c(0xff9eadd1),art=c(0xffa0a7cf))
        key in setOf("low_quiet","tense_uneasy") -> if(dark)b.copy(hero=c(0xff3a3e54),hero2=c(0xff2c303f),scene=c(0xff515a76),art=c(0xffc6a9ce),mood=c(0xffe1b5d5),moodBg=c(0xff503d4f)) else b.copy(hero=c(0xffe1e6f1),hero2=c(0xfff0f0f7),scene=c(0xffc3c8de),art=c(0xff9a83a2),mood=c(0xff86627f),moodBg=c(0xfff3e8ef))
        key!="warm_lively" -> if(dark)b.copy(hero=c(0xff304b3c),hero2=c(0xff283d32),scene=c(0xff4d6a55),art=c(0xffafbb81),mood=c(0xffa3d5b7),moodBg=c(0xff345242)) else b.copy(hero=c(0xffdcebe3),hero2=c(0xffeef4e9),scene=c(0xffb8d0bd),art=c(0xffa5ad79),mood=c(0xff477b62),moodBg=c(0xffe5f1e7))
        else -> b
    }
}
private val LocalStage=staticCompositionLocalOf{palette(false,null,false)}
@Composable private fun word(id:Int)=stringResource(id)
@Composable private fun pageTitle(p:StagePage)=word(when(p){
    StagePage.HOME->R.string.stage_home;StagePage.MOOD->R.string.stage_mood;StagePage.FOCUS->R.string.stage_focus
    StagePage.LIFE->R.string.stage_life_now;StagePage.ACTUAL->R.string.stage_actual;StagePage.SIGNATURE->R.string.stage_signature
    StagePage.RELATION->R.string.stage_relation;StagePage.GROWTH->R.string.stage_growth
    StagePage.CHANGES->R.string.stage_changes;StagePage.HISTORY->R.string.stage_history
})
@Composable private fun emotionName(key:String)=word(when(key){
    "joy"->R.string.stage_joy;"warmth"->R.string.stage_warmth;"sadness"->R.string.stage_sadness;"selfBlame"->R.string.stage_self_blame
    "irritation"->R.string.stage_irritation;"anxiety"->R.string.stage_anxiety;"shyness"->R.string.stage_shyness;else->R.string.stage_unknown
})
@Composable private fun axisName(key:String)=when(key){
    "affection"->word(R.string.stage_affection);"intimacy"->word(R.string.stage_intimacy);"trust"->word(R.string.stage_trust);else->key
}
@Composable private fun semantic(key:String)=when(key){
    "familiar"->word(R.string.stage_familiar);"warming"->word(R.string.stage_warming);"steady"->word(R.string.stage_steady)
    "distant"->word(R.string.stage_distant);"warm"->word(R.string.stage_warm);"deep"->word(R.string.stage_deep)
    "guarded"->word(R.string.stage_guarded);"opening"->word(R.string.stage_opening);"close"->word(R.string.stage_close_relation)
    "trusted_close"->word(R.string.stage_trusted_close);"cautious"->word(R.string.stage_cautious);"reliable"->word(R.string.stage_reliable);"firm"->word(R.string.stage_firm)
    else->key
}
@Composable private fun activityLabel(a:StageActivity):String {
    if(a.label.isNotBlank())return a.label
    return word(when(a.status){
        "queued"->R.string.stage_queued;"draining"->R.string.stage_draining;"idle"->R.string.stage_idle;"unknown"->R.string.stage_unknown
        else->when(a.kind){"planner","replyer"->R.string.stage_reply;"maintenance"->R.string.stage_maintenance;"work"->R.string.stage_work;"scheduled_persona"->R.string.stage_scheduled;else->R.string.stage_unknown}
    })
}
private fun date(t:String?,zone:ZoneId,pattern:String,locale:Locale):String =
    StagePolicy.time(t)?.let{DateTimeFormatter.ofPattern(pattern,locale).withZone(zone).format(it)}?:"—"
@Composable private fun stamp(t:String?,zone:ZoneId,pattern:String="MM-dd HH:mm"):String =
    date(t,zone,pattern,LocalConfiguration.current.locales[0])
@Composable private fun notice(v:StageView?):String?=when{
    v==null->word(R.string.stage_unavailable)
    v.clockUncertain->word(R.string.stage_clock)
    v.valid=="restoring"->word(R.string.stage_restoring)
    v.valid=="dirty"->word(R.string.stage_dirty)
    v.valid=="disabled"->word(R.string.stage_disabled)
    v.valid=="unavailable"->word(R.string.stage_unavailable)
    v.freshness!="live"->word(R.string.stage_stale)
    v.valid=="not_recorded"->word(R.string.stage_empty)
    else->null
}
@Composable private fun Small(text:String,modifier:Modifier=Modifier){Text(text,modifier,color=LocalStage.current.muted,fontSize=11.sp)}
@Composable private fun CardBox(content:@Composable ColumnScope.()->Unit){
    val p=LocalStage.current
    Column(Modifier.fillMaxWidth().shadow(if(p.dark)0.dp else 2.dp,RoundedCornerShape(18.dp)).background(p.paper,RoundedCornerShape(18.dp)).padding(15.dp),verticalArrangement=Arrangement.spacedBy(8.dp),content=content)
}
@Composable private fun Empty(text:String=word(R.string.stage_empty)){
    Box(Modifier.fillMaxWidth().padding(14.dp),contentAlignment=Alignment.Center){Text(text,color=LocalStage.current.muted,fontSize=13.sp,textAlign=TextAlign.Center)}
}
@Composable private fun Section(title:String,action:String?=null,onAction:(()->Unit)?=null){
    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
        Text(title,Modifier.weight(1f),fontSize=16.sp,fontWeight=FontWeight.Bold)
        if(action!=null&&onAction!=null)TextButton(onClick=onAction){Text(action+" ›",color=LocalStage.current.accent,fontSize=12.sp)}
    }
}
@Composable private fun Mini(emoji:String){
    Box(Modifier.size(35.dp).background(LocalStage.current.soft,RoundedCornerShape(12.dp)),contentAlignment=Alignment.Center){Text(emoji,fontSize=19.sp)}
}
@Composable private fun DetailLink(title:String,desc:String,emoji:String,modifier:Modifier=Modifier,onClick:()->Unit){
    Row(modifier.clip(RoundedCornerShape(16.dp)).background(LocalStage.current.paper.copy(alpha=.72f)).clickable(role=Role.Button,onClick=onClick).heightIn(min=68.dp).padding(9.dp),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(7.dp)){
        Mini(emoji);Column(Modifier.weight(1f)){Text(title,fontSize=13.sp,fontWeight=FontWeight.SemiBold);Small(desc)};Text("›",color=LocalStage.current.muted)
    }
}
@Composable private fun Cloud(emoji:String,label:String,flip:Boolean,stroke:Color,modifier:Modifier=Modifier,onClick:()->Unit){
    val p=LocalStage.current
    Box(modifier.semantics{contentDescription=label}.clickable(role=Role.Button,onClick=onClick),contentAlignment=Alignment.Center){
        Canvas(Modifier.fillMaxSize()){
            scale(size.width/100f,size.height/100f,pivot=Offset.Zero){
                val path=Path().apply{
                    moveTo(17f,67f);cubicTo(1f,63f,1f,43f,11f,36f);cubicTo(8f,22f,23f,13f,35f,17f)
                    cubicTo(44f,2f,64f,5f,71f,17f);cubicTo(86f,12f,98f,25f,94f,39f)
                    cubicTo(106f,55f,94f,69f,81f,69f);cubicTo(75f,82f,56f,80f,49f,74f)
                    cubicTo(35f,83f,22f,78f,17f,67f);close()
                }
                drawPath(path,p.paper);drawPath(path,stroke,style=Stroke(1.5f))
                val x1=if(flip)75f else 25f;val x2=if(flip)86f else 14f
                drawCircle(p.paper,5f,Offset(x1,86f));drawCircle(stroke,5f,Offset(x1,86f),style=Stroke(1.5f))
                drawCircle(p.paper,2.8f,Offset(x2,96f));drawCircle(stroke,2.8f,Offset(x2,96f),style=Stroke(1.5f))
            }
        }
        Text(emoji,Modifier.offset(y=(-7).dp),fontSize=29.sp,textAlign=TextAlign.Center)
    }
}
@Composable private fun StagePortrait(person:StagePerson,v:StageView?,zone:ZoneId,animate:Boolean,
    avatar:@Composable (StagePerson,Dp)->Unit,choose:()->Unit,go:(StagePage)->Unit){
    val p=LocalStage.current
    val life=v?.virtual;val digital=v?.digital?.takeIf{it.status=="running"};val activity=life?:digital
    Box(Modifier.fillMaxWidth()){
        Canvas(Modifier.matchParentSize()){
            drawRect(Brush.radialGradient(listOf(p.hero,p.hero2,p.bg),center=Offset(size.width/2,size.height*.42f),radius=size.width*.78f))
            for(i in 0..18){val x=(i*83%97)/100f*size.width;val y=(i*47%71)/100f*size.height
                drawCircle(p.paper.copy(alpha=if(p.dark).14f else .65f),if(i%3==0)2.dp.toPx() else 1.dp.toPx(),Offset(x,y))}
        }
        Column(Modifier.fillMaxWidth().padding(horizontal=16.dp,vertical=3.dp),horizontalAlignment=Alignment.CenterHorizontally){
            BoxWithConstraints(Modifier.fillMaxWidth().widthIn(max=410.dp)){
                val w=maxWidth;val h=if(w<=328.dp)238.dp else ((w+32.dp)*.69f).coerceIn(252.dp,292.dp);val a=(w*.55f).coerceAtMost(216.dp)
                val bw=(w*.21f).coerceAtLeast(48.dp);val bh=if(w<=328.dp)66.dp else ((w+32.dp)*.20f).coerceIn(66.dp,86.dp)
                val drift=if(animate){
                    val inf=rememberInfiniteTransition(label="stage float")
                    val y by inf.animateFloat(0f,-5f,infiniteRepeatable(tween(2650,easing=FastOutSlowInEasing),RepeatMode.Reverse),label="cloud y")
                    y.dp
                }else 0.dp
                Box(Modifier.fillMaxWidth().height(h)){
                    Canvas(Modifier.matchParentSize()){
                        val center=Offset(size.width*.5f,size.height*.52f)
                        val radius=size.width*.325f
                        drawCircle(Brush.radialGradient(listOf(p.paper.copy(alpha=.78f),p.scene.copy(alpha=.26f),Color.Transparent),center=center,radius=radius),radius,center)
                        for(r in listOf(radius,radius+12.dp.toPx(),radius+24.dp.toPx()))drawCircle(p.art.copy(alpha=.18f),r,center,style=Stroke(1.dp.toPx()))
                    }
                    Box(Modifier.align(Alignment.BottomCenter).offset(y=(-8).dp).size(a).shadow(if(p.dark)0.dp else 8.dp,CircleShape).clip(CircleShape).background(p.paper).padding(5.dp).clip(CircleShape).clickable(role=Role.Button,onClickLabel=word(R.string.stage_switch),onClick=choose),contentAlignment=Alignment.Center){avatar(person,a-10.dp)}
                    Text("✧",Modifier.offset(x=w*.24f,y=h*.2f+drift),color=p.art,fontSize=20.sp)
                    Text("✦",Modifier.offset(x=w*.73f,y=h*.86f-drift),color=p.art,fontSize=13.sp)
                    v?.emotions.orEmpty().forEachIndexed{i,e->
                        Cloud(e.emoji,emotionName(e.key),true,p.mood.copy(alpha=.65f),
                            Modifier.offset(x=w*(if(i==0).05f else if(i==1)0f else .01f),y=h*(if(i==0)0f else if(i==1).28f else .57f)+if(i%2==0)drift else -drift).size(bw,bh)){go(StagePage.MOOD)}
                    }
                    v?.focus?.let{Cloud(v.focusEmoji,word(R.string.stage_focus),false,p.accent.copy(alpha=.65f),Modifier.align(Alignment.TopEnd).offset(x=-(w*.04f),y=h*.04f-drift).size(bw,bh)){go(StagePage.FOCUS)}}
                    activity?.let{Cloud(it.emoji,activityLabel(it),false,p.art.copy(alpha=.7f),Modifier.align(Alignment.TopEnd).offset(y=h*.39f+drift).size(bw,bh)){go(if(life!=null)StagePage.LIFE else StagePage.ACTUAL)}}
                }
            }
            Text(person.name,fontSize=31.sp,fontWeight=FontWeight.Bold,letterSpacing=2.sp,textAlign=TextAlign.Center,modifier=Modifier.fillMaxWidth().padding(horizontal=4.dp))
            (v?.primaryBadge?.label ?: v?.mood?.label)?.takeIf{it.isNotBlank()}?.let{
                TextButton(onClick={go(StagePage.MOOD)},modifier=Modifier.background(p.moodBg,CircleShape)){
                    Text((if(v?.freshness!="live")word(R.string.stage_last_saved)+" · " else "")+it+" ›",
                        color=p.mood,fontWeight=FontWeight.SemiBold,fontSize=13.sp)
                }
            }?:Small(word(R.string.stage_mood_empty))
            if(activity!=null){
                TextButton(onClick={go(if(life!=null)StagePage.LIFE else StagePage.ACTUAL)}){Text(activity.emoji+" "+activityLabel(activity),fontSize=19.sp,fontWeight=FontWeight.SemiBold,color=p.ink)}
                if(life!=null)Small(stamp(life.start,zone)+" · "+word(R.string.stage_started))
            }
            if(activity==null&&v?.digital?.status in setOf("queued","draining","unknown"))v?.digital?.let{a->TextButton(onClick={go(StagePage.ACTUAL)}){Text(activityLabel(a)+" ›",fontSize=13.sp,color=p.muted)}}
            if(life!=null&&digital!=null)TextButton(onClick={go(StagePage.ACTUAL)}){Text(activityLabel(digital)+" ›",fontSize=12.sp,color=p.accent)}
            v?.signature?.let{e->
                Row(Modifier.fillMaxWidth().clickable(role=Role.Button){go(StagePage.SIGNATURE)}.heightIn(min=48.dp).padding(horizontal=8.dp),horizontalArrangement=Arrangement.Center,verticalAlignment=Alignment.CenterVertically){
                    Text("“",fontSize=28.sp,color=p.art);Text(e.body,Modifier.weight(1f,fill=false).padding(horizontal=5.dp),fontSize=14.sp,textAlign=TextAlign.Center);Text("›",color=p.muted)
                };Small(word(R.string.stage_signature)+" · "+stamp(e.at,zone))
            }
        }
    }
}
@Composable private fun Dayline(events:List<StageEvent>,zone:ZoneId,onGroup:()->Unit,onEvent:(StageEvent)->Unit){
    if(events.isEmpty()){Empty(word(R.string.stage_no_timeline));return}
    val items=StagePolicy.dayline(events);val scroll=rememberScrollState();val tail=items.lastOrNull()?.last()?.id
    LaunchedEffect(tail){scroll.scrollTo(scroll.maxValue)}
    Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(vertical=8.dp)){
        items.forEachIndexed{i,group->
            val e=group.last()
            val title=when {
                group.size>1 -> stringResource(R.string.stage_feedback_group,group.size)
                e.kind=="dynamic" -> word(R.string.stage_dynamic_posted)
                else -> e.title
            }
            val p=LocalStage.current
            Column(Modifier.width(90.dp).clickable(role=Role.Button){if(group.size>1)onGroup() else onEvent(e)}.padding(bottom=6.dp),horizontalAlignment=Alignment.CenterHorizontally){
                Box(Modifier.size(47.dp).shadow(if(p.dark)0.dp else 2.dp,RoundedCornerShape(17.dp)).background(p.paper,RoundedCornerShape(17.dp)),contentAlignment=Alignment.Center){Text(e.emoji.ifBlank{"✨"},fontSize=25.sp)}
                Spacer(Modifier.height(14.dp))
                Box(Modifier.fillMaxWidth().height(12.dp),contentAlignment=Alignment.Center){
                    Canvas(Modifier.fillMaxSize()){
                        val y=size.height/2;val mid=size.width/2
                        if(i>0)drawLine(p.accent.copy(alpha=.32f),Offset(0f,y),Offset(mid,y),1.dp.toPx())
                        if(i<items.lastIndex)drawLine(p.accent.copy(alpha=.32f),Offset(mid,y),Offset(size.width,y),1.dp.toPx())
                        drawCircle(if(i==items.lastIndex)p.accent else p.bg,4.5.dp.toPx(),Offset(mid,y))
                        drawCircle(p.accent,4.5.dp.toPx(),Offset(mid,y),style=Stroke(2.dp.toPx()))
                    }
                }
                Small(stamp(e.at,zone,"MM-dd HH:mm"),Modifier.padding(top=3.dp));Text(title,Modifier.padding(horizontal=4.dp),fontSize=11.sp,lineHeight=14.sp,fontWeight=FontWeight.Medium,textAlign=TextAlign.Center)
            }
        }
    }
}
@Composable private fun EventRows(events:List<StageEvent>,zone:ZoneId,onEvent:(StageEvent)->Unit){
    CardBox{
        if(events.isEmpty())Empty()
        StagePolicy.ordered(events).asReversed().forEachIndexed{i,e->
            if(i>0)HorizontalDivider(color=LocalStage.current.line)
            Row(Modifier.fillMaxWidth().clickable(role=Role.Button){onEvent(e)}.heightIn(min=65.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(9.dp)){
                Small(stamp(e.at,zone,"MM-dd\nHH:mm"),Modifier.width(48.dp));Mini(e.emoji.ifBlank{"✨"});Text(e.title,Modifier.weight(1f),fontSize=14.sp);Text("›",color=LocalStage.current.muted)
            }
        }
    }
}
@Composable private fun Meter(f:Float,color:Color){
    Box(Modifier.fillMaxWidth().height(6.dp).background(LocalStage.current.line,CircleShape)){
        Box(Modifier.fillMaxWidth(f.coerceIn(0f,1f)).fillMaxHeight().background(color,CircleShape))
    }
}
@Composable private fun Filters(keys:List<Pair<String,String>>,selected:String,onFilter:(String)->Unit){
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(7.dp)){
        keys.forEach{(key,label)->FilterChip(selected=selected==key,onClick={onFilter(key)},label={Text(label,fontSize=12.sp)})}
    }
}
@Composable private fun Intro(page:StagePage){
    Text(pageTitle(page),fontSize=24.sp,fontWeight=FontWeight.Bold)
    Small(word(when(page){
        StagePage.HISTORY->R.string.stage_history_desc;StagePage.CHANGES->R.string.stage_changes_desc;StagePage.LIFE->R.string.stage_life_desc
        StagePage.ACTUAL->R.string.stage_actual_desc;StagePage.SIGNATURE->R.string.stage_signature_desc
        StagePage.FOCUS->R.string.stage_focus_desc;StagePage.RELATION->R.string.stage_relation_desc;StagePage.GROWTH->R.string.stage_growth_desc
        else->R.string.stage_mood_desc
    }))
}
@Composable private fun Expression(e:StageExpression?,zone:ZoneId){
    CardBox{if(e==null)Empty()else{Text("“"+e.body+"”",fontSize=16.sp,fontWeight=FontWeight.Medium);Small(stamp(e.at,zone));e.expiresAt?.let{Small(word(R.string.stage_expires)+" "+stamp(it,zone))}}}
}
@Composable private fun PersonaDetail(page:StagePage,v:StageView?,zone:ZoneId,numbers:Boolean,onNumbers:()->Unit,filter:String,onFilter:(String)->Unit,
    changes:StageHistory?,loading:Boolean,onMore:()->Unit,onTimelineMore:()->Unit,go:(StagePage)->Unit,avatar:@Composable (StagePerson,Dp)->Unit,onEvent:(StageEvent)->Unit){
    Intro(page)
    val p=LocalStage.current
    when(page){
        StagePage.HISTORY->{
            Filters(listOf("all" to word(R.string.stage_all),"life" to word(R.string.stage_daily),"actual" to word(R.string.stage_interactions),"status" to word(R.string.stage_signature)),filter,onFilter)
            val rows=v?.timeline?.items.orEmpty().filter{filter=="all"||when(filter){"life"->it.source=="virtual";"actual"->it.source=="digital"||it.source=="interaction";"status"->it.source=="public"||it.kind in setOf("signature","dynamic","focus");else->false}}
            EventRows(rows,zone,onEvent)
            if(v?.timeline?.nextCursor!=null)TextButton(onClick=onTimelineMore,enabled=!loading){Text(word(R.string.stage_more))}
        }
        StagePage.CHANGES->{
            DetailLink(pageTitle(StagePage.MOOD),word(R.string.stage_mood_desc),"☀️",Modifier.fillMaxWidth()){go(StagePage.MOOD)}
            Filters(listOf("all" to word(R.string.stage_all),"mood" to word(R.string.stage_mood),"relation" to word(R.string.stage_relation),"activity" to word(R.string.stage_actual)),filter,onFilter)
            EventRows(changes?.items.orEmpty().filter{filter!="mood"||it.kind in setOf("mood","emotion")},zone,onEvent)
            DetailLink(pageTitle(StagePage.ACTUAL),word(R.string.stage_actual_desc),"◷",Modifier.fillMaxWidth()){go(StagePage.ACTUAL)}
            if(changes?.nextCursor!=null)TextButton(onClick=onMore,enabled=!loading){Text(word(R.string.stage_more))}
        }
        StagePage.LIFE->{
            CardBox{v?.virtual?.let{Text(it.emoji+" "+activityLabel(it),fontWeight=FontWeight.Bold,fontSize=16.sp);Small(stamp(it.start,zone)+" · "+word(R.string.stage_virtual));Small(word(R.string.stage_expires)+" "+stamp(it.end,zone))}?:Empty()}
            DetailLink(pageTitle(StagePage.ACTUAL),word(R.string.stage_actual_desc),"◷",Modifier.fillMaxWidth()){go(StagePage.ACTUAL)}
        }
        StagePage.ACTUAL->{
            CardBox{
                v?.digital?.let{Text(activityLabel(it),fontSize=16.sp,fontWeight=FontWeight.Bold);Small(word(R.string.stage_observed)+" "+stamp(v.digitalObservedAt,zone))}?:Empty(word(R.string.stage_unknown))
                v?.lastCompleted?.let{Small(word(R.string.stage_completed)+" "+activityLabel(it)+" · "+stamp(it.end,zone))}
            }
            EventRows(v?.timeline?.items.orEmpty().filter{it.source=="digital"||it.source=="interaction"},zone,onEvent)
        }
        StagePage.SIGNATURE->Expression(v?.signature,zone)
        StagePage.FOCUS->Expression(v?.focus,zone)
        StagePage.RELATION->{
            Section(word(R.string.stage_relations_me))
            CardBox { RelationAxes(v?.relation.orEmpty(),numbers) }
            if(v?.relation.orEmpty().isNotEmpty() || v?.peerRelations.orEmpty().any{it.axes.isNotEmpty()}){
                TextButton(onClick=onNumbers){Text(word(if(numbers)R.string.stage_hide_numbers else R.string.stage_show_numbers))}
            }
            Section(word(R.string.stage_relations_peers))
            if(v?.peerRelations.isNullOrEmpty()) CardBox{
                Empty(word(if(v?.valid in setOf("valid","not_recorded"))R.string.stage_relations_peers_empty else R.string.stage_empty))
            }
            v?.peerRelations.orEmpty().forEach{peer->
                CardBox{
                    Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)){
                        avatar(peer.person,40.dp)
                        Text(peer.person.name,fontWeight=FontWeight.SemiBold)
                    }
                    peer.trendLabel?.let{ Small(it) }
                    RelationAxes(peer.axes,numbers)
                }
            }
        }
        StagePage.GROWTH->CardBox{if(v?.growth.isNullOrEmpty())Empty()else v!!.growth.forEachIndexed{i,g->if(i>0)HorizontalDivider(color=p.line);Text(g.label,fontWeight=FontWeight.Medium);Small(stamp(g.at,zone))}}
        StagePage.MOOD->{
            CardBox{
                if(v?.mood==null)Empty()else{
                    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){Text(v.mood.label,Modifier.weight(1f),fontWeight=FontWeight.Bold);TextButton(onClick=onNumbers){Text(word(if(numbers)R.string.stage_hide_numbers else R.string.stage_show_numbers))}}
                    Small(word(R.string.stage_mood_desc)+(if(numbers)" · "+v.mood.valence+" / "+v.mood.arousal else ""))
                    v.activeEmotions.forEach{e->
                        Row(Modifier.fillMaxWidth()){Text(e.label?:emotionName(e.key),Modifier.weight(1f));if(numbers)Small(e.strength.toString())}
                        if(numbers)Meter(e.strength.toFloat(),p.accent)
                    }
                }
            }
            DetailLink(pageTitle(StagePage.CHANGES),word(R.string.stage_changes_desc),"◷",Modifier.fillMaxWidth()){go(StagePage.CHANGES)}
        }
        else->Unit
    }
}

@Composable private fun RelationAxes(axes:List<StageAxis>,numbers:Boolean){
    val p=LocalStage.current
    if(axes.isEmpty()) Empty()
    axes.forEachIndexed{i,a->
        if(i>0)HorizontalDivider(color=p.line)
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
            Text(axisName(a.key),Modifier.weight(1f),fontWeight=FontWeight.Medium)
            Small((a.label?:semantic(a.semantic))+(if(numbers&&a.value!=null)" · "+a.value+" / "+a.max else ""))
        }
        if(numbers)StagePolicy.fraction(a.value,a.min,a.max)?.let{Meter(it,p.accent)}
    }
}

/** Data-only composable. The caller owns read-only IO, cancellation and authentication. */
@Composable internal fun PersonaStageScreen(
    person:StagePerson,people:List<StagePerson>,view:StageView?,zone:ZoneId,
    avatar:@Composable (StagePerson,Dp)->Unit,onSelect:(String)->Unit,onBack:()->Unit,
    changes:StageHistory?=null,detailTimeline:StageHistory?=null,onTimelineFilter:(String)->Unit={},loading:Boolean=false,onChangesFilter:(String)->Unit={},onMoreChanges:()->Unit={},
    onMoreTimeline:()->Unit={},onRefresh:()->Unit={},animationAllowed:Boolean=true,
    onOpenCircleHistory:(String?)->Unit={}
){
    var pageName by rememberSaveable(person.id){mutableStateOf(StagePage.HOME.name)}
    val page=StagePage.entries.firstOrNull{it.name==pageName}?:StagePage.HOME
    val backLabel=word(R.string.stage_back)
    var filter by rememberSaveable(person.id){mutableStateOf("all")}
    var numbers by rememberSaveable(person.id){mutableStateOf(false)}
    var choose by remember(person.id){mutableStateOf(false)}
    var eventId by remember(person.id){mutableStateOf<String?>(null)}
    val lifeState=LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val p=palette(MaterialTheme.colorScheme.surface.luminance()<.45f,view?.mood?.baseKey,view?.virtual?.kind=="sleep")
    // Avoid retaining an event object after a revision/restore fence.
    val event=(view?.timeline?.items.orEmpty()+detailTimeline?.items.orEmpty()+changes?.items.orEmpty()).firstOrNull{it.id==eventId}
    fun go(dest:StagePage){pageName=dest.name;filter="all";numbers=false;eventId=null;if(dest==StagePage.CHANGES)onChangesFilter("all");if(dest==StagePage.HISTORY)onTimelineFilter("all")}
    fun back(){if(page==StagePage.HOME)onBack()else go(StagePage.HOME)}
    BackHandler(page!=StagePage.HOME){back()}
    CompositionLocalProvider(LocalStage provides p){
        Surface(Modifier.fillMaxSize().testTag("persona-stage"),color=p.bg,contentColor=p.ink){
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()){
                Row(Modifier.fillMaxWidth().padding(horizontal=8.dp).heightIn(min=54.dp),verticalAlignment=Alignment.CenterVertically){
                    IconButton(onClick={back()}){Text("‹",fontSize=28.sp,modifier=Modifier.semantics{contentDescription=backLabel})}
                    Text(pageTitle(page),Modifier.weight(1f),fontSize=16.sp,fontWeight=FontWeight.SemiBold)
                    if(loading)CircularProgressIndicator(Modifier.size(20.dp),strokeWidth=2.dp,color=p.accent)
                    else if(view==null||view.valid=="unavailable")TextButton(onClick=onRefresh){Text(word(R.string.stage_retry),color=p.accent)}
                }
                if(view==null && loading) Box(Modifier.fillMaxSize(),contentAlignment=Alignment.Center){
                    Text(word(R.string.native_loading))
                } else key(page){
                    Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(18.dp)){
                        if(page==StagePage.HOME){
                            StagePortrait(person,view,zone,animationAllowed&&lifeState.value.isAtLeast(Lifecycle.State.RESUMED),avatar,{choose=true},::go)
                            Column(Modifier.fillMaxWidth().padding(horizontal=16.dp),verticalArrangement=Arrangement.spacedBy(18.dp)){
                                notice(view)?.let{Text(it,Modifier.fillMaxWidth().background(p.soft,RoundedCornerShape(12.dp)).padding(12.dp),fontSize=12.sp,color=p.muted)}
                                Column{
                                    Section(word(R.string.stage_dynamic),word(R.string.stage_all_dynamics)){onOpenCircleHistory(null)}
                                    view?.dynamic?.let{d->
                                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.paper)
                                            .border(1.dp,p.line,RoundedCornerShape(16.dp))
                                            .clickable(role=Role.Button){onOpenCircleHistory(d.circlePostId)}.padding(14.dp),
                                            horizontalArrangement=Arrangement.spacedBy(11.dp),verticalAlignment=Alignment.CenterVertically){
                                            Mini("♡")
                                            Column(Modifier.weight(1f)){
                                                Text(d.body.ifBlank{word(R.string.stage_dynamic_images)},fontSize=14.sp,
                                                    maxLines=3,overflow=androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                                                Small(stamp(d.at,zone))
                                            }
                                            Text("›",color=p.muted)
                                        }
                                    }
                                }
                                Column{Section(word(R.string.stage_life),word(R.string.stage_all_records)){go(StagePage.HISTORY)};Small(listOfNotNull(view?.computedAt?.let{stamp(it,zone,"MM-dd")},word(R.string.stage_swipe)).joinToString(" · "));Dayline(view?.timeline?.items.orEmpty(),zone,{go(StagePage.HISTORY)}){eventId=it.id}}
                                Column(verticalArrangement=Arrangement.spacedBy(9.dp)){
                                    Section(word(R.string.stage_detail))
                                    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(9.dp)){
                                        DetailLink(pageTitle(StagePage.FOCUS),if(view?.focus!=null)word(R.string.stage_has_focus)else word(R.string.stage_no_focus),"📝",Modifier.weight(1f)){go(StagePage.FOCUS)}
                                        DetailLink(pageTitle(StagePage.RELATION),view?.relation?.firstOrNull{it.key=="intimacy"}?.let{semantic(it.semantic)}?:word(R.string.stage_empty),"♡",Modifier.weight(1f)){go(StagePage.RELATION)}
                                    }
                                    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(9.dp)){
                                        DetailLink(pageTitle(StagePage.GROWTH),word(R.string.stage_growth_desc),"✦",Modifier.weight(1f)){go(StagePage.GROWTH)}
                                        DetailLink(word(R.string.stage_mood_history_short),word(R.string.stage_mood_history_desc),"◷",Modifier.weight(1f)){go(StagePage.CHANGES)}
                                    }
                                }
                                Spacer(Modifier.height(16.dp))
                            }
                        }else Column(Modifier.fillMaxWidth().padding(16.dp),verticalArrangement=Arrangement.spacedBy(15.dp)){
                            notice(view)?.let{Small(it)}
                            PersonaDetail(page,if(page==StagePage.HISTORY&&detailTimeline!=null)view?.copy(timeline=detailTimeline)else view,zone,numbers,{numbers=!numbers},filter,{filter=it;if(page==StagePage.CHANGES)onChangesFilter(it);if(page==StagePage.HISTORY)onTimelineFilter(it)},changes,loading,onMoreChanges,onMoreTimeline,::go,avatar){eventId=it.id}
                        }
                    }
                }
            }
        }
        if(choose)AlertDialog(onDismissRequest={choose=false},title={Text(word(R.string.stage_switch))},text={
            Column(Modifier.heightIn(max=420.dp).verticalScroll(rememberScrollState())){
                people.forEach{other->Row(Modifier.fillMaxWidth().clickable(role=Role.Button){choose=false;go(StagePage.HOME);onSelect(other.id)}.heightIn(min=62.dp).padding(8.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)){avatar(other,44.dp);Text(other.name,Modifier.weight(1f));if(other.id==person.id)Text("✓",color=p.accent)}}
            }
        },confirmButton={TextButton(onClick={choose=false}){Text(word(R.string.stage_close))}})
        if(event!=null)AlertDialog(onDismissRequest={eventId=null},title={Text(event.title)},text={
            Column(verticalArrangement=Arrangement.spacedBy(8.dp)){Small(stamp(event.at,zone));Text(word(when(event.source){"virtual"->R.string.stage_virtual;"digital","interaction"->R.string.stage_actual;"affect"->R.string.stage_mood;else->R.string.stage_public}));event.detail?.let{Text(it)};event.status?.let{Small(it)}}
        },confirmButton={TextButton(onClick={eventId=null}){Text(word(R.string.stage_close))}})
    }
}
