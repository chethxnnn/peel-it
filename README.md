# Peel It

**Drag-select any region of any website. Peel It writes one Magic MD that
makes any AI explain - or rebuild - how it works.**

You drag a box over the part of a page you're curious about and type a
note ("how does this work?"). Peel It captures the region and generates a
single self-bootstrapping Markdown file (the *Magic MD*, format spec:
`Peel-It-MagicMD-FINAL.md`) that any AI tool can execute - terminal agents
install and run REA for a deep investigation; plain chat tools (including
mobile) follow the REA method embedded in the file over the captured
evidence. Free, open-source, local: no backend, no API key, no account.

> **Status: v1.0.0.** Seven modes on one recorder, a redesigned side panel, Settings, first-run setup and agent integrations. See "What v1.0 adds".

## What v1.0 adds

| Mode | What you do | What you get |
|---|---|---|
| **Peel** | Click an element or drag a region | Magic MD (short by default, full on request) |
| **Network** | Use the page while it records | Network MD: plain-language story, API map with TypeScript shapes, auth and data flow |
| **Debug** | Reproduce the bug, press **Mark bug** | Bug report for AI agents: verdict, ranked causes (measured / likely / possible), console, failed calls with cURL, screenshots, Playwright repro test |
| **Combined** | Record, then **Peel a component** | Master File: the recording, each component, and which calls fed which component (proven by matching values) |
| **Design** | One click on any page | DESIGN.md (Google DESIGN.md spec), SKILL.md, tokens.json, tokens.css, Tailwind preset, palette.png |
| **Raw** | Record | One zip: HAR, OpenAPI 3.1, TypeScript + Zod, Postman, Playwright, JSON, screenshots, every MD |
| **Learn** | Peel anything | A lesson: the concepts it uses, build-it-in-5-steps, exercises |

Also new:

- **Side panel**: mode dock with a spring-animated pill, live card with rolling counters (calls, errors, failed, KB), Mark bug and Stop, an export sheet for every format, API X-ray (each endpoint copyable as fetch() or cURL), session diff (compare two recordings, e.g. staging vs prod), Rebuild check (drop a screenshot of your rebuild to score it against the design tokens), and a Ctrl K command palette. Keys 1-7 switch modes.
- **Settings** (right-click the icon > Options): which modes show and their order, auto-download / ask / keep in panel, folder and file-name pattern, short / full / both, extra files, copy-to-clipboard, five themes (system, light, dark, midnight, high contrast), accent, density, text size, motion, glass, recorder defaults, secret masking, blocked sites, shortcuts, export / import / reset.
- **First-run setup** picks modes and files for your role (builder, learner, designer, API explorer, QA).
- **AI agents**: one click writes Peel It's instructions into a project for Claude Code, Cursor, Codex (AGENTS.md), Windsurf or Copilot, plus the latest DESIGN.md. `mcp/peel-it-mcp.mjs` is a zero-dependency MCP server that lets any MCP client list, search and read your captures (`claude mcp add peel-it -- node mcp/peel-it-mcp.mjs`).
- **Icon** with a live badge while recording (call count, or `!n` errors in Debug).
- **bench/**: a seeded test shop and Playwright end-to-end checks.

Privacy is unchanged: everything runs in the browser; cookie and token values are masked as `<withheld #fingerprint>` unless you opt in. Note for the Web Store listing: `debugger` must stay a required permission (Chrome does not allow it as optional); the listing needs a clear justification for it.

## Load it (unpacked)

```sh
npm install
npm run build        # produces dist/
```

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the **`dist/`** folder of this repo.
4. Pin "Peel It" from the extensions menu so the icon is visible.

## Use Step 4

On any normal web page, do any of:

- Click the **Peel It toolbar icon**, or
- Press **Alt+L** (on Mac, Option+L), or
- Right-click the page and choose **Capture with Peel It**.

The page dims under a spotlight. Drag a rectangle: the selection stays
clear, an amber outline tracks your drag, and a frosted chip shows the
live size in px. Release the mouse and the note card appears beside the
selection. Type a note if you have a question (it is optional - with no
note, the capture is classified DEFAULT, the full analysis), then press
**Peel it** (or Enter).

The moment you press **Peel it**, the card disappears - the overlay
dismisses itself exactly as if you had pressed Esc, and the capture
continues headlessly in the page's content script, handing to the
service worker as usual. Nothing about the pipeline lingers on the
page: all progress and the result live in the side panel (see
"Test the side panel" below). One file downloads:

- `<host>_<component>_<QUESTION>.md` - **the Magic MD itself**, the
  primary artifact (for example
  `amazon.in_navsearch_HOW-DOES-IT-WORK.md`). Open it and check it:
  the capture header names the page and your question, section 1
  quotes your note verbatim and names the selected intent profile,
  and section 2 carries the evidence (2.1 facts, 2.2 Visual Spec,
  2.3 DOM digest, 2.4 styles, 2.5 scripts, 2.6 network, 2.7 storage
  key names with token-shaped segments masked, 2.8 recipe results
  with found excerpts and bounded negatives). No `{{...}}` slot
  should remain unresolved.

The other two artifacts stay in the session job record, one click
away in the panel: `peel-evidence-<timestamp>.json` (the full
Evidence object the MD was generated from) and
`peel-screenshot-<timestamp>.png` (the screenshot crop of your
selection). Together they are the Evidence Pack the MD refers to,
delivered by the panel's "Download evidence pack" button - one peel,
one automatic download (since v0.4.1).
Dismiss the overlay with **Esc** or a click outside the selection.

### Test the side panel

Open the panel three ways: it tries to open by itself the moment a
capture starts; or right-click the **Peel It** toolbar icon and
choose **Open Peel It panel**; or use Chrome's own side panel button
in the toolbar and pick Peel It. Then:

1. Run a capture on any page: drag, then click **Peel it**. The box
   vanishes from the page immediately - nothing stays behind on the
   website. Now open the side panel whenever you like: it shows one
   single line while the pipeline runs, **"Writing your MD file..."** -
   no phase rows, no percentages. The line is there from the first
   moment because the capture writes a small stub record at Go time.
2. When the capture finishes, the line settles into a history entry:
   the component and host, your note, the time, and a status chip
   (**Ready**, or **Partial** when any stage degraded - the entry
   never pretends a partial capture was complete).
3. Click the entry. It expands to the phases that actually ran, with
   their real outcomes: screenshot size, elements measured, bundles
   searched and recipes found, plus the job's warnings verbatim, and
   the actions **Copy MD**, **Download MD again** and
   **Copy evidence JSON**.
4. Restart Chrome and reopen the panel: the history is gone. That is
   by design - history lives only in `chrome.storage.session`, and
   nothing is written to `storage.local` or `storage.sync`.

## What Step 2 does

Everything is extracted at Go time, so closing the tab afterwards
cannot lose the capture:

- **C2 measures + DOM digest.** Every visible element intersecting the
  selection is measured (geometry, computed font/colour, direct text)
  and a pruned DOM subtree is recorded (semantic tags/classes kept,
  depth cap 8, breadth cap 12 per node).
- **C3 Visual Spec.** A pure builder turns the measurements into the
  section 2.2 text: layout and px geometry, an element inventory in
  reading order with verbatim visible text, typography, colours,
  spacing/radii/shadows, visible interactions, surrounding context.
  Deterministic string building - no AI, no guessing.
- **C4 style summary.** Fonts, palette with usage counts, spacing
  scale, radii and shadows aggregated over the region (section 2.4).
- **C5 script inventory.** Every script and stylesheet URL with its
  transfer size where resource timing knows it, plus fingerprints
  (hash + length) of inline scripts (section 2.5).
- **C6 network summary.** Resource-timing entries (origin, path,
  initiator, duration, size) and extracted API origins (section 2.6).
- **C7 storage hints.** localStorage/sessionStorage **key names only**
  (values are never read) and DOM-observable framework markers
  (section 2.7).
- **C1 screenshot.** The service worker photographs the visible tab
  (the overlay hides itself for the shot), and the content script
  crops it to the selection at devicePixelRatio on a canvas.
- **C8 recipe pass.** The worker fetches the page's script bundles
  (caps: 30 files, about 1.5 MB per file, about 6 MB total, 8 s per
  fetch) and runs the REA-5 fingerprint tables over them as data:
  framework/rendering, backend/data/auth, realtime/transport, plus
  simulation probes and API-origin extraction (section 2.8). Hits
  carry a redacted excerpt (max 200 chars; JWTs, bearer tokens,
  secret assignments and long hex/base64 runs are masked). Misses are
  bounded negatives that state how many files and bytes were searched.
  Per-file fetch failures are reported in `warnings`, never hidden.
- **Intent profile.** The note is classified by deterministic keyword
  rules into one of DEFAULT / FUNCTIONALITY / UI-DESIGN / BUILD /
  DEBUG / DATA / LEARN (section 1.2). Empty note means DEFAULT.
- **C9 assembly + persistence.** The typed Evidence object is stored
  in `chrome.storage.session` under a job id (session-only history:
  nothing is written to `storage.local`, and closing the browser
  clears it). Since Step 3 the worker also generates the Magic MD
  from the evidence at save time, stores it inside the job record,
  and downloads it (the evidence JSON and screenshot stay in the job
  record for the panel's on-demand evidence pack download).

The pipeline is failure-honest: each stage is guarded, a failed stage
records a warning in the evidence, and the side panel entry is
chipped "Partial" when anything degraded.

## What Step 3 adds

- **The template engine** (`src/generate/generate.ts`, a pure
  function): Evidence in, Magic MD out, byte-for-byte deterministic.
  The format's static instruction text (the router, the embedded REA
  method, the lane programs, the answer specs) comes **verbatim**
  from the template as data; the engine only replaces the template's
  `{{...}}` slot blocks with generated content: the capture header,
  the note and selected intent profile (section 1), the Context
  Bridge with honest defaults (no project picker exists yet, so the
  destination reads "This chat" and the relationship "Not specified"
  - never an invented project), and the eight evidence sections
  (2.1 to 2.8). A slot the Evidence cannot fill renders an explicit
  honest line ("Not captured", "none recorded"), never a fabrication;
  an unknown slot in the template is a hard error, so format drift
  fails loudly in tests instead of shipping a broken file.
- **The template as data** lives at
  `src/generate/magic-md-template.md`, imported with Vite's `?raw`
  support. **Sync note:** it is a verbatim copy of the canonical
  format file (`Peel-It-MagicMD-FINAL.md`, format FINAL v4). Do not
  edit the format in the repo copy; edits happen in the canonical
  file first, then the copy is re-synced. The only local addition is
  the sync-note comment at the top, which the generator strips.
- **Storage key masking** (`src/capture/storage-mask.ts`): storage
  key names can embed session or client tokens (Amazon's
  `csa-ctoken-...` shape), so token-shaped trailing segments are cut
  to their first 4 characters plus "..." at capture time, and again
  (idempotently) when section 2.7 is rendered.
- **Golden tests** pin the generator: the generated MD's section
  headers must match the template's exactly and in order, the note
  and the found recipe excerpts must survive verbatim, bounded
  negatives must carry their file/byte boundary, the masked storage
  key must appear and the raw one must not, and no slot may remain
  unresolved.
- The generated markdown is also stored inside the session job
  record, ready for the Step 4 panel to display and copy.

## What Step 4 adds

- **The side panel** (`src/sidepanel/`): the user's settled shape.
  One single line, **"Writing your MD file..."**, while a capture is
  in progress - it appears the moment **Peel it** is pressed because
  the content script tells the worker (`peel:job-started`) and the
  worker writes a small stub record; the full job replaces the stub
  at save time. When the capture finishes, the line settles into a
  history entry, newest first.
- **The card ends at Go.** Pressing **Peel it** dismisses the
  overlay immediately (the same removal as Esc); the capture engine
  keeps running headlessly in the content script, which lives on in
  the page after the overlay is gone, and hands to the service
  worker exactly as before. The page shows no progress and no
  result - the panel is the only surface for both.
- **Expandable entries.** Clicking an entry reveals the pipeline
  phases with their real outcomes, derived from the stored record by
  the pure `src/sidepanel/job-view.ts` module: screenshot captured
  or not, elements measured, digest root, resources and requests
  counted, bundles searched (with byte totals) and recipes found,
  and the Magic MD file name. A stage that produced nothing says so
  plainly ("The recipe pass did not run for this capture"), and the
  job's warnings are listed verbatim. Actions per entry: **Copy MD**,
  **Download MD again**, **Copy evidence JSON**.
- **Honest failure states.** A capture whose save fails is marked
  failed (`peel:job-failed`) and listed with its error line instead
  of vanishing. A stub still "capturing" two minutes after it
  started can only mean the tab closed or navigated mid-capture or
  the worker stopped answering, so the panel labels it
  **Interrupted** and says why inside.
- **Session-only, enforced by construction.** The panel reads and
  listens to `chrome.storage.session` only (live updates via
  `chrome.storage.onChanged`, no polling). It never writes job data
  to `storage.local` or `storage.sync`, so Chrome closing clears
  the history with no cleanup code anywhere.

## What Phase 2 adds

- **Static depth, every capture.** The section 2.3 digest carries
  semantic attributes (form `action`/`method`, control `name`/`type`,
  `placeholder`, `aria-label`, `role`, a few `data-*` hooks; the
  `value` attribute is never captured) and flags **dormant
  containers**: empty elements whose id or class names them as mount
  points (attach, suggest, dropdown, popover, results, listbox,
  autocomplete), which page code fills at interaction time.
- **Component recipes in section 2.8.** Beyond the framework tables,
  the recipe pass now searches the bundles for the peeled component's
  own ids and classes - which bundle implements this component, with
  an excerpt - and for suggestion/autocomplete endpoint strings.
- **Deep Watch, per capture.** From a finished capture's panel entry:
  **Deep watch** arms the page and reloads it with a page-world
  recorder live from the first byte (fetch, XHR, WebSocket and
  geolocation calls; coordinates are never recorded), while an
  isolated-world controller records your interaction with the
  component (clicks, input events without values, mutations, visible
  text changes) and the worker keeps an extension-grade webRequest
  baseline (method, URL, status) to cross-check the page-grade
  records. **Stop deep watch** (panel or the on-page chip) shapes
  everything - URLs scrubbed, bodies redacted and truncated, stacks
  cut to top frames, relevance judged against the component's tokens -
  and merges it into the job; the regenerated MD gains sections 2.9
  and 2.10. New permission: `webRequest` (observation only).
- **Redaction fix.** The secret redactor now catches JSON-style
  assignments (`"api_key": "..."`) in response bodies, not only
  JS-style ones.

## Network mode (v0.9.0)

Press **Network** in the side panel (or Alt + Shift + L). A card asks for an
optional filter (`api graphql -analytics /regex/ method:POST type:xhr status:4xx`),
the scope (every request, or API calls only), whether to reload first, and
whether to keep cookie and auth header values (off by default: names kept,
values withheld). While it records, a scanning layer runs over the page and
a pill shows the live count; use the site normally, then press Stop.

Recording uses the Chrome DevTools Protocol (`debugger` permission), the same
source as the DevTools Network tab, so Chrome shows its "started debugging"
bar. Every matching request is kept with request and response headers, the
payload, the complete response body (text bodies are never truncated),
timing phases, initiator stack, redirects, WebSocket frames and server-sent
events. Clicks, typing, submits and the page regions whose content changed
are recorded too, so the file says which action caused each call and where
its data appears on screen (matched by content, not just timing).

Data is kept in IndexedDB; an offscreen page builds the markdown as a Blob,
so the download works at any size. Recordings survive reloads and in-tab
navigation, and end cleanly if the tab closes or the debugging bar is
cancelled.

## What this build does NOT do (honest list)

- **The network summary is an approximation, not a HAR.** It comes
  from Performance resource timing: request methods, status codes,
  headers and WebSocket handshakes are not visible there. The JSON
  carries this caveat in `networkSummary.note`.
- **Cross-origin bundles can refuse the recipe fetch.** CORS or a
  host's fetch policy can block individual files; each failure is
  listed in `recipeReport.failedFiles` and in `warnings`, and the
  affected recipes degrade to bounded negatives over whatever was
  fetched - they are never presented as proof of absence.
- **Viewport only.** A selection is clamped to the visible viewport
  and the page cannot scroll while the overlay is up, so a component
  taller than the window is captured only in part.
- **No Bridge, no auto-delivery, no REA bootstrap.** All later steps.

## Develop

```sh
npm run dev     # Vite watch build (reload the extension to pick up changes)
npm test        # Vitest - pure-module unit tests (191 tests)
npm run build   # typecheck (tsc --noEmit, strict) + production build
```

Layout:

```
manifest.json               source MV3 manifest (CRXJS rewrites it into dist/)
src/
  background/service-worker.ts   activation + screenshot, bundle fetch, storage/downloads
  content/index.ts               per-page toggle owner
  content/overlay.ts             the drag overlay and note card (Shadow DOM)
  content/geometry.ts            pure rect math - unit-tested
  content/overlay.css            overlay styles (shadow-scoped)
  capture/capture.ts             the pipeline orchestrator (C1-C9, content side)
  capture/measure.ts             C2 element measurement over the selection
  capture/dom-digest.ts          C2 pruned DOM subtree + text renderer
  capture/visual-spec.ts         C3 Visual Spec builder (pure) - unit-tested
  capture/style-summary.ts       C4 style/token aggregation (pure)
  capture/page-collect.ts        C5 inventory, C6 network, C7 storage hints
  capture/recipes.ts             C8 REA-5 recipe tables + engine (pure) - unit-tested
  capture/redact.ts              excerpt secret redaction (pure) - unit-tested
  capture/storage-mask.ts        section 2.7 storage key masking (pure) - unit-tested
  capture/intent.ts              section 1.2 intent classifier (pure) - unit-tested
  capture/assemble.ts            C9 Evidence assembly (pure) - unit-tested
  generate/generate.ts           Step 3 template engine (pure) - golden-tested
  generate/magic-md-template.md  the format as data (synced copy, see Step 3 notes)
  design/tokens.css              the design system, one source of truth
  shared/evidence.ts             the Evidence type (maps to MD sections 1 + 2)
  shared/messages.ts             worker <-> content message contract + guards
  sidepanel/index.html           side panel page shell
  sidepanel/main.ts              panel wiring (storage reads, storage.onChanged)
  sidepanel/job-view.ts          panel derivation from job records (pure) - unit-tested
  sidepanel/panel.css            panel styles (tokens from design/tokens.css)
tests/                           geometry, visual-spec, intent, recipes, redact,
                                 assemble, storage-mask, generate (golden), job-view
scripts/make_icons.mjs           icon generator (pure Node, no dependencies)
```

## Roadmap (one line each)

Steps 1-4 are built: overlay, capture engine, Magic MD generation,
and the side panel with its single-line progress, expandable results
and session-only history. Later - drop-in packs for projects,
one-click delivery to a local agent.
