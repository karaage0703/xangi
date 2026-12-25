"""Default agent channel binding in the built UI with isolated API fixtures."""
import mimetypes
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse, unquote
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2] / 'web/app'
out = Path(tempfile.mkdtemp(prefix='default-agent-channel-'))
print(out, flush=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path='/snap/bin/chromium', headless=True, args=['--no-sandbox'])
    try:
        for width in [1280, 390]:
            context = browser.new_context(viewport={'width': width, 'height': 900})
            agent = {'id': 'xangi:default', 'name': 'デフォルト（普段のxangi）', 'prompt': '', 'workspaceId': 'default', 'workChannel': None}
            saves, errors, ai_saves = [], [], []
            fail_ai = [False]
            channel_queries = []
            privacy = [False]
            named = {'backend': 'codex', 'id': 'A', 'name': 'B'}
            member = {'id': 'member', 'name': '通常担当', 'prompt': '', 'workspaceId': 'default'}
            runtime = {'backend': {'enabled': True, 'value': {'backend': 'codex'}, 'options': ['codex'], 'applyMode': 'next-turn'}, 'replySuggestions': {'enabled': True, 'value': 'inherit', 'effective': {'web': True, 'discord': True, 'slack': True}, 'applyMode': 'immediate'}, 'respondToBots': {'enabled': True, 'value': False, 'applyMode': 'immediate'}}
            def route(r):
                u = urlparse(r.request.url)
                path, method = unquote(u.path), r.request.method
                if path == '/api/account-settings':
                    if method == 'POST':
                        body = r.request.post_data_json
                        assert body == {'action': 'changeId', 'backend': 'codex', 'id': 'A', 'newId': 'C'}
                        named['id'] = body['newId']
                    r.fulfill(json={'accounts': [{'backend': 'codex', 'id': 'default', 'name': 'default'}, named]})
                    return
                if path == '/api/ai-accounts':
                    if method == 'POST':
                        privacy[0] = r.request.post_data_json['hideAccountEmails']
                    account = {'backend': 'codex', 'id': 'default', 'fingerprint': '0123456789ab'}
                    if not privacy[0]:
                        account['email'] = 'example@example.invalid'
                    r.fulfill(json={'hidden': privacy[0], 'accounts': [account]}); return
                if path == '/api/usage':
                    r.fulfill(json={'providers': [{'id': 'codex', 'label': 'Codex', 'groups': [], 'unavailable': True}]}); return
                if path == '/api/sessions/stream':
                    r.fulfill(content_type='text/event-stream', body=': ready\n\n'); return
                if path == '/api/agents/member' and method == 'PATCH':
                    member.update(r.request.post_data_json)
                    r.fulfill(json={'agent': member}); return
                if path == '/api/agents/xangi:default' and method == 'PATCH':
                    agent.update(r.request.post_data_json)
                    r.fulfill(json={'agent': agent}); return
                if path == '/api/agents/xangi:default/channel' and method == 'PUT':
                    body = r.request.post_data_json
                    saves.append(body)
                    agent['workChannel'] = {'platform': body['platform'], 'channelId': body['channelId']} if body['action'] == 'set' else None
                    data = {'workChannel': agent['workChannel']}
                elif path == '/api/agents': data = {'agents': [agent, member]}
                elif path.startswith('/api/agents/') and path.endswith('/connections'): data = {'connections': []}
                elif path == '/api/config': data = {'allowedBackends': ['codex']}
                elif path == '/api/runtime-settings':
                    data = runtime
                    if method == 'POST':
                        if fail_ai[0]:
                            r.fulfill(status=500, json={'error': 'test save failure'}); return
                        ai_saves.append(r.request.post_data_json)
                        runtime['backend']['value'] = {k: v for k, v in r.request.post_data_json.items() if k in ['backend', 'model', 'effort']}
                        data = {'message': '保存しました', 'settings': data}
                elif path == '/api/runtime-settings/channels':
                    channel_queries.append(parse_qs(u.query))
                    data = {'channels': [{'id': 'C1', 'name': 'default-work'}]}
                elif path in ['/api/startup-settings', '/api/connection-settings']: data = {'groups': [], 'backends': []}
                elif path == '/api/workspaces': data = {'workspaces': [{'id': 'default', 'name': 'default', 'path': '/srv', 'isDefault': True}, {'id': 'writing', 'name': 'writing', 'path': '/writing', 'isDefault': False}]}
                elif path == '/api/models': data = {'models': [{'id': 'test-model'}], 'supportedEfforts': ['low', 'high'], 'status': 'available'}
                elif path == '/api/sessions': data = {'sessions': []}
                elif path.startswith('/api/'): data = {}
                else:
                    file = root / ('index.html' if path in ['/', '/settings', '/monitor'] else path.removeprefix('/app/').lstrip('/'))
                    r.fulfill(status=200 if file.exists() else 404, body=file.read_bytes() if file.exists() else b'', content_type=mimetypes.guess_type(str(file))[0] or 'application/octet-stream'); return
                r.fulfill(json=data)
            context.route('**/*', route)
            page = context.new_page()
            page.set_default_timeout(10000)
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto('http://default-agent.test/settings#agents')
            accounts = page.locator('#ai-accounts')
            page.get_by_role('link', name='AIアカウント', exact=True).click()
            expect(accounts).to_contain_text('example@example.invalid')
            heading = accounts.locator('.settings-card-heading').first
            assert heading.bounding_box()['y'] - accounts.bounding_box()['y'] >= 16
            accounts.get_by_role('button', name='登録ID変更').click()
            accounts.get_by_label('新しい登録ID', exact=False).fill('C')
            accounts.get_by_role('button', name='保存', exact=True).click()
            expect(accounts).to_contain_text('登録ID C')
            monitor = context.new_page()
            monitor.goto('http://default-agent.test/monitor')
            expect(monitor.locator('.monitor-login')).to_have_text('example@example.invalid')
            accounts.screenshot(path=str(out / f'accounts-{width}.png'))
            toggle = accounts.get_by_role('checkbox')
            toggle.check()
            expect(monitor.locator('.monitor-login')).to_have_text('0123456789ab')
            expect(accounts).not_to_contain_text('@')
            page.reload()
            expect(toggle).to_be_checked()
            expect(accounts).to_contain_text('登録ID C')
            toggle.uncheck()
            expect(monitor.locator('.monitor-login')).to_have_text('example@example.invalid')
            monitor.close()
            card = page.locator('#channels')
            refresh_list = card.get_by_role('button', name='チャンネル一覧を再読み込み')
            expect(refresh_list).to_be_enabled()
            count = len(channel_queries)
            refresh_list.click()
            expect(refresh_list).to_be_enabled()
            assert len(channel_queries) > count
            card.screenshot(path=str(out / f'channels-{width}.png'))
            section = page.locator('#agents')
            section.get_by_role('button', name='デフォルト（普段のxangi）を編集').click()
            expect(section.get_by_label('名前', exact=True)).to_have_value('デフォルト（普段のxangi）')
            section.get_by_label('名前', exact=True).fill('borot')
            section.get_by_label('ワークスペース', exact=True).select_option('writing')
            section.get_by_label('モデル', exact=True).select_option('test-model')
            section.get_by_text('詳細設定', exact=True).click()
            section.get_by_label('effort', exact=True).select_option('high')
            section.get_by_role('button', name='保存', exact=True).click()
            section.get_by_role('button', name='borotを編集').click()
            expect(section.get_by_label('名前', exact=True)).to_have_value('borot')
            expect(section.get_by_label('ワークスペース', exact=True)).to_have_value('writing')
            assert ai_saves[-1]['name'] == 'backend'
            assert ai_saves[-1]['backend'] == 'codex'
            assert ai_saves[-1]['model'] == 'test-model'
            assert ai_saves[-1]['effort'] == 'high'
            expect(section.get_by_role('button', name='保存', exact=True)).to_have_count(1)
            expect(section.get_by_role('button', name='既定を保存')).to_have_count(0)
            expect(page.get_by_role('heading', name='AIの既定', exact=True)).to_have_count(0)
            expect(section.get_by_role('button', name='エージェントを削除')).to_have_count(0)
            refresh = section.get_by_role('button', name='チャンネル一覧を再読み込み')
            expect(refresh).to_be_enabled()
            count = len(channel_queries)
            refresh.click()
            expect(refresh).to_be_enabled()
            assert len(channel_queries) >= count + 2
            section.get_by_label('設定先チャンネル').select_option('discord:C1')
            section.get_by_role('button', name='チャンネルを設定', exact=True).click()
            expect(section.get_by_text('現在の設定先:', exact=False)).to_contain_text('Discord / #default-work')
            page.reload()
            section.get_by_role('button', name='borotを編集').click()
            expect(section.get_by_label('モデル', exact=True)).to_have_value('test-model')
            expect(section.get_by_text('現在の設定先:', exact=False)).to_contain_text('Discord / #default-work')
            section.scroll_into_view_if_needed()
            page.screenshot(path=str(out / f'default-{width}.png'), full_page=True)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            section.get_by_role('button', name='チャンネルの紐づきを解除').click()
            expect(section.get_by_text('現在の設定先:', exact=False)).to_contain_text('未設定')
            section.get_by_label('設定先チャンネル').select_option('slack:C1')
            section.get_by_role('button', name='チャンネルを設定', exact=True).click()
            expect(section.get_by_text('現在の設定先:', exact=False)).to_contain_text('Slack / #default-work')
            section.get_by_role('button', name='キャンセル').click()
            expect(section.get_by_role('button', name='borotを削除')).to_have_count(0)
            assert [s['action'] for s in saves] == ['set', 'reset', 'set']
            for platform in ('discord', 'slack'):
                assert {'platform': [platform], 'agentId': [agent['id']]} in channel_queries
            section.get_by_role('button', name='borotを編集').click()
            section.get_by_label('名前', exact=True).fill('borot retry')
            fail_ai[0] = True
            section.get_by_role('button', name='保存', exact=True).click()
            expect(section.get_by_role('alert')).to_contain_text('AI設定を保存できませんでした')
            expect(section.get_by_label('名前', exact=True)).to_have_value('borot retry')
            expect(section.get_by_label('モデル', exact=True)).to_have_value('test-model')
            fail_ai[0] = False
            section.get_by_role('button', name='保存', exact=True).click()
            section.get_by_role('button', name='通常担当を編集').click()
            expect(section.get_by_label('バックエンド', exact=True)).to_have_value('')
            expect(section.get_by_label('バックエンド').locator('option[value=""]')).to_have_text('デフォルト担当の設定を使う')
            section.get_by_label('バックエンド').select_option('codex')
            section.get_by_label('AIアカウント', exact=True).select_option(label='B (C)')
            section.get_by_label('モデル').select_option('test-model')
            section.get_by_text('詳細設定', exact=True).click()
            section.get_by_label('effort', exact=True).select_option('low')
            section.get_by_role('button', name='保存', exact=True).click()
            section.get_by_role('button', name='通常担当を編集').click()
            expect(section.get_by_label('モデル')).to_have_value('test-model')
            expect(section.get_by_label('effort')).to_have_value('low')
            assert member['backend'] == 'codex' and member['account'] == 'C'
            expect(section.get_by_label('AIアカウント', exact=True)).to_have_value('C')
            section.get_by_label('バックエンド').select_option('')
            section.get_by_role('button', name='保存', exact=True).click()
            assert member['backend'] is None and member['model'] is None and member['account'] is None
            assert not errors, errors
            print('PASS', width, flush=True)
            context.close()
    finally:
        browser.close()
