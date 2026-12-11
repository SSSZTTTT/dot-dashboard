render({
  actions: [
    {title: 'サンプル資料の確認', dueAt: '2026-12-15T18:00:00+09:00', reason: 'サンプルの差分を確認する'},
    {title: '仮の申請内容を見直す', dueAt: '2026-12-17T12:00:00+09:00', reason: '確認待ちの項目を整理する'}
  ],
  watches: [
    {title: 'サンプル配送状況', checkedAt: '2026-12-11T09:00:00+09:00', nextAt: '2026-12-12T09:00:00+09:00', reason: '配送予定の更新を待っている'},
    {title: '架空の申込枠', checkedAt: '2026-12-11T12:00:00+09:00', nextAt: '2026-12-13T12:00:00+09:00', reason: '次の受付枠の案内を確認する'}
  ],
  schedules: [
    {title: 'サンプル朝のまとめ', state: 'ok', lastRunAt: '2026-12-11T08:00:00+09:00', nextAt: '2026-12-12T08:00:00+09:00'},
    {title: '架空の更新チェック', state: 'unchanged', lastRunAt: '2026-12-11T10:00:00+09:00', nextAt: '2026-12-12T10:00:00+09:00'},
    {title: 'サンプル週末の確認', state: 'not_run', lastRunAt: '', nextAt: '2026-12-12T19:00:00+09:00'},
    {title: '仮の集計確認', state: 'unverified', lastRunAt: '2026-12-11T11:00:00+09:00', nextAt: ''},
    {title: 'サンプル夕方のまとめ', state: 'failed', lastRunAt: '2026-12-10T18:00:00+09:00', nextAt: '2026-12-11T18:00:00+09:00'}
  ]
}, true);
