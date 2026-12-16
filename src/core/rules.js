// Core rules parsing and filename matching logic
// Extracted 1:1 from the original monolithic index.html (commit 80be796)

export const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|svg|ico)$/i;

export const SAMPLE_RULES = [
  ['7891242457058', '004636-1'],
  ['7891242457041', '004637-0'],
  ['7891242211308', '004638-8'],
  ['7891242224025', '004639-6'],
  ['7891242810747', '004640-0'],
  ['7891242220218', '004641-8'],
  ['7891242810655', '004642-6'],
  ['7891242810266', '004649-3'],
  ['7891242810181', '004650-7'],
  ['7891242810945', '004655-8'],
  ['7891242810976', '004643-4'],
  ['7891242810983', '004644-2'],
  ['7891242811010', '004651-5'],
  ['7891242811027', '004652-3'],
  ['7891242811263', '004645-0'],
  ['7891242811270', '004646-9'],
  ['7891242811300', '004653-1'],
  ['7891242811324', '004654-0'],
  ['7891242811706', '004647-7'],
  ['7891242320918', '004648-5'],
];

export function cleanText(str) {
  return String(str || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
}

export function splitFilename(filename) {
  const cleaned = cleanText(filename);
  const dot = cleaned.lastIndexOf('.');
  if (dot <= 0) return { base: cleaned, ext: '' };
  return { base: cleaned.slice(0, dot).trim(), ext: cleaned.slice(dot) };
}

export function splitRuleName(str) {
  const cleaned = cleanText(str);
  const m = cleaned.match(IMAGE_EXT_RE);
  if (m) {
    return {
      base: cleaned.slice(0, -m[0].length).trim(),
      ext: m[0].toLowerCase(),
      hasExt: true,
    };
  }
  return { base: cleaned, ext: '', hasExt: false };
}

export function sanitizeFilenamePart(str) {
  return cleanText(str).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
}

export function parseCombinedLine(rawLine) {
  const line = cleanText(rawLine);
  if (!line) return null;
  // 1. Tab separated (Excel / Google Sheets default)
  if (line.includes('\t')) {
    const parts = line.split('\t').map(cleanText).filter(Boolean);
    if (parts.length >= 2) return { from: parts[0], to: parts[1] };
  }
  // 2. Arrow or equals or semicolon or comma
  for (const sep of ['->', '=>', ';', ',', '=']) {
    if (line.includes(sep)) {
      const idx = line.indexOf(sep);
      const from = cleanText(line.slice(0, idx));
      const to = cleanText(line.slice(idx + sep.length));
      if (from && to) return { from, to };
    }
  }
  // 3. Whitespace separated (2+ spaces or single space between two tokens)
  const wsParts = line.split(/\s+/).filter(Boolean);
  if (wsParts.length >= 2) {
    return { from: wsParts[0], to: wsParts.slice(1).join(' ') };
  }
  return null;
}

export function parseSideBySideText(fromText, toText) {
  const leftLines = String(fromText || '').split(/\r?\n/).map(cleanText);
  const rightLines = String(toText || '').split(/\r?\n/).map(cleanText);

  while (leftLines.length && !leftLines[leftLines.length - 1]) leftLines.pop();
  while (rightLines.length && !rightLines[rightLines.length - 1]) rightLines.pop();

  const maxLen = Math.max(leftLines.length, rightLines.length);
  const rules = [];
  let incompleteCount = 0;

  for (let i = 0; i < maxLen; i++) {
    const from = leftLines[i] || '';
    const to = rightLines[i] || '';
    if (from && to) {
      rules.push({ from, to });
    } else if (from || to) {
      incompleteCount++;
    }
  }

  return {
    rules,
    leftLineCount: leftLines.filter(Boolean).length,
    rightLineCount: rightLines.filter(Boolean).length,
    incompleteCount,
  };
}

export function parseCombinedText(combinedText) {
  const lines = String(combinedText || '').split(/\r?\n/);
  const rules = [];
  let invalidCount = 0;

  for (const raw of lines) {
    if (!raw.trim()) continue;
    const parsed = parseCombinedLine(raw);
    if (parsed) {
      rules.push(parsed);
    } else {
      invalidCount++;
    }
  }

  return { rules, invalidCount };
}

export function countDuplicateFromKeys(rules) {
  const seen = new Set();
  let dupes = 0;
  for (const r of rules) {
    const k = r.from.toLowerCase();
    if (seen.has(k)) dupes++;
    seen.add(k);
  }
  return dupes;
}

export function detectTwoColumnPaste(pasted) {
  if (!pasted) return null;
  const lines = pasted.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;

  const validPairs = lines.map(parseCombinedLine).filter(Boolean);
  const hasTabs = lines.some((l) => l.includes('\t'));
  const looksLikeTwoCols =
    hasTabs ||
    (validPairs.length >= Math.max(1, Math.ceil(lines.length * 0.7)) &&
      lines.some((l) => /\s{2,}|\t|;|->|=>/.test(l.trim())));

  if (looksLikeTwoCols && validPairs.length > 0) {
    return validPairs;
  }
  return null;
}

export function getTargetExt(origExt, outputFormat = 'original') {
  if (outputFormat === 'original') return origExt || '.png';
  if (outputFormat === 'image/jpeg') return '.jpg';
  if (outputFormat === 'image/png') return '.png';
  if (outputFormat === 'image/webp') return '.webp';
  return origExt || '.png';
}

export function computeMatchWithRules(img, rulesList, options = {}) {
  const outputFormat = options.outputFormat ?? 'original';
  const ignoreExt = options.ignoreExt ?? true;
  const partial = options.partial ?? false;

  const { base, ext } = splitFilename(img.name);
  const targetExt = getTargetExt(ext, outputFormat);

  // If user edited manually
  if (img.customName !== null && img.customName !== undefined && cleanText(img.customName) !== '') {
    const customParts = splitRuleName(img.customName);
    const finalName = customParts.hasExt
      ? sanitizeFilenamePart(customParts.base) + customParts.ext
      : sanitizeFilenamePart(customParts.base) + targetExt;
    return { matched: true, manual: true, outputName: finalName, matchedRule: null };
  }

  const baseLower = base.toLowerCase();
  const extLower = ext.toLowerCase();

  const extMatches = (fromParts) => {
    // If rule has no image extension (e.g. "004636-1"), always match any image extension
    if (ignoreExt || !fromParts.hasExt) return true;
    return extLower === fromParts.ext;
  };

  const resolveOutputExt = (toParts) => {
    if (outputFormat !== 'original') return targetExt;
    if (!ignoreExt && toParts.hasExt) return toParts.ext;
    return targetExt;
  };

  // 1. Exact match (trimmed base name, ignoring spaces before extension like "004636-1 .jpg")
  for (const rule of rulesList) {
    const fromParts = splitRuleName(rule.from);
    const toParts = splitRuleName(rule.to);
    if (!fromParts.base) continue;

    if (baseLower === fromParts.base.toLowerCase() && extMatches(fromParts)) {
      return {
        matched: true,
        manual: false,
        outputName: sanitizeFilenamePart(toParts.base) + resolveOutputExt(toParts),
        matchedRule: rule,
      };
    }
  }

  // 2. Partial match (if enabled)
  if (partial) {
    const sorted = [...rulesList].sort(
      (a, b) => splitRuleName(b.from).base.length - splitRuleName(a.from).base.length
    );
    for (const rule of sorted) {
      const fromParts = splitRuleName(rule.from);
      const toParts = splitRuleName(rule.to);
      if (!fromParts.base || !extMatches(fromParts)) continue;
      const idx = baseLower.indexOf(fromParts.base.toLowerCase());
      if (idx !== -1) {
        const replacedBase = (
          base.slice(0, idx) +
          toParts.base +
          base.slice(idx + fromParts.base.length)
        ).trim();
        return {
          matched: true,
          manual: false,
          outputName: sanitizeFilenamePart(replacedBase) + resolveOutputExt(toParts),
          matchedRule: rule,
        };
      }
    }
  }

  // Unmatched -> keep original base name with target extension
  return {
    matched: false,
    manual: false,
    outputName: sanitizeFilenamePart(base) + targetExt,
    matchedRule: null,
  };
}

export function countSwappedMatches(images, rulesList, options = {}) {
  if (!rulesList.length || !images.length) return 0;
  const swappedRules = rulesList.map((r) => ({ from: r.to, to: r.from }));
  let swappedMatches = 0;
  for (const img of images) {
    if (computeMatchWithRules(img, swappedRules, options).matched) swappedMatches++;
  }
  return swappedMatches;
}
