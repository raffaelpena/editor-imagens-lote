import { expandPhotoQuery, plausibleSkuName } from './sku.js';

const plain = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function retailSearchTerm(title, source) {
  const clean = expandPhotoQuery(title).slice(0, 120);
  if (source !== 'tonicao') return clean;
  const words = plain(clean).match(/[a-z0-9]+/g) || [];
  const flavor = words.find(word => ['frango', 'salmao', 'cordeiro', 'carne', 'peru', 'guarana'].includes(word));
  return [words[0], flavor || words[1]].filter(Boolean).join(' ');
}

export function retailProductLinks(html, source, title) {
  const host = source === 'petz' ? 'petz.com.br' : 'tonicaopetshop.com.br';
  const brand = plain(expandPhotoQuery(title)).match(/[a-z0-9]+/)?.[0] || '';
  const links = new Set();
  for (const [, raw] of String(html).matchAll(/href=["']([^"']+)["']/gi)) {
    let url;
    try { url = new URL(raw.replace(/&amp;/g, '&'), `https://www.${host}`); } catch { continue; }
    if (!['www.' + host, host].includes(url.hostname) || url.protocol !== 'https:') continue;
    if (source === 'petz' ? !url.pathname.startsWith('/produto/') : !/^\/[a-z0-9-]+\/$/i.test(url.pathname)) continue;
    if (brand && !plain(url.pathname).includes(brand)) continue;
    links.add(url.href);
    if (links.size >= 5) break;
  }
  return [...links];
}

export function parseTonicaoProduct(html, gtin = '') {
  const source = String(html);
  const title = source.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)/i)?.[1] || '';
  const sku = source.match(/class=["']VariationProductSKU["'][^>]*>\s*(\d{8,14})/i)?.[1] || '';
  if (!sku || (gtin && sku !== gtin)) return [];
  const zoom = source.match(/ZoomImageURLs\[0\]\s*=\s*"([^"]+)"/i)?.[1]?.replace(/\\\//g, '/');
  const image = zoom || source.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)/i)?.[1];
  if (!image || !/^https:\/\/cdn\d*\.ecshop\.com\.br\//i.test(image)) return [];
  const imageCodes = image.match(/(?<!\d)\d{8,14}(?!\d)/g) || [];
  if (imageCodes.length && !imageCodes.includes(sku)) return [];
  return [{ source: 'Tonicao Pet Shop (SKU)', title, exact: Boolean(gtin && sku === gtin && imageCodes.includes(gtin)),
    skuTitleVerified: Boolean(title), candidates: [image], grounding: null, sharedImages: [] }];
}

export function parsePetzProduct(html, expectedSku = '', gtin = '') {
  const rows = [];
  for (const [, json] of String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let group;
    try { group = JSON.parse(json); } catch { continue; }
    const variants = group['@type'] === 'ProductGroup' ? group.hasVariant : group['@type'] === 'Product' ? [group] : [];
    if (!Array.isArray(variants)) continue;
    const images = variants.map(row => String(row.image || '').replace(/_mini(?=\.[a-z]+(?:\?|$))/i, ''));
    for (const [index, variant] of variants.entries()) {
      const title = String(variant.name || '').replace(/(\d+(?:[.,]\d+)?)\s*kilos?\b/gi, '$1 kg');
      const image = images[index];
      if (!title || !/^https:\/\/images\.petz\.com\.br\/fotos\//i.test(image)) continue;
      if (expectedSku && !plausibleSkuName(expectedSku, title)) continue;
      const code = String(variant.gtin13 || variant.gtin || '');
      if (gtin && code && code !== gtin) continue;
      rows.push({ source: code === gtin && gtin ? 'Petz (GTIN)' : 'Petz (Nome)', title,
        exact: Boolean(gtin && code === gtin), skuTitleVerified: true, candidates: [image],
        sharedImages: images.filter((other, i) => i !== index && other === image), grounding: null });
    }
  }
  return rows;
}

export function parsePetloveResults(html, expectedSku = '', gtin = '') {
  const results = [];
  for (const [, json] of String(html).matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let list;
    try { list = JSON.parse(json); } catch { continue; }
    if (list['@type'] !== 'ItemList' || !Array.isArray(list.itemListElement)) continue;
    const entries = list.itemListElement;
    const images = entries.map(entry => String(entry.image || '').replace('/small/', '/original/'));
    for (const [index, entry] of entries.entries()) {
      const title = String(entry.name || '');
      const image = images[index];
      if (!title || !/^https:\/\/www\.petlove\.com\.br\/images\/products\//i.test(image)) continue;
      if (expectedSku && !plausibleSkuName(expectedSku, title)) continue;
      const codes = image.match(/(?<!\d)\d{8,14}(?!\d)/g) || [];
      if (gtin && codes.length && !codes.includes(gtin)) continue;
      const exact = Boolean(gtin && codes.includes(gtin));
      results.push({ source: exact ? 'Petlove (GTIN na imagem do SKU)' : 'Petlove (Nome)', title,
        exact, skuTitleVerified: true, candidates: [image],
        sharedImages: images.filter((other, i) => i !== index && other === image), grounding: null });
    }
  }
  return results.slice(0, 5);
}
