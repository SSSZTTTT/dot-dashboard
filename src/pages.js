const messages = {
  AUTH_REQUIRED: '本人確認ができませんでした。専用の Google アカウントで開いてください。',
  UNCONFIGURED: '本人用ダッシュボードの接続設定が完了していません。',
  READ_FAILED: '読み込みに失敗しました。ページを開き直してください。'
};
const dateFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const message = document.getElementById('message');
const dashboard = document.getElementById('dashboard');
function element(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}
function unavailable(code) {
  dashboard.hidden = true;
  message.textContent = messages[code] || messages.READ_FAILED;
}
const login = document.getElementById('login');
const clear = document.getElementById('clear');
const refresh = document.getElementById('refresh');
const filters = document.getElementById('filters');
const filterSelect = document.getElementById('filterSelect');
let filter = 'all';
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
const todayBox = document.getElementById('today');
const regularStatus = document.getElementById('regularStatus');
const dashboardSnapshot = createDashboardSnapshot({validSession, dateFormatter});
let updateToday;
function resetView(refreshing = false) {
  if (!refreshing) dashboardSnapshot.clear();
  updateToday = undefined;
  todayBox.replaceChildren();
  regularStatus.textContent = '';
  personal.oncancel = personal.onclose = null;
  personal.close();
  personal.replaceChildren();
  addTask.hidden = true;
  addTask.onclick = null;
  taskStatus.textContent = '';
  clearPinView();
  cardSizes?.disconnect();
  clearTimeout(expiryTimer);
  dashboard.hidden = true;
  clear.hidden = true;
  refresh.hidden = true;
  filters.replaceChildren();
  filterSelect.replaceChildren();
  filterSelect.onchange = null;
  document.getElementById('tasks').replaceChildren();
}

const workSteps = ['未着手', '進行中', '確認待ち', '完了'];
function deliverySteps(confirmed) {
  const steps = [['受付'], ['発送', '発送済み'], ['輸送', '輸送中', '国際輸送']];
  if (confirmed.some(e => ['国際輸送', '日本到着', '通関中', '通関完了'].includes(e.stage))) {
    steps.push(['到着・通関', '日本到着', '通関中', '通関完了']);
  }
  return [...steps, ['配達', '国内配送', '配達中'], ['完了', '配達完了']];
}

// The line shows position in the process. Only recorded milestones get a solid dot.
function milestoneBar(delivery, confirmed, configured) {
  const custom = Array.isArray(configured) && configured.length >= 2 && configured.length <= 10 &&
    configured.every(label => typeof label === 'string' && label.trim() && [...label].length <= 12) &&
    new Set(configured).size === configured.length && confirmed.every(e => configured.includes(e.stage));
  const steps = custom ? configured.map(label => [label]) :
    delivery ? deliverySteps(confirmed) : workSteps.map(label => [label]);
  const current = confirmed[confirmed.length - 1]?.stage;
  const index = steps.findIndex(step => step.includes(current));
  const bar = element('div');
  bar.className = 'meter milestones';
  if (steps.length >= 7) bar.classList.add('dense');
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', (delivery ? '配送' : '作業') + 'の進捗　' +
    (index < 0 ? '段階は未確認' : current) + '。' + steps.map(step => step[0]).join('、'));
  bar.style.setProperty('--stops', steps.length);
  const rail = element('span');
  rail.className = 'rail';
  if (index >= 0) {
    const fill = element('span');
    fill.className = 'fill';
    fill.style.width = (index * 100 / (steps.length - 1)) + '%';
    rail.append(fill);
  }
  bar.append(rail);
  steps.forEach((step, i) => {
    const stop = element('span');
    stop.className = 'stop';
    if (i === index) stop.classList.add('current');
    else if (confirmed.some(event => step.includes(event.stage))) stop.classList.add('recorded');
    stop.append(element('i'), element('span', step[0]));
    bar.append(stop);
  });
  return bar;
}
const icons = {
  pushpin: 'M14 3l7 7-3 1-4 4-1 5-9-9 5-1 4-4zM8.5 15.5 3 21',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  chev: 'M6 9l6 6 6-6',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  work: 'M4 4h16v16H4zM8 12l3 3 5-6'
};
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', key);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[key]);
  svg.append(path);
  return svg;
}
function timestamp(value) {
  const full = dateFormatter.format(new Date(value));
  const time = element('time', full.slice(5));
  time.dateTime = value;
  time.title = full + ' JST';
  time.setAttribute('aria-label', time.title);
  return time;
}
function progressView(record, summary, info) {
  const {kind, stage, confirmed} = record;
  const latest = confirmed[confirmed.length - 1];
  const delivery = kind === '配送';
  // A later check can leave the last confirmed milestone and its timestamp unchanged.
  const line = element('div');
  line.className = 'stage';
  line.append(icon(delivery ? 'box' : 'work'), element('span', delivery ? '到達段階' : '作業段階'),
    element('strong', latest?.stage || '未確認'));
  if (!latest) line.classList.add('unknown');
  const counted = !delivery && latest && Number.isInteger(latest.total) && latest.total > 0 &&
    Number.isInteger(latest.done) && latest.done >= 0 && latest.done <= latest.total;
  if (counted) line.append(element('span', latest.done + ' / ' + latest.total));
  summary.append(line);
  if (counted) {
    const meter = element('div');
    meter.className = 'meter';
    const bar = element('progress');
    bar.max = latest.total;
    bar.value = latest.done;
    bar.setAttribute('aria-label', '完了数');
    meter.append(bar);
    summary.append(meter);
  }
  if (!counted || record.steps) summary.append(milestoneBar(delivery, confirmed, record.steps));
  const check = element('div');
  check.className = 'check';
  const outcome = latest && latest.stage === stage ? '段階を確認' : stage || '未確認';
  const result = element('strong', outcome);
  if (['取得失敗','要確認','要対応'].includes(stage)) result.className = 'warning';
  check.append(element('span', '直近の確認'), result);
  summary.append(check);
  if (counted && !record.steps) {
    const path = element('ol');
    path.className = 'path';
    workSteps.forEach(label => {
      const step = element('li', label);
      if (label === latest.stage) step.className = 'current';
      path.append(step);
    });
    info.append(path);
  }
  const log = element('ol');
  log.className = 'log';
  // A capped history can omit the last milestone after repeated checks.
  const entries = [...(record.history || confirmed)];
  for (const event of [latest,record]) {
    if (event && !entries.some(e=>e.at===event.at && e.stage===event.stage)) entries.push(event);
  }
  entries.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  for (const event of entries) {
    const entry = element('li');
    entry.append(element('span', event.stage), timestamp(event.at));
    log.append(entry);
  }
  info.append(log);
}
const completionWindow = 72 * 60 * 60 * 1000;
const spendingView = createSpendingView({element, icon, timestamp});
function eventSection(events) {
  if (events === undefined || (events && !events.items.length && !events.incomplete)) return;
  const section = element('section');
  section.id = 'events';
  section.setAttribute('aria-label','アークナイツ · 開催期間');
  if (!events || events.incomplete) {
    section.append(element('p',events ? '一部のイベントを読み取れません。' : 'イベントを取得できません。'));
  }
  const hour = 3600000;
  const entries = (events?.items || []).map(event=>{
    const start=Date.parse(event.start), end=Date.parse(event.end);
    const card=element('details'), summary=element('summary');
    const title=element('b',event.name), time=timestamp(event.end);
    time.append('終了');
    const bar=element('progress'), remaining=element('span');
    bar.setAttribute('aria-label','開催期間の経過率');
    bar.max=end-start;
    summary.append(title,time,bar,remaining);
    const info=element('div');
    info.className='info';
    for (const [label,value] of [['開始',start],['終了',end],['更新',Date.parse(event.updated)]]) {
      info.append(element('div',label+'　'+dateFormatter.format(value)+' JST'));
    }
    const link=event.url && externalLink({url:event.url,label:'カレンダーで詳細を見る'});
    if (link) {
      const links=element('div');
      links.className='related';
      links.append(link);
      info.append(links);
    }
    card.append(summary,info);
    return {start,end,card,bar,remaining};
  }).sort((a,b)=>a.end-b.end);
  for (const entry of entries) section.append(entry.card);
  const scaleKey='dot-dashboard.event-scale.v1';
  let mode='shared';
  try { if (localStorage.getItem(scaleKey)==='full') mode='full'; } catch (_) {}
  const controls=element('div');
  controls.className='event-scale';
  controls.setAttribute('role','group');
  controls.setAttribute('aria-label','開催期間バーの縮尺');
  for (const [value,label] of [['shared','共通縮尺'],['full','全幅']]) {
    const button=element('button',label);
    button.type='button';
    button.value=value;
    button.addEventListener('click',()=>{
      mode=value;
      try { localStorage.setItem(scaleKey,mode); } catch (_) {}
      expireBars();
    });
    controls.append(button);
  }
  section.append(controls);
  summaryViews.set(section,now=>{
    let next=Infinity, longest=0;
    for (const {start,end,card,bar,remaining} of entries) {
      card.hidden=now<start || now>=end;
      if (now<start) next=Math.min(next,start);
      if (card.hidden) continue;
      longest=Math.max(longest,end-start);
      const left=end-now;
      const tone=left<=24*hour ? 'red' : left<=48*hour ? 'yellow' : '';
      card.dataset.tone=tone;
      bar.value=now-start;
      const hours=Math.ceil(left/hour);
      remaining.textContent='残り'+(left<=hour ? Math.ceil(left/60000)+'分' :
        (hours>=24 ? Math.floor(hours/24)+'日' : '')+(hours%24 ? hours%24+'時間' : ''));
      // Count down from the actual end, including the 48h / 24h boundaries.
      const step=left<=hour ? 60000 : hour;
      next=Math.min(next,end-(Math.ceil(left/step)-1)*step);
    }
    controls.hidden=!longest;
    section.hidden=!longest && !events?.incomplete && !!events;
    for (const button of controls.children) button.setAttribute('aria-pressed',String(mode===button.value));
    for (const {card,bar} of entries) {
      if (card.hidden) continue;
      // Only the track changes size. The native progress value stays relative to its own period.
      bar.style.width=mode==='shared' ? (100*bar.max/longest)+'%' : '100%';
    }
    return next;
  });
  return section;
}

let expiryTimer;
// A local one-shot timer removes only the summary visuals, preserving open details.
function expireBars() {
  clearTimeout(expiryTimer);
  let nearest = Infinity;
  const now = Date.now();
  for (const summary of document.querySelectorAll('#tasks summary[data-until]')) {
    const until = Number(summary.dataset.until);
    if (until > now) {
      nearest = Math.min(nearest, until);
      continue;
    }
    summary.querySelectorAll('.stage,.meter,.check').forEach(node => node.remove());
    delete summary.dataset.until;
  }
  for (const balance of document.querySelectorAll('#tasks .balance')) {
    nearest = Math.min(nearest, spendingView.showCurrentBalance(balance, now));
  }
  for (const memo of document.querySelectorAll('#tasks [data-memo-until]')) {
    const until = Number(memo.dataset.memoUntil);
    if (until > now) nearest = Math.min(nearest, until);
    else memo.remove();
  }
  const section = document.getElementById('memos');
  if (section && !section.querySelector('.memo')) section.remove();
  const highlights = document.querySelector('#tasks .highlights');
  if (highlights) nearest = Math.min(nearest, summaryViews.get(highlights)(now));
  const events = document.getElementById('events');
  if (events) nearest = Math.min(nearest, summaryViews.get(events)(now));
  if (updateToday) nearest = Math.min(nearest,updateToday(now));
  if (Number.isFinite(nearest)) expiryTimer = setTimeout(expireBars, Math.min(nearest - now, 2147483647));
}
document.addEventListener('visibilitychange', expireBars);
window.addEventListener('pageshow', expireBars);

function card(row, heading = row.title, spending = false) {
  const item = element('li');
  const details = element('details');
  const summary = element('summary');
  const line = element('div');
  line.className = 'statusline';
  const tracked = row.progress?.visible === true;
  const completedAt = tracked ? Date.parse(row.progress.completedAt) : NaN;
  const finished = Number.isFinite(completedAt);
  const stopped = isStopped(row);
  const cancelled = row.cancelled || row.state==='cancelled' || row.label==='中止';
  const label = stopped ? (cancelled ? '中止' : '停止') : row.label;
  const status = element('span', tracked && !stopped ? '実行 · ' + label : label);
  status.className = 'state';
  const reviewRun = needsReview(row) && !(tracked && ['ok', 'unchanged'].includes(row.state));
  status.dataset.tone = row.state === 'failed' ? 'bad' : reviewRun ? 'warn' :
    row.state === 'not_run' ? 'idle' : 'good';
  status.hidden = !finished && !stopped && row.state === 'ok' && ['正常','成功'].includes(row.label);
  line.append(element('h3', heading), status, icon('chev'));
  const info = element('div');
  info.className = 'info';
  summary.append(line);
  if (Array.isArray(row.monthly)) {
    spendingView.appendMonthly(row, {summary, info, status, spending, finished});
  }
  if (finished) {
    status.textContent = '完了';
    status.dataset.tone = 'done';
    summary.dataset.until = completedAt + completionWindow;
    const stamp = element('p');
    stamp.append(element('span', '完了確認'), timestamp(row.progress.completedAt));
    info.append(stamp);
  } else if (!stopped && row.waiting) {
    const waiting = element('div');
    waiting.className = 'next';
    waiting.append(icon('mail'),'待機中（メール受信時）');
    summary.append(waiting);
  }
  if (stopped && row.label && row.label!==label) info.append(element('p','直近の結果 '+row.label));
  if (row.frequency) {
    const frequency = element('p');
    frequency.append(element('span', row.waiting ? '起動方式' : '実行頻度'), element('span', row.frequency));
    info.append(frequency);
  }
  if (tracked) progressView(row.progress, summary, info);
  for (const memo of row.memos || []) appendMemo(info, memo, summary);
  if (!finished || row.checkedAt) info.append(runTimeline(row, tracked, finished));
  appendRelated(info, row);
  details.append(summary, info);
  item.append(details);
  return item;
}
function externalLink(link) {
  let url;
  try { url = new URL(link.url); } catch (_) { return; }
  if (url.protocol !== 'https:' || url.username || url.password || !link.label) return;
  const anchor = element('a', link.label);
  anchor.href = url.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.referrerPolicy = 'no-referrer';
  const arrow = element('span', '↗');
  arrow.setAttribute('aria-hidden','true');
  anchor.append(arrow);
  return anchor;
}
function appendMemo(container, memo, summary) {
  const line = element('div');
  line.className = 'memo-line';
  const heading = element('b', memo.heading || memo.body);
  line.append(heading);
  if (memo.deadline) {
    const until = Date.parse(memo.deadline) + 60000;
    if (!Number.isFinite(until)) return;
    line.dataset.memoUntil = until;
    const time = timestamp(memo.deadline);
    time.append('まで');
    time.setAttribute('aria-label', time.title + 'まで');
    line.append(time);
  }
  const detail = element('div');
  detail.className = 'memo';
  if (line.dataset.memoUntil) detail.dataset.memoUntil = line.dataset.memoUntil;
  if (summary) {
    summary.append(line);
    detail.append(element('b', heading.textContent));
  } else detail.append(line);
  if (memo.body && memo.heading) detail.append(element('div', memo.body));
  if (memo.url) {
    const link = externalLink({label:'参照先を開く', url:memo.url});
    if (link) detail.append(link);
  }
  container.append(detail);
  return detail;
}
function appendRelated(info, row) {
  const links = element('div');
  links.className = 'related';
  for (const link of row.links || []) {
    const anchor = externalLink(link);
    if (!anchor) continue;
    links.append(anchor);
  }
  if (!links.childElementCount) return;
  links.prepend(element('h4', '関連リンク'));
  info.append(links);
}
function runTimeline(row, tracked, finished) {
  const timeline = element('ol');
  timeline.className = 'run';
  timeline.setAttribute('aria-label', '実行状況');
  const events = [['最終起動', row.lastRunAt, '記録なし'], ['実行結果確認', row.checkedAt, '記録なし']];
  if (!finished) events.push([tracked ? '次回確認' : '次回予定', row.nextAt, row.waiting ? 'メール待機' : '不明']);
  for (const [label, value, fallback] of events) {
    const step = element('li', label);
    const stamp = value ? timestamp(value) : element('span',fallback);
    if (value) stamp.setAttribute('aria-label',label+' '+stamp.title);
    step.append(stamp);
    timeline.append(step);
  }
  return timeline;
}
// Keep card height and spending width in sync with the CSS chevron.
const foldTiming = {
  duration: Number(getComputedStyle(document.documentElement).getPropertyValue('--fold-ms')),
  fill:'both', easing:'ease-in-out'
};
// Follow the same progress as the fold. A user gesture cancels both the
// remaining motion and the final adjustment, without changing the fold.
function followSpending(target, animation, distance, returnY) {
  const start = window.scrollY;
  const root = document.documentElement;
  const anchor = root.style.overflowAnchor;
  root.style.overflowAnchor = 'none';
  let frame, active = true;
  function step() {
    if (!target.isConnected) return stop();
    const progress = animation.effect.getComputedTiming().progress;
    if (progress !== null) window.scrollTo(window.scrollX,start + distance * progress);
    frame = requestAnimationFrame(step);
  }
  function stop(settle = false) {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    for (const name of inputs) window.removeEventListener(name,stop,true);
    if (settle === true && target.isConnected) {
      if (returnY !== undefined) window.scrollTo(window.scrollX,returnY);
      else if (target.open) window.scrollBy(0,target.getBoundingClientRect().top);
    }
    root.style.overflowAnchor = anchor;
  }
  const inputs = ['touchstart','wheel','pointerdown','keydown','click','pagehide'];
  for (const name of inputs) window.addEventListener(name,stop,{capture:true,passive:true});
  frame = requestAnimationFrame(step);
  return stop;
}

// Interpolate both axes and scrolling together, including on reversal.
// The active card masks its sibling while their paths cross.
function toggleSpending(grid, target) {
  const slots = [...grid.children];
  const cards = slots.map(slot=>slot.firstElementChild);
  const bounds = grid.getBoundingClientRect();
  function measure() {
    const origin = grid.getBoundingClientRect();
    return slots.map(slot=>{
      const r = slot.getBoundingClientRect();
      return {left:r.left-origin.left, top:r.top-origin.top, width:r.width, height:r.height};
    });
  }
  const before = measure();
  // The grid lives for one rendering. Reversing a close keeps the original
  // return point until the final close actually commits.
  if (!cards.some(d=>d.open)) grid.returnY = window.scrollY;
  grid.endMotion?.(false);
  // Measuring the temporary layout can shift or clamp scrollY.
  const startY = window.scrollY;
  target.toggleAttribute('data-closing',target.open && !target.hasAttribute('data-closing'));
  target.open = true;
  const paired = cards.every(d=>!d.open || d.hasAttribute('data-closing'));
  grid.classList.toggle('paired',paired);
  grid.classList.add('measuring');
  const after = measure();
  grid.classList.remove('measuring','paired');

  // On a repeated tap restart at the actual intermediate rectangles.
  grid.style.setProperty('--detail-width',bounds.width-2+'px');
  grid.classList.add('moving');
  target.parentElement.classList.add('spending-front');
  const keyframes = read=>[before,after].map(read);
  const animations = slots.map((slot,i)=>slot.animate(keyframes(frame=>{
    const {left,top,width,height}=frame[i];
    return {left:left+'px',top:top+'px',width:width+'px',height:height+'px'};
  }),foldTiming));
  const layout = grid.animate(keyframes(frame=>({
    height:Math.max(...frame.map(r=>r.top+r.height))+'px'
  })),foldTiming);
  if (window.scrollY !== startY) window.scrollTo(window.scrollX,startY);
  let stopFollowing;
  if (!target.hasAttribute('data-closing')) {
    stopFollowing = followSpending(target,layout,bounds.top+after[cards.indexOf(target)].top);
  } else if (paired && grid.returnY !== undefined) {
    stopFollowing = followSpending(target,layout,grid.returnY-window.scrollY,grid.returnY);
  }
  function finish(commit=true,settle=false) {
    if (grid.endMotion !== finish) return;
    delete grid.endMotion;
    layout.onfinish = layout.oncancel = null;
    if (commit) for (const d of cards) {
      if (d.hasAttribute('data-closing')) d.open = false;
      d.removeAttribute('data-closing');
    }
    target.parentElement.classList.remove('spending-front');
    grid.classList.remove('moving');
    grid.style.removeProperty('--detail-width');
    for (const a of [...animations,layout]) a.cancel();
    stopFollowing?.(settle);
    if (commit && paired) delete grid.returnY;
  }
  finish.width = bounds.width;
  grid.endMotion = finish;
  layout.onfinish = ()=>finish(true,true);
  layout.oncancel = ()=>finish();
}
// Scrolling on Safari can resize the toolbar without changing the card width.
window.addEventListener('resize',()=>{
  const grid = document.querySelector('#spending ul.moving');
  if (grid?.endMotion && Math.abs(grid.getBoundingClientRect().width-grid.endMotion.width)>1) grid.endMotion();
});
document.addEventListener('click',event=>{
  event.target.closest?.('#spending .info,#spending .pin')?.closest('ul')?.endMotion?.();
},true);

// Keep native details open until the last frame, including the spending grid.
const foldAnimations = new WeakMap();
function revealTarget(details) {
  details.closest('#spending ul')?.endMotion?.();
  foldAnimations.get(details)?.cancel();
  details.open = true;
}
document.addEventListener('click', event => {
  const summary = event.target.closest?.(':is(#tasks,.recent-layout) details > summary');
  const details = summary?.parentElement;
  if (!details || event.defaultPrevented || !details.animate ||
      event.target.closest('a,button,input,select,textarea')) return;
  const grid = details.matches('#spending > ul > li > details') ? details.closest('ul') : null;
  const previous = foldAnimations.get(details);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    grid?.endMotion?.();
    previous?.cancel();
    if (grid) {
      event.preventDefault();
      if (!grid.querySelector('details[open]')) grid.returnY = window.scrollY;
      details.open = !details.open;
      if (details.open) window.scrollBy(0,details.getBoundingClientRect().top);
      else if (!grid.querySelector('details[open]') && grid.returnY !== undefined) {
        window.scrollTo(window.scrollX,grid.returnY);
        delete grid.returnY;
      }
    }
    return;
  }
  if (grid?.childElementCount === 2 && grid.animate) {
    event.preventDefault();
    toggleSpending(grid,details);
    return;
  }
  event.preventDefault();
  if (previous) {
    previous.reverse();
    details.toggleAttribute('data-closing');
    return;
  }
  const opening = !details.open;
  if (grid && opening && !grid.querySelector('details[open]')) grid.returnY = window.scrollY;
  const start = details.getBoundingClientRect().height;
  // Measure the natural destination synchronously, before the next paint.
  if (opening) details.open = true;
  const end = opening ? details.getBoundingClientRect().height :
    summary.getBoundingClientRect().height + details.offsetHeight - details.clientHeight;
  if (Math.abs(start-end)<1) {
    details.open = opening;
    return;
  }
  const animation = details.animate([{height:start+'px'}, {height:end+'px'}],foldTiming);
  // A single spending card uses the normal height animation.
  let stopFollowing;
  if (grid && opening) {
    stopFollowing = followSpending(details,animation,details.getBoundingClientRect().top);
  } else if (grid?.returnY !== undefined && grid.querySelectorAll('details[open]').length===1) {
    stopFollowing = followSpending(details,animation,grid.returnY-window.scrollY,grid.returnY);
  }
  foldAnimations.set(details,animation);
  details.setAttribute('data-folding','');
  details.toggleAttribute('data-closing',!opening);
  function clearAnimation(settle=false) {
    if (foldAnimations.get(details) !== animation) return;
    foldAnimations.delete(details);
    details.removeAttribute('data-folding');
    details.removeAttribute('data-closing');
    animation.oncancel = animation.onfinish = null;
    animation.cancel();
    stopFollowing?.(settle);
    if (grid && !grid.querySelector('details[open]')) delete grid.returnY;
  }
  animation.oncancel = clearAnimation;
  animation.onfinish = () => {
    if (animation.playState !== 'finished') return;
    if (details.hasAttribute('data-closing')) details.open = false;
    clearAnimation(true);
  };
});

// Preserve the grid's column assignments, including two-row progress cards.
// Measure unshifted slots so offsets never accumulate between resize events.
function positionCards(list) {
  if (!list.childElementCount || list.clientWidth < 660) return;
  const shifts = new Map();
  let base = -Infinity, bottom = -Infinity;
  const positions = Array.from(list.children, slot => {
    const card = slot.firstElementChild;
    const {x, bottom:end, height} = slot.getBoundingClientRect();
    const shift = shifts.get(x) || 0;
    const extra = Math.max(0, card.getBoundingClientRect().height - height);
    shifts.set(x, shift + extra);
    base = Math.max(base, end);
    bottom = Math.max(bottom, end + shift + extra);
    return [card, shift];
  });
  for (const [card, shift] of positions) card.parentElement.style.setProperty('--push', shift + 'px');
  list.style.setProperty('--tail', (bottom - base) + 'px');
}
const cardSizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
  const lists = new Set(entries.map(entry => entry.target.closest('ul')));
  for (const list of lists) if (list?.isConnected) positionCards(list);
});

const pinKey = 'dot-dashboard.pins.v1';
function readPins() {
  try {
    return new Set(JSON.parse(localStorage.getItem(pinKey) || '[]').filter(validSession));
  } catch (_) {
    return new Set();
  }
}
let pins = readPins();
const managePins = document.getElementById('managePins');
const pinDialog = document.getElementById('pinDialog');
const pinRows = document.getElementById('pinRows');
const pinMessage = document.getElementById('pinMessage');
const saveOrder = document.getElementById('saveOrder');
const importPins = document.getElementById('importPins');
managePins.append(icon('pushpin'));
let syncPins;
let draft = [];

function clearPinView() {
  syncPins = undefined;
  pins = new Set();
  draft = [];
  managePins.hidden = true;
  pinMessage.textContent = '';
  document.getElementById('pinProgress').textContent = '';
  for (const button of pinDialog.querySelectorAll('button')) button.disabled = false;
  pinDialog.close();
  pinRows.replaceChildren();
}
function initPinView(data) {
  clearPinView();
  pins = new Set();
  if (data.pins === undefined) { pins = readPins(); return; }
  const names = new Map([...data.tasks,...(data.personal || [])].filter(t => validSession(t.key)).map(t => [t.key,t.title]));
  const state = data.pins;
  if (!state || !Number.isSafeInteger(state.version) || !Array.isArray(state.keys)) {
    syncPins = {blocked:true};
    pinMessage.textContent = 'ピン設定を取得できませんでした。更新してください。';
    return;
  }
  const previous = readPins();
  const local = orderedCards(data.tasks).map(t=>t.key).filter(key=>previous.has(key));
  syncPins = {names,personal:Array.isArray(data.personal),hidden:new Set(),version:state.version,local:state.version === 0 ? local : []};
  pins = new Set(state.keys.filter(key=>names.has(key)));
  managePins.hidden = false;
  managePins.disabled = false;
  if (syncPins.local.length) pinMessage.textContent = '以前のピンがあります。ピン管理から取り込めます。';
}
function pinBusy(busy) {
  managePins.disabled = busy;
  for (const button of document.querySelectorAll('#tasks .pin,#pinDialog button')) button.disabled = busy;
}
function visiblePins() {
  return [...pins].filter(key=>!syncPins.hidden.has(key));
}
// Keep completed cards in their previous slots while editing the visible order.
function includeHiddenPins(keys) {
  const order = [...keys];
  [...pins].forEach((key,index)=>{
    if (syncPins.hidden.has(key)) order.splice(index,0,key);
  });
  return order;
}
function showPinOrder(focusIndex) {
  pinRows.replaceChildren();
  importPins.hidden = !syncPins.local.length;
  if (!draft.length) pinRows.append(element('p','ピン留めしたカードはありません。'));
  function move(from,to) {
    draft.splice(to,0,draft.splice(from,1)[0]);
    showPinOrder(to);
  }
  draft.forEach((key,index) => {
    const row = element('div');
    row.className = 'pin-row';
    row.tabIndex = -1;
    const title = syncPins.names.get(key);
    const handle = element('span','⠿');
    handle.className = 'grip';
    handle.setAttribute('aria-hidden','true');
    row.append(handle,element('span',title));
    function action(symbol,label,disabled,click) {
      const button = element('button',symbol);
      button.type = 'button';
      button.setAttribute('aria-label',title + 'を' + label);
      button.disabled = disabled;
      button.addEventListener('click',click);
      row.append(button);
    }
    action('↑','上へ', index === 0,()=>move(index,index-1));
    action('↓','下へ', index === draft.length-1,()=>move(index,index+1));
    action('×','解除',false,()=>{draft.splice(index,1);showPinOrder(Math.min(index,draft.length-1));});
    let to;
    handle.onpointerdown = event => {
      if (event.button !== 0 || syncPins?.busy) return;
      handle.setPointerCapture(event.pointerId);
      to = index;
      row.classList.add('moving');
    };
    handle.onpointermove = event => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const target = document.elementFromPoint(event.clientX,event.clientY)?.closest('.pin-row');
      if (!target) return;
      to = Array.from(pinRows.children).indexOf(target);
      for (const el of pinRows.children) el.classList.toggle('drop', el === target);
    };
    handle.onpointerup = event => {
      if (handle.hasPointerCapture(event.pointerId) && to >= 0) move(index,to);
    };
    handle.onpointercancel = () => showPinOrder(index);
    pinRows.append(row);
  });
  if (focusIndex >= 0) pinRows.children[focusIndex]?.focus();
  saveOrder.disabled = JSON.stringify(draft) === JSON.stringify(visiblePins());
}
function openPinDialog(addKey) {
  draft = visiblePins();
  if (typeof addKey === 'string' && syncPins.names.has(addKey)) draft.push(addKey);
  showPinOrder();
  pinDialog.showModal();
}
managePins.addEventListener('click', () => openPinDialog());
importPins.addEventListener('click', () => {
  if (syncPins.version === 0) {
    draft = [...new Set([...draft,...syncPins.local])];
    showPinOrder();
  }
});
document.getElementById('cancelPins').addEventListener('click',()=>pinDialog.close());
pinDialog.addEventListener('cancel', event => { if (syncPins?.busy) event.preventDefault(); });
saveOrder.addEventListener('click',()=>savePins(includeHiddenPins(draft)));

async function savePins(keys) {
  const state = syncPins;
  if (!state || state.busy || state.blocked || !session) return;
  if (keys.length > 50) {
    pinDialog.close();
    pinMessage.textContent = 'ピン留めは50件までです。';
    return;
  }
  state.busy = true;
  pinBusy(true);
  pinMessage.textContent = 'ピンを保存中…';
  const notice = document.getElementById('pinProgress');
  notice.textContent = '保存中…';
  try {
    const result = await request('savePins',{token:session,version:state.version,keys,personal:state.personal});
    if (syncPins !== state) return;
    if (result?.code === 'AUTH_REQUIRED') return reloadDashboard();
    if (!result?.ok && result?.code !== 'PIN_CONFLICT') throw Error();
    const check = await request('readPins',{token:session});
    if (syncPins !== state) return;
    if (check?.code === 'AUTH_REQUIRED') return reloadDashboard();
    if (!check?.ok || !Array.isArray(check.pins?.keys) || !Number.isSafeInteger(check.pins.version)) throw Error();
    const remote = check.pins;
    const confirmed = result.ok && result.version === remote.version && JSON.stringify(keys) === JSON.stringify(remote.keys);
    dashboardSnapshot.savedPins(session, remote);
    state.version = remote.version;
    state.local = [];
    pins = new Set(remote.keys.filter(key=>state.names.has(key)));
    if (remote.keys.length !== pins.size) state.blocked = true;
    const list = document.querySelector('#tasks > ul');
    if (list) arrangePins(list);
    pinMessage.textContent = confirmed ? 'ピンを保存しました。' :
      '別の端末で変更されました。最新の設定を読み込みました。確認してからもう一度操作してください。';
    if (state.blocked) pinMessage.textContent = 'カードの構成が変わりました。更新してからピンを確認してください。';
    if (confirmed) try { localStorage.removeItem(pinKey); } catch (_) {}
  } catch (_) {
    if (syncPins !== state) return;
    state.blocked = true;
    pinMessage.textContent = 'ピンの保存結果を確認できません。更新してからもう一度お試しください。';
  } finally {
    if (syncPins === state) {
      notice.textContent = '';
      pinDialog.close();
      state.busy = false;
      pinBusy(false);
      if (state.blocked) {
        managePins.disabled = true;
        for (const button of document.querySelectorAll('#tasks .pin')) button.disabled = true;
      }
      if (state.blocked || pinMessage.textContent !== 'ピンを保存しました。') pinMessage.scrollIntoView({block:'nearest'});
    }
  }
}
function arrangePins(list) {
  const rank = new Map([...pins].map((key,i) => [key,i]));
  const priority = item => syncPins ? rank.get(item.cardKey) ?? Infinity : Number(!pins.has(item.cardKey));
  const today = jstDay();
  // One grid lets the next group fill the remaining slots on desktop.
  const groups = ['pinned','own','later','runs'];
  const sorted = [...list.children];
  if (list.grouped) {
    for (const item of sorted) {
      const group = pins.has(item.cardKey) ? 'pinned' :
        deferredUntil(item.deferred,today) ? 'later' : item.manualId ? 'own' : 'runs';
      item.dataset.group = group;
      item.querySelector('summary').setAttribute('aria-describedby','group-'+group);
    }
  }
  sorted.sort((a,b) => groups.indexOf(a.dataset.group) - groups.indexOf(b.dataset.group) ||
    priority(a) - priority(b) || a.baseIndex - b.baseIndex);
  for (const item of [...sorted,...(list.spending?.children || [])]) {
    const button = item.querySelector('.pin');
    if (button) {
      const pinned = pins.has(item.cardKey);
      button.setAttribute('aria-pressed', String(pinned));
      button.title = pinned ? 'ピン留めを解除' : 'ピン留め';
    }
    if (!item.spending) list.append(item);
  }
  positionCards(list);
}
function isStopped(row) {
  return row.cancelled || ['paused','stopped','cancelled'].includes(row.state) ||
    ['停止','停止済み','一時停止','中止'].includes(row.label);
}
function needsReview(row) {
  if (row.waiting && /^(?:(?:Gmail|メール)?受信待ち|待機中(?:（メール受信時）)?)$/.test(row.label) && row.state!=='failed') return false;
  return !!row.review || ['failed','unverified'].includes(row.state);
}
function addPin(list, item, row) {
  item.baseIndex = list.children.length;
  if (!validSession(row.key)) return;
  item.cardKey = row.key;
  const button = element('button');
  button.className = 'pin';
  button.type = 'button';
  button.setAttribute('aria-label', row.title + 'をピン留め');
  button.append(icon('pushpin'));
  button.disabled = !!(syncPins?.busy || syncPins?.blocked);
  button.addEventListener('click', () => {
    if (syncPins) {
      if (syncPins.local?.length) { openPinDialog(row.key); return; }
      const next = new Set(pins);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      void savePins([...next]);
      return;
    }
    if (pins.has(row.key)) pins.delete(row.key);
    else pins.add(row.key);
    try { localStorage.setItem(pinKey, JSON.stringify([...pins])); } catch (_) {}
    arrangePins(list);
    button.focus({preventScroll:true});
  });
  item.append(button);
}
window.addEventListener('storage', event => {
  if (syncPins || (event.key !== pinKey && event.key !== null)) return;
  pins = readPins();
  const list = document.querySelector('#tasks > ul');
  if (list) arrangePins(list);
});

// Stable sort after filtering so ties retain each view's original order.
function orderedCards(rows) {
  const rank = row => Number.isSafeInteger(row.order) && row.order >= 0 ? row.order : Infinity;
  return [...rows].sort((a, b) => rank(a) === rank(b) ? 0 : rank(a) - rank(b));
}
const comparisonKey = 'dot-dashboard.comparison.v1';
const recentWindow = 30 * 60 * 1000;
const summaryViews = new WeakMap();
let comparisonInMemory;
function readComparison() {
  try { return JSON.parse(localStorage.getItem(comparisonKey)); }
  catch (_) { return comparisonInMemory; }
}
function saveComparison(value) {
  comparisonInMemory = value;
  try { localStorage.setItem(comparisonKey, JSON.stringify(value)); } catch (_) {}
}

// Only a previously observed, different value can start a new occurrence.
// Device clocks are used for display expiry only. Receipt ordering uses server times.
function recentChanges(data) {
  const saved = readComparison();
  const fetched = Date.parse(data.fetchedAt);
  const now = Date.now();
  const newer = !Number.isFinite(saved?.fetched) || fetched >= saved.fetched;
  const rows = {};
  const changes = new Map();
  const visible = [];
  const receipts = data.receipts;
  const seen = (mark,since) => {
    const through = receipts?.tickets?.[mark]?.through;
    return Number.isSafeInteger(through) && through > 0 && through > since;
  };
  for (const task of data.tasks) {
    if (!validSession(task.key)) continue;
    const current = task.comparison || {};
    const old = saved?.rows?.[task.key] || {};
    const record = {};
    const labels = [];
    function display(type,mark,until,label) {
      if (task.cancelled) return;
      if (!labels.includes(label)) labels.push(label);
      visible.push({key:task.key,type,mark,until,ticket:receipts?.tickets?.[mark]?.ticket});
    }
    function compare(name, value, changed, label) {
      const before = old[name];
      const known = validSession(value);
      const mark = known ? value : before;
      if (!validSession(mark)) return;
      record[name] = mark;
      const start = changed && newer;
      const since = start ? old[name+'At'] || saved?.fetched || 0 : old[name+'Since'] || 0;
      const until = start ? now + recentWindow : mark === before ? old[name+'Until'] : 0;
      record[name+'At'] = known ? fetched : old[name+'At'];
      if (Number.isFinite(until) && until > now && !seen(mark,since)) {
        record[name+'Until'] = until;
        record[name+'Since'] = since;
        if (known) display(name,mark,until,label);
      }
    }
    compare('stage',current.stage,validSession(old.stage) && current.earlier?.includes(old.stage),'配送が進行');
    const amount = validSession(current.period) && validSession(current.amount);
    compare('amount',amount ? current.amount : undefined,
      amount && old.period === current.period && validSession(old.amount) && current.amount !== old.amount,'金額変更');
    if (amount) record.period = current.period;
    else if (validSession(old.period)) record.period = old.period;
    const oldLinks = Array.isArray(old.links) ? old.links.filter(validSession) : null;
    const links = Array.isArray(current.links) ? current.links.filter(validSession) : null;
    if (links || oldLinks) {
      record.links = [...new Set([...(oldLinks || []),...(links || [])])].slice(-100);
      const pending = new Map(Object.entries(old.pendingLinks || {}));
      if (validSession(old.added)) pending.set(old.added,old.linkUntil);
      if (newer && oldLinks && links) {
        for (const mark of links) if (!oldLinks.includes(mark)) pending.set(mark,now + recentWindow);
      }
      for (const [mark,until] of pending) {
        if (!validSession(mark) || !Number.isFinite(until) || until <= now || seen(mark,0)) continue;
        if (!record.pendingLinks) record.pendingLinks = {};
        record.pendingLinks[mark] = until;
        if (links?.includes(mark)) display('link',mark,until,'リンク追加');
      }
    }
    rows[task.key] = record;
    if (labels.length) changes.set(task,labels);
  }
  if (newer && Object.keys(rows).length) saveComparison({fetched,rows});
  let saving = false;
  return {changes, async markRead() {
    if (saving || !session || !Number.isSafeInteger(receipts?.at)) return false;
    const tickets = [...new Set(visible.map(item=>item.ticket))];
    if (!tickets.length || !tickets.every(validSession)) return false;
    const view = generation;
    saving = true;
    try {
      for (let i=0; i<tickets.length; i+=50) {
        const batch = tickets.slice(i,i+50);
        const result = await request('markRead',{token:session, at:receipts.at, tickets:batch});
        if (view !== generation || !result?.ok || result.at !== receipts.at || result.count !== batch.length) return false;
      }
      const latest = readComparison();
      let modified = false;
      for (const {key,type,mark,until} of visible) {
        const row = latest?.rows?.[key];
        if (type === 'link') {
          if (row?.pendingLinks?.[mark] !== until) continue;
          delete row.pendingLinks[mark];
        } else {
          if (row?.[type] !== mark || row[type+'Until'] !== until || row[type+'Since'] >= receipts.at) continue;
          delete row[type+'Until'];
          delete row[type+'Since'];
        }
        modified = true;
      }
      if (modified) saveComparison(latest);
      changes.clear();
      return true;
    } finally {
      saving = false;
    }
  }};
}

function setupHighlights(container, data, targets, recent) {
  const box = element('div');
  box.className = 'highlights';
  container.prepend(box);
  function addEntries(section, entries) {
    for (const {target,text,label} of entries) {
      const button = element('button');
      button.type = 'button';
      button.append(element('span',text), element('b',label), icon('chev'));
      button.addEventListener('click', () => {
        const fold = target.closest('.completed');
        if (fold) revealTarget(fold);
        const details = target.querySelector('details');
        if (details) revealTarget(details);
        const focus = details?.querySelector('summary') || target;
        if (!details) focus.tabIndex = -1;
        focus.focus({preventScroll:true});
        requestAnimationFrame(() => focus.scrollIntoView({block:'center'}));
      });
      section.append(button);
    }
  }
  function group(title, entries) {
    const section = element('section');
    section.append(element('h2',title));
    addEntries(section, entries);
    return section;
  }
  const updated = [...recent.changes].map(([task,labels]) =>
    ({target:targets.get(task),text:task.title,label:labels.join('・')}));
  if (updated.length) {
    const section = element('section');
    section.className = 'recent-changes';
    const layout = element('div');
    layout.className = 'recent-layout';
    const details = element('details');
    const summary = element('summary');
    summary.append(element('span','前回開いてからの変更 ' + updated.length + '件'),icon('chev'));
    const content = element('div');
    content.className = 'recent-entries';
    addEntries(content, updated);
    const actions = element('div');
    actions.className = 'recent-actions';
    const mark = element('button','既読にする');
    mark.type = 'button';
    mark.className = 'recent-read';
    mark.setAttribute('aria-label','前回開いてからの変更を既読にする');
    const status = element('span');
    status.setAttribute('role','status');
    mark.addEventListener('click', async () => {
      if (mark.disabled) return;
      mark.disabled = true;
      status.textContent = '同期中…';
      let ok = false;
      try { ok = await recent.markRead(); } catch (_) {}
      if (!ok) {
        status.textContent = '既読を同期できません。更新して再試行してください。';
        mark.disabled = false;
        return;
      }
      if (section.isConnected) {
        section.remove();
        const control = filterSelect.offsetWidth ? filterSelect : filters.querySelector('[aria-pressed="true"]');
        control?.focus({preventScroll:true});
      }
    });
    actions.append(status,mark);
    details.append(summary, content, actions);
    layout.append(details);
    section.append(layout);
    box.append(section);
  }
  const windowMs = 5 * 86400000;
  let previous = '';
  summaryViews.set(box, now => {
    const urgent = [];
    let next = Infinity;
    function deadline(memo, target) {
      if (!memo.deadline || !target) return;
      const at = Date.parse(memo.deadline);
      if (!Number.isFinite(at) || at + 60000 <= now) return;
      if (at > now + windowMs) {
        next = Math.min(next, at - windowMs);
        return;
      }
      urgent.push({target,at,text:memo.heading || memo.body,label:dateFormatter.format(at).slice(5) + 'まで'});
    }
    for (const task of data.tasks) {
      if (task.cancelled || task.progress?.completedAt) continue;
      const target = targets.get(task);
      for (const memo of task.memos || []) deadline(memo,target);
      const action = task.action || task.progress?.stage;
      if (['要対応','要確認'].includes(action)) {
        urgent.push({target,at:Infinity,text:task.title,label:action});
      }
    }
    for (const memo of data.memos || []) deadline(memo,targets.get(memo));
    const top = urgent.sort((a,b) => a.at - b.at).slice(0,3);
    const signature = JSON.stringify(top.map(e => [e.text,e.label,e.at]));
    if (signature !== previous) {
      box.querySelector('.urgent')?.remove();
      if (top.length) {
        const section = group('要対応・期限が近いもの',top);
        section.className = 'urgent';
        box.prepend(section);
      }
      previous = signature;
    }
    return next;
  });
}

const personal = document.getElementById('personal');
const addTask = document.getElementById('addTask');
const taskStatus = document.getElementById('taskStatus');
// Only a fresh, authenticated snapshot of the next sheet revision can confirm a lost reply.
function personalSaveCheck(before, sent, fresh) {
  if (!before?.id || before.localOnly || fresh?.personalSync !== true ||
      fresh.personalSkipped !== 0 || !Array.isArray(fresh.personal)) return 'unknown';
  const rows = fresh.personal.filter(item=>item?.id === before.id);
  if (rows.length !== 1 || !/^[1-9][0-9]{0,8}$/.test(before.revision)) return 'unknown';
  const after = rows[0];
  if (after.pending || after.localOnly || !before.version || !after.version || after.key !== before.key) return 'unknown';
  if (after.version === before.version) return 'unknown';
  if (after.revision !== String(Number(before.revision)+1)) return 'conflict';
  const previous = before.state === '完了' ? before.previous : before.state;
  const checkOn = sent.state === '返信待ち' ? sent.checkOn ?? before.checkOn :
    sent.state === '完了' && previous === '返信待ち' ? before.checkOn : '';
  const sameProgress = sent.state === before.state && sent.memo.trim() === before.memo;
  return after.title === sent.title.trim() && after.state === sent.state && after.memo === sent.memo.trim() &&
    (!sent.options || Object.entries(sent.options).every(([key,value])=>after[key]===value)) &&
    after.due === sent.due && (after.checkOn ?? '') === (checkOn ?? '') &&
    (sent.state !== '完了' || after.previous === previous) &&
    (!sameProgress || after.progressAt === before.progressAt) ? 'confirmed' : 'conflict';
}

function jstDay(now=Date.now()) {
  return new Date(now+9*3600000).toISOString().slice(0,10);
}
function taskOptions(row) {
  const {reminder='',notifyOn='',kind='',amount='',procedure='',defer='',returnOn=''} = row || {};
  return {reminder,notifyOn,kind,amount,procedure,defer,returnOn};
}
function reminderDate(mode,due,date) {
  if (mode==='日付') return !due || date<due ? date : '';
  if (!due || !mode) return '';
  return new Date(Date.parse(due+'T00:00:00Z')-Number(mode)*86400000).toISOString().slice(0,10);
}
function taskSchedule(form,field,state,due,label,initial,stored) {
  const mode = field(label,'select');
  mode.setAttribute('aria-label',label);
  for (const [value,text] of [['',label==='通知日'?'なし（オフ）':'指定なし'],['1','1日前'],['3','3日前'],['7','1週間前'],['14','2週間前'],['日付','日付を直接指定']])
    mode.add(new Option(text,value));
  mode.value = initial || '';
  const date = field(label+'（日本時間）','input');
  date.type = 'date';
  date.max = due.max;
  date.value = stored || '';
  const hint = element('small');
  hint.setAttribute('aria-live','polite');
  form.append(hint);
  function read() {
    const value = state.value==='完了' ? '' : mode.value;
    return [value,reminderDate(value,due.value,date.value)];
  }
  function update() {
    const [value,when] = read();
    for (const option of mode.options) if (+option.value) option.disabled = !due.value;
    mode.parentElement.hidden = state.value==='完了';
    date.parentElement.hidden = date.disabled = value!=='日付';
    date.required = !date.disabled;
    hint.hidden = !value;
    const missing = !due.value && +value>0;
    hint.textContent = missing ? '日付を直接指定するか、指定なしを選んでください' :
      !when ? '期限より前の日を選んでください' :
      label+' '+when+' JST'+(when<=jstDay() ? '（到来済み）' : '');
    mode.setCustomValidity(missing ? hint.textContent : '');
    date.setCustomValidity(!date.disabled && date.value && !when ? hint.textContent : '');
  }
  return {read,update,mode};
}
function reminderFields(form,field,row,state,due) {
  const kind = field('種類','select');
  kind.add(new Option('通常のタスク',''));
  for (const value of ['サブスク更新','サブスク解約']) kind.add(new Option(value,value));
  kind.value = row?.kind || '';
  const amount = field('金額（円・任意）','input',12);
  amount.inputMode = 'numeric';
  amount.value = row?.amount || '';
  const link = field('公式手続きURL（HTTPS・任意）','input',2048);
  link.type = 'url';
  link.value = row?.procedure || '';
  const notify = taskSchedule(form,field,state,due,'通知日',row?.reminder,row?.notifyOn);
  const later = taskSchedule(form,field,state,due,'一覧に戻す日',row?.defer,row?.returnOn);
  function update() {
    amount.parentElement.hidden = link.parentElement.hidden = !kind.value;
    link.disabled = amount.disabled = !kind.value;
    due.required = !!kind.value && state.value!=='完了';
    notify.update();
    later.update();
    amount.setCustomValidity(amount.value && !/^(0|[1-9]\d{0,11})$/.test(amount.value) ? '整数の円額を入力してください' : '');
    link.setCustomValidity(link.value && !externalLink({url:link.value,label:'確認'}) ? 'HTTPSのURLを入力してください' : '');
  }
  due.addEventListener('input',update);
  form.addEventListener('input',update);
  form.addEventListener('change',update);
  update();
  return ()=>{
    const [reminder,notifyOn] = notify.read();
    const [defer,returnOn] = later.read();
    return {reminder,notifyOn,defer,returnOn,kind:kind.value,
      amount:kind.value ? amount.value : '',procedure:kind.value ? link.value.trim() : ''};
  };
}

function personalView(data, redraw) {
  const sheetSync = data.personalSync === true;
  const notice = element('p');
  notice.setAttribute('role','status');
  const current = generation;
  let busy = false;
  let readOnly = !!data.manualWarning;
  taskStatus.textContent = data.manualWarning || '';
  addTask.hidden = !Array.isArray(data.personal);
  addTask.disabled = readOnly;
  addTask.onclick = ()=>edit(null);
  personal.oncancel = e=>{ if (busy) e.preventDefault(); };
  personal.onclose = ()=>personal.replaceChildren();
  function action(label,click) {
    const button = element('button',label);
    button.type = 'button';
    button.onclick = click;
    return button;
  }
  async function save(row,title,state,memo,due=row?.due || '',checkOn=row?.checkOn || '',options=taskOptions(row)) {
    if (busy || readOnly || current !== generation) return;
    busy = true;
    const status = personal.open ? notice : taskStatus;
    function disable(value) {
      const controls = document.querySelectorAll('#addTask,.manual .own-actions button,#personal button,#personal input,#personal select,#personal textarea');
      controls.forEach(el=>el.disabled=value);
    }
    disable(true);
    status.textContent = '保存中…';
    const token = session;
    const active = ()=>current === generation && token === session;
    if (state==='完了') options = {...options,reminder:'',notifyOn:'',defer:'',returnOn:''};
    const sent = {...(data.personalOptions ? {options} : {}),id:row?.id || '',version:row?.version,title,state,memo,
      ...(sheetSync ? {due} : {}),...(data.personalCheck ? {checkOn} : {})};
    function block(message) {
      readOnly = true;
      status.textContent = taskStatus.textContent = message;
    }
    function signOut() {
      forgetSession(token);
      resetView();
      void prepare();
    }
    let saved = false;
    try {
      // Never retry a mutation. A timeout can occur after the sheet was updated.
      const reply = await request('savePersonal',{token,...sent}).catch(()=>null);
      if (!active()) return;
      if (reply?.code === 'AUTH_REQUIRED') return signOut();
      let rows = reply?.ok && Array.isArray(reply.personal) ? reply.personal : null;
      if (!rows && ['TITLE_CONFLICT','STALE','LIMIT','INVALID'].includes(reply?.code)) {
        if (reply.code === 'STALE') return block('ほかで変更されました。更新してから編集してください。');
        status.textContent = reply.code === 'TITLE_CONFLICT' ? '以前の編集と管理シートのタイトルが異なります。シート側のタイトルを確認してください。' :
          reply.code === 'LIMIT' ? '登録件数が上限に達しました。' : '入力内容を確認してください。';
        return;
      }
      if (!rows) {
        status.textContent = '保存先を確認しています…';
        const check = await request('resume',{token});
        if (!active()) return;
        if (check?.code === 'AUTH_REQUIRED') return signOut();
        const outcome = check?.ok ? personalSaveCheck(row,sent,check.data) : 'unknown';
        if (outcome === 'conflict') return block('別の変更が見つかりました。更新して内容を確認してください。');
        if (outcome !== 'confirmed') return block('保存を確認できませんでした。再送せず、画面を更新して確認してください。');
        rows = check.data.personal;
      }
      saved = true;
      personal.close();
      taskStatus.textContent = '';
      data.personal = rows;
      dashboardSnapshot.savedPersonal(token, rows);
      redraw();
    } catch (_) {
      if (active()) block(saved ? '保存済みです。表示を更新してください。' :
        '保存先を確認できませんでした。再送せず、画面を更新して確認してください。');
    } finally {
      busy = false;
      if (active()) {
        disable(readOnly);
        if (!readOnly && personal.open) personal.querySelector('form')?.dispatchEvent(new Event('change'));
        if (readOnly) {
          const cancel = personal.querySelector('button[type="button"]:not(.clear-due)');
          if (cancel) cancel.disabled = false;
        }
      }
    }
  }
  function edit(row,laterOnly=false) {
    const form = element('form');
    function field(label,tag,max) {
      const wrap = element('label',label), control = element(tag);
      if (max) control.maxLength = max;
      wrap.append(control);
      form.append(wrap);
      return control;
    }
    if (laterOnly) {
      form.append(element('small',row.title+(row.due ? '・期限 '+row.due : '')));
      const later = taskSchedule(form,field,{value:row.state},{value:row.due,max:'9999-12-31'},
        '一覧に戻す日',row.defer,row.returnOn);
      form.oninput = form.onchange = later.update;
      later.update();
      const actions = element('div'), submit = element('button','確定');
      actions.className = 'own-actions';
      submit.className = 'primary';
      actions.append(action('キャンセル',()=>personal.close()),submit);
      form.append(element('small','通知日の設定は変わりません。'),actions);
      form.onsubmit = event=>{
        event.preventDefault();
        const [defer,returnOn] = later.read();
        if (defer===(row.defer || '') && returnOn===(row.returnOn || '')) return personal.close();
        void save(row,row.title,row.state,row.memo,row.due,row.checkOn,{...taskOptions(row),defer,returnOn});
      };
      const heading = element('h2','あとで確認');
      heading.id = 'editTitle';
      notice.textContent = '';
      personal.replaceChildren(heading,notice,form);
      personal.showModal();
      later.mode.focus();
      return;
    }
    const title = field('タイトル','input',100);
    title.required = true;
    title.readOnly = sheetSync && !!row && !row.localOnly && (data.personalTitleEdit !== true || !!row.pending);
    title.oninput = ()=>title.setCustomValidity(title.value.trim() ? '' : 'タイトルを入力してください。');
    title.value = row?.title || '';
    const state = field('状態','select');
    for (const value of ['要対応','返信待ち','完了']) state.add(new Option(value,value));
    state.value = row?.state || '要対応';
    const due = field('期限（任意・日本時間）','input');
    due.type = 'date';
    due.max = '9999-12-31';
    due.value = row?.due || '';
    const clearDue = action('期限をクリア',()=>{ due.value = ''; due.dispatchEvent(new Event('input')); due.focus(); });
    clearDue.className = 'clear-due';
    if (sheetSync) form.append(clearDue);
    else due.parentElement.remove();
    let check, readOptions;
    if (data.personalCheck) {
      check = field('次に確認する日（任意・日本時間）','input');
      check.type = 'date';
      check.max = due.max;
      check.value = row?.checkOn || '';
      const clearCheck = action('確認日をクリア',()=>{ check.value = ''; check.focus(); });
      clearCheck.className = 'clear-due';
      form.append(clearCheck);
      state.onchange = ()=>{ check.parentElement.hidden = clearCheck.hidden = state.value !== '返信待ち'; };
      state.onchange();
      if (data.personalOptions) readOptions = reminderFields(form,field,row,state,due);
    }
    const memo = field('メモ（任意）','textarea',500);
    memo.value = row?.memo || '';
    const actions = element('div'), submit = element('button','保存');
    submit.className = 'primary';
    actions.className = 'own-actions';
    actions.append(action('キャンセル',()=>personal.close()),submit);
    if (row) form.append(element('small','ID '+row.id));
    if (sheetSync && (!row || row.localOnly)) form.append(element('small',
      '管理シートに同じIDの行ができるまで、ダッシュボード内だけで共有します。'+
      (data.personalOptions ? 'シート連携前は22時の通知対象外です。' : '')));
    if (row?.pending) form.append(element('small','以前の画面での編集内容です。保存すると管理シートに反映します。'));
    form.append(actions);
    form.onsubmit = e=>{
      e.preventDefault();
      if (title.value.trim()) void save(row,title.value,state.value,memo.value,due.value,check?.value,readOptions?.());
      else title.focus();
    };
    const titleLabel = element('h2',row?'タスクを編集':'タスクを追加');
    titleLabel.id = 'editTitle';
    notice.textContent = '';
    personal.replaceChildren(titleLabel,notice,form);
    personal.showModal();
    title.focus();
  }
  return row=>{
    const finished = row.state === '完了';
    const item = element('li'), details = element('details'), summary = element('summary');
    const line = element('div'), badge = element('span',row.state);
    item.className = 'manual';
    item.manualId = row.id;
    if (!finished && row.returnOn) item.deferred = row;
    line.className = 'statusline';
    badge.className = 'state';
    badge.dataset.tone = finished ? 'done' : row.state === '要対応' ? 'warn' : 'good';
    line.append(element('h3',row.title),badge,icon('chev'));
    summary.append(line);
    if (row.due && !finished) {
      const due = element('div',(row.kind ? row.kind+'・' : '')+'期限 '+row.due);
      due.className = 'next';
      summary.append(due);
    }
    const info = element('div'), actions = element('div');
    info.className = 'info';
    actions.className = 'own-actions';
    const toggle = action(finished?'戻す':'完了',()=>save(row,row.title,finished?row.previous:'完了',row.memo));
    toggle.className = 'primary';
    const change = action('編集',()=>edit(row));
    if (data.personalOptions && !finished) change.textContent = '編集・通知';
    change.disabled = toggle.disabled = busy || readOnly;
    if (data.personalOptions && !finished) {
      const later = action('あとで確認',()=>edit(row,true));
      later.disabled = busy || readOnly;
      actions.append(later);
    }
    actions.append(change,toggle);
    if (row.localOnly || row.pending) info.append(element('div',row.localOnly ?
      'ダッシュボード内のみ' : '未同期の編集あり・編集画面で確認して保存'));
    if (row.due && finished) info.append(element('div','期限 '+row.due));
    if (row.checkOn && row.state === '返信待ち') info.append(element('div','次に確認する日 '+row.checkOn));
    if (row.notifyOn && !finished) info.append(element('div','通知日 '+row.notifyOn));
    if (row.returnOn && !finished) info.append(element('div','一覧に戻す日 '+row.returnOn));
    if (row.kind) {
      info.append(element('div',row.kind+(row.amount ? '・'+Number(row.amount).toLocaleString('ja-JP')+'円' : '')));
      const link = externalLink({url:row.procedure,label:'公式手続き'});
      if (link) {
        const links = element('div');
        links.className = 'related';
        links.append(link);
        info.append(links);
      }
    }
    if (row.progressAt) info.append(element('div','最終進捗 '+row.progressAt+' JST'));
    info.append(element('p',row.memo || 'メモなし'),actions);
    details.append(summary,info);
    item.append(details);
    return item;
  };
}

function deferredUntil(row,today) {
  return row?.returnOn > today && (!row.due || row.returnOn < row.due);
}
function todayView(rows,list) {
  let rendered;
  return now=>{
    const day = 86400000, jst = now + 9*3600000;
    const midnight = now + day - jst%day;
    const today = new Date(jst).toISOString().slice(0,10);
    if (rendered === today) return midnight;
    if (rendered && list.grouped) arrangePins(list);
    rendered = today;
    const horizon = new Date(jst+3*day).toISOString().slice(0,10);
    const entries = [];
    for (const row of rows) {
      const due = row.due && row.due <= horizon;
      const check = row.state === '返信待ち' && row.checkOn && row.checkOn <= today;
      if (!due && !check) continue;
      const labels = [];
      if (due) labels.push(row.due < today ? '期限切れ '+row.due.slice(5) : row.due === today ? '今日期限' : row.due.slice(5)+' 期限');
      if (check) labels.push('返信を確認');
      entries.push({row,at:due && row.due <= today ? row.due : check ? today : row.due,label:labels.join('・')});
    }
    todayBox.replaceChildren();
    const section = element('section');
    section.className = 'urgent';
    section.append(element('h2','今日・期限間近'));
    for (const {row,label} of entries.sort((a,b)=>a.at.localeCompare(b.at))) {
      const button = element('button');
      button.append(element('span',row.title),element('b',label),icon('chev'));
      button.onclick = ()=>{
        if (filter !== 'all') filters.querySelector('[data-key="all"]').click();
        const target = [...document.querySelectorAll('#tasks > ul .manual')].find(el=>el.manualId === row.id);
        if (!target) return;
        revealTarget(target.querySelector('details'));
        target.querySelector('summary').focus({preventScroll:true});
        requestAnimationFrame(()=>target.scrollIntoView({block:'center'}));
      };
      section.append(button);
    }
    if (entries.length) todayBox.append(section);
    return midnight;
  };
}

// Only the all view moves completed tasks into the archive.
function taskGroups(tasks, active) {
  return [
    ['all', 'すべて', active],
    ['review', '要確認', tasks.filter(row => row.review)],
    ['progress', '進捗', tasks.filter(row => row.progress?.visible === true)
      .sort((a,b) => Date.parse(b.progress.at) - Date.parse(a.progress.at))],
    ['upcoming', '次回予定', tasks.filter(row => row.nextAt)
      .sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt))],
    ['waiting', '待機中', tasks.filter(row => row.waiting)]
  ];
}

function showDashboard(input) {
  const data = dashboardSnapshot.display(input, session);
  regularStatus.textContent = data.regularWarning || '';
  regularStatus.hidden = !data.regularWarning;
  initPinView(data);
  if (data.incomplete || data.pinWarning) {
    syncPins ??= {};
    syncPins.blocked = managePins.disabled = true;
    pinMessage.textContent = data.pinWarning || '取得に不足があるためピンの変更を停止中です。';
  }
  const recent = data.regularWarning ? {changes:new Map()} : recentChanges(data);
  const isDone = row=>!row.cancelled && row.progress?.visible && Number.isFinite(Date.parse(row.progress.completedAt));
  const history = row=>isDone(row) || isStopped(row);
  const archived = [...new Set([...data.tasks,...(data.completed || [])].filter(history))];
  const active = data.tasks.filter(row=>!history(row));
  const manualCard = personalView(data,renderGroups);
  function renderGroups() {
    const manual = (data.personal || []).filter(row=>row.state !== '完了');
    const matching = key=>manual.filter(row=>key === 'all' || (key === 'review' && row.state === '要対応') ||
      (key === 'waiting' && row.state === '返信待ち'));
    const done = (data.personal || []).filter(row=>row.state === '完了');
    if (syncPins?.names) {
      for (const row of data.personal || []) {
        if (validSession(row.key)) syncPins.names.set(row.key,row.title);
      }
      syncPins.hidden = new Set([...done,...archived].map(row=>row.key));
    }
    const groups = taskGroups(data.tasks, active);
    filters.replaceChildren();
    filterSelect.replaceChildren();
    filterSelect.onchange = ()=>select(filterSelect.value,groups[filterSelect.selectedIndex][2]);
    function select(key, rows) {
      filter = key;
      filterSelect.value = key;
      for (const button of filters.children) button.setAttribute('aria-pressed', String(button.dataset.key === key));
      const list = element('ul');
      updateToday = todayView(data.manualStale ? [] : manual,list);
      const own = matching(key);
      if (key==='all') {
        list.grouped = true;
        own.sort((a,b)=>Number(b.state==='要対応')-Number(a.state==='要対応') ||
          Number(!a.due)-Number(!b.due) || (a.due || '').localeCompare(b.due || ''));
      }
      for (const row of own) {
        const item = manualCard(row);
        addPin(list,item,row);
        list.append(item);
      }
      // Reuse each monthly card, including its open details, pin and highlight target.
      let spending;
      if (key === 'all' && rows.some(row=>Array.isArray(row.monthly))) {
        spending = element('section');
        spending.id = 'spending';
        list.spending = element('ul');
        spending.setAttribute('aria-label','今月の支出');
        spending.append(list.spending);
      }
      const targets = new Map();
      const ordered = orderedCards(rows);
      if (list.grouped) ordered.sort((a,b)=>Number(needsReview(b) && !b.monthly)-Number(needsReview(a) && !a.monthly));
      for (const row of ordered) {
        const expense = spending && Array.isArray(row.monthly);
        const heading = expense ? spendingView.heading(row) : row.title;
        const item = card(row,heading,expense);
        item.spending = expense;
        targets.set(row,item);
        addPin(list, item, row);
        (expense ? list.spending : list).append(item);
      }
      arrangePins(list);
      const empty = element('p', data.incomplete ? '一部のタスクを取得できません。' : key === 'progress' ? '進捗記録に表示できる項目がありません。' : '該当するタスクはありません。');
      empty.className = 'empty';
      const container = document.getElementById('tasks');
      cardSizes?.disconnect();
      container.replaceChildren();
      if (list.grouped) {
        list.hidden = !list.childElementCount;
        container.append(list);
        if (!rows.length && !own.length && !done.length && !archived.length) container.append(empty);
      } else container.append(list.children.length ? list : empty);
      if (key === 'all' && data.memos?.length) {
        const section = element('section');
        section.id = 'memos';
        section.append(element('h2', 'メモ'));
        for (const memo of data.memos) targets.set(memo,appendMemo(section, memo));
        container.prepend(section);
      }
      if (key === 'all') {
        const section = element('details');
        section.className = 'completed';
        const count = done.length + archived.length;
        const toggle = element('summary', '完了済み・停止済み（' + count + (data.incomplete ? '・一部未取得' : '') + '）');
        toggle.append(icon('chev'));
        const archive = element('ul');
        for (const row of done) archive.append(manualCard(row));
        for (const row of orderedCards(archived)) {
          const item = card(row);
          targets.set(row,item);
          archive.append(item);
        }
        section.append(toggle,archive);
        if (count) container.append(section);
        setupHighlights(container, data, targets, recent);
        const events=eventSection(data.events);
        if (events) container.prepend(events);
        if (spending) container.prepend(spending);
      }
      expireBars();
      if (cardSizes) for (const grid of container.querySelectorAll('ul')) {
        if (grid === list.spending) continue;
        grid.classList.add('packed');
        for (const slot of grid.children) {
          cardSizes.observe(slot);
          cardSizes.observe(slot.firstElementChild);
        }
      }
    }
    for (const [key, label, rows] of groups) {
      const button = element('button', label + ' ');
      const count = rows.length + matching(key).length;
      filterSelect.add(new Option(label+' '+count+'件',key));
      button.append(element('b', count));
      button.setAttribute('aria-label', label + ' ' + count);
      button.dataset.key = key;
      button.addEventListener('click', () => select(key, rows));
      filters.append(button);
    }
    select(filter, groups.find(group => group[0] === filter)[2]);
  }
  renderGroups();
  message.replaceChildren();
  document.getElementById('notice').hidden = data.progressComplete !== false;
  dashboard.hidden = false;
  refresh.hidden = false;
  clear.hidden = false;
  login.hidden = true;
}

function reloadDashboard() {
  resetView();
  void restoreSession();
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

function loginFailed() {
  client = undefined;
  unavailable('AUTH_REQUIRED');
  login.disabled = false;
}

async function prepare() {
  dashboardSnapshot.clear();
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
        if (response.error || response.state !== challenge.state || !response.code) {
          return loginFailed();
        }
        client = undefined;
        message.textContent = '本人確認と読み込みを行っています…';
        try {
          const result = await request('read', {code: response.code, state: challenge.state, bindingSecret});
          if (current !== generation) return;
          if (!result?.ok) {
            unavailable(result?.code);
          } else {
            rememberSession(result.token);
            showDashboard(result.data);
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
        loginFailed();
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

// Opt-in, local-only viewport readings. Never inspect dashboard text or storage.
let stopViewportCheck, noteViewportCheck;
function viewportCheck() {
  stopViewportCheck?.();
  if (location.hash !== '#viewport-check' || window.top !== window) return;
  const panel = element('aside');
  panel.id = 'viewportCheck';
  const close = element('button','閉じる');
  const values = element('div');
  const result = element('p','診断中…');
  panel.append(close,result,element('b','画面幅 / ページ幅 / 表示幅 / 倍率'),values);
  document.body.append(panel);
  const view = window.visualViewport;
  const root = document.documentElement;
  // Freeze a short result so selecting text cannot change the reading.
  let reason = 'A', first, frame;
  let timer;
  function diagnose(code) {
    const percent = view ? Math.round(view.scale*100) : 0;
    result.textContent = '診断 '+code+'-'+percent;
    measure();
  }
  noteViewportCheck = code => { reason = code; };
  function finishCheck() {
    timer = setTimeout(() => diagnose(reason),5000);
  }
  if (document.readyState === 'complete') finishCheck();
  else window.addEventListener('pageshow',finishCheck,{once:true});
  function measure() {
    frame = 0;
    const width = root.clientWidth;
    const page = root.scrollWidth;
    const scale = view ? Math.round(view.scale*100)+'%' : '—';
    const sample = [width,page,view ? Math.round(view.width) : '—',scale].join(' / ');
    first ??= sample;
    const flags = [];
    if (page > width+1) flags.push('横はみ出し');
    if (view?.scale > 1.01) flags.push('表示拡大');
    const text = '初回 '+first+'\n現在 '+sample+'\n'+(flags.join('・') || '横はみ出し・拡大なし');
    if (values.textContent !== text) values.textContent = text;
    panel.style.left = Math.max(0,view?.offsetLeft || 0)+'px';
    panel.style.top = Math.max(0,view?.offsetTop || 0)+'px';
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(measure);
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
  observer?.observe(document.body);
  window.addEventListener('resize',schedule);
  view?.addEventListener('resize',schedule);
  view?.addEventListener('scroll',schedule);
  stopViewportCheck = () => {
    noteViewportCheck = undefined;
    clearTimeout(timer);
    window.removeEventListener('pageshow',finishCheck);
    observer?.disconnect();
    window.removeEventListener('resize',schedule);
    view?.removeEventListener('resize',schedule);
    view?.removeEventListener('scroll',schedule);
    cancelAnimationFrame(frame);
    panel.remove();
    stopViewportCheck = undefined;
  };
  close.addEventListener('click',stopViewportCheck);
  measure();
}
window.addEventListener('hashchange',viewportCheck);
viewportCheck();

// A reload may restore Safari's old pinch scale even after pageshow.
// Start a fresh navigation before session restoration. The temporary marker
// guards against a second redirect even if Safari classifies it as a reload.
function reopenTabletReload() {
  const url = new URL(location.href);
  const marker = 'dot-reopen';
  if (url.searchParams.has(marker)) {
    url.searchParams.delete(marker);
    try { history.replaceState(history.state,'',url.href); } catch (_) {}
    noteViewportCheck?.('R');
    return false;
  }
  const navigation = performance.getEntriesByType('navigation')[0];
  const reload = navigation ? navigation.type === 'reload' : performance.navigation?.type === 1;
  if (reload && matchMedia('(any-pointer:coarse) and (min-width:700px) and (min-height:600px)').matches) {
    url.searchParams.set(marker,'1');
    try {
      location.replace(url.href);
      return true;
    } catch (_) {
      noteViewportCheck?.('X');
      return false;
    }
  }
  noteViewportCheck?.(reload ? 'B' : 'N');
  return false;
}

function initPages() {
  if (window.top !== window || location.protocol !== 'https:' ||
      !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint || '')) {
    unavailable('UNCONFIGURED');
    return;
  }
  if (reopenTabletReload()) return;
  login.addEventListener('click', () => {
    if (!client) {
      void restoreSession();
      return;
    }
    login.disabled = true;
    try {
      client.requestCode();
    } catch (_) {
      loginFailed();
    }
  });
  clear.addEventListener('click', logout);
  refresh.addEventListener('click', () => {
    resetView(true);
    void restoreSession();
  });
  window.addEventListener('storage', event => {
    if ((event.key === storageKey || event.key === null) && session && storedSession() !== session) {
      session = undefined;
      reloadDashboard();
    }
  });
  window.addEventListener('pagehide', () => {
    generation++;
    client = undefined;
    resetView();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) reloadDashboard();
  });
  void restoreSession();
}
