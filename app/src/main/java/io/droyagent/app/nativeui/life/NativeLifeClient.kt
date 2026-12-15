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
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection

internal class NativeLifeClient {
    private val transport = NativeLocalTransport()
    suspend fun view() = call("")
    suspend fun preview(plan: JSONObject) = call("/preview", plan)
    suspend fun importPlan(plan: JSONObject) = call("/import", plan)
    suspend fun action(value: JSONObject) = call("/action", value)
    suspend fun settings(value: JSONObject) = call("/settings", value)
    suspend fun requirements(value: JSONObject) = call("/requirements", value)
    suspend fun reward(value: JSONObject) = call("/reward", value)
    suspend fun feedback(revision: Long) = call("/feedback", JSONObject().put("revision", revision))
    suspend fun ledgerPreview(mode: String, remote: JSONObject?, feedback: JSONObject?) = call("/ledger-preview", JSONObject()
        .put("mode", mode).put("remote", remote ?: JSONObject.NULL).put("feedback", feedback ?: JSONObject.NULL))
    suspend fun ledgerRestore(document: JSONObject, expected: String) = call("/ledger-restore", JSONObject()
        .put("document", document).put("expected", expected))
    private suspend fun call(path: String, body: JSONObject? = null): JSONObject {
        val envelope = transport.json("/droy/native/life" + path, if (body == null) "GET" else "POST", body)
        if (!envelope.optBoolean("ok")) throw NativeApiException(envelope.optJSONObject("error")?.optString("code") ?: "LIFE_OPERATION_FAILED")
        return envelope.getJSONObject("result")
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
internal class LifeGitClient {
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
        if (!info.optBoolean("private") || id <= 0L || (config.id != 0L && config.id != id)) syncFail("LIFE_GIT_PRIVATE")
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
    private fun readFile(config: LifeGitConfig, file: LifeFile): LifeGitFile {
        val raw = request(config, "/contents/" + file.path + "?ref=main", "GET")
        val sha = raw.optString("sha")
        if (raw.optString("type") != "file" || raw.optString("encoding") != "base64" ||
            !Regex("^[a-f0-9]{40}$").matches(sha) || raw.optLong("size", -1) !in 1..DOC_LIMIT.toLong()) syncFail("LIFE_GIT_DOCUMENT")
        try {
            val bytes = Base64.decode(raw.getString("content"), Base64.DEFAULT)
            if (bytes.size != raw.getInt("size") || bytes.size > DOC_LIMIT) syncFail("LIFE_GIT_DOCUMENT")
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
    private fun request(config: LifeGitConfig, suffix: String, method: String, body: JSONObject? = null): JSONObject {
        val conn = URL("https://api.github.com/repos/" + config.repo + suffix).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.requestMethod = method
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
        catch (_: Exception) { syncFail(if (method == "PUT") "LIFE_GIT_UNCONFIRMED" else "LIFE_GIT_NETWORK") }
        finally { conn.disconnect() }
    }
}
