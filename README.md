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

> **Status: Step 2 of the build - the capture engine.** Drag a region,
> press **Peel it**, and Peel It captures the full evidence pack for
> that region and downloads it as `evidence.json` plus a screenshot
> crop (the Step 2 test harness). The Magic MD generation itself is
> Step 3 and the side-panel history is Step 4; neither is in this
> build yet (see "What Step 2 does not do").

## Load it (unpacked)

```sh
npm install
npm run build        # produces dist/
```

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the **`dist/`** folder of this repo.
4. Pin "Peel It" from the extensions menu so the icon is visible.

## Use Step 2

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
result ("Captured - evidence saved.", or an honest partial/error
variant). Two files download:

- `peel-evidence-<timestamp>.json` - the full Evidence object.
- `peel-screenshot-<timestamp>.png` - the screenshot crop of your
  selection (absent if the screenshot stage failed; the evidence JSON
  says so in its `warnings`).

Open the JSON and check it against the format: `note` and
`intentProfile` (section 1), then `captureFacts`, `visualSpec`,
`domDigest`, `styleSummary`, `scriptInventory`, `networkSummary`,
`storageHints` and `recipeReport` (sections 2.1 to 2.8). Dismiss the
overlay with **Esc** or a click outside the selection.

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
  clears it), then downloaded as the Step 2 test harness output.

The pipeline is failure-honest: each stage is guarded, a failed stage
records a warning in the evidence, and the card's result line says
"partial" when anything degraded.

## What Step 2 does NOT do (honest list)

- **No Magic MD yet.** Step 3 turns this Evidence object into the
  actual MD file. The two downloads are a test harness so the capture
  can be verified today; Steps 3 and 4 replace this delivery path.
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
  with the Step 3/4 UI work.
- **No Bridge, no auto-delivery, no REA bootstrap.** All later steps.

## Develop

```sh
npm run dev     # Vite watch build (reload the extension to pick up changes)
npm test        # Vitest - pure-module unit tests (45 tests)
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
  capture/intent.ts              section 1.2 intent classifier (pure) - unit-tested
  capture/assemble.ts            C9 Evidence assembly (pure) - unit-tested
  design/tokens.css              the design system, one source of truth
  shared/evidence.ts             the Evidence type (maps to MD sections 1 + 2)
  shared/messages.ts             worker <-> content message contract + guards
  sidepanel/                     side panel page (placeholder status line)
tests/                           geometry, visual-spec, intent, recipes, redact, assemble
scripts/make_icons.py            icon generator (Pillow)
```

## Roadmap (one line each)

Step 3 - template engine generating the Magic MD (format FINAL) from
the Evidence object, with golden-file diff tests. Step 4 - side panel:
single-line progress, expandable result, session-only history. Later -
drop-in packs for projects, one-click delivery to a local agent.
