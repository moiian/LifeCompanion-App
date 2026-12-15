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
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeLocalTransport
import io.droyagent.app.nativeui.ui.DroyIconAction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private data class SyncIdentity(val id: String, val name: String, val local: Boolean, val remote: Boolean)
private data class SyncResult(val id: String, val status: String, val code: String, val renamed: Boolean)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeMemorySyncScreen(onBack: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val credentials = remember(context) { MemorySyncCredentials(context.applicationContext) }
    val transport = remember { NativeLocalTransport() }
    val scope = rememberCoroutineScope()
    // Credentials never use rememberSaveable.
    var repository by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    var rememberToken by remember { mutableStateOf(false) }
    var connected by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(false) }
    var items by remember { mutableStateOf(emptyList<SyncIdentity>()) }
    var chosen by remember { mutableStateOf(emptySet<String>()) }
    var results by remember { mutableStateOf(emptyList<SyncResult>()) }
    var error by remember { mutableStateOf<String?>(null) }
    var credentialWarning by remember { mutableStateOf(false) }
    var receiptWarning by remember { mutableStateOf(false) }

    suspend fun call(operation: String, selected: Set<String> = emptySet()): JSONObject {
        val request = JSONObject().put("operation", operation).put("repository", repository.trim()).put("token", token.trim())
        if (operation == "sync") request.put("ids", JSONArray(selected.toList())).put("confirmed", true)
        val envelope = transport.json("/droy/native/memory-sync", "POST", request)
        if (!envelope.optBoolean("ok")) throw NativeApiException(envelope.optJSONObject("error")?.optString("code") ?: "SYNC_OPERATION_FAILED")
        return envelope.getJSONObject("result")
    }
    suspend fun inspect() {
        val array = call("inspect").getJSONArray("items")
        items = (0 until array.length()).map { index ->
            val row = array.getJSONObject(index)
            SyncIdentity(row.getString("id"), row.getString("name"), row.getBoolean("local"), row.getBoolean("remote"))
        }
        chosen = chosen.intersect(items.map { it.id }.toSet())
        connected = true
    }
    fun connect() {
        if (busy) return
        busy = true
        error = null
        connected = false
        scope.launch {
            try {
                inspect()
                try {
                    withContext(Dispatchers.IO) {
                        if (rememberToken) credentials.save(repository.trim(), token.trim()) else credentials.clear()
                    }
                    credentialWarning = false
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { credentialWarning = true }
            } catch (e: CancellationException) { throw e }
            catch (e: NativeApiException) { error = e.code }
            catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
            finally { busy = false }
        }
    }
    fun invalidateConnection() {
        connected = false
        chosen = emptySet()
        items = emptyList()
        results = emptyList()
    }
    LaunchedEffect(Unit) {
        busy = true
        try {
            val saved = withContext(Dispatchers.IO) { credentials.load() }
            if (saved != null) {
                repository = saved.first
                token = saved.second
                rememberToken = true
                try { inspect() }
                catch (e: CancellationException) { throw e }
                catch (e: NativeApiException) { error = e.code }
                catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { credentialWarning = true }
        finally { busy = false }
    }
    BackHandler { if (!busy) onBack() }
    Scaffold(modifier.fillMaxSize().testTag("native-memory-sync"),
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(title = { Text(stringResource(R.string.native_memory_sync_title)) }, navigationIcon = {
                DroyIconAction(R.drawable.native_companion_arrow_back, stringResource(R.string.native_memory_back), onBack, enabled = !busy)
            })
        }) { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding).navigationBarsPadding().imePadding(),
            contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                Text(stringResource(R.string.native_memory_sync_intro), style = MaterialTheme.typography.bodyMedium)
            }
            item {
                OutlinedTextField(repository, { repository = it; invalidateConnection() }, enabled = !busy,
                    label = { Text(stringResource(R.string.native_memory_sync_repo)) },
                    placeholder = { Text("owner/repository") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("memory-sync-repository"))
            }
            item {
                OutlinedTextField(token, { token = it; invalidateConnection() }, enabled = !busy,
                    visualTransformation = PasswordVisualTransformation(),
                    label = { Text(stringResource(R.string.native_memory_sync_pat)) },
                    singleLine = true, modifier = Modifier.fillMaxWidth().testTag("memory-sync-token"))
            }
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(rememberToken, { rememberToken = it }, enabled = !busy)
                    Text(stringResource(R.string.native_memory_sync_remember))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = ::connect, enabled = !busy && repository.isNotBlank() && token.isNotBlank(), modifier = Modifier.testTag("memory-sync-connect")) {
                        Text(stringResource(R.string.native_memory_sync_connect))
                    }
                    TextButton(onClick = {
                        token = ""; rememberToken = false; invalidateConnection()
                        scope.launch {
                            try { withContext(Dispatchers.IO) { credentials.clear() }; credentialWarning = false }
                            catch (e: CancellationException) { throw e }
                            catch (_: Exception) { credentialWarning = true }
                        }
                    }, enabled = !busy) { Text(stringResource(R.string.native_memory_sync_clear)) }
                }
            }
            if (busy) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            error?.let { code -> item { Text(stringResource(R.string.native_memory_sync_error, code), color = MaterialTheme.colorScheme.error) } }
            if (credentialWarning) item { Text(stringResource(R.string.native_memory_sync_credential_warning), color = MaterialTheme.colorScheme.error) }
            if (receiptWarning) item { Text(stringResource(R.string.native_memory_sync_receipt_warning), color = MaterialTheme.colorScheme.error) }
            if (connected) {
                item {
                    Text(stringResource(R.string.native_memory_sync_select), style = MaterialTheme.typography.titleMedium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { chosen = items.map { it.id }.toSet() }, enabled = !busy && items.size <= 100) {
                            Text(stringResource(R.string.native_memory_sync_all))
                        }
                        TextButton(onClick = { chosen = emptySet() }, enabled = !busy) {
                            Text(stringResource(R.string.native_memory_sync_none))
                        }
                    }
                }
                items(items, key = { it.id }) { identity ->
                    Row(Modifier.fillMaxWidth().testTag("memory-sync-identity-${identity.id}"), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(identity.id in chosen, { checked ->
                            chosen = if (checked) chosen + identity.id else chosen - identity.id
                        }, enabled = !busy)
                        Column(Modifier.weight(1f)) {
                            Text(identity.name, style = MaterialTheme.typography.titleMedium)
                            Text(identity.id, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(stringResource(when {
                                identity.local && identity.remote -> R.string.native_memory_sync_both
                                identity.local -> R.string.native_memory_sync_local
                                else -> R.string.native_memory_sync_remote
                            }), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                item {
                    Button(onClick = { confirm = true }, enabled = !busy && chosen.isNotEmpty() && chosen.size <= 100,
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
                    (if (result.code.isNotBlank()) "\n" + result.code else ""))
            }
        }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text(stringResource(R.string.native_memory_sync_title)) },
        text = { Text(stringResource(R.string.native_memory_sync_consent, chosen.size, repository.trim())) },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.native_memory_cancel)) } },
        confirmButton = {
            TextButton(onClick = {
                confirm = false
                busy = true
                error = null
                receiptWarning = false
                results = emptyList()
                val selected = chosen.toSet()
                scope.launch {
                    try {
                        val value = call("sync", selected)
                        val array = value.getJSONArray("results")
                        results = (0 until array.length()).map { index ->
                            val row = array.getJSONObject(index)
                            SyncResult(row.getString("id"), row.getString("status"), row.optString("code"), row.optBoolean("renamed"))
                        }
                        receiptWarning = !value.optBoolean("receiptSaved")
                        // Refresh local/remote flags after the confirmed operation;
                        // the result receipt is retained if the refresh fails.
                        inspect()
                    } catch (e: CancellationException) { throw e }
                    catch (e: NativeApiException) { error = e.code }
                    catch (_: Exception) { error = "SYNC_OPERATION_FAILED" }
                    finally { busy = false }
                }
            }) { Text(stringResource(R.string.native_memory_sync_confirm)) }
        }
    )
}
