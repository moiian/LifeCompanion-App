package io.droyagent.app.nativeui.life

import org.json.JSONArray
import org.json.JSONObject

/** Only read-side projections cross into screen state. Backup transfer bytes are never a preview. */
internal object LifeSyncDisplay {
    private val counts = listOf("revision", "events", "rewards", "check_ins", "redemptions", "refunds", "balance",
        "xp", "wishes", "achievement_weeks", "achievement_months", "achievement_badges", "achievement_gifts")
    private val restoreCounts = counts - setOf("revision", "events", "rewards")

    fun countsOnly(source: JSONObject): JSONObject = JSONObject().apply {
        for (key in counts) when (val value = source.opt(key)) {
            is Number -> put(key, value.toLong())
            is JSONArray -> if (key in listOf("events", "rewards", "refunds", "redemptions")) put(key, value.length())
        }
    }

    /** Reconstruct the presentation document from the public sync-preview endpoint only.
     * Plan/requirements are intentionally reviewable, but ledger/feedback are counts, never payloads. */
    fun preview(source: JSONObject): JSONObject = JSONObject().apply {
        for (key in listOf("ready", "requires_restore", "sample", "scope", "write_count")) {
            val v = source.opt(key)
            if (v is Number || v is Boolean || v is String) put(key, v)
        }
        source.optJSONObject("items")?.let { items ->
            put("items", JSONObject().apply {
                for (key in listOf("plan", "requirements", "ledger", "feedback")) items.optJSONObject(key)?.let { i ->
                    put(key, JSONObject().apply {
                        (i.opt("action") as? String)?.let { put("action", it) }
                        (i.opt("reason") as? String)?.let { put("reason", it) }
                    })
                }
            })
        }
        for (key in listOf("restore_summary", "local_ledger", "remote_ledger")) source.optJSONObject(key)?.let {
            put(key, countsOnly(it))
        }
        for (side in listOf("local", "remote", "proposed")) for (kind in listOf("plan", "requirements")) {
            val key = "${side}_$kind"
            source.optJSONObject(key)?.let { put(key, it) }
        }
        source.optJSONObject("upload_documents")?.let { docs ->
            put("upload_documents", JSONObject().apply {
                for (kind in listOf("plan", "requirements", "ledger", "feedback")) docs.optJSONObject(kind)?.let {
                    put(kind, if (kind == "ledger" || kind == "feedback") countsOnly(it) else it)
                }
            })
        }
        if (offersKeepSeparate(source)) put("ledger_choices", JSONArray().put("keep_separate"))
    }

    private fun ledger(doc: JSONObject) = doc.optJSONObject("items")?.optJSONObject("ledger")
    fun action(doc: JSONObject): String? = ledger(doc)?.opt("action") as? String
    fun offersKeepSeparate(doc: JSONObject): Boolean {
        val choices = doc.optJSONArray("ledger_choices") ?: return false
        return ledger(doc)?.optString("reason") in setOf("ledger_diverged", "achievements_diverged") &&
            (0 until choices.length()).any { choices.opt(it) == "keep_separate" }
    }
    fun canConfirm(doc: JSONObject, bound: Map<String, String>, selected: Map<String, String>, busy: Boolean): Boolean {
        if (busy || doc.opt("ready") != true || selected != bound) return false
        return when (action(doc)) {
            "restore_required", "blocked", "conflict" -> false
            "restore" -> doc.optJSONObject("restore_summary")?.let { summary ->
                restoreCounts.all { summary.opt(it) is Number }
            } == true
            "keep_separate" -> bound["ledger"] == "keep_separate" && offersKeepSeparate(doc)
            "upload","download","download_publish","unchanged","not_selected" -> true
            else -> false
        }
    }
    fun restored(result: JSONObject?) = result?.optString("status") == "success" && result.opt("restored") == true
    fun successful(result: JSONObject?) = result?.optString("status") == "success"
}
