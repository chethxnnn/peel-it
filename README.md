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

> **Status: Step 3 of the build - the template engine.** Drag a region,
> press **Peel it**, and Peel It captures the full evidence pack for
> that region and generates the actual Magic MD from it. The MD
> downloads as the primary artifact, with `evidence.json` and the
> screenshot crop beside it. The side-panel history is Step 4 and is
> not in this build yet (see "What this build does not do").

## Load it (unpacked)

```sh
npm install
npm run build        # produces dist/
```

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the **`dist/`** folder of this repo.
4. Pin "Peel It" from the extensions menu so the icon is visible.

## Use Step 3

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

The card shows one single line while the pipeline runs:
**"Writing your MD file..."**. When it finishes, the line reports the
result ("Captured - MD file saved.", or the honest partial variant
"Captured - partial MD saved."). Three files download:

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
- `peel-evidence-<timestamp>.json` - the full Evidence object the MD
  was generated from.
- `peel-screenshot-<timestamp>.png` - the screenshot crop of your
  selection (absent if the screenshot stage failed; the evidence JSON
  says so in its `warnings`).

Together the three files are the Evidence Pack the MD refers to.
Dismiss the overlay with **Esc** or a click outside the selection.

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
  and downloads it with the evidence JSON and the screenshot.

The pipeline is failure-honest: each stage is guarded, a failed stage
records a warning in the evidence, and the card's result line says
"partial" when anything degraded.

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

## What this build does NOT do (honest list)

- **No side-panel history yet.** Jobs are stored in session storage
  but the panel still shows the Step 1 placeholder line. Step 4
  renders the history and the expandable result.
- **The network summary is an approximation, not a HAR.** It comes
  from Performance resource timing: request methods, status codes,
  headers and WebSocket handshakes are not visible there. The JSON
  carries this caveat in `networkSummary.note`.
- **Cross-origin bundles can refuse the recipe fetch.** CORS or a
  host's fetch policy can block individual files; each failure is
  listed in `recipeReport.failedFiles` and in `warnings`, and the
  affected recipes degrade to bounded negatives over whatever was
  fetched - they are never presented as proof of absence.
- **Selection kind is "region" only.** Element-pick captures arrive
  with the Step 4 UI work.
- **No Bridge, no auto-delivery, no REA bootstrap.** All later steps.

## Develop

```sh
npm run dev     # Vite watch build (reload the extension to pick up changes)
npm test        # Vitest - pure-module unit tests (82 tests)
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
  sidepanel/                     side panel page (placeholder status line)
tests/                           geometry, visual-spec, intent, recipes, redact,
                                 assemble, storage-mask, generate (golden)
scripts/make_icons.mjs           icon generator (pure Node, no dependencies)
```

## Roadmap (one line each)

Step 4 - side panel: single-line progress, expandable result with
the generated MD and a copy action, session-only history. Later -
drop-in packs for projects, one-click delivery to a local agent.
