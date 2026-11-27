// isds — log into datová schránka (ISDS, datovka.gov.cz) through Lightpanda with a pluggable identity
// provider, keep the session open, and query it.
//
//   isds init                         create ~/.isds/config from the template
//   isds login                        log in and hold the session (long-running; prints EVENT lines)
//   isds status                       session phase, current URL, boxes waiting for a choice
//   isds select <boxId>               pick the data box when login asks (EVENT BOXES)
//   isds inbox [--sent] [--limit N]   list received (or sent) messages
//   isds message <id> [--sent]        message detail: sender, subject, references, attachments, events
//   isds download <id> [--sent] [--att N] [--out DIR]   save attachments (default ~/.isds/downloads/<id>/)
//   isds logout                       log out of the portal and close the browser
//
// Identity providers live in providers/<name>.mjs (ISDS_PROVIDER in the config). Contract:
//   export const env = ['KEY', ...]       config keys the provider needs
//   export const nia = 'Tile label'       EITHER: start at NIA (Identita občana) and click this provider tile
//   export const start = 'https://...'    OR:     start at this URL
//   export async function login(page, { env, event, clickText })
//       drive the provider's own pages up to the point where the user must approve (or until it hands
//       back to NIA/datovka); call event('APPROVE', {...}) when a phone/app confirmation is pending.
// Everything after that (NIA consent, data box choice, landing in the portal) is handled here.
//
// Reading uses the portal's undocumented internal API (/portal/ISDS/aws, /portal/DS/dd), GET only.
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync, readFileSync, unlinkSync, mkdirSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = process.env.ISDS_HOME || join(homedir(), '.isds');
const CONFIG = join(HOME, 'config');
const CONTROL = join(HOME, 'control.json');
const BASE = 'https://www.datovka.gov.cz';
const NIA_START = `${BASE}/as/login?type=saml&uri=https%3A%2F%2Fwww.datovka.gov.cz%2Fportal%2FISDS%2F&samlIdpName=EIDENTITA.CZ`;
const LOGIN_TIMEOUT = 5 * 60_000;
const IDLE_TIMEOUT = 20 * 60_000; // ponytail: portal's own UI session is 30 min (uiSesCfg); close well before
const sleep = ms => new Promise(r => setTimeout(r, ms));

const [cmd = 'help', ...args] = process.argv.slice(2);
const flag = n => args.includes(n);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const print = obj => console.log(JSON.stringify(obj, null, 1));
const event = (name, data = {}) => console.log(`EVENT ${name} ${JSON.stringify(data)}`);

// Click the first button / submit whose visible text is exactly `text`.
const clickText = (page, text) => page.evaluate(t => {
  const b = [...document.querySelectorAll('button, input[type=submit]')].find(b => (b.innerText || b.value || '').trim() === t);
  b?.click();
  return !!b;
}, text);

const pageText = page => page.evaluate(() => document.body?.innerText.replace(/\s+/g, ' ').slice(0, 600)).catch(() => '');

// ---------------------------------------------------------------- login daemon

async function login() {
  if (!existsSync(CONFIG)) die(`no config — run "isds init" and fill in ${CONFIG}`);
  process.loadEnvFile(CONFIG);
  const name = process.env.ISDS_PROVIDER;
  const file = join(HERE, 'providers', `${name}.mjs`);
  if (!name || !existsSync(file)) die(`ISDS_PROVIDER="${name ?? ''}" — must be a file name in ${join(HERE, 'providers')}`);
  const provider = await import(pathToFileURL(file));
  const missing = provider.env.filter(k => !process.env[k]);
  if (missing.length) die(`config is missing: ${missing.join(', ')}`);
  if (existsSync(CONTROL) && await call({ action: 'status' }).then(() => true, () => false)) die('already logged in — use "isds logout" first');

  const port = Number(process.env.ISDS_CDP_PORT || 9339);
  const lp = spawn(process.env.ISDS_LIGHTPANDA, ['serve', '--host', '127.0.0.1', '--port', String(port)],
    { stdio: 'ignore', env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: 'true' } });
  let browser;
  for (let i = 0; !browser; i++) {
    browser = await puppeteer.connect({ browserWSEndpoint: `ws://127.0.0.1:${port}` }).catch(e => { if (i > 50) throw e; });
    if (!browser) await sleep(200);
  }
  const page = await (await browser.createBrowserContext()).newPage();

  const state = { phase: 'login', provider: name, boxes: null };
  let chooseBox = null; // resolver while waiting for "isds select"
  const { server, token, closed } = await control({
    status: async () => ({ ...state, url: page.url().split('?')[0] }),
    select: async ({ box }) => {
      if (!chooseBox) throw new Error('not waiting for a data box choice');
      chooseBox(box);
      return { selected: box };
    },
    api: async ({ path, params = {} }) => {
      ready(state);
      // ponytail: allowlist = the read-only calls the CLI makes; widen deliberately, not by passing paths through
      if (!/^\/msg\/(inbox|outbox)(\/\d+)?$/.test(path)) throw new Error(`path not allowed: ${path}`);
      return page.evaluate(async (path, params) => {
        const x = decodeURIComponent(document.cookie.match(/isdsxcsfr=([^;]+)/)[1]).split('|')[0];
        const q = new URLSearchParams({ ...params, XCSRF: x });
        const r = await fetch(`/portal/ISDS/aws${path}?${q}`, { credentials: 'include' });
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
        return (await r.json()).main;
      }, path, params);
    },
    attachment: async ({ id, enc, sent }) => {
      ready(state);
      return page.evaluate(async (id, enc, sent) => {
        const x = decodeURIComponent(document.cookie.match(/isdsxcsfr=([^;]+)/)[1]).split('|')[1];
        const q = new URLSearchParams({ oper: sent ? 'EnclosureSent' : 'Enclosure', XCSRF: x, dmId: id, encNum: enc, err: 'error?p' });
        const r = await fetch(`/portal/DS/dd?${q}`, { credentials: 'include' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const b = new Uint8Array(await r.arrayBuffer());
        let s = '';
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        return { type: r.headers.get('content-type'), b64: btoa(s) };
      }, String(id), String(enc), !!sent);
    },
    logout: async () => {
      const href = await page.evaluate(() => document.querySelector('a[href*="processLogout"]')?.href);
      if (href) await page.goto(href, { waitUntil: 'load' }).catch(() => {});
      setTimeout(() => server.close(), 100);
      return { loggedOut: !!href };
    },
  });

  const cleanup = () => { try { unlinkSync(CONTROL); } catch {} lp.kill(); };
  process.on('exit', cleanup);
  process.on('SIGINT', () => process.exit(130));
  process.on('SIGTERM', () => process.exit(143));

  try {
    if (provider.nia) {
      await page.goto(NIA_START, { waitUntil: 'load' });
      event('STEP', { at: 'NIA', provider: provider.nia });
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'load', timeout: 30_000 }),
        page.evaluate(label => {
          const tile = [...document.querySelectorAll('button.login-tile')].find(b => b.innerText.trim().split('\n')[0].trim() === label);
          if (!tile) throw new Error(`NIA has no provider tile "${label}"`);
          tile.click();
        }, provider.nia),
      ]);
    } else {
      await page.goto(provider.start, { waitUntil: 'load' });
    }
    event('STEP', { at: new URL(page.url()).host });
    await provider.login(page, { env: process.env, event, clickText });

    // Shared tail: NIA consent → data box choice → portal.
    let deadline = Date.now() + LOGIN_TIMEOUT, last = '';
    while (!page.url().startsWith(`${BASE}/portal/`)) {
      if (Date.now() > deadline) throw new Error('timed out waiting for the login to complete');
      const url = page.url();
      if (url !== last) { last = url; event('STEP', { at: url.split('?')[0] }); }
      if (url.includes('nia.identita.gov.cz')) await clickText(page, 'Pokračovat').catch(() => {}); // consent page
      if (url.includes('/as/selectUser')) {
        const boxes = await page.evaluate(() => [...document.querySelectorAll('.modal')].flatMap(m => {
          const a = m.querySelector('a[href*="selectUserProcess"]');
          if (!a) return [];
          const id = [...m.querySelectorAll('span')].find(s => s.textContent.includes('ID schránky'))?.querySelector('strong')?.textContent.trim();
          return [{ id, name: m.querySelector('strong')?.textContent.trim(), type: m.querySelector('.gov-table-user-db-type')?.textContent.trim(), href: a.href }];
        }));
        let pick = boxes.find(b => b.id === process.env.ISDS_BOX) ?? (boxes.length === 1 ? boxes[0] : null);
        if (!pick) {
          state.phase = 'choose-box';
          state.boxes = boxes.map(({ href, ...b }) => b);
          event('BOXES', { boxes: state.boxes, next: 'isds select <id>' });
          const id = await Promise.race([new Promise(r => { chooseBox = r; }), sleep(LOGIN_TIMEOUT).then(() => null)]);
          chooseBox = null;
          pick = boxes.find(b => b.id === id);
          if (!pick) throw new Error(id ? `unknown data box ${id}` : 'timed out waiting for "isds select"');
        }
        // Lightpanda doesn't follow a link when the <button> inside it is clicked — open the href instead.
        await page.goto(pick.href, { waitUntil: 'load' });
        state.box = { id: pick.id, name: pick.name };
        deadline = Date.now() + LOGIN_TIMEOUT;
      }
      await sleep(1500);
    }
    state.phase = 'ready';
    state.boxes = null;
    event('READY', { box: state.box ?? null, next: 'isds inbox' });
    await closed;
    event('CLOSED');
    process.exit(0);
  } catch (e) {
    event('FAILED', { error: e.message, at: page.url().split('?')[0], page: await pageText(page) });
    process.exit(1);
  }
}

function ready(state) { if (state.phase !== 'ready') throw new Error(`not logged in yet (phase: ${state.phase})`); }

// Local control channel: HTTP on 127.0.0.1, random port, bearer token; URL + token in ~/.isds/control.json (0600).
async function control(actions) {
  const token = randomBytes(24).toString('hex');
  let idle, closeDone;
  const closed = new Promise(r => { closeDone = r; });
  const server = createServer(async (req, res) => {
    bump();
    const reply = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', connection: 'close' }); res.end(JSON.stringify(obj)); };
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' });
    let body = '';
    for await (const c of req) body += c;
    try {
      const cmd = JSON.parse(body || '{}');
      if (!actions[cmd.action]) return reply(400, { error: `unknown action ${cmd.action}` });
      reply(200, { result: await actions[cmd.action](cmd) });
    } catch (e) { reply(500, { error: e.message }); }
  });
  const bump = () => { clearTimeout(idle); idle = setTimeout(() => server.close(), IDLE_TIMEOUT); };
  server.on('close', closeDone);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(CONTROL, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token, pid: process.pid }), { mode: 0o600 });
  bump();
  return { server, token, closed };
}

// ---------------------------------------------------------------- client commands

async function call(body) {
  if (!existsSync(CONTROL)) throw new Error('not logged in — run "isds login"');
  const { url, token } = JSON.parse(readFileSync(CONTROL, 'utf8'));
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  return json.result;
}

function die(msg) { event('FAILED', { error: msg }); process.exit(1); }

const box = () => (flag('--sent') ? 'outbox' : 'inbox');

const commands = {
  init() {
    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    if (existsSync(CONFIG)) return print({ config: CONFIG, created: false });
    copyFileSync(join(HERE, 'config.example'), CONFIG);
    print({ config: CONFIG, created: true, next: 'fill it in, then: isds login' });
  },
  login,
  status: async () => print(await call({ action: 'status' })),
  select: async () => print(await call({ action: 'select', box: args[0] })),
  async inbox() {
    const main = await call({ action: 'api', path: `/msg/${box()}`, params: { skipRec: 0, readRecCnt: Number(opt('--limit') || 50) } });
    print({
      box: box(), lastPage: main.meta?.lastPage, messages: main.dsMessageEntities.map(m => ({
        id: m.id, subject: m.subject, [box() === 'inbox' ? 'from' : 'to']: m.author,
        delivered: m.msgDeliveryTime, accepted: m.msgDateTime, daysToDelete: m.daysToDelete, spam: m.isSpam || undefined,
      })),
    });
  },
  async message() {
    if (!/^\d+$/.test(args[0] ?? '')) throw new Error('usage: isds message <id> [--sent]');
    print(await call({ action: 'api', path: `/msg/${box()}/${args[0]}` }));
  },
  async download() {
    const id = args[0];
    if (!/^\d+$/.test(id ?? '')) throw new Error('usage: isds download <id> [--sent] [--att N] [--out DIR]');
    const msg = await call({ action: 'api', path: `/msg/${box()}/${id}` });
    const dir = opt('--out') || join(HOME, 'downloads', id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const want = opt('--att');
    const saved = [];
    for (const a of msg.msgAttachments.filter(a => want === undefined || a.id === want)) {
      const { b64 } = await call({ action: 'attachment', id, enc: a.id, sent: box() === 'outbox' });
      const file = join(dir, basename(a.name).replace(/[\\/:*?"<>|]/g, '_') || `attachment-${a.id}`);
      writeFileSync(file, Buffer.from(b64, 'base64'), { mode: 0o600 });
      saved.push({ id: a.id, file, size: a.size });
    }
    print({ saved });
  },
  logout: async () => print(await call({ action: 'logout' })),
  help() { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(3, 11).map(l => l.slice(3)).join('\n')); },
};

if (!commands[cmd]) { commands.help(); process.exit(1); }
try { await commands[cmd](); } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
