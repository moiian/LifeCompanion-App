package io.droyagent.app.nativeui.life.ui

import io.droyagent.app.R
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.time.LocalDate

@Composable internal fun LifeTodayPage(
    view:JSONObject,activeTask:String?,busy:Boolean,onShop:()->Unit,
    onClose:()->Unit,onTask:(JSONObject)->Unit,onLong:(String)->Unit,onEdit:(JSONObject)->Unit,
    onStats:(JSONObject)->Unit,onUndo:(JSONObject)->Unit
) {
    val w=lifeWords(); val l=w::r; val p=LocalLifePalette.current
    val plan=view.optJSONObject("plan")
    val tasks=plan?.objects("tasks").orEmpty().associateBy { it.optString("id") }
    val rows=view.objects("rows")
    val (weekly,daily)=rows.partition { row ->
        val period=row.textOrNull("repeat") ?: tasks[row.optString("id")]?.optString("repeat").orEmpty()
        LifeUiPolicy.isWeeklyCard(period)
    }
    Row(Modifier.fillMaxWidth().padding(start=3.dp),verticalAlignment=Alignment.CenterVertically) {
        Text(l(R.string.life_daily_today),Modifier.weight(1f),color=p.text,fontSize=17.sp,fontWeight=FontWeight.SemiBold)
        val coins=view.optInt("balance",view.optInt("points"))
        val enterShop=androidx.compose.ui.res.stringResource(R.string.life_daily_shop_balance,coins)
        Row(Modifier.heightIn(min=48.dp).testTag("life-daily-balance").clip(RoundedCornerShape(12.dp))
            .clickable(enabled=!busy,onClick=onShop).semantics { contentDescription=enterShop }.padding(horizontal=7.dp),
            horizontalArrangement=Arrangement.spacedBy(4.dp),verticalAlignment=Alignment.CenterVertically) {
            LifeArtwork("coins",16.dp)
            Text(coins.toString(),color=p.muted,fontSize=12.sp,fontWeight=FontWeight.Normal)
        }
    }
    if(plan==null) {
        LifeNote(l(R.string.life_u_4595fc46))
        return
    }
    if(daily.isEmpty()) LifeSmall(l(R.string.life_daily_no_daily),Modifier.padding(horizontal=3.dp))
    else BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns=LifeUiPolicy.gridColumns(maxWidth.value,androidx.compose.ui.platform.LocalDensity.current.fontScale)
        Column(verticalArrangement=Arrangement.spacedBy(9.dp)) {
            daily.chunked(columns).forEach { group ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max),horizontalArrangement=Arrangement.spacedBy(9.dp)) {
                    group.forEach { row ->
                        val id=row.optString("id")
                        key(id) {
                            LifeTaskCard(row,horizontal=columns==1,weekly=false,expanded=activeTask==id,busy=busy,
                                canEdit=id in tasks,modifier=Modifier.weight(1f).fillMaxHeight(),
                                onClick={if(activeTask!=null)onClose() else onTask(row)},onLong={onLong(id)},
                                onEdit={onEdit(row)},onStats={onStats(row)},onUndo={onUndo(row)},onClose=onClose)
                        }
                    }
                    repeat(columns-group.size){Spacer(Modifier.weight(1f))}
                }
            }
        }
    }

    Row(Modifier.fillMaxWidth().padding(start=3.dp,end=3.dp,top=8.dp,bottom=2.dp),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        Text(l(R.string.life_daily_week),Modifier.weight(1f),color=p.text,fontSize=17.sp,fontWeight=FontWeight.SemiBold)
        LifeUiPolicy.weekDaysRemaining(view)?.let {
            LifeSmall(androidx.compose.ui.res.pluralStringResource(R.plurals.life_daily_days_left,it,it))
        }
    }
    if(weekly.isEmpty()) LifeSmall(l(R.string.life_daily_no_weekly),Modifier.padding(horizontal=3.dp))
    weekly.forEach { row ->
        val id=row.optString("id")
        key(id) {
            LifeTaskCard(row,horizontal=true,weekly=true,expanded=activeTask==id,busy=busy,
                canEdit=id in tasks,modifier=Modifier.fillMaxWidth(),
                onClick={if(activeTask!=null)onClose() else onTask(row)},onLong={onLong(id)},
                onEdit={onEdit(row)},onStats={onStats(row)},onUndo={onUndo(row)},onClose=onClose)
        }
    }
}

@Composable private fun LifeTaskCredit(points:Int,xp:Int,horizontal:Boolean) {
    val p=LocalLifePalette.current
    val earned=signed(points)
    val description=androidx.compose.ui.res.stringResource(R.string.life_daily_coins_delta,earned)
    val xpLabel=androidx.compose.ui.res.stringResource(R.string.life_daily_xp_delta,signed(xp))
    val coins:@Composable ()->Unit = {
        Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(3.dp),
            modifier=Modifier.clearAndSetSemantics { contentDescription=description }) {
            LifeArtwork("coins",15.dp)
            Text(earned,color=p.gold,fontWeight=FontWeight.Normal,fontSize=11.sp,maxLines=1)
        }
    }
    if(horizontal) Row(horizontalArrangement=Arrangement.spacedBy(5.dp),verticalAlignment=Alignment.CenterVertically) {
        coins()
        Text("· "+xpLabel,color=p.muted,fontSize=12.sp,maxLines=1)
    } else Column(horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(2.dp)) {
        coins()
        LifeSmall(xpLabel)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable private fun LifeTaskCard(row:JSONObject,horizontal:Boolean,weekly:Boolean,expanded:Boolean,busy:Boolean,canEdit:Boolean,
    modifier:Modifier,onClick:()->Unit,onLong:()->Unit,onEdit:()->Unit,onStats:()->Unit,onUndo:()->Unit,onClose:()->Unit) {
    val w=lifeWords();val l=w::r;val p=LocalLifePalette.current
    val done=row.optBoolean("done")
    val archive=row.optBoolean("archived")
    val canUndo=row.strings("active_event_ids").isNotEmpty()
    val completed=row.optInt("completed",row.optInt("count")); val target=row.optInt("target",1)
    val progress=if(weekly) androidx.compose.ui.res.stringResource(R.string.life_daily_week_count,completed,target) else "$completed/$target"
    val accessibleProgress=androidx.compose.ui.res.stringResource(R.string.life_daily_task_progress,completed,target)
    val actions=buildList {
        if(canEdit)add(CustomAccessibilityAction(l(R.string.life_u_24dfbf6c)){onEdit();true})
        add(CustomAccessibilityAction(l(R.string.life_u_c7df90e4)){onStats();true})
        if(canUndo)add(CustomAccessibilityAction(l(R.string.life_u_34671017)){onUndo();true})
    }
    val minHeight=if(horizontal) 94.dp else 125.dp
    val points=row.optInt("points"); val xp=row.optInt("xp",LifeUiPolicy.defaultXp(points))
    val gridHeight=if(horizontal) Modifier else Modifier.fillMaxHeight()
    Surface(modifier.then(gridHeight).heightIn(min=minHeight).testTag("life-task-"+row.optString("id")),
        color=if(done)p.done else p.card,shape=RoundedCornerShape(16.dp),
        border=androidx.compose.foundation.BorderStroke(1.dp,p.line),shadowElevation=if(p.dark)0.dp else 1.dp) {
        Box(Modifier.fillMaxWidth().then(gridHeight).heightIn(min=minHeight)) {
            val body=Modifier.fillMaxWidth().then(gridHeight).heightIn(min=minHeight).align(Alignment.Center).then(
                if(expanded) Modifier.clearAndSetSemantics {} else Modifier.combinedClickable(
                    enabled=!busy,
                    onClickLabel=l(if(done||archive)R.string.life_daily_task_detail else R.string.life_daily_complete),
                    onLongClickLabel=l(R.string.life_u_f8a70bb6),onClick=onClick,onLongClick=onLong
                ).semantics {
                    stateDescription=accessibleProgress
                    if(!busy)customActions=actions
                }
            )
            if(horizontal) Row(body.padding(horizontal=12.dp,vertical=12.dp),
                verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                LifeArtwork(row.optString("icon"),38.dp)
                Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(6.dp)) {
                    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        Text(row.optString("title"),Modifier.weight(1f),fontSize=15.sp,fontWeight=FontWeight.Medium,
                            maxLines=2,overflow=TextOverflow.Ellipsis,color=p.text)
                        Text(progress,fontSize=12.sp,color=if(done)p.green else p.muted,modifier=Modifier.clearAndSetSemantics {})
                    }
                    if(weekly) LinearProgressIndicator(progress={LifeUiPolicy.progress(completed,target)},
                        modifier=Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(4.dp)),
                        color=if(done)p.green else p.primary,trackColor=p.line)
                    LifeTaskCredit(points,xp,horizontal=true)
                    if(archive)LifeSmall(l(R.string.life_u_8e76d140))
                }
            } else Column(body.padding(horizontal=4.dp,vertical=10.dp),
                horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(3.dp,Alignment.CenterVertically)) {
                LifeArtwork(row.optString("icon"),34.dp)
                Text(row.optString("title"),fontSize=14.sp,fontWeight=FontWeight.Medium,maxLines=2,overflow=TextOverflow.Ellipsis,
                    textAlign=androidx.compose.ui.text.style.TextAlign.Center,color=p.text)
                LifeTaskCredit(points,xp,horizontal=false)
                Text(progress,fontSize=12.sp,color=if(done)p.green else p.muted,modifier=Modifier.clearAndSetSemantics {})
                if(archive)LifeSmall(l(R.string.life_u_8e76d140))
            }
            if(done&&!weekly&&!expanded) Text("✓",Modifier.align(Alignment.TopEnd).padding(7.dp).clearAndSetSemantics {},color=p.green,fontWeight=FontWeight.Bold)
            if(expanded) {
                // Keep each target at 48dp even when the underlying grid is narrow.
                Box(Modifier.matchParentSize().background(p.primary.copy(alpha=.94f))
                    .clickable(onClickLabel=l(R.string.life_daily_close_actions),onClick=onClose),contentAlignment=Alignment.Center) {
                    val ink=if(p.dark) p.bg else Color.White
                    if(horizontal) Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        OverlayAction("⋯",l(R.string.life_u_24dfbf6c),!busy&&canEdit,ink,onEdit)
                        OverlayAction("▥",l(R.string.life_u_0142228a),!busy,ink,onStats)
                        OverlayAction("↶",l(R.string.life_u_75df9085),!busy&&canUndo,ink,onUndo)
                    } else Column(horizontalAlignment=Alignment.CenterHorizontally) {
                        Row {
                            OverlayAction("⋯",l(R.string.life_u_24dfbf6c),!busy&&canEdit,ink,onEdit)
                            OverlayAction("▥",l(R.string.life_u_0142228a),!busy,ink,onStats)
                        }
                        OverlayAction("↶",l(R.string.life_u_75df9085),!busy&&canUndo,ink,onUndo)
                    }
                }
            }
        }
    }
}
@Composable private fun OverlayAction(symbol:String,label:String,enabled:Boolean,ink:Color,onClick:()->Unit) {
    IconButton(onClick=onClick,enabled=enabled,modifier=Modifier.size(48.dp).semantics { contentDescription = label }) {
        Box(Modifier.size(34.dp).border(1.dp,ink.copy(alpha=if(enabled).85f else .35f),RoundedCornerShape(20.dp)),contentAlignment=Alignment.Center) {
            Text(symbol,color=ink.copy(alpha=if(enabled)1f else .4f),fontSize=23.sp)
        }
    }
}

@Composable internal fun LifeShopPage(view:JSONObject,expanded:String?,busy:Boolean,onOpen:(String?)->Unit,
    onRecords:()->Unit,onEdit:(JSONObject)->Unit,onRedeem:(JSONObject)->Unit,onRefund:(JSONObject)->Unit) {
    val w=lifeWords();val l=w::r;val p=LocalLifePalette.current
    LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { LifeSmall(l(R.string.life_u_b4332899));LifeCoins(view.optInt("balance",view.optInt("points")),true) }
            LifeButton(l(R.string.life_u_735d4642),!busy,onClick=onRecords)
        }
        if(view.optInt("balance")<0) LifeNote(l(R.string.life_u_300092bb)+view.optInt("balance")+
            l(R.string.life_u_d10592ca))
        if(view.optJSONObject("plan")?.optBoolean("sample")==true) LifeSmall(l(R.string.life_u_92022371))
    }
    val rewards=view.objects("rewards")
    if(rewards.isEmpty())LifeNote(l(R.string.life_u_d7c903f3))
    rewards.forEach { reward ->
        val id=reward.optString("id");val open=expanded==id
        val receipt=reward.optJSONObject("latest_redemption")
        val affordable=view.optInt("balance",view.optInt("points"))>=reward.optInt("cost")
        val canBuy=affordable&&!busy
        val x by animateDpAsState(if(open)(-124).dp else 0.dp)
        Box(Modifier.fillMaxWidth().heightIn(min=92.dp).clip(RoundedCornerShape(12.dp))) {
            Row(Modifier.matchParentSize().background(p.tint).padding(end=4.dp),horizontalArrangement=Arrangement.End,verticalAlignment=Alignment.CenterVertically) {
                LifeTool("⋯",l(R.string.life_u_de0688cd),!busy){onEdit(reward)}
                LifeTool("↶",l(R.string.life_u_a3e6ea56),!busy&&receipt!=null){receipt?.let(onRefund)}
            }
            Surface(Modifier.fillMaxWidth().offset(x=x).heightIn(min=92.dp).pointerInput(id,open,busy) {
                if(!busy) {
                    var drag=0f
                    detectHorizontalDragGestures(onDragStart={drag=0f},onHorizontalDrag={change,dx->change.consume();drag+=dx},
                        onDragEnd={if(drag < -40.dp.toPx())onOpen(id) else if(drag>40.dp.toPx())onOpen(null)})
                }
            }.testTag("life-reward-"+id),
                shape=RoundedCornerShape(12.dp),color=p.card,border=androidx.compose.foundation.BorderStroke(1.dp,p.line),shadowElevation=if(p.dark)0.dp else 1.dp) {
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min),verticalAlignment=Alignment.CenterVertically) {
                    Row(Modifier.weight(3f).heightIn(min=92.dp).clickable(enabled=!busy){onOpen(if(open)null else id)}
                        .semantics {
                            if(!busy)customActions=buildList {
                                add(CustomAccessibilityAction(l(R.string.life_u_de0688cd)){onEdit(reward);true})
                                if(receipt!=null)add(CustomAccessibilityAction(l(R.string.life_u_3befa370)){onRefund(receipt);true})
                            }
                        }.padding(horizontal=10.dp,vertical=10.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                        LifeArtwork(reward.optString("icon"),38.dp)
                        Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(4.dp)) {
                            Text(reward.optString("title"),fontSize=16.sp,fontWeight=FontWeight.Medium,maxLines=2,overflow=TextOverflow.Ellipsis)
                            LifeCoins(reward.optInt("cost"))
                            LifeSmall(l(R.string.life_u_69496027)+" "+reward.optInt("redeemed_count")+" "+l(R.string.life_u_74e0b4c2))
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxHeight().heightIn(min=92.dp).background(if(canBuy)p.primary else p.line)
                        .clickable(enabled=canBuy){onRedeem(reward)}.padding(5.dp),contentAlignment=Alignment.Center) {
                        Text(if(!affordable)l(R.string.life_u_366dab46) else l(R.string.life_u_e2dfedf6),
                            color=if(canBuy&&p.dark)p.bg else if(canBuy)Color.White else p.muted,fontSize=14.sp,fontWeight=FontWeight.SemiBold,textAlign=androidx.compose.ui.text.style.TextAlign.Center)
                    }
                }
            }
        }
    }
    Box(Modifier.fillMaxWidth().heightIn(min=40.dp).clickable { onOpen(null) },contentAlignment=Alignment.Center) {
        LifeSmall(l(R.string.life_u_ba4d0783))
    }
}

@Composable internal fun LifeRecordsPage(
    data:JSONObject?,entries:List<JSONObject>,selected:String,loadedKind:String?,busy:Boolean,onSelect:(String)->Unit,
    onMore:()->Unit,onReload:()->Unit,onRefund:(JSONObject)->Unit
) {
    val w=lifeWords();val l=w::r
    if(data!=null) LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
            Column(Modifier.weight(1f)) {
                LifeSmall(l(R.string.life_u_b4332899))
                LifeCoins(data.optInt("balance",data.optInt("points")),true)
            }
            Column(Modifier.weight(1f),horizontalAlignment=Alignment.End) {
                LifeSmall(l(R.string.life_daily_net_today))
                Text(androidx.compose.ui.res.stringResource(R.string.life_daily_coins_delta,signed(data.optInt("today_net_points",data.optInt("today_income")))),
                    fontWeight=FontWeight.SemiBold)
            }
        }
        LifeSmall(androidx.compose.ui.res.stringResource(R.string.life_daily_checkin_today,
            signed(data.optInt("today_income")),signed(data.optInt("today_income_xp"))))
        if(data.optBoolean("sample")) LifeSmall(l(R.string.life_u_92022371))
    }
    LifeSegments(listOf(l(R.string.life_u_ef22c1d2),l(R.string.life_u_5e361ba4),l(R.string.life_u_7571522c),l(R.string.life_daily_achievements)),
        LifeUiPolicy.recordKinds.indexOf(selected).coerceAtLeast(0),!busy){onSelect(LifeUiPolicy.recordKinds[it])}
    if(data!=null && loadedKind==selected) {
        LifeRecordRows(entries,data.optString("zone"),data.optString("day"),busy,onRefund)
        if(data.nextOffset()!=null) LifeButton(l(R.string.life_u_1ad89e21),!busy,modifier=Modifier.fillMaxWidth(),onClick=onMore)
        LifeSmall(entries.size.toString()+"/"+data.optInt("total")+" "+l(R.string.life_u_d9009591))
    } else if(!busy) LifeButton(l(R.string.life_u_7895f210),modifier=Modifier.fillMaxWidth(),onClick=onReload)
}

@Composable internal fun LifeRecordRows(entries:List<JSONObject>,zone:String,today:String,busy:Boolean,onRefund:((JSONObject)->Unit)?=null) {
    val w=lifeWords();val l=w::r;val p=LocalLifePalette.current
    if(entries.isEmpty()) {LifeNote(l(R.string.life_u_3ef922d3));return}
    LifeUiPolicy.recordGroups(entries).forEach { (day,records) ->
        LifeHeading((if(day==today)l(R.string.life_u_31d381d1) else "")+w.date(day))
        LifePanel(padding=10) {
            records.forEachIndexed { index,e ->
                Row(Modifier.fillMaxWidth().padding(vertical=4.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                    val kind=e.optString("kind")
                    val glyph=e.optString("icon")
                    if(kind=="achievement_gift" && glyph.any { Character.isSurrogate(it) || it.code >= 0x2600 }) {
                        Text(glyph,fontSize=24.sp,modifier=Modifier.clearAndSetSemantics {})
                    } else LifeArtwork(glyph,30.dp)
                    Column(Modifier.weight(1f)) {
                        Text(e.optString("title"),fontSize=14.sp,fontWeight=FontWeight.Medium)
                        val label=when(kind) {
                            "achievement_gift"->l(R.string.life_daily_gift_record)
                            "complete","undo","redeem","refund"->w.action(kind)
                            else->l(R.string.life_daily_unknown_record)
                        }
                        val partner=e.optJSONObject("partner")?.textOrNull("nickname").orEmpty()
                        LifeSmall(listOf(label,partner,w.time(e.optString("at"),zone)).filter { it.isNotBlank() }.joinToString(" · "))
                        if(e.optBoolean("refunded"))LifeSmall(l(R.string.life_u_5b013458))
                    }
                    if(kind!="achievement_gift") Column(horizontalAlignment=Alignment.End) {
                        val points=e.optInt("points")
                        Text(androidx.compose.ui.res.stringResource(R.string.life_daily_coins_delta,signed(points)),
                            color=if(points>0)p.green else p.muted,fontSize=12.sp,fontWeight=FontWeight.SemiBold)
                        if(kind=="complete"||kind=="undo") LifeSmall(androidx.compose.ui.res.stringResource(
                            R.string.life_daily_xp_delta,signed(e.optInt("xp"))))
                    }
                    if(onRefund!=null && e.optString("kind")=="redeem"&&!e.optBoolean("refunded"))LifeTool("↶",l(R.string.life_u_2fcfbfc7),!busy){onRefund(e)}
                }
                if(index<records.lastIndex) HorizontalDivider(color=p.line)
            }
        }
    }
}

@Composable internal fun LifeStatsPage(data:JSONObject,entries:List<JSONObject>,busy:Boolean,weekOffset:Int,
    onWeek:(Int)->Unit,onCell:(JSONObject)->Unit,onMore:()->Unit,more:Boolean) {
    val w=lifeWords();val l=w::r;val p=LocalLifePalette.current
    LifePanel {
        Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(5.dp)) {
            LifeArtwork(data.optString("icon"),42.dp)
            Text(data.optString("title"),fontWeight=FontWeight.SemiBold,fontSize=18.sp)
            if(!data.isNull("points_per_checkin")) {
                LifeSmall(l(R.string.life_u_b6fa6e2c)+" "+data.optInt("points_per_checkin"))
                if(!data.isNull("xp_per_checkin")) LifeSmall(androidx.compose.ui.res.stringResource(R.string.life_daily_xp_per_value,data.optInt("xp_per_checkin")))
            }
        }
    }
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        LifePanel(Modifier.weight(1f)) {Text(data.optInt("total_count").toString(),fontWeight=FontWeight.Bold,fontSize=24.sp);LifeSmall(l(R.string.life_u_f05041a4))}
        LifePanel(Modifier.weight(1f)) {Text(data.optInt("total_points").toString(),fontWeight=FontWeight.Bold,fontSize=24.sp);LifeSmall(l(R.string.life_u_7fde0307))
            if(data.has("total_xp")) LifeSmall(androidx.compose.ui.res.stringResource(R.string.life_daily_total_xp,signed(data.optInt("total_xp"))))}
    }
    LifeHeading(l(R.string.life_u_bef261c4))
    LifePanel {
        LifeSmall(l(R.string.life_u_06bf06f1))
        val heat=data.objects("heatmap")
        val lead=heat.firstOrNull()?.let{runCatching { LocalDate.parse(it.optString("day")).dayOfWeek.value-1 }.getOrDefault(0)}?:0
        val cells=List<JSONObject?>(lead){null}+heat
        val scroll=rememberScrollState()
        LaunchedEffect(heat.firstOrNull()?.optString("day")) {scroll.scrollTo(scroll.maxValue)}
        Row(Modifier.horizontalScroll(scroll),horizontalArrangement=Arrangement.spacedBy(3.dp)) {
            cells.chunked(7).forEach { col ->
                Column(verticalArrangement=Arrangement.spacedBy(3.dp)) {
                    col.forEach { cell ->
                        val count=cell?.optInt("count")?:0
                        val color=when {cell==null->Color.Transparent;count>0->p.green.copy(alpha=(.35f+.12f*count.coerceAtMost(5)).coerceAtMost(1f))
                            cell.isNull("scheduled")->p.line.copy(alpha=.45f);cell.optBoolean("scheduled")->p.line;else->Color.Transparent}
                        val label=cell?.optString("day").orEmpty()
                        Box(Modifier.size(25.dp).clip(RoundedCornerShape(3.dp)).background(color)
                            .then(if(cell!=null)Modifier.border(1.dp,p.line,RoundedCornerShape(3.dp)).clickable(enabled=!busy){onCell(cell)} else Modifier),
                            contentAlignment=Alignment.Center) {
                            if(cell!=null)Text(label.takeLast(2).trimStart('0'),fontSize=9.sp,color=if(count>0&&p.dark)Color(0xFF14271C) else p.text)
                        }
                    }
                }
            }
        }
        LifeSmall(l(R.string.life_u_cd20959a))
    }
    LifeHeading(l(R.string.life_u_4d850a4a))
    LifePanel {
        Row(verticalAlignment=Alignment.CenterVertically) {
            LifeTool("‹",l(R.string.life_u_2ee60d62),!busy&&weekOffset> -520){onWeek(weekOffset-1)}
            Text(data.optString("week_start")+" "+l(R.string.life_u_731ff99a),Modifier.weight(1f),fontSize=13.sp,textAlign=androidx.compose.ui.text.style.TextAlign.Center)
            LifeTool("›",l(R.string.life_u_9199b811),!busy&&weekOffset<0){onWeek(weekOffset+1)}
        }
        val days=data.objects("week")
        val max=days.maxOfOrNull{it.optInt("count")}?.coerceAtLeast(1)?:1
        Row(Modifier.fillMaxWidth().height(128.dp),horizontalArrangement=Arrangement.spacedBy(5.dp),verticalAlignment=Alignment.Bottom) {
            days.forEachIndexed { i,cell ->
                val n=cell.optInt("count")
                Column(Modifier.weight(1f).clickable(enabled=!busy){onCell(cell)},horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Bottom) {
                    Text(n.toString(),fontSize=12.sp)
                    Box(Modifier.fillMaxWidth(.65f).height(if(n==0)2.dp else (90f*n/max).dp).clip(RoundedCornerShape(topStart=4.dp,topEnd=4.dp)).background(p.primary))
                    LifeSmall(if(w.chinese)listOf("一","二","三","四","五","六","日").getOrElse(i){""} else listOf("M","T","W","T","F","S","S").getOrElse(i){""})
                }
            }
        }
    }
    LifeHeading(l(R.string.life_u_ba461df6))
    val history=data.optJSONObject("history")
    LifeRecordRows(entries,history?.optString("zone")?:"UTC",history?.optString("day").orEmpty(),busy)
    if(more)LifeButton(l(R.string.life_u_1ad89e21),!busy,modifier=Modifier.fillMaxWidth(),onClick=onMore)
}
