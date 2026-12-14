"""Production-bundle smoke test: built client (vite preview) + built server, UI only (no dev hooks), with the production CSP."""
import json, re, sys, time
from playwright.sync_api import sync_playwright, expect

SITE = 'http://localhost:4173'
SERVER = 'localhost:3012'
import os, pathlib
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
VERCEL = json.load(open(pathlib.Path(__file__).resolve().parent.parent / 'vercel.json'))
CSP = next(h['value'] for rule in VERCEL['headers'] for h in rule['headers'] if h['key'] == 'Content-Security-Policy')
CSP = CSP.replace("connect-src 'self' https: wss:", f"connect-src 'self' https: wss: http://{SERVER} ws://{SERVER}")

results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok))); print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)
def soft(name, fn):
    try: fn(); check(name, True)
    except Exception as e: check(name, False, str(e).splitlines()[0][:200])

with sync_playwright() as pw:
    browser = pw.chromium.launch(args=['--autoplay-policy=user-gesture-required','--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessChecks'])
    errors, violations, sockets = [], [], []
    def guest(w=390, h=844, mobile=True):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=mobile, is_mobile=mobile)
        # Serve every HTML document with the production CSP.
        def add_csp(route):
            response = route.fetch()
            headers = {**response.headers, 'content-security-policy': CSP}
            route.fulfill(response=response, headers=headers)
        ctx.route(re.compile(r'^http://localhost:4173/(?!assets/|audio/|.*\.(png|jpg|svg|txt|webmanifest)$).*'), add_csp)
        ctx.add_init_script("document.addEventListener('securitypolicyviolation', e => console.error('CSP violation: ' + e.violatedDirective + ' ' + e.blockedURI + ' ' + e.sourceFile + ':' + e.lineNumber + ':' + e.columnNumber))")
        p = ctx.new_page()
        p.on('console', lambda m: (violations if 'CSP violation' in m.text else errors).append(m.text) if m.type == 'error' else None)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.on('websocket', lambda ws: sockets.append(ws.url))
        return ctx, p

    # ── Landing: metadata, no socket, small first load
    ctx, p = guest()
    requests = []
    p.on('request', lambda r: requests.append(r.url))
    p.goto(SITE); p.wait_for_timeout(2000)
    check('landing renders (production bundle)', p.get_by_role('heading', level=1).inner_text().startswith('Ludo night'))
    check('SEO title and description', 'Ludo Social' in p.title() and len(p.locator('meta[name=description]').get_attribute('content')) > 60)
    og = p.locator('meta[property="og:image"]').get_attribute('content')
    check('Open Graph image is absolute', og == 'https://ludosocial.example/og-image.jpg', og)
    check('invite-friendly OG title', 'invited' in p.locator('meta[property="og:title"]').get_attribute('content'))
    check('landing opens no game-server socket', sockets == [], str(sockets))
    check('landing does not load socket/game code', not any(re.search(r'/assets/(socket|RoomPage|LocalGamePage|zod)-', u) for u in requests))
    for path, ctype in (('/robots.txt', 'text'), ('/site.webmanifest', 'json'), ('/og-image.jpg', 'image'), ('/icon-512.png', 'image')):
        r = p.request.get(SITE + path)
        check(f'{path} served', r.status == 200 and ctype in r.headers.get('content-type', '') or (path.endswith('webmanifest') and r.status == 200), str(r.status))
    p.screenshot(path=f'{OUT}/80-prod-landing.png')

    # ── Deep links work (SPA fallback) and unknown rooms are explained
    p.goto(f'{SITE}/room/ZZZZZZ')
    soft('deep link to an unknown room shows a friendly message', lambda: expect(p.get_by_text('Room not found')).to_be_visible(timeout=6000))
    check('room page opens the socket', len(sockets) >= 1)
    p.goto(f'{SITE}/nope'); soft('404 page', lambda: expect(p.get_by_text('Off the board')).to_be_visible(timeout=4000))

    # ── Two players, real flow through the UI
    def create(pg, name):
        pg.goto(f'{SITE}/new'); pg.get_by_label('Your name').fill(name)
        pg.get_by_role('button', name='Create room').click(); pg.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$')); pg.wait_for_selector('[data-testid=room-code]')
        return pg.url.rsplit('/', 1)[1]
    actx, ana = guest(); bctx, ben = guest(360, 740)
    code = create(ana, 'Ana')
    link = ana.get_by_test_id('invite-link').input_value()
    check('invite link uses the site origin', link == f'{SITE}/room/{code}', link)
    ben.goto(link); ben.get_by_label('Your name').fill('Ben')
    ben.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name='Yellow', exact=True).click()
    ben.get_by_role('button', name='Join room').click(); ben.wait_for_selector('[data-testid=room-code]')
    ben.get_by_role('button', name='I’m ready').click()
    expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000)
    ana.get_by_role('button', name='Start game').click()
    for pg in (ana, ben): pg.wait_for_selector('[data-testid=dice]', timeout=8000)
    check('page titles name the room', f'Room {code}' in ben.title())

    def board(pg):
        return pg.eval_on_selector_all('[data-token]', 'els => els.map(e => e.getAttribute("data-token") + "@" + (e.style.transform || e.getAttribute("transform") || "")).sort().join("|")')
    def idle(pg):
        return pg.get_by_test_id('status').inner_text()
    def settle(timeout=12):
        end = time.time() + timeout
        last = None
        while time.time() < end:
            snap = (board(ana), board(ben))
            if snap[0] == snap[1] and snap == last and 'rolling' not in idle(ana) and 'moving' not in idle(ana) and 'rolling' not in idle(ben) and 'moving' not in idle(ben):
                return True
            last = snap; time.sleep(0.4)
        return False

    actions = 0
    for _ in range(60):
        if not settle(): break
        acted = False
        for pg in (ana, ben):
            if not pg.get_by_test_id('dice').is_disabled():
                pg.get_by_test_id('dice').click(); acted = True; break
            movable = pg.locator('[data-movable] [data-hit]')
            if movable.count():
                movable.first.click(force=True); acted = True; break
        if acted: actions += 1
        if actions >= 16: break
        if not acted: time.sleep(0.5)
    check('16 real turns played through the UI', actions >= 16, str(actions))
    check('both players see the identical board', settle())

    # Reactions
    ben.get_by_role('button', name='Send a reaction').click(); ben.get_by_role('menuitem', name='React 🎉').click()
    soft('reaction reaches the other player', lambda: expect(ana.locator('[aria-label="Ben reacted 🎉"]')).to_be_visible(timeout=4000))

    # Refresh mid-game
    before = board(ana); ben.reload(); ben.wait_for_selector('[data-testid=dice]', timeout=10000); time.sleep(1.5)
    check('refresh mid-game resumes the same seat and board', settle() and board(ben) == board(ana))

    # Network drop and recovery
    bctx.set_offline(True)
    soft('other player sees the disconnect', lambda: expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'offline', timeout=25000))
    bctx.set_offline(False)
    soft('reconnects and comes back online', lambda: expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'online', timeout=25000))
    check('boards agree after reconnecting', settle(20))
    ana.screenshot(path=f'{OUT}/81-prod-game-ana.png'); ben.screenshot(path=f'{OUT}/82-prod-game-ben.png')

    # Audio assets load under the CSP
    check('audio files load under the production CSP', not any('media' in v or 'connect' in v for v in violations))

    # Leave
    ben.get_by_role('button', name='Leave game').click(); ben.get_by_role('button', name='Leave', exact=True).click()
    ben.wait_for_url(SITE + '/')
    soft('leaving ends a 2-player game for the other player', lambda: expect(ana.get_by_test_id('game-over')).to_be_visible(timeout=6000))

    # Game server down: friendly error, not an endless spinner
    import subprocess
    subprocess.run(['pkill', '-STOP', '-f', 'PORT=3012'], check=False)
    pid = subprocess.run(['pgrep', '-f', os.environ.get('E2E_SERVER_PROCESS', '^node dist/index.js')], capture_output=True, text=True).stdout.split()
    for x in pid: subprocess.run(['kill', '-STOP', x])
    dctx, dp = guest()
    dp.goto(f'{SITE}/room/QQQQQQ')
    soft('unreachable server shows a retryable error', lambda: expect(dp.get_by_role('button', name='Try again')).to_be_visible(timeout=20000))
    dp.screenshot(path=f'{OUT}/83-prod-server-down.png')
    for x in pid: subprocess.run(['kill', '-CONT', x])
    try:  # the page also retries by itself once the server answers, which removes the button
        dp.get_by_role('button', name='Try again').click(timeout=3_000)
    except Exception:
        pass
    soft('retry succeeds once the server is back', lambda: expect(dp.get_by_text('Room not found')).to_be_visible(timeout=20000))
    errors[:] = [e for e in errors if 'ERR_CONNECTION' not in e]

    real_errors = [e for e in errors if 'ERR_INTERNET_DISCONNECTED' not in e and 'net::' not in e and 'WebSocket connection' not in e]
    check('no CSP violations', not violations, '; '.join(violations[:3]))
    check('no console errors', not real_errors, '; '.join(real_errors[:3]))
    browser.close()

print(f"\n{sum(r[1] for r in results)}/{len(results)} checks passed"); sys.exit(0 if all(r[1] for r in results) else 1)
