"""Real multiplayer checks: separate browser contexts (= separate guests/devices) on the real Socket.IO server."""
import json, random, re, sys, time
from playwright.sync_api import sync_playwright, expect

BASE = 'http://localhost:5173'
import os, pathlib
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
results = []

def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)

def soft(name, fn):
    try:
        fn(); check(name, True)
    except Exception as e:  # noqa
        check(name, False, str(e).splitlines()[0][:220])

STATE = "() => { const s = window.__ludoOnline.getState(); return { game: s.game, busy: s.busy, my: s.myColor, round: s.round, dice: s.dice.value }; }"

def st(page):
    return page.evaluate(STATE)

def settle(pages, timeout=15):
    """Wait until every page is idle and shows the same game version."""
    end = time.time() + timeout
    while time.time() < end:
        states = [st(p) for p in pages]
        if all(s['game'] and s['busy'] is None for s in states) and len({s['game']['version'] for s in states}) == 1:
            return states
        time.sleep(0.1)
    raise AssertionError('pages did not settle: ' + json.dumps([(s['busy'], s['game'] and s['game']['version']) for s in states]))

def emit(page, event, payload):
    return page.evaluate("([e, p]) => window.__ludoSocket.timeout(4000).emitWithAck(e, p)", [event, payload])

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []
    contexts = []
    def guest(w=390, h=844):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=True)
        contexts.append(ctx)
        page = ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        return page

    def create(page, name, color):
        page.goto(f'{BASE}/new')
        page.get_by_label('Your name').fill(name)
        page.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        page.get_by_role('button', name='Create room').click()
        page.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$'))
        page.wait_for_selector('[data-testid=room-code]')
        return page.url.rsplit('/', 1)[1]

    def join(page, code, name, color):
        page.goto(f'{BASE}/room/{code}')
        page.get_by_label('Your name').fill(name)
        page.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        page.get_by_role('button', name='Join room').click()
        page.wait_for_selector('[data-testid=room-code]')
        page.get_by_role('button', name='I’m ready').click()

    def start(host, pages):
        expect(host.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000)
        host.get_by_role('button', name='Start game').click()
        for p in pages:
            p.wait_for_selector('[data-testid=dice]', timeout=8000)

    def act(pages, rng):
        """Whoever's turn it is takes one real UI action. Returns the acting page."""
        states = settle(pages)
        g = states[0]['game']
        actor = next(p for p, s in zip(pages, states) if s['my'] == g['turn']['color'])
        if g['turn']['phase'] == 'awaitingRoll':
            actor.get_by_test_id('dice').click()
        else:
            movable = actor.eval_on_selector_all('[data-movable]', 'els => els.map(e => e.getAttribute("data-token"))')
            if movable:
                actor.locator(f'[data-token="{rng.choice(movable)}"] [data-hit]').click(force=True)  # stacked tokens: tap hits the top one, same move
            # else: auto-move is in flight
        return actor

    # ════ 1. Two browsers join the same room; host starts ════
    ana, ben = guest(), guest()
    code = create(ana, 'Ana', 'Red')
    join(ben, code, 'Ben', 'Yellow')
    start(ana, [ana, ben])
    a, b = settle([ana, ben])
    check('two browsers: both see the same new game', a['game'] == b['game'] and a['game']['version'] == 0)
    check('each device knows its own colour', a['my'] == 'red' and b['my'] == 'yellow')
    check('only the player whose turn it is can roll', not ana.get_by_test_id('dice').is_disabled() and ben.get_by_test_id('dice').is_disabled())
    check('waiting player sees who is rolling', 'Waiting for Ana' in ben.get_by_test_id('status').inner_text())
    ana.screenshot(path=f'{OUT}/40-online-start-ana.png'); ben.screenshot(path=f'{OUT}/41-online-start-ben.png')

    # ════ 4. Dice roll synchronises ════
    ana.get_by_test_id('dice').click()
    ben.wait_for_timeout(250)
    check('opponent sees the dice tumbling', st(ben)['busy'] == 'rolling')
    a, b = settle([ana, ben])
    check('dice value identical on both devices', a['dice'] == b['dice'] and a['dice'] is not None, f"{a['dice']} / {b['dice']}")
    check('game state identical after the roll', a['game'] == b['game'])

    # ════ 5. Token movements synchronise (real taps, random choices) ════
    rng = random.Random(5)
    moves_seen = 0
    for _ in range(80):
        before = settle([ana, ben])[0]['game']
        act([ana, ben], rng)
        a, b = settle([ana, ben])
        if a['game'] != b['game']:
            check('boards identical after every action', False, f"v{a['game']['version']} vs v{b['game']['version']}"); break
        if json.dumps(before['players']) != json.dumps(a['game']['players']):
            moves_seen += 1
        if moves_seen >= 6:
            break
    check('token moves synchronised across both browsers', moves_seen >= 6 and a['game'] == b['game'], f'{moves_seen} moves')
    ben.screenshot(path=f'{OUT}/42-online-midgame-ben.png')

    # ════ 6 + 8. Illegal moves and manipulating another player's turn ════
    a, b = settle([ana, ben])
    g = a['game']
    turn_page, other_page = (ana, ben) if a['my'] == g['turn']['color'] else (ben, ana)
    r = emit(other_page, 'game:roll', {'round': 1, 'version': g['version']})
    check('rolling on someone else’s turn is rejected', r.get('error', {}).get('code') == 'NOT_YOUR_TURN', json.dumps(r))
    r = emit(other_page, 'game:move', {'round': 1, 'version': g['version'], 'token': 0, 'color': g['turn']['color']})
    check('claiming another colour’s tokens is rejected', r.get('error', {}).get('code') == 'VALIDATION_ERROR')
    r = emit(turn_page, 'game:roll', {'round': 1, 'version': g['version'], 'value': 6})
    check('choosing your own dice value is rejected', r.get('error', {}).get('code') == 'VALIDATION_ERROR')
    r = emit(turn_page, 'game:roll', {'round': 1, 'version': max(0, g['version'] - 1)})
    check('stale state is rejected', r.get('error', {}).get('code') == 'STALE_STATE')
    if g['turn']['phase'] == 'awaitingRoll':
        r = emit(turn_page, 'game:move', {'round': 1, 'version': g['version'], 'token': 0})
        check('moving before rolling is rejected', r.get('error', {}).get('code') == 'WRONG_PHASE')
    r = emit(other_page, 'room:rematch', {})
    check('rematch mid-game is rejected', r.get('ok') is False)
    a2, b2 = settle([ana, ben])
    check('rejected attempts changed nothing', a2['game'] == g and b2['game'] == g)

    # ════ 7. Disconnect and reconnect ════
    ben_ctx = contexts[1]
    ben_ctx.set_offline(True)
    soft('others see the player go offline', lambda: expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'offline', timeout=25000))
    soft('disconnected player sees reconnecting state', lambda: expect(ben.get_by_test_id('status')).to_contain_text('reconnecting', timeout=5000))
    ana.screenshot(path=f'{OUT}/43-opponent-offline.png')
    # Play on: whenever it's Ben's (offline) turn the server skips it when his turn clock
    # (TURN_TIMEOUT_MS, after a 3 s grace) runs out — the same clock as connected players.
    skipped = False
    for _ in range(12):
        s = settle([ana], timeout=20)[0]
        if s['game']['turn']['color'] == 'yellow':
            soft('offline player’s turn is flagged', lambda: expect(ana.get_by_test_id('status')).to_contain_text('offline', timeout=4000))
            soft('server skips the offline player’s turn', lambda: expect(ana.get_by_test_id('status')).to_contain_text(re.compile('(ran out of time|away) — turn skipped'), timeout=20000))
            skipped = True
            break
        act([ana], rng)
    check('reached an away-turn skip', skipped)
    ben_ctx.set_offline(False)
    soft('player is shown online again after reconnecting', lambda: expect(ana.locator('[data-player="yellow"]')).to_have_attribute('data-presence', 'online', timeout=20000))
    try:
        a, b = settle([ana, ben], timeout=20)
        check('reconnected player catches up to the exact same board', a['game'] == b['game'])
    except AssertionError as e:
        check('reconnected player catches up to the exact same board', False, str(e))

    # Reload mid-game = new connection + session token
    ben.reload()
    ben.wait_for_selector('[data-testid=dice]', timeout=10000)
    a, b = settle([ana, ben])
    check('reload mid-game resumes the same seat and board', b['my'] == 'yellow' and a['game'] == b['game'])
    # and keeps playing
    for _ in range(6):
        act([ana, ben], rng)
    a, b = settle([ana, ben])
    check('play continues normally after reconnecting', a['game'] == b['game'])

    # ════ 2. Four browsers in one room ════
    four = [guest() for _ in range(4)]
    code4 = create(four[0], 'Host', 'Red')
    for page, (name, color) in zip(four[1:], [('Gina', 'Green'), ('Yuki', 'Yellow'), ('Bo', 'Blue')]):
        join(page, code4, name, color)
    soft('host sees 4/4', lambda: expect(four[0].get_by_test_id('player-count')).to_have_text('4/4', timeout=5000))
    start(four[0], four)
    states = settle(four)
    check('four browsers: all see the same game', all(s['game'] == states[0]['game'] for s in states))
    check('four browsers: four distinct colours', sorted(s['my'] for s in states) == ['blue', 'green', 'red', 'yellow'])
    rng4 = random.Random(9)
    order = []
    for _ in range(24):
        g = settle(four)[0]['game']
        if g['turn']['phase'] == 'awaitingRoll' and (not order or order[-1] != g['turn']['color']):
            order.append(g['turn']['color'])
        act(four, rng4)
    states = settle(four)
    check('four browsers: identical boards after 24 actions', all(s['game'] == states[0]['game'] for s in states), f"v{states[0]['game']['version']}")
    check('turns rotate clockwise through all four', order[:4] == ['red', 'green', 'yellow', 'blue'], ','.join(order[:8]))
    four[2].screenshot(path=f'{OUT}/44-four-yuki.png')

    # Leaving mid-game keeps the game going for the rest
    four[3].get_by_role('button', name='Leave game').click()
    four[3].get_by_role('button', name='Leave', exact=True).click()
    four[3].wait_for_url(BASE + '/')
    soft('others see the leaver marked as left', lambda: expect(four[0].locator('[data-player="blue"]')).to_have_attribute('data-presence', 'left', timeout=5000))
    remaining = four[:3]
    for _ in range(14):
        act(remaining, rng4)
    states = settle(remaining)
    check('game continues for the remaining three', all(s['game'] == states[0]['game'] for s in states))
    four[0].screenshot(path=f'{OUT}/45-after-leave.png')

    real = [e for e in errors if 'ERR_INTERNET_DISCONNECTED' not in e and 'net::' not in e]
    check('no console errors (other than the deliberate offline period)', not real, '; '.join(real[:3]))
    browser.close()

failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
