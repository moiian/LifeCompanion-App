package io.droyagent.app.nativeui.settings

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import io.droyagent.app.nativeui.life.LifeGitCredentials
import io.droyagent.app.nativeui.memory.MemorySyncCredentials
import java.io.File
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * One device-local Data repository authorization. Only Settings may connect or
 * disconnect; consumers must use withVerified, never legacy fallback. The
 * lock also serializes in-flight operations with changes of authorization.
 */
internal class DataRepositoryCredentials(
    context: Context,
    private val isolatedTest: IsolatedTest? = null,
) {
    /** Android instrumentation can exercise the real encrypted storage using
     * an isolated filename and Keystore alias, without touching user data or
     * contacting a remote repository. No runtime/UI path supplies these. */
    internal class IsolatedTest(
        val namespace: String,
        val legacyReader: suspend () -> LegacyDataCredential?,
        val legacyCleaner: suspend () -> Boolean,
        val remoteVerifier: (String, String, Long?) -> DataRepositoryConfig,
    ) {
        init { require(java.util.UUID.fromString(namespace).toString() == namespace) }
    }
    private val app = context.applicationContext
    private val storageName = isolatedTest?.let { "data-repository-test-" + it.namespace } ?: "data-repository"
    private val target = File(app.noBackupFilesDir, storageName + ".credentials")
    private val file = AtomicFile(target)
    private val alias = "droy-" + storageName + "-v1"
    private val aad = alias.toByteArray(Charsets.UTF_8)
    private val memory by lazy { MemorySyncCredentials(app) }
    private val life by lazy { LifeGitCredentials(app) }

    companion object {
        private val gate = Mutex()
    }

    private fun fail(code: String): Nothing = throw DataRepositoryException(code)
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun key(create: Boolean): SecretKey {
        (store().getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) fail("DATA_RECONNECT")
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        }.generateKey()
    }

    private fun present(path: File): Boolean =
        path.exists() || File(path.path + ".bak").exists() || File(path.path + ".new").exists()

    private fun read(): DataRepositoryConfig? {
        if (!present(target)) return null
        val bytes = file.openRead().use { bounded(it, 16 * 1024) }
        val envelope = JSONObject(String(bytes, Charsets.UTF_8))
        if (envelope.getInt("version") != 1) fail("DATA_RECONNECT")
        if (envelope.getBoolean("disconnected")) return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(envelope.getString("iv"), Base64.NO_WRAP)))
        cipher.updateAAD(aad)
        val plain = cipher.doFinal(Base64.decode(envelope.getString("ciphertext"), Base64.NO_WRAP))
        try {
            val value = JSONObject(String(plain, Charsets.UTF_8))
            val config = DataRepositoryConfig(value.getString("repository"), value.getLong("id"), value.getString("token"))
            if (!DataRepositoryPolicy.validRepository(config.repository) || config.id <= 0 ||
                !DataRepositoryPolicy.validToken(config.token)) fail("DATA_RECONNECT")
            return config
        } finally { plain.fill(0) }
    }

    private fun write(config: DataRepositoryConfig?) {
        val envelope = JSONObject().put("version", 1).put("disconnected", config == null)
        if (config != null) {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key(true))
            cipher.updateAAD(aad)
            val plain = JSONObject().put("repository", config.repository).put("id", config.id)
                .put("token", config.token).toString().toByteArray(Charsets.UTF_8)
            val encrypted = try { cipher.doFinal(plain) } finally { plain.fill(0) }
            envelope.put("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                .put("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
        }
        val out = file.startWrite()
        try {
            out.write(envelope.toString().toByteArray(Charsets.UTF_8))
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
        // AtomicFile may internally log a failed rename rather than throw.
        val saved = read()
        if (config == null && (saved != null || !target.exists())) fail("DATA_STORE")
        if (config != null && (saved == null || saved.id != config.id || saved.repository != config.repository ||
                saved.token != config.token)) fail("DATA_STORE")
    }

    private fun memoryPresent() = present(File(app.noBackupFilesDir, "memory-sync.credentials"))
    private fun lifePresent() = app.getSharedPreferences("native_life_git", Context.MODE_PRIVATE).all.isNotEmpty()

    private suspend fun legacy(): LegacyDataCredential? {
        isolatedTest?.let { return it.legacyReader() }
        var damaged = false
        val m = if (memoryPresent()) try {
            val pair = memory.load()
            if (pair == null) { damaged = true; null }
            else LegacyDataCredential(pair.first, null, pair.second)
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { damaged = true; null } else null
        val l = if (lifePresent()) try {
            val value = life.load()
            LegacyDataCredential(value.repo, value.id, value.token)
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { damaged = true; null } else null
        return DataRepositoryPolicy.migration(m, l, damaged)
    }

    /** Only after an explicitly connected or successfully migrated shared
     * record (or explicit disconnect) is durable. No application data removed. */
    private suspend fun cleanupLegacy(): Boolean {
        isolatedTest?.let { return it.legacyCleaner() }
        var failed = false
        if (memoryPresent()) try { memory.clear() }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
        if (lifePresent()) try { life.clear() }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
        return failed || memoryPresent() || lifePresent()
    }

    suspend fun status(): DataRepositoryStatus = withContext(Dispatchers.IO) {
        gate.withLock {
            try {
                if (present(target)) {
                    val config = read()
                    val warning = cleanupLegacy()
                    DataRepositoryStatus(if (config == null) DataRepositoryState.UNCONFIGURED else DataRepositoryState.CONNECTED,
                        config?.repository.orEmpty(), warning, config?.id)
                } else {
                    val old = legacy()
                    if (old == null) DataRepositoryStatus(DataRepositoryState.UNCONFIGURED)
                    else {
                        val config = verify(old.repository, old.token, old.id)
                        write(config)
                        DataRepositoryStatus(DataRepositoryState.CONNECTED, config.repository, cleanupLegacy(), config.id)
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { DataRepositoryStatus(DataRepositoryState.RECONNECT) }
        }
    }

    suspend fun connect(repository: String, token: String): DataRepositoryStatus = withContext(Dispatchers.IO) {
        gate.withLock {
            val config = verify(repository.trim(), token.trim(), null)
            try {
                write(config)
                DataRepositoryStatus(DataRepositoryState.CONNECTED, config.repository, cleanupLegacy(), config.id)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { fail("DATA_STORE") }
        }
    }

    suspend fun disconnect(): DataRepositoryStatus = withContext(Dispatchers.IO) {
        gate.withLock {
            // A durable disconnected record prevents resurrection of legacy PATs.
            try {
                write(null)
                var warning = cleanupLegacy()
                try { store().deleteEntry(alias) } catch (_: Exception) { warning = true }
                DataRepositoryStatus(DataRepositoryState.UNCONFIGURED, cleanupWarning = warning)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { fail("DATA_STORE") }
        }
    }

    /** Bind staged uploads to the repository ID recorded during preview.
     * Perform each operation inside this callback, not with a cached token. */
    suspend fun <T> withVerified(expectedId: Long? = null, operation: suspend (DataRepositoryConfig) -> T): T =
        withContext(Dispatchers.IO) {
            gate.withLock {
                val saved = try { read() } catch (_: Exception) { fail("DATA_RECONNECT") }
                    ?: fail("DATA_RECONNECT")
                if (expectedId != null && saved.id != expectedId) fail("DATA_RECONNECT")
                val verified = verify(saved.repository, saved.token, saved.id)
                operation(verified)
            }
        }

    private fun verify(repository: String, token: String, expectedId: Long?): DataRepositoryConfig {
        if (!DataRepositoryPolicy.validRepository(repository) || !DataRepositoryPolicy.validToken(token)) fail("DATA_RECONNECT")
        isolatedTest?.let {
            val result = it.remoteVerifier(repository, token, expectedId)
            if (!DataRepositoryPolicy.verifiedIdentity(repository, result.repository, result.id, expectedId, true) ||
                result.token != token) fail("DATA_RECONNECT")
            return result
        }
        val info = get(repository, token, "")
        val canonical = info.optString("full_name")
        val id = info.optLong("id", 0)
        if (!DataRepositoryPolicy.verifiedIdentity(repository, canonical, id, expectedId,
                info.optBoolean("private") && info.optString("visibility") == "private") ||
                info.optString("default_branch") != "main") fail("DATA_RECONNECT")
        // GET ref requires Contents read, confirms exact main rather than default branch.
        val ref = get(canonical, token, "/git/ref/heads/main")
        val obj = ref.optJSONObject("object")
        if (ref.optString("ref") != "refs/heads/main" || obj == null || obj.optString("type") != "commit" ||
            !Regex("[a-f0-9]{40}").matches(obj.optString("sha")))
            fail("DATA_RECONNECT")
        return DataRepositoryConfig(canonical, id, token)
    }

    private fun get(repository: String, token: String, suffix: String): JSONObject {
        val conn = URL("https://api.github.com/repos/" + repository + suffix).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.requestMethod = "GET"
            conn.setRequestProperty("User-Agent", "Droy-Data-Repository")
            conn.setRequestProperty("Accept", "application/vnd.github+json")
            conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
            conn.setRequestProperty("Authorization", "Bearer " + token)
            if (conn.responseCode != 200) fail("DATA_RECONNECT")
            return JSONObject(String(conn.inputStream.use { bounded(it, 1024 * 1024) }, Charsets.UTF_8))
        } catch (e: DataRepositoryException) { throw e }
        catch (_: Exception) { fail("DATA_RECONNECT") }
        finally { conn.disconnect() }
    }

    private fun bounded(input: java.io.InputStream, limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            if (out.size() + n > limit) fail("DATA_RECONNECT")
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }
}
