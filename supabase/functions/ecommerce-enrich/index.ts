// Supabase Edge Function: ecommerce-enrich
// Ações:
//  1. "enrich": enriquece lotes de até 10 SKUs via Gemini Structured Outputs com grounding real (Cobasi/OpenPetFoodFacts)
//  2. "proxy-image": proxy de imagem com validação estrita anti-SSRF (HTTPS, bloqueio de IPs privados, allowlist, image/*, <= 10 MB)

const ALLOWED_ORIGINS = [
  'https://raffaelpena.github.io',
  'http://localhost',
  'http://127.0.0.1',
];

const PET_CATEGORIES = [
  'Cães > Rações > Ração Seca',
  'Cães > Rações > Ração Úmida',
  'Cães > Petiscos e Ossinhos',
  'Cães > Higiene > Tapetes e Fraldas',
  'Cães > Higiene > Banho e Limpeza',
  'Cães > Acessórios e Brinquedos',
  'Cães > Farmácia e Cuidados',
  'Gatos > Rações > Ração Seca',
  'Gatos > Rações > Ração Úmida',
  'Gatos > Petiscos e Ossinhos',
  'Gatos > Higiene > Areias e Granulados Sanitários',
  'Gatos > Higiene > Banho e Limpeza',
  'Gatos > Acessórios e Brinquedos',
  'Gatos > Farmácia e Cuidados',
  'Aves > Sementes e Alimentos',
  'Aves > Acessórios e Brinquedos',
  'Aves > Farmácia e Cuidados',
  'Roedores > Rações > Ração Seca',
  'Roedores > Higiene > Areias e Granulados Sanitários',
  'Roedores > Acessórios e Brinquedos',
  'Roedores > Farmácia e Cuidados',
  'Peixes > Alimentos e Rações',
  'Peixes > Acessórios e Brinquedos',
  'Peixes > Farmácia e Cuidados',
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

async function fetchServerGrounding(gtin: string) {
  if (!/^\d{8,14}$/.test(gtin)) return null;
  // 1. Cobasi VTEX API por EAN
  try {
    const r = await fetch(
      `https://www.cobasi.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:${encodeURIComponent(gtin)}`,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(7000) }
    );
    if (r.ok) {
      const data = await r.json();
      if (Array.isArray(data) && data.length > 0) {
        const prod = data[0];
        const sku = (prod.items || []).find((i: { ean?: string }) => i.ean === gtin) || prod.items?.[0];
        const attributes: Record<string, string> = {};
        for (const key of Array.isArray(prod.allSpecifications) ? prod.allSpecifications : []) {
          if (Array.isArray(prod[key]) && prod[key].length) {
            attributes[key] = prod[key].map((v: string) => stripHtml(v)).join(', ').slice(0, 300);
          }
        }
        return {
          officialTitle: sku?.nameComplete || prod.productTitle || prod.productName || '',
          brand: prod.brand || '',
          description: stripHtml(prod.description || prod.metaTagDescription || '').slice(0, 1800),
          attributes,
        };
      }
    }
  } catch {
    // fallback
  }

  // 2. OpenPetFoodFacts
  try {
    const r = await fetch(`https://world.openpetfoodfacts.org/api/v0/product/${encodeURIComponent(gtin)}.json`, {
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const d = await r.json();
      if (d?.status === 1 && d.product) {
        return {
          officialTitle: d.product.product_name_pt || d.product.product_name || '',
          brand: d.product.brands || '',
          description: String(d.product.generic_name_pt || d.product.ingredients_text_pt || '').slice(0, 1200),
          attributes: d.product.quantity ? { Quantidade: d.product.quantity } : {},
        };
      }
    }
  } catch {
    // ignore
  }

  return null;
}

const SYSTEM_PROMPT = `Você é um especialista sênior em cadastro de produtos pet para e-commerce e ERP brasileiro.
Gere dados estruturados em JSON seguindo RIGOROSAMENTE estas regras:

REGRAS OBRIGATÓRIAS:
1. PROIBIDO inventar dados técnicos (como % de proteína, ingredientes, sabores ou fases de vida) que não estejam no grounding fornecido ou na descrição ERP.
2. Se o grounding divergir da descrição ERP (ex.: Filhotes vs Adultos, 700g vs 1kg, Cão vs Gato), preencha "alerta_conflito" explicando objetivamente a divergência. Caso contrário, retorne "".
3. "nome_ecommerce": nome completo, claro e comercial em PT-BR. Se o item ERP for fardo/caixa/display (ex.: 5X2,5KG, 10x1KG, 15X85G), acrescente ao final "(Fardo 5x2,5 kg)" ou "(Caixa 15x85 g)".
4. "nome_fabricante": título oficial do produto no fabricante/marca (ex.: "PURINA® ONE® ...").
5. "nome_erp": MAIÚSCULO, sem acentos, respeitando rigorosamente o limite "erpMaxChars" de cada item e PRESERVANDO SEMPRE o peso/fardo no final (ex.: 5X2,5KG, 10,1KG, 15X85G). Encurte apenas o miolo.
6. "categoria": deve ser EXATAMENTE um dos valores do enum fornecido.
7. "descricao_linear": UM ÚNICO parágrafo corrido (sem quebras de linha, sem bullets, sem escrever "Categoria: ..."), em português natural do Brasil (ex.: "ração úmida", nunca "húmida"), contendo tipo/categoria do alimento + marca/linha + sabor + apresentação/peso (e peso total se for fardo/caixa) + público/porte/fase de vida + diferenciais nutricionais e benefícios confirmados no grounding.

EXEMPLOS DE REFERÊNCIA (SIGA EXATAMENTE ESTE PADRÃO):

Exemplo 1:
Entrada: 7891000481028 | ONE CORE MICRBM EQL CAO AD MNPQ FRG 5X2,5KG (erpMaxChars=30)
Saída:
- nome_ecommerce: "Ração Seca Purina ONE Microbioma Equilibrado para Cães Adultos Minis e Pequenos Sabor Frango 2,5 kg (Fardo 5x2,5 kg)"
- nome_fabricante: "PURINA® ONE® Microbioma Equilibrado Cães Adultos Minis e Pequenos sabor Frango 2,5 kg"
- nome_erp: "PURINA ONE FRG MNPQ 5X2,5KG"
- categoria: "Cães > Rações > Ração Seca"
- descricao_linear: "Alimento seco super premium completo e balanceado Purina ONE Microbioma Equilibrado sabor Frango em fardo com 5 pacotes de 2,5 kg (total 12,5 kg), indicado para cães adultos de portes mini e pequeno; formulado com carne de frango como primeiro ingrediente, prebiótico natural, antioxidantes, vitaminas e minerais que equilibram o microbioma intestinal, promovem alta digestibilidade e apoiam a imunidade, energia, vitalidade e saúde da pele e pelagem."
- alerta_conflito: ""

Exemplo 2:
Entrada: 7891000247983 | CAT CHOW ADULTO PEIXE 10,1KG (erpMaxChars=30)
Saída:
- nome_ecommerce: "Ração Seca Purina Cat Chow Defense Plus para Gatos Adultos Sabor Peixe 10,1 kg"
- nome_fabricante: "PURINA® CAT CHOW® para Gato Adulto sabor peixe 10,1 kg"
- nome_erp: "CAT CHOW ADULTO PEIXE 10,1KG"
- categoria: "Gatos > Rações > Ração Seca"
- descricao_linear: "Alimento seco premium especial 100% completo e balanceado Purina Cat Chow Adultos sabor Peixe em embalagem de 10,1 kg, indicado para gatos adultos a partir de 1 ano; sem adição de corantes e sabores artificiais, conta com a fórmula Defense Plus com prebiótico natural, antioxidantes, vitaminas e minerais que auxiliam no equilíbrio intestinal, fortalecem a imunidade, protegem o trato urinário, ajudam a reduzir o acúmulo de tártaro e promovem pele e pelagem saudáveis."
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
    const prepared = [];
    for (const it of rawItems) {
      let grounding = it.grounding || null;
      if ((!grounding || !grounding.officialTitle) && it.gtin) {
        const fetched = await fetchServerGrounding(String(it.gtin));
        if (fetched) grounding = fetched;
      }
      prepared.push({
        codSig: String(it.codSig || ''),
        gtin: String(it.gtin || ''),
        erpDesc: String(it.erpDesc || ''),
        erpMaxChars: Math.max(15, Math.min(80, Number(it.erpMaxChars) || 30)),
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
      const gJson = await gRes.json();
      const rawText = gJson?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(rawText);
      return jsonResp(request, 200, {
        model,
        items: Array.isArray(parsed?.items) ? parsed.items : [],
      });
    } catch (err) {
      return jsonResp(request, 502, { error: `Falha ao processar resposta do Gemini: ${(err as Error)?.message || ''}` });
    }
  }

  return jsonResp(request, 400, { error: 'Ação inválida. Use "enrich" ou "proxy-image".' });
});
