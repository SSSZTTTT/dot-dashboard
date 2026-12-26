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

def settle_folds(page):
    page.wait_for_function("!document.querySelector('details[data-folding],#spending .moving')")

def choose_filter(page,key):
    picker=page.locator('#filterSelect')
    if picker.is_visible():
        picker.select_option(key)
    else:
        page.locator(f'#filters [data-key="{key}"]').click()
    assert picker.input_value()==key
    assert page.locator('#filters [aria-pressed=true]').get_attribute('data-key')==key


def check_viewport_panel(browser,address,source):
    for w,h in [(820,1180),(1180,820)]:
        page=browser.new_page(viewport={'width':w,'height':h},is_mobile=True,has_touch=True)
        page.set_default_timeout(4000)
        requests=[]
        page.on('request',lambda request:requests.append(request.url))
        page.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
        page.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
        page.goto(address+'#viewport-check')
        panel=page.locator('#viewportCheck')
        assert panel.is_visible()
        assert f'初回 {w} / {w} / {w} / 100%' in panel.inner_text()
        page.evaluate('d=>showDashboard(d)',fixture)
        assert page.evaluate('document.documentElement.scrollWidth===innerWidth')
        count=len(requests)
        style=page.add_style_tag(content='main{min-width:112vw}')
        page.evaluate("window.dispatchEvent(new Event('resize'))")
        panel.get_by_text('横はみ出し',exact=False).wait_for()
        page.wait_for_function("document.querySelector('#viewportCheck div').textContent.endsWith('横はみ出し')")
        style.evaluate('s=>s.remove()')
        page.evaluate("window.dispatchEvent(new Event('resize'))")
        page.wait_for_function("document.querySelector('#viewportCheck div').textContent.endsWith('拡大なし')")
        if browser.browser_type.name=='chromium':
            cdp=page.context.new_cdp_session(page)
            cdp.send('Emulation.setPageScaleFactor',{'pageScaleFactor':1.12})
            page.wait_for_function("document.querySelector('#viewportCheck div').textContent.endsWith('表示拡大')")
            assert '112%' in panel.inner_text() and '100%' in panel.inner_text()
        panel.get_by_role('button').tap()
        assert not panel.count()
        page.evaluate("location.hash=''")
        assert len(requests)==count
        page.goto(address)
        assert not panel.count()
        page.close()
        print('PASS viewport panel',w,h)


def check_viewport(browser,address,source):
    sizes=[(768,1024),(820,1180),(834,1194),(1024,1366),(390,844)]
    for w,h in sizes+[(h,w) for w,h in sizes]:
        page=browser.new_page(viewport={'width':w,'height':h},is_mobile=True,has_touch=True,
                              device_scale_factor=2)
        page.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
        page.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
        page.goto(address)
        def fits(width):
            values=page.evaluate("""() => {
              const root=document.documentElement, v=visualViewport;
              return [root.clientWidth,root.scrollWidth,innerWidth,v.width,v.scale];
            }""")
            assert all(abs(n-width)<1 for n in values[:4]) and values[4]==1,(width,values)
        fits(w)
        assert page.evaluate("""() => !/maximum-scale|user-scalable/.test(
            document.querySelector('meta[name=viewport]').content)""")
        page.evaluate("""d=>{
            d.personal=[{id:'demo',title:'架空の用事',state:'要対応',memo:'example'.repeat(50)}];
            d.personalSync=true;
            d.tasks[2].monthly=d.tasks[3].monthly=[{month:'2026-01',total:123456}];
            d.tasks[2].billingCheckedAt='';
            d.tasks.push(...Array.from({length:15},(_,i)=>({...d.tasks[1],title:'LongName'.repeat(20)+i})));
            showDashboard(d);
        }""",fixture)
        assert page.locator('#dashboard').is_visible()
        fits(w)
        page.locator('#spending summary').last.tap()
        settle_folds(page)
        page.locator('.manual summary').first.tap()
        settle_folds(page)
        fits(w)
        page.locator('#addTask').tap()
        assert page.evaluate("document.activeElement.matches('input') && parseFloat(getComputedStyle(document.activeElement).fontSize)>=16")
        fits(w)
        page.evaluate("document.querySelector('#personal').close()")
        page.set_viewport_size({'width':h,'height':w})
        page.wait_for_function('width=>innerWidth===width',arg=h,timeout=3000)
        fits(h)
        page.close()
        print('PASS fit',w,h)


def check_tablet_reload(browser,address,source):
    def resume(route):
        calls.append(route.request.url)
        req=json.loads(parse_qs(route.request.post_data)['payload'][0])
        assert req['action']=='resume' and req['token']==test_token
        reply={'type':'DOT_DASHBOARD_REPLY','nonce':req['nonce'],'result':{'ok':True,'data':fixture}}
        route.fulfill(content_type='text/html',body='<script>top.postMessage('+json.dumps(reply)+','+json.dumps('/'.join(address.split('/')[:3]))+');</script>')
    for w,h,touch,reopen in [(744,1133,True,True),(1133,744,True,True),
                             (390,844,True,False),(1280,900,False,False)]:
        ctx=browser.new_context(viewport={'width':w,'height':h},is_mobile=touch,has_touch=touch)
        docs,calls=[],[]
        def document(route):
            docs.append(route.request.url.split('#')[0])
            route.fulfill(content_type='text/html',body=source)
        ctx.route(address+'*',document)
        ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',
            body='window.DOT_PAGES_CONFIG={endpoint:'+json.dumps(endpoint)+'};'))
        ctx.route(endpoint,resume)
        page=ctx.new_page()
        page.set_default_timeout(6000)
        page.add_init_script("if(window===top)localStorage.setItem('dot-dashboard.session.v1',JSON.stringify(%s))" %
            json.dumps(dict(endpoint=endpoint,token=test_token)))
        target=address+'?test=1'
        page.goto(target+'#viewport-check')
        page.locator('#refresh').wait_for()
        length=page.evaluate('history.length')
        assert docs==[target] and len(calls)==1
        pinch=touch and browser.browser_type.name=='chromium'
        if pinch:
            cdp=ctx.new_cdp_session(page)
            cdp.send('Emulation.setPageScaleFactor',{'pageScaleFactor':1.49})
            page.wait_for_function('visualViewport.scale>1.4')
        with page.expect_response(endpoint):
            page.locator('#refresh').evaluate('el=>el.click()')
        page.locator('#refresh').wait_for()
        scale=page.evaluate('visualViewport.scale')
        assert docs==[target] and len(calls)==2
        if pinch:
            assert abs(scale-1.49)<.01
        with page.expect_response(endpoint):
            page.reload(wait_until='commit')
        page.locator('#refresh').wait_for()
        if w==744:
            page.wait_for_function("document.querySelector('#viewportCheck p').textContent.endsWith('R-100')",timeout=8500)
        metrics=page.evaluate("[visualViewport.scale,history.length,performance.getEntriesByType('navigation')[0].type]")
        print(browser.browser_type.name,w,'refresh',scale,'reload',metrics,'documents',len(docs),'calls',len(calls))
        assert docs==[target,target]+([target+'&dot-reopen=1'] if reopen else [])
        assert len(calls)==3 and page.url==target+'#viewport-check'
        assert metrics[1]==length
        if reopen:
            assert metrics[0]==1 and metrics[2]=='navigate'
        ctx.close()


def check_task_tools(browser,address,source):
    ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    ctx.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
    ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
    page=ctx.new_page()
    page.goto(address)
    page.evaluate('data=>showDashboard({...data,personal:[],personalSync:true})',fixture)
    expected={'all':5,'review':1,'progress':3,'upcoming':1,'waiting':1}
    for width in (320,375,390,779,780,1280):
        page.set_viewport_size({'width':width,'height':844})
        picker=page.get_by_role('combobox',name='タスクの絞り込み')
        add=page.locator('#addTask')
        assert picker.is_visible()==(width<780)
        assert page.locator('#filters').is_visible()==(width>=780)
        assert page.locator('#filterSelect option').all_text_contents()==['すべて 5件','要確認 1件','進捗 3件','次回予定 1件','待機中 1件']
        for key,count in expected.items():
            choose_filter(page,key)
            assert page.locator('#tasks > ul > li').count()==count
            assert page.evaluate("""() => {
              const controls=[...document.querySelectorAll('#filters button,#filterSelect,#addTask')].filter(x=>x.offsetWidth);
              const bounds=controls.map(x=>x.getBoundingClientRect());
              const canvas=document.createElement('canvas').getContext('2d');
              return document.documentElement.scrollWidth<=innerWidth && controls.every((el,i)=>{
                const r=bounds[i], style=getComputedStyle(el);
                canvas.font=style.fontSize+' '+style.fontFamily;
                const label=el.selectedOptions?.[0]?.text || el.textContent;
                const space=el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
                return r.height>=44 && Math.abs(r.top-bounds[0].top)<2 && r.right<=innerWidth &&
                  (!i || bounds[i-1].right<=r.left) && canvas.measureText(label).width<=space+1;
              });
            }"""),(width,key)
        add.tap()
        assert page.locator('#personal').is_visible()
        page.get_by_role('button',name='キャンセル').tap()
        assert page.locator('#filterSelect').input_value()=='waiting'
        print('PASS task controls',width)
    choose_filter(page,'all')
    page.evaluate("""data=>{
        const month=new Date(Date.now()+32400000).toISOString().slice(0,7);
        const games={title:'ゲーム課金の月次集計',key:'a'.repeat(64),label:'正常',state:'ok',nextAt:data.fetchedAt,
          monthly:[{month,total:2400,interim:true,games:[{name:'作品甲',total:2400}]}],
          billingCheckedAt:month+'-01T14:00:00+09:00'};
        const shop={title:'通販集計',key:'b'.repeat(64),label:'正常',state:'ok',nextAt:data.fetchedAt,
          monthly:[{month,total:12000,interim:true,gross:12000,points:0,vouchers:0,refunds:0,
            sites:[{name:'架空店',total:12000}]}]};
        showDashboard({...data,personal:[],personalSync:true,tasks:[...data.tasks,games,shop]});
    }""",fixture)
    group=page.locator('#spending')
    spend=group.locator('li:has(>details)')
    for width in (320,375,390,1280):
        page.set_viewport_size({'width':width,'height':844})
        assert group.get_attribute('aria-label')=='今月の支出' and not group.locator('h2').count()
        assert not group.locator('.state:visible').count()
        assert not page.locator('#tasks .state:visible').filter(has_text='正常').count()
        assert page.locator('#tasks .state:visible').filter(has_text='一部未確認').count()
        assert group.locator('h3').all_text_contents()==['課金','通販']
        assert page.locator('#message').is_hidden() and not page.locator('#message').text_content()
        assert group.locator('.balance strong').all_text_contents()==['2,400円','12,000円']
        assert '今月（' not in group.inner_text()
        assert all(el.bounding_box()['height']>=44 for el in spend.locator('summary').all())
        assert spend.count()==2 and page.locator('#tasks > ul .balance').count()==0
        assert group.bounding_box()['y'] < page.locator('#tasks > ul:visible').first.bounding_box()['y']
        for index,label in enumerate(['作品甲','架空店']):
            slot=spend.nth(index)
            assert slot.locator('.balance strong').is_visible()
            assert slot.locator('summary time').count()==0
            slot.locator('.balance strong').tap()
            settle_folds(page)
            assert label in slot.locator('.monthly').inner_text()
            assert '月途中' not in slot.inner_text()
            assert slot.locator('.run time').last.is_visible()
            if index==0: assert slot.locator('.info .verified').is_visible()
            assert not spend.nth(1-index).locator('.monthly').is_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            slot.locator('summary').tap()
            settle_folds(page)
        spend.last.locator('.pin').tap()
        assert group.locator('h3').all_text_contents()==['課金','通販']
        assert spend.last.locator('.pin').get_attribute('aria-pressed')=='true'
        spend.last.locator('.pin').tap()
        assert spend.first.locator('h3').inner_text()=='課金'
        choose_filter(page,'upcoming')
        assert group.count()==0 and page.locator('#tasks > ul .balance').count()==2
        choose_filter(page,'all')
        print('PASS spending cards',width)
    page.evaluate('''data=>{
        const bill={...data.tasks[2],billingCheckedAt:'',monthly:[]};
        const shop={...data.tasks[3],label:'一部未確認',state:'unverified',review:true,monthly:[]};
        showDashboard({...data,tasks:[bill,shop]});
    }''',fixture)
    assert group.locator('h3').all_text_contents()==['課金','通販']
    assert group.locator('.month-state').inner_text()=='未確認'
    assert group.locator('.balance strong').all_text_contents()==['今月は未確認']*2
    page.evaluate("data=>showDashboard({...data,tasks:[{...data.tasks[3],state:'failed',label:'取得失敗',monthly:[]}]})",fixture)
    assert group.locator('.month-state').inner_text()=='未確認'
    for width in (320,375,390,1280):
        page.set_viewport_size({'width':width,'height':844})
        assert '取得失敗' in group.inner_text() and '正常' not in group.inner_text()
        assert group.locator('.month-state').is_visible()
    page.evaluate('''data=>{
        const month=new Date(Date.now()+9*3600000).toISOString().slice(0,7);
        const monthly=[{month,total:800,interim:true,partial:true,estimated:true}];
        showDashboard({...data,tasks:[{...data.tasks[2],monthly}]});
    }''',fixture)
    group.locator('summary').tap()
    for part in ('summary','.monthly'):
        visible=group.locator(part).inner_text()
        assert '月途中' not in visible and '800円' in visible
        assert '一部未確認' in visible and '概算を含む' in visible
    page.evaluate('data=>showDashboard({...data,tasks:null})',fixture)
    assert '取得できません' in page.locator('#regularStatus').inner_text()
    assert page.locator('#refresh').is_visible()
    page.evaluate('''data=>{
        const month=new Date(Date.now()+9*3600000).toISOString().slice(0,7);
        const monthly=[{month,total:987654,interim:true}];
        const bill={...data.tasks[2],key:'a'.repeat(64),billingCheckedAt:month+'-01T00:00:00+09:00',monthly};
        const shop={...data.tasks[3],key:'b'.repeat(64),monthly:[{...monthly[0],estimated:true,partial:true}]};
        showDashboard({...data,tasks:[bill,shop]});
    }''',fixture)
    for width in (320,375,390,1280):
        page.set_viewport_size({'width':width,'height':844})
        boxes=[slot.locator('summary').bounding_box() for slot in spend.all()]
        assert len(boxes)==2 and boxes[0]['y']==boxes[1]['y'] and boxes[0]['x']<boxes[1]['x']
        for slot in spend.all():
            assert slot.locator('summary').bounding_box()['height']>=44
            assert slot.locator('.balance strong').inner_text()=='987,654円'
            assert slot.locator('.balance strong').bounding_box()['height']<=25
            assert slot.locator('summary').evaluate('s=>[s,...s.querySelectorAll("div,strong,small,.state")].every(e=>e.scrollWidth<=e.clientWidth+1)')
            assert slot.locator('.pin').bounding_box()['width']>=44
        assert '一部未確認' in spend.last.inner_text() and '概算を含む' in spend.last.inner_text()
        for index,opened in [(0,1),(1,2),(0,1),(1,0)]:
            spend.nth(index).locator('summary').tap()
            settle_folds(page)
            assert group.locator('details[open]').count()==opened
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            left,right=[slot.bounding_box() for slot in spend.all()]
            if opened:
                assert left['y']+left['height']<=right['y']
                assert left['width']==right['width']==group.bounding_box()['width']
            else:
                assert left['y']==right['y'] and left['x']<right['x']
        # Open shopping first, sample both directions and reverse mid-flight.
        paths=[]
        for opening in (True,False):
            samples=group.evaluate('''section=>{
                const grid=section.querySelector('ul'), cards=[...grid.children];
                const button=cards[1].querySelector('summary');
                button.click();
                const animations=[grid,...cards].map(el=>el.getAnimations()[0]);
                animations.forEach(a=>a.pause());
                const results=[0,40,80,120,160,200,240,280].map(ms=>{
                    animations.forEach(a=>a.currentTime=ms);
                    const [a,b]=cards.map(c=>c.getBoundingClientRect());
                    // When paths cross, the active opaque card must paint above the other.
                    const front=+getComputedStyle(cards[1]).zIndex>0 &&
                        getComputedStyle(cards[1].firstElementChild).backgroundImage!=='none';
                    return [a.right<=b.left+1 || a.bottom<=b.top+1 || front,
                            b.right<=grid.getBoundingClientRect().right+1,
                            document.documentElement.scrollWidth<=innerWidth,b.width,b.height,b.x,b.y];
                });
                animations.forEach(a=>a.play());
                return results;
            }''')
            paths.append(samples)
            assert all(all(r[:3]) for r in samples),samples
            assert any(min(samples[0][3],samples[-1][3])<r[3]<max(samples[0][3],samples[-1][3]) and
                       min(samples[0][4],samples[-1][4])<r[4]<max(samples[0][4],samples[-1][4]) for r in samples),samples
            settle_folds(page)
            assert spend.last.locator('details').evaluate('d=>d.open')==opening
        assert all(abs(a-b)<1 for f,r in zip(paths[0],reversed(paths[1])) for a,b in zip(f[3:],r[3:])),paths
        group.evaluate('''section=>{
            const [a,b]=section.querySelectorAll('summary');
            b.click(); b.click(); a.click(); b.click(); a.click();
        }''')
        settle_folds(page)
        assert spend.last.locator('details').evaluate('d=>d.open')
        assert group.locator('details[open]').count()==1
        spend.last.locator('summary').press('Space')
        settle_folds(page)
        assert not group.locator('details[open]').count()
        page.emulate_media(reduced_motion='reduce')
        for key in ('Enter','Space'):
            spend.first.locator('summary').press(key)
            assert not group.locator('.moving').count()
        page.emulate_media(reduced_motion='no-preference')
        print('PASS two columns and full width',width)
    for width in (320,375,390,1280):
        page.set_viewport_size({'width':width,'height':844})
        page.evaluate('''data=>{
            const mail={title:'架空の受信処理',frequency:'Gmail受信時',waiting:true,state:'ok',label:'正常',key:'c'.repeat(64)};
            showDashboard({...data,tasks:[mail,{...data.tasks[2],recurring:true},data.tasks[1],data.tasks[0]]});
        }''',fixture)
        group=page.locator('[data-group=runs]')
        assert group.locator('h3').all_text_contents()==['架空の要対応','架空の受信処理','毎日の定期実行','架空の予定']
        mail=group.filter(has_text='架空の受信処理')
        mail.locator('summary').tap()
        assert '起動方式' in mail.inner_text() and 'Gmail受信時' in mail.inner_text()
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        mail.locator('.pin').tap()
        assert page.locator('[data-group=pinned] details[open] h3').inner_text()=='架空の受信処理'
        page.locator('[data-group=pinned] .pin').tap()
        assert mail.is_visible() and page.locator('#tasks h3').count()==4
        choose_filter(page,'waiting')
        assert group.count()==0 and page.locator('#tasks > ul h3').count()==2
        choose_filter(page,'all')
        assert mail.is_visible()
        print('PASS mail and recurring group',width)
    ctx.close()


def check_pins(page):
    render = """data => {
        data.tasks.forEach((row,i) => {row.key=String(i+1).repeat(64); row.order=i});
        showDashboard(data);
    }"""
    page.evaluate(render, fixture)
    slots = page.locator('#tasks > ul > li')
    pins = slots.locator('.pin')
    assert pins.count() == 5 and slots.locator('summary .pin').count() == 0
    assert pins.last.bounding_box()['width'] >= 44
    pins.last.click()
    assert pins.first.get_attribute('aria-pressed') == 'true'
    assert slots.first.locator('details[open]').count() == 0
    assert page.evaluate("JSON.parse(localStorage.getItem(pinKey))") == ['5'*64]
    slots.nth(2).locator('summary').click()
    pins.nth(2).click()
    assert slots.first.locator('details[open]').count() == 1
    assert slots.locator('h3').all_text_contents() == [fixture['tasks'][i]['title'] for i in [1,4,0,2,3]]
    choose_filter(page,'review')
    assert slots.count() == 1 and pins.first.get_attribute('aria-pressed') == 'false'
    page.reload()
    assert pins.count() == 0
    page.evaluate(render.replace('showDashboard(data)', "data.tasks[1].title='改名後';showDashboard(data)"),fixture)
    assert slots.first.locator('h3').inner_text() == '改名後'
    assert pins.first.get_attribute('aria-pressed') == 'true'
    pins.first.click()
    pins.first.click()
    assert page.evaluate("JSON.parse(localStorage.getItem(pinKey))") == []
    assert slots.first.locator('h3').inner_text() == fixture['tasks'][0]['title']
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')

def check_memos(page):
    page.evaluate("""data => {
        window.beforeMemos = Date.now;
        Date.now = () => Date.parse('2028-02-29T14:59:59.999Z');
        const deadline = '2028-02-29T23:59:00+09:00';
        data.tasks[2].memos = [{heading:'架空イベントの締切',body:'<img src=x>',deadline,
                                 url:'https://sample.example.test/notice'}];
        data.memos = [{heading:'単独の見出し',body:'テスト用のお知らせ',deadline,url:'javascript:alert(1)'}];
        showDashboard(data);
    }""", fixture)
    assert page.locator('#memos').is_visible()
    assert page.locator('#memos a').count() == 0
    assert page.locator('#tasks h3').all_text_contents() == [t['title'] for t in fixture['tasks']]
    assert page.locator('#filterSelect option[value=all]').inner_text()=='すべて 5件'
    target = page.locator('#tasks > ul > li').nth(2)
    assert target.locator('summary .memo-line time').inner_text() == '02/29 23:59まで'
    assert target.locator('.memo').is_hidden()
    target.locator('summary').click()
    assert '<img src=x>' in target.locator('.memo').inner_text()
    assert page.locator('#tasks img').count() == 0
    link = target.locator('.memo a')
    assert link.is_visible() and link.get_attribute('rel') == 'noopener noreferrer'
    assert link.get_attribute('referrerpolicy') == 'no-referrer'
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    page.evaluate("""() => {
        Date.now = () => Date.parse('2028-02-29T15:00:00Z');
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert page.locator('#memos,.memo,.memo-line').count() == 0
    assert target.locator('details[open]').count() == 1
    page.evaluate('Date.now = window.beforeMemos')
    page.evaluate('data => showDashboard(data)', fixture)

def check_highlights(page):
    page.evaluate("""data => {
        window.clockBefore = Date.now;
        window.summaryNow = Date.parse('2028-03-01T09:00:00+09:00');
        Date.now = () => window.summaryNow;
        const [first,second,third,fourth] = data.tasks;
        second.action = '要確認';
        third.memos = [{heading:'対象の期限',deadline:'2028-03-01T09:00:00+09:00'}];
        fourth.cancelled = true;
        fourth.action = '要対応';
        first.progress.stage = '取得失敗';
        data.tasks[4].progress.stage = '更新なし';
        data.memos = [{heading:'単独期限',deadline:'2028-03-06T09:00:00+09:00'},
            {heading:'範囲外',deadline:'2028-03-06T09:02:00+09:00'}];
        showDashboard(data);
    }""",fixture)
    group = page.locator('.urgent')
    assert group.locator('button span').all_text_contents() == ['対象の期限','単独期限',fixture['tasks'][1]['title']]
    group.locator('button').first.click()
    assert page.locator('#tasks > ul details[open] h3').inner_text() == fixture['tasks'][2]['title']
    group.locator('button').nth(1).click()
    assert page.locator('#memos .memo:focus').count() == 1
    page.evaluate("window.summaryNow += 60000; document.dispatchEvent(new Event('visibilitychange'))")
    assert group.locator('button').count() == 2
    page.evaluate("window.summaryNow += 60000; document.dispatchEvent(new Event('visibilitychange'))")
    assert group.locator('button').count() == 3
    page.evaluate("""() => {
        Date.now = window.clockBefore;
        localStorage.removeItem(comparisonKey);
    }""")
    render = """([data,step]) => {
        const key = v=>v.repeat(64);
        const t = data.tasks[2];
        t.key=key('a');
        t.title='架空の比較対象';
        const active = step >= 3;
        t.comparison = step===2 ? {} : {period:key('b'),amount:key(active?'c':'d'),
            stage:key(active?'e':'f'),earlier:active?[key('f')]:[],
            links:active?[key('0'),key('1')]:[key('0')]};
        t.checkedAt = new Date(Date.now()+step*1000).toISOString();
        data.fetchedAt=t.checkedAt;
        showDashboard(data);
    }"""
    changes = page.locator('.highlights section:not(.urgent)')
    for step in (0,1,2):
        page.evaluate(render,[fixture,step])
        assert changes.count() == 0 and group.count() == 0
    page.evaluate(render,[fixture,3])
    assert changes.locator('.recent-read').is_hidden()
    changes.locator('summary').click()
    assert changes.locator('.recent-read').is_visible()
    changes.evaluate('el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished))')
    assert changes.evaluate("""section => {
        const box = name => section.querySelector(name).getBoundingClientRect();
        const list = box('.recent-entries'), button = box('.recent-read');
        return Math.abs(list.width - box('summary').width) < 1 &&
               Math.abs(list.right - button.right) < 1 && button.top >= list.bottom &&
               // Compare fractional widths, including the section's two 1px borders.
               list.width >= section.getBoundingClientRect().width - 24 && button.height >= 44;
    }""")
    changes.locator('summary').click()
    settle_folds(page)
    assert changes.locator('.recent-read').is_hidden()
    changes.locator('summary').click()
    assert changes.locator('b').inner_text() == '配送が進行・リンク追加'
    assert '架空' not in page.evaluate('localStorage.getItem(comparisonKey)')
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    changes.locator('.recent-entries button').click()
    assert page.locator('#tasks > ul details[open] h3').inner_text() == '架空の比較対象'
    page.evaluate(render,[fixture,4])
    assert changes.count() == 1
    snapshot = page.evaluate("localStorage.getItem(comparisonKey)")
    page.evaluate(render.replace('Date.now()+step*1000','Date.now()-60000'),[fixture,0])
    assert page.evaluate("localStorage.getItem(comparisonKey)") == snapshot
    page.evaluate(render,[fixture,4])
    assert changes.count() == 1
    page.evaluate("""() => {
        const cached = JSON.parse(localStorage.getItem(comparisonKey));
        const row = Object.values(cached.rows)[0];
        for (const k of Object.keys(row)) if(k.endsWith('Until')) row[k]=1;
        row.pendingLinks = {};
        localStorage.setItem(comparisonKey,JSON.stringify(cached));
    }""")
    page.evaluate(render,[fixture,5])
    assert changes.count() == 0
    page.evaluate(render.replace("period:key('b')","period:key('9')").replace("active?'c':'d'","'d'")
                   .replace("active?'e':'f'","'f'").replace("active?[key('f')]:[]","[]"),[fixture,6])
    assert changes.count() == 0
    page.evaluate('localStorage.removeItem(comparisonKey)')

def check_disclosure_motion(page):
    for width in (320,390,1280):
        page.set_viewport_size({'width':width,'height':844})
        for reduced in (False,True):
            page.emulate_media(reduced_motion='reduce' if reduced else 'no-preference')
            page.evaluate('''data=>{
                data.tasks[2].recurring=true;
                data.tasks[4].cancelled=true;
                data.tasks[3].monthly=[];
                data.personal=[{id:'demo',title:'架空の用事',state:'返信待ち',memo:'架空の内容'}];
                showDashboard(data);
            }''',fixture)
            for selector in ('#spending details','.manual details','#tasks > ul > li:not(.manual) > details',
                             '.completed'):
                d=page.locator(selector).first
                summary=d.locator(':scope > summary')
                summary.focus()
                samples=[]
                for key in ('Enter','Space'):
                    before=d.bounding_box()['height']
                    summary.press(key)
                    assert summary.evaluate('s=>document.activeElement===s')
                    if reduced:
                        assert not d.evaluate('el=>el.getAnimations().length')
                    else:
                        heights=d.evaluate('''el=>{
                            const a=el.getAnimations().find(a=>a.effect.getKeyframes()[0].height);
                            if (!a || a.effect.getTiming().duration!==280) throw Error('Missing height motion');
                            a.pause();
                            const samples=[0,70,140,210,280].map(t=>{
                                a.currentTime=t;
                                return el.getBoundingClientRect().height;
                            });
                            a.finish();
                            return samples;
                        }''')
                        settle_folds(page)
                        assert abs(before-heights[0])<1 and abs(d.bounding_box()['height']-heights[-1])<1,heights
                        samples.append(heights)
                    assert d.evaluate('el=>el.open')==(key=='Enter')
                if not reduced:
                    up,down=samples
                    assert all(a<b for a,b in zip(up,up[1:])),samples
                    assert all(abs(a-b)<1 for a,b in zip(up,reversed(down))),samples
                    if 'not(.manual)' in selector:
                        print(width,'Dot px',up,down)
            if not reduced:
                real=page.locator('.manual details').first.evaluate('''async d=>{
                    const result=[];
                    for(let n=0;n<2;n++){
                        const s=d.querySelector('summary'), start=d.offsetHeight;
                        const t=performance.now();
                        s.click();
                        const heights=[];
                        while(d.hasAttribute('data-folding')){
                            await new Promise(requestAnimationFrame);
                            heights.push(d.offsetHeight);
                        }
                        const end=d.offsetHeight;
                        result.push([Math.round(performance.now()-t),start,end,
                            heights.filter(h=>h>Math.min(start,end)&&h<Math.max(start,end)).length]);
                    }
                    return result;
                }''')
                print(width,'manual elapsed/start/end/intermediate frames',real)
                assert all(row[3]>0 for row in real),real
                page.evaluate('''()=>{
                    const s=document.querySelector('.manual summary');
                    s.click(); s.click();
                }''')
                settle_folds(page)
                assert not page.locator('.manual details[open]').count()
                result=page.evaluate('''()=>{
                    const d=document.querySelector('#spending details'), s=d.querySelector('summary');
                    d.open=true;
                    const start=d.offsetHeight;
                    s.click();
                    const a=d.getAnimations().find(a=>a.effect.getKeyframes()[0].height);
                    a.pause();
                    a.currentTime=95;
                    const mid=d.offsetHeight;
                    const wide=d.offsetWidth===document.querySelector('#spending').offsetWidth;
                    const open=d.open;
                    s.click();
                    return {open,wide,start,mid,end:s.offsetHeight,reversed:!d.hasAttribute('data-closing')};
                }''')
                assert result['open'] and result['wide'] and result['reversed'],result
                assert result['start']>result['mid']>result['end'],result
                page.wait_for_function("!document.querySelector('#spending details').getAnimations().length")
                assert page.locator('#spending details').first.evaluate('d=>d.open')
                page.evaluate('''data=>{
                    document.querySelector('#spending summary').click();
                    showDashboard(data);
                }''',fixture)
                assert not page.locator('#tasks details[open]').count()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        print('PASS disclosure motion and reduced motion',width)
    page.emulate_media(reduced_motion='no-preference')


def check_related(page):
    page.evaluate("""data => {
        window.origClock = Date.now;
        Date.now = () => Date.parse('2027-03-01T00:00:00+09:00');
        const task = data.tasks[1];
        task.billingCheckedAt = '';
        task.links = [{label:'集計表',url:'https://sample.example.test/one?a=2&b=3'},
                      {label:'参考',url:'https://sample.example.test/two'},
                      {label:'不可',url:'http://sample.example.test/'},
                      {label:'不可',url:'javascript:void(0)'}];
        task.monthly = [{month:'2027-02'},{month:'2027-01',total:1200,google:600,apple:600,
            games:[{name:'作品甲',total:700},{name:'作品乙',total:500}]},
            {month:'2026-12',total:3000,google:2000,apple:1000},{month:'2026-11'}];
        Object.assign(data.tasks[2],{label:'一部未確認',state:'unverified',review:true});
        data.tasks[2].monthly = [
            {month:'2027-03',gross:2200,points:300,vouchers:100,refunds:200,total:1600,interim:true,estimated:true,
              sites:[{name:'架空ショップA',total:1100},{name:'架空ショップB',total:500}]},
            {month:'2027-02',gross:1350,points:50,vouchers:0,refunds:0,total:1300,partial:true,estimated:true},
            {month:'2027-01',total:0},{month:'2026-11',total:450,partial:true}];
        data.tasks[3].monthly = [{month:'2027-01'}];
        showDashboard(data);
    }""", fixture)
    cards = page.locator('#tasks > ul > li')
    assert cards.first.locator('.related,.monthly').count() == 0
    spending = page.locator('#spending > ul > li')
    assert spending.count()==3 and not cards.locator('.balance').count()
    card = spending.first
    assert cards.first.locator('.balance').count() == 0
    assert card.locator('.balance strong').inner_text() == '今月は未確認'
    assert card.locator('.balance').get_attribute('aria-label')=='今月（3月）'
    assert card.locator('.related').is_hidden()
    card.locator('summary').click()
    links = card.locator('.related a')
    assert links.count() == 2
    assert links.first.get_attribute('href') == 'https://sample.example.test/one?a=2&b=3'
    assert links.evaluate_all("""links => links.every(a => a.protocol==='https:' && a.target==='_blank'
        && a.relList.contains('noopener') && a.relList.contains('noreferrer') && a.referrerPolicy==='no-referrer')""")
    year = card.get_by_label('集計年')
    month = card.get_by_label('集計月')
    amounts = card.locator('.amounts')
    previous = card.get_by_role('button', name='前月')
    following = card.get_by_role('button', name='翌月')
    toggle = card.get_by_role('button', name='年月を選択')
    assert year.is_hidden() and month.is_hidden()
    assert toggle.inner_text() == '2027年1月'
    assert previous.bounding_box()['width'] >= 44 and following.bounding_box()['height'] >= 44
    previous.click()
    assert toggle.inner_text() == '2026年12月'
    assert amounts.locator('strong').inner_text() == '3,000円'
    assert card.locator('.balance strong').inner_text() == '今月は未確認'
    following.click()
    following.click()
    assert following.is_disabled() and '未集計' in amounts.inner_text()
    assert card.locator('.balance strong').inner_text() == '今月は未確認'
    previous.click()
    toggle.click()
    assert year.is_visible() and month.is_visible()
    assert month.input_value() == '2027-01'
    assert amounts.locator('strong,b').all_text_contents() == ['1,200円','700円','500円','600円','600円']
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    year.select_option('2026')
    month.select_option('2026-12')
    assert month.input_value() == '2026-12'
    assert amounts.locator('strong,b').all_text_contents() == ['3,000円','2,000円','1,000円']
    month.select_option('2026-11')
    assert previous.is_disabled()
    assert '未集計' in amounts.inner_text() and '円' not in amounts.inner_text()
    year.select_option('2027')
    month.select_option('2027-01')
    card.locator('.month-picker button').click()
    assert year.is_hidden()
    assert amounts.locator('strong').inner_text() == '1,200円'
    shop = spending.nth(1)
    assert shop.locator('.month-state').is_hidden()
    assert '一部未確認' not in shop.locator('summary').inner_text()
    assert spending.nth(2).locator('.month-state').inner_text() == '未確認'
    current = shop.locator('.balance').inner_text()
    assert '今月（' not in current and '概算を含む' in current
    assert not card.locator('.estimate').count()
    assert shop.locator('.balance strong').inner_text() == '1,600円'
    assert '月途中' not in shop.locator('.balance').inner_text()
    assert shop.locator('.sites').is_hidden()
    shop.locator('summary').click()
    assert shop.locator('.related').count() == 0
    totals = shop.locator('.amounts')
    assert shop.locator('.sites').is_visible() and totals.is_hidden()
    assert shop.locator('.sites strong').inner_text() == '1,600円'
    assert shop.locator('.sites .estimate').is_visible()
    assert '月途中' not in shop.locator('.sites').inner_text()
    assert shop.locator('.sites span').all_text_contents() == ['架空ショップA','架空ショップB']
    assert shop.locator('.sites b').all_text_contents() == ['1,100円','500円']
    shop.get_by_role('button', name='差引の内訳').click()
    assert totals.is_visible()
    assert totals.locator('b,strong').all_text_contents() == ['2,200円','−300円','−100円','−200円','1,600円']
    assert '月途中' not in totals.inner_text()
    assert '差引前合計' in totals.inner_text() and '差引後合計' in totals.inner_text()
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    shop.get_by_role('button', name='前月').click()
    assert '確認できた分' in totals.inner_text() and '月途中' not in totals.inner_text()
    assert totals.locator('.estimate').is_visible() and '一部未確認' in totals.inner_text()
    assert shop.locator('.month-state').is_hidden()
    assert shop.locator('.sites b').count() == 0
    assert shop.locator('.balance').inner_text() == current
    shop.locator('summary').click()
    assert shop.locator('.balance').inner_text() == current
    assert shop.locator('.balance strong').is_visible()
    shop.locator('summary').click()
    assert totals.locator('b,strong').all_text_contents() == ['1,350円','−50円','0円','0円','1,300円']
    shop.get_by_role('button', name='前月').click()
    assert '差引前合計' not in totals.inner_text()
    assert shop.locator('.amounts strong').inner_text() == '0円'
    assert '一部未確認' not in totals.inner_text()
    assert not shop.locator('.monthly .estimate').count()
    assert shop.locator('.balance').inner_text() == current
    assert shop.locator('.amounts b').count() == 0
    shop.get_by_role('button', name='前月').click()
    assert '未集計' in shop.locator('.amounts').inner_text()
    assert not shop.locator('.monthly .estimate').count()
    assert shop.get_by_role('button', name='年月を選択').inner_text() == '2026年12月'
    shop.get_by_role('button', name='前月').click()
    assert '確認できた分' in shop.locator('.amounts').inner_text()
    assert '一部未確認' in totals.inner_text() and '概算' not in totals.inner_text()
    assert shop.locator('.amounts strong').inner_text() == '450円'
    assert shop.get_by_role('button', name='前月').is_disabled()
    assert shop.locator('.balance').inner_text() == current
    assert toggle.inner_text() == '2027年1月'
    empty = spending.nth(2)
    empty.locator('summary').click()
    assert empty.locator('.month-nav button:disabled').count() == 2
    assert '未集計' in empty.locator('.amounts').inner_text()
    page.evaluate("""data => {
        data.tasks[1].monthly = [];
        data.tasks[1].links = [{label:'集計表',url:'https://sample.example.test/one'}];
        showDashboard(data);
    }""", fixture)
    card.locator('summary').click()
    assert '未集計' in amounts.inner_text()
    assert links.first.is_visible()
    page.evaluate("""data => {
        Date.now = () => Date.parse('2027-01-31T14:59:00Z');
        data.tasks[2].monthly = [
            {month:'2027-01',total:0,interim:true,gross:0,points:0,vouchers:0,refunds:0},
            {month:'2026-12',total:700,gross:700,points:0,vouchers:0,refunds:0,partial:true,estimated:true,
             sites:[{name:'架空ショップC',total:700}]}];
        data.tasks[1].billingCheckedAt = '2027-01-31T19:00:00+09:00';
        data.tasks[1].monthly = [{month:'2027-01',total:0,interim:true,google:0,apple:0},
                                 {month:'2026-12',total:3000}];
        showDashboard(data);
    }""", fixture)
    front = card.locator('.balance')
    assert front.is_visible() and front.get_attribute('aria-label')=='今月（1月）'
    assert '月途中' not in front.inner_text() and '最終確認' not in front.inner_text()
    assert card.locator('.info .verified').is_hidden()
    assert front.locator('strong').inner_text() == '0円'
    assert shop.locator('.balance strong').inner_text() == '0円'
    shop.locator('summary').click()
    shop.get_by_role('button', name='年月を選択').click()
    shop.get_by_label('集計年').select_option('2026')
    shop.locator('.month-picker button').click()
    assert shop.locator('.sites strong').inner_text() == '700円'
    # Only December is partial and estimated. Folding must preserve the selection
    # without leaking either badge into January's summary or the billing card.
    def check_past_month():
        for label in ('確認できた分', '一部未確認', '概算を含む'):
            assert label in shop.locator('.sites').inner_text()
            assert label not in shop.locator('summary').inner_text()
            assert label not in card.inner_text()
        assert shop.locator('.balance strong').inner_text() == '0円'
    check_past_month()
    shop.locator('summary').click()
    settle_folds(page)
    assert shop.locator('.monthly').is_hidden()
    assert '概算' not in shop.inner_text() and '未確認' not in shop.inner_text()
    shop.locator('summary').click()
    settle_folds(page)
    check_past_month()
    shop.get_by_role('button', name='翌月').click()
    assert shop.locator('.amounts strong').inner_text() == '0円'
    assert '概算' not in shop.inner_text() and '未確認' not in shop.inner_text()
    shop.get_by_role('button', name='前月').click()
    check_past_month()
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    card.locator('summary').click()
    assert '月途中' not in amounts.inner_text()
    assert '01/31 19:00 JST' in card.locator('.info .verified').inner_text()
    card.get_by_role('button', name='前月').click()
    assert '3,000円' in amounts.inner_text()
    assert front.locator('strong').inner_text() == '0円'
    card.locator('summary').click()
    page.evaluate("""() => {
        Date.now = () => Date.parse('2027-01-31T15:00:00Z');
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert front.get_attribute('aria-label')=='今月（2月）' and '今月は未確認' in front.inner_text()
    assert '円' not in front.inner_text()
    assert shop.locator('.balance strong').inner_text() == '今月は未確認'
    assert shop.locator('.sites strong').inner_text() == '700円'
    page.evaluate("""data => {
        Date.now = window.origClock;
        delete window.origClock;
        data.tasks[1].billingCheckedAt = '';
        data.tasks[1].monthly = [{month:'2026-12',total:3000}];
        showDashboard(data);
    }""", fixture)
    assert front.locator('strong').inner_text() == '今月は未確認'
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    page.evaluate('data => showDashboard(data)', fixture)


def check_link_hits(page):
    page.evaluate("""data => {
        data.tasks = Array.from({length:18}, (_,i) => ({...data.tasks[2],
          title:'架空カード '+i, key:i.toString(16).padStart(64,'0'),
          links:[{label:'参考ページ',url:'https://sample.example.test/a'},
                 {label:'資料',url:'https://sample.example.test/b'}]}));
        showDashboard(data);
        window.linkHits=[];
        document.querySelector('#tasks > ul').onclick = e => {
          e.preventDefault();
          window.linkHits.push(e.target.closest('a')?.pathname);
        };
        document.querySelector('#tasks > ul details').open=true;
    }""",fixture)
    links = page.locator('#tasks > ul > li:first-child .related a')
    for index in range(2):
        link = links.nth(index)
        link.scroll_into_view_if_needed()
        box = link.bounding_box()
        w,h = box['width'],box['height']
        for dx,dy in [(4,h/2),(w/2,3),(w/2,h-3),(w-4,h/2),(w-16,h/2),(w/2,h/2)]:
            x,y=box['x']+dx,box['y']+dy
            if page.evaluate('navigator.maxTouchPoints'):
                page.touchscreen.tap(x,y)
            else:
                page.mouse.click(x,y)
        assert page.evaluate('window.linkHits.splice(0)') == [['/a','/b'][index]]*6
    assert page.locator('#tasks details[open]').count()==1
    page.evaluate('data => showDashboard(data)',fixture)

def check_gestures(page):
    # Send two real touch points so the browser handles pinch scaling itself.
    cdp = page.context.new_cdp_session(page)
    def touch(phase, distance):
        points = [{'x': 190 + sign * distance, 'y': 400, 'id': i}
                  for i, sign in enumerate([-1, 1])] if distance else []
        cdp.send('Input.dispatchTouchEvent', {'type': phase, 'touchPoints': points})
        page.wait_for_timeout(25)

    cdp.send('Input.synthesizeTapGesture', {
        'x': 90, 'y': 70, 'tapCount': 2, 'gestureSourceType': 'touch'})
    page.wait_for_timeout(400)
    assert page.evaluate('visualViewport.scale') == 1
    for steps, expected in [(range(30,146,5), '> 1'), (range(145,29,-5), '=== 1')]:
        touch('touchStart', steps[0])
        for distance in steps[1:]:
            touch('touchMove', distance)
        touch('touchEnd', None)
        page.wait_for_function('visualViewport.scale ' + expected, timeout=3000)
    cdp.detach()
    print('PASS Double tap and two-finger zoom in both directions')


def check_card_grid(page):
    page.evaluate("""data => {
        const shipment = data.tasks[0];
        shipment.progress.steps = ['受付','発送済み','輸送','到着','手続き','国内配送','配達完了'];
        const normal = data.tasks[2];
        const tasks = Array.from({length: 14}, (_, i) => ({
            ...normal, title: '架空のタスク ' + (i + 1), nextAt: data.tasks[1].nextAt
        }));
        tasks[0] = shipment;
        tasks[0].title = 'サンプル便の配送確認';
        tasks[6] = data.tasks[1];
        tasks.push({...normal,monthly:[{month:'2027-01',total:0},{month:'2026-12',total:50}]});
        tasks[9].title = '複数行に折り返すタスク名の表示確認用サンプル';
        showDashboard({...data, tasks});
    }""", fixture)
    rows = page.locator('#tasks > ul > li > details')
    names = rows.locator('h3').all_text_contents()

    def boxes():
        settle_folds(page)
        page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))')
        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
        assert rows.locator('h3').all_text_contents() == names
        return rows.evaluate_all("""cards => cards.map(card => {
            const {x,y,bottom,height} = card.getBoundingClientRect();
            if (card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1)
                throw Error('Clipped card');
            return {x,y:y+scrollY,bottom:bottom+scrollY,height};
        })""")

    def check_positions(original, expanded):
        current = boxes()
        shifts = {}
        for index, (before, after) in enumerate(zip(original, current)):
            assert before['x'] == after['x']
            assert after['y'] == before['y'] + shifts.get(before['x'], 0)
            growth = after['height'] - before['height']
            if index in expanded:
                assert growth > 0
                shifts[before['x']] = shifts.get(before['x'], 0) + growth
            else:
                assert growth == 0
        end = page.locator('#tasks > ul').evaluate('ul => ul.getBoundingClientRect().bottom + scrollY')
        assert end == max(r['bottom'] for r in current)

    assert page.evaluate("""() => {
        const viewport = document.querySelector('meta[name=viewport]').content;
        return !/maximum-scale|user-scalable/.test(viewport) &&
            [...document.querySelectorAll('html,body,summary,button,select')].every(
                node => getComputedStyle(node).touchAction === 'manipulation');
    }""")
    for width, columns in [(1280, 3), (900, 2), (703, 2), (702, 1), (390, 1)]:
        page.set_viewport_size({'width': width, 'height': 960})
        rects = boxes()
        assert len({r['x'] for r in rects}) == columns
        for index in (0, 1, 6):
            summary = rows.nth(index).locator('summary')
            summary.click()
            check_positions(rects, {index})
            summary.click()
            settle_folds(page)
            assert boxes() == rects
        if columns == 1:
            assert rects[1]['height'] < 92
            assert rects[1]['y'] == rects[0]['bottom'] + (8 if width <= 650 else 10)
            continue
        assert rects[0]['height'] == 2 * rects[1]['height'] + 10
        assert rects[columns]['x'] == rects[1]['x']
        assert rects[columns]['y'] == rects[1]['bottom'] + 10
        assert rects[columns]['bottom'] == rects[0]['bottom']
        assert rects[2 * columns - 1]['x'] == rects[0]['x']
        assert rects[2 * columns - 1]['y'] == rects[0]['bottom'] + 10
        below = 2 * columns - 1
        for index in (0, 1, below):
            rows.nth(index).locator('summary').click()
        check_positions(rects, {0, 1, below})
        page.locator('#spending summary').click()
        page.locator('#spending').get_by_role('button', name='年月を選択').click()
        page.locator('#spending summary').click()
        settle_folds(page)
        check_positions(rects, {0, 1, below})
        rows.first.locator('summary').click()
        settle_folds(page)
        check_positions(rects, {1, below})
        for index in (1, below):
            rows.nth(index).locator('summary').click()
            settle_folds(page)
        assert boxes() == rects
    # A finished card returns to a single slot as soon as the local timer removes its meter.
    page.set_viewport_size({'width': 1280, 'height': 960})
    page.evaluate("""data => {
        const [done,,normal] = data.tasks;
        done.progress.completedAt = new Date(Date.now() - 71 * 60 * 60 * 1000).toISOString();
        done.progress.stage = '配達完了';
        done.progress.confirmed.push({stage:'配達完了', at:done.progress.completedAt});
        showDashboard({...data, tasks:[normal,normal,normal], completed:[done]});
    }""", fixture)
    page.locator('.completed > summary').click()
    for expired in (False, True):
        if expired:
            page.evaluate("""() => {
                for (const s of document.querySelectorAll('summary[data-until]')) s.dataset.until = Date.now();
                expireBars();
            }""")
        height = page.locator('.completed > ul > li > details').first.bounding_box()['height']
        assert height == (92 if expired else 194)
        assert rows.first.bounding_box()['height'] == 92
    print('PASS Desktop card packing, expansion, expiry, resize and mobile layout')


def check_read_sync(browser,address,source):
    # Both devices use the deployed UI with isolated storage and a synthetic server.
    written, receipts, issued = [], {}, {}
    current = {'stage':'a','amount':'5','links':[], 'fail':False,'tick':0}
    def rpc(route):
        req = json.loads(parse_qs(route.request.post_data)['payload'][0])
        assert req['token']==test_token
        if req['action']=='resume':
            current['tick'] += 1
            tick = current['tick']
            data=json.loads(json.dumps(fixture))
            data['fetchedAt']='2028-04-02T12:00:%02dZ' % tick
            data['tasks'][1]['action']='要確認'
            task=data['tasks'][2]
            task['key']='f'*64
            data['pins']={'version':1,'keys':[task['key']]}
            marks=[current['stage']]+current['links']
            task['comparison']={'stage':marks[0]*64,'earlier':[v*64 for v in 'abcd' if v<marks[0]],
                                'links':[m*64 for m in marks[1:]]}
            for key,heading in [('7','課金'),('8','通販')]:
                amount=current['amount'] if key=='7' else {'5':'3','6':'4','7':'8'}[current['amount']]
                marks.append(amount)
                row={'title':heading,'key':key*64,'monthly':[{'month':'2028-04','total':int(current['amount'])*100}],
                     'comparison':{'period':'9'*64,'amount':amount*64}}
                if key=='7': row['billingCheckedAt']='2028-04-02T09:00:00+09:00'
                data['tasks'].append(row)
            at=1838289600000 + tick*1000
            tickets={}
            for mark in marks:
                ticket=mark*32+('%032x'%tick)
                issued[ticket]=(mark,at)
                tickets[mark*64]={'ticket':ticket,'through':receipts.get(mark,0)}
            data['receipts']={'at':at,'tickets':tickets}
            result={'ok':True,'data':data}
        else:
            assert req['action']=='markRead'
            assert set(req)=={'action','nonce','origin','token','at','tickets'}
            ids = [issued[t] for t in req['tickets']]
            assert all(at==req['at'] for mark,at in ids)
            if current['fail']:
                result={'ok':False,'code':'READ_FAILED'}
            else:
                written.append([mark for mark,at in ids])
                for mark,at in ids:
                    receipts[mark]=max(at,receipts.get(mark,0))
                result={'ok':True,'at':req['at'],'count':len(ids)}
        reply={'type':'DOT_DASHBOARD_REPLY','nonce':req['nonce'],'result':result}
        route.fulfill(content_type='text/html',body='<script>top.postMessage(' + json.dumps(reply) +
                      ',' + json.dumps('/'.join(address.split('/')[:3])) + ');</script>')
    def device(width):
        ctx=browser.new_context(viewport={'width':width,'height':830},is_mobile=width<500,has_touch=width<500)
        ctx.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
        ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',
                  body='window.DOT_PAGES_CONFIG={endpoint:'+json.dumps(endpoint)+'};'))
        ctx.route(endpoint,rpc)
        page=ctx.new_page()
        page.set_default_timeout(7000)
        page.add_init_script("if(window===top)localStorage.setItem('dot-dashboard.session.v1',JSON.stringify(%s))" %
                             json.dumps(dict(endpoint=endpoint,token=test_token)))
        page.goto(address)
        page.locator('.urgent').wait_for()
        assert not page.locator('.recent-changes').count()
        return page
    def check_pin(page):
        pinned=page.locator('#tasks > ul > li').first
        assert pinned.locator('h3').inner_text()==fixture['tasks'][2]['title']
        assert pinned.locator('.pin').get_attribute('aria-pressed')=='true'
    def reload(page, expected):
        page.reload()
        page.locator('.urgent').wait_for()
        check_pin(page)
        assert page.locator('.recent-changes').count()==int(expected)
        if expected:
            assert page.locator('.recent-read').is_hidden()
            page.locator('.recent-layout summary').click()
            assert page.locator('.recent-read').is_visible()
            assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    def acknowledge(page):
        page.locator('.recent-read').evaluate('button=>{button.click();button.click()}')
        page.locator('.recent-changes').wait_for(state='detached')
        assert page.locator('.urgent').is_visible()
        check_pin(page)
    phone,pc=device(320),device(1280)
    # A previous client already flagged both totals as unread.
    phone.evaluate('''()=>{
        const cache=readComparison();
        for(const [key,mark] of [['7','5'],['8','3']]) Object.assign(cache.rows[key.repeat(64)],
            {period:'9'.repeat(64),amount:mark.repeat(64),amountUntil:Date.now()+60000});
        saveComparison(cache);
    }''')
    reload(phone,False)
    assert phone.evaluate("Object.values(readComparison().rows).every(r=>!('amountUntil' in r))")
    current['amount']='6'
    for device_page in (phone,pc):
        reload(device_page,False)
        assert device_page.locator('#spending details').count()==2
    current['stage']='b'
    reload(phone,True)
    reload(pc,True)
    reload(phone,True)
    assert not written
    acknowledge(phone)
    assert written==[['b']]
    reload(pc,False)
    current['stage']='c'
    reload(phone,True)
    current['stage']='d'
    current['amount']='7'
    current['links']=['1','2']
    reload(pc,True)
    assert 'リンク追加' in pc.locator('.recent-entries').inner_text()
    acknowledge(phone)
    assert written[-1]==['c']
    reload(pc,True)
    current['fail']=True
    pc.locator('.recent-read').click()
    pc.get_by_text('既読を同期できません',exact=False).wait_for()
    assert pc.locator('.recent-read').is_enabled()
    assert set(receipts)=={'b','c'}
    current['fail']=False
    reload(pc,True)
    reload(phone,True)
    phone.locator('.recent-read').evaluate('button=>button.click()')
    acknowledge(pc)
    phone.locator('.recent-changes').wait_for(state='detached')
    assert set(receipts)=={'b','c','d','1','2'}
    reload(phone,False)
    reload(pc,False)
    current['amount']='5'
    reload(pc,False)
    assert set(receipts)=={'b','c','d','1','2'}
    for page in (phone,pc):
        page.context.close()
    print('PASS shared read receipts, independent clients, stale snapshots, retries and duplicate clicks')


def check_pin_sync(browser, address, source):
    # Two independent profiles share a synthetic RPC endpoint, never a live owner account.
    state = {'version':0,'keys':[]}
    actions = []
    broken = [False]
    keys = [str(i)*64 for i in range(1,6)]
    def rpc(route):
        req = json.loads(parse_qs(route.request.post_data)['payload'][0])
        assert req.get('token') == test_token
        action = req['action']
        actions.append(action)
        if action == 'resume':
            data = json.loads(json.dumps(fixture))
            for i,task in enumerate(data['tasks']):
                task['key'] = keys[i]
            if state['version']:
                data['tasks'][2]['title'] = '改名後の架空カード'
            data['pins'] = state
            result = {'ok':True,'data':data}
        elif action == 'readPins':
            result = {'ok':True,'pins':state}
        else:
            assert action == 'savePins'
            if broken[0]:
                result = {'ok':False,'code':'READ_FAILED'}
            elif req['version'] != state['version']:
                result = {'ok':False,'code':'PIN_CONFLICT'}
            else:
                state.update(version=state['version']+1,keys=req['keys'])
                result = {'ok':True,'version':state['version']}
        reply = {'type':'DOT_DASHBOARD_REPLY','nonce':req['nonce'],'result':result}
        route.fulfill(content_type='text/html',body='<script>top.postMessage(' +
                      json.dumps(reply) + ',' + json.dumps(address.split('/',3)[0]+'//'+address.split('/')[2]) + ');</script>')
    def device(width,local):
        ctx = browser.new_context(viewport={'width':width,'height':810},is_mobile=width<500,has_touch=width<500)
        ctx.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
        ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',
                  body='window.DOT_PAGES_CONFIG={endpoint:'+json.dumps(endpoint)+'};'))
        ctx.route(endpoint,rpc)
        page = ctx.new_page()
        page.add_init_script("""if (window === top && !sessionStorage.getItem('seeded')) {
            localStorage.setItem('dot-dashboard.session.v1',JSON.stringify(%s));
            localStorage.setItem('dot-dashboard.pins.v1',JSON.stringify(%s));
            sessionStorage.setItem('seeded','1');
        }""" % (json.dumps(dict(endpoint=endpoint,token=test_token)),json.dumps(local)))
        page.goto(address)
        page.locator('#managePins').wait_for(timeout=6000)
        return page
    def done(page):
        page.locator('#managePins:enabled').wait_for(timeout=6000)
        assert actions[-2:] == ['savePins','readPins']
    def top(page):
        return page.locator('#tasks > ul h3').all_text_contents()
    phone = device(320,[keys[2],keys[4]])
    pc = device(1280,[])
    assert not state['keys']
    phone.locator('#managePins').tap()
    phone.locator('#importPins').tap()
    assert phone.locator('.pin-row').count() == 2
    cdp = phone.context.new_cdp_session(phone)
    first, last = [node.bounding_box() for node in (phone.locator('.grip').first,phone.locator('.grip').last)]
    for src,dst in [(first,last),(last,first)]:
        for phase,box in [('touchStart',src),('touchMove',dst),('touchEnd',None)]:
            points = [] if box is None else [{'x':box['x']+10,'y':box['y']+20,'id':1}]
            cdp.send('Input.dispatchTouchEvent',{'type':phase,'touchPoints':points})
            phone.wait_for_timeout(60)
        assert fixture['tasks'][4 if src==first else 2]['title'] in phone.locator('.pin-row').first.inner_text()
    cdp.detach()
    phone.locator('.pin-row').first.get_by_role('button', name='下へ').tap()
    assert phone.evaluate('document.documentElement.scrollWidth===innerWidth && pinDialog.scrollWidth<=pinDialog.clientWidth')
    phone.locator('#saveOrder').tap()
    done(phone)
    assert state['keys'] == [keys[4],keys[2]]
    assert top(phone)[0] == fixture['tasks'][4]['title']
    pc.locator('.pin').first.click()
    done(pc)
    assert '別の端末' in pc.locator('#pinMessage').inner_text() and state['version']==1
    assert top(pc)[0] == top(phone)[0]
    pc.locator('#managePins').click()
    first = pc.locator('.grip').first
    first.drag_to(pc.locator('.grip').last)
    assert pc.locator('#saveOrder').is_enabled()
    pc.locator('#saveOrder').click()
    done(pc)
    assert state['keys']==[keys[2],keys[4]]
    phone.evaluate("localStorage.setItem(pinKey,JSON.stringify(['1'.repeat(64)]))")
    phone.reload()
    phone.locator('#managePins').wait_for()
    assert top(phone)[0]=='改名後の架空カード'
    phone.locator('#managePins').tap()
    assert phone.locator('#importPins').is_hidden()
    phone.locator('.pin-row').last.get_by_role('button',name='解除').tap()
    phone.locator('#saveOrder').tap()
    done(phone)
    assert state['keys']==[keys[2]]
    phone.locator('.pin').first.tap()
    done(phone)
    assert state['keys']==[]
    phone.locator('.pin').last.tap()
    done(phone)
    assert state['keys']==[keys[4]] and not phone.locator('#tasks details[open]').count()
    broken[0] = True
    phone.locator('.pin').first.tap()
    phone.get_by_text('ピンの保存結果を確認できません',exact=False).wait_for(timeout=6000)
    assert state['keys']==[keys[4]] and phone.locator('#managePins').is_disabled()
    for page in (phone,pc):
        page.context.close()
    print('PASS separate clients, local import, drag and buttons, rename, conflict, readback, failure')


def check_lost_save(browser,address,source):
    # Real form/iframe and nonce path, with a deliberately silent write response.
    ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    ctx.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
    ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',
              body='window.DOT_PAGES_CONFIG={endpoint:'+json.dumps(endpoint)+'};'))
    page=ctx.new_page()
    page.set_default_timeout(25000)
    page.add_init_script("""if(window===top){
      localStorage.setItem('dot-dashboard.session.v1',JSON.stringify(%s));

    }""" % json.dumps(dict(endpoint=endpoint,token=test_token)))
    initial=dict(id='sample-id',title='架空の元の名前',state='返信待ち',memo='架空のメモ',revision='7',
                 previous='要対応',due='2033-04-15',progressAt='2033-04-01',checkOn='2033-04-12',
                 key='d'*64,version='e'*64)
    def rpc(route):
        req=json.loads(parse_qs(route.request.post_data)['payload'][0])
        assert req.get('token')==test_token
        calls.append(req['action'])
        if req['action']=='savePersonal':
            assert calls.count('savePersonal')==1
            if case=='stale':
                reply={'ok':False,'code':'STALE'}
            else:
                if case!='unchanged':
                    row.update(title=req['title'],revision='8',version='f'*64)
                if case=='conflict': row['title']='架空の他の変更'
                if case=='newer': row['revision']='9'
                if case=='wrong-id': row['id']='other'
                if case=='wrong-date': row['due']='2033-04-16'
                if case!='server-error':
                    route.fulfill(content_type='text/html',body='<!doctype html>')
                    return
                reply={'ok':False,'code':'READ_FAILED'}
        else:
            assert req['action']=='resume'
            data=dict(fixture,personal=[row],personalSkipped=int(case=='partial' and len(calls)>1),
                      personalSync=True,personalCheck=True,personalTitleEdit=True,
                      pins=dict(keys=[initial['key']],version=1))
            reply={'ok':True,'data':data}
        payload={'type':'DOT_DASHBOARD_REPLY','nonce':req['nonce'],'result':reply}
        route.fulfill(content_type='text/html',body='<script>top.postMessage('+json.dumps(payload)+
                      ','+json.dumps(address.split('/',3)[0]+'//'+address.split('/')[2])+');</script>')
    ctx.route(endpoint,rpc)
    for case in ('saved','unchanged','conflict','newer','wrong-id','wrong-date','partial','stale','server-error','create'):
        row=initial.copy()
        calls=[]
        page.goto(address)
        page.locator('.manual h3').wait_for()
        if case=='create':
            page.locator('#addTask').tap()
        else:
            page.locator('.manual summary').tap()
            page.locator('.manual').get_by_role('button',name='編集',exact=True).tap()
        dialog=page.locator('#personal')
        dialog.locator('input:not([type=date])').fill('新しい架空の名前')
        if case not in ('stale','server-error'):
            # Shorten only the simulated dropped POST. Keep real timeouts for delivered replies.
            page.evaluate('''() => {
              const delay=window.setTimeout;
              window.setTimeout=(fn,ms,...args)=>{
                if(ms!==20000) return delay(fn,ms,...args);
                window.setTimeout=delay;
                return delay(fn,1500,...args);
              };
            }''')
        dialog.get_by_role('button',name='保存').tap()
        if case in ('saved','server-error'):
            dialog.wait_for(state='hidden')
            assert page.locator('.manual h3').inner_text()=='新しい架空の名前'
            assert page.locator('.manual .pin').get_attribute('aria-pressed')=='true'
            assert not page.locator('#taskStatus').inner_text()
        else:
            dialog.locator('[role=status]').filter(has_text='更新').wait_for()
            assert dialog.get_by_role('button',name='保存').is_disabled()
            assert page.locator('.manual h3').inner_text()==initial['title']
            dialog.get_by_role('button',name='キャンセル').tap()
            assert page.locator('#addTask').is_disabled()
        assert calls==['resume','savePersonal']+([] if case=='stale' else ['resume']), (case,calls)
        assert '新しい架空の名前' not in page.evaluate('JSON.stringify(localStorage)')
        print('Save recovery:',case)
    ctx.close()


def check_personal(browser,address,source,extended=False):
    override = {}
    rows = []
    key,first,second = 'a'*64,'b'*64,'c'*64
    pins = {'version':1,'keys':[first,second]}
    def rpc(route):
        req = json.loads(parse_qs(route.request.post_data)['payload'][0])
        assert req.get('token') == test_token
        if req['action'] == 'resume':
            data = json.loads(json.dumps(fixture))
            data['personal'] = rows
            data['personalSync'] = True
            data['tasks'][2].update(recurring=True,key='4'*64)
            data['tasks'][3].update(recurring=True,monthly=[])
            data['tasks'][0]['key'] = first
            data['tasks'][1]['key'] = second
            data['pins'] = pins
            data.update(override)
            result = {'ok':True,'data':data}
        elif req['action'] == 'savePins':
            assert req['personal'] and req['version']==pins['version']
            pins.update(version=req['version']+1,keys=req['keys'])
            result = {'ok':True,'version':pins['version']}
        elif req['action'] == 'readPins':
            result = {'ok':True,'pins':pins}
        else:
            assert req['action'] == 'savePersonal'
            old = rows[0] if rows else {}
            rows[:] = [dict(id='sample',key=key,localOnly=old.get('localOnly',True),version='v',state=req['state'],previous=old.get('state','要対応'),
                           title=req['title'],memo=req['memo'],due=req['due'],checkOn=req.get('checkOn',''))]
            if extended: rows[0].update(req['options'])
            result = {'ok':True,'personal':rows}
        reply = {'type':'DOT_DASHBOARD_REPLY','nonce':req['nonce'],'result':result}
        route.fulfill(content_type='text/html',body='<script>top.postMessage('+json.dumps(reply)+
                      ','+json.dumps(address.split('/',3)[0]+'//'+address.split('/')[2])+');</script>')
    def device(width,local):
        ctx = browser.new_context(viewport={'width':width,'height':810},is_mobile=width<500,has_touch=width<500)
        ctx.route(address,lambda r:r.fulfill(content_type='text/html',body=source))
        ctx.route(address+'config.js',lambda r:r.fulfill(content_type='application/javascript',
                  body='window.DOT_PAGES_CONFIG={endpoint:'+json.dumps(endpoint)+'};'))
        ctx.route(endpoint,rpc)
        page = ctx.new_page()
        page.add_init_script("""if (window === top && !sessionStorage.getItem('seeded')) {
            localStorage.setItem('dot-dashboard.session.v1',JSON.stringify(%s));
            localStorage.setItem('dot-dashboard.pins.v1',JSON.stringify(%s));
            sessionStorage.setItem('seeded','1');
        }""" % (json.dumps(dict(endpoint=endpoint,token=test_token)),json.dumps(local)))
        page.goto(address)
        page.locator('#managePins').wait_for(timeout=6000)
        return page
    if extended:
        override.update(personalOptions=True,personalCheck=True,personalTitleEdit=True)
        rows.append(dict(id='sample',key=key,version='v',title='架空の契約',memo='',state='要対応',due='2032-03-03',localOnly=False))
        a,b=device(320,[]),device(1280,[])
        for page in (a,b):
            page.set_default_timeout(6000)
            page.evaluate("Date.now=()=>Date.parse('2032-02-28T14:59:00Z');expireBars()")
        dialog=a.locator('#personal')
        def edit():
            task=a.locator('.manual')
            if not task.locator('details').first.evaluate('el=>el.open'): task.locator('summary').click()
            task.get_by_text('編集・通知',exact=True).click()
        def save():
            dialog.get_by_role('button',name='保存').click()
            dialog.wait_for(state='hidden')
        edit()
        mode=dialog.get_by_label('通知日',exact=True)
        later=dialog.get_by_label('優先表示に戻す日',exact=True)
        due=dialog.locator('input[type=date]').first
        assert mode.input_value()==later.input_value()==''
        mode.select_option('3')
        assert '2032-02-29' in dialog.inner_text()
        dialog.get_by_label('種類').select_option('サブスク更新')
        dialog.get_by_label('金額').fill('0')
        dialog.get_by_label('公式手続き').fill('https://example.org/help')
        assert dialog.evaluate('el=>el.scrollWidth<=el.clientWidth')
        save()
        assert a.locator('#tasks > ul .manual').count()==1 and not rows[0]['returnOn']
        a.locator('.manual summary').click()
        quick=a.locator('.manual').get_by_text('あとで確認',exact=True)
        quick.click()
        assert mode.count()==0
        later.select_option('1')
        dialog.get_by_text('キャンセル').click()
        assert not rows[0]['returnOn']
        quick.click()
        later.select_option('1')
        dialog.get_by_text('確定',exact=True).click()
        dialog.wait_for(state='hidden')
        assert rows[0]['notifyOn']=='2032-02-29' and rows[0]['returnOn']=='2032-03-02'
        assert a.locator('[data-group=later].manual').count()==1 and not a.locator('#today button').count()
        b.locator('#refresh').click()
        b.locator('[data-group=later]').wait_for()
        b.evaluate("Date.now=()=>Date.parse('2032-02-28T15:00:00Z');expireBars()")
        assert b.locator('[data-group=later].manual').count()==1 and b.locator('#today button').count()==1
        b.locator('#today button').click()
        b.locator('.manual .own-actions').wait_for()
        assert '0円' in b.locator('.manual').inner_text()
        assert b.locator('.manual a').get_attribute('rel')=='noopener noreferrer'
        edit()
        due.fill('2032-03-04')
        assert '2032-03-01' in dialog.inner_text()
        dialog.get_by_text('期限をクリア').click()
        assert not mode.evaluate('el=>el.checkValidity()')
        mode.select_option('日付')
        date=dialog.get_by_label('通知日（日本時間）')
        date.fill('2032-03-01')
        due.fill('2032-03-01')
        assert not date.evaluate('el=>el.checkValidity()')
        dialog.get_by_text('キャンセル').click()
        assert rows[0]['due']=='2032-03-03' and rows[0]['reminder']=='3'
        edit()
        mode.select_option('')
        later.select_option('日付')
        dialog.get_by_label('種類').select_option('')
        dialog.get_by_text('期限をクリア').click()
        dialog.get_by_label('優先表示に戻す日（日本時間）').fill('2032-02-29')
        save()
        assert not rows[0]['notifyOn'] and rows[0]['returnOn']=='2032-02-29' and not rows[0]['due']
        assert a.locator('[data-group=later].manual').count()==1
        a.evaluate("Date.now=()=>Date.parse('2032-02-28T15:00:00Z');expireBars()")
        a.locator('#tasks > ul .manual').wait_for()
        assert a.locator('[data-group=own].manual .pin').get_attribute('aria-pressed')=='false'
        edit()
        later.select_option('')
        save()
        assert not rows[0]['returnOn'] and not rows[0]['notifyOn'] and not a.locator('#today button').count()
        assert a.evaluate('''() => {
            const before={id:'test',key:'test',version:'v1',revision:'1',progressAt:'',state:'要対応',memo:''};
            const sent={title:'Sample',state:'要対応',memo:'',due:'',options:{...taskOptions(),defer:'日付',returnOn:'2032-04-01'}};
            const after={...before,...sent,...sent.options,version:'v2',revision:'2'};
            const fresh={personalSync:true,personalSkipped:0,personal:[after]};
            const result=personalSaveCheck(before,sent,fresh);
            after.notifyOn='2032-02-01';
            return [result,personalSaveCheck(before,sent,fresh)];
        }''')==['confirmed','conflict']
        for page in (a,b):
            page.evaluate('''data=>{
                Date.now=()=>Date.parse('2032-03-31T10:00:00Z');
                for(const task of data.tasks.slice(0,2)) task.monthly=[
                    {month:'2032-03',total:900,interim:true},{month:'2032-02',total:800},
                    {month:'2032-01',total:500,estimated:true},{month:'2031-12'}];
                data.tasks[0].billingCheckedAt='2032-03-31';
                showDashboard(data);
            }''',fixture)
            assert page.locator('#spending details').count()==2
            for card in page.locator('#spending details').all():
                card.locator('summary').click()
                comparison=card.locator('.comparison')
                assert '比較不可' in comparison.inner_text() and '1〜29日' in comparison.inner_text()
                prev=card.get_by_role('button',name='前月',exact=True)
                prev.click()
                assert '+300円' in comparison.inner_text() and '概算を含む' in comparison.inner_text()
                prev.click()
                assert '比較不可' in comparison.inner_text()
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.context.close()
        print('PASS',browser.browser_type.name,'reminders, subscriptions, month comparison and sync')
        return
    a,b = device(320,[]),device(1280,[])
    b.evaluate('''data => {
        data.personal=[{id:'old',title:'互換確認',state:'返信待ち',memo:''}];
        showDashboard(data);
    }''',fixture)
    b.locator('.manual summary').click()
    b.locator('.manual .own-actions button').first.click()
    assert b.locator('#personal input[type=date]').count()==0
    assert b.locator('#personal input').is_editable()
    b.reload()
    b.locator('#managePins').wait_for()
    for page in (a,b):
        assert page.locator('[data-group=runs] h3').filter(has_text='毎日の定期実行').is_visible()
        assert page.locator('#spending .balance').is_visible()
        assert not page.locator('.completed').count()
    def btn(page,label):
        return page.locator('#personal,.manual').get_by_role('button',name=label,exact=True)
    a.locator('#addTask').tap()
    a.locator('#personal input:not([type=date])').fill('架空の確認')
    a.locator('#personal select').select_option('返信待ち')
    date = a.locator('#personal input[type=date]')
    date.fill('2032-02-29')
    memo = '<img>架空\n' + 'X'*65
    a.locator('#personal textarea').fill(memo)
    btn(a,'保存').tap()
    active = a.locator('#tasks > ul > .manual')
    active.locator('summary').wait_for()
    assert active.locator('.next').inner_text()=='期限 2032-02-29'
    def synced(page):
        page.locator('#managePins:enabled').wait_for(timeout=6000)
    active.locator('.pin').tap()
    synced(a)
    assert pins['keys']==[first,second,key]
    assert not active.locator('.info').is_visible()
    a.locator('#managePins').tap()
    a.locator('.pin-row').last.get_by_role('button',name='上へ').tap()
    a.locator('#saveOrder').tap()
    synced(a)
    assert pins['keys']==[first,key,second]
    assert a.locator('#tasks > ul h3').nth(1).inner_text()=='架空の確認'
    active.locator('summary').tap()
    assert active.locator('.info p').inner_text()==memo and active.locator('img').count()==0
    assert a.evaluate('document.documentElement.scrollWidth <= innerWidth')
    btn(a,'編集').tap()
    assert date.input_value()=='2032-02-29'
    date.fill('2032-03-01')
    a.locator('#personal input:not([type=date])').fill('架空の編集')
    btn(a,'保存').tap()
    a.get_by_text('架空の編集',exact=True).wait_for()
    assert a.evaluate('document.documentElement.scrollWidth <= innerWidth')
    active.locator('summary').tap()
    assert active.locator('.pin').get_attribute('aria-pressed')=='true'
    btn(a,'完了').tap()
    a.get_by_text('完了済み・停止済み（1）',exact=True).wait_for()
    b.reload()
    b.locator('#managePins').click()
    assert b.locator('.pin-row').count()==2
    b.locator('.pin-row').last.get_by_role('button',name='上へ').click()
    b.locator('#saveOrder').click()
    synced(b)
    assert pins['keys']==[second,key,first]
    assert not b.locator('#tasks > ul .manual').count()
    b.get_by_text('完了済み・停止済み（1）',exact=True).click()
    assert not b.locator('.completed .manual .pin').count()
    b.locator('.completed .manual summary').click()
    assert b.locator('.completed .manual p').inner_text()==memo
    assert '期限 2032-03-01' in b.locator('.completed .manual .info').inner_text()
    btn(b,'戻す').click()
    b.locator('#tasks > ul > .manual summary').wait_for()
    assert not b.locator('.completed').count()
    a.reload()
    a.get_by_text('返信待ち',exact=True).wait_for(timeout=5000)
    for page in (a,b):
        assert page.locator('#tasks > ul h3').nth(1).inner_text()=='架空の編集'
        assert page.locator('.manual .pin').get_attribute('aria-pressed')=='true'
    active.locator('summary').tap()
    btn(a,'編集').tap()
    assert date.input_value()=='2032-03-01'
    btn(a,'期限をクリア').tap()
    assert date.input_value()==''
    btn(a,'保存').tap()
    a.locator('#personal').wait_for(state='hidden')
    a.reload()
    active.locator('summary').wait_for()
    assert not active.locator('.next').count() and rows[0]['due']==''
    a.locator('.manual .pin').tap()
    synced(a)
    assert pins['keys']==[second,first]
    b.reload()
    b.locator('.manual .pin[aria-pressed=false]').wait_for()
    rows[0]['localOnly']=False
    b.reload()
    b.locator('.manual summary').click()
    btn(b,'編集').click()
    assert b.locator('#personal input:not([type=date])').evaluate('el=>el.readOnly')
    b.locator('#personal input[type=date]').fill('2033-05-06')
    btn(b,'保存').click()
    b.locator('#personal').wait_for(state='hidden')
    a.reload()
    active.locator('.next').wait_for()
    assert active.locator('.next').inner_text()=='期限 2033-05-06'
    override.update(personalTitleEdit=True,personalCheck=True)
    rows[0].update(state='返信待ち',checkOn='2033-04-01')
    pins['keys'].insert(0,key)
    a.reload()
    active.locator('summary').tap()
    btn(a,'編集').tap()
    rename=a.locator('#personal input:not([type=date])')
    assert rename.is_editable()
    old_title=rows[0]['title']
    rename.fill('　 ')
    btn(a,'保存').tap()
    assert a.locator('#personal').is_visible() and rows[0]['title']==old_title
    rename.fill('架空の変更後タイトル')
    btn(a,'保存').tap()
    a.locator('#personal').wait_for(state='hidden')
    for page in (a,b):
        page.reload()
        page.locator('.manual h3').filter(has_text='架空の変更後タイトル').wait_for(timeout=5000)
        assert page.locator('.manual .pin').get_attribute('aria-pressed')=='true'
        assert page.locator('#tasks > ul h3').first.inner_text()=='架空の変更後タイトル'
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert rows[0]['due']=='2033-05-06' and rows[0]['checkOn']=='2033-04-01'
    print('Manual rename, empty title rejection, reload and pins passed')
    override.update(personalCheck=True,personalFetchedAt='2032-02-28T14:59:00Z')
    rows[0].update(state='返信待ち',checkOn='',due='2032-03-03')
    a.add_init_script("Date.now=()=>Date.parse('2032-02-28T14:59:59Z')")
    a.reload()
    active.wait_for()
    assert a.locator('#today button').count()==0
    a.evaluate("Date.now=()=>Date.parse('2032-02-28T15:00:00Z'); expireBars()")
    a.locator('#today button').tap()
    assert active.locator('details').evaluate('el=>el.open')
    btn(a,'編集').tap()
    dates=a.locator('#personal input[type=date]')
    dates.first.fill('2032-03-11')
    dates.last.fill('2032-03-01')
    btn(a,'保存').tap()
    a.locator('#personal').wait_for(state='hidden')
    assert not a.locator('#today button').count()
    b.reload()
    b.locator('.manual summary').click()
    assert '次に確認する日 2032-03-01' in b.locator('.manual').inner_text()
    a.evaluate("Date.now=()=>Date.parse('2032-02-29T15:00:00Z'); expireBars()")
    a.locator('#today button').tap()
    btn(a,'編集').tap()
    btn(a,'確認日をクリア').tap()
    btn(a,'保存').tap()
    a.locator('#personal').wait_for(state='hidden')
    assert not rows[0]['checkOn'] and not a.locator('#today button').count()
    rows[0].update(due='2032-02-28',checkOn='2032-03-01')
    a.reload()
    a.locator('#today button').tap()
    assert '今日期限' in a.locator('#today').inner_text()
    assert a.evaluate('document.documentElement.scrollWidth<=innerWidth')
    btn(a,'完了').tap()
    a.locator('.completed .manual').wait_for(state='attached')
    assert not a.locator('#today button').count()
    rows[0].update(state='返信待ち',due='2032-02-27')
    a.reload()
    a.locator('#today button').wait_for()
    assert '期限切れ' in a.locator('#today').inner_text()
    def refresh():
        a.locator('#refresh').tap()
        a.locator('#refresh').wait_for()
    # A failed pin read keeps the last order but blocks editing until a clean refresh.
    pinned = a.locator('#tasks > ul > li:has(.pin[aria-pressed=true]) h3')
    order = pinned.all_text_contents()
    assert order
    override.update(pins=None)
    refresh()
    assert pinned.all_text_contents()==order and a.locator('#managePins').is_disabled()
    assert '前回取得分' in a.locator('#pinMessage').text_content()
    override.pop('pins')
    refresh()
    assert a.locator('#managePins').is_enabled() and not a.locator('#pinMessage').text_content()
    override.update(personal=None)
    refresh()
    assert '前回取得分' in a.locator('#taskStatus').inner_text() and '23:59' in a.locator('#taskStatus').inner_text()
    assert a.locator('.manual').count()==1 and a.locator('#managePins').is_disabled()
    active.locator('summary').tap()
    assert btn(a,'編集').is_disabled()
    a.reload()
    a.locator('#refresh').wait_for()
    assert '前回取得分' not in a.locator('#taskStatus').inner_text() and not a.locator('.manual').count()
    assert a.locator('#tasks h3').count()>0
    override.pop('personal')
    override.update(personalSkipped=1)
    refresh()
    assert '1 件' in a.locator('#taskStatus').inner_text() and a.locator('.manual').count()==1
    # A partial read after a reload must not become the fallback for a later failure.
    override.clear()
    override.update(personal=None)
    refresh()
    assert not a.locator('.manual').count() and '前回取得分' not in a.locator('#taskStatus').inner_text()
    override.clear()
    override.update(tasks=None)
    refresh()
    assert '前回取得分' in a.locator('#regularStatus').inner_text() and a.locator('#tasks h3').count()>1
    override.clear()
    refresh()
    assert a.locator('#managePins').is_enabled() and not a.locator('#taskStatus').inner_text()
    a.evaluate("data=>{session='f'.repeat(64);showDashboard({...data,personal:null})}",fixture)
    assert not a.locator('.manual').count() and '前回取得分' not in a.locator('#taskStatus').inner_text()
    a.evaluate("resetView()")
    assert not a.locator('#today button').count()
    print('partial recovery, JST dates and check days passed')
    for page in (a,b):
        page.evaluate("""data => {
            const progress = {visible:true,kind:'作業',stage:'完了',at:data.fetchedAt,completedAt:data.fetchedAt,
              confirmed:[{stage:'完了',at:data.fetchedAt}],history:[]};
            data.personal = [{state:'完了',title:'架空の手動完了',memo:'架空'}];
            data.tasks = [{title:'架空の中止',cancelled:true},{title:'架空の失敗',state:'failed'},
              {title:'架空の停止',state:'paused'},{title:'架空の完了記録',progress}];
            data.completed = [{title:'架空の終了記録',progress}];
            showDashboard(data);
        }""",fixture)
        page.get_by_text('完了済み・停止済み（5）',exact=True).click()
        assert page.locator('.completed h3').all_text_contents()==['架空の手動完了','架空の中止','架空の停止','架空の完了記録','架空の終了記録']
        assert page.locator('#tasks > ul h3').all_text_contents()==['架空の失敗']
        assert '架空の編集' not in page.evaluate('JSON.stringify(localStorage)')
        page.context.close()
    print('personal tasks passed')

def check_grouped(browser,html,baseline=False):
    sizes=[(320,840,True),(390,844,True),(1280,900,False)]
    if browser.browser_type.name=='webkit':
        sizes.extend((w,h,mobile) for w,h in [(744,1133),(1133,744),(820,1180),(1180,820)]
                     for mobile in (True,False))
    for width,height,mobile in sizes:
        page=browser.new_page(viewport={'width':width,'height':height},is_mobile=mobile,has_touch=width!=1280)
        page.set_default_timeout(5000)
        page.route(origin+'/',lambda r:r.fulfill(content_type='text/html',body=html))
        page.route(origin+'/config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
        page.goto(origin+'/')
        page.evaluate('''data=>{
            Date.now=()=>Date.parse('2032-02-28T14:59:59Z');
            const key=n=>n.toString(16).repeat(64);
            const manual=(id,title,due='',state='要対応',returnOn='')=>
                ({id:String(id),key:key(id),title,state,due,returnOn,memo:'テスト'});
            data.personal=[manual(1,'返信','2032-02-20','返信待ち'),manual(2,'無期限'),
                manual(3,'同順A','2032-03-03'),manual(4,'同順B','2032-03-03'),
                manual(5,'後回し','','要対応','2032-02-29'),manual(6,'固定','','要対応','2032-03-01'),
                manual(7,'終了','','完了'),manual(8,'超過','2032-02-26')];
            data.tasks=[{title:'定期',recurring:true,state:'ok',label:'正常',order:1},
                {title:'受信',waiting:true,label:'受信待ち',state:'unverified',review:true,order:2},
                {title:'失敗',state:'failed',label:'失敗'},
                {title:'要確認',waiting:true,review:true,state:'unverified',label:'一部未確認'},
                {title:'停止',state:'paused',key:key(9),label:'一部未確認'},
                {title:'固定実行',key:key(10)},{title:'集計A',monthly:[],billingCheckedAt:'',key:key(11)},
                {title:'集計B',monthly:[],key:key(12)}];
            data.pins={keys:[9,10,7,12,6].map(key),version:2};
            showDashboard(data);
        }''',fixture)
        def names(selector):
            return page.locator(selector+' h3').all_text_contents()
        assert page.locator('#tasks > :first-child').get_attribute('id')=='spending'
        assert names('#spending')==['課金','通販']
        assert not page.locator('#tasks > h2:visible').count()
        assert page.get_by_role('region',name='今月の支出').is_visible()
        for group,label in zip(('pinned','own','later','runs'),('ピン留め','自分のタスク','あとで確認','Dotの実行')):
            assert page.locator(f'[data-group={group}] summary').first.evaluate(
                "el=>document.getElementById(el.getAttribute('aria-describedby')).textContent")==label
        gaps=page.locator('#tasks > ul').evaluate('''ul=>{
            const boxes=[...ul.children].map(li=>li.querySelector('details').getBoundingClientRect());
            return boxes.slice(1).map((b,i)=>Math.round(b.top===boxes[i].top ?
                b.left-boxes[i].right : b.top-boxes[i].bottom));
        }''')
        assert len(gaps)==11 and set(gaps)=={8 if width<500 else 10},gaps
        assert names('[data-group=pinned]')==['固定実行','固定']
        assert names('[data-group=own]')==['超過','同順A','同順B','無期限','返信']
        assert names('[data-group=later]')==['後回し']
        later=page.locator('[data-group=later].manual')
        date=later.get_by_text('優先表示に戻す日 2032-02-29',exact=True)
        assert '2032-02-29' not in later.locator('summary').text_content()
        assert date.count()==1 and date.is_hidden()
        for opened in (True,False):
            later.locator('summary').click()
            settle_folds(page)
            assert date.is_visible()==opened
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert names('[data-group=runs]')==['失敗','要確認','定期','受信']
        assert '一部未確認' in page.locator('[data-group=runs]').nth(1).inner_text()
        assert names('.completed')==['終了','停止'] and not page.locator('.completed').evaluate('d=>d.open')
        assert len(set(names('#tasks')))==len(names('#tasks'))==16
        assert page.locator('.completed .pin').count()==0
        assert page.locator('[data-group=runs] .state').last.get_attribute('data-tone')!='warn'
        assert page.locator('[data-group=runs] .state').nth(1).get_attribute('data-tone')=='warn'
        assert '一部未確認' in page.locator('.completed .info').last.text_content()
        page.locator('[data-group=runs] summary').first.click()
        settle_folds(page)
        assert page.locator('[data-group=runs] .info').first.is_visible()
        page.evaluate("Date.now=()=>Date.parse('2032-02-28T15:00:00Z');expireBars()")
        assert page.locator('[data-group=later]').is_hidden() and '後回し' in names('[data-group=own]')
        assert names('[data-group=pinned]')==['固定実行','固定']
        assert page.locator('[data-group=runs] details[open]').count()==1
        choose_filter(page,'waiting')
        assert names('#tasks')==['返信','受信','要確認']
        choose_filter(page,'all')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert page.evaluate('innerWidth')==width
        assert not page.locator('[id^=group-]:visible,.task-heading:visible').count()
        if not baseline:
            check_spending_position(page)
        page.context.close()
        print('PASS groups',browser.browser_type.name,width,height,mobile,gaps[0])


def check_spending_position(page):
    page.evaluate('''data=>{
        const monthly=[{month:'2032-02',total:300},{month:'2032-01',total:100}];
        const runs=Array.from({length:60},(_,i)=>({title:'テスト'+i,label:'正常',state:'ok'}));
        data.tasks=[{title:'集計A',monthly,billingCheckedAt:''},{title:'集計B',monthly},...runs];
        showDashboard(data);
        scrollTo(0,0);
    }''',fixture)
    cards=page.locator('#spending details')
    assert page.evaluate('scrollY')==0 and not page.locator('#spending details[open]').count()
    def toggle(index):
        cards.nth(index).locator('summary').evaluate('s=>s.click()')
        settle_folds(page)
    def aligned(index):
        assert cards.locator('h3').all_text_contents()==['課金','通販']
        y=cards.nth(index).bounding_box()['y']
        assert abs(y)<2,y
    def scroll():
        return page.evaluate('scrollY')
    # Sample the painted outer box, including the first frame after layout settles.
    for index in (0,1):
        for opening in (True,False):
            trace=cards.nth(index).evaluate('''async d=>{
                const grid=d.closest('ul');
                function box(){
                    const r=d.getBoundingClientRect();
                    return [r.width,r.height,r.left,r.top,scrollY];
                }
                const frames=[box()];
                d.querySelector('summary').click();
                while(grid.classList.contains('moving')){
                    await new Promise(requestAnimationFrame);
                    frames.push(box());
                }
                await new Promise(requestAnimationFrame);
                frames.push(box());
                return frames;
            }''')
            start,end=trace[0],trace[-1]
            assert (end[0]>start[0])==opening and (end[1]>start[1])==opening
            progress=[(r[0]-start[0])/(end[0]-start[0]) for r in trace]
            assert any(.05<t<.95 for t in progress),trace
            errors=[max(abs(r[i]-start[i]-(end[i]-start[i])*t) for r,t in zip(trace,progress))
                    for i in range(1,5)]
            print('diagonal',page.viewport_size['width'],index,opening,len(trace),[round(e,2) for e in errors])
            assert max(errors)<2,trace
            assert not page.locator('.spending-front').count()
    for index in (1,0):
        page.evaluate('scrollTo(0,0)')
        if page.evaluate('navigator.maxTouchPoints'):
            cards.nth(index).locator('summary').tap()
        else:
            cards.nth(index).locator('summary').click()
        settle_folds(page)
        aligned(index)
        before=scroll()
        cards.nth(index).get_by_role('button',name='前月',exact=True).click()
        assert scroll()==before
        page.evaluate('scrollTo(0,25)')
        toggle(index)
        assert abs(scroll())<2
    page.evaluate('''()=>{
        scrollTo(0,57);
        const [a,b]=document.querySelectorAll('#spending summary');
        b.click(); b.click(); a.click();
    }''')
    settle_folds(page)
    aligned(0)
    toggle(1)
    aligned(1)
    before=scroll()
    toggle(1)
    assert abs(scroll()-before)<2
    # There must be intermediate positions during the return, not a final jump.
    trace=cards.first.evaluate('''async d=>{
        const samples=[scrollY];
        d.querySelector('summary').click();
        while(d.closest('ul').classList.contains('moving')) {
            await new Promise(requestAnimationFrame);
            samples.push(scrollY);
        }
        return samples;
    }''')
    assert abs(scroll()-57)<2 and any(58<y<trace[0]-1 for y in trace),trace
    # Reverse a close, switch cards, then close both. Only the first position counts.
    page.evaluate('scrollTo(0,73)')
    toggle(1)
    page.evaluate('''async ()=>{
        const [a,b]=document.querySelectorAll('#spending summary');
        b.click();
        await new Promise(requestAnimationFrame);
        a.click();
    }''')
    settle_folds(page)
    aligned(0)
    toggle(0)
    assert abs(scroll()-73)<2
    # Interrupt the scroll with a real change of intent before the fold settles.
    page.evaluate('''async ()=>{
        scrollTo(0,0);
        document.querySelectorAll('#spending summary')[1].click();
        await new Promise(requestAnimationFrame);
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('wheel'));
        scrollTo(0,40);
    }''')
    settle_folds(page)
    assert abs(scroll()-40)<2
    toggle(1)
    assert abs(scroll())<2
    toggle(0)
    page.evaluate('''async ()=>{
        document.querySelector('#spending summary').click();
        await new Promise(requestAnimationFrame);
        window.dispatchEvent(new Event('wheel'));
        scrollTo(0,64);
    }''')
    settle_folds(page)
    assert abs(scroll()-64)<2
    assert page.evaluate("document.documentElement.style.overflowAnchor!=='none'")
    page.emulate_media(reduced_motion='reduce')
    page.evaluate('scrollTo(0,35)')
    toggle(1)
    aligned(1)
    assert not page.locator('#spending .moving').count()
    toggle(1)
    assert abs(scroll()-35)<2
    page.emulate_media(reduced_motion='no-preference')
    page.evaluate('''async data=>{
        scrollTo(0,0);
        document.querySelectorAll('#spending summary')[1].click();
        await new Promise(requestAnimationFrame);
        showDashboard(data);
        scrollTo(0,0);
    }''',fixture)
    page.wait_for_timeout(350)
    assert scroll()==0
    if page.viewport_size['width'] in (390,744,1280):
        # Other disclosures must not inherit a return point, even mid-session.
        page.evaluate('''data=>{
            data.tasks=[{title:'独立集計',monthly:[]},...Array.from({length:60},
                (_,i)=>({title:'通常'+i,state:'ok',label:'正常'}))];
            showDashboard(data);
            scrollTo(0,55);
        }''',fixture)
        toggle(0)
        page.evaluate('scrollTo(0,85)')
        for _ in range(2):
            page.locator('#tasks > ul summary').first.evaluate('s=>s.click()')
            settle_folds(page)
            assert abs(scroll()-85)<2
        toggle(0)
        assert abs(scroll()-55)<2
        toggle(0)
        page.reload()
        page.evaluate("data=>{data.tasks[0].monthly=[];showDashboard(data)}",fixture)
        assert not page.locator('#spending details[open]').count()
        assert page.evaluate("document.querySelector('#spending ul').returnY===undefined")


def check_events(browser,html):
    for width,height in [(320,800),(390,844),(744,1133),(1133,744),(1280,900)]:
        page=browser.new_page(viewport={'width':width,'height':height},is_mobile=width!=1280,
                              has_touch=width!=1280,timezone_id='America/Los_Angeles')
        page.set_default_timeout(4000)
        page.route(origin+'/',lambda r:r.fulfill(content_type='text/html',body=html))
        page.route(origin+'/config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
        page.goto(origin+'/')
        assert page.locator('#events').count()==0
        page.evaluate('''data=>{
            window.now=Date.parse('2032-12-24T00:01:00+09:00');
            Date.now=()=>window.now;
            const base={start:'2032-12-20T00:00:00+09:00',updated:'2032-12-23T09:00:00+09:00'};
            data.tasks[0].monthly=[];
            data.events={items:[
                {...base,name:'長い架空のイベント名と折返し確認用の文字列'.repeat(3),end:'2032-12-25T12:00:00+09:00'},
                {...base,name:'架空の祭典',end:'2032-12-23T18:59:00.000Z',url:'https://calendar.google.com/calendar/event?eid=fictional'},
                {...base,name:'架空の予告（Webイベント）',webUrl:'https://dummy-festival-2033.arknights.jp/',start:'2033-01-03T00:00:00+09:00',end:'2033-01-17T00:00:00+09:00'},
                {...base,name:'未来',newsUrl:'https://arknights.jp/news/000000',start:'2033-01-01T00:00:00+09:00',end:'2033-01-02T00:00:00+09:00'},
                {...base,name:'終了',end:'2032-12-23T23:59:00+09:00'}
            ]};
            showDashboard(data);
        }''',fixture)
        group=page.locator('#spending + #events')
        cards=group.locator('details:visible')
        assert cards.count()==4
        assert cards.locator('b').all_text_contents()[2:]==['未来','架空の予告（Webイベント）']
        web=cards.last
        assert web.get_attribute('data-tone')=='upcoming'
        assert web.locator('summary a').count()==0 and web.locator('.info a').is_hidden()
        assert 'https://' not in web.locator('summary').inner_text()
        web.locator('summary').click()
        settle_folds(page)
        link=web.get_by_role('link',name='Webイベントを開く')
        assert link.get_attribute('href')=='https://dummy-festival-2033.arknights.jp/'
        assert link.get_attribute('rel')=='noopener noreferrer' and link.get_attribute('target')=='_blank'
        assert page.evaluate("!performance.getEntriesByType('resource').some(r=>r.name.includes('arknights.jp'))")
        web.locator('summary').click()
        settle_folds(page)
        future=cards.nth(2)
        assert future.locator('time').inner_text()=='01/01 00:00開始'
        assert future.locator('summary span').inner_text().startswith('開始まで')
        assert future.locator('progress').evaluate('p=>p.position===0 && getComputedStyle(p).backgroundColor==="rgb(88, 98, 113)"')
        widths=cards.locator('progress').evaluate_all('ps=>ps.map(p=>p.getBoundingClientRect().width)')
        assert abs(widths[3]/14-widths[2])<1 and abs(widths[1]/5.5-widths[2])<1,widths
        first=cards.first
        assert first.locator('b').inner_text()=='架空の祭典'
        assert page.get_by_role('region',name='アークナイツ · 開催期間').is_visible()
        assert not page.locator('#events h2,#spending h2').count()
        assert page.evaluate('''()=>{
            const y=s=>document.querySelector(s).getBoundingClientRect().top;
            return y('#spending')===y('#spending ul') && y('#events')===y('#events details:not([hidden])');
        }''')
        blue='rgb(105, 170, 255)'
        for hours,color in [(49,blue),(48,'rgb(255, 211, 106)'),(24,'rgb(255, 133, 139)')]:
            page.evaluate("h=>{window.now=Date.parse('2032-12-24T03:59:00+09:00')-h*3600000;expireBars()}",hours)
            colors=cards.filter(has_text='架空の祭典').evaluate('''d=>['time','progress','summary span'].map(s=>{
                const style=getComputedStyle(d.querySelector(s));
                return s==='progress' ? style.accentColor : style.color;
            })''')
            assert colors==[blue,blue,color],colors
        page.evaluate("window.now=Date.parse('2032-12-24T00:01:00+09:00');expireBars()")
        assert first.locator('time').inner_text()=='12/24 03:59終了'
        assert first.get_attribute('data-tone')=='red' and cards.nth(1).get_attribute('data-tone')=='yellow'
        assert first.locator('b').bounding_box()['y']-first.locator('time').bounding_box()['y']<2
        assert group.evaluate('s=>[s,...s.querySelectorAll("summary,b,time")].every(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1)')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        button=first.locator('summary')
        (button.tap if width!=1280 else button.click)()
        settle_folds(page)
        assert '2032/12/24 03:59 JST' in first.locator('.info').inner_text()
        assert first.locator('a').get_attribute('referrerpolicy')=='no-referrer'
        progress=first.locator('progress')
        before=progress.evaluate('p=>p.value')
        page.evaluate("window.now+=3600000;document.dispatchEvent(new Event('visibilitychange'))")
        assert progress.evaluate('p=>p.value')==before+3600000 and first.evaluate('d=>d.open')
        page.evaluate("window.now=Date.parse('2032-12-24T03:58:59.900+09:00');expireBars();window.now+=100")
        page.wait_for_function("document.querySelectorAll('#events details:not([hidden])').length===3")
        assert cards.count()==3 and '長い' in cards.first.inner_text()
        page.evaluate("window.now=Date.parse('2032-12-25T12:00:00+09:00');window.dispatchEvent(new Event('pageshow'))")
        assert cards.count()==2 and cards.first.get_attribute('data-tone')=='upcoming'
        cards.first.locator('summary').click()
        settle_folds(page)
        news=cards.first.get_by_role('link',name='公式告知を見る')
        assert news.get_attribute('referrerpolicy')=='no-referrer'
        assert news.get_attribute('href')=='https://arknights.jp/news/000000'
        info=cards.first.locator('.info').inner_text()
        assert '2033/01/01 00:00 JST' in info and '2033/01/02 00:00 JST' in info
        page.evaluate("window.now=Date.parse('2033-01-01T00:00:00+09:00')-100;expireBars();window.now+=100")
        page.wait_for_function("document.querySelector('#events details:not([hidden])').dataset.tone==='red'")
        assert cards.first.evaluate('d=>d.open') and cards.first.locator('time').inner_text()=='01/02 00:00終了'
        assert cards.first.locator('summary span').inner_text().startswith('残り')
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        assert cards.first.get_attribute('data-tone')=='red' and '未来' in cards.first.inner_text()
        page.evaluate("window.now=Date.parse('2033-01-03T01:00:00+09:00');document.dispatchEvent(new Event('visibilitychange'))")
        assert cards.count()==1 and cards.first.locator('progress').evaluate('p=>p.position>0')
        page.evaluate("window.now=Date.parse('2033-01-17T00:00:00+09:00');expireBars()")
        assert group.is_hidden()
        for url in ['http://fake.arknights.jp/', 'https://fake.arknights.jp.example.test/', 'https://fake.arknights.jp@evil.example/']:
            page.evaluate('''([data,webUrl])=>{
                data.events={items:[{name:'架空（Webイベント）',webUrl,start:'2033-01-01T00:00:00Z',
                    end:'2033-01-31T00:00:00Z',updated:'2033-01-01T00:00:00Z'}]};
                showDashboard(data);
            }''',[fixture,url])
            assert page.locator('#events details').count()==1 and not page.locator('#events a').count()
        page.evaluate('data=>showDashboard({...data,events:null})',fixture)
        assert '取得できません' in page.locator('#events').inner_text() and page.locator('#tasks h3').count()>0
        page.evaluate('data=>showDashboard({...data,events:{items:[]}})',fixture)
        assert page.locator('#events').count()==0
        sample='''data=>{
            const end=Date.parse('2032-04-15T10:00:00+09:00'), day=86400000;
            window.now=end-2*day;
            Date.now=()=>window.now;
            const iso=t=>new Date(t).toISOString();
            data.events={items:[14,7].map(n=>({name:'架空'+n,start:iso(end-n*day),
                end:iso(end),updated:iso(window.now)}))};
            window.sampleData=data;
            showDashboard(data);
        }'''
        page.evaluate(sample,fixture)
        assert not page.locator('#events button,.event-scale').count()
        assert page.evaluate('''()=>{
            const group=document.querySelector('#events');
            const last=group.querySelector('details:last-child');
            return group.getBoundingClientRect().bottom===last.getBoundingClientRect().bottom;
        }''')
        def bars():
            return page.locator('#events progress:visible').evaluate_all('''ps=>ps.map(p=>{
                const w=p.getBoundingClientRect().width;
                return [w,w*(1-p.position),p.position];
            })''')
        a,b=bars()
        assert a[0]>0 and abs(a[0]/2-b[0])<1 and abs(a[1]-b[1])<1,(a,b)
        print('common remaining px',width,round(a[1],2),round(b[1],2))
        page.locator('#events summary').first.click()
        settle_folds(page)
        assert page.locator('#events details[open]').count()==1
        page.evaluate("localStorage.setItem('dot-dashboard.event-scale.v1','full')")
        page.reload()
        assert page.locator('#events').count()==0
        page.evaluate(sample,fixture)
        assert not page.locator('#events button,.event-scale').count()
        assert page.evaluate("localStorage.getItem('dot-dashboard.event-scale.v1')")=='full'
        assert bars()==[a,b]
        page.evaluate('''()=>{
            sampleData.events.items.push({name:'架空追加',start:'2032-03-17T10:00:00+09:00',
                end:'2032-04-14T10:00:00+09:00',updated:new Date(now).toISOString()});
            showDashboard(sampleData);
        }''')
        assert abs(bars()[1][0]-a[0]/2)<1
        page.evaluate('window.now+=86400000;expireBars()')
        assert bars()[0][0]==a[0] and bars()[1][0]==b[0]
        page.evaluate('sampleData.events.items.shift();showDashboard(sampleData)')
        assert len(bars())==1 and bars()[0][0]==a[0]
        page.evaluate('window.now+=86400000;expireBars()')
        assert page.locator('#events').is_hidden()
        page.evaluate('resetView()')
        assert page.locator('#dashboard').is_hidden()
        page.close()
        print('PASS events',browser.browser_type.name,width)


with sync_playwright() as playwright:
    binary = r'C:\Program Files\Google\Chrome\Application\chrome.exe' if os.name == 'nt' else '/usr/bin/chromium'
    browser = playwright.chromium.launch(executable_path=binary)
    html = (pages / 'index.html').read_text(encoding='utf8')
    if os.getenv('DOT_TEST_WEBKIT') == '1':
        webkit = playwright.webkit.launch()
        check_events(webkit,html)
        check_grouped(webkit,html)
        check_personal(webkit,origin+'/',html,True)
        check_tablet_reload(webkit,origin+'/',html)
        check_read_sync(webkit,origin+'/',html)
        tablet = webkit.new_page(viewport={'width':820,'height':1180},is_mobile=True,has_touch=True)
        tablet.route(origin+'/',lambda r:r.fulfill(content_type='text/html',body=html))
        tablet.route(origin+'/config.js',lambda r:r.fulfill(content_type='application/javascript',body=''))
        tablet.goto(origin+'/')
        check_highlights(tablet)
        check_related(tablet)
        webkit.close()
        print('PASS WebKit tablet highlights and spending')
    check_events(browser,html)
    check_grouped(browser,html)
    check_personal(browser,origin+'/',html,True)
    check_viewport_panel(browser,origin+'/',html)
    check_viewport(browser,origin+'/',html)
    check_tablet_reload(browser,origin+'/',html)
    check_task_tools(browser,origin+'/',html)
    check_lost_save(browser,origin+'/',html)
    check_personal(browser,origin+'/',html)
    check_read_sync(browser,origin+'/',html)
    check_pin_sync(browser,origin+'/',html)
    desktop = browser.new_page()
    desktop.route(origin + '/', lambda route: route.fulfill(content_type='text/html', path=pages / 'index.html'))
    desktop.route(origin + '/config.js', lambda route: route.fulfill(content_type='application/javascript', body=''))
    desktop.goto(origin + '/')
    for width in (320,390,1280):
        desktop.set_viewport_size({'width':width,'height':900})
        check_link_hits(desktop)
        check_pins(desktop)
    check_highlights(desktop)
    check_memos(desktop)
    check_related(desktop)
    check_card_grid(desktop)
    check_disclosure_motion(desktop)
    desktop.close()
    for width in (320, 390, 430, 1280):
        mobile = width < 780
        def activate(locator):
            if mobile:
                locator.tap()
            else:
                locator.click()

        for account in ('unconfigured', 'signed-out', 'different', 'owner'):
            test_endpoint = '' if account == 'unconfigured' else endpoint
            context = browser.new_context(viewport={'width': width, 'height': 840}, is_mobile=mobile, has_touch=mobile)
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
            assert page.locator('.related,.monthly').count() == 0
            assert '架空の要対応' not in page.content()
            assert page.locator('#events').count()==0
            if account == 'unconfigured':
                assert '接続設定が完了していません' in page.locator('#message').inner_text()
                assert not calls
            else:
                page.wait_for_function("document.querySelector('#message').textContent.includes('本人確認してください')")
                if account != 'signed-out':
                    activate(page.locator('#login'))
                    if account == 'different':
                        page.wait_for_function("document.querySelector('#message').textContent.includes('できませんでした')")
                        assert page.locator('#dashboard').is_hidden()
                    else:
                        page.locator('#dashboard').wait_for(state='visible')
                        assert page.locator('.state:visible').all_text_contents() == ['実行 · 一部未確認']
                        assert page.locator('details[open]').count() == 0
                        assert page.locator('summary .meter:visible').count() == 3
                        assert page.locator('summary .milestones .current').inner_text() == '配達'
                        assert page.locator('.rail .fill').evaluate('el => el.style.width') == '75%'
                        assert page.locator('.stop.recorded').all_text_contents() == ['発送']
                        unknown = page.locator('#tasks > ul summary').last
                        assert unknown.locator('.rail').is_visible()
                        assert unknown.locator('.fill,.current,.recorded').count() == 0
                        assert unknown.locator('.stage strong').inner_text() == '未確認'
                        assert unknown.locator('.stage time').count() == 0
                        assert unknown.locator('.check strong').inner_text() == '更新なし'
                        assert page.locator('summary time').count()==0
                        activate(unknown)
                        assert page.locator('.info:visible .log time').last.inner_text()=='12/11 07:00'
                        assert '不明' in page.locator('.info:visible .run li').last.inner_text()
                        activate(unknown)
                        assert page.locator('summary .meter progress').count() == 1
                        assert page.locator('summary').nth(2).locator('.stage,.meter').count() == 0
                        assert page.locator('summary').nth(3).locator('.stage,.meter').count() == 0
                        assert page.locator('#tasks img').count() == 0
                        assert page.locator('#message').is_hidden()
                        assert not page.locator('#message').text_content()
                        choose_filter(page,'progress')
                        shipment = page.locator('summary').first
                        assert shipment.locator('.stage strong').inner_text() == '国内配送'
                        assert shipment.locator('time').count()==0
                        assert shipment.locator('.check strong').inner_text() == '取得失敗'
                        assert page.locator('.info').first.locator('.log time').all_text_contents()[-2:]==['12/10 10:00','12/11 08:45']
                        assert page.locator('.check strong').nth(1).inner_text() == '段階を確認'
                        assert page.locator('progress').count() == 1
                        assert page.locator('progress').get_attribute('value') == '3'
                        assert page.locator('progress').get_attribute('max') == '5'
                        assert page.locator('.info').first.is_hidden()
                        activate(page.locator('summary').first)
                        assert page.locator('.info').first.is_visible()
                        assert page.locator('.log').first.locator('li span').all_text_contents() == ['発送済み','国内配送','取得失敗']
                        assert page.locator('.run').first.locator('li').count() == 3
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        choose_filter(page,'waiting')
                        assert '待機中（メール受信時）' in page.locator('#tasks').inner_text()
                        choose_filter(page,'review')
                        assert page.locator('h3').all_text_contents() == ['架空の要対応']
                        choose_filter(page,'upcoming')
                        assert not page.locator('summary time').count()
                        activate(page.locator('summary').first)
                        stamp=page.locator('.run li').last.locator('time')
                        assert '次回確認' in stamp.get_attribute('aria-label')
                        assert stamp.inner_text() == '12/15 18:00'
                        activate(page.locator('#refresh'))
                        page.locator('#dashboard').wait_for(state='visible')
                        assert page.locator('h3').all_text_contents() == ['架空の予定']
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        assert page.evaluate('innerWidth') == width
                        assert page.reload().ok
                        page.locator('#dashboard').wait_for(state='visible')
                        assert calls == ['prepare', 'read', 'resume', 'resume']
                        if width == 390:
                            check_gestures(page)
                        second = context.new_page()
                        assert second.goto(origin + '/').ok
                        second.locator('#dashboard').wait_for(state='visible')
                        assert calls[-1] == 'resume'
                        before = calls.copy()
                        page.bring_to_front()
                        check_link_hits(page)
                        check_related(page)
                        assert calls == before
                        # Exercise the same delivery card across checks without changing its milestone.
                        for outcome in ('更新なし', '取得失敗', '要確認', '未確認'):
                            row = fixture['tasks'][0]
                            page.evaluate("""([row, outcome]) => {
                                row.progress.stage = outcome;
                                row.waiting = false;
                                row.nextAt = '2026-12-11T19:00:00+09:00';
                                document.querySelector('#tasks ul').replaceChildren(card(row));
                            }""", [row, outcome])
                            assert page.locator('.info').first.locator('.run time').last.text_content() == '12/11 19:00'
                            assert shipment.locator('.stage strong').inner_text() == '国内配送'
                            assert shipment.locator('time').count()==0
                            assert shipment.locator('.check strong').inner_text() == outcome
                            assert page.locator('.info').first.locator('.log time').all_text_contents()[-2:]==['12/10 10:00','12/11 08:45']
                            assert shipment.locator('.fill').evaluate('el => el.style.width') == '75%'
                            assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        for kind, stage, expected in [('配送', '国際輸送', '40%'), ('配送', '配達完了', '100%'),
                                                      ('作業', '確認待ち', '66.6667%')]:
                            result = page.evaluate("""([kind,stage]) => {
                              const bar = milestoneBar(kind === '配送', [{stage}]);
                              return bar.querySelector('.fill').style.width;
                            }""", [kind, stage])
                            assert result == expected, result
                        for kind, labels in [('配送', ['窓口','発送','遠距離輸送','拠点到着','検査','最終配達','受領完了']),
                                             ('作業', ['原稿','校正','承認','入稿'])]:
                            for count in (0, 3):
                                page.evaluate("""([row,kind,labels,count]) => {
                                    const p = row.progress;
                                    p.steps = labels;
                                    p.kind = kind;
                                    p.stage = '取得失敗';
                                    p.confirmed = labels.slice(0,count).map(stage => ({stage, at:p.at}));
                                    document.querySelector('#tasks ul').replaceChildren(card(row));
                                }""", [fixture['tasks'][0], kind, labels, count])
                                assert shipment.locator('.stop span').all_text_contents() == labels
                                assert shipment.locator('.check strong').inner_text() == '取得失敗'
                                if count:
                                    assert shipment.locator('.current').inner_text() == labels[2]
                                    assert shipment.locator('.recorded').count() == 2
                                    assert shipment.locator('.stop').nth(3).get_attribute('class') == 'stop'
                                else:
                                    assert shipment.locator('.fill,.current,.recorded').count() == 0
                                assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                                assert shipment.locator('.stop span').evaluate_all(
                                    'nodes => nodes.every(n=>n.scrollWidth <= n.clientWidth + 1)')
                                assert shipment.locator('.milestones').evaluate("""bar => {
                                    const center = el => el.getBoundingClientRect().top + el.offsetHeight / 2;
                                    return [...bar.querySelectorAll('.stop i')].every(dot =>
                                      Math.abs(center(dot) - center(bar.querySelector('.rail'))) < 1);
                                }""")
                        # Ranks apply within each view. Ties keep that view's existing sort.
                        page.evaluate("""data => {
                            const [a,b,c,d,e] = data.tasks;
                            b.order = 1;
                            c.order = 'invalid';
                            d.order = 0;
                            e.order = 1;
                            e.progress.at = '2026-12-11T07:30:00+09:00';
                            e.nextAt = '2026-12-12T08:00:00+09:00';
                            d.nextAt = '2026-12-16T18:00:00+09:00';
                            showDashboard(data);
                        }""", fixture)
                        for key, indices in [('all',[0,3,1,4,2]), ('review',[0]), ('progress',[4,1,0]),
                                             ('upcoming',[3,4,1]), ('waiting',[0]), ('all',[0,3,1,4,2])]:
                            choose_filter(page,key)
                            assert page.locator('h3').all_text_contents() == [fixture['tasks'][i]['title'] for i in indices]
                            assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        assert page.locator('.state').first.inner_text() == '実行 · 一部未確認'
                        assert page.locator('summary').first.locator('.milestones .current').inner_text() == '配達'
                        page.evaluate('data => showDashboard(data)', fixture)
                        assert page.locator('h3').all_text_contents() == [t['title'] for t in fixture['tasks']]
                        # Exercise the actual deadline with a local clock, including a suspended page.
                        calls_before = calls.copy()
                        page.evaluate("""data => {
                            const at = '2026-01-01T12:00:00+09:00';
                            const end = Date.parse(at) + 72 * 3600000;
                            window.realNow = Date.now;
                            window.testNow = end - 1;
                            Date.now = () => window.testNow;
                            const progress = {visible:true,kind:'配送',at,stage:'配達完了',completedAt:at,
                                confirmed:[{stage:'配達完了',at}], history:[{stage:'配達完了',at}]};
                            data.tasks[1].progress = progress;
                            data.tasks[1].nextAt = '';
                            data.completed = [{title:'架空の終了便',progress}];
                            showDashboard(data);
                        }""", fixture)
                        archive = page.locator('.completed')
                        assert archive.locator('h3').first.is_hidden()
                        activate(archive.locator(':scope > summary'))
                        finished = archive.locator('li details').first
                        assert finished.locator('.state').inner_text() == '完了'
                        assert finished.locator('.fill').evaluate('el => el.style.width') == '100%'
                        assert finished.locator('.next').count() == 0
                        assert '次回確認' not in finished.text_content()
                        assert archive.locator('.meter').count()==2
                        activate(archive.locator('li details summary').last)
                        assert archive.locator('.log').last.is_visible()
                        assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
                        page.evaluate('window.testNow += 1')
                        archive.locator('.meter').first.wait_for(state='detached', timeout=3000)
                        for row in [finished, archive.locator('li details').last]:
                            assert row.locator('summary .meter,.stage,.check,.next').count() == 0
                            assert row.locator('.state').inner_text() == '完了'
                            assert row.locator('.log li span').all_text_contents() == ['配達完了']
                        assert archive.locator('.log').last.is_visible()
                        page.evaluate("window.testNow += 1000; document.dispatchEvent(new Event('visibilitychange'))")
                        choose_filter(page,'progress')
                        assert archive.count() == 0
                        choose_filter(page,'all')
                        assert archive.locator('h3').last.text_content() == '架空の終了便'
                        assert archive.locator('.meter').count() == 0
                        assert page.locator('#tasks > ul > li').count() == len(fixture['tasks']) - 1
                        assert calls == calls_before
                        page.evaluate('Date.now = window.realNow')
                        page.evaluate("""data => {
                            data.memos = [{heading:'ログアウト確認'}];
                            showDashboard(data);
                        }""", fixture)
                        assert page.locator('#memos').is_visible()
                        page.evaluate('''data=>showDashboard({...data,events:{items:[{
                            name:'架空の催し',start:'2000-01-01T00:00:00Z',end:'2099-01-01T00:00:00Z',
                            updated:'2020-01-01T00:00:00Z'}]}})''',fixture)
                        assert page.locator('#events').is_visible()
                        activate(second.get_by_role('button', name='ログアウト'))
                        second.get_by_text('Google アカウントで本人確認してください。').wait_for()
                        assert 'logout' in calls
                        page.locator('#dashboard').wait_for(state='hidden')
                        assert page.locator('#tasks h3').count() == 0
                        assert page.locator('#events,#memos,.memo,.memo-line').count() == 0
                        assert page.locator('.related,.monthly').count() == 0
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
