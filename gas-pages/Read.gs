// Only the active task list is read. Never accept a range or file ID from the browser.
function sheetConfig_(properties) {
  const sheetId = (properties.getProperty('DOT_TASKS_SHEET_ID') || '').trim();
  if (!/^[\w-]{10,}$/.test(sheetId)) return null;
  const ranges = ['A6:A', 'C6:F', 'K6:K', 'M6:M', 'A2:A3'].map(part => "'タスク一覧'!" + part);
  return {sheetId, ranges};
}

function taskTime_(raw) {
  if (!raw || raw === '—' || raw === '-') return '';
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?(?: JST)?$/.exec(raw);
  if (!match) return '';
  const [, y, m, d, h, min] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, h, min));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d || h > 23 || min > 59) return '';
  return date.toISOString().slice(0, 16) + ':00+09:00';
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

// Join optional milestones by exact, unique task name. Only allowlisted fields leave GAS.
function attachProgress_(tasks, rows) {
  const header = ['タスク名', '区分', '進捗', '記録日時（JST）', '完了数（任意）', '総数（任意）', 'バー表示'];
  if (!header.every((key, i) => rows?.[0]?.[i] === key)) return false;
  const paths = new Map([
    ['配送', ['受付', '発送済み', '輸送中', '国際輸送', '日本到着', '通関中', '通関完了', '国内配送', '配達中', '配達完了']],
    ['作業', ['未着手', '進行中', '確認待ち', '完了']]
  ]);
  let valid = true;
  const history = new Map();
  const byName = new Map();
  for (const task of tasks) byName.set(task.title, byName.has(task.title) ? null : task);
  for (const row of rows.slice(1)) {
    if (!row.some(v => String(v ?? '').trim())) continue;
    const [name, kind, stage, stamp, done = '', total = '', decision = ''] = row.map(v => String(v ?? '').trim());
    if (!byName.has(name) && name) continue; // archived task
    const task = byName.get(name);
    const at = taskTime_(stamp);
    const counted = done !== '' || total !== '';
    const confirmed = paths.get(kind)?.includes(stage);
    if (!task || !at || !paths.has(kind) ||
        !(confirmed || ['保留', '要確認', '更新なし', '取得失敗', '中止'].includes(stage)) ||
        (counted && (kind !== '作業' || !confirmed || !/^\d{1,7}$/.test(done) ||
          !/^[1-9]\d{0,6}$/.test(total) || +done > +total))) {
      valid = false;
      continue;
    }
    const progress = {kind, stage, at};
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
    let visible = false;
    for (const event of events) {
      if (event.kind !== latest.kind || event.stage === '中止') {
        visible = false;
        confirmed.length = 0;
        continue;
      }
      if (event.visible !== undefined) visible = event.visible;
      if (!visible) { confirmed.length = 0; continue; }
      if (!paths.get(event.kind).includes(event.stage)) continue;
      const previous = confirmed[confirmed.length - 1];
      if (previous && (['完了', '配達完了'].includes(previous.stage) ||
          ['未着手', '受付', '発送済み'].includes(event.stage))) confirmed.length = 0;
      confirmed.push(event);
    }
    if (['要確認', '取得失敗'].includes(latest.stage)) task.review = true;
    if (visible) task.progress = {...latest, visible, confirmed: confirmed.slice(-10)};
    else if (latest.stage === '中止') task.cancelled = true;
  }
  return valid;
}

function readDashboard_({sheetId, ranges}) {
  const expected = [['状態'], ['タスク名', '実行時刻・頻度', '次回実行予定（JST）', '最終起動記録（JST）'],
    ['直近実行結果'], ['結果確認日時（JST）']];
  const result = Sheets.Spreadsheets.Values.batchGet(sheetId, {
    ranges: ranges.concat("'進捗記録'!A4:G"), majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE'
  });
  if (result.valueRanges?.length !== expected.length + 2) throw new Error('Unexpected response');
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
  const progressComplete = attachProgress_(tasks, result.valueRanges[expected.length + 1].values);
  tasks.sort((a, b) => Number(b.review) - Number(a.review) ||
    (Date.parse(a.nextAt) || Infinity) - (Date.parse(b.nextAt) || Infinity));
  return {tasks, reflectedAt, fetchedAt: new Date().toISOString(), progressComplete};
}
