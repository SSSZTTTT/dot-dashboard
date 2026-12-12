import json
import os
from pathlib import Path
from urllib.parse import parse_qs
from playwright.sync_api import sync_playwright

pages = Path(__file__).resolve().parents[1] / 'pages'
origin = 'https://dot.example.test'
endpoint = 'https://script.google.com/macros/s/dummy/exec'
test_token = '1' * 64
fixture = {
    'reflectedAt': '2026-12-11T03:00:00+09:00',
    'fetchedAt': '2026-12-11T09:00:00+09:00',
    'tasks': [{'title': '架空の要対応', 'label': '一部未確認', 'state': 'unverified', 'review': True,
               'frequency': '<img src=x>', 'waiting': True, 'nextAt': '',
               'progress': {'visible': True, 'kind': '配送', 'stage': '取得失敗', 'at': '2026-12-11T08:45:00+09:00',
                            'confirmed': [{'stage': '発送済み', 'at': '2026-12-09T08:00:00+09:00'},
                                          {'stage': '国内配送', 'at': '2026-12-10T10:00:00+09:00'}]}},
              {'title': '架空の予定', 'label': '正常', 'state': 'ok', 'review': False,
               'nextAt': '2026-12-15T18:00:00+09:00',
               'progress': {'visible': True, 'kind': '作業', 'stage': '進行中', 'at': '2026-12-11T07:00:00+09:00',
                            'confirmed': [{'stage': '進行中', 'at': '2026-12-11T07:00:00+09:00', 'done': 3, 'total': 5}]}},
              {'title': '毎日の定期実行', 'label': '正常', 'state': 'ok', 'frequency': '毎日'},
              {'title': '完結した確認', 'label': '正常', 'state': 'ok', 'progress': {'visible': False}},
              {'title': '配送の初回確認', 'label': '正常', 'state': 'ok',
               'progress': {'visible': True, 'kind': '配送', 'stage': '更新なし',
                            'at': '2026-12-11T07:00:00+09:00', 'confirmed': []}}]
}
with sync_playwright() as playwright:
    binary = r'C:\Program Files\Google\Chrome\Application\chrome.exe' if os.name == 'nt' else '/usr/bin/chromium'
    browser = playwright.chromium.launch(executable_path=binary)
    for width in (320, 390, 430):
        for account in ('unconfigured', 'signed-out', 'different', 'owner'):
            test_endpoint = '' if account == 'unconfigured' else endpoint
            context = browser.new_context(viewport={'width': width, 'height': 840}, is_mobile=True, has_touch=True)
            page = context.new_page()
            calls, errors = [], []
            logged_in = [False]
            page.on('pageerror', lambda error: errors.append(str(error)))
            context.route(origin + '/', lambda route: route.fulfill(content_type='text/html', path=pages / 'index.html'))
            context.route(origin + '/config.js', lambda route: route.fulfill(
                content_type='application/javascript',
                body=f'window.DOT_PAGES_CONFIG={{endpoint:{json.dumps(test_endpoint)}}};'))
            context.route('https://accounts.google.com/gsi/client', lambda route: route.fulfill(
                content_type='application/javascript', body='''window.google={accounts:{oauth2:{
                    initCodeClient(options){return {requestCode(){setTimeout(()=>options.callback({
                        code:'mock-code',state:options.state}),80);}};}
                }}};'''))
            def rpc(route):
                request = json.loads(parse_qs(route.request.post_data)['payload'][0])
                nonce = request['nonce']
                calls.append(request['action'])
                if request['action'] == 'prepare':
                    result = {'ok': True, 'clientId': 'dummy.apps.googleusercontent.com', 'state': 'mock-state'}
                elif request['action'] == 'read' and account == 'owner':
                    logged_in[0] = True
                    result = {'ok': True, 'data': fixture, 'token': test_token}
                elif request.get('token') == test_token and logged_in[0]:
                    if request['action'] == 'resume':
                        result = {'ok': True, 'data': fixture}
                    else:
                        assert request['action'] == 'logout'
                        logged_in[0] = False
                        result = {'ok': True}
                else:
                    result = {'ok': False, 'code': 'AUTH_REQUIRED'}
                message = {'type': 'DOT_DASHBOARD_REPLY', 'nonce': nonce, 'result': result}
                route.fulfill(content_type='text/html', body='<script>top.postMessage(' +
                              json.dumps(message) + ',' + json.dumps(origin) + ');</script>')
            context.route(endpoint, rpc)
            assert page.goto(origin + '/').ok
            assert page.locator('#mode').count() == 0
            assert page.locator('#dashboard').is_hidden()
            assert '架空の要対応' not in page.content()
            if account == 'unconfigured':
                assert '接続設定が完了していません' in page.locator('#message').inner_text()
                assert not calls
            else:
                page.wait_for_function("document.querySelector('#message').textContent.includes('本人確認してください')")
                if account != 'signed-out':
                    page.locator('#login').tap()
                    if account == 'different':
                        page.wait_for_function("document.querySelector('#message').textContent.includes('できませんでした')")
                        assert page.locator('#dashboard').is_hidden()
                    else:
                        page.locator('#dashboard').wait_for(state='visible')
                        assert page.locator('.state').all_text_contents() == ['一部未確認', '正常', '正常', '正常', '正常']
                        assert page.locator('details[open]').count() == 0
                        assert page.locator('summary .meter:visible').count() == 3
                        assert page.locator('summary .milestones .current').inner_text() == '配達'
                        assert page.locator('.rail .fill').evaluate('el => el.style.width') == '75%'
                        assert page.locator('.stop.recorded').all_text_contents() == ['発送']
                        unknown = page.locator('summary').last
                        assert unknown.locator('.rail').is_visible()
                        assert unknown.locator('.fill,.current,.recorded').count() == 0
                        assert '配送段階は未確認' in unknown.inner_text()
                        assert unknown.locator('.next').inner_text() == '不明'
                        assert page.locator('summary .next .clock').count() == 4
                        assert page.locator('summary .meter progress').count() == 1
                        assert page.locator('summary').nth(2).locator('.stage,.meter').count() == 0
                        assert page.locator('summary').nth(3).locator('.stage,.meter').count() == 0
                        assert page.locator('#tasks img').count() == 0
                        assert 'シート最終反映' in page.locator('#message').inner_text()
                        assert '画面取得' in page.locator('#message').inner_text()
                        page.get_by_role('button', name='進捗 3').tap()
                        assert '取得失敗' in page.locator('.stage').first.inner_text()
                        assert page.locator('progress').count() == 1
                        assert page.locator('progress').get_attribute('value') == '3'
                        assert page.locator('progress').get_attribute('max') == '5'
                        assert page.locator('.info').first.is_hidden()
                        page.locator('summary').first.tap()
                        assert page.locator('.info').first.is_visible()
                        assert page.locator('.log').first.locator('li span').all_text_contents() == ['発送済み','国内配送','取得失敗']
                        assert page.locator('.run').first.locator('li').count() == 3
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        page.get_by_role('button', name='待機中 1').tap()
                        assert '待機中（メール受信時）' in page.locator('#tasks').inner_text()
                        page.get_by_role('button', name='要確認 1').tap()
                        assert page.locator('h3').all_text_contents() == ['架空の要対応']
                        page.get_by_role('button', name='次回予定 1').tap()
                        assert page.locator('.next').inner_text() == '12/15 18:00'
                        assert '次回確認' in page.locator('.next time').get_attribute('aria-label')
                        assert page.locator('.next time').inner_text() == '12/15 18:00'
                        page.locator('#refresh').tap()
                        page.locator('#dashboard').wait_for(state='visible')
                        assert page.locator('h3').all_text_contents() == ['架空の予定']
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        assert page.evaluate('innerWidth') == width
                        assert page.reload().ok
                        page.locator('#dashboard').wait_for(state='visible')
                        assert calls == ['prepare', 'read', 'resume', 'resume']
                        second = context.new_page()
                        assert second.goto(origin + '/').ok
                        second.locator('#dashboard').wait_for(state='visible')
                        assert calls[-1] == 'resume'
                        for kind, stage, expected in [('配送', '国際輸送', '40%'), ('配送', '配達完了', '100%'),
                                                      ('作業', '確認待ち', '66.6667%')]:
                            result = page.evaluate("""([kind,stage]) => {
                              const bar = milestoneBar(kind === '配送', [{stage}]);
                              return bar.querySelector('.fill').style.width;
                            }""", [kind, stage])
                            assert result == expected, result
                        second.get_by_role('button', name='ログアウト').tap()
                        second.get_by_text('Google アカウントで本人確認してください。').wait_for()
                        assert 'logout' in calls
                        page.locator('#dashboard').wait_for(state='hidden')
                        assert page.reload().ok
                        page.get_by_text('Google アカウントで本人確認してください。').wait_for()
                        assert page.locator('#dashboard').is_hidden()
                        assert '架空の要対応' not in page.content()
                else:
                    assert calls == ['prepare']
            assert not errors, errors
            context.close()
            print(f'PASS Pages / {width}px {account}')
    browser.close()
