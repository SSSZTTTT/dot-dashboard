const PAGES_SESSION_PROPERTY_ = 'DOT_PAGES_SESSIONS';
const PAGES_SESSION_IDLE_MS_ = 30 * 24 * 60 * 60 * 1000;
const PAGES_SESSION_LIMIT_ = 5;

function doGet() {
  return pagesText_('Dot dashboard read endpoint');
}

function doPost(event) {
  let input, config;
  try {
    const raw = event?.parameter?.payload;
    if (typeof raw !== 'string' || raw.length > 4096) return pagesText_('Unavailable');
    input = JSON.parse(raw);
    if (!hexToken_(input?.nonce)) return pagesText_('Unavailable');
    config = pagesConfig_();
    if (!config || input.origin !== config.origin) return pagesText_('Unavailable');
  } catch (_) {
    return pagesText_('Unavailable');
  }
  let result;
  try {
    result = pagesDispatch_(input, config);
  } catch (_) {
    result = {ok: false, code: 'READ_FAILED'};
  }
  const message = JSON.stringify({type: 'DOT_DASHBOARD_REPLY', nonce: input.nonce, result})
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return HtmlService.createHtmlOutput('<!doctype html><script>window.top.postMessage(' +
    message + ',' + JSON.stringify(config.origin) + ');</script>')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function pagesText_(message) {
  return ContentService.createTextOutput(message);
}

function pagesConfig_() {
  const props = PropertiesService.getScriptProperties();
  const setting = name => (props.getProperty(name) || '').trim();
  const origin = setting('DOT_PAGES_ORIGIN');
  // Use the full HTTPS origin so the OAuth and frame replies agree on their destination.
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(origin)) return null;
  const clientId = setting('DOT_OAUTH_CLIENT_ID');
  const secret = setting('DOT_OAUTH_CLIENT_SECRET');
  const owner = setting('DOT_OWNER_EMAIL').toLowerCase();
  const subject = setting('DOT_OWNER_SUB');
  const sheet = sheetConfig_(props);
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
      !secret || !/^[^\s@]+@[^\s@]+$/.test(owner) || !sheet ||
      (subject ? !/^\d{1,64}$/.test(subject) : !owner.endsWith('@gmail.com'))) return null;
  return {origin, clientId, secret, owner, subject, sheet, props};
}

function pagesDispatch_(input, config) {
  if (input.action === 'prepare' && hexToken_(input.binding)) {
    const expiry = Date.now() + 5 * 60 * 1000;
    const stamp = Utilities.getUuid().replace(/-/g, '');
    const prefix = expiry + '.' + stamp;
    return {ok: true, clientId: config.clientId,
      state: prefix + '.' + signState_(prefix, input.binding, config)};
  }
  const denied = {ok: false, code: 'AUTH_REQUIRED'};
  if (input.action === 'resume') {
    if (!updatePagesSession_(config, 'resume', input.token)) return denied;
    return {ok: true, data: readDashboard_(config.sheet, config.secret)};
  }
  if (input.action === 'logout') {
    updatePagesSession_(config, 'logout', input.token);
    return {ok: true};
  }
  if (input.action !== 'read' || !validChallenge_(input, config) ||
      typeof input.code !== 'string' || !input.code || input.code.length > 2048) return denied;
  const identity = googleIdentity_(input.code, config);
  if (!identity || identity.email_verified !== true ||
      typeof identity.email !== 'string' || identity.email.toLowerCase() !== config.owner ||
      typeof identity.sub !== 'string' || !identity.sub ||
      (config.subject && identity.sub !== config.subject)) return denied;

  const data = readDashboard_(config.sheet, config.secret);
  const token = signPagesValue_(['dot-pages-session-token-v1', Utilities.getUuid(), Utilities.getUuid()], config);
  updatePagesSession_(config, 'issue', token);
  return {ok: true, data, token};
}

function updatePagesSession_(config, action, token) {
  if (!hexToken_(token)) return false;
  const hash = signPagesValue_(['dot-pages-session-v1', token, config.origin,
    config.clientId, config.owner, config.subject, config.sheet.sheetId, config.sheet.ranges], config);
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const now = Date.now();
    const sessions = loadPagesSessions_(config.props).filter(session =>
      hexToken_(session?.hash) && Number.isSafeInteger(session.expiresAt) && session.expiresAt > now);
    const existing = sessions.findIndex(session => session.hash === hash);
    if (action !== 'issue' && existing < 0) return false;
    if (existing >= 0) sessions.splice(existing, 1);
    if (action !== 'logout') sessions.push({hash, expiresAt: now + PAGES_SESSION_IDLE_MS_});
    config.props.setProperty(PAGES_SESSION_PROPERTY_, JSON.stringify(sessions.slice(-PAGES_SESSION_LIMIT_)));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function loadPagesSessions_(properties) {
  const raw = properties.getProperty(PAGES_SESSION_PROPERTY_);
  if (!raw) return [];
  try {
    const sessions = JSON.parse(raw);
    return Array.isArray(sessions) ? sessions : [];
  } catch (_) {
    return [];
  }
}

function hexToken_(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function signState_(prefix, binding, config) {
  return signPagesValue_(['dot-pages-oauth-v1', prefix, binding, config.origin,
    config.clientId, config.owner, config.subject], config);
}

function signPagesValue_(value, config) {
  return hexBytes_(Utilities.computeHmacSha256Signature(
    JSON.stringify(value), config.secret, Utilities.Charset.UTF_8));
}

function hexBytes_(bytes) {
  return bytes.map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
}

function validChallenge_(input, config) {
  if (!hexToken_(input.bindingSecret) || typeof input.state !== 'string') return false;
  const match = /^(\d{13}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(input.state);
  if (!match || Number(match[1].split('.')[0]) <= Date.now()) return false;
  const binding = hexBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    input.bindingSecret, Utilities.Charset.UTF_8));
  const expected = signState_(match[1], binding, config);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ match[2].charCodeAt(i);
  return difference === 0;
}

function googleIdentity_(code, config) {
  const exchanged = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: {code, client_id: config.clientId, client_secret: config.secret,
      redirect_uri: config.origin, grant_type: 'authorization_code'},
    muteHttpExceptions: true,
    followRedirects: false
  });
  if (exchanged.getResponseCode() !== 200) return null;
  const token = JSON.parse(exchanged.getContentText());
  if (typeof token.access_token !== 'string' || !token.access_token ||
      String(token.token_type).toLowerCase() !== 'bearer') return null;
  const identity = UrlFetchApp.fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: {Authorization: 'Bearer ' + token.access_token},
    muteHttpExceptions: true,
    followRedirects: false
  });
  return identity.getResponseCode() === 200 ? JSON.parse(identity.getContentText()) : null;
}
