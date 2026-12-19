package io.droyagent.app.nativeui.life.ui

import java.time.LocalDate
import org.json.JSONArray
import org.json.JSONObject

/** Presentation decisions only. Business state and permissions come from the service. */
internal object LifeUiPolicy {
    private const val MAX_TASK_XP = 100_000
    val rootPages=listOf("today","achievements","shop","records")
    val periods=listOf("daily","weekly","weekly_count","once")
    val recordKinds=listOf("all","check_in","redeem","achievement")

    fun gridColumns(widthDp:Float,fontScale:Float):Int =
        if(widthDp < 270f || fontScale >= 1.8f) 1
        else if(widthDp < 330f || fontScale >= 1.3f) 2 else 3

    fun isWeeklyCard(period:String):Boolean = period=="weekly_count"

    fun writePeriod(task:JSONObject,period:String,weekdays:Set<Int>,once:String) {
        require(period in periods)
        task.put("repeat",period)
        task.remove("weekdays")
        task.remove("date")
        when(period) {
            "weekly" -> task.put("weekdays",JSONArray(weekdays.sorted()))
            "once" -> task.put("date",once)
        }
    }

    // Root Life view counts the current local day. Cycle.daysRemaining deliberately does not.
    fun weekDaysRemaining(view:JSONObject):Int? =
        (view.opt("week_days_remaining") as? Number)?.toInt()?.takeIf { it in 1..7 }

    fun progress(count:Int,target:Int):Float = if(target>0) (count.toFloat()/target).coerceIn(0f,1f) else 0f

    fun defaultXp(points:Int):Int = points.coerceIn(0,1000)*10
    fun validXpEdit(override:String?,originallyExplicit:Boolean):Boolean =
        if(override.isNullOrEmpty()) !originallyExplicit else override.toIntOrNull()?.let { it in 1..MAX_TASK_XP }==true

    /** A null override stays inferred. An inferred zero is never sent as an explicit XP value. */
    fun writeXp(task:JSONObject,override:String?,originallyExplicit:Boolean) {
        require(validXpEdit(override,originallyExplicit))
        if(!override.isNullOrEmpty()) task.put("xp",override.toInt())
    }

    fun recordGroups(entries:List<JSONObject>):Map<String,List<JSONObject>> =
        entries.groupBy { it.optString("day") }.toSortedMap(reverseOrder())

    /** Plan-local date strings, not the phone's time zone or week of calendar year. */
    fun canUndoOnDay(originalDay:String,currentDay:String,period:String):Boolean {
        val original=runCatching { LocalDate.parse(originalDay) }.getOrNull() ?: return false
        val current=runCatching { LocalDate.parse(currentDay) }.getOrNull() ?: return false
        if(original==current) return true
        if(original>current||!isWeeklyCard(period)) return false
        return original.minusDays(original.dayOfWeek.value.toLong()-1)==current.minusDays(current.dayOfWeek.value.toLong()-1)
    }

    fun celebrate(changed:Boolean,kind:String):Boolean = changed && kind == "redeem"
    fun soundBlock(enabled:Boolean):String? = if(enabled) null else "app_disabled"
    fun canConfirmSync(ready:Boolean,busy:Boolean):Boolean = ready && !busy
}
