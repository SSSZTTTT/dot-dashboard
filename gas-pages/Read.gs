// Only fixed dashboard ranges are read. Never accept a range or file ID from the browser.
function sheetConfig_(properties) {
  const sheetId = (properties.getProperty('DOT_TASKS_SHEET_ID') || '').trim();
  if (!/^[\w-]{10,}$/.test(sheetId)) return null;
  const ranges = ['A6:A', 'C6:F', 'K6:K', 'M6:M', 'A2:A3'].map(part => "'タスク一覧'!" + part);
  return {sheetId, ranges};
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
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|[A-Za-z0-9_-]{30,}|(?:\d[ -]?){8,}/gi, '（非表示）');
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
const CHECKS_ = ['保留', '要確認', '更新なし', '取得失敗', '中止'];

// Validate each task independently. Keys and aliases stay on the server.
function taskPaths_(rows) {
  const paths = new Map();
  const header = ['タスク名', '区分', '順番', '段階キー', '表示名', '対応する進捗'];
  if (!header.every((name, i) => rows?.[0]?.[i] === name)) return paths;
  const groups = new Map();
  for (const row of rows.slice(1)) {
    const [name, kind, order, key, label, raw = ''] = row.map(v => String(v ?? '').trim());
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

function attachProgress_(tasks, rows, definitions, completed = []) {
  const header = ['タスク名', '区分', '進捗', '記録日時（JST）', '完了数（任意）', '総数（任意）', 'バー表示'];
  if (!header.every((key, i) => rows?.[0]?.[i] === key)) return false;
  const paths = taskPaths_(definitions);
  const withKeys = rows[0][7] === '段階キー';
  let valid = true;
  const history = new Map();
  const byName = new Map();
  for (const task of tasks) byName.set(task.title, byName.has(task.title) ? null : task);
  // Only opted-in names can survive removal from the active list. Never read the archive.
  const inactive = new Set();
  for (const row of rows.slice(1)) {
    const name = String(row[0] ?? '').trim();
    if (name && !byName.has(name) && name === taskText_(name) && row[6] === '表示') {
      const task = {title: name};
      inactive.add(task);
      byName.set(name, task);
    }
  }
  for (const row of rows.slice(1)) {
    if (!row.some(v => String(v ?? '').trim())) continue;
    const [name, kind, stage, stamp, done = '', total = '', decision = '', key = ''] = row.map(v => String(v ?? '').trim());
    if (!byName.has(name) && name) continue; // archived task
    const task = byName.get(name);
    const at = taskTime_(stamp);
    const counted = done !== '' || total !== '';
    const path = paths.get(name);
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
    const path = paths.get(task.title);
    for (const [index, event] of events.entries()) {
      if (event.kind !== latest.kind || event.stage === '中止') {
        visible = false;
        confirmed.length = 0;
        completedAt = '';
        start = index + 1;
        continue;
      }
      if (event.visible !== undefined) visible = event.visible;
      // A first opt-in can be newer than milestones entered retrospectively.
      if (event.visible === false) {
        confirmed.length = 0;
        completedAt = '';
        start = index + 1;
        continue;
      }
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
    if (['要確認', '取得失敗'].includes(latest.stage)) task.review = true;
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
      if (custom) task.progress.steps = path.labels;
      if (completedAt) {
        task.progress.completedAt = completedAt;
        task.progress.history = events.slice(start).filter(e => custom || e.stage).slice(-10)
          .map(e => ({stage: present(e).stage, at: e.at}));
        if (inactive.has(task)) completed.push({title: task.title, progress: task.progress});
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
function attachCardOrder_(tasks, rows) {
  if (rows?.[0]?.[0] !== 'タスク名' || rows[0][1] !== '表示順') return;
  const unique = new Map();
  for (const task of tasks) unique.set(task.title, unique.has(task.title) ? null : task);
  const ranks = new Map();
  for (const [name, value] of rows.slice(1)) {
    const task = unique.get(String(name ?? '').trim());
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

function readDashboard_({sheetId, ranges}) {
  const expected = [['状態'], ['タスク名', '実行時刻・頻度', '次回実行予定（JST）', '最終起動記録（JST）'],
    ['直近実行結果'], ['結果確認日時（JST）']];
  const fetchRows = extra => Sheets.Spreadsheets.Values.batchGet(sheetId, {
    ranges: ranges.concat(extra), majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE'
  });
  const progressRanges = ["'進捗記録'!A4:H", "'段階設定'!A4:F"];
  let result;
  try {
    result = fetchRows([...progressRanges, "'カード設定'!A4:B"]);
  } catch (_) {
    // Older workbooks can lack one or both optional tabs.
    try {
      result = fetchRows(progressRanges);
    } catch (_) {
      result = fetchRows(["'進捗記録'!A4:G"]);
    }
  }
  if (![2, 3, 4].includes(result.valueRanges?.length - expected.length)) throw new Error('Unexpected response');
  const meta = result.valueRanges[expected.length].values;
  const reflectedAt = taskTime_(String(meta?.[0]?.[0] || '').split(' 時点')[0]);
  const count = /^稼働中\s*(\d+)件/.exec(meta?.[1]?.[0] || '');
  if (!reflectedAt || !count) throw new Error('Missing snapshot');
  const groups = result.valueRanges.slice(0, expected.length).map((part, i) => {
    const values = part.values || [];
    if (!expected[i].every((key, j) => values[0]?.[j] === key)) throw new Error('Unexpected header');
    return values;
  });
  const tasks = [];
  const [status, plan, results, times] = groups;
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
        (last && !lastRunAt)) throw new Error('Incomplete task');
    const state = taskState_(label);
    tasks.push({title, frequency, state, label, waiting, nextAt, lastRunAt, checkedAt,
      review: state === 'failed' || state === 'unverified' ||
        (state === 'not_run' && label !== '未実行（予定前）')});
  }
  if (tasks.length !== Number(count[1])) throw new Error('Incomplete list');
  const completed = [];
  const progressComplete = attachProgress_(tasks, result.valueRanges[expected.length + 1].values,
    result.valueRanges[expected.length + 2]?.values, completed);
  completed.sort((a, b) => b.progress.completedAt.localeCompare(a.progress.completedAt));
  attachCardOrder_([...tasks, ...completed], result.valueRanges[expected.length + 3]?.values);
  tasks.sort((a, b) => Number(b.review) - Number(a.review) ||
    (Date.parse(a.nextAt) || Infinity) - (Date.parse(b.nextAt) || Infinity));
  return {tasks, completed, reflectedAt, fetchedAt: new Date().toISOString(), progressComplete};
}
