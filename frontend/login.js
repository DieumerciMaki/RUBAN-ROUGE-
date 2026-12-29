(() => {
  const form = document.getElementById('login-form');
  const username = document.getElementById('login-user');
  const password = document.getElementById('login-pass');
  const reveal = document.getElementById('login-reveal');
  const caps = document.getElementById('login-caps');
  const error = document.getElementById('login-error');
  const submit = form.querySelector('[type="submit"]');
  const action = document.getElementById('login-action');
  const idle = action.textContent;

  function showPassword(visible) {
    password.type = visible ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(visible));
  }

  reveal.addEventListener('click', () => showPassword(password.type === 'password'));
  // Le joueur peut changer d’application pendant la connexion.
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)showPassword(false);
  });
  function checkCaps(event) {
    const message = event.getModifierState?.('CapsLock') ? 'Verr. maj. activé' : '';
    if (caps.textContent !== message) caps.textContent = message;
  }
  password.addEventListener('keydown', checkCaps);
  password.addEventListener('keyup', checkCaps);
  password.addEventListener('blur', () => { caps.textContent = ''; });
  form.addEventListener('input', () => { error.textContent = ''; });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    error.textContent = '';
    showPassword(false);
    if(!username.value.trim()){
      error.textContent='Indique ton identifiant de joueur.';
      username.focus();
      return;
    }
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    action.textContent = 'Connexion en cours…';
    try {
      await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.value.trim(), password: password.value }),
        signal: AbortSignal.timeout(15000)
      });
      password.value = '';
      await enter();
    } catch (reason) {
      error.textContent = reason instanceof TypeError || reason.name === 'TimeoutError'
        ? 'Connexion impossible. Vérifie ton réseau et réessaie.'
        : reason.message;
    } finally {
      submit.disabled = false;
      action.textContent = idle;
      form.removeAttribute('aria-busy');
    }
  });
})();
