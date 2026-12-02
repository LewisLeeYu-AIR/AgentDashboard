"""glass.css 环境光 sheen 动画回归测试（v4.9）。

固化背景：v4.8 把动画调得「playState=running 但肉眼看不见」（±1.6% 位移 /
46s / 恒定 opacity，10 秒像素变化仅 0.62/255）。本测试用确定性方式验证
动画在**真实浏览器**里可见、F5 后重启、以及全停策略与明暗连续形变。

可见度判定：冻结页面其它动画，把 sheen 的 WAAPI currentTime 定点 seek 到
0 与 15000ms，比较两张截图的平均像素差。实测 v4.9 为 3.2（浅）/ 4.6（暗），
回退到 v4.8 参数为 0.0，隐藏 sheen 的噪声底为 0.0 —— 阈值 1.0 可清晰区分。

可选视觉回归测试，不阻塞 CI。前置 Python 依赖：
    pip install playwright pillow

用法：
    npm run test:glass-animation          # 自带 fixture，先构建再跑（推荐）
    python build/verification/glass_animation_qa.py
    AGENTDASH_BASE=http://127.0.0.1:8642 python build/verification/glass_animation_qa.py
    python build/verification/glass_animation_qa.py --self-test   # 负向自检
"""
import argparse
import json
import os
import subprocess
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
artifacts = Path(__file__).resolve().parent
# 默认沿用本仓既有的系统 Chrome 约定；路径不存在时回退到 Playwright 自带 chromium。
_CHROME_DEFAULT = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
CHROME = os.environ.get('CHROME_PATH') or (
    _CHROME_DEFAULT if Path(_CHROME_DEFAULT).exists() else None)
BASE_ENV = os.environ.get('AGENTDASH_BASE')
SIGNAL_MIN = 1.0          # 可见度绝对下限：v4.9 ≈ 3.2/4.6，v4.8 回归 < 1
SIGNAL_NOISE_RATIO = 5    # 信号须远大于隐藏 sheen 的噪声底（相对判据，不随主题/分辨率漂移）
SEEK_MS = 15000

FREEZE_JS = """() => { for (const a of document.getAnimations()) a.pause(); }"""
SEEK_JS = """(t) => {
  for (const a of document.getAnimations()) {
    if ((a.animationName || '').includes('sheen')) a.currentTime = t;
  }
}"""

# v4.8 的回归参数：用于 --self-test 证明本测试确实能抓住退化
REGRESS_CSS = """
.ambient-sheen::before{animation:sheen-wide-drift 46s steps(120,end) infinite alternate!important;opacity:.16!important}
.ambient-sheen::after{animation:sheen-narrow-drift 63s steps(120,end) infinite alternate!important;opacity:.07!important}
@keyframes sheen-wide-drift{from{transform:translate3d(-1.6%,-1%,0) scale(1.03)}to{transform:translate3d(1.6%,1%,0) scale(1.07)}}
@keyframes sheen-narrow-drift{from{transform:translate3d(1.2%,.8%,0) scale(1.05)}to{transform:translate3d(-1.2%,-.8%,0) scale(1.01)}}
"""


def mad(a: bytes, b: bytes) -> float:
    diff = ImageChops.difference(
        Image.open(BytesIO(a)).convert('RGB'), Image.open(BytesIO(b)).convert('RGB'))
    return round(sum(ImageStat.Stat(diff).mean) / 3, 3)


def anim_state(pg):
    return pg.evaluate("""() => {
      const s = document.querySelector('.ambient-sheen');
      if (!s) return null;
      const w = getComputedStyle(s, '::before'), n = getComputedStyle(s, '::after');
      const live = document.getAnimations()
        .filter(a => (a.animationName || '').includes('sheen'))
        .map(a => ({ name: a.animationName, state: a.playState, time: Math.round(a.currentTime || 0) }));
      return {
        ariaHidden: s.getAttribute('aria-hidden'),
        pe: getComputedStyle(s).pointerEvents, z: getComputedStyle(s).zIndex,
        wide: { name: w.animationName, dur: w.animationDuration, ease: w.animationTimingFunction,
                state: w.animationPlayState, opacity: w.opacity, transform: w.transform },
        narrow: { name: n.animationName, dur: n.animationDuration, ease: n.animationTimingFunction,
                  state: n.animationPlayState, opacity: n.opacity, transform: n.transform },
        live,
      };
    }""")


def seek_signal(pg, hide=False):
    """冻结其它动画，定点 seek sheen，返回 0→SEEK_MS 的像素差。"""
    pg.evaluate(FREEZE_JS)
    if hide:
        pg.evaluate("""() => { const s = document.querySelector('.ambient-sheen'); if (s) s.style.display = 'none'; }""")
    pg.evaluate(SEEK_JS, 0)
    pg.wait_for_timeout(90)
    a = pg.screenshot()
    pg.evaluate(SEEK_JS, SEEK_MS)
    pg.wait_for_timeout(90)
    b = pg.screenshot()
    if hide:
        pg.evaluate("""() => { const s = document.querySelector('.ambient-sheen'); if (s) s.style.display = ''; }""")
    return mad(a, b)


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


def run_theme(ctx, theme, base, errors):
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(f'{base}/overview', wait_until='networkidle')
    pg.locator('.agent-pod').first.wait_for()
    pg.wait_for_timeout(500)

    st = anim_state(pg)
    check(st is not None, f'[{theme}] .ambient-sheen 不存在（glass.css 未加载或构建过期）')
    check(st['ariaHidden'] == 'true', f'[{theme}] sheen 未标记 aria-hidden')
    check(st['pe'] == 'none', f'[{theme}] sheen 会拦截指针')
    check(st['z'] == '50', f'[{theme}] sheen z-index 应为 50（画在玻璃之上）')
    for layer in ('wide', 'narrow'):
        s = st[layer]
        check(s['name'] in ('sheen-wide-drift', 'sheen-narrow-drift'), f'[{theme}] {layer} 动画名异常: {s["name"]}')
        check(s['state'] == 'running', f'[{theme}] {layer} 未处于 running（可能被暂停类误伤）')
        check('steps' in s['ease'], f'[{theme}] {layer} 未用 steps 低频合成: {s["ease"]}')
        check(float(s['dur'].rstrip('s')) >= 20, f'[{theme}] {layer} 周期过短（不是极慢常驻）')
    check(len(st['live']) == 2 and all(a['state'] == 'running' for a in st['live']),
          f'[{theme}] WAAPI 中应有 2 个 running 的 sheen 动画，实际 {st["live"]}')

    # 核心回归断言：动画可见
    signal = seek_signal(pg)
    check(signal >= SIGNAL_MIN,
          f'[{theme}] 动画不可见：0→{SEEK_MS}ms 像素差仅 {signal}（阈值 {SIGNAL_MIN}；'
          f'v4.9 约 3.2/4.6，v4.8 回归为 0）')
    noise = seek_signal(pg, hide=True)
    check(signal >= noise * SIGNAL_NOISE_RATIO,
          f'[{theme}] 信号 {signal} 未显著高于噪声底 {noise}（像素差不是由 sheen 产生）')

    # F5 刷新后动画重启并继续推进
    pg.reload(wait_until='networkidle')
    pg.locator('.agent-pod').first.wait_for()
    pg.wait_for_timeout(400)
    st2 = anim_state(pg)
    check(st2 is not None and len(st2['live']) == 2, f'[{theme}] F5 后 sheen 动画丢失')
    check(all(a['state'] == 'running' for a in st2['live']), f'[{theme}] F5 后动画未重启')
    before = st2['wide']['transform']
    pg.wait_for_timeout(1500)
    after = anim_state(pg)['wide']['transform']
    check(before != after, f'[{theme}] F5 后 transform 未推进（动画停摆）')

    check(pg.evaluate('() => document.documentElement.scrollWidth - window.innerWidth') <= 0,
          f'[{theme}] 出现横向溢出')
    result = {'theme': theme, 'wide': st['wide']['dur'], 'narrow': st['narrow']['dur'],
              'ease': st['wide']['ease'], 'signal': signal, 'noise': noise,
              'f5_restart': True, 'overflow': 0}
    pg.close()
    return result


def run_policies(ctx, base):
    """全停策略 + 明暗连续形变（浅色上下文）。"""
    pg = ctx.new_page()
    pg.goto(f'{base}/overview', wait_until='networkidle')
    pg.locator('.agent-pod').first.wait_for()
    pg.wait_for_timeout(400)
    opacity = lambda: pg.evaluate("() => getComputedStyle(document.querySelector('.ambient-sheen'),'::before').opacity")

    # 主题连续形变：中间帧应介于两端之间
    a = opacity()
    pg.evaluate("() => document.documentElement.dataset.theme = 'dark'")
    pg.wait_for_timeout(180)
    mid = opacity()
    pg.wait_for_timeout(700)
    z = opacity()
    check(float(mid) != float(a) and float(mid) != float(z),
          f'明暗 opacity 硬切（{a}→{mid}→{z}），未连续形变')
    morph = [a, mid, z]

    # 设置浮层打开 → paused
    pg.goto(base + '/settings', wait_until='networkidle')
    pg.locator('.settings-window').wait_for()
    pg.wait_for_timeout(350)
    states = pg.evaluate("""() => [
      getComputedStyle(document.querySelector('.ambient-sheen'),'::before').animationPlayState,
      getComputedStyle(document.querySelector('.ambient-sheen'),'::after').animationPlayState]""")
    check(states == ['paused', 'paused'], f'设置浮层打开时未暂停: {states}')
    check(pg.evaluate("() => document.documentElement.classList.contains('is-settings-open')"),
          '未打上 is-settings-open')

    # 标签页隐藏 → paused
    hidden = pg.evaluate("""() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      return { cls: document.documentElement.classList.contains('is-page-hidden'),
               st: getComputedStyle(document.querySelector('.ambient-sheen'),'::before').animationPlayState };
    }""")
    check(hidden['cls'] and hidden['st'] == 'paused', f'页面隐藏时未暂停: {hidden}')
    pg.close()
    return {'theme_morph_opacity': morph, 'settings_paused': states, 'page_hidden': hidden}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--self-test', action='store_true', help='注入 v4.8 回归参数，验证本测试能抓到退化')
    args = ap.parse_args()

    server = None
    try:
        if BASE_ENV:
            base = BASE_ENV.rstrip('/')
        else:
            server = subprocess.Popen(
                ['node', str(artifacts / 'fixture.mjs')], cwd=root,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8',
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            base = json.loads(server.stdout.readline())['base'].rstrip('/')
        print(json.dumps({'base': base, 'chrome': CHROME, 'self_test': args.self_test}), flush=True)

        with sync_playwright() as p:
            launch = {'headless': True}
            if CHROME:
                launch['executable_path'] = CHROME
            browser = p.chromium.launch(**launch)
            errors = []
            results = []
            for theme in ('light', 'dark'):
                ctx = browser.new_context(viewport={'width': 1600, 'height': 1000},
                                          color_scheme=theme, reduced_motion='no-preference')
                results.append(run_theme(ctx, theme, base, errors))
                ctx.close()
                print(json.dumps({'animation': 'PASS', **results[-1]}, ensure_ascii=False), flush=True)

            # reduced-motion：动画应为 none
            ctx = browser.new_context(viewport={'width': 1600, 'height': 1000},
                                      color_scheme='light', reduced_motion='reduce')
            pg = ctx.new_page()
            pg.goto(f'{base}/overview', wait_until='networkidle')
            pg.locator('.agent-pod').first.wait_for()
            names = pg.evaluate("""() => [
              getComputedStyle(document.querySelector('.ambient-sheen'),'::before').animationName,
              getComputedStyle(document.querySelector('.ambient-sheen'),'::after').animationName]""")
            check(names == ['none', 'none'], f'reduced-motion 下动画未停用: {names}')
            pg.close()
            ctx.close()

            ctx = browser.new_context(viewport={'width': 1600, 'height': 1000},
                                      color_scheme='light', reduced_motion='no-preference')
            policies = run_policies(ctx, base)
            ctx.close()
            print(json.dumps({'policies': 'PASS', **policies}, ensure_ascii=False), flush=True)

            # 负向自检：注入 v4.8 参数后，可见度断言必须失败
            if args.self_test:
                ctx = browser.new_context(viewport={'width': 1600, 'height': 1000},
                                          color_scheme='light', reduced_motion='no-preference')
                pg = ctx.new_page()
                pg.goto(f'{base}/overview', wait_until='networkidle')
                pg.locator('.agent-pod').first.wait_for()
                pg.add_style_tag(content=REGRESS_CSS)
                pg.wait_for_timeout(200)
                pg.evaluate(FREEZE_JS)
                pg.evaluate(SEEK_JS, 0); pg.wait_for_timeout(90); s0 = pg.screenshot()
                pg.evaluate(SEEK_JS, SEEK_MS); pg.wait_for_timeout(90); s1 = pg.screenshot()
                sig = mad(s0, s1)
                healthy = results[0]['signal']  # 同主题 v4.9 的真实信号
                check(sig < SIGNAL_MIN and sig < healthy / 2,
                      f'负向自检失败：v4.8 回归参数产生 {sig} 的可见信号'
                      f'（应 < {SIGNAL_MIN} 且 < 健康值 {healthy} 的一半），测试敏感度不足')
                print(json.dumps({'self_test': 'PASS', 'regressed_signal': sig,
                                  'healthy_signal': healthy,
                                  'note': 'v4.8 参数会被可见度断言拦截'}, ensure_ascii=False), flush=True)
                ctx.close()

            browser.close()
        check(errors == [], f'页面 JS 报错: {errors}')
        print(json.dumps({'glass_animation_qa': 'PASS', 'themes': len(results),
                          'signal_min': SIGNAL_MIN, 'page_errors': errors}, ensure_ascii=False), flush=True)
    finally:
        if server:
            server.terminate()
            server.wait(timeout=10)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:  # 退出码非 0，便于 CI 拦截
        print(json.dumps({'glass_animation_qa': 'FAIL', 'error': str(exc)}, ensure_ascii=False), flush=True)
        sys.exit(1)
