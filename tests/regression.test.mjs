import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SAMPLE_RULES,
  cleanText,
  splitFilename,
  splitRuleName,
  sanitizeFilenamePart,
  parseCombinedLine,
  parseSideBySideText,
  parseCombinedText,
  countDuplicateFromKeys,
  detectTwoColumnPaste,
  getTargetExt,
  computeMatchWithRules,
  countSwappedMatches,
} from '../src/core/rules.js';
import {
  computeTargetDimensions,
  resolveMimeType,
  processImageToBytes,
} from '../src/core/image-processor.js';
import {
  crc32,
  buildZipBlob,
  deduplicateName,
} from '../src/core/zip-builder.js';
import {
  buildCsvReport,
  formatBytes,
  escapeHtml,
} from '../src/core/csv-exporter.js';
import { registerCoreRegressionTests } from './shared-regression-cases.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// ------------------------------------------------------------------
// A. Run the EXACT SAME 13 baseline regression cases against src/core/*
// ------------------------------------------------------------------
registerCoreRegressionTests(test, () => ({
  cleanText,
  splitFilename,
  splitRuleName,
  sanitizeFilenamePart,
  parseCombinedLine,
  getTargetExt,
  computeMatchWithRules,
  computeTargetDimensions,
  resolveMimeType,
  processImageToBytes,
  crc32,
  buildZipBlob,
  deduplicateName,
}));

// ------------------------------------------------------------------
// B. Additional tests for extracted helpers, CSV and DOM contract
// ------------------------------------------------------------------
test('parseSideBySideText and parseCombinedText parse rules and report incomplete/invalid lines', () => {
  const sbs = parseSideBySideText('7891242457058\n7891242457041\n7891242211308\n', '004636-1\n004637-0\n');
  assert.equal(sbs.rules.length, 2);
  assert.equal(sbs.leftLineCount, 3);
  assert.equal(sbs.rightLineCount, 2);
  assert.equal(sbs.incompleteCount, 1);

  const comb = parseCombinedText('7891242457058\t004636-1\nlinha_sem_par\n7891242457041;004637-0');
  assert.equal(comb.rules.length, 2);
  assert.equal(comb.invalidCount, 1);

  assert.equal(countDuplicateFromKeys([{ from: 'A', to: '1' }, { from: 'a', to: '2' }]), 1);
  assert.equal(SAMPLE_RULES.length, 20);
});

test('detectTwoColumnPaste detects Excel pastes and ignores single-column pastes', () => {
  const twoCol = detectTwoColumnPaste('7891242457058\t004636-1\n7891242457041\t004637-0');
  assert.equal(twoCol.length, 2);
  assert.deepEqual(twoCol[0], { from: '7891242457058', to: '004636-1' });

  const oneCol = detectTwoColumnPaste('7891242457058\n7891242457041');
  assert.equal(oneCol, null);
});

test('countSwappedMatches detects when images match right column instead of left column', () => {
  const rules = [
    { from: '7891242457058', to: '004636-1' },
    { from: '7891242457041', to: '004637-0' },
  ];
  const images = [
    { name: '004636-1 .jpg', customName: null },
    { name: '004637-0.jpg', customName: null },
  ];
  assert.equal(countSwappedMatches(images, rules, { ignoreExt: false }), 2);
});

test('buildCsvReport includes UTF-8 BOM, semicolon delimiter, quote escaping and deduplication', () => {
  const csv = buildCsvReport([
    {
      originalName: '004636-1 .jpg',
      outputName: '7891242457058.jpg',
      matched: true,
      origWidth: 478,
      origHeight: 598,
      outWidth: 800,
      outHeight: 600,
    },
    {
      originalName: 'duplicado "aspas".jpg',
      outputName: '7891242457058.jpg',
      matched: true,
      origWidth: 1200,
      origHeight: 1200,
      outWidth: 800,
      outHeight: 600,
    },
  ]);

  assert.ok(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '"Nome Original";"Novo Nome";"Status";"Resolucao Original";"Nova Resolucao"');
  assert.equal(lines[1], '"004636-1 .jpg";"7891242457058.jpg";"Renomeada";"478x598";"800x600"');
  assert.equal(lines[2], '"duplicado ""aspas"".jpg";"7891242457058_2.jpg";"Renomeada";"1200x1200";"800x600"');

  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(escapeHtml('<script>"a&b"</script>'), '&lt;script&gt;&quot;a&amp;b&quot;&lt;/script&gt;');
});

test('index.html DOM contract matches every getElementById referenced in src/app.js', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'src', 'app.js'), 'utf8');

  assert.match(html, /<link\s+rel="stylesheet"\s+href="\.\/src\/styles\.css"\s*\/>/);
  assert.match(html, /<script\s+type="module"\s+src="\.\/src\/app\.js"><\/script>/);

  const referencedIds = [...appJs.matchAll(/document\.getElementById\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(referencedIds.length >= 50, `Expected >=50 DOM IDs, found ${referencedIds.length}`);

  for (const id of referencedIds) {
    assert.ok(
      html.includes(`id="${id}"`),
      `Missing DOM element id="${id}" in index.html referenced by src/app.js`
    );
  }
});
