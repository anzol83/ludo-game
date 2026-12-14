"""Turn timer, Away status, "I'm back", forfeit and the all-Away end — real browsers, real server.

Run with a short clock so it finishes in a few minutes:

    TURN_TIMEOUT_MS=4000 FORFEIT_AFTER_MS=8000 npm run dev

(The 3 s animation grace and the 5 s Away skip are fixed.)
"""
import os, pathlib, re, sys, time
from playwright.sync_api import sync_playwright, expect

SITE = os.environ.get('E2E_SITE', 'http://localhost:5173')
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
TURN = 3 + 4  # grace + TURN_TIMEOUT_MS, seconds

results = []
def check(name, ok, detail=''):
    results.append(bool(ok)); print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)
def soft(name, fn):
    try: fn(); check(name, True)
    except Exception as e: check(name, False, str(e).splitlines()[0][:180])

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    errors = []
    def guest(name, w=390, h=844):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, is_mobile=True, has_touch=True)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
        page.on('console', lambda m: errors.append(f'{name}: {m.text}') if m.type == 'error' else None)
        return ctx, page

    def new_game():
        actx, ana = guest('ana'); bctx, ben = guest('ben')
        ana.goto(f'{SITE}/new'); ana.get_by_label('Your name').fill('Ana'); ana.get_by_role('button', name='Create room').click()
        ana.wait_for_selector('[data-testid=room-code]')
        link = ana.get_by_test_id('invite-link').input_value()
        ben.goto(link); ben.get_by_label('Your name').fill('Ben')
        ben.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name='Yellow', exact=True).click()
        ben.get_by_role('button', name='Join room').click(); ben.wait_for_selector('[data-testid=room-code]')
        ben.get_by_role('button', name='I’m ready').click()
        expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000)
        ana.get_by_role('button', name='Start game').click()
        for p in (ana, ben): p.wait_for_selector('[data-testid=dice]', timeout=8000)
        return (actx, ana), (bctx, ben)

    def step(page):
        """Takes one action on `page` if it's this player's move."""
        d = page.get_by_test_id('dice')
        if d.count() and not d.is_disabled():
            d.click(); return True
        mv = page.locator('[data-movable] [data-hit]')
        if mv.count():
            mv.first.click(force=True); return True
        return False

    def drive(page, until, timeout):
        """Plays for `page` (and only `page`) until `until()` holds."""
        end = time.time() + timeout
        while time.time() < end:
            if until(): return True
            step(page)
            time.sleep(0.3)
        return until()

    def seconds(page):
        t = page.get_by_test_id('turn-timer')
        return int(t.get_attribute('data-seconds')) if t.count() else None

    def presence(page, color):
        return page.locator(f'[data-player="{color}"]').get_attribute('data-presence')

    try:
        (actx, ana), (bctx, ben) = new_game()

        # ── Countdown: same clock for everyone, starts after the grace, counts down.
        soft('both players see a countdown for Ana’s turn', lambda: (expect(ana.get_by_test_id('turn-timer')).to_be_visible(timeout=6000), expect(ben.get_by_test_id('turn-timer')).to_be_visible(timeout=6000)))
        time.sleep(3.2)  # past the animation grace
        a1, b1 = seconds(ana), seconds(ben)
        check('both see the same remaining time (±1 s)', a1 is not None and b1 is not None and abs(a1 - b1) <= 1, f'{a1} vs {b1}')
        check('Ana sees it as her own clock', 'left' in (ana.get_by_test_id('turn-timer').get_attribute('aria-label') or ''))
        time.sleep(1.5)
        a2 = seconds(ana)
        check('the countdown runs', a1 is not None and a2 is not None and a2 < a1, f'{a1} → {a2}')
        ana.screenshot(path=f'{OUT}/96-timer-countdown.png')

        # ── Roll timeout: Ana does nothing; the server skips her turn.
        soft('Ana’s idle turn is skipped by the server when the clock runs out', lambda: expect(ben.get_by_test_id('status')).to_contain_text('Ana ran out of time — turn skipped', timeout=TURN * 1000 + 3000))
        soft('Ana is told too', lambda: expect(ana.get_by_test_id('status')).to_contain_text('You ran out of time', timeout=3000))
        check('a single missed turn is not Away', presence(ben, 'red') == 'online')

        # ── Three in a row → Away (Ben keeps playing his turns).
        became_away = drive(ben, lambda: ana.get_by_test_id('away-banner').count() > 0, timeout=TURN * 3 + 25)
        check('after three missed turns in a row Ana is marked Away', became_away)
        soft('Ana sees the “I’m back” banner', lambda: expect(ana.get_by_role('button', name='I’m back')).to_be_visible(timeout=3000))
        soft('Ben sees Ana as Away', lambda: expect(ben.locator('[data-player="red"]')).to_have_attribute('data-presence', 'away', timeout=5000))
        ana.screenshot(path=f'{OUT}/97-away-banner.png')

        # ── An Away player's turn is skipped after ~5 s.
        drive(ben, lambda: ben.locator('[data-testid=turn-timer][data-away]').count() > 0, timeout=20)
        t0 = time.time()
        soft('Ben sees Ana’s short Away countdown', lambda: expect(ben.locator('[data-testid=turn-timer][data-away]')).to_be_visible(timeout=3000))
        soft('the Away turn is skipped quickly', lambda: expect(ben.get_by_test_id('status')).to_contain_text('Ana is away — turn skipped', timeout=8000))
        check('…in about 5 s (not a full turn)', time.time() - t0 < 7.5, f'{time.time() - t0:.1f}s')

        # ── "I'm back".
        ana.get_by_role('button', name='I’m back').click()
        soft('the banner goes away', lambda: expect(ana.get_by_test_id('away-banner')).to_have_count(0, timeout=4000))
        soft('Ben sees Ana back', lambda: expect(ben.locator('[data-player="red"]')).to_have_attribute('data-presence', 'online', timeout=4000))

        # ── Forfeit: Ana drifts off again; once she has been Away long enough Ben may end the game.
        drive(ben, lambda: ana.get_by_test_id('away-banner').count() > 0, timeout=TURN * 3 + 30)
        soft('Ben is told he can end the game later', lambda: expect(ben.get_by_test_id('forfeit-offer')).to_contain_text('you can end the game in', timeout=5000))
        wait_text = ben.get_by_test_id('forfeit-offer').inner_text()
        m = re.search(r'in (\d+):(\d+)', wait_text)
        check('the forfeit wait shown matches the server’s (≤ 8 s here)', m is not None and int(m.group(1)) * 60 + int(m.group(2)) <= 8, wait_text)
        check('no forfeit button before the time is up', ben.get_by_role('button', name='End game — you win').count() == 0)
        check('the Away player is not offered a forfeit', ana.get_by_test_id('forfeit-offer').count() == 0)
        # Landscape phone with the timer and the offer on screen: nothing clipped.
        ben.set_viewport_size({'width': 844, 'height': 390}); time.sleep(0.6)
        box = ben.get_by_test_id('forfeit-offer').bounding_box()
        overflow = ben.evaluate('document.documentElement.scrollWidth') > 844
        check('landscape: the forfeit offer is on screen and nothing overflows sideways', box is not None and box['y'] + box['height'] <= 390 and not overflow, str(box))
        ben.screenshot(path=f'{OUT}/98-forfeit-landscape.png')
        soft('after the wait Ben can end the game', lambda: expect(ben.get_by_role('button', name='End game — you win')).to_be_visible(timeout=15000))
        ben.get_by_role('button', name='End game — you win').click()
        ben.get_by_role('button', name='End game', exact=True).click()
        soft('Ben wins by forfeit', lambda: expect(ben.get_by_test_id('end-reason')).to_contain_text('won by forfeit', timeout=8000))
        soft('Ana sees the same result', lambda: expect(ana.get_by_test_id('end-reason')).to_contain_text('You were away — won by forfeit', timeout=8000))
        ben.set_viewport_size({'width': 390, 'height': 844})
        ben.screenshot(path=f'{OUT}/99-forfeit-result.png')
        actx.close(); bctx.close()

        # ── Everyone Away: nobody plays at all; the game ends by itself, safely.
        (actx, ana), (bctx, ben) = new_game()
        soft('when everyone is Away the game ends', lambda: expect(ana.get_by_test_id('end-reason')).to_contain_text('Everyone was away', timeout=(TURN * 6 + 20) * 1000))
        soft('…for both players', lambda: expect(ben.get_by_test_id('end-reason')).to_contain_text('Everyone was away', timeout=5000))
        check('no countdown after the game ended', ana.get_by_test_id('turn-timer').count() == 0)
        actx.close(); bctx.close()
    finally:
        pass

    real = [e for e in errors if 'WebSocket' not in e]
    check('no console or page errors', not real, '; '.join(real[:3]))
    browser.close()

print(f'\n{sum(results)}/{len(results)} checks passed')
sys.exit(0 if all(results) else 1)
