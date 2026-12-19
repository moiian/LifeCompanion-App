package io.droyagent.app.nativeui.life.ui

import androidx.compose.runtime.*
import io.droyagent.app.nativeui.life.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import org.json.JSONObject

internal enum class AchievementLook { Claimed, Ready, Next, Locked }

internal object AchievementPolicy {
    fun look(status: String, isNext: Boolean): AchievementLook = when (status) {
        "claimed" -> AchievementLook.Claimed
        "ready" -> AchievementLook.Ready
        else -> if (isNext) AchievementLook.Next else AchievementLook.Locked
    }

    // The current level interval is a fractional position within the two-level
    // branch span. Never derive authoritative XP or badge ownership on-device.
    fun branchFill(from: Int, to: Int, level: Int, percent: Int): Float =
        if (to <= from) 0f else
            ((level - from + percent.coerceIn(0, 100) / 100f) / (to - from)).coerceIn(0f, 1f)

    fun collectionTreatment(unlocked: Boolean, level: Int, nextMissing: Int?): BadgeTreatment = when {
        unlocked -> BadgeTreatment.Earned
        level == nextMissing -> BadgeTreatment.Next
        else -> BadgeTreatment.Locked
    }
    fun canCelebrate(newClaim: Boolean, revealed: Boolean) = newClaim && revealed

    fun emotion(primary: String?, mood: String?): String? =
        primary?.takeIf(String::isNotBlank) ?: mood?.takeIf(String::isNotBlank)
}

internal data class AchievementDialog(
    val gift: LifeGift,
    val canCelebrate: Boolean = false,
)

internal class LifeAchievementController(
    private val client: NativeLifeClient,
    private val scope: CoroutineScope,
    private val onMutated: suspend () -> Unit,
    private val onCelebrate: () -> Unit,
    private val onError: (Throwable) -> Unit,
) {
    var preferences by mutableStateOf<JSONObject?>(null)
    var overview by mutableStateOf<LifeAchievementOverview?>(null); private set
    var wishes by mutableStateOf<List<LifeWish>?>(null); private set
    var pastSeasons by mutableStateOf<LifeSeasonPage?>(null); private set
    var season by mutableStateOf<LifeCycle?>(null); private set
    var wishEdit by mutableStateOf<LifeWish?>(null); private set
    var seasonKey by mutableStateOf<String?>(null); private set
    var dialog by mutableStateOf<AchievementDialog?>(null); private set
    var busy by mutableStateOf(false); private set
    var loading by mutableStateOf(false); private set
    var loadFailed by mutableStateOf(false); private set

    private fun action(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            try { block() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { onError(e) }
            finally { busy = false }
        }
    }
    suspend fun load(page: String) {
        loading = true
        loadFailed = false
        try {
            when (page) {
                "achievements", "badges" -> overview = client.achievements()
                "wishes" -> wishes = client.wishPool()
                "seasons" -> pastSeasons = client.achievementHistory()
                "season-detail" -> season = seasonKey?.let { client.achievementSeason(it) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadFailed = true
            onError(e)
        } finally {
            loading = false
        }
    }
    suspend fun refreshAfterRestore() {
        // Drop the old domain's cached snapshots before reading restored state.
        overview = null
        wishes = null
        pastSeasons = null
        season = null
        dialog = null
        var failure: Exception? = null
        try { overview = client.achievements() }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { failure = e }
        try { wishes = client.wishPool() }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { if (failure == null) failure = e }
        failure?.let(onError)
    }
    fun dismiss() { if (!busy) dialog = null }
    fun open(gift: LifeGift) {
        if (busy) return
        dialog = AchievementDialog(gift)
        if (gift.claimed) action { dialog = AchievementDialog(client.reviewGift(gift.slotId)) }
    }
    fun claim(gift: LifeGift) = action {
        val result = client.claimGift(gift.slotId)
        val celebrate = AchievementPolicy.canCelebrate(result.newClaim, result.gift.reveal != null)
        dialog = AchievementDialog(result.gift, celebrate)
        if (celebrate) onCelebrate()
        onMutated()
        reloadGiftSurface(gift.cycleKey)
    }
    fun retry(gift: LifeGift) = action {
        dialog = AchievementDialog(client.retryGift(gift.slotId))
        reloadGiftSurface(gift.cycleKey)
    }
    fun refreshGift(gift: LifeGift) = action {
        dialog = AchievementDialog(client.reviewGift(gift.slotId))
        reloadGiftSurface(gift.cycleKey)
    }
    private suspend fun reloadGiftSurface(cycleKey: String) {
        overview = client.achievements()
        if (seasonKey == cycleKey) season = client.achievementSeason(cycleKey)
    }
    fun moreSeasons() {
        val current = pastSeasons ?: return
        val next = current.nextOffset ?: return
        action {
            val result = client.achievementHistory(offset = next)
            if (pastSeasons === current) {
                pastSeasons = result.copy(items = (current.items + result.items).distinctBy { it.cycleKey })
            }
        }
    }
    fun selectSeason(key: String) {
        if (seasonKey != key) season = null
        seasonKey = key
    }
    fun selectWish(wish: LifeWish?) { wishEdit = wish }
    fun saveWish(title: String, icon: String, tier: String, description: String, done: () -> Unit) {
        val id = wishEdit?.id
        action {
            client.editWish(if (id == null) "add" else "edit", id, title, icon, tier, description)
            done()
        }
    }
    fun toggleWish(wish: LifeWish, done: () -> Unit) = action {
        client.editWish(if (wish.disabled) "restore" else "disable", id = wish.id)
        done()
    }
}

@Composable
internal fun rememberLifeAchievementController(
    client: NativeLifeClient,
    prefs: JSONObject?,
    onMutated: suspend () -> Unit,
    onError: (Throwable) -> Unit,
): LifeAchievementController {
    val scope = rememberCoroutineScope()
    val mutate by rememberUpdatedState(onMutated)
    val preferences by rememberUpdatedState(prefs)
    val context = LocalContext.current
    val view = LocalView.current
    val error by rememberUpdatedState(onError)
    val state = remember(client, scope, context, view) {
        LifeAchievementController(client, scope, { mutate() }, { lifeAchievementFeedback(context, view, preferences) }, { error(it) })
    }
    SideEffect { state.preferences = prefs }
    return state
}
