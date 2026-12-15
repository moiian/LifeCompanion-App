package io.droyagent.app.nativeui.life.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

/** Ephemeral edit buffer only. The service remains the authority and checks the captured revision. */
internal class LifeEditorState(
    val task:Boolean, val original:JSONObject?, val plan:JSONObject?, initialSample:Boolean,
    private val words:LifeWords
) {
    val id=original?.optString("id") ?: UUID.randomUUID().toString()
    val revision=plan?.optLong("revision") ?: 0L
    val rewardVersion=original?.optInt("version",1) ?: 1
    val newGoalId=UUID.randomUUID().toString()
    var name by mutableStateOf(original?.optString("title").orEmpty())
    var icon by mutableStateOf(original?.optString("icon",if(task) "task" else "reward") ?: if(task) "task" else "reward")
    var cost by mutableStateOf((original?.optInt(if(task) "points" else "cost") ?: 1).toString())
    var description by mutableStateOf(original?.optString("description").orEmpty())
    var completion by mutableStateOf(original?.optString("completion").orEmpty())
    var category by mutableStateOf(original?.optString("category","general") ?: "general")
    var target by mutableStateOf((original?.optInt("target",1) ?: 1).toString())
    var repeat by mutableStateOf(original?.optString("repeat","daily") ?: "daily")
    var weekdays by mutableStateOf(original?.optJSONArray("weekdays")?.let { a -> (0 until a.length()).map { a.getInt(it) }.toSet() } ?: setOf(1,2,3,4,5,6,7))
    var goalId by mutableStateOf(original?.optString("goal_id") ?: plan?.objects("goals")?.firstOrNull()?.optString("id") ?: newGoalId)
    var goalTitle by mutableStateOf("")
    var enabled by mutableStateOf(original?.optBoolean("enabled",true) ?: true)
    var planTitle by mutableStateOf("")
    var zone by mutableStateOf(plan?.optString("zone") ?: ZoneId.systemDefault().id)
    var start by mutableStateOf(plan?.optString("start_date") ?: LocalDate.now().toString())
    var end by mutableStateOf(plan?.optString("end_date") ?: LocalDate.now().plusDays(30).toString())
    var once by mutableStateOf(original?.optString("date")?.takeIf { it.isNotBlank() } ?: runCatching { LocalDate.now(ZoneId.of(zone)).toString() }.getOrDefault(start))
    var sample by mutableStateOf(plan?.optBoolean("sample") ?: initialSample)
    val needsGoal get()=task && plan?.objects("goals").orEmpty().isEmpty()
    val newPlan get()=task && plan==null
    private fun snapshot()=listOf(name,icon,cost,description,completion,category,target,repeat,weekdays.sorted().joinToString(","),goalId,goalTitle,
        enabled.toString(),planTitle,zone,start,end,once,sample.toString()).joinToString("\u001f")
    private val initial=snapshot()
    fun dirty()=snapshot()!=initial
    fun validation():String? {
        val l=words::t
        if(name.isBlank()) return l("请填写名称。","Enter a name.")
        if(!task) return if(cost.toIntOrNull()?.let { it in 1..100000 }!=true) l("兑换价格须为1–100000。","Cost must be 1–100000.") else null
        if(cost.toIntOrNull()?.let { it in 0..1000 }!=true || target.toIntOrNull()?.let { it in 1..99 }!=true || completion.isBlank())
            return l("请填写完成条件、0–1000金币和1–99次目标。","Enter a completion condition, 0–1000 coins and a target of 1–99.")
        if(needsGoal && goalTitle.isBlank()) return l("请填写所属目标。","Enter a goal.")
        if(repeat=="weekly" && weekdays.isEmpty()) return l("至少选择一个星期几。","Choose at least one weekday.")
        val from=runCatching { LocalDate.parse(start) }.getOrNull()
        val to=runCatching { LocalDate.parse(end) }.getOrNull()
        if(newPlan && (planTitle.isBlank() || from==null || to==null || to<from || to>from.plusDays(365) || runCatching { ZoneId.of(zone) }.isFailure))
            return l("请填写计划名称、有效时区及不超过365天的起止日期。","Enter a plan name, valid zone and dates spanning at most 365 days.")
        if(repeat=="once") {
            val day=runCatching { LocalDate.parse(once) }.getOrNull()
            if(day==null||from==null||to==null||day<from||day>to) return l("一次性任务日期必须在计划有效期内。","One-time date must be within the plan.")
        }
        return null
    }
    fun taskPayload():JSONObject {
        val result=JSONObject().put("id",id).put("goal_id",goalId).put("title",name.trim()).put("description",description.trim())
            .put("completion",completion.trim()).put("repeat",repeat).put("points",cost.toInt()).put("icon",icon)
            .put("category",category).put("target",target.toInt()).put("enabled",enabled)
        if(repeat=="weekly") result.put("weekdays",JSONArray(weekdays.sorted()))
        if(repeat=="once") result.put("date",once)
        original?.optJSONObject("time_window")?.let { result.put("time_window",it.copyJson()) }
        return result
    }
    fun rewardPayload():JSONObject = JSONObject().put("type",if(original==null) "add" else "edit").put("reward_id",id)
        .put("title",name.trim()).put("description",description.trim()).put("icon",icon).put("cost",cost.toInt()).apply {
            if(original!=null) put("expectedVersion",rewardVersion)
        }
    fun planPayload(requirementsRevision:Long):JSONObject {
        val next=plan?.copyJson() ?: JSONObject().put("schema_version",2).put("plan_id","life").put("revision",1)
            .put("requirements_revision",requirementsRevision.coerceAtLeast(1)).put("sample",sample)
            .put("title",planTitle.trim()).put("zone",zone.trim()).put("start_date",start).put("end_date",end)
            .put("goals",JSONArray()).put("tasks",JSONArray())
        val goals=next.getJSONArray("goals")
        goals.put(JSONObject().put("id",goalId).put("title",goalTitle.trim()).put("description",""))
        next.put("schema_version",2)
        val tasks=next.objects("tasks").map { it.copyJson().apply {
            if(!has("icon")) put("icon","task")
            if(!has("category")) put("category","general")
            if(!has("target")) put("target",1)
            if(!has("enabled")) put("enabled",true)
        } }
        next.put("tasks",JSONArray(tasks+taskPayload()))
        return next
    }
}

@Composable internal fun LifeEditorPage(e:LifeEditorState,busy:Boolean,onIcons:()->Unit,onArchive:()->Unit) {
    val w=lifeWords();val l=w::t
    Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally) {
        Box(Modifier.size(72.dp).clickable(enabled=!busy,onClick=onIcons),contentAlignment=Alignment.Center) { LifeArtwork(e.icon,54.dp) }
        LifeSmall(l("点击更换图标","Tap to change icon"))
    }
    if(e.newPlan) {
        LifeHeading(l("创建生活计划","Create a life plan"))
        LifePanel {
            LifeField(l("计划名称","Plan name"),e.planTitle,{e.planTitle=it},!busy,max=160)
            LifeField(l("起始日期 YYYY-MM-DD","Start YYYY-MM-DD"),e.start,{e.start=it},!busy,max=10)
            LifeField(l("结束日期 YYYY-MM-DD","End YYYY-MM-DD"),e.end,{e.end=it},!busy,max=10)
            LifeField(l("计划时区","Plan time zone"),e.zone,{e.zone=it},!busy,max=80)
            LifeToggle(l("合成测试计划","Sample test plan"),e.sample,!busy){e.sample=it}
            LifeSmall(l("真实计划与测试计划的积分及记录独立。","Real and sample plan records remain separate."))
        }
    }
    LifeHeading(l("基本信息","Basic information"))
    LifePanel {
        LifeField(if(e.task) l("任务名称","Task name") else l("心愿名称","Wish name"),e.name,{e.name=it},!busy)
        if(e.task) {
            LifeSmall(l("所属分组","Category"))
            val groups=(listOf("general","health","sports","study","life")+e.category).distinct()
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                groups.forEach { g -> FilterChip(e.category==g,{e.category=g},{Text(w.group(g))},enabled=!busy) }
            }
            if(e.needsGoal) LifeField(l("所属目标","Goal name"),e.goalTitle,{e.goalTitle=it},!busy)
            else {
                LifeSmall(l("所属计划目标","Plan goal"))
                e.plan?.objects("goals").orEmpty().forEach { goal ->
                    Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.fillMaxWidth().clickable(enabled=!busy){e.goalId=goal.getString("id")}) {
                        RadioButton(e.goalId==goal.getString("id"),{e.goalId=goal.getString("id")},enabled=!busy)
                        Text(goal.optString("title"))
                    }
                }
            }
        }
        LifeField(if(e.task) l("单次获得金币","Coins per check-in") else l("兑换所需金币","Coin cost"),e.cost,{e.cost=it.filter(Char::isDigit)},!busy,max=6)
    }
    LifeHeading(if(e.task) l("打卡计划","Schedule") else l("兑换规则","Redemption rule"))
    LifePanel {
        if(e.task) {
            val modes=listOf("daily","weekly","once")
            LifeSegments(listOf(l("每天","Daily"),l("每周指定","Weekdays"),l("一次性","Once")),modes.indexOf(e.repeat),!busy){e.repeat=modes[it]}
            LifeField(l("每日完成次数","Daily target"),e.target,{e.target=it.filter(Char::isDigit)},!busy,max=2)
            if(e.repeat=="weekly") {
                LifeSmall(l("执行日期","Scheduled days"))
                val days=if(w.chinese) listOf("一","二","三","四","五","六","日") else listOf("M","T","W","T","F","S","S")
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                    days.forEachIndexed { i,day -> FilterChip(i+1 in e.weekdays,{e.weekdays=if(i+1 in e.weekdays)e.weekdays-(i+1) else e.weekdays+(i+1)},
                        {Text(day,fontSize=12.sp)},modifier=Modifier.widthIn(min=44.dp),enabled=!busy) }
                }
            }
            if(e.repeat=="once") LifeField(l("执行日期 YYYY-MM-DD","Date YYYY-MM-DD"),e.once,{e.once=it},!busy,max=10)
            val rule=when(e.repeat) {
                "weekly" -> l("每周指定日","Selected weekdays")+" "+e.weekdays.sorted().joinToString(", ")
                "once" -> e.once
                else -> l("每天","Daily")
            }
            LifeNote(rule+" · "+l("每天目标","Target/day")+" "+e.target+" · "+l("单次金币","Coins/check-in")+" "+e.cost)
            e.original?.optJSONObject("time_window")?.let { LifeSmall(l("原建议时间","Existing suggested time")+": "+it.optString("start")+"–"+it.optString("end")) }
        } else LifeSmall(l("不限兑换次数；兑换时校验实际可用金币。","Unlimited redemptions, subject to available coins."))
    }
    LifeHeading(l("详细描述","Details"))
    LifePanel {
        LifeField(l("描述（可选）","Description (optional)"),e.description,{e.description=it},!busy,true,1200)
        if(e.task) LifeField(l("完成条件","Completion condition"),e.completion,{e.completion=it},!busy,true,500)
    }
    if(e.original!=null) {
        TextButton(onClick=onArchive,enabled=!busy,modifier=Modifier.fillMaxWidth().testTag("life-editor-archive")) {
            Text(if(e.enabled) l("停用并保留历史","Archive and keep history") else l("恢复启用","Restore"),color=MaterialTheme.colorScheme.error)
        }
    }
}

@Composable internal fun LifeIconPicker(current:String,onSelect:(String)->Unit) {
    val w=lifeWords();val l=w::t
    var query by remember { mutableStateOf("") }
    LifeField(l("搜索图标","Search icons"),query,{query=it},max=80)
    val groups=lifeGlyphs.filter { it.group!="feedback" }.filter {
        query.isBlank() || it.key.contains(query,true)||it.zh.contains(query,true)||it.en.contains(query,true)||w.group(it.group).contains(query,true)
    }.groupBy { it.group }
    if(groups.isEmpty()) LifeNote(l("未找到图标","No matching icons"))
    groups.forEach { (group,glyphs) ->
        LifeHeading(w.group(group))
        glyphs.chunked(6).forEach { row ->
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                row.forEach { glyph ->
                    Surface(modifier=Modifier.weight(1f).heightIn(min=68.dp).clickable { onSelect(glyph.key) },
                        color=if(current==glyph.key) LocalLifePalette.current.tint else LocalLifePalette.current.card,
                        shape=androidx.compose.foundation.shape.RoundedCornerShape(8.dp)) {
                        Column(Modifier.padding(4.dp),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.spacedBy(3.dp)) {
                            LifeArtwork(glyph.key,32.dp)
                            Text(if(w.chinese)glyph.zh else glyph.en,fontSize=10.sp,maxLines=2)
                        }
                    }
                }
                repeat(6-row.size){Spacer(Modifier.weight(1f))}
            }
        }
    }
}
