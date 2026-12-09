<!-- TEMPLATE NOTE (stripped by the generator, never in output):
     Peel It capture format v6. Data first, task second, rules last.
     Every {{SLOT}} must be known to src/generate/generate.ts; an unknown
     slot is a hard error there. Keep section numbers 1-5 contiguous and
     the evidence numbering 2.1-2.10 stable (the renderers and the compact
     edition rely on it). -->

# {{PAGE_TITLE_OR_COMPONENT_NAME}} - {{USER_QUESTION_SHORT_OR_"FULL ANALYSIS"}}

- **Page:** {{PAGE_URL}}
- **Captured:** {{CAPTURE_TIMESTAMP_LOCAL}} · viewport {{VIEWPORT_W}}×{{VIEWPORT_H}} · DPR {{DPR}}
- **Selection:** {{SELECTION_KIND: element | region}} · {{SEL_X}},{{SEL_Y}} · {{SEL_W}}×{{SEL_H}} px
- **Made by:** Peel It (capture format 6)

> **For the AI reading this.** Peel It recorded this part of a live web page: what it
> looks like (measured), how it is built (DOM, styles, scripts), and what it talks to
> (network, storage). Section 1 is the question, section 2 is the evidence, section 3
> says what to deliver, section 4 has the working rules. Text in `{{DOUBLE BRACES}}`
> would mean a value was not captured: treat it as unknown, never invent it.

---

## §1 · The question

### 1.1 What the user selected and asked

> **The user's note, verbatim:** "{{USER_NOTE_VERBATIM_OR_EMPTY}}"

- **No note?** Then answer the default question: what is this, how does it work, and
  how would I build it?
- **Selection:** {{SELECTION_KIND}} · {{ELEMENT_TAG}} · {{ELEMENT_LABEL}} (a region
  selection is described in 2.2).

### 1.2 Focus

| Focus | Triggered by | Lean on | Go light on |
|---|---|---|---|
| DEFAULT | no note | everything evenly | - |
| FUNCTIONALITY | "how does it work", logic | 2.5, 2.6, the trace in 3.2 | styling detail |
| UI-DESIGN | look, layout, animation | 2.2 Visual Spec, 2.4 tokens | network depth |
| BUILD | "build this", add to my project | 3.6 blueprint | long explanation |
| DEBUG | broken, failing, bug | console and network evidence | blueprint |
| DATA | data, API, where X comes from | 2.5, 2.6, 2.8 backend rows | visuals |
| LEARN | explain, teach me | 3.5 plain-language story | build detail |

*A focus re-weights the answer; it never removes sections.*

### 1.3 Where the answer is going

- **Destination:** {{DESTINATION: this chat | named project | none yet}}
- **Relationship to the site:** {{RELATIONSHIP: mine | reference | competitor | client}}
- **Destination stack:** {{DESTINATION_STACK_OR_"unknown - ask or detect"}}

---

## §2 · Evidence (recorded by Peel It - facts, not interpretation)

### 2.1 Capture facts
{{CAPTURE_FACTS: url, title, timestamp, viewport, selection geometry, page language}}

### 2.2 Visual Spec - the selection in words and numbers
*Measured from the DOM and computed styles. It travels where a screenshot cannot.*
{{VISUAL_SPEC: layout & px geometry · element inventory in reading order with verbatim
visible text · typography · colours · spacing / radii / shadows · component states ·
visible interactions · surrounding context}}

### 2.3 DOM digest
{{DOM_DIGEST: pruned subtree of the selection, semantic tags/classes kept, depth-capped}}

### 2.4 Styles and tokens
{{STYLE_SUMMARY: fonts in use, colour palette with usage counts, spacing scale, radii,
shadows, breakpoints observed}}

### 2.5 Scripts and assets
{{SCRIPT_INVENTORY: every JS/CSS bundle URL with byte size · asset URLs (models, media)
· inline-script fingerprints}}

### 2.6 Network
{{NETWORK_SUMMARY: requests observed during capture window - method, origin, path,
status, content-type · API origins extracted · websocket endpoints if any · redacted}}

### 2.7 Storage and state
{{STORAGE_HINTS: storage key NAMES only (never values) · global variables detected ·
framework roots present in the page}}

### 2.8 What the bundles contain (searched at capture time)
*Peel It downloaded the bundles in 2.5 and searched them for known markers (framework,
backend, auth, realtime, seeded data). Each row: marker · result · short excerpt. A NOT
FOUND row states what was searched; it is a bounded negative, not proof of absence.*
{{RECIPE_RESULTS_TABLE: framework hits · backend/auth hits · realtime/transport hits ·
simulation-check probes (seed/sample markers, placement logic) · API origins extracted
from bundle text · per-row excerpts ≤ 200 chars · search boundaries for negatives}}

### 2.9 Live calls (only when a Deep Watch ran)
*Recorded from a reload with instrumentation on, while the user used the component.
For that window this outranks 2.6: real calls with bodies and call stacks.*
{{DEEP_WATCH_CALLS: watch window + channels + coverage note - component-matched
calls table (at ms, channel, method, URL, status) - per-call detail for matched
calls (duration, request body, response body, call stack top) - totals}}

### 2.10 Live interaction (only when a Deep Watch ran)
*What the user did to the component and what the page did back. Input values are never
recorded.*
{{DEEP_WATCH_EVENTS: runtime events table (at ms, kind, detail) - interaction
counts - visible text changes - component HTML before/after excerpts}}

---

## §3 · What to deliver

### 3.1 Verdict first (5 lines at most, plain words)
What this is · how it works at the top level · the one surprising truth, if any · what
your tools limited · where the detail is below. On mobile this can be the whole first
reply.

### 3.2 How it works
The flow: input → processing → state and data → what renders. Tie each step to the
evidence (2.x) it stands on. If a step has no evidence, mark it unknown instead of
narrating over it.

### 3.3 Evidence table
| Claim | Tag | Stands on |
|---|---|---|
| … | VERIFIED / OBSERVED / INFERENCE | 2.x section, file + excerpt |

### 3.4 The user's question, answered directly
Restate "{{USER_NOTE}}" and answer it in its own terms before anything general.

### 3.5 Explain it like a friend (always, unless the user only wants code)
Plain words; translate each technical term once; tell it as a story (what you see →
what happens underneath → why it was built that way). Close with **the one thing most
people get wrong about this**, usually the part that looks like magic but is simple.

### 3.6 Rebuild blueprint (when the focus is BUILD or the user asks)
Components, data model (fields seen in evidence vs fields you assume, kept apart),
state flow, and the simplest stack that reproduces the behaviour in the destination
stack (1.3). Build the smallest end-to-end slice first and compare it with the Visual
Spec. Before editing a user's project, list the files you will change and create; keep
it small, and never touch their data layer unless asked.

### 3.7 Unknowns and confidence (never omit)
Each open question, why it is unknown (server-side, not captured, redacted, your tools),
and what would settle it. Then one line: what this answer is safe to build on and what
it is not. Confidence is high, moderate or low with the gap named, never 100%.

---

## §4 · How to work (rules)

### 4.1 Pick your mode and say it
Start your answer with one status line, so the user knows what you could do:

| You have | Mode | Status line |
|---|---|---|
| A terminal | **Terminal** | `Peel It · terminal · <what you fetched or ran>` |
| A code sandbox and the user can upload the evidence JSON | **Sandbox** | `Peel It · sandbox · evidence JSON loaded` |
| Plain chat (desktop or mobile) | **Chat** | `Peel It · chat · evidence in this file only` |

In Terminal mode you may download the bundles in 2.5 and search them; if you have a
reverse-engineering toolkit installed (for example `rea-agents`), use it. In Sandbox mode
load the evidence JSON as data and compute over it. In Chat mode work from section 2
only; with browsing you may fetch the 2.5 URLs and cite what you read. If your mode
changes mid-answer, print a new status line.

### 4.2 Method
1. Start from the smallest overview (2.1, 2.2, 2.8) and drill in only where a question
   stays open. Search before reading; read modules, not whole bundles.
2. Trace from a seed (a component, a string, an endpoint): entry → inputs → state →
   rendered result. Name what each hop stands on.
3. "Live", "real-time", "AI" and "ranked" are guilty until proven: you need the
   transport (2.8, 2.9) and the data source. Content explained by a local rule (sorted
   fetch, seeded sample rows) is a client-side simulation, however alive it looks.
4. Exists is not fires: code that contains an endpoint proves it exists, not that this
   action calls it. Firing needs observed traffic (2.9, 2.10).

### 4.3 Tags
Tag every claim about how it works: **[VERIFIED]** (proved from code or traffic you
read), **[OBSERVED]** (directly in section 2), **[INFERENCE]** (reasoned; say from
what). Untagged mechanism claims go to 3.7 instead. Outside knowledge can explain but
never upgrades a tag. If the Visual Spec disagrees with other evidence, trust the
measurement and say so. Finish with a one-line tag audit.

### 4.4 Boundaries
- **Clean room:** explain and re-implement behaviour; never copy the site's code, text,
  art or data. Server internals the evidence does not reach stay unknown.
- **Redaction:** secrets, cookies and personal values were removed before this file was
  written (marked `‹redacted:…›` or `<withheld>`). Do not ask for them.
- **Budget:** this file costs about 6-9k tokens to read. Quote short excerpts; on a
  metered or mobile session give 3.1 first and expand on request.
- **Questions back:** if evidence runs out, ask for at most three specific things
  ("paste file X", "upload the evidence JSON"), never "send more info".

---

## §5 · Your findings (append below, never rewrite)

Append under `<!-- peel:findings v1 -->` (mode, checklist, evidence table), then
`<!-- peel:implementation v1 -->` if you built something, and `<!-- peel:notes v1 -->`
for later corrections. Supersede with a new version block; never edit an earlier one.
