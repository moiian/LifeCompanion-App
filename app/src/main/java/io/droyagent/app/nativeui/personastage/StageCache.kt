package io.droyagent.app.nativeui.personastage

/** Main-thread only. Supersede older requests even when they complete out of order. */
internal class StageCache(private val current: () -> Boolean = { true }) {
    private val tickets = mutableMapOf<String, Long>()
    private var serial = 0L
    private val values = linkedMapOf<String, StageView>()

    // Keep a displayed snapshot inside the same owner/endpoint fences as the warm cache,
    // including while navigation has paused the route's own SSE subscription.
    private val listeners = mutableMapOf<String, MutableSet<() -> Unit>>()
    fun onInvalidation(id: String, listener: () -> Unit): () -> Unit {
        listeners.getOrPut(id) { mutableSetOf() }.add(listener)
        return {
            listeners[id]?.let { if (it.remove(listener) && it.isEmpty()) listeners.remove(id) }
        }
    }
    fun discard(request: StageRequest) {
        if (tickets[request.personaId] == request.generation) {
            tickets.remove(request.personaId); values.remove(request.personaId)
        }
    }
    fun invalidate(id: String? = null) {
        if (id == null) { tickets.clear(); values.clear() }
        else { tickets.remove(id); values.remove(id) }
        val affected = if (id == null) listeners.values.flatten() else listeners[id].orEmpty().toList()
        affected.forEach { it() }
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
