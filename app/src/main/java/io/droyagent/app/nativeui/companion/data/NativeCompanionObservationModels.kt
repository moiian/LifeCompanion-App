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
    val baseKey: String = key,
)

internal data class NativePersonaEmotion(
    val key: String,        // joy | warmth | sadness | selfBlame | irritation | anxiety | shyness
    val strength: Double,
    val tier: Int? = null,
    val label: String? = null,
)

internal data class NativePersonaRelationAxis(
    val key: String,        // affection | intimacy | trust
    val value: Double?,
    val min: Double,
    val max: Double,
    val semanticKey: String,
    val label: String? = null,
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

internal data class NativePersonaBadge(val source: String, val key: String, val tier: Int?, val label: String)
internal data class NativePersonaPeer(
    val targetId: String,
    val nickname: String,
    val avatar: String?,
    val axes: List<NativePersonaRelationAxis>,
    val trendLabel: String?,
)

internal data class NativePersonaSimulatedState(
    val mood: NativePersonaMood,
    val emotions: List<NativePersonaEmotion>,
    val relation: List<NativePersonaRelationAxis>,
    val growth: List<NativePersonaGrowthItem>,
    val recentChanges: List<NativePersonaChangeItem>,
    val changesHasMore: Boolean,
    val primaryBadge: NativePersonaBadge? = null,
    val activeEmotions: List<NativePersonaEmotion> = emotions,
    val peerRelations: List<NativePersonaPeer> = emptyList(),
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
    val kind: String,       // simulated | activity key (rest, sing, music, reading, shower, tidy, sleep)
    val id: String? = null,
    val emoji: String? = null,
    val source: String? = null,
    val status: String? = null,
    val startAt: String? = null,
    val endAt: String? = null,
)

internal data class NativePersonaPublicItem(
    val id: String,
    val kind: String,
    val body: String,
    val createdAt: String,
    val expiresAt: String?,
    val emoji: String?,
    val focus: String?,
    val focusLabel: String?,
    val circlePostId: String? = null,
)

internal data class NativePersonaTimelineItem(
    val id: String,
    val kind: String,
    val source: String,
    val status: String?,
    val label: String,
    val emoji: String?,
    val at: String?,
    val startAt: String?,
    val endAt: String?,
    val body: String?,
    val focus: String?,
)

internal data class NativePersonaTimelinePreview(
    val items: List<NativePersonaTimelineItem> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
    val cursorInvalid: Boolean = false,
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
    val signature: NativePersonaPublicItem? = null,
    val dynamic: NativePersonaPublicItem? = null,
    val dynamics: List<NativePersonaPublicItem> = emptyList(),
    val publicFocus: NativePersonaPublicItem? = null,
    val timeline: NativePersonaTimelinePreview? = null,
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

internal data class NativePersonaTimelinePage(
    val version: Int,
    val personaId: String,
    val incarnation: String,
    val revision: Int,
    val valid: String,
    val reasonCode: String,
    val kind: String,
    val items: List<NativePersonaTimelineItem>,
    val nextCursor: String?,
    val hasMore: Boolean,
    val cursorInvalid: Boolean,
    val reset: Boolean,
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
                kind = it.optString("kind", "rest"),
                id = it.optStringOrNull("id"),
                emoji = it.optStringOrNull("emoji"),
                source = it.optStringOrNull("source"),
                status = it.optStringOrNull("status"),
                startAt = it.optStringOrNull("startAt"),
                endAt = it.optStringOrNull("endAt"),
            )
        }
        val timelineObj = json.optJSONObject("timeline")
        val timeline = timelineObj?.let {
            NativePersonaTimelinePreview(
                items = it.optJSONArray("items").mapObjects(::parseTimelineItem),
                nextCursor = it.optStringOrNull("nextCursor"),
                hasMore = it.optBoolean("hasMore", false),
                cursorInvalid = it.optBoolean("cursorInvalid", false),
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
            signature = json.optJSONObject("signature")?.let(::parsePublicItem),
            dynamic = json.optJSONObject("dynamic")?.let(::parsePublicItem),
            dynamics = json.optJSONArray("dynamics").mapObjects(::parsePublicItem),
            publicFocus = json.optJSONObject("publicFocus")?.let(::parsePublicItem),
            timeline = timeline,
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

    fun timelinePage(json: JSONObject): NativePersonaTimelinePage {
        val version = json.optInt("version", -1)
        if (version != SUPPORTED_VERSION) throw NativeApiException("COMPANION_OBSERVATION_VERSION_UNSUPPORTED")
        return NativePersonaTimelinePage(
            version = version,
            personaId = json.getString("personaId"),
            incarnation = json.optString("incarnation", ""),
            revision = json.optInt("revision", 0),
            valid = json.optString("valid", "unavailable"),
            reasonCode = json.optString("reasonCode", "unknown"),
            kind = json.optString("kind", "all"),
            items = json.optJSONArray("items").mapObjects(::parseTimelineItem),
            nextCursor = json.optStringOrNull("nextCursor"),
            hasMore = json.optBoolean("hasMore", false),
            cursorInvalid = json.optBoolean("cursorInvalid", false),
            reset = json.optBoolean("reset", false),
        )
    }

    private fun parsePublicItem(it: JSONObject) = NativePersonaPublicItem(
        id = it.optString("id", ""),
        kind = it.optString("kind", ""),
        body = it.optString("body", ""),
        createdAt = it.optString("createdAt", ""),
        expiresAt = it.optStringOrNull("expiresAt"),
        emoji = it.optStringOrNull("emoji"),
        focus = it.optStringOrNull("focus"),
        focusLabel = it.optStringOrNull("focusLabel"),
        circlePostId = it.optStringOrNull("circlePostId"),
    )

    private fun parseTimelineItem(it: JSONObject) = NativePersonaTimelineItem(
        id = it.optString("id", ""),
        kind = it.optString("kind", ""),
        source = it.optString("source", "public"),
        status = it.optStringOrNull("status"),
        label = it.optString("label", ""),
        emoji = it.optStringOrNull("emoji"),
        at = it.optStringOrNull("at"),
        startAt = it.optStringOrNull("startAt"),
        endAt = it.optStringOrNull("endAt"),
        body = it.optStringOrNull("body"),
        focus = it.optStringOrNull("focus"),
    )

    private fun parseSimulated(obj: JSONObject): NativePersonaSimulatedState {
        val moodObj = obj.getJSONObject("mood")
        val mood = NativePersonaMood(
            key = moodObj.optString("key", "neutral"),
            label = moodObj.optString("label", ""),
            valence = moodObj.optDouble("valence", 0.0),
            arousal = moodObj.optDouble("arousal", 0.25),
            baseKey = moodObj.optStringOrNull("baseKey") ?: moodObj.optString("key", "neutral"),
        )
        val emotions = obj.optJSONArray("emotions").mapObjects(::parseEmotion)
        val activeEmotions = obj.optJSONArray("activeEmotions")?.mapObjects(::parseEmotion) ?: emotions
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
            primaryBadge = obj.optJSONObject("primaryBadge")?.let {
                val label = it.optStringOrNull("label") ?: return@let null
                val source = it.optString("source")
                if (source != "emotion" && source != "mood") return@let null
                NativePersonaBadge(source, it.optString("key"), it.emotionTier(), label)
            },
            activeEmotions = activeEmotions,
            peerRelations = obj.optJSONArray("peerRelations").mapObjects(::parsePeer)
                .filter { it.targetId.isNotBlank() && it.nickname.isNotBlank() }.distinctBy { it.targetId },
        )
    }

    private fun JSONObject.emotionTier() = optInt("tier", 0).takeIf { it in 1..3 }

    private fun parseEmotion(it: JSONObject) = NativePersonaEmotion(
        it.optString("key"), it.optDouble("strength", 0.0), it.emotionTier(), it.optStringOrNull("label"),
    )

    private fun parsePeer(it: JSONObject): NativePersonaPeer {
        val axes = it.optJSONObject("axes")
        return NativePersonaPeer(
            it.optString("targetId"),
            it.optString("nickname"),
            it.optStringOrNull("avatar"),
            listOf("affection", "intimacy", "trust").mapNotNull { key ->
                val axis = axes?.optJSONObject(key) ?: return@mapNotNull null
                NativePersonaRelationAxis(key, axis.optDouble("value").takeIf { value -> value in 0.0..100.0 },
                    0.0, 100.0, axis.optString("key", "steady"), axis.optStringOrNull("label"))
            },
            it.optJSONObject("trend")?.optStringOrNull("label"),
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
