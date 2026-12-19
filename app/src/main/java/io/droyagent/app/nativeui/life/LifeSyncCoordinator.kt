package io.droyagent.app.nativeui.life

import android.content.Context
import io.droyagent.app.nativeui.settings.DataRepositoryCredentials
import io.droyagent.app.nativeui.settings.DataRepositoryStatus
import org.json.JSONObject
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Compose holds only these non-secret preview bindings. The shared credentials
 * mutex encloses each complete remote operation, not the user's review time. */
internal data class LifeSyncPreview(val repository: String, val repositoryId: Long,
    val head: String, val sample: Boolean, val previewId: String, val document: JSONObject,
    val reviewedChoices: Map<String,String> = emptyMap()) {
    val ready: Boolean get() = LifeSyncDisplay.canConfirm(document, reviewedChoices, reviewedChoices, false)
}
internal data class LifeLedgerRestorePreview(val repository: String, val repositoryId: Long,
    val head: String, val file: LifeFile, val sha: String, val document: JSONObject,
    val expected: String, val balance: Int)
internal data class LifeConnectionView(val connection: DataRepositoryStatus, val synchronization: JSONObject)

internal class LifeSyncCoordinator(
    context: Context,
    private val local: NativeLifeClient = NativeLifeClient(),
    private val git: LifeGitClient = LifeGitClient(),
) {
    private val shared = DataRepositoryCredentials(context.applicationContext)
    companion object { private val gate = Mutex() }

    suspend fun status(): LifeConnectionView {
        val connection = shared.status()
        return LifeConnectionView(connection, local.syncStatus(connection.repositoryId))
    }
    private fun preferredSample(view: JSONObject): Boolean? =
        view.optJSONObject("plan")?.optBoolean("sample", false) ?: view.optJSONObject("requirements")?.optBoolean("sample", false)

    /** scope=all is the only primary sync action. Advanced operations use the
     * same planner and CAS, but select exactly one document. choices are
     * supplied only after the user sees a conflict and explicitly selects. */
    suspend fun preview(choices: JSONObject = JSONObject(), scope: String = "all"): LifeSyncPreview = gate.withLock {
        shared.withVerified { cfg ->
            val status = local.syncStatus(cfg.id)
            if (!status.isNull("pending")) throw LifeSyncException("LIFE_SYNC_PENDING")
            val config = LifeGitConfig(cfg.repository, cfg.id, cfg.token)
            val snapshot = git.snapshot(config, preferredSample(local.view()))
            val document = local.syncPreview(snapshot.document(), choices, scope)
            LifeSyncPreview(cfg.repository, cfg.id, snapshot.head, snapshot.sample,
                document.getString("preview_id"), LifeSyncDisplay.preview(document),
                choices.keys().asSequence().associateWith { choices.getString(it) })
        }
    }

    /** User confirmation only. Before publication recheck repository, pinned
     * main and local state; commit objects may exist before publication, but
     * only the final non-forced ref update changes the live branch. */
    suspend fun confirm(preview: LifeSyncPreview): JSONObject = gate.withLock {
        if (!preview.ready) throw LifeSyncException("LIFE_SYNC_CONFLICT")
        shared.withVerified(preview.repositoryId) { cfg ->
            commitLifePreview(local, git, LifeGitConfig(cfg.repository, cfg.id, cfg.token), preview)
        }
    }

    /** On the next visit after an interrupted confirmed sync. Only settle a
     * previously approved receipt when its immutable commit is on main. If not
     * provable, retain pending and let the user reconnect or explicitly abandon
     * the receipt; no automatic retry or rollback. */
    suspend fun recover(): JSONObject = gate.withLock { shared.withVerified { cfg ->
        val status = local.syncStatus(cfg.id)
        val pending = status.optJSONObject("pending") ?: return@withVerified status
        if (pending.getLong("repo_id") != cfg.id) throw LifeSyncException("LIFE_SYNC_PENDING")
        val target = pending.getString("target")
        val config = LifeGitConfig(cfg.repository, cfg.id, cfg.token)
        val actual = git.verifiedReachableHead(config, target)
        if (actual == null) throw LifeSyncException("LIFE_GIT_UNCONFIRMED")
        local.syncFinish(cfg.id, target, actual)
    } }

    /** User must explicitly acknowledge that the previous remote outcome may
     * be unknown. Clearing this receipt never deletes any life or cloud data. */
    suspend fun abandonPending(repositoryId: Long, target: String, acknowledged: Boolean): JSONObject = gate.withLock {
        if (!acknowledged) throw LifeSyncException("LIFE_SYNC_CONFLICT")
        local.syncAbandon(repositoryId, target)
    }

    /** Advanced explicit ledger restore. The source is read from the same
     * immutable commit as feedback; no reconstruction from incomplete v1
     * feedback and no automatic historical check-in encouragement. */
    suspend fun previewRestore(): LifeLedgerRestorePreview = gate.withLock { shared.withVerified { cfg ->
        if (!local.syncStatus(cfg.id).isNull("pending")) throw LifeSyncException("LIFE_SYNC_PENDING")
        val plan = requireLocalPlanForLedgerRestore(local.view())
        val config = LifeGitConfig(cfg.repository, cfg.id, cfg.token)
        val snapshot = git.snapshot(config, plan.optBoolean("sample", false))
        val file = LifeFile.ledger(snapshot.sample)
        val remote = snapshot.files[file] ?: throw LifeSyncException("LIFE_GIT_MISSING")
        val feedback = snapshot.files[LifeFile.FEEDBACK]?.json
        if (feedback != null && feedback.getBoolean("sample") != snapshot.sample) throw LifeSyncException("LIFE_GIT_CONFLICT")
        val remotePlan = snapshot.files[LifeFile.PLAN]?.json ?: throw LifeSyncException("LIFE_PLAN_CONFLICT")
        val result = local.ledgerRestorePreview(remote.json, feedback, remotePlan)
        LifeLedgerRestorePreview(cfg.repository, cfg.id, snapshot.head, file, remote.sha,
            LifeSyncDisplay.countsOnly(result.getJSONObject("document")), result.getString("expected"), result.getInt("balance"))
    } }
    suspend fun confirmRestore(preview: LifeLedgerRestorePreview): JSONObject = gate.withLock {
        shared.withVerified(preview.repositoryId) { cfg ->
            if (!cfg.repository.equals(preview.repository, ignoreCase = true)) throw LifeSyncException("LIFE_GIT_CONFLICT")
            if (!local.syncStatus(cfg.id).isNull("pending")) throw LifeSyncException("LIFE_SYNC_PENDING")
            val config = LifeGitConfig(cfg.repository, cfg.id, cfg.token)
            val snapshot = git.snapshot(config, preview.file == LifeFile.SAMPLE_LEDGER)
            val current = snapshot.files[preview.file] ?: throw LifeSyncException("LIFE_GIT_MISSING")
            if (snapshot.head != preview.head || current.sha != preview.sha) throw LifeSyncException("LIFE_GIT_CONFLICT")
            // Re-read the verified document, not mutable UI JSON.
            local.ledgerRestore(current.json, preview.expected)
        }
    }
}

internal fun requireLocalPlanForLedgerRestore(view: JSONObject): JSONObject =
    view.optJSONObject("plan") ?: throw LifeSyncException("LIFE_RESTORE_PLAN_REQUIRED")

/** Called only inside the credential lock, after the user confirmed this exact preview.
 * Preflight and final Git proofs are equally mandatory for a download-only recovery. */
internal suspend fun commitLifePreview(
    local: NativeLifeClient, git: LifeGitClient, config: LifeGitConfig, preview: LifeSyncPreview,
): JSONObject {
    if (!preview.ready) throw LifeSyncException("LIFE_SYNC_CONFLICT")
    if (config.id != preview.repositoryId || !config.repo.equals(preview.repository, ignoreCase=true))
        throw LifeSyncException("LIFE_GIT_CONFLICT")
    val snapshot = git.snapshot(config, preview.sample)
    if (snapshot.head != preview.head) throw LifeSyncException("LIFE_GIT_CONFLICT")
    // Prepared backup material is scoped exclusively to transport. Do not retain it in a
    // preview, a saved state or a log. For a pure restore the target is the original head.
    val prepared = git.prepareCommit(config, snapshot,
        local.syncPrepare(preview.previewId,config.id,snapshot.head).getJSONObject("writes"))
    local.syncBegin(preview.previewId, config.id, snapshot.head, prepared.target)
    val proof = git.publish(config, prepared)
    return local.syncFinish(config.id, prepared.target, proof)
}
