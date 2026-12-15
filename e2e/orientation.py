"""Player-relative board orientation, in real browsers on the real server.

Every online player must see their own yard bottom-left, with cards beside
their yards and upright, while all devices agree on where every token is.
Taps use real touch coordinates, so a mis-rotated hit area would move the
wrong token (or none). Runs 2-, 3- and 4-player rooms on phone, tablet,
desktop and phone-landscape viewports.

    TURN_TIMEOUT_MS=6000 npm run dev
    python3 e2e/orientation.py
"""
import json, os, pathlib, random, re, sys, time
from playwright.sync_api import sync_playwright, expect

BASE = 'http://localhost:5173'
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
SEATS = ['red', 'green', 'yellow', 'blue']
TURNS = {c: (3 - i) % 4 for i, c in enumerate(SEATS)}  # quarter turns that bring each yard bottom-left
results = []

def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)

STATE = "() => { const s = window.__ludoOnline.getState(); return { game: s.game, busy: s.busy, my: s.myColor }; }"
st = lambda page: page.evaluate(STATE)

def settle(pages, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        states = [st(p) for p in pages]
        if all(s['game'] and s['busy'] is None for s in states) and len({s['game']['version'] for s in states}) == 1:
            return states
        time.sleep(0.1)
    raise AssertionError('pages did not settle')

def board_box(page):
    return page.locator('svg[aria-label^="Ludo board"]').bounding_box()

def token_units(page):
    """Every token's centre in board units (0..15) as drawn on this screen."""
    b = board_box(page)
    raw = page.eval_on_selector_all('[data-token]', '''els => els.map(e => {
        const r = e.getBoundingClientRect(); return [e.getAttribute('data-token'), r.x + r.width / 2, r.y + r.height / 2]; })''')
    return {k: ((x - b['x']) / b['width'] * 15, (y - b['y']) / b['height'] * 15) for k, x, y in raw}

def unrotate(p, turns):
    """Screen board units → the fixed engine view (undo `turns` clockwise quarter turns)."""
    x, y = p
    for _ in range((4 - turns) % 4):
        x, y = 15 - y, x
    return (x, y)

def corner(p):
    x, y = p
    return ('top' if y < 7.5 else 'bottom') + ('Left' if x < 7.5 else 'Right')

def card_corner(page, color):
    """Corner of a card within the group of seat cards (around the board, or in the landscape side column)."""
    boxes = [page.locator(f'[data-player="{c}"]').bounding_box() for c in SEATS if page.locator(f'[data-player="{c}"]').count()]
    mid_x = (min(b['x'] for b in boxes) + max(b['x'] + b['width'] for b in boxes)) / 2
    mid_y = (min(b['y'] for b in boxes) + max(b['y'] + b['height'] for b in boxes)) / 2
    card = page.locator(f'[data-player="{color}"]').bounding_box()
    cx, cy = card['x'] + card['width'] / 2, card['y'] + card['height'] / 2
    return ('top' if cy < mid_y else 'bottom') + ('Left' if cx < mid_x else 'Right')

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []

    def guest(w, h):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=True)
        page = ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'vercel' not in m.text.lower() and 'ERR_TUNNEL' not in m.text else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        return page

    def enter(page, name, color, code=None):
        page.goto(f'{BASE}/room/{code}' if code else f'{BASE}/new')
        page.get_by_label('Your name').fill(name)
        page.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color.capitalize(), exact=True).click()
        page.get_by_role('button', name='Join room' if code else 'Create room').click()
        page.wait_for_selector('[data-testid=room-code]')
        if code:
            page.get_by_role('button', name='I’m ready').click()
        return page.url.rsplit('/', 1)[1]

    VIEWPORTS = [(390, 844), (1366, 820), (844, 390), (768, 1024)]
    ROOMS = [['green', 'blue'], ['red', 'green', 'yellow'], ['red', 'green', 'yellow', 'blue']]
    if os.environ.get('ROOMS'):
        ROOMS = [r for r in ROOMS if str(len(r)) in os.environ['ROOMS'].split(',')]

    for n, colors in enumerate(ROOMS):
        label = f'{len(colors)}-player'
        pages = [guest(*VIEWPORTS[(i + n) % len(VIEWPORTS)]) for i in range(len(colors))]
        code = enter(pages[0], 'P0', colors[0])
        for i, (page, color) in enumerate(zip(pages[1:], colors[1:]), start=1):
            enter(page, f'P{i}', color, code)
        expect(pages[0].get_by_role('button', name='Start game')).to_be_enabled(timeout=8000)
        pages[0].get_by_role('button', name='Start game').click()
        for p in pages:
            p.wait_for_selector('[data-testid=dice]', timeout=8000)
        settle(pages)

        for page, me in zip(pages, colors):
            vp = page.viewport_size
            where = f"{label} {me} @{vp['width']}x{vp['height']}"
            units = token_units(page)
            mine = [units[f'{me}-{t}'] for t in range(4)]
            check(f'{where}: own yard is bottom-left', all(corner(p) == 'bottomLeft' for p in mine), str([corner(p) for p in mine]))
            for other in colors:
                yard = corner(units[f'{other}-0'])
                check(f'{where}: {other} card sits beside its yard ({yard})', card_corner(page, other) == yard, card_corner(page, other))
            upright = page.eval_on_selector_all('[data-player]', 'els => els.every(e => { let n = e; while (n) { const t = getComputedStyle(n).transform; if (t !== "none" && !/^matrix\\(1, 0, 0, 1,/.test(t)) return false; n = n.parentElement; } return true; })')
            check(f'{where}: cards and names are not rotated', upright)
            html = page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
            check(f'{where}: no horizontal scrolling', html)
            page.screenshot(path=f'{OUT}/orient-{label}-{me}.png')

        # Play with real touch taps at the token's on-screen position; every screen must agree on the board.
        rng = random.Random(len(colors))
        moves = 0
        mismatches = []
        wrong_token = []
        # Play until enough real moves were tapped (early on, most rolls move nothing), with a safety cap.
        for _ in range(400):
            if moves >= 24:
                break
            states = settle(pages)
            g = states[0]['game']
            if g['turn']['phase'] == 'finished':
                break
            actor = next(p for p, s in zip(pages, states) if s['my'] == g['turn']['color'])
            if g['turn']['phase'] == 'awaitingRoll':
                actor.get_by_test_id('dice').click()
                continue
            movable = actor.eval_on_selector_all('[data-movable]', 'els => els.map(e => e.getAttribute("data-token"))')
            if not movable:
                continue
            pick = rng.choice(movable)
            hit = actor.locator(f'[data-token="{pick}"] [data-hit]').bounding_box()
            before = st(actor)['game']
            actor.touchscreen.tap(hit['x'] + hit['width'] / 2, hit['y'] + hit['height'] / 2)
            after_states = settle(pages)
            after = after_states[0]['game']
            if after['version'] != before['version']:
                moves += 1
                color, token = pick.split('-'); token = int(token)
                old = next(p for p in before['players'] if p['color'] == color)['tokens'][token]
                new = next(p for p in after['players'] if p['color'] == color)['tokens'][token]
                # The tapped token moved — or, on a stack, a token of the same colour on the same square did.
                if old == new and not any(
                    p['color'] == color and any(a != b for a, b in zip(p['tokens'], q['tokens']))
                    for p in after['players'] for q in before['players'] if q['color'] == p['color']
                ):
                    wrong_token.append(pick)
            # Cross-device agreement: undo each viewer's rotation; all must match within a stack fan-out.
            def disagree():
                views = [{k: unrotate(v, TURNS[s['my']]) for k, v in token_units(p).items()} for p, s in zip(pages, after_states)]
                return [(k, [tuple(round(c, 2) for c in v[k]) for v in views]) for k in views[0]
                        if any(abs(v[k][0] - views[0][k][0]) > 0.7 or abs(v[k][1] - views[0][k][1]) > 0.7 for v in views[1:])]
            bad = disagree()
            if bad:
                time.sleep(1.5)  # a token may still be gliding back to its yard after a capture
                late = disagree()
                if late:
                    mismatches.extend(late)
                else:
                    print('  (settled after animation:', bad[:2], ')', flush=True)
        check(f'{label}: {moves} real touch moves, each moved a token of the tapped stack', moves >= 20 and not wrong_token, f'{moves} moves; wrong: {wrong_token[:5]}')
        check(f'{label}: every device shows every token on the same square', not mismatches, str(mismatches[:5]))
        for p in pages:
            p.context.close()

    check('no console errors', not errors, '; '.join(errors[:3]))
    browser.close()

passed = sum(ok for _, ok in results)
print(f'\n{passed}/{len(results)} checks passed')
sys.exit(0 if passed == len(results) else 1)
