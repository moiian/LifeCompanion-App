package io.droyagent.app.nativeui.companioncircle

internal fun circleCodePoints(s: String): Int = s.codePointCount(0, s.length)
internal fun circleTruncate(s: String, limit: Int): String =
    s.takeCircleCodePoints(limit)

internal data class CircleAnchor(val time: Long, val idsAtTime: Set<String>) {
    fun precedes(post: CirclePost) = post.createdAt > time || (post.createdAt == time && post.id !in idsAtTime)
}

/** POST has no idempotency token. Keep the observed server head and payload until explicitly reconciled. */
internal data class CircleDraft(
    val text: String = "", val uris: List<String> = emptyList(),
    val phase: Phase = Phase.EDITING, val imageIds: List<String> = emptyList(),
    val anchor: CircleAnchor? = null,
) {
    enum class Phase { EDITING, PREPARING, SUBMITTING, UNCERTAIN, NOT_FOUND }
    val dirty get() = text.isNotEmpty() || uris.isNotEmpty()
    val editable get() = phase == Phase.EDITING
    val canPublish get() = editable && (text.isNotBlank() || uris.isNotEmpty())
    val busy get() = phase == Phase.PREPARING || phase == Phase.SUBMITTING
    fun withText(value: String) = if (editable) copy(text = circleTruncate(value, 2000)) else this
    fun withPhotos(values: List<String>) = if (editable) copy(uris = (uris + values).distinct().take(9)) else this
    fun without(uri: String) = if (editable) copy(uris = uris - uri) else this
    fun preparing() = if (canPublish) copy(phase = Phase.PREPARING) else this
    fun submitting(ids: List<String>, before: CircleAnchor?) = copy(phase = Phase.SUBMITTING, imageIds = ids, anchor = before)
    fun afterInterruption() = when (phase) {
        Phase.SUBMITTING -> copy(phase = Phase.UNCERTAIN)
        Phase.PREPARING -> editing()
        else -> this
    }
    fun editing() = copy(phase = Phase.EDITING, imageIds = emptyList(), anchor = null)
    fun matches(post: CirclePost) = post.ownedByMe && (anchor?.precedes(post) != false) &&
        post.text == text.trim() && post.images.map(CircleMedia::id) == imageIds
}
