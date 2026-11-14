export {};

/**
 * Peel It Deep Watch recorder - MAIN world (page realm).
 *
 * This file is bundled on its own and referenced from the manifest
 * with a match pattern that never matches a real page, purely so the
 * built file ships inside the extension package. The service worker
 * reads the built path from its own manifest and registers THIS
 * script dynamically (world MAIN, document_start) for one armed
 * tab's URL when a Deep Watch starts, then unregisters it on stop.
 *
 * It wraps the page's own network surface - fetch, XMLHttpRequest,
 * WebSocket - and the geolocation entry points, appending raw
 * records to window.__peelDeep.records. It does NO shaping: no
 * redaction, no truncation for the MD, no relevance judgement. All
 * shaping happens later, inside the extension, with the tested
 * redaction code, before anything is stored. Raw records never
 * leave the page except through the tokened harvest bridge below.
 *
 * Defensive rules (a guest in someone else's page):
 *   - never throw into page code; every wrapper is try/caught
 *   - always call through to the original and return its result
 *   - read response bodies only via clone(), capped, text only
 *   - record that geolocation was CALLED, never the coordinates
 *   - hard caps on record count and body bytes; stop quietly at cap
 */

interface RawRecord {
  kind: string;
  atMs: number;
  [key: string]: unknown;
}

interface PeelDeepState {
  token: string;
  installedAtMs: number;
  records: RawRecord[];
  capped: boolean;
}

declare global {
  interface Window {
    __peelDeep?: PeelDeepState;
  }
}

const MAX_RECORDS = 600;
const MAX_RAW_BODY = 65536;

(function installPeelDeepRecorder(): void {
  try {
    // The arm token arrives over the DOM (data attribute set by the
    // isolated boot script) or over the token message below. The
    // recorder installs regardless: the token gates only the harvest,
    // never the recording. (A MAIN-world bridge can be read by the
    // page by construction; the extension cross-checks harvested
    // calls against its own webRequest baseline and the format tags
    // deep evidence as page-instrumented. See deep/shape.ts.)
    const domToken = document.documentElement?.dataset?.peelToken;
    if (window.__peelDeep && domToken && window.__peelDeep.token === domToken) return;

    const state: PeelDeepState = {
      token: typeof domToken === 'string' ? domToken : '',
      installedAtMs: performance.now(),
      records: [],
      capped: false,
    };
    window.__peelDeep = state;

    const push = (record: RawRecord): void => {
      if (state.records.length >= MAX_RECORDS) {
        state.capped = true;
        return;
      }
      state.records.push(record);
    };

    const now = (): number => Math.round(performance.now());
    const stackTop = (): string => {
      try {
        return new Error().stack ?? '';
      } catch {
        return '';
      }
    };
    const bodyText = (value: unknown): string | null => {
      try {
        if (typeof value === 'string') return value.slice(0, MAX_RAW_BODY);
        if (value instanceof URLSearchParams) return value.toString().slice(0, MAX_RAW_BODY);
        if (value instanceof FormData) {
          const parts: string[] = [];
          value.forEach((v, k) => parts.push(`${k}=${typeof v === 'string' ? v : '[file]'}`));
          return parts.join('&').slice(0, MAX_RAW_BODY);
        }
        return null;
      } catch {
        return null;
      }
    };

    push({ kind: 'recorder-installed', atMs: now(), href: window.location.href });

    // -- fetch -------------------------------------------------------
    try {
      const originalFetch = window.fetch;
      if (typeof originalFetch === 'function') {
        window.fetch = function wrappedFetch(this: unknown, ...args: unknown[]): Promise<Response> {
          const started = now();
          const stack = stackTop();
          let method = 'GET';
          let url = '';
          let reqBody: string | null = null;
          try {
            const input = args[0] as Request | string | URL;
            const init = (args[1] ?? {}) as RequestInit;
            if (typeof input === 'string' || input instanceof URL) url = String(input);
            else if (input instanceof Request) {
              url = input.url;
              method = input.method || method;
            }
            if (typeof init.method === 'string') method = init.method;
            reqBody = bodyText(init.body ?? (input instanceof Request ? null : null));
          } catch {
            /* record what we have */
          }
          let result: Promise<Response>;
          try {
            result = (originalFetch as (...a: unknown[]) => Promise<Response>).apply(this, args);
          } catch (error) {
            push({ kind: 'fetch', atMs: started, method, url, status: null, durationMs: 0, requestBody: reqBody, responseBody: null, stack });
            throw error;
          }
          return result.then(
            (response) => {
              let responseBody: string | null = null;
              try {
                const type = response.headers.get('content-type') ?? '';
                if (/json|text|xml|html|javascript/.test(type)) {
                  response
                    .clone()
                    .text()
                    .then((text) => {
                      responseBody = text.slice(0, MAX_RAW_BODY);
                      push({ kind: 'fetch', atMs: started, method, url, status: response.status, durationMs: now() - started, requestBody: reqBody, responseBody, stack });
                    })
                    .catch(() => {
                      push({ kind: 'fetch', atMs: started, method, url, status: response.status, durationMs: now() - started, requestBody: reqBody, responseBody: null, stack });
                    });
                  return response;
                }
              } catch {
                /* fall through to the plain push */
              }
              push({ kind: 'fetch', atMs: started, method, url, status: response.status, durationMs: now() - started, requestBody: reqBody, responseBody, stack });
              return response;
            },
            (error) => {
              push({ kind: 'fetch', atMs: started, method, url, status: null, durationMs: now() - started, requestBody: reqBody, responseBody: null, stack });
              throw error;
            },
          );
        } as typeof window.fetch;
      }
    } catch {
      /* the page keeps its fetch */
    }

    // -- sendBeacon (telemetry's favourite: no response, fire and forget)
    try {
      const originalBeacon = navigator.sendBeacon?.bind(navigator);
      if (typeof originalBeacon === 'function') {
        navigator.sendBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
          push({
            kind: 'beacon',
            atMs: now(),
            method: 'POST',
            url: String(url),
            status: null,
            durationMs: null,
            requestBody: bodyText(data ?? null),
            responseBody: null,
            stack: stackTop(),
          });
          return originalBeacon(url, data ?? null);
        };
      }
    } catch {
      /* the page keeps its beacons */
    }

    // -- XMLHttpRequest ----------------------------------------------
    try {
      const proto = XMLHttpRequest.prototype;
      const originalOpen = proto.open;
      const originalSend = proto.send;
      proto.open = function opened(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
        (this as unknown as { __peel: unknown }).__peel = {
          method: String(method || 'GET'),
          url: String(url),
          started: now(),
          stack: stackTop(),
        };
        return (originalOpen as (...a: unknown[]) => void).apply(this, [method, url, ...rest]);
      } as typeof proto.open;
      proto.send = function sent(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
        const meta = (this as unknown as { __peel?: { method: string; url: string; started: number; stack: string } }).__peel;
        const reqBody = bodyText(body ?? null);
        this.addEventListener('loadend', () => {
          let responseBody: string | null = null;
          try {
            if (this.responseType === '' || this.responseType === 'text') {
              responseBody = String(this.responseText ?? '').slice(0, MAX_RAW_BODY);
            }
          } catch {
            responseBody = null;
          }
          push({
            kind: 'xhr',
            atMs: meta?.started ?? now(),
            method: meta?.method ?? 'GET',
            url: meta?.url ?? '',
            status: this.status || null,
            durationMs: (meta ? now() - meta.started : null),
            requestBody: reqBody,
            responseBody,
            stack: meta?.stack ?? '',
          });
        });
        return originalSend.call(this, body ?? null);
      } as typeof proto.send;
    } catch {
      /* the page keeps its XHR */
    }

    // -- WebSocket -----------------------------------------------------
    try {
      const OriginalWebSocket = window.WebSocket;
      if (typeof OriginalWebSocket === 'function') {
        const Wrapped = function (url: string | URL, protocols?: string | string[]): WebSocket {
          const socket = new OriginalWebSocket(url, protocols);
          const started = now();
          push({ kind: 'websocket-open', atMs: started, url: String(url) });
          let messages = 0;
          socket.addEventListener('message', (event) => {
            messages += 1;
            if (messages <= 20) {
              push({
                kind: 'websocket-message',
                atMs: now(),
                url: String(url),
                direction: 'received',
                data: typeof event.data === 'string' ? event.data.slice(0, MAX_RAW_BODY) : '[non-text]',
              });
            }
          });
          const originalSend = socket.send.bind(socket);
          socket.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView): void => {
            messages += 1;
            if (messages <= 20) {
              push({
                kind: 'websocket-message',
                atMs: now(),
                url: String(url),
                direction: 'sent',
                data: typeof data === 'string' ? data.slice(0, MAX_RAW_BODY) : '[non-text]',
              });
            }
            return originalSend(data as string);
          };
          return socket;
        } as unknown as typeof window.WebSocket;
        Wrapped.prototype = OriginalWebSocket.prototype;
        window.WebSocket = Wrapped;
      }
    } catch {
      /* the page keeps its WebSocket */
    }

    // -- geolocation (the CALL is recorded, never the coordinates) ----
    try {
      const geo = navigator.geolocation;
      if (geo) {
        const originalGet = geo.getCurrentPosition.bind(geo);
        const originalWatch = geo.watchPosition.bind(geo);
        geo.getCurrentPosition = (success, error, options) => {
          push({ kind: 'geolocation', atMs: now(), method: 'getCurrentPosition' });
          return originalGet(
            (position) => {
              push({ kind: 'geolocation-result', atMs: now(), method: 'getCurrentPosition', outcome: 'success' });
              success(position);
            },
            (err) => {
              push({ kind: 'geolocation-result', atMs: now(), method: 'getCurrentPosition', outcome: `error:${err ? err.code : 'unknown'}` });
              if (error) error(err);
            },
            options,
          );
        };
        geo.watchPosition = (success, error, options) => {
          push({ kind: 'geolocation', atMs: now(), method: 'watchPosition' });
          return originalWatch(success, error, options);
        };
      }
    } catch {
      /* the page keeps its geolocation */
    }

    // -- token + harvest bridge ---------------------------------------
    // The isolated boot script delivers the arm token; the isolated
    // watch controller later asks, with that token, over postMessage
    // and the recorder answers with everything it has. Messages
    // without the token are ignored.
    window.addEventListener('message', (event) => {
      try {
        if (event.source !== window) return;
        const data = event.data as { type?: string; token?: string } | null;
        if (!data || typeof data.token !== 'string') return;
        if (data.type === 'peel:deep-set-token') {
          if (state.token === '') state.token = data.token;
          return;
        }
        if (data.type !== 'peel:deep-harvest') return;
        if (state.token === '' || data.token !== state.token) return;
        const records = state.records.splice(0, state.records.length);
        window.postMessage(
          { type: 'peel:deep-harvest-result', token: state.token, records },
          '*',
        );
      } catch {
        /* nothing to harvest */
      }
    });
  } catch {
    /* a recorder failure must never reach the page */
  }
})();
