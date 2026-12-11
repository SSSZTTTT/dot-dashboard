import json
from pathlib import Path
from urllib.parse import parse_qs
from playwright.sync_api import sync_playwright

pages = Path(__file__).resolve().parents[1] / 'pages'
origin = 'https://dot.example.test'
endpoint = 'https://script.google.com/macros/s/dummy/exec'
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
            page = browser.new_page(viewport={'width': width, 'height': 840}, is_mobile=True, has_touch=True)
            calls, errors = [], []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route(origin + '/', lambda route: route.fulfill(content_type='text/html', path=pages / 'index.html'))
            page.route(origin + '/config.js', lambda route: route.fulfill(
                content_type='application/javascript',
                body=(pages / 'config.js').read_text() if account == 'unconfigured' else
                f'window.DOT_PAGES_CONFIG={{endpoint:{json.dumps(endpoint)}}};'))
            page.route('https://accounts.google.com/gsi/client', lambda route: route.fulfill(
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
                else:
                    result = {'ok': True, 'data': fixture} if account == 'owner' else {
                        'ok': False, 'code': 'AUTH_REQUIRED'}
                message = {'type': 'DOT_DASHBOARD_REPLY', 'nonce': nonce, 'result': result}
                route.fulfill(content_type='text/html', body='<script>top.postMessage(' +
                              json.dumps(message) + ',' + json.dumps(origin) + ');</script>')
            page.route(endpoint, rpc)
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
                        page.locator('#clear').tap()
                        assert page.locator('#dashboard').is_hidden()
                        assert '架空の要対応' not in page.content()
                else:
                    assert calls == ['prepare']
            assert not errors, errors
            page.close()
            print(f'PASS Pages / {width}px {account}')
    browser.close()
