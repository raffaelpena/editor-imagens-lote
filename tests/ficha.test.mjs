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
  generateInitialFields,
  getItemOverallStatus,
  buildFichaCsv,
} from '../src/ficha/model.js';
import { validateProxyImageUrl } from '../src/ficha/ssrf-guard.js';
import { createFichaStorage } from '../src/ficha/storage.js';
import { buildTargetPhotoFilename, buildGoogleImagesUrl } from '../src/ficha/service.js';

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

  // CSV com BOM UTF-8 e separador ";"
  const csv = buildFichaCsv([item]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /"COD SIG";"GTIN"/);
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

test('formatErpShortName always preserves UNIT weight suffix within 20-char default limit and strips multipack multipliers', () => {
  assert.equal(DEFAULT_ERP_NAME_LIMIT, 20);

  const one = formatErpShortName(
    'Ração Purina One Microbioma Equilibrado Cães Adultos Minis e Pequenos Frango 2,5 kg',
    'ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG',
    20
  );
  assert.ok(one.length <= 20, `Expected <=20 chars, got "${one}" (${one.length})`);
  assert.ok(one.endsWith('2,5KG'), `Expected unit weight 2,5KG preserved, got "${one}"`);
  assert.doesNotMatch(one, /5X2,5KG|\bFD\b|\bCX\b/i);

  const gato3kg = formatErpShortName(
    'Ração Purina One Plus Trato Urinário Saudável Gatos Adultos Castrados Frango e Salmão 3 kg',
    'ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG',
    20
  );
  assert.ok(gato3kg.length <= 20, `Got "${gato3kg}" (${gato3kg.length})`);
  assert.ok(gato3kg.endsWith('3KG'), `Expected unit weight 3KG, got "${gato3kg}"`);
  assert.doesNotMatch(gato3kg, /5X3KG|\bFD\b|\bCX\b/i);

  const cat = formatErpShortName(
    'Ração Seca Purina Cat Chow Defense Plus para Gatos Adultos Sabor Peixe 10,1 kg',
    'CAT CHOW ADULTO PEIXE 10,1KG',
    20
  );
  assert.ok(cat.length <= 20, `Got "${cat}" (${cat.length})`);
  assert.ok(cat.endsWith('10,1KG'), `Got "${cat}"`);

  const sache = formatErpShortName(
    'Ração Úmida Friskies Filhotes Peixe Branco ao Molho 85g',
    'FRISKIES SACHE FILH PEIXE BRANCO/MOLHO 15X85GR',
    20
  );
  assert.ok(sache.length <= 20, `Got "${sache}" (${sache.length})`);
  assert.ok(sache.endsWith('85G'), `Expected unit weight 85G, got "${sache}"`);
  assert.doesNotMatch(sache, /15X85G/i);

  // Embalagem promocional unitária (não é fardo) continua preservada
  const promo = formatErpShortName(
    'Ração Kanina Carne e Cereais 15kg + 3kg Grátis',
    'KANINA CARNE/CEREAIS 15KG+3KG',
    20
  );
  assert.ok(promo.length <= 20, `Got "${promo}" (${promo.length})`);
  assert.ok(promo.endsWith('15KG+3KG'), `Got "${promo}"`);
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
