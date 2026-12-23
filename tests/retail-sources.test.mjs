import test from 'node:test';
import assert from 'node:assert/strict';
import { retailSearchTerm, retailProductLinks, parseTonicaoProduct, parsePetzProduct, parsePetloveResults } from '../src/core/retail-sources.js';
import { searchProductImage } from '../src/core/image-fetcher.js';
import { CATALOG_STORES } from '../src/core/sku.js';

test('American Pet correto entra na consulta VTEX por GTIN', () => {
  assert.ok(CATALOG_STORES.some(store => store.base === 'https://www.americanpet.com.br' && /American Pet/.test(store.name)));
  assert.ok(!CATALOG_STORES.some(store => store.base === 'https://www.americanpets.com.br'));
});

test('Tonicao vincula a foto ao SKU do produto e ao código no arquivo', () => {
  const gtin = '7896048917935';
  const html = `<meta property="og:title" content="GUABI NATURAL SALMÃO GRANDE 12KG" />
    <meta property="og:image" content="https://cdn3.ecshop.com.br/fotos/${gtin}__89672.jpg" />
    <span class="VariationProductSKU">${gtin}</span>`;
  assert.equal(parseTonicaoProduct(html, gtin)[0].exact, true);
  assert.deepEqual(parseTonicaoProduct(html, '7896048914958'), []);
  assert.deepEqual(parseTonicaoProduct(html.replace(gtin + '__89672', '7896048914958__89672'), gtin), []);
  assert.equal(retailSearchTerm('Guabi Natural Cães Adultos Salmão 12 kg', 'tonicao'), 'guabi salmao');
});

test('Petz conserva cada peso como variante separada e imagem compartilhada fica para revisão', () => {
  const variants = { '@type': 'ProductGroup', hasVariant: [
    { name: 'Guabi Natural Cães Adultos Frango 12 Kilos', image: 'https://images.petz.com.br/fotos/123_mini.jpg' },
    { name: 'Guabi Natural Cães Adultos Frango 20 Kilos', image: 'https://images.petz.com.br/fotos/123_mini.jpg' },
  ] };
  const html = `<script type="application/ld+json">${JSON.stringify(variants)}</script>`;
  const rows = parsePetzProduct(html, 'Guabi Natural Cães Adultos Frango 12 kg', '7896048917935');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].exact, false);
  assert.match(rows[0].title, /12 kg/);
  assert.equal(rows[0].sharedImages.length, 1);
  assert.match(rows[0].candidates[0], /123\.jpg$/);
});

test('Petlove associa imagem e GTIN à variante, sem aceitar outro peso', () => {
  const gtin = '7896048917935';
  const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'ItemList', itemListElement: [
    { name: 'Ração Guabi Natural Salmão e Cevada Cães Adultos 12 kg', image: `https://www.petlove.com.br/images/products/399778/small/${gtin}_1.png` },
    { name: 'Ração Guabi Natural Salmão e Cevada Cães Adultos 20 kg', image: 'https://www.petlove.com.br/images/products/399779/small/7896048919992_1.png' },
  ] })}</script>`;
  const rows = parsePetloveResults(html, 'Guabi Natural Salmão e Cevada Cães Adultos 12 kg', gtin);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].exact, true);
  assert.match(rows[0].candidates[0], /\/original\/7896048917935_1\.png$/);
  assert.deepEqual(parsePetloveResults(html, 'Guabi Natural Salmão e Cevada Cães Adultos 15 kg', gtin), []);
});

test('varejista com GTIN confirmado vence foto comunitária; foto comunitária só pede conferência', async () => {
  const gtin = '7896048917935';
  const title = 'Guabi Natural Cães Adultos Salmão 12 kg';
  const image = 'https://cdn3.ecshop.com.br/fotos/7896048917935__89672.jpg';
  const fetchImpl = async url => {
    if (url.includes('/api/v0/product/')) return Response.json({ status: 1, code: gtin, product: {
      product_name: title, quantity: '12 kg', image_front_url: 'https://images.openpetfoodfacts.org/images/products/front.jpg',
    } });
    if (url.includes('ecshop.com.br/fotos/') || url.includes('openpetfoodfacts.org/images/')) {
      return new Response(new Blob([new Uint8Array(2500)], { type: 'image/jpeg' }));
    }
    return new Response(null, { status: 404 });
  };
  const result = await searchProductImage({ ean: gtin, productName: title, expectedSku: title }, {
    fetchImpl, verifySku: true, skipPixelCheck: true, enableSecondaryVtex: false,
    lookupRetailPhotos: async () => [{ source: 'Tonicao Pet Shop (SKU)', title, exact: true, skuTitleVerified: true, candidates: [image] }],
  });
  assert.equal(result.confirmed, true);
  assert.equal(result.source, 'Tonicao Pet Shop (SKU)');
  const community = await searchProductImage({ ean: gtin, productName: title, expectedSku: title }, {
    fetchImpl, verifySku: true, skipPixelCheck: true, enableSecondaryVtex: false,
  });
  assert.equal(community.confirmed, false);
  assert.match(community.reviewReason, /colaborador/);
});

test('links de varejo ignoram hosts externos', () => {
  const html = '<a href="https://evil.example/produto/guabi-natural">x</a><a href="https://petz.com.br/produto/guabi-natural">ok</a>';
  assert.deepEqual(retailProductLinks(html, 'petz', 'Guabi Natural'), ['https://petz.com.br/produto/guabi-natural']);
});
