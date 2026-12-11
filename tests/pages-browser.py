import json
from pathlib import Path
from urllib.parse import parse_qs
from playwright.sync_api import sync_playwright

pages = Path(__file__).resolve().parents[1] / 'pages'
origin = 'https://dot.example.test'
endpoint = 'https://script.google.com/macros/s/dummy/exec'
test_token = '1' * 64
fixture = {
    'actions': [{'title': '架空の要対応', 'dueAt': '2026-12-15T18:00:00+09:00', 'reason': '確認する'}],
    'watches': [{'title': '架空の監視', 'checkedAt': '2026-12-11T09:00:00+09:00',
                 'nextAt': '2026-12-12T09:00:00+09:00', 'reason': '次の結果を待つ'}],
    'schedules': [{'title': '架空の稼働 ' + state, 'state': state, 'lastRunAt': '', 'nextAt': ''}
                  for state in ('ok', 'unchanged', 'not_run', 'unverified', 'failed')]
}
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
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
            assert page.locator('#mode').inner_text() == 'ダミー版'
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
                        assert page.locator('.state').all_text_contents() == ['正常', '変化なし', '未実行', '結果未確認', '失敗']
                        assert page.locator('#actions time').inner_text() == '2026/12/15 18:00'
                        assert page.locator('#watches dt').all_text_contents() == ['最終確認', '次回', '理由']
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        assert page.evaluate('innerWidth') == width
                        assert page.reload().ok
                        page.locator('#dashboard').wait_for(state='visible')
                        assert calls == ['prepare', 'read', 'resume']
                        second = context.new_page()
                        assert second.goto(origin + '/').ok
                        second.locator('#dashboard').wait_for(state='visible')
                        assert calls[-1] == 'resume'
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
