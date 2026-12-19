import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const fail = code => { throw Object.assign(new Error(code), { code }); };

export const COGNITION_PRIORITIES = Object.freeze({
  foreground_chat: 100,
  planner: 100,
  replyer: 100,
  work: 95,
  'memory-recall': 92,
  'expression-selection': 90,
  'sticker-selection': 88,
  life_feedback: 80,
  proactive: 75,
  'scheduled-persona': 70,
  'affect-appraisal': 65,
  'memory-learning': 40,
  'conversation-summary': 35,
  compaction: 32,
  'affect-growth': 25,
  'persona-dynamic': 24,
  'circle-cognition': 18,
  'life-achievement-claim': 17,
  title: 10,
  unknown: 20,
});

const CANCELABLE_MAINTENANCE = new Set([
  'memory-learning',
  'conversation-summary',
  'affect-growth',
  'persona-dynamic',
  'circle-cognition',
  'life-achievement-claim',
  'title',
]);

export function cognitionPriorityFor(kind) {
  return COGNITION_PRIORITIES[kind] ?? COGNITION_PRIORITIES.unknown;
}

export function activityKindFor(jobKind) {
  switch (jobKind) {
    case 'planner':
    case 'foreground_chat':
      return 'planner';
    case 'replyer':
    case 'expression-selection':
    case 'sticker-selection':
    case 'memory-recall':
    case 'life_feedback':
    case 'proactive':
      return 'replyer';
    case 'scheduled-persona':
      return 'scheduled_persona';
    case 'work':
      return 'work';
    case 'memory-learning':
    case 'conversation-summary':
    case 'compaction':
    case 'circle-cognition':
    case 'life-achievement-claim':
    case 'persona-dynamic':
    case 'affect-growth':
    case 'title':
      return 'maintenance';
    default:
      return 'unknown';
  }
}

/**
 * Separates logical cognition jobs (cost ledger, deadline, revision fence) from
 * physical stream leases (held strictly while a wire stream is active/draining).
 *
 * Never holds a physical lease across tool execution, CPU projection, or bubble
 * delivery delays, eliminating Planner -> companion_reply -> Replyer deadlocks.
 */
export class CognitionScheduler {
  #context = new AsyncLocalStorage();
  #activeLease = new AsyncLocalStorage();
  #requestJobs = new WeakMap();
  #jobs = new Map();
  #backends = new Map();
  #maintenanceDue = new Map();
  #activityListeners = new Set();
  #probeBackend;
  #now;
  #maxUncertainMs;

  constructor({ probeBackend, now = () => Date.now(), maxUncertainMs = 15000 } = {}) {
    this.#probeBackend = probeBackend;
    this.#now = now;
    this.#maxUncertainMs = maxUncertainMs;
  }

  subscribeActivity(listener) {
    this.#activityListeners.add(listener);
    return () => this.#activityListeners.delete(listener);
  }

  #notifyActivity(companionId) {
    for (const listener of this.#activityListeners) {
      try { listener(companionId); } catch { /* observers cannot break scheduler */ }
    }
  }

  #backend(backendKey = 'default') {
    const key = String(backendKey || 'default');
    let slot = this.#backends.get(key);
    if (!slot) {
      slot = {
        key,
        state: 'idle', // idle | running | draining | uncertain
        active: null,
        draining: new Set(),
        uncertainSince: null,
        queue: [],
        seq: 0,
      };
      this.#backends.set(key, slot);
    }
    return slot;
  }

  beginJob({
    jobId = randomUUID(),
    companionId = null,
    kind = 'unknown',
    sourceKey = null,
    revisionFence = null,
    backendKey = 'default',
    priority = cognitionPriorityFor(kind),
    deadline = null,
    attemptBudget = 4,
    tokenBudget = null,
    publicIntention = null,
    cancelable = CANCELABLE_MAINTENANCE.has(kind),
  } = {}) {
    const now = this.#now();
    const job = {
      jobId,
      companionId,
      kind,
      sourceKey,
      revisionFence,
      backendKey,
      priority,
      deadline,
      attemptBudget,
      tokenBudget,
      publicIntention,
      cancelable,
      createdAt: now,
      updatedAt: now,
      attempts: 0,
      physicalDispatches: 0,
      localRejects: 0,
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, totalTokens: 0, unknownCount: 0 },
      state: 'active',
      aborted: false,
      activeControllers: new Set(),
    };
    this.#jobs.set(jobId, job);
    return job;
  }

  endJob(jobId, finalState = 'completed') {
    const job = this.#jobs.get(jobId);
    if (!job) return null;
    job.state = finalState;
    job.updatedAt = this.#now();
    this.#jobs.delete(jobId);
    this.#notifyActivity(job.companionId);
    return job;
  }

  currentJob() {
    return this.#context.getStore() ?? null;
  }

  runWithJob(job, fn) {
    return this.#context.run(job, fn);
  }

  async withJob(options, fn) {
    const job = this.beginJob(options);
    try {
      const result = await this.runWithJob(job, () => fn(job));
      this.endJob(job.jobId, 'completed');
      return result;
    } catch (error) {
      this.endJob(job.jobId, options?.signal?.aborted ? 'aborted' : 'failed');
      throw error;
    }
  }

  acquirePhysicalStream(options = {}) {
    return this.acquirePhysicalLease({ job: this.currentJob(), ...options });
  }

  runWithLease(lease, fn) {
    if (!lease) return fn();
    return this.#activeLease.run(lease, fn);
  }

  hasActiveLease(backendKey = null) {
    const held = this.#activeLease.getStore();
    return Boolean(held && (!backendKey || held.backendKey === backendKey));
  }

  bindRequest(request, job) {
    if (request && typeof request === 'object' && job) this.#requestJobs.set(request, job);
  }

  jobForRequest(request) {
    return (request && typeof request === 'object' ? this.#requestJobs.get(request) : null) ?? this.currentJob();
  }

  backendKeyFor(provider, model, baseUrl) {
    if (baseUrl) return `url:${baseUrl}`;
    if (provider) return `provider:${provider}`;
    if (model) return `model:${model}`;
    return 'default';
  }

  preemptCancelable(backendKey = 'default', reason = 'foreground_preempt') {
    const slot = this.#backend(backendKey);
    const active = slot.active;
    if (active?.job?.cancelable && active.controller && !active.controller.signal.aborted) {
      active.controller.abort(reason);
    }
    const kept = [];
    for (const waiter of slot.queue) {
      if (waiter.job?.cancelable) {
        waiter.reject(Object.assign(new Error('COGNITION_PREEMPTED'), { code: 'COMPANION_CANCELLED', reason }));
      } else {
        kept.push(waiter);
      }
    }
    slot.queue = kept;
  }

  async acquirePhysicalLease({
    job,
    kind = job?.kind ?? 'unknown',
    companionId = job?.companionId ?? null,
    backendKey = job?.backendKey ?? 'default',
    priority = job?.priority ?? cognitionPriorityFor(kind),
    deadline = job?.deadline ?? null,
    signal,
    validateBeforeDispatch,
  } = {}) {
    const requestedAt = this.#now();
    signal?.throwIfAborted();
    if (deadline != null && requestedAt >= deadline) fail('TIMEOUT');
    if (job && job.attemptBudget != null && job.attempts >= job.attemptBudget) fail('COGNITION_ATTEMPT_BUDGET_EXCEEDED');
    const slot = this.#backend(backendKey);

    if (priority >= COGNITION_PRIORITIES['scheduled-persona']) {
      this.preemptCancelable(backendKey, 'higher_priority');
    }

    if (slot.state === 'uncertain') {
      const recovered = await this.#tryConfirmIdle(slot, signal);
      if (!recovered) fail('BACKEND_CAPACITY_UNCERTAIN');
    }

    if (slot.state !== 'idle') {
      await new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason ?? Object.assign(new Error('ABORTED'), { code: 'ABORTED' })); return; }
        const entry = {
          seq: ++slot.seq,
          priority,
          job,
          companionId,
          kind,
          deadline,
          requestedAt,
          settled: false,
          resolve: () => { if (!entry.settled) { entry.settled = true; cleanup(); resolve(); } },
          reject: err => { if (!entry.settled) { entry.settled = true; cleanup(); reject(err); } },
        };
        let timer;
        const onAbort = () => {
          slot.queue = slot.queue.filter(item => item !== entry);
          entry.reject(signal?.reason ?? Object.assign(new Error('ABORTED'), { code: 'ABORTED' }));
        };
        const cleanup = () => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        if (deadline != null) {
          const waitMs = Math.max(0, deadline - this.#now());
          timer = setTimeout(() => {
            slot.queue = slot.queue.filter(item => item !== entry);
            entry.reject(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' }));
          }, waitMs);
          timer.unref?.();
        }
        slot.queue.push(entry);
        slot.queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
        this.#notifyActivity(companionId);
      });
    }

    signal?.throwIfAborted();
    if (deadline != null && this.#now() >= deadline) {
      this.#pump(slot);
      fail('TIMEOUT');
    }
    if (validateBeforeDispatch) {
      try {
        const ok = await validateBeforeDispatch();
        if (ok === false) {
          this.#pump(slot);
          fail('COMPANION_REPLY_SUPERSEDED');
        }
      } catch (err) {
        this.#pump(slot);
        throw err;
      }
    }

    const acquiredAt = this.#now();
    const attemptId = randomUUID();
    const controller = new AbortController();
    const lease = {
      attemptId,
      job,
      companionId,
      kind,
      backendKey: slot.key,
      priority,
      requestedAt,
      acquiredAt,
      waitMs: Math.max(0, acquiredAt - requestedAt),
      controller,
      dispatched: false,
      released: false,
      draining: false,
      backendConfirmedIdle: false,
    };
    if (job) {
      job.attempts++;
      job.updatedAt = acquiredAt;
      job.activeControllers.add(controller);
    }
    slot.state = 'running';
    slot.active = lease;
    this.#notifyActivity(companionId);

    const markDispatched = () => {
      if (!lease.dispatched) {
        lease.dispatched = true;
        if (job) job.physicalDispatches++;
      }
    };

    const recordLocalReject = () => {
      if (job) job.localRejects++;
    };

    const recordUsage = usage => {
      if (!job) return;
      if (!usage) { job.usage.unknownCount++; return; }
      if (Number.isFinite(usage.inputTokens)) job.usage.inputTokens += usage.inputTokens;
      if (Number.isFinite(usage.outputTokens)) job.usage.outputTokens += usage.outputTokens;
      if (Number.isFinite(usage.cacheReadTokens)) job.usage.cachedTokens += usage.cacheReadTokens;
      if (Number.isFinite(usage.reasoningTokens)) job.usage.reasoningTokens += usage.reasoningTokens;
      if (Number.isFinite(usage.totalTokens)) job.usage.totalTokens += usage.totalTokens;
    };

    const release = async ({ clean = true, drainPromise = null } = {}) => {
      if (lease.released) return;
      lease.released = true;
      job?.activeControllers.delete(controller);

      if (slot.active !== lease) return;

      if (!lease.dispatched || (clean && !drainPromise)) {
        lease.backendConfirmedIdle = true;
        slot.active = null;
        slot.state = slot.draining.size ? 'draining' : 'idle';
        this.#notifyActivity(companionId);
        this.#pump(slot);
        return;
      }

      // Unclean termination or detached stream drain: hold slot in draining until settled.
      lease.draining = true;
      slot.state = 'draining';
      slot.draining.add(lease);
      this.#notifyActivity(companionId);

      const finishDrain = async () => {
        try {
          if (drainPromise) await Promise.resolve(drainPromise).catch(() => {});
          const confirmed = await this.#tryConfirmIdle(slot);
          lease.backendConfirmedIdle = confirmed;
          slot.draining.delete(lease);
          if (slot.active === lease) slot.active = null;
          if (slot.draining.size > 0) {
            slot.state = 'draining';
          } else if (confirmed) {
            slot.state = 'idle';
            slot.uncertainSince = null;
            this.#pump(slot);
          } else {
            slot.state = 'uncertain';
            slot.uncertainSince = this.#now();
          }
        } finally {
          this.#notifyActivity(companionId);
        }
      };

      await finishDrain();
    };

    /**
     * Releases logical ownership immediately (e.g. E timeout fallback) while keeping
     * the physical backend slot in `draining` until `drainPromise` completes.
     */
    const detachDrain = drainPromise => {
      if (lease.released) return;
      lease.released = true;
      lease.draining = true;
      job?.activeControllers.delete(controller);
      if (slot.active !== lease) return;
      slot.state = 'draining';
      slot.draining.add(lease);
      this.#notifyActivity(companionId);
      Promise.resolve(drainPromise).catch(() => {}).finally(async () => {
        try {
          const confirmed = await this.#tryConfirmIdle(slot);
          lease.backendConfirmedIdle = confirmed;
          slot.draining.delete(lease);
          if (slot.active === lease) slot.active = null;
          if (slot.draining.size === 0) {
            if (confirmed) {
              slot.state = 'idle';
              slot.uncertainSince = null;
              this.#pump(slot);
            } else {
              slot.state = 'uncertain';
              slot.uncertainSince = this.#now();
            }
          }
        } finally {
          this.#notifyActivity(companionId);
        }
      });
    };

    return {
      ...lease,
      markDispatched,
      recordLocalReject,
      recordUsage,
      release,
      detachDrain,
    };
  }

  async #tryConfirmIdle(slot, signal) {
    if (typeof this.#probeBackend !== 'function') {
      // No external probe configured: rely on local iterator drain settlement.
      return true;
    }
    try {
      const probe = await this.#probeBackend(slot.key, signal);
      if (probe?.idleConfirmed === true) {
        slot.uncertainSince = null;
        return true;
      }
      if (slot.uncertainSince && this.#now() - slot.uncertainSince > this.#maxUncertainMs && probe?.idleConfirmed !== false) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  #pump(slot) {
    if (slot.state !== 'idle' || slot.active || slot.draining.size > 0) return;
    const now = this.#now();
    while (slot.queue.length) {
      const next = slot.queue.shift();
      if (next.settled) continue;
      if (next.deadline != null && now >= next.deadline) {
        next.reject(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' }));
        continue;
      }
      next.resolve();
      return;
    }
  }

  // Per-(companionId, scope) maintenance scheduler with independent retryAt.
  markMaintenanceDue(companionId, scope, { eligibleAt = this.#now() } = {}) {
    const key = `${companionId}:${scope}`;
    const existing = this.#maintenanceDue.get(key);
    const nextAt = existing?.retryAt && existing.retryAt > eligibleAt ? existing.retryAt : eligibleAt;
    this.#maintenanceDue.set(key, { companionId, scope, eligibleAt: nextAt, retryAt: existing?.retryAt ?? null });
  }

  recordMaintenanceOutcome(companionId, scope, outcome) {
    const key = `${companionId}:${scope}`;
    if (!outcome) return;
    if (outcome.nextEligibleAt && Number.isFinite(outcome.nextEligibleAt)) {
      this.#maintenanceDue.set(key, {
        companionId,
        scope,
        eligibleAt: outcome.nextEligibleAt,
        retryAt: outcome.nextEligibleAt,
        lastStatus: outcome.status,
      });
    } else if (outcome.hasMore) {
      this.#maintenanceDue.set(key, {
        companionId,
        scope,
        eligibleAt: this.#now(),
        retryAt: null,
        lastStatus: outcome.status,
      });
    } else {
      this.#maintenanceDue.delete(key);
    }
  }

  clearMaintenance(companionId, scope = null) {
    for (const [key, item] of [...this.#maintenanceDue]) {
      if (item.companionId === companionId && (scope === null || item.scope === scope)) {
        this.#maintenanceDue.delete(key);
      }
    }
  }

  nextDueMaintenance({ preferredCompanionId = null, isCompanionEligible = () => true } = {}) {
    const now = this.#now();
    const candidates = [...this.#maintenanceDue.values()]
      .filter(item => item.eligibleAt <= now && isCompanionEligible(item.companionId, item.scope))
      .sort((a, b) => {
        const aPref = preferredCompanionId && a.companionId === preferredCompanionId ? 1 : 0;
        const bPref = preferredCompanionId && b.companionId === preferredCompanionId ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
        const prioDiff = cognitionPriorityFor(b.scope) - cognitionPriorityFor(a.scope);
        if (prioDiff !== 0) return prioDiff;
        return a.eligibleAt - b.eligibleAt;
      });
    return candidates[0] ?? null;
  }

  nextMaintenanceRetryAt(companionId = null) {
    let earliest = null;
    const now = this.#now();
    for (const item of this.#maintenanceDue.values()) {
      if (companionId && item.companionId !== companionId) continue;
      if (item.eligibleAt > now && (earliest === null || item.eligibleAt < earliest)) {
        earliest = item.eligibleAt;
      }
    }
    return earliest;
  }

  inspectActivity(companionId) {
    const now = this.#now();
    for (const slot of this.#backends.values()) {
      if (slot.active && slot.active.companionId === companionId) {
        return {
          kind: activityKindFor(slot.active.kind),
          state: slot.active.draining ? 'draining' : 'running',
          since: slot.active.acquiredAt,
          observedAt: now,
        };
      }
      for (const draining of slot.draining) {
        if (draining.companionId === companionId) {
          return {
            kind: activityKindFor(draining.kind),
            state: 'draining',
            since: draining.acquiredAt,
            observedAt: now,
          };
        }
      }
      const queued = slot.queue.find(entry => entry.companionId === companionId && !entry.settled);
      if (queued) {
        return {
          kind: activityKindFor(queued.kind),
          state: 'queued',
          since: queued.requestedAt,
          observedAt: now,
        };
      }
    }
    return {
      kind: 'idle',
      state: 'idle',
      since: now,
      observedAt: now,
    };
  }

  backendState(backendKey = 'default') {
    const slot = this.#backends.get(String(backendKey || 'default'));
    if (!slot) return { state: 'idle', queued: 0, draining: 0 };
    return {
      state: slot.state,
      queued: slot.queue.length,
      draining: slot.draining.size,
      activeKind: slot.active?.kind ?? null,
    };
  }
}

export function createMaintenanceOutcome({
  scope,
  sourceStart = null,
  sourceEnd = null,
  sourceRevision = null,
  status = 'noop',
  committedThrough = null,
  validatedOps = 0,
  callCount = 0,
  actualUsage = null,
  nextEligibleAt = null,
  hasMore = false,
  code = null,
} = {}) {
  return Object.freeze({
    scope,
    sourceStart,
    sourceEnd,
    sourceRevision,
    status,
    committedThrough,
    validatedOps,
    callCount,
    actualUsage,
    nextEligibleAt,
    hasMore,
    code,
  });
}
