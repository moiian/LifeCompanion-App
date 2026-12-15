package io.droyagent.app.nativeui.settings

/** Pure identity and migration policy; secrets are never included in toString. */
internal class DataRepositoryConfig(val repository: String, val id: Long, val token: String) {
    override fun toString() = "DataRepositoryConfig(redacted)"
}

internal class LegacyDataCredential(val repository: String, val id: Long?, val token: String) {
    override fun toString() = "LegacyDataCredential(redacted)"
}

internal enum class DataRepositoryState { UNCONFIGURED, CONNECTED, RECONNECT }
internal data class DataRepositoryStatus(
    val state: DataRepositoryState,
    val repository: String = "",
    val cleanupWarning: Boolean = false,
    val repositoryId: Long? = null,
)
internal class DataRepositoryException(val code: String) : Exception(code)

internal object DataRepositoryPolicy {
    private val owner = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?")
    private val repo = Regex("[A-Za-z0-9_.-]{1,100}")
    fun validRepository(value: String): Boolean {
        val parts = value.split('/')
        return parts.size == 2 && owner.matches(parts[0]) && repo.matches(parts[1]) &&
            parts[1] != "." && parts[1] != ".."
    }
    // Fine-grained PATs only. No OAuth/classic token, arbitrary URL or path.
    fun validToken(value: String): Boolean = Regex("github_pat_[A-Za-z0-9_]{20,255}").matches(value)

    fun migration(memory: LegacyDataCredential?, life: LegacyDataCredential?, damaged: Boolean): LegacyDataCredential? {
        if (damaged) throw DataRepositoryException("DATA_RECONNECT")
        if (memory == null) return life
        if (life == null) return memory
        if (!memory.repository.equals(life.repository, ignoreCase = true) ||
            memory.token != life.token ||
            (memory.id != null && life.id != null && memory.id != life.id))
            throw DataRepositoryException("DATA_RECONNECT")
        return LegacyDataCredential(life.repository, life.id ?: memory.id, life.token)
    }

    fun verifiedIdentity(requested: String, canonical: String, id: Long, expectedId: Long?, privateRepo: Boolean): Boolean =
        validRepository(requested) && validRepository(canonical) &&
            requested.equals(canonical, ignoreCase = true) && id > 0 &&
            (expectedId == null || id == expectedId) && privateRepo
}
