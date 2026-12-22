// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadExternalScript, resetExternalScripts } from '@/lib/external-script';

// The script element is kept off the document: happy-dom must not fetch it
const capture = () => {
  const added: HTMLScriptElement[] = [];
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T) => {
    added.push(node as unknown as HTMLScriptElement);
    return node;
  });
  return added;
};

afterEach(() => resetExternalScripts());

describe('loadExternalScript', () => {
  it('adds one async script per URL and shares the promise', async () => {
    const added = capture();
    const a = loadExternalScript('https://challenges.cloudflare.com/x.js');
    const b = loadExternalScript('https://challenges.cloudflare.com/x.js');
    expect(a).toBe(b);
    expect(added).toHaveLength(1);
    expect(added[0].src).toBe('https://challenges.cloudflare.com/x.js');
    expect(added[0].async).toBe(true);
    added[0].onload?.(new Event('load'));
    await expect(a).resolves.toBeUndefined();
  });

  it('a failed load rejects and can be retried', async () => {
    const added = capture();
    const first = loadExternalScript('https://accounts.google.com/gsi/client');
    added[0].onerror?.(new Event('error'));
    await expect(first).rejects.toThrow('accounts.google.com');
    const second = loadExternalScript('https://accounts.google.com/gsi/client');
    expect(second).not.toBe(first);
    expect(added).toHaveLength(2);
  });
});
