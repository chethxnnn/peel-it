import { animate } from 'motion';

/**
 * Small DOM builders for the v1.0 UI kit. No framework: each returns an
 * element and calls back on change. Motion springs drive the sliding
 * pill; CSS handles everything else, so "Motion: off" in Settings (which
 * zeroes CSS durations) only needs one check here.
 */

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

export function motionOn(): boolean {
  const m = document.documentElement.dataset['motion'];
  return m !== 'off' && m !== 'reduced' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function spring(el: Element, keyframes: Record<string, unknown>, opts: { stiffness?: number; damping?: number; delay?: number } = {}): void {
  if (!motionOn()) {
    for (const [k, v] of Object.entries(keyframes)) {
      const last = Array.isArray(v) ? v[v.length - 1] : v;
      (el as HTMLElement).style.setProperty(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), typeof last === 'number' && !/opacity|scale/.test(k) ? `${last}px` : String(last));
    }
    return;
  }
  animate(el as HTMLElement, keyframes as never, { type: 'spring', stiffness: opts.stiffness ?? 420, damping: opts.damping ?? 34, delay: opts.delay ?? 0 } as never);
}

export function switchEl(on: boolean, label: string, onChange: (v: boolean) => void): HTMLButtonElement {
  const b = h('button', { class: 'k-switch', role: 'switch', type: 'button', 'aria-checked': String(on), 'aria-label': label });
  b.addEventListener('click', () => {
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next));
    onChange(next);
  });
  return b;
}

export function segmented<T extends string | number>(
  options: { value: T; label: string }[],
  value: T,
  onChange: (v: T) => void,
  label = '',
): HTMLElement {
  const wrap = h('div', { class: 'k-seg', role: 'group', 'aria-label': label });
  const pill = h('span', { class: 'k-pill', 'aria-hidden': 'true' });
  wrap.append(pill);
  const buttons = options.map((o) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(o.value === value) }, o.label);
    b.addEventListener('click', () => {
      for (const x of buttons) x.setAttribute('aria-pressed', String(x === b));
      place(b, true);
      onChange(o.value);
    });
    wrap.append(b);
    return b;
  });
  const place = (b: HTMLElement, anim: boolean): void => {
    const x = b.offsetLeft;
    const w = b.offsetWidth;
    if (anim) spring(pill, { x, width: w });
    else {
      pill.style.transform = `translateX(${x}px)`;
      pill.style.width = `${w}px`;
    }
  };
  const settle = (): void => {
    const active = buttons.find((b) => b.getAttribute('aria-pressed') === 'true');
    if (active) place(active, false);
  };
  new ResizeObserver(settle).observe(wrap);
  requestAnimationFrame(settle);
  return wrap;
}

export function select<T extends string | number>(options: { value: T; label: string }[], value: T, onChange: (v: T) => void, label = ''): HTMLSelectElement {
  const s = h('select', { class: 'k-select', 'aria-label': label });
  for (const o of options) {
    const opt = h('option', { value: String(o.value) }, o.label);
    if (o.value === value) opt.selected = true;
    s.append(opt);
  }
  s.addEventListener('change', () => {
    const o = options.find((x) => String(x.value) === s.value);
    if (o) onChange(o.value);
  });
  return s;
}

export function chips<T extends string>(options: { value: T; label: string; title?: string }[], values: T[], onChange: (v: T[]) => void): HTMLElement {
  const wrap = h('div', { class: 'k-chips' });
  const current = new Set(values);
  for (const o of options) {
    const b = h('button', { type: 'button', class: 'k-chip', 'aria-pressed': String(current.has(o.value)) }, o.label);
    if (o.title) b.title = o.title;
    b.addEventListener('click', () => {
      if (current.has(o.value)) current.delete(o.value);
      else current.add(o.value);
      b.setAttribute('aria-pressed', String(current.has(o.value)));
      onChange(options.map((x) => x.value).filter((x) => current.has(x)));
    });
    wrap.append(b);
  }
  return wrap;
}

export function row(title: string, help: string, control: Node | null, stack = false): HTMLElement {
  const r = h('div', { class: `k-row${stack ? ' k-row-stack' : ''}` });
  const text = h('div', { class: 'k-row-text' }, h('div', { class: 'k-row-title' }, title), help ? h('div', { class: 'k-row-help' }, help) : null);
  r.append(text);
  if (control) r.append(stack ? control : h('div', { class: 'k-row-control' }, control));
  return r;
}

let toastTimer = 0;
export function toast(text: string): void {
  let t = document.querySelector<HTMLElement>('.k-toast');
  if (!t) {
    t = h('div', { class: 'k-toast', role: 'status' });
    document.body.append(t);
  }
  t.textContent = text;
  spring(t, { opacity: [0, 1], y: [10, 0] });
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (t) spring(t, { opacity: 0, y: 8 });
  }, 1800);
}
