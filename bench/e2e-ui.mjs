import { chromium } from 'playwright'; // npm i -D playwright, or set NODE_PATH
import fs from 'node:fs';
const ext = new URL('../dist', import.meta.url).pathname;
const out = '/tmp/peel-shots'; fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out);
const dl = '/tmp/peel-dl'; fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl);
const ctx = await chromium.launchPersistentContext('/tmp/peel-prof-' + Date.now(), {
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: false, viewport: { width: 1200, height: 860 },
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], acceptDownloads: true, downloadsPath: dl,
});
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = sw.url().split('/')[2];
const errors = [];
ctx.on('page', (p) => { p.on('pageerror', (e) => errors.push(`${p.url()} ${e.message}`)); p.on('console', (m) => { if (m.type() === 'error') errors.push(`${p.url()} console: ${m.text()}`); }); });
await new Promise((r) => setTimeout(r, 1500));
// 1. onboarding opened on install
let ob = ctx.pages().find((p) => p.url().includes('onboarding'));
console.log('onboarding opened on install:', !!ob);
if (!ob) { ob = await ctx.newPage(); await ob.goto(`chrome-extension://${extId}/src/onboarding/index.html`); }
await ob.setViewportSize({ width: 1100, height: 800 });
await ob.waitForTimeout(900);
await ob.screenshot({ path: `${out}/ob-1.png` });
await ob.click('.ob-next'); await ob.waitForTimeout(500);
await ob.click('.ob-role >> nth=0'); await ob.click('.ob-role >> nth=3'); await ob.waitForTimeout(400);
await ob.screenshot({ path: `${out}/ob-2.png` });
await ob.click('.ob-next'); await ob.waitForTimeout(600); await ob.screenshot({ path: `${out}/ob-3.png` });
await ob.click('.ob-next'); await ob.waitForTimeout(600); await ob.screenshot({ path: `${out}/ob-4.png` });
await ob.click('.ob-next'); await ob.waitForTimeout(600);
await ob.click('.ob-next'); await ob.waitForTimeout(1100); await ob.screenshot({ path: `${out}/ob-6.png` });
const st = await sw.evaluate(async () => (await chrome.storage.sync.get('peel:settings'))['peel:settings']);
console.log('saved settings: onboarded', st.onboarded, 'modes', st.modes.join(','), 'extras', st.extras.join(','));
// make all modes visible for the rest of the test
await sw.evaluate(async () => { const s = (await chrome.storage.sync.get('peel:settings'))['peel:settings']; s.modes = ['peel','network','debug','combined','design','raw','learn']; s.extras = []; s.theme = 'light'; await chrome.storage.sync.set({ 'peel:settings': s }); });
// 2. options
const op = await ctx.newPage();
await op.goto(`chrome-extension://${extId}/src/options/index.html`); await op.waitForTimeout(900);
await op.screenshot({ path: `${out}/options-light.png` });
await op.click('.theme[data-v="dark"]'); await op.waitForTimeout(700);
await op.click('a[href="#appearance"]'); await op.waitForTimeout(700);
await op.screenshot({ path: `${out}/options-dark.png` });
await op.evaluate(() => document.querySelector('#agents').scrollIntoView()); await op.waitForTimeout(300);
await op.screenshot({ path: `${out}/options-agents.png` });
await sw.evaluate(async () => { const s = (await chrome.storage.sync.get('peel:settings'))['peel:settings']; s.theme = 'light'; await chrome.storage.sync.set({ 'peel:settings': s }); });
// 3. site + panel
const page = await ctx.newPage();
await page.goto('http://localhost:8765/'); await page.waitForTimeout(800);
const ctl = await ctx.newPage();
await ctl.setViewportSize({ width: 400, height: 900 });
await ctl.goto(`chrome-extension://${extId}/src/sidepanel/index.html`); await ctl.waitForTimeout(800);
await ctl.screenshot({ path: `${out}/panel-empty.png` });
await ctl.click('.dock-btn[data-mode="debug"]'); await ctl.waitForTimeout(500);
await ctl.screenshot({ path: `${out}/panel-debug-stage.png` });
const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:8765/*' }))[0].id);
const start = await ctl.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'peel:session-start', tabId, options: { filter: '', scope: 'all', reload: false, includeSecrets: false, mode: 'combined', consoleLevels: 'errors', ignoreThirdParty: true } }), tabId);
console.log('combined start', start.ok, start.error ?? '');
await page.bringToFront(); await page.waitForTimeout(800);
await page.fill('#q', 'blue'); await page.click('#go'); await page.waitForTimeout(900);
await page.click('.add'); await page.waitForTimeout(700);
await ctl.waitForTimeout(400);
await ctl.screenshot({ path: `${out}/panel-live.png` });
// peel the results list during the recording
await page.bringToFront();
await ctl.evaluate(() => chrome.runtime.sendMessage({ type: 'peel:panel-start', mode: 'combined' }));
await page.waitForTimeout(900);
const box = await page.locator('#results').boundingBox();
await page.mouse.move(box.x + 20, box.y + 8); await page.waitForTimeout(200);
await page.mouse.click(box.x + 20, box.y + 8); await page.waitForTimeout(700);
await page.keyboard.press('Enter');
await page.waitForTimeout(6000);
const linked = await sw.evaluate(async () => { const a = await chrome.storage.session.get(null); return Object.entries(a).filter(([k]) => k.startsWith('peel:net:net-')).map(([, v]) => v.peels); });
console.log('linked peels', JSON.stringify(linked));
await ctl.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'peel:net-stop', tabId }), tabId);
await page.waitForTimeout(4000);
// 4. design scan
await page.bringToFront();
const ds = await ctl.evaluate(() => chrome.runtime.sendMessage({ type: 'peel:design-open' }));
console.log('design open', JSON.stringify(ds));
await page.waitForTimeout(3500);
await page.screenshot({ path: `${out}/site-design-toast.png` });
const design = await sw.evaluate(async () => { const a = await chrome.storage.session.get(null); return Object.entries(a).filter(([k]) => k.startsWith('peel:design:d')).map(([, v]) => v); });
if (design[0]) { fs.writeFileSync(`${out}/DESIGN.md`, design[0].files.find((f) => f.name === 'DESIGN.md').text); console.log('design colors', JSON.stringify(design[0].tokens.colors)); }
// 5. panel after everything
await ctl.bringToFront(); await ctl.reload(); await ctl.waitForTimeout(1200);
await ctl.screenshot({ path: `${out}/panel-full.png`, fullPage: true });
await ctl.keyboard.press('Control+k'); await ctl.waitForTimeout(500);
await ctl.screenshot({ path: `${out}/panel-palette.png` });
await ctl.keyboard.press('Escape');
await sw.evaluate(async () => { const s = (await chrome.storage.sync.get('peel:settings'))['peel:settings']; s.theme = 'dark'; s.accent = 'blue'; await chrome.storage.sync.set({ 'peel:settings': s }); });
await ctl.waitForTimeout(600);
// expand the net card
const head = ctl.locator('.net-card .card-head').first();
if (await head.count()) { await head.click(); await ctl.waitForTimeout(900); }
await ctl.screenshot({ path: `${out}/panel-dark.png`, fullPage: true });
const dls = await sw.evaluate(async () => (await chrome.downloads.search({})).map(d => `${d.state} ${d.filename.split('/').pop()} <- ${d.finalUrl.slice(0, 30)}`));
console.log(dls.join('\n'));
// master file text
const master = await ctl.evaluate(async () => {
  const a = await chrome.storage.session.get(null);
  return Object.entries(a).filter(([k]) => k.startsWith('peel:net:net-')).map(([, v]) => v.mdFileName);
});
console.log('master', master);
console.log('ERRORS:\n' + errors.join('\n'));
await new Promise(r=>setTimeout(r,1500)); for (const f of fs.readdirSync(dl)) fs.copyFileSync(dl+'/'+f, out+'/dl-'+f);
await ctx.close();
