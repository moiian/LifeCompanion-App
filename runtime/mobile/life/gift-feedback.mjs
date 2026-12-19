import { createHash } from 'node:crypto';

const EXPIRY_MS = 300000;

// Called in the same transaction as a new explicit claim. This ephemeral
// outbox is never synthesized from the achievement snapshot or the ledger.
export function enqueueGiftFeedback(state, gift, epoch) {
  if (!gift.partner?.id || !gift.slotId || state.plan?.sample !== false) return;
  const key = 'gift:' + gift.slotId;
  const id = 'gift-' + createHash('sha256').update(gift.slotId).digest('hex');
  if (state.batches.some(b => b.id === id)) return;
  const batch = { id, companion_id: gift.partner.id, status: 'pending', first: epoch,
    due: epoch, expires: epoch + EXPIRY_MS, event_ids: [key], gift_delivery: true };
  if (giftFeedbackFact(state, key, batch)) state.batches.push(batch);
}

// Resolve only a claimed snapshot in the correct local sample domain. Never
// pass internal wish IDs, claim attempts or the unclaimed binding to chat.
export function giftFeedbackFact(state, key, batch, boundedDescription = ()=>({})) {
  if (state.plan?.sample !== false || batch?.gift_delivery !== true) return null;
  const slot = state.achievements?.slots?.find(s => s.id === key.slice(5) &&
    s.claimed && s.sample === false && s.partner?.id === batch.companion_id);
  const binding = slot?.binding;
  if (!binding || typeof binding.wishTitle !== 'string') return null;
  return { kind: 'achievement_gift', event_id: key, title: binding.wishTitle,
    ...boundedDescription(binding.wishDescription), fulfillment: binding.fulfillment, sample: false };
}
