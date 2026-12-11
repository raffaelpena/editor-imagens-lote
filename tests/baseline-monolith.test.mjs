import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerCoreRegressionTests } from './shared-regression-cases.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);

if (!scriptMatch) {
  throw new Error('Inline <script> not found in index.html (this baseline test targets the pre-extraction monolith).');
}

const script = scriptMatch[1];

// Extract pure core blocks directly from the untouched index.html to establish baseline behavior
const rulesHelpers = script.match(/const IMAGE_EXT_RE =[\s\S]*?function parseCombinedLine[\s\S]*?\n      \}/)[0];
const matchBlock = script.match(/function getTargetExt[\s\S]*?function computeMatchWithRules[\s\S]*?\n      \}/)[0];
const resizeBlock = script.match(/function computeTargetDimensions[\s\S]*?async function processImageToBytes[\s\S]*?\n      \}/)[0];
const zipBlock = script.match(/const crcTable =[\s\S]*?function buildZipBlob[\s\S]*?\n      \}/)[0];
const dedupeBlock = script.match(/function deduplicateName[\s\S]*?\n      \}/)[0];

function buildAdapter(overrides = {}) {
  const el = {
    outputFormat: { value: overrides.outputFormat ?? 'original' },
    optIgnoreExt: { checked: overrides.ignoreExt ?? true },
    optPartialMatch: { checked: overrides.partial ?? false },
  };
  const factory = new Function(
    'el',
    [rulesHelpers, matchBlock, resizeBlock, zipBlock, dedupeBlock].join('\n') +
      '\nreturn { cleanText, splitFilename, splitRuleName, sanitizeFilenamePart, parseCombinedLine, getTargetExt, computeMatchWithRules, computeTargetDimensions, resolveMimeType, processImageToBytes, crc32, buildZipBlob, deduplicateName };'
  );
  return factory(el);
}

const defaultAdapter = buildAdapter();

const api = {
  ...defaultAdapter,
  getTargetExt(origExt, outputFormat = 'original') {
    return buildAdapter({ outputFormat }).getTargetExt(origExt);
  },
  computeMatchWithRules(img, rulesList, opts = {}) {
    return buildAdapter(opts).computeMatchWithRules(img, rulesList);
  },
};

registerCoreRegressionTests(test, () => api);
