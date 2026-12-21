// Mesma normalização para o catálogo, a ficha local e a resposta do modelo.
export function unitTitle(text) {
  return String(text || '')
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
  return unitTitle(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b\d+(?:[.,]\d+)? (kg|g|ml|l)\b/g, '')
    .replace(/\b(embalagem|energetico|energy|bebida|cha|de|da|do|com|em|sabor|versao|linha|lata|lt|pet|garrafa|ml)\b/g, ' ')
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
