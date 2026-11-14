import { describe, expect, it } from 'vitest';
import { redactSecrets, scrubTokenLike } from '../src/capture/redact';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c';

describe('redactSecrets', () => {
  it('masks JSON-style assignments in API bodies', () => {
    const out = redactSecrets('{"api_key": "supersecretvalue", "access_token": "tok123456", "city": "Bengaluru"}');
    expect(out).not.toContain('supersecretvalue');
    expect(out).not.toContain('tok123456');
    expect(out).toContain('Bengaluru');
  });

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

// Regression suite for the Step 3 sample audit (14 Nov 2026): Amazon
// embeds its session token INSIDE telemetry URL paths and uses dashed
// numeric ids as path segments. Query stripping alone did not stop
// those from reaching the generated MD. Fixtures are synthetic
// lookalikes, never real captured identifiers.
describe('scrubTokenLike', () => {
  it('masks a token embedded in a URL path (Amazon telemetry shape)', () => {
    const url =
      'https://fls-eu.example.com/1/batch/1/OP/A21TJRUUN4KGV:522-2166722-6037931:X9K2MZZ8QRSTUV4WXYZ1$uedata=s:abc';
    const out = scrubTokenLike(url);
    expect(out).not.toContain('X9K2MZZ8QRSTUV4WXYZ1');
    expect(out).not.toContain('522-2166722-6037931');
    expect(out).toContain('X9K2...');
    expect(out).toContain('[id]');
  });

  it('leaves ordinary paths and identifiers untouched', () => {
    expect(scrubTokenLike('/images/I/61xJcNKKLXL.js')).toBe('/images/I/61xJcNKKLXL.js');
    expect(scrubTokenLike('/gp/search/ref=sr_1_2')).toBe('/gp/search/ref=sr_1_2');
    expect(scrubTokenLike('internationalizationHelpers')).toBe(
      'internationalizationHelpers',
    );
  });

  it('redactSecrets also scrubs token-like runs', () => {
    expect(redactSecrets('beacon X9K2MZZ8QRSTUV4WXYZ1 sent')).not.toContain(
      'X9K2MZZ8QRSTUV4WXYZ1',
    );
  });
});
