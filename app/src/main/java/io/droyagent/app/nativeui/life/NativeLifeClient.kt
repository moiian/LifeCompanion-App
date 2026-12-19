package io.droyagent.app.nativeui.life

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.droyagent.app.nativeui.data.NativeApiException
import io.droyagent.app.nativeui.data.NativeLocalTransport
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URL
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64 as GitBase64
import org.json.JSONArray
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection

internal class NativeLifeClient(
    private val fixtureRequest: (suspend (String, String, JSONObject?) -> JSONObject)? = null,
) {
    private val transport = NativeLocalTransport()
    suspend fun view() = call("")
    suspend fun achievements() = LifeAchievementContract.overview(call("/achievements"))
    suspend fun wishPool() = LifeAchievementContract.wishes(call("/wish-pool"))
    suspend fun editWish(type: String, id: String? = null, title: String? = null, icon: String? = null,
        tier: String? = null, description: String? = null): LifeWish {
        val body = JSONObject().put("type", type)
        id?.let { body.put("id", it) }
        when (type) {
            "add", "edit" -> {
                title?.let { body.put("title", it) }
                icon?.let { body.put("icon", it) }
                tier?.let { body.put("tier", it) }
                description?.let { body.put("description", it) }
            }
            "disable", "restore" -> Unit
            else -> throw NativeApiException("LIFE_INVALID_ACHIEVEMENT")
        }
        return LifeAchievementContract.wish(call("/wish-pool/edit", body))
    }
    suspend fun claimGift(slotId: String) = LifeAchievementContract.claim(call("/achievements/claim", giftBinding(slotId)))
    suspend fun reviewGift(slotId: String) = LifeAchievementContract.gift(call("/achievements/review", giftBinding(slotId)))
    suspend fun retryGift(slotId: String) = LifeAchievementContract.gift(call("/achievements/retry", giftBinding(slotId)))
    suspend fun achievementHistory(limit: Int = 20, offset: Int = 0) = LifeAchievementContract.history(
        call("/achievements/history", JSONObject().put("limit", limit).put("offset", offset)))
    suspend fun achievementSeason(cycleKey: String) = LifeAchievementContract.cycle(
        call("/achievements/season", JSONObject().put("cycleKey", cycleKey)))

    private fun giftBinding(slotId: String) = JSONObject().put("slotId", slotId)
    suspend fun preview(plan: JSONObject) = call("/preview", plan)
    suspend fun importPlan(plan: JSONObject) = call("/import", plan)
    suspend fun action(value: JSONObject) = call("/action", value)
    suspend fun settings(value: JSONObject) = call("/settings", value)
    suspend fun requirements(value: JSONObject) = call("/requirements", value)
    suspend fun reward(value: JSONObject) = call("/reward", value)
    suspend fun feedback(revision: Long) = call("/feedback", JSONObject().put("revision", revision))
    suspend fun ledgerPreview(mode: String, remote: JSONObject?, feedback: JSONObject?) = call("/ledger-preview", JSONObject()
        .put("mode", mode).put("remote", remote ?: JSONObject.NULL).put("feedback", feedback ?: JSONObject.NULL))
    suspend fun ledgerRestorePreview(remote: JSONObject, feedback: JSONObject?, remotePlan: JSONObject) = call("/ledger-preview",
        JSONObject().put("mode", "restore").put("remote", remote).put("feedback", feedback ?: JSONObject.NULL)
            .put("remotePlan", remotePlan))
    suspend fun ledgerRestore(document: JSONObject, expected: String) = call("/ledger-restore", JSONObject()
        .put("document", document).put("expected", expected))
    suspend fun previewPlanChecked(plan: JSONObject, expectedRevision: Long) = call("/preview-checked",
        JSONObject().put("plan", plan).put("expectedRevision", expectedRevision))
    suspend fun importPlanChecked(plan: JSONObject, expectedRevision: Long) = call("/import-checked",
        JSONObject().put("plan", plan).put("expectedRevision", expectedRevision))
    suspend fun editPlan(plan: JSONObject, expectedRevision: Long) = call("/edit-plan",
        JSONObject().put("plan", plan).put("expectedRevision", expectedRevision))
    suspend fun editTask(task: JSONObject, expectedRevision: Long, resetXp: Boolean = false) = call("/edit-task",
        JSONObject().put("task", task).put("expectedRevision", expectedRevision).apply {
            if (resetXp) put("resetXp", true)
        })
    suspend fun checkIn(value: JSONObject) = call("/check-in", value)
    suspend fun rewardAction(value: JSONObject) = call("/reward-action", value)
    suspend fun preferences(value: JSONObject) = call("/preferences", value)
    suspend fun history(value: JSONObject) = call("/history", value)
    suspend fun statistics(value: JSONObject) = call("/statistics", value)
    suspend fun syncStatus(repositoryId: Long?) = call("/sync-status", JSONObject().put("repo_id", repositoryId ?: JSONObject.NULL))
    internal suspend fun syncPreview(remote: JSONObject, choices: JSONObject, scope: String) = call("/sync-preview",
        JSONObject().put("remote", remote).put("choices", choices).put("scope", scope))
    internal suspend fun syncPrepare(previewId: String, repoId: Long, head: String) = call("/sync-prepare",
        syncBinding(previewId, repoId, head))
    internal suspend fun syncBegin(previewId: String, repoId: Long, head: String, target: String) = call("/sync-begin",
        syncBinding(previewId, repoId, head).put("target", target))
    internal suspend fun syncFinish(repoId: Long, target: String, proof: LifePublishProof) = call("/sync-finish",
        JSONObject().put("repo_id", repoId).put("target", target).put("head", proof.head).put("remote_changed", proof.remoteChanged))
    internal suspend fun syncAbandon(repoId: Long, target: String) = call("/sync-abandon",
        JSONObject().put("repo_id", repoId).put("target", target).put("acknowledged", true))
    private fun syncBinding(id: String, repoId: Long, head: String) =
        JSONObject().put("preview_id", id).put("repo_id", repoId).put("head", head)
    private suspend fun call(path: String, body: JSONObject? = null): JSONObject {
        val route = "/droy/native/life" + path
        val method = if (body == null) "GET" else "POST"
        val envelope = fixtureRequest?.invoke(route, method, body) ?: transport.json(route, method, body)
        if (!envelope.optBoolean("ok")) throw NativeApiException(envelope.optJSONObject("error")?.optString("code") ?: "LIFE_OPERATION_FAILED")
        return envelope.optJSONObject("result") ?: throw NativeApiException("malformed_response")
    }
}

internal class LifeSyncException(val code: String) : Exception(code)
internal data class LifeGitConfig(val repo: String, val id: Long, val token: String) {
    // Never allow accidental credential display.
    override fun toString() = "LifeGitConfig(redacted)"
}
internal enum class LifeFile(val path: String) {
    PLAN("Task/plan.json"), REQUIREMENTS("Task/requirements.json"), FEEDBACK("Task/feedback.json"),
    LEDGER("Task/ledger.json"), SAMPLE_LEDGER("Task/ledger-sample.json");
    companion object {
        fun ledger(sample: Boolean) = if (sample) SAMPLE_LEDGER else LEDGER
    }
}
internal data class LifeGitFile(val sha: String, val json: JSONObject)
internal data class LifeUpload(val file: LifeFile, val sha: String?, val json: JSONObject, val repoId: Long,
    val feedbackSha: String? = null)
internal data class LifeRestore(val file: LifeFile, val sha: String, val document: JSONObject,
    val expected: String, val balance: Int, val repoId: Long, val feedbackSha: String?)

private fun syncFail(code: String): Nothing = throw LifeSyncException(code)
private const val DOC_LIMIT = 256 * 1024
private val repoPattern = Regex("^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$")
private fun validRepo(repo: String): Boolean = repoPattern.matches(repo) && repo.substringAfter('/') !in listOf(".", "..")
private fun strictUtf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
    .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
    .decode(ByteBuffer.wrap(bytes)).toString()

/** Token stays in Android's encrypted app-private preferences; never in model,
 * JS runtime, GitHub content, saved UI state, diagnostic text or logs. */
internal class LifeGitCredentials(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("native_life_git", Context.MODE_PRIVATE)
    private val alias = "native-life-git-v1"
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun key(create: Boolean): SecretKey {
        val ks = keyStore()
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) syncFail("LIFE_GIT_KEY")
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    fun repo(): String = prefs.getString("repo", "") ?: ""
    fun configured(): Boolean = prefs.contains("cipher")
    suspend fun load(): LifeGitConfig = withContext(Dispatchers.IO) {
        try {
            val repo = repo()
            val id = prefs.getLong("id", 0)
            if (!validRepo(repo) || id <= 0 || !configured()) syncFail("LIFE_GIT_CONFIG")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(prefs.getString("iv", null), Base64.DEFAULT)))
            cipher.updateAAD((repo + ":" + id).toByteArray(Charsets.UTF_8))
            val token = strictUtf8(cipher.doFinal(Base64.decode(prefs.getString("cipher", null), Base64.DEFAULT)))
            LifeGitConfig(repo, id, token)
        } catch (e: LifeSyncException) { throw e }
        catch (_: Exception) { syncFail("LIFE_GIT_KEY") }
    }
    suspend fun save(config: LifeGitConfig) = withContext(Dispatchers.IO) {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key(true))
            cipher.updateAAD((config.repo + ":" + config.id).toByteArray(Charsets.UTF_8))
            val ciphertext = cipher.doFinal(config.token.toByteArray(Charsets.UTF_8))
            if (!prefs.edit().putString("repo", config.repo).putLong("id", config.id)
                    .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                    .putString("cipher", Base64.encodeToString(ciphertext, Base64.NO_WRAP)).commit()) syncFail("LIFE_GIT_KEY")
        } catch (e: LifeSyncException) { throw e }
        catch (_: Exception) { syncFail("LIFE_GIT_KEY") }
    }
    suspend fun clear() = withContext(Dispatchers.IO) {
        if (!prefs.edit().clear().commit()) syncFail("LIFE_GIT_KEY")
        try { keyStore().deleteEntry(alias) } catch (_: Exception) { syncFail("LIFE_GIT_KEY") }
    }
}

/** Fixed GitHub API origin, main branch, exact Task paths. No redirects, no
 * arbitrary URLs, no model-facing network tool. Metadata and repo ID are
 * rechecked before reads and writes. */
internal data class LifeRemoteSnapshot(val repositoryId: Long, val head: String, val tree: String,
    val sample: Boolean, val files: Map<LifeFile, LifeGitFile?>) {
    fun document() = JSONObject().put("repo_id", repositoryId).put("head", head).put("sample", sample)
        .put("docs", JSONObject().put("plan", files[LifeFile.PLAN]?.json ?: JSONObject.NULL)
            .put("requirements", files[LifeFile.REQUIREMENTS]?.json ?: JSONObject.NULL)
            .put("feedback", files[LifeFile.FEEDBACK]?.json ?: JSONObject.NULL)
            .put("ledger", files[LifeFile.ledger(sample)]?.json ?: JSONObject.NULL))
}
internal data class LifePreparedCommit(val repositoryId: Long, val parent: String, val target: String)
internal data class LifePublishProof(val head: String, val remoteChanged: Boolean)
private fun checkedSha(value: String): String {
    if (!Regex("^[a-f0-9]{40}$").matches(value)) syncFail("LIFE_GIT_DOCUMENT")
    return value
}
private fun gitBlobSha(bytes: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-1")
    digest.update(("blob " + bytes.size + "\u0000").toByteArray(Charsets.UTF_8))
    return digest.digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
}
internal class LifeGitClient(private val fixtureRequest: ((LifeGitConfig, String, String, JSONObject?) -> JSONObject)? = null) {
    suspend fun verify(repo: String, token: String): LifeGitConfig = withContext(Dispatchers.IO) {
        if (!validRepo(repo) || !Regex("^[A-Za-z0-9_]{20,512}$").matches(token)) syncFail("LIFE_GIT_CONFIG")
        val candidate = LifeGitConfig(repo, 0, token)
        val id = verifyPrivate(candidate)
        LifeGitConfig(repo, id, token)
    }
    private fun verifyPrivate(config: LifeGitConfig): Long {
        if (!validRepo(config.repo)) syncFail("LIFE_GIT_CONFIG")
        val info = request(config, "", "GET")
        val id = info.optLong("id")
        if (!info.optBoolean("private") || info.optString("visibility") != "private" ||
            !info.optString("full_name").equals(config.repo, ignoreCase = true) || info.optString("default_branch") != "main" ||
            id <= 0L || (config.id != 0L && config.id != id)) syncFail("LIFE_GIT_PRIVATE")
        return id
    }
    suspend fun read(config: LifeGitConfig, file: LifeFile): LifeGitFile = withContext(Dispatchers.IO) {
        verifyPrivate(config); readFile(config, file)
    }
    suspend fun readOptional(config: LifeGitConfig, file: LifeFile): LifeGitFile? = withContext(Dispatchers.IO) {
        verifyPrivate(config)
        try { readFile(config, file) }
        catch (e: LifeSyncException) { if (e.code == "LIFE_GIT_MISSING") null else throw e }
    }
    private fun readFile(config: LifeGitConfig, file: LifeFile, ref: String = "main"): LifeGitFile {
        if (ref != "main") checkedSha(ref)
        val raw = request(config, "/contents/" + file.path + "?ref=" + ref, "GET")
        val sha = raw.optString("sha")
        if (raw.optString("type") != "file" || raw.optString("encoding") != "base64" ||
            !Regex("^[a-f0-9]{40}$").matches(sha) || raw.optLong("size", -1) !in 1..DOC_LIMIT.toLong()) syncFail("LIFE_GIT_DOCUMENT")
        try {
            val bytes = GitBase64.getMimeDecoder().decode(raw.getString("content"))
            if (bytes.size != raw.getInt("size") || bytes.size > DOC_LIMIT || gitBlobSha(bytes) != sha) syncFail("LIFE_GIT_DOCUMENT")
            return LifeGitFile(sha, JSONObject(strictUtf8(bytes)))
        } catch (e: LifeSyncException) { throw e }
        catch (_: Exception) { syncFail("LIFE_GIT_DOCUMENT") }
    }
    suspend fun write(config: LifeGitConfig, upload: LifeUpload) = withContext(Dispatchers.IO) {
        if (upload.file == LifeFile.PLAN || config.id != upload.repoId) syncFail("LIFE_GIT_PATH")
        verifyPrivate(config)
        val ledger = upload.file == LifeFile.LEDGER || upload.file == LifeFile.SAMPLE_LEDGER
        if (!ledger && upload.sha == null) syncFail("LIFE_GIT_CONFLICT")
        if (ledger) {
            val feedback = try { readFile(config, LifeFile.FEEDBACK) }
                catch (e: LifeSyncException) { if (e.code == "LIFE_GIT_MISSING") null else throw e }
            if (feedback?.sha != upload.feedbackSha) syncFail("LIFE_GIT_CONFLICT")
        }
        val bytes = (upload.json.toString() + "\n").toByteArray(Charsets.UTF_8)
        if (bytes.size > DOC_LIMIT) syncFail("LIFE_GIT_DOCUMENT")
        val body = JSONObject().put("message", "Update approved life data").put("branch", "main")
            .put("content", Base64.encodeToString(bytes, Base64.NO_WRAP))
        // Omit SHA only for first creation; GitHub rejects creation over an existing file.
        upload.sha?.let { body.put("sha", it) }
        val result = request(config, "/contents/" + upload.file.path, "PUT", body)
        val sha = result.optJSONObject("content")?.optString("sha")
        if (sha.isNullOrBlank() || readFile(config, upload.file).sha != sha) syncFail("LIFE_GIT_UNCONFIRMED")
    }
    private fun head(config: LifeGitConfig): String {
        val value = request(config, "/git/ref/heads/main", "GET")
        val obj = value.getJSONObject("object")
        if (value.optString("ref") != "refs/heads/main" || obj.optString("type") != "commit") syncFail("LIFE_GIT_DOCUMENT")
        return checkedSha(obj.getString("sha"))
    }
    private data class TreeEntry(val mode: String, val type: String, val sha: String)
    private fun treeEntries(config: LifeGitConfig, tree: String): Map<String, TreeEntry> {
        val response = request(config, "/git/trees/" + checkedSha(tree), "GET")
        if (response.getString("sha") != tree || response.optBoolean("truncated")) syncFail("LIFE_GIT_DOCUMENT")
        val entries = response.getJSONArray("tree")
        val result = linkedMapOf<String, TreeEntry>()
        for (index in 0 until entries.length()) {
            val e = entries.getJSONObject(index)
            val name = e.getString("path")
            if (name.isBlank() || '/' in name || name in result) syncFail("LIFE_GIT_DOCUMENT")
            result[name] = TreeEntry(e.getString("mode"), e.getString("type"), checkedSha(e.getString("sha")))
        }
        return result
    }
    private fun taskEntries(config: LifeGitConfig, root: Map<String, TreeEntry>): Map<String, TreeEntry> {
        val task = root["Task"] ?: return emptyMap()
        if (task.type != "tree" || task.mode != "040000") syncFail("LIFE_GIT_PATH")
        return treeEntries(config, task.sha)
    }
    private fun optionalPinned(config: LifeGitConfig, file: LifeFile, ref: String,
        entries: Map<String, TreeEntry>): LifeGitFile? {
        val entry = entries[file.path.substringAfter('/')] ?: return null
        // Contents can dereference a symlink. Require an actual regular blob at
        // the whitelisted path in the immutable tree before reading it.
        if (entry.type != "blob" || entry.mode != "100644") syncFail("LIFE_GIT_PATH")
        return readFile(config, file, ref).also { if (it.sha != entry.sha) syncFail("LIFE_GIT_DOCUMENT") }
    }
    private fun commitTree(config: LifeGitConfig, ref: String): String {
        val commit = request(config, "/git/commits/" + checkedSha(ref), "GET")
        if (checkedSha(commit.getString("sha")) != ref) syncFail("LIFE_GIT_DOCUMENT")
        return checkedSha(commit.getJSONObject("tree").getString("sha"))
    }
    suspend fun snapshot(config: LifeGitConfig, preferredSample: Boolean?): LifeRemoteSnapshot = withContext(Dispatchers.IO) {
        verifyPrivate(config)
        val ref = head(config)
        val tree = commitTree(config, ref)
        val entries = taskEntries(config, treeEntries(config, tree))
        val plan = optionalPinned(config, LifeFile.PLAN, ref, entries)
        val requirements = optionalPinned(config, LifeFile.REQUIREMENTS, ref, entries)
        val sample = preferredSample ?: plan?.json?.optBoolean("sample", false) ?: requirements?.json?.optBoolean("sample", false) ?: false
        val feedback = optionalPinned(config, LifeFile.FEEDBACK, ref, entries)
        val ledger = LifeFile.ledger(sample)
        LifeRemoteSnapshot(config.id, ref, tree, sample, mapOf(LifeFile.PLAN to plan, LifeFile.REQUIREMENTS to requirements,
            LifeFile.FEEDBACK to feedback, ledger to optionalPinned(config, ledger, ref, entries)))
    }
    suspend fun currentHead(config: LifeGitConfig): String = withContext(Dispatchers.IO) { verifyPrivate(config); head(config) }
    // Creates only unreachable objects; no ref or live file is changed until publish().
    suspend fun prepareCommit(config: LifeGitConfig, snapshot: LifeRemoteSnapshot, writes: JSONObject): LifePreparedCommit = withContext(Dispatchers.IO) {
        verifyPrivate(config)
        if (snapshot.repositoryId != config.id || head(config) != snapshot.head) syncFail("LIFE_GIT_CONFLICT")
        checkedSha(snapshot.head); checkedSha(snapshot.tree)
        if (writes.length() == 0) return@withContext LifePreparedCommit(config.id, snapshot.head, snapshot.head)
        val paths = mapOf("plan" to LifeFile.PLAN, "requirements" to LifeFile.REQUIREMENTS,
            "feedback" to LifeFile.FEEDBACK, "ledger" to LifeFile.ledger(snapshot.sample))
        val treeEntries = JSONArray()
        val blobs = linkedMapOf<LifeFile, String>()
        for (key in writes.keys().asSequence()) {
            val file = paths[key] ?: syncFail("LIFE_GIT_PATH")
            val document = writes.getJSONObject(key)
            if (document.getBoolean("sample") != snapshot.sample) syncFail("LIFE_GIT_CONFLICT")
            val bytes = (document.toString() + "\n").toByteArray(Charsets.UTF_8)
            if (bytes.size > DOC_LIMIT) syncFail("LIFE_GIT_DOCUMENT")
            val expected = gitBlobSha(bytes)
            val blob = request(config, "/git/blobs", "POST", JSONObject().put("encoding", "base64")
                .put("content", GitBase64.getEncoder().encodeToString(bytes)))
            if (checkedSha(blob.getString("sha")) != expected) syncFail("LIFE_GIT_UNCONFIRMED")
            blobs[file] = expected
            treeEntries.put(JSONObject().put("path", file.path).put("mode", "100644").put("type", "blob").put("sha", expected))
        }
        val tree = checkedSha(request(config, "/git/trees", "POST", JSONObject().put("base_tree", snapshot.tree)
            .put("tree", treeEntries)).getString("sha"))
        val commit = request(config, "/git/commits", "POST", JSONObject().put("message", "Synchronize approved life data")
            .put("tree", tree).put("parents", JSONArray().put(snapshot.head)))
        val target = checkedSha(commit.getString("sha"))
        val parents = commit.getJSONArray("parents")
        if (target == snapshot.head || commit.getJSONObject("tree").getString("sha") != tree ||
            parents.length() != 1 || parents.getJSONObject(0).getString("sha") != snapshot.head) syncFail("LIFE_GIT_UNCONFIRMED")
        // Verify that base_tree preserved all unrelated entries, including Memory/.
        val oldRoot = treeEntries(config, snapshot.tree)
        val newRoot = treeEntries(config, tree)
        if (oldRoot.filterKeys { it != "Task" } != newRoot.filterKeys { it != "Task" }) syncFail("LIFE_GIT_UNCONFIRMED")
        val oldTask = taskEntries(config, oldRoot)
        val newTask = taskEntries(config, newRoot)
        val changed = blobs.keys.map { it.path.substringAfter('/') }.toSet()
        if (oldTask.filterKeys { it !in changed } != newTask.filterKeys { it !in changed }) syncFail("LIFE_GIT_UNCONFIRMED")
        // Verify the immutable commit and direct blob content, without relying
        // on Contents resolving a commit that is not yet reachable from main.
        if (commitTree(config, target) != tree) syncFail("LIFE_GIT_UNCONFIRMED")
        for ((file, blob) in blobs) {
            val entry = newTask[file.path.substringAfter('/')]
            if (entry == null || entry.sha != blob || entry.type != "blob" || entry.mode != "100644") syncFail("LIFE_GIT_UNCONFIRMED")
            val raw = request(config, "/git/blobs/" + blob, "GET")
            if (raw.optString("sha") != blob || raw.optString("encoding") != "base64" ||
                raw.optLong("size", -1) !in 1..DOC_LIMIT.toLong()) syncFail("LIFE_GIT_UNCONFIRMED")
            val bytes = GitBase64.getMimeDecoder().decode(raw.getString("content"))
            if (bytes.size != raw.getInt("size") || gitBlobSha(bytes) != blob) syncFail("LIFE_GIT_UNCONFIRMED")
        }
        LifePreparedCommit(config.id, snapshot.head, target)
    }
    suspend fun publish(config: LifeGitConfig, prepared: LifePreparedCommit): LifePublishProof = withContext(Dispatchers.IO) {
        verifyPrivate(config)
        if (prepared.repositoryId != config.id || head(config) != prepared.parent) syncFail("LIFE_GIT_CONFLICT")
        checkedSha(prepared.parent); checkedSha(prepared.target)
        if (prepared.parent != prepared.target) {
            val updated = request(config, "/git/refs/heads/main", "PATCH",
                JSONObject().put("sha", prepared.target).put("force", false))
            if (updated.optString("ref") != "refs/heads/main" || updated.getJSONObject("object").getString("sha") != prepared.target)
                syncFail("LIFE_GIT_UNCONFIRMED")
        }
        reachableProof(config, prepared.target) ?: syncFail("LIFE_GIT_UNCONFIRMED")
    }
    // Immutable target is reachable from the current main, including later
    // unrelated commits. Divergence or unavailable proof never means success.
    suspend fun verifiedReachableHead(config: LifeGitConfig, target: String): LifePublishProof? = withContext(Dispatchers.IO) {
        verifyPrivate(config); reachableProof(config, target)
    }
    private fun reachableProof(config: LifeGitConfig, target: String): LifePublishProof? {
        checkedSha(target)
        val current = head(config)
        if (current == target) return LifePublishProof(current, false)
        val comparison = request(config, "/compare/" + target + "..." + current + "?per_page=1", "GET")
        if (comparison.optString("status") != "ahead" ||
            comparison.optJSONObject("merge_base_commit")?.optString("sha") != target) return null
        val expected = taskEntries(config, treeEntries(config, commitTree(config, target)))
        val actual = taskEntries(config, treeEntries(config, commitTree(config, current)))
        val names = LifeFile.entries.map { it.path.substringAfter('/') }.toSet()
        return LifePublishProof(current, expected.filterKeys { it in names } != actual.filterKeys { it in names })
    }
    private fun request(config: LifeGitConfig, suffix: String, method: String, body: JSONObject? = null): JSONObject {
        fixtureRequest?.let { return it(config, suffix, method, body) }
        val conn = URL("https://api.github.com/repos/" + config.repo + suffix).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.requestMethod = method
            conn.setRequestProperty("User-Agent", "Droy-Life-Sync")
            conn.setRequestProperty("Accept", "application/vnd.github+json")
            conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
            conn.setRequestProperty("Authorization", "Bearer " + config.token)
            if (body != null) {
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
            }
            val status = conn.responseCode
            if (status !in 200..299) syncFail(when (status) {
                401,403 -> "LIFE_GIT_AUTH"; 404 -> "LIFE_GIT_MISSING"; 409,422 -> "LIFE_GIT_CONFLICT"
                429 -> "LIFE_GIT_RATE"; else -> "LIFE_GIT_HTTP"
            })
            val bytes = conn.inputStream.use { NativeLocalTransport.boundedBytes(it, 1024 * 1024) }
            return JSONObject(strictUtf8(bytes))
        } catch (e: LifeSyncException) { throw e }
        catch (_: Exception) { syncFail(if (method == "PUT" || method == "PATCH") "LIFE_GIT_UNCONFIRMED" else "LIFE_GIT_NETWORK") }
        finally { conn.disconnect() }
    }
}
