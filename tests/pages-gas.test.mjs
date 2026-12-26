import {createHash, createHmac, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

test('Events use real JST endpoints, keep only latest stable IDs and isolate invalid rows', () => {
  const at = Date.parse('2032-12-24T00:01:00+09:00');
  const end = '2032-12-24 03:59';
  const link = 'https://calendar.google.com/calendar/event?eid=fictional';
  const rows = [
    ['イベントID','イベント名','開始（JST）','実終了（JST）','詳細URL','更新（JST）'],
    ['x','架空A','2032-12-20 10:00',end,link,'2032-12-23 18:00'],
    ['x','旧名','2032-12-20 10:00','2032-12-23 23:59','','2032-12-23 05:00'],
    [],
    ['y','別期限','2032-12-21 10:00',end,'https://calendar.google.com.example.test/','2032-12-23 18:00'],
    ['z','不明','2032-12-22 10:00','2032-12-32 00:00','','2032-12-23 18:00'],
    ['w','終了済み','2032-12-22 10:00','2032-12-24 00:01','','2032-12-23 18:00']
  ];
  let now=at;
  const ctx=vm.createContext({Date:class extends Date { static now(){return now;} },
    Sheets:{Spreadsheets:{Values:{get:()=>({values:rows})}}}});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs',import.meta.url),'utf8'),ctx);
  const result=ctx.readEvents_('synthetic-id');
  assert.equal(result.incomplete,true);
  assert.deepEqual(Array.from(result.items,x=>x.name),['架空A','別期限']);
  assert.equal(result.items[0].url,link);
  assert.equal(result.items[1].url,undefined);
  now=Date.parse('2032-12-23T18:59:00Z');
  assert.equal(ctx.readEvents_('synthetic-id').items.length,0);
  for (const [path,valid] of [
    ['https://arknights.jp/news/000000',true],['https://www.arknights.jp/news/000000/',true],
    ['https://arknights.jp.example.test/news/000000',false],['https://arknights.jp/other/000000',false],
    ['http://arknights.jp/news/000000',false],['https://arknights.jp/news/000000?x=y',false]]) {
    rows.push(['news:dummy','予告','2033-01-10 10:00','2033-01-20 10:00',path,'2032-12-23 18:00']);
    const [future]=ctx.readEvents_('synthetic-id').items;
    assert.equal(future.newsUrl,valid ? path : undefined);
    assert.equal(future.url,undefined);
    rows.pop();
  }
  for (const [path,valid] of [
    ['https://dummy-festival-2033.arknights.jp/',true],['https://dummy.arknights.jp/play/',true],
    ['http://dummy.arknights.jp/',false],['https://www.arknights.jp/other',false],
    ['https://dummy.arknights.jp.example.test/',false],['https://dummy.arknights.jp@evil.example/',false],
    ['https://notarknights.jp/',false],['https://dummy.arknights.jp:9999/',false]]) {
    rows.push(['web:dummy','架空（Webイベント）','2032-12-31 10:00','2033-01-05 10:00',path,'2032-12-23 18:00']);
    const [web]=ctx.readEvents_('synthetic-id').items;
    assert.equal(web.webUrl,valid ? path : undefined);
    assert.equal(web.name,'架空（Webイベント）');
    rows.pop();
  }
  rows[0][3]='未確認';
  assert.throws(()=>ctx.readEvents_('synthetic-id'));
});

const totalsHeader = ['対象月','ポイント前合計（円）','利用ポイント（円）','商品券等（円）','返金（円）','差引後合計（円）'];
const reportHeader = ['当時の報告額（円）','集計状態'];
const memoHeader = ['メモID','紐づけ先タスク名','見出し','本文','表示期限（JST）','参照URL','状態','並び順'];

test('Pages GAS authorizes one-time Google codes and expires, renews, and revokes owner sessions', () => {
  let reads = 0;
  const manual = [['タスクID','タイトル','状態','メモ','版','完了前の状態','期限','最終進捗'],['sample','架空','返信待ち','','1']];
  let writes = 0, conflict = false, afterWrite = false;
  const shoppingReads = [];
  let exchanges = 0;
  let email = 'owner@example.test';
  let verified = true;
  let exchanged = false;
  let now = Date.now();
  let locked = false;
  let count = 3, badRow = false;
  let cardSettings = [];
  let memoTab = true;
  let eventReads = 0;
  const eventHeader = ['イベントID','イベント名','開始（JST）','実終了（JST）','詳細URL','更新（JST）'];
  const idleTime = 30 * 24 * 60 * 60 * 1000;
  const origin = 'https://sssztttt.github.io';
  const settings = {
    DOT_PAGES_ORIGIN: origin, DOT_OWNER_EMAIL: 'owner@example.test', DOT_OWNER_SUB: '123',
    DOT_OAUTH_CLIENT_ID: 'example.apps.googleusercontent.com', DOT_OAUTH_CLIENT_SECRET: 'test-only',
    DOT_TASKS_SHEET_ID: 'synthetic-id', DOT_SHOPPING_SHEET_ID: 'synthetic-shop'
  };
  const response = (code, body) => ({getResponseCode: () => code, getContentText: () => JSON.stringify(body)});
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    PropertiesService: {getScriptProperties: () => ({
      getProperties: () => ({...settings}),
      deleteProperty(key) {
        assert.ok(locked && key.startsWith('DOT_PERSONAL_V1_'));
        delete settings[key];
      },
      getProperty: key => settings[key],
      setProperty(key, value) {
        assert.ok(locked);
        settings[key] = value;
      }
    })},
    LockService: {getScriptLock: () => ({
      waitLock() {
        assert.ok(!locked);
        locked = true;
      },
      releaseLock() {
        assert.ok(locked);
        locked = false;
      }
    })},
    ContentService: {createTextOutput: text => text},
    HtmlService: {XFrameOptionsMode: {ALLOWALL: 'allow'}, createHtmlOutput: html => ({
      setXFrameOptionsMode: () => html
    })},
    Utilities: {
      getUuid: randomUUID,
      Charset: {UTF_8: 'utf8'}, DigestAlgorithm: {SHA_256: 'sha256'},
      computeDigest: (algo, data) => [...createHash(algo).update(data).digest()],
      computeHmacSha256Signature: (message, key) => [...createHmac('sha256', key).update(message).digest()]
    },
    UrlFetchApp: {fetch(url, options) {
      if (url === 'https://oauth2.googleapis.com/token') {
        exchanges++;
        assert.equal(options.payload.redirect_uri, origin);
        assert.equal(options.payload.client_secret, 'test-only');
        if (exchanged) return response(400, {});
        exchanged = true;
        return response(200, {access_token: 'fictional-token', token_type: 'Bearer'});
      }
      assert.equal(url, 'https://openidconnect.googleapis.com/v1/userinfo');
      assert.equal(options.headers.Authorization, 'Bearer fictional-token');
      return response(200, {sub: '123', email, email_verified: verified});
    }},
    Sheets: {Spreadsheets: {Values: {get(id,range) {
      assert.equal(id,'synthetic-id');
      if (range==="'開催イベント'!A1:F") {
        eventReads++;
        return {values:[eventHeader,['sample-private-key','架空の開催','2099-12-01 00:00','2099-12-24 03:59','','2099-12-20 09:00']]};
      }
      if (range==="'自分のタスク'!A2:"+(manual[0].length===16?"P":manual[0].length===9?"I":"H")+"2") {
        assert.ok(locked);
        if (conflict) manual[1][3] = '競合';
        return {values:[manual[1].slice()]};
      }
      assert.equal(range,"'自分のタスク'!A1:P");
      return {values:manual.map(row=>row.slice())};
    }, update(body,id,range,options) {
      assert.ok(locked);
      assert.equal(id,'synthetic-id');
      const rename = range === "'自分のタスク'!B2:E2";
      if (rename) assert.deepEqual(Array.from(body.values[0].slice(1,3)),[null,null]);
      else assert.equal(range,"'自分のタスク'!C2:"+(manual[0].length===16?"P":manual[0].length===9?"I":"H")+"2");
      assert.equal(options.valueInputOption,'RAW');
      assert.equal(body.values[0].length,rename ? 4 : manual[0].length-2);
      writes++;
      body.values[0].forEach((v,i)=>{if (v!==null) manual[1][i+(rename?1:2)]=v;});
      if (afterWrite) manual[1][3] = '競合後';
    }, batchGet(id, options) {
      if (id !== 'synthetic-id') {
        shoppingReads.push([id,...options.ranges]);
        return {valueRanges:[{values:[totalsHeader,['2025-04',900,30,10,20,840]]},
          {values:[reportHeader,[999,'メール確認分']]},
          {values:[['対象月','ショップ'],['2025-04','架空店'],['2025-04','架空店']]},
          {values:[['差引後の集計額（円）'],[321],[519]]}]};
      }
      reads++;
      assert.equal(id, 'synthetic-id');
      const ranges = ["'タスク一覧'!A6:A", "'タスク一覧'!C6:F", "'タスク一覧'!K6:K", "'タスク一覧'!M6:M", "'タスク一覧'!A2:A3", "'進捗記録'!A4:I", "'段階設定'!A4:G"];
      if (!cardSettings && options.ranges.length >= 9) throw new Error('No card settings tab');
      if (cardSettings) ranges.push("'カード設定'!A4:C", "'関連リンク'!A4:F", "'月次結果'!A3:C");
      if (options.ranges.length === 12 && !memoTab) throw Error('Missing memo tab');
      if (memoTab) ranges.push("'ダッシュボードメモ'!A1:I");
      ranges.push("'タスク一覧'!J6:J");
      assert.deepEqual([...options.ranges], ranges);
      return {valueRanges: [
        {values: [['状態'], ['停止'], ['有効'], [], ['有効'], ['有効']]},
        {values: [['タスク名', '実行時刻・頻度', '次回実行予定（JST）', '最終起動記録（JST）'],
          ['除外対象'], ['架空 <script>', '毎日', '2026/12/15 18:00'], [], ['架空の予定', 'メール受信'], ['架空のイベント', badRow ? '' : 'Gmail']]},
        {values: [['直近実行結果'], [], ['一部未確認'], [], ['未実行（予定前）'], ['正常']]},
        {values: [['結果確認日時（JST）'], [], ['2026-12-11 10:00 JST'], [], ['2026-12-11 10:00 JST'], ['2026-12-11 10:00 JST']]},
        {values: [['2026-12-11 03:00 JST 時点（毎日03:00差分更新）'], ['稼働中 ' + count + '件']]},
        {values: [['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示'],
          ['架空 <script>', '配送', '取得失敗', '2026-12-11 17:30'],
          ['架空 <script>', '配送', '国内配送', '2026-12-11 16:30'],
          ['架空 <script>', '配送', '国際輸送', '2026-12-11 14:30', '', '', '表示'],
          ['架空の予定', '作業', '進行中', '2026-12-11 09:30', '3', '5', '表示'],
          ['架空の予定', '作業', '更新なし', '2026-12-11 10:30']]},
        {values: []}, ...(cardSettings ? [{values: cardSettings}, {values: [
          ['タスク名','表示名','URL','順番','集計'],
          ['架空のイベント','案内','https://event.example.test/info',10]
        ]}, {values:[['タスク名','架空の予定'],['対象月','報告額（円）','集計状態'],
          ['2024-05','0','確定']]}] : []),
        ...(memoTab ? [{values:[memoHeader,['private-id','','架空の連絡','本文','','','表示']]}] : []),
        {values:[['タスクID'],[],['unique-test-key'],[],['same'],['same']]}
      ]};
    }}}}
  });
  for (const source of ['Read.gs', 'Code.gs']) {
    vm.runInContext(readFileSync(new URL('../gas-pages/' + source, import.meta.url), 'utf8'), context);
  }
  const nonce = 'a'.repeat(64);
  const post = input => context.doPost({parameter: {payload: JSON.stringify({origin, nonce, ...input})}});
  const result = html => {
    const argument = html.match(/postMessage\((.*),"https:\/\/sssztttt\.github\.io"\);/)[1];
    return JSON.parse(argument).result;
  };
  const bindingSecret = 'b'.repeat(64);
  const binding = createHash('sha256').update(bindingSecret).digest('hex');
  const prepared = result(post({action: 'prepare', binding}));
  assert.equal(prepared.personalSync,true);
  const state = prepared.state;
  const read = {action: 'read', bindingSecret, state, code: 'fictional-code'};
  assert.equal(context.doGet(), 'Dot dashboard read endpoint');
  assert.equal(context.doPost({parameter: {}}), 'Unavailable');
  assert.equal(result(post({action: 'read'})).code, 'AUTH_REQUIRED');
  assert.equal(result(post({action: 'resume', token: 'd'.repeat(64)})).code, 'AUTH_REQUIRED');
  assert.equal(result(post({...read, state: state.replace(/^\d+/, '1000000000000')})).code, 'AUTH_REQUIRED');
  assert.equal(result(post({...read, bindingSecret: 'c'.repeat(64)})).code, 'AUTH_REQUIRED');
  assert.equal(post({...read, origin: 'https://other.example.test'}), 'Unavailable');
  assert.equal(post({...read, origin: origin + '/dot-dashboard/'}), 'Unavailable');
  settings.DOT_OAUTH_CLIENT_SECRET = '';
  assert.equal(post(read), 'Unavailable');
  settings.DOT_OAUTH_CLIENT_SECRET = 'test-only';
  assert.equal(exchanges, 0);
  assert.equal(reads, 0);

  email = 'other@example.test';
  assert.equal(result(post(read)).code, 'AUTH_REQUIRED');
  email = 'owner@example.test';
  exchanged = false;
  verified = false;
  assert.equal(result(post(read)).code, 'AUTH_REQUIRED');
  assert.equal(reads, 0);
  assert.equal(shoppingReads.length, 0);
  assert.equal(eventReads,0);

  exchanged = false;
  verified = true;
  const html = post({...read, shoppingId:'ignored-client-id',ranges:['A1:Z']});
  assert.deepEqual(shoppingReads,[['synthetic-shop',"'月別集計'!B6:G","'月別集計'!I6:J","'注文明細'!C6:D","'注文明細'!I6:I"]]);
  assert.ok(!html.includes('synthetic-shop'));
  assert.ok(html.includes('\\u003cscript>'));
  const tasks = result(html).data.tasks;
  assert.equal(tasks[0].key,createHash('sha256').update('dot-card-v1:unique-test-key').digest('hex'));
  assert.equal(tasks[1].key,undefined);
  assert.equal(tasks[2].key,undefined);
  assert.ok(!html.includes('unique-test-key'));
  assert.deepEqual(result(html).data.memos,[{heading:'架空の連絡',body:'本文'}]);
  assert.ok(!html.includes('private-id'));
  assert.equal(eventReads,1);
  assert.ok(!html.includes('sample-private-key'));
  assert.equal(result(html).data.events.items[0].end,'2099-12-24T03:59:00+09:00');
  assert.equal(tasks.length, 3);
  assert.ok(result(html).data.progressComplete);
  assert.deepEqual(tasks[0].progress.confirmed.map(e => e.stage), ['国際輸送', '国内配送']);
  assert.equal(tasks[0].progress.stage, '取得失敗');
  assert.equal(tasks[0].progress.visible, true);
  assert.equal(tasks[1].progress.confirmed[0].done, 3);
  assert.equal(tasks[1].progress.confirmed[0].total, 5);
  assert.equal(tasks[2].progress, undefined);
  assert.equal(tasks[2].links[0].url, 'https://event.example.test/info');
  assert.equal(tasks[1].monthly.at(-1).total,0);
  assert.equal(tasks[1].monthly.find(m=>m.month === '2025-04').total,840);
  assert.deepEqual(tasks[1].monthly.find(m=>m.month === '2025-04').sites,[{name:'架空店',total:840}]);
  assert.equal(tasks[0].title, '架空 <script>');
  assert.equal(tasks[0].nextAt, '2026-12-15T18:00:00+09:00');
  assert.equal(tasks[0].checkedAt, '2026-12-11T10:00:00+09:00');
  assert.deepEqual(tasks.map(row => row.review), [true, false, false]);
  assert.equal(tasks[1].nextAt, '');
  assert.ok(tasks[1].waiting);
  assert.equal(result(html).data.reflectedAt, '2026-12-11T03:00:00+09:00');
  assert.ok(!html.includes('除外対象'));
  for (const privateValue of ['fictional-token', 'test-only', email, 'synthetic-id']) {
    assert.ok(!html.includes(privateValue));
  }
  assert.equal(reads, 1);
  assert.equal(result(post(read)).code, 'AUTH_REQUIRED');
  assert.equal(reads, 1);

  const {token} = result(html);
  assert.match(token, /^[a-f0-9]{64}$/);
  const sessions = () => JSON.parse(settings.DOT_PAGES_SESSIONS);
  assert.equal(sessions()[0].expiresAt, now + idleTime);
  assert.ok(!settings.DOT_PAGES_SESSIONS.includes(token));
  const resume = {action: 'resume', token};
  const add = {action:'savePersonal',id:'',title:'架空の作業',memo:'例',state:'要対応',due:''};
  assert.equal(result(post(add)).code,'AUTH_REQUIRED');
  assert.equal(result(post({...add,token:'a'.repeat(64)})).code,'AUTH_REQUIRED');
  assert.equal(result(post({...add,token,state:'bad'})).ok,false);
  settings.DOT_PERSONAL_V1_sample = JSON.stringify({id:'sample',revision:'1',title:'架空',
    state:'返信待ち',memo:'以前の編集',previous:'要対応',stamp:'legacy'});
  const created = result(post({...add,token})).personal;
  assert.equal(created.length,2);
  const edit = (row,patch={})=>result(post({...add,token,id:row.id,version:row.version,
    title:row.title,state:row.state,memo:row.memo,due:row.due,...patch}));
  assert.equal(created[0].memo,'以前の編集');
  assert.equal(created[0].pending,true);
  assert.equal(edit(created[0],{due:'2031-02-29'}).ok,false);
  assert.equal(edit(created[0],{range:'A1'}).ok,false);
  assert.equal(writes,0);
  const dated = edit(created[0],{due:'2032-02-29'}).personal[0];
  assert.equal(dated.progressAt,'');
  assert.equal(settings.DOT_PERSONAL_V1_sample,undefined);
  assert.equal(manual[1][3],'以前の編集');
  assert.equal(manual[1][6],'2032-02-29');
  assert.equal(edit(created[0]).code,'STALE');
  const finished = edit(dated,{state:'完了'}).personal[0];
  assert.equal(finished.previous,'返信待ち');
  assert.equal(finished.progressAt,new Date(now+32400000).toISOString().slice(0,16).replace('T',' '));
  assert.equal(result(post(resume)).data.personal[0].state,'完了');
  now += 60000;
  const restored = edit(finished,{state:finished.previous}).personal[0];
  assert.notEqual(restored.progressAt,finished.progressAt);
  now += 60000;
  assert.equal(edit(restored,{title:'　 '}).ok,false);
  const cleared = edit(restored,{due:''}).personal[0];
  assert.equal(cleared.progressAt,restored.progressAt);
  assert.equal(cleared.due,'');
  const changed = edit(cleared,{memo:'=1+1'}).personal[0];
  assert.notEqual(changed.progressAt,cleared.progressAt);
  assert.equal(manual[1][3],'=1+1');
  assert.equal(manual[1][4],'6');
  conflict = true;
  assert.equal(edit(changed,{state:'完了'}).code,'STALE');
  assert.equal(manual[1][3],'競合');
  assert.equal(writes,5);
  conflict = false;
  afterWrite = true;
  const fresh = result(post(resume)).data.personal[0];
  assert.equal(fresh.state,'返信待ち');
  assert.equal(edit(fresh,{due:'2032-03-03'}).code,'STALE');
  assert.equal(manual[1][3],'競合後');
  assert.equal(writes,6);
  manual.push(manual[1].slice());
  assert.equal(edit(fresh).ok,false);
  manual.pop();
  assert.equal(writes,6);
  afterWrite = false;
  const currentRow = ()=>result(post(resume)).data.personal[0];
  assert.equal(edit(currentRow(),{checkOn:'2032-03-04'}).ok,false);
  manual[0].push('次に確認する日');
  const priorCheck = currentRow();
  assert.equal(edit(priorCheck,{checkOn:'2032-02-31'}).ok,false);
  const checked = edit(priorCheck,{checkOn:'2032-03-04'}).personal[0];
  assert.equal(manual[1][8],'2032-03-04');
  assert.equal(checked.progressAt,priorCheck.progressAt);
  assert.equal(checked.due,priorCheck.due);
  assert.equal(edit(checked,{due:''}).personal[0].checkOn,'2032-03-04');
  assert.equal(edit(currentRow(),{checkOn:''}).personal[0].checkOn,'');
  assert.equal(manual[1][8],'');
  manual[1][3]='  架空のメモ  ';
  manual[1][7]='2032-02-29';
  manual[1][8]='2032-03-01';
  const before = manual[1].slice();
  const old = currentRow();
  assert.equal(edit(old,{title:''}).ok,false);
  assert.equal(edit(old,{title:'x'.repeat(101)}).ok,false);
  const renamed = edit(old,{title:' =架空の新名称 ',checkOn:old.checkOn}).personal[0];
  assert.equal(renamed.key,old.key);
  assert.equal(renamed.id,old.id);
  assert.equal(renamed.title,'=架空の新名称');
  before[1]=renamed.title;
  before[4]=String(Number(before[4])+1);
  assert.deepEqual(manual[1],before);
  assert.equal(edit(old,{title:'古い画面'}).code,'STALE');
  const refreshed = result(post(resume)).data;
  assert.equal(refreshed.personalTitleEdit,true);
  assert.deepEqual(refreshed.personal[0],renamed);
  manual[0].push('通知指定','通知日','種類','金額（円）','手続きURL','再表示指定','再表示日');
  const extended=result(post(resume)).data;
  assert.equal(extended.personalOptions,true);
  assert.equal(extended.personal[0].reminder,'');
  assert.equal(extended.personal[0].notifyOn,'');
  const options={defer:'1',returnOn:'',reminder:'3',notifyOn:'',kind:'サブスク更新',amount:'0',procedure:'https://example.org/account'};
  const paused=edit(extended.personal[0],{due:'2032-03-03',checkOn:'',options}).personal[0];
  assert.equal(paused.notifyOn,'2032-02-29');
  assert.equal(paused.returnOn,'2032-03-02');
  assert.equal(edit(paused,{due:'',options}).code,'INVALID');
  assert.equal(edit(paused,{options:{...options,defer:'日付',returnOn:paused.due}}).code,'INVALID');
  assert.equal(paused.progressAt,renamed.progressAt);
  assert.equal(edit(extended.personal[0],{options}).code,'STALE');
  assert.equal(edit(paused,{options:{...options,procedure:'javascript:bad'}}).code,'INVALID');
  // A title-only edit on the 16-column schema must preserve all reminder and subscription cells.
  const subscriptionBefore = manual[1].slice();
  const retitled = edit(paused,{title:'架空の契約名'}).personal[0];
  subscriptionBefore[1] = '架空の契約名';
  subscriptionBefore[4] = String(Number(subscriptionBefore[4])+1);
  assert.deepEqual(manual[1],subscriptionBefore);
  const shifted=edit(retitled,{due:'2032-03-04'}).personal[0];
  assert.equal(shifted.notifyOn,'2032-03-01');
  assert.equal(shifted.amount,'0');
  const fixed=edit(shifted,{options:{...options,reminder:'日付',notifyOn:'2032-03-02'}}).personal[0];
  assert.equal(edit(fixed,{due:'2032-03-02'}).code,'INVALID');
  const moved=edit(fixed,{due:'2032-03-02',options:{...options,reminder:''}}).personal[0];
  assert.equal(moved.notifyOn,'');
  assert.equal(moved.returnOn,'2032-03-01');
  const complete=edit(moved,{state:'完了'}).personal[0];
  assert.equal(complete.returnOn,'');
  assert.equal(complete.notifyOn,'');
  assert.equal(complete.kind,'サブスク更新');
  now += idleTime - 1;
  const exchangeCount = exchanges;
  assert.equal(result(post(resume)).data.tasks[0].title, '架空 <script>');
  settings.DOT_TASKS_SHEET_ID = 'another-synthetic-id';
  assert.equal(result(post(resume)).code, 'AUTH_REQUIRED');
  settings.DOT_TASKS_SHEET_ID = 'synthetic-id';
  assert.equal(exchanges, exchangeCount);
  assert.equal(sessions()[0].expiresAt, now + idleTime);
  now += idleTime;
  assert.equal(result(post(resume)).code, 'AUTH_REQUIRED');
  assert.equal(reads, 10);
  assert.equal(shoppingReads.length,10);

  const signIn = () => {
    exchanged = false;
    const challenge = result(post({action: 'prepare', binding})).state;
    return result(post({...read, state: challenge})).token;
  };
  const oldestToken = signIn();
  for (let index = 0; index < 4; index++) signIn();
  const latestToken = signIn();
  assert.equal(sessions().length, 5);
  assert.equal(result(post({...resume, token: oldestToken})).code, 'AUTH_REQUIRED');
  assert.ok(result(post({...resume, token: latestToken})).ok);
  cardSettings = [['タスク名','表示順'], ['架空のイベント','12345.75'], ['非表示の設定','1']];
  const ranked = result(post({...resume, token: latestToken})).data;
  assert.deepEqual(ranked.tasks.map(t => t.order), [undefined, undefined, 0]);
  assert.ok(!JSON.stringify(ranked).includes('12345.75'));
  assert.ok(!JSON.stringify(ranked).includes('非表示の設定'));
  memoTab = false;
  const missing = result(post({...resume, token: latestToken})).data;
  assert.deepEqual(missing.memos,[]);
  assert.deepEqual(missing.tasks,ranked.tasks);
  cardSettings = null;
  const legacy = result(post({...resume, token: latestToken})).data;
  assert.deepEqual(legacy.memos,[]);
  assert.deepEqual(legacy.tasks, tasks.map(({links,monthly,...rest}) => {
    if (rest.comparison) delete rest.comparison.links;
    return rest;
  }));
  assert.ok(legacy.progressComplete);
  badRow = true;
  const skipped = result(post({...resume,token:latestToken})).data;
  assert.equal(skipped.tasks.length,2);
  assert.equal(skipped.regularSkipped,1);
  badRow = false;
  // One more active task in A3 than in the rows must invalidate the regular list.
  count = 4;
  const partial = result(post({...resume, token: latestToken}));
  assert.equal(partial.ok,true);
  assert.equal(partial.data.tasks,null);
  assert.ok(Array.isArray(partial.data.personal));
  assert.ok(result(post({action: 'logout', token: latestToken})).ok);
  assert.equal(result(post({...resume, token: latestToken})).code, 'AUTH_REQUIRED');
  assert.equal(sessions().length, 4);
});

test('Read receipts union only authenticated, signed snapshots and expire without touching pins', () => {
  let now=Date.parse('2028-05-01T10:00:00Z'), locked=false, writes=0;
  const key='DOT_CHANGE_RECEIPTS_V1';
  const storage={DOT_DASHBOARD_PINS_V1:'unchanged'};
  const props={getProperty:k=>storage[k],setProperty(k,v) {
    assert.ok(locked);
    assert.ok([key,'DOT_PAGES_SESSIONS'].includes(k));
    if (k===key) writes++;
    storage[k]=v;
  }};
  const config={secret:'test-only',owner:'owner@example.test',subject:'123',sheet:{},props};
  const ctx=vm.createContext({
    Date:class extends Date { static now() {return now;} },
    Utilities:{Charset:{},computeHmacSha256Signature:(message,secret)=>
      [...createHmac('sha256',secret).update(message).digest()]},
    LockService:{getScriptLock:()=>({waitLock(){assert.ok(!locked);locked=true;},releaseLock(){locked=false;}})}
  });
  vm.runInContext(readFileSync(new URL('../gas-pages/Code.gs',import.meta.url),'utf8'),ctx);
  const a='1'.repeat(64), b='2'.repeat(64), x='a'.repeat(64), y='b'.repeat(64);
  const snapshot=()=>{
    const data={tasks:[{title:'架空のカード',comparison:{amount:x,links:[y]}}],fetchedAt:new Date(now).toISOString()};
    ctx.attachReceipts_(data,config);
    return data.receipts;
  };
  const request=(input,c=config)=>ctx.pagesDispatch_(input,c);
  const original=snapshot();
  const ack={action:'markRead',token:a,at:now,tickets:[original.tickets[x].ticket]};
  assert.equal(request(ack).code,'AUTH_REQUIRED');
  assert.equal(request({action:'resume',token:b}).code,'AUTH_REQUIRED');
  assert.equal(request({...ack,token:undefined}).code,'AUTH_REQUIRED');
  ctx.updatePagesSession_(config,'issue',a);
  ctx.updatePagesSession_(config,'issue',b);
  assert.equal(request(ack,{...config,owner:'other@example.test'}).code,'AUTH_REQUIRED');
  for (const invalid of [{at:now-1},{tickets:[x]},{tickets:[]},{tickets:Array(51).fill(ack.tickets[0])},{url:'ignored'}]) {
    assert.equal(request({...ack,...invalid}).code,'RECEIPT_INVALID');
  }
  assert.equal(writes,0);
  now+=500;
  const next=snapshot();
  assert.equal(request({...ack,token:b,at:now,tickets:[next.tickets[y].ticket]}).ok,true);
  assert.equal(request({...ack,tickets:[...ack.tickets,...ack.tickets]}).count,1);
  assert.equal(request(ack).ok,true);
  assert.equal(request({...ack,tickets:[original.tickets[y].ticket]}).ok,true);
  assert.equal(writes,2);
  assert.equal(snapshot().tickets[x].through,original.at);
  assert.equal(snapshot().tickets[y].through,next.at);
  const stored=JSON.parse(storage[key]);
  assert.equal(Object.keys(stored).length,2);
  assert.ok(Object.entries(stored).every(([id,stamp])=>/^[a-f0-9]{32}$/.test(id) &&
    !x.includes(id) && !y.includes(id) && [original.at,next.at].includes(stamp)));
  now=original.at+86400000;
  assert.equal(request(ack).code,'RECEIPT_INVALID');
  assert.equal(snapshot().tickets[x].through,0);
  assert.equal(snapshot().tickets[y].through,next.at);
  now+=500;
  assert.equal(snapshot().tickets[y].through,0);
  assert.equal(storage[key],'{}');
  assert.equal(storage.DOT_DASHBOARD_PINS_V1,'unchanged');
  assert.equal(locked,false);
});

test('Only valid owner sessions can read and save an ordered set under the generation lock', () => {
  const properties = {};
  const manual = ['a','架空のタスク','返信待ち','','1'];
  let locked = false, reads = 0, activeCount = 4;
  const config = {secret:'test-secret',owner:'owner@example.test',origin:'https://sample.example.test',
    sheet:{sheetId:'fake-sheet',ranges:[]},
    props:{getProperties:()=>({...properties}),getProperty:k=>properties[k], setProperty(k,v) {
      assert.ok(locked);
      assert.ok(['DOT_PAGES_SESSIONS','DOT_DASHBOARD_PINS_V1'].includes(k));
      properties[k]=v;
    }}};
  const ctx = vm.createContext({
    Utilities:{Charset:{},DigestAlgorithm:{},
      computeHmacSha256Signature:(message,key)=>[...createHmac('sha256',key).update(message).digest()],
      computeDigest:(_,data)=>[...createHash('sha256').update(data).digest()]},
    LockService:{getScriptLock:()=>({
      waitLock(){assert.ok(!locked);locked=true;},releaseLock(){locked=false;}
    })},
    Sheets:{Spreadsheets:{Values:{get(id,range) {
      assert.equal(range,"'自分のタスク'!A1:P");
      return {values:[['タスクID','タイトル','状態','メモ','版','完了前の状態','期限','最終進捗'],manual]};
    },batchGet(id,opts) {
      reads++;
      assert.ok(locked);
      assert.equal(id,'fake-sheet');
      assert.deepEqual([...opts.ranges],["'タスク一覧'!A6:A","'タスク一覧'!J6:J","'タスク一覧'!A3"]);
      return {valueRanges:[{values:[['状態'],['有効'],['有効'],['停止'],['有効'],['有効']]},
        {values:[['タスクID'],['a'],['b'],['c'],['d'],['d']]},{values:[['稼働中 ' + activeCount + '件']]}]};
    }}}}
  });
  for (const file of ['Read.gs','Code.gs']) vm.runInContext(readFileSync(new URL('../gas-pages/'+file,import.meta.url),'utf8'),ctx);
  const one='a'.repeat(64), two='b'.repeat(64);
  const [a,b,c,d] = ['a','b','c','d'].map(ctx.cardKey_);
  const invoke = (input,settings=config)=>JSON.parse(JSON.stringify(ctx.pagesDispatch_(input,settings)));
  const write = {action:'savePins',token:one,version:0,keys:[b,a]};
  const read = {action:'readPins',token:two};
  assert.equal(invoke(write).code,'AUTH_REQUIRED');
  assert.equal(invoke(read).code,'AUTH_REQUIRED');
  ctx.updatePagesSession_(config,'issue',one);
  ctx.updatePagesSession_(config,'issue',two);
  assert.equal(invoke(write,{...config,owner:'someone@example.test'}).code,'AUTH_REQUIRED');
  assert.equal(invoke({...write,token:undefined}).code,'AUTH_REQUIRED');
  assert.equal(invoke({...write,token:'e'.repeat(64)}).code,'AUTH_REQUIRED');
  assert.equal(reads,0);
  assert.deepEqual(invoke(read).pins,{version:0,keys:[]});
  for (const keys of [[a,a],[c],[d],['bad'],[12],null,a,[...Array(51)].map((_,i)=>i.toString(16).padStart(64,'0'))]) {
    assert.equal(invoke({...write,keys}).code,'PIN_INVALID');
  }
  assert.equal(invoke({...write,property:'other'}).code,'PIN_INVALID');
  assert.equal(invoke({...write,version:'0'}).code,'PIN_INVALID');
  activeCount = 5;
  assert.equal(invoke(write).code,'PIN_INVALID');
  activeCount = 4;
  assert.equal(properties.DOT_DASHBOARD_PINS_V1,undefined);
  assert.deepEqual(invoke(write),{ok:true,version:1});
  assert.deepEqual(invoke(read).pins,{version:1,keys:[b,a]});
  assert.equal(invoke({...write,token:two,keys:[]}).code,'PIN_CONFLICT');
  assert.deepEqual(JSON.parse(properties.DOT_DASHBOARD_PINS_V1),{version:1,keys:[b,a]});
  assert.equal(invoke({...write,token:two,keys:[a,b],version:1}).version,2);
  assert.deepEqual(invoke({...read,token:one}).pins.keys,[a,b]);
  ctx.updatePagesSession_(config,'logout',two);
  assert.equal(invoke(read).code,'AUTH_REQUIRED');
  assert.equal(invoke({...write,token:two,keys:[],version:2}).code,'AUTH_REQUIRED');
  assert.equal(invoke({...write,keys:[],version:2}).version,3);
  assert.deepEqual(invoke({...read,token:one}).pins,{version:3,keys:[]});
  const key = ctx.personalRows_(config)[0].key;
  assert.notEqual(key,a);
  assert.equal(invoke({...write,version:3,keys:[a,key,b],personal:true}).version,4);
  manual[1] = '架空の改名';
  assert.equal(ctx.personalRows_(config)[0].key,key);
  assert.equal(invoke({...write,version:4,keys:[b,a]}).code,'PIN_CONFLICT');
  manual[2] = '完了';
  assert.equal(invoke({...write,version:4,keys:[b,a],personal:true}).code,'PIN_CONFLICT');
  assert.equal(invoke({...write,version:4,keys:[b,key,a],personal:true}).version,5);
  manual[2] = '要対応';
  assert.deepEqual(invoke({...read,token:one}).pins.keys,[b,key,a]);
  assert.equal(invoke({...write,version:5,keys:[a],personal:true}).version,6);
  manual[2] = '完了';
  assert.equal(invoke({...write,version:6,keys:[a,key],personal:true}).code,'PIN_INVALID');
  assert.equal(locked,false);
});

test('Explicit IDs preserve settings on rename, with no accidental name fallback', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const a = {title:'改名後'}, b = {title:'旧名'}, c = {title:'同名'}, d = {title:'同名'};
  const tasks = [a,b,c,d];
  const ids = new Map([['id-a',a],['id-b',b],['id-c',c],['id-d',d]]);
  ctx.attachCardOrder_(tasks,[['タスク名','表示順','タスクID'],['旧名',10,'id-a'],['旧名',1,'unknown'],
    ['同名',2],['同名',20,'id-c']],ids);
  assert.deepEqual(tasks.map(t=>t.order),[0,undefined,1,undefined]);
  const url = 'https://sample.example.test/info';
  ctx.attachLinks_(tasks,[['タスク名','表示名','URL','順番','集計','タスクID'],
    ['旧名','案内',url,2,'','id-a'],['旧名','別件',url,1,'','unknown'],['同名','別件',url]],ids);
  assert.equal(a.links[0].url,url);
  assert.ok(!b.links && !c.links && !d.links);
  const loose = ctx.attachMemos_(tasks,[[...memoHeader,'タスクID'],
    ['x','旧名','期限','','','','表示','','id-a'],['y','旧名','孤立','','','','表示','','unknown'],
    ['z','','単独','','','','表示']],Date.now(),ids);
  assert.equal(a.memos[0].heading,'期限');
  assert.equal(b.memos,undefined);
  assert.deepEqual(Array.from(loose,m=>m.heading),['孤立','単独']);
  const settings = [['タスク名','区分','順番','段階キー','表示名','対応する進捗','タスクID'],
    ['旧名','配送','1','start','出発','受付','id-a'],['旧名','配送','2','goal','到着','配達完了','id-a']];
  const rows = [['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示','段階キー','タスクID'],
    ['旧名','配送','','2028-01-02 10:00','','','表示','start','id-a'],
    ['旧名','配送','要対応','2028-01-02 11:00','','','','','id-a'],
    ['旧名','配送','受付','2028-01-02 10:00','','','表示','','unknown']];
  const milestones = new Map();
  assert.equal(ctx.attachProgress_(tasks,rows,settings,[],ids,milestones),true);
  assert.equal(a.progress.confirmed[0].stage,'出発');
  assert.equal(a.action,'要対応');
  assert.equal(b.progress,undefined);
  assert.equal(milestones.get(a)[1],0);
  assert.ok(!JSON.stringify(tasks).includes('id-a'));
});

test('Comparison hashes ignore check timestamps and labels, separate months and include only known amounts', () => {
  const ctx = vm.createContext({Utilities:{DigestAlgorithm:{},Charset:{},computeHmacSha256Signature:(message,key) =>
    [...createHmac('sha256',key).update(message).digest()]}});
  for (const file of ['Read.gs','Code.gs']) vm.runInContext(readFileSync(new URL('../gas-pages/'+file,import.meta.url),'utf8'),ctx);
  const task = {key:'abc',monthly:[{month:'2028-01',total:1234567,interim:true}],
    links:[{url:'https://sample.example.test/info',label:'元の見出し'}]};
  function compute(index,day=1) {
    ctx.comparisonFields_([task],new Map([[task,[['a','b','c'],index]]]),true,Date.UTC(2028,0,day),'test-only');
    return JSON.parse(JSON.stringify(task.comparison));
  }
  const first = compute(0);
  assert.ok(!JSON.stringify(first).includes('1234567'));
  assert.ok(!JSON.stringify(first).includes('sample.example'));
  task.links[0].label='変更後';
  assert.deepEqual(compute(0,2),first);
  task.monthly[0].total = 0;
  const second = compute(1);
  assert.notEqual(first.amount,second.amount);
  assert.deepEqual(second.earlier,[first.stage]);
  assert.equal(compute(1,32).amount,undefined);
});

test('Memos match exact parents and expire after the last JST minute without changing task order', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const rows = [memoHeader,
    ['a','架空の予定','期限あり','本文','2028-02-29 23:59','https://sample.example.test/info','表示',10],
    ['b','','独立','','','javascript:alert(1)','表示',4],
    ['c','架空','未一致','','','','表示',1],
    ['d','架空の予定','表示しない','','','','非表示'],
    ['e','','不正','','2028-02-30 16:00','','表示'],
    ['f','','除外','','2028-02-29','','表示'],
    ['b','','重複','','','','表示'],
    ['g','架空の予定','先頭','','','https://name@host.example.test','表示',2]];
  const now = Date.parse('2028-02-29T14:59:59.999Z');
  const tasks = [{title:'別件'},{title:'架空の予定'}];
  const memos = ctx.attachMemos_(tasks,rows,now);
  assert.deepEqual(JSON.parse(JSON.stringify(memos)),[{heading:'未一致',body:''},{heading:'独立',body:''}]);
  assert.equal(tasks[0].memos,undefined);
  assert.deepEqual(Array.from(tasks[1].memos,m=>m.heading),['先頭','期限あり']);
  assert.equal(tasks[1].memos[0].url,undefined);
  assert.equal(tasks[1].memos[1].url,rows[1][5]);
  const after = [{title:'架空の予定'}];
  ctx.attachMemos_(after,rows,now+1);
  assert.deepEqual(Array.from(after[0].memos,m=>m.heading),['先頭']);
  assert.equal(ctx.attachMemos_(tasks,undefined,now).length,0);
});

test('Private links remain available across verified months, missing periods and read failures', () => {
  let fail = false, reads = 0;
  const head = ['年月','Apple','Google Play','作品甲合計','Apple','Google Play','作品乙合計','全体 合計'];
  const day = Date.parse('2026-12-01T00:00:00Z') / 86400000 + 25569;
  const values = [day, 100, 100, 200, 100, 100, 200, 400];
  const older = [day-30, 100, 200, 300, 200, 100, 300, 600];
  const history = [older, values, [day+31,0,0,0,0,0,0,0], [day-61,0,0,0,0,0,0,0]];
  let verified = '最終確認：2027-01-02';
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return Date.parse('2027-01-03T00:00:00Z'); } },
    Sheets:{Spreadsheets:{Values:{batchGet(id, options) {
      reads++;
      assert.equal(id, 'sample-workbook');
      assert.deepEqual([...options.ranges], ["'月別集計'!A3","'月別集計'!C4","'月別集計'!A6:H7","'月別集計'!A9:H"]);
      if (fail) throw Error('unavailable');
      return {valueRanges:[{values:[['確認できたのは2026年11月以降']]},{values:[[verified]]},
        {values:[['','作品甲','','','作品乙'],head]},{values:history}]};
    }}}}
  });
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const config = [['タスク名','表示名','URL','順番','集計'],
    ['例','案内','https://sample.example.test/a',20],
    ['例','表','https://docs.google.com/spreadsheets/d/sample-workbook/edit#gid=42',10,'月別集計'],
    ['例','重複','https://sample.example.test/a',30],
    ['例','危険','javascript:void(0)'], ['例','無効','http://sample.example.test'],
    ['例','認証','https://name@host'], ['停止','除外','https://example.test/']];
  let checkedAt;
  function run(state='ok') {
    const row = {title:'例', lastRunAt:'2027-01-02T03:00:00+09:00', state};
    const other = {title:'他'};
    ctx.attachLinks_([row,other],config);
    checkedAt = row.billingCheckedAt;
    assert.equal(other.links,undefined);
    assert.deepEqual(Array.from(row.links,l => l.label), ['表','案内']);
    return JSON.parse(JSON.stringify(row.monthly));
  }
  assert.ok(run('failed').every(entry => entry.total === undefined));
  assert.equal(reads,1);
  const entries = run();
  assert.deepEqual(entries.map(e => e.month),['2027-01','2026-12','2026-11','2026-10']);
  assert.deepEqual(entries.map(e => e.total),[undefined,400,600,undefined]);
  assert.deepEqual(entries[1],{month:'2026-12',total:400,apple:200,google:200,
    games:[{name:'作品甲',total:200},{name:'作品乙',total:200}]});
  values[1] = '';
  assert.equal(run()[1].apple,undefined);
  assert.equal(run()[1].total,400);
  values[7] = 0;
  assert.equal(run()[1].total,undefined);
  values[7] = 400;
  history.push(values);
  assert.equal(run()[1].total,undefined);
  history.pop();
  verified = '最終確認：2026-12-31';
  assert.equal(run()[1].total,undefined);
  assert.equal(run()[2].total,600);
  assert.equal(checkedAt,'');
  verified = '最終確認：2027-01-01 00:00';
  assert.equal(run()[0].total,0);
  assert.equal(checkedAt,'2027-01-01T00:00:00+09:00');
  assert.equal(run()[0].interim,true);
  assert.equal(run()[1].total,400);
  history[2].splice(1,7,10,0,10,0,15,15,25);
  assert.equal(run()[0].total,25);
  history.push(history[2]);
  assert.equal(run()[0].total,undefined);
  history.pop();
  for (verified of ['最終確認：2026-12-31 23:59','最終確認：2027-01-03 09:01',
                    '最終確認：2027-01-02 24:00','最終確認：2027-01-02','']) {
    assert.equal(run()[0].total,undefined);
  }
  fail = true;
  assert.deepEqual(run(),[]);
  assert.equal(checkedAt,'');
});

test('Private monthly results distinguish absent, partial, zero and duplicate closed months', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const now = Date.parse('2026-12-31T15:00:00Z');
  const rows = [['タスク名','例'],['対象月','報告額（円）','集計状態'],
    ['2026-10','0','確定'],['2026-09','1,200','確認できた分'],['2026-08','','確定'],
    ['2026-07','50','確定'],['2026-07','50','確定'],['2026-06','700',''],
    ['2026-05','20.3','確定'],['2026-04','17','不明'],['2027-01','40','確定'],['無効','5','確定']];
  const task = {title:'例'}, other = {title:'別'};
  ctx.attachMonthlyResults_([task,other],rows,now);
  assert.deepEqual(JSON.parse(JSON.stringify(task.monthly)),[
    {month:'2026-12'}, {month:'2026-10',total:0}, {month:'2026-09',total:1200,partial:true},
    {month:'2026-08'}, {month:'2026-07'}, {month:'2026-06'}, {month:'2026-05'}, {month:'2026-04'}]);
  assert.equal(other.monthly,undefined);
  const blank = {title:'例'};
  ctx.attachMonthlyResults_([blank], rows.slice(0,2), now);
  assert.deepEqual(JSON.parse(JSON.stringify(blank.monthly)),[{month:'2026-12'}]);
  const existing = {title:'例', monthly:[]};
  ctx.attachMonthlyResults_([existing],rows,now);
  assert.deepEqual(existing.monthly,[]);
});

test('Group net by shop and month, suppress incomplete or mismatched breakdowns', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const months = new Map([
    ['2025-01',{gross:1800,total:1200}], ['2025-02',{gross:100,total:0}],
    ['2025-03',{gross:100,total:100}], ['2025-04',{gross:150,total:150}],
    ['2025-05',{total:1200}], ['2025-06',{gross:100,total:100}]
  ]);
  ctx.attachShopTotals_(months,[['対象月','ショップ'],['2025-01','例A'],['2025-01','例B'],
    ['2025-01','例A'],['2025-01','例B'],['2025-02','例A'],['2025-03','例C'],
    ['2025-04','例D'],['2025-04',''],['2025-05','例A'],['2025-06','例E'],['2025-06','例F']],
    [['差引後の集計額（円）'],[400],[500],[400],[-100],[0],[99],[150],[0],[1200],[100],[]]);
  assert.deepEqual(JSON.parse(JSON.stringify(months.get('2025-01').sites)),[{name:'例A',total:800},{name:'例B',total:400}]);
  assert.equal(months.get('2025-02').sites[0].total,0);
  for (const month of ['2025-03','2025-04','2025-05','2025-06']) assert.equal(months.get(month).sites,undefined);
  assert.equal(months.get('2025-03').total,100);
});

test('Monthly deductions use verified aggregates only and preserve reports on errors', () => {
  const amounts = [totalsHeader,
    ['2027-02',2000,200,300,100,1400], ['2027-01',1200,0,10,0,1190],
    ['2026-12',800,0,0,0,800], ['2026-11',750,'',0,0,750], ['2026-10',100,0,0,0,80],
    ['2026-09','','','','',0], ['2026-08',500,500,0,0,0], ['2027-03',900,0,0,0,900]];
  const states = [reportHeader, ['', '確定'],[300,'確認できた分'],['','メール確認分'],
    ['','確定'],[58,'確定'],['','明細のみ'],['','確定'],['','確定']];
  let offline = false;
  const ctx = vm.createContext({Sheets:{Spreadsheets:{Values:{batchGet() {
    if (offline) throw new Error('Unavailable');
    return {valueRanges:[{values:amounts},{values:states}]};
  }}}}});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  function read() {
    const task = {title:'例'};
    ctx.attachMonthlyResults_([task],[['タスク名','例'],['対象月','報告額（円）','集計状態'],
      ['2027-01',333,'確認できた分'],['2026-11',222,'確定'],['2024-06',123,'確定']],
      Date.parse('2027-02-11T00:00:00Z'),'synthetic-shop');
    return JSON.parse(JSON.stringify(task.monthly));
  }
  const rows = read();
  assert.deepEqual(rows[0],{month:'2027-02',interim:true,gross:2000,points:200,vouchers:300,refunds:100,total:1400});
  assert.equal(rows[1].total,1190);
  assert.ok(rows[1].partial);
  assert.equal(rows[2].total,800);
  assert.equal(rows[2].partial,undefined);
  assert.deepEqual(rows[3],{month:'2026-11',total:222});
  assert.deepEqual(rows[4],{month:'2026-10',total:58,reported:true});
  assert.equal(rows[5].total,0);
  assert.equal(rows[5].month,'2026-08');
  assert.deepEqual(rows[6],{month:'2024-06',total:123});
  assert.equal(rows.length,7);
  amounts.push(amounts[2]);
  states.push(states[2]);
  assert.deepEqual(read()[1],{month:'2027-01',total:333,partial:true});
  offline = true;
  assert.deepEqual(read()[0],{month:'2027-01',total:333,partial:true});
});

test('Shopping estimates preserve known states and never broaden the allowlist', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs',import.meta.url),'utf8'),ctx);
  const amounts = [totalsHeader,['2031-04',500,10,0,0,490],['2031-03',0,0,0,0,0]];
  const read = state=>ctx.shoppingMonths_(amounts,[reportHeader,['',state],['','確定']],'2031-05');
  for (const state of ['確定','メール確認分','確認できた分','月途中','月途中の確認分']) {
    const plain = read(state).get('2031-04');
    const tagged = read(state+'（概算を含む）');
    assert.deepEqual({...tagged.get('2031-04')},{...plain,estimated:true});
    assert.equal(plain.total,490);
    assert.equal(plain.estimated,undefined);
    assert.equal(tagged.get('2031-03').estimated,undefined);
  }
  for (const state of ['未確認（概算を含む）','（概算を含む）','確定（概算を含む）追記','確定（概算を含む）（概算を含む）',null])
    assert.equal(read(state).has('2031-04'),false);
  amounts[1][5]=999;
  assert.equal(read('確定（概算を含む）').has('2031-04'),false);
});

test('Card ranks ignore ambiguous and invalid rows and preserve ties', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const header = ['タスク名', '表示順'];
  const run = rows => {
    const tasks = ['A','B','C','D','E','E'].map(title => ({title}));
    ctx.attachCardOrder_(tasks, rows);
    return tasks.map(t => t.order ?? null);
  };
  const empty = Array(6).fill(null);
  for (const rows of [undefined, [], [header], [['タスク名','順番'],['A',5]]]) assert.deepEqual(run(rows),empty);
  for (const value of ['', ' ', undefined, '10番', 'Infinity', '0xF', '#N/A', false]) {
    assert.deepEqual(run([header,['A',value],['B',10],['B',20],['E',1]]),empty);
  }
  assert.deepEqual(run([header,['C',' 2 '],['A',10],['D','-1.5'],['B',2],['E',0]]),[2,1,1,0,null,null]);
});

test('Only explicit Dot choices enable progress, and later decisions supersede them', () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), context);
  const header = ['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示'];
  const task = (...decisions) => {
    const row = {title: 'サンプル'};
    const events = decisions.map(([stage, choice], i) =>
      [row.title, '作業', stage, '2026-12-11 10:0' + i, '', '', choice]);
    assert.equal(context.attachProgress_([row], [header, ...events.reverse()]), true);
    return row;
  };
  assert.equal(task(['完了']).progress, undefined);
  assert.equal(task(['進行中','表示'], ['確認待ち','非表示'], ['完了']).progress, undefined);
  assert.equal(task(['進行中','表示'], ['完了']).progress.stage, '完了');
  assert.equal(task(['進行中','表示'], ['中止']).cancelled, true);
  assert.equal(task(['進行中','表示'], ['中止']).progress, undefined);
  assert.equal(task(['更新なし','表示']).progress.confirmed.length, 0);
});

test('Only explicit, opted-in completions survive removal and repeated checks do not reset time', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const header = ['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示','段階キー'];
  const definitions = [['タスク名','区分','順番','段階キー','表示名','対応する進捗'],
    ['架空の編集','作業',10,'draft','下書き','進行中'], ['架空の編集','作業',20,'publish','公開','完了']];
  function run(events, active = false, kind = '作業', opt = '表示') {
    const title = '架空の編集';
    const tasks = active ? [{title, waiting:true, nextAt:'later', state:'ok'}] : [];
    const completed = [];
    const rows = events.map(([stage, key = '', choice], i) =>
      [title,kind,stage,'2026-01-02 10:0' + i + ':31','','',choice ?? (i ? '' : opt),key]);
    const valid = ctx.attachProgress_(tasks, [header,...rows.reverse()], definitions, completed);
    return {valid, task:tasks[0], archived:completed[0]};
  }
  for (const event of [['','publish'], ['取得失敗'], ['保留'], ['中止'], ['更新なし'], ['確認待ち']]) {
    const events = [['進行中'],event];
    assert.equal(run(events).archived, undefined);
    assert.equal(run(events,true).task.progress?.completedAt, undefined);
  }
  assert.equal(run([['完了']],false,'作業','').archived, undefined);
  assert.equal(run([['完了','draft']]).valid,false);
  assert.equal(run([['完了'],['中止']]).archived,undefined);
  assert.equal(run([['完了'],['未着手']]).archived,undefined);
  assert.equal(run([['完了'],['保留','','非表示']]).archived,undefined);
  const events = [['進行中'],['更新なし'],['完了','publish'],['完了'],['取得失敗']];
  const {valid, archived} = run(events);
  assert.ok(valid);
  assert.deepEqual(Object.keys(archived),['title','progress']);
  assert.equal(archived.progress.completedAt, '2026-01-02T10:02:31+09:00');
  assert.equal(archived.progress.history[1].stage, '更新なし');
  assert.equal(archived.progress.confirmed.at(-1).stage, '公開');
  const active = run(events,true);
  assert.equal(active.archived, undefined);
  assert.equal(active.task.nextAt, '');
  assert.equal(active.task.waiting, false);
  assert.equal(active.task.progress.completedAt,archived.progress.completedAt);
  assert.equal(run([['国内配送'],['配達完了']],false,'配送').archived.progress.completedAt,
    '2026-01-02T10:01:31+09:00');
});

test('Delivery checks retain the last confirmed stage and its original timestamp', () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), context);
  const rows = [['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示']];
  const title = '架空の配送';
  for (const [i, stage] of ['更新なし','国際輸送','更新なし','取得失敗','要確認'].entries()) {
    rows.push([title, '配送', stage, '2026-12-11 10:0' + i, '', '', i === 0 ? '表示' : '']);
    const task = {title};
    assert.equal(context.attachProgress_([task], rows), true);
    assert.equal(task.progress.stage, stage);
    assert.equal(task.progress.at, '2026-12-11T10:0' + i + ':00+09:00');
    assert.equal(task.progress.confirmed.length, i ? 1 : 0);
    if (i) {
      assert.equal(task.progress.confirmed[0].stage, '国際輸送');
      assert.equal(task.progress.confirmed[0].at, '2026-12-11T10:01:00+09:00');
    }
  }
});

test('Task-specific keys, legacy mappings, late opt-in, ordering and fallback are independent', () => {
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../gas-pages/Read.gs', import.meta.url), 'utf8'), ctx);
  const header = ['タスク名','区分','進捗','記録日時（JST）','完了数（任意）','総数（任意）','バー表示','段階キー'];
  const definition = ['タスク名','区分','順番','段階キー','表示名','対応する進捗'];
  const conf = [
    ['便A','配送',30,'linehaul','移動中','国際輸送,輸送中'],
    ['便A','配送',10,'start','受付窓口','受付'],
    ['便A','配送',20,'sent','出発','発送済み'],
    ['便A','配送',40,'arrived','到着','日本到着'],
    ['作業B','作業',20,'start','校正',''],
    ['作業B','作業',10,'draft','下書き',''],
    ['作業B','作業',30,'released','公開','']
  ];
  const rows = [header,
    ['便A','配送','更新なし','2026-01-02 10:00','','','表示'],
    ['便A','配送','受付','2026-01-01 09:00'],
    ['便A','配送','発送済み','2026-01-01 10:00'],
    ['便A','配送','国際輸送','2026-01-01 11:00'],
    ['作業B','作業','','2026-01-02 09:00','','','表示','start'],
    ['作業B','作業','取得失敗','2026-01-02 10:00'],
    ['通知C','作業','完了','2026-01-01 10:00']
  ];
  function run(settings, events = rows) {
    const tasks = ['便A','作業B','通知C'].map(title => ({title}));
    const valid = ctx.attachProgress_(tasks, events, [definition, ...settings]);
    return [...tasks.map(t => JSON.parse(JSON.stringify(t)).progress), valid];
  }
  const [a,b,c,ok] = run(conf);
  assert.ok(ok);
  assert.deepEqual(a.steps, ['受付窓口','出発','移動中','到着']);
  assert.deepEqual(a.confirmed.map(e => e.stage), ['受付窓口','出発','移動中']);
  assert.equal(a.stage, '更新なし');
  assert.equal(b.stage, '取得失敗');
  assert.equal(b.confirmed[0].stage, '校正');
  assert.equal(c, undefined);
  assert.ok(!JSON.stringify(a).includes('linehaul'));
  const renamed = structuredClone(conf);
  renamed[4][2] = 5;
  renamed[4][4] = '検査';
  assert.deepEqual(run(renamed)[1].steps, ['検査','下書き','公開']);
  assert.equal(run(renamed)[1].confirmed[0].stage, '検査');
  for (const [column, value] of [[2,10],[3,'sent'],[4,'更新なし'],[5,'取得失敗'],[5,'受付'],[5,'']]) {
    const invalid = structuredClone(conf);
    invalid[0][column] = value;
    const [fallback,other] = run(invalid);
    assert.equal(fallback.steps, undefined);
    assert.equal(fallback.confirmed.at(-1).stage,'国際輸送');
    assert.equal(other.confirmed[0].stage,'校正');
  }
  assert.equal(run([], rows.slice(0,5))[0].confirmed.length,3);
  const conflict = ['作業B','作業','取得失敗','2026-01-02 11:00','','','','released'];
  assert.equal(run(conf,[...rows,conflict])[3],false);
  assert.equal(run(conf,[...rows,conflict])[1].confirmed.length,1);
});

test('Personal tasks accept day-only progress without hiding other rows or inventing a time', () => {
  const rows = [
    ['タスクID','タイトル','状態','メモ','版','完了前の状態','期限','最終進捗'],
    ['one','架空 A','完了','','1','返信待ち'],
    ['two','架空 B','要対応','','1']
  ];
  const ctx = vm.createContext({
    Utilities:{Charset:{},DigestAlgorithm:{},
      computeHmacSha256Signature:(message,key)=>[...createHmac('sha256',key).update(message).digest()],
      computeDigest:(_,data)=>[...createHash('sha256').update(data).digest()]},
    Sheets:{Spreadsheets:{Values:{get(id,range) {
      assert.equal(range,"'自分のタスク'!A1:P");
      return {values:rows};
    }}}}
  });
  for (const file of ['Read.gs','Code.gs']) vm.runInContext(readFileSync(new URL('../gas-pages/'+file,import.meta.url),'utf8'),ctx);
  ctx.readDashboard_=()=>({tasks:[]});
  const config={secret:'test-only',sheet:{sheetId:'dummy'},props:{getProperties:()=>({}),getProperty:()=>null}};
  const read=()=>ctx.dashboardWithPins_(config).personal;
  assert.equal(read().length,2);
  const last=['three','架空 C','返信待ち','','1','','2032-03-05','2032-02-29'];
  rows.push(last);
  const all=read();
  assert.equal(all?.length,3);
  assert.equal(all[2].progressAt,'2032-02-29');
  assert.equal(all[2].due,'2032-03-05');
  for (const value of ['', '2032-02-29 19:03']) {
    last[7]=value;
    assert.equal(read()[2].progressAt,value);
  }
  for (const value of ['2031-02-29','2032-02-30','2032-02-29 24:00']) {
    last[7]=value;
    assert.throws(()=>ctx.personalRows_(config),/Invalid row/);
    const snapshot=ctx.dashboardWithPins_(config);
    assert.equal(snapshot.personalSkipped,1);
    assert.equal(snapshot.personal.length,2);
  }
  rows.pop();
  rows.push(rows[1].slice());
  assert.equal(ctx.dashboardWithPins_(config).personalSkipped,2);
  ctx.readDashboard_=()=>{throw Error('offline')};
  assert.equal(ctx.dashboardWithPins_(config).tasks,null);
  assert.equal(read().length,1);
});


// Contract for the existing digest consumer. No scheduling or delivery here.
test('22 JST digest selects explicit same-day reminders once, independent of deferral', () => {
  const today='2032-02-29';
  const sent=new Set();
  function candidates(rows) {
    const batch=new Map();
    for (const row of rows) {
      const key=row.id+'|'+today;
      if (['要対応','返信待ち'].includes(row.state) && row.notifyOn===today &&
          ['1','3','7','14','日付'].includes(row.reminder) && !sent.has(key)) batch.set(key,row.id);
    }
    return batch;
  }
  const active={id:'demo',state:'要対応',due:'2032-03-03',reminder:'3',notifyOn:today};
  const deferred={...active,id:'waiting',state:'返信待ち',returnOn:'2032-03-02'};
  const rows=[active,active,deferred,{...active,id:'off',reminder:''},
    {...active,id:'done',state:'完了'},{...active,id:'old',notifyOn:'2032-02-28'},
    {...active,id:'later',notifyOn:'2032-03-01'},{id:'plain',due:today,state:'要対応'}];
  const first=candidates(rows);
  assert.deepEqual([...first.values()],['demo','waiting']);
  for (const key of first.keys()) sent.add(key);
  assert.equal(candidates(rows).size,0);
});

function stageContext(globals={}) {
  const ctx = vm.createContext(globals);
  for (const name of ['Read.gs','Code.gs']) {
    vm.runInContext(readFileSync(new URL('../gas-pages/'+name,import.meta.url),'utf8'),ctx);
  }
  return ctx;
}

test('Only isolated valid calendar dates survive numeric masking, including shop totals',()=>{
  const ctx=stageContext();
  for (const value of ['2026-12-26','記録 2028-02-29 更新','期限（2026-12-26）']) {
    assert.equal(ctx.taskText_(value),value);
  }
  for (const value of ['2026-02-29','2026-04-31','20261226','012-345-6789','2026-12-26-1234',
    '1234 2026-12-26','2026-12-26 1234','https://example.test/2026-12-26']) {
    assert.equal(ctx.taskText_(value),'（非表示）');
  }
  assert.equal(ctx.taskText_('id2026-12-26'),'id（非表示）');
  const entry={gross:100,total:100};
  ctx.attachShopTotals_(new Map([['2026-12',entry]]),[['対象月','ショップ'],['2026-12','店 2026-12-26']],
    [['差引後の集計額（円）'],[100]]);
  assert.equal(entry.sites[0].name,'店 2026-12-26');
});

test('One JST instant drives task summaries, memos, comparisons and events across midnight',()=>{
  const start=Date.parse('2032-02-29T14:59:59.999Z');
  let clock=start;
  const ctx=stageContext({Date:class extends Date {static now(){return clock++;}}});
  const observed=[];
  const ranges=[['状態'],['タスク名','実行時刻・頻度','次回実行予定（JST）','最終起動記録（JST）'],
    ['直近実行結果'],['結果確認日時（JST）']];
  ctx.Sheets={Spreadsheets:{Values:{batchGet:()=>({valueRanges:[
    ...ranges.map(row=>({values:[row]})),{values:[['2032-02-29 23:58 JST'],['稼働中 0件']]},
    ...Array.from({length:7},()=>({values:[]}))]})}}};
  for (const [fn,index] of [['attachLinks_',3],['attachMonthlyResults_',2],['attachMemos_',2],
    ['comparisonFields_',3],['readEvents_',1]]) {
    ctx[fn]=(...args)=>{observed.push(args[index]);return [];};
  }
  ctx.personalRows_=()=>[];
  ctx.attachReceipts_=()=>{};
  ctx.pinState_=()=>({});
  const result=ctx.dashboardWithPins_({sheet:{ranges:[]},secret:'dummy'});
  assert.equal(result.fetchedAt,new Date(start).toISOString());
  assert.deepEqual(observed,[start,start,start,start,start]);
  assert.equal(ctx.jstIso_(start).slice(0,10),'2032-02-29');
  assert.equal(ctx.jstIso_(start+1).slice(0,10),'2032-03-01');
});

test('Diagnostic codes do not log exception text or data, or change partial responses',()=>{
  const logs=[];
  const ctx=stageContext({console:{error:(...args)=>logs.push(args)}});
  const fail=()=>{throw Error('private mock row')};
  for(const fn of ['readDashboard_','personalRows_','pinState_','readEvents_'])ctx[fn]=fail;
  const data=ctx.dashboardWithPins_({sheet:{}});
  assert.equal(data.tasks,null);
  assert.equal(data.personal,null);
  assert.throws(()=>ctx.waitForDashboardLock_({waitLock:fail}));
  assert.deepEqual(logs,[['TASK_READ_FAILED'],['PERSONAL_READ_FAILED'],['PINS_READ_FAILED'],
    ['EVENTS_READ_FAILED'],['LOCK_TIMEOUT']]);
});

test('Pending saves recover lost replies without replay, never cover a conflicting row or delete a newer draft',()=>{
  for(const revision of ['0','1']) for(const mode of ['lost','read-failed','conflict','unchanged','new-draft']){
    const key='DOT_PERSONAL_V1_mock';
    const draft={id:'mock',revision,title:'架空',memo:'移行前',state:'要対応',previous:'要対応',due:'',progressAt:''};
    let prop=JSON.stringify(draft),writes=0,failRead=false;
    const row=['mock','架空','要対応','元','1','','',''];
    const config={sheet:{sheetId:'synthetic'},props:{
      getProperties:()=>prop?{[key]:prop}:{},getProperty:()=>prop,
      setProperty:(k,v)=>{assert.equal(k,key);prop=v;},deleteProperty:k=>{assert.equal(k,key);prop=null;}
    }};
    const ctx=stageContext({Sheets:{Spreadsheets:{Values:{
      get(id,range){
        if(failRead){failRead=false;throw Error('read');}
        if(range.endsWith('A2:H2'))return {values:[row.slice()]};
        return {values:[['タスクID','タイトル','状態','メモ','版','完了前の状態','期限','最終進捗'],row.slice()]};
      },
      update(body){
        writes++;
        if(mode==='unchanged')throw Error('before commit');
        body.values[0].forEach((v,i)=>{if(v!==null)row[i+2]=v;});
        if(mode==='lost')throw Error('after commit');
        if(mode==='read-failed')failRead=true;
        if(mode==='conflict')row[3]='競合後';
        if(mode==='new-draft')prop=JSON.stringify({...draft,memo:'別の編集'});
      }
    }}}});
    ctx.cardKey_=id=>JSON.stringify(id);
    ctx.signPagesValue_=()=> 'version';
    ctx.Utilities={computeDigest:()=>[],DigestAlgorithm:{},Charset:{}};
    const result=ctx.savePersonal_(config,{id:'mock',version:'version',title:'架空',memo:'更新後',state:'要対応',due:''});
    assert.equal(writes,1);
    const visible=ctx.personalRows_(config)[0];
    assert.ok(!('migrationBase' in visible));
    if(mode==='lost'||mode==='read-failed'){
      assert.ok(result.ok);
      assert.equal(prop,null);
      assert.equal(visible.memo,'更新後');
    }else{
      assert.equal(result.code,'STALE');
      assert.equal(JSON.parse(prop).memo,mode==='new-draft'?'別の編集':'移行前');
      if(mode!=='new-draft')assert.equal(visible.memo,mode==='conflict'?'競合後':'移行前');
    }
  }
});
