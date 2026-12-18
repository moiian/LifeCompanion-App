package io.droyagent.app.nativeui.companioncircle

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun CircleModelSettings(catalog: List<NativeModel>, enabled: Boolean) {
    val scope = rememberCoroutineScope()
    val api = remember { CircleApi() }
    val options = remember(catalog) { catalog.distinctBy { it.provider to it.id } }
    var opened by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf<CircleModel?>(null) }
    var selected by remember { mutableStateOf<CircleModel?>(null) }

    fun read() {
        if (busy) return
        busy = true
        loaded = false
        error = false
        scope.launch {
            try {
                val value = api.settings().backupModel
                saved = value
                selected = value
                loaded = true
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = true
            } finally {
                busy = false
            }
        }
    }

    Card(Modifier.fillMaxWidth().testTag("circle-model-settings")) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.circle_model_title), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.circle_model_disclosure), style = MaterialTheme.typography.bodyMedium)
            if (loaded) {
                val active = saved
                Text(when {
                    active == null -> stringResource(R.string.circle_model_default)
                    else -> options.firstOrNull { it.provider == active.provider && it.id == active.model }?.let {
                        stringResource(R.string.circle_model_option, it.name, it.providerName)
                    } ?: stringResource(R.string.circle_model_unavailable)
                })
            }
            OutlinedButton(enabled = enabled && !busy, onClick = { opened = true; read() },
                modifier = Modifier.testTag("circle-model-open")) {
                Text(stringResource(R.string.circle_model_choose))
            }
        }
    }
    if (!opened) return
    val target = selected
    val targetValid = target == null || options.any { it.provider == target.provider && it.id == target.model }
    AlertDialog(
        title = { Text(stringResource(R.string.circle_model_title)) },
        onDismissRequest = { if (!busy) opened = false },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.circle_model_disclosure))
                if (busy) Text(stringResource(R.string.circle_sync_working))
                if (error) {
                    Text(stringResource(R.string.circle_model_failed), color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = ::read, enabled = !busy) { Text(stringResource(R.string.circle_sync_check)) }
                }
                if (loaded) {
                    if (!targetValid) Text(stringResource(R.string.circle_model_unavailable))
                    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 280.dp)) {
                        item(key = "default") {
                            CircleModelOption(stringResource(R.string.circle_model_default), selected == null, !busy) { selected = null }
                        }
                        items(options, key = { "${it.provider}/${it.id}" }) { entry ->
                            val model = CircleModel(entry.provider, entry.id)
                            CircleModelOption(stringResource(R.string.circle_model_option, entry.name, entry.providerName), selected == model, !busy) {
                                selected = model
                            }
                        }
                    }
                }
            }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = { opened = false }) { Text(stringResource(R.string.native_memory_cancel)) } },
        confirmButton = {
            TextButton(
                enabled = enabled && loaded && !busy && !error && targetValid && target != saved,
                onClick = {
                    if (busy || !enabled || !loaded || error || !targetValid || target == saved) return@TextButton
                    busy = true
                    scope.launch {
                        try {
                            val value = api.updateBackupModel(target).backupModel
                            saved = value
                            selected = value
                            opened = false
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            error = true
                            loaded = false
                        } finally {
                            busy = false
                        }
                    }
                },
                modifier = Modifier.testTag("circle-model-save"),
            ) { Text(stringResource(R.string.circle_model_save)) }
        },
    )
}

@Composable
private fun CircleModelOption(label: String, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected, enabled, Role.RadioButton, onClick = onSelect),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Text(label)
    }
}
