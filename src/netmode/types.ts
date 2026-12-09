/**
 * Network mode (v0.9.0): types shared by the service-worker recorder,
 * the on-page scanner, the offscreen exporter and the side panel.
 *
 * A Network session records every request the tab makes (through the
 * Chrome DevTools Protocol, the same source as the DevTools Network
 * tab) together with what the user did on the page and how the page's
 * UI changed, so each call can be tied to the interaction that caused
 * it and the part of the screen that displays its data.
 */

export type NetScope = 'all' | 'api';

/**
 * v1.0: one recorder, several presets.
 *   network   calls + actions + UI changes (v0.9 Network mode)
 *   debug     + console, exceptions, browser log, issues, screenshots at errors
 *   combined  debug streams, linked to a Peel capture (jobId)
 *   raw       everything, nothing filtered, every export
 */
export type SessionMode = 'network' | 'debug' | 'combined' | 'raw';

export interface NetOptions {
  /** The filter exactly as typed ('' = record everything). */
  filter: string;
  scope: NetScope;
  /** Reload first so page-load requests are recorded too. */
  reload: boolean;
  /** Keep cookie / authorization header values (off: masked). */
  includeSecrets: boolean;
  /** v1.0 preset; absent on v0.9 sessions = 'network'. */
  mode?: SessionMode;
  /** Combined mode: the Peel capture this session belongs to. */
  jobId?: string;
  /** Console levels kept: errors + warnings, or everything. */
  consoleLevels?: 'errors' | 'all';
  /** Drop console noise from extensions, ads and analytics into an ignored list. */
  ignoreThirdParty?: boolean;
  /** Strict redaction: also mask token-, email- and card-shaped values in bodies. */
  strict?: boolean;
}

export function sessionMode(o: NetOptions): SessionMode {
  return o.mode ?? 'network';
}

/** Does this mode record the console / error streams? */
export function wantsConsole(mode: SessionMode): boolean {
  return mode !== 'network';
}

export type NetStatus = 'recording' | 'stopping' | 'done' | 'failed';

/** Small record for the panel list (chrome.storage.session). */
export interface NetSessionMeta {
  kind: 'net';
  id: string;
  tabId: number;
  status: NetStatus;
  startedAt: string;
  endedAt: string | null;
  pageUrl: string;
  title: string;
  options: NetOptions;
  counts: { calls: number; ignored: number; bytes: number; interactions: number; uiChanges: number; errors?: number; warnings?: number; failed?: number };
  /** User pressed "Mark bug" at these epoch ms. */
  marks?: { t: number; note: string }[];
  /** v1.0 Combined: components peeled on this tab while it recorded. */
  peels?: { jobId: string; at: number; title: string }[];
  /** Last few calls for the live ticker: "GET 200 /api/x". */
  recent: string[];
  mdFileName: string | null;
  mdBytes: number | null;
  error: string | null;
}

export interface NetInitiator {
  type: string;
  url: string | null;
  line: number | null;
  /** Top call frames "fn (file:line:col)". */
  stack: string[];
  /** v1.0: async parents, innermost first ("Promise.then", "setTimeout", "await"). */
  asyncChain?: string[];
}

export interface NetWsFrame {
  /** Epoch ms. */
  t: number;
  dir: 'sent' | 'received';
  opcode: number;
  data: string;
}

export interface NetSseEvent {
  t: number;
  event: string;
  id: string;
  data: string;
}

/** One request, as complete as the DevTools Network tab shows it. */
export interface NetCall {
  sessionId: string;
  requestId: string;
  /** Order of first sight in the session, from 1. */
  seq: number;
  url: string;
  method: string;
  /** CDP resource type: Document, XHR, Fetch, Script, Stylesheet, Image, WebSocket, EventSource, Ping ... */
  type: string;
  /** Epoch ms when the request started / finished. */
  startedAt: number;
  endedAt: number | null;
  status: number | null;
  statusText: string;
  protocol: string | null;
  remoteAddress: string | null;
  mimeType: string | null;
  requestHeaders: [string, string][];
  responseHeaders: [string, string][];
  requestBody: string | null;
  responseBody: string | null;
  /** True when responseBody holds base64 (binary). */
  responseBase64: boolean;
  /** Why a body is missing or not inlined, in plain words. */
  responseNote: string | null;
  encodedBytes: number | null;
  decodedBytes: number | null;
  cache: string | null;
  /** CDP ResourceTiming phases, ms relative to requestTime. */
  timing: Record<string, number> | null;
  /** Total time and content download, ms. */
  durationMs: number | null;
  initiator: NetInitiator | null;
  redirects: { url: string; status: number; location: string }[];
  failed: string | null;
  /** The document URL the request belonged to. */
  pageUrl: string;
  wsFrames?: NetWsFrame[];
  sse?: NetSseEvent[];
  /** v1.0: the frame or worker that sent it, when not the main page. */
  frame?: string | null;
}

/** v1.0: one console message, exception, browser log entry or issue. */
export interface NetConsole {
  sessionId: string;
  t: number;
  kind: 'console' | 'exception' | 'log' | 'issue';
  /** error | warning | info | log | debug | verbose */
  level: string;
  text: string;
  url: string | null;
  line: number | null;
  column: number | null;
  /** Top frames "fn (file:line:col)". */
  stack: string[];
  /** CDP source: javascript, network, security, violation, intervention, ... */
  source: string;
  /** True when filtered as third-party noise (kept, listed separately). */
  ignored: boolean;
  pageUrl: string;
  /** CDP requestId when the entry names one (failed loads, issues). */
  requestId?: string | null;
}

/** v1.0: a screenshot taken at an error or a bug mark. */
export interface NetShot {
  sessionId: string;
  t: number;
  reason: string;
  dataUrl: string;
}

export interface NetTarget {
  label: string;
  selector: string;
  /** v1.2: a sturdy Playwright locator (test id, id, role + name, label, placeholder), when one is unique. */
  locator?: string | undefined;
  role: string | null;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Scrubbed outerHTML excerpt. */
  html: string;
}

export interface NetInteraction {
  sessionId: string;
  t: number;
  kind: 'click' | 'input' | 'change' | 'submit' | 'key' | 'navigate';
  target: NetTarget | null;
  /** Typed value for inputs (withheld for passwords and card fields). */
  value: string | null;
  /** Key name for key events. */
  key: string | null;
  pageUrl: string;
  /** v1.2: the field's accessible label (inputs only). */
  fieldLabel?: string | undefined;
  /** v1.2: short hash of the typed value, to match it to a write payload without keeping it. */
  valueHash?: string | undefined;
}

/** A part of the page whose content changed (batched mutations). */
export interface NetUiChange {
  sessionId: string;
  t: number;
  label: string;
  selector: string;
  /** Visible text of the changed region (capped). */
  text: string;
  /** Scrubbed outerHTML excerpt of the changed region. */
  html: string;
  pageUrl: string;
  /** v1.2: label/value pairs shown in the region (table headers, "Label: value" layouts, labelled inputs as #hash). */
  pairs?: { label: string; value: string }[] | undefined;
}

/** v1.2: NetUiChange rows with this selector are screen label snapshots, not changes. */
export const LABELS_SELECTOR = '(labels on screen)';

export const NET_INDEX_KEY = 'peel:net:index';
export function netMetaKey(id: string): string {
  return `peel:net:${id}`;
}
export function netActiveKey(tabId: number): string {
  return `peel:net-active:${tabId}`;
}
