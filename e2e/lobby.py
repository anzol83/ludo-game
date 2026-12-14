"""Multi-guest lobby checks against the real dev server (each browser context = one guest)."""
import re, sys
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
        check(name, False, str(e).splitlines()[0][:200])

with sync_playwright() as p:
    browser = p.chromium.launch()
    errors = []
    def guest(width=390, height=844):
        ctx = browser.new_context(viewport={'width': width, 'height': height}, device_scale_factor=2, has_touch=True)
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
        page = ctx.new_page()
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        return page

    def setup(page, name, avatar, color, submit):
        page.get_by_label('Your name').fill(name)
        page.get_by_role('radio', name=f'Avatar {avatar}').click()
        page.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        page.get_by_role('button', name=submit).click()

    # ── Landing
    ana = guest()
    ana.goto(BASE)
    ana.wait_for_timeout(2200)
    ana.screenshot(path=f'{OUT}/20-landing-mobile.png', full_page=True)
    check('landing headline', ana.get_by_role('heading', level=1).inner_text().startswith('Ludo night'))
    check('board preview renders 16 tokens', ana.locator('[data-token]').count() == 16)
    first = ana.locator('[data-token]').evaluate_all('els => els.map(e => e.getAttribute("transform") || getComputedStyle(e).transform).join("|")')
    ana.wait_for_timeout(2500)
    second = ana.locator('[data-token]').evaluate_all('els => els.map(e => e.getAttribute("transform") || getComputedStyle(e).transform).join("|")')
    check('board preview is playing (tokens moved)', first != second)

    # ── Host creates a room
    ana.get_by_role('button', name='Play with Friends').first.click()
    ana.wait_for_url('**/new')
    ana.get_by_role('button', name='Create room').click()
    check('empty name is rejected', ana.get_by_text('Name is required').is_visible())
    setup(ana, 'Ana', '🐼', 'Blue', 'Create room')
    ana.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$'))
    code = ana.url.rsplit('/', 1)[1]
    ana.wait_for_selector('[data-testid=room-code]')
    check('lobby shows room code', ana.get_by_test_id('room-code').get_attribute('aria-label').replace(' ', '').endswith(code))
    check('invite link points at the room', ana.get_by_test_id('invite-link').input_value() == f'{BASE}/room/{code}')
    check('host alone: 1/4, start disabled', ana.get_by_test_id('player-count').inner_text() == '1/4' and ana.get_by_role('button', name='Start game').is_disabled())
    check('waiting hint shown', 'at least one friend' in ana.get_by_test_id('lobby-hint').inner_text())
    ana.get_by_role('button', name='Copy link').click()
    soft('copy shows confirmation', lambda: expect(ana.get_by_text('Copied!')).to_be_visible(timeout=2000))
    check('clipboard holds invite link', ana.evaluate('navigator.clipboard.readText()') == f'{BASE}/room/{code}')
    ana.wait_for_timeout(400)
    ana.screenshot(path=f'{OUT}/21-lobby-alone.png', full_page=True)

    # ── Guest joins from the link
    ben = guest()
    ben.goto(f'{BASE}/room/{code.lower()}')
    ben.wait_for_selector('text=Join Ana’s game')
    check('lowercase link normalised', ben.url.endswith(f'/room/{code}'))
    blue = ben.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name='Blue, taken by Ana')
    check('host colour shown as taken on join screen', blue.is_disabled())
    ben.screenshot(path=f'{OUT}/22-join.png', full_page=True)
    setup(ben, 'Ben', '🦁', 'Green', 'Join room')
    ben.wait_for_selector('[data-testid=room-code]')
    soft('host sees Ben appear live', lambda: expect(ana.locator('[data-seat="Ben"]')).to_be_visible(timeout=3000))
    check('guest sees 2/4', ben.get_by_test_id('player-count').inner_text() == '2/4')
    check('host indicated', 'Host' in ben.locator('[data-seat="Ana"]').inner_text())

    # ── Colours
    lobby_colors = lambda pg: pg.get_by_role('radiogroup', name='Your colour')
    check('cannot pick a taken colour', lobby_colors(ben).get_by_role('radio', name='Blue, taken by Ana').is_disabled())
    lobby_colors(ben).get_by_role('radio', name='Yellow', exact=True).click()
    soft('host sees Ben switch to yellow', lambda: expect(ana.locator('[data-seat="Ben"]')).to_contain_text('Yellow', timeout=3000))
    check('Ben’s old colour freed for host', lobby_colors(ana).get_by_role('radio', name='Green', exact=True).is_enabled())

    # ── Ready + start gating
    check('start disabled until guests ready', ana.get_by_role('button', name='Start game').is_disabled() and 'Waiting for Ben' in ana.get_by_test_id('lobby-hint').inner_text())
    ben.get_by_role('button', name='I’m ready').click()
    soft('host sees Ben ready', lambda: expect(ana.locator('[data-seat="Ben"]')).to_contain_text('Ready', timeout=3000))
    soft('start enabled when all ready', lambda: expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=3000))

    # ── Fill the room; fifth guest bounced
    cat = guest(); cat.goto(f'{BASE}/room/{code}'); cat.wait_for_selector('text=Join Ana’s game'); setup(cat, 'Cat', '🐙', 'Red', 'Join room'); cat.wait_for_selector('[data-testid=room-code]')
    dev = guest(); dev.goto(f'{BASE}/room/{code}'); dev.wait_for_selector('text=Join Ana’s game')
    check('only one colour left for 4th guest', dev.get_by_role('radiogroup', name='Preferred colour').locator('button:enabled').count() == 1)
    setup(dev, 'Dev', '🐯', 'Green', 'Join room'); dev.wait_for_selector('[data-testid=room-code]')
    soft('host sees 4/4', lambda: expect(ana.get_by_test_id('player-count')).to_have_text('4/4', timeout=3000))
    check('new joiner un-readies start (Cat, Dev not ready)', ana.get_by_role('button', name='Start game').is_disabled())
    ana.screenshot(path=f'{OUT}/23-lobby-full.png', full_page=True)
    eve = guest(); eve.goto(f'{BASE}/room/{code}')
    soft('fifth guest sees room full', lambda: expect(eve.get_by_text('This room is full')).to_be_visible(timeout=4000))
    eve.screenshot(path=f'{OUT}/24-full.png')

    # ── Invalid / unknown links
    eve.goto(f'{BASE}/room/abc'); soft('malformed link message', lambda: expect(eve.get_by_text('That link looks off')).to_be_visible(timeout=3000))
    eve.goto(f'{BASE}/room/ZZZZZZ'); soft('unknown room message', lambda: expect(eve.get_by_text('Room not found')).to_be_visible(timeout=4000))
    eve.screenshot(path=f'{OUT}/25-not-found.png')

    # ── Refresh keeps your seat
    ben.reload(); ben.wait_for_selector('[data-testid=room-code]')
    check('refresh resumes same seat (still 4/4, still ready)', ben.get_by_test_id('player-count').inner_text() == '4/4' and 'Ready' in ben.locator('[data-seat="Ben"]').inner_text() and '(you)' in ben.locator('[data-seat="Ben"]').inner_text())

    # ── Leaving
    dev.get_by_role('button', name='Leave room').click(); dev.get_by_role('button', name='Leave', exact=True).click()
    dev.wait_for_url(BASE + '/')
    soft('others see Dev leave', lambda: expect(ana.get_by_test_id('player-count')).to_have_text('3/4', timeout=3000))

    # ── Join via the landing-page sheet (paste a link)
    dev.get_by_role('button', name='Join a Room').first.click()
    dev.get_by_test_id('join-code').fill(f'come play {BASE}/room/{code.lower()} !')
    dev.get_by_role('button', name='Join', exact=True).click()
    soft('join sheet accepts a pasted link', lambda: expect(dev.get_by_text('Join Ana’s game')).to_be_visible(timeout=4000))

    # ── Start
    cat.get_by_role('button', name='I’m ready').click()
    soft('start enabled once everyone ready', lambda: expect(ana.get_by_role('button', name='Start game')).to_be_enabled(timeout=3000))
    ana.get_by_role('button', name='Start game').click()
    for name, pg in (('host', ana), ('Ben', ben), ('Cat', cat)):
        soft(f'{name} sees the live game board', lambda pg=pg: expect(pg.get_by_test_id('dice')).to_be_visible(timeout=4000))
    ben.screenshot(path=f'{OUT}/26-started.png', full_page=True)
    dev.reload()
    soft('late visitor told game already started', lambda: expect(dev.get_by_text('Game already started')).to_be_visible(timeout=4000))

    # ── Host hand-over in a new room
    h = guest(); h.goto(f'{BASE}/new'); setup(h, 'Hana', '🦊', 'Red', 'Create room'); h.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$'))
    code2 = h.url.rsplit('/', 1)[1]
    g = guest(); g.goto(f'{BASE}/room/{code2}'); g.wait_for_selector('text=Join Hana’s game'); setup(g, 'Gus', '🐸', 'Green', 'Join room'); g.wait_for_selector('[data-testid=room-code]')
    h.get_by_role('button', name='Leave room').click(); h.get_by_role('button', name='Leave', exact=True).click()
    soft('host role passes to Gus', lambda: expect(g.get_by_role('button', name='Start game')).to_be_visible(timeout=3000))
    soft('Gus sees crown/Host label', lambda: expect(g.locator('[data-seat="Gus"]')).to_contain_text('Host', timeout=3000))
    g.screenshot(path=f'{OUT}/27-new-host.png', full_page=True)

    # ── Desktop landing + lobby
    desk = guest(1280, 820); desk.goto(BASE); desk.wait_for_timeout(1500); desk.screenshot(path=f'{OUT}/28-landing-desktop.png')
    overflow = desk.evaluate('document.documentElement.scrollWidth > innerWidth')
    small = guest(320, 568); small.goto(BASE); small.wait_for_timeout(800)
    check('no horizontal scroll on 320px or desktop landing', not overflow and not small.evaluate('document.documentElement.scrollWidth > innerWidth'))
    small.goto(f'{BASE}/room/{code2}'); small.wait_for_selector('text=Join Gus’s game')
    small.screenshot(path=f'{OUT}/29-join-320.png', full_page=True)

    real_errors = errors
    check('no console errors', not real_errors, '; '.join(real_errors[:3]))
    browser.close()

failed = [r for r in results if not r[1]]
print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
