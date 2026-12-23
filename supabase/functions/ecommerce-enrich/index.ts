import { CATALOG_STORES } from '../../../src/core/sku.js';
import { lookupProductData, skuImageEvidence } from '../../../src/core/image-fetcher.js';
import { PET_CATEGORIES } from '../../../src/ficha/categories.js';
import { validateAiFields } from '../../../src/ficha/model.js';
import { retailSearchTerm, retailProductLinks, parseTonicaoProduct, parsePetzProduct, parsePetloveResults } from '../../../src/core/retail-sources.js';
// Supabase Edge Function: ecommerce-enrich
// Ações:
//  3. "lookup-sku": consulta VTEX por GTIN em lojas predefinidas.
//  1. "enrich": enriquece lotes de até 10 SKUs via Gemini Structured Outputs com grounding real (Cobasi/OpenPetFoodFacts)
//  2. "proxy-image": proxy de imagem com validação estrita anti-SSRF (HTTPS, bloqueio de IPs privados, allowlist, image/*, <= 10 MB)

const ALLOWED_ORIGINS = [
  'https://raffaelpena.github.io',
  'http://localhost',
  'http://127.0.0.1',
];



const ALLOWED_EXACT_HOSTS = [
  'cobasi.vteximg.com.br',
  'images.petz.com.br',
  'purina.com.br',
  'www.purina.com.br',
  'www.petlove.com.br',
  'petlove.com.br',
  'cdn-cosmos.bluesoft.com.br',
  'jauserve.com.br',
  'www.jauserve.com.br',
  'http2.mlstatic.com',
];

const ALLOWED_SUFFIX_HOSTS = ['.vtexassets.com', '.vteximg.com.br'];

const PRIVATE_OR_LOCAL_RE =
  /^(?:localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:.*|\[?f[cd][0-9a-f]{2}:.*|.*\.local|.*\.internal)$/i;
const RAW_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

function resolveCorsOrigin(req: Request): string {
  const origin = req.headers.get('Origin') || '';
  if (ALLOWED_ORIGINS.some((allowed) => origin === allowed || origin.startsWith(allowed + ':'))) {
    return origin;
  }
  return 'https://raffaelpena.github.io';
}

function corsHeaders(req: Request, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': resolveCorsOrigin(req),
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
    ...extra,
  };
}

function jsonResp(req: Request, status: number, body: unknown): Response {
  return Response.json(body, { status, headers: corsHeaders(req) });
}

function validateProxyImageUrl(rawUrl: string): { ok: boolean; url?: string; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, reason: 'URL inválida.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Apenas URLs https:// são permitidas.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs com credenciais embutidas não são permitidas.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || PRIVATE_OR_LOCAL_RE.test(host) || RAW_IPV4_RE.test(host) || host.includes(':')) {
    return { ok: false, reason: 'Host privado, loopback ou IP direto bloqueado (anti-SSRF).' };
  }
  const isExact = ALLOWED_EXACT_HOSTS.includes(host);
  const isSuffix = ALLOWED_SUFFIX_HOSTS.some((s) => host.endsWith(s) && host.length > s.length + 1);
  if (!isExact && !isSuffix) {
    return { ok: false, reason: `Domínio não autorizado na allowlist: ${host}` };
  }
  return { ok: true, url: parsed.href };
}

function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

const SYSTEM_PROMPT = `Você é um especialista sênior em cadastro de produtos pet para e-commerce e cupom fiscal/PDV brasileiro.
Gere dados estruturados em JSON seguindo RIGOROSAMENTE estas regras:

Copie o codSig de cada linha exatamente como recebido. Ele identifica a linha da resposta e nunca deve aparecer nos textos do produto.
REGRAS OBRIGATÓRIAS:
1. PROIBIDO inventar dados técnicos (como % de proteína, ingredientes, sabores ou fases de vida) que não estejam no grounding fornecido ou na descrição ERP.
2. Se o grounding divergir da descrição ERP (ex.: Filhotes vs Adultos, 700g vs 1kg, Cão vs Gato), preencha "alerta_conflito" explicando objetivamente a divergência. Caso contrário, retorne "".
3. REGRA DE EMBALAGEM UNITÁRIA (CRÍTICA): O produto NUNCA deve ser cadastrado como fardo, caixa fechada ou display. Quando a descrição ERP vier com multiplicador (ex.: 5X3KG, 5X2,5KG, 10X1KG, 15X85G, 6X2KG), extraia e use SOMENTE o PESO UNITÁRIO (ex.: 3 kg / 3KG, 2,5 kg / 2,5KG, 1 kg / 1KG, 85 g / 85G) em TODOS os campos. Embalagens promocionais unitárias (ex.: 15KG+3KG) NÃO são fardo e devem ser mantidas normalmente (ex.: 15+3KG).
4. "nome_ecommerce": nome completo, claro e comercial em PT-BR com SOMENTE o peso unitário no final. NUNCA incluir "(Fardo ...)", "(Caixa ...)", "5x3 kg" ou qualquer menção a fardo/caixa/display.
5. "nome_fabricante": título oficial do produto no fabricante/marca com SOMENTE o peso unitário (ex.: "PURINA® ONE® ... 2,5 kg").
6. "nome_erp" (DESCRIÇÃO DE CUPOM UNIVERSAL — vale para rações, petiscos, areias, higiene, aves, roedores, peixes e acessórios):
   - CAIXA ALTA, SEM ACENTOS, respeitando estritamente o limite "erpMaxChars" de cada item (NUNCA ultrapassar nem cortar palavra pela metade).
   - Ordem obrigatória de prioridade:
     (1) Marca + Sublinha diferenciadora (ex.: ONE PLUS vs ONE CORE, PREMIER NATTU vs PREMIER FORM, GOLDEN SPEC vs GOLDEN FORM, SPECIAL DOG ULTRA, PIPICAT BIO, FUNNY BUNNY).
         - Remover palavras genéricas (RACAO, ALIMENTO, SECA, UMIDA, COMPLETO, PARA, COM, DE, SABOR).
         - Remover fabricante/marca-mãe APENAS quando redundante porque a submarca já identifica o produto (NESTLE; PURINA antes de ONE/CAT CHOW/DOG CHOW/FRISKIES/PRO PLAN/KANINA; KELCO antes de PIPICAT/KELCAT; ADIMAX antes de MAGNUS/FORMULA NATURAL; ALISUL/SUPRA antes de FUNNY BUNNY). Quando a marca for o nome principal (PREMIER, GOLDEN, SANOL, TIDY CATS), MANTÊ-LA.
     (2) Medida unitária no final (OBRIGATÓRIO, NUNCA truncar): 3KG, 2,5KG, 10,1KG, 85G, 500G, 500ML, 1L, 30UN, 15+3KG — sempre unitário, NUNCA 5X3KG, 15X85G, FD ou CX.
     (3) Diferenciador principal do SKU: espécie/público (GT, CAO, FILH, AD, CST, RP/PQ, RMG), tipo/função (URI, MILHO, SHAMP, TAPETE, SEMENTE, PAINCO, CHINCH).
     (4) Sabor / fragrância / cor abreviada quando couber (FRG, SLM, CRN, PX, CRD, ABOB, LT, PRT, VERM, VERD, NEUTRO).
7. "categoria": deve ser EXATAMENTE um dos valores do enum fornecido.
8. "descricao_linear": escreva 2 a 4 frases em um parágrafo, usando cerca de 45 a 85 palavras quando houver informações suficientes. Comece pelo tipo de produto, marca, variante e apresentação unitária. Depois explique os diferenciais confirmados com linguagem natural. Com poucos dados, escreva um texto menor em vez de preencher com benefícios genéricos. Para medicamentos, só cite espécies, indicações e composição quando confirmadas pela fonte pertinente. Nunca sugira dose nem afirme eficácia. UM ÚNICO parágrafo corrido (sem quebras de linha, sem bullets, sem escrever "Categoria: ..."), em português natural do Brasil (ex.: "ração úmida", nunca "húmida"), descrevendo a embalagem SEMPRE NO UNITÁRIO (ex.: "em pacote de 2,5 kg", "em embalagem de 3 kg", "em sachê de 85 g"). NUNCA escrever "em fardo", "em caixa", "embalagem coletiva" ou "peso total".

LT antes de um volume significa lata e PET antes de um volume indica garrafa PET. Descarte CX 6UN e similares. Preserve ml, nunca converta volume em massa. Conserve linha e variante no nome e no cupom. Nunca deduza espécie ou concentração. Com poucos dados, use duas frases factuais.

EXEMPLOS DE DESCRIÇÃO DE CUPOM (nome_erp) MULTI-CATEGORIA (20 vs 30 chars):
- ONE PLUS GATO TRAT URI CASTRADO FRG/SLM 5X3KG -> 20 chars: "ONE PLUS URI FRG 3KG" | 30 chars: "ONE PLUS GT URI FRG/SLM 3KG"
- ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG -> 20 chars: "ONE CORE FRG 2,5KG" | 30 chars: "ONE CORE CAO PQ FRG 2,5KG"
- PREMIER NATTU WILD CAO AD PQ ABOBORA 10,1KG -> 20 chars: "PREM NATTU PQ 10,1KG" | 30 chars: "PREMIER NATTU PQ ABOB 10,1KG"
- SPECIAL DOG ULTRALIFE AD RP CARNE 3X3KG -> 20 chars: "SPEC DOG ULT RP 3KG" | 30 chars: "SPEC DOG ULTRA AD RP CRN 3KG"
- PIPICAT BIO MILHO GRANULADO SANITARIO 4KG -> 20 chars: "PIPICAT BIO MIL 4KG" | 30 chars: "PIPICAT BIO MILHO 4KG"
- PASSARO FORTE PAINCO PRETO SC 5KG -> 20 chars: "P FORTE PAINCO P 5KG" | 30 chars: "PASSARO FORTE PAINCO PRT 5KG"
- FUNNY BUNNY CHINCHILA 700GR -> 20 chars: "FUNNY BUNNY CH 700G" | 30 chars: "FUNNY BUNNY CHINCHILA 700G"
- SANOL SHAMPOO ANTIPULGAS CAES 500ML -> 20 chars: "SANOL SH ANTIP 500ML" | 30 chars: "SANOL SHAMP ANTIPULGAS 500ML"

EXEMPLO COMPLETO DE SAÍDA:
Entrada: 7891000481028 | ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG (erpMaxChars=20)
- nome_ecommerce: "Ração Seca Purina ONE Microbioma Equilibrado para Cães Adultos Minis e Pequenos Sabor Frango 2,5 kg"
- nome_fabricante: "PURINA® ONE® Microbioma Equilibrado Cães Adultos Minis e Pequenos sabor Frango 2,5 kg"
- nome_erp: "ONE CORE FRG 2,5KG"
- categoria: "Cães > Rações > Ração Seca"
- descricao_linear: "Alimento seco Purina ONE Microbioma Equilibrado sabor frango, em embalagem de 2,5 kg. A versão é destinada a cães adultos de portes mini e pequeno."
- alerta_conflito: ""`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          codSig: { type: 'STRING' },
          nome_ecommerce: { type: 'STRING' },
          nome_fabricante: { type: 'STRING' },
          nome_erp: { type: 'STRING' },
          categoria: { type: 'STRING', enum: PET_CATEGORIES },
          descricao_linear: { type: 'STRING' },
          alerta_conflito: { type: 'STRING' },
        },
        required: [
          'codSig',
          'nome_ecommerce',
          'nome_fabricante',
          'nome_erp',
          'categoria',
          'descricao_linear',
          'alerta_conflito',
        ],
      },
    },
  },
  required: ['items'],
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'POST') {
    return jsonResp(request, 405, { error: 'Método inválido.' });
  }

  // Autenticação JWT obrigatória (mesmo padrão de platform-invite)
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return jsonResp(request, 401, { error: 'Entre na sua conta em Conta e equipe para usar este recurso.' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  try {
    const authCheck = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey || '', Authorization: authorization },
      signal: AbortSignal.timeout(8000),
    });
    if (!authCheck.ok) {
      return jsonResp(request, 401, { error: 'Sessão inválida ou expirada. Entre novamente.' });
    }
  } catch {
    return jsonResp(request, 502, { error: 'Não foi possível validar sua sessão.' });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return jsonResp(request, 400, { error: 'Payload JSON inválido.' });
  }

  const action = body.action;

  if (action === 'lookup-retail-photo') {
    const gtin = typeof body.gtin === 'string' && /^\d{8,14}$/.test(body.gtin) ? body.gtin : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    if (!title || title.length < 4) return jsonResp(request, 400, { error: 'Informe a descrição do produto.' });
    const readPage = async (url: string, latin1 = false) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: 'error' });
      if (!response.ok || !/text\/html/i.test(response.headers.get('content-type') || '')) return '';
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > 2_000_000) return '';
      return new TextDecoder(latin1 ? 'windows-1252' : 'utf-8').decode(bytes);
    };
    const sources = [
      { kind: 'petlove', search: `https://www.petlove.com.br/busca?q=${encodeURIComponent(gtin || retailSearchTerm(title, 'petlove'))}` },
      { kind: 'tonicao', search: `https://www.tonicaopetshop.com.br/pesquisa.ecm?search_query=${encodeURIComponent(retailSearchTerm(title, 'tonicao'))}` },
      { kind: 'petz', search: `https://www.petz.com.br/busca?q=${encodeURIComponent(retailSearchTerm(title, 'petz'))}` },
    ];
    const findSource = async (source: { kind: string; search: string }) => {
      try {
        const listing = await readPage(source.search, source.kind === 'tonicao');
        if (source.kind === 'petlove') {
          const first = parsePetloveResults(listing, title, gtin);
          if (first.length || !gtin) return first;
          const byName = await readPage(`https://www.petlove.com.br/busca?q=${encodeURIComponent(retailSearchTerm(title, 'petlove'))}`);
          return parsePetloveResults(byName, title, gtin);
        }
        const links = retailProductLinks(listing, source.kind, title).slice(0, 3);
        const pages = await Promise.all(links.map(link => readPage(link, source.kind === 'tonicao').catch(() => '')));
        return pages.flatMap(page => source.kind === 'tonicao' ? parseTonicaoProduct(page, gtin) : parsePetzProduct(page, title, gtin));
      } catch { return []; }
    };
    const petlove = await findSource(sources[0]);
    if (petlove.some(row => row.exact)) return jsonResp(request, 200, { candidates: petlove });
    const other = await Promise.all(sources.slice(1).map(findSource));
    return jsonResp(request, 200, { candidates: [...petlove, ...other.flat()].slice(0, 10) });
  }

  if (action === 'analyze-photo' || action === 'improve-photo') {
    const imageBase64 = body.imageBase64;
    const mimeType = body.mimeType;
    if (typeof imageBase64 !== 'string' || imageBase64.length < 100 || imageBase64.length > 5_400_000 ||
        !/^[A-Za-z0-9+/=]+$/.test(imageBase64) || !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
      return jsonResp(request, 400, { error: 'Envie uma imagem válida de até 4 MB.' });
    }
    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) return jsonResp(request, 503, { error: 'GEMINI_API_KEY não configurada no Supabase.' });
    const improve = action === 'improve-photo';
    const model = improve ? (Deno.env.get('GEMINI_IMAGE_MODEL') || 'gemini-2.5-flash-image')
      : (Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash');
    const prompt = improve
      ? 'Melhore somente a qualidade técnica desta foto de produto: nitidez moderada, redução de ruído e fundo branco limpo. Preserve rigorosamente produto, formato da embalagem, cores, logotipo, texto, números, sabor, peso e variante. Não adicione nem remova objetos, texto ou selos. Se algum detalhe estiver ilegível, não o invente. Gere uma única imagem.'
      : 'Avalie esta foto de produto para catálogo. Responda APENAS JSON com as chaves quality ("boa", "conferir" ou "ruim"), issues (array de até 3 frases curtas em português brasileiro), readableLabel (boolean), recommendation (frase curta). Verifique nitidez, legibilidade do rótulo, cortes da embalagem, fundo e se a foto parece mostrar a unidade. Não afirme GTIN, sabor, peso ou variante se não forem legíveis. Não invente detalhes.';
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: imageBase64 } }] }],
          generationConfig: improve ? { responseModalities: ['TEXT', 'IMAGE'] } : { responseMimeType: 'application/json', temperature: 0.1 } }),
        signal: AbortSignal.timeout(improve ? 80000 : 40000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return jsonResp(request, response.status === 429 ? 429 : 502, {
        error: response.status === 429 ? 'Limite do Gemini atingido. Tente mais tarde.' : 'Gemini indisponível para esta ação.',
      });
      const parts = data.candidates?.[0]?.content?.parts || [];
      if (improve) {
        const image = parts.map((part: any) => part.inlineData || part.inline_data).find((part: any) => part?.data && /^image\/(png|jpeg|webp)$/.test(part.mimeType || part.mime_type || ''));
        if (!image || image.data.length > 12_000_000) return jsonResp(request, 502, { error: 'O Gemini não retornou uma imagem utilizável.' });
        return jsonResp(request, 200, { imageBase64: image.data, mimeType: image.mimeType || image.mime_type, model });
      }
      const text = parts.map((part: any) => part.text || '').join('');
      const parsed = JSON.parse(text);
      const quality = ['boa', 'conferir', 'ruim'].includes(parsed.quality) ? parsed.quality : 'conferir';
      const issues = Array.isArray(parsed.issues) ? parsed.issues.slice(0, 3).map((x: unknown) => String(x).slice(0, 160)) : [];
      return jsonResp(request, 200, { quality, issues, readableLabel: parsed.readableLabel === true,
        recommendation: String(parsed.recommendation || '').slice(0, 200), model });
    } catch {
      return jsonResp(request, 502, { error: 'Falha ao analisar a foto com Gemini.' });
    }
  }

  if (action === 'search-web') {
    const gtin = typeof body.gtin === 'string' && /^\d{8,14}$/.test(body.gtin) ? body.gtin : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 180) : '';
    if (!gtin && title.length < 3) return jsonResp(request, 400, { error: 'Informe o GTIN ou a descrição do produto.' });

    const key = Deno.env.get('BRAVE_SEARCH_API_KEY');
    if (!key) return jsonResp(request, 503, { error: 'A pesquisa web ainda não foi configurada no Supabase.' });

    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({
      q: [gtin && '"' + gtin + '"', title].filter(Boolean).join(' '),
      count: '8', country: 'BR', search_lang: 'pt-br', safesearch: 'strict',
    }).toString();
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 429) return jsonResp(request, 429, { error: 'Limite da pesquisa web atingido. Tente mais tarde.' });
      if (!response.ok) throw new Error('Consulta indisponível');
      const data = await response.json();
      const results = [];
      const seen = new Set<string>();
      for (const row of Array.isArray(data.web?.results) ? data.web.results : []) {
        if (typeof row.url !== 'string' || typeof row.title !== 'string') continue;
        let link;
        try { link = new URL(row.url); } catch { continue; }
        if (link.protocol !== 'https:' || link.username || link.password || seen.has(link.href)) continue;
        seen.add(link.href);
        results.push({ url: link.href, title: stripHtml(row.title).slice(0, 180) });
        if (results.length === 8) break;
      }
      return jsonResp(request, 200, { results });
    } catch {
      return jsonResp(request, 502, { error: 'O serviço de pesquisa web está indisponível.' });
    }
  }

  if (action === 'lookup-sku') {
    const { gtin, store } = body;
    if (typeof gtin !== 'string' || !/^\d{8,14}$/.test(gtin) ||
        !CATALOG_STORES.some(entry => entry.base === store)) {
      return jsonResp(request, 400, { error: 'GTIN ou loja inválida.' });
    }
    try {
      const response = await fetch(store + '/api/catalog_system/pub/products/search?fq=alternateIds_Ean:' + gtin, {
        signal: AbortSignal.timeout(5500), redirect: 'error',
      });
      if (!response.ok) throw new Error();
      const products = await response.json();
      for (const product of products) {
        const sku = product.items?.find((row: { ean?: string; images?: unknown[] }) => row.ean === gtin);
        if (sku) {
          return jsonResp(request, 200, [{
            productName: product.productName, brand: product.brand,
            description: stripHtml(product.description || product.metaTagDescription || '').slice(0, 1800),
            items: [{ ean: gtin, name: sku.name, nameComplete: sku.nameComplete, images: sku.images, ...skuImageEvidence(product, sku) }],
          }]);
        }
      }
      return jsonResp(request, 200, []);
    } catch {
      return jsonResp(request, 502, { error: 'Catálogo indisponível.' });
    }
  }

  // ============================================================
  // AÇÃO 2: PROXY DE IMAGEM (ANTI-SSRF)
  // ============================================================
  if (action === 'proxy-image') {
    const check = validateProxyImageUrl(body.url);
    if (!check.ok || !check.url) {
      return jsonResp(request, 400, { error: check.reason || 'URL bloqueada.' });
    }
    try {
      const imgRes = await fetch(check.url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!imgRes.ok) {
        return jsonResp(request, 502, { error: `Origem retornou HTTP ${imgRes.status}.` });
      }
      const ct = (imgRes.headers.get('content-type') || '').toLowerCase();
      if (!ct.startsWith('image/')) {
        return jsonResp(request, 400, { error: `Content-Type inválido (esperado image/*, recebido ${ct || 'vazio'}).` });
      }
      const contentLen = parseInt(imgRes.headers.get('content-length') || '0', 10);
      if (contentLen > MAX_IMAGE_BYTES) {
        return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
      }
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        return jsonResp(request, 413, { error: 'Imagem excede o limite de 10 MB.' });
      }
      return new Response(bytes, {
        status: 200,
        headers: corsHeaders(request, { 'Content-Type': ct }),
      });
    } catch {
      return jsonResp(request, 502, { error: 'Falha ao baixar imagem da origem autorizada.' });
    }
  }

  // ============================================================
  // AÇÃO 1: ENRICH (GEMINI STRUCTURED OUTPUTS EM LOTES <= 10)
  // ============================================================
  if (action === 'enrich') {
    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) {
      return jsonResp(request, 503, { error: 'GEMINI_API_KEY não configurada no Supabase.' });
    }
    const model = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash';
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 10) : [];
    if (rawItems.length === 0) {
      return jsonResp(request, 400, { error: 'Envie entre 1 e 10 itens em "items".' });
    }

    // Completa grounding server-side quando o cliente não enviou
    const prepared: { codSig: string; gtin: string; erpDesc: string; erpMaxChars: number; wmsRule: string; grounding: any }[] = [];
    for (const it of rawItems) {
      let grounding = it.grounding || null;
      if ((!grounding || !grounding.officialTitle) && it.gtin) {
        const fetched = await lookupProductData(String(it.gtin), { expectedSku: String(it.erpDesc || '') });
        if (fetched) grounding = fetched;
      }
      prepared.push({
        codSig: String(it.codSig || ''),
        gtin: String(it.gtin || ''),
        erpDesc: String(it.erpDesc || ''),
        erpMaxChars: Math.max(10, Math.min(80, Number(it.erpMaxChars) || 20)),
        wmsRule: String(it.wmsRule || ''),
        grounding,
      });
    }

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const payload = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Enriqueça os ${prepared.length} itens abaixo usando exclusivamente o grounding e a descrição ERP fornecidos:\n${JSON.stringify(prepared)}`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    };

    try {
      const gRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(45000),
      });
      if (!gRes.ok) {
        const errText = await gRes.text().catch(() => '');
        return jsonResp(request, 502, { error: `Erro na API Gemini (${gRes.status}): ${errText.slice(0, 200)}` });
      }
function sanitizeUnitOnlyResponseItem(item: Record<string, string>) {
  const stripPackTitle = (s: string) =>
    String(s || '')
      .replace(/\s*\((?:fardo|caixa|display|pct|pacote\s+com)[^)]*\)/gi, '')
      .replace(/\b\d{1,3}\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, val, unit) => {
        const u = unit.toLowerCase() === 'gr' ? 'g' : unit.toLowerCase();
        return `${val.replace('.', ',')} ${u}`;
      })
      .replace(/\s+/g, ' ')
      .trim();

  const cleanErp = (s: string) =>
    String(s || '')
      .replace(/\b\d{1,3}\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|ml|lt|l)\b/gi, (_, val, unit) => {
        const u = unit.toUpperCase() === 'GR' ? 'G' : unit.toUpperCase();
        return `${val.replace('.', ',')}${u}`;
      })
      .replace(/\b(?:FD|CX|FARDO|FARDOS|CAIXA|CAIXAS|DISPLAY|DSP)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

  const cleanDesc = (s: string) =>
    String(s || '')
      .replace(/em\s+(?:fardo|caixa|display|embalagem\s+coletiva)\s+com\s+\d+\s+(?:pacotes?|unidades?|sach[eê]s?|latas?)\s+de\s+(\d+(?:[.,]\d+)?\s*(?:kg|g|ml|l))(?:\s*\([^)]*total[^)]*\))?/gi, 'em embalagem de $1')
      .replace(/\s*\((?:peso\s+)?total\s+[^)]*\)/gi, '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  return {
    ...item,
    nome_ecommerce: stripPackTitle(item.nome_ecommerce),
    nome_fabricante: stripPackTitle(item.nome_fabricante),
    nome_erp: cleanErp(item.nome_erp),
    descricao_linear: cleanDesc(item.descricao_linear),
  };
}

      const gJson = await gRes.json();
      const rawText = gJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(rawText);
      const cleanedItems = Array.isArray(parsed?.items)
        ? parsed.items.flatMap((it: Record<string, string>) => {
            const input = prepared.find(row => row.codSig === it.codSig);
            if (!input) return [];
            return [validateAiFields(sanitizeUnitOnlyResponseItem(it), input.erpDesc, input.erpMaxChars, input.grounding)];
          })
        : [];
      return jsonResp(request, 200, {
        model,
        items: cleanedItems,
      });
    } catch (err) {
      return jsonResp(request, 502, { error: `Falha ao processar resposta do Gemini: ${(err as Error)?.message || ''}` });
    }
  }

  return jsonResp(request, 400, { error: 'Ação inválida. Use "enrich" ou "proxy-image".' });
});
