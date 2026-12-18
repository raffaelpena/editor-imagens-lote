import {scopedMediaQueue,createMediaExecutor} from './media-queue.js';
import {openEditorDb,IndexedDbProjectRepository} from '../storage/idb.js';
import {product as normalizeProduct} from '../catalog/model.js';
import {openCatalog,listProducts,saveProducts} from '../catalog/storage.js';
import {openSyncQueue,scopedQueue} from './sync-queue.js';
import {scopedRecords} from './sync-records.js';
import {createSyncExecutor} from './sync-executor.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { publicConfig, createAuth } from './auth.js';

export function setupAccount(navigate) {
  const get = id => document.getElementById(id);
  const form = get('accountForm');
  const status = get('accountStatus');
  const leave = get('accountLeave');
  const label = get('accountLabel');
  const config = publicConfig(SUPABASE_URL, SUPABASE_ANON_KEY);
  get('navAccount').onclick = () => navigate('account');
  if (!config) return;

  const auth = createAuth(config);
  const scopeLabel = document.createElement('label');
  scopeLabel.textContent = 'Espaço de trabalho ';
  const scopeSelect = document.createElement('select');
  scopeLabel.append(scopeSelect);
  const scopeStatus = document.createElement('p');
  scopeStatus.setAttribute('aria-live', 'polite');
  const personalOption = new Option('Pessoal', '');
  scopeSelect.add(personalOption);
  function sharingDestination() {
    return scopeSelect.value
      ? 'a equipe «' + scopeSelect.selectedOptions[0].textContent + '»'
      : 'seu espaço pessoal';
  }
  let timer, generation=0;
  const cloud=document.createElement('section');
  cloud.className='cloud-panel hidden';
  const heading=document.createElement('h3'); heading.textContent='Registros na nuvem';
  const result=document.createElement('div');
  const buttons=[];
  const offsets = {projects:0,products:0};
  for(const [entity,label] of [['projects','Consultar projetos'],['products','Consultar produtos']]){
    const button=document.createElement('button');button.type='button';button.textContent=label;buttons.push(button);cloud.append(button);
    button.onclick=async()=>{
      const offset = offsets[entity];
      const attempt=generation;let transport;
      buttons.forEach(b=>b.disabled=true);result.textContent='Consultando…';
      try{
        transport=await auth.syncTransport();
        const rows=await transport.list(entity,offset);
        if(attempt!==generation)return;
        if(!Array.isArray(rows))throw Error('Resposta inválida');
        result.replaceChildren();
        const info=document.createElement('p');info.textContent=rows.length+' registros · página '+(offset/50+1)+'. Importação isolada por conta.';result.append(info);
        for(const row of rows){
          const line=document.createElement('p');line.textContent=String(row.name??'Sem nome')+' ';
          const save=document.createElement('button');save.type='button';save.textContent='Baixar para minha conta';line.append(save);result.append(line);
          if(entity==='products'){
            const photos=document.createElement('button');photos.type='button';photos.textContent='Fotos';line.append(photos);
            photos.onclick=()=>showPhotos(row,attempt);
          }
          save.onclick=async()=>{
            if(attempt!==generation)return;
            save.disabled=true;let db,records;
            try{
              const space=await auth.activeSpace();db=await openSyncQueue();
              if(attempt!==generation)return;
              records=scopedRecords(db,space.userId,space.id);
              await records.importRemote(entity,row);
              if(attempt===generation)save.textContent='Baixado';
            }catch{if(attempt===generation){save.textContent='Já existe ou falha ao baixar';save.disabled=false;}}
            finally{records?.close();db?.close();}
          };
        }
        for(const [label,delta,enabled] of [['Anterior',-50,offset>0],['Próxima',50,rows.length===50]]){
          const page=document.createElement('button');page.type='button';page.textContent=label;page.disabled=!enabled;
          page.onclick=()=>{if(attempt===generation){offsets[entity]+=delta;button.click();}};result.append(page);
        }
      }catch{if(attempt===generation)result.textContent='Não foi possível consultar a nuvem.';}
      finally{transport?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
    };
  }
  async function showPhotos(product,attempt,offset=0){
    if(attempt!==generation)return;
    let transport;
    try{
      transport=await auth.mediaTransport();
      const assets=await transport.listAssets(product.id,offset);
      if(attempt!==generation)return;
      result.replaceChildren();
      const title=document.createElement('p');title.textContent='Fotos de '+product.name;result.append(title);
      const picker=document.createElement('input');picker.type='file';picker.accept='image/jpeg,image/png,image/webp,image/gif,image/bmp';picker.multiple=true;result.append(picker);
      const stage=document.createElement('button');stage.type='button';stage.textContent='Preparar fotos originais';result.append(stage);
      stage.onclick=async()=>{
        if(attempt!==generation||!picker.files.length||!confirm('Preparar fotos para compartilhar com ' + sharingDestination() + '?'))return;
        let db;stage.disabled=true;let count=0;
        try{
          const space=await auth.activeSpace();db=await openSyncQueue();
          if(attempt!==generation)return;
          const queue=scopedMediaQueue(db,space.userId,space.id);
          for(const file of Array.from(picker.files)){
            if(attempt!==generation)break;
            await queue.stage(product.id,'original',file,file.name);count++;
          }
          if(attempt===generation)stage.textContent=count+' fotos preparadas';
        }catch{if(attempt===generation)stage.textContent=count+' preparadas; restante não confirmado';}
        finally{db?.close();stage.disabled=false;}
      };
      const inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.textContent = 'Procurar uploads sem registro';
      const orphanList = document.createElement('div');
      result.append(inspect, orphanList);
      async function showOrphans(afterPath = '') {
        if (attempt !== generation) return;
        let lookup;
        inspect.disabled = true;
        try {
          lookup = await auth.mediaTransport();
          const rows = await lookup.listOrphans(product.id, afterPath);
          if (attempt !== generation || !orphanList.isConnected) return;
          orphanList.textContent = rows.length ? '' : 'Nenhum upload sem registro nesta página.';
          for (const {storage_path:path} of rows) {
            const restore = document.createElement('button');
            restore.type = 'button';
            restore.textContent = 'Recuperar ' + path.split('/').at(-1);
            orphanList.append(restore);
            restore.onclick = async () => {
              if (attempt !== generation) return;
              let recovery;
              restore.disabled = true;
              try {
                recovery = await auth.mediaTransport();
                await recovery.recoverOrphan(product.id, path);
                if (attempt === generation && orphanList.isConnected) await showPhotos(product, attempt);
              } catch {
                if (attempt === generation) {
                  restore.textContent = 'Falha na recuperação. Tentar novamente';
                  restore.disabled = false;
                }
              } finally { recovery?.close(); }
            };
          }
          if (rows.length === 50) {
            const next = document.createElement('button');
            next.type = 'button';
            next.textContent = 'Mais uploads sem registro';
            next.onclick = () => showOrphans(rows.at(-1).storage_path);
            orphanList.append(next);
          }
        } catch {
          if (attempt === generation) orphanList.textContent = 'Não foi possível procurar uploads.';
        } finally {
          lookup?.close();
          inspect.disabled = false;
        }
      }
      inspect.onclick = () => showOrphans();
      for(const asset of assets){
        const line=document.createElement('p');line.textContent=asset.file_name+' · v'+asset.version_number+' ';
        const download=document.createElement('button');download.type='button';download.textContent='Baixar arquivo';line.append(download);result.append(line);
        download.onclick=async()=>{
          if(attempt!==generation)return;
          let t;download.disabled=true;
          try{
            t=await auth.mediaTransport();const blob=await t.download(asset);
            if(attempt!==generation)return;
            const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=asset.file_name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
          }catch{if(attempt===generation)download.textContent='Falha no download';}
          finally{t?.close();download.disabled=false;}
        };
      }
      for(const [label,delta,enabled] of [['Anterior',-50,offset>0],['Próxima',50,assets.length===50]]){
        const page=document.createElement('button');page.type='button';page.textContent=label;page.disabled=!enabled;page.onclick=()=>showPhotos(product,attempt,offset+delta);result.append(page);
      }
    }catch{if(attempt===generation)result.textContent='Não foi possível consultar fotos.';}
    finally{transport?.close();}
  }
  const mediaSend=document.createElement('button');mediaSend.type='button';mediaSend.textContent='Enviar fila de fotos';buttons.push(mediaSend);cloud.append(mediaSend);
  mediaSend.onclick=async()=>{
    if(scopeSelect.value && !confirm('Enviar as fotos preparadas para ' + sharingDestination() + '?'))return;
    const attempt=generation;let db,transport,executor;
    buttons.forEach(b=>b.disabled=true);result.textContent='Enviando fotos…';
    try{
      const space=await auth.activeSpace();transport=await auth.mediaTransport();db=await openSyncQueue();
      if(attempt!==generation)return;
      executor=createMediaExecutor(scopedMediaQueue(db,space.userId,space.id),transport);
      const outcomes=await executor.run();
      if(attempt===generation)result.textContent=outcomes.filter(x=>x.status==='confirmed').length+' fotos confirmadas; '+outcomes.filter(x=>x.status==='pending').length+' pendentes.';
    }catch{if(attempt===generation)result.textContent='Envio interrompido. Tente novamente.';}
    finally{executor?.close();transport?.close();db?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
  };
  const local=document.createElement('button');local.type='button';local.textContent='Selecionar dados locais para enviar';buttons.push(local);cloud.append(local);
  local.onclick=async()=>{
    const attempt=generation;let db,cat;
    buttons.forEach(b=>b.disabled=true);result.textContent='Carregando dados locais…';
    try{
      db=await openEditorDb();cat=await openCatalog();
      const projects=await new IndexedDbProjectRepository(db).list();
      const products=await listProducts(cat);
      if(attempt!==generation)return;
      result.replaceChildren();
      const hint=document.createElement('p');hint.textContent='Destino: ' + sharingDestination() + '. Selecione projetos salvos ou produtos com códigos principais.';result.append(hint);
      for(const [entity,rows] of [['projects',projects],['products',products]]){
        for(const row of rows){
          const button=document.createElement('button');button.type='button';button.textContent='Enviar '+(entity==='projects'?'projeto: ':'produto: ')+row.name;
          button.onclick=async()=>{
            if(attempt!==generation||!confirm('Preparar uma cópia deste registro para compartilhar com ' + sharingDestination() + '?'))return;
            button.disabled=true;let queueDb,transport,records;
            try{
              const space=await auth.activeSpace();
              transport=await auth.syncTransport();
              queueDb=await openSyncQueue();
              if(attempt!==generation)return;
              records=scopedRecords(queueDb,space.userId,space.id);
              const data=entity==='projects'?{name:row.name,snapshot:row}:{name:row.name,supplier:row.supplier,primary_gtin:row.gtin||null,primary_sig_code:row.sig||null};
              await records.stage(entity,row.id,data,0,crypto.randomUUID());
              if(attempt===generation)button.textContent='Preparado: '+row.name+' (use Enviar fila)';
            }catch{if(attempt===generation){button.textContent='Falha ao preparar: '+row.name;button.disabled=false;}}
            finally{records?.close();queueDb?.close();transport?.close();}
          };
          const line=document.createElement('p');line.append(button);result.append(line);
        }
      }
    }catch{if(attempt===generation)result.textContent='Não foi possível ler os dados locais.';}
    finally{db?.close();cat?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
  };
  const send=document.createElement('button');send.type='button';send.textContent='Enviar fila deste espaço';buttons.push(send);cloud.append(send);
  send.onclick=async()=>{
    if(scopeSelect.value && !confirm('Enviar os registros preparados para ' + sharingDestination() + '?'))return;
    const attempt=generation;let db,transport,executor;
    buttons.forEach(b=>b.disabled=true);result.textContent='Enviando fila…';
    try{
      const space=await auth.activeSpace();transport=await auth.syncTransport();db=await openSyncQueue();
      if(attempt!==generation)return;
      executor=createSyncExecutor(scopedQueue(db,space.userId,space.id),transport);
      const outcomes=await executor.run();
      if(attempt===generation)result.textContent=outcomes.filter(x=>x.status==='confirmed').length+' confirmados; '+outcomes.filter(x=>x.status!=='confirmed').length+' pendentes.';
    }catch{if(attempt===generation)result.textContent='Envio interrompido. Confira a fila novamente.';}
    finally{executor?.close();transport?.close();db?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
  };
  const review = document.createElement('button');
  review.type = 'button';
  review.textContent = 'Revisar conflitos de sincronização';
  buttons.push(review);
  cloud.append(review);
  review.onclick = async () => {
    const attempt = generation;
    let db, transport;
    buttons.forEach(button => button.disabled = true);
    result.textContent = 'Consultando versões…';
    try {
      const space = await auth.activeSpace();
      transport = await auth.syncTransport();
      db = await openSyncQueue();
      const jobs = await scopedQueue(db, space.userId, space.id).list();
      if (attempt !== generation) return;
      result.replaceChildren();
      let conflicts = 0;
      for (const job of jobs) {
        if (!job.payload || job.payload.id !== job.recordId) continue;
        const [remote] = await transport.read(job.entity, job.recordId);
        if (attempt !== generation || !result.isConnected) return;
        if (!remote || (!remote.deleted_at && remote.version === job.expectedVersion)) continue;
        conflicts++;
        const panel = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = job.payload.name + ' · ' +
          (remote.deleted_at ? 'excluído na nuvem' : 'versão ' + remote.version + ' na nuvem');
        const comparison = document.createElement('pre');
        const {id, ...localValues} = job.payload;
        const remoteValues = Object.fromEntries(Object.keys(localValues).map(key => [key, remote[key]]));
        comparison.textContent = 'Alterações pendentes\n' + JSON.stringify(localValues, null, 2) +
          '\n\nDados na nuvem\n' + JSON.stringify(remoteValues, null, 2);
        comparison.style.whiteSpace = 'pre-wrap';
        comparison.style.overflowWrap = 'anywhere';
        panel.append(summary, comparison);
        result.append(panel);
        for (const keepRemote of remote.deleted_at ? [true] : [true, false]) {
          const choice = document.createElement('button');
          choice.type = 'button';
          choice.textContent = keepRemote ? 'Descartar envio pendente' : 'Aplicar meus dados à versão exibida';
          panel.append(choice);
          choice.onclick = async () => {
            if (attempt !== generation || panel.inert || !confirm(choice.textContent + '?')) return;
            panel.inert = true;
            let resolutionDb, resolutionTransport;
            try {
              const current = await auth.activeSpace();
              if (attempt !== generation || current.id !== space.id || current.userId !== space.userId) return;
              resolutionDb = await openSyncQueue();
              const queue = scopedQueue(resolutionDb, space.userId, space.id);
              if (!(await queue.list()).some(entry => entry.id === job.id)) {
                panel.remove();
                return;
              }
              if (attempt !== generation) return;
              if (!keepRemote) {
                resolutionTransport = await auth.syncTransport();
                if (attempt !== generation) return;
                await resolutionTransport.update(job.entity, id, remote.version, localValues);
              }
              if (attempt !== generation) return;
              await queue.remove(job.id);
              panel.textContent = keepRemote ? 'Envio pendente descartado.' : 'Alterações aplicadas na nuvem.';
            } catch {
              if (attempt === generation) {
                panel.inert = false;
                choice.textContent = 'Falha ao resolver. Revise as versões novamente';
              }
            } finally {
              resolutionTransport?.close();
              resolutionDb?.close();
            }
          };
        }
      }
      if (!conflicts) result.textContent = 'Nenhum conflito de versão identificado na fila.';
    } catch {
      if (attempt === generation) result.textContent = 'Não foi possível consultar os conflitos.';
    } finally {
      transport?.close();
      db?.close();
      if (attempt === generation) buttons.forEach(button => button.disabled = false);
    }
  };
  const saved=document.createElement('button');saved.type='button';saved.textContent='Ver registros baixados neste espaço';buttons.push(saved);cloud.append(saved);
  saved.onclick=async()=>{
    const attempt=generation;let db,records;
    try{
      const space=await auth.activeSpace();db=await openSyncQueue();
      if(attempt!==generation)return;
      records=scopedRecords(db,space.userId,space.id);
      const rows=await records.list();
      if(attempt!==generation)return;
      result.replaceChildren();
      for(const row of rows.filter(r=>r.source==='remote')){
        const line=document.createElement('p');line.textContent=row.entity+' · '+row.payload.name+' ';result.append(line);
        const copy=document.createElement('button');copy.type='button';copy.textContent='Copiar para editor local';line.append(copy);
        copy.onclick=async()=>{
          if(attempt!==generation||!confirm('Criar uma cópia no editor local? Ela ficará acessível a qualquer pessoa que use este perfil do navegador.'))return;
          copy.disabled=true;let localDb;
          try{
            await auth.activeSpace();
            if(attempt!==generation)return;
            if(row.entity==='projects'){
              localDb=await openEditorDb();
              if(attempt!==generation)return;
              await new IndexedDbProjectRepository(localDb).create({name:row.payload.name,snapshot:row.payload.snapshot});
            }else if(row.entity==='products'){
              const p=row.payload;
              const entry=normalizeProduct({name:p.name,supplier:p.supplier||'',gtin:p.primary_gtin||'',sig:p.primary_sig_code||''});
              localDb=await openCatalog();
              if(attempt!==generation)return;
              await saveProducts(localDb,[entry]);
            }else throw Error('Entidade inválida');
            if(attempt===generation)copy.textContent='Copiado — recarregue o editor';
          }catch{if(attempt===generation){copy.textContent='Falha ou conflito local';copy.disabled=false;}}
          finally{localDb?.close();}
        };
      }
      if(!result.childNodes.length)result.textContent='Nenhum registro baixado.';
    }catch{if(attempt===generation)result.textContent='Não foi possível consultar os registros baixados.';}
    finally{records?.close();db?.close();}
  };
  let selectedScope = '';
  scopeSelect.onchange = async () => {
    const attempt = ++generation;
    const selected = scopeSelect.value;
    scopeSelect.disabled = true;
    buttons.forEach(button => button.disabled = true);
    result.replaceChildren();
    teamManager.replaceChildren();
    scopeStatus.textContent = 'Abrindo espaço…';
    try {
      const team = await auth.selectTeam(selected || null);
      if (attempt !== generation) return;
      selectedScope = selected;
      offsets.projects = offsets.products = 0;
      scopeStatus.textContent = team ? 'Espaço ativo: ' + team.name : 'Espaço ativo: Pessoal';
      try { await renderTeamManager(team,attempt); }
      catch { if (attempt === generation) scopeStatus.textContent += ' · Administração indisponível.'; }
    } catch {
      if (attempt !== generation) return;
      scopeSelect.value = selectedScope;
      scopeStatus.textContent = 'Não foi possível abrir o espaço.';
    } finally {
      if (attempt === generation) {
        scopeSelect.disabled = false;
        buttons.forEach(button => button.disabled = false);
      }
    }
  };
  const teamActions = document.createElement('div');
  teamActions.className = 'team-actions';
  const teamManager = document.createElement('div');
  teamManager.className = 'team-manager';
  const memberRoles = [['viewer','Leitor'], ['editor','Editor'], ['admin','Administrador']];
  const makeButton = label => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    return button;
  };
  function labeledInput(form, caption, type, maxLength) {
    const label = document.createElement('label');
    label.textContent = caption + ' ';
    const input = document.createElement('input');
    input.type = type;
    input.maxLength = maxLength;
    input.required = true;
    label.append(input);
    form.append(label);
    return input;
  }
  function rolesFor(value) {
    const select = document.createElement('select');
    for (const [id,label] of memberRoles) select.add(new Option(label,id));
    select.value = value;
    return select;
  }
  function teamForm(container, label, handle) {
    const form = document.createElement('form');
    const fields = document.createElement('fieldset');
    const submit = makeButton(label);
    submit.type = 'submit';
    const feedback = document.createElement('p');
    feedback.setAttribute('role','status');
    form.append(fields,feedback);
    container.append(form);
    form.onsubmit = async event => {
      event.preventDefault();
      const attempt = generation;
      fields.disabled = true;
      feedback.textContent = '';
      try {
        const message = await handle(attempt);
        if (attempt === generation && form.isConnected) feedback.textContent = message || '';
      } catch {
        if (attempt === generation && form.isConnected) feedback.textContent = 'Não foi possível concluir. Confira os dados e as permissões.';
      } finally { fields.disabled = false; }
    };
    return {fields,submit,feedback};
  }
  async function refreshTeams(attempt, activate = '') {
    const teams = await auth.listTeams();
    if (attempt !== generation) return;
    scopeSelect.replaceChildren(personalOption, ...teams.map(team => new Option(team.name,team.id)));
    scopeSelect.value = activate || selectedScope;
    if (activate) await scopeSelect.onchange();
  }

  const create = teamForm(teamActions,'Criar equipe',async attempt => {
    const id = await auth.createTeam(teamName.value.trim());
    if (attempt !== generation) return;
    teamName.value = '';
    await refreshTeams(attempt,id);
  });
  const teamName = labeledInput(create.fields,'Nome da equipe','text',80);
  create.fields.append(create.submit);

  const accept = teamForm(teamActions,'Aceitar convite',async attempt => {
    const id = await auth.acceptTeamInvite(inviteCode.value.trim());
    if (attempt !== generation) return;
    inviteCode.value = '';
    await refreshTeams(attempt,id);
  });
  const platformInvite = teamForm(teamActions, 'Gerar link de cadastro', async attempt => {
    try {
      platformLink.value = '';
      platformLink.hidden = true;
      platformLink.style.display = 'none';
      const link = await auth.createPlatformInvite(platformEmail.value.trim());
      if (attempt !== generation) return;
      platformLink.value = link;
      platformLink.hidden = false;
      platformLink.style.display = 'block';

      return 'Copie o link e envie apenas ao destinatário.';
    } catch (error) {
      return error.message;
    }
  });
  const platformForm = platformInvite.fields.closest('form');
  platformForm.hidden = true;
  const platformEmail = labeledInput(platformInvite.fields, 'E-mail para criar conta', 'email', 254);
  const platformLink = document.createElement('input');
  platformLink.type = 'text';
  platformLink.readOnly = true;
  platformLink.addEventListener('focus', () => platformLink.select());
  platformLink.style.display = 'none';
  platformLink.hidden = true;
      platformLink.style.display = 'none';
  platformLink.setAttribute('aria-label', 'Link individual de cadastro');
  platformInvite.fields.append(platformInvite.submit, platformLink);

  const inviteCode = labeledInput(accept.fields,'Código do convite','text',36);
  inviteCode.autocomplete = 'off';
  accept.fields.append(accept.submit);

  async function renderTeamManager(team, attempt) {
    teamManager.replaceChildren();
    if (!team) return;
    const active = await auth.activeSpace();
    if (attempt !== generation || active.id !== team.id || active.userId !== team.owner_id) return;
    const invite = teamForm(teamManager,'Gerar convite',async formAttempt => {
      const code = await auth.inviteMember(team.id,email.value.trim(),role.value);
      if (formAttempt === generation) email.value = '';
      return 'Envie este código ao destinatário. Válido por 7 dias. ' + code;
    });
    const email = labeledInput(invite.fields,'E-mail do destinatário','email',254);
    const role = rolesFor('viewer');
    role.setAttribute('aria-label','Papel do convidado');
    invite.fields.append(role,invite.submit);
    const members = document.createElement('div');
    teamManager.append(members);
    async function loadMembers() {
      const rows = await auth.teamMembers(team.id);
      if (attempt !== generation) return;
      members.replaceChildren();
      for (const member of rows) {
        const line = document.createElement('p');
        line.textContent = member.email + (member.role === 'owner' ? ' · Proprietário' : ' ');
        members.append(line);
        if (member.role === 'owner') continue;
        const choice = rolesFor(member.role);
        choice.setAttribute('aria-label','Papel de ' + member.email);
        const save = makeButton('Salvar papel');
        const remove = makeButton('Remover membro');
        const feedback = document.createElement('span');
        feedback.setAttribute('role','status');
        line.append(choice,save,remove,feedback);
        async function change(role) {
          if (attempt !== generation) return;
          save.disabled = remove.disabled = choice.disabled = true;
          try {
            await auth.changeTeamMember(team.id,member.user_id,role);
            if (attempt === generation) await loadMembers();
          } catch {
            if (attempt === generation) feedback.textContent = 'Não foi possível atualizar este membro.';
          } finally { save.disabled = remove.disabled = choice.disabled = false; }
        }
        save.onclick = () => change(choice.value);
        remove.onclick = () => {
          if (confirm('Remover ' + member.email + ' desta equipe?')) return change(null);
        };
      }
    }
    await loadMembers();
  }

  cloud.prepend(heading, scopeLabel, scopeStatus, teamActions, teamManager);
  cloud.append(result);
  status.after(cloud);
  function reset(text) {
    generation++;cloud.classList.add('hidden');result.replaceChildren();buttons.forEach(b=>b.disabled=false);
    scopeSelect.replaceChildren(personalOption);
    scopeSelect.disabled = false;
    selectedScope = '';
    offsets.projects = offsets.products = 0;
    scopeStatus.textContent = '';
    teamManager.replaceChildren();
    platformForm.hidden = true;
    platformLink.hidden = true;
      platformLink.style.display = 'none';
    for (const form of teamActions.querySelectorAll('form')) {
      form.reset();
      form.querySelector('[role=status]').textContent = '';
    }
    clearTimeout(timer);
    auth.expire();
    label.textContent = 'Conta e equipe';
    status.textContent = text;
    form.reset();
    form.classList.remove('hidden');
    leave.classList.add('hidden');
  }
  reset('Entre para consultar seu espaço pessoal.');
  form.onsubmit = async event => {
    event.preventDefault();
    if (!navigator.onLine) {
      status.textContent = 'Sem rede. Você pode continuar usando o editor local.';
      return;
    }
    const data = new FormData(form);
    const signup = event.submitter?.value === 'signup';
    form.querySelector('fieldset').disabled = true;
    status.textContent = 'Conectando…';
    try {
      const user = await auth.enter(data.get('email').trim(), data.get('password'), signup);
      if (!user) {
        reset('Confira seu e-mail para confirmar a conta e depois entre.');
        return;
      }
      form.classList.add('hidden');
      label.textContent = 'Minha conta';
      leave.classList.remove('hidden');
      leave.disabled = true;
      try {
        const space = await auth.activeSpace();
        const attempt = generation;
        platformForm.hidden = user.email?.toLowerCase() !== 'rafaelten60@gmail.com';
        cloud.classList.remove('hidden');
        scopeStatus.textContent = 'Espaço ativo: Pessoal';
        try {
          await refreshTeams(attempt);
          if (attempt !== generation) return;
        } catch {
          if (attempt === generation) scopeStatus.textContent = 'Espaço ativo: Pessoal. Equipes indisponíveis.';
        }
        status.textContent = user.email + ' · Espaço ' + space.name + ' · Dados do editor apenas locais.';
      } catch {
        status.textContent = 'Login realizado. Espaço pessoal indisponível. Confira as migrações.';
      }
      timer = setTimeout(() => reset('Sessão encerrada. Entre novamente.'), user.expiresIn * 1000);
    } catch (error) {
      status.textContent = error.name === 'Error' ? error.message : 'Falha de conexão. O editor continua funcionando localmente.';
    } finally {
      form.elements.password.value = '';
      form.querySelector('fieldset').disabled = false;
      leave.disabled = false;
    }
  };
  leave.onclick = async () => {
    generation++;cloud.classList.add('hidden');result.replaceChildren();
    clearTimeout(timer);
    leave.disabled = true;
    try {
      await auth.leave();
      reset('Sessão encerrada.');
    } catch {
      reset('Sessão removida desta aba. Não foi possível confirmar a saída no servidor.');
    } finally { leave.disabled = false; }
  };

  return {
    getAccessToken: () => auth.getAccessToken(),
  };
}
