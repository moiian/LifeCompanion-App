package io.droyagent.app.nativeui.settings

import org.junit.Assert.*
import org.junit.Test

class DataRepositoryPolicyTest {
    private val token = "github_pat_" + "a".repeat(30)
    private val otherToken = "github_pat_" + "b".repeat(30)
    private val memory = LegacyDataCredential("example/PrivateData", null, token)
    private val life = LegacyDataCredential("example/privatedata", 12L, token)

    @Test fun singleLegacyCredentialIsSelectedWithoutChangingIt() {
        assertSame(memory, DataRepositoryPolicy.migration(memory, null, false))
        assertSame(life, DataRepositoryPolicy.migration(null, life, false))
        assertNull(DataRepositoryPolicy.migration(null, null, false))
    }

    @Test fun consistentLegacyCredentialsRetainTheKnownRepositoryId() {
        val merged = DataRepositoryPolicy.migration(memory, life, false)!!
        assertEquals(12L, merged.id ?: -1L)
        assertEquals(token, merged.token)
        assertEquals(life.repository, merged.repository)
    }

    @Test fun conflictsAndDamagedCredentialsRequireExplicitReconnection() {
        val candidates = listOf(
            LegacyDataCredential("example/other", 12L, token),
            LegacyDataCredential("example/PrivateData", 12L, otherToken),
        )
        for (candidate in candidates) {
            assertThrows(DataRepositoryException::class.java) {
                DataRepositoryPolicy.migration(memory, candidate, false)
            }
        }
        assertThrows(DataRepositoryException::class.java) {
            DataRepositoryPolicy.migration(LegacyDataCredential(memory.repository, 13L, token), life, false)
        }
        assertThrows(DataRepositoryException::class.java) {
            DataRepositoryPolicy.migration(memory, null, true)
        }
    }

    @Test fun identityAndTokenChecksRejectPathsPublicReposAndRecreatedRepos() {
        assertTrue(DataRepositoryPolicy.validRepository("example-user/Private.Data_1"))
        for (bad in listOf("https://example/PrivateData", "../repo", "owner/..", "owner/.", "owner/a/b",
            "owner/a?x=1", "owner/a%2Fb", "owner/a#x", "owner/a\\b", "owner/a b", "-owner/repo")) {
            assertFalse(bad, DataRepositoryPolicy.validRepository(bad))
        }
        assertTrue(DataRepositoryPolicy.validToken(token))
        assertFalse(DataRepositoryPolicy.validToken("ghp_" + "a".repeat(40)))
        assertFalse(DataRepositoryPolicy.validToken("github_pat_" + "a".repeat(256)))
        assertTrue(DataRepositoryPolicy.verifiedIdentity(memory.repository, life.repository, 12L, 12L, true))
        assertFalse(DataRepositoryPolicy.verifiedIdentity(memory.repository, life.repository, 13L, 12L, true))
        assertFalse(DataRepositoryPolicy.verifiedIdentity(memory.repository, life.repository, 12L, 12L, false))
        assertFalse(DataRepositoryPolicy.verifiedIdentity(memory.repository, "other/PrivateData", 12L, 12L, true))
        assertFalse(DataRepositoryPolicy.verifiedIdentity(memory.repository, life.repository, 0L, null, true))
        assertFalse(DataRepositoryConfig(memory.repository, 12L, token).toString().contains(token))
        assertFalse(memory.toString().contains(token))
    }
}
