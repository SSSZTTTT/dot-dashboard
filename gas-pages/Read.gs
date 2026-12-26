// Only fixed dashboard ranges are read. Never accept a range or file ID from the browser.
function sheetConfig_(properties) {
  const sheetId = (properties.getProperty('DOT_TASKS_SHEET_ID') || '').trim();
  if (!/^[\w-]{10,}$/.test(sheetId)) return null;
  const ranges = ['A6:A', 'C6:F', 'K6:K', 'M6:M', 'A2:A3'].map(part => "'タスク一覧'!" + part);
  const shoppingId = (properties.getProperty('DOT_SHOPPING_SHEET_ID') || '').trim();
  return {sheetId, ranges, shoppingId};
}

// Owner-only snapshot from Dot. IDs stay on the server for deduplication.
function readEvents_(id, now = Date.now()) {
  if (!/^[\w-]{10,}$/.test(id)) throw Error('Event source');
  const [header,...rows] = Sheets.Spreadsheets.Values.get(id, "'開催イベント'!A1:F", {
    valueRenderOption:'UNFORMATTED_VALUE'
  }).values;
  const fields = ['イベントID','イベント名','開始（JST）','実終了（JST）','詳細URL','更新（JST）'];
  if (!fields.every((name,i)=>header[i]===name)) throw Error('Event header');
  const byId = new Map();
  let incomplete = false;
  for (const row of rows) {
    if (!row.some(v=>v!=='' && v!=null)) continue;
    const [key,name,from,to,url,stamp] = fields.map((_,i)=>typeof row[i]==='string' ? row[i].trim() : '');
    const parse = value=>/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value) ? taskTime_(value) : '';
    const start=parse(from), end=parse(to), updated=parse(stamp);
    if (!key || !name || !start || !end || start>=end || !updated) {
      incomplete=true;
      continue;
    }
    if (byId.has(key) && updated<=byId.get(key).updated) continue;
    const event = {name,start,end,updated};
    if (/^https:\/\/calendar\.google\.com\/calendar\/(?:event\?|u\/\d+\/r\/eventedit\/|r\/eventedit\/)[^\s\\]+$/.test(url)) event.url=url;
    if (/^https:\/\/(?:www\.)?arknights\.jp\/news\/[0-9]+\/?$/.test(url)) event.newsUrl=url;
    if (/^https:\/\/(?!www\.)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.arknights\.jp(?:\/[^\s\\?#]*)?$/i.test(url)) event.webUrl=url;
    byId.set(key,event);
  }
  const items=[...byId.values()].filter(row=>Date.parse(row.end)>now);
  return {items,incomplete};
}

// UTC-shifted text for JST calendar fields only, never an absolute timestamp.
function jstIso_(now) {
  return new Date(now + 9 * 3600000).toISOString();
}

function dashboardLog_(code) {
  // Callers supply fixed identifiers only. Never include exception text or row data.
  try { console.error(code); } catch (_) {}
}

function taskTime_(raw) {
  if (!raw || raw === '—' || raw === '-') return '';
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?: JST)?$/.exec(raw);
  if (!match) return '';
  const [, y, m, d, h, min] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, h, min));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d || h > 23 || min > 59) return '';
  if (Number(match[6]) > 59) return '';
  return date.toISOString().slice(0, 16) + ':' + (match[6] || '00') + '+09:00';
}

function taskText_(value) {
  return String(value ?? '').trim()
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|[A-Za-z0-9_-]{30,}|(?:\d[ -]?){8,}/gi, (match, offset, text) => {
      // Keep the entire numeric run masked unless it is just a valid calendar date.
      const date = match.trimEnd();
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) &&
          !/[\w+-]/.test(text[offset-1] || '') && !/[\w+-]/.test(text[offset+date.length] || '') &&
          taskTime_(date + ' 00:00')) return match;
      return '（非表示）';
    });
}

function taskState_(label) {
  if (/失敗|異常|エラー/.test(label)) return 'failed';
  if (/要対応|要確認|未確認|不明|未取得/.test(label)) return 'unverified';
  if (/^未実行/.test(label)) return 'not_run';
  if (/^(変化なし|変更なし|差分なし)$/.test(label)) return 'unchanged';
  return /^(正常|成功|完了)$/.test(label) ? 'ok' : 'unverified';
}

const BASE_STEPS_ = new Map([
  ['配送', ['受付', '発送済み', '輸送中', '国際輸送', '日本到着', '通関中', '通関完了', '国内配送', '配達中', '配達完了']],
  ['作業', ['未着手', '進行中', '確認待ち', '完了']]
]);
const CHECKS_ = ['保留', '要確認', '要対応', '更新なし', '取得失敗', '中止'];

// A supplied ID is authoritative, even when a different card now owns the old name.
function taskLookup_(tasks, byId = new Map()) {
  const names = new Map();
  const available = new Set(tasks);
  for (const task of tasks) names.set(task.title, names.has(task.title) ? null : task);
  return (name, id) => {
    const key = String(id ?? '').trim();
    if (!key) return names.get(String(name ?? '').trim());
    const task = byId.get(key);
    return available.has(task) ? task : undefined;
  };
}

function rowId_(rows, row, index) {
  return rows[0][index] === 'タスクID' ? String(row[index] ?? '').trim() : '';
}

// Validate each task independently. Keys and aliases stay on the server.
function taskPaths_(rows, lookup) {
  const paths = new Map();
  const header = ['タスク名', '区分', '順番', '段階キー', '表示名', '対応する進捗'];
  if (!header.every((name, i) => rows?.[0]?.[i] === name)) return paths;
  const groups = new Map();
  for (const row of rows.slice(1)) {
    const [title, kind, order, key, label, raw = ''] = row.map(v => String(v ?? '').trim());
    const name = lookup(title, rowId_(rows,row,6));
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({kind, order, key, label, raw});
  }
  for (const [name, list] of groups) {
    if (list.length < 2 || list.length > 10) continue;
    const kind = list[0].kind;
    const base = BASE_STEPS_.get(kind);
    if (!base) continue;
    const keys = new Map(), aliases = new Map(), labels = [], positions = new Set();
    list.sort((a,b) => Number(a.order) - Number(b.order));
    const valid = list.every((entry, i) => {
      const {order, key, label, raw} = entry;
      if (entry.kind !== kind || !/^[1-9]\d{0,3}$/.test(order) || positions.has(order) ||
          !/^[a-z][a-z0-9_-]{0,31}$/.test(key) || keys.has(key) ||
          !label || [...label].length > 12 || labels.includes(label) ||
          CHECKS_.includes(label) || label === '未確認' || taskText_(label) !== label ||
          /[<>@\r\n]|^#|^=/.test(label)) return false;
      positions.add(order);
      labels.push(label);
      keys.set(key, i);
      if (raw) for (const part of raw.split(/[,、，]/)) {
        const alias = part.trim();
        if (!base.includes(alias) || aliases.has(alias)) return false;
        aliases.set(alias, i);
      }
      return true;
    });
    if (valid) paths.set(name, {kind, labels, keys, aliases});
  }
  return paths;
}

function terminalStage_(kind, stage) {
  return (kind === '配送' && stage === '配達完了') || (kind === '作業' && stage === '完了');
}

function attachProgress_(tasks, rows, definitions, completed = [], byId = new Map(), milestones) {
  const header = ['タスク名', '区分', '進捗', '記録日時（JST）', '完了数（任意）', '総数（任意）', 'バー表示'];
  if (!header.every((key, i) => rows?.[0]?.[i] === key)) return false;
  const withKeys = rows[0][7] === '段階キー';
  let valid = true;
  const history = new Map();
  const byName = new Map();
  for (const task of tasks) byName.set(task.title, byName.has(task.title) ? null : task);
  // Only opted-in names can survive removal from the active list. Never read the archive.
  const inactive = new Set();
  for (const row of rows.slice(1)) {
    const name = String(row[0] ?? '').trim();
    const id = rowId_(rows,row,8);
    if (id && byId.has(id)) continue;
    if (name && !byName.has(name) && name === taskText_(name) && row[6] === '表示') {
      const task = {title: name};
      inactive.add(task);
      byName.set(name, task);
      if (id) byId.set(id, task);
    }
  }
  const lookup = taskLookup_([...tasks,...inactive],byId);
  const paths = taskPaths_(definitions,lookup);
  for (const row of rows.slice(1)) {
    if (!row.some(v => String(v ?? '').trim())) continue;
    const [name, kind, stage, stamp, done = '', total = '', decision = '', key = ''] = row.map(v => String(v ?? '').trim());
    const id = rowId_(rows,row,8);
    const task = lookup(name,id);
    if (!task && (id || (name && !byName.has(name)))) continue;
    const at = taskTime_(stamp);
    const counted = done !== '' || total !== '';
    const path = paths.get(task);
    const position = path?.kind === kind ? (key ? path.keys.get(key) : path.aliases.get(stage)) : undefined;
    // C explicitly confirms completion. A key or the last position alone never does.
    const terminal = terminalStage_(kind, stage);
    const confirmed = key ? withKeys && position !== undefined &&
      (!stage || (terminal && path.aliases.get(stage) === position)) : BASE_STEPS_.get(kind)?.includes(stage);
    if (!task || !at || !BASE_STEPS_.has(kind) ||
        !(confirmed || (!key && CHECKS_.includes(stage))) ||
        (counted && (kind !== '作業' || !confirmed || !/^\d{1,7}$/.test(done) ||
          !/^[1-9]\d{0,6}$/.test(total) || +done > +total || (terminal && +done !== +total)))) {
      valid = false;
      continue;
    }
    const progress = {kind, stage, at, position};
    if (decision) {
      if (!['表示', '非表示'].includes(decision)) valid = false;
      progress.visible = decision === '表示';
    }
    if (counted) Object.assign(progress, {done: Number(done), total: Number(total)});
    if (!history.has(task)) history.set(task, []);
    history.get(task).push(progress);
  }
  for (const [task, events] of history) {
    events.sort((a,b) => a.at.localeCompare(b.at));
    const latest = events[events.length - 1];
    const confirmed = [];
    let completedAt = '';
    let start = 0;
    let visible = false;
    const path = paths.get(task);
    for (const [index, event] of events.entries()) {
      if (event.kind !== latest.kind || event.stage === '中止' || event.visible === false) {
        visible = false;
        confirmed.length = 0;
        completedAt = '';
        start = index + 1;
        continue;
      }
      // A first opt-in can be newer than milestones entered retrospectively.
      if (event.visible !== undefined) visible = event.visible;
      if (CHECKS_.includes(event.stage)) continue;
      const previous = confirmed[confirmed.length - 1];
      const terminal = terminalStage_(event.kind, event.stage);
      if (previous && ((completedAt && !terminal) ||
          ['未着手', '受付'].includes(event.stage) ||
          (event.stage === '発送済み' && !['受付', '発送済み'].includes(previous.stage)))) {
        confirmed.length = 0;
        completedAt = '';
        start = index;
      }
      if (terminal && !completedAt) completedAt = event.at;
      confirmed.push(event);
    }
    if (inactive.has(task) && (!visible || !completedAt)) continue;
    if (['要確認', '要対応', '取得失敗'].includes(latest.stage)) task.review = true;
    if (!completedAt && ['要確認','要対応'].includes(latest.stage)) task.action = latest.stage;
    if (visible) {
      const custom = path?.kind === latest.kind && confirmed.every(e => e.position !== undefined);
      const present = event => {
        const {position, ...value} = event;
        if (custom && position !== undefined) value.stage = path.labels[position];
        return value;
      };
      const usable = custom ? confirmed : confirmed.filter(e => e.stage);
      const current = custom || latest.stage ? latest : usable[usable.length - 1];
      if (!current) { valid = false; continue; }
      task.progress = {...present(current), visible, confirmed: usable.slice(-10).map(present)};
      if (milestones && latest.kind === '配送' && usable.length) {
        const last = usable[usable.length - 1];
        const sequence = custom ? [...path.keys.keys()] : BASE_STEPS_.get('配送');
        const index = custom ? last.position : sequence.indexOf(last.stage);
        if (index >= 0) milestones.set(task, [sequence,index]);
      }
      if (custom) task.progress.steps = path.labels;
      if (completedAt) {
        task.progress.completedAt = completedAt;
        task.progress.history = events.slice(start).filter(e => custom || e.stage).slice(-10)
          .map(e => ({stage: present(e).stage, at: e.at}));
        if (inactive.has(task)) {
          delete task.review;
          completed.push(task);
        }
        else {
          task.nextAt = '';
          task.waiting = false;
        }
      }
    }
    else if (latest.stage === '中止') task.cancelled = true;
  }
  return valid;
}

// Send only relative ranks for uniquely matched active cards.
function attachCardOrder_(tasks, rows, byId) {
  if (rows?.[0]?.[0] !== 'タスク名' || rows[0][1] !== '表示順') return;
  const lookup = taskLookup_(tasks, byId);
  const ranks = new Map();
  for (const row of rows.slice(1)) {
    const [name,value] = row;
    const task = lookup(name,rowId_(rows,row,2));
    if (!task) continue;
    const raw = String(value ?? '').trim();
    const rank = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) ? Number(raw) : NaN;
    ranks.set(task, ranks.has(task) ? NaN : rank);
  }
  const levels = [...new Set([...ranks.values()].filter(Number.isFinite))].sort((a, b) => a - b);
  for (const [task, rank] of ranks) {
    if (Number.isFinite(rank)) task.order = levels.indexOf(rank);
  }
}

function safeReference_(url) {
  return !!url && url.length <= 2048 &&
    /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s\\\x00-\x1f]*)?$/i.test(url);
}

// Attach only display fields. IDs, sort keys and unmatched parent names stay on the server.
function attachMemos_(tasks, rows, now, byId) {
  const headers = ['メモID','紐づけ先タスク名','見出し','本文','表示期限（JST）','参照URL','状態','並び順'];
  if (!headers.every((name,i) => rows?.[0]?.[i] === name ||
      (i === 3 && rows[0][i] === '短い本文') || (i === 4 && rows[0][i] === '表示期限'))) return [];
  const seen = new Set();
  const pending = [];
  const lookup = taskLookup_(tasks, byId);
  for (const row of rows.slice(1)) {
    const [id, parent, heading, body, deadline, url, state, raw] = row.map(v => String(v ?? '').trim());
    if (state !== '表示' || !id || seen.has(id) || (!heading && !body)) continue;
    const memo = {heading:taskText_(heading), body:taskText_(body)};
    if (deadline) {
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(deadline)) continue;
      memo.deadline = taskTime_(deadline);
      if (!memo.deadline || Date.parse(memo.deadline) + 60000 <= now) continue;
    }
    if (safeReference_(url)) memo.url = url;
    seen.add(id);
    const order = raw && Number.isFinite(Number(raw)) ? Number(raw) : Infinity;
    pending.push({memo, task:lookup(parent,rowId_(rows,row,8)), order});
  }
  const standalone = [];
  for (const {memo,task} of pending.sort((a,b) => a.order - b.order)) {
    if (!task || !tasks.includes(task)) standalone.push(memo);
    else {
      if (!task.memos) task.memos = [];
      task.memos.push(memo);
    }
  }
  return standalone;
}

// Only the private link table can select a source. No URL is fetched as a web request.
function attachLinks_(tasks, rows, byId, now = Date.now()) {
  if (!['タスク名','表示名','URL','順番','集計'].every((v,i) => rows?.[0]?.[i] === v)) return;
  const lookup = taskLookup_(tasks, byId);
  const links = [];
  const sources = [];
  for (const row of rows.slice(1)) {
    const [name, label, url, raw, mode] = row.map(v => String(v ?? '').trim());
    const task = lookup(name,rowId_(rows,row,5));
    if (!task || !label || label.length > 80 || taskText_(label) !== label ||
        /[\r\n<>]/.test(label) || !safeReference_(url)) continue;
    const rank = /^\d{1,9}$/.test(raw) ? Number(raw) : Infinity;
    links.push({task, label, url, rank});
    if (mode === '月別集計') sources.push({task, url});
  }
  links.sort((a,b) => a.rank - b.rank);
  for (const {task, label, url} of links) {
    if (!task.links) task.links = [];
    if (!task.links.some(link => link.url === url)) task.links.push({label, url});
  }
  if (sources.length !== 1) return;
  const {task, url} = sources[0];
  const id = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]{10,})\/edit#gid=\d+$/.exec(url)?.[1];
  if (!id) return;
  task.monthly = [];
  task.billingCheckedAt = '';
  try {
    const result = Sheets.Spreadsheets.Values.batchGet(id, {
      ranges: ["'月別集計'!A3", "'月別集計'!C4", "'月別集計'!A6:H7", "'月別集計'!A9:H"],
      majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER'
    });
    const [period, check, headings, history] = result.valueRanges;
    const today = jstIso_(now).slice(0,10);
    const stamp = /^最終確認：(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d))?$/.exec(check.values?.[0]?.[0]);
    const checkedAt = stamp && taskTime_(stamp[1] + ' ' + (stamp[2] || '00:00'));
    const verified = checkedAt && Date.parse(checkedAt) <= now && stamp[1];
    // Only a timestamp records a successful check of both sources for the open month.
    if (verified && stamp[2]) task.billingCheckedAt = checkedAt;
    const coverage = /確認できたのは(\d{4})年(\d{1,2})月以降/.exec(period.values?.[0]?.[0]);
    const start = coverage && coverage[1] + '-' + coverage[2].padStart(2,'0');
    const [titles, header] = headings.values;
    if (header[0] !== '年月' || header[7]?.replace(/\s/g,'') !== '全体合計') return;
    const ready = verified && start && taskTime_(start + '-01 00:00');
    const months = new Map();
    for (const row of history.values || []) {
      const serial = row[0];
      if (!Number.isInteger(serial) || serial < 1 || serial > 100000) continue;
      const date = new Date((serial - 25569) * 86400000).toISOString();
      const month = date.slice(0,7);
      if (date.slice(8,10) !== '01' || month > today.slice(0,7)) continue;
      // Never add duplicate rows together or infer a zero from an empty or unverified month.
      const current = month === today.slice(0,7);
      const valid = ready && !months.has(month) && month >= start && (current
        ? task.billingCheckedAt.startsWith(month)
        : task.state === 'ok' && task.lastRunAt && month < verified.slice(0,7) && month < task.lastRunAt.slice(0,7));
      const entry = valid ? monthSummary_(month, row, titles, header) : {month};
      if (current && entry.total !== undefined) entry.interim = true;
      months.set(month, entry);
    }
    task.monthly = [...months.values()].sort((a,b) => b.month.localeCompare(a.month));
  } catch (_) {
    dashboardLog_('BILLING_READ_FAILED');
    // Preserve links and let the card report the missing summary.
  }
}

function monthSummary_(month, row, titles, header) {
  if (!Number.isSafeInteger(row[7])) return {month};
  const summary = {month, total:row[7]};
  const games = [1,4].map(i => ({name:titles[i], total:row[i+2]}));
  if (games.every(g => Number.isSafeInteger(g.total))) {
    if (games[0].total + games[1].total !== summary.total) return {month};
    if (games[0].name !== games[1].name && games.every((g,i) => typeof g.name === 'string' &&
        g.name && g.name.length <= 32 && taskText_(g.name) === g.name && header[3*i+3] === g.name + '合計')) {
      summary.games = games;
    }
  }
  if ([1,4].every(i => header[i] === 'Apple' && header[i+1] === 'Google Play' &&
      Number.isSafeInteger(row[i]) && Number.isSafeInteger(row[i+1]) && row[i]+row[i+1] === row[i+2])) {
    summary.apple = row[1] + row[4];
    summary.google = row[2] + row[5];
  }
  return summary;
}

// One private, fixed table. Blanks and duplicate periods never imply a confirmed zero.
function attachMonthlyResults_(tasks, rows, now = Date.now(), shoppingId = '') {
  if (rows?.[0]?.[0] !== 'タスク名' || rows[1]?.[0] !== '対象月' ||
      rows[1]?.[1] !== '報告額（円）' || rows[1]?.[2] !== '集計状態') return;
  const matches = tasks.filter(t => t.title === rows[0][1]);
  if (matches.length !== 1 || matches[0].monthly) return;
  const first = jstIso_(now).slice(0,7) + '-01T00:00:00Z';
  const last = new Date(Date.parse(first) - 86400000).toISOString().slice(0,7);
  const results = new Map();
  for (const [period, raw, state] of rows.slice(2)) {
    const month = String(period ?? '').trim();
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > last) continue;
    const amount = String(raw ?? '').trim();
    const total = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(amount) ? Number(amount.replace(/,/g,'')) : NaN;
    const entry = {month};
    if (!results.has(month) && Number.isSafeInteger(total) && ['確定','確認できた分'].includes(state)) {
      entry.total = total;
      if (state === '確認できた分') entry.partial = true;
    }
    results.set(month, entry);
  }
  if (!results.has(last)) results.set(last, {month:last});
  if (/^[\w-]{10,}$/.test(shoppingId)) {
    try {
      const read = ranges => Sheets.Spreadsheets.Values.batchGet(shoppingId, {
        ranges,
        majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE'
      }).valueRanges;
      const totals = ["'月別集計'!B6:G", "'月別集計'!I6:J"];
      let ranges;
      try {
        ranges = read([...totals, "'注文明細'!C6:D", "'注文明細'!I6:I"]);
      } catch (_) {
        ranges = read(totals);
      }
      const purchases = shoppingMonths_(ranges[0].values, ranges[1].values, first.slice(0,7));
      attachShopTotals_(purchases, ranges[2]?.values, ranges[3]?.values);
      for (const [month, entry] of purchases) {
        if (entry.gross !== undefined || !Number.isSafeInteger(results.get(month)?.total)) {
          results.set(month, entry);
        }
      }
    } catch (_) {
      dashboardLog_('SHOPPING_READ_FAILED');
      // Keep the original monthly reports when the optional summary is unavailable.
    }
  }
  matches[0].monthly = [...results.values()].sort((a,b) => b.month.localeCompare(a.month));
}

// Never return individual payments. Reconcile each month's shop totals with its summary.
function attachShopTotals_(months, shops, net) {
  if (shops?.[0]?.[0] !== '対象月' || shops[0][1] !== 'ショップ' || net?.[0]?.[0] !== '差引後の集計額（円）') return;
  const grouped = new Map();
  for (let i = 1; i < shops.length; i++) {
    const [month, raw] = shops[i];
    if (months.get(month)?.gross === undefined || grouped.get(month) === null) continue;
    const name = typeof raw === 'string' ? raw.trim() : '';
    const amount = net[i]?.[0];
    if (!name || name.length > 60 || /[<>\r\n@]|^=/.test(name) || taskText_(name) !== name ||
        !Number.isSafeInteger(amount)) {
      grouped.set(month, null);
      continue;
    }
    if (!grouped.has(month)) grouped.set(month, new Map());
    const totals = grouped.get(month);
    totals.set(name, (totals.get(name) || 0) + amount);
  }
  for (const [month, totals] of grouped) {
    if (!totals) continue;
    const entry = months.get(month);
    const sites = Array.from(totals, ([name, total]) => ({name, total}));
    if (sites.every(site => Number.isSafeInteger(site.total)) &&
        sites.reduce((sum, site) => sum + site.total, 0) === entry.total) {
      entry.sites = sites.sort((a,b) => b.total - a.total);
    }
  }
}

// Only the summary's own amounts are shown. Never derive a missing deduction or total.
function shoppingMonths_(amounts, reports, current) {
  const months = new Map();
  const schema = ['対象月','ポイント前合計（円）','利用ポイント（円）','商品券等（円）','返金（円）','差引後合計（円）'];
  if (!schema.every((header,i) => amounts?.[0]?.[i] === header) ||
      reports?.[0]?.[0] !== '当時の報告額（円）' || reports[0][1] !== '集計状態') return months;
  const seen = new Set();
  for (let i = 1; i < amounts.length; i++) {
    const [month, gross, points, vouchers, refunds, total] = amounts[i];
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > current) continue;
    if (seen.has(month)) {
      months.delete(month);
      continue;
    }
    seen.add(month);
    const [reported, rawState] = reports[i] || [];
    const suffix = '（概算を含む）';
    const estimated = typeof rawState === 'string' && rawState.endsWith(suffix);
    const state = estimated ? rawState.slice(0,-suffix.length) : rawState;
    if (!['確定','メール確認分','確認できた分','月途中','月途中の確認分'].includes(state)) continue;
    const entry = {month};
    if (estimated) entry.estimated = true;
    if (month === current || state.startsWith('月途中')) entry.interim = true;
    if (state === '確認できた分') entry.partial = true;
    if (month >= '2025-01' && [gross, points, vouchers, refunds, total].every(Number.isSafeInteger) &&
        [points, vouchers, refunds].every(value => value >= 0) && gross - points - vouchers - refunds === total) {
      months.set(month, {...entry, gross, points, vouchers, refunds, total});
    } else if (Number.isSafeInteger(reported)) {
      months.set(month, {...entry, total:reported, reported:true});
    }
  }
  return months;
}

// A separate HMAC domain prevents guessing small amounts from browser storage.
function comparisonFields_(tasks, milestones, hasLinks, now, secret) {
  const month = jstIso_(now).slice(0,7);
  for (const task of tasks) {
    if (!task.key) continue;
    const digest = (...values) => signPagesValue_(['dashboard-compare-v1',task.key,...values], {secret});
    const fields = {};
    if (milestones.has(task)) {
      const [sequence,index] = milestones.get(task);
      const steps = sequence.slice(0,index + 1).map(step => digest('step',step));
      fields.stage = steps.pop();
      fields.earlier = steps;
    }
    const entry = task.monthly?.find(m => m.month === month && m.interim && !m.reported);
    if (Number.isSafeInteger(entry?.total)) {
      fields.period = digest('month',month);
      fields.amount = digest('amount',month,entry.total);
    }
    if (hasLinks) fields.links = (task.links || []).map(link => digest('link',link.url));
    task.comparison = fields;
  }
}

function cardKey_(id) {
  return hexBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    'dot-card-v1:' + id, Utilities.Charset.UTF_8));
}

// A3 is returned alone for pin saves and after A2 for dashboard reads.
function activeTaskCount_(cell) {
  const match = /^稼働中\s*(\d+)件/.exec(cell || '');
  return match ? Number(match[1]) : null;
}

function readDashboard_({sheetId, ranges, shoppingId}, secret, now = Date.now()) {
  const expected = [['状態'], ['タスク名', '実行時刻・頻度', '次回実行予定（JST）', '最終起動記録（JST）'],
    ['直近実行結果'], ['結果確認日時（JST）']];
  const fetchRows = extra => Sheets.Spreadsheets.Values.batchGet(sheetId, {
    ranges: ranges.concat(extra, "'タスク一覧'!J6:J"), majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE'
  });
  const progressRanges = ["'進捗記録'!A4:I", "'段階設定'!A4:G"];
  const cardRanges = [...progressRanges, "'カード設定'!A4:C"];
  const linkRanges = [...cardRanges, "'関連リンク'!A4:F"];
  const monthlyRanges = [...linkRanges, "'月次結果'!A3:C"];
  let result;
  for (const extra of [[...monthlyRanges, "'ダッシュボードメモ'!A1:I"], monthlyRanges, linkRanges, cardRanges, progressRanges, ["'進捗記録'!A4:G"]]) {
    try {
      result = fetchRows(extra);
      break;
    } catch (_) {
      // Legacy sheets may not have every optional tab.
    }
  }
  const idRows = result?.valueRanges?.pop()?.values || [];
  if (![2, 3, 4, 5, 6, 7].includes(result?.valueRanges?.length - expected.length)) throw new Error('Unexpected response');
  const meta = result.valueRanges[expected.length].values;
  const reflectedAt = taskTime_(String(meta?.[0]?.[0] || '').split(' 時点')[0]);
  const count = activeTaskCount_(meta?.[1]?.[0]);
  if (!reflectedAt || count === null) throw new Error('Missing snapshot');
  const groups = result.valueRanges.slice(0, expected.length).map((part, i) => {
    const values = part.values || [];
    if (!expected[i].every((key, j) => values[0]?.[j] === key)) {
      dashboardLog_('TASK_HEADER_INVALID');
      throw new Error('Unexpected header');
    }
    return values;
  });
  const tasks = [];
  const byId = new Map();
  const [status, plan, results, times] = groups;
  let regularSkipped = 0;
  for (let i = 1; i < status.length; i++) {
    if (taskText_(status[i]?.[0]) !== '有効') continue;
    const [rawTitle, rawFrequency, next, last] = plan[i] || [];
    const title = taskText_(rawTitle);
    const frequency = taskText_(rawFrequency);
    const label = taskText_(results[i]?.[0]);
    const checkedAt = taskTime_(times[i]?.[0]);
    const nextAt = taskTime_(next);
    const lastRunAt = taskTime_(last);
    const waiting = !next && /Gmail|メール受信/i.test(frequency || '');
    if (!title || !frequency || !label || !checkedAt || (next && !nextAt && !['不明','未定','—','-'].includes(next)) ||
        (last && !lastRunAt)) {
      regularSkipped++;
      const missing = String(idRows[i]?.[0] ?? '').trim();
      if (missing) byId.set(missing,null);
      continue;
    }
    const state = taskState_(label);
    const recurring = /毎[日週月年時朝晩夜]|平日|曜日|定期|[0-9]+(?:分|時間|日|週|か月)ごと/.test(frequency);
    tasks.push({title, frequency, ...(recurring ? {recurring:true} : {}), state, label, waiting, nextAt, lastRunAt, checkedAt,
      review: state === 'failed' || state === 'unverified' ||
        (state === 'not_run' && label !== '未実行（予定前）')});
    const id = String(idRows[i]?.[0] ?? '').trim();
    if (id) byId.set(id, byId.has(id) ? null : tasks[tasks.length - 1]);
  }
  if (tasks.length + regularSkipped !== count) {
    dashboardLog_('TASK_COUNT_MISMATCH');
    throw new Error('Incomplete list');
  }
  for (const [id, task] of byId) {
    if (task) task.key = cardKey_(id);
  }
  const completed = [];
  const milestones = new Map();
  const progressComplete = attachProgress_(tasks, result.valueRanges[expected.length + 1].values,
    result.valueRanges[expected.length + 2]?.values, completed, byId, milestones);
  completed.sort((a, b) => b.progress.completedAt.localeCompare(a.progress.completedAt));
  attachCardOrder_([...tasks, ...completed], result.valueRanges[expected.length + 3]?.values, byId);
  const linkRows = result.valueRanges[expected.length + 4]?.values;
  attachLinks_([...tasks, ...completed], linkRows, byId, now);
  attachMonthlyResults_(tasks, result.valueRanges[expected.length + 5]?.values, now, shoppingId);
  const memos = attachMemos_(tasks, result.valueRanges[expected.length + 6]?.values, now, byId);
  const hasLinks = ['タスク名','表示名','URL','順番','集計'].every((v,i) => linkRows?.[0]?.[i] === v);
  if (secret) comparisonFields_(tasks, progressComplete ? milestones : new Map(), hasLinks, now, secret);
  tasks.sort((a, b) => Number(b.review) - Number(a.review) ||
    (Date.parse(a.nextAt) || Infinity) - (Date.parse(b.nextAt) || Infinity));
  return {tasks, completed, memos, reflectedAt, regularSkipped, fetchedAt: new Date(now).toISOString(), progressComplete};
}
