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


def render_attendance_stamp_png_bytes(
    summary: dict[str, Any],
    chapter_title: str,
    reader_name: str = "",
) -> bytes:
    """여백 서재 출석부 — 7일 도장판 빈티지 독서 카드 PNG 렌더링 (720x440)"""
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    width, height = 720, 440
    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 이중 고서 테두리 및 네 모서리 잉크 점
    draw.rectangle((18, 18, width - 18, height - 18), outline=COLOR_UPRIGHT, width=3)
    draw.rectangle((28, 28, width - 28, height - 28), outline=COLOR_BRONZE, width=1)
    for x, y in ((28, 28), (width - 28, 28), (28, height - 28), (width - 28, height - 28)):
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=COLOR_UPRIGHT)

    font_header_latin = _load_font(LATIN_FONT_CANDIDATES, 14, prefer_kr=False)
    font_title = _load_font(KR_FONT_CANDIDATES, 26, prefer_kr=True)
    font_sub = _load_font(KR_FONT_CANDIDATES, 16, prefer_kr=True)
    font_stamp = _load_font(KR_FONT_CANDIDATES, 16, prefer_kr=True)
    font_day = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_date = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_metric = _load_font(KR_FONT_CANDIDATES, 16, prefer_kr=True)

    _draw_centered_text(draw, width // 2, 58, "YEOBAEK READING ROOM · ATTENDANCE", font_header_latin, COLOR_BRONZE)
    title_text = f"{reader_name}의 서재 출석부" if reader_name else "여백 서재 출석부"
    _draw_centered_text(draw, width // 2, 96, title_text[:24], font_title, INK_DARK)
    _draw_centered_text(
        draw,
        width // 2,
        132,
        f"{chapter_title}  ·  {summary.get('date_key', '')}",
        font_sub,
        COLOR_UPRIGHT,
    )

    draw.line((64, 158, width - 64, 158), fill=INK_BORDER, width=1)

    # 최근 7일 도장 슬롯
    recent_days = summary.get("recent_7_days", [])[-7:]
    count = max(1, len(recent_days))
    start_x = 98
    end_x = width - 98
    step = (end_x - start_x) / max(1, count - 1) if count > 1 else 0
    cy = 236
    radius = 30

    for idx, day in enumerate(recent_days):
        cx = int(start_x + idx * step)
        checked = bool(day.get("checked"))
        if checked:
            draw.ellipse(
                (cx - radius, cy - radius, cx + radius, cy + radius),
                fill=(235, 243, 237),
                outline=COLOR_UPRIGHT,
                width=3,
            )
            draw.ellipse(
                (cx - radius + 5, cy - radius + 5, cx + radius - 5, cy + radius - 5),
                outline=COLOR_BRONZE,
                width=1,
            )
            _draw_centered_text(draw, cx, cy, "여백", font_stamp, COLOR_UPRIGHT)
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
        f"누적 {summary.get('total_days', 0)}일   ·   "
        f"연속 {summary.get('current_streak', 0)}일째   ·   "
        f"최장 {summary.get('longest_streak', 0)}일   ·   "
        f"이번 달 {summary.get('month_days', 0)}일"
    )
    _draw_centered_text(draw, width // 2, 376, metrics_line, font_metric, INK_DARK)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def render_rank_card_png_bytes(
    profile: dict[str, Any],
    reader_name: str,
    tier_title: str,
    avatar_bytes: bytes | None = None,
) -> bytes:
    """여백 서재 랭크 카드 — 고서 장서표(Ex-Libris) 스타일 PNG 렌더링 (900x320)"""
    if not HAS_PIL:
        raise RuntimeError(
            "Pillow 라이브러리가 설치되어 있지 않습니다. .venv/bin/pip install --upgrade -r requirements.txt 를 실행해 주세요."
        )

    width, height = 900, 320
    img = Image.new("RGB", (width, height), PAPER_BG)
    draw = ImageDraw.Draw(img)

    # 좌측 아바타 패널 배경 (따뜻한 미색 종이)
    draw.rectangle((18, 18, 266, height - 18), fill=(244, 239, 229))
    draw.line((266, 28, 266, height - 28), fill=INK_BORDER, width=1)

    # 이중 고서 테두리 및 네 모서리 잉크 점
    draw.rectangle((18, 18, width - 18, height - 18), outline=COLOR_UPRIGHT, width=3)
    draw.rectangle((28, 28, width - 28, height - 28), outline=COLOR_BRONZE, width=1)
    for x, y in ((28, 28), (width - 28, 28), (28, height - 28), (width - 28, height - 28)):
        draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill=COLOR_UPRIGHT)

    font_latin_sm = _load_font(LATIN_FONT_CANDIDATES, 13, prefer_kr=False)
    font_rank_num = _load_font(LATIN_FONT_CANDIDATES, 26, prefer_kr=False)
    font_name = _load_font(KR_FONT_CANDIDATES, 30, prefer_kr=True)
    font_tier = _load_font(KR_FONT_CANDIDATES, 18, prefer_kr=True)
    font_meta = _load_font(KR_FONT_CANDIDATES, 15, prefer_kr=True)
    font_bar = _load_font(KR_FONT_CANDIDATES, 14, prefer_kr=True)
    font_seal = _load_font(KR_FONT_CANDIDATES, 42, prefer_kr=True)

    # 좌측 원형 프로필 아바타 (없으면 서재 도장 모노그램)
    avatar_cx, avatar_cy = 142, 148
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
            fill=(235, 243, 237),
        )
        initial = (reader_name.strip()[:1] or "여")
        _draw_centered_text(draw, avatar_cx, avatar_cy, initial, font_seal, COLOR_UPRIGHT)

    # 아바타 이중 프레임
    draw.ellipse(
        (avatar_cx - avatar_r - 5, avatar_cy - avatar_r - 5, avatar_cx + avatar_r + 5, avatar_cy + avatar_r + 5),
        outline=COLOR_UPRIGHT,
        width=3,
    )
    draw.ellipse(
        (avatar_cx - avatar_r - 11, avatar_cy - avatar_r - 11, avatar_cx + avatar_r + 11, avatar_cy + avatar_r + 11),
        outline=COLOR_BRONZE,
        width=1,
    )
    _draw_centered_text(
        draw,
        avatar_cx,
        256,
        f"제{profile.get('level', 1)}권",
        font_tier,
        COLOR_UPRIGHT,
    )

    # 우측 정보 영역
    rx = 304
    rx_end = width - 56

    draw.text((rx, 52), "YEOBAEK READING ROOM · EX-LIBRIS RANK", fill=COLOR_BRONZE, font=font_latin_sm)

    # 우상단 순위 표기 (RANK #N)
    rank_text = f"RANK #{profile.get('rank_position', 1)}"
    rank_bbox = draw.textbbox((0, 0), rank_text, font=font_rank_num)
    rank_w = rank_bbox[2] - rank_bbox[0]
    draw.text((rx_end - rank_w, 46), rank_text, fill=COLOR_UPRIGHT, font=font_rank_num)

    # 독자 이름 & 칭호
    safe_name = (reader_name or "여백의 독자")[:18]
    draw.text((rx, 86), safe_name, fill=INK_DARK, font=font_name)
    draw.text(
        (rx, 130),
        f"제{profile.get('level', 1)}권  ·  {tier_title}",
        fill=COLOR_UPRIGHT,
        font=font_tier,
    )

    # 활동 카운터
    stats_text = (
        f"누적 {int(profile.get('total_pages', 0)):,}쪽   ·   "
        f"출석 {int(profile.get('attendance_count', 0))}일   ·   "
        f"타로 {int(profile.get('tarot_count', 0))}회   ·   "
        f"대화 {int(profile.get('message_count', 0))}회"
    )
    draw.text((rx, 168), stats_text, fill=INK_MUTED, font=font_meta)

    # 진행 바 (쪽수 / 다음 권)
    bar_x0, bar_y0 = rx, 214
    bar_x1, bar_y1 = rx_end, 238
    bar_w = bar_x1 - bar_x0
    current_p = int(profile.get("current_pages", 0))
    needed_p = max(1, int(profile.get("needed_pages", 100)))
    ratio = max(0.0, min(1.0, current_p / needed_p))
    fill_w = max(14, int(bar_w * ratio)) if current_p > 0 else 0

    draw.rounded_rectangle((bar_x0, bar_y0, bar_x1, bar_y1), radius=12, fill=(235, 229, 218), outline=INK_BORDER, width=1)
    if fill_w > 0:
        draw.rounded_rectangle((bar_x0, bar_y0, bar_x0 + fill_w, bar_y1), radius=12, fill=COLOR_UPRIGHT)

    pct = int(profile.get("progress_pct", 0))
    progress_left = f"{current_p:,} / {needed_p:,} 쪽"
    progress_right = f"다음 권까지 {max(0, needed_p - current_p):,}쪽 ({pct}%)"
    draw.text((bar_x0, 252), progress_left, fill=INK_DARK, font=font_bar)
    pr_bbox = draw.textbbox((0, 0), progress_right, font=font_bar)
    pr_w = pr_bbox[2] - pr_bbox[0]
    draw.text((bar_x1 - pr_w, 252), progress_right, fill=INK_MUTED, font=font_bar)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
