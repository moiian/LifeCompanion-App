package io.droyagent.app.nativeui.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.droyagent.app.R
import io.droyagent.app.nativeui.life.*
import io.droyagent.app.nativeui.data.NativeApiException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

private fun JSONObject.rows(key: String): List<JSONObject> {
    val array = optJSONArray(key) ?: return emptyList()
    return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
}
private fun JSONObject.nullable(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() }
private fun lifeCode(error: Exception): String = when (error) {
    is LifeSyncException -> error.code
    is NativeApiException -> error.code
    else -> "LIFE_INVALID_OR_UNAVAILABLE"
}

/** Existing root route; no changes to navigation or to the companion chat UI. */
@Composable
fun NativeCheckInScreen() {
    val context = LocalContext.current.applicationContext
    val local = remember { NativeLifeClient() }
    val git = remember { LifeGitClient() }
    val credentials = remember(context) { LifeGitCredentials(context) }
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var view by remember { mutableStateOf<JSONObject?>(null) }
    var tab by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<JSONObject?>(null) }
    var upload by remember { mutableStateOf<LifeUpload?>(null) }
    var ledgerRestore by remember { mutableStateOf<LifeRestore?>(null) }
    var configDialog by remember { mutableStateOf(false) }
    var configured by remember { mutableStateOf(credentials.configured()) }
    var repo by remember { mutableStateOf(credentials.repo()) }
    var token by remember { mutableStateOf("") }
    var paste by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var rewardTitle by remember { mutableStateOf("") }
    var rewardCost by remember { mutableStateOf("") }
    var redeem by remember { mutableStateOf<JSONObject?>(null) }

    fun launchAction(operation: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null; notice = false
        scope.launch {
            try { operation(); notice = true }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = lifeCode(e) }
            finally { busy = false }
        }
    }
    suspend fun reload() {
        view = local.view()
        if (draft.isBlank()) draft = view?.optJSONObject("requirements")?.toString(2).orEmpty()
    }
    LaunchedEffect(Unit) { launchAction { reload() } }

    val plan = view?.optJSONObject("plan")
    val rows = view?.rows("rows").orEmpty()
    val active = rows.filterNot { it.optBoolean("archived") }
    val done = active.count { it.optBoolean("done") }
    val total = active.size
    val settings = view?.optJSONObject("settings")
    val profiles = view?.rows("companions").orEmpty()
    val selected = settings?.optJSONArray("companion_ids")?.let { a ->
        (0 until a.length()).map { a.optString(it) }.filter { id -> profiles.any { it.optString("id") == id } }.toSet()
    }.orEmpty()
    val hookReady = view?.optBoolean("hook_ready") == true
    val tabs = listOf(R.string.life_today, R.string.life_plan, R.string.life_history, R.string.life_rewards, R.string.life_sync)

    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface).statusBarsPadding()
        .testTag("native-check-in").padding(horizontal = 20.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 18.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.life_title), style = MaterialTheme.typography.headlineMedium)
                Text(plan?.optString("title") ?: stringResource(R.string.life_no_plan),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = { launchAction {
                if (configured) preview = local.preview(git.read(credentials.load(), LifeFile.PLAN).json)
                else { tab = 4; configDialog = true }
            } }, enabled = !busy, modifier = Modifier.testTag("life-sync-plan")) { Text(stringResource(R.string.life_update)) }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        error?.let { Text(stringResource(R.string.life_error, it), color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(vertical = 6.dp)) }
        if (notice && !busy) Text(stringResource(R.string.life_updated), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            tabs.forEachIndexed { index, label ->
                FilterChip(selected = tab == index, onClick = { tab = index }, label = { Text(stringResource(label)) })
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (tab == 0) {
                Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(view?.nullable("day") ?: stringResource(R.string.life_today), style = MaterialTheme.typography.labelLarge)
                        Text(stringResource(R.string.life_progress, done, total), style = MaterialTheme.typography.headlineSmall)
                        LinearProgressIndicator(progress = { if (total == 0) 0f else done.toFloat() / total }, modifier = Modifier.fillMaxWidth())
                        Text(stringResource(R.string.life_points, view?.optInt("points") ?: 0), style = MaterialTheme.typography.titleMedium)
                        if (plan?.optBoolean("sample") == true) Text(stringResource(R.string.life_sample), style = MaterialTheme.typography.labelMedium)
                    }
                }
                if (rows.isEmpty()) Text(stringResource(R.string.life_no_tasks), style = MaterialTheme.typography.bodyLarge)
                rows.forEach { row ->
                    val isDone = row.optBoolean("done")
                    Card(Modifier.fillMaxWidth().testTag("life-task-" + row.optString("id"))) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(row.optString("title"), style = MaterialTheme.typography.titleMedium)
                                    row.optJSONObject("time_window")?.let { Text(it.optString("start") + " – " + it.optString("end"), style = MaterialTheme.typography.bodySmall) }
                                    Text(stringResource(R.string.life_points, if (isDone) row.optInt("earned") else row.optInt("points")),
                                        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                                }
                                if (isDone) OutlinedButton(enabled = !busy && plan != null, onClick = { launchAction {
                                    view = local.action(JSONObject().put("event_id", UUID.randomUUID().toString()).put("instance_id", row.getString("instance_id"))
                                        .put("revision", plan!!.getLong("revision")).put("type", "undo"))
                                } }) { Text(stringResource(R.string.life_undo)) }
                                else Button(enabled = !busy && plan != null, onClick = { launchAction {
                                    view = local.action(JSONObject().put("event_id", UUID.randomUUID().toString()).put("instance_id", row.getString("instance_id"))
                                        .put("revision", plan!!.getLong("revision")).put("type", "complete"))
                                } }, modifier = Modifier.testTag("life-complete-" + row.optString("id"))) { Text(stringResource(R.string.life_complete)) }
                            }
                            if (row.optBoolean("archived")) Text(stringResource(R.string.life_archived), style = MaterialTheme.typography.bodySmall)
                            else {
                                row.nullable("description")?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                                row.nullable("completion")?.let { Text(stringResource(R.string.life_completion, it), style = MaterialTheme.typography.bodySmall) }
                            }
                        }
                    }
                }
                TextButton(onClick = { launchAction { reload() } }, enabled = !busy) { Text(stringResource(R.string.life_refresh_local)) }
            } else if (tab == 1) {
                if (plan == null) Text(stringResource(R.string.life_no_plan))
                else {
                    Text(plan.optString("title"), style = MaterialTheme.typography.titleLarge)
                    Text(plan.optString("start_date") + " — " + plan.optString("end_date") + "\n" + plan.optString("zone"))
                    Text(stringResource(R.string.life_revision, plan.optLong("revision")))
                    if (plan.optBoolean("sample")) Text(stringResource(R.string.life_sample))
                    plan.rows("goals").forEach { goal ->
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(goal.optString("title"), style = MaterialTheme.typography.titleMedium)
                                Text(goal.optString("description"))
                                plan.rows("tasks").filter { it.optString("goal_id") == goal.optString("id") }.forEach { task ->
                                    HorizontalDivider()
                                    Text(task.optString("title"), style = MaterialTheme.typography.titleSmall)
                                    val timing = when (task.optString("repeat")) {
                                        "weekly" -> stringResource(R.string.life_weekly) + " " + (task.optJSONArray("weekdays")?.toString() ?: "")
                                        "once" -> task.optString("date")
                                        else -> stringResource(R.string.life_daily)
                                    }
                                    Text(timing + " · " + task.optString("completion"), style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                    }
                }
            } else if (tab == 2) {
                Text(stringResource(R.string.life_points, view?.optInt("points") ?: 0), style = MaterialTheme.typography.titleLarge)
                Text(stringResource(R.string.life_history_hint), style = MaterialTheme.typography.bodySmall)
                view?.rows("history").orEmpty().forEach { event ->
                    Card(Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(event.optString("title"), style = MaterialTheme.typography.titleSmall)
                                Text(event.optString("at"), style = MaterialTheme.typography.bodySmall)
                                if (event.optBoolean("sample")) Text(stringResource(R.string.life_sample), style = MaterialTheme.typography.labelSmall)
                            }
                            val points = event.optInt("points")
                            Text((if (points > 0) "+" else "") + points.toString(),
                                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }
            } else if (tab == 3) {
                Text(stringResource(R.string.life_points, view?.optInt("points") ?: 0), style = MaterialTheme.typography.headlineSmall)
                if ((view?.optInt("balance") ?: 0) < 0) Text(stringResource(R.string.life_reward_adjustment, view!!.optInt("balance")), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(stringResource(R.string.life_reward_hint), style = MaterialTheme.typography.bodySmall)
                if (plan?.optBoolean("sample") == true) Text(stringResource(R.string.life_sample))
                view?.rows("rewards").orEmpty().forEach { reward ->
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(reward.optString("title"), style = MaterialTheme.typography.titleMedium)
                                    Text(stringResource(R.string.life_points, reward.optInt("cost")))
                                }
                                Button(enabled = !busy && (view?.optInt("points") ?: 0) >= reward.optInt("cost"),
                                    onClick = { redeem = JSONObject(reward.toString()).put("redemption_id", UUID.randomUUID().toString()) }) { Text(stringResource(R.string.life_redeem)) }
                            }
                            TextButton(enabled = !busy, onClick = { launchAction {
                                view = local.reward(JSONObject().put("type", "disable").put("reward_id", reward.getString("id")))
                            } }) { Text(stringResource(R.string.life_reward_disable)) }
                        }
                    }
                }
                HorizontalDivider()
                Text(stringResource(R.string.life_reward_add), style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(value = rewardTitle, onValueChange = { if (it.length <= 120) rewardTitle = it },
                    label = { Text(stringResource(R.string.life_reward_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = rewardCost, onValueChange = { if (it.length <= 6 && it.all(Char::isDigit)) rewardCost = it },
                    label = { Text(stringResource(R.string.life_reward_cost)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Button(enabled = !busy && plan != null && rewardTitle.isNotBlank() && rewardCost.toIntOrNull()?.let { it in 1..100000 } == true,
                    onClick = { launchAction {
                        view = local.reward(JSONObject().put("type", "add").put("reward_id", UUID.randomUUID().toString())
                            .put("title", rewardTitle.trim()).put("cost", rewardCost.toInt()))
                        rewardTitle = ""; rewardCost = ""
                    } }) { Text(stringResource(R.string.life_reward_add)) }
                HorizontalDivider()
                Text(stringResource(R.string.life_redemptions), style = MaterialTheme.typography.titleMedium)
                view?.rows("redemptions").orEmpty().forEach { receipt ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(receipt.optString("title"))
                            Text(receipt.optString("at"), style = MaterialTheme.typography.bodySmall)
                        }
                        Text("-" + receipt.optInt("cost"))
                    }
                }
            } else {
                Text(stringResource(R.string.life_connection), style = MaterialTheme.typography.titleLarge)
                Text(if (configured) credentials.repo() else stringResource(R.string.life_unconfigured))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !busy, onClick = { repo = credentials.repo(); token = ""; configDialog = true }) { Text(stringResource(R.string.life_connect)) }
                    if (configured) TextButton(enabled = !busy, onClick = { launchAction { credentials.clear(); configured = false; upload = null; ledgerRestore = null; preview = null; token = "" } }) { Text(stringResource(R.string.life_disconnect)) }
                }
                Text(stringResource(R.string.life_connection_hint), style = MaterialTheme.typography.bodySmall)
                HorizontalDivider()
                Text(stringResource(R.string.life_manual_import), style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(value = paste, onValueChange = { if (it.length <= 262144) paste = it }, modifier = Modifier.fillMaxWidth(),
                    label = { Text("plan.json") }, minLines = 3, maxLines = 7, enabled = !busy)
                OutlinedButton(enabled = !busy && paste.isNotBlank(), onClick = { launchAction { preview = local.preview(JSONObject(paste)) } }) { Text(stringResource(R.string.life_preview)) }
                HorizontalDivider()
                Text(stringResource(R.string.life_encouragement), style = MaterialTheme.typography.titleMedium)
                if (!hookReady) Text(stringResource(R.string.life_hook_pending), color = MaterialTheme.colorScheme.onSurfaceVariant)
                profiles.forEach { p ->
                    val id = p.getString("id")
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = id in selected, onCheckedChange = { checked -> launchAction {
                            val next = if (checked) selected + id else selected - id
                            view = local.settings(JSONObject().put("companion_ids", org.json.JSONArray(next.toList()))
                                .put("enabled", settings?.optBoolean("enabled") == true && next.isNotEmpty()))
                        } }, enabled = !busy, modifier = Modifier.testTag("life-notify-" + id))
                        Column(Modifier.weight(1f)) {
                            Text(p.optString("name"))
                            if (!p.optBoolean("proactive")) Text(stringResource(R.string.life_notify_proactive_off),
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.life_enable_encouragement), Modifier.weight(1f))
                    Switch(checked = settings?.optBoolean("enabled") == true,
                        enabled = !busy && (settings?.optBoolean("enabled") == true || hookReady && selected.isNotEmpty()),
                        onCheckedChange = { enabled -> launchAction {
                            view = local.settings(JSONObject().put("companion_ids", org.json.JSONArray(selected.toList())).put("enabled", enabled))
                        } }, modifier = Modifier.testTag("life-notify-enabled"))
                }
                Text(stringResource(R.string.life_encouragement_hint), style = MaterialTheme.typography.bodySmall)
                HorizontalDivider()
                Text(stringResource(R.string.life_requirements), style = MaterialTheme.typography.titleMedium)
                Text(stringResource(R.string.life_requirements_hint), style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(value = draft, onValueChange = { if (it.length <= 262144) draft = it }, modifier = Modifier.fillMaxWidth(),
                    label = { Text("requirements.json") }, minLines = 3, maxLines = 8, enabled = !busy)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(enabled = !busy, onClick = { launchAction { reload(); draft = view?.optJSONObject("requirements")?.toString(2).orEmpty() } }) { Text(stringResource(R.string.life_reload_draft)) }
                    OutlinedButton(enabled = !busy && draft.isNotBlank(), onClick = { launchAction {
                        view = local.requirements(JSONObject(draft))
                        draft = view?.optJSONObject("requirements")?.toString(2).orEmpty()
                    } }) { Text(stringResource(R.string.life_save_draft)) }
                }
                Button(enabled = !busy && configured && draft.isNotBlank(), onClick = { launchAction {
                    view = local.requirements(JSONObject(draft))
                    val doc = JSONObject(view!!.getJSONObject("requirements").toString())
                    draft = doc.toString(2)
                    val config = credentials.load()
                    val current = git.read(config, LifeFile.REQUIREMENTS)
                    if (current.json.optInt("schema_version") != 1 || !current.json.optBoolean("sample", true) && doc.optBoolean("sample")) throw LifeSyncException("LIFE_GIT_CONFLICT")
                    doc.put("revision", current.json.getLong("revision") + 1).put("updated_at", Instant.now().toString())
                    upload = LifeUpload(LifeFile.REQUIREMENTS, current.sha, doc, config.id)
                } }) { Text(stringResource(R.string.life_upload_requirements)) }
                HorizontalDivider()
                Text(stringResource(R.string.life_feedback), style = MaterialTheme.typography.titleMedium)
                TextButton(enabled = !busy && plan != null, onClick = { launchAction {
                    clipboard.setText(AnnotatedString(local.feedback(1).toString(2)))
                } }) { Text(stringResource(R.string.life_copy_feedback)) }
                Button(enabled = !busy && configured && plan != null, onClick = { launchAction {
                    val config = credentials.load()
                    val old = git.read(config, LifeFile.FEEDBACK)
                    if (old.json.optInt("schema_version") != 1) throw LifeSyncException("LIFE_GIT_CONFLICT")
                    val doc = local.feedback(old.json.getLong("revision") + 1)
                    if (!old.json.optBoolean("sample", true) && doc.optBoolean("sample")) throw LifeSyncException("LIFE_GIT_CONFLICT")
                    if (old.json.optBoolean("sample") == doc.optBoolean("sample")) {
                        val currentEvents = doc.rows("events").associateBy { it.optString("event_id") }
                        if (old.json.rows("events").any { oldEvent ->
                                val newEvent = currentEvents[oldEvent.optString("event_id")]
                                newEvent == null || oldEvent.keys().asSequence().any { key -> oldEvent.optString(key) != newEvent.optString(key) }
                            }) throw LifeSyncException("LIFE_GIT_CONFLICT")
                    }
                    upload = LifeUpload(LifeFile.FEEDBACK, old.sha, doc, config.id)
                } }) { Text(stringResource(R.string.life_upload_feedback)) }
                // Minimal data actions only; the existing tabs and layout stay unchanged.
                Text(stringResource(R.string.life_ledger_hint), style = MaterialTheme.typography.bodySmall)
                Button(enabled = !busy && configured && plan != null, onClick = { launchAction {
                    val config = credentials.load()
                    val file = LifeFile.ledger(plan!!.getBoolean("sample"))
                    val remote = git.readOptional(config, file)
                    val feedback = git.readOptional(config, LifeFile.FEEDBACK)
                    val result = local.ledgerPreview("upload", remote?.json, feedback?.json)
                    if (!result.getBoolean("unchanged")) {
                        upload = LifeUpload(file, remote?.sha, result.getJSONObject("document"), config.id, feedback?.sha)
                    }
                } }) { Text(stringResource(R.string.life_backup_ledger)) }
                OutlinedButton(enabled = !busy && configured && plan != null, onClick = { launchAction {
                    val config = credentials.load()
                    val file = LifeFile.ledger(plan!!.getBoolean("sample"))
                    val remote = git.read(config, file)
                    val feedback = git.readOptional(config, LifeFile.FEEDBACK)
                    val result = local.ledgerPreview("restore", remote.json, feedback?.json)
                    ledgerRestore = LifeRestore(file, remote.sha, result.getJSONObject("document"),
                        result.getString("expected"), result.getInt("balance"), config.id, feedback?.sha)
                } }) { Text(stringResource(R.string.life_restore_ledger)) }
            }
        }
    }
    redeem?.let { reward ->
        AlertDialog(onDismissRequest = { if (!busy) redeem = null }, title = { Text(stringResource(R.string.life_redeem)) },
            text = { Text(stringResource(R.string.life_redeem_confirm, reward.optString("title"), reward.optInt("cost"))) },
            confirmButton = { TextButton(enabled = !busy, onClick = { launchAction {
                view = local.reward(JSONObject().put("type", "redeem").put("reward_id", reward.getString("id")).put("redemption_id", reward.getString("redemption_id"))); redeem = null
            } }) { Text(stringResource(R.string.life_redeem)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { redeem = null }) { Text(stringResource(R.string.life_cancel)) } })
    }
    if (configDialog) AlertDialog(onDismissRequest = { if (!busy) { configDialog = false; token = "" } },
        title = { Text(stringResource(R.string.life_connect)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = repo, onValueChange = { repo = it }, label = { Text(stringResource(R.string.life_repo)) }, singleLine = true, enabled = !busy)
                OutlinedTextField(value = token, onValueChange = { token = it }, label = { Text(stringResource(R.string.life_token)) },
                    visualTransformation = PasswordVisualTransformation(), singleLine = true, enabled = !busy)
                Text(stringResource(R.string.life_connection_hint), style = MaterialTheme.typography.bodySmall)
                error?.let { Text(stringResource(R.string.life_error, it), color = MaterialTheme.colorScheme.error) }
            }
        }, confirmButton = { TextButton(enabled = !busy && repo.isNotBlank() && token.isNotBlank(), onClick = { launchAction {
            credentials.save(git.verify(repo.trim(), token.trim())); configured = true; token = ""; configDialog = false; upload = null; ledgerRestore = null; preview = null
        } }) { Text(stringResource(R.string.life_connect)) } },
        dismissButton = { TextButton(enabled = !busy, onClick = { configDialog = false; token = "" }) { Text(stringResource(R.string.life_cancel)) } })
    preview?.let { proposed ->
        AlertDialog(onDismissRequest = { if (!busy) preview = null }, title = { Text(stringResource(R.string.life_preview)) },
            text = { Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(proposed.optString("title"), style = MaterialTheme.typography.titleMedium)
                if (proposed.optBoolean("sample")) Text(stringResource(R.string.life_sample))
                Text(stringResource(R.string.life_revision, proposed.optLong("revision")))
                Text(proposed.optString("start_date") + " — " + proposed.optString("end_date") + "\n" + proposed.optString("zone"))
                proposed.rows("goals").forEach { g ->
                    Text(g.optString("title"), style = MaterialTheme.typography.titleSmall)
                    Text(g.optString("description"), style = MaterialTheme.typography.bodySmall)
                }
                proposed.rows("tasks").forEach { t ->
                    HorizontalDivider()
                    Text(t.optString("title"), style = MaterialTheme.typography.titleSmall)
                    Text(t.optString("description"), style = MaterialTheme.typography.bodySmall)
                    val rule = when (t.optString("repeat")) {
                        "weekly" -> stringResource(R.string.life_weekly) + " " + t.optJSONArray("weekdays").toString()
                        "once" -> t.optString("date")
                        else -> stringResource(R.string.life_daily)
                    }
                    Text(rule + " · " + stringResource(R.string.life_points, t.optInt("points")))
                    t.optJSONObject("time_window")?.let { Text(it.optString("start") + " – " + it.optString("end")) }
                    Text(stringResource(R.string.life_completion, t.optString("completion")), style = MaterialTheme.typography.bodySmall)
                }
                Text(stringResource(R.string.life_import_hint), style = MaterialTheme.typography.bodySmall)
                error?.let { Text(stringResource(R.string.life_error, it), color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { TextButton(enabled = !busy, onClick = { launchAction { view = local.importPlan(proposed); preview = null; paste = ""; tab = 0 } }) { Text(stringResource(R.string.life_import)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { preview = null }) { Text(stringResource(R.string.life_cancel)) } })
    }
    ledgerRestore?.let { proposed ->
        AlertDialog(onDismissRequest = { if (!busy) ledgerRestore = null },
            title = { Text(stringResource(R.string.life_restore_ledger)) },
            text = { Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                Text(credentials.repo() + "/" + proposed.file.path)
                Text(stringResource(R.string.life_ledger_restore_hint, proposed.balance))
                Text(proposed.document.toString(2), style = MaterialTheme.typography.bodySmall)
                error?.let { Text(stringResource(R.string.life_error, it), color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { TextButton(enabled = !busy, onClick = { launchAction {
                val config = credentials.load()
                if (config.id != proposed.repoId || git.read(config, proposed.file).sha != proposed.sha ||
                    git.readOptional(config, LifeFile.FEEDBACK)?.sha != proposed.feedbackSha) throw LifeSyncException("LIFE_GIT_CONFLICT")
                view = local.ledgerRestore(proposed.document, proposed.expected)
                ledgerRestore = null
            } }) { Text(stringResource(R.string.life_restore_ledger)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { ledgerRestore = null }) { Text(stringResource(R.string.life_cancel)) } })
    }
    upload?.let { proposed ->
        AlertDialog(onDismissRequest = { if (!busy) upload = null }, title = { Text(stringResource(R.string.life_confirm_upload)) },
            text = { Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(credentials.repo() + "/" + proposed.file.path, style = MaterialTheme.typography.labelMedium)
                Text(stringResource(R.string.life_upload_hint), color = MaterialTheme.colorScheme.error)
                Text(proposed.json.toString(2), style = MaterialTheme.typography.bodySmall)
                error?.let { Text(stringResource(R.string.life_error, it), color = MaterialTheme.colorScheme.error) }
            } },
            confirmButton = { TextButton(enabled = !busy, onClick = { launchAction {
                // If the result is uncertain, dismiss the receipt and require a fresh preview.
                upload = null; git.write(credentials.load(), proposed)
            } }) { Text(stringResource(R.string.life_upload)) } },
            dismissButton = { TextButton(enabled = !busy, onClick = { upload = null }) { Text(stringResource(R.string.life_cancel)) } })
    }
}
