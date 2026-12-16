import { splitFilename, sanitizeFilenamePart, getTargetExt } from '../core/rules.js';

const norm = value => value.trim().toLowerCase();
const cleanGtin = value => value.replace(/[\s\u200b-\u200d\ufeff]/gu, '');
const aliases = value => value.split(/[|\n]/).map(s => s.trim()).filter(Boolean);

export function validGtin(value) {
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) return false;
  let sum = 0;
  for (let i = value.length - 1; i >= 0; i--) {
    sum += (value.charCodeAt(i) - 48) * ((value.length - i) % 2 ? 1 : 3);
  }
  return sum % 10 === 0;
}

export function product(fields) {
  const name = fields.name.trim();
  const supplier = fields.supplier.trim();
  const gtin = cleanGtin(fields.gtin);
  const sig = fields.sig.trim();
  const gtins = [gtin, ...aliases(fields.gtins || '').map(cleanGtin)].filter(Boolean);
  const sigs = [sig, ...aliases(fields.sigs || '')].filter(Boolean);
  if (!name || (!gtin && !sig)) throw Error('Informe o nome e pelo menos um código principal.');
  if ((!gtin && gtins.length) || (!sig && sigs.length)) throw Error('Informe o código principal antes dos adicionais.');
  const invalid = gtins.filter(code => !validGtin(code));
  if (invalid.length && !fields.internal) {
    throw Error('GTIN inválido: ' + invalid.join(', ') + '. Confira os dígitos ou confirme como código interno.');
  }
  const codes = [...gtins, ...sigs].map(norm);
  if (new Set(codes).size !== codes.length) throw Error('Código repetido no produto.');
  return { id: fields.id || crypto.randomUUID(), name, supplier, gtin, sig, gtins, sigs, invalid };
}

function keysFor(p) {
  return p.gtins.map(code => 'g:' + norm(code))
    .concat(p.sigs.map(code => JSON.stringify([norm(p.supplier), norm(code)])));
}

export function checkConflicts(products, pending, allowed = []) {
  const seen = new Map();
  for (const p of products) {
    for (const key of keysFor(p)) seen.set(key, p);
  }
  const conflicts = new Set();
  for (const p of pending) {
    for (const key of keysFor(p)) {
      if (seen.has(key) && !allowed.includes(key)) conflicts.add(seen.get(key));
      seen.set(key, p);
    }
  }
  if (conflicts.size) {
    const existing = [...conflicts][0];
    const error = Error('Código já cadastrado em ' + existing.name + '. Confira o fornecedor e os códigos adicionais.');
    error.existing = existing;
    throw error;
  }
}

export function mergeCodes(existing, incoming) {
  const gtins = [...new Set([...existing.gtins, ...incoming.gtins])];
  const sigs = [...existing.sigs];
  if (norm(existing.supplier) === norm(incoming.supplier)) {
    for (const sig of incoming.sigs) {
      if (!sigs.some(value => norm(value) === norm(sig))) sigs.push(sig);
    }
  }
  return product({
    ...existing, gtin: gtins[0] || '', gtins: gtins.slice(1).join('|'),
    sig: sigs[0] || '', sigs: sigs.slice(1).join('|'), internal: true,
  });
}

export function previousKeys(record) {
  return record ? keysFor(record) : [];
}

export function indexProducts(products) {
  const index = new Map();
  for (const p of products) {
    for (const code of [...p.gtins, ...p.sigs]) {
      const key = norm(code);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(p);
    }
  }
  return index;
}

export function catalogMatch(img, index, template, format, sequence, products = []) {
  const { base, ext } = splitFilename(img.name);
  const linked = img.linkedProductId && products.find(p => p.id === img.linkedProductId);
  const candidates = linked ? [linked] : index.get(norm(base)) || [];
  const selected = candidates.length === 1 ? candidates[0] : candidates.find(p => p.id === img.productId);
  const suffix = getTargetExt(ext, format);
  const result = { candidates, selected, matched: false, outputName: base + suffix };
  if (!selected) {
    if (candidates.length) result.blocked = 'Ambíguo (' + candidates.length + ' produtos)';
    return result;
  }
  const values = { gtin: selected.gtin, sig: selected.sig, fornecedor: selected.supplier, seq: String(sequence) };
  let missing = false;
  const output = template.trim().replace(/\{([^{}]+)\}/g, (_, key) => {
    if (!Object.hasOwn(values, key) || !values[key]) missing = true;
    return values[key] || '';
  });
  const safe = sanitizeFilenamePart(output);
  if (missing || !safe || /[{}]/.test(output) || !/\{(gtin|sig|fornecedor|seq)\}/.test(template)) {
    result.blocked = 'Confira o modelo e os dados do produto';
    return result;
  }
  return { ...result, matched: true, outputName: safe + suffix };
}

// CSV ou TSV com aspas duplas, aspas escapadas e quebras dentro de campos.
export function parseSheet(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = text.split('\n')[0];
  const sep = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',';
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === sep || c === '\n')) {
      row.push(field);
      field = '';
      if (c === '\n') {
        if (row.some(v => v.trim())) rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (quoted || rows.length < 2) throw Error('Confira as aspas, o cabeçalho e as linhas da planilha.');
  const keys = rows.shift().map(norm);
  const mapping = { nome: 'name', fornecedor: 'supplier', gtin: 'gtin', sig: 'sig', gtins: 'gtins', sigs: 'sigs' };
  if (keys.some(k => !Object.hasOwn(mapping, k)) || new Set(keys).size !== keys.length) {
    throw Error('Use as colunas nome, fornecedor, gtin, sig, gtins e sigs.');
  }
  return rows.map((values, i) => {
    if (values.length !== keys.length) throw Error('Confira as colunas do registro ' + (i + 1));
    const data = { name: '', supplier: '', gtin: '', sig: '' };
    keys.forEach((key, j) => { data[mapping[key]] = values[j]; });
    try { return product(data); }
    catch (err) { throw Error('Registro ' + (i + 1) + ': ' + err.message); }
  });
}
