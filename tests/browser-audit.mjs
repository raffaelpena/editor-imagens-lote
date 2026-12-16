// Run after installing Playwright in tests/browser-tools and its browser binaries.
import { chromium, firefox, webkit } from './browser-tools/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { crc32 } from '../src/core/zip-builder.js';

const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const prefix = '/editor-imagens-lote/';
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png'};
let serverOffline = false;
const server = createServer(async (req, res) => {
  if (serverOffline) { res.writeHead(503).end(); return; }
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const relative = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : null;
  const file = relative === null ? '' : resolve(root, relative || 'index.html');
  if (!file.startsWith(root + sep)) { res.writeHead(404).end(); return; }
  try {
    const content = await readFile(file);
    res.writeHead(200, {'Content-Type':types[extname(file)] || 'application/octet-stream', 'Cache-Control':'no-store'}).end(content);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port + prefix;

function verifyZip(bytes, count) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), count);
  let offset = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index++) {
    assert.equal(view.getUint32(offset, true), 0x02014b50);
    const size = view.getUint32(offset + 24, true);
    const local = view.getUint32(offset + 42, true);
    assert.equal(view.getUint32(local, true), 0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const image = bytes.subarray(start, start + size);
    assert.equal(crc32(image), view.getUint32(offset + 16, true));
    const png = new DataView(image.buffer, image.byteOffset, image.byteLength);
    assert.equal(png.getUint32(0), 0x89504e47);
    assert.equal(png.getUint32(16), 128);
    assert.equal(png.getUint32(20), 128);
    offset += 46 + view.getUint16(offset + 28, true) +
      view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
}

try {
  for (const [name, engine] of Object.entries({chromium, firefox, webkit})) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
    const executablePath = name === 'chromium' ? process.env.CHROME_PATH : undefined;
    const browser = await engine.launch({headless:true, executablePath});
    try {
      const context = await browser.newContext({acceptDownloads:true});
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      await page.locator('#fileInput').waitFor({state:'attached'});
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 160; canvas.height = 120;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#5484b2'; ctx.fillRect(0, 0, 160, 120);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      const files = Array.from({length:120}, (_, index) => ({
        name:'foto-' + index + '.png', mimeType:'image/png', buffer:Buffer.from(png, 'base64')
      }));
      const start = performance.now();
      await page.locator('#fileInput').setInputFiles(files);
      await page.waitForFunction(() => document.getElementById('cntAll').textContent === '120');
      const imported = performance.now();
      await page.locator('#resizeMode').selectOption('pad');
      await page.locator('#targetWidth').fill('128');
      await page.locator('#targetHeight').fill('128');
      await page.locator('#outputFormat').selectOption('image/png');
      const downloadPromise = page.waitForEvent('download', {timeout:120000});
      await page.locator('#btnDownloadZip').click();
      const download = await downloadPromise;
      const zip = await readFile(await download.path());
      verifyZip(zip, files.length);
      await page.waitForFunction(() => document.getElementById('offlineStatus').textContent === 'Editor disponível offline');
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      // WebKit's network emulation can fail navigation before its service worker runs.
      // Make the origin unavailable for every engine and additionally emulate offline where supported.
      serverOffline = true;
      if (name !== 'webkit') await context.setOffline(true);
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('#fileInput').waitFor({state:'attached'});
      await page.locator('#fileInput').setInputFiles([files[0]]);
      await page.waitForFunction(() => document.getElementById('cntAll').textContent === '1');
      assert.deepEqual(errors, []);
      console.log(name, JSON.stringify({images:files.length, importMs:Math.round(imported-start),
        exportMs:Math.round(performance.now()-imported), zipBytes:zip.length}));
      await context.close();
      serverOffline = false;
    } finally { await browser.close(); }
  }
} finally { server.close(); }
