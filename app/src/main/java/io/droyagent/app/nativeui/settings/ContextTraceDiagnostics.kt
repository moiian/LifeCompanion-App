package io.droyagent.app.nativeui.settings

import android.content.Context
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** A second allowlist at export, independent of the runtime writer. Unknown
 * fields/values are dropped, never copied as arbitrary JSON or text. */
internal object ContextTraceSanitizer {
    const val MAX_BYTES = 1024 * 1024
    private val events = setOf("startup", "receive", "enqueue", "flush", "dispatch", "delivery",
        "learning-start", "learning-queued", "learning-end", "learning-yield", "request-start", "request-end", "admission", "final-admission",
        "pressure-compaction", "request-retry", "compaction/start", "compaction/end", "restore",
        "turn-end", "image-offload", "pressure-decision", "retry-input-dedup",
        "memory-sync", "life-check-in", "reminder", "epoch-rotate", "affect-update", "lease-wait")
    private val enums = mapOf(
        "pricing" to setOf("basalt", "native", "fallback"),
        "stage" to setOf("activePending", "profile", "workspace", "resolve", "agent", "resume", "mount", "create", "bind", "updateState", "dispatch",
            "restore-import", "restore-committed", "restore-failed", "restore-receipt"),
        "kind" to setOf("planner", "replyer", "conversation-summary", "compaction", "memory-learning", "memory-recall", "expression-selection", "sticker-selection", "proactive", "scheduled-persona", "affect-appraisal", "affect-growth", "life-feedback", "title", "unknown"),
        "finish" to setOf("stop", "tool-calls", "max-tokens", "error", "aborted", "completed", "blocked", "cancelled", "yielded", "stale", "failed", "noop", "waiting", "partial", "unknown"),
        "reasoningEffort" to setOf("off", "minimal", "low", "medium", "high", "xhigh", "max", "default"),
        "visualCapability" to setOf("image", "text", "disabled", "explicit", "unknown"),
        "decision" to setOf("no-step", "retry-limit", "auto-disabled", "no-compactor", "recover", "shared-failed", "no-progress", "mandatory-too-large"),
        "action" to setOf("reply", "quiet", "work", "wait", "none"),
        "lifeStage" to setOf("eligible", "undo", "suppressed", "queued", "claimed", "failed", "dispatched", "delivered", "settled"),
        "lifeReason" to setOf("none", "invalid_or_expired", "stopped", "not_authorized", "quiet_hours", "busy", "pending_native_work",
            "eligible", "wake_error", "wake", "wake_not_dispatched", "receipt", "quiet", "no_reply", "failed", "completed"),
        "reminderStage" to setOf("parse", "created", "armed", "confirmed", "fired", "due_committed", "chat_reconciled", "reconciled", "notified", "cancelled", "blocked", "expired", "reconcile"),
        "alarmMode" to setOf("exact", "inexact", "process", "none"),
        "noticeOutcome" to setOf("delivered", "published", "suppressed", "quiet_suppressed", "disabled", "failed", "unknown", "none"),
        "learningScope" to setOf("facts", "language", "summary", "affect_growth"),
        "learningStage" to setOf("facts", "learn_style", "learn_jargon", "expression_evaluation", "expression_review", "jargon_inference", "memory_query", "summary", "affect_growth"),
        "error" to setOf("LEGACY_STEP", "SessionPersistenceCorruptionError", "SessionPersistenceNotFoundError",
            "SessionFormatUnsupportedError", "COMPANION_MODEL_REQUIRED", "COMPANION_CANCELLED",
            "COMPANION_SESSION_CONFLICT", "INVALID_CREDENTIAL", "AbortError", "CONTEXT_WINDOW_EXCEEDED",
            "DROY_CONTEXT_PRESSURE", "DROY_IMAGE_PRESSURE", "COMPANION_CONTEXT_WINDOW_EXCEEDED",
            "COMPANION_MANDATORY_TOO_LARGE", "BACKEND_CAPACITY_UNCERTAIN", "COGNITION_ATTEMPT_BUDGET_EXCEEDED",
            "COMPANION_MODEL_FAILED", "COMPANION_REPLY_REQUIRED", "MAX_TOKENS", "ABORTED", "TIMEOUT", "EMPTY_RESPONSE",
            "COMPANION_MODEL_MAX_TOKENS", "COMPANION_CONTEXT_COMPACTION_STALLED",
            "COMPANION_CONTEXT_SOURCE_TOO_LARGE", "COMPANION_LEARNING_STALE", "COMPANION_INVALID_LEARNING",
            "COMPANION_SUMMARY_RETRY_LATER", "COMPANION_LEARNING_SOURCE_REQUIRED", "COMPANION_LEARNING_STATE_LIMIT",
            "COMPANION_LEARNING_INPUT_BUDGET", "COMPANION_LEARNING_SOURCE_TOO_LARGE",
            "COMPACTION_NOT_SMALLER", "COMPACTION_EMPTY_SUMMARY", "COMPACTION_SURFACE_CHANGED",
            "COMPACTION_UNBALANCED", "COMPACTION_NO_TURN", "UNSUPPORTED_CONTENT",
            "SYNC_RESTORE_ARCHIVE_DIVERGED", "SYNC_RESTORE_MEMORY_DIVERGED", "SYNC_RESTORE_PERSONA_DIVERGED",
            "SYNC_RESTORE_PURGE_FENCE", "SYNC_RESTORE_NATIVE_PENDING", "SYNC_RESTORE_NATIVE_ARCHIVE_ONLY",
            "SYNC_RESTORE_LEGACY_UNVERIFIED", "SYNC_RESTORE_CONFIRM_REQUIRED", "SYNC_RESTORE_REFRESH",
            "SYNC_RESTORE_PENDING_OTHER", "SYNC_RESTORE_RECOVERY_CONFLICT", "COMPANION_MEMORY_CLOUD_RESTORE_PENDING",
            "SYNC_RECEIPT_UNCONFIRMED", "SYNC_COMPANION_BUSY", "SYNC_AUTH_OR_PERMISSION",
            "SYNC_DIVERGED", "SYNC_LOCAL_CONFLICT", "SYNC_REPOSITORY_CHANGED", "SYNC_OPERATION_FAILED", "unknown"),
    )
    private val numbers = setOf("time", "relativeMs", "request", "committed", "draftParts", "targetWidth",
        "targetHeight", "turn", "step", "window", "outputCap", "declaredCap", "sdkEffectiveCap", "estimatedInput", "piEstimate", "projectedToolTokens", "nativeEstimate",
        "threshold", "images", "visualTokens", "toolResults", "toolCalls", "snapshots", "snapshotTokens",
        "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "before",
        "after", "pending", "delivered", "elapsedMs", "leaseWaitMs", "ttftMs", "offloadedImages", "pressureAttempts", "retiredInputs",
        "reasoningChars", "textChars", "requestedImages", "verifiedImages", "uncovered", "steered", "quieted",
        "lifeCount", "latenessMs", "netGain", "learningBudget", "tailRows", "tailPages", "stateBytes", "bridgeTokens", "recallTokens", "affectTokens", "omittedCount")
    private val booleans = setOf("recovery", "hasUsage", "existing", "ready", "chatQuiet", "globalQuiet",
        "compactorAvailable", "autoEnabled", "stepAvailable", "hard", "nativeProgress", "sharedProgress",
        "exactAllowed", "appForeground", "deviceInteractive", "deviceIdle", "powerSave", "nativeRegionSame", "hasMore",
        "deterministicArchive", "epochRotated", "backendIdleConfirmed", "tailReadOnly")
    private val uuid = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}")

    fun sanitize(bytes: ByteArray): ByteArray {
        require(bytes.size <= MAX_BYTES)
        val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
        // Runtime appends complete newline-terminated entries. A concurrent
        // incomplete final append is deliberately omitted from the snapshot.
        val result = ByteArrayOutputStream()
        text.substringBeforeLast('\n', "").lineSequence().forEach { line ->
            if (line.isBlank()) return@forEach
            val raw = try { JSONObject(line) } catch (_: Exception) { return@forEach }
            val event = raw.opt("event") as? String ?: return@forEach
            if (event !in events) return@forEach
            val safe = JSONObject().put("event", event)
            for ((key, values) in enums) {
                val value = raw.opt(key) as? String ?: continue
                if (value in values) safe.put(key, value)
                else if (key == "error") safe.put(key, "unknown")
            }
            for (key in numbers) {
                val value = raw.opt(key) as? Number ?: continue
                if (value.toDouble().isFinite() && value.toDouble() >= 0 && value.toDouble() <= 9_007_199_254_740_991.0)
                    safe.put(key, value)
            }
            for (key in booleans) (raw.opt(key) as? Boolean)?.let { safe.put(key, it) }
            for (key in listOf("session", "route")) {
                val value = raw.opt(key) as? String ?: continue
                if (uuid.matches(value)) safe.put(key, value)
            }
            val row = (safe.toString() + "\n").toByteArray(Charsets.UTF_8)
            require(result.size() + row.size <= MAX_BYTES)
            result.write(row)
        }
        require(result.size() > 0)
        return result.toByteArray()
    }
}

/** The runtime checks the same marker on every emit. No runtime restart,
 * additional storage permission, network call or model request is needed. */
internal class ContextTraceDiagnostics(context: Context) {
    private val app = context.applicationContext
    private fun checked(name: String): File {
        val base = app.filesDir.canonicalFile
        val expected = File(base, "dsh-home/logs/" + name)
        require(expected.canonicalFile == expected.absoluteFile)
        return expected
    }

    suspend fun enabled(): Boolean = withContext(Dispatchers.IO) {
        val marker = checked("context-trace.enabled")
        require(!marker.exists() || marker.isFile)
        marker.isFile
    }

    suspend fun setEnabled(enable: Boolean): Boolean = withContext(Dispatchers.IO) {
        val marker = checked("context-trace.enabled")
        if (enable) {
            require(marker.parentFile?.let { it.isDirectory || it.mkdirs() } == true)
            if (!marker.exists()) require(marker.createNewFile())
            require(marker.isFile)
        } else if (marker.exists()) {
            require(marker.isFile && marker.delete())
        }
        marker.isFile
    }

    suspend fun snapshot(): ByteArray = withContext(Dispatchers.IO) {
        val log = checked("context-trace.jsonl")
        require(log.isFile && log.length() <= ContextTraceSanitizer.MAX_BYTES)
        val bytes = log.inputStream().use { input ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                require(out.size() + count <= ContextTraceSanitizer.MAX_BYTES)
                out.write(buffer, 0, count)
            }
            out.toByteArray()
        }
        ContextTraceSanitizer.sanitize(bytes)
    }

    suspend fun export(uri: Uri, sanitized: ByteArray) = withContext(Dispatchers.IO) {
        require(uri.scheme == "content" && sanitized.size in 1..ContextTraceSanitizer.MAX_BYTES)
        // Only the user-selected SAF destination; never upload automatically.
        val safe = ContextTraceSanitizer.sanitize(sanitized)
        requireNotNull(app.contentResolver.openOutputStream(uri, "wt")).use { it.write(safe) }
    }
}
