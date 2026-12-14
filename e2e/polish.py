"""Screenshot tour of every screen + interaction checks for the social features (real server)."""
import re, sys, time, json
from playwright.sync_api import sync_playwright, expect

BASE = 'http://localhost:5173'
import os, pathlib
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok))); print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)
def soft(name, fn):
    try: fn(); check(name, True)
    except Exception as e: check(name, False, str(e).splitlines()[0][:200])

STATE = "() => { const s = window.__ludoOnline.getState(); return { game: s.game, busy: s.busy, my: s.myColor }; }"
def settle(pages, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        st = [p.evaluate(STATE) for p in pages]
        if all(s['game'] and s['busy'] is None for s in st) and len({s['game']['version'] for s in st}) == 1: return st
        time.sleep(0.1)
    raise AssertionError('no settle')

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []
    def guest(w=390, h=844):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, has_touch=True)
        p = ctx.new_page()
        p.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        p.on('pageerror', lambda e: errors.append(str(e)))
        return p
    def create(p, name, color, avatar):
        p.goto(f'{BASE}/new'); p.get_by_label('Your name').fill(name)
        p.get_by_role('radio', name=f'Avatar {avatar}').click()
        p.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        p.get_by_role('button', name='Create room').click(); p.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$')); p.wait_for_selector('[data-testid=room-code]')
        return p.url.rsplit('/', 1)[1]
    def join(p, code, name, color, avatar):
        p.goto(f'{BASE}/room/{code}'); p.get_by_label('Your name').fill(name)
        p.get_by_role('radio', name=f'Avatar {avatar}').click()
        p.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        p.get_by_role('button', name='Join room').click(); p.wait_for_selector('[data-testid=room-code]')
        p.get_by_role('button', name='I’m ready').click()

    # Landing + setup
    for w, h, tag in ((390, 844, '390'), (320, 568, '320')):
        p = guest(w, h); p.goto(BASE); p.wait_for_timeout(1500); p.screenshot(path=f'{OUT}/50-landing-{tag}.png')
        check(f'landing {tag}: no horizontal scroll', not p.evaluate('document.documentElement.scrollWidth > innerWidth'))
    p = guest(); p.goto(f'{BASE}/new'); p.wait_for_timeout(500); p.screenshot(path=f'{OUT}/51-new.png')

    # Online 3-player game
    ana, ben, cat = guest(), guest(), guest(320, 568)
    code = create(ana, 'Ana', 'Red', '🦊')
    join(ben, code, 'Ben', 'Green', '🐸'); join(cat, code, 'Cat', 'Yellow', '🐥')
    expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000)
    ana.wait_for_timeout(300); ana.screenshot(path=f'{OUT}/52-lobby.png')
    ana.get_by_role('button', name='Start game').click()
    pages = [ana, ben, cat]
    for pg in pages: pg.wait_for_selector('[data-testid=dice]')
    settle(pages)
    check('header shows room and round', ana.get_by_test_id('game-subtitle').inner_text().upper() == f'{code} · ROUND 1')
    check('presence dots shown online', ana.locator('[data-player="green"] .bg-player-green').count() == 1)

    # Reactions: Ben reacts, everyone sees a bubble on Ben's card
    ben.get_by_role('button', name='Send a reaction').click()
    ben.wait_for_timeout(250); ben.screenshot(path=f'{OUT}/53-reaction-tray.png')
    check('reaction tray fits on screen', ben.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    ben.get_by_role('menuitem', name='React 🔥').click()
    for name, pg in (('Ana', ana), ('Cat', cat), ('Ben', ben)):
        soft(f'{name} sees Ben’s 🔥', lambda pg=pg: expect(pg.locator('[data-player="green"] [aria-label="Ben reacted 🔥"]')).to_be_visible(timeout=3000))
    ana.wait_for_timeout(200); ana.screenshot(path=f'{OUT}/54-reaction-bubble.png')
    soft('reaction bubble disappears', lambda: expect(ana.locator('[aria-label="Ben reacted 🔥"]')).to_have_count(0, timeout=4000))
    cat.get_by_role('button', name='Send a reaction').click(); cat.wait_for_timeout(250)
    check('tray fits 320px phone', cat.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    cat.screenshot(path=f'{OUT}/55-tray-320.png'); cat.keyboard.press('Escape')

    # Turn banner + your-turn chip: play until the turn changes
    seen_banner = False
    for _ in range(12):
        st = settle(pages)
        g = st[0]['game']
        actor = next(pg for pg, s in zip(pages, st) if s['my'] == g['turn']['color'])
        if g['turn']['phase'] == 'awaitingRoll': actor.get_by_test_id('dice').click()
        else:
            m = actor.eval_on_selector_all('[data-movable]', 'els => els.map(e => e.getAttribute("data-token"))')
            if m: actor.locator(f'[data-token="{m[0]}"] [data-hit]').click()
        for _ in range(30):
            if any(pg.get_by_test_id('turn-banner').count() for pg in pages):
                seen_banner = True; break
            time.sleep(0.05)
        if seen_banner:
            ana.screenshot(path=f'{OUT}/56-turn-banner-ana.png'); break
    check('turn banner appears when the turn passes', seen_banner)
    settle(pages); time.sleep(1.0)
    ben.screenshot(path=f'{OUT}/57-midgame-ben.png'); cat.screenshot(path=f'{OUT}/58-midgame-cat-320.png')
    for pg, tag in ((ben, 'Ben 390'), (cat, 'Cat 320')):
        dice = pg.get_by_test_id('dice').bounding_box(); vp = pg.viewport_size
        check(f'{tag}: dice ≥56px and on screen, no h-scroll', dice['width'] >= 56 and dice['y'] + dice['height'] <= vp['height'] and not pg.evaluate('document.documentElement.scrollWidth > innerWidth'))

    # Game-over sheet with voting (visual: put the client into a finished state using real data shapes)
    ana.evaluate("""() => {
      const online = window.__ludoOnline.getState(); const room = window.__ludoRoom.getState().room;
      const g = online.game; const home = { kind: 'home' };
      const players = g.players.map(p => p.color === 'red' ? { ...p, tokens: [home, home, home, home] } : { ...p, tokens: [home, { kind: 'track', progress: 30 }, { kind: 'yard' }, { kind: 'yard' }] });
      const finished = { ...g, players, winner: 'red', turn: { ...g.turn, phase: 'finished', dice: null } };
      window.__ludoOnline.setState({ game: finished, busy: null });
      const s = (r, c, h, x) => ({ rolls: r, sixes: c, captures: x, captured: 0, tokensHome: h, turnsSkipped: 0 });
      window.__ludoRoom.setState({ room: { ...room, status: 'finished', rematchVotes: [room.players[1].id],
        summary: { startedAt: Date.now() - 14 * 60000, endedAt: Date.now(), players: { red: s(40, 8, 4, 3), green: s(38, 6, 1, 1), yellow: s(37, 5, 1, 2) } } } });
    }""")
    ana.wait_for_selector('[data-testid=game-over]'); ana.wait_for_timeout(1200)
    ana.screenshot(path=f'{OUT}/59-game-over-vote.png')
    check('summary lists every player', ana.get_by_test_id('summary').locator('tbody tr').count() == 3)
    check('vote shows 1 of 3', '1 of 3 in' in ana.get_by_test_id('rematch-vote').inner_text())

    # Real end-to-end vote → rematch transition needs a finished game on the server; covered by server socket tests.
    # Local game-over sheet
    lp = guest(); lp.goto(f'{BASE}/play'); lp.get_by_role('radio', name='2').click(); lp.get_by_role('button', name='Start game').click()
    lp.wait_for_selector('[data-testid=dice]')
    lp.evaluate("""() => { const st = window.__ludo.getState(); const g = st.game; const home = { kind: 'home' };
      window.__ludo.setState({ game: { ...g, players: g.players.map(p => p.color === 'red' ? { ...p, tokens: [home, home, home, { kind: 'lane', step: 4 }] } : p) } });
      st.queueDice(2); }""")
    lp.get_by_test_id('dice').click(); lp.wait_for_selector('[data-testid=game-over]', timeout=8000); lp.wait_for_timeout(1300)
    lp.screenshot(path=f'{OUT}/60-local-game-over.png')
    check('local summary shows the winner with 4/4 home', '4/4' in lp.get_by_test_id('summary').locator('tbody tr').first.inner_text())
    lp.get_by_role('button', name='Rematch').click(); lp.wait_for_timeout(500)
    check('local rematch announces new game', 'New game' in lp.get_by_test_id('status').inner_text())

    check('no console errors', not errors, '; '.join(errors[:3]))
    browser.close()
print(f"\n{sum(r[1] for r in results)}/{len(results)} checks passed"); sys.exit(0 if all(r[1] for r in results) else 1)
