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
  let timer, generation=0;
  const cloud=document.createElement('section');
  cloud.className='hidden';
  const heading=document.createElement('h3'); heading.textContent='Registros na nuvem';
  const result=document.createElement('div');
  const buttons=[];
  for(const [entity,label] of [['projects','Consultar projetos'],['products','Consultar produtos']]){
    const button=document.createElement('button');button.type='button';button.textContent=label;buttons.push(button);cloud.append(button);
    let offset=0;
    button.onclick=async()=>{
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
              const space=await auth.personalSpace();db=await openSyncQueue();
              if(attempt!==generation)return;
              records=scopedRecords(db,space.owner_id,space.id);
              await records.importRemote(entity,row);
              if(attempt===generation)save.textContent='Baixado';
            }catch{if(attempt===generation){save.textContent='Já existe ou falha ao baixar';save.disabled=false;}}
            finally{records?.close();db?.close();}
          };
        }
        for(const [label,delta,enabled] of [['Anterior',-50,offset>0],['Próxima',50,rows.length===50]]){
          const page=document.createElement('button');page.type='button';page.textContent=label;page.disabled=!enabled;
          page.onclick=()=>{if(attempt===generation){offset+=delta;button.click();}};result.append(page);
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
        if(attempt!==generation||!picker.files.length||!confirm('Preparar fotos para envio à sua conta?'))return;
        let db;stage.disabled=true;let count=0;
        try{
          const space=await auth.personalSpace();db=await openSyncQueue();
          if(attempt!==generation)return;
          const queue=scopedMediaQueue(db,space.owner_id,space.id);
          for(const file of Array.from(picker.files)){
            if(attempt!==generation)break;
            await queue.stage(product.id,'original',file,file.name);count++;
          }
          if(attempt===generation)stage.textContent=count+' fotos preparadas';
        }catch{if(attempt===generation)stage.textContent=count+' preparadas; restante não confirmado';}
        finally{db?.close();stage.disabled=false;}
      };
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
    const attempt=generation;let db,transport,executor;
    buttons.forEach(b=>b.disabled=true);result.textContent='Enviando fotos…';
    try{
      const space=await auth.personalSpace();transport=await auth.mediaTransport();db=await openSyncQueue();
      if(attempt!==generation)return;
      executor=createMediaExecutor(scopedMediaQueue(db,space.owner_id,space.id),transport);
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
      const hint=document.createElement('p');hint.textContent='Selecione registros para copiar ao espaço pessoal. Somente projetos salvos e códigos principais; fotos e códigos adicionais não serão enviados.';result.append(hint);
      for(const [entity,rows] of [['projects',projects],['products',products]]){
        for(const row of rows){
          const button=document.createElement('button');button.type='button';button.textContent='Enviar '+(entity==='projects'?'projeto: ':'produto: ')+row.name;
          button.onclick=async()=>{
            if(attempt!==generation||!confirm('Enviar uma cópia deste registro para sua conta atual?'))return;
            button.disabled=true;let queueDb,transport,records;
            try{
              const space=await auth.personalSpace();
              transport=await auth.syncTransport();
              queueDb=await openSyncQueue();
              if(attempt!==generation)return;
              records=scopedRecords(queueDb,space.owner_id,space.id);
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
  const send=document.createElement('button');send.type='button';send.textContent='Enviar fila da minha conta';buttons.push(send);cloud.append(send);
  send.onclick=async()=>{
    const attempt=generation;let db,transport,executor;
    buttons.forEach(b=>b.disabled=true);result.textContent='Enviando fila…';
    try{
      const space=await auth.personalSpace();transport=await auth.syncTransport();db=await openSyncQueue();
      if(attempt!==generation)return;
      executor=createSyncExecutor(scopedQueue(db,space.owner_id,space.id),transport);
      const outcomes=await executor.run();
      if(attempt===generation)result.textContent=outcomes.filter(x=>x.status==='confirmed').length+' confirmados; '+outcomes.filter(x=>x.status!=='confirmed').length+' pendentes.';
    }catch{if(attempt===generation)result.textContent='Envio interrompido. Confira a fila novamente.';}
    finally{executor?.close();transport?.close();db?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
  };
  const saved=document.createElement('button');saved.type='button';saved.textContent='Ver registros baixados da minha conta';buttons.push(saved);cloud.append(saved);
  saved.onclick=async()=>{
    const attempt=generation;let db,records;
    try{
      const space=await auth.personalSpace();db=await openSyncQueue();
      if(attempt!==generation)return;
      records=scopedRecords(db,space.owner_id,space.id);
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
            await auth.personalSpace();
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
  cloud.prepend(heading);cloud.append(result);status.after(cloud);
  function reset(text) {
    generation++;cloud.classList.add('hidden');result.replaceChildren();buttons.forEach(b=>b.disabled=false);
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
        const space = await auth.personalSpace();
        cloud.classList.remove('hidden');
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
}
