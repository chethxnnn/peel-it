import type { NetCall } from '../netmode/types';

/**
 * GraphQL and RPC decoding (pure, v1.0). Turns "POST /graphql" into
 * "query SearchProducts" with its variables, and flags other RPC shapes
 * (JSON-RPC, gRPC-web, Next.js server actions, React Server Components)
 * so the reader knows what kind of API it is looking at.
 */

export interface GraphqlOp {
  type: 'query' | 'mutation' | 'subscription' | 'persisted';
  name: string;
  variables: unknown;
  /** sha256 of a persisted query, when the client sends only the hash. */
  hash: string | null;
  /** The query text, when sent (capped). */
  query: string | null;
}

function parseOp(obj: Record<string, unknown>): GraphqlOp | null {
  const query = typeof obj['query'] === 'string' ? (obj['query'] as string) : null;
  const ext = obj['extensions'] as { persistedQuery?: { sha256Hash?: string } } | undefined;
  const hash = ext?.persistedQuery?.sha256Hash ?? null;
  if (query === null && hash === null) return null;
  let type: GraphqlOp['type'] = query === null ? 'persisted' : 'query';
  let name = typeof obj['operationName'] === 'string' ? (obj['operationName'] as string) : '';
  if (query !== null) {
    const m = /^\s*(query|mutation|subscription)\b\s*([A-Za-z_][A-Za-z0-9_]*)?/.exec(query.replace(/#[^\n]*\n/g, ''));
    if (m) {
      type = m[1] as GraphqlOp['type'];
      if (!name && m[2]) name = m[2];
    }
    if (!name) {
      const f = /\{\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(query);
      name = f?.[1] ?? 'anonymous';
    }
  }
  return {
    type,
    name: name || 'anonymous',
    variables: obj['variables'] ?? null,
    hash,
    query: query === null ? null : query.slice(0, 4000),
  };
}

export function decodeGraphql(call: NetCall): GraphqlOp | null {
  const looksGql = /graphql|\/gql\b|\/api\/graphql/i.test(call.url) || (call.mimeType ?? '').includes('graphql');
  if (call.method === 'GET') {
    try {
      const u = new URL(call.url);
      const q = u.searchParams.get('query');
      const ext = u.searchParams.get('extensions');
      if (q === null && ext === null) return null;
      const obj: Record<string, unknown> = { query: q ?? undefined, operationName: u.searchParams.get('operationName') ?? undefined };
      try {
        if (ext) obj['extensions'] = JSON.parse(ext);
        const vars = u.searchParams.get('variables');
        if (vars) obj['variables'] = JSON.parse(vars);
      } catch {
        // keep what parsed
      }
      return parseOp(obj);
    } catch {
      return null;
    }
  }
  const body = call.requestBody?.trim();
  if (!body || (!body.startsWith('{') && !body.startsWith('['))) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (first === null || typeof first !== 'object') return null;
    const op = parseOp(first as Record<string, unknown>);
    if (op === null) return null;
    if (!looksGql && op.query === null && op.hash === null) return null;
    if (Array.isArray(parsed) && parsed.length > 1) op.name = `${op.name} (+${parsed.length - 1} batched)`;
    return op;
  } catch {
    return null;
  }
}

export type RpcKind = 'graphql' | 'json-rpc' | 'grpc-web' | 'server-action' | 'rsc' | 'rest' | 'other';

export function rpcKind(call: NetCall): RpcKind {
  if (decodeGraphql(call)) return 'graphql';
  const mime = (call.mimeType ?? '').toLowerCase();
  const reqType = (call.requestHeaders.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '').toLowerCase();
  if (mime.includes('grpc') || reqType.includes('grpc')) return 'grpc-web';
  if (call.requestHeaders.some(([k]) => k.toLowerCase() === 'next-action')) return 'server-action';
  if (call.requestHeaders.some(([k]) => k.toLowerCase() === 'rsc') || mime.includes('text/x-component')) return 'rsc';
  const body = call.requestBody?.trim() ?? '';
  if (body.startsWith('{') && /"jsonrpc"\s*:\s*"2\.0"/.test(body)) return 'json-rpc';
  if (['XHR', 'Fetch'].includes(call.type)) return 'rest';
  return 'other';
}
