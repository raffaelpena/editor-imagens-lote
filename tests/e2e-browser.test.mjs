import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { crc32 } from '../src/core/zip-builder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// ------------------------------------------------------------------
// Helpers: Find local Chromium/Chrome/Edge binary (cross-platform)
// ------------------------------------------------------------------
function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

// ------------------------------------------------------------------
// Helper: Generate valid real PNG bytes (with exact WxH and RGBA color)
// ------------------------------------------------------------------
function createSolidPng(width, height, r, g, b, a = 255) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function makeChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const idatData = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idatData),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------
// Helper: Parse and verify a STORE ZIP buffer (headers + CRC-32)
// ------------------------------------------------------------------
function parseAndVerifyZip(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder();
  const eocdOffset = buf.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50, 'Invalid ZIP EOCD signature');

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  let pos = cdOffset;
  const entries = [];

  for (let i = 0; i < entryCount; i++) {
    assert.equal(view.getUint32(pos, true), 0x02014b50, 'Invalid ZIP CDH signature');
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const lfhOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));

    assert.equal(method, 0, `Expected STORE compression for ${name}`);
    assert.equal(view.getUint32(lfhOffset, true), 0x04034b50, `Invalid LFH for ${name}`);
    const lfhNameLen = view.getUint16(lfhOffset + 26, true);
    const lfhExtraLen = view.getUint16(lfhOffset + 28, true);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const data = buf.subarray(dataStart, dataStart + size);

    assert.equal(crc32(data), expectedCrc, `CRC-32 mismatch for ZIP entry ${name}`);
    entries.push({ name, data });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

// ------------------------------------------------------------------
// Helpers: Read real width/height from PNG & JPEG binary headers
// ------------------------------------------------------------------
function readPngDimensions(buf) {
  assert.deepEqual(
    Array.from(buf.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'Invalid PNG magic bytes'
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function readJpegDimensions(buf) {
  assert.equal(buf[0], 0xff, 'Invalid JPEG SOI[0]');
  assert.equal(buf[1], 0xd8, 'Invalid JPEG SOI[1]');
  let offset = 2;
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    const length = buf.readUInt16BE(offset);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return {
        height: buf.readUInt16BE(offset + 3),
        width: buf.readUInt16BE(offset + 5),
      };
    }
    offset += length;
  }
  throw new Error('Could not find JPEG SOF marker');
}

function assertWebpMagic(buf) {
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', 'Invalid WebP RIFF header');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', 'Invalid WebP WEBP header');
}

// ------------------------------------------------------------------
// Minimal Static HTTP Server for the repository
// ------------------------------------------------------------------
function startStaticServer(dir) {
  const mimeTypes = {
    '.webmanifest': 'application/manifest+json',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
  };

  const server = http.createServer((req, res) => {
    if (server.offline || !req.url.startsWith('/editor-imagens-lote/')) {
      res.writeHead(503).end();
      return;
    }
    const cleanUrl = req.url.slice('/editor-imagens-lote'.length).split('?')[0];
    const relPath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
    const fullPath = path.resolve(dir, relPath);
    if (!fullPath.startsWith(dir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/editor-imagens-lote` });
    });
  });
}

// ------------------------------------------------------------------
// Minimal Chrome DevTools Protocol (CDP) client over Node native WebSocket
// ------------------------------------------------------------------
class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP ${msg.error.message}`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method) || [];
        for (const cb of cbs) cb(msg.params);
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  close() {
    this.ws.close();
  }
}

async function waitForFile(dir, predicate, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const files = fs.readdirSync(dir).filter((f) => !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
    const match = files.find(predicate);
    if (match) {
      const full = path.join(dir, match);
      // Wait briefly until file size stabilizes
      const s1 = fs.statSync(full).size;
      await new Promise((r) => setTimeout(r, 120));
      const s2 = fs.statSync(full).size;
      if (s1 === s2 && s2 > 0) return full;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for downloaded file in ${dir}`);
}

// ------------------------------------------------------------------
// E2E Test Suite
// ------------------------------------------------------------------
describe('Editor online', () => editorSuite(false));
describe('Editor offline', () => editorSuite(true));

function editorSuite(offline) {
  const browserBin = findBrowserBinary();
  let server;
  let baseUrl;
  let chromeProc;
  let cdp;
  let sessionId;
  let tempRoot;
  let profileDir;
  let fixturesDir;
  let downloadDir;

  const consoleErrors = [];
  const pageExceptions = [];
  const failedRequests = [];

  async function evaluate(expression) {
    const res = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId
    );
    if (res.exceptionDetails) {
      throw new Error(`Browser eval error: ${res.exceptionDetails.text}`);
    }
    return res.result.value;
  }

  before(async () => {
    assert.ok(browserBin, 'No Chrome/Chromium/Edge binary found for E2E test');

    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-e2e-'));
    profileDir = path.join(tempRoot, 'profile');
    fixturesDir = path.join(tempRoot, 'fixtures');
    downloadDir = path.join(tempRoot, 'downloads');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(fixturesDir, { recursive: true });
    fs.mkdirSync(downloadDir, { recursive: true });

    // Create 4 real PNG test images with distinct dimensions
    fs.writeFileSync(path.join(fixturesDir, '004636-1 .png'), createSolidPng(400, 200, 220, 40, 40));
    fs.writeFileSync(path.join(fixturesDir, '004637-0.png'), createSolidPng(300, 300, 40, 180, 60));
    fs.writeFileSync(path.join(fixturesDir, 'IMG_7891242457058_frente.png'), createSolidPng(200, 400, 40, 80, 220));
    fs.writeFileSync(path.join(fixturesDir, 'sem-regra.png'), createSolidPng(160, 120, 240, 180, 20));

    const started = await startStaticServer(rootDir);
    server = started.server;
    baseUrl = started.baseUrl;

    chromeProc = spawn(browserBin, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--metrics-recording-only',
      '--password-store=basic',
      '--use-mock-keychain',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ]);

    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderr = '';
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(portPoller);
        fn(val);
      };

      const timer = setTimeout(
        () => done(reject, new Error(`Chrome startup timeout (30000ms): ${stderr}`)),
        30000
      );

      // Fallback: poll DevToolsActivePort file in case stderr buffering delays ws URL
      const activePortPath = path.join(profileDir, 'DevToolsActivePort');
      const portPoller = setInterval(() => {
        try {
          if (fs.existsSync(activePortPath)) {
            const lines = fs.readFileSync(activePortPath, 'utf8').trim().split(/\r?\n/);
            if (lines.length >= 2 && lines[0] && lines[1]) {
              done(resolve, `ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
            }
          }
        } catch {}
      }, 150);

      chromeProc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) done(resolve, m[1]);
      });
      chromeProc.on('exit', (code) => {
        done(reject, new Error(`Chrome exited prematurely (${code}): ${stderr}`));
      });
    });

    cdp = await CdpClient.connect(browserWsUrl);

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    sessionId = attached.sessionId;

    // Configure downloads into temp downloadDir
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: downloadDir,
      eventsEnabled: true,
    });

    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('DOM.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push(params.args.map((a) => a.value || a.description).join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageExceptions.push(params.exceptionDetails.text || JSON.stringify(params.exceptionDetails));
    });
    cdp.on('Network.responseReceived', (params) => {
      if (params.response.status >= 400 && !params.response.url.endsWith('/favicon.ico')) {
        failedRequests.push(`${params.response.status} ${params.response.url}`);
      }
    });
  });

  after(async () => {
    try {
      if (cdp) cdp.close();
    } catch {}
    try {
      if (chromeProc && !chromeProc.killed) chromeProc.kill();
    } catch {}
    try {
      if (server) await new Promise((r) => server.close(r));
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try {
      if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  });

  test('1. Application loads cleanly over HTTP with ES modules and zero errors', async () => {
    const loaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: `${baseUrl}/index.html` }, sessionId);
    await loaded;
    await new Promise((r) => setTimeout(r, 200));

    const info = await evaluate(`({
      title: document.title,
      summary: document.getElementById('headerSummary').textContent,
      zipDisabled: document.getElementById('btnDownloadZip').disabled,
      csvDisabled: document.getElementById('btnExportCsv').disabled
    })`);

    assert.equal(info.title, 'Renomear & Redimensionar Imagens em Lote');
    assert.equal(info.summary, '0 regras • 0 imagens');
    assert.equal(info.zipDisabled, true);
    assert.equal(info.csvDisabled, true);
  });

  if (offline) test('PWA starts from the Pages subdirectory without network or HTTP cache', async () => {
    const ready = await evaluate(`Promise.race([
      navigator.serviceWorker.ready.then(reg => reg.scope),
      new Promise(resolve => setTimeout(() => resolve(null), 8000))
    ])`);
    assert.equal(ready, baseUrl + '/');
    const manifest = await evaluate("fetch('./manifest.webmanifest').then(r => r.json())");
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.scope, './');
    assert.equal(manifest.display, 'standalone');
    assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);

    // Keep the server unavailable for the entire image, export and IndexedDB suite.
    server.offline = true;
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0
    }, sessionId);
    const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: baseUrl + '/' }, sessionId);
    await loaded;
    assert.equal(await evaluate('navigator.onLine'), false);
    assert.equal(await evaluate('navigator.serviceWorker.controller?.scriptURL'), baseUrl + '/sw.js');
    assert.equal(await evaluate("document.querySelector('#headerSummary').textContent"), '0 regras • 0 imagens');
    assert.deepEqual(await evaluate(`Promise.all([192, 512].map(async size => {
      const img = new Image();
      img.src = './icons/' + size + '.png';
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }))`), [[192, 192], [512, 512]]);
  });

  test('Account view is optional and does not block local editing', async () => {
    const result = await evaluate(`(() => {
      navAccount.click();
      const visible = viewAccount.offsetWidth > 0 && viewEditor.offsetWidth === 0;
      const notice = accountStatus.textContent;
      navEditor.click();
      return [visible, notice.length > 0, viewEditor.offsetWidth > 0];
    })()`);
    assert.deepEqual(result, [true,true,true]);
  });

  test('Ficha E-commerce protege edições e permite liberar o cupom para recálculo', async () => {
    const result = await evaluate(`(async () => {
      navFicha.click();
      const wait = async predicate => {
        for (let i = 0; i < 100; i++) {
          if (predicate()) return;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('Ficha não atualizada');
      };
      fichaBatchInput.value = '7898770420035 | MONSTER ULTRA STRAWBERRY LT 473ML CX 6UN';
      fichaBtnAddLines.click();
      const coupon = () => fichaList.querySelector('[data-field=erpShortName]');
      const button = () => fichaList.querySelector('[data-lock=erpShortName]');
      await wait(coupon);
      const names = [...fichaList.querySelectorAll('.ficha-field [data-field]')]
        .every(el => el.hasAttribute('aria-label'));
      coupon().value = 'MANUAL 473ML';
      coupon().dispatchEvent(new Event('input', { bubbles: true }));
      const changeLimit = async value => {
        const before = coupon();
        fichaErpLimit.value = value;
        fichaErpLimit.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(() => before !== coupon());
      };
      await changeLimit(30);
      const preserved = coupon().value;
      const locked = button().getAttribute('aria-pressed');
      button().click();
      await changeLimit(20);
      const generated = coupon().value;
      fichaList.querySelector('[data-action=remove]').click();
      await wait(() => !coupon());
      navEditor.click();
      return [names, preserved, locked, generated];
    })()`);
    assert.deepEqual(result, [true, 'MANUAL 473ML', 'true', 'MONSTER UL STR 473ML']);
  });

  test('Ficha mantém a candidata fora do cadastro e preserva a foto escolhida manualmente', async () => {
    const result = await evaluate(`(async () => {
      navFicha.click();
      fichaBatchInput.value = '7896048914958';
      fichaBtnAddLines.click();
      const wait = async selector => {
        for (let i = 0; i < 100; i++) {
          const element = fichaList.querySelector(selector);
          if (element) return element;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Elemento não apareceu: ' + selector);
      };
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 320, 320);
      ctx.fillStyle = '#509c31';
      ctx.fillRect(30, 30, 260, 260);
      ctx.fillStyle = '#352395';
      ctx.fillRect(35, 40, 250, 120);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const blob = new Blob([png, new Uint8Array(2000)], { type: 'image/png' });
      const imageUrl = 'https://example.org/frente.png';
      const images = [{ imageUrl }];
      const search = await wait('[data-action=search-photo]');
      const originalFetch = window.fetch;
      let calls = 0;
      window.fetch = async url => {
        calls++;
        if (url === imageUrl) return new Response(blob);
        if (url.includes('cobasi') && url.includes('alternateIds_Ean')) {
          return Response.json([{ items: [
            { ean: '7896048914958', nameComplete: 'Guabi Natural Adultos Frango 15 kg', images },
            { ean: '7896048917898', nameComplete: 'Guabi Natural Adultos Frango 12 kg', images },
          ] }]);
        }
        return new Response(null, { status: 404 });
      };
      try {
        search.click();
        await wait('[data-action=confirm-photo]');
        const before = fichaList.querySelector('[data-field=ecommerceName]').value;
        const blocked = fichaList.querySelector('[data-action=send-editor]').disabled;
        fichaList.querySelector('[data-action=confirm-photo]').click();
        await wait('[data-action=send-editor]:not([disabled])');
        const selected = fichaList.querySelector('.ficha-photo-box img').src;
        const priorCalls = calls;
        fichaList.querySelector('[data-action=search-photo]').click();
        await new Promise(resolve => setTimeout(resolve, 100));
        return [before, blocked, calls === priorCalls, selected === fichaList.querySelector('.ficha-photo-box img').src,
          fichaList.querySelector('[data-field=ecommerceName]').value];
      } finally {
        window.fetch = originalFetch;
        fichaList.querySelector('[data-action=remove]').click();
        navEditor.click();
      }
    })()`);
    assert.deepEqual(result, ['', true, true, true, '']);
  });

  test('Ficha ignora GTIN interno, expande siglas ERP, exibe selo resolução · loja e placeholder de página', async () => {
    const result = await evaluate(`(async () => {
      navFicha.click();
      fichaBatchInput.value = '130999-1\\t10830\\tGN CAO SENIOR MP FRA&AR IN SC12KG';
      fichaBtnAddLines.click();
      const wait = async predicate => {
        for (let i = 0; i < 100; i++) {
          const val = predicate();
          if (val) return val;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Condição não atingida na Ficha');
      };
      const urlInput = await wait(() => fichaList.querySelector('[data-field=manualUrl]'));
      const placeholder = urlInput.getAttribute('placeholder');
      const googleHref = fichaList.querySelector('.ficha-photo-actions a').getAttribute('href');

      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 320, 320);
      ctx.fillStyle = '#2d7a47';
      ctx.fillRect(40, 30, 240, 260);
      ctx.fillStyle = '#e0a82e';
      ctx.fillRect(55, 60, 210, 110);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const blob = new Blob([png, new Uint8Array(2000)], { type: 'image/png' });
      const imageUrl = 'https://example.org/guabi-12kg-1.png';

      const originalFetch = window.fetch;
      const seenRequests = [];
      window.fetch = async url => {
        seenRequests.push(String(url));
        if (url === imageUrl) return new Response(blob);
        if (String(url).includes('cobasi') && String(url).includes('/products/search/')) {
          return Response.json([{
            productName: 'Ração Guabi Natural Cães Sênior Mini e Pequeno Frango e Arroz Integral',
            brand: 'Guabi Natural',
            items: [{
              ean: '7896048915818',
              nameComplete: 'Ração Guabi Natural Cães Sênior Mini e Pequeno Frango e Arroz Integral 12 kg',
              images: [{ imageUrl }],
            }],
          }]);
        }
        return new Response(null, { status: 404 });
      };
      try {
        fichaList.querySelector('[data-action=search-photo]').click();
        const originEl = await wait(() => fichaList.querySelector('.ficha-photo-origin'));
        return {
          placeholder,
          noInternalGtinInGoogle: !googleHref.includes('10830'),
          noEanRequest: !seenRequests.some(u => u.includes('alternateIds_Ean')),
          originBadge: originEl.textContent.trim(),
        };
      } finally {
        window.fetch = originalFetch;
        fichaList.querySelector('[data-action=remove]').click();
        navEditor.click();
      }
    })()`);
    assert.deepEqual(result, {
      placeholder: 'Colar URL da imagem ou página do produto...',
      noInternalGtinInGoogle: true,
      noEanRequest: true,
      originBadge: '320×320px · Cobasi (Nome)',
    });
  });

  test('2. Multiple real images import with accurate natural dimensions', async () => {
    const doc = await cdp.send('DOM.getDocument', { depth: -1 }, sessionId);
    const { nodeId } = await cdp.send(
      'DOM.querySelector',
      { nodeId: doc.root.nodeId, selector: '#fileInput' },
      sessionId
    );

    const files = [
      path.join(fixturesDir, '004636-1 .png'),
      path.join(fixturesDir, '004637-0.png'),
      path.join(fixturesDir, 'IMG_7891242457058_frente.png'),
      path.join(fixturesDir, 'sem-regra.png'),
    ];

    await cdp.send('DOM.setFileInputFiles', { nodeId, files }, sessionId);

    // Wait for async image loading to finish
    await evaluate(`new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (document.getElementById('cntAll').textContent === '4') return resolve(true);
        if (Date.now() - t0 > 5000) return reject(new Error('Images did not load in time'));
        setTimeout(check, 50);
      };
      check();
    })`);

    const rows = await evaluate(`Array.from(document.querySelectorAll('.img-row')).map((r) => ({
      orig: r.querySelector('.orig-name').textContent,
      dims: r.querySelector('.dim-pill').textContent,
      thumbW: r.querySelector('img').naturalWidth
    }))`);

    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows.map((r) => r.orig),
      ['004636-1 .png', '004637-0.png', 'IMG_7891242457058_frente.png', 'sem-regra.png']
    );
    assert.ok(rows[0].dims.includes('400×200'));
    assert.ok(rows[1].dims.includes('300×300'));
    assert.ok(rows[2].dims.includes('200×400'));
    assert.ok(rows[3].dims.includes('160×120'));
    assert.ok(rows.every((r) => r.thumbW > 0));
  });

  test('3. De -> Para renaming handles exact matching (with trailing space & ignoreExt off) and partial matching', async () => {
    // Switch to Excel Paste tab and input rules
    const exactState = await evaluate(`(() => {
      document.getElementById('tabExcelPaste').click();
      const comb = document.getElementById('combinedList');
      comb.value = [
        '  004636-1\\t7891242457058',
        '004637-0\\t    7891242457041',
        '7891242457058;SKU-EXATO'
      ].join('\\n');
      comb.dispatchEvent(new Event('input', { bubbles: true }));

      // Also verify behavior with optIgnoreExt UNCHECKED (regression from user screenshot)
      const optExt = document.getElementById('optIgnoreExt');
      optExt.checked = false;
      optExt.dispatchEvent(new Event('change', { bubbles: true }));

      return {
        matched: document.getElementById('cntMatched').textContent,
        unmatched: document.getElementById('cntUnmatched').textContent,
        fromSynced: document.getElementById('fromList').value,
        outputs: Array.from(document.querySelectorAll('.new-name-input')).map((i) => i.value),
      };
    })()`);

    assert.equal(exactState.matched, '2');
    assert.equal(exactState.unmatched, '2');
    assert.equal(exactState.fromSynced, '004636-1\n004637-0\n7891242457058');
    assert.deepEqual(exactState.outputs, [
      '7891242457058.png',
      '7891242457041.png',
      'IMG_7891242457058_frente.png',
      'sem-regra.png',
    ]);

    // Enable partial matching
    const partialState = await evaluate(`(() => {
      const optPartial = document.getElementById('optPartialMatch');
      optPartial.checked = true;
      optPartial.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        matched: document.getElementById('cntMatched').textContent,
        unmatched: document.getElementById('cntUnmatched').textContent,
        outputs: Array.from(document.querySelectorAll('.new-name-input')).map((i) => i.value),
      };
    })()`);

    assert.equal(partialState.matched, '3');
    assert.equal(partialState.unmatched, '1');
    assert.deepEqual(partialState.outputs, [
      '7891242457058.png',
      '7891242457041.png',
      'IMG_SKU-EXATO_frente.png',
      'sem-regra.png',
    ]);
  });

  test('4. Resizing controls and preview modal render exact target dimensions on Canvas', async () => {
    const previewDims = await evaluate(`(async () => {
      const mode = document.getElementById('resizeMode');
      mode.value = 'pad';
      mode.dispatchEvent(new Event('change', { bubbles: true }));

      const w = document.getElementById('targetWidth');
      const h = document.getElementById('targetHeight');
      w.value = '320';
      h.value = '240';
      w.dispatchEvent(new Event('input', { bubbles: true }));
      h.dispatchEvent(new Event('input', { bubbles: true }));

      // Open preview modal on first image
      document.querySelector('.img-row .thumb-wrap').click();
      await new Promise((r) => setTimeout(r, 250));
      const canvas = document.getElementById('previewCanvas');
      const meta = document.getElementById('modalMeta').textContent;
      const result = { w: canvas.width, h: canvas.height, meta };
      document.getElementById('btnCloseModal').click();
      return result;
    })()`);

    assert.equal(previewDims.w, 320);
    assert.equal(previewDims.h, 240);
    assert.ok(previewDims.meta.includes('320×240px'));
  });

  test('5. Conversion to JPG, PNG and WebP + ZIP export produces valid files with verified binary headers and dimensions', async () => {
    const formatCases = [
      {
        format: 'image/jpeg',
        ext: '.jpg',
        verify(name, data) {
          const dims = readJpegDimensions(data);
          assert.deepEqual(dims, { width: 320, height: 240 }, `Wrong JPG dimensions for ${name}`);
        },
      },
      {
        format: 'image/png',
        ext: '.png',
        verify(name, data) {
          const dims = readPngDimensions(data);
          assert.deepEqual(dims, { width: 320, height: 240 }, `Wrong PNG dimensions for ${name}`);
        },
      },
      {
        format: 'image/webp',
        ext: '.webp',
        verify(_name, data) {
          assertWebpMagic(data);
        },
      },
    ];

    for (const tc of formatCases) {
      // Clear download directory before each export
      for (const f of fs.readdirSync(downloadDir)) {
        fs.rmSync(path.join(downloadDir, f), { force: true });
      }

      await evaluate(`(() => {
        const fmt = document.getElementById('outputFormat');
        fmt.value = ${JSON.stringify(tc.format)};
        fmt.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('btnDownloadZip').click();
      })()`);

      const zipPath = await waitForFile(downloadDir, (f) => f.endsWith('.zip'));
      const zipBuf = fs.readFileSync(zipPath);
      const entries = parseAndVerifyZip(zipBuf);

      assert.deepEqual(
        entries.map((e) => e.name),
        [
          `7891242457058${tc.ext}`,
          `7891242457041${tc.ext}`,
          `IMG_SKU-EXATO_frente${tc.ext}`,
          `sem-regra${tc.ext}`,
        ]
      );

      for (const entry of entries) {
        assert.ok(entry.data.length > 50, `Exported ${entry.name} unexpectedly small`);
        tc.verify(entry.name, entry.data);
      }
    }
  });

  if (!offline) test('ZIP keeps successful images and retries only the failed image', async () => {
    for (const file of fs.readdirSync(downloadDir)) fs.rmSync(path.join(downloadDir, file));
    await evaluate(`(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function(callback) {
        HTMLCanvasElement.prototype.toBlob = original;
        callback(null);
      };
      btnDownloadZip.click();
    })()`);
    const partial = await waitForFile(downloadDir, file => file.endsWith('.zip'));
    assert.equal(parseAndVerifyZip(fs.readFileSync(partial)).length, 3);
    await until("!document.getElementById('btnRetryZip').disabled");
    assert.equal(await evaluate("document.querySelectorAll('#zipIssues li').length"), 1);
    fs.rmSync(partial);

    await evaluate("document.getElementById('btnRetryZip').click()");
    const retried = await waitForFile(downloadDir, file => file.endsWith('.zip'));
    assert.equal(parseAndVerifyZip(fs.readFileSync(retried)).length, 1);
    await until("document.getElementById('zipIssues').hidden");
  });

  if (!offline) test('Export selector downloads all, matched or unmatched images', async () => {
    for (const [scope, count] of [['matched', 3], ['unmatched', 1], ['all', 4]]) {
      for (const file of fs.readdirSync(downloadDir)) fs.rmSync(path.join(downloadDir, file));
      await evaluate(`(() => {
        const select = document.getElementById('exportScope');
        select.value = '${scope}';
        select.dispatchEvent(new Event('change'));
        btnDownloadZip.click();
      })()`);
      const zip = await waitForFile(downloadDir, file => file.endsWith('.zip'));
      const entries = parseAndVerifyZip(fs.readFileSync(zip));
      assert.equal(entries.length, count);
      assert.equal(entries.some(entry => entry.name.startsWith('sem-regra.')), scope !== 'matched');
    }
  });

  test('6. CSV report download contains UTF-8 BOM, semicolon delimiter and exact renamed mappings', async () => {
    for (const f of fs.readdirSync(downloadDir)) {
      fs.rmSync(path.join(downloadDir, f), { force: true });
    }

    await evaluate(`document.getElementById('btnExportCsv').click()`);
    const csvPath = await waitForFile(downloadDir, (f) => f.endsWith('.csv'));
    const raw = fs.readFileSync(csvPath, 'utf8');

    assert.ok(raw.startsWith('\uFEFF'), 'CSV missing UTF-8 BOM');
    const lines = raw.slice(1).split('\r\n');
    assert.equal(lines.length, 5);
    assert.equal(lines[0], '"Nome Original";"Novo Nome";"Status";"Resolucao Original";"Nova Resolucao"');
    assert.equal(lines[1], '"004636-1 .png";"7891242457058.webp";"Renomeada";"400x200";"320x240"');
    assert.equal(lines[2], '"004637-0.png";"7891242457041.webp";"Renomeada";"300x300";"320x240"');
    assert.equal(lines[3], '"IMG_7891242457058_frente.png";"IMG_SKU-EXATO_frente.webp";"Renomeada";"200x400";"320x240"');
    assert.equal(lines[4], '"sem-regra.png";"sem-regra.webp";"Mantida";"160x120";"320x240"');
  });

  async function until(expression) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Timed out: ' + expression + ' — ' + await evaluate('catalogMessage.textContent'));
  }

  test('Catalog import, ambiguous ZIP exclusion, manual choice and processed version', async () => {
    await until('!navCatalog.disabled');
    await evaluate(`(async () => {
      navCatalog.click();
      const transfer = new DataTransfer();
      transfer.items.add(new File(['nome;fornecedor;gtin;sig\\nArroz;A;4006381333931;004636-1'], 'list.csv'));
      catalogSheet.files = transfer.files;
      await catalogSheet.onchange({target:catalogSheet});
      productForm.elements.name.value = 'Feijão';
      productForm.elements.supplier.value = 'B';
      productForm.elements.gtin.value = '036000291452';
      productForm.elements.sig.value = '004636-1';
      productForm.requestSubmit();
    })()`);
    await until("catalogCount.textContent === '2 de 2'");
    await evaluate(`navEditor.click(); renameSource.value='catalog'; renameSource.onchange()`);
    assert.equal(await evaluate("document.querySelector('.catalog-picker').options.length"),3);
    await evaluate('btnDownloadZip.click()');
    const zipPath = await waitForFile(downloadDir, f => f.endsWith('.zip'));
    const entries = parseAndVerifyZip(fs.readFileSync(zipPath));
    assert.equal(entries.length,3);
    assert.equal(entries.some(e => e.name.startsWith('004636-1')),false);
    const output = await evaluate(`(() => {
      const picker = document.querySelector('.catalog-picker');
      picker.selectedIndex = 2;
      picker.dispatchEvent(new Event('change', {bubbles:true}));
      saveVersions.click();
      return document.querySelector('.new-name-input').value;
    })()`);
    assert.equal(output,'036000291452.webp');
    await until("!saveVersions.disabled && photoList.textContent.includes('Processada')");
    await evaluate("renameSource.value='rules'; renameSource.onchange()");
    assert.equal(await evaluate("document.querySelector('.new-name-input').value"),'7891242457058.webp');
  });

  test('7. Desktop UI supports List/Grid view toggle and full project lifecycle (create, open, rename, duplicate, delete with confirmation)', async () => {
    // Wait for async IndexedDB hydration to complete
    const storageMode = await evaluate(`new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (document.body.dataset.storageReady) return resolve(document.body.dataset.storageReady);
        if (Date.now() - t0 > 5000) return reject(new Error('Storage hydration timeout'));
        setTimeout(check, 40);
      };
      check();
    })`);
    assert.equal(storageMode, 'indexeddb');

    // 1. Toggle Grid / List view
    const gridOk = await evaluate(`(() => {
      document.getElementById('btnViewGrid').click();
      const isGrid = document.getElementById('imageList').classList.contains('view-grid');
      document.getElementById('btnViewList').click();
      const isList = !document.getElementById('imageList').classList.contains('view-grid');
      return { isGrid, isList };
    })()`);
    assert.deepEqual(gridOk, { isGrid: true, isList: true });

    // 2. Save current editor settings (3 rules + 320x240 pad WebP) as Project 1
    const afterCreate1 = await evaluate(`(async () => {
      document.getElementById('btnSaveProject').click();
      const input = document.getElementById('projectNameInput');
      input.value = 'Lote Produtos A';
      document.getElementById('btnConfirmProjectModal').click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        activeName: document.getElementById('activeProjectName').textContent,
        status: document.getElementById('projectStatusBadge').textContent,
        navCount: document.getElementById('navProjectsCount').textContent,
        recentText: document.getElementById('recentProjectsList').textContent,
      };
    })()`);
    assert.equal(afterCreate1.activeName, 'Lote Produtos A');
    assert.equal(afterCreate1.status, 'Salvo no navegador');
    assert.equal(afterCreate1.navCount, '1');
    assert.ok(afterCreate1.recentText.includes('Lote Produtos A'));

    // 3. Create a blank Project 2 -> clears rules & resets width to default 1000
    const afterCreate2 = await evaluate(`(async () => {
      document.getElementById('btnNewProjectTop').click();
      document.getElementById('projectNameInput').value = 'Projeto Em Branco';
      document.getElementById('optCopyCurrentConfig').checked = false;
      document.getElementById('btnConfirmProjectModal').click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        activeName: document.getElementById('activeProjectName').textContent,
        fromValue: document.getElementById('fromList').value,
        width: document.getElementById('targetWidth').value,
        navCount: document.getElementById('navProjectsCount').textContent,
      };
    })()`);
    assert.equal(afterCreate2.activeName, 'Projeto Em Branco');
    assert.equal(afterCreate2.fromValue, '');
    assert.equal(afterCreate2.width, '1000');
    assert.equal(afterCreate2.navCount, '2');

    // 4. Re-open Project 1 from Recent Projects -> restores exact rules & 320x240 WebP config
    const afterReopen = await evaluate(`(async () => {
      const items = Array.from(document.querySelectorAll('[data-recent-open]'));
      const projA = items.find((b) => b.textContent.includes('Lote Produtos A'));
      projA.click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        activeName: document.getElementById('activeProjectName').textContent,
        fromValue: document.getElementById('fromList').value,
        width: document.getElementById('targetWidth').value,
        height: document.getElementById('targetHeight').value,
        format: document.getElementById('outputFormat').value,
        mode: document.getElementById('resizeMode').value,
      };
    })()`);
    assert.equal(afterReopen.activeName, 'Lote Produtos A');
    assert.equal(afterReopen.fromValue, '004636-1\n004637-0\n7891242457058');
    assert.equal(afterReopen.width, '320');
    assert.equal(afterReopen.height, '240');
    assert.equal(afterReopen.format, 'image/webp');
    assert.equal(afterReopen.mode, 'pad');

    // 5. Switch to Projects view, rename active project, and delete blank project with confirmation modal
    const afterManage = await evaluate(`(async () => {
      document.getElementById('navProjects').click();
      const projectsVisible = !document.getElementById('viewProjects').classList.contains('hidden');

      const cards = Array.from(document.querySelectorAll('.project-card'));
      const cardA = cards.find((c) => c.textContent.includes('Lote Produtos A'));
      cardA.querySelector('[data-project-action="rename"]').click();
      document.getElementById('projectNameInput').value = 'Lote Produtos Renomeado';
      document.getElementById('btnConfirmProjectModal').click();
      await new Promise((r) => setTimeout(r, 150));

      const cards2 = Array.from(document.querySelectorAll('.project-card'));
      const cardBlank = cards2.find((c) => c.textContent.includes('Projeto Em Branco'));
      cardBlank.querySelector('[data-project-action="delete"]').click();
      const modalOpen = document.getElementById('deleteProjectModal').classList.contains('open');
      document.getElementById('btnConfirmDeleteProject').click();
      await new Promise((r) => setTimeout(r, 150));

      return {
        projectsVisible,
        modalOpen,
        remainingCount: document.getElementById('navProjectsCount').textContent,
        activeName: document.getElementById('activeProjectName').textContent,
        gridText: document.getElementById('projectsGrid').textContent,
      };
    })()`);

    assert.equal(afterManage.projectsVisible, true);
    assert.equal(afterManage.modalOpen, true);
    assert.equal(afterManage.remainingCount, '1');
    assert.equal(afterManage.activeName, 'Lote Produtos Renomeado');
    assert.ok(afterManage.gridText.includes('Lote Produtos Renomeado'));
    assert.ok(!afterManage.gridText.includes('Projeto Em Branco'));
  });

  test('8. IndexedDB persists projects, active project, unsaved edits and isolation across real F5 page reload', async () => {
    // Create a second isolated project with different rules & resize settings, then re-open Project 1 and make an unsaved edit
    await evaluate(`(async () => {
      document.getElementById('btnNewProjectTop').click();
      document.getElementById('projectNameInput').value = 'Projeto Isolado B';
      document.getElementById('optCopyCurrentConfig').checked = false;
      document.getElementById('btnConfirmProjectModal').click();
      await new Promise((r) => setTimeout(r, 150));

      const from = document.getElementById('fromList');
      const to = document.getElementById('toList');
      from.value = 'COD-B1';
      to.value = 'NOVO-B1';
      from.dispatchEvent(new Event('input', { bubbles: true }));
      const w = document.getElementById('targetWidth');
      w.value = '800';
      w.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnSaveProject').click();
      await new Promise((r) => setTimeout(r, 150));

      // Switch back to Project 1 and make an UNSAVED width edit (320 -> 640)
      const items = Array.from(document.querySelectorAll('[data-recent-open]'));
      items.find((b) => b.textContent.includes('Lote Produtos Renomeado')).click();
      await new Promise((r) => setTimeout(r, 150));
      w.value = '640';
      w.dispatchEvent(new Event('input', { bubbles: true }));
      // Wait for debounced draft auto-save (120ms)
      await new Promise((r) => setTimeout(r, 250));
    })()`);

    // Real F5 reload!
    const reloaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.reload', {}, sessionId);
    await reloaded;

    const afterReload = await evaluate(`new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (document.body.dataset.storageReady) {
          return resolve({
            storageReady: document.body.dataset.storageReady,
            navCount: document.getElementById('navProjectsCount').textContent,
            activeName: document.getElementById('activeProjectName').textContent,
            status: document.getElementById('projectStatusBadge').textContent,
            width: document.getElementById('targetWidth').value,
            fromValue: document.getElementById('fromList').value,
            recentText: document.getElementById('recentProjectsList').textContent,
          });
        }
        if (Date.now() - t0 > 5000) return reject(new Error('Reload hydration timeout'));
        setTimeout(check, 40);
      };
      check();
    })`);

    assert.equal(afterReload.storageReady, 'indexeddb');
    assert.equal(afterReload.navCount, '2');
    assert.equal(afterReload.activeName, 'Lote Produtos Renomeado');
    assert.equal(afterReload.status, 'Alterações não salvas');
    assert.equal(afterReload.width, '640');
    assert.equal(afterReload.fromValue, '004636-1\n004637-0\n7891242457058');
    assert.ok(afterReload.recentText.includes('Projeto Isolado B'));

    // Re-opening Projeto Isolado B confirms strict data isolation after F5
    const isolatedB = await evaluate(`(async () => {
      const items = Array.from(document.querySelectorAll('[data-recent-open]'));
      items.find((b) => b.textContent.includes('Projeto Isolado B')).click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        activeName: document.getElementById('activeProjectName').textContent,
        status: document.getElementById('projectStatusBadge').textContent,
        fromValue: document.getElementById('fromList').value,
        width: document.getElementById('targetWidth').value,
      };
    })()`);
    assert.equal(isolatedB.activeName, 'Projeto Isolado B');
    assert.equal(isolatedB.status, 'Salvo no navegador');
    assert.equal(isolatedB.fromValue, 'COD-B1');
    assert.equal(isolatedB.width, '800');
  });

  test('9. Real Chrome IndexedDB upgrades v1 database to v2 preserving legacy project data', async () => {
    // Reset DB and seed a real v1 EditorImagensDB with legacy imageCountSnapshot field
    await evaluate(`new Promise((resolve, reject) => {
      const delReq = indexedDB.deleteDatabase('EditorImagensDB');
      delReq.onerror = () => reject(delReq.error);
      delReq.onsuccess = () => {
        const openV1 = indexedDB.open('EditorImagensDB', 1);
        openV1.onupgradeneeded = () => {
          const db = openV1.result;
          const ps = db.createObjectStore('projects', { keyPath: 'id' });
          ps.createIndex('updatedAt', 'updatedAt', { unique: false });
          db.createObjectStore('app_state', { keyPath: 'key' });
        };
        openV1.onerror = () => reject(openV1.error);
        openV1.onsuccess = () => {
          const db = openV1.result;
          const tx = db.transaction(['projects', 'app_state'], 'readwrite');
          tx.objectStore('projects').put({
            id: 'chrome-v1-proj',
            name: 'Migrado Chrome v1',
            createdAt: '2026-12-10T12:00:00.000Z',
            updatedAt: '2026-12-10T12:00:00.000Z',
            fromText: '111111',
            toText: '222222',
            imageCountSnapshot: 77,
            resizeConfig: { enabled: true, mode: 'fit', width: 500, height: 500, format: 'original', quality: 92 },
          });
          tx.objectStore('app_state').put({ key: 'workspace', activeProjectId: 'chrome-v1-proj', isDirty: false });
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => reject(tx.error);
        };
      };
    })`);

    const reloaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.reload', {}, sessionId);
    await reloaded;

    const migratedCheck = await evaluate(`new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (!document.body.dataset.storageReady) {
          if (Date.now() - t0 > 5000) return reject(new Error('Migration hydration timeout'));
          return setTimeout(check, 40);
        }
        const req = indexedDB.open('EditorImagensDB');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects'], 'readonly');
          const store = tx.objectStore('projects');
          const hasNameIdx = store.indexNames.contains('name');
          const getReq = store.get('chrome-v1-proj');
          getReq.onsuccess = () => {
            const rec = getReq.result;
            const version = db.version;
            db.close();
            resolve({
              version,
              hasNameIdx,
              activeName: document.getElementById('activeProjectName').textContent,
              fromValue: document.getElementById('fromList').value,
              schemaVersion: rec?.schemaVersion,
              hasLegacyCount: rec ? ('imageCountSnapshot' in rec) : true,
            });
          };
        };
      };
      check();
    })`);

    assert.equal(migratedCheck.version, 2);
    assert.equal(migratedCheck.hasNameIdx, true);
    assert.equal(migratedCheck.activeName, 'Migrado Chrome v1');
    assert.equal(migratedCheck.fromValue, '111111');
    assert.equal(migratedCheck.schemaVersion, 2);
    assert.equal(migratedCheck.hasLegacyCount, false);
  });

  test('Catalog search and saved photo survive reload independently of project migrations', async () => {
    await until('!navCatalog.disabled');
    await evaluate("navCatalog.click(); catalogSearch.value='036000291452'; catalogSearch.oninput()");
    assert.equal(await evaluate('catalogCount.textContent'),'1 de 2');
    await evaluate("document.querySelector('[data-edit]').click()");
    await until("photoList.querySelector('img')?.naturalWidth === 320");
    assert.equal(await evaluate('productForm.elements.sig.value'),'004636-1');
    await evaluate("photoList.querySelector('button').click()");
    await until("document.querySelector('.img-row img')?.naturalWidth > 0");
  });

  if (!offline) test('Save GTIN, SIG and photo together and recover by either code', async () => {
    await evaluate(`(async () => {
      navCatalog.click();
      productForm.reset();
      productForm.elements.name.value = 'Produto com foto';
      productForm.elements.gtin.value = '96385074';
      productForm.elements.sig.value = 'SIG-FOTO-77';
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], 'original.png', {type:'image/png'}));
      productForm.elements.originals.files = transfer.files;
      productForm.requestSubmit();
    })()`);
    await until("photoList.querySelector('img')?.naturalWidth === 16");
    for (const code of ['96385074', 'SIG-FOTO-77']) {
      await evaluate(`catalogSearch.value='${code}'; catalogSearch.oninput();`);
      assert.ok(await evaluate("catalogResults.textContent.includes('Produto com foto')"));
      assert.ok(await evaluate("catalogResults.textContent.includes('96385074') && catalogResults.textContent.includes('SIG-FOTO-77')"));
    }
    // Keep the fixture catalogue unchanged for subsequent tests.
    await evaluate("(() => { const original = window.confirm; window.confirm = () => true; try { catalogResults.querySelector('[data-delete]').click(); } finally { window.confirm = original; } })()");
    await until("catalogCount.textContent === '0 de 2'");
  });

  test('Duplicate dialog merges aliases, then permits an intentional duplicate', async () => {
    await evaluate(`navCatalog.click(); productForm.reset();
      productForm.elements.name.value='Alternativo';
      productForm.elements.supplier.value='B';
      productForm.elements.sig.value='004636-1';
      productForm.elements.sigs.value='ALT-02';
      productForm.requestSubmit()`);
    await until('catalogConflict.open');
    await evaluate(`catalogConflict.querySelector('[value="merge"]').click()`);
    await until("productForm.elements.name.value==='Feijão' && productForm.elements.sigs.value==='ALT-02'");
    assert.equal(await evaluate('catalogCount.textContent'),'2 de 2');
    await evaluate(`productForm.reset(); productForm.elements.name.value='Separado';
      productForm.elements.supplier.value='B';
      productForm.elements.sig.value='004636-1'; productForm.requestSubmit()`);
    await until('catalogConflict.open');
    await evaluate(`catalogConflict.querySelector('[value="separate"]').click()`);
    await until("catalogCount.textContent==='3 de 3'");
  });

  if (!offline) test('Cloud conflict screen compares versions and submits a conditional update', async () => {
    const setup = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source:`(() => {
      const realFetch = window.fetch;
      const space = {id:'00000000-0000-4000-8000-000000000011',
        owner_id:'00000000-0000-4000-8000-000000000012', name:'Teste'};
      const row = {id:'00000000-0000-4000-8000-000000000013', workspace_id:space.id,
        name:'Versão remota', version:2, deleted_at:null};
      const team = {...space,id:'00000000-0000-4000-8000-000000000014',name:'Equipe de teste'};
      const teams = [team];
      window.cloudFixture = {space,row,team};
      window.confirm = () => true;
      window.fetch = (input, options) => {
        const url = new URL(input, location.href);
        if (!url.hostname.endsWith('.supabase.co')) return realFetch(input, options);
        if (url.pathname.endsWith('/token')) return Promise.resolve(Response.json({
          access_token:'fixture', expires_in:3600, user:{id:space.owner_id,email:'fixture@example.test'}
        }));
        if (url.pathname.endsWith('/workspaces')) return Promise.resolve(Response.json(
          url.searchParams.get('kind') === 'eq.team' ? teams : [space]));
        if (url.pathname.endsWith('/editor_create_team')) {
          const created = {...team,id:'00000000-0000-4000-8000-000000000015',
            name:JSON.parse(options.body).team_name};
          teams.push(created);
          return Promise.resolve(Response.json(created.id));
        }
        if (url.pathname.endsWith('/editor_team_members')) return Promise.resolve(Response.json([
          {user_id:space.owner_id,email:'fixture@example.test',role:'owner'}
        ]));
        if (url.pathname.endsWith('/editor_invite_member')) {
          window.cloudFixture.invite = JSON.parse(options.body);
          return Promise.resolve(Response.json('00000000-0000-4000-8000-000000000016'));
        }
        if (url.pathname.endsWith('/products')) {
          if (options.method === 'PATCH') {
            window.cloudFixture.condition = url.searchParams.get('version');
            Object.assign(row, JSON.parse(options.body), {version:3});
          }
          return Promise.resolve(Response.json([row]));
        }
        return Promise.resolve(Response.json({}));
      };
    })()`}, sessionId);
    try {
      await cdp.send('Page.reload', {}, sessionId);
      await until('typeof cloudFixture !== "undefined" && typeof document.getElementById("accountForm")?.onsubmit === "function"');
      await evaluate(`(async () => {
        const {openSyncQueue} = await import('./src/cloud/sync-queue.js');
        const {scopedRecords} = await import('./src/cloud/sync-records.js');
        const {space,row} = cloudFixture;
        const db = await openSyncQueue();
        await scopedRecords(db,space.owner_id,space.id).stage('products',row.id,
          {name:'Minha versão'},1,crypto.randomUUID());
        db.close();
        navAccount.click();
        accountForm.elements.email.value = 'fixture@example.test';
        accountForm.elements.password.value = 'senha-de-teste';
        accountForm.requestSubmit();
      })()`);
      await until("accountStatus.textContent.includes('fixture@example.test')");
      await evaluate(`[...viewAccount.querySelectorAll('button')].find(b =>
        b.textContent === 'Revisar conflitos de sincronização').click()`);
      await until("viewAccount.textContent.includes('Versão remota') && viewAccount.textContent.includes('Minha versão')");
      await evaluate(`[...viewAccount.querySelectorAll('button')].find(b =>
        b.textContent === 'Aplicar meus dados à versão exibida').click()`);
      await until("viewAccount.textContent.includes('Alterações aplicadas na nuvem.')");
      assert.deepEqual(await evaluate('[cloudFixture.condition, cloudFixture.row.name]'), ['eq.2','Minha versão']);
      await evaluate(`(() => {
        const select = viewAccount.querySelector('select');
        select.value = cloudFixture.team.id;
        select.dispatchEvent(new Event('change'));
      })()`);
      await until("viewAccount.textContent.includes('Espaço ativo: Equipe de teste')");
      assert.equal(await evaluate("viewAccount.textContent.includes('Minha versão')"), false);
      await evaluate(`(() => {
        const form = [...viewAccount.querySelectorAll('form')].find(f => f.textContent.includes('Criar equipe'));
        form.querySelector('input').value = 'Nova equipe E2E';
        form.requestSubmit();
      })()`);
      await until("viewAccount.textContent.includes('Espaço ativo: Nova equipe E2E')");
      await until("viewAccount.textContent.includes('Gerar convite')");
      await evaluate(`(() => {
        const form = [...viewAccount.querySelectorAll('form')].find(f => f.textContent.includes('Gerar convite'));
        form.querySelector('input').value = 'membro@example.test';
        form.requestSubmit();
      })()`);
      await until("viewAccount.textContent.includes('00000000-0000-4000-8000-000000000016')");
      assert.equal(await evaluate('cloudFixture.invite.recipient'), 'membro@example.test');
    } finally {
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', {identifier:setup.identifier}, sessionId);
    }
  });

  test('10. Browser console had zero errors, zero uncaught exceptions and zero HTTP 4xx/5xx failures', () => {
    assert.deepEqual(consoleErrors, [], `Console errors detected: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageExceptions, [], `Uncaught exceptions detected: ${pageExceptions.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed HTTP requests: ${failedRequests.join('; ')}`);
  });
}
