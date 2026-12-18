package io.droyagent.app.nativeui.personastage

/** Main-thread only. Supersede older requests even when they complete out of order. */
internal class StageCache(private val current: () -> Boolean = { true }) {
    private val tickets = mutableMapOf<String, Long>()
    private var serial = 0L
    private val values = linkedMapOf<String, StageView>()

    fun invalidate(id: String? = null) {
        if (id == null) { tickets.clear(); values.clear() }
        else { tickets.remove(id); values.remove(id) }
    }
    fun peek(id: String): StageView? {
        if (!current()) invalidate()
        return values[id]
    }
    fun begin(id: String) = StageRequest(id, ++serial).also { tickets[id] = serial }
    fun put(request: StageRequest, view: StageView): Boolean {
        val id = request.personaId
        if (!current() || tickets[id] != request.generation) return false
        tickets.remove(id)
        val old = values[id]
        if (view.personaId != id || view.incarnation.isBlank() ||
            (old?.incarnation == view.incarnation && old.revision > view.revision)) return false
        values.remove(id)
        if (!view.clockUncertain && view.freshness == "live" && view.valid in setOf("valid", "not_recorded")) {
            values[id] = view
            if (values.size > 6) values.remove(values.keys.first())
        }
        return true
    }
}
