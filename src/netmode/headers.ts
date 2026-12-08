/** Header masking for Network mode (pure). */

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
      const names = v.split(';').map((p) => p.split('=')[0]?.trim() ?? '').filter((n) => n !== '');
      return [k, names.map((n) => `${n}=<withheld>`).join('; ')];
    }
    if (key === 'set-cookie') {
      const [pair = '', ...attrs] = v.split(';');
      const name = pair.split('=')[0]?.trim() ?? '';
      return [k, [`${name}=<withheld>`, ...attrs.map((a) => a.trim())].join('; ')];
    }
    const scheme = /^(Bearer|Basic|Token|Digest)\s/i.exec(v)?.[1];
    return [k, `${scheme ? `${scheme} ` : ''}<withheld: ${v.length} chars>`];
  });
}

