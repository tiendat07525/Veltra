import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

const policy = () => {
  const response = middleware(new NextRequest('http://localhost:3000/auth/login'));
  const csp = response.headers.get('Content-Security-Policy') ?? '';
  return Object.fromEntries(
    csp.split(';').map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values];
    })
  ) as Record<string, string[]>;
};

describe('Content-Security-Policy', () => {
  it('lets only the Turnstile and Google sign-in iframes in', () => {
    expect(policy()['frame-src']).toEqual([
      'https://challenges.cloudflare.com',
      'https://accounts.google.com/gsi/',
    ]);
  });

  it('Google sign-in: its stylesheet and requests, nothing broader', () => {
    const p = policy();
    expect(p['style-src']).toContain('https://accounts.google.com/gsi/style');
    expect(p['connect-src']).toContain('https://accounts.google.com/gsi/');
    expect(p['connect-src']).not.toContain('https://accounts.google.com');
  });

  it('third-party scripts only through strict-dynamic (no host allow-list)', () => {
    const scripts = policy()['script-src'];
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts.some((s) => s.startsWith('https:'))).toBe(false);
    expect(policy()['frame-ancestors']).toEqual(["'none'"]);
  });
});
