/** Header masking for Network mode (pure). */

/** Short, non-reversible fingerprint of a secret so the same value can
 * be followed across calls without being written down (FNV-1a, 32 bit). */
export function fingerprint(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

const SECRET_HEADERS = new Set([
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-amz-security-token',
]);
export function maskHeaders(headers: [string, string][], includeSecrets: boolean): [string, string][] {
  if (includeSecrets) return headers;
  return headers.map(([k, v]) => {
    const key = k.toLowerCase();
    if (!SECRET_HEADERS.has(key)) return [k, v];
    if (key === 'cookie') {
        return [
        k,
        v
          .split(';')
          .map((p) => {
            const i = p.indexOf('=');
            const n = (i < 0 ? p : p.slice(0, i)).trim();
            const val = i < 0 ? '' : p.slice(i + 1).trim();
            return n === '' ? '' : `${n}=<withheld #${fingerprint(val)}>`;
          })
          .filter((x) => x !== '')
          .join('; '),
      ];
    }
    if (key === 'set-cookie') {
      const [pair = '', ...attrs] = v.split(';');
      const name = pair.split('=')[0]?.trim() ?? '';
      const val = pair.slice(pair.indexOf('=') + 1).trim();
      return [k, [`${name}=<withheld #${fingerprint(val)}>`, ...attrs.map((a) => a.trim())].join('; ')];
    }
    const scheme = /^(Bearer|Basic|Token|Digest)\s/i.exec(v)?.[1];
    const secret = scheme ? v.slice(scheme.length).trim() : v;
    return [k, `${scheme ? `${scheme} ` : ''}<withheld: ${v.length} chars #${fingerprint(secret)}>`];
  });
}

