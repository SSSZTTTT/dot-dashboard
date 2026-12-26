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
    dashboardLog_(input.action === 'savePersonal' ? 'PERSONAL_SAVE_FAILED' : 'DISPATCH_FAILED');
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
    return {ok: true, personalSync:true, clientId: config.clientId,
      state: prefix + '.' + signState_(prefix, input.binding, config)};
  }
  const denied = {ok: false, code: 'AUTH_REQUIRED'};
  if (input.action === 'savePersonal') {
    return updatePagesSession_(config,'resume',input.token,()=>savePersonal_(config,input)) || denied;
  }
  if (input.action === 'markRead') {
    return updatePagesSession_(config, 'resume', input.token, () => acknowledgeChanges_(input,config)) || denied;
  }
  if (input.action === 'savePins' || input.action === 'readPins') {
    return updatePagesSession_(config, 'resume', input.token, () => pinRequest_(input,config)) || denied;
  }
  if (input.action === 'resume') {
    if (!updatePagesSession_(config, 'resume', input.token)) return denied;
    return {ok: true, data: dashboardWithPins_(config)};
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

  const data = dashboardWithPins_(config);
  const token = signPagesValue_(['dot-pages-session-token-v1', Utilities.getUuid(), Utilities.getUuid()], config);
  updatePagesSession_(config, 'issue', token);
  return {ok: true, data, token};
}

const PIN_PROPERTY_ = 'DOT_DASHBOARD_PINS_V1';
function validPinList_(keys) {
  return Array.isArray(keys) && keys.length <= 50 && keys.every(hexToken_) && new Set(keys).size === keys.length;
}
function pinState_(props) {
  const raw = props.getProperty(PIN_PROPERTY_);
  if (raw === null || raw === undefined) return {version:0,keys:[]};
  const state = JSON.parse(raw);
  if (!Number.isSafeInteger(state?.version) || state.version < 1 || !validPinList_(state.keys)) {
    throw Error('Invalid pin state');
  }
  return {version:state.version, keys:state.keys};
}
// The only stored fields are keyed, opaque IDs and a server-issued snapshot time.
// The timestamp is also the upper bound for an acknowledgement from an older tab.
const RECEIPTS_PROPERTY_ = 'DOT_CHANGE_RECEIPTS_V1';
const RECEIPT_TTL_ = 24 * 60 * 60 * 1000;
function receiptMac_(config, ...parts) {
  return signPagesValue_(['dot-receipts-v1',config.owner,config.subject,...parts],config).slice(0,32);
}
function liveReceipts_(props, now) {
  const raw = props.getProperty(RECEIPTS_PROPERTY_);
  const saved = raw == null ? {} : JSON.parse(raw);
  if (!saved || Array.isArray(saved) || typeof saved !== 'object') throw Error('Invalid receipts');
  const live = {};
  for (const [id,at] of Object.entries(saved)) {
    if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(at)) throw Error('Invalid receipt');
    if (at + RECEIPT_TTL_ > now) live[id] = at;
  }
  return {live,dirty:Object.keys(live).length !== Object.keys(saved).length};
}
function waitForDashboardLock_(lock) {
  try { lock.waitLock(5000); }
  catch (error) {
    dashboardLog_('LOCK_TIMEOUT');
    throw error;
  }
}

function attachReceipts_(data,config) {
  const lock = LockService.getScriptLock();
  waitForDashboardLock_(lock);
  let live;
  try {
    const state = liveReceipts_(config.props,Date.now());
    live = state.live;
    if (state.dirty) config.props.setProperty(RECEIPTS_PROPERTY_,JSON.stringify(live));
  } finally {
    lock.releaseLock();
  }
  const at = Date.parse(data.fetchedAt);
  const tickets = {};
  for (const task of data.tasks) {
    const fields = task.comparison;
    if (!fields || task.cancelled) continue;
    for (const mark of [fields.amount,fields.stage,...(fields.links || [])]) {
      if (!hexToken_(mark)) continue;
      const id = receiptMac_(config,'id',mark);
      tickets[mark] = {ticket:id + receiptMac_(config,'ack',at,id),through:live[id] || 0};
    }
  }
  data.receipts = {at,tickets};
}

// The session lock covers validation and the whole read/union/write operation.
function acknowledgeChanges_(input,config) {
  const {at,tickets} = input;
  const now = Date.now();
  const invalid = {ok:false,code:'RECEIPT_INVALID'};
  if (Object.keys(input).some(k => !['action','origin','nonce','token','at','tickets'].includes(k)) ||
      !Number.isSafeInteger(at) || at > now || at + RECEIPT_TTL_ <= now ||
      !Array.isArray(tickets) || !tickets.length || tickets.length > 50) return invalid;
  const ids = new Set();
  for (const ticket of tickets) {
    if (!hexToken_(ticket)) return invalid;
    const id = ticket.slice(0,32);
    if (ticket.slice(32) !== receiptMac_(config,'ack',at,id)) return invalid;
    ids.add(id);
  }
  const {live,dirty} = liveReceipts_(config.props,now);
  let changed = dirty;
  for (const id of ids) {
    if ((live[id] || 0) >= at) continue;
    live[id] = at;
    changed = true;
  }
  const value = JSON.stringify(live);
  if (value.length > 8500) return {ok:false,code:'RECEIPT_FULL'};
  if (changed) config.props.setProperty(RECEIPTS_PROPERTY_,value);
  return {ok:true,at,count:ids.size};
}

function dashboardWithPins_(config) {
  const now = Date.now();
  let data;
  try {
    data = readDashboard_(config.sheet, config.secret, now);
  } catch (_) {
    dashboardLog_('TASK_READ_FAILED');
    data = {tasks:null, fetchedAt:new Date(now).toISOString()};
  }
  try {
    const report = {};
    data.personal = personalRows_(config,new Map(),report);
    data.personalSkipped = report.skipped;
    data.personalCheck = report.hasCheck;
    data.personalOptions = report.options;
    data.personalFetchedAt = new Date().toISOString();
    data.personalSync = true;
    data.personalTitleEdit = true;
  } catch (_) {
    dashboardLog_('PERSONAL_READ_FAILED');
    data.personal = null;
  }
  try {
    if (data.tasks) attachReceipts_(data,config);
  } catch (_) {
    dashboardLog_('RECEIPTS_READ_FAILED');
    data.receipts = null;
  }
  try {
    data.pins = pinState_(config.props);
  } catch (_) {
    dashboardLog_('PINS_READ_FAILED');
    data.pins = null;
  }
  try {
    data.events = readEvents_(config.sheet.sheetId, now);
  } catch (_) {
    dashboardLog_('EVENTS_READ_FAILED');
    data.events = null;
  }
  return data;
}

// Called only inside the authenticated session lock. Do not accept a sheet, range or property name.
function pinRequest_(input, config) {
  const pins = pinState_(config.props);
  if (input.action === 'readPins') return {ok:true,pins};
  const invalid = {ok:false,code:'PIN_INVALID'};
  if (input.action !== 'savePins' || !Number.isSafeInteger(input.version) || input.version < 0 ||
      !validPinList_(input.keys) || pins.version === Number.MAX_SAFE_INTEGER ||
      Object.keys(input).some(k => !['action','origin','nonce','token','keys','version','personal'].includes(k))) return invalid;
  if (input.version !== pins.version) return {ok:false,code:'PIN_CONFLICT'};
  const [status, ids, meta] = Sheets.Spreadsheets.Values.batchGet(config.sheet.sheetId, {
    ranges:["'タスク一覧'!A6:A","'タスク一覧'!J6:J","'タスク一覧'!A3"],
    majorDimension:'ROWS',valueRenderOption:'FORMATTED_VALUE'
  }).valueRanges.map(part => part.values);
  const count = activeTaskCount_(meta?.[0]?.[0]);
  if (status?.[0]?.[0] !== '状態' || !ids?.[0]?.[0] || count === null) return invalid;
  const allowed = new Map();
  let active = 0;
  for (let i = 1; i < status.length; i++) {
    if (String(status[i]?.[0]).trim() !== '有効') continue;
    active++;
    const id = String(ids[i]?.[0] ?? '').trim();
    if (id) {
      const key = cardKey_(id);
      allowed.set(key,!allowed.has(key));
    }
  }
  if (active !== count) return invalid;
  if ([...pins.keys,...input.keys].some(key=>!allowed.has(key))) {
    for (const row of personalRows_(config)) {
      const retained = pins.keys.includes(row.key);
      // An older client or a stale view must not silently drop a hidden pin.
      if (retained && !input.keys.includes(row.key) && (row.state === '完了' || input.personal !== true))
        return {ok:false,code:'PIN_CONFLICT'};
      allowed.set(row.key,!allowed.has(row.key) && (retained || row.state !== '完了'));
    }
  }
  if (!input.keys.every(key => allowed.get(key))) return invalid;
  const version = pins.version + 1;
  config.props.setProperty(PIN_PROPERTY_, JSON.stringify({version,keys:input.keys}));
  return {ok:true,version};
}

function updatePagesSession_(config, action, token, onValid) {
  if (!hexToken_(token)) return false;
  const hash = signPagesValue_(['dot-pages-session-v1', token, config.origin,
    config.clientId, config.owner, config.subject, config.sheet.sheetId, config.sheet.ranges], config);
  const lock = LockService.getScriptLock();
  waitForDashboardLock_(lock);
  try {
    const now = Date.now();
    const sessions = loadPagesSessions_(config.props).filter(session =>
      hexToken_(session?.hash) && Number.isSafeInteger(session.expiresAt) && session.expiresAt > now);
    const existing = sessions.findIndex(session => session.hash === hash);
    if (action !== 'issue' && existing < 0) return false;
    if (existing >= 0) sessions.splice(existing, 1);
    if (action !== 'logout') sessions.push({hash, expiresAt: now + PAGES_SESSION_IDLE_MS_});
    config.props.setProperty(PAGES_SESSION_PROPERTY_, JSON.stringify(sessions.slice(-PAGES_SESSION_LIMIT_)));
    return onValid ? onValid() : true;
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

// Existing IDs share a sheet row. Web-only records stay private until paired.
// Only the authenticated owner can save, under updatePagesSession_'s lock.
const PERSONAL_PREFIX_ = 'DOT_PERSONAL_V1_';
function personalFields_(title,state,memo,previous) {
  if (typeof title !== 'string' || !title.trim() || title.length > 100 ||
      typeof memo !== 'string' || memo.length > 500 ||
      !['要対応','返信待ち','完了'].includes(state)) throw new Error('Invalid personal task');
  return {title:title.trim(),state,memo:memo.trim(),
    previous:state === '完了' && previous === '返信待ち' ? '返信待ち' : '要対応'};
}

function validDue_(value) {
  return typeof value === 'string' && (value === '' ||
    (/^\d{4}-\d{2}-\d{2}$/.test(value) && !!taskTime_(value+' 00:00')));
}

function taskDate_(mode='',date='',due,state) {
  if (!['','1','3','7','14','日付'].includes(mode) || !validDue_(date)) throw new Error('Invalid date');
  if (!mode || state==='完了') return ['',''];
  if (mode==='日付') return date && (!due || date<due) ? [mode,date] : ['',''];
  if (!due) return ['',''];
  return [mode,new Date(Date.parse(due+'T00:00:00Z')-Number(mode)*86400000).toISOString().slice(0,10)];
}

function taskOptions_(source,due,state) {
  const {kind='',amount='',procedure=''} = source;
  if (![kind,amount,procedure].every(v=>typeof v==='string') ||
      !['','サブスク更新','サブスク解約'].includes(kind) ||
      (!kind && (amount || procedure)) || (amount && !/^(0|[1-9]\d{0,11})$/.test(amount)) ||
      (procedure && !safeReference_(procedure))) throw new Error('Invalid options');
  const [reminder,notifyOn] = taskDate_(source.reminder,source.notifyOn,due,state);
  const [defer,returnOn] = taskDate_(source.defer,source.returnOn,due,state);
  return {reminder,notifyOn,kind,amount,procedure,defer,returnOn};
}

function personalRows_(config, locations = new Map(), report, schema) {
  const [header,...rows] = Sheets.Spreadsheets.Values.get(config.sheet.sheetId,
    "'自分のタスク'!A1:P",{valueRenderOption:'FORMATTED_VALUE'}).values;
  const hasCheck = header[8] === '次に確認する日';
  const options = hasCheck && header.slice(9,16).join('|') === '通知指定|通知日|種類|金額（円）|手続きURL|再表示指定|再表示日';
  if (header.slice(0,8).join('|') !== 'タスクID|タイトル|状態|メモ|版|完了前の状態|期限|最終進捗') {
    dashboardLog_('PERSONAL_HEADER_INVALID');
    throw new Error('Header');
  }
  if (schema) schema.options = options;
  if (report) Object.assign(report,{hasCheck,options,skipped:0});
  const entries = new Map(), ids = new Set(), duplicates = new Set();
  for (const [id] of rows) {
    if (ids.has(id)) duplicates.add(id);
    ids.add(id);
  }
  // Only dashboard reads can tolerate incomplete input. Writes require a clean snapshot.
  function accept(read) {
    try { read(); } catch (error) {
      if (!report) throw error;
      report.skipped++;
    }
  }
  for (const [index,row] of rows.entries()) {
    if (!row.slice(0,options ? 16 : hasCheck ? 9 : 8).some(Boolean)) continue;
    accept(()=>{
      const [id,title,state,memo='',revision,previous,due='',progressAt=''] = row;
      const checkOn = hasCheck ? row[8] ?? '' : '';
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id || '') || duplicates.has(id) ||
          !/^[1-9][0-9]{0,8}$/.test(revision) || !validDue_(due) || !validDue_(checkOn) ||
          (!validDue_(progressAt) && (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(progressAt) || !taskTime_(progressAt))))
        throw new Error('Invalid row');
      const [reminder,notifyOn,kind,amount,procedure,defer,returnOn] = row.slice(9);
      const extra = options ? taskOptions_({reminder,notifyOn,kind,amount,procedure,defer,returnOn},due,state) : {};
      entries.set(id,{...extra,id,revision,...personalFields_(title,state,memo,previous),due,progressAt,checkOn});
      locations.set(id,{number:index+2,row,hasCheck,options});
    });
  }
  const props = config.props.getProperties();
  for (const key of Object.keys(props)) {
    if (!key.startsWith(PERSONAL_PREFIX_)) continue;
    accept(()=>{
      const {migrationBase, ...task} = JSON.parse(props[key]);
      if (key !== PERSONAL_PREFIX_ + task.id || !validDue_(task.checkOn ?? '')) throw new Error('Invalid overlay');
      personalFields_(task.title,task.state,task.memo,task.previous);
      const base = entries.get(task.id);
      // An interrupted migration must not shadow a different or newer sheet row.
      if (migrationBase && (!base || migrationBase !== migrationKey_(locations.get(task.id).row))) return;
      if (!ids.has(task.id) && task.revision === '0') entries.set(task.id,{due:'',progressAt:'',...task,localOnly:true});
      if (base && (base.revision === task.revision || task.revision === '0')) {
        locations.get(task.id).overlay = props[key];
        entries.set(task.id,{...base,...task,revision:base.revision,pending:true});
      }
    });
  }
  return Array.from(entries.values(), task => ({...task,
    key:hexBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      'dot-personal-pin-v1:' + task.id, Utilities.Charset.UTF_8)),
    version:signPagesValue_(['personal-v2',task,locations.get(task.id)?.row || null],config)}));
}

// Build the expected full row and the minimal RAW update without accessing Sheets.
// Keep the row shape selected by personalRows_ (A:H, A:I or A:P).
function personalSheetUpdate_(location,prior,task,progressed,checkOn) {
  const {row,number} = location;
  const {id,progressAt} = task;
  const rename = task.title !== prior.title;
  const target = "'自分のタスク'!";
  const version = String(Number(task.revision)+1);
  const next = [id,row[1],task.state,task.memo,version,task.state==='完了'?task.previous:'',task.due,progressAt];
  const end = location.options ? ':P' : location.hasCheck ? ':I' : ':H';
  if (location.hasCheck) next.push(task.checkOn);
  if (location.options) next.push(task.reminder,task.notifyOn,task.kind,task.amount,task.procedure,task.defer,task.returnOn);
  // A title-only save must preserve raw cells, including whitespace and date-only progress.
  const titleOnly = rename && next.slice(9).every((v,i)=>v===(row[i+9] ?? '')) && !progressed && task.due === prior.due &&
    (checkOn === undefined || checkOn === prior.checkOn);
  if (rename) next[1] = task.title;
  if (titleOnly) {
    for (const i of [2,3,5,6,7,8]) if (i < next.length) next[i] = row[i] ?? '';
  }
  const start = rename ? 1 : 2;
  const values = next.slice(start,titleOnly ? 5 : next.length)
    .map((value,i)=>value === (row[i+start] ?? '') ? null : value);
  return {
    next, version, values,
    readRange: target+'A'+number+end+number,
    writeRange: target+(rename ? 'B' : 'C')+number+(titleOnly ? ':E' : end)+number
  };
}

function migrationKey_(row) {
  return cardKey_('personal-migration:' + JSON.stringify(row));
}

function savePersonal_(config,input) {
  const locations = new Map();
  const schema = {};
  const rows = personalRows_(config,locations,undefined,schema);
  const prior = rows.find(row=>row.id === input.id);
  const stale = {ok:false,code:'STALE'};
  if (input.id !== '' && (!prior || prior.version !== input.version)) return stale;
  if (!validDue_(input.due) || Object.keys(input).some(k=>!['action','nonce','origin','token',
      'id','version','title','state','memo','due','checkOn','options'].includes(k))) return {ok:false,code:'INVALID'};
  const id = prior?.id || 'web-' + Utilities.getUuid();
  const previous = prior?.state === '完了' ? prior.previous : prior?.state;
  const fields = personalFields_(input.title,input.state,input.memo,previous);
  const progressed = !!prior && (fields.state !== prior.state || fields.memo !== prior.memo);
  const progressAt = progressed ? jstIso_(Date.now()).slice(0,16).replace('T',' ') :
    prior?.progressAt || '';
  const task = {id,revision:prior?.revision || '0',...fields,due:input.due,progressAt};
  const location = locations.get(id);
  if (input.checkOn !== undefined && (!validDue_(input.checkOn) || (location && !location.hasCheck)))
    return {ok:false,code:'INVALID'};
  if (location?.hasCheck || !location) {
    task.checkOn = fields.state === '返信待ち' ? input.checkOn ?? prior?.checkOn ?? '' :
      fields.state === '完了' && fields.previous === '返信待ち' ? prior?.checkOn || '' : '';
  }
  if (input.options !== undefined && (!schema.options || !input.options ||
      Object.keys(input.options).sort().join() !== 'amount,defer,kind,notifyOn,procedure,reminder,returnOn')) return {ok:false,code:'INVALID'};
  if (schema.options || prior?.kind || prior?.reminder || prior?.defer) {
    try {
      Object.assign(task,taskOptions_(input.options ?? prior ?? {},task.due,task.state));
    } catch (_) { return {ok:false,code:'INVALID'}; }
    const requested = input.options ?? prior;
    if (requested && task.state!=='完了' &&
        ((requested.reminder || '')!==task.reminder || (requested.defer || '')!==task.defer || (task.kind && !task.due)))
      return {ok:false,code:'INVALID'};
  }
  if (!location) {
    if (!prior && rows.length >= 200) return {ok:false,code:'LIMIT'};
    task.stamp = Utilities.getUuid();
    config.props.setProperty(PERSONAL_PREFIX_ + id, JSON.stringify(task));
    const personal = personalRows_(config);
    if (!personal.some(row=>row.stamp === task.stamp && row.localOnly)) return stale;
    return {ok:true,personal};
  }
  const {row} = location;
  if (Number(task.revision) >= 999999999) return stale;
  if (task.title !== prior.title && prior.pending) return stale;
  if (prior.pending && prior.title !== row[1].trim()) return {ok:false,code:'TITLE_CONFLICT'};
  const {next,version,values,readRange,writeRange} =
    personalSheetUpdate_(location,prior,task,progressed,input.checkOn);
  const key = PERSONAL_PREFIX_ + id;
  let bound;
  if (prior.pending) {
    // A lost reply can mean the update committed. Only reuse the original overlay
    // while the sheet still contains exactly the row we started with.
    if (config.props.getProperty(key) !== location.overlay) return stale;
    bound = JSON.stringify({...JSON.parse(location.overlay),migrationBase:migrationKey_(row)});
    config.props.setProperty(key,bound);
  }
  // Re-check identity, version and all fields immediately before writing. Null leaves a cell untouched.
  const latest = Sheets.Spreadsheets.Values.get(config.sheet.sheetId,readRange,
    {valueRenderOption:'FORMATTED_VALUE'}).values?.[0];
  if (JSON.stringify(latest)!==JSON.stringify(row)) return stale;
  const confirmed = new Map();
  let personal;
  try {
    Sheets.Spreadsheets.Values.update({values:[values]},config.sheet.sheetId,
      writeRange,{valueInputOption:'RAW'});
    personal = personalRows_(config,confirmed);
  } catch (error) {
    if (!prior.pending) throw error;
    // One read-only recovery attempt. Never retry the write.
    dashboardLog_('MIGRATION_VERIFY_RETRY');
    confirmed.clear();
    personal = personalRows_(config,confirmed);
  }
  const saved = confirmed.get(id)?.row;
  if (!saved || !next.every((value,i)=>value === (saved[i] ?? ''))) {
    dashboardLog_('SAVE_VERIFY_FAILED');
    return stale;
  }
  if (prior.pending) {
    if (config.props.getProperty(key) !== bound) return stale;
    config.props.deleteProperty(key);
    personal = personalRows_(config);
    if (!personal.some(r=>r.id===id && r.revision===version && !r.pending)) return stale;
  }
  return {ok:true,personal};
}
