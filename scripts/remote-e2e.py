"""Windows desktop + bundled phone UI. Run after npm run build and npm run ios:build.
Needs Python with Playwright, Chromium, opencv-python and cryptography.
The default desktop run uses real IPC. The --headless variant substitutes IPC
and runs both production renderers in Chromium against the real Electron host.
Both use an independent encrypted device bridge in place of iPhone hardware.
"""
from pathlib import Path
from zipfile import ZipFile
import base64
import hashlib
import http.client
import json
import os
import shutil
import socket
import subprocess
import tempfile
import sys
import threading
import time
import cv2
import numpy as np
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
phone_files = root / 'ios/STUB/www'
screens = root / 'dist' / 'remote-e2e'
screens.mkdir(exist_ok=True, parents=True)
encode = lambda data: base64.b64encode(data).decode('ascii')
decode = base64.b64decode


class Device:
    paired = False
    cache = None
    invite = ''
    drop = None
    proposal = None

    def prepare(self, qr):
        tag, host, port, identity, peer = qr.split('|')
        assert tag == 'stub1' and host == '127.0.0.1' and port == '49372'
        pending = Device()
        pending.address = host + ':' + port
        pending.identity = identity
        key = X25519PrivateKey.generate()
        pending.public = encode(key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))
        shared = key.exchange(X25519PublicKey.from_public_bytes(decode(peer)))
        secret = HKDF(algorithm=hashes.SHA256(), length=32, salt=identity.encode(), info=b'STUB Remote v1').derive(shared)
        code = int.from_bytes(hashlib.sha256(secret).digest()[:3], 'big') % 1000000
        pending.cipher = AESGCM(secret)
        self.proposal = pending
        return dict(code=f'{code:06}', address=pending.address)

    def send(self, request):
        client = http.client.HTTPConnection(self.address, timeout=4)
        try:
            client.request('GET', '/v1/challenge')
            challenge = json.loads(client.getresponse().read())['challenge']
            context = self.identity + '/' + challenge
            nonce = os.urandom(12)
            box = nonce + self.cipher.encrypt(nonce, json.dumps(request, ensure_ascii=False).encode(), ('STUB1/request/' + context).encode())
            payload = dict(id=self.identity, challenge=challenge, box=encode(box))
            if request['kind'] == 'hello':
                payload['publicKey'] = self.public
            client.request('POST', '/v1/request', json.dumps(payload), {'Content-Type': 'application/json'})
            response = client.getresponse()
            if response.status != 200:
                if request['kind'] != 'hello':
                    self.cache = None
                return dict(failure='unauthorized')
            sealed = decode(json.loads(response.read())['box'])
            result = json.loads(self.cipher.decrypt(sealed[:12], sealed[12:], ('STUB1/response/' + context + '/' + encode(nonce)).encode()))
            if 'board' in result:
                self.cache = dict(board=result['board'], time=int(1000 * time.time()))
            return result
        except (OSError, http.client.HTTPException):
            return dict(failure='offline')
        finally:
            client.close()

    def bridge(self, event):
        action = event['action']
        if action == 'bootstrap':
            return dict(paired=True, address=self.address, cache=self.cache) if self.paired else dict(paired=False)
        if action == 'scan':
            return dict(text=self.invite)
        if action == 'prepare':
            return self.prepare(event['text'])
        if action == 'confirm':
            pending = self.proposal
            result = pending.send(dict(kind='hello'))
            if 'failure' in result:
                return result
            if not result.get('ok'):
                return dict(paired=False)
            self.paired = True
            self.identity, self.address, self.cipher = pending.identity, pending.address, pending.cipher
            self.proposal = self.cache = None
            return dict(paired=True, address=self.address)
        if action == 'request':
            assert self.paired
            result = self.send(event['request'])
            if event['request']['kind'] == self.drop:
                # The desktop has accepted the write but its acknowledgement
                # never reaches the phone. The next sync must reconcile it.
                assert result.get('ok')
                self.drop = None
                return dict(failure='offline')
            return result
        self.proposal = None
        if action == 'forget':
            self.paired = False
            self.cache = None
        else:
            assert action == 'cancel'
        return {}


def seed(profile):
    agent = profile / 'test.cjs'
    agent.write_text("""
if (process.argv[2] === '--auth-status') { console.log(JSON.stringify({loggedIn:true}));process.exit(0) }
let data=''
process.stdin.setEncoding('utf8').on('data', text=>data+=text).on('end',()=>{
  const prompt = JSON.parse(data.slice(data.indexOf('\\n')+1))
  if (prompt.user==='Подожди') {
    console.log('Подготовка ответа…')
    setTimeout(()=>console.log('Timeout'),30000)
  }
  else console.log('Готово. Проверил на компьютере.\\n\\n**Дальше**\\n\\n- Проверить поиск по `T-002`\\n- Добавить фильтр по статусу\\n\\n| Проект | Тикетов |\\n|---|---|\\n| STUB | 6 |\\n\\n```js\\nconst tasks = board.tickets.filter(t => t.status === "doing")\\n```')
})
""", encoding='utf-8')
    exe = profile / 'agent.cmd'
    exe.write_text(f'@echo off\n"{shutil.which("node")}" "{agent}" %*\n', encoding='utf-8')
    now = int(time.time() * 1000)
    cards = []
    for i, (title, body, status) in enumerate([
        ('Сверить экран оплаты', 'Проверить итоговую сумму и выбор карты на iPhone.', 'doing'),
        ('Добавить поиск по проектам', 'Искать по названию и номеру тикета.', 'todo'),
        ('Собрать обратную связь', 'Поговорить с участниками бета-теста.', 'todo'),
        ('Обновить иконку', '', 'done')
    ], 1):
        cards.append(dict(id=f't{i}', projectId='project', key=f'T-{i:03}', title=title, body=body,
                          status=status, order=i, createdAt=now, updatedAt=now, source='manual', sentTo=[]))
    data = dict(settings=dict(uiLanguage='ru'), projects=[dict(id='project', name='Мобильный STUB'),
                dict(id='second', name='Название проекта без пробелов ' + 'х' * 100)], activeProjectId='project',
                seq=4, tickets=cards)
    (profile / 'stub-data.json').write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    return dict(id='test-remote', name='Тестовый агент', provider='custom', host='', remoteFolder='', profile='', executable=str(exe))


def snap(page, name):
    page.wait_for_timeout(300)
    page.screenshot(path=screens / (name + '.png'))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    wide = page.evaluate("""[...document.querySelectorAll('main, .scroll, .history, dialog, .sheet, nav, .segments, .pair-inner, .heading, .card, .top, .phone-queue ol, .queue-actions')]
        .filter(el=>el.clientWidth && el.scrollWidth-el.clientWidth>1).map(el=>el.className)""")
    assert not wide, (name, wide)


def pair(desktop, phone, device):
    desktop.locator('.tb-btn[aria-expanded]').click()
    desktop.locator('[data-tab=phone]').click()
    panel = desktop.locator('.phone-control')
    panel.locator('select').select_option('127.0.0.1')
    panel.get_by_role('switch').click()
    panel.locator('.pair-qr').wait_for()
    desktop.wait_for_timeout(450)
    img = panel.locator('.pair-qr').screenshot()
    pixels = cv2.imdecode(np.frombuffer(img, np.uint8), 0)
    decoded = cv2.QRCodeDetector().detectAndDecode(pixels)[0] or cv2.QRCodeDetectorAruco().detectAndDecode(pixels)[0]
    state = desktop.evaluate("window.api.remote.action({kind:'status'})")
    assert decoded and decoded == state['invitation']['qr']
    device.invite = decoded
    panel.screenshot(path=screens / 'desktop-qr.png')
    phone.get_by_text('Сканировать QR-код').click()
    digits = phone.locator('.code-ticket strong').inner_text()
    expect(panel.locator('.pair-ticket strong')).to_have_text(digits)
    snap(phone, 'code')
    panel.locator('.btn.is-primary').click()
    expect(panel.locator('.phone-device')).to_be_visible()
    expect(phone.locator('.card')).to_have_count(4, timeout=12000)
    snap(phone, 'tickets')
    print('PASS QR, matching code, desktop approval and initial sync', flush=True)


def exercise(desktop, phone, device):
    panel = desktop.locator('.phone-control')
    phone.set_viewport_size(dict(width=320, height=568))
    phone.emulate_media(color_scheme='dark')
    snap(phone, 'narrow')
    phone.get_by_label('Выбрать проект').click()
    snap(phone, 'projects')
    phone.locator('dialog .row').nth(1).click()
    phone.get_by_text('Здесь пока нет тикетов').wait_for()
    snap(phone, 'empty')
    phone.get_by_label('Выбрать проект').click()
    phone.locator('dialog .row').first.click()
    expect(phone.locator('.card')).to_have_count(4)
    phone.set_viewport_size(dict(width=390, height=844))
    phone.get_by_label('Поиск', exact=True).click()
    phone.get_by_role('searchbox').fill('иконку')
    expect(phone.locator('.card')).to_have_count(1)
    phone.get_by_label('Закрыть поиск').click()
    phone.get_by_label('Новый тикет', exact=True).click()
    phone.get_by_label('Заголовок').fill('Проверить синхронизацию')
    phone.get_by_label('Описание').fill('Добавлено с телефона')
    phone.locator('dialog').get_by_text('В работе').click()
    snap(phone, 'edit')
    device.drop = 'ticket'
    phone.locator('dialog .primary').click()
    expect(phone.locator('dialog')).to_have_count(0)
    expect(phone.locator('.card')).to_have_count(5)
    assert device.drop is None
    expect(desktop.get_by_text('Проверить синхронизацию', exact=True).first).to_be_visible()
    phone.get_by_label('Завершить T-005').click()
    expect(phone.locator('[data-lane=done]')).to_contain_text('Проверить синхронизацию')
    phone.get_by_text('Сверить экран оплаты', exact=True).click()
    phone.get_by_label('Заголовок').fill('Версия с телефона')
    desktop.evaluate("""async()=>{const d=await window.api.store.load()
        const t = d.tickets.find(t=>t.id==='t1')
        t.title='Обновлено на ПК'; t.updatedAt=Date.now(); await window.api.store.save(d)}""")
    phone.get_by_text('Сохранить копию').wait_for(timeout=9000)
    snap(phone, 'conflict')
    phone.get_by_text('Сохранить копию').click()
    expect(phone.locator('.card')).to_have_count(6)
    expect(phone.locator('.scroll')).to_contain_text('Обновлено на ПК')
    expect(phone.locator('.scroll')).to_contain_text('Версия с телефона')
    print('PASS navigation, project isolation, search, create, complete and conflict copy', flush=True)
    phone.locator('nav').get_by_text('Чаты').click()
    expect(phone.locator('.agent-note')).to_be_visible()
    panel.locator('select').select_option('test-remote')
    expect(phone.locator('.agent-note')).to_have_count(0, timeout=9000)
    phone.locator('nav').get_by_text('Тикеты').click()
    phone.get_by_text('Добавить поиск по проектам', exact=True).click()
    phone.get_by_text('Чат по тикету').click()
    phone.get_by_label('Сообщение', exact=True).fill('Проверь этот тикет')
    device.drop = 'send'
    phone.get_by_label('Отправить').click()
    phone.get_by_text('Готово. Проверил на компьютере.').wait_for(timeout=20000)
    assert device.drop is None
    expect(phone.locator('.turn')).to_have_count(1)
    expect(phone.get_by_label('Сообщение', exact=True)).to_have_value('')
    expect(phone.locator('.answer li')).to_have_count(2)
    expect(phone.locator('.answer table')).to_contain_text('STUB')
    expect(phone.locator('.code-sample pre')).to_contain_text('const tasks')
    print('PASS lost acknowledgements reconciled once for ticket and agent, Markdown output', flush=True)
    snap(phone, 'chat')
    phone.set_viewport_size(dict(width=320, height=568))
    snap(phone, 'chat-narrow')
    phone.set_viewport_size(dict(width=390, height=844))
    phone.get_by_label('Сообщение', exact=True).fill('Подожди')
    phone.get_by_label('Отправить').click()
    phone.get_by_text('Подготовка ответа…').wait_for(timeout=15000)
    phone.get_by_label('Сообщение', exact=True).fill('Задача из очереди')
    phone.get_by_role('button', name='В очередь', exact=True).click()
    phone.get_by_text('В очереди · 1', exact=True).click(timeout=15000)
    tasks = phone.locator('.phone-queue')
    expect(tasks.locator('.queue-message')).to_have_text('Задача из очереди')
    phone.set_viewport_size(dict(width=320, height=568))
    snap(phone, 'queue-narrow')
    tasks.get_by_label('Отправить сейчас', exact=True).click()
    expect(tasks).to_contain_text('Остановить текущую задачу')
    tasks.get_by_text('Отмена', exact=True).click()
    tasks.get_by_label('Редактировать задачу').click()
    editor = tasks.get_by_label('Текст задачи')
    expect(editor).to_have_value('Задача из очереди')
    editor.fill('   ')
    expect(tasks.get_by_text('Сохранить', exact=True)).to_be_disabled()
    editor.fill('Новый текст из очереди')
    phone.set_viewport_size(dict(width=390, height=844))
    snap(phone, 'queue-editor')
    phone.get_by_label('Сообщение', exact=True).fill('Лишняя задача')
    phone.get_by_role('button', name='В очередь', exact=True).click()
    expect(tasks.locator('li')).to_have_count(2)
    tasks.get_by_label('Удалить из очереди').click()
    tasks.get_by_text('Отмена', exact=True).last.click()
    expect(tasks.locator('li')).to_have_count(2)
    tasks.get_by_label('Удалить из очереди').click()
    tasks.get_by_text('Удалить', exact=True).click()
    expect(tasks.locator('li')).to_have_count(1)
    expect(editor).to_have_value('Новый текст из очереди')
    phone.get_by_text('Остановить агента').click(timeout=15000)
    phone.get_by_text('Остановлено').wait_for(timeout=15000)
    expect(phone.locator('.turn')).to_have_count(2)
    expect(editor).to_have_value('Новый текст из очереди')
    phone.get_by_label('Сообщение', exact=True).fill('Срочная задача')
    phone.get_by_role('button', name='В очередь', exact=True).click()
    expect(tasks.locator('.queue-message')).to_have_text('Срочная задача')
    tasks.get_by_label('Отправить сейчас', exact=True).click()
    expect(phone.locator('.turn').last).to_contain_text('Срочная задача')
    expect(phone.locator('.turn').last).to_contain_text('Проверил', timeout=15000)
    expect(editor).to_have_value('Новый текст из очереди')
    tasks.get_by_text('Сохранить', exact=True).click()
    expect(phone.locator('.turn')).to_have_count(4, timeout=15000)
    expect(phone.locator('.turn').last).to_contain_text('Новый текст из очереди')
    expect(phone.locator('.turn').last).to_contain_text('Проверил', timeout=15000)
    expect(phone.locator('.phone-queue')).to_have_count(0)
    print('PASS phone queue, confirmation, protected edit across stop, remove, priority send and FIFO',flush=True)
    phone.get_by_label('К чатам').click()
    expect(phone.locator('.thread')).to_have_count(1)
    phone.locator('.thread').click()
    expect(phone.locator('.answer').first).to_contain_text('Проверил')
    phone.get_by_label('К чатам').click()
    phone.locator('nav').get_by_text('Тикеты').click()
    print('PASS read-only default, permission, linked chat, real fixture CLI reply and stop', flush=True)
    panel.get_by_role('switch').click()
    phone.reload()
    expect(phone.locator('.warning')).to_contain_text('Офлайн', timeout=12000)
    expect(phone.locator('.card')).to_have_count(6)
    expect(phone.get_by_label('Новый тикет', exact=True)).to_be_disabled()
    panel.get_by_role('switch').click()
    expect(phone.locator('.dot.online')).to_be_visible(timeout=14000)
    assert panel.locator('select').input_value() == ''
    panel.locator('.phone-device button').click()
    panel.locator('.is-danger').click()
    expect(panel.locator('.phone-device')).to_have_count(0)
    panel.get_by_role('switch').click()
    expect(panel.locator('.pair-qr')).to_be_visible()
    expect(phone.locator('h2')).to_have_text('Нет доступа', timeout=15000)
    expect(phone.locator('.card')).to_have_count(0)
    assert device.cache is None
    panel.get_by_role('switch').click()
    expect(panel.locator('.pair-qr')).to_have_count(0)
    phone.get_by_text('Настройки подключения').click()
    phone.get_by_text('Новый QR-код', exact=True).click()
    phone.get_by_role('button', name='Назад').click()
    expect(phone.locator('h2')).to_have_text('Нет связи', timeout=12000)
    expect(phone.locator('.card')).to_have_count(0)
    assert device.cache is None
    print('PASS cancelling replacement offline cannot restore a revoked snapshot', flush=True)
    panel.get_by_role('switch').click()
    expect(panel.locator('.pair-qr')).to_be_visible()
    phone.get_by_text('Настройки подключения').click()
    phone.get_by_text('Отключить компьютер').click()
    phone.get_by_text('Удалить привязку').click()
    phone.get_by_text('Вставить код').click()
    phone.get_by_label('Код подключения').fill('invalid')
    phone.get_by_text('Продолжить').click()
    expect(phone.locator('[role=alert]')).to_contain_text('Данные не подошли')
    assert not device.paired and device.cache is None
    print('PASS offline cache, reconnect, cleared permissions, revoke and forget', flush=True)
    # Keep the pairing data out of the system clipboard.
    desktop.evaluate("""Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.testQR=t}}})""")
    panel.get_by_text('Копировать код').click()
    phone.get_by_label('Код подключения').fill(desktop.evaluate('window.testQR'))
    phone.get_by_text('Продолжить').click()
    expect(panel.locator('.pair-ticket strong')).to_have_text(phone.locator('.code-ticket strong').inner_text())
    panel.locator('.btn.is-primary').click()
    expect(phone.locator('.card')).to_have_count(6, timeout=10000)
    panel.locator('select').select_option('test-remote')
    expect(panel.locator('select')).to_have_value('test-remote')
    print('PASS manual pairing', flush=True)


def exercise_ui(browser, desktop, errors):
    device = Device()
    phone = browser.new_page(viewport=dict(width=390,height=844), color_scheme='light', is_mobile=True, has_touch=True, locale='ru-RU')
    phone.set_default_timeout(10000)
    phone.on('pageerror', lambda e: errors.append(str(e)))
    phone.expose_function('phoneCall',device.bridge)
    phone.add_init_script("""
    let activeCalls = new Set()
    window.pauseDevice = async()=>{
        Object.defineProperty(document,'hidden',{value:true})
        document.dispatchEvent(new Event('visibilitychange'))
        while (activeCalls.size) await Promise.all([...activeCalls])
    }
    window.webkit={messageHandlers:{stub:{postMessage:async e=>{
        const request=window.phoneCall(e)
        activeCalls.add(request)
        try {
            const r=await request; if(r.failure)throw new Error(r.failure); return r
        } finally { activeCalls.delete(request) }
    }}}}""")
    phone.goto((phone_files / 'index.html').as_uri())
    phone.get_by_text('Сканировать QR-код').wait_for()
    snap(phone,'pair')
    try:
        pair(desktop,phone,device)
        exercise(desktop,phone,device)
        phone.evaluate('window.pauseDevice()')
        desktop.evaluate('window.stopFixture?.()')
    except Exception:
        for name,page in [('desktop',desktop),('phone',phone)]:
            if not page.is_closed():
                try:
                    page.screenshot(path=screens / ('failed-' + name + '.png'),timeout=3000)
                except Exception:
                    pass
        raise
    assert not errors, errors
    print('PASS desktop + mobile browser integration')
    return device


def test_env():
    return {k:v for k,v in os.environ.items() if k not in (
        'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'STUB_API_TOKEN', 'STUB_API_URL')}


def run_headless(p, profile, restored=None):
    if not restored:
        account = seed(profile)
        # Use a clean runtime in the disposable profile. Windows can deny
        # AppContainer access to the workspace even for a windowless process.
        shutil.copytree(root / 'node_modules/electron/dist', profile / 'runtime')
        (profile / 'resources').mkdir()
        shutil.copyfile(root / 'resources/stub-core.node', profile / 'resources/stub-core.node')
        shutil.copyfile(screens / 'fixture.cjs', profile / 'fixture.cjs')
    binary = profile / 'runtime/electron.exe'
    with (profile / 'fixture.log').open('wb') as log:
        proc = subprocess.Popen([str(binary), str(profile / 'fixture.cjs'), '--user-data-dir=' + str(profile),
            '--disable-gpu', '--in-process-gpu'], env=test_env(), cwd=root, stdout=subprocess.PIPE,
            stderr=log, creationflags=subprocess.CREATE_NO_WINDOW)

        def reply():
            while line := proc.stdout.readline():
                if line.strip().startswith(b'{'):
                    return json.loads(line)
            raise RuntimeError('Test host stopped responding')

        def call(method, arg=None):
            # Avoid a control socket and the system clipboard. Only the test
            # profile has access to this single, atomically published command.
            command = profile / 'test-request.tmp'
            command.write_text(json.dumps(dict(method=method, arg=arg)), encoding='utf-8')
            command.rename(profile / 'test-request.json')
            if method == 'exit':
                return
            result = reply()
            assert result.get('ok'), result
            return result.get('value')

        def route(r):
            asset = (root / 'out/renderer' / r.request.url.removeprefix('http://localhost/')).resolve()
            if not asset.is_relative_to(root / 'out/renderer') or not asset.is_file():
                r.fulfill(status=404)
            else:
                r.fulfill(path=asset)

        errors = []
        browser = None
        timer = threading.Timer(20, proc.kill)
        timer.start()
        try:
            assert reply().get('ready')
            timer.cancel()
            timer = threading.Timer(120, proc.kill)
            timer.start()
            if restored:
                state = call('action', dict(kind='status'))
                assert not state.get('address') and not state.get('agent') and state['paired']['id']==restored.identity
                call('action', dict(kind='on', address='127.0.0.1'))
                result = restored.send(dict(kind='sync', project='project'))
                assert len(result['board']['tickets']) == 6 and not result['board']['agent']
                call('action', dict(kind='off'))
                print('PASS restart with Remote Control off, protected key restored, agent permission reset',flush=True)
                return
            assert [t['id'] for t in call('load')['tickets']] == ['t1','t2','t3','t4']
            call('saveAccount', account)
            browser = p.chromium.launch(headless=True)
            desktop = browser.new_page(viewport=dict(width=1360,height=860), locale='ru-RU')
            desktop.expose_function('hostCall', call)
            desktop.add_init_script((screens/'api.js').read_text('utf8')+';\n'+(root/'scripts/remote-ui/bridge.js').read_text('utf8'))
            desktop.on('pageerror', lambda e: errors.append(str(e)))
            desktop.route('http://localhost/**', route)
            desktop.goto('http://localhost/index.html')
            desktop.set_default_timeout(10000)
            desktop.locator('.tb-btn[aria-expanded]').wait_for()
            return exercise_ui(browser, desktop, errors)
        except Exception:
            print('Renderer errors:', errors)
            print('Log:', (profile/'fixture.log').read_text('utf-8',errors='replace')[-1000:])
            raise
        finally:
            if browser:
                browser.close()
            timer.cancel()
            if proc.poll() is None:
                try:
                    call('exit')
                    proc.wait(timeout=3)
                except (OSError, subprocess.TimeoutExpired):
                    proc.kill()
            proc.wait(timeout=8)


def run(p, profile, restored=None):
    if not restored:
        account = seed(profile)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = test_env()
    packaged = os.environ.get('STUB_TEST_PACKAGE')
    binary = Path(packaged or os.environ.get('STUB_TEST_ELECTRON', root / 'node_modules/electron/dist/electron.exe')).resolve()
    with (profile / 'app.log').open('wb') as log:
        proc = subprocess.Popen([str(binary), *([] if packaged else ['.', '--enable-logging=stderr']), '--user-data-dir=' + str(profile),
            '--remote-debugging-port=' + str(port), '--disable-gpu'], cwd=root, env=env, stdout=log, stderr=log,
            creationflags=subprocess.CREATE_NO_WINDOW)
        desktop = browser = None
        errors = []
        try:
            for _ in range(120):
                if 'FATAL:' in (profile / 'app.log').read_text('utf-8',errors='replace'):
                    raise RuntimeError('Test Electron failed to start')
                if proc.poll() is not None:
                    raise RuntimeError('Test Electron exited early')
                try:
                    with socket.create_connection(('127.0.0.1', port), 0.25):
                        break
                except OSError:
                    time.sleep(.1)
            else:
                raise RuntimeError((profile / 'app.log').read_text('utf-8',errors='replace')[-1000:])
            app = p.chromium.connect_over_cdp(f'http://127.0.0.1:{port}',timeout=8000)
            context = app.contexts[0]
            desktop = context.pages[0] if context.pages else context.wait_for_event('page')
            desktop.on('console', lambda m: print('desktop:', m.text[:200], flush=True) if m.type == 'error' else None)
            desktop.set_default_timeout(10000)
            desktop.locator('.tb-btn[aria-expanded]').wait_for()
            desktop.on('pageerror', lambda e: errors.append(str(e)))
            seed_data = desktop.evaluate('window.api.store.load()')
            if restored:
                assert len(seed_data['tickets']) == 6 and any(t['id']=='t1' for t in seed_data['tickets'])
                state = desktop.evaluate("window.api.remote.action({kind:'status'})")
                assert not state.get('address') and not state.get('agent') and state['paired']['id']==restored.identity
                desktop.locator('.tb-btn[aria-expanded]').click()
                desktop.locator('[data-tab=phone]').click()
                panel = desktop.locator('.phone-control')
                panel.locator('select').select_option('127.0.0.1')
                panel.get_by_role('switch').click()
                expect(panel.locator('.phone-device')).to_be_visible()
                expect(panel.locator('select')).to_have_value('')
                result = restored.send(dict(kind='sync',project='project'))
                assert len(result['board']['tickets']) == 6 and not result['board']['agent']
                panel.get_by_role('switch').click()
                assert not errors, errors
                print('PASS restart with Remote Control off, protected key restored, agent permission reset',flush=True)
                return
            assert [t['id'] for t in seed_data['tickets']] == ['t1','t2','t3','t4'], 'Test profile not loaded'
            desktop.evaluate('a=>window.api.chat.saveAccount(a)', account)
            browser = p.chromium.launch(headless=True)
            return exercise_ui(browser, desktop, errors)
        except Exception:
            print('Renderer errors:',errors)
            print('Log:', (profile / 'app.log').read_text('utf-8',errors='replace')[-1000:])
            raise
        finally:
            if browser:
                browser.close()
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=8)


if __name__ == '__main__':
    runner = run_headless if '--headless' in sys.argv else run
    with tempfile.TemporaryDirectory(prefix='stub-remote-',ignore_cleanup_errors=True) as temp, sync_playwright() as p:
        if '--archive' in sys.argv:
            phone_files = Path(temp) / 'www'
            phone_files.mkdir()
            with ZipFile(root / 'dist/STUB-iPhone.zip') as archive:
                for name in ['index.html', 'app.js', 'app.css', 'LICENSES.txt']:
                    (phone_files / name).write_bytes(archive.read('STUB-iPhone/STUB/www/' + name))
            print('Testing packaged STUB-iPhone.zip interface', flush=True)
        paired = runner(p,Path(temp))
        runner(p,Path(temp),paired)
