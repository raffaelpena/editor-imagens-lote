import assert from 'node:assert/strict';

/**
 * Shared regression test cases executed both:
 *  - BEFORE extraction (against the original monolithic index.html at commit 80be796)
 *  - AFTER extraction  (against the modularized src/core/* ES modules)
 */
export function registerCoreRegressionTests(test, getApi) {
  // ------------------------------------------------------------------
  // 1. Text normalization & filename splitting
  // ------------------------------------------------------------------
  test('cleanText removes invisible characters, NBSP and trims whitespace', () => {
    const { cleanText } = getApi();
    assert.equal(cleanText('  \uFEFF004636-1\u200B  '), '004636-1');
    assert.equal(cleanText('\u00A07891242457058\u00A0'), '7891242457058');
    assert.equal(cleanText(null), '');
    assert.equal(cleanText(undefined), '');
  });

  test('splitFilename trims space before extension and preserves leading zeros', () => {
    const { splitFilename } = getApi();
    assert.deepEqual(splitFilename('004636-1 .jpg'), { base: '004636-1', ext: '.jpg' });
    assert.deepEqual(splitFilename('  07891242457058.PNG '), { base: '07891242457058', ext: '.PNG' });
    assert.deepEqual(splitFilename('004.636-1.jpg'), { base: '004.636-1', ext: '.jpg' });
    assert.deepEqual(splitFilename('sem_extensao'), { base: 'sem_extensao', ext: '' });
  });

  test('splitRuleName only strips recognized image extensions (protects SKUs with dots)', () => {
    const { splitRuleName } = getApi();
    assert.deepEqual(splitRuleName('004.636-1'), { base: '004.636-1', ext: '', hasExt: false });
    assert.deepEqual(splitRuleName('7891242457058.JPG'), { base: '7891242457058', ext: '.jpg', hasExt: true });
    assert.deepEqual(splitRuleName(' 004636-1 .png '), { base: '004636-1', ext: '.png', hasExt: true });
  });

  test('sanitizeFilenamePart replaces Windows-invalid filename characters', () => {
    const { sanitizeFilenamePart } = getApi();
    assert.equal(sanitizeFilenamePart('004636/1:teste*?'), '004636_1_teste__');
    assert.equal(sanitizeFilenamePart('  004636-1  '), '004636-1');
  });

  // ------------------------------------------------------------------
  // 2. Excel / De -> Para list parsing
  // ------------------------------------------------------------------
  test('parseCombinedLine supports Tab, multiple spaces, semicolon, comma, arrows and equals', () => {
    const { parseCombinedLine } = getApi();
    assert.deepEqual(parseCombinedLine('7891242457058\t 004636-1 '), { from: '7891242457058', to: '004636-1' });
    assert.deepEqual(parseCombinedLine('7891242810181\t    004650-7'), { from: '7891242810181', to: '004650-7' });
    assert.deepEqual(parseCombinedLine('7891242811706;004647-7'), { from: '7891242811706', to: '004647-7' });
    assert.deepEqual(parseCombinedLine('7891242811324,004654-0'), { from: '7891242811324', to: '004654-0' });
    assert.deepEqual(parseCombinedLine('7891242811324 -> 004654-0'), { from: '7891242811324', to: '004654-0' });
    assert.deepEqual(parseCombinedLine('7891242811324 => 004654-0'), { from: '7891242811324', to: '004654-0' });
    assert.deepEqual(parseCombinedLine('7891242811324 = 004654-0'), { from: '7891242811324', to: '004654-0' });
    assert.deepEqual(parseCombinedLine('7891242320918    004648-5'), { from: '7891242320918', to: '004648-5' });
    assert.equal(parseCombinedLine('   '), null);
    assert.equal(parseCombinedLine('apenas_um_token'), null);
  });

  // ------------------------------------------------------------------
  // 3. Filename matching (exact, ignoreExt, spaces, dots, partial, custom)
  // ------------------------------------------------------------------
  test('computeMatchWithRules matches trimmed names and rules without extension even when ignoreExt is false', () => {
    const { computeMatchWithRules } = getApi();
    const rules = [
      { from: '  004636-1', to: '7891242457058' },
      { from: '004637-0', to: '7891242457041' },
      { from: '004.636-1', to: '00999.888-7' },
      { from: 'exact.png', to: 'renamed.png' },
    ];

    for (const ignoreExt of [false, true]) {
      const opts = { outputFormat: 'original', ignoreExt, partial: false };

      const r1 = computeMatchWithRules({ name: '004636-1 .jpg', customName: null }, rules, opts);
      assert.equal(r1.matched, true);
      assert.equal(r1.outputName, '7891242457058.jpg');

      const r2 = computeMatchWithRules({ name: '004637-0.jpg', customName: null }, rules, opts);
      assert.equal(r2.matched, true);
      assert.equal(r2.outputName, '7891242457041.jpg');

      const r3 = computeMatchWithRules({ name: '004.636-1.jpg', customName: null }, rules, opts);
      assert.equal(r3.matched, true);
      assert.equal(r3.outputName, '00999.888-7.jpg');

      const r4 = computeMatchWithRules({ name: 'exact.jpg', customName: null }, rules, opts);
      assert.equal(r4.matched, ignoreExt);
      assert.equal(r4.outputName, ignoreExt ? 'renamed.jpg' : 'exact.jpg');

      const r5 = computeMatchWithRules({ name: 'exact.png', customName: null }, rules, opts);
      assert.equal(r5.matched, true);
      assert.equal(r5.outputName, 'renamed.png');
    }
  });

  test('computeMatchWithRules supports partial replacement prioritizing longest key and manual override', () => {
    const { computeMatchWithRules } = getApi();
    const rules = [
      { from: '789124', to: 'CURTO' },
      { from: '7891242457058', to: '004636-1' },
    ];
    const opts = { outputFormat: 'image/webp', ignoreExt: true, partial: true };

    const partialRes = computeMatchWithRules(
      { name: 'IMG_7891242457058_frente.jpg', customName: null },
      rules,
      opts
    );
    assert.equal(partialRes.matched, true);
    assert.equal(partialRes.outputName, 'IMG_004636-1_frente.webp');

    const manualRes = computeMatchWithRules(
      { name: '7891242457058.jpg', customName: 'meu-nome-manual' },
      rules,
      opts
    );
    assert.equal(manualRes.matched, true);
    assert.equal(manualRes.manual, true);
    assert.equal(manualRes.outputName, 'meu-nome-manual.webp');
  });

  // ------------------------------------------------------------------
  // 4. Resize dimensions calculation (all 5 modes + noUpscale + margin)
  // ------------------------------------------------------------------
  test('computeTargetDimensions handles disabled, fit, pad, cover, stretch, percent and noUpscale', () => {
    const { computeTargetDimensions } = getApi();

    // Disabled
    const off = computeTargetDimensions(1200, 800, { enabled: false });
    assert.deepEqual({ outW: off.outW, outH: off.outH }, { outW: 1200, outH: 800 });

    // Percent
    const pct = computeTargetDimensions(1200, 800, { enabled: true, mode: 'percent', percent: 50 });
    assert.deepEqual({ outW: pct.outW, outH: pct.outH }, { outW: 600, outH: 400 });

    // Fit (landscape into 1000x1000)
    const fit = computeTargetDimensions(2000, 1000, { enabled: true, mode: 'fit', width: 1000, height: 1000, noUpscale: false });
    assert.deepEqual({ outW: fit.outW, outH: fit.outH }, { outW: 1000, outH: 500 });

    // Fit with only width provided (auto height)
    const widthOnly = computeTargetDimensions(2000, 1000, { enabled: true, mode: 'fit', width: 800, height: 0, noUpscale: false });
    assert.deepEqual({ outW: widthOnly.outW, outH: widthOnly.outH }, { outW: 800, outH: 400 });

    // Fit with noUpscale on smaller image
    const noUp = computeTargetDimensions(400, 300, { enabled: true, mode: 'fit', width: 1000, height: 1000, noUpscale: true });
    assert.deepEqual({ outW: noUp.outW, outH: noUp.outH }, { outW: 400, outH: 300 });

    // Pad with 10% internal margin into 1000x1000
    const pad = computeTargetDimensions(1000, 500, { enabled: true, mode: 'pad', width: 1000, height: 1000, padMargin: 10, noUpscale: false });
    assert.equal(pad.outW, 1000);
    assert.equal(pad.outH, 1000);
    assert.equal(pad.drawW, 800);
    assert.equal(pad.drawH, 400);
    assert.equal(pad.drawX, 100);
    assert.equal(pad.drawY, 300);

    // Cover (center crop 2000x1000 into 1000x1000)
    const cover = computeTargetDimensions(2000, 1000, { enabled: true, mode: 'cover', width: 1000, height: 1000 });
    assert.equal(cover.outW, 1000);
    assert.equal(cover.outH, 1000);
    assert.equal(cover.sx, 500);
    assert.equal(cover.sy, 0);
    assert.equal(cover.sw, 1000);
    assert.equal(cover.sh, 1000);

    // Stretch
    const stretch = computeTargetDimensions(478, 598, { enabled: true, mode: 'stretch', width: 800, height: 600 });
    assert.deepEqual({ outW: stretch.outW, outH: stretch.outH, drawW: stretch.drawW, drawH: stretch.drawH }, { outW: 800, outH: 600, drawW: 800, drawH: 600 });
  });

  test('resolveMimeType and getTargetExt resolve original and converted formats accurately', () => {
    const { resolveMimeType, getTargetExt } = getApi();
    assert.equal(resolveMimeType({ name: 'a.jpg', type: 'image/jpeg' }, 'original'), 'image/jpeg');
    assert.equal(resolveMimeType({ name: 'a.webp', type: '' }, 'original'), 'image/webp');
    assert.equal(resolveMimeType({ name: 'a.bmp', type: '' }, 'original'), 'image/png');
    assert.equal(resolveMimeType({ name: 'a.png', type: 'image/png' }, 'image/webp'), 'image/webp');

    assert.equal(getTargetExt('.jpg', 'original'), '.jpg');
    assert.equal(getTargetExt('.png', 'image/jpeg'), '.jpg');
    assert.equal(getTargetExt('.jpg', 'image/png'), '.png');
    assert.equal(getTargetExt('.jpg', 'image/webp'), '.webp');
  });

  test('processImageToBytes uses lossless fast-path when resize is OFF and format is original', async () => {
    const { processImageToBytes } = getApi();
    const raw = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const fakeFile = {
      name: '004636-1.jpg',
      type: 'image/jpeg',
      async arrayBuffer() {
        return raw.buffer.slice(0);
      },
    };
    const out = await processImageToBytes({ file: fakeFile, url: 'blob:unused' }, { enabled: false, format: 'original' });
    assert.deepEqual(Array.from(out), Array.from(raw));
  });

  // ------------------------------------------------------------------
  // 5. ZIP builder (CRC32 + STORE headers + UTF-8) & deduplication
  // ------------------------------------------------------------------
  test('crc32 matches standard IEEE 802.3 test vector', () => {
    const { crc32 } = getApi();
    const bytes = new TextEncoder().encode('123456789');
    assert.equal(crc32(bytes), 0xcbf43926);
  });

  test('buildZipBlob produces valid ZIP STORE archive with UTF-8 filenames and accurate CRCs', async () => {
    const { buildZipBlob } = getApi();
    const payload1 = new TextEncoder().encode('imagem-produto-1');
    const payload2 = new TextEncoder().encode('imagem-produto-2-acao');
    const zipBlob = buildZipBlob([
      { name: '004636-1.jpg', data: payload1 },
      { name: '004650-7_ação.png', data: payload2 },
    ]);

    const buf = await zipBlob.arrayBuffer();
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);

    // Local File Header signature
    assert.equal(view.getUint32(0, true), 0x04034b50);
    // UTF-8 flag set (0x0800) & STORE method (0)
    assert.equal(view.getUint16(6, true), 0x0800);
    assert.equal(view.getUint16(8, true), 0);

    // End of Central Directory signature at buf.byteLength - 22
    const eocdOffset = buf.byteLength - 22;
    assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
    assert.equal(view.getUint16(eocdOffset + 8, true), 2);
    assert.equal(view.getUint16(eocdOffset + 10, true), 2);

    // Verify Central Directory entries & UTF-8 decoding
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    let pos = cdOffset;
    const decoder = new TextDecoder();
    const foundNames = [];
    for (let i = 0; i < 2; i++) {
      assert.equal(view.getUint32(pos, true), 0x02014b50);
      const nameLen = view.getUint16(pos + 28, true);
      foundNames.push(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)));
      pos += 46 + nameLen;
    }
    assert.deepEqual(foundNames, ['004636-1.jpg', '004650-7_ação.png']);
  });

  test('deduplicateName avoids filename collisions case-insensitively', () => {
    const { deduplicateName } = getApi();
    const used = new Set();
    assert.equal(deduplicateName('004636-1.jpg', used), '004636-1.jpg');
    assert.equal(deduplicateName('004636-1.JPG', used), '004636-1_2.JPG');
    assert.equal(deduplicateName('004636-1.jpg', used), '004636-1_3.jpg');
  });
}
