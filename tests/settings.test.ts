import { describe, expect, it } from 'vitest';
import { DEFAULTS, isBlockedHost, modesForRoles, normalizeSettings, presetsForRoles, resolveTheme } from '../src/shared/settings';
import { buildFileName, buildPath, safeSegment } from '../src/shared/output';

describe('settings', () => {
  it('falls back to defaults for junk', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULTS);
    expect(normalizeSettings('x')).toEqual(DEFAULTS);
  });
  it('keeps valid values and drops invalid ones', () => {
    const s = normalizeSettings({ theme: 'dark', delivery: 'nope', fontSize: 15, glass: false, modes: ['debug', 'bogus', 'debug', 'peel'], roles: ['qa', 'x'], version: 2 });
    expect(s.theme).toBe('dark');
    expect(s.delivery).toBe('auto');
    expect(s.fontSize).toBe(15);
    expect(s.glass).toBe(false);
    expect(s.modes).toEqual(['debug', 'peel']);
    expect(s.roles).toEqual(['qa']);
  });
  it('moves v1 settings to the three front-door modes', () => {
    const s = normalizeSettings({ modes: ['peel', 'network', 'debug', 'combined', 'design', 'raw', 'learn'] });
    expect(s.modes).toEqual(['peel', 'record', 'design', 'raw']);
    expect(s.version).toBe(2);
  });
  it('maps roles to modes and presets', () => {
    expect(modesForRoles(['qa'])[0]).toBe('record');
    expect(modesForRoles(['designer'])[0]).toBe('design');
    expect(modesForRoles([])).toEqual(['peel', 'record', 'design']);
    expect(presetsForRoles(['reverse']).netScope).toBe('api');
    expect(presetsForRoles(['reverse']).extras).toContain('openapi');
  });
  it('resolves system theme', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('midnight', false)).toBe('midnight');
  });
  it('matches blocked hosts and parents', () => {
    expect(isBlockedHost('www.bank.com', ['bank.com'])).toBe(true);
    expect(isBlockedHost('app.bank.com', ['bank.com'])).toBe(true);
    expect(isBlockedHost('notbank.com', ['bank.com'])).toBe(false);
  });
});

describe('output names', () => {
  const d = new Date(2026, 11, 9, 8, 5, 3);
  it('fills the pattern', () => {
    expect(buildFileName('{site}_{component}_{mode}_{date}', { site: 'stripe.com', component: 'nav', mode: 'peel', date: d }, 'md')).toBe('stripe.com_nav_peel_2026-12-09.md');
  });
  it('collapses empty tokens', () => {
    expect(buildFileName('{site}_{component}_{mode}', { site: 'a.com', mode: 'debug', date: d }, '.md')).toBe('a.com_debug.md');
  });
  it('sanitises and joins paths', () => {
    expect(safeSegment('a/b:c*?')).toBe('a-b-c');
    expect(buildPath('Peel It/{site}', 'x.com', 'f.md')).toBe('Peel It/x.com/f.md');
    expect(buildPath('../evil//', 'x', 'f.md')).toBe('evil/f.md');
    expect(buildPath('', 'x', 'f.md')).toBe('f.md');
  });
});
