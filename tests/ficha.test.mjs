import test from 'node:test';
import assert from 'node:assert/strict';

import { PET_CATEGORIES, isValidCategory, suggestCategory } from '../src/ficha/categories.js';
import { parseWeightInfo, checkPhotoCompatibility, classifyWmsRule } from '../src/ficha/wms-rules.js';
import {
  DEFAULT_ERP_NAME_LIMIT,
  parseBatchFichaLines,
  createFichaItem,
  formatErpShortName,
  buildEcommerceNameFromGrounding,
  applyFieldsToItem,
  restoreMissingFields,
  generateInitialFields,
  getItemOverallStatus,
  buildFichaCsv,
  buildDownloadReportCsv,
} from '../src/ficha/model.js';
import { buildZipBlob, readZipEntries, mergeZipEntries } from '../src/core/zip-builder.js';
import { validateProxyImageUrl, extractProductImageFromHtml, fetchWithValidatedRedirects } from '../src/ficha/ssrf-guard.js';
import { isValidEan, expandErpForSearch, extractUnitWeights, buildVtexSearchQueries, selectVtexSku, stripWholesalePackCounts } from '../src/ficha/query-expander.js';
import { isLogoOrBannerImage } from '../src/core/image-fetcher.js';
import { createFichaStorage } from '../src/ficha/storage.js';
import { buildTargetPhotoFilename, buildGoogleImagesUrl, findOfficialPhotoForItem, loadPhotoFromManualUrl, enrichBatchWithAi } from '../src/ficha/service.js';

test('parseWeightInfo extracts unit and total weight for multipacks, promo packs and simple weights', () => {
  const mp1 = parseWeightInfo('CAT CHOW ADULTO CARNE 10x1KG');
  assert.equal(mp1.isMultipack, true);
  assert.equal(mp1.packCount, 10);
  assert.equal(mp1.unitGrams, 1000);
  assert.equal(mp1.totalGrams, 10000);
  assert.equal(mp1.unitLabel, '1kg');
  assert.equal(mp1.totalLabel, '10kg');

  const mp2 = parseWeightInfo('FRISKIES SACHE PERU 15X85G');
  assert.equal(mp2.isMultipack, true);
  assert.equal(mp2.packCount, 15);
  assert.equal(mp2.unitGrams, 85);
  assert.equal(mp2.totalGrams, 1275);

  const mp3 = parseWeightInfo('ONE CORE MICRBM CAO 5X2,5KG');
  assert.equal(mp3.isMultipack, true);
  assert.equal(mp3.unitGrams, 2500);
  assert.equal(mp3.totalGrams, 12500);

  const promo = parseWeightInfo('KANINA CARNE/CEREAIS 15KG+3KG');
  assert.equal(promo.isPromo, true);
  assert.equal(promo.promoBaseGrams, 15000);
  assert.equal(promo.promoBonusGrams, 3000);
  assert.equal(promo.totalGrams, 18000);
  assert.equal(promo.totalLabel, '18kg');

  const simple = parseWeightInfo('CAT CHOW ADULTO CARNE 10,1KG');
  assert.equal(simple.isMultipack, false);
  assert.equal(simple.totalGrams, 10100);
  assert.equal(simple.totalLabel, '10,1kg');
});

test('checkPhotoCompatibility accepts unit weight on multipacks, promo 15+3/18kg, warns on missing weight and alerts real divergence', () => {
  // Multipack 10x1KG: foto de 1kg -> compatível
  const okMulti = checkPhotoCompatibility(
    'CAT CHOW ADULTO CARNE 10x1KG',
    'Ração Cat Chow Adultos Carne 1 kg'
  );
  assert.equal(okMulti.status, 'ok');

  // Multipack 10x1KG: foto de 10,1kg -> divergente!
  const badMulti1 = checkPhotoCompatibility(
    'CAT CHOW ADULTO CARNE 10x1KG',
    'Ração Cat Chow Adultos Carne 10,1 kg'
  );
  assert.equal(badMulti1.status, 'mismatch');

  // Multipack 10x1KG: foto de 700g -> divergente!
  const badMulti2 = checkPhotoCompatibility(
    'CAT CHOW ADULTO CARNE 10x1KG',
    'Ração Cat Chow Adultos Carne 700g'
  );
  assert.equal(badMulti2.status, 'mismatch');

  // Promo 15KG+3KG: compatível com 18kg e com 15+3kg
  assert.equal(
    checkPhotoCompatibility('KANINA CARNE 15KG+3KG', 'Ração Kanina Carne 18kg').status,
    'ok'
  );
  assert.equal(
    checkPhotoCompatibility('KANINA CARNE 15KG+3KG', 'Ração Kanina Carne 15kg + 3kg Grátis').status,
    'ok'
  );
  assert.equal(
    checkPhotoCompatibility('KANINA CARNE 15KG+3KG', 'Ração Kanina Carne 15kg').status,
    'mismatch'
  );

  // Foto sem peso no título/URL -> selo amarelo 'check' (Conferir peso), não erro bloqueante
  const noWeight = checkPhotoCompatibility(
    'DOG CHOW ADULTO 15KG',
    'https://cdn.example.com/7891000116449.jpg'
  );
  assert.equal(noWeight.status, 'check');
  assert.equal(noWeight.label, 'Conferir peso');

  // Divergência de fase de vida (Filhote vs Adulto)
  const stageBad = checkPhotoCompatibility(
    'CAT CHOW FILHOTES 10,1KG',
    'Ração Cat Chow Adulto Carne 10,1kg'
  );
  assert.equal(stageBad.status, 'mismatch');
});

test('classifyWmsRule applies deterministic rules for Fardos/Pct, brand exceptions, Padrao and Unidade', () => {
  // Multipacks / fardos / displays -> Fardos/Pct
  assert.equal(classifyWmsRule('CAT CHOW ADULTO CARNE 10x1KG').rule, 'Fardos/Pct');
  assert.equal(classifyWmsRule('FRISKIES SACHE PERU 15X85G').rule, 'Fardos/Pct');
  assert.equal(classifyWmsRule('PETISCO DENTALIFE DISPLAY 12UN').rule, 'Fardos/Pct');
  assert.equal(classifyWmsRule('AREIA TIDY CAT 6x2KG').rule, 'Fardos/Pct');

  // Exceções de marca (Premier, Golden, Tutano, Farmina) nunca são Padrão
  assert.match(classifyWmsRule('RACAO PREMIER CAES ADULTOS 15KG').rule, /^Exceção \(Premier\)$/);
  assert.match(classifyWmsRule('RACAO GOLDEN FORMULA 15KG').rule, /^Exceção \(Golden\)$/);
  assert.match(classifyWmsRule('RACAO TUTANO CAES 15KG').rule, /^Exceção \(Tutano\)$/);
  assert.match(classifyWmsRule('RACAO FARMINA N&D 10,1KG').rule, /^Exceção \(Farmina\)$/);

  // Areias avulsas e sacarias >= 10kg (fora exceções) -> Padrão
  assert.equal(classifyWmsRule('AREIA HIGIENICA PIPICAT CLASSIC 4KG').rule, 'Padrão');
  assert.equal(classifyWmsRule('CAT CHOW ADULTO CARNE 10,1KG').rule, 'Padrão');
  assert.equal(classifyWmsRule('KANINA CARNE/CEREAIS 15KG+3KG').rule, 'Padrão');

  // Unidades avulsas < 10kg -> Unidade / Conferir
  assert.equal(classifyWmsRule('FRISKIES MEGAMIX ADULTO 850G').rule, 'Unidade / Conferir');
  assert.equal(classifyWmsRule('PRO PLAN CAT STERILIZED 3KG').rule, 'Unidade / Conferir');
});

test('PET_CATEGORIES covers all 5 species and suggestCategory classifies accurately', () => {
  assert.ok(PET_CATEGORIES.length >= 20);
  assert.equal(isValidCategory('Gatos > Rações > Ração Seca'), true);
  assert.equal(isValidCategory('Gatos > Higiene > Areias e Granulados Sanitários'), true);
  assert.equal(isValidCategory('Aves > Sementes e Alimentos'), true);
  assert.equal(isValidCategory('Roedores > Higiene > Areias e Granulados Sanitários'), true);
  assert.equal(isValidCategory('Peixes > Alimentos e Rações'), true);

  assert.equal(suggestCategory('CAT CHOW ADULTO CARNE 10,1KG'), 'Gatos > Rações > Ração Seca');
  assert.equal(suggestCategory('FRISKIES SACHE PERU 15X85G'), 'Gatos > Rações > Ração Úmida');
  assert.equal(suggestCategory('AREIA HIGIENICA TIDY CAT 6x2KG'), 'Gatos > Higiene > Areias e Granulados Sanitários');
  assert.equal(suggestCategory('DOG CHOW CARINHOS MIX CARNE 75GR'), 'Cães > Petiscos e Ossinhos');
  assert.equal(suggestCategory('ALIMENTO PARA CALOPSITA SEMENTES 500G'), 'Aves > Sementes e Alimentos');
  assert.equal(suggestCategory('RACAO ALCON BETTA 15G'), 'Peixes > Alimentos e Rações');
});

test('parseBatchFichaLines, configurable ERP limit, CSV export and filename formatting work end-to-end', () => {
  const input = [
    'COD SIG\tGTIN\tDESCRICAO ERP',
    '130240-0\t7891000248010\tCAT CHOW ADULTO CARNE 10,1KG',
    '7891000247945;130241-8;CAT CHOW ADULTO CARNE 10x1KG',
  ].join('\n');

  const rows = parseBatchFichaLines(input);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].codSig, '130240-0');
  assert.equal(rows[0].gtin, '7891000248010');
  assert.equal(rows[1].codSig, '130241-8');
  assert.equal(rows[1].gtin, '7891000247945');

  const item = createFichaItem(rows[0], DEFAULT_ERP_NAME_LIMIT);
  assert.equal(item.wmsRule, 'Padrão');
  assert.equal(item.manufacturer, 'Nestlé Purina');
  assert.ok(item.erpShortName.length <= DEFAULT_ERP_NAME_LIMIT);

  // Alerta quando Nome Curto ERP ultrapassa limite configurável
  item.erpShortName = 'CAT CHOW ADULTO CARNE EMBALAGEM 10,1KG';
  item.photoStatus = 'ok';
  assert.equal(getItemOverallStatus(item, 30), 'alert');
  assert.equal(getItemOverallStatus(item, 45), 'ready');

  // Nome de arquivo para envio ao Editor em Lote
  assert.equal(buildTargetPhotoFilename(item, 'image/jpeg'), '130240-0.jpg');
  assert.match(buildGoogleImagesUrl(item), /google\.com\/search\?tbm=isch/);

  // CSV com BOM UTF-8, separador ";" e cabeçalho "Descrição de Cupom"
  const csv = buildFichaCsv([item]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /"COD SIG";"GTIN"/);
  assert.match(csv, /"Descrição de Cupom";"Chars Cupom"/);
  assert.match(csv, /"130240-0";"7891000248010"/);
});

test('createFichaStorage falls back cleanly to memory and strips session-only file blobs', async () => {
  const store = await createFichaStorage(null);
  assert.equal(store.isPersistent, false);

  const item = createFichaItem({
    codSig: '130240-0',
    gtin: '7891000248010',
    erpDescription: 'CAT CHOW ADULTO CARNE 10,1KG',
  });
  await store.putItem({ ...item, _sessionFile: { fake: true }, _sessionObjectUrl: 'blob:test' });
  const loaded = await store.listItems();
  assert.equal(loaded.length, 1);
  assert.equal('_sessionFile' in loaded[0], false);
  assert.equal('_sessionObjectUrl' in loaded[0], false);

  await store.setSetting('erpLimit', 40);
  assert.equal(await store.getSetting('erpLimit', 30), 40);
});

test('formatErpShortName (Descrição de Cupom) works across all pet categories at 20 and 30 chars preserving sub-lines & unit measures', () => {
  assert.equal(DEFAULT_ERP_NAME_LIMIT, 20);

  const cases = [
    {
      name: 'ONE PLUS 5X3KG',
      src: 'Ração Purina One Plus Trato Urinário Saudável Gatos Adultos Castrados Frango e Salmão 3 kg',
      erp: 'ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG',
      subline: /ONE\s+PLUS/,
      suffix: '3KG',
      forbid: /PURINA|5X3KG|\bFD\b|\bCX\b/,
    },
    {
      name: 'ONE CORE 5X2,5KG',
      src: 'Ração Purina One Microbioma Equilibrado Cães Adultos Minis e Pequenos Frango 2,5 kg',
      erp: 'ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG',
      subline: /ONE\s+CORE/,
      suffix: '2,5KG',
      forbid: /PURINA|5X2,5KG|\bFD\b|\bCX\b/,
    },
    {
      name: 'PREMIER NATTU 10,1KG',
      src: 'PREMIER NATTU WILD CAO AD PQ ABOBORA 10,1KG',
      erp: 'PREMIER NATTU WILD CAO AD PQ ABOBORA 10,1KG',
      subline: /(?:PREMIER|PREM)\s+NATTU/,
      suffix: '10,1KG',
    },
    {
      name: 'PIPICAT BIO MILHO 4KG',
      src: 'KELCO PIPICAT BIO MILHO GRANULADO SANITARIO 4KG',
      erp: 'PIPICAT BIO MILHO GRANULADO SANITARIO 4KG',
      subline: /PIPICAT\s+BIO/,
      suffix: '4KG',
      forbid: /KELCO/,
    },
    {
      name: 'SANOL SHAMPOO 500ML',
      src: 'SANOL SHAMPOO ANTIPULGAS CAES 500ML',
      erp: 'SANOL SHAMPOO ANTIPULGAS CAES 500ML',
      subline: /SANOL/,
      suffix: '500ML',
    },
    {
      name: 'SPECIAL DOG ULTRALIFE 3X3KG',
      src: 'SPECIAL DOG ULTRALIFE AD RP CARNE 3X3KG',
      erp: 'SPECIAL DOG ULTRALIFE AD RP CARNE 3X3KG',
      subline: /SPEC\s+DOG/,
      suffix: '3KG',
      forbid: /3X3KG/,
    },
    {
      name: 'FUNNY BUNNY CHINCHILA 700GR',
      src: 'SUPRA FUNNY BUNNY CHINCHILA 700GR',
      erp: 'FUNNY BUNNY CHINCHILA 700GR',
      subline: /FUNNY\s+BUNNY/,
      suffix: '700G',
      forbid: /SUPRA/,
    },
    {
      name: 'KANINA PROMO 15KG+3KG',
      src: 'Ração Purina Kanina Carne e Cereais 15kg + 3kg Grátis',
      erp: 'KANINA CARNE/CEREAIS 15KG+3KG',
      subline: /KANINA/,
      suffix: '15+3KG',
      forbid: /PURINA/,
    },
  ];

  for (const limit of [20, 30]) {
    for (const c of cases) {
      const out = formatErpShortName(c.src, c.erp, limit);
      assert.ok(out.length <= limit, `[${c.name} @${limit}] "${out}" exceeded ${limit} chars (${out.length})`);
      assert.ok(out.endsWith(c.suffix), `[${c.name} @${limit}] "${out}" must end with "${c.suffix}"`);
      assert.match(out, c.subline, `[${c.name} @${limit}] "${out}" must preserve sub-line ${c.subline}`);
      assert.equal(out, out.toUpperCase(), `[${c.name} @${limit}] must be uppercase`);
      assert.doesNotMatch(out, /[À-ÿ]/, `[${c.name} @${limit}] must have no accents`);
      if (c.forbid) {
        assert.doesNotMatch(out, c.forbid, `[${c.name} @${limit}] "${out}" matched forbidden ${c.forbid}`);
      }
    }
  }
});

test('5X3KG keeps WMS Fardos/Pct while generating unit-only ecommerceName, manufacturer, erpShortName and linearDescription', () => {
  const grounding = {
    officialTitle: 'Ração Seca Purina One Plus Trato Urinário Saudável para Gatos Adultos Castrados Frango e Salmão 3 kg',
    brand: 'Purina',
    description: 'Alimento completo com frango como primeiro ingrediente e equilíbrio de minerais para a saúde do trato urinário.',
    attributes: { Idade: 'Adulto', Indicação: 'Gatos Castrados' },
  };

  const ecomName = buildEcommerceNameFromGrounding(
    grounding.officialTitle,
    'ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG'
  );
  assert.doesNotMatch(ecomName, /fardo|caixa|display|5x3/i);
  assert.match(ecomName, /3 kg$/i);

  const item = createFichaItem({
    codSig: '130702-9',
    gtin: '7891000481523',
    erpDescription: 'ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG',
  });
  const upgraded = generateInitialFields(item.erpDescription, item.manufacturer, 30, grounding);
  applyFieldsToItem(item, upgraded, 30, { respectLocks: true });

  // WMS continua Fardos/Pct pela linha de entrada 5X3KG
  assert.equal(item.wmsRule, 'Fardos/Pct');
  // Todos os campos gerados trazem somente peso unitário, sem fardo/caixa/peso total
  assert.doesNotMatch(item.ecommerceName, /fardo|caixa|5x3/i);
  assert.doesNotMatch(item.manufacturer, /fardo|caixa|5x3/i);
  assert.ok(item.erpShortName.endsWith('3KG'), `Got "${item.erpShortName}"`);
  assert.doesNotMatch(item.erpShortName, /5X3KG|\bFD\b|\bCX\b/i);
  assert.doesNotMatch(item.linearDescription, /fardo|caixa|embalagem coletiva|peso total|5x3/i);
  assert.match(item.linearDescription, /3 kg/i);

  // Campos travados manualmente continuam protegidos
  item.ecommerceName = 'Meu Nome Editado Manualmente';
  item.lockedFields = { ecommerceName: true };
  applyFieldsToItem(item, upgraded, 30, { respectLocks: true });
  assert.equal(item.ecommerceName, 'Meu Nome Editado Manualmente');
});

test('validateProxyImageUrl enforces strict anti-SSRF rules and allowlist', () => {
  // Allowed official hosts & VTEX wildcard suffixes
  assert.equal(validateProxyImageUrl('https://cobasi.vteximg.com.br/arquivos/ids/1/foto.webp').ok, true);
  assert.equal(validateProxyImageUrl('https://savegnagoio.vteximg.com.br/arquivos/ids/2/foto.jpg').ok, true);
  assert.equal(validateProxyImageUrl('https://petlove.vtexassets.com/arquivos/ids/3/foto.png').ok, true);
  assert.equal(validateProxyImageUrl('https://images.petz.com.br/fotos/1.jpg').ok, true);
  assert.equal(validateProxyImageUrl('https://cdn-cosmos.bluesoft.com.br/products/7891000481028').ok, true);
  assert.equal(validateProxyImageUrl('https://http2.mlstatic.com/D_NQ_NP_123.jpg').ok, true);

  // Blocked SSRF / non-HTTPS / private IPs / unknown domains
  assert.equal(validateProxyImageUrl('http://cobasi.vteximg.com.br/foto.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://127.0.0.1/secret').ok, false);
  assert.equal(validateProxyImageUrl('https://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateProxyImageUrl('https://10.0.0.1/internal.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://192.168.1.10/img.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://localhost:8080/a.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://[::1]/a.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://user:pass@cobasi.vteximg.com.br/a.jpg').ok, false);
  assert.equal(validateProxyImageUrl('https://evil.example.com/a.jpg').ok, false);
});

const beverages = [
  ['MONSTER ULTRA STRAWBERRY LT 473ML CX 6UN', '7898770420035', 'Ultra Strawberry', '473', 'lata', 'MONSTER UL STR 473ML'],
  ['MATTE LEAO GUARANA PET 300ML CX 12UN', '7891098042569', 'Guaraná', '300', 'garrafa PET', 'MATTE LEAO GUA 300ML'],
];
const oral = 'NOVALPET SOLUCAO ORAL 20ML (DIPIRONA)';

test('embalagem de venda mantém volume e variante, sem quantidade logística', () => {
  for (const [raw, , variant, size, container, coupon] of beverages) {
    const fields = generateInitialFields(raw);
    assert.equal(fields.wmsRule, 'Fardos/Pct');
    assert.equal(fields.erpShortName, coupon);
    assert.equal(parseWeightInfo(raw).unitLabel, size + 'ml');
    assert.equal(parseWeightInfo(raw).unitGrams, 0);
    for (const text of [fields.ecommerceName, fields.linearDescription]) {
      assert.ok(text.includes(variant));
      assert.ok(text.includes(size + ' ml'));
      assert.ok(text.toLowerCase().includes(container.toLowerCase()));
      assert.doesNotMatch(text, /\bCX|\d+\s*(?:UN|g\b)/i);
    }
  }
  assert.equal(checkPhotoCompatibility('300ml', '300g').status, 'mismatch');
  assert.equal(parseWeightInfo('6x473ml').unitLabel, '473ml');
});

test('cupom respeita todos os limites da interface, inclusive na reaplicação', () => {
  for (const raw of [...beverages.map(row => row[0]), oral]) {
    const suffix = raw.match(/\d+ML/)[0];
    for (let limit = 10; limit <= 80; limit++) {
      const coupon = formatErpShortName('TEXTO DA IA 3KG', raw, limit);
      assert.ok(coupon.length <= limit && coupon.endsWith(suffix), coupon);
      assert.equal(formatErpShortName(coupon, raw, limit), coupon);
    }
  }
});

const monster = createFichaItem({ gtin: beverages[0][1], erpDescription: beverages[0][0] });
const title = 'Energético Monster Ultra Strawberry Lata 473 ml';
function catalogItem(nameComplete, ean, id = 'front') {
  return { nameComplete, ean, images: [{ imageUrl: 'https://example.org/' + id + '.jpg' }] };
}
function simulatedCatalog(items, byName = false) {
  return async url => {
    if (url.startsWith('https://example.org/')) return new Response(new Uint8Array(2000), { headers: { 'content-type': 'image/jpeg' } });
    if (url.includes(byName ? 'products/search/' : 'products/search?') && url.includes('cobasi')) return Response.json([{ items }]);
    return new Response(null, { status: 404 });
  };
}

test('Buscar foto seleciona o GTIN correto entre SKUs e não confirma sabor ou volume divergentes', async () => {
  const wrong = catalogItem(title, '7891098042569', 'wrong');
  const good = catalogItem(title, monster.gtin);
  const hit = await findOfficialPhotoForItem(monster, { fetchImpl: simulatedCatalog([wrong, good]) });
  assert.equal(hit.photoStatus, 'ok');
  assert.match(hit.photoUrl, /front.jpg$/);
  assert.equal(hit.grounding.officialTitle, title);
  for (const other of [title.replace('Strawberry', 'Mango'), title.replace('473', '300'), title.replace('Ultra ', '')]) {
    const result = await findOfficialPhotoForItem(monster, { fetchImpl: simulatedCatalog([catalogItem(other, monster.gtin)]) });
    assert.notEqual(result.photoStatus, 'ok');
    assert.equal(result.grounding, null);
  }
});

test('por nome rejeita código e volume divergentes, prioriza variante e indica inferência', async () => {
  const search = (...items) => findOfficialPhotoForItem(monster, { fetchImpl: simulatedCatalog(items, true) });
  assert.equal((await search(catalogItem(title, '7891098042569'))).found, false);
  assert.equal((await search(catalogItem(title.replace('473 ml', '300ML')))).found, false);
  const hit = await search(catalogItem(title.replace('Strawberry', 'Mango')), catalogItem(title.replace('473 ml', '473ML')));
  assert.equal(hit.photoStatus, 'check');
  assert.match(hit.photoCompatLabel, /inferida pelo nome/i);
  assert.match(hit.photoTitle, /Strawberry/);
  assert.equal(hit.grounding, null);
});

test('Gerar com IA percorre serviço e função com autenticação, catálogo e Gemini simulados', async t => {
  let handler;
  globalThis.Deno = { serve: fn => { handler = fn; }, env: { get: () => 'https://test.invalid' } };
  t.after(() => { delete globalThis.Deno; });
  await import('../supabase/functions/ecommerce-enrich/index.ts');
  const batch = [monster, createFichaItem({ erpDescription: beverages[1][0] }), createFichaItem({ erpDescription: oral })];
  const items = batch.map(({ id }) => ({
    codSig: id, nome_ecommerce: 'Outro 300 g', nome_erp: 'FARDO 3KG', nome_fabricante: 'ERRADO',
    descricao_linear: 'Para cães e gatos. Caixa com 12 unidades de 300 g.',
  }));
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/')) return Response.json({});
    if (url.hostname === 'api.search.brave.com') {
      assert.match(url.searchParams.get('q'), /"7898770420035"/);
      return Response.json({ web: { results: [
        { url: 'https://example.org/monster', title: '<b>Monster</b>' },
        { url: 'javascript:alert(1)', title: 'Inválido' },
        { url: 'https://example.org/monster', title: 'Duplicado' },
      ] } });
    }
    if (url.includes('generativelanguage')) return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items }) }] } }] });
    return Response.json([{ items: [catalogItem('Outro', '7891098042569'), catalogItem(title, monster.gtin)] }]);
  });
  const fetchImpl = async (url, init) => handler(new Request(url, init));
  const results = await enrichBatchWithAi(batch, { accessToken: 'test', fetchImpl });
  assert.equal(results.length, 3);
  assert.equal(results[0].nome_fabricante, title);
  assert.equal(results[1].nome_erp, beverages[1][5]);
  assert.match(results[2].nome_ecommerce, /Solução Oral Novalpet com Dipirona 20 ml/);
  for (const result of results) {
    assert.doesNotMatch(result.descricao_linear, /cães|gatos|caixa|300 g/i);
    assert.equal(result.descricao_linear.split('. ').length, 2);
  }
  const lookup = await handler(new Request('https://test.invalid', {
    method: 'POST', headers: { Authorization: 'Bearer test' },
    body: JSON.stringify({ action: 'lookup-sku', gtin: monster.gtin, store: 'https://www.savegnago.com.br' }),
  }));
  assert.deepEqual((await lookup.json())[0].items.map(x => x.ean), [monster.gtin]);
  const web = await handler(new Request('https://test.invalid', {
    method: 'POST', headers: { Authorization: 'Bearer test' },
    body: JSON.stringify({ action: 'search-web', gtin: monster.gtin, title: monster.erpDescription }),
  }));
  assert.equal(web.status, 200);
  assert.deepEqual(await web.json(), { results: [{ title: 'Monster', url: 'https://example.org/monster' }] });
});

test('um GTIN com volume errado não interrompe a busca em outra fonte', async () => {
  const first = simulatedCatalog([catalogItem(title.replace('473', '300'), monster.gtin, 'wrong')]);
  const fetchImpl = async url => url.includes('world.openfoodfacts.org')
    ? Response.json({ status: 1, code: monster.gtin, product: {
        product_name: title, image_front_url: 'https://example.org/correct.jpg',
      } })
    : first(url);
  const hit = await findOfficialPhotoForItem(monster, { fetchImpl });
  assert.equal(hit.photoSource, 'OpenFoodFacts');
  assert.equal(hit.photoStatus, 'check');
  assert.match(hit.photoCompatLabel, /colaborador/);
  assert.equal(hit.photoTitle, title);
});

test('a busca textual não aceita marca trocada nem substitui lata por PET', async () => {
  for (const other of ['Energético Outra Ultra Strawberry Lata 473 ml', title.replace('Lata', 'PET')]) {
    const hit = await findOfficialPhotoForItem(monster, { fetchImpl: simulatedCatalog([catalogItem(other)], true) });
    assert.equal(hit.found, false);
  }
});

test('nome e cupom são estáveis com tipo explícito, embalagem invertida e caixa abreviada', () => {
  for (const raw of ['ENERGETICO MONSTER ULTRA STRAWBERRY LT 473ML CX C/6',
    'MONSTER ULTRA STRAWBERRY 473 ML LATA', 'MONSTER ULTRA STRAWBERRY LATA 6X473ML']) {
    const item = generateInitialFields(raw);
    assert.equal(item.ecommerceName, monster.ecommerceName);
    assert.equal(item.erpShortName, monster.erpShortName);
  }
  const zero = generateInitialFields('CHA MATTE LEAO GUARANA ZERO GARRAFA PET 300ML CX 12 UN');
  assert.equal(zero.ecommerceName, 'Chá Matte Leão Guaraná Zero Garrafa PET 300 ml');
  assert.match(zero.erpShortName, /GUA Z.* 300ML$/);
  assert.notEqual(zero.erpShortName, beverages[1][5]);
});

test('preserva diferencial oficial compatível no nome e no cupom', () => {
  const officialTitle = 'Energético Monster Ultra Strawberry Dreams Lata 473 ml';
  const upgraded = generateInitialFields(monster.erpDescription, '', 20, { officialTitle });
  assert.equal(upgraded.manufacturer, officialTitle);
  assert.match(upgraded.ecommerceName, /Ultra Strawberry Dreams/);
  assert.notEqual(upgraded.erpShortName, monster.erpShortName);
  applyFieldsToItem(upgraded, { erpShortName: upgraded.erpShortName });
  assert.match(upgraded.erpShortName, /473ML$/);
});

test('lote com SIG repetido associa respostas fora de ordem à ficha correta e ignora duplicatas', async () => {
  const batch = beverages.map(([erpDescription, gtin]) => createFichaItem({ codSig: '123456-7', erpDescription, gtin }));
  const results = await enrichBatchWithAi(batch, {
    accessToken: 'test',
    fetchImpl: async (_, init) => {
      const { items } = JSON.parse(init.body);
      return Response.json({ items: [items[1], items[0], items[1], { codSig: 'inexistente' }] });
    },
  });
  assert.deepEqual(results.map(r => r.itemId), [batch[1].id, batch[0].id]);
  assert.deepEqual(results.map(r => r.nome_erp), [beverages[1][5], beverages[0][5]]);
});

test('descrição aproveita dados úteis, descarta publicidade, instruções de dose e repetições', () => {
  const fact = 'A bebida é pronta para consumo.';
  const item = generateInitialFields(beverages[1][0], '', 20, {
    description: 'A melhor escolha para o seu dia! ' + fact + ' ' + fact + ' Vendido em pacotes de 12 garrafas.',
  });
  assert.ok(item.linearDescription.endsWith(fact));
  assert.equal(item.linearDescription.split(fact).length, 2);
  assert.doesNotMatch(item.linearDescription, /melhor|12/);
  const med = generateInitialFields(oral, '', 20, { description: 'Administre duas gotas por dia ao animal.' });
  assert.doesNotMatch(med.linearDescription, /gotas/);
});

test('só GTIN usa dados exatos mesmo sem ERP e sem confiar na variante da foto', async () => {
  const item = createFichaItem({ gtin: '7891098042569' });
  assert.equal(item.category, '');
  const officialTitle = 'Chá Pronto Leão 300ml Pet Guaraná';
  const hit = await findOfficialPhotoForItem(item, {
    fetchImpl: simulatedCatalog([catalogItem(officialTitle, item.gtin)]),
  });
  assert.equal(hit.grounding.officialTitle, officialTitle);
  const fields = generateInitialFields('', '', 20, hit.grounding);
  assert.equal(fields.ecommerceName, 'Chá Matte Leão Guaraná Garrafa PET 300 ml');
  assert.equal(fields.erpShortName, 'MATTE LEAO GUA 300ML');
  assert.match(fields.category, /Bebidas/);
  assert.match(fields.linearDescription, /Guaraná.*garrafa PET.*300 ml/i);
});

test('Gerar com IA busca metadados por GTIN sem baixar foto e não perde volume na resposta', async () => {
  const item = createFichaItem({ gtin: '7891098042569' });
  let input;
  const [out] = await enrichBatchWithAi([item], { accessToken: 'teste', fetchImpl: async (url, init) => {
    if (url.includes('cobasi')) return Response.json([{ items: [
      { ean: '7898770420035', nameComplete: 'Outro 473ml' },
      { ean: item.gtin, nameComplete: 'Chá Pronto Leão 300ml Pet Guaraná' },
    ] }]);
    if (!url.includes('ecommerce-enrich')) return new Response(null, { status: 404 });
    input = JSON.parse(init.body).items[0];
    return Response.json({ items: [{codSig: item.id, categoria: 'Cães > Acessórios e Brinquedos'}] });
  }});
  assert.match(input.grounding.officialTitle, /Guaraná/);
  assert.match(out.descricao_linear, /300 ml/);
  assert.match(out.categoria, /Bebidas/);
});

test('recupera ficha v41 salva pelo GTIN sem modificar foto ou campos protegidos', () => {
  const item = {
    ...createFichaItem({ gtin: '7891098042569' }),
    photoSource: 'Savegnago (EAN)', photoTitle: 'Chá Pronto Leão 300ml Pet Guaraná',
    photoStatus: 'ok', photoManual: true, photoUrl: 'https://example.org/manual.jpg',
    aiConflictAlert: 'Ausência de descrição ERP e dados de grounding para identificação do produto.',
    category: 'Cães > Acessórios e Brinquedos', ecommerceName: 'Meu nome',
    lockedFields: { ecommerceName: true },
  };
  restoreMissingFields(item, 20);
  assert.equal(item.category, 'Bebidas > Chás');
  assert.equal(item.ecommerceName, 'Meu nome');
  assert.equal(item.manufacturer, 'Chá Pronto Leão 300 ml Pet Guaraná');
  assert.equal(item.erpShortName, 'MATTE LEAO GUA 300ML');
  assert.equal(item.photoUrl, 'https://example.org/manual.jpg');
  assert.equal(item.photoManual, true);
  assert.equal(item.aiConflictAlert, '');
  assert.equal(item.erpDescription, '');
  const saved = structuredClone(item);
  restoreMissingFields(item, 20);
  assert.deepEqual(item, saved);
  const inferred = { ...item, grounding: null, photoSource: 'Cobasi (Nome)' };
  assert.equal(restoreMissingFields(inferred, 20), false);
});

test('GTIN com marca e quantidade separadas recupera a medida sem inventar embalagem', () => {
  const data = { officialTitle: 'Chá Mate com Guaraná', brand: 'Matte Leão', attributes: { Quantidade: '1, 300ml' } };
  const fields = generateInitialFields('', '', 20, data);
  assert.equal(fields.ecommerceName, 'Chá Matte Leão Guaraná 300 ml');
  assert.equal(fields.erpShortName, 'MATTE LEAO GUA 300ML');
  assert.match(fields.linearDescription, /Guaraná.*300 ml/);
  assert.doesNotMatch(fields.linearDescription, /garrafa|PET|lata/i);
});

test('busca multifuente por GTIN ignora variante incompatível e identifica confirmação independente', async () => {
  const { findProductDataForItem } = await import('../src/ficha/service.js');
  const item = createFichaItem({ gtin: '7891098042569', erpDescription: 'MATTE LEAO GUARANA PET 300ML' });
  const data = await findProductDataForItem(item, {
    accessToken: 'test',
    fetchImpl: async (url, opts) => {
      if (url.includes('ecommerce-enrich')) {
        const { store } = JSON.parse(opts.body);
        const name = store.includes('prezunic') ? 'Matte Leão Guaraná PET 300 ml'
          : store.includes('venancio') ? 'Matte Leão Guaraná 300 ml' : 'Matte Leão Guaraná 473 ml';
        return Response.json([{ items: [catalogItem('Outro', '7898770420035'), catalogItem(name, item.gtin)] }]);
      }
      return new Response(null, { status: 404 });
    },
  });
  assert.equal(data.officialTitle, 'Matte Leão Guaraná PET 300 ml');
  assert.deepEqual(data.sources, ['Prezunic (EAN)', 'Drogaria Venancio (EAN)']);
});

test('foto compartilhada entre SKUs de 12 e 15 kg permanece em conferência', async () => {
  const item = createFichaItem({ gtin: '7896048914958', erpDescription: 'Guabi Natural Cães Adultos Médios Frango e Arroz 15 kg' });
  const shared = 'https://example.org/arquivos/ids/11-500-500/frente.jpg';
  const other = catalogItem('Guabi Natural Cães Adultos Médios Frango e Arroz 12 kg', '7896048917898');
  other.images = [{ imageUrl: shared.replace('500-500', '300-300') }];
  const exact = catalogItem(item.erpDescription, item.gtin);
  exact.images = [{ imageUrl: shared }];
  const photo = await findOfficialPhotoForItem(item, { fetchImpl: simulatedCatalog([other, exact]) });
  assert.equal(photo.photoStatus, 'check');
  assert.match(photo.photoCompatLabel, /compartilhada/i);
  assert.equal(photo.grounding, null);
});

test('produto com GTIN exato descarta placeholder, caixa logística e variante incompatível', async () => {
  const product = createFichaItem({ gtin: '7896048915016', erpDescription: 'Guabi Natural Cães Adultos Grandes Frango 300 g CX4X6X300G' });
  const reference = 'Guabi Natural Cães Adultos Grandes Frango 300 g';
  const samples = [
    catalogItem(reference, product.gtin, 'sem-imagem'),
    catalogItem(reference + ' CX4X6X300G', product.gtin),
    catalogItem(reference.replace('Adultos Grandes Frango', 'Filhotes Pequenos Cordeiro'), product.gtin),
  ];
  for (const row of samples) {
    const result = await findOfficialPhotoForItem(product, { fetchImpl: simulatedCatalog([row]) });
    assert.equal(result.photoStatus, 'not_found');
    assert.equal(result.file, null);
  }
  const found = await findOfficialPhotoForItem(product, { fetchImpl: simulatedCatalog([catalogItem(reference, product.gtin)]) });
  assert.equal(found.photoStatus, 'ok');
});

test('GTIN inválido permite consulta por nome, GTIN válido preserva zeros e falha fica visível', async () => {
  const item = { ...monster, gtin: '01234565' };
  const match = catalogItem(title, item.gtin);
  const simulated = simulatedCatalog([match]);
  const requests = [];
  const good = await findOfficialPhotoForItem(item, { fetchImpl: (url, opts) => {
    requests.push(url);
    return simulated(url, opts);
  }});
  assert.ok(requests.some(url => url.includes('alternateIds_Ean:01234565')));
  assert.equal(good.photoStatus, 'ok');
  const inferred = await findOfficialPhotoForItem({ ...item, gtin: '01234564' }, {
    fetchImpl: simulatedCatalog([match], true),
  });
  assert.equal(inferred.photoStatus, 'check');
  assert.match(inferred.photoCompatDetails.join(' '), /GTIN inválido/);
  const unavailable = await findOfficialPhotoForItem(item, {
    fetchImpl: async () => new Response(null, { status: 503 }),
  });
  assert.equal(unavailable.photoStatus, 'lookup_failed');
  assert.ok(unavailable.photoCompatDetails.some(detail => detail.includes('www.cobasi.com.br')));
});

test('Guabi por nome usa expansão contextual e igualdade unitária', async () => {
  const item = createFichaItem({ erpDescription: 'GN CAO AD ME FRA&AR INTE SC15KG' });
  const expanded = 'Guabi Natural Cães Adultos Médios Frango e Arroz Integral 15 kg';
  const simulate = simulatedCatalog([catalogItem('Ração Guabi Natural Cães Adultos Médio Frango e Arroz Integral 15 kg', '7896048914958')], true);
  const requested = [];
  const photo = await findOfficialPhotoForItem(item, {
    fetchImpl: async url => {
      requested.push(decodeURIComponent(url));
      return simulate(url);
    },
  });
  assert.ok(requested.some(url => url.endsWith('/' + expanded)));
  assert.equal(photo.photoStatus, 'check');
  assert.equal(photo.grounding, null);
});

test('um arquivo que identifica outro GTIN não confirma a imagem do SKU', async () => {
  const photo = await findOfficialPhotoForItem(monster, {
    fetchImpl: simulatedCatalog([catalogItem(title, monster.gtin, '7891098042569')]),
  });
  assert.equal(photo.photoStatus, 'not_found');
  assert.match(photo.photoCompatDetails.join(' '), /outro GTIN/);
});

test('isValidEan valida dígito GS1 e rejeita placeholders, códigos curtos e prefixos internos ERP', () => {
  // Rejeitados
  assert.equal(isValidEan('—'), false);
  assert.equal(isValidEan('-'), false);
  assert.equal(isValidEan(''), false);
  assert.equal(isValidEan('10830'), false);
  assert.equal(isValidEan('11237'), false);
  assert.equal(isValidEan('3000001817901'), false);
  assert.equal(isValidEan('2000000000008'), false);
  assert.equal(isValidEan('0000000000000'), false);
  assert.equal(isValidEan('7896048915819'), false);

  // Aceitos (GS1 reais)
  assert.equal(isValidEan('7896048915818'), true);
  assert.equal(isValidEan('7891000481028'), true);
  assert.equal(isValidEan('01234565'), true);
});

test('expandErpForSearch e extractUnitWeights expandem siglas ERP pet shop e extraem peso unitário', () => {
  assert.equal(
    expandErpForSearch('GN CAO SENIOR MP FRA&AR IN SC12KG'),
    'Guabi Natural Cao Senior Mini e Pequeno Frango e Arroz Integral 12kg'
  );
  assert.equal(
    expandErpForSearch('GP BIF CAO FGO ASSD 12X60G'),
    'GranPlus Bifinho Cao Frango Assado 60g'
  );
  assert.equal(
    expandErpForSearch('FARO CAES AD MP CAR FRA VEG SC 15KG'),
    'Faro Caes Adultos Mini e Pequeno Carne Frango Vegetais 15kg'
  );
  assert.equal(
    expandErpForSearch('ONE PLUS GATO TRT URI CAST FRG/SLM FD4X2,5KG'),
    'Purina ONE Plus Gato Trato Urinario Castrados Frango e Salmao 2,5kg'
  );
  assert.equal(
    expandErpForSearch('GMT SH GATO SLM GRLD CX18X100G'),
    'Gourmet Sache Gato Salmao Grelhado 100g'
  );
  assert.equal(
    expandErpForSearch('SPEC DOG SP FILH RMG CARN LEG PCT 15KG+1,5KG PROMO'),
    'Special Dog Super Premium Filhotes Racas Medias e Grandes Carne Legumes 15kg 16,5kg'
  );

  assert.deepEqual(extractUnitWeights('FD4X2,5KG').acceptedWeights, ['2,5kg']);
  assert.deepEqual(extractUnitWeights('CX18X100G').acceptedWeights, ['100g']);
  assert.deepEqual(extractUnitWeights('12X60G').acceptedWeights, ['60g']);
  assert.deepEqual(extractUnitWeights('15KG+1,5KG').acceptedWeights, ['15kg', '16,5kg']);
});

test('selectVtexSku escolhe exatamente o SKU do peso unitário (4x3kg -> 3kg; 15kg não escolhe 20kg)', () => {
  const vtexProducts = [
    {
      productName: 'Ração GranPlus Choice Cães Adultos Frango e Carne',
      brand: 'GranPlus',
      items: [
        {
          ean: '7896048900001',
          name: '1 kg',
          nameComplete: 'Ração GranPlus Choice Cães Adultos Frango e Carne 1 kg',
          images: [{ imageUrl: 'https://americanpet.vteximg.com.br/arquivos/ids/10/1kg-1.jpg' }],
        },
        {
          ean: '7896048900003',
          name: '3 kg',
          nameComplete: 'Ração GranPlus Choice Cães Adultos Frango e Carne 3 kg',
          images: [
            { imageUrl: 'https://americanpet.vteximg.com.br/arquivos/ids/30/7896048900003-2.jpg' },
            { imageUrl: 'https://americanpet.vteximg.com.br/arquivos/ids/31/7896048900003-1.jpg' },
          ],
        },
        {
          ean: '7896048900020',
          name: '20 kg',
          nameComplete: 'Ração GranPlus Choice Cães Adultos Frango e Carne 20 kg',
          images: [{ imageUrl: 'https://americanpet.vteximg.com.br/arquivos/ids/200/20kg-1.jpg' }],
        },
      ],
    },
  ];

  // Fardo 4x3kg deve escolher o SKU unitário de 3kg e priorizar a foto frontal (-1)
  const picked3kg = selectVtexSku(vtexProducts, {
    gtin: '10830',
    erpDesc: 'GP CHOICE CAO AD FRG CAR FD 4X3KG',
  });
  assert.ok(picked3kg);
  assert.equal(picked3kg.sku.name, '3 kg');
  assert.match(picked3kg.images[0], /7896048900003-1\.jpg$/);

  // Sacaria de 15kg NÃO pode escolher o SKU de 20kg nem o de 1kg
  const rejected15kg = selectVtexSku(vtexProducts, {
    gtin: '—',
    erpDesc: 'GP CHOICE CAO AD FRG CAR SC 15KG',
  });
  assert.equal(rejected15kg, null);
});

test('extractProductImageFromHtml e validateProxyImageUrl cobrem og:image, JSON-LD, novas lojas e bloqueio anti-SSRF em redirects', async () => {
  const newAllowedUrls = [
    'https://www.americanpet.com.br/racao-guabi-natural-12kg/p',
    'https://www.atacadao.com.br/racao-faro-15kg/p',
    'https://www.drhato.com.br/racao-granplus/p',
    'https://www.polipet.com.br/racao-premier/p',
    'https://www.agrosolo.com.br/racao-special-dog/p',
    'https://www.granplus.com.br/produtos/bifinho',
    'https://www.biofreshpet.com.br/caes/senior',
    'https://www.casadoprodutor.com.br/produto/x',
    'https://www.metaonline.com.br/produto/y',
    'https://www.nutri.vet.br/produto/z',
    'https://images.openpetfoodfacts.org/images/products/789/front.jpg',
    'https://images.openfoodfacts.org/images/products/789/front.jpg',
  ];
  for (const u of newAllowedUrls) {
    assert.equal(validateProxyImageUrl(u).ok, true, `Deveria aceitar ${u}`);
  }

  const html = `
    <html>
      <head>
        <meta content="https://evil.example.com/steal.jpg" property="og:image" />
        <meta name="twitter:image" content="https://images.petz.com.br/fotos/999_mini.jpg" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Ração Guabi Natural Cães Sênior 12 kg",
            "image": [
              "https://americanpet.vtexassets.com/arquivos/ids/501/7896048915818-2.jpg",
              "https://americanpet.vtexassets.com/arquivos/ids/502/7896048915818-1.jpg"
            ]
          }
        </script>
      </head>
    </html>
  `;
  const extracted = extractProductImageFromHtml(html, 'https://www.americanpet.com.br/racao/p');
  assert.equal(extracted.title, 'Ração Guabi Natural Cães Sênior 12 kg');
  assert.match(extracted.imageUrl, /7896048915818-1\.jpg$/);
  assert.ok(extracted.candidates.includes('https://images.petz.com.br/fotos/999.jpg'));
  assert.ok(!extracted.candidates.some((c) => c.includes('evil.example.com')));

  // Bloqueia redirect malicioso para IP privado/metadata AWS
  const evilRedirect = await fetchWithValidatedRedirects('https://www.americanpet.com.br/racao/p', {
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      }),
  });
  assert.equal(evilRedirect.ok, false);
  assert.match(evilRedirect.reason, /anti-SSRF/i);
});

test('Edge Function search-photo (cascata 4 níveis) + proxy-image HTML funcionam de ponta a ponta', async (t) => {
  let handler;
  const envMap = new Map([
    ['SUPABASE_URL', 'https://test.invalid'],
    ['SUPABASE_ANON_KEY', 'anon'],
    ['GEMINI_API_KEY', 'gem-key'],
  ]);
  globalThis.Deno = {
    serve: (fn) => { handler = fn; },
    env: { get: (k) => envMap.get(k) },
  };
  t.after(() => { delete globalThis.Deno; });

  // Re-import com query string exclusiva para registrar o handler atualizado
  await import(`../supabase/functions/ecommerce-enrich/index.ts?cascade=${Date.now()}`);
  assert.equal(typeof handler, 'function');

  const fakeJpeg = new Uint8Array(2400).fill(0xff);
  const seenUrls = [];
  let geminiPayloads = [];

  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    seenUrls.push(url);

    if (url.includes('/auth/v1/user')) return Response.json({ id: 'user-1' });

    // Atacadão responde na busca expandida ft= com SKUs 1kg e 12kg
    if (url.includes('atacadao.com.br/api/catalog_system/pub/products/search?ft=')) {
      if (url.includes('Guabi')) {
        return Response.json([
          {
            productName: 'Ração Guabi Natural Cães Sênior Mini e Pequeno Frango e Arroz Integral',
            brand: 'Guabi Natural',
            description: '<p>Alimento super premium para cães sênior de porte mini e pequeno.</p>',
            linkText: 'racao-guabi-natural-senior-12kg',
            items: [
              {
                ean: '7896048915800',
                name: '2,5 kg',
                nameComplete: 'Ração Guabi Natural Cães Sênior Mini e Pequeno Frango e Arroz Integral 2,5 kg',
                images: [{ imageUrl: 'https://atacadaobr.vtexassets.com/arquivos/ids/101-1200-1200/2-5kg.jpg' }],
              },
              {
                ean: '7896048915818',
                name: '12 kg',
                nameComplete: 'Ração Guabi Natural Cães Sênior Mini e Pequeno Frango e Arroz Integral 12 kg',
                images: [{ imageUrl: 'https://atacadaobr.vtexassets.com/arquivos/ids/102-1500-1500/12kg-1.jpg' }],
              },
            ],
          },
        ]);
      }
      return Response.json([]);
    }

    // Demais lojas VTEX vazias para testar fallback até o Nível 4 (Gemini Search Grounding)
    if (url.includes('/api/catalog_system/pub/products/search')) {
      return Response.json([]);
    }

    if (url.includes('generativelanguage.googleapis.com')) {
      geminiPayloads.push(JSON.parse(init.body));
      return Response.json({
        candidates: [
          {
            content: { parts: [{ text: 'Encontrado em https://www.biofreshpet.com.br/racao-biofresh-senior-10kg' }] },
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: 'https://www.biofreshpet.com.br/racao-biofresh-senior-10kg', title: 'Biofresh Sênior 10kg' } },
              ],
            },
          },
        ],
      });
    }

    // Simula página bloqueada por Cloudflare no Biofresh (HTTP 403) para testar fallback pageUrl
    if (url === 'https://www.biofreshpet.com.br/racao-biofresh-senior-10kg') {
      return new Response('Cloudflare challenge', { status: 403, headers: { 'content-type': 'text/html' } });
    }

    // Página HTML real na American Pet para testar proxy-image com página de produto
    if (url === 'https://www.americanpet.com.br/bifinho-granplus-60g/p') {
      return new Response(
        `<html><head><meta property="og:title" content="Bifinho GranPlus Cães Frango Assado 60g" />` +
          `<meta property="og:image" content="https://americanpet.vtexassets.com/arquivos/ids/777/bifinho-60g.jpg" /></head></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
      );
    }

    if (url.endsWith('.jpg')) {
      return new Response(fakeJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }

    return new Response(null, { status: 404 });
  });

  const edgeFetch = async (url, init) => {
    if (String(url).includes('/functions/v1/ecommerce-enrich')) {
      return handler(new Request(url, init));
    }
    return globalThis.fetch(url, init);
  };

  // 1) Código interno 3000001817901 NÃO dispara alternateIds_Ean e acha SKU 12kg no Atacadão via nome expandido
  const guabiItem = createFichaItem({
    codSig: '10830',
    gtin: '3000001817901',
    erpDescription: 'GN CAO SENIOR MP FRA&AR IN SC12KG',
  });
  const hitVtex = await findOfficialPhotoForItem(guabiItem, {
    accessToken: 'jwt-token',
    fetchImpl: edgeFetch,
    skipPixelCheck: true,
  });
  assert.equal(seenUrls.some((u) => u.includes('alternateIds_Ean:3000001817901')), false);
  assert.equal(hitVtex.found, true);
  assert.equal(hitVtex.photoSource, 'Atacadão (Busca expandida)');
  assert.equal(hitVtex.photoWidth, 1500);
  assert.equal(hitVtex.photoHeight, 1500);
  assert.match(hitVtex.photoUrl, /12kg-1\.jpg$/);
  assert.match(hitVtex.grounding?.officialTitle || '', /12 kg/);

  // 2) Produto fora do VTEX e sem SERPER_API_KEY cai silenciosamente no Nível 4 (Gemini Search Grounding sem temperature/top_p/top_k)
  // e devolve photoPageUrl quando a loja bloqueia download server-side
  const biofreshItem = createFichaItem({
    codSig: '11237',
    gtin: '—',
    erpDescription: 'BIOFRESH CAO SENIOR GDE FRG 10KG',
  });
  const hitTier4 = await findOfficialPhotoForItem(biofreshItem, {
    accessToken: 'jwt-token',
    fetchImpl: edgeFetch,
    skipPixelCheck: true,
  });
  assert.equal(geminiPayloads.length, 1);
  assert.equal('generationConfig' in geminiPayloads[0], false);
  assert.ok(Array.isArray(geminiPayloads[0].tools) && geminiPayloads[0].tools[0].google_search);
  assert.equal(hitTier4.found, false);
  assert.equal(hitTier4.photoPageUrl, 'https://www.biofreshpet.com.br/racao-biofresh-senior-10kg');
  assert.match(hitTier4.photoCompatLabel, /Página encontrada/);

  // 3) Colar URL normal da página de um produto extrai og:image via proxy-image e devolve File renomeado <COD_SIG>.jpg
  const bifinhoItem = createFichaItem({
    codSig: '99887-1',
    gtin: '10830',
    erpDescription: 'GP BIF CAO FGO ASSD 12X60G',
  });
  const manualPagePhoto = await loadPhotoFromManualUrl(
    bifinhoItem,
    'https://www.americanpet.com.br/bifinho-granplus-60g/p',
    { accessToken: 'jwt-token', fetchImpl: edgeFetch, skipPixelCheck: true }
  );
  assert.equal(manualPagePhoto.photoStatus, 'ok');
  assert.equal(manualPagePhoto.photoSource, 'American Pet (URL manual)');
  assert.equal(manualPagePhoto.photoUrl, 'https://americanpet.vtexassets.com/arquivos/ids/777/bifinho-60g.jpg');
  assert.equal(manualPagePhoto.file.name, '99887-1.jpg');
});

test('expansor ERP Quatree/Hot Cat, tolerância 2%, novas lojas e fallback <img> sem og:image', () => {
  assert.equal(
    expandErpForSearch('QUATREE SUPREME GATO CASTR SALMAO BAT. DOCE 3KG'),
    'Quatree Supreme Gato Castrados Salmao Batata Doce 3kg'
  );
  assert.equal(extractUnitWeights('QUATREE SUPREME GATO CASTRADO 10,1KG (10x1,01)').unitWeight, '1,01kg');
  assert.equal(extractUnitWeights('QUATREE SUPREME GATO CASTRADO FRANGO 15').unitWeight, '15kg');

  // Tolerância 2%: SKU 1kg casa com 1,01kg e 10kg casa com 10,1kg
  const vtexQuatree = [
    {
      productName: 'Ração Quatree Supreme Gatos Castrados Frango e Batata Doce',
      brand: 'Quatree',
      items: [
        {
          ean: '7898256309999',
          name: '1 kg',
          nameComplete: 'Ração Quatree Supreme Gatos Castrados Frango e Batata Doce 1 kg',
          images: [{ imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/801/1kg-1.jpg' }],
        },
        {
          ean: '7898256309998',
          name: '10 kg',
          nameComplete: 'Ração Quatree Supreme Gatos Castrados Frango e Batata Doce 10 kg',
          images: [{ imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/802/10kg-1.jpg' }],
        },
      ],
    },
  ];
  const pick101 = selectVtexSku(vtexQuatree, {
    gtin: '3000003059521',
    erpDesc: 'QUATREE SUPREME GATO CASTRADO 10,1KG (10x1,01)',
  });
  assert.ok(pick101);
  assert.equal(pick101.sku.name, '1 kg');

  const pick10 = selectVtexSku(vtexQuatree, {
    gtin: '—',
    erpDesc: 'QUATREE SUPREME GATO CASTRADO 10,1KG',
  });
  assert.ok(pick10);
  assert.equal(pick10.sku.name, '10 kg');

  // Novas lojas na allowlist anti-SSRF
  for (const u of [
    'https://quatreepet.com.br/catalogo/quatree-snacks-bifinhos-sabor-carne',
    'https://www.farmaciaindiana.com.br/petisco-quatree/p',
    'https://www.dogsday.com.br/quatree/p',
    'https://shopcao.com.br/products/hot-dog',
    'https://www.empirepet.com.br/racao-hot-cat',
    'https://www.lupipet.com.br/racao-quatree',
    'https://cdn.shopify.com/s/files/1/0001/hot-dog.jpg',
  ]) {
    assert.equal(validateProxyImageUrl(u).ok, true, `Deveria aceitar ${u}`);
  }

  // Fallback <img> em página sem og:image (ex.: catálogo Quatree Oficial)
  const manufacturerHtml = `
    <html>
      <head><title>Quatree Snacks Bifinhos Sabor Carne</title></head>
      <body>
        <img src="/assets/logo.png" />
        <img src="/uploads/catalogo/quatree-snacks-bifinhos-carne-60g.webp" />
      </body>
    </html>
  `;
  const extracted = extractProductImageFromHtml(
    manufacturerHtml,
    'https://quatreepet.com.br/catalogo/quatree-snacks-bifinhos-sabor-carne',
    { descHint: 'QUATREE SNACKS BIFINHOS CARNE 60GR' }
  );
  assert.equal(
    extracted.imageUrl,
    'https://quatreepet.com.br/uploads/catalogo/quatree-snacks-bifinhos-carne-60g.webp'
  );
});

test('parseBatchFichaLines aceita 4ª coluna URL (e 5 colunas com fonte) e buildDownloadReportCsv gera relatório SIG', () => {
  const rows = parseBatchFichaLines([
    'COD_SIG\tGTIN\tDESCRICAO\tFONTE\tURL',
    '000300-0\t7898256301674\tQUATREE GOURMET GATO FILHOTE 1KG\tPetz\thttps://www.petz.com.br/produto/racao-quatree',
    '000326-3\t7898256301179\tQUATREE SNACKS BIFINHOS CARNE 60GR\thttps://quatreepet.com.br/catalogo/quatree-snacks-bifinhos-sabor-carne',
  ].join('\n'));

  assert.equal(rows.length, 2);
  assert.equal(rows[0].codSig, '000300-0');
  assert.equal(rows[0].erpDescription, 'QUATREE GOURMET GATO FILHOTE 1KG');
  assert.equal(rows[0].photoPageUrl, 'https://www.petz.com.br/produto/racao-quatree');
  assert.equal(rows[1].codSig, '000326-3');
  assert.equal(rows[1].photoPageUrl, 'https://quatreepet.com.br/catalogo/quatree-snacks-bifinhos-sabor-carne');

  const okItem = createFichaItem(rows[0]);
  okItem.photoStatus = 'ok';
  okItem.photoSource = 'Cobasi (EAN)';
  okItem.photoUrl = 'https://cobasi.vteximg.com.br/arquivos/ids/1/foto.jpg';
  okItem.photoWidth = 800;
  okItem.photoHeight = 600;

  const pendingItem = createFichaItem(rows[1]);
  pendingItem.photoStatus = 'not_found';
  pendingItem.photoCompatLabel = 'Bloqueado por Cloudflare';

  const csv = buildDownloadReportCsv([okItem, pendingItem]);
  assert.ok(csv.startsWith('\uFEFF"COD_SIG";"GTIN";"DESCRICAO";"STATUS";"ORIGEM";"URL_IMAGEM";"URL_PAGINA_MANUAL";"DETALHE"'));
  assert.match(csv, /"000300-0";.*"BAIXADA";"Cobasi \(EAN\)"/);
  assert.match(csv, /"000326-3";.*"PENDENTE_MANUAL";"-";"";"https:\/\/quatreepet\.com\.br\/catalogo\/quatree-snacks-bifinhos-sabor-carne"/);
});

test('readZipEntries e mergeZipEntries leem ZIP (STORE e DEFLATE) e mesclam sem duplicar', async () => {
  const baseBlob = buildZipBlob([
    { name: '000100-0.jpg', data: new Uint8Array([1, 2, 3, 4]) },
    { name: '000200-0.jpg', data: new Uint8Array([5, 6, 7, 8]) },
  ]);
  const parsed = await readZipEntries(baseBlob);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, '000100-0.jpg');
  assert.deepEqual(Array.from(parsed[0].data), [1, 2, 3, 4]);

  const merged = mergeZipEntries(parsed, [
    { name: '000200-0.jpg', data: new Uint8Array([9, 9, 9]) }, // já existe na base -> ignorado
    { name: '000300-0.jpg', data: new Uint8Array([10, 11, 12]) },
  ]);
  assert.equal(merged.baseCount, 2);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.entries.length, 3);
  assert.deepEqual(
    merged.entries.map((e) => e.name),
    ['000100-0.jpg', '000200-0.jpg', '000300-0.jpg']
  );
  // Preserva os bytes originais da base para 000200-0.jpg
  assert.deepEqual(Array.from(merged.entries[1].data), [5, 6, 7, 8]);

  // Com preferNew=true (usado para substituir logos antigos no ZIP base), a foto nova sobrescreve 000200-0.jpg
  const replaced = mergeZipEntries(
    parsed,
    [
      { name: '000200-0.jpg', data: new Uint8Array([9, 9, 9]) },
      { name: '000300-0.jpg', data: new Uint8Array([10, 11, 12]) },
    ],
    { preferNew: true }
  );
  assert.equal(replaced.baseCount, 1);
  assert.equal(replaced.addedCount, 1);
  assert.equal(replaced.replacedCount, 1);
  assert.equal(replaced.entries.length, 3);
  const entry200 = replaced.entries.find((e) => e.name === '000200-0.jpg');
  assert.deepEqual(Array.from(entry200.data), [9, 9, 9]);
});

test('filtro anti-logo, query curta VTEX, tolerância 2% em wms-rules, CDNs BR e múltiplas URLs de fallback', () => {
  // 1) isLogoOrBannerImage rejeita faixa horizontal de logo e aceita embalagem vertical
  const makeRgba = (w, h, drawFn) => {
    const buf = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (drawFn(x, y)) {
          const i = (y * w + x) * 4;
          buf[i] = 30; buf[i + 1] = 80; buf[i + 2] = 160; buf[i + 3] = 255;
        }
      }
    }
    return buf;
  };
  const logoBuf = makeRgba(240, 240, (x, y) => x >= 20 && x <= 220 && y >= 95 && y <= 135);
  assert.equal(isLogoOrBannerImage(logoBuf, 240, 240).isLogo, true);
  const packBuf = makeRgba(240, 240, (x, y) => x >= 60 && x <= 180 && y >= 25 && y <= 215);
  assert.equal(isLogoOrBannerImage(packBuf, 240, 240).isLogo, false);
  // Faixa promocional lateral (esquerda) + vale branco vertical + saco (direita), como no 001925-9.jpg
  const splitPromoBuf = makeRgba(
    240,
    240,
    (x, y) => (x >= 10 && x <= 60 && y >= 20 && y <= 220) || (x >= 100 && x <= 220 && y >= 20 && y <= 220)
  );
  assert.equal(isLogoOrBannerImage(splitPromoBuf, 240, 240).isLogo, true);

  // Google Imagens coloca EAN válido entre aspas para cair direto no SKU exato
  const gUrl = buildGoogleImagesUrl({ gtin: '7898256301308', erpDescription: 'HOT CAT PEIXE 10,1KG' });
  assert.match(decodeURIComponent(gUrl), /"7898256301308" Hot Cat Peixe 10,1kg/);

  // 2) buildVtexSearchQueries gera 2ª query enxuta quando a query expandida é longa
  const queries = buildVtexSearchQueries('QUATREE SUPREME GATO CASTRADO SALMAO BAT. DOCE 3KG');
  assert.equal(queries.length, 2);
  assert.ok(queries[1].split(' ').length <= 6);

  // 3) checkPhotoCompatibility aceita tolerância 2% (1kg vs 1,01kg) e multipack (10x1,01)
  assert.equal(checkPhotoCompatibility('QUATREE SUPREME GATO CASTRADO 10,1KG (10x1,01)', 'Ração Quatree 1kg').status, 'ok');
  assert.equal(checkPhotoCompatibility('HOT CAT PEIXE 10,1KG', 'Ração Hot Cat Peixe 10 kg').status, 'ok');

  // 4) selectVtexSku aceita linha iniciando por tipo genérico ("BIFINHO") e produto de SKU único sem peso no título
  const singleSku = [{
    productName: 'Snack GranPlus Bifinho Frango Assado',
    brand: 'GranPlus',
    items: [{
      ean: '7896048909999',
      name: 'Unidade',
      nameComplete: 'Snack GranPlus Bifinho Frango Assado',
      images: [{ imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/999/bifinho-1.jpg' }],
    }],
  }];
  assert.ok(selectVtexSku(singleSku, { erpDesc: 'BIFINHO GRANPLUS FRANGO ASSADO 60G' }));

  // 5) Novas lojas pet e CDNs brasileiras na allowlist anti-SSRF
  for (const u of [
    'https://www.mercadolivre.com.br/snack-quatree/up/MLBU123',
    'https://www.petcaesecia.com.br/gatos/racao-hot-cat',
    'https://www.petcenterexpress.com.br/snack-quatree',
    'https://www.yespetstore.com.br/petisco-quatree',
    'https://www.ipirangamg.com.br/quatree-hot-dog',
    'https://cdn.awsli.com.br/600x450/123/produto.jpg',
    'https://images.tcdn.com.br/img/img_prod/123/produto.jpg',
    'https://dcdn-us.mitiendanube.com/stores/001/products/foto.webp',
    'https://cdn.fbitsstatic.net/img/p/foto.jpg',
    'https://loja.magazord.com.br/img/foto.jpg',
  ]) {
    assert.equal(validateProxyImageUrl(u).ok, true, `Deveria aceitar ${u}`);
  }

  // 6) Múltiplas URLs de fallback na mesma linha colada
  const multi = parseBatchFichaLines(
    '013016-8\t7898256304101\tQUATREE MIAOW ATUM E SALMAO 56G\thttps://www.lupipet.com.br/p1\thttps://www.petcaesecia.com.br/p2'
  );
  assert.equal(multi.length, 1);
  assert.deepEqual(multi[0].photoPageUrls, [
    'https://www.lupipet.com.br/p1',
    'https://www.petcaesecia.com.br/p2',
  ]);
});

test('findOfficialPhotoForItem exibe o motivo real de descarte quando candidatas da cascata são rejeitadas', async () => {
  const item = createFichaItem({
    codSig: '001925-9',
    gtin: '7898256301308',
    erpDescription: 'HOT CAT PEIXE 10,1KG',
  });
  const fakeFetch = async (url) => {
    if (String(url).includes('/functions/v1/ecommerce-enrich')) {
      return Response.json({
        candidates: [
          {
            imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/1/20kg.jpg',
            productTitle: 'Ração Hot Cat Peixe 20kg',
            source: 'Cobasi (Busca expandida)',
            pageUrl: 'https://www.cobasi.com.br/hot-cat-20kg/p',
            width: 800,
            height: 800,
          },
        ],
        grounding: null,
      });
    }
    return new Response(null, { status: 404 });
  };
  const res = await findOfficialPhotoForItem(item, {
    accessToken: 'jwt-token',
    fetchImpl: fakeFetch,
    skipPixelCheck: true,
  });
  assert.equal(res.found, false);
  assert.match(res.photoCompatLabel, /Foto descartada/);
  assert.ok(res.photoCompatDetails.some((d) => /Descartada \(Cobasi.*Peso divergente/i.test(d)));
});

test('stripWholesalePackCounts remove 20X1 e similares sem afetar multipacks de peso/volume', () => {
  assert.equal(
    stripWholesalePackCounts('KELDOG BIFINHO CARNE E VEGETAIS SL 55G 20X1'),
    'KELDOG BIFINHO CARNE E VEGETAIS SL 55G'
  );
  assert.equal(
    stripWholesalePackCounts('KELCAT LEITE 80ML 20X1'),
    'KELCAT LEITE 80ML'
  );
  assert.equal(
    stripWholesalePackCounts('KELCAT LAMBE CAT SABOR FRANGO 30G 20X1'),
    'KELCAT LAMBE CAT SABOR FRANGO 30G'
  );
  assert.equal(
    stripWholesalePackCounts('PETISCO DOG 60G 1X20 CX12UN C/20'),
    'PETISCO DOG 60G'
  );
  assert.equal(
    stripWholesalePackCounts('PETISCO DOG 60G 12X2'),
    'PETISCO DOG 60G'
  );

  // Peso extraído corretamente (não confundir 20X1 com 1kg!)
  assert.equal(extractUnitWeights('KELDOG BIFINHO CARNE E VEGETAIS SL 55G 20X1').unitWeight, '55g');
  assert.equal(extractUnitWeights('KELCAT LEITE 80ML 20X1').unitWeight, '80ml');
  assert.equal(extractUnitWeights('KELCAT LAMBE CAT SABOR FRANGO 30G 20X1').unitWeight, '30g');

  // Expansão e Google Imagens sem 20X1
  const expanded = expandErpForSearch('KELDOG BIFINHO CARNE E VEGETAIS SL 55G 20X1');
  assert.doesNotMatch(expanded, /20x1/i);
  assert.match(expanded, /55g/i);
  const gUrl = decodeURIComponent(buildGoogleImagesUrl({
    gtin: '7896273806080',
    erpDescription: 'KELDOG BIFINHO CARNE E VEGETAIS SL 55G 20X1',
  }));
  assert.doesNotMatch(gUrl, /20x1/i);

  // Regressão: multipacks reais e dimensões preservados
  assert.equal(extractUnitWeights('QUATREE SUPREME GATO CASTRADO 10,1KG (10x1,01)').unitWeight, '1,01kg');
  assert.equal(extractUnitWeights('FD4X2,5KG').unitWeight, '2,5kg');
  assert.equal(extractUnitWeights('GP BIF CAO FGO ASSD 12X60G').unitWeight, '60g');
  assert.equal(extractUnitWeights('CAT CHOW ADULTO CARNE 10x1KG').unitWeight, '1kg');
  assert.match(stripWholesalePackCounts('TAPETE HIGIENICO 60X60CM 30UN'), /60X60CM/i);
});
