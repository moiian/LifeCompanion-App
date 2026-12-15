package io.droyagent.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.droyagent.app.nativeui.settings.*
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real AndroidKeyStore/AtomicFile with synthetic credentials, a unique alias,
 * injected remote metadata and no access to the user's existing credentials. */
@RunWith(AndroidJUnit4::class)
class DataRepositoryCredentialsDeviceTest {
    @Test fun migrationFailureRecoverySwitchRevocationAndDisconnect() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val namespace = UUID.randomUUID().toString()
        val oldToken = "github_pat_" + "a".repeat(30)
        val newToken = "github_pat_" + "b".repeat(30)
        var old: LegacyDataCredential? = LegacyDataCredential("example/data", 21L, oldToken)
        var damaged = true
        var revoked = false
        var actualId = 21L
        var cleanupCount = 0
        val hooks = DataRepositoryCredentials.IsolatedTest(namespace, {
            if (damaged) throw DataRepositoryException("DATA_RECONNECT")
            old
        }, {
            cleanupCount++
            old = null
            false
        }, { repository, token, _ ->
            if (revoked) throw DataRepositoryException("DATA_RECONNECT")
            DataRepositoryConfig(repository, actualId, token)
        })
        val target = File(context.noBackupFilesDir, "data-repository-test-" + namespace + ".credentials")
        fun instance() = DataRepositoryCredentials(context, hooks)
        suspend fun denied(action: suspend () -> Unit) {
            try { action(); fail("expected a rejected operation") }
            catch (e: DataRepositoryException) { assertEquals("DATA_RECONNECT", e.code) }
        }
        try {
            assertEquals(DataRepositoryState.RECONNECT, instance().status().state)
            assertNotNull(old)
            assertEquals(0, cleanupCount)
            assertFalse(target.exists())

            damaged = false
            revoked = true
            assertEquals(DataRepositoryState.RECONNECT, instance().status().state)
            assertNotNull(old)
            assertEquals(0, cleanupCount)

            revoked = false
            assertEquals(DataRepositoryState.CONNECTED, instance().status().state)
            assertNull(old)
            assertEquals(21L, instance().status().repositoryId ?: -1L)
            assertEquals(oldToken, instance().withVerified(21L) { it.token })
            assertFalse(target.readText().contains(oldToken))
            assertFalse(target.readText().contains("example/data"))

            revoked = true
            denied { instance().withVerified { fail("revoked token reached sync") } }
            denied { instance().connect("example/other", newToken) }
            revoked = false
            assertEquals(oldToken, instance().withVerified { it.token })

            actualId = 22L
            denied { instance().withVerified { fail("recreated repo reached sync") } }
            assertEquals(22L, instance().connect("example/other", newToken).repositoryId ?: -1L)
            denied { instance().withVerified(21L) { fail("stale preview reached sync") } }
            assertEquals(newToken, instance().withVerified(22L) { it.token })

            // Corrupted shared storage must not silently fall back to an old PAT.
            old = LegacyDataCredential("example/data", 21L, oldToken)
            target.writeText("corrupt synthetic record")
            assertEquals(DataRepositoryState.RECONNECT, instance().status().state)
            assertNotNull(old)
            denied { instance().withVerified { fail("corrupted store reached sync") } }
            assertEquals(22L, instance().connect("example/other", newToken).repositoryId ?: -1L)
            assertNull(old)

            // Explicit disconnect must survive restart and must not revive old authorization.
            instance().disconnect()
            old = LegacyDataCredential("example/data", 21L, oldToken)
            assertEquals(DataRepositoryState.UNCONFIGURED, instance().status().state)
            assertNull(old)
            denied { instance().withVerified { fail("disconnected repo reached sync") } }
        } finally {
            instance().disconnect()
            target.delete()
        }
    }
}
