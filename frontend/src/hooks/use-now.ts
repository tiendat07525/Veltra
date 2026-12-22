import { useEffect, useState } from 'react';

// Date.now(), refreshed every `everyMs` while mounted ("Hoạt động 5 phút trước" moves on by itself)
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
