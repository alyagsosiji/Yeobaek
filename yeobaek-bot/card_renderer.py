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
