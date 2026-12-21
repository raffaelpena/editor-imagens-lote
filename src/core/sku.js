// Catálogos VTEX também autorizados pela Edge Function.
export const CATALOG_STORES = Object.freeze([
  { name: 'Savegnago (EAN)', base: 'https://www.savegnago.com.br' },
  { name: 'Bistek (EAN)', base: 'https://www.bistek.com.br' },
  { name: 'Prezunic (EAN)', base: 'https://www.prezunic.com.br' },
  { name: 'Drogaria Venancio (EAN)', base: 'https://www.drogariavenancio.com.br' },
]);

// Mesma normalização para o catálogo, a ficha local e a resposta do modelo.
export function unitTitle(text) {
  return String(text || '')
    .replace(/\b(?:cx|fd|caixas?|fardos?|display)\s*(?:com\s*|c\/\s*)?\d+\s*$/i, '')
    .replace(/\b(?:cx|fd|caixas?|fardos?|display)\s*(?:com\s*|c\/\s*)?\d+\s*(?:unidades?|und?s?|latas?|garrafas?)\b/gi, '')
    .replace(/\b\d+\s*[x×]\s*(?=\d+(?:[.,]\d+)?\s*(?:kg|gr?|ml|lt?)\b)/gi, '')
    .replace(/(\d)\s*(kg|gr?|ml|lt?)\b/gi, (_, n, u) => n + ' ' + u.toLowerCase().replace(/^gr$/, 'g').replace(/^lt$/, 'l'))
    .replace(/\s+/g, ' ').trim();
}

export function measures(text) {
  return [...unitTitle(text).matchAll(/\b(\d+(?:[.,]\d+)?) (kg|g|ml|l)\b/g)]
    .map(([, n, u]) => Number(n.replace(',', '.')) * (['kg','l'].includes(u) ? 1000 : 1) + (u.endsWith('l') ? 'ml' : 'g'));
}

function identity(text) {
  let normalized = unitTitle(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\bmatte leao\b/.test(normalized)) normalized = normalized.replace(/\bmate\b/g, ' ');
  return normalized
    .replace(/\b\d+(?:[.,]\d+)? (kg|g|ml|l)\b/g, '')
    .replace(/\b(embalagem|energetico|energy|bebida|cha|pronto|de|da|do|com|em|sabor|versao|linha|lata|lt|pet|garrafa|ml)\b/g, ' ')
    .match(/[a-z0-9]+/g) || [];
}

export function matchesSkuName(query, title) {
  const sizes = measures(query);
  const found = measures(title);
  const words = identity(query);
  const actual = identity(title);
  return words.length > 0 && words.every(w => actual.includes(w)) &&
    sizes.every(s => found.includes(s)) && (!sizes.length || found.every(s => sizes.includes(s)));
}

export function packageType(text) {
  const value = unitTitle(text);
  if (/\blata\b|\blt\s+\d/i.test(value)) return 'lata';
  if (/\bpet\s+\d|\bgarrafa pet\b|\d\s*(?:ml|l)\s+pet\b/i.test(value)) return 'pet';
  return '';
}

export function conflictsWithSku(query, title) {
  const sizes = measures(query);
  const pack = packageType(query);
  const other = packageType(title);
  return Boolean((pack && other && pack !== other) ||
    (sizes.length && measures(title).some(size => !sizes.includes(size))));
}

// Uma versão abreviada pode ser conferida pelo operador. Uma troca de termos
// (por exemplo Strawberry por Mango) não deve virar sugestão por semelhança.
export function plausibleSkuName(query, title) {
  const expected = identity(query);
  const actual = identity(title);
  return !conflictsWithSku(query, title) && actual.includes(expected[0]) &&
    (expected.every(w => actual.includes(w)) || actual.every(w => expected.includes(w)));
}
