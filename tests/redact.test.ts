import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/capture/redact';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c';

describe('redactSecrets', () => {
  it('masks JWTs', () => {
    const out = redactSecrets(`const key = "${JWT}";`);
    expect(out).not.toContain(JWT);
    expect(out).toContain('[redacted:jwt]');
  });

  it('masks Bearer tokens', () => {
    const out = redactSecrets('Authorization: Bearer abc123def456ghi789');
    expect(out).toContain('Bearer [redacted]');
    expect(out).not.toContain('abc123def456ghi789');
  });

  it('masks quoted secret assignments but keeps the key name', () => {
    const out = redactSecrets('api_key: "sk-live-987654321"');
    expect(out).toContain('api_key');
    expect(out).toContain('[redacted]');
    expect(out).not.toContain('sk-live-987654321');
  });

  it('masks long hex runs', () => {
    const out = redactSecrets('hash = "0123456789abcdef0123456789abcdef01234567"');
    expect(out).toContain('[redacted:hex]');
    expect(out).not.toContain('0123456789abcdef0123456789abcdef01234567');
  });

  it('leaves ordinary code untouched', () => {
    const code =
      'const total = items.reduce((sum, item) => sum + item.price, 0); render(total);';
    expect(redactSecrets(code)).toBe(code);
  });

  it('does not mangle framework markers near a secret', () => {
    const out = redactSecrets(
      `createClient("https://demo.supabase.co", "${JWT}")`,
    );
    expect(out).toContain('supabase.co');
    expect(out).toContain('createClient');
    expect(out).not.toContain(JWT);
  });
});
