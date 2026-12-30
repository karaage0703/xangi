"""Run after npm run build:web: uv run --with playwright python tests/browser/workspace-sort.py."""
import json
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

root = Path(os.environ.get('WEB_BUILD', Path(__file__).resolve().parents[2] / 'web/app'))
out = Path(os.environ.get('BROWSER_TEST_OUTPUT', '/tmp/workspace-sort'))
out.mkdir(parents=True, exist_ok=True)
workspace = '/srv/' + 'long-directory/' * 14 + '作業'
entries = [
    {'name': 'folder', 'path': 'folder', 'type': 'directory', 'mtimeMs': 0},
    {'name': 'a.txt', 'path': 'a.txt', 'type': 'file', 'mtimeMs': 300, 'tags': ['alpha']},
    {'name': 'b.txt', 'path': 'b.txt', 'type': 'file', 'mtimeMs': 100, 'tags': ['beta']},
    {'name': 'c.txt', 'path': 'c.txt', 'type': 'file', 'mtimeMs': 200, 'tags': ['alpha']},
]


def route(request):
    path = urlparse(request.request.url).path
    if path == '/api/workspaces':
        data = {'workspaces': [{'id': 'default', 'name': 'fixture', 'path': workspace, 'isDefault': True},
                               {'id': 'other', 'name': 'other', 'path': '/other/'}]}
    elif path == '/api/workspace/entries':
        data = {'path': '', 'parent': None, 'entries': entries}
    elif path == '/api/workspace/file':
        data = {'path': 'a.txt', 'size': 3, 'content': 'abc', 'mtimeMs': 100, 'version': '1'}
    elif path.startswith('/api/'):
        data = {}
    else:
        file = root / path.removeprefix('/app/') if path.startswith('/app/') else root / 'index.html'
        request.fulfill(body=file.read_bytes(), content_type=mimetypes.guess_type(str(file))[0] or 'application/octet-stream')
        return
    request.fulfill(content_type='application/json', body=json.dumps(data))


with sync_playwright() as pw:
    browser_type = getattr(pw, os.environ.get('BROWSER_ENGINE', 'chromium'))
    browser = browser_type.launch(headless=True)
    try:
        for width in [320, 390, 430, 599, 600, 820, 1280]:
            context = browser.new_context(viewport={'width': width, 'height': 1000}, has_touch=True)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route('**/*', route)
            page.goto('http://fixture/workspace')
            rows = page.locator('.workspace-file-name')
            expect(rows).to_have_text(['folder', 'a.txt', 'b.txt', 'c.txt'])
            menu = page.locator('.workspace-display-options')
            summary = menu.locator('summary')
            summary.tap()
            sort = page.get_by_label('ファイルの並び順')
            sort.select_option('mtime')
            expect(rows).to_have_text(['folder', 'b.txt', 'c.txt', 'a.txt'])
            # A touch target may receive no focus on Safari. Reproduce focusout
            # with relatedTarget=null before the direction button's click.
            sort.focus()
            sort.evaluate('(element) => element.blur()')
            expect(menu).to_have_attribute('open', '')
            page.get_by_role('button', name='降順に変更').tap()
            expect(rows).to_have_text(['folder', 'a.txt', 'c.txt', 'b.txt'])
            page.get_by_role('button', name='昇順に変更').tap()
            expect(rows).to_have_text(['folder', 'b.txt', 'c.txt', 'a.txt'])
            sort.select_option('name')
            page.get_by_role('button', name='降順に変更').tap()
            expect(rows).to_have_text(['folder', 'c.txt', 'b.txt', 'a.txt'])
            page.get_by_label('タグで絞り込み').select_option('alpha')
            expect(rows).to_have_text(['folder', 'c.txt', 'a.txt'])
            page.screenshot(path=str(out / f'sort-{width}.png'))
            # Outside taps close the menu even when nothing inside has focus.
            sort.evaluate('(element) => element.blur()')
            page.locator('.workspace-breadcrumbs').tap(position={'x': 2, 'y': 2})
            expect(menu).not_to_have_attribute('open', '')
            page.screenshot(path=str(out / f'sorted-list-{width}.png'))
            summary.tap()
            sort.focus()
            page.keyboard.press('Escape')
            expect(menu).not_to_have_attribute('open', '')
            expect(summary).to_be_focused()
            # Keyboard users can move among controls, then out of the menu.
            page.keyboard.press('Enter')
            page.keyboard.press('Tab')
            expect(sort).to_be_focused()
            page.keyboard.press('Tab')
            expect(page.get_by_role('button', name='昇順に変更')).to_be_focused()
            page.keyboard.press('Tab')
            expect(page.get_by_role('checkbox', name='Markdownの改行をそのまま表示')).to_be_focused()
            page.keyboard.press('Tab')
            expect(page.get_by_label('タグで絞り込み')).to_be_focused()
            page.keyboard.press('Tab')
            expect(menu).not_to_have_attribute('open', '')
            root_path = page.get_by_role('button', name='ワークスペースの絶対パスを表示')
            expect(root_path).to_have_text(workspace)
            selector = page.get_by_label('ワークスペース', exact=True).bounding_box()
            path_box = root_path.bounding_box()
            expect(page.locator('.workspace-location > span')).to_be_visible()
            assert path_box['x'] >= selector['x'] + selector['width']
            assert selector['y'] <= path_box['y'] < selector['y'] + selector['height']
            copy_box = page.get_by_role('button', name='ワークスペースの絶対パスをコピー').bounding_box()
            assert copy_box['x'] + copy_box['width'] <= width
            assert selector['y'] <= copy_box['y'] < selector['y'] + selector['height']
            assert root_path.evaluate('el => el.scrollWidth > el.clientWidth')
            root_path.tap()
            root_path = page.get_by_role('button', name='ワークスペースの絶対パスを閉じる')
            expect(root_path).to_have_text(workspace)
            assert root_path.evaluate('el => el.scrollWidth <= el.clientWidth')
            root_path.tap()
            rows.filter(has_text='a.txt').tap()
            page.evaluate("Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => window.copied = text}})")
            page.get_by_role("button", name="ワークスペースの絶対パスをコピー").tap()
            assert page.evaluate("window.copied") == workspace
            copy = page.get_by_role('button', name='ファイルの絶対パスをコピー')
            copy.tap()
            expect(copy).to_have_text('コピー済')
            assert page.evaluate('window.copied') == workspace + '/a.txt'
            page.screenshot(path=str(out / f'paths-{width}.png'))
            page.get_by_role('button', name='ファイルの絶対パスを表示').tap()
            expect(page.get_by_role('button', name='ファイルの絶対パスを閉じる')).to_have_text(workspace + '/a.txt')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.get_by_label('ワークスペース', exact=True).select_option('other')
            expect(copy).to_have_count(0)
            rows.filter(has_text='a.txt').tap()
            copy.tap()
            assert page.evaluate('window.copied') == '/other/a.txt'
            page.evaluate("() => { navigator.clipboard.writeText = async () => { throw Error() } }")
            copy.tap()
            expect(copy).to_have_text('失敗')
            expect(page.get_by_role('button', name='ファイルの絶対パスを閉じる')).to_have_text('/other/a.txt')
            assert not errors, errors
            print(f'PASS {browser_type.name} {width}px: sort, null focusout, tags, outside tap, Escape, Tab, absolute paths and copy', flush=True)
            context.close()
    finally:
        browser.close()
