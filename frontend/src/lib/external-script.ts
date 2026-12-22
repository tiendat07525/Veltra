// Loads a third-party script once (Turnstile, Google Identity Services). The CSP allows it through
// 'strict-dynamic': a script added by our own (nonced) code. A failed load can be retried.
const loading = new Map<string, Promise<void>>();

export function loadExternalScript(src: string): Promise<void> {
  const existing = loading.get(src);
  if (existing) return existing;
  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading.delete(src);
      reject(new Error(`Không tải được ${new URL(src).host}`));
    };
    document.head.appendChild(script);
  });
  loading.set(src, promise);
  return promise;
}

// Tests only
export function resetExternalScripts() {
  loading.clear();
}
