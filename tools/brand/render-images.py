"""Renders client/public/og-image.jpg and the app icons.

Run with the dev server up (npm run dev), then: python3 tools/brand/render-images.py
Requires: playwright (chromium), pillow.
"""
from playwright.sync_api import sync_playwright
ROOT='/home/claude/ludo-social'
FR=f'file://{ROOT}/node_modules/@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2'
FRI=f'file://{ROOT}/node_modules/@fontsource-variable/fraunces/files/fraunces-latin-wght-italic.woff2'
NU=f'file://{ROOT}/node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2'
with sync_playwright() as pw:
    b=pw.chromium.launch()
    # 1) Real board from the running app (reduced motion → static opening position).
    p=b.new_page(viewport={'width':900,'height':900}, device_scale_factor=2, reduced_motion='reduce')
    p.goto('http://localhost:5173/'); p.wait_for_timeout(1500)
    p.get_by_text('Live demo').evaluate('e => e.style.display = "none"')
    board=p.locator('svg[aria-label^="Ludo board"]').first
    board.screenshot(path='/tmp/og/board.png', omit_background=True)
    # The standalone favicon uses literal colours (the in-app mark relies on CSS variables).
    svg=open(f'{ROOT}/client/public/favicon.svg').read().replace('<svg ', '<svg width="32" height="32" ', 1)
    # 2) Open Graph card, 1200×630.
    html=f'''<!doctype html><html><head><style>
    @font-face{{font-family:F;src:url({FR});font-weight:100 900}}
    @font-face{{font-family:F;font-style:italic;src:url({FRI});font-weight:100 900}}
    @font-face{{font-family:N;src:url({NU});font-weight:200 1000}}
    html,body{{margin:0;width:1200px;height:630px;background:#fbf6ee;overflow:hidden}}
    .wrap{{display:flex;align-items:center;height:100%;padding:0 72px;gap:40px;box-sizing:border-box}}
    .text{{flex:1;color:#2a221c}}
    .brand{{display:flex;align-items:center;gap:14px;font:600 36px F}}
    h1{{font:600 76px/1.0 F;letter-spacing:-1.5px;margin:34px 0 22px}}
    h1 em{{color:#a3291f}}
    p{{font:600 28px/1.35 N;color:#6b5e52;margin:0}}
    .chip{{display:inline-flex;gap:10px;align-items:center;margin-top:34px;padding:10px 20px;border-radius:999px;background:#2a221c;color:#fbf6ee;font:800 24px N}}
    .board{{width:470px;height:470px;transform:rotate(-3deg);background:#fffdf8;border-radius:30px;padding:14px;box-shadow:0 40px 70px -30px rgba(42,34,28,.5),0 0 0 2px #e6dccb}}
    .board img{{width:100%;height:100%}}
    .dots span{{display:inline-block;width:12px;height:12px;border-radius:99px;margin-right:4px}}
    </style></head><body><div class="wrap"><div class="text">
      <div class="brand"><span style="width:56px;height:56px;display:inline-block">{svg.replace('width="32"','width="56"').replace('height="32"','height="56"')}</span>Ludo Social</div>
      <h1>Ludo night,<br><em>wherever</em> your friends are.</h1>
      <p>Make a private room, share the link, play in the browser. No app, no sign-up.</p>
      <div class="chip"><span class="dots"><span style="background:#d9443a"></span><span style="background:#2e9466"></span><span style="background:#edae2e"></span><span style="background:#2f66c9"></span></span>Tap the link to join</div>
    </div><div class="board"><img src="file:///tmp/og/board.png"></div></div></body></html>'''
    open('/tmp/og/og.html','w').write(html)
    q=b.new_page(viewport={'width':1200,'height':630})
    q.goto('file:///tmp/og/og.html'); q.wait_for_timeout(600)
    q.screenshot(path='/tmp/og/og.png')
    from PIL import Image
    Image.open('/tmp/og/og.png').convert('RGB').save(f'{ROOT}/client/public/og-image.jpg', quality=86, optimize=True, progressive=True)
    # 3) App icons from the brand mark on the paper background.
    for size, name, pad in ((180,'apple-touch-icon.png',0.16),(192,'icon-192.png',0.16),(512,'icon-512.png',0.16),(512,'icon-maskable-512.png',0.26)):
        inner=int(size*(1-2*pad))
        icon=f'<html><body style="margin:0;width:{size}px;height:{size}px;background:#fbf6ee;display:grid;place-items:center">' \
             f'<div style="width:{inner}px;height:{inner}px">{svg.replace("width=\"32\"", f"width=\"{inner}\"").replace("height=\"32\"", f"height=\"{inner}\"")}</div></body></html>'
        r=b.new_page(viewport={'width':size,'height':size})
        r.set_content(icon); r.wait_for_timeout(700)  # let the mark's entrance animation finish
        r.screenshot(path=f'{ROOT}/client/public/{name}')
    b.close()
print('ok')
