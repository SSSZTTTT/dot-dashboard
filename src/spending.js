// The dashboard owns card layout, motion and the shared expiry timer.
function createSpendingView({element, icon, timestamp}) {
  // Billing includes billingCheckedAt even when the check date is unavailable.
  const isBilling = row => 'billingCheckedAt' in row;
  function heading(row) {
    return isBilling(row) ? '課金' : '通販';
  }

  function appendMonthly(row, {summary, info, status, spending, finished}) {
    const balance = element('div');
    balance.className = 'balance';
    summary.classList.add('has-balance');
    if (spending && !isBilling(row) && !finished && !row.cancelled) {
      if (row.state === 'failed') {
        const failure = status.cloneNode(true);
        summary.append(failure);
      }
      status.classList.add('month-state');
    }
    summary.append(balance);
    monthlyCards.set(balance, row);
    info.append(monthlyPanel(row.monthly));
    if (row.billingCheckedAt) {
      const note = element('div', '最終確認 ');
      note.className = 'verified';
      note.append(timestamp(row.billingCheckedAt), ' JST');
      info.append(note);
    }
  }

  const monthlyCards = new WeakMap();
  function monthBadges(target, entry, showPartial = true) {
    if (!Number.isSafeInteger(entry?.total)) return;
    if (showPartial && entry.partial) target.append(element('small','一部未確認'));
    if (entry.estimated === true) {
      const badge = element('small','概算を含む');
      badge.className = 'estimate';
      target.append(badge);
    }
  }
  function showCurrentBalance(balance, now) {
    const row = monthlyCards.get(balance);
    const month = new Date(now + 9 * 3600000).toISOString().slice(0, 7);
    const entry = row.monthly.find(m => m.month === month && m.interim);
    const checked = row.billingCheckedAt;
    const known = (checked === undefined || checked.startsWith(month)) && Number.isSafeInteger(entry?.total);
    const status = balance.parentElement?.querySelector('.month-state');
    if (status) {
      const reliable = known && !entry.reported;
      status.hidden = reliable && !entry.partial;
      status.textContent = !reliable ? '未確認' : entry.partial ? '一部未確認' : '';
      status.dataset.tone = 'warn';
    }
    balance.replaceChildren();
    balance.setAttribute('role','group');
    balance.setAttribute('aria-label','今月（' + Number(month.slice(5)) + '月）');
    if (known && entry.reported) balance.append(element('small', '当時の報告額'));
    const amount = element('strong', known ? yen(entry.total) : '今月は未確認');
    if (known && Number.isSafeInteger(entry.gross)) amount.setAttribute('aria-label', '差引後合計 ' + amount.textContent);
    if (known) monthBadges(balance,entry,false);
    balance.append(amount);
    return Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)), 1) - 9 * 3600000;
  }

  const yen = value => value.toLocaleString('ja-JP') + '円';
  function compareMonths(key,entries) {
    const today = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    const current = key===today.slice(0,7);
    const previousEnd = new Date(Date.parse(key+'-01T00:00:00Z')-86400000).toISOString();
    const previous = previousEnd.slice(0,7);
    const day = Number(today.slice(8));
    const end = Math.min(day,Number(previousEnd.slice(8,10)));
    const period = current ? key+'（1〜'+day+'日）と '+previous+'（1〜'+end+'日）' :
      key+' 全月と '+previous+' 全月';
    const a = entries.get(key), b = entries.get(previous);
    // Monthly totals and per-shop aggregates have no transaction dates.
    let result = '比較不可';
    if (current) result += '（日別データなし）';
    else if (key<today.slice(0,7) && [a,b].every(v=>Number.isSafeInteger(v?.total) && !v.interim && !v.partial)) {
      const diff = a.total-b.total;
      if (Number.isSafeInteger(diff)) result = (diff>0 ? '+' : '')+yen(diff);
    }
    const notes = [];
    if (current) return ['前月比 '+result,period].join('\n');
    for (const item of [a,b]) {
      if (item?.partial) notes.push(item.month+' 一部未確認');
      if (item?.estimated) notes.push(item.month+' 概算を含む');
    }
    return ['前月比 '+result,period,...notes].join('\n');
  }

  function monthlyPanel(months) {
    const panel = element('section');
    panel.className = 'monthly';
    panel.setAttribute('aria-label', '月別集計');
    if (!months.length) {
      const unavailable = element('div', '未集計（集計を取得できませんでした）');
      unavailable.className = 'amounts';
      panel.append(unavailable);
      return panel;
    }
    const entries = new Map(months.map(m => [m.month, m]));
    const initial = months.find(m => Number.isSafeInteger(m.total)) || months[0];
    const bounds = [...entries.keys()].sort();
    const first = bounds[0], last = bounds[bounds.length - 1];
    let selected = initial.month;
    const controls = element('div');
    controls.className = 'month-nav';
    function button(label) {
      const node = element('button');
      node.type = 'button';
      node.setAttribute('aria-label', label);
      node.append(icon('chev'));
      return node;
    }
    const back = button('前月');
    const toggle = button('年月を選択');
    const forward = button('翌月');
    const title = element('span');
    toggle.prepend(title);
    toggle.setAttribute('aria-expanded','false');
    controls.append(back, toggle, forward);
    const picker = element('div');
    picker.className = 'month-picker';
    picker.hidden = true;
    const year = element('select');
    const month = element('select');
    year.setAttribute('aria-label','集計年');
    month.setAttribute('aria-label','集計月');
    for (let y = Number(last.slice(0,4)); y >= Number(first.slice(0,4)); y--) {
      year.add(new Option(y + '年', String(y)));
    }
    const done = element('button', '完了');
    done.type = 'button';
    picker.append(year, month, done);
    const output = element('div');
    output.className = 'amounts';
    output.setAttribute('aria-live','polite');
    output.setAttribute('aria-atomic','true');
    const sites = element('div');
    sites.className = 'sites';
    sites.setAttribute('aria-live', 'polite');
    const deductions = button('差引の内訳');
    deductions.className = 'deductions';
    deductions.prepend(element('span', '差引の内訳'));
    deductions.addEventListener('click', () => {
      output.hidden = !output.hidden;
      deductions.setAttribute('aria-expanded', String(!output.hidden));
    });
    const comparison = element('div');
    comparison.className = 'comparison';
    panel.append(controls, picker, sites, deductions, output, comparison);
    function line(name, value, tag = 'b') {
      const item = element('div');
      item.append(element('span', name), element(tag, value));
      output.append(item);
      return item;
    }
    function render(key) {
      if (key < first || key > last) return;
      selected = key;
      const [y,m] = key.split('-');
      title.textContent = y + '年' + Number(m) + '月';
      toggle.setAttribute('aria-label', title.textContent + '、年月を選択');
      back.disabled = key === first;
      forward.disabled = key === last;
      if (month.value.slice(0,4) !== y) {
        year.value = y;
        month.replaceChildren();
        for (let i = 1; i <= 12; i++) {
          const value = y + '-' + String(i).padStart(2,'0');
          if (value >= first && value <= last) month.add(new Option(i + '月',value));
        }
      }
      month.value = key;
      comparison.textContent = compareMonths(key,entries);
      const entry = entries.get(key);
      const known = Number.isSafeInteger(entry?.total);
      sites.replaceChildren();
      sites.hidden = true;
      deductions.hidden = true;
      deductions.setAttribute('aria-expanded', 'false');
      output.hidden = false;
      output.replaceChildren();
      output.classList.remove('shopping');
      if (!known) {
        line('合計', '未集計', 'strong');
        return;
      }
      if ([entry.gross, entry.points, entry.vouchers, entry.refunds].every(Number.isSafeInteger)) {
        sites.hidden = false;
        if (entry.sites?.length) {
          const total = element('div');
          const label = entry.partial ? '確認できた分' : '';
          total.append(element('div', '差引後合計' + (label ? '（' + label + '）' : '')), element('strong', yen(entry.total)));
          monthBadges(total.firstChild,entry);
          sites.append(total, element('h4', 'サイト別合計'));
          for (const site of entry.sites) {
            const item = element('div');
            item.append(element('span', site.name), element('b', yen(site.total)));
            sites.append(item);
          }
          deductions.hidden = false;
          output.hidden = true;
        } else {
          sites.append(element('p', 'サイト別の内訳はありません'));
        }
        output.classList.add('shopping');
        line('差引前合計', yen(entry.gross));
        for (const [name, amount] of [['利用ポイント', entry.points], ['商品券等', entry.vouchers], ['返金', entry.refunds]]) {
          line(name, (amount > 0 ? '−' : '') + yen(amount));
        }
        const net = line('差引後合計', yen(entry.total), 'strong');
        monthBadges(net.firstChild,entry);
        if (entry.partial) {
          net.firstChild.append(element('small', '確認できた分'));
        }
        return;
      }
      const label = entry.partial ? '確認できた分' : entry.reported ? '当時の報告額' : '合計';
      const total = line(label, yen(entry.total), 'strong');
      monthBadges(total.firstChild,entry);
      if (entry.partial) output.firstChild.className = 'partial';
      for (const game of entry.games || []) line(game.name, yen(game.total));
      if (Number.isSafeInteger(entry.google) && Number.isSafeInteger(entry.apple)) {
        line('Google Play', yen(entry.google));
        line('Apple', yen(entry.apple));
      }
    }
    function move(delta) {
      const [y,m] = selected.split('-').map(Number);
      render(new Date(Date.UTC(y,m - 1 + delta,1)).toISOString().slice(0,7));
    }
    function showPicker(open) {
      picker.hidden = !open;
      toggle.setAttribute('aria-expanded',String(open));
      if (!open) toggle.focus();
    }
    back.addEventListener('click', () => move(-1));
    forward.addEventListener('click', () => move(1));
    toggle.addEventListener('click', () => showPicker(picker.hidden));
    done.addEventListener('click', () => showPicker(false));
    picker.addEventListener('keydown', e => { if (e.key === 'Escape') showPicker(false); });
    year.addEventListener('change', () => {
      const key = year.value + selected.slice(4);
      render(key < first ? first : key > last ? last : key);
    });
    month.addEventListener('change', () => render(month.value));
    render(initial.month);
    return panel;
  }

  return {heading, appendMonthly, showCurrentBalance};
}
