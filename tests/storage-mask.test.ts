import { describe, expect, it } from 'vitest';
import { maskStorageKey } from '../src/capture/storage-mask';

describe('maskStorageKey', () => {
  it('masks the token segment of the Amazon csa-ctoken key', () => {
    expect(maskStorageKey('csa-ctoken-C40QS6ZKX5K9M8M2WX1N')).toBe(
      'csa-ctoken-C40Q...',
    );
  });

  it('masks a long segment after an underscore separator', () => {
    expect(maskStorageKey('session_X9K2PQRSTUVWXYZABC')).toBe('session_X9K2...');
  });

  it('masks a long segment after a colon separator', () => {
    expect(maskStorageKey('auth:abcdef0123456789')).toBe('auth:abcd...');
  });

  it('masks a whole key that is one long mixed alphanumeric blob', () => {
    expect(maskStorageKey('K7x9Q2wZ8vN4mB6cX3pL5sD1fG0h')).toBe('K7x9...');
  });

  it('leaves ordinary short keys untouched', () => {
    expect(maskStorageKey('session-id')).toBe('session-id');
    expect(maskStorageKey('theme')).toBe('theme');
    expect(maskStorageKey('user-preferences')).toBe('user-preferences');
  });

  it('leaves a long all-letter key untouched (not mixed, so not an id)', () => {
    expect(maskStorageKey('abcdefghijklmnopqrstuvwxyzabcd')).toBe(
      'abcdefghijklmnopqrstuvwxyzabcd',
    );
  });

  it('leaves a trailing segment shorter than 12 chars untouched', () => {
    expect(maskStorageKey('cart-AB12CD34EF5')).toBe('cart-AB12CD34EF5');
  });

  it('masks a trailing segment of exactly 12 alphanumeric chars', () => {
    expect(maskStorageKey('cart-AB12CD34EF56')).toBe('cart-AB12...');
  });

  it('leaves a trailing segment with non-alphanumeric chars untouched', () => {
    expect(maskStorageKey('foo-bar.bazquxlongname')).toBe('foo-bar.bazquxlongname');
  });

  it('is idempotent: masking a masked key changes nothing', () => {
    const once = maskStorageKey('csa-ctoken-C40QS6ZKX5K9M8M2WX1N');
    expect(maskStorageKey(once)).toBe(once);
    expect(maskStorageKey('csa-ctoken-C40Q...')).toBe('csa-ctoken-C40Q...');
  });
});

// Bare-token keys: the Step 3 sample audit found sessionStorage keys
// that ARE identifiers with no name part at all (a bare 20-char token,
// and 20-char uppercase id keys). Separator-based rules missed them.
describe('maskStorageKey bare-token keys', () => {
  it('masks a bare 20-char token used as the whole key', () => {
    expect(maskStorageKey('X9K2MZZ8QRSTUV4WXYZ1')).toBe('X9K2...');
  });

  it('masks a 20-char uppercase id key', () => {
    expect(maskStorageKey('14Z9GSN3QN964EYYJW6Z')).toBe('14Z9...');
  });

  it('leaves short and descriptive keys alone', () => {
    expect(maskStorageKey('csm-bf')).toBe('csm-bf');
    expect(maskStorageKey('eelsts')).toBe('eelsts');
    expect(maskStorageKey('shopping-cart-items')).toBe('shopping-cart-items');
  });
});
