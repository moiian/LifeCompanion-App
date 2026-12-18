// A past replyer prompt put transport metadata in assistant examples. Strip only
// that exact leading envelope; ordinary brackets, code, and user text stay intact.
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const timestamp = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})';
const envelope = new RegExp('^\\[msg_id=' + uuid + ' ' + timestamp + '(?: (?:reply_target|quote)=' + uuid + ')?\\]\\r?\\n', 'i');

export const BUBBLE_MARKER = '<<<BUBBLE>>>';
const BUBBLE_LINE = /^[ \t]*<<<BUBBLE>>>[ \t]*$/i;
const BUBBLE_INLINE = /[ \t]*<<<BUBBLE>>>[ \t]*/gi;
const BUBBLE_TRAILING_PARTIAL = /\s*<<<(?:B(?:U(?:B(?:B(?:L(?:E>{0,2})?)?)?)?)?)?\s*$/i;
const THINK_BLOCK = /<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>\s*/gi;
const UNCLOSED_THINK = /<(?:think|thinking)>[\s\S]*$/i;
const CODE_FENCE = /^\s*(?:```|~~~)/m;

function stripInternalMarkers(value, { preserveCode = false } = {}) {
  let cleaned = companionReplyText(String(value ?? ''));
  cleaned = cleaned.replace(THINK_BLOCK, '').replace(UNCLOSED_THINK, '');
  if (!preserveCode) {
    cleaned = cleaned.replace(BUBBLE_INLINE, '\n').replace(BUBBLE_TRAILING_PARTIAL, '');
  } else {
    let fenced = false;
    cleaned = cleaned.split('\n').map(line => {
      if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; return line; }
      if (fenced) return line;
      return line.replace(BUBBLE_INLINE, '').replace(BUBBLE_TRAILING_PARTIAL, '');
    }).join('\n');
  }
  return cleaned.replace(/\n{3,}/g, '\n\n').trim();
}

export function parseReplyBubbles(text, { allowMultiple = true, maxBubbles = 5, maxTotalChars = 600 } = {}) {
  const normalized = companionReplyText(String(text ?? ''))
    .replace(THINK_BLOCK, '')
    .replace(UNCLOSED_THINK, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!normalized) return [];
  const hasCodeFence = CODE_FENCE.test(normalized);
  const structured = /(?:^\s*(?:#{1,6}\s|[-+*•]\s|\d+[.)、]\s*|>(?!>)|[-=_*]{3,}\s*$)|\||\x60)/m.test(normalized)
    || /^(?: {4}|\t)\S/m.test(String(text));
  if (!allowMultiple || structured || hasCodeFence || normalized.length > maxTotalChars) {
    const single = stripInternalMarkers(normalized, { preserveCode: hasCodeFence });
    return single ? [single] : [];
  }
  const lines = normalized.split('\n');
  const hasSeparator = lines.some(line => BUBBLE_LINE.test(line));
  if (!hasSeparator) {
    // Blank lines count only in short, unstructured chat. Never reinterpret
    // partial control sequences or wrap ordinary single line breaks.
    if (normalized.length <= 320 && !/<<<|>>>/.test(normalized)) {
      const paragraphs = normalized.split(/\n(?:[ \t]*\n)+/).map(s => s.trim());
      if (paragraphs.length >= 2 && paragraphs.length <= Math.min(4, maxBubbles)
          && paragraphs.every(s => s && s.length <= 120 && !s.includes('\n'))) return paragraphs;
    }
    const single = stripInternalMarkers(normalized);
    return single ? [single] : [];
  }
  const segments = [];
  let current = [];
  for (const line of lines) {
    if (BUBBLE_LINE.test(line)) {
      const segment = stripInternalMarkers(current.join('\n'));
      if (segment) segments.push(segment);
      current = [];
    } else {
      current.push(line);
    }
  }
  const tail = stripInternalMarkers(current.join('\n'));
  if (tail) segments.push(tail);
  if (!segments.length) {
    const fallback = stripInternalMarkers(normalized);
    return fallback ? [fallback] : [];
  }
  const limit = Math.max(1, Math.floor(maxBubbles));
  if (segments.length <= limit) return segments;
  return [...segments.slice(0, limit - 1), segments.slice(limit - 1).join('\n\n')];
}

export function companionReplyText(text) {
  return typeof text === 'string' ? text.replace(envelope, '') : text;
}
export function companionVisibleMessage(message) {
  return message?.role === 'assistant' && typeof message.text === 'string'
    ? { ...message, text: companionReplyText(message.text) } : message;
}
