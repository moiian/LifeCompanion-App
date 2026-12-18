// Pure display vocabulary shared by Planner, Replyer and the read-only stage.
const emotionWords = {
  joy:       [['心情轻快','开心愉悦','兴奋欲动'], ['lighthearted','happy and glad','bursting with excitement']],
  warmth:    [['觉得贴心','感动温暖','柔情难抑'], ['gently touched','moved and warmed','overflowing with tenderness']],
  sadness:   [['有点失落','心里难过','心碎欲绝'], ['a little down','deeply sad','heartbroken']],
  selfBlame: [['过意不去','心怀愧疚','难以自恕'], ['a little sorry','weighed down by guilt','unable to forgive yourself']],
  irritation:[['有点不满','烦躁不耐','愤怒难抑'], ['a little displeased','irritated and impatient','struggling to contain your anger']],
  anxiety:   [['有些挂心','忧心忡忡','方寸大乱'], ['a little concerned','full of worry','overwhelmed by anxiety']],
  shyness:   [['有些局促','害羞脸红','羞赧难抑'], ['a little self-conscious','blushing with shyness','overcome with shyness']],
};

export const EMOTION_AXES = Object.freeze(Object.keys(emotionWords));
export function activeEmotions(values = {}, lang = 'zh') {
  return EMOTION_AXES.flatMap(key => {
    const value = values?.[key];
    if (!Number.isFinite(value) || value < 0.05) return [];
    const strength = Math.min(value, 1);
    const tier = strength < 0.30 ? 1 : strength < 0.65 ? 2 : 3;
    const labels = { zh: emotionWords[key][0][tier-1], en: emotionWords[key][1][tier-1] };
    return [{ key, strength, tier, label: labels[lang], labels }];
  }).sort((a, b) => b.strength - a.strength);
}

const moodWords = {
  warm_lively: ['明朗轻快','bright and lively'], calm_positive: ['平和愉悦','calm and content'],
  neutral: ['平静稳定','calm and steady'], low_quiet: ['有些低落','somewhat low'],
  // Keep the existing deepest cool key for older StageReader clients.
  tense_uneasy: ['明显低沉','distinctly downcast'], reflective_mixed: ['思绪交织','mixed feelings'],
};

export function moodBaseKey(mood) {
  const v = mood?.valence ?? 0;
  return v >= 0.45 ? 'warm_lively' : v >= 0.15 ? 'calm_positive'
    : v <= -0.45 ? 'tense_uneasy' : v <= -0.15 ? 'low_quiet' : 'neutral';
}
export function moodSemanticKey(mood, emotions = {}) {
  const pos = (emotions.joy ?? 0) + (emotions.warmth ?? 0);
  const neg = (emotions.sadness ?? 0) + (emotions.selfBlame ?? 0) + (emotions.irritation ?? 0) + (emotions.anxiety ?? 0);
  return pos >= 0.22 && neg >= 0.22 ? 'reflective_mixed' : moodBaseKey(mood);
}
export function moodLabels(key) {
  const [zh,en] = moodWords[key] ?? moodWords.neutral;
  return { zh,en };
}

const relations = {
  affection: [[25,'distant','有些疏远','distant'],[55,'familiar','渐感熟悉','familiar'],[80,'warm','心生亲近','fond'],[101,'deep','情意深厚','deeply affectionate']],
  intimacy: [[20,'guarded','仍有防备','guarded'],[45,'opening','逐渐敞开','starting to open up'],[75,'close','相处亲密','close'],[101,'trusted_close','亲密无间','very close']],
  trust: [[30,'cautious','尚有疑虑','wary'],[60,'steady','信任平稳','steady'],[85,'reliable','觉得可靠','confident in the other person'],[101,'firm','信任坚定','unwavering']],
};
function relationBand(axis, value) {
  const bands = relations[axis] ?? relations.trust;
  return bands.find(([upper]) => (value ?? 50) < upper) ?? bands.at(-1);
}
export const relationSemanticKey = (axis, value) => relationBand(axis,value)[1];
export const relationLabel = (axis, value, lang) => relationBand(axis,value)[lang === 'en' ? 3 : 2];

export function observationTone(mood, emotions, lang) {
  const active = activeEmotions(emotions, lang);
  const baseKey = moodBaseKey(mood), key = moodSemanticKey(mood, emotions);
  const labels = moodLabels(key), first = active[0];
  return {
    mood: { key, baseKey, label: labels[lang], valence: mood?.valence ?? 0, arousal: mood?.arousal ?? 0.25 },
    // Preserve the legacy top-three list. Full detail is additive.
    emotions: active.slice(0,3), activeEmotions: active,
    primaryBadge: first ? { source:'emotion', key:first.key, tier:first.tier, label:first.label, labels:first.labels }
      : { source:'mood', key:baseKey, tier:null, label:moodLabels(baseKey)[lang], labels:moodLabels(baseKey) },
  };
}
