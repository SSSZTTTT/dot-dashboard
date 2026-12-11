import {createHash, createHmac, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

test('Pages GAS authorizes one-time Google codes and expires, renews, and revokes owner sessions', () => {
  let reads = 0;
  let exchanges = 0;
  let email = 'owner@example.test';
  let verified = true;
  let exchanged = false;
  let now = Date.now();
  let locked = false;
  const idleTime = 30 * 24 * 60 * 60 * 1000;
  const origin = 'https://sssztttt.github.io';
  const settings = {
    DOT_PAGES_ORIGIN: origin, DOT_OWNER_EMAIL: 'owner@example.test', DOT_OWNER_SUB: '123',
    DOT_OAUTH_CLIENT_ID: 'example.apps.googleusercontent.com', DOT_OAUTH_CLIENT_SECRET: 'test-only',
    DOT_SHEET_ID: 'synthetic-id', DOT_ACTIONS_RANGE: "'Demo'!A1:C10",
    DOT_WATCHES_RANGE: "'Demo'!D1:G10", DOT_SCHEDULES_RANGE: "'Demo'!H1:K10"
  };
  const response = (code, body) => ({getResponseCode: () => code, getContentText: () => JSON.stringify(body)});
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    PropertiesService: {getScriptProperties: () => ({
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
    Sheets: {Spreadsheets: {Values: {batchGet(id, options) {
      reads++;
      assert.equal(id, 'synthetic-id');
      assert.equal(options.ranges.length, 3);
      return {valueRanges: [
        {values: [['title', 'dueAt', 'reason'], ['架空 <script>', '2026-12-15T18:00:00+09:00', '架空の理由']]},
        {values: [['title', 'checkedAt', 'nextAt', 'reason']]},
        {values: [['title', 'state', 'lastRunAt', 'nextAt'], ['架空の実行', 'unchanged']]}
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
  const state = result(post({action: 'prepare', binding})).state;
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

  exchanged = false;
  verified = true;
  const html = post(read);
  assert.ok(html.includes('\\u003cscript>'));
  assert.equal(result(html).data.actions[0].title, '架空 <script>');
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
  now += idleTime - 1;
  const exchangeCount = exchanges;
  assert.equal(result(post(resume)).data.actions[0].title, '架空 <script>');
  assert.equal(exchanges, exchangeCount);
  assert.equal(sessions()[0].expiresAt, now + idleTime);
  now += idleTime;
  assert.equal(result(post(resume)).code, 'AUTH_REQUIRED');
  assert.equal(reads, 2);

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
  assert.ok(result(post({action: 'logout', token: latestToken})).ok);
  assert.equal(result(post({...resume, token: latestToken})).code, 'AUTH_REQUIRED');
  assert.equal(sessions().length, 4);
});
