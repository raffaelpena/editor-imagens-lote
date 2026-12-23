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
} from '../src/ficha/model.js';
import { validateProxyImageUrl } from '../src/ficha/ssrf-guard.js';
import { createFichaStorage } from '../src/ficha/storage.js';
import { buildTargetPhotoFilename, buildGoogleImagesUrl, findOfficialPhotoForItem, enrichBatchWithAi } from '../src/ficha/service.js';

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
