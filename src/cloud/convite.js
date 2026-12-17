import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const params = new URLSearchParams(location.hash.slice(1));
const token = params.get('access_token');
const form = document.getElementById('password-form');
form.classList.add('hidden');
const message = document.getElementById('message');
history.replaceState(null, '', location.pathname);

if (token && params.get('type') === 'invite') {
  form.hidden = false;
  form.classList.remove('hidden');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    message.textContent = 'Salvando senha…';
    try {
      const response = await fetch(SUPABASE_URL + '/auth/v1/user', {
        method: 'PUT',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({password: form.elements.password.value}),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        message.textContent = response.status === 401
          ? 'O convite expirou. Solicite outro link.'
          : 'Não foi possível salvar a senha. Confira os requisitos e tente novamente.';
        return;
      }
      form.reset();
      form.hidden = true;
      form.classList.add('hidden');
      message.textContent = 'Senha salva. Abra o editor e entre com seu e-mail e a nova senha.';
    } catch {
      message.textContent = 'Falha de conexão. Tente novamente nesta aba.';
    } finally {
      submit.disabled = false;
    }
  });
} else {
  message.textContent = 'Abra o link de convite recebido no seu e-mail.';
}
