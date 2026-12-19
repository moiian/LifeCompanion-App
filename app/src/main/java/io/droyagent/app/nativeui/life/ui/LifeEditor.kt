package io.droyagent.app.nativeui.life.ui

import io.droyagent.app.R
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
    private val originallyExplicitXp=task && original?.has("xp")==true && original.isNull("xp")==false
    private var xpOverride by mutableStateOf(if(originallyExplicitXp) original?.optInt("xp")?.toString() else null)
    val xpText get()=xpOverride.orEmpty()
    val effectiveXp get()=LifeUiPolicy.previewXp(xpOverride,cost)
    val resetXp get()=originallyExplicitXp && xpOverride==null
    fun changeXp(value:String) { xpOverride=LifeUiPolicy.xpInput(value) }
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
    private fun snapshot()=listOf(name,icon,cost,description,completion,category,target,repeat,xpOverride.orEmpty(),weekdays.sorted().joinToString(","),goalId,goalTitle,
        enabled.toString(),planTitle,zone,start,end,once,sample.toString()).joinToString("\u001f")
    private val initial=snapshot()
    fun dirty()=snapshot()!=initial
    fun validation():String? {
        val l=words::r
        if(name.isBlank()) return l(R.string.life_u_56ee7c51)
        if(!task) return if(cost.toIntOrNull()?.let { it in 1..100000 }!=true) l(R.string.life_u_a48c78dd) else null
        if(cost.toIntOrNull()?.let { it in 0..1000 }!=true || target.toIntOrNull()?.let { it in 1..99 }!=true || completion.isBlank())
            return l(R.string.life_u_74c14104)
        if(!LifeUiPolicy.validXpEdit(xpOverride))
            return l(R.string.life_daily_xp_invalid)
        if(repeat !in LifeUiPolicy.periods) return l(R.string.life_daily_repeat_invalid)
        if(needsGoal && goalTitle.isBlank()) return l(R.string.life_u_0c5f02ed)
        if(repeat=="weekly" && weekdays.isEmpty()) return l(R.string.life_u_136230b6)
        val from=runCatching { LocalDate.parse(start) }.getOrNull()
        val to=runCatching { LocalDate.parse(end) }.getOrNull()
        if(newPlan && (planTitle.isBlank() || from==null || to==null || to<from || to>from.plusDays(365) || runCatching { ZoneId.of(zone) }.isFailure))
            return l(R.string.life_u_9b48918f)
        if(repeat=="once") {
            val day=runCatching { LocalDate.parse(once) }.getOrNull()
            if(day==null||from==null||to==null||day<from||day>to) return l(R.string.life_u_00f61d7e)
        }
        return null
    }
    fun taskPayload():JSONObject {
        val result=JSONObject().put("id",id).put("goal_id",goalId).put("title",name.trim()).put("description",description.trim())
            .put("completion",completion.trim()).put("points",cost.toInt()).put("icon",icon)
            .put("category",category).put("target",target.toInt()).put("enabled",enabled)
        LifeUiPolicy.writeXp(result,xpOverride)
        LifeUiPolicy.writePeriod(result,repeat,weekdays,once)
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
    val w=lifeWords();val l=w::r
    Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.CenterHorizontally) {
        Box(Modifier.size(72.dp).clickable(enabled=!busy,onClick=onIcons),contentAlignment=Alignment.Center) { LifeArtwork(e.icon,54.dp) }
        LifeSmall(l(R.string.life_u_785802a3))
    }
    if(e.newPlan) {
        LifeHeading(l(R.string.life_u_d004abd5))
        LifePanel {
            LifeField(l(R.string.life_u_6a3d2fed),e.planTitle,{e.planTitle=it},!busy,max=160)
            LifeField(l(R.string.life_u_a4c62d33),e.start,{e.start=it},!busy,max=10)
            LifeField(l(R.string.life_u_8bb02030),e.end,{e.end=it},!busy,max=10)
            LifeField(l(R.string.life_u_5731f244),e.zone,{e.zone=it},!busy,max=80)
            LifeToggle(l(R.string.life_u_07d18fbb),e.sample,!busy){e.sample=it}
            LifeSmall(l(R.string.life_u_34e45a40))
        }
    }
    LifeHeading(l(R.string.life_u_bb3b57b7))
    LifePanel {
        LifeField(if(e.task) l(R.string.life_u_801e7d48) else l(R.string.life_u_e290418c),e.name,{e.name=it},!busy)
        if(e.task) {
            LifeSmall(l(R.string.life_u_b5194307))
            val groups=(listOf("general","health","sports","study","life")+e.category).distinct()
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                groups.forEach { g -> FilterChip(e.category==g,{e.category=g},{Text(w.group(g))},enabled=!busy) }
            }
            if(e.needsGoal) LifeField(l(R.string.life_u_00d226e2),e.goalTitle,{e.goalTitle=it},!busy)
            else {
                LifeSmall(l(R.string.life_u_b9e87a9d))
                e.plan?.objects("goals").orEmpty().forEach { goal ->
                    Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.fillMaxWidth().clickable(enabled=!busy){e.goalId=goal.getString("id")}) {
                        RadioButton(e.goalId==goal.getString("id"),{e.goalId=goal.getString("id")},enabled=!busy)
                        Text(goal.optString("title"))
                    }
                }
            }
        }
        LifeField(if(e.task) l(R.string.life_u_989e7bfa) else l(R.string.life_u_33e3386e),e.cost,{e.cost=it.filter { c -> c in '0'..'9' }},!busy,max=6)
        if(e.task) {
            LifeField(l(R.string.life_daily_xp_per_checkin),e.xpText,e::changeXp,!busy,max=6,placeholder=e.effectiveXp)
            LifeSmall(l(R.string.life_daily_xp_help))
        }
    }
    if(e.task) {
        LifeHeading(l(R.string.life_u_c95ee2cf))
        LifePanel {
            val modes=LifeUiPolicy.periods
            val labels=listOf(l(R.string.life_u_7e7ba704),l(R.string.life_daily_repeat_week_days),l(R.string.life_daily_repeat_week_count),l(R.string.life_u_4e8d70a4))
            modes.chunked(2).forEachIndexed { line, row ->
                LifeSegments(labels.subList(line*2,line*2+row.size),row.indexOf(e.repeat),!busy){e.repeat=row[it]}
            }
            LifeField(l(when(e.repeat) {
                "once"->R.string.life_once_target
                "weekly_count"->R.string.life_daily_week_target
                else->R.string.life_u_05a41f42
            }),
                e.target,{e.target=it.filter { c -> c in '0'..'9' }},!busy,max=2)
            if(e.repeat=="weekly") {
                LifeSmall(l(R.string.life_u_6918eb40))
                val days=if(w.chinese) listOf("一","二","三","四","五","六","日") else listOf("M","T","W","T","F","S","S")
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                    days.forEachIndexed { i,day -> FilterChip(i+1 in e.weekdays,{e.weekdays=if(i+1 in e.weekdays)e.weekdays-(i+1) else e.weekdays+(i+1)},
                        {Text(day,fontSize=12.sp)},modifier=Modifier.widthIn(min=44.dp),enabled=!busy) }
                }
            }
            if(e.repeat=="once") LifeField(l(R.string.life_u_587a1cfa),e.once,{e.once=it},!busy,max=10)
            val rule=when(e.repeat) {
                "weekly" -> l(R.string.life_u_90198466)+" "+LifeUiPolicy.weekdayLabels(e.weekdays,w.chinese)
                "weekly_count" -> l(R.string.life_daily_repeat_week_count)
                "once" -> e.once
                else -> l(R.string.life_u_7e7ba704)
            }
            LifeNote(rule+" · "+l(R.string.life_u_7bb69ea2)+" "+e.target+" · "+l(R.string.life_u_7cbd7c90)+" "+e.cost+
                " · "+e.effectiveXp+" XP")
            e.original?.optJSONObject("time_window")?.let { LifeSmall(l(R.string.life_u_7eff1c83)+": "+it.optString("start")+"–"+it.optString("end")) }
        }
    }
    LifeHeading(l(R.string.life_u_be451a1c))
    LifePanel {
        LifeField(l(R.string.life_u_c2bb95b6),e.description,{e.description=it},!busy,true,1200)
        if(e.task) LifeField(l(R.string.life_u_3c65c499),e.completion,{e.completion=it},!busy,true,500)
    }
    if(e.original!=null) {
        TextButton(onClick=onArchive,enabled=!busy,modifier=Modifier.fillMaxWidth().testTag("life-editor-archive")) {
            Text(if(e.enabled) l(R.string.life_u_eb60a1ad) else l(R.string.life_u_bd7a21d1),color=MaterialTheme.colorScheme.error)
        }
    }
}

@Composable internal fun LifeIconPicker(current:String,onSelect:(String)->Unit) {
    val w=lifeWords();val l=w::r
    var query by remember { mutableStateOf("") }
    LifeField(l(R.string.life_u_876a17aa),query,{query=it},max=80)
    val groups=lifeGlyphs.filter { it.group!="feedback" }.filter {
        query.isBlank() || it.key.contains(query,true)||it.zh.contains(query,true)||it.en.contains(query,true)||w.group(it.group).contains(query,true)
    }.groupBy { it.group }
    if(groups.isEmpty()) LifeNote(l(R.string.life_u_684664e8))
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
