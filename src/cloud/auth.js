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
  let selectedTeam = null;
  let scopeGeneration = 0;
  const transports = new Set();
  function closeTransports() {
    scopeGeneration++;
    for (const transport of transports) transport.close();
    transports.clear();
  }
  function invalidate() {
    generation++;
    session = null;
    selectedTeam = null;
    closeTransports();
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
      if (path === '/functions/v1/platform-invite') {
        const failure = await response.json().catch(() => null);
        throw Error(failure?.error || 'Não foi possível gerar o link de cadastro.');
      }
      if (response.status === 429) throw Error('Muitas tentativas. Aguarde antes de tentar novamente.');
      if (response.status === 422) throw Error('Confira o e-mail e os requisitos da senha.');
      throw Error('Não foi possível concluir. Confira as credenciais e a confirmação do e-mail.');
    }
    return response.status === 204 ? null : response.json();
  }

  async function teamRequest(operation, payload) {
    const current = session;
    if (!current || Date.now() >= current.expiresAt) throw Error('Entre novamente.');
    const result = await send('/rest/v1/rpc/editor_' + operation, payload, current.access_token);
    if (session !== current || Date.now() >= current.expiresAt) throw Error('Sessão encerrada.');
    return result;
  }

  return {
    async createPlatformInvite(email) {
      const current = session;
      if (!current || Date.now() >= current.expiresAt) throw Error('Entre novamente.');
      const result = await send('/functions/v1/platform-invite', {email}, current.access_token);
      if (session !== current || Date.now() >= current.expiresAt) throw Error('Sessão encerrada.');
      return result.link;
    },
    createTeam: name => teamRequest('create_team', {team_name:name}),
    inviteMember: (team, email, role) => teamRequest('invite_member', {
      team_id:team, recipient:email, member_role:role
    }),
    acceptTeamInvite: code => teamRequest('accept_team_invite', {invite_code:code}),
    teamMembers: team => teamRequest('team_members', {team_id:team}),
    changeTeamMember: (team, user, role) => teamRequest('change_team_member', {
      team_id:team, member_id:user, member_role:role
    }),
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
    async listTeams() {
      const current = session;
      if (!current || Date.now() >= current.expiresAt) throw Error('Entre novamente.');
      const rows = await send('/rest/v1/workspaces?select=id,name,owner_id&kind=eq.team&order=name.asc,id.asc', null, current.access_token);
      if (session !== current || !Array.isArray(rows)) throw Error('Sessão encerrada.');
      return rows;
    },
    async selectTeam(id) {
      const current = session;
      closeTransports();
      const attempt = scopeGeneration;
      const team = id === null ? null : (await this.listTeams()).find(row => row.id === id);
      if (session !== current || !current || attempt !== scopeGeneration || (id !== null && !team)) {
        throw Error('Equipe indisponível.');
      }
      closeTransports();
      selectedTeam = team?.id ?? null;
      return team;
    },
    async activeSpace() {
      const current = session;
      const attempt = scopeGeneration;
      const id = selectedTeam;
      const space = id === null ? await this.personalSpace() :
        (await this.listTeams()).find(row => row.id === id);
      if (!space || session !== current || attempt !== scopeGeneration || Date.now() >= current.expiresAt) {
        throw Error('Espaço indisponível.');
      }
      return {...space,userId:current.user.id};
    },
    async syncTransport() {
      const current = session;
      const space = await this.activeSpace();
      if (!current || session !== current || Date.now() >= current.expiresAt) throw Error('Entre novamente.');
      const transport = createSyncTransport(config, {userId:current.user.id, workspaceId:space.id},
        () => session === current && Date.now() < current.expiresAt ? current.access_token : null, request);
      const close = transport.close;
      transport.close = () => {
        transports.delete(transport);
        close();
      };
      transports.add(transport);
      return transport;
    },
    async mediaTransport() {
      const current=session;
      const space=await this.activeSpace();
      if(!current||session!==current||Date.now()>=current.expiresAt)throw Error('Entre novamente.');
      const transport=createMediaTransport(config,{userId:current.user.id,workspaceId:space.id},()=>session===current&&Date.now()<current.expiresAt?current.access_token:null,request);
      const close = transport.close;
      transport.close = () => {
        transports.delete(transport);
        close();
      };
      transports.add(transport);
      return transport;
    },
    async leave() {
      const token = session?.access_token;
      invalidate();
      if (token) await send('/auth/v1/logout?scope=local', {}, token);
    },
    expire() { invalidate(); },
    getAccessToken: () => (session && Date.now() < session.expiresAt ? session.access_token : null),
  };
}
