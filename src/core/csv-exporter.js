// CSV Report builder and UI formatting helpers
// Extracted 1:1 from the original monolithic index.html (commit 80be796)

import { deduplicateName } from './zip-builder.js';

export function buildCsvReport(items) {
  // items: [{ originalName, outputName, matched, origWidth, origHeight, outWidth, outHeight }]
  const usedNames = new Set();
  const rows = [['Nome Original', 'Novo Nome', 'Status', 'Resolucao Original', 'Nova Resolucao']];

  for (const item of items) {
    const finalName = deduplicateName(item.outputName, usedNames);
    rows.push([
      item.originalName,
      finalName,
      item.matched ? 'Renomeada' : 'Mantida',
      `${item.origWidth}x${item.origHeight}`,
      `${item.outWidth}x${item.outHeight}`,
    ]);
  }

  return '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
