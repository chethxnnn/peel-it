import { chromium } from 'playwright'; // npm i -D playwright, or set NODE_PATH
import fs from 'node:fs';
const ext = new URL('../dist', import.meta.url).pathname;
const dl = '/tmp/peel-dl'; fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl);
const ctx = await chromium.launchPersistentContext('/tmp/peel-prof-' + Date.now(), {
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: false,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], acceptDownloads: true, downloadsPath: dl,
});
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = sw.url().split('/')[2];
const mode = process.argv[2] ?? 'debug';
// Downloads go to a known folder via CDP
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl, eventsEnabled: true }).catch(e => console.log('dlb', e.message));
await page.goto('http://localhost:8765/');
await page.waitForTimeout(800);
const ctl = await ctx.newPage();
await ctl.goto(`chrome-extension://${extId}/src/sidepanel/index.html`);
const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost:8765/*' }))[0].id);
const start = await ctl.evaluate(async ({ tabId, mode }) => chrome.runtime.sendMessage({ type: 'peel:session-start', tabId, options: { filter: '', scope: 'all', reload: true, includeSecrets: false, mode, consoleLevels: 'errors', ignoreThirdParty: true } }), { tabId, mode });
console.log('start', start.ok, start.error ?? '');
await page.bringToFront();
await page.waitForTimeout(2500);
await page.fill('#q', 'blue');
await page.click('#go');
await page.waitForTimeout(800);
await page.click('.add');
await page.waitForTimeout(800);
const mark = await ctl.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'peel:net-mark', tabId, note: 'cart count did not update' }), tabId);
console.log('mark', mark);
await page.waitForTimeout(1500);
await ctl.evaluate(async (tabId) => chrome.runtime.sendMessage({ type: 'peel:net-stop', tabId }), tabId);
await page.waitForTimeout(4000);
const meta = await sw.evaluate(async () => { const a = await chrome.storage.session.get(null); return Object.entries(a).filter(([k]) => k.startsWith('peel:net:net-')).map(([, v]) => v); });
console.log(JSON.stringify(meta.map(m => ({ status: m.status, counts: m.counts, file: m.mdFileName, err: m.error, marks: m.marks?.length })), null, 1));
const dls = await sw.evaluate(async () => (await chrome.downloads.search({})).map(d => ({ f: d.filename, s: d.state, e: d.error })));
console.log(dls);
await ctx.close();
