package io.droyagent.app.nativeui.life

import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.settings.DataRepositoryException
import org.json.JSONArray
import org.json.JSONObject

internal data class LifePartner(val id: String, val nickname: String, val avatar: String?)
internal data class LifeAffectTone(val key: String, val label: String, val emoji: String?, val tier: Int?, val source: String?)
internal data class LifeAffect(val valid: Boolean, val freshness: String?, val computedAt: String?,
    val mood: LifeAffectTone?, val primaryBadge: LifeAffectTone?, val emotions: List<LifeAffectTone>)
internal data class LifeGiftReveal(val wishId: String, val wishTitle: String, val wishIcon: String,
    val wishDescription: String, val revealMessage: String, val fulfillment: String, val claimedAt: String)
internal data class LifeGift(val slotId: String, val cycleKey: String, val tier: String, val level: Int?,
    val partner: LifePartner?, val threshold: Int, val progress: Int, val remaining: Int, val eligible: Boolean,
    val status: String, val claimed: Boolean, val preparing: Boolean, val awaitingPartner: Boolean,
    val teaserQuote: String, val reveal: LifeGiftReveal?)
internal data class LifeClaimResult(val newClaim: Boolean, val gift: LifeGift)
internal data class LifeSeasonBadge(val level: Int, val titleKey: String, val unlocked: Boolean, val unlockedAt: String?)
internal data class LifeCollectionBadge(val level: Int, val titleKey: String, val unlocked: Boolean,
    val firstUnlockedAt: String?, val lastUnlockedAt: String?, val seasonsEarned: Int)
internal data class LifeCycle(val cycleKey: String, val kind: String, val startDay: String, val endDay: String,
    val daysRemaining: Int, val closed: Boolean, val closedAt: String?, val slots: List<LifeGift>,
    val partner: LifePartner?, val completed: Int, val level: Int, val titleKey: String, val xp: Int,
    val maxXp: Int, val currentLevelXp: Int, val nextLevelNeedXp: Int, val progressPercent: Int,
    val nextLevelRemainingXp: Int, val thresholds: List<Int>, val badges: List<LifeSeasonBadge>)
internal data class LifeAchievementOverview(val week: LifeCycle?, val month: LifeCycle?,
    val badgeCollection: List<LifeCollectionBadge>, val historyUnclaimed: Int, val affect: LifeAffect?)
internal data class LifeSeasonSummary(val cycleKey: String, val kind: String, val startDay: String, val endDay: String,
    val closedAt: String?, val unclaimed: Int, val completed: Int, val level: Int, val xp: Int, val badgesUnlocked: Int)
internal data class LifeSeasonPage(val items: List<LifeSeasonSummary>, val total: Int, val nextOffset: Int?)
internal data class LifeWish(val id: String, val title: String, val icon: String, val tier: String,
    val description: String, val disabled: Boolean, val createdAt: String?, val updatedAt: String?)

internal object LifeAchievementContract {
    private fun JSONObject.actualBoolean(name: String) = opt(name) == true
    private fun JSONObject.textOrNull(name: String): String? = opt(name) as? String
    private fun JSONObject.intOrNull(name: String): Int? = (opt(name) as? Number)?.toInt()
    private fun <T> JSONArray?.objects(parse: (JSONObject) -> T): List<T> =
        if (this == null) emptyList() else List(length()) { parse(getJSONObject(it)) }

    private fun partner(v: JSONObject) = LifePartner(v.getString("id"), v.getString("nickname"), v.textOrNull("avatar"))
    private fun tone(v: JSONObject) = LifeAffectTone(v.optString("key"), v.optString("label"),
        v.textOrNull("emoji")?.takeIf(String::isNotBlank), v.intOrNull("tier"), v.textOrNull("source"))
    private fun affect(v: JSONObject) = LifeAffect(v.actualBoolean("valid"), v.textOrNull("freshness"), v.textOrNull("computedAt"),
        v.optJSONObject("mood")?.let(::tone), v.optJSONObject("primaryBadge")?.let(::tone), v.optJSONArray("emotions").objects(::tone))

    // Deliberately allowlist and copy into flat DTOs. Do not retain any source JSON
    // in presentation state or project reveal fields based on eligibility alone.
    fun gift(v: JSONObject): LifeGift {
        val claimed = v.actualBoolean("claimed") && v.optString("status") == "claimed"
        val reveal = if (claimed) LifeGiftReveal(v.getString("wishId"), v.getString("wishTitle"),
            v.getString("wishIcon"), v.getString("wishDescription"), v.getString("revealMessage"),
            v.getString("fulfillment"), v.getString("claimedAt")) else null
        val status = v.optString("status").takeIf { it in setOf("locked", "ready", "failed", "empty_pool") }
        val preparing = v.actualBoolean("preparing")
        val eligible = v.actualBoolean("eligible")
        return LifeGift(v.getString("slotId"), v.getString("cycleKey"), v.getString("tier"), v.intOrNull("level"),
            v.optJSONObject("partner")?.let(::partner), v.getInt("threshold"), v.getInt("progress"),
            v.getInt("remaining"), eligible,
            if (claimed) "claimed" else if (status == "ready" && (!eligible || preparing)) "locked" else status ?: "locked",
            claimed, preparing, v.actualBoolean("awaitingPartner"), v.textOrNull("teaserQuote").orEmpty(), reveal)
    }

    fun claim(v: JSONObject): LifeClaimResult {
        val gift = gift(v.getJSONObject("gift"))
        return LifeClaimResult(v.actualBoolean("newClaim") && gift.claimed, gift)
    }

    private fun seasonBadge(v: JSONObject) = LifeSeasonBadge(v.getInt("level"), v.getString("titleKey"),
        v.actualBoolean("unlocked"), v.textOrNull("unlockedAt"))
    private fun collectionBadge(v: JSONObject) = LifeCollectionBadge(v.getInt("level"), v.getString("titleKey"),
        v.actualBoolean("unlocked"), v.textOrNull("firstUnlockedAt"), v.textOrNull("lastUnlockedAt"), v.getInt("seasonsEarned"))

    fun cycle(v: JSONObject): LifeCycle {
        val thresholds = v.optJSONArray("thresholds")
        return LifeCycle(v.getString("cycleKey"), v.getString("kind"), v.getString("startDay"), v.getString("endDay"),
            v.getInt("daysRemaining"), v.actualBoolean("closed"), v.textOrNull("closedAt"),
            v.getJSONArray("slots").objects(::gift), v.optJSONObject("partner")?.let(::partner), v.optInt("completed"),
            v.optInt("level"), v.optString("titleKey"), v.optInt("xp"), v.optInt("maxXp"), v.optInt("currentLevelXp"),
            v.optInt("nextLevelNeedXp"), v.optInt("progressPercent").coerceIn(0, 100), v.optInt("nextLevelRemainingXp"),
            thresholds?.let { List(it.length()) { index -> it.getInt(index) } }.orEmpty(),
            v.optJSONArray("badges").objects(::seasonBadge))
    }

    fun overview(v: JSONObject) = LifeAchievementOverview(v.optJSONObject("week")?.let(::cycle), v.optJSONObject("month")?.let(::cycle),
        v.getJSONArray("badgeCollection").objects(::collectionBadge), v.getInt("historyUnclaimed"), v.optJSONObject("affect")?.let(::affect))
    private fun seasonSummary(v: JSONObject) = LifeSeasonSummary(v.getString("cycleKey"), v.getString("kind"),
        v.getString("startDay"), v.getString("endDay"), v.textOrNull("closedAt"), v.getInt("unclaimed"),
        v.optInt("completed"), v.optInt("level"), v.optInt("xp"), v.optInt("badgesUnlocked"))
    fun history(v: JSONObject) = LifeSeasonPage(v.getJSONArray("items").objects(::seasonSummary), v.getInt("total"), v.intOrNull("nextOffset"))
    fun wish(v: JSONObject) = LifeWish(v.getString("id"), v.getString("title"), v.getString("icon"), v.getString("tier"),
        v.optString("description"), v.actualBoolean("disabled"), v.textOrNull("created_at"), v.textOrNull("updated_at"))
    fun wishes(v: JSONObject) = v.getJSONArray("items").objects(::wish)
}

internal fun lifeAchievementTitleResource(titleKey: String): Int = when (titleKey) {
    "life_achievement_first_steps" -> R.string.life_achievement_first_steps
    "life_achievement_small_wins" -> R.string.life_achievement_small_wins
    "life_achievement_keep_moving" -> R.string.life_achievement_keep_moving
    "life_achievement_steady_effort" -> R.string.life_achievement_steady_effort
    "life_achievement_finding_rhythm" -> R.string.life_achievement_finding_rhythm
    "life_achievement_in_order" -> R.string.life_achievement_in_order
    "life_achievement_perseverance" -> R.string.life_achievement_perseverance
    "life_achievement_time_well_spent" -> R.string.life_achievement_time_well_spent
    "life_achievement_shining" -> R.string.life_achievement_shining
    "life_achievement_life_artist" -> R.string.life_achievement_life_artist
    else -> R.string.life_achievement_level_unknown
}

internal fun lifeErrorResource(error: Throwable): Int = lifeErrorCodeResource(when (error) {
    is NativeApiException -> error.code
    is LifeSyncException -> error.code
    is DataRepositoryException -> error.code
    is org.json.JSONException -> "malformed_response"
    else -> null
})

internal fun lifeErrorCodeResource(code: String?): Int = when (code) {
    "runtime_unavailable", "LIFE_NOT_READY", "LIFE_HOOK_NOT_READY", "LIFE_START_NOT_READY", "service_temporarily_unavailable" -> R.string.life_error_runtime
    "network_error", "LIFE_GIT_NETWORK", "LIFE_GIT_HTTP" -> R.string.life_error_network
    "malformed_response" -> R.string.life_error_response
    "LIFE_ACHIEVEMENT_NOT_FOUND", "LIFE_COMPANION_NOT_FOUND", "LIFE_REWARD_NOT_FOUND", "LIFE_TASK_NOT_FOUND", "LIFE_WISH_NOT_FOUND" -> R.string.life_error_not_found
    "LIFE_ACHIEVEMENT_NOT_READY" -> R.string.life_error_not_ready
    "LIFE_ACHIEVEMENT_NOT_RETRYABLE" -> R.string.life_error_not_retryable
    "LIFE_WISH_EXISTS", "LIFE_TASK_ID_REUSED", "LIFE_SAMPLE_ID_CONFLICT" -> R.string.life_error_already_exists
    "LIFE_INVALID_ACHIEVEMENT", "LIFE_INVALID_DOCUMENT", "LIFE_ZONE_CONFLICT", "LIFE_PLAN_SCHEMA_DOWNGRADE", "LIFE_SCHEMA_UNSUPPORTED" -> R.string.life_error_invalid
    "LIFE_EVENT_CONFLICT", "LIFE_HISTORY_CONFLICT", "LIFE_LEDGER_CONFLICT", "LIFE_PLAN_CONFLICT", "LIFE_REQUIREMENTS_CONFLICT", "LIFE_REWARD_CONFLICT", "LIFE_STALE_DAY", "LIFE_STALE_PLAN", "LIFE_SYNC_CONFLICT", "LIFE_GIT_CONFLICT" -> R.string.life_error_refresh
    "LIFE_RESTORE_PLAN_REQUIRED" -> R.string.life_restore_plan_required
    "LIFE_PLAN_REQUIRED", "LIFE_SOURCE_REQUIRED" -> R.string.life_error_plan
    "LIFE_REWARD_BALANCE" -> R.string.life_error_balance
    "LIFE_ALREADY_REFUNDED" -> R.string.life_error_already_refunded
    "LIFE_HISTORY_FULL", "LIFE_TASK_FULL", "LIFE_WISH_LIMIT", "LIFE_REWARD_LIMIT", "LIFE_FEEDBACK_TOO_LARGE", "LIFE_GIT_DOCUMENT" -> R.string.life_error_full
    "LIFE_TASK_ARCHIVE_REQUIRED" -> R.string.life_error_archive
    "LIFE_SYNC_PENDING", "LIFE_GIT_UNCONFIRMED" -> R.string.life_error_pending
    "LIFE_GIT_PRIVATE", "LIFE_GIT_PATH", "LIFE_GIT_CONFIG", "LIFE_GIT_KEY", "LIFE_GIT_AUTH", "DATA_RECONNECT", "DATA_STORE", "DATA_REPOSITORY_UNCONFIGURED" -> R.string.life_error_repository
    "LIFE_GIT_MISSING" -> R.string.life_error_backup_missing
    "LIFE_GIT_RATE" -> R.string.life_error_rate
    else -> R.string.life_error_generic
}
