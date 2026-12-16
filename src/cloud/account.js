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
    button.onclick=async()=>{
      const attempt=generation;let transport;
      buttons.forEach(b=>b.disabled=true);result.textContent='Consultando…';
      try{
        transport=await auth.syncTransport();
        const rows=await transport.list(entity);
        if(attempt!==generation)return;
        if(!Array.isArray(rows))throw Error('Resposta inválida');
        result.replaceChildren();
        const info=document.createElement('p');info.textContent=rows.length+' registros (primeiros 50). Consulta somente leitura.';result.append(info);
        for(const row of rows){const line=document.createElement('p');line.textContent=String(row.name??'Sem nome');result.append(line);}
      }catch{if(attempt===generation)result.textContent='Não foi possível consultar a nuvem.';}
      finally{transport?.close();if(attempt===generation)buttons.forEach(b=>b.disabled=false);}
    };
  }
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
