const login = document.getElementById('login');
const clear = document.getElementById('clear');
const endpoint = globalThis.DOT_PAGES_CONFIG?.endpoint;
let client;
let generation = 0;

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
function random() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
function fromFrame(source, frame) {
  // HTML Service can run the reply in a nested sandbox frame.
  for (let depth = 0; source && source !== window && depth < 5; depth++) {
    if (source === frame.contentWindow) return true;
    source = source.parent;
  }
  return false;
}
function request(action, details) {
  return new Promise((resolve, reject) => {
    const nonce = random();
    const frame = document.createElement('iframe');
    frame.name = 'dot-' + nonce;
    frame.hidden = true;
    frame.title = 'Dot 認証応答';
    const form = document.createElement('form');
    form.method = 'post';
    form.action = endpoint;
    form.target = frame.name;
    form.hidden = true;
    const field = document.createElement('input');
    field.name = 'payload';
    field.value = JSON.stringify({action, nonce, origin: location.origin, ...details});
    form.append(field);

    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('message', onReply);
      frame.remove();
      form.remove();
    }
    function onReply(event) {
      const googleOrigin = event.origin === 'https://script.google.com' || /^https:\/\/(?:[a-z0-9-]+\.)*googleusercontent\.com$/.test(event.origin);
      if (!googleOrigin ||
          !fromFrame(event.source, frame) ||
          event.data?.type !== 'DOT_DASHBOARD_REPLY' || event.data.nonce !== nonce) return;
      cleanup();
      resolve(event.data.result);
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('GAS did not reply'));
    }, 20000);
    window.addEventListener('message', onReply);
    document.body.append(frame, form);
    form.submit();
    form.remove();
  });
}
function loadGoogle() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    const timer = setTimeout(() => {
      script.remove();
      reject(new Error('Google script timeout'));
    }, 15000);
    script.onload = () => {clearTimeout(timer); resolve();};
    script.onerror = () => {clearTimeout(timer); script.remove(); reject(new Error('Google script failed'));};
    document.head.append(script);
  });
}
function resetView() {
  dashboard.hidden = true;
  clear.hidden = true;
  for (const id of ['actions', 'watches', 'schedules']) document.getElementById(id).replaceChildren();
}
async function prepare() {
  const current = ++generation;
  client = undefined;
  login.disabled = true;
  message.textContent = 'Google ログインを準備しています…';
  try {
    const bindingSecret = random();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bindingSecret));
    const [challenge] = await Promise.all([request('prepare', {binding: hex(new Uint8Array(digest))}), loadGoogle()]);
    if (current !== generation) return;
    if (!challenge?.ok || !challenge.clientId || !challenge.state) {
      unavailable(challenge?.code || 'UNCONFIGURED');
      return;
    }
    client = google.accounts.oauth2.initCodeClient({
      client_id: challenge.clientId,
      scope: 'openid email',
      include_granted_scopes: false,
      ux_mode: 'popup',
      select_account: true,
      state: challenge.state,
      callback: async response => {
        if (current !== generation) return;
        client = undefined;
        if (response.error || response.state !== challenge.state || !response.code) {
          unavailable('AUTH_REQUIRED');
          login.disabled = false;
          return;
        }
        message.textContent = '本人確認と読み込みを行っています…';
        try {
          const result = await request('read', {code: response.code, state: challenge.state, bindingSecret});
          if (current !== generation) return;
          if (!result?.ok) {
            unavailable(result?.code);
          } else {
            render(result.data, false);
            clear.hidden = false;
            login.hidden = true;
          }
        } catch (_) {
          if (current !== generation) return;
          resetView();
          unavailable('READ_FAILED');
        } finally {
          if (current === generation) login.disabled = false;
        }
      },
      error_callback: () => {
        if (current !== generation) return;
        client = undefined;
        unavailable('AUTH_REQUIRED');
        login.disabled = false;
      }
    });
    message.textContent = 'Google アカウントで本人確認してください。';
  } catch (_) {
    if (current === generation) message.textContent = 'ログインを準備できませんでした。接続設定を確認して再試行してください。';
  } finally {
    if (current === generation) login.disabled = false;
  }
}
function initPages() {
  if (window.top !== window || location.protocol !== 'https:' ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint || '')) {
    unavailable('UNCONFIGURED');
    return;
  }
  login.hidden = false;
  login.addEventListener('click', () => {
    if (!client) {
      void prepare();
      return;
    }
    login.disabled = true;
    try {
      client.requestCode();
    } catch (_) {
      client = undefined;
      unavailable('AUTH_REQUIRED');
      login.disabled = false;
    }
  });
  clear.addEventListener('click', () => {
    resetView();
    login.hidden = false;
    login.focus();
    void prepare();
  });
  window.addEventListener('pagehide', () => {
    generation++;
    client = undefined;
    resetView();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      resetView();
      login.hidden = false;
      void prepare();
    }
  });
  void prepare();
}
