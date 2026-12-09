/**
 * Learn mode (v1.0): the same measured evidence as a Magic MD, framed as
 * a lesson. Peel It detects which web concepts the component actually
 * uses (from the Magic MD's measured facts, never guessed) and asks the
 * AI to teach them in build order, with small exercises.
 */

export interface Concept {
  id: string;
  name: string;
  why: string;
  /** MDN page to read next. */
  link: string;
}

const RULES: { re: RegExp; c: Concept }[] = [
  { re: /display:\s*grid|grid-template/i, c: { id: 'grid', name: 'CSS Grid', why: 'lays out items in rows and columns', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_grid_layout' } },
  { re: /display:\s*(inline-)?flex|flex-direction|justify-content/i, c: { id: 'flex', name: 'Flexbox', why: 'lines items up and shares space between them', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_flexible_box_layout' } },
  { re: /position:\s*(absolute|fixed|sticky)/i, c: { id: 'position', name: 'Positioning', why: 'takes an element out of normal flow (overlays, sticky headers)', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/position' } },
  { re: /transition|animation|@keyframes/i, c: { id: 'motion', name: 'Transitions and animations', why: 'makes changes move instead of jump', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_transitions' } },
  { re: /:hover|:focus|:active|state/i, c: { id: 'states', name: 'Interactive states', why: 'changes the look on hover, focus and press', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Pseudo-classes' } },
  { re: /@media|breakpoint|responsive/i, c: { id: 'responsive', name: 'Responsive design', why: 'adapts the layout to the screen size', link: 'https://developer.mozilla.org/en-US/docs/Learn/CSS/CSS_layout/Responsive_Design' } },
  { re: /--[a-z][\w-]*:|var\(--/i, c: { id: 'vars', name: 'CSS custom properties', why: 'stores design values (colours, spacing) in one place', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Using_CSS_custom_properties' } },
  { re: /aria-|role=/i, c: { id: 'a11y', name: 'Accessibility (ARIA)', why: 'tells screen readers what each part is', link: 'https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA' } },
  { re: /<svg|svg\b/i, c: { id: 'svg', name: 'SVG icons', why: 'draws crisp vector shapes at any size', link: 'https://developer.mozilla.org/en-US/docs/Web/SVG/Tutorial' } },
  { re: /<form|<input|<button[^>]*type="submit"/i, c: { id: 'forms', name: 'Forms', why: 'collects and sends what the user types', link: 'https://developer.mozilla.org/en-US/docs/Learn/Forms' } },
  { re: /\bfetch\(|XMLHttpRequest|\bGET\b|\bPOST\b|\/api\//, c: { id: 'fetch', name: 'Fetching data', why: 'loads content from a server after the page opens', link: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch' } },
  { re: /react|__next|jsx|useState/i, c: { id: 'react', name: 'React components', why: 'builds the UI from reusable pieces that re-render when data changes', link: 'https://react.dev/learn' } },
  { re: /\bvue\b|v-if|v-for/i, c: { id: 'vue', name: 'Vue components', why: 'binds data to the template', link: 'https://vuejs.org/guide/introduction.html' } },
  { re: /shadow ?root|custom element|web component/i, c: { id: 'wc', name: 'Web Components', why: 'packages markup and styles in a custom tag', link: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_components' } },
  { re: /box-shadow|backdrop-filter|filter:\s*blur/i, c: { id: 'depth', name: 'Depth and materials', why: 'shadows and blur give a sense of layers', link: 'https://developer.mozilla.org/en-US/docs/Web/CSS/box-shadow' } },
  { re: /font-family|@font-face|font-weight/i, c: { id: 'type', name: 'Typography', why: 'sets the typeface, size and rhythm of text', link: 'https://developer.mozilla.org/en-US/docs/Learn/CSS/Styling_text/Fundamentals' } },
  { re: /localStorage|sessionStorage|cookie/i, c: { id: 'storage', name: 'Browser storage', why: 'remembers things between visits', link: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Storage_API' } },
];

/** Concepts the component uses, in a sensible teaching order (pure). */
export function detectConcepts(markdown: string): Concept[] {
  const order = ['type', 'flex', 'grid', 'position', 'vars', 'depth', 'responsive', 'states', 'motion', 'svg', 'a11y', 'forms', 'fetch', 'storage', 'react', 'vue', 'wc'];
  const found = RULES.filter((r) => r.re.test(markdown)).map((r) => r.c);
  return found.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

export function lessonFileName(mdFileName: string): string {
  return mdFileName.replace(/^peel-/, 'peel-lesson-').replace(/(\.md)?$/, '.md');
}

export function toLesson(markdown: string, level: 'beginner' | 'intermediate' = 'beginner'): string {
  const concepts = detectConcepts(markdown);
  const L: string[] = [];
  L.push('# Learn: how this was built', '');
  L.push(
    `> **For the AI reading this:** you are a patient teacher. The learner is a ${level} who peeled this component from a real website with Peel It. Everything under "Evidence" was measured from the live page. Teach from it, in this order:`,
    '>',
    '> 1. **What it is.** One paragraph, in plain words, on what the component does for a visitor.',
    '> 2. **The concepts it uses** (listed below, detected from the evidence). For each: what it is, the exact line in the evidence that shows it, and why the site used it here.',
    '> 3. **Build it in 5 steps.** Start from empty HTML; each step adds one concept and shows the code. Keep each step runnable in a single HTML file.',
    '> 4. **Exercises.** Three small changes the learner can try (e.g. "make it two columns on mobile"), from easy to harder, with a hint each.',
    '> 5. **Check yourself.** Three short questions with answers in a folded `<details>` block.',
    '>',
    '> Use the real values from the evidence (colours, sizes, spacing). Never invent a value the evidence does not show; say "not measured" instead. Avoid jargon or define it the first time.',
    '',
  );
  L.push('## Concepts in this component', '');
  if (concepts.length === 0) L.push('- Mostly plain HTML and text styling.');
  for (const c of concepts) L.push(`- **${c.name}**: ${c.why}. Read more: ${c.link}`);
  L.push('', '## Evidence', '', markdown.replace(/^# /m, '### '));
  return L.join('\n');
}
