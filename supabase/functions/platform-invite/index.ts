const masterId = 'a3869936-f452-4bde-9d7d-d0f1a2c07ede';
const masterEmail = 'rafaelten60@gmail.com';
const editorOrigin = 'https://raffaelpena.github.io';
const invitePage = editorOrigin + '/editor-imagens-lote/src/cloud/convite.html';
const headers = {
  'Access-Control-Allow-Origin': editorOrigin,
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function respond(status, body) {
  return Response.json(body, {status, headers});
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (request.method !== 'POST') return respond(405, {error: 'Método inválido.'});
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return respond(401, {error: 'Entre na plataforma.'});

  const origin = Deno.env.get('SUPABASE_URL');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  try {
    const authenticated = await fetch(origin + '/auth/v1/user', {
      headers: {apikey: publicKey, Authorization: authorization},
      signal: AbortSignal.timeout(10000),
    });
    if (!authenticated.ok) return respond(401, {error: 'Sessão inválida.'});
    const user = await authenticated.json();
    if (user.id !== masterId || user.email?.toLowerCase() !== masterEmail || !user.email_confirmed_at) {
      return respond(403, {error: 'Apenas a conta master pode convidar para a plataforma.'});
    }
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return respond(400, {error: 'Preencha um e-mail válido.'});
    }

    const invitation = await fetch(origin + '/auth/v1/admin/generate_link', {
      method: 'POST',
      headers: {apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json'},
      body: JSON.stringify({type: 'invite', email, redirect_to: invitePage}),
      signal: AbortSignal.timeout(10000),
    });
    if (!invitation.ok) {
      const failure = await invitation.json().catch(() => ({}));
      if (failure.error_code === 'email_exists' || failure.error_code === 'user_already_exists') {
        return respond(409, {error: 'Este e-mail já tem cadastro. Use o convite da equipe.'});
      }
      return respond(502, {error: 'O PAPADOG não conseguiu gerar o link.'});
    }
    const {action_link: actionLink} = await invitation.json();
    const verification = new URL(actionLink);
    if (verification.origin !== origin || verification.pathname !== '/auth/v1/verify' ||
        verification.searchParams.get('redirect_to') !== invitePage) {
      return respond(502, {error: 'O PAPADOG retornou um link inválido.'});
    }
    return respond(200, {link: actionLink});
  } catch {
    return respond(502, {error: 'Falha de conexão com o PAPADOG.'});
  }
});
