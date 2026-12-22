// Text for a search that ignores case and Latin accents ("anh" finds "Ánh", and the other way round;
// đ = d). Other scripts keep their marks. Mirrors backend/src/common/accent-insensitive.ts.
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/([a-z])[\u0300-\u036f]+/gi, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/đ/g, 'd');
}

// `text` cut into parts, the ones that match `query` (case and accents ignored) marked, for a
// highlighted search result. Plain strings only: rendered as text, never HTML.
export function highlightParts(text: string, query: string): { text: string; match: boolean }[] {
  const needle = foldText(query.trim());
  if (!needle) return [{ text, match: false }];
  // Fold character by character, remembering where each folded character came from
  const chars = Array.from(text.normalize('NFC'));
  let folded = '';
  const from: number[] = [];
  chars.forEach((ch, i) => {
    const f = foldText(ch);
    for (let k = 0; k < f.length; k++) from.push(i);
    folded += f;
  });
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  let start = folded.indexOf(needle);
  while (start !== -1) {
    const first = from[start];
    const last = from[start + needle.length - 1];
    if (first > at) parts.push({ text: chars.slice(at, first).join(''), match: false });
    parts.push({ text: chars.slice(first, last + 1).join(''), match: true });
    at = last + 1;
    start = folded.indexOf(needle, start + needle.length);
  }
  if (at < chars.length) parts.push({ text: chars.slice(at).join(''), match: false });
  return parts;
}
