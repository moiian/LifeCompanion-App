package io.droyagent.app.nativeui.companion.data

import io.droyagent.app.nativeui.data.NativeApiException
import org.json.JSONArray
import org.json.JSONObject

/**
 * Strictly read-only D5 Persona Observation data contract (schema version 1).
 *
 * UI screens / Composables are reserved exclusively for U2. This data layer
 * parses GET /droy/companions/{id}/affect and /affect/changes with strict
 * version/fence handling and zero side effects.
 */
internal data class NativePersonaLastCompleted(
    val kind: String,
    val at: String,
)

internal data class NativePersonaModelActivity(
    val kind: String,       // idle | planner | replyer | scheduled_persona | maintenance | work | unknown
    val state: String,      // idle | running | queued | draining | unknown
    val observedAt: String,
    val since: String?,
    val lastCompleted: NativePersonaLastCompleted?,
    val queuedCount: Int,
)

internal data class NativePersonaMood(
    val key: String,        // calm_positive | warm_lively | neutral | reflective_mixed | low_quiet | tense_uneasy
    val label: String,
    val valence: Double,
    val arousal: Double,
)

internal data class NativePersonaEmotion(
    val key: String,        // joy | warmth | sadness | selfBlame | irritation | anxiety | shyness
    val strength: Double,
)

internal data class NativePersonaRelationAxis(
    val key: String,        // affection | intimacy | trust
    val value: Double?,
    val min: Double,
    val max: Double,
    val semanticKey: String,
)

internal data class NativePersonaGrowthItem(
    val changeId: String,
    val key: String,
    val value: Double,
    val min: Double,
    val max: Double,
    val shortLabel: String,
    val updatedAt: String?,
)

internal data class NativePersonaChangeItem(
    val id: String,
    val kind: String,       // emotion | mood | relation | growth | activity
    val at: String?,
    val publicLabel: String,
    val reasonCode: String,
)

internal data class NativePersonaSimulatedState(
    val mood: NativePersonaMood,
    val emotions: List<NativePersonaEmotion>,
    val relation: List<NativePersonaRelationAxis>,
    val growth: List<NativePersonaGrowthItem>,
    val recentChanges: List<NativePersonaChangeItem>,
    val changesHasMore: Boolean,
)

internal data class NativePersonaPublicIntention(
    val summary: String,
    val createdAt: String,
    val expiresAt: String,
    val status: String,     // recent | expired
    val kind: String,       // role-intention
)

internal data class NativePersonaVirtualActivity(
    val label: String,
    val asOf: String,
    val kind: String,       // simulated
)

internal data class NativePersonaObservation(
    val version: Int,
    val personaId: String,
    val incarnation: String,
    val enabled: Boolean,
    val affectMode: String, // appraisal | direct | off
    val revision: Int,
    val growthRevision: Int,
    val valid: String,      // valid | not_recorded | disabled | dirty | restoring | unavailable
    val reasonCode: String,
    val freshness: String,  // live | cached | stale
    val computedAt: String,
    val lastEventAt: String?,
    val clockUncertain: Boolean,
    val modelAvailable: Boolean?,
    val modelActivity: NativePersonaModelActivity,
    val simulated: NativePersonaSimulatedState?,
    val lastPublicIntention: NativePersonaPublicIntention?,
    val virtualActivity: NativePersonaVirtualActivity?,
)

internal data class NativePersonaChangesPage(
    val version: Int,
    val personaId: String,
    val incarnation: String,
    val revision: Int,
    val valid: String,
    val reasonCode: String,
    val kind: String,
    val items: List<NativePersonaChangeItem>,
    val nextCursor: String?,
    val hasMore: Boolean,
    val cursorInvalid: Boolean,
)

internal object NativeCompanionObservationJson {
    private const val SUPPORTED_VERSION = 1

    fun observation(json: JSONObject): NativePersonaObservation {
        val version = json.optInt("version", -1)
        if (version != SUPPORTED_VERSION) throw NativeApiException("COMPANION_OBSERVATION_VERSION_UNSUPPORTED")
        val activityObj = json.getJSONObject("modelActivity")
        val lastCompletedObj = activityObj.optJSONObject("lastCompleted")
        val modelActivity = NativePersonaModelActivity(
            kind = activityObj.optString("kind", "unknown"),
            state = activityObj.optString("state", "unknown"),
            observedAt = activityObj.optString("observedAt", ""),
            since = activityObj.optStringOrNull("since"),
            lastCompleted = lastCompletedObj?.let {
                NativePersonaLastCompleted(
                    kind = it.optString("kind", "unknown"),
                    at = it.optString("at", ""),
                )
            },
            queuedCount = activityObj.optInt("queuedCount", 0),
        )
        val simulated = json.optJSONObject("simulated")?.let(::parseSimulated)
        val intention = json.optJSONObject("lastPublicIntention")?.let {
            NativePersonaPublicIntention(
                summary = it.optString("summary", ""),
                createdAt = it.optString("createdAt", ""),
                expiresAt = it.optString("expiresAt", ""),
                status = it.optString("status", "expired"),
                kind = it.optString("kind", "role-intention"),
            )
        }
        val virtual = json.optJSONObject("virtualActivity")?.let {
            NativePersonaVirtualActivity(
                label = it.optString("label", ""),
                asOf = it.optString("asOf", ""),
                kind = it.optString("kind", "simulated"),
            )
        }
        val modelAvail = if (json.isNull("modelAvailable") || !json.has("modelAvailable")) null else json.optBoolean("modelAvailable")
        return NativePersonaObservation(
            version = version,
            personaId = json.getString("personaId"),
            incarnation = json.optString("incarnation", ""),
            enabled = json.optBoolean("enabled", false),
            affectMode = json.optString("affectMode", "off"),
            revision = json.optInt("revision", 0),
            growthRevision = json.optInt("growthRevision", 0),
            valid = json.optString("valid", "unavailable"),
            reasonCode = json.optString("reasonCode", "unknown"),
            freshness = json.optString("freshness", "stale"),
            computedAt = json.optString("computedAt", ""),
            lastEventAt = json.optStringOrNull("lastEventAt"),
            clockUncertain = json.optBoolean("clockUncertain", false),
            modelAvailable = modelAvail,
            modelActivity = modelActivity,
            simulated = simulated,
            lastPublicIntention = intention,
            virtualActivity = virtual,
        )
    }

    fun changesPage(json: JSONObject): NativePersonaChangesPage {
        val version = json.optInt("version", -1)
        if (version != SUPPORTED_VERSION) throw NativeApiException("COMPANION_OBSERVATION_VERSION_UNSUPPORTED")
        return NativePersonaChangesPage(
            version = version,
            personaId = json.getString("personaId"),
            incarnation = json.optString("incarnation", ""),
            revision = json.optInt("revision", 0),
            valid = json.optString("valid", "unavailable"),
            reasonCode = json.optString("reasonCode", "unknown"),
            kind = json.optString("kind", "all"),
            items = json.optJSONArray("items").mapObjects(::parseChange),
            nextCursor = json.optStringOrNull("nextCursor"),
            hasMore = json.optBoolean("hasMore", false),
            cursorInvalid = json.optBoolean("cursorInvalid", false),
        )
    }

    private fun parseSimulated(obj: JSONObject): NativePersonaSimulatedState {
        val moodObj = obj.getJSONObject("mood")
        val mood = NativePersonaMood(
            key = moodObj.optString("key", "neutral"),
            label = moodObj.optString("label", ""),
            valence = moodObj.optDouble("valence", 0.0),
            arousal = moodObj.optDouble("arousal", 0.25),
        )
        val emotions = obj.optJSONArray("emotions").mapObjects {
            NativePersonaEmotion(
                key = it.optString("key", ""),
                strength = it.optDouble("strength", 0.0),
            )
        }
        val relation = obj.optJSONArray("relation").mapObjects {
            NativePersonaRelationAxis(
                key = it.optString("key", ""),
                value = if (it.isNull("value") || !it.has("value")) null else it.optDouble("value"),
                min = it.optDouble("min", 0.0),
                max = it.optDouble("max", 100.0),
                semanticKey = it.optString("semanticKey", "steady"),
            )
        }
        val growth = obj.optJSONArray("growth").mapObjects {
            NativePersonaGrowthItem(
                changeId = it.optString("changeId", ""),
                key = it.optString("key", ""),
                value = it.optDouble("value", 0.0),
                min = it.optDouble("min", -0.6),
                max = it.optDouble("max", 0.6),
                shortLabel = it.optString("shortLabel", ""),
                updatedAt = it.optStringOrNull("updatedAt"),
            )
        }
        val recentChanges = obj.optJSONArray("recentChanges").mapObjects(::parseChange)
        return NativePersonaSimulatedState(
            mood = mood,
            emotions = emotions,
            relation = relation,
            growth = growth,
            recentChanges = recentChanges,
            changesHasMore = obj.optBoolean("changesHasMore", false),
        )
    }

    private fun parseChange(it: JSONObject) = NativePersonaChangeItem(
        id = it.optString("id", ""),
        kind = it.optString("kind", "emotion"),
        at = it.optStringOrNull("at"),
        publicLabel = it.optString("publicLabel", ""),
        reasonCode = it.optString("reasonCode", ""),
    )

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (!has(key) || isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }

    private inline fun <T> JSONArray?.mapObjects(transform: (JSONObject) -> T): List<T> {
        if (this == null) return emptyList()
        val out = ArrayList<T>(length())
        for (i in 0 until length()) {
            val item = optJSONObject(i) ?: continue
            out.add(transform(item))
        }
        return out
    }
}
