import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectContentBounds,
  computeTargetDimensions,
  enhanceEcommerceImage,
  assessImageQuality,
} from '../src/core/image-processor.js';
import {
  parseSearchQueries,
  selectBestFrontImage,
  isPlaceholderImage,
  isPlaceholderUrl,
  isLowResolution,
  photoQualityNotice,
  searchProductImage,
} from '../src/core/image-fetcher.js';

function createRgbaCanvas(w, h, fill = [255, 255, 255, 255]) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = fill[0];
    buf[i + 1] = fill[1];
    buf[i + 2] = fill[2];
    buf[i + 3] = fill[3];
  }
  return buf;
}

function fillRect(buf, w, h, x0, y0, rw, rh, color) {
  for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = color[0];
      buf[idx + 1] = color[1];
      buf[idx + 2] = color[2];
      buf[idx + 3] = color[3];
    }
  }
}

test('qualidade distingue áreas suaves de bordas nítidas', () => {
  const w = 40, h = 40;
  const soft = createRgbaCanvas(w, h, [120, 120, 120, 255]);
  const sharp = createRgbaCanvas(w, h, [120, 120, 120, 255]);
  for (let y = 8; y < 32; y++) for (let x = 8; x < 32; x++) {
    const i = (y * w + x) * 4;
    const value = x % 2 ? 30 : 220;
    sharp[i] = sharp[i + 1] = sharp[i + 2] = value;
  }
  assert.ok(assessImageQuality(sharp, w, h).sharpness > assessImageQuality(soft, w, h).sharpness);
  assert.equal(assessImageQuality(soft, w, h).contrast, 0);
});

test('ampliação 4× mantém proporção e respeita 400%', () => {
  const dims = computeTargetDimensions(300, 200, { enabled: true, mode: 'percent', percent: 400 });
  assert.deepEqual([dims.outW, dims.outH], [1200, 800]);
});

test('aviso de qualidade cobre foto pequena, ampliação excessiva e resolução desconhecida', () => {
  assert.match(photoQualityNotice(320, 320), /Foto pequena/);
  assert.match(photoQualityNotice(900, 900, 2000, 2000), /Ampliação/);
  assert.match(photoQualityNotice(0, 0), /não verificada/);
  assert.equal(photoQualityNotice(1000, 1000, 1000, 1000), '');
});

test('Example 1: detectContentBounds trims excess white margins and drops tiny disconnected hanger hook', () => {
  const w = 400;
  const h = 400;
  const rgba = createRgbaCanvas(w, h);

  // Tiny disconnected hanger hook near top (like 130591-3.jpg)
  fillRect(rgba, w, h, 195, 70, 10, 8, [90, 90, 90, 255]);

  // Actual product bag centered with huge white margins around it
  fillRect(rgba, w, h, 130, 100, 140, 210, [240, 195, 30, 255]);

  const bounds = detectContentBounds(rgba, w, h, { stripSideBanner: false });
  assert.equal(bounds.trimmed, true);
  assert.equal(bounds.sx, 130);
  assert.equal(bounds.sy, 100);
  assert.equal(bounds.sw, 140);
  assert.equal(bounds.sh, 210);
});

test('Off-center product (like 130593-0.jpg) with faint JPEG specks on left is trimmed and centered', () => {
  const w = 400;
  const h = 500;
  const rgba = createRgbaCanvas(w, h);

  // Faint JPEG compression specks on the far left (RGB 237,237,237)
  fillRect(rgba, w, h, 0, 200, 3, 3, [237, 237, 237, 255]);
  fillRect(rgba, w, h, 20, 350, 2, 2, [235, 235, 235, 255]);

  // Product bag pushed far to the right (x=180..380)
  fillRect(rgba, w, h, 180, 40, 200, 420, [245, 200, 30, 255]);

  const bounds = detectContentBounds(rgba, w, h, { stripSideBanner: true });
  assert.equal(bounds.trimmed, true);
  assert.equal(bounds.sx, 180);
  assert.equal(bounds.sw, 200);

  const dims = computeTargetDimensions(bounds.sw, bounds.sh, {
    enabled: true,
    mode: 'pad',
    width: 800,
    height: 800,
    padMargin: 6,
    noUpscale: false,
  });
  assert.equal(dims.outW, 800);
  assert.equal(dims.outH, 800);
  assert.equal(dims.drawX, Math.round((800 - dims.drawW) / 2));
});

test('Example 2: trimmed tall pouch pads cleanly into 1000x1000 white e-commerce square with 6% margin', () => {
  const w = 300;
  const h = 420;
  const rgba = createRgbaCanvas(w, h);
  fillRect(rgba, w, h, 4, 4, 292, 412, [45, 130, 60, 255]);

  const bounds = detectContentBounds(rgba, w, h);
  assert.equal(bounds.sw, 292);
  assert.equal(bounds.sh, 412);

  const dims = computeTargetDimensions(bounds.sw, bounds.sh, {
    enabled: true,
    mode: 'pad',
    width: 1000,
    height: 1000,
    padMargin: 6,
    noUpscale: false,
  });

  assert.equal(dims.outW, 1000);
  assert.equal(dims.outH, 1000);
  assert.equal(dims.drawH, 880); // 1000 * (1 - 0.12)
  assert.equal(dims.drawY, 60);  // exact 6% top/bottom margin
  assert.ok(dims.drawX > 150 && dims.drawX < 250, 'product centered horizontally');
});

test('Example 3: detectContentBounds with stripSideBanner strips left promotional sidebar and keeps product', () => {
  const w = 400;
  const h = 400;
  const rgba = createRgbaCanvas(w, h);

  // Left full-height promotional sidebar ("ADULTO SALMAO 85g" style)
  fillRect(rgba, w, h, 0, 10, 110, 380, [180, 180, 180, 255]);
  fillRect(rgba, w, h, 15, 40, 80, 250, [20, 20, 20, 255]);
  fillRect(rgba, w, h, 15, 300, 80, 60, [160, 120, 40, 255]);

  // White valley x=110..150, then actual product pouch x=150..360
  fillRect(rgba, w, h, 150, 60, 210, 280, [190, 70, 90, 255]);

  const bounds = detectContentBounds(rgba, w, h, { stripSideBanner: true });
  assert.equal(bounds.bannerStripped, true);
  assert.equal(bounds.sx, 150);
  assert.equal(bounds.sy, 60);
  assert.equal(bounds.sw, 210);
  assert.equal(bounds.sh, 280);
});

test('Example 4: isPlaceholderImage rejects Pet Camp "PRODUTO SEM IMAGEM" placeholder and accepts real products', () => {
  const w = 200;
  const h = 200;

  // Simulate Pet Camp placeholder: gray pouch + orange label + purple triangle
  const petCamp = createRgbaCanvas(w, h);
  fillRect(petCamp, w, h, 40, 20, 120, 160, [205, 205, 205, 255]); // light gray pouch
  fillRect(petCamp, w, h, 55, 65, 65, 85, [235, 105, 10, 255]);    // orange label
  fillRect(petCamp, w, h, 70, 75, 28, 30, [60, 25, 145, 255]);     // purple logo triangle

  const resPlaceholder = isPlaceholderImage(petCamp, w, h, 'https://cdn-cosmos.bluesoft.com.br/products/7891000332382');
  assert.equal(resPlaceholder.isPlaceholder, true);
  assert.match(resPlaceholder.reason, /Pet Camp/i);

  // Real colorful product bag (e.g. green Dog Chow / yellow Friskies)
  const realProduct = createRgbaCanvas(w, h);
  fillRect(realProduct, w, h, 45, 20, 110, 160, [45, 140, 65, 255]);
  fillRect(realProduct, w, h, 60, 50, 80, 60, [220, 180, 50, 255]);

  const resReal = isPlaceholderImage(realProduct, w, h, 'https://cobasi.vteximg.com.br/arquivos/ids/1/dogchow.jpg');
  assert.equal(resReal.isPlaceholder, false);

  // URL-based placeholder rejection
  assert.equal(isPlaceholderUrl('https://loja.com/produto-sem-imagem.jpg'), true);
  assert.equal(isPlaceholderUrl('https://cobasi.vteximg.com.br/arquivos/ids/1118618/7891000481028-1.webp'), false);
});

test('Example 5: selectBestFrontImage chooses "-1.webp" (front) over "-2.webp" (back) even when -2 is first', () => {
  const cobasiImages = [
    {
      imageLabel: '',
      imageText: 'Racao-Purina-One-1',
      imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/1118617/7891000481028-2.webp?v=1',
    },
    {
      imageLabel: '',
      imageText: 'Racao-Purina-One-2',
      imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/1118618/7891000481028-1.webp?v=1',
    },
    {
      imageLabel: '',
      imageText: 'Racao-Purina-One-3',
      imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/1118619/7891000481028-3.webp?v=1',
    },
  ];

  const ordered = selectBestFrontImage(cobasiImages, '7891000481028');
  assert.equal(ordered.length, 3);
  assert.match(ordered[0], /7891000481028-1\.webp/, 'front image (-1) must be selected first');
  assert.match(ordered[1], /7891000481028-2\.webp/);

  // Also prefers explicit "frente" over "verso" / "tabela"
  const namedImages = [
    { imageUrl: 'https://cdn.example.com/prod-tabela-nutricional.jpg' },
    { imageUrl: 'https://cdn.example.com/prod-verso.jpg' },
    { imageUrl: 'https://cdn.example.com/prod-embalagem-frente-01.webp' },
  ];
  const orderedNamed = selectBestFrontImage(namedImages);
  assert.match(orderedNamed[0], /embalagem-frente-01\.webp/);
});

test('parseSearchQueries parses Excel tabs, EAN-only, EAN+SIG+Product, and skips headers', () => {
  const input = [
    'GTIN\tCOD SIG\tPRODUTO',
    '7891000481028\t130568-9\tONE CORE MICROBIOMA CAO ADULTO',
    '130658-8\t7891000332382\tONE GATO SUPERFOODS SALMAO',
    '7891000070789',
    'Ração Cat Chow Filhotes 10kg',
  ].join('\n');

  const queries = parseSearchQueries(input);
  assert.equal(queries.length, 4);

  assert.deepEqual(queries[0], {
    raw: '7891000481028\t130568-9\tONE CORE MICROBIOMA CAO ADULTO',
    ean: '7891000481028',
    targetName: '130568-9',
    productName: 'ONE CORE MICROBIOMA CAO ADULTO',
  });
  assert.deepEqual(queries[1], {
    raw: '130658-8\t7891000332382\tONE GATO SUPERFOODS SALMAO',
    ean: '7891000332382',
    targetName: '130658-8',
    productName: 'ONE GATO SUPERFOODS SALMAO',
  });
  assert.equal(queries[2].ean, '7891000070789');
  assert.equal(queries[3].ean, '');
  assert.equal(queries[3].productName, 'Ração Cat Chow Filhotes 10kg');
});

test('searchProductImage picks front image from Cobasi and falls back cleanly when primary misses', async () => {
  const fakeJpg = new Uint8Array(2500).fill(0xab);
  const mockFetch = async (url) => {
    if (url.includes('cobasi.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:7891000481028')) {
      return {
        ok: true,
        json: async () => [
          {
            productName: 'Purina One',
            items: [
              {
                ean: '7891000481028',
                nameComplete: 'Ração Purina One Microbioma 2,5kg',
                images: [
                  { imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/1/7891000481028-2.webp' },
                  { imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/2/7891000481028-1.webp' },
                ],
              },
            ],
          },
        ],
      };
    }
    if (url.includes('7891000481028-1.webp')) {
      return {
        ok: true,
        blob: async () => new Blob([fakeJpg], { type: 'image/webp' }),
      };
    }
    return { ok: false, status: 404 };
  };

  const result = await searchProductImage(
    { ean: '7891000481028', targetName: '130568-9', productName: 'ONE CORE' },
    { fetchImpl: mockFetch, skipPixelCheck: true }
  );

  assert.equal(result.found, true);
  assert.equal(result.source, 'Cobasi (EAN)');
  assert.match(result.originalUrl, /7891000481028-1\.webp/);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.fileName, '130568-9.webp');
});

test('busca por nome expande abreviação ERP antes de consultar o catálogo', async () => {
  const requested = [];
  const fetchImpl = async url => {
    if (url.includes('/search/')) {
      requested.push(decodeURIComponent(url.split('/search/')[1]));
      return Response.json([{ productName: 'Guabi Natural', brand: 'Guabi', items: [{
        ean: '', nameComplete: 'Guabi Natural Cães Adultos Médios Frango e Arroz Integral 15 kg',
        images: [{ imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/123/frente.jpg' }],
      }] }]);
    }
    if (url.endsWith('/frente.jpg')) return new Response(new Blob([new Uint8Array(2500)], { type: 'image/jpeg' }));
    return new Response(null, { status: 404 });
  };
  const result = await searchProductImage({ productName: 'GN CAO AD ME FRA&AR INTE SC15KG' }, { fetchImpl, skipPixelCheck: true });
  assert.equal(result.found, true);
  assert.equal(requested[0], 'Guabi Natural Cães Adultos Médios Frango e Arroz Integral 15 kg');
});

test('candidata por nome não interrompe a segunda consulta que confirma GTIN e variante', async () => {
  const ean = '7896048914958';
  const expectedSku = 'Guabi Natural Cães Adultos Médios Frango e Arroz Integral 15 kg';
  const requested = [];
  const fetchImpl = async url => {
    if (url.includes('/search/')) {
      const term = decodeURIComponent(url.split('/search/')[1]);
      requested.push(term);
      const exact = term === 'Guabi Natural 15 kg';
      return Response.json([{ productName: 'Guabi Natural', brand: 'Guabi', items: [{
        ean: exact ? ean : '', nameComplete: expectedSku,
        images: [{ imageUrl: `https://cobasi.vteximg.com.br/arquivos/ids/${exact ? '222' : '111'}/frente.jpg` }],
      }] }]);
    }
    if (url.endsWith('/frente.jpg')) return new Response(new Blob([new Uint8Array(2500)], { type: 'image/jpeg' }));
    return new Response(null, { status: 404 });
  };
  const result = await searchProductImage({ ean, productName: expectedSku, expectedSku }, { fetchImpl, skipPixelCheck: true, verifySku: true, enableSecondaryVtex: false });
  assert.equal(requested.length, 2);
  assert.equal(result.confirmed, true);
  assert.match(result.originalUrl, /\/222\/frente\.jpg/);
});

test('foto vinculada ao GTIN prevalece sobre busca por nome', async () => {
  const ean = '7896048914958';
  let nameQueries = 0;
  const fetchImpl = async url => {
    if (url.includes('/search/')) nameQueries++;
    if (url.includes('alternateIds_Ean:')) return Response.json([{ productName: 'Guabi Natural', items: [{
      ean, nameComplete: 'Guabi Natural Cães Adultos Médios Frango e Arroz Integral 15 kg',
      images: [{ imageUrl: 'https://cobasi.vteximg.com.br/arquivos/ids/333/frente.jpg' }],
    }] }]);
    if (url.endsWith('/frente.jpg')) return new Response(new Blob([new Uint8Array(2500)], { type: 'image/jpeg' }));
    return new Response(null, { status: 404 });
  };
  const result = await searchProductImage({ ean, productName: 'Guabi Natural 15 kg' }, { fetchImpl, skipPixelCheck: true });
  assert.equal(result.source, 'Cobasi (EAN)');
  assert.equal(nameQueries, 0);
});

test('enhanceEcommerceImage cleans near-white border to pure #ffffff, sharpens edges and preserves interior white', () => {
  const w = 40;
  const h = 40;
  // Slightly dingy near-white studio background (RGB 240,240,240)
  const rgba = createRgbaCanvas(w, h, [240, 240, 240, 255]);
  // Dark product box in center with a sharp edge and an interior off-white logo pixel
  fillRect(rgba, w, h, 10, 10, 20, 20, [40, 110, 60, 255]);
  fillRect(rgba, w, h, 17, 17, 6, 6, [242, 242, 242, 255]); // interior white logo (not connected to border)

  enhanceEcommerceImage(rgba, w, h, { cleanWhiteBg: true, contrast: 1.06, sharpenAmount: 0.45 });

  // Outer dingy border must be pure #ffffff
  assert.equal(rgba[0], 255);
  assert.equal(rgba[1], 255);
  assert.equal(rgba[2], 255);

  // Interior logo should NOT have been flooded to 255 by border flood-fill
  const logoIdx = (19 * w + 19) * 4;
  assert.ok(rgba[logoIdx] < 255, 'interior off-white logo preserved from border flood-fill');

  // isLowResolution flags < 600px and accepts >= 600px
  assert.equal(isLowResolution(320, 414), true);
  assert.equal(isLowResolution(599, 400), true);
  assert.equal(isLowResolution(800, 800), false);
  assert.equal(isLowResolution(1500, 1500), false);
});

test('fundo preto uniforme é removido pelas bordas e preserva detalhes pretos no rótulo', async () => {
  const { removeUniformDarkBackground, hasStudioEdges } = await import('../src/core/image-processor.js');
  const data = createRgbaCanvas(40, 50, [0, 0, 0, 255]);
  fillRect(data, 40, 50, 10, 5, 20, 40, [242, 242, 242, 255]);
  fillRect(data, 40, 50, 16, 15, 6, 8, [0, 0, 0, 255]);
  assert.equal(hasStudioEdges(data, 40, 50), true);
  assert.equal(removeUniformDarkBackground(data, 40, 50), true);
  assert.equal(data[3], 0);
  assert.equal(data[(16 * 40 + 17) * 4 + 3], 255);
});

test('fundo com cenário nas bordas fica fora dos candidatos automáticos', async () => {
  const { removeUniformDarkBackground, hasStudioEdges } = await import('../src/core/image-processor.js');
  const data = createRgbaCanvas(40, 50, [112, 88, 61, 255]);
  fillRect(data, 40, 50, 10, 5, 20, 40, [242, 242, 242, 255]);
  assert.equal(hasStudioEdges(data, 40, 50), false);
  assert.equal(removeUniformDarkBackground(data, 40, 50), false);
  assert.equal(data[3], 255);
});
