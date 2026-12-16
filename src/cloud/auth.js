import {createMediaTransport} from './media.js';
import { createSyncTransport } from './sync-transport.js';
export function publicConfig(url, key) {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url)) return null;
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    try {
      const parts = key.split('.');
      const claims = JSON.parse(atob(parts[1].replaceAll('-', '+').replaceAll('_', '/')));
      if (parts.length !== 3 || claims.role !== 'anon') return null;
    } catch { return null; }
  }
  return { origin: new URL(url).origin, key };
}

// A sessão permanece somente nesta aba, fora de projetos e do cache offline.
export function createAuth(config, request = fetch) {
  let session = null;
  let generation = 0;
  const transports = new Set();
  function invalidate() {
    generation++;
    session = null;
    for (const transport of transports) transport.close();
    transports.clear();
  }

  async function send(path, body, token) {
    const headers = { apikey: config.key };
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await request(config.origin + path, {
      method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      if (response.status === 429) throw Error('Muitas tentativas. Aguarde antes de tentar novamente.');
      if (response.status === 422) throw Error('Confira o e-mail e os requisitos da senha.');
      throw Error('Não foi possível concluir. Confira as credenciais e a confirmação do e-mail.');
    }
    return response.status === 204 ? null : response.json();
  }

  return {
    async enter(email, password, signup = false) {
      invalidate();
      const attempt = generation;
      const endpoint = signup ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
      const result = await send(endpoint, { email, password });
      if (attempt !== generation) throw Error('Sessão encerrada.');
      if (!result?.access_token && signup) return null;
      if (!result?.access_token || !result.user?.id || !(result.expires_in > 0)) {
        throw Error('Resposta de autenticação incompleta.');
      }
      session = { ...result, expiresAt: Date.now() + result.expires_in * 1000 };
      return { email: result.user.email, expiresIn: result.expires_in };
    },
    async personalSpace() {
      if (!session || Date.now() >= session.expiresAt) throw Error('Entre novamente.');
      const current = session;
      const spaces = await send('/rest/v1/workspaces?select=id,name,owner_id&kind=eq.personal', null, session.access_token);
      if (session !== current || spaces.length !== 1 || spaces[0].owner_id !== current.user.id) throw Error('Espaço pessoal indisponível.');
      return spaces[0];
    },
    async syncTransport() {
      const current = session;
      const space = await this.personalSpace();
      if (!current || session !== current || Date.now() >= current.expiresAt) throw Error('Entre novamente.');
      const transport = createSyncTransport(config, {userId:current.user.id, workspaceId:space.id},
        () => session === current && Date.now() < current.expiresAt ? current.access_token : null, request);
      transports.add(transport);
      return transport;
    },
    async mediaTransport() {
      const current=session;
      const space=await this.personalSpace();
      if(!current||session!==current||Date.now()>=current.expiresAt)throw Error('Entre novamente.');
      const transport=createMediaTransport(config,{userId:current.user.id,workspaceId:space.id},()=>session===current&&Date.now()<current.expiresAt?current.access_token:null,request);
      transports.add(transport);
      return transport;
    },
    async leave() {
      const token = session?.access_token;
      invalidate();
      if (token) await send('/auth/v1/logout?scope=local', {}, token);
    },
    expire() { invalidate(); },
  };
}
