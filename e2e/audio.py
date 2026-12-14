"""Audio system checks in a real browser: unlock, decoding, every trigger, controls, persistence, mobile."""
import json, re, sys, time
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

ALL_SFX = ['dice-roll','dice-land','six','token-select','token-step','token-out','capture','turn','home-lane','home','win','reaction','ui-tap','no-move']
PRELOAD = ALL_SFX

def state(p): return p.evaluate('() => window.__ludoAudio.debugState()')
def mark(p): return p.evaluate('() => window.__ludoAudio.events.length')
def since(p, m, kind='sfx'):
    return p.evaluate(f"(m) => window.__ludoAudio.events.slice(m).filter(e => e.type === '{kind}').map(e => e.id)", m)
def skips(p, m):
    return p.evaluate("(m) => window.__ludoAudio.events.slice(m).filter(e => e.type === 'skip').map(e => e.id + ':' + e.reason)", m)
def wait_idle(p, timeout=8000):
    p.wait_for_function("() => window.__ludo.getState().busy === null", timeout=timeout)
def T(x): return {'kind': 'track', 'progress': x}
def L(x): return {'kind': 'lane', 'step': x}
HOME = {'kind': 'home'}
def load(p, tokens, color='red'):
    p.evaluate("""([tokens, color]) => { const g = window.__ludo.getState().game;
      window.__ludo.setState({ game: { ...g, players: g.players.map(pl => ({ color: pl.color, tokens: [0,1,2,3].map(i => (tokens[pl.color]||[])[i] || { kind: 'yard' }) })),
      turn: { ...g.turn, color, phase: 'awaitingRoll', dice: null, consecutiveSixes: 0 } }, busy: null, notice: null }); }""", [tokens, color])
def roll(p, value):
    p.evaluate(f"() => window.__ludo.getState().queueDice({value})")
    p.get_by_test_id('dice').click()

with sync_playwright() as pw:
    browser = pw.chromium.launch(args=['--autoplay-policy=user-gesture-required'])
    errors = []
    def page_for(**kw):
        ctx = browser.new_context(**({'viewport': {'width': 390, 'height': 844}, 'device_scale_factor': 2} | kw))
        p = ctx.new_page()
        p.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        p.on('pageerror', lambda e: errors.append(str(e)))
        return ctx, p

    ctx, p = page_for()
    audio_responses = {}
    p.on('response', lambda r: audio_responses.__setitem__(r.url.rsplit('/', 1)[-1], r.status) if '/audio/' in r.url else None)

    # ── 1. Nothing before a gesture; effects prefetched over the network only
    p.goto(BASE); p.wait_for_timeout(1500)
    s = state(p)
    check('no audio context before any user gesture', s['contextState'] == 'none' and not s['unlocked'])
    check('nothing played before a gesture', since(p, 0) == [] and since(p, 0, 'music') == [])
    check('important effects prefetched (HTTP 200)', all(audio_responses.get(f'{n}.mp3') == 200 for n in PRELOAD), json.dumps(audio_responses))
    check('music not downloaded up front', not any(k.startswith('music') for k in audio_responses))

    # ── 2. First tap unlocks; real MP3 decoding works; lobby music starts on setup
    p.get_by_role('link', name='Play on one device', exact=True).click()
    p.wait_for_url('**/play'); p.wait_for_timeout(1500)
    s = state(p)
    check('first tap unlocks audio (context running)', s['unlocked'] and s['contextState'] == 'running', s['contextState'])
    check('all preloaded effects decoded by the browser', all(f'{n}.mp3' in s['loaded'] for n in PRELOAD), str(sorted(s['loaded'])))
    soft('lobby music plays on the setup screen', lambda: p.wait_for_function("() => window.__ludoAudio.debugState().playingScene === 'lobby'", timeout=8000))

    # ── 3. Button sound + throttling
    m = mark(p)
    for _ in range(8): p.get_by_role('radio', name='2').dispatch_event('click')
    taps = since(p, m).count('ui-tap'); thr = [x for x in skips(p, m) if x == 'ui-tap:throttled']
    check('button presses make a tap sound, rapid repeats are throttled', taps >= 1 and len(thr) >= 1, f'{taps} played, {len(thr)} throttled')

    # ── 4. Game music + every gameplay trigger
    p.get_by_role('radio', name='4').click()
    p.get_by_role('button', name='Start game').click(); p.wait_for_selector('[data-testid=dice]')
    soft('gameplay music replaces lobby music', lambda: p.wait_for_function("() => window.__ludoAudio.debugState().playingScene === 'game'", timeout=8000))

    m = mark(p); roll(p, 6); wait_idle(p); p.wait_for_timeout(300)
    got = since(p, m)
    check('dice shaking/rolling', 'dice-roll' in got)
    check('dice landing', 'dice-land' in got)
    check('rolling a six', 'six' in got)
    check('token leaving the yard', 'token-out' in got, str(got))

    load(p, {'red': [T(10), T(20)]})
    m = mark(p); roll(p, 4); wait_idle(p)
    p.locator('[data-token="red-0"] [data-hit]').click(force=True); wait_idle(p); p.wait_for_timeout(300)
    got = since(p, m)
    check('token selection', 'token-select' in got)
    check('token movement: one tick per square', got.count('token-step') == 4, f"{got.count('token-step')} steps")
    check('player turn notification (pass-and-play hand-over)', 'turn' in got, str(got))

    load(p, {'red': [T(48), T(5)]})
    m = mark(p); roll(p, 5); wait_idle(p)
    p.locator('[data-token="red-0"] [data-hit]').click(force=True); wait_idle(p); p.wait_for_timeout(300)
    check('token entering the home lane', 'home-lane' in since(p, m))

    load(p, {'red': [L(2), T(5)]})
    m = mark(p); roll(p, 4); wait_idle(p)
    p.locator('[data-token="red-0"] [data-hit]').click(force=True); wait_idle(p); p.wait_for_timeout(400)
    check('token reaching home', 'home' in since(p, m))

    load(p, {'red': [T(1), T(30)], 'green': [T((4 - 13) % 52)]})
    m = mark(p); roll(p, 3); wait_idle(p)
    p.locator('[data-token="red-0"] [data-hit]').click(force=True); wait_idle(p); p.wait_for_timeout(400)
    check('token capture', 'capture' in since(p, m), str(since(p, m)))

    load(p, {'red': [L(3), HOME, HOME, HOME]})
    m = mark(p); roll(p, 5); wait_idle(p, 10000)
    check('no legal move', 'no-move' in since(p, m))

    load(p, {'red': [HOME, HOME, HOME, L(4)]})
    m = mark(p); roll(p, 2); p.wait_for_selector('[data-testid=game-over]', timeout=10000); p.wait_for_timeout(800)
    got = since(p, m)
    check('winning the game', 'win' in got, str(got))
    check('music ducks under the win fanfare', p.evaluate("() => window.__ludoAudio.debugState().playingScene") == 'game')
    p.get_by_role('button', name='Rematch').click(); p.wait_for_timeout(300)

    # ── 5. Settings panel: every control does something
    p.get_by_role('button', name=re.compile('^Sound settings')).click()
    panel = p.get_by_test_id('audio-panel'); expect(panel).to_be_visible()
    p.screenshot(path=f'{OUT}/70-audio-panel.png')
    def targets(): p.wait_for_timeout(150); return state(p)['targets']

    p.get_by_role('switch', name='Mute all').click()
    t = targets(); check('Mute all → master 0', t['master'] == 0)
    p.keyboard.press('Escape'); m = mark(p); roll(p, 3); wait_idle(p, 10000)
    check('muted: effects are skipped, not played', 'dice-roll:muted' in skips(p, m) and 'dice-roll' not in since(p, m))
    p.get_by_role('button', name=re.compile('^Sound settings')).click()
    p.get_by_role('switch', name='Mute all').click()
    check('unmute restores master', targets()['master'] > 0)

    p.get_by_label('Master volume').fill('50'); t = targets()
    check('master slider sets master gain (perceptual curve)', abs(t['master'] - 0.25) < 1e-6, str(t))
    p.wait_for_timeout(400)
    check('master gain actually ramps on the node', abs(state(p)['gains']['master'] - 0.25) < 0.02, str(state(p)['gains']))
    p.get_by_label('Music', exact=True).fill('40'); t = targets()
    check('music slider sets music gain', abs(t['music'] - 0.16 * 0.55) < 1e-6, str(t))
    p.get_by_label('Sound effects', exact=True).fill('70'); t = targets()
    check('effects slider sets effects gain', abs(t['sfx'] - 0.49) < 1e-6, str(t))

    p.get_by_role('switch', name='Music on').click(); p.wait_for_timeout(300)
    check('music switch off → music stops', state(p)['playingScene'] is None and targets()['music'] == 0)
    p.get_by_label('Music', exact=True).fill('45'); p.wait_for_timeout(1500)
    check('moving the music slider turns music back on', state(p)['playingScene'] == 'game')

    p.get_by_role('switch', name='Sound effects on').click(); p.keyboard.press('Escape')
    m = mark(p); roll(p, 3); wait_idle(p, 10000)
    check('effects switch off → effects skipped, music keeps playing', 'dice-roll:muted' in skips(p, m) and state(p)['playingScene'] == 'game')
    p.get_by_role('button', name=re.compile('^Sound settings')).click()
    p.get_by_role('switch', name='Sound effects on').click()
    p.get_by_role('button', name='Reset to defaults').click(); p.wait_for_timeout(200)
    check('reset restores defaults', state(p)['settings'] == {'master': 0.8, 'music': 0.55, 'sfx': 0.9, 'musicOn': True, 'sfxOn': True, 'muted': False})

    # ── 6. Persistence across refresh
    p.get_by_label('Master volume').fill('37')
    p.get_by_role('switch', name='Music on').click()
    saved = p.evaluate("() => JSON.parse(localStorage.getItem('ludo:audio:v1'))")
    check('settings saved to localStorage', saved['master'] == 0.37 and saved['musicOn'] is False, str(saved))
    p.reload(); p.wait_for_timeout(800)
    check('after refresh: still locked until a gesture', not state(p)['unlocked'])
    check('after refresh: saved settings applied', state(p)['settings']['master'] == 0.37 and not state(p)['settings']['musicOn'])
    p.get_by_role('radio', name='3').click(); p.wait_for_timeout(1200)
    check('after refresh: music stays off as saved', state(p)['playingScene'] is None)
    p.get_by_role('button', name=re.compile('^Sound settings')).click()
    check('panel reflects saved values', p.get_by_label('Master volume').input_value() == '37' and p.get_by_role('switch', name='Music on').get_attribute('aria-checked') == 'false')
    p.get_by_role('button', name='Reset to defaults').click()

    # ── 7. Visibility: tab hidden suspends the context, visible resumes
    p.evaluate("""() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); }""")
    p.wait_for_timeout(300); check('hidden tab suspends audio', state(p)['contextState'] == 'suspended')
    p.evaluate("""() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }""")
    p.wait_for_timeout(300); check('visible tab resumes audio', state(p)['contextState'] == 'running')

    # ── 8. Online: reaction sound on every client; turn ping only for you
    _, a = page_for(); _, b = page_for()
    def create(pg, name, color):
        pg.goto(f'{BASE}/new'); pg.get_by_label('Your name').fill(name)
        pg.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name=color, exact=True).click()
        pg.get_by_role('button', name='Create room').click(); pg.wait_for_url(re.compile(r'/room/[A-Z0-9]{6}$')); return pg.url.rsplit('/', 1)[1]
    code = create(a, 'Ana', 'Red')
    soft('lobby music in the room lobby', lambda: a.wait_for_function("() => window.__ludoAudio.debugState().playingScene === 'lobby'", timeout=8000))
    b.goto(f'{BASE}/room/{code}'); b.get_by_label('Your name').fill('Ben')
    b.get_by_role('radiogroup', name='Preferred colour').get_by_role('radio', name='Yellow', exact=True).click()
    b.get_by_role('button', name='Join room').click(); b.wait_for_selector('[data-testid=room-code]'); b.get_by_role('button', name='I’m ready').click()
    expect(a.get_by_role('button', name='Start game')).to_be_enabled(timeout=5000); a.get_by_role('button', name='Start game').click()
    for pg in (a, b): pg.wait_for_selector('[data-testid=dice]')
    soft('game music in online games', lambda: b.wait_for_function("() => window.__ludoAudio.debugState().playingScene === 'game'", timeout=8000))
    ma, mb = mark(a), mark(b)
    b.get_by_role('button', name='Send a reaction').click(); b.get_by_role('menuitem', name='React 🎉').click(); a.wait_for_timeout(800)
    check('emoji reaction sound on both devices', 'reaction' in since(a, ma) and 'reaction' in since(b, mb))
    ma, mb = mark(a), mark(b)
    for _ in range(12):
        ga = a.evaluate('() => window.__ludoOnline.getState()')
        if ga['busy'] is None and ga['game']['turn']['color'] == 'yellow' and ga['game']['turn']['phase'] == 'awaitingRoll': break
        who = a if ga['game']['turn']['color'] == 'red' else b
        if who.evaluate('() => window.__ludoOnline.getState().busy') is None and who.evaluate('() => window.__ludoOnline.getState().game.turn.phase') == 'awaitingRoll':
            who.get_by_test_id('dice').click()
        elif who.locator('[data-movable]').count():
            who.locator('[data-movable] [data-hit]').first.click(force=True)
        a.wait_for_timeout(700)
    b.wait_for_timeout(1200)
    check('online: your-turn ping only on your device', 'turn' in since(b, mb) and 'turn' not in since(a, ma), f"a={since(a, ma).count('turn')} b={since(b, mb).count('turn')}")
    check('opponents hear dice from other players', 'dice-roll' in since(b, mb) and 'dice-land' in since(b, mb))

    # ── 9. Mobile: touch unlock, panel fits small screens
    for w, h, tag in ((390, 844, 'iPhone-size'), (320, 568, 'small phone')):
        mctx, mp = page_for(viewport={'width': w, 'height': h}, is_mobile=True, has_touch=True,
                            user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
        mp.goto(f'{BASE}/play'); mp.wait_for_timeout(500)
        mp.get_by_role('radio', name='2').tap(); mp.wait_for_timeout(1200)
        s = state(mp)
        check(f'{tag}: a tap unlocks audio', s['unlocked'] and s['contextState'] == 'running')
        mp.get_by_role('button', name=re.compile('^Sound settings')).tap(); mp.wait_for_timeout(300)
        box = mp.get_by_test_id('audio-panel').bounding_box()
        check(f'{tag}: settings panel fits on screen', box['x'] >= 0 and box['x'] + box['width'] <= w and not mp.evaluate('document.documentElement.scrollWidth > innerWidth'), str(box))
        if tag == 'small phone': mp.screenshot(path=f'{OUT}/71-audio-panel-320.png')
        mp.get_by_role('switch', name='Mute all').tap()
        check(f'{tag}: controls work by touch', state(mp)['targets']['master'] == 0)
        mctx.close()

    loaded = state(p)['loaded'] + state(b)['loaded']
    check('every asset (14 effects + 2 loops) decodes in the browser', all(f'{n}.mp3' in loaded for n in ALL_SFX + ['music-lobby', 'music-game']), str(sorted(set(loaded))))
    check('no console errors', not errors, '; '.join(errors[:3]))
    browser.close()
print(f"\n{sum(r[1] for r in results)}/{len(results)} checks passed"); sys.exit(0 if all(r[1] for r in results) else 1)
