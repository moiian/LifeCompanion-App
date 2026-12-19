package io.droyagent.app.nativeui.life.ui

import android.content.Context
import android.media.AudioManager
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.droyagent.app.R
import io.droyagent.app.nativeui.companion.data.NativeCompanionClient
import io.droyagent.app.nativeui.companion.ui.CompanionAvatar
import io.droyagent.app.nativeui.life.*
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

internal val lifeAchievementDestinations =
    setOf("achievements", "wishes", "edit-wish", "seasons", "season-detail", "badges")

internal fun lifeAchievementPageTitle(page: String, editingExisting: Boolean = false): Int = when (page) {
    "wishes" -> R.string.life_a_wishes
    "edit-wish" -> if (editingExisting) R.string.life_a_wish_edit else R.string.life_a_wish_add
    "seasons" -> R.string.life_a_seasons
    "season-detail" -> R.string.life_a_season
    "badges" -> R.string.life_a_badges
    else -> R.string.life_a_tab
}

internal fun lifeAchievementFeedback(context: Context, view: android.view.View, preferences: JSONObject?) {
    val normalRinger = runCatching {
        context.getSystemService(AudioManager::class.java)?.ringerMode == AudioManager.RINGER_MODE_NORMAL
    }.getOrDefault(false)
    playLifeChime(context, normalRinger && preferences?.optBoolean("sound", true) == true, reward = true)
    // View haptics preserve the system haptics setting (no IGNORE_GLOBAL flag).
    if (normalRinger && preferences?.optBoolean("haptic", true) == true) {
        view.performHapticFeedback(android.view.HapticFeedbackConstants.CONFIRM)
    }
}

@Composable
private fun achievementMotion(preferences: JSONObject?): Boolean {
    val context = LocalContext.current
    return preferences?.optBoolean("animation", true) == true && runCatching {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f
    }.getOrDefault(false)
}

@Composable
internal fun LifeAchievementDestination(
    page: String,
    state: LifeAchievementController,
    go: (String) -> Unit,
    back: () -> Unit,
    refreshKey: Int,
) {
    var retryLoad by remember(page) { mutableIntStateOf(0) }
    val seasonKey = state.seasonKey
    LaunchedEffect(page, refreshKey, retryLoad, seasonKey) { state.load(page) }
    val motion = achievementMotion(state.preferences)
    val onGift = state::open
    fun goPool() { state.dismiss(); go("wishes") }
    if (state.loading && when (page) {
            "achievements", "badges" -> state.overview == null
            "wishes" -> state.wishes == null
            "seasons" -> state.pastSeasons == null
            "season-detail" -> state.season == null
            else -> false
        }) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
    }
    if (state.loadFailed) {
        OutlinedButton({ retryLoad++ }, enabled = !state.loading) { Text(stringResource(R.string.life_a_refresh)) }
    }
    when (page) {
        "achievements" -> state.overview?.let {
            AchievementOverviewPage(it, motion, goHistory = { go("seasons") }, goPool = ::goPool,
                goBadges = { go("badges") }, onGift = onGift)
        }
        "wishes" -> state.wishes?.let {
            WishPoolPage(it) { wish -> state.selectWish(wish); go("edit-wish") }
        }
        "edit-wish" -> WishEditorPage(state.wishEdit, state.busy, save = { title, icon, tier, description ->
            state.saveWish(title, icon, tier, description, back)
        }, toggle = { entry -> state.toggleWish(entry, back) })
        "seasons" -> state.pastSeasons?.let { p ->
            SeasonHistoryPage(p, state.busy, state::moreSeasons) { key ->
                state.selectSeason(key)
                go("season-detail")
            }
        }
        "season-detail" -> state.season?.let { SeasonDetailsPage(it, onGift) }
        "badges" -> state.overview?.let { AchievementBadgeCollection(it) }
    }
    state.dialog?.let {
        AchievementGiftDialog(it, state.busy, motion, state::dismiss,
            state::claim, state::retry, state::refreshGift, ::goPool)
    }
}

@Composable
internal fun achievementLocale(): Locale = LocalConfiguration.current.locales[0]

@Composable
private fun AchievementOverviewPage(
    overview: LifeAchievementOverview,
    motion: Boolean,
    goHistory: () -> Unit,
    goPool: () -> Unit,
    goBadges: () -> Unit,
    onGift: (LifeGift) -> Unit,
) {
    val month = overview.month
    val week = overview.week
    val locale = achievementLocale()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(month?.cycleKey?.let { seasonName(it, locale) } ?: stringResource(R.string.life_a_tab),
            Modifier.weight(1f), fontSize = 18.sp, fontWeight = FontWeight.Bold)
        TextButton(goHistory) {
            Column(horizontalAlignment = Alignment.End) {
                Text(stringResource(R.string.life_a_history_link))
                if (overview.historyUnclaimed > 0) {
                    Text(stringResource(R.string.life_a_unclaimed, overview.historyUnclaimed),
                        color = MaterialTheme.colorScheme.error, fontSize = 11.sp)
                }
            }
        }
    }
    if (week == null && month == null) LifeNote(stringResource(R.string.life_a_no_plan))
    if (week != null) AchievementStage(week,
        overview.affect?.takeIf { it.valid }?.let { AchievementPolicy.emotion(it.primaryBadge?.emoji, it.mood?.emoji) },
        motion, onGift)
    if (month != null) {
        val palette = LocalLifePalette.current
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.life_a_growth), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            LifeSmall(stringResource(R.string.life_a_days, month.daysRemaining))
        }
        LifePanel(Modifier.clickable(role = Role.Button, onClick = goBadges), padding = 13) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                LifeBadge(month.level, BadgeTreatment.Earned, Modifier.size(78.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(stringResource(R.string.life_a_level, month.level) + " " +
                        stringResource(lifeAchievementTitleResource(month.titleKey)), fontSize = 17.sp, fontWeight = FontWeight.Bold)
                    LifeSmall(if (month.level >= 10) stringResource(R.string.life_a_max)
                        else stringResource(R.string.life_a_above_progress, month.currentLevelXp, month.nextLevelNeedXp))
                    LifeSmall(stringResource(R.string.life_v11_growth_percent,month.progressPercent))
                    AchievementProgress(month.progressPercent.coerceIn(0, 100) / 100f, palette.primary)
                    LifeSmall(stringResource(R.string.life_a_xp_total, month.xp))
                }
            }
        }
    } else {
        Row {
            TextButton(goBadges) { Text(stringResource(R.string.life_a_badges)) }
            TextButton(goPool) { Text(stringResource(R.string.life_a_wishes_link)) }
        }
    }
    if (month != null) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.life_a_milestones), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            TextButton(goPool) { Text(stringResource(R.string.life_a_wishes_link)) }
        }
        AchievementMilestones(month, onGift, goPool)
    }
}

@Composable
internal fun seasonName(key: String, locale: Locale): String {
    val month = runCatching { YearMonth.parse(key).month }.getOrNull()
        ?: return stringResource(R.string.life_a_tab)
    val name = if (locale.language == "zh") month.value.toString() else month.getDisplayName(TextStyle.FULL, locale)
    return stringResource(R.string.life_a_season_name, name)
}

@Composable
private fun AchievementAvatar(partner: LifePartner, size: Dp, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val client = remember(context.assets) { NativeCompanionClient(context.assets) }
    val loader: suspend (String) -> ByteArray = remember(client) { client::media }
    CompanionAvatar(partner.nickname, partner.avatar.orEmpty(), loader, modifier, size)
}

@Composable
private fun AchievementStage(week: LifeCycle, emoji: String?, motion: Boolean, onGift: (LifeGift) -> Unit) {
    val p = LocalLifePalette.current
    val small = week.slots.firstOrNull { it.tier == "weekly_small" }
    val big = week.slots.firstOrNull { it.tier == "weekly_big" }
    val featured = listOfNotNull(small, big).firstOrNull { !it.claimed } ?: big ?: small
    Column(Modifier.fillMaxWidth().drawBehind {
        val center = Offset(size.width / 2, size.height * .30f)
        val radius = (size.width * .61f).coerceAtLeast(1f)
        drawCircle(Brush.radialGradient(listOf(p.tint, p.bg.copy(alpha = 0f)), center, radius),
            radius, center)
    }.padding(horizontal = 12.dp, vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        val partner = week.partner
        if (partner == null) {
            LifeNote(stringResource(R.string.life_a_no_partner))
        }
        if (partner != null || small != null || big != null) {
            BoxWithConstraints(Modifier.widthIn(max = 380.dp).fillMaxWidth().height(if (partner == null) 116.dp else 206.dp)) {
                if (partner != null) {
                    val avatarSize = minOf(150.dp, (maxWidth - 132.dp).coerceAtLeast(88.dp))
                    Canvas(Modifier.fillMaxSize()) {
                        val center = Offset(size.width / 2f, size.height / 2f)
                        val r = avatarSize.toPx() / 2f + 10.dp.toPx()
                        drawCircle(Brush.radialGradient(listOf(p.card, p.tint, Color.Transparent),
                            center, r * 1.28f), r * 1.28f, center)
                        listOf(0.dp, 12.dp, 24.dp).forEachIndexed { i, layer ->
                            drawCircle(p.line.copy(alpha = if (i == 2) .63f else 1f), r + layer.toPx(), center,
                                style = androidx.compose.ui.graphics.drawscope.Stroke(1.dp.toPx()))
                        }
                    }
                    Box(Modifier.align(Alignment.Center).size(avatarSize + 9.dp)
                        .background(p.card, CircleShape), contentAlignment = Alignment.Center) {
                        AchievementAvatar(partner, avatarSize)
                    }
                    // Compose draws the cloud paper only. The real system emoji is
                    // drawn by Text, with its original glyph colors untouched.
                    if (emoji != null) {
                        Box(Modifier.align(Alignment.TopStart).offset(y = 37.dp)
                            .drawBehind {
                                val w = size.width
                                val h = size.height
                                fun cloud(color: Color, edge: Float) {
                                    drawRoundRect(color, topLeft = Offset(.07f*w-edge,.25f*h-edge),
                                        size = Size(.83f*w+2*edge,.49f*h+2*edge),
                                        cornerRadius = androidx.compose.ui.geometry.CornerRadius(.22f*h+edge))
                                    drawCircle(color, .27f*h+edge, Offset(.34f*w,.39f*h))
                                    drawCircle(color, .28f*h+edge, Offset(.62f*w,.40f*h))
                                    drawCircle(color, .068f*h+edge, Offset(.81f*w,.80f*h))
                                    drawCircle(color, .035f*h+edge, Offset(.93f*w,.90f*h))
                                }
                                if (p.dark) cloud(p.line, 1.dp.toPx())
                                cloud(p.card, 0f)
                            }.padding(horizontal = 13.dp, vertical = 10.dp)) {
                            Text(emoji, fontSize = 26.sp)
                        }
                    }
                    Text("✧", Modifier.align(Alignment.BottomStart).padding(start = 46.dp, bottom = 22.dp),
                        color = p.primary.copy(alpha = .72f), fontSize = 15.sp)
                }
                small?.let {
                    StageGiftBubble(it, motion, Modifier.align(if (partner == null) Alignment.CenterStart else Alignment.TopEnd)
                        .offset(y = if (partner == null) 0.dp else 18.dp), onGift)
                }
                big?.let {
                    StageGiftBubble(it, motion, Modifier.align(if (partner == null) Alignment.CenterEnd else Alignment.BottomEnd)
                        .offset(x = if (partner == null) 0.dp else 3.dp, y = if (partner == null) 0.dp else (-36).dp), onGift)
                }
            }
        }
        if (partner != null) {
            featured?.teaserQuote?.takeIf(String::isNotBlank)?.let {
                Text(it, Modifier.fillMaxWidth().padding(horizontal = 12.dp), textAlign = TextAlign.Center,
                    fontSize = 15.sp, lineHeight = 22.sp)
            }
            if (partner.nickname.isNotBlank()) {
                LifeSmall(stringResource(R.string.life_a_signed, partner.nickname), Modifier.align(Alignment.End))
            }
        }
        if (featured != null && small != null && big != null) {
            Box(Modifier.size(width = 72.dp, height = 64.dp).clickable(
                    onClickLabel = stringResource(R.string.life_a_envelope), role = Role.Button
                ) { onGift(featured) }, contentAlignment = Alignment.Center) {
                if (featured.claimed) Text("💝", fontSize = 35.sp)
                else FeaturedGiftArtwork(featured.tier == "weekly_big", featured.status == "ready")
            }
            Row(Modifier.fillMaxWidth(.84f), verticalAlignment = Alignment.CenterVertically) {
                StageNode(0, true)
                StageTrack(week.completed >= small.threshold, Modifier.weight(1f))
                StageNode(small.threshold, week.completed >= small.threshold)
                StageTrack(week.completed >= big.threshold, Modifier.weight(1f))
                StageNode(big.threshold, week.completed >= big.threshold)
            }
        }
    }
}

@Composable
private fun StageNode(threshold: Int, met: Boolean) {
    val p = LocalLifePalette.current
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(min = 30.dp)) {
        Box(Modifier.size(12.dp).background(if (met) p.primary else p.card, CircleShape)
            .border(2.dp, if (met) p.primary else p.line, CircleShape))
        LifeSmall(threshold.toString(), Modifier.padding(top = 3.dp))
    }
}

@Composable
private fun StageTrack(met: Boolean, modifier: Modifier = Modifier) {
    val p = LocalLifePalette.current
    Box(modifier.offset(y = (-8).dp).height(2.dp).background(if (met) p.primary else p.line))
}

@Composable
private fun StageGiftBubble(gift: LifeGift, motion: Boolean, modifier: Modifier, onGift: (LifeGift) -> Unit) {
    val ready = gift.status == "ready"
    val flash = remember(gift.slotId) { Animatable(0f) }
    LaunchedEffect(ready, motion, gift.slotId) {
        flash.snapTo(0f)
        if (ready && motion) repeat(2) {
            flash.animateTo(1f, tween(550))
            flash.animateTo(0f, tween(550))
        }
    }
    val p = LocalLifePalette.current
    Surface(modifier.size(50.dp), shape = RoundedCornerShape(21.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp,
            if (ready) p.gold.copy(alpha = .55f + .45f * flash.value) else p.line),
        color = if (ready) p.gold.copy(alpha = .13f + .09f * flash.value) else p.card) {
        Box(Modifier.clickable(role = Role.Button, onClickLabel = stringResource(giftTierLabel(gift.tier))) {
            onGift(gift)
        }, contentAlignment = Alignment.Center) {
            Text(when {
                gift.claimed -> "💝"
                gift.tier == "weekly_small" -> "💌"
                else -> "🎁"
            }, fontSize = 25.sp)
        }
    }
}

@Composable
private fun FeaturedGiftArtwork(big: Boolean, ready: Boolean) {
    val dark = LocalLifePalette.current.dark
    Canvas(Modifier.size(58.dp)) {
        val w = size.width
        val h = size.height
        val edge = if (big) Color(0xFFA56339) else Color(0xFF4D7867)
        val middle = if (big) Color(0xFFE7A859) else Color(0xFFA1CDB5)
        val bright = if (big) { if (dark) Color(0xFFDCB77F) else Color(0xFFFFE0A8) }
            else { if (dark) Color(0xFFADC7B8) else Color(0xFFD5EADB) }
        val belt = if (dark) Color(0xFFC8AF7C) else Color(0xFFF5D794)
        fun point(x: Float, y: Float) = Offset(x * w, y * h)
        fun stroke(a: Offset, b: Offset, color: Color, width: Float) = drawLine(color, a, b, width * w, StrokeCap.Round)
        drawOval(edge.copy(alpha = .12f), topLeft = point(.12f, .76f), size = Size(.76f*w, .12f*h))
        drawRoundRect(Brush.verticalGradient(listOf(middle, edge), .36f * h, .82f * h),
            topLeft = point(.2f, .40f), size = Size(.60f*w, .40f*h),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(.08f*w))
        drawRoundRect(Brush.verticalGradient(listOf(bright, middle), .30f * h, .48f * h),
            topLeft = point(.15f, .34f), size = Size(.70f*w, .15f*h),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(.045f*w))
        drawRect(belt, topLeft = point(.445f, .34f), size = Size(.11f*w, .46f*h))
        drawPath(Path().apply {
            moveTo(.50f*w, .35f*h)
            cubicTo(.16f*w, .39f*h, .26f*w, .04f*h, .50f*w, .34f*h)
            cubicTo(.74f*w, .04f*h, .84f*w, .39f*h, .50f*w, .35f*h)
        }, belt, style = androidx.compose.ui.graphics.drawscope.Stroke(.045f*w))
        stroke(point(.46f,.37f), point(.34f,.54f), belt, .03f)
        stroke(point(.54f,.37f), point(.66f,.54f), belt, .03f)
        if (ready) {
            stroke(point(.09f,.23f), point(.21f,.23f), middle, .023f)
            stroke(point(.15f,.17f), point(.15f,.29f), middle, .023f)
            stroke(point(.78f,.21f), point(.88f,.21f), middle, .023f)
            stroke(point(.83f,.16f), point(.83f,.26f), middle, .023f)
        }
    }
}

@Composable
private fun AchievementProgress(value: Float, color: Color = LocalLifePalette.current.primary) {
    LinearProgressIndicator(progress = { value.coerceIn(0f, 1f) },
        modifier = Modifier.fillMaxWidth().height(6.dp), color = color,
        trackColor = LocalLifePalette.current.line)
}

@Composable
private fun AchievementMilestones(month: LifeCycle, onGift: (LifeGift) -> Unit, goPool: () -> Unit) {
    val p = LocalLifePalette.current
    val slots = month.slots.sortedBy { it.level ?: Int.MAX_VALUE }
    val next = slots.firstOrNull { !it.claimed && !it.eligible }?.slotId
    Column {
        slots.forEachIndexed { i, gift ->
            val level = gift.level ?: return@forEachIndexed
            val look = AchievementPolicy.look(gift.status,
                gift.slotId == next || (gift.eligible && gift.status != "claimed"))
            val earned = month.badges.firstOrNull { it.level == level }?.unlocked == true
            val treatment = when {
                earned || look == AchievementLook.Claimed || look == AchievementLook.Ready -> BadgeTreatment.Earned
                look == AchievementLook.Next -> BadgeTreatment.Next
                else -> BadgeTreatment.Locked
            }
            val after = slots.getOrNull(i + 1)?.level
            val before = slots.getOrNull(i - 1)?.level
            val centerOffset = 36.dp
            Row(Modifier.fillMaxWidth().drawBehind {
                val x = 72.dp.toPx()
                val center = centerOffset.toPx().coerceAtMost(size.height)
                val stroke = 2.dp.toPx()
                val branchColor = if (earned || month.level >= level) p.primary else p.line
                val beforeFill = before?.let {
                    AchievementPolicy.branchFill(it, level, month.level, month.progressPercent)
                } ?: 0f
                val afterFill = after?.let {
                    AchievementPolicy.branchFill(level, it, month.level, month.progressPercent)
                } ?: 0f
                if (before != null) {
                    drawLine(p.line, Offset(x, 0f), Offset(x, center), stroke)
                    if (beforeFill > .5f) drawLine(p.primary, Offset(x, 0f), Offset(x, center * (beforeFill - .5f) * 2f), stroke)
                }
                if (after != null) {
                    drawLine(p.line, Offset(x, center), Offset(x, size.height), stroke)
                    if (afterFill > 0f) drawLine(p.primary, Offset(x, center),
                        Offset(x, center + (size.height - center) * (afterFill * 2f).coerceAtMost(1f)), stroke)
                }
                drawLine(branchColor, Offset(x, center), Offset(x + 13.dp.toPx(), center), stroke)
                drawCircle(branchColor, 4.dp.toPx(), Offset(x, center))
            }.padding(bottom = 8.dp), verticalAlignment = Alignment.Top) {
                Column(Modifier.width(65.dp).padding(top = 3.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    LifeBadge(level, treatment, Modifier.size(59.dp))
                    LifeSmall(stringResource(R.string.life_a_level, level))
                }
                Spacer(Modifier.width(21.dp))
                AchievementMilestoneCard(gift, look, Modifier.weight(1f), onGift, goPool)
            }
        }
    }
}

@Composable
private fun AchievementMilestoneCard(gift: LifeGift, look: AchievementLook, modifier: Modifier, onGift: (LifeGift) -> Unit, goPool: () -> Unit) {
    val p = LocalLifePalette.current
    if (look == AchievementLook.Locked) {
        Row(modifier.heightIn(min = 70.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("🔒")
            LifeSmall(stringResource(R.string.life_a_locked))
        }
        return
    }
    val ready = look == AchievementLook.Ready
    Surface(modifier, color = if (look == AchievementLook.Claimed) p.done else p.card,
        shape = RoundedCornerShape(13.dp), border = androidx.compose.foundation.BorderStroke(1.dp, if (ready) p.gold else p.line)) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                gift.partner?.let { AchievementAvatar(it, 34.dp) }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    when (look) {
                        AchievementLook.Claimed -> {
                            gift.reveal?.let { Text(it.wishIcon + " " + it.wishTitle, fontWeight = FontWeight.SemiBold) }
                            LifeSmall(stringResource(R.string.life_a_claimed))
                        }
                        AchievementLook.Ready -> {
                            gift.partner?.nickname?.takeIf(String::isNotBlank)?.let { Text(it, fontWeight = FontWeight.Bold) }
                            LifeSmall(stringResource(R.string.life_a_prepared))
                        }
                        else -> {
                            Text(stringResource(R.string.life_a_mystery), fontWeight = FontWeight.SemiBold)
                            gift.partner?.nickname?.takeIf(String::isNotBlank)?.let { LifeSmall(it) }
                            if (gift.remaining > 0) LifeSmall(stringResource(R.string.life_a_need_xp, gift.remaining))
                        }
                    }
                }
            }
            if (ready && gift.teaserQuote.isNotBlank()) LifeSmall(gift.teaserQuote)
            if (gift.preparing) LifeSmall(stringResource(R.string.life_a_preparing))
            else if (gift.awaitingPartner) LifeSmall(stringResource(R.string.life_a_awaiting))
            when {
                ready -> Button({ onGift(gift) }) { Text(stringResource(R.string.life_a_open)) }
                look == AchievementLook.Claimed -> TextButton({ onGift(gift) }) { Text(stringResource(R.string.life_a_review)) }
                gift.status == "failed" -> TextButton({ onGift(gift) }) { Text(stringResource(R.string.life_a_retry)) }
                gift.status == "empty_pool" -> TextButton(goPool) { Text(stringResource(R.string.life_a_wishes_link)) }
            }
        }
    }
}

@Composable
private fun AchievementGiftDialog(
    dialog: AchievementDialog,
    busy: Boolean,
    motion: Boolean,
    dismiss: () -> Unit,
    claim: (LifeGift) -> Unit,
    retry: (LifeGift) -> Unit,
    refresh: (LifeGift) -> Unit,
    goPool: () -> Unit,
) {
    val gift = dialog.gift
    val reveal = gift.reveal
    val collectible = gift.status == "ready" && reveal == null
    val scale = remember(gift.slotId, dialog.canCelebrate, motion) {
        Animatable(if (dialog.canCelebrate && motion) .82f else 1f)
    }
    LaunchedEffect(scale) {
        if (dialog.canCelebrate && motion) {
            scale.animateTo(1.10f, tween(230))
            scale.animateTo(1f, tween(220))
        }
    }
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(stringResource(if (reveal != null) R.string.life_a_memory else giftTierLabel(gift.tier))) },
        text = {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                gift.partner?.let {
                    AchievementAvatar(it, 58.dp)
                    Text(it.nickname, fontWeight = FontWeight.SemiBold)
                }
                if (reveal != null) {
                    Text(reveal.wishIcon, Modifier.scale(scale.value), fontSize = 44.sp)
                    Text(reveal.wishTitle, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
                    if (reveal.revealMessage.isNotBlank()) Text(reveal.revealMessage, textAlign = TextAlign.Center)
                    when (reveal.fulfillment) {
                        "self" -> LifeSmall(stringResource(R.string.life_a_self))
                        "companion" -> LifeSmall(stringResource(R.string.life_a_companion))
                    }
                } else {
                    val info = when {
                        collectible -> R.string.life_a_wait_confirm
                        gift.status == "failed" -> R.string.life_a_failed
                        gift.status == "empty_pool" -> R.string.life_a_empty_pool
                        gift.preparing -> R.string.life_a_preparing
                        gift.awaitingPartner -> R.string.life_a_awaiting
                        else -> R.string.life_a_locked_hint
                    }
                    val p = LocalLifePalette.current
                    FeaturedGiftArtwork(gift.tier != "weekly_small", collectible)
                    if (gift.level == null) Text(stringResource(R.string.life_a_counts, gift.progress, gift.threshold))
                    else Text(stringResource(R.string.life_a_above_progress, gift.progress, gift.threshold))
                    AchievementProgress(if (gift.threshold > 0) gift.progress.toFloat() / gift.threshold else 0f, p.primary)
                    LifeSmall(stringResource(info))
                    if (gift.remaining > 0) LifeSmall(stringResource(
                        if (gift.level == null) R.string.life_a_need_check else R.string.life_a_need_xp, gift.remaining))
                    if (gift.teaserQuote.isNotBlank()) Text(gift.teaserQuote, textAlign = TextAlign.Center)
                    if (gift.status == "empty_pool") TextButton(goPool, enabled = !busy) {
                        Text(stringResource(R.string.life_a_wishes_link))
                    }
                    if (gift.preparing || gift.awaitingPartner) {
                        OutlinedButton({ refresh(gift) }, enabled = !busy) { Text(stringResource(R.string.life_a_refresh)) }
                    }
                    if (gift.status == "failed" || gift.status == "empty_pool") {
                        OutlinedButton({ retry(gift) }, enabled = !busy) { Text(stringResource(R.string.life_a_retry)) }
                    }
                }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        },
        confirmButton = {
            TextButton(if (collectible) ({ claim(gift) }) else dismiss, enabled = !busy) {
                Text(stringResource(if (collectible) R.string.life_a_collect else R.string.life_a_close))
            }
        },
        dismissButton = if (collectible) ({ TextButton(dismiss, enabled = !busy) { Text(stringResource(R.string.life_a_close)) } }) else null,
    )
}

@Composable
private fun AchievementBadgeCollection(overview: LifeAchievementOverview) {
    val nextMissing = if (overview.month != null) overview.badgeCollection.filterNot { it.unlocked }.minOfOrNull { it.level } else null
    if (overview.badgeCollection.isEmpty()) LifeNote(stringResource(R.string.life_a_no_data))
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 360.dp && androidx.compose.ui.platform.LocalDensity.current.fontScale < 1.32f) 3
            else if (maxWidth >= 240.dp && androidx.compose.ui.platform.LocalDensity.current.fontScale < 1.75f) 2 else 1
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            overview.badgeCollection.sortedBy { it.level }.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { badge ->
                        val p = LocalLifePalette.current
                        Surface(
                            modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 155.dp),
                            shape = RoundedCornerShape(14.dp), color = p.card,
                            border = androidx.compose.foundation.BorderStroke(1.dp, p.line),
                        ) {
                            Column(Modifier.padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                LifeBadge(badge.level, AchievementPolicy.collectionTreatment(badge.unlocked,badge.level,nextMissing),
                                    Modifier.size(72.dp))
                                Text(stringResource(R.string.life_a_level, badge.level), fontWeight = FontWeight.SemiBold,
                                    color = p.primary, fontSize = 13.sp, textAlign = TextAlign.Center)
                                Text(stringResource(lifeAchievementTitleResource(badge.titleKey)),
                                    textAlign = TextAlign.Center, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                if (badge.unlocked) {
                                    Text(stringResource(R.string.life_a_earned_seasons, badge.seasonsEarned),
                                        fontSize = 11.sp, color = p.muted, textAlign = TextAlign.Center)
                                    badge.firstUnlockedAt?.takeIf { it.length >= 10 }?.let {
                                        Text(stringResource(R.string.life_a_first_earned, achievementDate(it.take(10))),
                                            fontSize = 11.sp, color = p.muted, textAlign = TextAlign.Center)
                                    }
                                } else LifeSmall(stringResource(R.string.life_a_no_badge))
                            }
                        }
                    }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
internal fun achievementDate(day: String): String {
    val locale = achievementLocale()
    return runCatching {
        LocalDate.parse(day).format(DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM).withLocale(locale))
    }.getOrDefault(day)
}

internal fun giftTierLabel(tier: String): Int = when (tier) {
    "weekly_small" -> R.string.life_a_small
    "weekly_big" -> R.string.life_a_big
    else -> R.string.life_a_major
}
