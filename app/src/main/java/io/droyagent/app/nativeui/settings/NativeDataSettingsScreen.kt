package io.droyagent.app.nativeui.settings

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.droyagent.app.R
import io.droyagent.app.nativeui.ui.DroyIconAction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeDataRepositoryScreen(onBack: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current.applicationContext
    val credentials = remember(context) { DataRepositoryCredentials(context) }
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<DataRepositoryStatus?>(null) }
    var repo by remember { mutableStateOf("") }
    // Never save the token in navigation, saved state, or a ViewModel.
    var token by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf(false) }
    var confirmDisconnect by remember { mutableStateOf(false) }
    var confirmReplace by remember { mutableStateOf(false) }

    LaunchedEffect(credentials) {
        try {
            status = credentials.status()
            repo = status?.repository.orEmpty()
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { error = true }
        finally { busy = false }
    }
    fun connect() {
        if (busy) return
        busy = true
        error = false
        scope.launch {
            try {
                status = credentials.connect(repo, token)
                repo = status?.repository.orEmpty()
                token = ""
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = true; token = "" }
            finally { busy = false }
        }
    }
    fun disconnect() {
        if (busy) return
        busy = true
        error = false
        scope.launch {
            try { status = credentials.disconnect(); token = ""; repo = "" }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = true }
            finally { busy = false }
        }
    }
    BackHandler { if (!busy) onBack() }
    Scaffold(modifier.fillMaxSize().testTag("native-data-repository"), containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(title = { Text(stringResource(R.string.data_repo_title)) }, navigationIcon = {
                DroyIconAction(R.drawable.native_settings_arrow_back, stringResource(R.string.native_settings_back), onBack, enabled = !busy)
            })
        }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).navigationBarsPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.data_repo_intro))
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            status?.let {
                Text(stringResource(when (it.state) {
                    DataRepositoryState.CONNECTED -> R.string.data_repo_connected
                    DataRepositoryState.UNCONFIGURED -> R.string.data_repo_unconfigured
                    DataRepositoryState.RECONNECT -> R.string.data_repo_reconnect
                }), style = MaterialTheme.typography.titleMedium)
                if (it.repository.isNotBlank()) Text(it.repository)
                if (it.cleanupWarning) Text(stringResource(R.string.data_repo_cleanup_warning), color = MaterialTheme.colorScheme.error)
            }
            OutlinedTextField(repo, { repo = it }, enabled = !busy, singleLine = true,
                label = { Text(stringResource(R.string.data_repo_name)) }, placeholder = { Text("owner/repository") },
                modifier = Modifier.fillMaxWidth().testTag("data-repo-name"))
            OutlinedTextField(token, { token = it }, enabled = !busy, singleLine = true,
                label = { Text(stringResource(R.string.data_repo_pat)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth().testTag("data-repo-pat"))
            Text(stringResource(R.string.data_repo_scope), style = MaterialTheme.typography.bodySmall)
            Button(onClick = {
                if (status?.state == DataRepositoryState.UNCONFIGURED) connect() else confirmReplace = true
            }, enabled = !busy && DataRepositoryPolicy.validRepository(repo.trim()) && DataRepositoryPolicy.validToken(token.trim()),
                modifier = Modifier.testTag("data-repo-connect")) { Text(stringResource(R.string.data_repo_connect)) }
            if (status?.state != DataRepositoryState.UNCONFIGURED || status?.cleanupWarning == true) {
                TextButton(onClick = { confirmDisconnect = true }, enabled = !busy) { Text(stringResource(R.string.data_repo_disconnect)) }
            }
            if (error) Text(stringResource(R.string.data_repo_error), color = MaterialTheme.colorScheme.error)
        }
    }
    if (confirmReplace) AlertDialog(onDismissRequest = { confirmReplace = false },
        title = { Text(stringResource(R.string.data_repo_replace_title)) },
        text = { Text(stringResource(R.string.data_repo_replace_body)) },
        confirmButton = { TextButton(onClick = { confirmReplace = false; connect() }) { Text(stringResource(R.string.data_repo_connect)) } },
        dismissButton = { TextButton(onClick = { confirmReplace = false }) { Text(stringResource(R.string.native_settings_cancel)) } })
    if (confirmDisconnect) AlertDialog(onDismissRequest = { confirmDisconnect = false },
        title = { Text(stringResource(R.string.data_repo_disconnect)) },
        text = { Text(stringResource(R.string.data_repo_disconnect_body)) },
        confirmButton = { TextButton(onClick = { confirmDisconnect = false; disconnect() }) { Text(stringResource(R.string.data_repo_disconnect)) } },
        dismissButton = { TextButton(onClick = { confirmDisconnect = false }) { Text(stringResource(R.string.native_settings_cancel)) } })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NativeContextTraceScreen(onBack: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current.applicationContext
    val diagnostics = remember(context) { ContextTraceDiagnostics(context) }
    val scope = rememberCoroutineScope()
    var enabled by remember { mutableStateOf(false) }
    var ready by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(true) }
    var result by remember { mutableStateOf<Int?>(null) }
    // The snapshot is held in process memory only while the system picker is open.
    var pending by remember { mutableStateOf<ByteArray?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/x-ndjson")) { uri ->
        val snapshot = pending
        pending = null
        if (uri == null || snapshot == null) {
            result = if (uri == null) R.string.trace_cancelled else R.string.trace_export_error
            busy = false
        } else scope.launch {
            try {
                diagnostics.export(uri, snapshot)
                result = R.string.trace_exported
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { result = R.string.trace_export_error }
            finally { busy = false }
        }
    }
    LaunchedEffect(diagnostics) {
        try { enabled = diagnostics.enabled(); ready = true }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { result = R.string.trace_toggle_error }
        finally { busy = false }
    }
    BackHandler { if (!busy) onBack() }
    Scaffold(modifier.fillMaxSize().testTag("native-context-trace"), containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(title = { Text(stringResource(R.string.trace_title)) }, navigationIcon = {
                DroyIconAction(R.drawable.native_settings_arrow_back, stringResource(R.string.native_settings_back), onBack, enabled = !busy)
            })
        }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).navigationBarsPadding().verticalScroll(rememberScrollState())
            .padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.trace_intro))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.trace_enable), Modifier.weight(1f))
                Switch(checked = enabled, enabled = ready && !busy, onCheckedChange = { requested ->
                    busy = true
                    result = null
                    scope.launch {
                        try { enabled = diagnostics.setEnabled(requested) }
                        catch (e: CancellationException) { throw e }
                        catch (_: Exception) { result = R.string.trace_toggle_error; ready = false }
                        finally { busy = false }
                    }
                }, modifier = Modifier.testTag("context-trace-switch"))
            }
            Text(stringResource(R.string.trace_export_intro), style = MaterialTheme.typography.bodySmall)
            Button(enabled = ready && !busy, onClick = {
                busy = true
                result = null
                scope.launch {
                    try {
                        pending = diagnostics.snapshot()
                        picker.launch("Droy-Context-Trace.jsonl")
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { pending = null; result = R.string.trace_export_error; busy = false }
                }
            }, modifier = Modifier.testTag("context-trace-export")) { Text(stringResource(R.string.trace_export)) }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            result?.let { Text(stringResource(it)) }
        }
    }
}
