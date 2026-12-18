package io.droyagent.app.nativeui.companioncircle

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.droyagent.app.R
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeLocalTransport
import io.droyagent.app.nativeui.settings.DataRepositoryConfig
import io.droyagent.app.nativeui.settings.DataRepositoryCredentials
import io.droyagent.app.nativeui.settings.DataRepositoryException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

internal class CircleCloudSync(
    private val credentials: DataRepositoryCredentials,
    private val transport: NativeLocalTransport,
    private val scope: CoroutineScope,
) {
    var busy by mutableStateOf(false)
        private set
    var current by mutableStateOf<CircleSyncCheck?>(null)
        private set
    var message by mutableStateOf<Int?>(null)
        private set

    private suspend fun request(cfg: DataRepositoryConfig, confirm: CircleSyncCheck?): JSONObject {
        val body = JSONObject()
            .put("operation", if (confirm == null) "circle-inspect" else "circle-sync")
            .put("repository", cfg.repository)
            .put("repositoryId", cfg.id)
            .put("token", cfg.token)
        if (confirm != null) {
            body.put("confirmed", true)
            confirm.restoreChoice?.let { body.put("choice", it) }
        }
        val response = transport.json("/droy/native/memory-sync", "POST", body)
        if (!response.optBoolean("ok")) {
            throw NativeApiException(response.optJSONObject("error")?.optString("code") ?: "SYNC_OPERATION_FAILED")
        }
        return response.getJSONObject("result")
    }

    private suspend fun fetchCheck(cfg: DataRepositoryConfig): CircleSyncCheck {
        val body = request(cfg, null)
        if (body.getLong("repositoryId") != cfg.id) throw NativeApiException("SYNC_REPOSITORY_CHANGED")
        val direction = when (body.getString("direction")) {
            "upload" -> CircleSyncDirection.UPLOAD
            "restore" -> CircleSyncDirection.RESTORE
            "unchanged" -> CircleSyncDirection.UNCHANGED
            "conflict" -> CircleSyncDirection.CONFLICT
            "missing" -> CircleSyncDirection.MISSING
            else -> throw NativeApiException("malformed_response")
        }
        return CircleSyncCheck(cfg.id, body.getBoolean("local"), body.getBoolean("remote"), direction,
            body.optJSONObject("counts")?.let { counts ->
                listOf("posts", "likes", "comments", "notices", "peer_relations").map { counts.optInt(it, 0) }
            }, if (body.isNull("restoreChoice")) null else body.getString("restoreChoice"))
    }

    private fun run(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: DataRepositoryException) {
                message = R.string.circle_sync_reconnect
            } catch (e: NativeApiException) {
                message = when (e.code) {
                    "SYNC_RESTORE_REFRESH", "SYNC_RESTORE_CONFIRM_REQUIRED", "SYNC_LOCAL_CHANGED",
                    "SYNC_REPOSITORY_CHANGED", "SYNC_REMOTE_CONFLICT", "SYNC_DIVERGED",
                    "SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT", "SYNC_CIRCLE_RESTORE_MISMATCH" -> R.string.circle_sync_changed
                    "SYNC_AUTH_OR_PERMISSION", "SYNC_PRIVATE_MAIN_REQUIRED", "SYNC_CONFIG_INVALID" -> R.string.circle_sync_reconnect
                    else -> R.string.circle_sync_failed
                }
            } catch (_: Exception) {
                message = R.string.circle_sync_failed
            } finally {
                busy = false
            }
        }
    }

    fun inspect(repositoryId: Long) {
        if (busy) return
        current = null
        run { current = credentials.withVerified(repositoryId) { fetchCheck(it) } }
    }

    fun dismiss() {
        if (!busy) current = null
    }

    fun confirm(check: CircleSyncCheck, repositoryId: Long?) {
        if (busy || current != check || repositoryId == null ||
            repositoryId != check.repositoryId || !check.confirmable) return
        current = null
        run {
            message = credentials.withVerified(repositoryId) { cfg ->
                if (!check.allows(fetchCheck(cfg), cfg.id)) return@withVerified R.string.circle_sync_changed
                when (request(cfg, check).getString("status")) {
                    "uploaded" -> R.string.circle_sync_uploaded
                    "restored" -> R.string.circle_sync_restored
                    "unchanged" -> R.string.circle_sync_unchanged
                    "conflict", "missing" -> R.string.circle_sync_changed
                    else -> R.string.circle_sync_failed
                }
            }
        }
    }
}

@Composable
internal fun CircleSyncCard(sync: CircleCloudSync, repositoryId: Long?, enabled: Boolean) {
    Card(Modifier.fillMaxWidth().testTag("circle-sync-card")) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.circle_sync_title), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.circle_sync_description), style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(
                onClick = { repositoryId?.let(sync::inspect) },
                enabled = enabled && !sync.busy && repositoryId != null,
                modifier = Modifier.testTag("circle-sync-inspect"),
            ) {
                Text(stringResource(if (sync.busy) R.string.circle_sync_working else R.string.circle_sync_check))
            }
            sync.message?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall) }
        }
    }
}

@Composable
internal fun CircleSyncDialog(sync: CircleCloudSync, repositoryId: Long?, enabled: Boolean) {
    val check = sync.current ?: return
    val direction = when (check.direction) {
        CircleSyncDirection.UPLOAD -> R.string.circle_sync_upload
        CircleSyncDirection.RESTORE -> R.string.circle_sync_restore
        CircleSyncDirection.UNCHANGED -> R.string.circle_sync_unchanged
        CircleSyncDirection.CONFLICT -> R.string.circle_sync_conflict
        CircleSyncDirection.MISSING -> R.string.circle_sync_missing
    }
    AlertDialog(onDismissRequest = sync::dismiss,
        title = { Text(stringResource(R.string.circle_sync_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(direction))
                Text(stringResource(if (check.localExists) R.string.circle_sync_local_present else R.string.circle_sync_local_empty))
                val counts = check.remoteCounts
                Text(if (counts == null) stringResource(R.string.circle_sync_remote_empty) else
                    stringResource(R.string.circle_sync_remote_counts, counts[0], counts[1], counts[2], counts[3], counts[4]))
                if (check.confirmable) Text(stringResource(R.string.circle_sync_description))
            }
        },
        dismissButton = { TextButton(onClick = sync::dismiss) { Text(stringResource(R.string.native_memory_cancel)) } },
        confirmButton = {
            if (check.confirmable) TextButton(
                onClick = { sync.confirm(check, repositoryId) },
                enabled = enabled && !sync.busy && repositoryId == check.repositoryId,
                modifier = Modifier.testTag("circle-sync-confirm"),
            ) { Text(stringResource(R.string.circle_sync_confirm)) }
        })
}
