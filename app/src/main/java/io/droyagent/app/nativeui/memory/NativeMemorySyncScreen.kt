package io.droyagent.app.nativeui.memory

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.droyagent.app.NativeCompanionMemoryPurge
import io.droyagent.app.R
import io.droyagent.app.nativeui.companioncircle.CircleCloudSync
import io.droyagent.app.nativeui.companioncircle.CircleSyncCard
import io.droyagent.app.nativeui.companioncircle.CircleSyncDialog
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeLocalTransport
import io.droyagent.app.nativeui.settings.DataRepositoryConfig
import io.droyagent.app.nativeui.settings.DataRepositoryCredentials
import io.droyagent.app.nativeui.settings.DataRepositoryException
import io.droyagent.app.nativeui.settings.DataRepositoryState
import io.droyagent.app.nativeui.settings.DataRepositoryStatus
import io.droyagent.app.nativeui.ui.DroyIconAction
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private data class SyncIdentity(
    val id: String, val name: String, val local: Boolean, val remote: Boolean,
    val state: String, val legacy: Boolean, val restoreChoice: String, val code: String,
    val messageCount: Int?, val recordCount: Int?
) {
    val selectable: Boolean get() = code.isBlank() && (local || remote) && state != "recovering" && state != "blocked"
}

private fun syncErrorResource(code: String): Int? = when (code) {
    "SYNC_RESTORE_ARCHIVE_DIVERGED", "SYNC_RESTORE_MEMORY_DIVERGED", "SYNC_RESTORE_PERSONA_DIVERGED" -> R.string.native_memory_sync_archive_diverged
    "SYNC_RESTORE_PURGE_FENCE" -> R.string.native_memory_sync_purge_fence
    "SYNC_RESTORE_NATIVE_PENDING", "SYNC_RESTORE_NATIVE_ARCHIVE_ONLY" -> R.string.native_memory_sync_archive_only
    "SYNC_RESTORE_LEGACY_UNVERIFIED" -> R.string.native_memory_sync_legacy_unverified
    "SYNC_RESTORE_CONFIRM_REQUIRED", "SYNC_RESTORE_REFRESH" -> R.string.native_memory_sync_refresh_required
    "SYNC_RESTORE_PENDING_OTHER" -> R.string.native_memory_sync_pending_other
    "SYNC_RESTORE_RECOVERY_CONFLICT", "COMPANION_MEMORY_CLOUD_RESTORE_PENDING" -> R.string.native_memory_sync_recovery_conflict
    "SYNC_RECEIPT_UNCONFIRMED" -> R.string.native_memory_sync_receipt_warning
    "SYNC_COMPANION_BUSY" -> R.string.native_memory_sync_busy
    "SYNC_AUTH_OR_PERMISSION" -> R.string.native_memory_sync_auth
    "SYNC_REPOSITORY_CHANGED" -> R.string.native_memory_sync_repo_changed
    "DATA_RECONNECT" -> R.string.native_memory_sync_reconnect_needed
    "SYNC_DIVERGED", "SYNC_LOCAL_CONFLICT" -> R.string.native_memory_sync_conflict
    else -> null
}
private data class SyncResult(val id: String, val status: String, val code: String, val renamed: Boolean)

internal data class RetainedArchive(val id: String, val name: String, val choice: String) {
    fun confirmedRequest(operationId: String) = JSONObject().put("operation", "purge-retained")
        .put("id", id).put("choice", choice).put("confirmed", true).put("operationId", operationId)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeMemorySyncScreen(
    onBack: () -> Unit,
    onOpenDataSettings: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val credentials = remember(context) { DataRepositoryCredentials(context.applicationContext) }
    val transport = remember { NativeLocalTransport() }
    val scope = rememberCoroutineScope()
    val circleSync = remember(credentials, transport, scope) { CircleCloudSync(credentials, transport, scope) }
    // Credentials are owned solely by Settings -> Data Repository and verified per operation.
    var repoStatus by remember { mutableStateOf<DataRepositoryStatus?>(null) }
    var boundRepositoryId by remember { mutableStateOf<Long?>(null) }
    var boundRepository by remember { mutableStateOf("") }
    var connected by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    var items by remember { mutableStateOf(emptyList<SyncIdentity>()) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    var results by remember { mutableStateOf(emptyList<SyncResult>()) }
    var error by remember { mutableStateOf<String?>(null) }
    var receiptWarning by remember { mutableStateOf(false) }

    var archives by remember { mutableStateOf(emptyList<RetainedArchive>()) }
    var deleting by remember { mutableStateOf<RetainedArchive?>(null) }
    var pending by remember { mutableStateOf(false) }
    var observedPurge by remember { mutableStateOf<Pair<String, String>?>(null) }

    suspend fun purgeReceipt(operationId: String, companionId: String): JSONObject? =
        withContext(Dispatchers.IO) { NativeCompanionMemoryPurge.retainedArchiveReceipt(context, operationId, companionId) }

    LaunchedEffect(observedPurge) {
        val (operationId, companionId) = observedPurge ?: return@LaunchedEffect
        var missing = 0
        while (true) {
            try {
                val receipt = purgeReceipt(operationId, companionId)
                missing = if (receipt == null) missing + 1 else 0
                when {
                    receipt?.has("error") == true -> {
                        error = receipt.getString("error")
                        pending = false
                        return@LaunchedEffect
                    }
                    missing >= 3 -> {
                        error = "SYNC_OPERATION_FAILED"
                        pending = false
                        return@LaunchedEffect
                    }
                    receipt?.optBoolean("completed") == true -> {
                        pending = false
                        return@LaunchedEffect
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                error = "SYNC_OPERATION_FAILED"
                pending = false
                return@LaunchedEffect
            }
            delay(500)
        }
    }

    suspend fun local(request: JSONObject): JSONObject {
        val envelope = transport.json("/droy/native/memory-sync", "POST", request)
        if (!envelope.optBoolean("ok")) throw NativeApiException(envelope.optJSONObject("error")?.optString("code") ?: "SYNC_OPERATION_FAILED")
        return envelope.getJSONObject("result")
    }
    suspend fun readArchives() {
        archives = emptyList()
        val rows = local(JSONObject().put("operation", "archives")).getJSONArray("items")
        archives = List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            RetainedArchive(row.getString("id"), row.getString("name"), row.getString("choice"))
        }
    }
    fun invalidateConnection() {
        connected = false
        boundRepositoryId = null
        boundRepository = ""
        chosen = emptySet()
        items = emptyList()
        results = emptyList()
    }
    suspend fun callWithConfig(cfg: DataRepositoryConfig, operation: String, selected: Set<String> = emptySet()): JSONObject {
        val request = JSONObject()
            .put("operation", operation)
            .put("repository", cfg.repository)
            .put("repositoryId", cfg.id)
            .put("token", cfg.token)
        if (operation == "sync") {
            val choices = JSONObject()
            items.filter { it.id in selected && it.restoreChoice.isNotBlank() }.forEach { choices.put(it.id, it.restoreChoice) }
            request.put("ids", JSONArray(selected.toList())).put("confirmed", true).put("restoreChoices", choices)
        }
        val envelope = transport.json("/droy/native/memory-sync", "POST", request)
        if (!envelope.optBoolean("ok")) throw NativeApiException(envelope.optJSONObject("error")?.optString("code") ?: "SYNC_OPERATION_FAILED")
        return envelope.getJSONObject("result")
    }
    suspend fun inspectWithStatus(status: DataRepositoryStatus) {
        val expectedId = status.repositoryId
        if (status.state != DataRepositoryState.CONNECTED || expectedId == null) {
            invalidateConnection()
            return
        }
        val previousId = boundRepositoryId
        val result = credentials.withVerified(expectedId) { cfg ->
            Pair(cfg, callWithConfig(cfg, "inspect"))
        }
        val cfg = result.first
        val payload = result.second
        if (previousId != null && previousId != cfg.id) {
            chosen = emptySet()
            results = emptyList()
        }
        boundRepositoryId = cfg.id
        boundRepository = cfg.repository
        val array = payload.getJSONArray("items")
        items = (0 until array.length()).map { index ->
            val row = array.getJSONObject(index)
            val counts = row.optJSONObject("counts")
            SyncIdentity(row.getString("id"), row.getString("name"), row.getBoolean("local"), row.getBoolean("remote"),
                row.optString("state"), row.optBoolean("legacy"), row.optString("restoreChoice"),
                if (row.isNull("code")) "" else row.optString("code"),
                counts?.optInt("messages"), counts?.optInt("records"))
        }
        chosen = chosen.intersect(items.filter { it.selectable }.map { it.id }.toSet())
        connected = true
    }
    fun refresh() {
        if (busy || circleSync.busy || pending) return
        busy = true
        error = null
        scope.launch {
            try {
                readArchives()
                val status = credentials.status()
                repoStatus = status
                inspectWithStatus(status)
            } catch (e: CancellationException) { throw e }
            catch (e: DataRepositoryException) {
                invalidateConnection()
                repoStatus = credentials.status()
                error = e.code
            }
            catch (e: NativeApiException) {
                if (e.code == "SYNC_REPOSITORY_CHANGED") invalidateConnection()
                error = e.code
            }
            catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
            finally { busy = false }
        }
    }
    LaunchedEffect(Unit) {
        busy = true
        try {
            readArchives()
            val status = credentials.status()
            repoStatus = status
            inspectWithStatus(status)
        } catch (e: CancellationException) { throw e }
        catch (e: DataRepositoryException) {
            invalidateConnection()
            repoStatus = credentials.status()
            error = e.code
        }
        catch (e: NativeApiException) { error = e.code }
        catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
        finally { busy = false }
    }
    BackHandler { if (!busy && !circleSync.busy) onBack() }
    Scaffold(modifier.fillMaxSize().testTag("native-memory-sync"),
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(title = { Text(stringResource(R.string.native_memory_sync_title)) }, navigationIcon = {
                DroyIconAction(R.drawable.native_companion_arrow_back, stringResource(R.string.native_memory_back), onBack, enabled = !busy && !circleSync.busy)
            })
        }) { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding).navigationBarsPadding().imePadding(),
            contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                Text(stringResource(R.string.native_memory_sync_intro), style = MaterialTheme.typography.bodyMedium)
            }
            item {
                Card(Modifier.fillMaxWidth().testTag("memory-sync-repository-status")) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        val status = repoStatus
                        when (status?.state) {
                            DataRepositoryState.CONNECTED -> {
                                Text(stringResource(R.string.native_memory_sync_connected_repo, status.repository),
                                    style = MaterialTheme.typography.titleSmall)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(onClick = ::refresh, enabled = !busy && !circleSync.busy && !pending, modifier = Modifier.testTag("memory-sync-connect")) {
                                        Text(stringResource(R.string.native_memory_sync_refresh))
                                    }
                                    if (onOpenDataSettings != null) {
                                        TextButton(onClick = onOpenDataSettings, enabled = !busy && !circleSync.busy, modifier = Modifier.testTag("memory-sync-open-data-settings")) {
                                            Text(stringResource(R.string.native_memory_sync_open_data_settings))
                                        }
                                    }
                                }
                            }
                            DataRepositoryState.RECONNECT -> {
                                Text(stringResource(R.string.native_memory_sync_reconnect_needed),
                                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (onOpenDataSettings != null) {
                                        Button(onClick = onOpenDataSettings, enabled = !busy && !circleSync.busy, modifier = Modifier.testTag("memory-sync-open-data-settings")) {
                                            Text(stringResource(R.string.native_memory_sync_open_data_settings))
                                        }
                                    }
                                    TextButton(onClick = ::refresh, enabled = !busy && !circleSync.busy && !pending) {
                                        Text(stringResource(R.string.native_memory_sync_refresh))
                                    }
                                }
                            }
                            else -> {
                                Text(stringResource(R.string.native_memory_sync_not_configured), style = MaterialTheme.typography.bodyMedium)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (onOpenDataSettings != null) {
                                        Button(onClick = onOpenDataSettings, enabled = !busy && !circleSync.busy, modifier = Modifier.testTag("memory-sync-open-data-settings")) {
                                            Text(stringResource(R.string.native_memory_sync_open_data_settings))
                                        }
                                    }
                                    TextButton(onClick = ::refresh, enabled = !busy && !circleSync.busy && !pending) {
                                        Text(stringResource(R.string.native_memory_sync_refresh))
                                    }
                                }
                            }
                        }
                    }
                }
            }
            item(key = "circle-sync") {
                CircleSyncCard(circleSync, repoStatus?.repositoryId,
                    enabled = !busy && !pending && repoStatus?.state == DataRepositoryState.CONNECTED)
            }
            if (busy || circleSync.busy) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            error?.let { code -> item { Text(syncErrorResource(code)?.let { stringResource(it) } ?: stringResource(R.string.native_memory_sync_error, code), color = MaterialTheme.colorScheme.error) } }
            if (receiptWarning) item { Text(stringResource(R.string.native_memory_sync_receipt_warning), color = MaterialTheme.colorScheme.error) }
            if (pending) item { Text(stringResource(R.string.archive_pending)) }
            if (archives.isNotEmpty()) item {
                Text(stringResource(R.string.archive_heading), style = MaterialTheme.typography.titleMedium)
            }
            items(archives, key = { "archive:" + it.id }) { archive ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(archive.name, Modifier.weight(1f))
                    TextButton(enabled = !busy && !circleSync.busy && !pending, onClick = { deleting = archive }) {
                        Text(stringResource(R.string.archive_delete), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
            if (connected) {
                item {
                    Text(stringResource(R.string.native_memory_sync_select), style = MaterialTheme.typography.titleMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { chosen = items.filter { it.selectable }.map { it.id }.toSet() }, enabled = !busy && !circleSync.busy && items.count { it.selectable } <= 100) {
                            Text(stringResource(R.string.native_memory_sync_all))
                        }
                        TextButton(onClick = { chosen = emptySet() }, enabled = !busy && !circleSync.busy) {
                            Text(stringResource(R.string.native_memory_sync_none))
                        }
                    }
                }
                items(items.filterNot { row -> !row.remote && archives.any { it.id == row.id } },
                    key = { "sync:" + it.id }) { identity ->
                    Row(Modifier.fillMaxWidth().testTag("memory-sync-identity-${identity.id}"), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(identity.id in chosen, { checked ->
                            chosen = if (checked) chosen + identity.id else chosen - identity.id
                        }, enabled = !busy && !circleSync.busy && identity.selectable)
                        Column(Modifier.weight(1f)) {
                            Text(identity.name, style = MaterialTheme.typography.titleMedium)
                            Text(identity.id, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(stringResource(when {
                                identity.state == "retained" -> R.string.native_memory_sync_retained
                                identity.state == "partial" -> R.string.native_memory_sync_partial
                                identity.state == "blocked" -> R.string.native_memory_sync_blocked
                                identity.state == "recovering" -> R.string.native_memory_sync_recovering
                                identity.local && identity.remote -> R.string.native_memory_sync_both
                                identity.local -> R.string.native_memory_sync_local
                                else -> R.string.native_memory_sync_remote
                            }), style = MaterialTheme.typography.bodySmall)
                            if (identity.messageCount != null && identity.recordCount != null) {
                                Text(stringResource(R.string.native_memory_sync_preview, identity.messageCount, identity.recordCount), style = MaterialTheme.typography.bodySmall)
                            }
                            if (identity.legacy && identity.remote) Text(stringResource(R.string.native_memory_sync_legacy_warning), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            if (identity.state == "retained" && !identity.remote) Text(stringResource(R.string.native_memory_sync_archive_only), style = MaterialTheme.typography.bodySmall)
                            if (identity.code.isNotBlank()) Text(syncErrorResource(identity.code)?.let { stringResource(it) } ?: identity.code,
                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
                item {
                    Button(onClick = { confirm = true }, enabled = !busy && !circleSync.busy && !pending && chosen.isNotEmpty() && chosen.size <= 100 && boundRepositoryId != null,
                        modifier = Modifier.fillMaxWidth().testTag("memory-sync-submit")) {
                        Text(stringResource(R.string.native_memory_sync_button, chosen.size))
                    }
                }
            }
            if (results.isNotEmpty()) item { Text(stringResource(R.string.native_memory_sync_results), style = MaterialTheme.typography.titleMedium) }
            items(results, key = { "result-${it.id}" }) { result ->
                val label = stringResource(when (result.status) {
                    "uploaded" -> R.string.native_memory_sync_uploaded
                    "restored" -> R.string.native_memory_sync_restored
                    "restored-restart" -> R.string.native_memory_sync_restart
                    "unchanged" -> R.string.native_memory_sync_unchanged
                    "conflict" -> R.string.native_memory_sync_conflict
                    else -> R.string.native_memory_sync_failed
                })
                Text((items.firstOrNull { it.id == result.id }?.name ?: result.id) + ": " + label +
                    (if (result.renamed) "\n" + stringResource(R.string.native_memory_sync_renamed) else "") +
                    (if (result.code.isNotBlank()) "\n" + (syncErrorResource(result.code)?.let { stringResource(it) } ?: result.code) else ""))
            }
        }
    }
    CircleSyncDialog(circleSync, repoStatus?.repositoryId,
        enabled = !busy && !pending && repoStatus?.state == DataRepositoryState.CONNECTED)
    deleting?.let { target ->
        AlertDialog(onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.archive_delete)) },
            text = { Text(stringResource(R.string.archive_warning, target.name, target.id)) },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.native_memory_cancel)) } },
            confirmButton = { TextButton(enabled = !busy && !circleSync.busy && !pending && target in archives, onClick = {
                if (busy || circleSync.busy || pending || deleting != target) return@TextButton
                deleting = null
                busy = true
                pending = false
                error = null
                chosen = chosen - target.id
                scope.launch {
                    try {
                        val operationId = "memory-management-${UUID.randomUUID()}"
                        val receipt = try {
                            local(target.confirmedRequest(operationId))
                        } catch (e: NativeApiException) {
                            // Validation failures are definitive. A lost response is not:
                            // only this exact operation and companion may supply the acknowledgement.
                            if (e.code !in setOf("network_error", "runtime_unavailable", "malformed_response")) throw e
                            purgeReceipt(operationId, target.id) ?: throw e
                        }
                        if (receipt.has("error")) throw NativeApiException(receipt.getString("error"))
                        pending = receipt.optBoolean("pending")
                        if (!pending && !receipt.optBoolean("completed")) throw NativeApiException("SYNC_OPERATION_FAILED")
                        if (pending) observedPurge = operationId to target.id
                        archives = archives - target
                        items = items.filterNot { it.id == target.id }
                        results = results.filterNot { it.id == target.id }
                    } catch (e: CancellationException) { throw e }
                    catch (e: NativeApiException) { error = e.code }
                    catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
                    finally { busy = false }
                }
            }) { Text(stringResource(R.string.archive_confirm), color = MaterialTheme.colorScheme.error) } })
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text(stringResource(R.string.native_memory_sync_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.native_memory_sync_consent, chosen.size, boundRepository))
                val restoring = items.filter { it.id in chosen && it.restoreChoice.isNotBlank() }
                if (restoring.isNotEmpty()) {
                    Text(stringResource(R.string.native_memory_sync_restore_confirm, restoring.joinToString(", ") { it.name }))
                }
                if (restoring.any { it.legacy }) Text(stringResource(R.string.native_memory_sync_legacy_confirm), color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.native_memory_cancel)) } },
        confirmButton = {
            TextButton(enabled = !busy && !circleSync.busy && !pending, onClick = {
                if (busy || circleSync.busy || pending || !confirm) return@TextButton
                confirm = false
                val expectedId = boundRepositoryId ?: return@TextButton
                busy = true
                error = null
                receiptWarning = false
                results = emptyList()
                val selected = chosen.toSet()
                scope.launch {
                    try {
                        archives = emptyList()
                        io.droyagent.app.nativeui.companion.data.ConversationSnapshot.clear(context)
                        val value = credentials.withVerified(expectedId) { cfg ->
                            callWithConfig(cfg, "sync", selected)
                        }
                        val array = value.getJSONArray("results")
                        results = (0 until array.length()).map { index ->
                            val row = array.getJSONObject(index)
                            SyncResult(row.getString("id"), row.getString("status"), row.optString("code"), row.optBoolean("renamed"))
                        }
                        readArchives()
                        receiptWarning = !value.optBoolean("receiptSaved")
                        // Refresh local/remote flags after the confirmed operation;
                        // the result receipt is retained if the refresh fails.
                        val status = credentials.status()
                        repoStatus = status
                        inspectWithStatus(status)
                    } catch (e: CancellationException) { throw e }
                    catch (e: DataRepositoryException) {
                        invalidateConnection()
                        repoStatus = credentials.status()
                        error = e.code
                    }
                    catch (e: NativeApiException) {
                        if (e.code == "SYNC_REPOSITORY_CHANGED") invalidateConnection()
                        error = e.code
                    }
                    catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
                    finally { busy = false }
                }
            }) { Text(stringResource(if (items.any { it.id in chosen && it.legacy }) R.string.native_memory_sync_legacy_accept else R.string.native_memory_sync_confirm)) }
        }
    )
}
