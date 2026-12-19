import { dayAt, int, lifeError, shape } from './contract.mjs';
import {
  achievementHistory, achievementHistoryDetail, achievementOverview, achievementPeriods,
  claimAchievement, editWish, listWishes, requestAchievementRetry, reviewAchievement, updateAchievements,
} from './achievement.mjs';
import { createGiftAi } from './gift-ai.mjs';
import { enqueueGiftFeedback } from './gift-feedback.mjs';

const weekly = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const monthly = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const bad = () => { throw lifeError('LIFE_INVALID_DOCUMENT'); };
function slotKey(body) {
  shape(body,['slotId']);
  const m = typeof body.slotId === 'string' && /^(\d{4}-(?:W\d{2}|\d{2}))-(small|big|lv(?:2|4|6|8|10))$/.exec(body.slotId);
  if (!m || !((weekly.test(m[1]) && ['small','big'].includes(m[2])) || (monthly.test(m[1]) && m[2].startsWith('lv')))) bad();
  return body.slotId;
}
function cycleKey(body) {
  shape(body,['cycleKey']);
  if (typeof body.cycleKey !== 'string' || !(weekly.test(body.cycleKey) || monthly.test(body.cycleKey))) bad();
  return body.cycleKey;
}
function editable(state) {
  if (state.sync?.pending) throw lifeError('LIFE_SYNC_PENDING');
  if (!state.plan) throw lifeError('LIFE_PLAN_REQUIRED');
}

// Only the explicit claim route is allowed to enqueue an in-app chat event.
// Recovery, retrospective reads, achievement progress and UI polling never do so.
export function createLifeAchievements(service) {
  const {store} = service, ai = createGiftAi(service);
  service.giftAi = ai; // runtime beginChat interrupts this worker across partner/model routes
  async function current() {
    const initial = store.read(), epoch = service.now();
    if (!initial.plan || initial.sync?.pending) return initial;
    const sample = initial.plan.sample, today=dayAt(epoch,initial.plan.zone), periods=achievementPeriods(today);
    const cycles = (initial.achievements?.cycles ?? []).filter(c => c.sample === sample);
    const pending = today>=initial.plan.start_date && today<=initial.plan.end_date && Object.values(periods).some(p => !cycles.some(c => c.key === p.key && c.partners.some(Boolean)));
    const rollover = cycles.some(c => !c.closed && c.endDay < dayAt(epoch,c.zone));
    if (!pending && !rollover) return initial;
    const partners = await ai.roster().catch(() => []);
    if (service.closed) throw lifeError('LIFE_NOT_READY');
    store.mutate(state => {
      if (state.plan && !state.sync?.pending) updateAchievements(state,service.now(),partners);
    });
    return store.read();
  }
  return {
    arm() { ai.arm(); },
    close() { ai.close(); },
    async overview() {
      const s = await current(), view = achievementOverview(s,service.now());
      // No fallback to an invented mood if observation is absent/stale.
      const affect = view.week?.partner ? await ai.projection(view.week.partner.id).catch(() => null) : null;
      return {...view,affect};
    },
    wishes() { return {items:listWishes(store.read())}; },
    edit(input) {
      const wish = store.mutate(s => { editable(s); return editWish(s,input,service.now()); });
      ai.arm(); return wish;
    },
    async list(input) {
      shape(input,[],['limit','offset']); int(input.limit ?? 20,1,100); int(input.offset ?? 0,0,16000);
      return achievementHistory(await current(),service.now(),input);
    },
    async detail(input) {
      const key=cycleKey(input);
      return achievementHistoryDetail(await current(),service.now(),key);
    },
    async review(input) {
      const slot=slotKey(input);
      return reviewAchievement(await current(),service.now(),slot);
    },
    async retry(input) {
      const slot=slotKey(input); await current();
      const view=store.mutate(s => { editable(s); return requestAchievementRetry(s,service.now(),slot); });
      ai.arm(); return view;
    },
    async claim(input) {
      const slot=slotKey(input); await current();
      const receipt=store.mutate(s => {
        editable(s);
        const now=service.now(); updateAchievements(s,now);
        const receipt=claimAchievement(s,now,slot);
        if (receipt.newClaim) enqueueGiftFeedback(s,receipt.gift,now);
        return receipt;
      });
      if (receipt.newClaim) service.arm(); // only after SQLite COMMIT
      return receipt;
    },
  };
}
