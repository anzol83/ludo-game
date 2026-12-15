"""Seat resilience in real browsers against the real dev server (audit finding C3).

Pauses the game server process (SIGSTOP) to simulate a brief outage — a deploy,
a crash-restart, or a dead mobile connection — while players reload or keep
playing, then resumes it (SIGCONT).

Run with `TURN_TIMEOUT_MS=6000 npm run dev` going. The server process is found with
`pgrep -f "$E2E_SERVER_PROCESS"` (default: the tsx-run server).
"""
import json, os, pathlib, re, subprocess, sys, time
from playwright.sync_api import sync_playwright, expect

SITE = os.environ.get('E2E_SITE', 'http://localhost:5173')
PATTERN = os.environ.get('E2E_SERVER_PROCESS', r'tsx/dist/preflight\.cjs.*src/index\.ts')
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)

pids = subprocess.run(['pgrep', '-f', PATTERN], capture_output=True, text=True).stdout.split()
if len(pids) != 1:
    sys.exit(f'expected exactly one game server process matching {PATTERN!r}, found {pids}')
SERVER = pids[0]
def pause(): subprocess.run(['kill', '-STOP', SERVER], check=True)
def resume(): subprocess.run(['kill', '-CONT', SERVER], check=True)

results = []
def check(name, ok, detail=''):
    results.append(bool(ok)); print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []
    def guest(name):
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
        return ctx, page

    def new_game():
        actx, ana = guest('ana'); bctx, ben = guest('ben')
        ana.goto(f'{SITE}/new'); ana.get_by_label('Your name').fill('Ana'); ana.get_by_role('button', name='Create room').click()
        ana.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$')); ana.wait_for_selector('[data-testid=room-code]')
        link = ana.get_by_test_id('invite-link').input_value()
        ben.goto(link); ben.get_by_label('Your name').fill('Ben')
        ben.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name='Yellow', exact=True).click()
        ben.get_by_role('button', name='Join room').click(); ben.wait_for_selector('[data-testid=room-code]')
        ben.get_by_role('button', name='I’m ready').click()
        expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000)
        ana.get_by_role('button', name='Start game').click()
        for p in (ana, ben): p.wait_for_selector('[data-testid=dice]', timeout=8000)
        return link.rsplit('/', 1)[1], (actx, ana), (bctx, ben)

    def seat_of(page, code):
        return (json.loads(page.evaluate("localStorage.getItem('ludo:seats') || '{}'")).get(code) or {}).get('sessionToken')

    # Each player sees the board turned so their own yard is bottom-left, so raw screen
    # positions differ between devices by design. Compare what is drawn after undoing each
    # viewer's turn (in whole cells), plus the authoritative game state itself.
    TURNS = {'red': 3, 'green': 2, 'yellow': 1, 'blue': 0}
    def board(page):
        drawn = page.evaluate("""() => {
            const svg = document.querySelector('svg[aria-label^="Ludo board"]');
            if (!svg) return null;
            const b = svg.getBoundingClientRect();
            return [...document.querySelectorAll('[data-token]')].map(e => {
                const r = e.getBoundingClientRect();
                return [e.getAttribute('data-token'), (r.x + r.width / 2 - b.x) / b.width * 15, (r.y + r.height / 2 - b.y) / b.height * 15];
            });
        }""")
        state = page.evaluate("() => { const s = window.__ludoOnline.getState(); return { my: s.myColor, players: s.game && s.game.players }; }")
        if drawn is None or state['players'] is None:
            return None
        points = {}
        for key, x, y in drawn:
            for _ in range((4 - TURNS.get(state['my'], 0)) % 4):
                x, y = 15 - y, x
            points[key] = (x, y)
        return (json.dumps(state['players'], sort_keys=True), points)

    def same_board(x, y):
        """Same game state, and every token drawn on the same spot (within a stack's fan-out; a cell is 1 unit)."""
        if x is None or y is None or x[0] != y[0] or x[1].keys() != y[1].keys():
            return False
        return all(abs(x[1][k][0] - y[1][k][0]) < 0.7 and abs(x[1][k][1] - y[1][k][1]) < 0.7 for k in x[1])

    def boards_agree(a, b, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            if same_board(board(a), board(b)): return True
            time.sleep(0.4)
        return False

    def play(a, b, turns):
        """Plays real turns through the UI; returns how many actions were taken."""
        n = 0
        end = time.time() + 60
        while n < turns and time.time() < end:
            acted = False
            for p in (a, b):
                d = p.get_by_test_id('dice')
                if d.count() and not d.is_disabled():
                    d.click(); acted = True; break
                mv = p.locator('[data-movable] [data-hit]')
                if mv.count():
                    mv.first.click(force=True); acted = True; break
            n += acted
            time.sleep(0.6 if acted else 0.3)
        return n

    try:
        # ── 1. The exact audit scenario: reload during an outage, then "Try again".
        code, (actx, ana), (bctx, ben) = new_game()
        token = seat_of(ben, code)
        play(ana, ben, 4)
        pause()
        ben.reload()
        try:
            expect(ben.get_by_role('button', name='Try again')).to_be_visible(timeout=25_000); shown = True
        except Exception:
            shown = False
        check('outage during reload shows "Can’t connect" with Try again', shown)
        check('the seat token is still saved during the outage', seat_of(ben, code) == token)
        ben.screenshot(path=f'{OUT}/90-resilience-outage.png')
        resume()
        try:  # the store may already have reclaimed the seat on reconnect, removing the button
            ben.get_by_role('button', name='Try again').click(timeout=3_000)
        except Exception:
            pass
        try:
            ben.wait_for_selector('[data-testid=dice]', timeout=15_000); back = True
        except Exception:
            back = False
        check('after the outage the player is back in their seat (Try again or automatic)', back, ben.locator('body').inner_text()[:80].replace('\n', ' '))
        check('same seat (yellow) and same token', ben.locator('[data-player="yellow"] >> text=YOU').count() > 0 and seat_of(ben, code) == token)
        check('boards agree after reclaiming', boards_agree(ana, ben))
        check('play continues after reclaiming', play(ana, ben, 4) >= 4)
        actx.close(); bctx.close()

        # ── 2. Same outage, but nobody taps anything: the client reclaims by itself.
        code, (actx, ana), (bctx, ben) = new_game()
        pause()
        ben.reload()
        time.sleep(8)  # longer than the 6 s request timeout
        resume()
        try:
            ben.wait_for_selector('[data-testid=dice]', timeout=25_000); auto = True
        except Exception:
            auto = False
        check('after the outage the seat is reclaimed automatically (no tap)', auto)
        check('boards agree', auto and boards_agree(ana, ben))
        actx.close(); bctx.close()

        # ── 3. A plain refresh mid-game.
        code, (actx, ana), (bctx, ben) = new_game()
        play(ana, ben, 6)
        token = seat_of(ben, code)
        ben.reload(); ben.wait_for_selector('[data-testid=dice]', timeout=10_000)
        check('refresh mid-game keeps the same seat and token', seat_of(ben, code) == token and ben.locator('[data-player="yellow"] >> text=YOU').count() > 0)
        check('boards agree after refresh', boards_agree(ana, ben))
        check('play continues after refresh', play(ana, ben, 4) >= 4)

        # ── 4. Outage while both stay on the page (no reload).
        pause(); time.sleep(12); resume()
        check('after an in-game outage both players are still seated', ben.locator('[data-testid=dice]').count() and ana.locator('[data-testid=dice]').count() and seat_of(ben, code) == token)
        check('boards agree after the outage', boards_agree(ana, ben, 30))
        check('play continues after the outage', play(ana, ben, 4) >= 4)
        ana.screenshot(path=f'{OUT}/91-resilience-after.png')
        actx.close(); bctx.close()

        # ── 5. Close the tab mid-game, then open the invite link again (same browser).
        code, (actx, ana), (bctx, ben) = new_game()
        link = f'{SITE}/room/{code}'
        play(ana, ben, 4)
        token = seat_of(ben, code)
        ben.close()
        expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'offline', timeout=25_000)
        ben2 = bctx.new_page()
        ben2.goto(link)
        try:
            ben2.wait_for_selector('[data-testid=dice]', timeout=10_000); reopened = True
        except Exception:
            reopened = False
        check('reopening the invite link after closing the tab reclaims the seat', reopened, ben2.locator('body').inner_text()[:80].replace('\n', ' '))
        check('same seat (yellow) and same token after reopening', ben2.locator('[data-player="yellow"] >> text=YOU').count() > 0 and seat_of(ben2, code) == token)
        try:
            expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'online', timeout=10_000); online_again = True
        except Exception:
            online_again = False
        check('others see the player back online', online_again)
        check('boards agree after reopening', boards_agree(ana, ben2))
        check('play continues after reopening', play(ana, ben2, 4) >= 4)

        # ── 6. Two tabs of the same browser on the same game: one seat, the older tab steps aside.
        ben3 = bctx.new_page()
        ben3.goto(link)
        ben3.wait_for_selector('[data-testid=dice]', timeout=10_000)
        try:
            expect(ben2.get_by_role('heading', name='Opened in another tab')).to_be_visible(timeout=8_000); stepped = True
        except Exception:
            stepped = False
        check('a second tab takes over the same seat; the first tab says it moved', stepped)
        seats = [p for p in ana.locator('[data-player]').all() if p.is_visible()]
        check('still exactly two seats in the game', len(seats) == 2, str(len(seats)))
        actx.close(); bctx.close()
    finally:
        resume()

    check('no uncaught page errors', not errors, '; '.join(errors[:3]))
    browser.close()

print(f'\n{sum(results)}/{len(results)} checks passed')
sys.exit(0 if all(results) else 1)
