// "Hoạt động X phút trước" from users.lastSeenAt (presence went offline). Display only.

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Older than this: just "Ngoại tuyến"
const SHOW_FOR_MS = 7 * DAY;

// null when unknown, in the future by more than a minute (clock skew) or older than a week
export function formatLastSeen(lastSeenAt: string | null | undefined, now = Date.now()): string | null {
  if (!lastSeenAt) return null;
  const at = Date.parse(lastSeenAt);
  if (Number.isNaN(at)) return null;
  const ago = now - at;
  if (ago < -MIN || ago >= SHOW_FOR_MS) return null;
  if (ago < MIN) return 'Vừa hoạt động';
  if (ago < HOUR) return `Hoạt động ${Math.floor(ago / MIN)} phút trước`;
  if (ago < DAY) return `Hoạt động ${Math.floor(ago / HOUR)} giờ trước`;
  return `Hoạt động ${Math.floor(ago / DAY)} ngày trước`;
}

// The newer of two ISO times (a presence event may be fresher than a list read, or the other way)
export function newestTime(a?: string | null, b?: string | null): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}
