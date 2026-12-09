/**
 * JSON shape inference (pure, v1.0). Every recorded body of an endpoint
 * is merged into one JSON Schema; the schema then prints as TypeScript
 * interfaces or Zod. Small and deterministic on purpose: the same
 * recording always gives the same types.
 */

export interface Schema {
  type?: SchemaType | SchemaType[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: (string | number)[];
  format?: string;
  /** Observed example (first one seen), for docs and OpenAPI. */
  example?: unknown;
  /** How many samples fed this node. */
  samples?: number;
}

export type SchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'object' | 'array';

const MAX_DEPTH = 10;
const MAX_KEYS = 200;

function formatOf(v: string): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return 'date-time';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'date';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return 'uuid';
  if (/^https?:\/\//.test(v)) return 'uri';
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) return 'email';
  return undefined;
}

function typeOf(v: unknown): SchemaType {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'object') return 'object';
  return 'string';
}

function exampleOf(v: unknown): unknown {
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 77)}...` : v;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  return undefined;
}

/** Schema of one value. */
export function schemaOf(v: unknown, depth = 0): Schema {
  const t = typeOf(v);
  const s: Schema = { type: t, samples: 1 };
  const ex = exampleOf(v);
  if (ex !== undefined) s.example = ex;
  if (t === 'string') {
    const f = formatOf(v as string);
    if (f) s.format = f;
  }
  if (depth >= MAX_DEPTH) return s;
  if (t === 'object') {
    s.properties = {};
    const keys = Object.keys(v as object).slice(0, MAX_KEYS);
    for (const k of keys) s.properties[k] = schemaOf((v as Record<string, unknown>)[k], depth + 1);
    s.required = [...keys];
  }
  if (t === 'array') {
    const arr = v as unknown[];
    let items: Schema | undefined;
    for (const x of arr.slice(0, 50)) items = items ? mergeSchema(items, schemaOf(x, depth + 1)) : schemaOf(x, depth + 1);
    if (items) s.items = items;
  }
  return s;
}

function types(s: Schema): SchemaType[] {
  if (s.type === undefined) return [];
  return Array.isArray(s.type) ? s.type : [s.type];
}

/** Merge two schemas: union of types, intersection of required keys. */
export function mergeSchema(a: Schema, b: Schema): Schema {
  let t = [...new Set([...types(a), ...types(b)])];
  if (t.includes('number') && t.includes('integer')) t = t.filter((x) => x !== 'integer');
  const out: Schema = { type: t.length === 1 ? (t[0] as SchemaType) : t.sort(), samples: (a.samples ?? 1) + (b.samples ?? 1) };
  if (a.example !== undefined) out.example = a.example;
  else if (b.example !== undefined) out.example = b.example;
  if (a.format && a.format === b.format) out.format = a.format;
  else if (a.format && !types(b).includes('string')) out.format = a.format;
  else if (b.format && !types(a).includes('string')) out.format = b.format;
  if (a.properties || b.properties) {
    const props: Record<string, Schema> = {};
    const keys = new Set([...Object.keys(a.properties ?? {}), ...Object.keys(b.properties ?? {})]);
    for (const k of keys) {
      const pa = a.properties?.[k];
      const pb = b.properties?.[k];
      props[k] = pa && pb ? mergeSchema(pa, pb) : ((pa ?? pb) as Schema);
    }
    out.properties = props;
    const ra = a.properties ? new Set(a.required ?? []) : null;
    const rb = b.properties ? new Set(b.required ?? []) : null;
    out.required = [...keys].filter((k) => (ra === null || ra.has(k)) && (rb === null || rb.has(k)));
  }
  if (a.items && b.items) out.items = mergeSchema(a.items, b.items);
  else if (a.items) out.items = a.items;
  else if (b.items) out.items = b.items;
  return out;
}

/** Infer one schema from many bodies (strings that may or may not be JSON). */
export function inferFromBodies(bodies: (string | null | undefined)[]): Schema | null {
  let acc: Schema | null = null;
  for (const b of bodies) {
    if (b === null || b === undefined) continue;
    const t = b.trimStart();
    if (!t.startsWith('{') && !t.startsWith('[')) continue;
    try {
      const s = schemaOf(JSON.parse(b));
      acc = acc ? mergeSchema(acc, s) : s;
    } catch {
      // not JSON
    }
  }
  return acc;
}

/** JSON Schema without the private sampling fields (for OpenAPI). */
export function toJsonSchema(s: Schema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const t = types(s);
  if (t.length === 1) out['type'] = t[0];
  else if (t.length > 1) {
    const nonNull = t.filter((x) => x !== 'null');
    if (nonNull.length === 1) {
      out['type'] = nonNull[0];
      out['nullable'] = true;
    } else out['type'] = t;
  }
  if (s.format) out['format'] = s.format;
  if (s.example !== undefined) out['example'] = s.example;
  if (s.properties) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s.properties)) props[k] = toJsonSchema(v);
    out['properties'] = props;
    if (s.required && s.required.length > 0) out['required'] = s.required;
  }
  if (s.items) out['items'] = toJsonSchema(s.items);
  return out;
}

// -- TypeScript -------------------------------------------------------------

export function pascal(text: string): string {
  const words = text
    .replace(/\{[^}]*\}/g, ' ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const name = words.join('') || 'Data';
  return /^[0-9]/.test(name) ? `T${name}` : name;
}

function singular(name: string): string {
  if (/ies$/.test(name)) return name.replace(/ies$/, 'y');
  if (/sses$/.test(name)) return name.replace(/es$/, '');
  if (/s$/.test(name) && !/ss$/.test(name)) return name.replace(/s$/, '');
  return `${name}Item`;
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** TypeScript declarations for a schema: one interface per object shape. */
export function toTypeScript(rootName: string, s: Schema): string {
  const decls: string[] = [];
  const used = new Set<string>();
  const unique = (n: string): string => {
    let name = n;
    let i = 2;
    while (used.has(name)) name = `${n}${i++}`;
    used.add(name);
    return name;
  };
  const tsType = (node: Schema, hint: string): string => {
    const parts = types(node).map((t) => {
      if (t === 'object') {
        if (!node.properties || Object.keys(node.properties).length === 0) return 'Record<string, unknown>';
        const name = unique(pascal(hint));
        const lines = Object.entries(node.properties).map(([k, v]) => {
          const opt = node.required?.includes(k) ? '' : '?';
          const prop = IDENT.test(k) ? k : JSON.stringify(k);
          return `  ${prop}${opt}: ${tsType(v, `${hint} ${k}`)};`;
        });
        decls.push(`export interface ${name} {\n${lines.join('\n')}\n}`);
        return name;
      }
      if (t === 'array') {
        if (!node.items) return 'unknown[]';
        const inner = tsType(node.items, singular(pascal(hint)));
        return /[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`;
      }
      if (t === 'integer' || t === 'number') return 'number';
      return t;
    });
    return parts.length === 0 ? 'unknown' : [...new Set(parts)].join(' | ');
  };
  const top = tsType(s, rootName);
  const rootDecl = pascal(rootName);
  if (top !== rootDecl) decls.push(`export type ${unique(rootDecl)} = ${top};`);
  return decls.join('\n\n');
}

/** Zod schema source for the same shape (for runtime validation). */
export function toZod(s: Schema, indent = ''): string {
  const parts = types(s).map((t) => {
    if (t === 'object') {
      if (!s.properties || Object.keys(s.properties).length === 0) return 'z.record(z.unknown())';
      const inner = Object.entries(s.properties).map(([k, v]) => {
        const prop = IDENT.test(k) ? k : JSON.stringify(k);
        const z = toZod(v, `${indent}  `);
        return `${indent}  ${prop}: ${z}${s.required?.includes(k) ? '' : '.optional()'},`;
      });
      return `z.object({\n${inner.join('\n')}\n${indent}})`;
    }
    if (t === 'array') return `z.array(${s.items ? toZod(s.items, indent) : 'z.unknown()'})`;
    if (t === 'integer') return 'z.number().int()';
    if (t === 'number') return 'z.number()';
    if (t === 'boolean') return 'z.boolean()';
    if (t === 'null') return 'z.null()';
    return 'z.string()';
  });
  if (parts.length === 0) return 'z.unknown()';
  if (parts.length === 1) return parts[0] as string;
  if (parts.length === 2 && parts.includes('z.null()')) return `${parts.find((p) => p !== 'z.null()')}.nullable()`;
  return `z.union([${parts.join(', ')}])`;
}
