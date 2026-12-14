"""Browser-driven gameplay checks for the local Ludo game (dev build exposes window.__ludo)."""
import json, random, re, sys
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:5173'
import os, pathlib
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
results = []

def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)

def state(page):
    return page.evaluate("() => { const s = window.__ludo.getState(); return { game: s.game, busy: s.busy, notice: s.notice, dice: s.dice }; }")

def wait_idle(page, timeout=8000):
    page.wait_for_function("() => window.__ludo.getState().busy === null", timeout=timeout)

def load(page, tokens, turn=None):
    """tokens: {color: [positions]} with positions as engine JSON; missing => yard."""
    page.evaluate("""([tokens, turn]) => {
      const st = window.__ludo.getState();
      const g = st.game;
      const players = g.players.map(p => ({ color: p.color, tokens: [0,1,2,3].map(i => (tokens[p.color] || [])[i] || { kind: 'yard' }) }));
      window.__ludo.setState({ game: { ...g, players, turn: { ...g.turn, ...(turn || {}) } }, busy: null, notice: null });
    }""", [tokens, turn or {}])

def T(p): return {'kind': 'track', 'progress': p}
def L(s): return {'kind': 'lane', 'step': s}
HOME = {'kind': 'home'}

def start(page, count):
    page.goto(BASE + '/play')
    page.get_by_role('radio', name=str(count)).click()
    page.get_by_role('button', name='Start game').click()
    page.wait_for_selector('[data-testid=dice]')

def roll(page, value):
    page.evaluate(f"() => window.__ludo.getState().queueDice({value})")
    page.get_by_test_id('dice').click()

def movable(page):
    return page.eval_on_selector_all('[data-movable]', 'els => els.map(e => e.getAttribute("data-token"))')

def tok(page, color, i):
    return state(page)['game']['players'][[p['color'] for p in state(page)['game']['players']].index(color)]['tokens'][i]

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'socket' not in m.text.lower() else None)
    page.on('pageerror', lambda e: errors.append(str(e)))

    # ── Home → setup
    page.goto(BASE)
    page.get_by_role('link', name='Play on one device', exact=True).click()
    page.wait_for_url('**/play')
    page.get_by_role('radio', name='4').click()
    page.locator('input').nth(0).fill('Ana')
    page.locator('input').nth(1).fill('Ben')
    page.get_by_role('button', name='Change Red avatar').click()
    page.screenshot(path=f'{OUT}/01-setup.png')
    page.get_by_role('button', name='Start game').click()
    page.wait_for_selector('[data-testid=dice]')
    page.wait_for_timeout(400)
    page.screenshot(path=f'{OUT}/02-start-4p.png')
    s = state(page)
    check('4-player game starts with red, all tokens in yard', s['game']['turn']['color'] == 'red' and all(t['kind'] == 'yard' for pl in s['game']['players'] for t in pl['tokens']))
    check('16 tokens rendered', page.locator('[data-token]').count() == 16)
    check('player names shown', page.get_by_text('Ana').count() >= 1 and page.get_by_text('Ben').count() >= 1)

    # ── No legal move
    roll(page, 3)
    page.wait_for_timeout(750)
    page.screenshot(path=f'{OUT}/03-no-move.png')
    check('no-move notice shown', 'No legal move with a 3' in page.get_by_test_id('status').inner_text())
    check('dice disabled during notice', page.get_by_test_id('dice').is_disabled())
    wait_idle(page)
    check('turn passes to green after notice', state(page)['game']['turn']['color'] == 'green')

    # ── Rolling a six leaves the yard (auto-move), then extra roll
    load(page, {}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 6)
    page.wait_for_timeout(250)
    page.screenshot(path=f'{OUT}/04-rolling.png')
    wait_idle(page)
    check('six moves a token out to start', tok(page, 'red', 0) == T(0))
    check('six grants another roll', state(page)['game']['turn']['color'] == 'red' and not page.get_by_test_id('dice').is_disabled())

    # ── Choice between tokens; non-movable tokens ignore taps; animation lock
    load(page, {'red': [T(10), T(20)]}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 4)
    wait_idle(page)
    m = movable(page)
    check('legal tokens highlighted (2)', sorted(m) == ['red-0', 'red-1'], str(m))
    page.screenshot(path=f'{OUT}/05-choose.png')
    page.locator('[data-token="red-2"]').dispatch_event('click')
    check('tapping a yard token with a 4 does nothing', tok(page, 'red', 2)['kind'] == 'yard' and state(page)['busy'] is None)
    page.locator('[data-token="blue-0"]').dispatch_event('click')
    check('tapping an opponent token does nothing', state(page)['busy'] is None)
    page.locator('[data-token="red-1"] [data-hit]').click()
    page.locator('[data-token="red-1"]').dispatch_event('click')
    page.locator('[data-token="red-0"]').dispatch_event('click')
    page.wait_for_timeout(200)
    page.screenshot(path=f'{OUT}/06-moving.png')
    check('dice locked mid-move', page.get_by_test_id('dice').is_disabled())
    wait_idle(page)
    check('only the tapped token moved, once', tok(page, 'red', 1) == T(24) and tok(page, 'red', 0) == T(10))
    check('turn passed after non-six', state(page)['game']['turn']['color'] == 'green')

    # ── Capture
    # Green progress 1 = absolute 14. Red from progress 11 rolls 3.
    load(page, {'red': [T(11), T(30)], 'green': [T(1)]}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 3)
    wait_idle(page)
    page.locator('[data-token="red-0"] [data-hit]').click()
    page.wait_for_timeout(150)
    active_card = page.locator('[data-active]').get_attribute('data-player')
    status_mid = page.get_by_test_id('status').inner_text()
    check('mover stays highlighted while moving', active_card == 'red' and 'Ana' in status_mid, f'{active_card} / {status_mid}')
    page.wait_for_timeout(320)
    page.screenshot(path=f'{OUT}/07-capture.png')
    wait_idle(page)
    check('capture sends green home to yard', tok(page, 'green', 0)['kind'] == 'yard' and tok(page, 'red', 0) == T(14))
    page.wait_for_timeout(100)
    check('capture announced', 'captured' in page.get_by_test_id('status').inner_text(), page.get_by_test_id('status').inner_text())

    # ── Safe square: no capture
    load(page, {'red': [T(5), T(30)], 'green': [T(47)]}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 3)
    wait_idle(page)
    page.locator('[data-token="red-0"] [data-hit]').click()
    wait_idle(page)
    page.screenshot(path=f'{OUT}/08-safe-share.png')
    check('no capture on star square', tok(page, 'green', 0) == T(47) and tok(page, 'red', 0) == T(8))

    # ── Exact home entry
    load(page, {'red': [L(3), HOME, HOME, HOME]}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 5)
    page.wait_for_timeout(750)
    check('overshoot shows no-move notice', 'No legal move with a 5' in page.get_by_test_id('status').inner_text())
    wait_idle(page)

    # ── Three sixes
    load(page, {'red': [T(1), T(40)]}, {'color': 'red', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 2})
    roll(page, 6)
    page.wait_for_timeout(750)
    check('third six forfeits', 'loses the turn' in page.get_by_test_id('status').inner_text())
    wait_idle(page)
    check('turn passes after forfeit', state(page)['game']['turn']['color'] == 'green')

    # ── Lane movement and winning
    load(page, {'yellow': [HOME, HOME, HOME, T(48)]}, {'color': 'yellow', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 5)
    wait_idle(page)
    check('yellow enters its lane', tok(page, 'yellow', 3) == L(3))
    load(page, {'yellow': [HOME, HOME, HOME, L(3)]}, {'color': 'yellow', 'phase': 'awaitingRoll', 'dice': None, 'consecutiveSixes': 0})
    roll(page, 3)
    page.wait_for_selector('#win-title', timeout=8000)
    page.wait_for_timeout(900)
    page.screenshot(path=f'{OUT}/09-win.png')
    check('winner overlay names yellow', 'wins' in page.locator('#win-title').inner_text())
    check('dice disabled after win', page.get_by_test_id('dice').is_disabled())
    page.get_by_role('button', name='Rematch').click()
    page.wait_for_timeout(300)
    s = state(page)
    check('rematch resets board', s['game']['winner'] is None and all(t['kind'] == 'yard' for pl in s['game']['players'] for t in pl['tokens']))

    # ── Random real play with real taps, 2 and 3 players
    for count in (2, 3):
        start(page, count)
        rng = random.Random(count)
        actions = 0
        for _ in range(90):
            st = state(page)
            if st['game']['turn']['phase'] == 'finished':
                break
            if st['busy'] is not None:
                wait_idle(page)
                continue
            if st['game']['turn']['phase'] == 'awaitingRoll':
                page.get_by_test_id('dice').click()
            else:
                m = movable(page)
                if not m:
                    check(f'{count}p movable tokens present when awaiting move', False)
                    break
                page.locator(f'[data-token="{rng.choice(m)}"] [data-hit]').click(force=True)  # stacked same-colour tokens: tap whichever is on top (same move)
            actions += 1
            page.wait_for_timeout(60)
        colors = [pl['color'] for pl in state(page)['game']['players']]
        check(f'{count}-player random play ({actions} taps) ran cleanly', actions > 30, ','.join(colors))
        page.screenshot(path=f'{OUT}/10-random-{count}p.png')

    # ── Leave confirmation
    page.get_by_role('button', name='Leave game').click()
    page.wait_for_timeout(300)
    page.screenshot(path=f'{OUT}/11-leave.png')
    page.get_by_role('button', name='Keep playing').click()
    check('keep playing keeps the game', state(page)['game'] is not None)

    # ── Mute all (audio settings panel) persists
    page.get_by_role('button', name=re.compile('^Sound settings')).click()
    page.get_by_role('switch', name='Mute all').click()
    check('mute persisted', page.evaluate("() => JSON.parse(localStorage.getItem('ludo:audio:v1')).muted") is True)
    page.get_by_role('switch', name='Mute all').click()
    page.keyboard.press('Escape')

    # ── Small phone and desktop layouts
    for name, vp in (('se', {'width': 320, 'height': 568}), ('desktop', {'width': 1280, 'height': 800})):
        page.set_viewport_size(vp)
        page.wait_for_timeout(300)
        page.screenshot(path=f'{OUT}/12-{name}.png')
        box = page.locator('svg[aria-label^="Ludo board"]').bounding_box()
        dice = page.get_by_test_id('dice').bounding_box()
        fits = box and dice and dice['y'] + dice['height'] <= vp['height'] + 1 and box['x'] >= 0 and box['x'] + box['width'] <= vp['width']
        overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
        check(f'{name}: board and dice fit on screen, no horizontal scroll', fits and not overflow, f"board={box} dice={dice}")

    check('no console errors', not errors, '; '.join(errors[:3]))
    browser.close()

failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
