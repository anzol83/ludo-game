"""Game screen layout across phone, tablet and desktop sizes (pass-and-play screen, real build).

* Portrait, tablets and small desktops: the geometry of the header, seats, board,
  dice and status must match layout-baseline.json — so layout changes are always
  deliberate. Record a new baseline with LAYOUT_RECORD=1 after an intended change.
* Side panel (phones held sideways, and wide desktop windows ≥ 1100 px): board
  beside the controls, nothing clipped, no scrolling, no horizontal overflow, a
  usable board and dice.

Run with `npm run dev` going (only the client is needed).
"""
import json, os, pathlib, sys, time
from playwright.sync_api import sync_playwright

SITE = os.environ.get('E2E_SITE', 'http://localhost:5173')
OUT = os.environ.get('E2E_SHOTS', '/tmp/ludo-e2e-shots'); pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
BASELINE = json.load(open(pathlib.Path(__file__).with_name('layout-baseline.json')))
LANDSCAPE = [(568, 320), (640, 360), (667, 375), (740, 360), (812, 375), (844, 390), (896, 414), (932, 430), (1280, 800), (1440, 900), (1920, 1080)]
RECORD = os.environ.get('LAYOUT_RECORD') == '1'
JS = """() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
  return {
    header: r(document.querySelector('header')),
    board: r(document.querySelector('svg[role="group"][aria-label^="Ludo board"]')),
    dice: r(document.querySelector('[data-testid=dice]')),
    status: r(document.querySelector('[data-testid=status]')),
    statusText: r(document.querySelector('[data-testid=status] p')),
    seats: Object.fromEntries([...document.querySelectorAll('[data-player]')].map((e) => [e.getAttribute('data-player'), r(e)])),
    scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
  };
}"""

results = []
def check(name, ok, detail=''):
    results.append(bool(ok)); print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''), flush=True)

def inside(box, w, h):
    return box and box[0] >= 0 and box[1] >= 0 and box[0] + box[2] <= w + 1 and box[1] + box[3] <= h + 1

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    def screen(w, h):
        ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, reduced_motion='reduce', is_mobile=w < 1000, has_touch=w < 1000)
        page = ctx.new_page()
        page.goto(f'{SITE}/play')
        page.get_by_role('button', name='Start game').click()
        page.wait_for_selector('[data-testid=dice]')
        time.sleep(2.2)
        return ctx, page

    recorded = {}
    for key, expected in BASELINE.items():
        w, h = map(int, key.split('x'))
        ctx, page = screen(w, h)
        got = page.evaluate(JS)
        if RECORD:
            recorded[key] = {k: got[k] for k in ('header', 'board', 'dice', 'status', 'seats')}
            expected = recorded[key]
        same = all(got[k] == expected[k] for k in ('header', 'board', 'dice', 'status', 'seats'))
        diff = {k: (expected[k], got[k]) for k in ('header', 'board', 'dice', 'status') if got[k] != expected[k]}
        check(f'{key}: layout identical to the baseline', same, str(diff)[:200])
        ctx.close()

    if RECORD:
        pathlib.Path(__file__).with_name('layout-baseline.json').write_text(json.dumps(recorded, indent=2) + '\n')
        print('recorded a new layout baseline')

    for w, h in LANDSCAPE:
        ctx, page = screen(w, h)
        got = page.evaluate(JS)
        board, dice, status = got['board'], got['dice'], got['statusText']
        portrait_board = min(w - 24, h - 240)  # what the one-column layout could give it
        check(f'{w}x{h}: no horizontal overflow', got['scrollW'] <= w, f"{got['scrollW']}")
        check(f'{w}x{h}: no vertical scrolling needed', got['scrollH'] <= h, f"{got['scrollH']}")
        check(f'{w}x{h}: dice fully visible and ≥ 44 px', inside(dice, w, h) and dice[2] >= 44, str(dice))
        check(f'{w}x{h}: status line fully visible', inside(status, w, h), str(status))
        check(f'{w}x{h}: every seat card fully visible', all(inside(s, w, h) for s in got['seats'].values()))
        check(f'{w}x{h}: board fully visible and at least 2/3 of the screen height', inside(board, w, h) and board[3] >= h * 0.66, f'{board[3]}px (one-column layout: {portrait_board}px)')
        mid_gap = abs((board[1] + board[3] / 2) - ((got['header'][1] + got['header'][3]) + (h - got['header'][1] - got['header'][3]) / 2))
        check(f'{w}x{h}: board centred in the space below the header', mid_gap <= 16, f'{mid_gap:.0f}px off')
        check(f'{w}x{h}: board left, controls right (no overlap)', all(s[0] >= board[0] + board[2] for s in got['seats'].values()) and dice[0] >= board[0] + board[2])
        page.screenshot(path=f'{OUT}/95-landscape-{w}x{h}.png')
        ctx.close()
    browser.close()

print(f'\n{sum(results)}/{len(results)} checks passed')
sys.exit(0 if all(results) else 1)
