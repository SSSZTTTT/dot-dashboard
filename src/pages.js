const login = document.getElementById('login');
const clear = document.getElementById('clear');
const endpoint = globalThis.DOT_PAGES_CONFIG?.endpoint;
const storageKey = 'dot-dashboard.session.v1';
let session;
let client;
let generation = 0;

function validSession(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

function storedSession() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    return value?.endpoint === endpoint && validSession(value.token) ? value.token : undefined;
  } catch (_) {
    return undefined;
  }
}

function rememberSession(token) {
  session = validSession(token) ? token : undefined;
  if (session) {
    try { localStorage.setItem(storageKey, JSON.stringify({endpoint, token: session})); } catch (_) {}
  }
}

function forgetSession(token) {
  session = undefined;
  try {
    if (token && storedSession() === token) localStorage.removeItem(storageKey);
  } catch (_) {}
}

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

function showDashboard(data) {
  render(data, true);
  clear.hidden = false;
  login.hidden = true;
}

async function restoreSession() {
  const token = storedSession() || session;
  if (!token) return prepare();

  const current = ++generation;
  session = token;
  client = undefined;
  login.hidden = true;
  message.textContent = 'ログイン状態を確認しています…';
  try {
    const result = await request('resume', {token});
    if (current !== generation) return;
    if (result?.code === 'AUTH_REQUIRED') {
      forgetSession(token);
      return prepare();
    }
    if (!result?.ok) throw new Error('Could not restore session');
    showDashboard(result.data);
  } catch (_) {
    if (current !== generation) return;
    resetView();
    unavailable('READ_FAILED');
    login.textContent = '再試行';
    login.hidden = false;
    login.disabled = false;
    clear.hidden = false;
  }
}

async function prepare() {
  const current = ++generation;
  client = undefined;
  login.textContent = 'Google でログイン';
  login.hidden = false;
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
            showDashboard(result.data);
            rememberSession(result.token);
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

async function logout() {
  const token = session;
  const current = ++generation;
  client = undefined;
  forgetSession(token);
  resetView();
  message.textContent = 'ログアウトしています…';
  try {
    if (token && !(await request('logout', {token}))?.ok) throw new Error('Logout failed');
  } catch (_) {
    if (current !== generation) return;
    message.textContent = 'このブラウザーのログイン情報を消去しました。GASでのログアウトを確認できませんでした。';
    login.textContent = 'Google でログイン';
    login.hidden = false;
    login.disabled = false;
    return;
  }
  if (current === generation) void prepare();
}

function initPages() {
  if (window.top !== window || location.protocol !== 'https:' ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint || '')) {
    unavailable('UNCONFIGURED');
    return;
  }
  login.addEventListener('click', () => {
    if (!client) {
      void restoreSession();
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
  clear.addEventListener('click', logout);
  window.addEventListener('storage', event => {
    if ((event.key === storageKey || event.key === null) && session && storedSession() !== session) {
      session = undefined;
      resetView();
      void restoreSession();
    }
  });
  window.addEventListener('pagehide', () => {
    generation++;
    client = undefined;
    resetView();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      resetView();
      void restoreSession();
    }
  });
  void restoreSession();
}
