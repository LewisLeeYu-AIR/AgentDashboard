# -*- coding: utf-8 -*-
"""Generate AgentDashboard gauge reference images (clean + annotated).

Follows docs/03-\u524d\u7aef\u8bbe\u8ba1\u89c4\u8303.md v2.0:
- angle(p) = 135 + 270*p (SVG clockwise positive); 0 at lower-left, 50 at top,
  100 at lower-right. The bottom 90 deg stays empty for the center readout.
- concentric radii: chrome R120 / face R117 / progress band R110 (width 9,
  segmented every 5%) / major ticks R101-92 / minor ticks R101-97 /
  numerals R70 / needle 0-84 / hub R8
- single progress band outside the tick ring (the v1.x dual-arc design is gone)
- tokens from section 2 (v2.0 dark palette)

NOTE: the shipped visual baseline is the pair of light/dark reference images
supplied by the user (docs/03 section 11). This script renders the *annotated
geometry spec* of that design.
"""
import math

# ---------- tokens (docs/03 section 2, v2.0 dark palette) ----------
BG_VOID = "#04121D"
BG_PANEL = "#07151E"
BG_ELEVATED = "#0C2432"
DIAL_FACE_1 = "#0A1A26"
DIAL_FACE_2 = "#04101A"
TICK_MAJOR = "#CFE3EF"
TICK_MINOR = "#6F8FA3"
NUMERAL = "#E6F3FA"
CHROME_HI = "#EAF4FB"
CHROME_MID = "#9FB8C9"
CHROME_LO = "#44607A"
NEEDLE = "#FF7A2F"
NEEDLE_TIP = "#FFD3B0"
DANGER = "#FF2D43"
WARN = "#FFB020"
OK = "#22E08A"
LAMP_OFF = "#12303F"
LCD_BG = "#04141D"
LCD_FG = "#45E6D8"
TEXT_PRIMARY = "#E9F4FB"
TEXT_SECONDARY = "#8FA9BD"
TEXT_TERTIARY = "#5C7688"
ARC_NORMAL = "#1FE6EC"
ARC_WARNING = "#FFB020"
ARC_DANGER = "#FF6A2C"
ARC_TRACK = "#10303D"
ARC_SEGMENT = "#030E14"
ACCENT_CYAN = "#22D3EE"
ACCENT_AMBER = "#F5A623"
ACCENT_BLUE = "#4A9EFF"

FONT_NUM = "system-ui, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"
FONT_LCD = "'DSEG7 Classic', Consolas, monospace"
FONT_UI = "system-ui, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"

PAGE_W, PAGE_H = 1440, 900
POD_W, POD_H = 440, 430
POD_GAP = 24
PODS_Y = (PAGE_H - POD_H) // 2 - 60
PODS_X = [36, 500, 964]

CX_OFF, CY_TOP = 182, 44  # dial center offset inside pod
DIAL_R = 120
FACE_R = 117
BAND_R = 110
BAND_W = 9
TICK_OUTER, TICK_MAJOR_INNER, TICK_MINOR_INNER = 101, 92, 97
NUMERAL_R = 70
NEEDLE_L = 84
HUB_R = 8
DANGER_ZONE = 0.2

LEGEND_W = 480


def polar(cx, cy, r, deg):
    rad = math.radians(deg)
    return (cx + r * math.cos(rad), cy + r * math.sin(rad))


def angle(p):
    return 135 + 270 * p


def fmt(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def arc_path(cx, cy, r, p1, p2):
    a1, a2 = angle(p1), angle(p2)
    large = 1 if (a2 - a1) > 180 else 0
    x1, y1 = polar(cx, cy, r, a1)
    x2, y2 = polar(cx, cy, r, a2)
    return (f"M {fmt(x1)} {fmt(y1)} A {r} {r} 0 {large} 1 {fmt(x2)} {fmt(y2)}")


def needle_polygon(cx, cy, p):
    a = angle(p)
    rad = math.radians(a)
    dx, dy = math.cos(rad), math.sin(rad)
    px, py = -dy, dx  # perpendicular
    L = NEEDLE_L
    wr, wt = 2.9, 0.9
    pts = [
        (cx + px * wr, cy + py * wr),
        (cx + dx * L + px * wt, cy + dy * L + py * wt),
        (cx + dx * L - px * wt, cy + dy * L - py * wt),
        (cx - px * wr, cy - py * wr),
    ]
    return " ".join(f"{fmt(x)},{fmt(y)}" for x, y in pts)


# ---------- dial rendering ----------

def dial_ticks(cx, cy, alert=False):
    out = []
    for i in range(51):
        p = i / 50
        a = angle(p)
        danger = alert and p <= DANGER_ZONE
        if i % 5 == 0:
            x1, y1 = polar(cx, cy, TICK_OUTER, a)
            x2, y2 = polar(cx, cy, TICK_MAJOR_INNER, a)
            color = ARC_DANGER if danger else TICK_MAJOR
            out.append(f'<line x1="{fmt(x1)}" y1="{fmt(y1)}" x2="{fmt(x2)}" y2="{fmt(y2)}" stroke="{color}" stroke-width="2.1"/>')
        else:
            x1, y1 = polar(cx, cy, TICK_OUTER, a)
            x2, y2 = polar(cx, cy, TICK_MINOR_INNER, a)
            color = ARC_DANGER if danger else TICK_MINOR
            out.append(f'<line x1="{fmt(x1)}" y1="{fmt(y1)}" x2="{fmt(x2)}" y2="{fmt(y2)}" stroke="{color}" stroke-width="1" opacity="0.8"/>')
    return "\n      ".join(out)


def dial_numerals_ratio(cx, cy):
    out = []
    for j in range(11):
        p = j / 10
        x, y = polar(cx, cy, NUMERAL_R, angle(p))
        out.append(f'<text x="{fmt(x)}" y="{fmt(y)}" font-family="{FONT_NUM}" font-size="16" font-weight="600" fill="{NUMERAL}" text-anchor="middle" dominant-baseline="central" style="font-variant-numeric:tabular-nums">{j * 10}</text>')
    return "\n      ".join(out)


def dial_numerals_balance(cx, cy):
    # \u4f59\u989d\u578b\u53ea\u4fdd\u7559\u9876\u90e8\u300c\u00bd\u300d\uff1a\u5e95\u90e8 0 / REF \u4f1a\u4e0e\u4e2d\u5fc3\u8bfb\u6570\u6324\u5728\u4e00\u8d77\uff08docs/03 \u00a73.5\uff09
    out = []
    x, y = polar(cx, cy, NUMERAL_R, angle(0.5))
    out.append(f'<text x="{fmt(x)}" y="{fmt(y)}" font-family="{FONT_NUM}" font-size="16" font-weight="600" fill="{NUMERAL}" text-anchor="middle" dominant-baseline="central">\u00bd</text>')
    return "\n      ".join(out)


def render_dial(x, y, kind, p, p_time=None, pulse=False):
    """x,y = top-left of the 260x260 dial box; cx,cy = dial center."""
    cx, cy = x + 130, y + 130
    s = []
    s.append(f'<circle cx="{cx}" cy="{cy}" r="{FACE_R}" fill="url(#dialFace)"/>')
    s.append(f'<circle cx="{cx}" cy="{cy}" r="{DIAL_R}" fill="none" stroke="url(#chromeGrad)" stroke-width="1.6"/>')
    # progress band slot
    s.append(f'<path d="{arc_path(cx, cy, BAND_R, 0, 1)}" fill="none" stroke="{ARC_TRACK}" stroke-width="{BAND_W}" stroke-linecap="butt"/>')
    # quota band (single band; the v1.x time arc is gone)
    arc_color = ARC_DANGER if p <= DANGER_ZONE else ARC_NORMAL
    anim = ""
    if pulse:
        anim = f'<animate attributeName="opacity" values="1;0.55;1" dur="2s" repeatCount="indefinite"/>'
    s.append(f'<path d="{arc_path(cx, cy, BAND_R, 0, p)}" fill="none" stroke="{arc_color}" stroke-width="{BAND_W}" stroke-linecap="butt">{"opacity=\"0.8\"" if pulse else ""}{anim}</path>')
    # 5% segment seams, only inside the filled part
    seams = []
    for i in range(1, 20):
        sp = i / 20
        if sp >= p - 0.005:
            break
        a = angle(sp)
        x1, y1 = polar(cx, cy, BAND_R + BAND_W / 2, a)
        x2, y2 = polar(cx, cy, BAND_R - BAND_W / 2, a)
        seams.append(f'<line x1="{fmt(x1)}" y1="{fmt(y1)}" x2="{fmt(x2)}" y2="{fmt(y2)}" stroke="{ARC_SEGMENT}" stroke-width="1.6"/>')
    if seams:
        s.append("\n      ".join(seams))
    alert = p <= DANGER_ZONE
    s.append(dial_ticks(cx, cy, alert))
    if kind == "ratio":
        s.append(dial_numerals_ratio(cx, cy))
    else:
        s.append(dial_numerals_balance(cx, cy))
    # needle
    s.append(f'<polygon points="{needle_polygon(cx, cy, p)}" fill="{ARC_DANGER if alert else NEEDLE}"/>')
    # hub: sphere + specular glint
    s.append(f'<circle cx="{cx}" cy="{cy}" r="{HUB_R}" fill="url(#capGrad)"/>')
    s.append(f'<circle cx="{fmt(cx - 2.6)}" cy="{fmt(cy - 2.6)}" r="2.1" fill="#FFFFFF" fill-opacity="0.9"/>')
    return "\n      ".join(s)


def render_subdial(x, y, fuel):
    """x,y = top-left of the 72x220 vertical meter slot. fuel=None -> empty shell."""
    tube_x, tube_y, tube_w, tube_h = x + 4, y + 10, 7, 190
    s = []
    empty = fuel is None
    s.append(f'<rect x="{tube_x}" y="{tube_y}" width="{tube_w}" height="{tube_h}" rx="{tube_w / 2}" fill="{ARC_TRACK}"/>')
    if not empty:
        fh = tube_h * fuel
        s.append(f'<rect x="{tube_x}" y="{fmt(tube_y + tube_h - fh)}" width="{tube_w}" height="{fmt(fh)}" rx="{tube_w / 2}" fill="#8FD4EA"/>')
    lab_op = "0.5" if empty else "0.9"
    for label, ly in [("1", tube_y), ("\u00bd", tube_y + tube_h / 2), ("R", tube_y + tube_h)]:
        s.append(f'<line x1="{fmt(tube_x + tube_w + 8)}" y1="{fmt(ly)}" x2="{fmt(tube_x + tube_w + 15)}" y2="{fmt(ly)}" stroke="{TICK_MINOR}" stroke-width="1.2"/>')
        s.append(f'<text x="{fmt(tube_x + tube_w + 19)}" y="{fmt(ly)}" font-family="{FONT_NUM}" font-size="11" font-weight="600" fill="{TEXT_SECONDARY}" fill-opacity="{lab_op}" dominant-baseline="central">{label}</text>')
    return "\n      ".join(s)


LAMP_STYLE = {
    "off": f'fill="{LAMP_OFF}"',
    "amber": f'fill="{WARN}"',
    "danger": f'fill="{DANGER}"',
}


def render_pod(px, pod, py=None, scifi=False, pod_index=0):
    py = PODS_Y if py is None else py
    name = pod["name"]
    accent = pod.get("accent", ACCENT_CYAN)
    stale = pod.get("stale", False)
    s = []
    op = f' opacity="0.6"' if stale else ""
    s.append(f'<g{op}>')
    # panel
    if scifi:
        s.append(f'<path d="M {px + 12} {py} H {px + POD_W - 26} L {px + POD_W} {py + 26} V {py + POD_H - 12} L {px + POD_W - 12} {py + POD_H} H {px + 26} L {px} {py + POD_H - 26} V {py + 12} Z" fill="url(#podSci)" stroke="#294159" stroke-width="1"/>')
    else:
        s.append(f'<rect x="{px}" y="{py}" width="{POD_W}" height="{POD_H}" rx="12" fill="{BG_PANEL}" stroke="{LAMP_OFF}" stroke-width="1"/>')
    # nameplate row
    s.append(f'<text x="{px + 16}" y="{py + 27}" font-family="{FONT_NUM}" font-size="15" font-weight="600" fill="{TEXT_PRIMARY}" letter-spacing="0.6">{name}</text>')
    # identity accent bar (decorative only, never semantic) - docs/03 4.1
    s.append(f'<rect x="{px + 14}" y="{py}" width="{POD_W - 28}" height="2" fill="{accent}"/>')
    if scifi:
        s.append(f'<text x="{px + 154}" y="{py + 25}" font-family="{FONT_NUM}" font-size="9" fill="{TEXT_TERTIARY}" letter-spacing="1.4">// 0{pod_index + 1}</text>')
        s.append(f'<line x1="{px + 12}" y1="{py + 39}" x2="{px + POD_W - 12}" y2="{py + 39}" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.18"/>')
    s.append(f'<circle cx="{px + 396}" cy="{py + 22}" r="6" fill="{OK}"/>')
    s.append(f'<text x="{px + 406}" y="{py + 22}" font-family="{FONT_NUM}" font-size="10" font-weight="600" fill="{TEXT_SECONDARY}" letter-spacing="1" dominant-baseline="central">OK</text>')
    # main dial 260x260 at left, subdial 64x260 at right
    s.append(render_dial(px + 52, py + 40, pod["type"], pod["ratio"], pod.get("p_time"), pod.get("pulse", False)))
    s.append(render_subdial(px + 364, py + 40, pod.get("fuel")))
    # center readout (native unit drives the number, docs/03 principle 2)
    cx, cy = px + CX_OFF, py + CY_TOP + 130
    val, unit = pod["center"]
    fs = 33 if unit else 26
    s.append(f'<text x="{cx}" y="{cy + 48}" font-family="{FONT_NUM}" font-size="{fs}" font-weight="700" fill="{pod.get("value_color", TEXT_PRIMARY)}" text-anchor="middle" style="font-variant-numeric:tabular-nums">{val}<tspan font-size="16">{unit}</tspan></text>')
    s.append(f'<text x="{cx}" y="{cy + 69}" font-family="{FONT_UI}" font-size="11" fill="{TEXT_SECONDARY}" text-anchor="middle" letter-spacing="1">{pod["label"]}</text>')
    # status pill
    pill = pod.get("pill", ("NORMAL / \u6b63\u5e38", OK))
    pw = 20 + len(pill[0]) * 5.6
    s.append(f'<rect x="{px + 16}" y="{py + 48}" width="{fmt(pw)}" height="24" rx="4" fill="none" stroke="{pill[1]}" stroke-opacity="0.45"/>')
    s.append(f'<text x="{px + 26}" y="{py + 60}" font-family="{FONT_NUM}" font-size="10" font-weight="700" fill="{pill[1]}" dominant-baseline="central">{pill[0]}</text>')
    # LCD row
    ly = py + 300
    s.append(f'<rect x="{px}" y="{ly}" width="{POD_W}" height="60" fill="{LCD_BG}"/>')
    s.append(f'<text x="{px + 16}" y="{ly + 38}" font-family="{FONT_LCD}" font-size="22" fill="{LCD_FG}" dominant-baseline="central" style="font-variant-numeric:tabular-nums">{pod["lcd1"]}</text>')
    s.append(f'<text x="{px + 220}" y="{ly + 38}" font-family="{FONT_UI}" font-size="14" fill="{LCD_FG}" dominant-baseline="central">{pod["lcd2_label"]}</text>')
    s.append(f'<text x="{px + 288}" y="{ly + 38}" font-family="{FONT_LCD}" font-size="22" fill="{LCD_FG}" dominant-baseline="central" style="font-variant-numeric:tabular-nums">{pod["lcd2_val"]}</text>')
    # lamp strip: 4 lamps d10 gap16
    for i, st in enumerate(pod["lamps"]):
        lcx = px + 196 + 16 * i
        s.append(f'<circle cx="{lcx}" cy="{py + 380}" r="5" {LAMP_STYLE[st]}/>')
    if scifi:
        s.append(render_pod_scifi_details(px, py, cx, cy, pod_index))
    s.append('</g>')
    if stale:  # stale does not take over the identity accent (docs/03 4.1)
        s.append(f'<rect x="{px + 16}" y="{py + 48}" width="90" height="24" rx="4" fill="none" stroke="{TEXT_SECONDARY}" stroke-opacity="0.32"/>')
    return "\n      ".join(s)


# ---------- pod scenario data (覆盖式剧本) ----------
PODS = [
    dict(name="Claude Code", type="ratio", ratio=0.72, p_time=None,
         center=("72", "%"), label="5H \u5269\u4f59",
         lcd1="00:49 m", lcd2_label="\u672c\u7a97\u53e3", lcd2_val="42.1 k",
         lamps=["amber", "off", "off", "off"], fuel=0.55,
         accent=ACCENT_CYAN, pill=("NORMAL / \u6b63\u5e38", OK)),
    dict(name="Codex", type="ratio", ratio=0.18, p_time=None,
         center=("18", "%"), label="5H \u5269\u4f59", value_color=ARC_DANGER,
         lcd1="00:12 m", lcd2_label="\u672c\u7a97\u53e3", lcd2_val="8.4 k",
         lamps=["off", "danger", "off", "off"], fuel=0.05, pulse=True,
         accent=ACCENT_AMBER, pill=("LOW QUOTA / \u4f59\u91cf\u4e0d\u8db3", WARN)),
    dict(name="Z Code", type="balance", ratio=0.61, p_time=None,
         center=("\u00a5 12.40", ""), label="\u76f8\u5bf9\u9608\u503c",
         lcd1="\u00a5 12.40", lcd2_label="\u76f8\u5bf9\u9608\u503c", lcd2_val="5",
         lamps=["off", "off", "off", "off"], fuel=None,
         accent=ACCENT_BLUE, pill=("NORMAL / \u6b63\u5e38", OK)),
]

DEFS = f"""<defs>
    <linearGradient id="chromeGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{CHROME_HI}"/>
      <stop offset="0.5" stop-color="{CHROME_MID}"/>
      <stop offset="1" stop-color="{CHROME_LO}"/>
    </linearGradient>
    <radialGradient id="dialFace" cx="0.5" cy="0.42" r="0.75">
      <stop offset="0" stop-color="{DIAL_FACE_1}"/>
      <stop offset="1" stop-color="{DIAL_FACE_2}"/>
    </radialGradient>
    <radialGradient id="capGrad" cx="0.4" cy="0.35" r="0.9">
      <stop offset="0" stop-color="{CHROME_HI}"/>
      <stop offset="0.6" stop-color="{CHROME_MID}"/>
      <stop offset="1" stop-color="#2A3342"/>
    </radialGradient>
  </defs>"""


def render_dashboard(offset_x=0):
    parts = []
    for px, pod in zip(PODS_X, PODS):
        parts.append(render_pod(px + offset_x, pod))
    return "\n    ".join(parts)


# ---------- annotated legend ----------

def esc(t):
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


CHIPS = [
    (BG_VOID, "#04121D 底色"), (BG_PANEL, "#07151E 面板"),
    (TEXT_PRIMARY, "#E9F4FB 主文字"), (TEXT_SECONDARY, "#8FA9BD 次文字"),
    (TICK_MAJOR, "#CFE3EF 刻度"), (ARC_NORMAL, "#1FE6EC 常态弧"),
    (NEEDLE, "#FF7A2F 指针"), (ARC_DANGER, "#FF6A2C 余量不足弧"),
    (DANGER, "#FF2D43 需人工介入"), (WARN, "#FFB020 警告"),
    (OK, "#22E08A 正常·健康"), (LCD_FG, "#45E6D8 LCD"),
    (ACCENT_CYAN, "#22D3EE 身份色·Claude"), (ACCENT_AMBER, "#F5A623 身份色·Codex"),
    (ACCENT_BLUE, "#4A9EFF 身份色·Z Code"),
]

NOTES = [
    ["\u94ed\u724c\u884c 46px\uff1aagent \u540d 15px/600 + \u53f3\u4fa7\u5065\u5eb7\u706f \u25cf OK\uff1b",
     "\u9876\u90e8 2px \u8eab\u4efd\u5f3a\u8c03\u6761\uff08\u9752/\u7425\u73c0/\u84dd\uff09\u4ec5\u88c5\u9970\uff0c\u4e0d\u627f\u8f7d\u8bed\u4e49"],
    ["\u8868\u76d8 270\u00b0 \u6574\u5706\uff1aangle(p)=135+270p\uff0c0 \u5728\u5de6\u4e0b\u300150 \u5728\u9876\u3001",
     "100 \u5728\u53f3\u4e0b\uff1b\u5e95\u90e8 90\u00b0 \u7559\u7ed9\u4e2d\u5fc3\u8bfb\u6570"],
    ["\u8fdb\u5ea6\u5e26 R110\u3001\u5bbd 9\uff0c\u4f4d\u4e8e\u523b\u5ea6\u73af\u4e4b\u5916\uff08\u5916\u5708\u80fd\u91cf\u5e26\uff09\uff0c",
     "\u6309 5% \u5206\u6bb5\uff1b\u5e38\u6001 #1FE6EC\uff0c\u4f59\u91cf\u4e0d\u8db3 #FF6A2C"],
    ["\u523b\u5ea6\uff1a\u4e3b 11 \u6761 + \u6b21 40 \u6761\uff1b\u6570\u5b57 R70 16px\uff1b",
     "\u6307\u9488 0\u219284 \u9525\u5f62\uff0c\u8f74\u6ee1 R8 \u5e26\u9ad8\u5149"],
    ["\u4fa7\u8bfb\u6570 pod \u53f3\u4e0a\u89d2\uff1a\u6570\u503c 20px/700 + \u53e3\u5f84\u6807\u7b7e\uff1b",
     "\u4e0b\u65b9\u7ad6\u6761\u91cf\u5c3a 72\u00d7220\uff0c\u586b\u5145\u81ea\u5e95\u90e8\u5411\u4e0a\uff0c\u523b\u5ea6 1/\u00bd/R"],
    ["LCD 56px \u4e24\u6bb5\uff1a\u5012\u8ba1\u65f6 DSEG7 21px #45E6D8\uff0c\u53e3\u5f84\u6807\u6ce8",
     "\uff08\u672c\u7a97\u53e3/\u4eca\u65e5/\u672c\u5468\uff09\u4e0d\u53ef\u7701\u7565"],
    ["\u72b6\u6001\u80f6\u56ca\uff1aNORMAL / \u6b63\u5e38\u3001LOW QUOTA / \u4f59\u91cf\u4e0d\u8db3\u3001",
     "STALE DATA / \u6570\u636e\u9648\u65e7\uff1bLOW QUOTA \u7528\u7425\u73c0\uff0c\u7eaf\u7ea2\u7559\u7ed9\u9700\u767b\u5f55/\u79bb\u7ebf"],
    ["\u5e95\u90e8\u56fe\u4f8b\uff1a\u5355\u6761\u5e26\u6846\u4e09\u680f\uff0c\u5927\u53f7\u5706\u5f62/\u4e09\u89d2\u56fe\u6807 +",
     "\u4e2d\u82f1\u6587\u6807\u9898 + \u4e00\u53e5\u8bf4\u660e"],
    ["\u5e03\u5c40\uff1a\u4e09\u5217 minmax(0,1fr) \u4e0a\u9650 452 \u5bbd\uff0cpod \u95f4\u8ddd 22\uff0c",
     "\u9875\u8fb9\u8ddd 32\uff1b1440\u00d7900 \u4e09 pod \u65e0\u6eda\u52a8\uff08\u9a8c\u6536\u9879 A1\uff09"],
    ["BalanceDial \u4f59\u989d\u578b\uff08Z Code\uff09\uff1a\u6307\u9488 = value/threshold",
     "\uff08clamp 0\u20131\uff09\uff1b\u523b\u5ea6\u6570\u5b57\u53ea\u7559\u9876\u90e8\u300c\u00bd\u300d\uff1b",
     "LCD \u5fc5\u987b\u6807\u6ce8\u300c\u76f8\u5bf9\u9608\u503c\u300d"],
    ["\u4e3b\u9898\u4e24\u5957\uff1a\u6df1\u8272\u9ed8\u8ba4\uff0c\u6d45\u8272\u7ecf prefers-color-scheme",
     "\u540c\u540d\u8986\u76d6\uff0c\u7cfb\u7edf\u5207\u6362\u65f6\u5b9e\u65f6\u6362\u80a4\uff0c\u65e0 JS"],
]


def render_legend(x0):
    s = []
    s.append(f'<rect x="{x0}" y="0" width="{LEGEND_W}" height="{PAGE_H}" fill="{BG_PANEL}"/>')
    s.append(f'<line x1="{x0}" y1="0" x2="{x0}" y2="{PAGE_H}" stroke="{LAMP_OFF}" stroke-width="1.5"/>')
    tx = x0 + 26
    y = 50
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="17" font-weight="600" fill="{TEXT_PRIMARY}">AgentDashboard 表盘参考图 · 标注</text>')
    y += 24
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="12" fill="{TEXT_SECONDARY}">依据 docs/03-前端设计规范 v1.1 · 数值为示意数据</text>')
    y += 20
    s.append(f'<line x1="{tx}" y1="{y}" x2="{x0 + LEGEND_W - 26}" y2="{y}" stroke="{LAMP_OFF}" stroke-width="1"/>')
    y += 26
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="13" font-weight="600" fill="{TICK_MAJOR}">全局风格</text>')
    y += 22
    col_w = (LEGEND_W - 52) / 2
    for i, (color, label) in enumerate(CHIPS):
        cxx = tx + (i % 2) * col_w
        cyy = y + (i // 2) * 24
        s.append(f'<rect x="{fmt(cxx)}" y="{fmt(cyy - 10)}" width="14" height="14" rx="3" fill="{color}" stroke="{LAMP_OFF}"/>')
        s.append(f'<text x="{fmt(cxx + 20)}" y="{fmt(cyy)}" font-family="{FONT_UI}" font-size="11.5" fill="{TEXT_SECONDARY}" dominant-baseline="central">{esc(label)}</text>')
    y += (len(CHIPS) + 1) // 2 * 24 + 6
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="11.5" fill="{TEXT_SECONDARY}">数字 Rajdhani ｜ LCD DSEG7 ｜ 中文 微软雅黑 UI</text>')
    y += 20
    s.append(f'<line x1="{tx}" y1="{y}" x2="{x0 + LEGEND_W - 26}" y2="{y}" stroke="{LAMP_OFF}" stroke-width="1"/>')
    y += 26
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="13" font-weight="600" fill="{TICK_MAJOR}">图注</text>')
    y += 24
    for i, lines in enumerate(NOTES, 1):
        s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="12" font-weight="600" fill="{WARN}">{i}</text>')
        for j, ln in enumerate(lines):
            weight = "" if j == 0 else ""
            s.append(f'<text x="{tx + 18}" y="{y}" font-family="{FONT_UI}" font-size="12" fill="{TEXT_SECONDARY}">{esc(ln)}</text>')
            y += 18
        y += 8
    return "\n    ".join(s)


# callout dots: (num, dot_x, dot_y, target_x, target_y)
DOTS = [
    (1, 72, 236, 72, 256),      # nameplate
    (2, 340, 336, 314, 354),    # quota arc (Claude)
    (3, 204, 292, 236, 316),    # time arc (Claude)
    (4, 352, 434, 318, 438),    # ticks/numerals (Claude)
    (5, 536, 470, 570, 443),    # danger zone (Codex)
    (6, 896, 268, 896, 294),    # fuel bar (Codex)
    (7, 100, 538, 100, 554),    # LCD (Claude)
    (8, 334, 630, 290, 630),    # lamp strip (Claude)
    (9, 1256, 434, 1214, 462),  # BalanceDial REF (Z Code)
    (10, 1184, 236, 1184, 254), # stale top line (Z Code)
]


def render_callouts():
    s = []
    for num, dx, dy, txx, tyy in DOTS:
        s.append(f'<line x1="{dx}" y1="{dy}" x2="{txx}" y2="{tyy}" stroke="{WARN}" stroke-width="1"/>')
        s.append(f'<circle cx="{dx}" cy="{dy}" r="9" fill="{WARN}"/>')
        s.append(f'<text x="{dx}" y="{dy}" font-family="{FONT_NUM}" font-size="11" font-weight="700" fill="{BG_VOID}" text-anchor="middle" dominant-baseline="central">{num}</text>')
    return "\n    ".join(s)


# ---------- assemble ----------

def build_svg(annotated):
    w = PAGE_W + (LEGEND_W if annotated else 0)
    head = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{PAGE_H}" viewBox="0 0 {w} {PAGE_H}" font-variant-numeric="tabular-nums">'
    body = [f'<rect width="{w}" height="{PAGE_H}" fill="{BG_VOID}"/>', DEFS]
    body.append(render_dashboard())
    if annotated:
        body.append(render_legend(PAGE_W))
        body.append(render_callouts())
    return head + "\n  " + "\n  ".join(body) + "\n</svg>\n"


from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
OUT = (ROOT / "assets" / "reference").resolve()
OUT.mkdir(parents=True, exist_ok=True)

def write_reference(name: str, text: str) -> None:
    """只在 reference 目录内落盘；包含性校验后再写。"""
    path = (OUT / name).resolve()
    if not path.is_relative_to(OUT):
        raise ValueError("reference path escapes output directory")
    path.write_text(text, encoding="utf-8")
    print("wrote", path)

for name, ann in [("dashboard-reference-clean.svg", False),
                  ("dashboard-reference-annotated.svg", True)]:
    write_reference(name, build_svg(ann))


# =====================================================================
# Sci-fi enhancement variant. The semantic dial and pod data stay intact;
# all additions live in background, frame, or peripheral detail layers.
# =====================================================================
import hashlib

SCIFI_PODS_Y = 200


def _dust(seed: int, index: int) -> float:
    """装饰性尘埃的确定性取值：sha256 哈希流替代随机模块，输出稳定可复现。"""
    digest = hashlib.sha256(f"{seed}:{index}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / float(1 << 64)


def render_pod_scifi_details(px, py, cx, cy, pod_index):
    s = []
    # Fine calibration rail: deliberately outside the chrome ring and faint,
    # so it cannot be mistaken for quota/time data.
    for i in range(20):
        p1 = i / 20 + 0.004
        p2 = (i + 1) / 20 - 0.004
        color = TICK_MAJOR if i % 5 == 0 else TICK_MINOR
        opacity = 0.38 if i % 5 == 0 else 0.2
        s.append(f'<path d="{arc_path(cx, cy, 126, p1, p2)}" fill="none" stroke="{color}" stroke-width="1" opacity="{opacity}"/>')
    # Angular corner brackets.
    brackets = [
        (px + 8, py + 20, px + 8, py + 8, px + 24, py + 8),
        (px + POD_W - 34, py + 8, px + POD_W - 8, py + 8, px + POD_W - 8, py + 34),
        (px + 8, py + POD_H - 34, px + 8, py + POD_H - 8, px + 24, py + POD_H - 8),
        (px + POD_W - 34, py + POD_H - 8, px + POD_W - 8, py + POD_H - 8, px + POD_W - 8, py + POD_H - 34),
    ]
    for x1, y1, x2, y2, x3, y3 in brackets:
        s.append(f'<path d="M {x1} {y1} L {x2} {y2} L {x3} {y3}" fill="none" stroke="{TICK_MAJOR}" stroke-width="1.4" opacity="0.65"/>')
    # Small frame fasteners and technical identifiers.
    for fx, fy in [(px + 18, py + 52), (px + POD_W - 18, py + 52), (px + 18, py + POD_H - 52), (px + POD_W - 18, py + POD_H - 52)]:
        s.append(f'<circle cx="{fx}" cy="{fy}" r="1.4" fill="{TICK_MINOR}" opacity="0.5"/>')
    s.append(f'<text x="{px + 18}" y="{py + 286}" font-family="{FONT_NUM}" font-size="7.5" fill="{TEXT_TERTIARY}" letter-spacing="1.2">Q-LINK / 05H</text>')
    s.append(f'<text x="{px + POD_W - 18}" y="{py + 286}" font-family="{FONT_NUM}" font-size="7.5" fill="{TEXT_TERTIARY}" text-anchor="end" letter-spacing="1.2">CH-{pod_index + 1:02d}</text>')
    # LCD scanlines and side registration marks.
    for j in range(5):
        yy = py + 310 + j * 10
        s.append(f'<line x1="{px + 14}" y1="{yy}" x2="{px + POD_W - 14}" y2="{yy}" stroke="{LCD_FG}" stroke-width="0.5" opacity="0.055"/>')
    for yy in [py + 316, py + 330, py + 344]:
        s.append(f'<line x1="{px + 6}" y1="{yy}" x2="{px + 10}" y2="{yy}" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.5"/>')
        s.append(f'<line x1="{px + POD_W - 10}" y1="{yy}" x2="{px + POD_W - 6}" y2="{yy}" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.5"/>')
    return "\n      ".join(s)


def render_scifi_background():
    s = ['<rect width="1440" height="900" fill="url(#spaceBg)"/>']
    # Sparse ambient data dust, kept behind every content layer.
    for i in range(92):
        x = 18 + _dust(1, i) * (1422 - 18)
        y = 105 + _dust(2, i) * (820 - 105)
        r = [0.45, 0.55, 0.7, 0.9, 1.15][int(_dust(3, i) * 5) % 5]
        color = TICK_MAJOR if i % 7 == 0 else TICK_MINOR
        opacity = 0.08 + _dust(4, i) * (0.3 - 0.08)
        s.append(f'<circle cx="{fmt(x)}" cy="{fmt(y)}" r="{r}" fill="{color}" opacity="{fmt(opacity)}"/>')
    # A few larger registration stars, not a starfield wallpaper.
    for x, y in [(84, 142), (1350, 156), (52, 690), (1380, 644), (718, 114)]:
        s.append(f'<circle cx="{x}" cy="{y}" r="1.6" fill="{TICK_MAJOR}" opacity="0.38"/>')
        s.append(f'<line x1="{x - 5}" y1="{y}" x2="{x + 5}" y2="{y}" stroke="{TICK_MINOR}" stroke-width="0.6" opacity="0.28"/>')
        s.append(f'<line x1="{x}" y1="{y - 5}" x2="{x}" y2="{y + 5}" stroke="{TICK_MINOR}" stroke-width="0.6" opacity="0.28"/>')
    # Perspective floor grid: low contrast, no motion implied in the PNG.
    for x in range(-240, 1681, 160):
        s.append(f'<line x1="720" y1="590" x2="{x}" y2="900" stroke="{TICK_MINOR}" stroke-width="0.7" opacity="0.075"/>')
    for y in [640, 686, 738, 798, 866]:
        s.append(f'<line x1="0" y1="{y}" x2="1440" y2="{y}" stroke="{TICK_MINOR}" stroke-width="0.7" opacity="0.075"/>')
    # Edge circuitry, deliberately outside the reading column.
    s.append(f'<path d="M 0 168 H 22 V 226 H 46 M 0 246 H 12 V 304 H 30 M 1440 196 H 1418 V 254 H 1394 M 1440 282 H 1428 V 340 H 1410" fill="none" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.18"/>')
    return "\n    ".join(s)


def render_scifi_header():
    s = []
    s.append(f'<line x1="36" y1="103" x2="1404" y2="103" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.24"/>')
    s.append(f'<line x1="36" y1="103" x2="164" y2="103" stroke="{TICK_MAJOR}" stroke-width="2" opacity="0.7"/>')
    # Brand emblem: orbital dial + hex containment.
    s.append(f'<path d="M 58 34 L 76 44 V 64 L 58 74 L 40 64 V 44 Z" fill="{BG_PANEL}" stroke="{TICK_MINOR}" stroke-width="1.2"/>')
    s.append(f'<path d="M 47 59 A 13 13 0 1 1 69 59" fill="none" stroke="{TICK_MAJOR}" stroke-width="1.6"/>')
    s.append(f'<line x1="58" y1="54" x2="65" y2="47" stroke="{NEEDLE}" stroke-width="1.8"/>')
    s.append(f'<circle cx="58" cy="54" r="2" fill="{NEEDLE}"/>')
    s.append(f'<text x="92" y="43" font-family="{FONT_NUM}" font-size="9" font-weight="600" fill="{TEXT_SECONDARY}" letter-spacing="2.8">LOCAL QUOTA MONITOR</text>')
    s.append(f'<text x="92" y="67" font-family="{FONT_UI}" font-size="20" font-weight="500" fill="{TEXT_PRIMARY}" letter-spacing="1.2">Agent 额度仪表台</text>')
    s.append(f'<text x="356" y="66" font-family="{FONT_NUM}" font-size="8" fill="{TEXT_TERTIARY}" letter-spacing="1.5">SYS // 03 NODES</text>')
    # Right-side status and controls, matching DashboardShell.tsx.
    s.append(f'<rect x="1042" y="38" width="116" height="34" rx="4" fill="{BG_PANEL}" stroke="#24364A"/>')
    s.append(f'<circle cx="1058" cy="55" r="3" fill="{OK}" opacity="0.85"/>')
    s.append(f'<text x="1068" y="56" font-family="{FONT_UI}" font-size="10" fill="{TEXT_SECONDARY}" dominant-baseline="central">CORE 已连接</text>')
    s.append(f'<rect x="1170" y="38" width="36" height="34" rx="4" fill="{BG_ELEVATED}" stroke="#29374A"/>')
    s.append(f'<circle cx="1188" cy="55" r="6" fill="none" stroke="{TEXT_SECONDARY}" stroke-width="1.3"/>')
    s.append(f'<circle cx="1188" cy="55" r="2" fill="none" stroke="{TEXT_SECONDARY}" stroke-width="1.3"/>')
    for a in range(0, 360, 45):
        x1, y1 = polar(1188, 55, 7, a)
        x2, y2 = polar(1188, 55, 9, a)
        s.append(f'<line x1="{fmt(x1)}" y1="{fmt(y1)}" x2="{fmt(x2)}" y2="{fmt(y2)}" stroke="{TEXT_SECONDARY}" stroke-width="1.4"/>')
    s.append(f'<rect x="1218" y="38" width="92" height="34" rx="4" fill="{BG_ELEVATED}" stroke="{TICK_MINOR}" stroke-opacity="0.65"/>')
    s.append(f'<path d="M 1246 49 A 7 7 0 1 0 1247 60 M 1246 49 V 44 M 1246 49 H 1251" fill="none" stroke="{TICK_MAJOR}" stroke-width="1.3" stroke-linecap="round"/>')
    s.append(f'<text x="1260" y="56" font-family="{FONT_UI}" font-size="11" fill="{TEXT_PRIMARY}" dominant-baseline="central">刷新</text>')
    s.append(f'<text x="1404" y="56" font-family="{FONT_NUM}" font-size="9" fill="{TEXT_TERTIARY}" text-anchor="end" letter-spacing="1">v1.1</text>')
    return "\n    ".join(s)


def render_scifi_bus_and_footer():
    s = []
    # A quiet local-bus motif connects the three independent pods without
    # introducing a forbidden aggregate quota number.
    s.append(f'<line x1="218" y1="704" x2="1146" y2="704" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.2"/>')
    for x in [218, 682, 1146]:
        s.append(f'<line x1="{x}" y1="600" x2="{x}" y2="692" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.14"/>')
        s.append(f'<rect x="{x - 3}" y="701" width="6" height="6" transform="rotate(45 {x} 704)" fill="{BG_VOID}" stroke="{TICK_MINOR}" stroke-width="1" opacity="0.65"/>')
    s.append(f'<rect x="592" y="694" width="180" height="20" fill="{BG_VOID}"/>')
    s.append(f'<text x="682" y="705" font-family="{FONT_NUM}" font-size="8" fill="{TEXT_TERTIARY}" text-anchor="middle" dominant-baseline="central" letter-spacing="1.4">LOCAL EVENT BUS · 60S</text>')
    s.append(f'<text x="720" y="746" font-family="{FONT_UI}" font-size="9" fill="{TEXT_TERTIARY}" text-anchor="middle" letter-spacing="1">三路独立采样 · 禁止跨 agent 额度聚合</text>')
    # Footer.
    s.append(f'<line x1="36" y1="820" x2="1404" y2="820" stroke="{LAMP_OFF}" stroke-width="1"/>')
    s.append(f'<circle cx="44" cy="850" r="2.5" fill="{TICK_MINOR}"/>')
    s.append(f'<text x="54" y="851" font-family="{FONT_UI}" font-size="10" fill="{TEXT_SECONDARY}" dominant-baseline="central">60 秒自动刷新</text>')
    s.append(f'<text x="188" y="851" font-family="{FONT_UI}" font-size="10" fill="{TEXT_SECONDARY}" dominant-baseline="central">上次聚合 12:54</text>')
    s.append(f'<text x="1404" y="851" font-family="{FONT_UI}" font-size="10" fill="{TEXT_TERTIARY}" text-anchor="end" dominant-baseline="central">比例驱动指针 · 原生单位读数</text>')
    return "\n    ".join(s)


def render_scifi_dashboard():
    s = []
    for i, (px, pod) in enumerate(zip(PODS_X, PODS)):
        s.append(render_pod(px, pod, py=SCIFI_PODS_Y, scifi=True, pod_index=i))
    return "\n    ".join(s)


SCIFI_NOTES = [
    ["顶部 HUD：保留现有品牌、CORE 状态、设置与刷新；",
     "新增 1px 系统分割线与小号英文微字符，不增加信息层级"],
    ["背景数据尘：24–40 个微粒，透明度 ≤0.18，18–30s",
     "缓慢漂移；仅 z0 背景层，pointer-events:none，移动端关闭"],
    ["切角舱体 + 四角括号 + 紧固点：纯 CSS/SVG 静态层，",
     "以结构而非泛光制造科幻感；悬停仅提亮边框 120ms"],
    ["外围校准轨：R126、20 段、透明度 0.2–0.38，非数据弧；",
     "不与 R113 额度弧/R104 时间弧混用颜色与线宽"],
    ["读数安全区：表芯几何、72%/18%/¥18.40、指针与危险区",
     "完全不变；粒子、扫描线、视差均不得进入数字与刻度层"],
    ["刷新反馈：点击或自动刷新成功后，从按钮发出 12–18",
     "个短寿命粒子 + 1 条数据流；450–650ms，只播放一次"],
    ["LCD：仅加 5% 透明度静态扫描线；数字保持固定宽度，",
     "禁止滚动数字、故障抖动和持续闪烁，避免刷新时跳动"],
    ["灯带沿用原语义：危险 2s、临期 1.5s 脉动；不再叠加",
     "粒子爆炸或全屏红光，确保异常状态仍可三秒判断"],
    ["stale 仍是整体 0.6 + 顶部琥珀线；异常/离线时关闭",
     "装饰粒子，只保留必要的状态反馈与最后更新时间"],
    ["移动端单列：滚动仅做一次 180ms 淡入（位移 ≤4px），",
     "无鼠标跟随、无视差；reduced-motion 下全部动画归零"],
]


def render_scifi_legend(x0):
    s = []
    s.append(f'<rect x="{x0}" y="0" width="{LEGEND_W}" height="{PAGE_H}" fill="{BG_PANEL}"/>')
    s.append(f'<line x1="{x0}" y1="0" x2="{x0}" y2="{PAGE_H}" stroke="{TICK_MINOR}" stroke-opacity="0.35"/>')
    tx = x0 + 26
    y = 46
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="17" font-weight="600" fill="{TEXT_PRIMARY}">科幻增强版 · 视觉与动效标注</text>')
    y += 23
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="11.5" fill="{TEXT_SECONDARY}"> docs/03 v1.1 语义不变 · 粒子仅位于背景与框架层</text>')
    y += 19
    s.append(f'<line x1="{tx}" y1="{y}" x2="{x0 + LEGEND_W - 26}" y2="{y}" stroke="{LAMP_OFF}"/>')
    y += 24
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="12.5" font-weight="600" fill="{TICK_MAJOR}">层次规则  Z0 环境 → Z1 框架 → Z2 数据 → Z3 状态</text>')
    y += 20
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="11.5" fill="{TEXT_SECONDARY}">常态低亮度；发光仅用于正在变化与需要干预</text>')
    y += 24
    col_w = (LEGEND_W - 52) / 2
    for i, (color, label) in enumerate(CHIPS):
        cxx = tx + (i % 2) * col_w
        cyy = y + (i // 2) * 22
        s.append(f'<rect x="{fmt(cxx)}" y="{fmt(cyy - 9)}" width="12" height="12" rx="2" fill="{color}" stroke="{LAMP_OFF}"/>')
        s.append(f'<text x="{fmt(cxx + 18)}" y="{fmt(cyy)}" font-family="{FONT_UI}" font-size="10.5" fill="{TEXT_SECONDARY}" dominant-baseline="central">{esc(label)}</text>')
    y += (len(CHIPS) + 1) // 2 * 22 + 8
    s.append(f'<line x1="{tx}" y1="{y}" x2="{x0 + LEGEND_W - 26}" y2="{y}" stroke="{LAMP_OFF}"/>')
    y += 24
    s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="12.5" font-weight="600" fill="{TICK_MAJOR}">区域与交互图注</text>')
    y += 22
    for i, lines in enumerate(SCIFI_NOTES, 1):
        s.append(f'<text x="{tx}" y="{y}" font-family="{FONT_UI}" font-size="11.5" font-weight="600" fill="{WARN}">{i}</text>')
        for ln in lines:
            s.append(f'<text x="{tx + 18}" y="{y}" font-family="{FONT_UI}" font-size="11.5" fill="{TEXT_SECONDARY}">{esc(ln)}</text>')
            y += 17
        y += 6
    return "\n    ".join(s)


SCIFI_DOTS = [
    (1, 96, 24, 96, 38),
    (2, 54, 138, 84, 142),
    (3, 44, 188, 44, 208),
    (4, 346, 184, 334, 212),
    (5, 338, 390, 310, 420),
    (6, 1264, 24, 1264, 38),
    (7, 100, 626, 100, 552),
    (8, 334, 580, 290, 580),
    (9, 1184, 188, 1184, 202),
    (10, 720, 802, 720, 820),
]


def render_scifi_callouts():
    s = []
    for num, dx, dy, txx, tyy in SCIFI_DOTS:
        s.append(f'<line x1="{dx}" y1="{dy}" x2="{txx}" y2="{tyy}" stroke="{WARN}" stroke-width="1"/>')
        s.append(f'<circle cx="{dx}" cy="{dy}" r="9" fill="{WARN}"/>')
        s.append(f'<text x="{dx}" y="{dy}" font-family="{FONT_NUM}" font-size="11" font-weight="700" fill="{BG_VOID}" text-anchor="middle" dominant-baseline="central">{num}</text>')
    return "\n    ".join(s)


def build_scifi_svg(annotated):
    w = PAGE_W + (LEGEND_W if annotated else 0)
    extra_defs = f"""<defs>
    <radialGradient id="spaceBg" cx="0.5" cy="0.36" r="0.78">
      <stop offset="0" stop-color="#0B1628"/>
      <stop offset="0.46" stop-color="#07101D"/>
      <stop offset="1" stop-color="{BG_VOID}"/>
    </radialGradient>
    <linearGradient id="podSci" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#101C2D"/>
      <stop offset="0.42" stop-color="{BG_PANEL}"/>
      <stop offset="1" stop-color="#070D17"/>
    </linearGradient>
  </defs>"""
    body = [f'<rect width="{w}" height="{PAGE_H}" fill="{BG_VOID}"/>', extra_defs]
    body.append(render_scifi_background())
    body.append(render_scifi_header())
    body.append(render_scifi_bus_and_footer())
    body.append(render_scifi_dashboard())
    if annotated:
        body.append(render_scifi_legend(PAGE_W))
        body.append(render_scifi_callouts())
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{PAGE_H}" viewBox="0 0 {w} {PAGE_H}" font-variant-numeric="tabular-nums">\n  ' + "\n  ".join(body) + "\n</svg>\n"


for name, ann in [("dashboard-reference-scifi-clean.svg", False),
                  ("dashboard-reference-scifi-annotated.svg", True)]:
    write_reference(name, build_scifi_svg(ann))
