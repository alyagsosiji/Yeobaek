"""
여백 (Yeobaek) — 78장 아카이브 활판 타로 카드 이미지 생성기 (Pillow)
- assets/cards/{코드}.png (예: M00.png) 커스텀 이미지가 있으면 해당 이미지를 사용(역방향 시 180도 회전)
- 커스텀 이미지가 없으면 고서 활판 스타일의 540x840 PNG 카드 이미지를 자동 렌더링합니다.
- Pillow 또는 시스템 폰트가 미설치된 환경에서도 봇 기동이 중단되지 않도록 안전 폴백을 제공합니다.
"""

from __future__ import annotations

import io
import math
from pathlib import Path
from typing import Any

try:
    from PIL import Image, ImageDraw, ImageFont

    HAS_PIL = True
except ImportError:
    Image = None  # type: ignore[assignment]
    ImageDraw = None  # type: ignore[assignment]
    ImageFont = None  # type: ignore[assignment]
    HAS_PIL = False

BASE_DIR = Path(__file__).resolve().parent
CUSTOM_ASSETS_DIR = BASE_DIR / "assets" / "cards"

PAPER_BG = (251, 247, 238)
INK_DARK = (28, 25, 23)
INK_MUTED = (107, 101, 94)
INK_BORDER = (214, 206, 190)
COLOR_UPRIGHT = (20, 83, 45)    # 깊은 숲 잉크
COLOR_REVERSED = (120, 53, 15)  # 차분한 브론즈
COLOR_BRONZE = (166, 138, 100)

KR_FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/nanum/NanumMyeongjoBold.ttf",
    "/usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/unfonts-core/UnBatang.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
]

LATIN_FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf",
]

_DISCOVERED_FONTS: list[str] | None = None


def _discover_system_fonts() -> list[str]:
    global _DISCOVERED_FONTS
    if _DISCOVERED_FONTS is not None:
        return _DISCOVERED_FONTS
    found: list[str] = []
    fonts_root = Path("/usr/share/fonts")
    if fonts_root.exists():
        for ext in ("*.ttf", "*.otf", "*.ttc"):
            for p in fonts_root.rglob(ext):
                found.append(str(p))
    _DISCOVERED_FONTS = found
    return found


def _load_font(candidates: list[str], size: int, prefer_kr: bool = False) -> Any:
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                continue

    # 하드코딩 경로에 없으면 /usr/share/fonts 에서 자동 탐색
    discovered = _discover_system_fonts()
    if prefer_kr:
        prioritized = [
            p for p in discovered
            if any(k in p.lower() for k in ("nanum", "noto", "cjk", "batang", "gulim", "malgun", "unfonts"))
        ] + discovered
    else:
        prioritized = [
            p for p in discovered
            if any(k in p.lower() for k in ("serif", "dejavu", "liberation", "nanum"))
        ] + discovered

    for path in prioritized[:25]:
        try:
            return ImageFont.truetype(path, size=size)
        except Exception:
            continue

    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _draw_centered_text(
    draw: Any,
    x: int,
    y: int,
    text: str,
    font: Any,
    fill: tuple[int, int, int],
) -> None:
    # TrueType 및 기본 비트맵 폰트 모두에서 안전하게 중앙 정렬 렌더링
    bbox = draw.textbbox((0, 0), text, font=font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]
    draw.text((x - text_w / 2 - bbox[0], y - text_h / 2 - bbox[1]), text, fill=fill, font=font)


def _draw_emblem(canvas: Any, arcana: str, accent: tuple[int, int, int], is_reversed: bool) -> None:
    emblem = Image.new("RGBA", (320, 320), (0, 0, 0, 0))
    d = ImageDraw.Draw(emblem)
    cx, cy = 160, 160

    # 외곽 원형 프레임
    d.ellipse((18, 18, 302, 302), outline=(229, 223, 213, 255), width=2)
    d.ellipse((36, 36, 284, 284), outline=(*COLOR_BRONZE, 200), width=2)

    if arcana == "major":
        # 초승달과 펼쳐진 책
        d.ellipse((120, 58, 200, 138), fill=(*accent, 34), outline=(*accent, 255), width=3)
        d.ellipse((142, 54, 216, 130), fill=(*PAPER_BG, 255))
        d.rectangle((76, 174, 160, 236), outline=(*accent, 255), width=3)
        d.rectangle((160, 174, 244, 236), outline=(*accent, 255), width=3)
        d.line((92, 192, 146, 192), fill=(*COLOR_BRONZE, 255), width=2)
        d.line((92, 208, 146, 208), fill=(*COLOR_BRONZE, 255), width=2)
        d.line((174, 192, 228, 192), fill=(*COLOR_BRONZE, 255), width=2)
        d.line((174, 208, 228, 208), fill=(*COLOR_BRONZE, 255), width=2)
    elif arcana == "wands":
        # 식물 지팡이와 불꽃
        d.polygon([(160, 68), (222, 160), (160, 252), (98, 160)], outline=(*COLOR_BRONZE, 220), width=2)
        d.line((160, 74, 160, 266), fill=(*accent, 255), width=4)
        d.polygon([(160, 52), (176, 78), (160, 94), (144, 78)], fill=(*COLOR_BRONZE, 80), outline=(*accent, 255), width=2)
        d.line((160, 138, 122, 108), fill=(*accent, 255), width=3)
        d.line((160, 174, 198, 144), fill=(*accent, 255), width=3)
        d.line((160, 212, 126, 186), fill=(*accent, 255), width=3)
    elif arcana == "cups":
        # 성배와 물결
        d.pieslice((102, 76, 218, 192), start=0, end=180, fill=(*accent, 30), outline=(*accent, 255), width=3)
        d.line((102, 134, 218, 134), fill=(*accent, 255), width=3)
        d.line((160, 192, 160, 246), fill=(*accent, 255), width=4)
        d.line((118, 248, 202, 248), fill=(*accent, 255), width=4)
        d.arc((106, 86, 214, 120), start=190, end=350, fill=(*COLOR_BRONZE, 255), width=2)
    elif arcana == "swords":
        # 수직 검과 바람 궤적
        d.polygon([(160, 52), (172, 82), (168, 214), (152, 214), (148, 82)], fill=(*accent, 28), outline=(*accent, 255), width=3)
        d.line((160, 62, 160, 214), fill=(*COLOR_BRONZE, 255), width=2)
        d.line((112, 214, 208, 214), fill=(*accent, 255), width=4)
        d.line((160, 214, 160, 256), fill=(*accent, 255), width=4)
        d.ellipse((151, 256, 169, 274), outline=(*accent, 255), width=3)
    else:
        # 펜타클 (오각별이 새겨진 원판)
        d.ellipse((78, 78, 242, 242), fill=(*accent, 24), outline=(*accent, 255), width=3)
        d.ellipse((90, 90, 230, 230), outline=(*COLOR_BRONZE, 220), width=2)
        pts = []
        for idx in range(5):
            angle = math.radians(-90 + idx * 144)
            pts.append((cx + 68 * math.cos(angle), cy + 68 * math.sin(angle)))
        d.polygon(pts, outline=(*accent, 255), width=3)

    if is_reversed:
        emblem = emblem.rotate(180)

    canvas.paste(emblem, (110, 210), emblem)


def _try_custom_asset(card: dict[str, Any], is_reversed: bool) -> bytes | None:
    code = card.get("code", "")
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        asset_path = CUSTOM_ASSETS_DIR / f"{code}{ext}"
        if asset_path.exists():
            with Image.open(asset_path) as img:
                rendered = img.convert("RGB")
                if is_reversed:
                    rendered = rendered.rotate(180)
                buf = io.BytesIO()
                rendered.save(buf, format="PNG")
                return buf.getvalue()
    return None


def render_card_png_bytes(
    card: dict[str, Any],
    is_reversed: bool,
    position_label: str | None = None,
) -> bytes:
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    custom = _try_custom_asset(card, is_reversed)
    if custom is not None:
        return custom

    width, height = 540, 840
    accent = COLOR_REVERSED if is_reversed else COLOR_UPRIGHT
    orientation = card["reversed"] if is_reversed else card["upright"]
    direction_text = "역방향 · REVERSED" if is_reversed else "정방향 · UPRIGHT"

    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 이중 헤어라인 테두리
    draw.rectangle((24, 24, width - 24, height - 24), outline=accent, width=3)
    draw.rectangle((36, 36, width - 36, height - 36), outline=COLOR_BRONZE, width=1)

    for x, y in ((36, 36), (width - 36, 36), (36, height - 36), (width - 36, height - 36)):
        draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill=accent)

    font_numeral = _load_font(LATIN_FONT_CANDIDATES, 36, prefer_kr=False)
    font_sub = _load_font(KR_FONT_CANDIDATES, 18, prefer_kr=True)
    font_title_kr = _load_font(KR_FONT_CANDIDATES, 36, prefer_kr=True)
    font_title_en = _load_font(LATIN_FONT_CANDIDATES, 22, prefer_kr=False)
    font_keywords = _load_font(KR_FONT_CANDIDATES, 17, prefer_kr=True)

    # 상단 로마 숫자 및 정/역방향 표기
    _draw_centered_text(draw, width // 2, 82, str(card.get("numeral", "")), font_numeral, accent)
    header_sub = f"{position_label} · {direction_text}" if position_label else direction_text
    _draw_centered_text(draw, width // 2, 126, header_sub, font_sub, INK_MUTED)

    # 중앙 심볼 (역방향 시 180도 회전)
    _draw_emblem(img, str(card.get("arcana", "major")), accent, is_reversed)

    # 하단 구분선 & 타이포그래피
    draw.line((90, 588, width - 90, 588), fill=INK_BORDER, width=2)
    _draw_centered_text(draw, width // 2, 650, str(card.get("nameKr", "")), font_title_kr, INK_DARK)
    _draw_centered_text(draw, width // 2, 694, str(card.get("nameEn", "")), font_title_en, INK_MUTED)
    _draw_centered_text(
        draw,
        width // 2,
        748,
        " · ".join(orientation.get("keywords", [])),
        font_keywords,
        INK_MUTED,
    )

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


SEASONAL_PALETTES: dict[str, dict[str, Any]] = {
    "spring": {
        "primary": (148, 62, 74),      # 연지 매화빛
        "fill": (249, 239, 240),
        "accent": (184, 134, 114),
        "eng": "SPRING",
    },
    "summer": {
        "primary": (20, 83, 62),       # 송엽 청록빛
        "fill": (234, 244, 239),
        "accent": (122, 148, 124),
        "eng": "SUMMER",
    },
    "autumn": {
        "primary": (142, 68, 36),      # 단풍 적갈빛
        "fill": (248, 240, 231),
        "accent": (176, 132, 84),
        "eng": "AUTUMN",
    },
    "winter": {
        "primary": (38, 62, 92),       # 설화 먹남빛
        "fill": (237, 241, 247),
        "accent": (132, 146, 166),
        "eng": "WINTER",
    },
}


def _draw_seasonal_motif(
    draw: Any,
    cx: int,
    cy: int,
    radius: int,
    season: str,
    color: tuple[int, int, int],
) -> None:
    """계절별 절기 도장 문양 (봄 매화 · 여름 송엽 · 가을 단풍 · 겨울 설화)"""
    if season == "spring":
        # 5잎 매화꽃 문양
        petal_dist = radius * 0.48
        petal_r = max(2, int(radius * 0.28))
        for i in range(5):
            ang = math.radians(i * 72 - 90)
            px = cx + int(math.cos(ang) * petal_dist)
            py = cy + int(math.sin(ang) * petal_dist)
            draw.ellipse(
                (px - petal_r, py - petal_r, px + petal_r, py + petal_r),
                outline=color,
                width=1,
            )
        draw.ellipse((cx - 2, cy - 2, cx + 2, cy + 2), fill=color)
    elif season == "summer":
        # 송엽/물결 4방 잎맥 문양
        for deg in (-55, -20, 20, 55):
            ang = math.radians(deg - 90)
            x1 = cx + int(math.cos(ang) * radius * 0.85)
            y1 = cy + int(math.sin(ang) * radius * 0.85)
            draw.line((cx, cy + int(radius * 0.45), x1, y1), fill=color, width=1)
        draw.arc(
            (cx - int(radius * 0.6), cy + int(radius * 0.1), cx + int(radius * 0.6), cy + int(radius * 0.85)),
            200,
            340,
            fill=color,
            width=1,
        )
    elif season == "autumn":
        # 단풍/은행 잎사귀 다각 문양
        pts = []
        for i in range(10):
            ang = math.radians(i * 36 - 90)
            r = radius * 0.82 if i % 2 == 0 else radius * 0.36
            pts.append((cx + int(math.cos(ang) * r), cy + int(math.sin(ang) * r)))
        draw.polygon(pts, outline=color)
        draw.line((cx, cy + int(radius * 0.35), cx, cy + int(radius * 0.92)), fill=color, width=1)
    else:
        # 겨울 6각 설화(눈꽃) 문양
        for i in range(6):
            ang = math.radians(i * 60)
            x1 = cx + int(math.cos(ang) * radius * 0.85)
            y1 = cy + int(math.sin(ang) * radius * 0.85)
            draw.line((cx, cy, x1, y1), fill=color, width=1)
            mx = cx + int(math.cos(ang) * radius * 0.52)
            my = cy + int(math.sin(ang) * radius * 0.52)
            for delta in (-45, 45):
                bang = math.radians(i * 60 + delta)
                bx = mx + int(math.cos(bang) * radius * 0.25)
                by = my + int(math.sin(bang) * radius * 0.25)
                draw.line((mx, my, bx, by), fill=color, width=1)


def render_attendance_stamp_png_bytes(
    summary: dict[str, Any],
    chapter_title: str,
    reader_name: str = "",
    solar_term: dict[str, Any] | None = None,
) -> bytes:
    """여백 서재 출석부 — 24절기 · 계절 도장판 빈티지 독서 카드 PNG 렌더링 (720x470)"""
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    season = str((solar_term or {}).get("season", "winter"))
    palette = SEASONAL_PALETTES.get(season, SEASONAL_PALETTES["winter"])
    primary_color = palette["primary"]
    stamp_fill = palette["fill"]
    accent_color = palette["accent"]
    term_name = str((solar_term or {}).get("name", ""))
    term_hanja = str((solar_term or {}).get("hanja", ""))
    motif_name = str((solar_term or {}).get("motif_name", "계절 인장"))
    term_whisper = str((solar_term or {}).get("whisper", ""))

    width, height = 720, 470
    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 이중 고서 테두리 및 네 모서리 계절 잉크 점
    draw.rectangle((18, 18, width - 18, height - 18), outline=primary_color, width=3)
    draw.rectangle((28, 28, width - 28, height - 28), outline=accent_color, width=1)
    for x, y in ((28, 28), (width - 28, 28), (28, height - 28), (width - 28, height - 28)):
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=primary_color)

    # 상단 좌우 계절 문양 장식
    _draw_seasonal_motif(draw, 74, 68, 16, season, accent_color)
    _draw_seasonal_motif(draw, width - 74, 68, 16, season, accent_color)

    font_header_latin = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_title = _load_font(KR_FONT_CANDIDATES, 26, prefer_kr=True)
    font_sub = _load_font(KR_FONT_CANDIDATES, 16, prefer_kr=True)
    font_stamp = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_day = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_date = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_metric = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_whisper = _load_font(KR_FONT_CANDIDATES, 13, prefer_kr=True)

    header_top = f"YEOBAEK READING ROOM · {palette['eng']} SEAL"
    _draw_centered_text(draw, width // 2, 54, header_top, font_header_latin, accent_color)
    title_text = f"{reader_name}의 서재 출석부" if reader_name else "여백 서재 출석부"
    _draw_centered_text(draw, width // 2, 92, title_text[:24], font_title, INK_DARK)

    term_part = f"{term_name}({term_hanja}) · {motif_name}" if term_name else chapter_title
    sub_line = f"{term_part}  ·  {summary.get('date_key', '')}"
    _draw_centered_text(draw, width // 2, 128, sub_line, font_sub, primary_color)

    draw.line((64, 156, width - 64, 156), fill=INK_BORDER, width=1)

    # 최근 7일 도장 슬롯
    recent_days = summary.get("recent_7_days", [])[-7:]
    count = max(1, len(recent_days))
    start_x = 98
    end_x = width - 98
    step = (end_x - start_x) / max(1, count - 1) if count > 1 else 0
    cy = 236
    radius = 31

    for idx, day in enumerate(recent_days):
        cx = int(start_x + idx * step)
        checked = bool(day.get("checked"))
        if checked:
            draw.ellipse(
                (cx - radius, cy - radius, cx + radius, cy + radius),
                fill=stamp_fill,
                outline=primary_color,
                width=3,
            )
            draw.ellipse(
                (cx - radius + 5, cy - radius + 5, cx + radius - 5, cy + radius - 5),
                outline=accent_color,
                width=1,
            )
            # 은은한 계절 문양 배경 에칭
            _draw_seasonal_motif(draw, cx, cy, radius - 9, season, accent_color)
            _draw_centered_text(draw, cx, cy, "여백", font_stamp, primary_color)
        else:
            draw.ellipse(
                (cx - radius, cy - radius, cx + radius, cy + radius),
                outline=INK_BORDER,
                width=2,
            )
            _draw_centered_text(draw, cx, cy, "·", font_stamp, INK_MUTED)

        _draw_centered_text(draw, cx, cy + 48, str(day.get("weekday", "")), font_day, INK_DARK if checked else INK_MUTED)
        _draw_centered_text(draw, cx, cy + 70, str(day.get("short_date", "")), font_date, INK_MUTED)

    draw.line((64, 336, width - 64, 336), fill=INK_BORDER, width=1)

    metrics_line = (
        f"{chapter_title}   ·   "
        f"누적 {summary.get('total_days', 0)}일   ·   "
        f"연속 {summary.get('current_streak', 0)}일째   ·   "
        f"이번 달 {summary.get('month_days', 0)}일"
    )
    _draw_centered_text(draw, width // 2, 372, metrics_line, font_metric, INK_DARK)

    if term_whisper:
        _draw_centered_text(draw, width // 2, 412, f"“{term_whisper}”", font_whisper, INK_MUTED)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def render_rank_card_png_bytes(
    profile: dict[str, Any],
    reader_name: str,
    tier_title: str,
    avatar_bytes: bytes | None = None,
    solar_term: dict[str, Any] | None = None,
    next_tier: dict[str, Any] | None = None,
) -> bytes:
    """여백 서재 랭크 카드 — 24절기 잉크 팔레트 고서 장서표(Ex-Libris) PNG 렌더링 (900x360)"""
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    if solar_term and solar_term.get("season") in SEASONAL_PALETTES:
        palette = SEASONAL_PALETTES[str(solar_term["season"])]
        primary_color = palette["primary"]
        accent_color = palette["accent"]
        seal_fill = palette["fill"]
        term_label = f"{solar_term.get('name', '')}({solar_term.get('hanja', '')})"
    else:
        primary_color = COLOR_UPRIGHT
        accent_color = COLOR_BRONZE
        seal_fill = (235, 243, 237)
        term_label = ""

    width, height = 900, 360
    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 좌측 아바타 패널 배경 (따뜻한 미색 종이)
    draw.rectangle((18, 18, 266, height - 18), fill=(244, 239, 229))
    draw.line((266, 28, 266, height - 28), fill=INK_BORDER, width=1)

    # 이중 고서 테두리 및 네 모서리 잉크 점
    draw.rectangle((18, 18, width - 18, height - 18), outline=primary_color, width=3)
    draw.rectangle((28, 28, width - 28, height - 28), outline=accent_color, width=1)
    for x, y in ((28, 28), (width - 28, 28), (28, height - 28), (width - 28, height - 28)):
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=primary_color)

    font_latin_sm = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_rank_num = _load_font(LATIN_FONT_CANDIDATES, 26, prefer_kr=False)
    font_name = _load_font(KR_FONT_CANDIDATES, 30, prefer_kr=True)
    font_tier = _load_font(KR_FONT_CANDIDATES, 18, prefer_kr=True)
    font_meta = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_bar = _load_font(KR_FONT_CANDIDATES, 14, prefer_kr=True)
    font_sub = _load_font(KR_FONT_CANDIDATES, 13, prefer_kr=True)
    font_seal = _load_font(KR_FONT_CANDIDATES, 42, prefer_kr=True)

    # 좌측 원형 프로필 아바타 (없으면 서재 도장 모노그램)
    avatar_cx, avatar_cy = 142, 156
    avatar_r = 76
    pasted_avatar = False
    if avatar_bytes:
        try:
            with Image.open(io.BytesIO(avatar_bytes)) as av:
                av_rgba = av.convert("RGBA")
                side = min(av_rgba.width, av_rgba.height)
                left = (av_rgba.width - side) // 2
                top = (av_rgba.height - side) // 2
                av_sq = av_rgba.crop((left, top, left + side, top + side))
                resample = getattr(Image, "Resampling", Image).LANCZOS
                av_sq = av_sq.resize((avatar_r * 2, avatar_r * 2), resample)

                mask = Image.new("L", (avatar_r * 2, avatar_r * 2), 0)
                mask_draw = ImageDraw.Draw(mask)
                mask_draw.ellipse((0, 0, avatar_r * 2, avatar_r * 2), fill=255)
                img.paste(av_sq, (avatar_cx - avatar_r, avatar_cy - avatar_r), mask)
                pasted_avatar = True
        except Exception:
            pasted_avatar = False

    if not pasted_avatar:
        draw.ellipse(
            (avatar_cx - avatar_r, avatar_cy - avatar_r, avatar_cx + avatar_r, avatar_cy + avatar_r),
            fill=seal_fill,
        )
        initial = (reader_name.strip()[:1] or "여")
        _draw_centered_text(draw, avatar_cx, avatar_cy, initial, font_seal, primary_color)

    # 아바타 이중 프레임
    draw.ellipse(
        (avatar_cx - avatar_r - 5, avatar_cy - avatar_r - 5, avatar_cx + avatar_r + 5, avatar_cy + avatar_r + 5),
        outline=primary_color,
        width=3,
    )
    draw.ellipse(
        (avatar_cx - avatar_r - 11, avatar_cy - avatar_r - 11, avatar_cx + avatar_r + 11, avatar_cy + avatar_r + 11),
        outline=accent_color,
        width=1,
    )
    _draw_centered_text(
        draw,
        avatar_cx,
        266,
        f"제{profile.get('level', 1)}권",
        font_tier,
        primary_color,
    )
    if term_label:
        _draw_centered_text(
            draw,
            avatar_cx,
            296,
            f"{term_label} 서재",
            font_sub,
            INK_MUTED,
        )

    # 우측 정보 영역
    rx = 304
    rx_end = width - 52

    draw.text((rx, 50), "YEOBAEK READING ROOM · EX-LIBRIS RANK", fill=accent_color, font=font_latin_sm)

    # 우상단 순위 표기 (RANK #N / M명 + 앞 순위 격차)
    rank_pos = int(profile.get("rank_position", 1))
    total_members = max(1, int(profile.get("total_members", 1)))
    gap = int(profile.get("pages_to_next_rank", 0))
    rank_text = f"RANK #{rank_pos}"
    rank_bbox = draw.textbbox((0, 0), rank_text, font=font_rank_num)
    rank_w = rank_bbox[2] - rank_bbox[0]
    draw.text((rx_end - rank_w, 44), rank_text, fill=primary_color, font=font_rank_num)

    rank_sub = f"{total_members}명 중 1위" if rank_pos == 1 else f"{total_members}명 중 · #{rank_pos - 1}위까지 {gap:,}쪽"
    sub_bbox = draw.textbbox((0, 0), rank_sub, font=font_sub)
    sub_w = sub_bbox[2] - sub_bbox[0]
    draw.text((rx_end - sub_w, 76), rank_sub, fill=INK_MUTED, font=font_sub)

    # 독자 이름 & 칭호
    safe_name = (reader_name or "여백의 독자")[:18]
    draw.text((rx, 84), safe_name, fill=INK_DARK, font=font_name)
    draw.text(
        (rx, 128),
        f"제{profile.get('level', 1)}권  ·  {tier_title}",
        fill=primary_color,
        font=font_tier,
    )

    # 활동 카운터 (책갈피 포함 4종 + 누적 쪽수)
    stats_text = (
        f"누적 {int(profile.get('total_pages', 0)):,}쪽  ·  "
        f"출석 {int(profile.get('attendance_count', 0))}일  ·  "
        f"타로 {int(profile.get('tarot_count', 0))}회  ·  "
        f"대화 {int(profile.get('message_count', 0))}회  ·  "
        f"책갈피 {int(profile.get('bookmark_count', 0))}건"
    )
    draw.text((rx, 166), stats_text, fill=INK_MUTED, font=font_meta)

    # 진행 바 (쪽수 / 다음 권)
    bar_x0, bar_y0 = rx, 212
    bar_x1, bar_y1 = rx_end, 236
    bar_w = bar_x1 - bar_x0
    current_p = int(profile.get("current_pages", 0))
    needed_p = max(1, int(profile.get("needed_pages", 100)))
    ratio = max(0.0, min(1.0, current_p / needed_p))
    fill_w = max(14, int(bar_w * ratio)) if current_p > 0 else 0

    draw.rounded_rectangle((bar_x0, bar_y0, bar_x1, bar_y1), radius=12, fill=(235, 229, 218), outline=INK_BORDER, width=1)
    if fill_w > 0:
        draw.rounded_rectangle((bar_x0, bar_y0, bar_x0 + fill_w, bar_y1), radius=12, fill=primary_color)

    pct = int(profile.get("progress_pct", 0))
    progress_left = f"{current_p:,} / {needed_p:,} 쪽"
    progress_right = f"다음 권까지 {max(0, needed_p - current_p):,}쪽 ({pct}%)"
    draw.text((bar_x0, 248), progress_left, fill=INK_DARK, font=font_bar)
    pr_bbox = draw.textbbox((0, 0), progress_right, font=font_bar)
    pr_w = pr_bbox[2] - pr_bbox[0]
    draw.text((bar_x1 - pr_w, 248), progress_right, fill=INK_MUTED, font=font_bar)

    # 하단 다음 칭호 이정표 구분선
    draw.line((rx, 282, rx_end, 282), fill=INK_BORDER, width=1)
    if next_tier:
        milestone_text = (
            f"다음 칭호 · 제{next_tier['target_level']}권 「{next_tier['title']}」까지 "
            f"{next_tier['levels_left']}권 · {int(next_tier['pages_left']):,}쪽 남음"
        )
    else:
        milestone_text = "최고 칭호 「여백의 고전」 도달 · 서재의 모든 계절을 품은 독자"
    draw.text((rx, 296), milestone_text, fill=INK_MUTED, font=font_sub)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def render_my_library_card_png_bytes(
    library: dict[str, Any],
    reader_name: str,
    tier_title: str,
    chapter_title: str,
    solar_term: dict[str, Any] | None = None,
    avatar_bytes: bytes | None = None,
) -> bytes:
    """여백 /내서재 — 고서 장서표(Ex-Libris) 서재 요약표 PNG 렌더링 (900x520)"""
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    season = str((solar_term or {}).get("season", "winter"))
    palette = SEASONAL_PALETTES.get(season, SEASONAL_PALETTES["winter"])
    primary_color = palette["primary"]
    stamp_fill = palette["fill"]
    accent_color = palette["accent"]
    term_name = str((solar_term or {}).get("name", ""))
    term_hanja = str((solar_term or {}).get("hanja", ""))

    rank_profile = library.get("rank_profile", {})
    attendance = library.get("attendance", {})
    bookmark_count = int(library.get("bookmark_count", 0))
    arcana_counts = library.get("arcana_counts", {})
    total_arcana = max(0, int(library.get("total_arcana_draws", 0)))
    dominant = library.get("dominant_arcana")

    width, height = 900, 520
    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 좌측 장서표 패널 배경
    draw.rectangle((18, 18, 274, height - 18), fill=(244, 239, 229))
    draw.line((274, 28, 274, height - 28), fill=INK_BORDER, width=1)

    # 이중 고서 테두리 및 네 모서리 계절 잉크 점
    draw.rectangle((18, 18, width - 18, height - 18), outline=primary_color, width=3)
    draw.rectangle((28, 28, width - 28, height - 28), outline=accent_color, width=1)
    for x, y in ((28, 28), (width - 28, 28), (28, height - 28), (width - 28, height - 28)):
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=primary_color)

    font_latin_sm = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_name = _load_font(KR_FONT_CANDIDATES, 26, prefer_kr=True)
    font_tier = _load_font(KR_FONT_CANDIDATES, 16, prefer_kr=True)
    font_sub = _load_font(KR_FONT_CANDIDATES, 14, prefer_kr=True)
    font_num = _load_font(KR_FONT_CANDIDATES, 22, prefer_kr=True)
    font_label = _load_font(KR_FONT_CANDIDATES, 13, prefer_kr=True)
    font_bar = _load_font(KR_FONT_CANDIDATES, 14, prefer_kr=True)
    font_seal = _load_font(KR_FONT_CANDIDATES, 42, prefer_kr=True)

    # 좌측 원형 프로필 아바타
    avatar_cx, avatar_cy = 146, 152
    avatar_r = 72
    pasted_avatar = False
    if avatar_bytes:
        try:
            with Image.open(io.BytesIO(avatar_bytes)) as av:
                av_rgba = av.convert("RGBA")
                side = min(av_rgba.width, av_rgba.height)
                left = (av_rgba.width - side) // 2
                top = (av_rgba.height - side) // 2
                av_sq = av_rgba.crop((left, top, left + side, top + side))
                resample = getattr(Image, "Resampling", Image).LANCZOS
                av_sq = av_sq.resize((avatar_r * 2, avatar_r * 2), resample)
                mask = Image.new("L", (avatar_r * 2, avatar_r * 2), 0)
                mask_draw = ImageDraw.Draw(mask)
                mask_draw.ellipse((0, 0, avatar_r * 2, avatar_r * 2), fill=255)
                img.paste(av_sq, (avatar_cx - avatar_r, avatar_cy - avatar_r), mask)
                pasted_avatar = True
        except Exception:
            pasted_avatar = False

    if not pasted_avatar:
        draw.ellipse(
            (avatar_cx - avatar_r, avatar_cy - avatar_r, avatar_cx + avatar_r, avatar_cy + avatar_r),
            fill=stamp_fill,
        )
        initial = (reader_name.strip()[:1] or "여")
        _draw_centered_text(draw, avatar_cx, avatar_cy, initial, font_seal, primary_color)

    draw.ellipse(
        (avatar_cx - avatar_r - 5, avatar_cy - avatar_r - 5, avatar_cx + avatar_r + 5, avatar_cy + avatar_r + 5),
        outline=primary_color,
        width=3,
    )
    draw.ellipse(
        (avatar_cx - avatar_r - 11, avatar_cy - avatar_r - 11, avatar_cx + avatar_r + 11, avatar_cy + avatar_r + 11),
        outline=accent_color,
        width=1,
    )

    safe_name = (reader_name or "여백의 독자")[:12]
    _draw_centered_text(draw, avatar_cx, 260, safe_name, font_name, INK_DARK)
    _draw_centered_text(
        draw,
        avatar_cx,
        296,
        f"제{rank_profile.get('level', 1)}권 · {tier_title}",
        font_tier,
        primary_color,
    )
    _draw_centered_text(
        draw,
        avatar_cx,
        326,
        f"서버 #{rank_profile.get('rank_position', 1)}위 · {chapter_title}",
        font_label,
        INK_MUTED,
    )

    # 좌측 하단 계절 장서표 인장
    _draw_seasonal_motif(draw, avatar_cx, 404, 28, season, accent_color)
    draw.ellipse((avatar_cx - 34, 404 - 34, avatar_cx + 34, 404 + 34), outline=primary_color, width=2)
    _draw_centered_text(draw, avatar_cx, 404, "여백", font_tier, primary_color)
    if term_name:
        _draw_centered_text(draw, avatar_cx, 456, f"{term_name}({term_hanja})", font_label, INK_MUTED)

    # 우측 상단 헤더
    rx = 308
    rx_end = width - 52
    draw.text((rx, 46), "EX-LIBRIS · YEOBAEK MY LIBRARY", fill=accent_color, font=font_latin_sm)
    date_badge = f"{attendance.get('date_key', '')}"
    db_bbox = draw.textbbox((0, 0), date_badge, font=font_latin_sm)
    draw.text((rx_end - (db_bbox[2] - db_bbox[0]), 46), date_badge, fill=INK_MUTED, font=font_latin_sm)

    # 4칸 서재 요약 장부 카드
    cards_data = [
        ("누적 출석", f"{int(attendance.get('total_days', 0))}일"),
        ("최장 연속", f"{int(attendance.get('longest_streak', 0))}일"),
        ("책갈피", f"{bookmark_count}개"),
        ("누적 쪽수", f"{int(rank_profile.get('total_pages', 0)):,}쪽"),
    ]
    gap = 12
    box_w = (rx_end - rx - gap * 3) // 4
    box_y0, box_y1 = 80, 166
    for idx, (label, val) in enumerate(cards_data):
        bx0 = rx + idx * (box_w + gap)
        bx1 = bx0 + box_w
        draw.rounded_rectangle((bx0, box_y0, bx1, box_y1), radius=8, fill=(247, 243, 234), outline=INK_BORDER, width=1)
        _draw_centered_text(draw, (bx0 + bx1) // 2, box_y0 + 26, label, font_label, INK_MUTED)
        _draw_centered_text(draw, (bx0 + bx1) // 2, box_y0 + 58, val, font_num, INK_DARK)

    draw.line((rx, 190, rx_end, 190), fill=INK_BORDER, width=1)

    # 내 마음에 자주 머문 결 (아르카나 분포)
    draw.text((rx, 206), "내 마음에 자주 머문 결 (아르카나 분포)", fill=INK_DARK, font=font_tier)
    total_note = f"총 {total_arcana}장의 기록" if total_arcana > 0 else "아직 펼쳐진 카드가 없습니다"
    tn_bbox = draw.textbbox((0, 0), total_note, font=font_label)
    draw.text((rx_end - (tn_bbox[2] - tn_bbox[0]), 210), total_note, fill=INK_MUTED, font=font_label)

    arcana_rows = [
        ("major", "메이저 · 큰 장면"),
        ("wands", "완드 · 불의 의지"),
        ("cups", "컵 · 물의 감정"),
        ("swords", "소드 · 바람의 사유"),
        ("pentacles", "펜타클 · 대지의 일상"),
    ]
    max_cnt = max([int(arcana_counts.get(k, 0)) for k, _ in arcana_rows] + [1])
    bar_x0 = rx + 158
    bar_x1 = rx_end - 56
    bar_full_w = max(40, bar_x1 - bar_x0)

    for idx, (arc_key, arc_label) in enumerate(arcana_rows):
        y = 248 + idx * 42
        cnt = int(arcana_counts.get(arc_key, 0))
        is_dom = dominant == arc_key and cnt > 0
        draw.text((rx, y + 2), arc_label, fill=primary_color if is_dom else INK_DARK, font=font_bar)
        draw.rounded_rectangle((bar_x0, y + 4, bar_x1, y + 20), radius=8, fill=(235, 229, 218), outline=INK_BORDER, width=1)
        if cnt > 0:
            fill_w = max(12, int(bar_full_w * (cnt / max_cnt)))
            draw.rounded_rectangle(
                (bar_x0, y + 4, bar_x0 + fill_w, y + 20),
                radius=8,
                fill=primary_color if is_dom else accent_color,
            )
        cnt_text = f"{cnt}장"
        c_bbox = draw.textbbox((0, 0), cnt_text, font=font_bar)
        draw.text((rx_end - (c_bbox[2] - c_bbox[0]), y + 2), cnt_text, fill=primary_color if is_dom else INK_MUTED, font=font_bar)

    # 하단 한 줄 요약 문구
    dominant_lines = {
        "major": "최근 당신의 서재에는 삶의 큰 국면을 비추는 메이저의 문장이 자주 머물렀습니다.",
        "wands": "최근 당신의 서재에는 불씨와 추진력을 담은 완드의 온기가 자주 찾아왔습니다.",
        "cups": "최근 당신의 서재에는 다정한 감정과 속마음을 비추는 컵의 물결이 자주 스쳤습니다.",
        "swords": "최근 당신의 서재에는 생각을 맑게 가르는 소드의 고요한 언어가 자주 놓였습니다.",
        "pentacles": "최근 당신의 서재에는 매일의 습관과 결실을 일구는 펜타클의 결이 자주 쌓였습니다.",
    }
    footer_msg = dominant_lines.get(
        str(dominant or ""),
        "오늘의 카드나 세 장 뽑기를 펼치면 당신의 서재에 머무는 결이 차곡차곡 그려집니다.",
    )
    draw.line((rx, 458, rx_end, 458), fill=INK_BORDER, width=1)
    draw.text((rx, 470), footer_msg, fill=INK_MUTED, font=font_sub)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
