package io.droyagent.app.nativeui.life.ui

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
import androidx.compose.ui.semantics.contentDescription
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
    view:JSONObject,filter:String,activeTask:String?,busy:Boolean,onPlan:()->Unit,onShop:()->Unit,
    onClose:()->Unit,onTask:(JSONObject)->Unit,onLong:(String)->Unit,onEdit:(JSONObject)->Unit,
    onStats:(JSONObject)->Unit,onUndo:(JSONObject)->Unit,onClearFilter:()->Unit
) {
    val w=lifeWords();val l=w::t;val p=LocalLifePalette.current
    val plan=view.optJSONObject("plan")
    val rows=view.objects("rows")
    val active=rows.filterNot { it.optBoolean("archived") }
    val done=active.count { it.optBoolean("done") }
    val list=view.optJSONObject("preferences")?.optString("layout")=="list"
    LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(enabled=!busy,onClick=onPlan).padding(vertical=4.dp)) {
                Text(w.date(view.textOrNull("day").orEmpty()).ifBlank{l("今日打卡","Today")},fontWeight=FontWeight.SemiBold,fontSize=15.sp)
                LifeSmall((plan?.optString("title") ?: l("尚无生活计划","No life plan"))+" ›")
            }
            Box(Modifier.heightIn(min=48.dp).clickable(enabled=!busy,onClick=onShop),contentAlignment=Alignment.Center) { LifeCoins(view.optInt("points"),true) }
        }
        LinearProgressIndicator(progress={ if(active.isEmpty())0f else done.toFloat()/active.size },modifier=Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(4.dp)),
            color=p.primary,trackColor=p.line)
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
            Text(l("今日完成","Today complete")+" "+done+"/"+active.size+" "+l("项","tasks"),fontSize=13.sp)
            if(plan?.optBoolean("sample")==true) LifeSmall(l("测试数据","Sample data"))
        }
    }
    if(filter!="all") {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            LifeSmall(l("筛选：","Filter: ")+when(filter) {"todo"->l("未完成","Incomplete");"done"->l("已完成","Complete");else->w.group(filter.removePrefix("group:"))},Modifier.weight(1f))
            TextButton(onClick=onClearFilter){Text(l("清除 ×","Clear ×"))}
        }
    }
    val filtered=rows.filter { r -> when(filter) {
        "all"->true;"todo"->!r.optBoolean("done");"done"->r.optBoolean("done")
        else->r.optString("category")==filter.removePrefix("group:")
    } }
    if(filtered.isEmpty()) LifeNote(if(plan==null) l("点击右上角＋创建第一个任务与计划。","Tap + to create your first task and plan.") else l("当前没有符合条件的任务。","No matching tasks."))
    else BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns=LifeUiPolicy.gridColumns(maxWidth.value,androidx.compose.ui.platform.LocalDensity.current.fontScale,list)
        Column(verticalArrangement=Arrangement.spacedBy(9.dp)) {
        filtered.chunked(columns).forEach { group ->
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(9.dp)) {
            group.forEach { row -> LifeTaskCard(row,list,activeTask==row.optString("id"),busy,plan?.objects("tasks")?.any{it.optString("id")==row.optString("id")}==true,Modifier.weight(1f),
                onClick={if(activeTask!=null)onClose() else onTask(row)},onLong={onLong(row.optString("id"))},
                onEdit={onEdit(row)},onStats={onStats(row)},onUndo={onUndo(row)},onClose=onClose) }
            repeat(columns-group.size){Spacer(Modifier.weight(1f))}
        }
    }
        }
    }
    Box(Modifier.fillMaxWidth().heightIn(min=40.dp).clickable { onClose() },contentAlignment=Alignment.Center) {
        LifeSmall(l("点击打卡 · 长按管理","Tap to check in · long-press to manage"))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable private fun LifeTaskCard(row:JSONObject,list:Boolean,expanded:Boolean,busy:Boolean,canEdit:Boolean,modifier:Modifier,
    onClick:()->Unit,onLong:()->Unit,onEdit:()->Unit,onStats:()->Unit,onUndo:()->Unit,onClose:()->Unit) {
    val w=lifeWords();val l=w::t;val p=LocalLifePalette.current
    val done=row.optBoolean("done")
    val archive=row.optBoolean("archived")
    val canUndo=row.strings("active_event_ids").isNotEmpty()
    val progress=l("今日","Today")+" "+row.optInt("count")+"/"+row.optInt("target",1)
    val actions=buildList {
        add(CustomAccessibilityAction(l("打开管理","Open management")){onLong();true})
        add(CustomAccessibilityAction(l("统计","Statistics")){onStats();true})
        if(canEdit)add(CustomAccessibilityAction(l("编辑","Edit")){onEdit();true})
        if(canUndo)add(CustomAccessibilityAction(l("撤销打卡","Undo check-in")){onUndo();true})
    }
    Surface(modifier.heightIn(min=if(list)78.dp else 132.dp).testTag("life-task-"+row.optString("id")),
        color=if(done) p.done else p.card,shape=RoundedCornerShape(12.dp),border=androidx.compose.foundation.BorderStroke(1.dp,p.line),
        shadowElevation=if(p.dark)0.dp else 1.dp) {
        Box(Modifier.fillMaxWidth().heightIn(min=if(list)78.dp else 132.dp).combinedClickable(enabled=!busy,onClick=onClick,onLongClick=onLong)
            .semantics { if(!busy)customActions=actions }) {
            if(list) Row(Modifier.fillMaxWidth().align(Alignment.Center).padding(12.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                LifeArtwork(row.optString("icon"),38.dp)
                Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(5.dp)) {
                    Text(row.optString("title"),fontSize=15.sp,fontWeight=FontWeight.Medium,maxLines=2,overflow=TextOverflow.Ellipsis)
                    LifeCoins(row.optInt("points"))
                    row.optJSONObject("time_window")?.let { LifeSmall(it.optString("start")+"–"+it.optString("end")) }
                }
                Column(horizontalAlignment=Alignment.End) {
                    Text(progress,fontSize=12.sp,color=if(done)p.green else p.muted)
                    if(archive)LifeSmall(l("已归档","Archived"))
                }
            } else Column(Modifier.fillMaxWidth().align(Alignment.Center).padding(horizontal=5.dp,vertical=12.dp),
                horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(5.dp)) {
                LifeArtwork(row.optString("icon"),34.dp)
                Text(row.optString("title"),fontSize=14.sp,fontWeight=FontWeight.Medium,maxLines=2,overflow=TextOverflow.Ellipsis,
                    textAlign=androidx.compose.ui.text.style.TextAlign.Center)
                LifeCoins(row.optInt("points"))
                Text(progress,fontSize=12.sp,color=if(done)p.green else p.muted)
                if(archive)LifeSmall(l("已归档","Archived"))
            }
            if(done) Text("✓",Modifier.align(Alignment.TopEnd).padding(7.dp),color=p.green,fontWeight=FontWeight.Bold)
            if(expanded) {
                Box(Modifier.matchParentSize().background(Color(0xF04279A6)).clickable(onClick=onClose),contentAlignment=Alignment.Center) {
                    if(list) Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                        OverlayAction("⋯",l("编辑","Edit"),!busy&&canEdit,onEdit)
                        OverlayAction("▥",l("统计","Stats"),!busy,onStats)
                        OverlayAction("↶",l("撤销","Undo"),!busy&&canUndo,onUndo)
                    } else Column(horizontalAlignment=Alignment.CenterHorizontally) {
                        Row { OverlayAction("⋯",l("编辑","Edit"),!busy&&canEdit,onEdit);OverlayAction("▥",l("统计","Stats"),!busy,onStats) }
                        OverlayAction("↶",l("撤销","Undo"),!busy&&canUndo,onUndo)
                    }
                }
            }
        }
    }
}
@Composable private fun OverlayAction(symbol:String,label:String,enabled:Boolean,onClick:()->Unit) {
    IconButton(onClick=onClick,enabled=enabled,modifier=Modifier.size(48.dp).semantics { contentDescription = label }) {
        Box(Modifier.size(34.dp).border(1.dp,Color.White.copy(alpha=if(enabled).85f else .35f),RoundedCornerShape(20.dp)),contentAlignment=Alignment.Center) {
            Text(symbol,color=Color.White.copy(alpha=if(enabled)1f else .4f),fontSize=23.sp)
        }
    }
}

@Composable internal fun LifeShopPage(view:JSONObject,expanded:String?,busy:Boolean,onOpen:(String?)->Unit,
    onRecords:()->Unit,onEdit:(JSONObject)->Unit,onRedeem:(JSONObject)->Unit,onRefund:(JSONObject)->Unit) {
    val w=lifeWords();val l=w::t;val p=LocalLifePalette.current
    LifePanel {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { LifeSmall(l("可用金币","Available coins"));LifeCoins(view.optInt("points"),true) }
            LifeButton(l("兑换记录 ›","Redemption history ›"),!busy,onClick=onRecords)
        }
        if(view.optInt("balance")<0) LifeNote(l("账务余额为负：","Negative ledger balance: ")+view.optInt("balance")+
            l("。后续打卡可恢复可用金币。",". Future check-ins restore available coins."))
        if(view.optJSONObject("plan")?.optBoolean("sample")==true) LifeSmall(l("测试数据","Sample data"))
    }
    val rewards=view.objects("rewards")
    if(rewards.isEmpty())LifeNote(l("暂无心愿。点击＋添加。","No wishes. Tap + to add one."))
    rewards.forEach { reward ->
        val id=reward.optString("id");val open=expanded==id
        val receipt=reward.optJSONObject("latest_redemption")
        val canBuy=view.optInt("points")>=reward.optInt("cost")&&!busy
        val x by animateDpAsState(if(open)(-124).dp else 0.dp)
        Box(Modifier.fillMaxWidth().heightIn(min=92.dp).clip(RoundedCornerShape(12.dp))) {
            Row(Modifier.matchParentSize().background(p.tint).padding(end=4.dp),horizontalArrangement=Arrangement.End,verticalAlignment=Alignment.CenterVertically) {
                LifeTool("⋯",l("编辑心愿","Edit wish"),!busy){onEdit(reward)}
                LifeTool("↶",l("撤销上次兑换","Undo last redemption"),!busy&&receipt!=null){receipt?.let(onRefund)}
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
                                add(CustomAccessibilityAction(l("编辑心愿","Edit wish")){onEdit(reward);true})
                                if(receipt!=null)add(CustomAccessibilityAction(l("撤销兑换","Refund")){onRefund(receipt);true})
                            }
                        }.padding(horizontal=10.dp,vertical=10.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                        LifeArtwork(reward.optString("icon"),38.dp)
                        Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(4.dp)) {
                            Text(reward.optString("title"),fontSize=16.sp,fontWeight=FontWeight.Medium,maxLines=2,overflow=TextOverflow.Ellipsis)
                            LifeCoins(reward.optInt("cost"))
                            LifeSmall(l("已兑换","Redeemed")+" "+reward.optInt("redeemed_count")+" "+l("次","times"))
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxHeight().heightIn(min=92.dp).background(if(canBuy)Color(0xFF578FC1) else p.line)
                        .clickable(enabled=canBuy){onRedeem(reward)}.padding(5.dp),contentAlignment=Alignment.Center) {
                        Text(if(view.optInt("points")<reward.optInt("cost"))l("金币不足","Not enough") else l("兑换","Redeem"),
                            color=if(canBuy)Color.White else p.muted,fontSize=14.sp,fontWeight=FontWeight.SemiBold,textAlign=androidx.compose.ui.text.style.TextAlign.Center)
                    }
                }
            }
        }
    }
    Box(Modifier.fillMaxWidth().heightIn(min=40.dp).clickable { onOpen(null) },contentAlignment=Alignment.Center) {
        LifeSmall(l("左滑或点击卡片管理 · 自定义心愿","Swipe or tap to manage · personal wishes"))
    }
}

@Composable internal fun LifeRecordRows(entries:List<JSONObject>,zone:String,today:String,busy:Boolean,onRefund:((JSONObject)->Unit)?=null) {
    val w=lifeWords();val l=w::t;val p=LocalLifePalette.current
    if(entries.isEmpty()) {LifeNote(l("尚无记录","No records yet"));return}
    entries.groupBy { it.optString("day") }.forEach { (day,records) ->
        LifeHeading((if(day==today)l("今天 · ","Today · ") else "")+w.date(day))
        LifePanel(padding=10) {
            records.forEachIndexed { index,e ->
                Row(Modifier.fillMaxWidth().padding(vertical=4.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
                    LifeArtwork(e.optString("icon"),30.dp)
                    Column(Modifier.weight(1f)) {
                        Text(e.optString("title"),fontSize=14.sp,fontWeight=FontWeight.Medium)
                        LifeSmall(w.action(e.optString("kind"))+" · "+w.time(e.optString("at"),zone))
                        if(e.optBoolean("refunded"))LifeSmall(l("已返还","Refunded"))
                    }
                    Text(signed(e.optInt("points")),color=if(e.optInt("points")>0)p.green else p.muted,fontWeight=FontWeight.SemiBold)
                    if(onRefund!=null && e.optString("kind")=="redeem"&&!e.optBoolean("refunded"))LifeTool("↶",l("撤销这次兑换","Refund this redemption"),!busy){onRefund(e)}
                }
                if(index<records.lastIndex) HorizontalDivider(color=p.line)
            }
        }
    }
}

@Composable internal fun LifeStatsPage(data:JSONObject,entries:List<JSONObject>,busy:Boolean,weekOffset:Int,
    onWeek:(Int)->Unit,onCell:(JSONObject)->Unit,onMore:()->Unit,more:Boolean) {
    val w=lifeWords();val l=w::t;val p=LocalLifePalette.current
    LifePanel {
        Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(5.dp)) {
            LifeArtwork(data.optString("icon"),42.dp)
            Text(data.optString("title"),fontWeight=FontWeight.SemiBold,fontSize=18.sp)
            if(!data.isNull("points_per_checkin")) LifeSmall(l("单次金币","Coins per check-in")+" "+data.optInt("points_per_checkin"))
        }
    }
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        LifePanel(Modifier.weight(1f)) {Text(data.optInt("total_count").toString(),fontWeight=FontWeight.Bold,fontSize=24.sp);LifeSmall(l("累计有效打卡","Effective check-ins"))}
        LifePanel(Modifier.weight(1f)) {Text(data.optInt("total_points").toString(),fontWeight=FontWeight.Bold,fontSize=24.sp);LifeSmall(l("累计获得金币","Net coins earned"))}
    }
    LifeHeading(l("打卡日历","Check-in calendar"))
    LifePanel {
        LifeSmall(l("近三个月 · 点击查看当天记录","Last three months · tap a day"))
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
        LifeSmall(l("浅灰：历史排期未知 · 空格：未安排 · 绿色：有效打卡","Pale: unknown schedule · blank: unscheduled · green: completed"))
    }
    LifeHeading(l("打卡次数","Weekly check-ins"))
    LifePanel {
        Row(verticalAlignment=Alignment.CenterVertically) {
            LifeTool("‹",l("上一周","Previous week"),!busy&&weekOffset> -520){onWeek(weekOffset-1)}
            Text(data.optString("week_start")+" "+l("起","start"),Modifier.weight(1f),fontSize=13.sp,textAlign=androidx.compose.ui.text.style.TextAlign.Center)
            LifeTool("›",l("下一周","Next week"),!busy&&weekOffset<0){onWeek(weekOffset+1)}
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
    LifeHeading(l("打卡记录","Check-in history"))
    val history=data.optJSONObject("history")
    LifeRecordRows(entries,history?.optString("zone")?:"UTC",history?.optString("day").orEmpty(),busy)
    if(more)LifeButton(l("加载更多","Load more"),!busy,modifier=Modifier.fillMaxWidth(),onClick=onMore)
}
