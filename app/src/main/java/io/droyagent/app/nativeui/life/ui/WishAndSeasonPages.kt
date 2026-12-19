package io.droyagent.app.nativeui.life.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.droyagent.app.R
import io.droyagent.app.nativeui.life.*

private val wishTiers = listOf("weekly_small", "weekly_big", "monthly_major")

private fun tierLabel(tier: String): Int = when (tier) {
    "weekly_small" -> R.string.life_a_small_tier
    "weekly_big" -> R.string.life_a_big_tier
    else -> R.string.life_a_major_tier
}

@Composable
internal fun WishPoolPage(wishes: List<LifeWish>, edit: (LifeWish?) -> Unit) {
    LifePanel {
        Text(stringResource(R.string.life_a_wish_header), fontWeight = FontWeight.SemiBold)
        LifeSmall(stringResource(R.string.life_a_wish_intro))
        OutlinedButton({ edit(null) }, Modifier.fillMaxWidth()) { Text("+ " + stringResource(R.string.life_a_wish_add)) }
    }
    wishes.forEach { wish ->
        key(wish.id) {
            LifePanel(Modifier.clickable(role = Role.Button, onClick = { edit(wish) })) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    Text(wish.icon, fontSize = 22.sp)
                    Text(wish.title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                    Text("›", color = LocalLifePalette.current.muted)
                }
                if (wish.description.isNotBlank()) LifeSmall(wish.description)
                LifeSmall(stringResource(if (wish.disabled) R.string.life_a_disabled else tierLabel(wish.tier)))
            }
        }
    }
}

@Composable
internal fun WishEditorPage(
    original: LifeWish?,
    busy: Boolean,
    save: (String, String, String, String) -> Unit,
    toggle: (LifeWish) -> Unit,
) {
    var name by rememberSaveable(original?.id) { mutableStateOf(original?.title.orEmpty()) }
    var icon by rememberSaveable(original?.id) { mutableStateOf(original?.icon ?: "🎁") }
    var tier by rememberSaveable(original?.id) { mutableStateOf(original?.tier ?: wishTiers[0]) }
    var description by rememberSaveable(original?.id) { mutableStateOf(original?.description.orEmpty()) }
    var menu by remember { mutableStateOf(false) }
    var validation by remember { mutableStateOf(false) }
    LifePanel {
        OutlinedTextField(icon, { if (it.length <= 64) icon = it }, Modifier.fillMaxWidth(),
            singleLine = true, enabled = !busy, label = { Text(stringResource(R.string.life_a_wish_icon)) })
        OutlinedTextField(name, { if (it.length <= 120) name = it }, Modifier.fillMaxWidth(),
            singleLine = true, enabled = !busy, label = { Text(stringResource(R.string.life_a_wish_name)) })
        LifeSmall(stringResource(R.string.life_a_wish_tier))
        Box {
            OutlinedButton(onClick = { menu = true }, enabled = !busy) {
                Text(stringResource(tierLabel(tier)) + " ▾")
            }
            DropdownMenu(menu, { menu = false }) {
                wishTiers.forEach { value ->
                    DropdownMenuItem(text = { Text(stringResource(tierLabel(value))) },
                        onClick = { tier = value; menu = false })
                }
            }
        }
        OutlinedTextField(description, { if (it.codePointCount(0, it.length) <= 300) description = it },
            modifier = Modifier.fillMaxWidth(), minLines = 3, maxLines = 7, enabled = !busy,
            label = { Text(stringResource(R.string.life_a_wish_description)) })
        if (validation && (name.isBlank() || icon.isBlank())) {
            Text(stringResource(R.string.life_a_name_required), color = MaterialTheme.colorScheme.error)
        }
        Button({
            if (name.isBlank() || icon.isBlank()) validation = true
            else save(name.trim(), icon.trim(), tier, description.trim())
        }, Modifier.fillMaxWidth(), enabled = !busy) { Text(stringResource(R.string.life_a_save)) }
        original?.let {
            OutlinedButton({ toggle(it) }, Modifier.fillMaxWidth(), enabled = !busy) {
                Text(stringResource(if (it.disabled) R.string.life_a_resume else R.string.life_a_stop))
            }
        }
    }
}

@Composable
internal fun SeasonHistoryPage(
    data: LifeSeasonPage,
    busy: Boolean,
    more: () -> Unit,
    open: (String) -> Unit,
) {
    if (data.items.isEmpty()) LifeNote(stringResource(R.string.life_a_no_data))
    data.items.forEach { item ->
        key(item.cycleKey) {
            LifePanel(Modifier.clickable(role = Role.Button, onClick = { open(item.cycleKey) })) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(seasonTitle(item.kind, item.cycleKey, item.startDay), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                    if (item.unclaimed > 0) {
                        Text(stringResource(R.string.life_a_unclaimed, item.unclaimed), color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                    }
                    Text("›", color = LocalLifePalette.current.muted)
                }
                LifeSmall(stringResource(R.string.life_a_date_range, achievementDate(item.startDay), achievementDate(item.endDay)))
                if (item.kind == "week") {
                    LifeSmall(stringResource(R.string.life_a_valid_total, item.completed))
                } else {
                    LifeSmall(stringResource(R.string.life_a_level, item.level) + " · " +
                        stringResource(R.string.life_a_xp_total, item.xp) + " · " +
                        stringResource(R.string.life_a_season_badges, item.badgesUnlocked))
                }
            }
        }
    }
    if (data.nextOffset != null) OutlinedButton(more, Modifier.fillMaxWidth(), enabled = !busy) {
        Text(stringResource(R.string.life_a_more))
    }
}

@Composable
internal fun SeasonDetailsPage(data: LifeCycle, open: (LifeGift) -> Unit) {
    LifePanel {
        Text(seasonTitle(data.kind, data.cycleKey, data.startDay), fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        LifeSmall(stringResource(R.string.life_a_date_range, achievementDate(data.startDay), achievementDate(data.endDay)))
        if (data.kind == "week") {
            LifeSmall(stringResource(R.string.life_a_valid_total, data.completed))
        } else {
            LifeSmall(stringResource(R.string.life_a_level, data.level) + " · " + stringResource(R.string.life_a_xp_total, data.xp))
            val badges = data.badges.filter { it.unlocked }.sortedBy { it.level }
            LifeSmall(stringResource(R.string.life_a_season_badges, badges.size))
            badges.chunked(5).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    row.forEach { item ->
                        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                            LifeBadge(item.level, BadgeTreatment.Earned, Modifier.size(44.dp))
                            LifeSmall(stringResource(R.string.life_a_level, item.level))
                        }
                    }
                    repeat(5 - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
    for (gift in data.slots) {
        val label = gift.level?.let { stringResource(R.string.life_a_level, it) }
            ?: stringResource(giftTierLabel(gift.tier))
        val reveal = gift.reveal
        val interact = reveal != null || gift.eligible
        val click = if (interact) Modifier.clickable(role = Role.Button, onClick = { open(gift) }) else Modifier
        LifePanel(click) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(reveal?.let { it.wishIcon + " " + it.wishTitle } ?: label, fontWeight = FontWeight.SemiBold)
                    if (interact) gift.partner?.nickname?.takeIf(String::isNotBlank)?.let { LifeSmall(it) }
                    if (reveal == null && gift.eligible && gift.teaserQuote.isNotBlank()) LifeSmall(gift.teaserQuote)
                }
                LifeSmall(stringResource(when {
                    reveal != null -> R.string.life_a_review
                    gift.status == "ready" -> R.string.life_a_open
                    interact && gift.status == "failed" -> R.string.life_a_retry
                    interact && gift.status == "empty_pool" -> R.string.life_a_wishes_link
                    interact -> R.string.life_a_preparing
                    else -> R.string.life_a_locked
                }))
            }
        }
    }
}

@Composable
private fun seasonTitle(kind: String, key: String, day: String): String =
    if (kind == "week") stringResource(R.string.life_a_week, achievementDate(day))
    else seasonName(key, achievementLocale())
