package io.droyagent.app

import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.droyagent.app.nativeui.settings.ContextTraceDiagnostics
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ContextTraceDiagnosticsDeviceTest {
    @Test fun markerLifecycleExportSnapshotAndInvalidDestination() = runBlocking {
        val base = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(base.cacheDir, "trace-test-" + UUID.randomUUID())
        assertTrue(directory.mkdirs())
        val isolated = object : ContextWrapper(base) {
            override fun getApplicationContext(): Context = this
            override fun getFilesDir(): File = directory
        }
        val diagnostics = ContextTraceDiagnostics(isolated)
        val log = File(directory, "dsh-home/logs/context-trace.jsonl")
        try {
            assertFalse(diagnostics.enabled())
            assertTrue(diagnostics.setEnabled(true))
            assertTrue(ContextTraceDiagnostics(isolated).enabled())
            log.writeText("{\"event\":\"delivery\",\"committed\":1,\"text\":\"synthetic private\"}\n")
            assertFalse(diagnostics.setEnabled(false))
            assertFalse(ContextTraceDiagnostics(isolated).enabled())
            assertTrue(log.isFile)
            val snapshot = diagnostics.snapshot()
            assertFalse(snapshot.toString(Charsets.UTF_8).contains("synthetic private"))
            assertTrue(snapshot.toString(Charsets.UTF_8).contains("delivery"))
            try {
                diagnostics.export(Uri.parse("file:///invalid"), snapshot)
                fail("non-SAF destination accepted")
            } catch (_: IllegalArgumentException) { }
            try {
                diagnostics.export(Uri.parse("content://invalid.synthetic.trace.provider/document/missing"), snapshot)
                fail("missing provider accepted")
            } catch (_: Exception) { }
            assertFalse(diagnostics.enabled())
        } finally { directory.deleteRecursively() }
    }
}
