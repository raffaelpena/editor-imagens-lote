// Validação estrita anti-SSRF para proxy de imagens (compartilhada com testes unitários e Edge Function)

export const ALLOWED_EXACT_HOSTS = Object.freeze([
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
]);

export const ALLOWED_SUFFIX_HOSTS = Object.freeze([
  '.vtexassets.com',
  '.vteximg.com.br',
]);

const PRIVATE_OR_LOCAL_RE =
  /^(?:localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:.*|\[?f[cd][0-9a-f]{2}:.*|.*\.local|.*\.internal)$/i;

const RAW_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Valida se uma URL de imagem é segura para proxy server-side:
 * - Apenas HTTPS
 * - Sem credenciais embutidas (user:pass@)
 * - Bloqueia IPs privados/loopback/metadata/IPv4/IPv6 literais
 * - Exige domínio na allowlist oficial de varejo/fabricantes pet e CDNs VTEX
 *
 * Retorna { ok: boolean, url?: string, reason?: string }.
 */
export function validateProxyImageUrl(rawUrl) {
  let parsed;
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
