export interface BotSourceFile {
  filename: string;
  label: string;
  language: 'python' | 'bash' | 'text' | 'json' | 'markdown';
  summary: string;
  content: string;
}

export const BOT_PY_CONTENT = `"""
여백 (Yeobaek) — 문학 타로 디스코드 봇
오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.

- 슬래시 명령어: /오늘의카드, /세장뽑기, /타로사전, /출석, /내서재, /랭크, /순위, /책갈피, /도움말
- 봇주 전용 명령어: !버전, !여백 (GitHub 수동 동기화 & 안전 재시작)
- 기존 .env 파일의 DISCORD_TOKEN 을 그대로 읽어 동작합니다.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import io
import json
import os
import random
import sys
import time
import traceback
from pathlib import Path
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands, tasks
from dotenv import load_dotenv

from card_renderer import (
    HAS_PIL,
    render_attendance_stamp_png_bytes,
    render_card_png_bytes,
    render_my_library_card_png_bytes,
    render_rank_card_png_bytes,
)
from gemini_reader import GeminiLiteraryReader
from git_manager import get_version_report, perform_manual_update
from storage import BookmarkStorage

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DECK_PATH = BASE_DIR / "tarot_deck.json"
RESTART_NOTICE_PATH = DATA_DIR / "last_update.json"

KST = datetime.timezone(datetime.timedelta(hours=9))

STATUS_MESSAGES = [
    "조용히 책장을 넘기는 중",
    "오늘의 여백을 펼치는 중",
]

COLOR_UPRIGHT = 0x14532D   # 깊은 숲 잉크
COLOR_REVERSED = 0x78350F  # 차분한 브론즈
COLOR_PAPER = 0x57534E     # 고서 석회암 잉크
COLOR_SYNC_OK = 0x14532D
COLOR_SYNC_WARN = 0x9A3412

load_dotenv(BASE_DIR / ".env")


def load_tarot_deck() -> list[dict[str, Any]]:
    with DECK_PATH.open("r", encoding="utf-8") as f:
        payload = json.load(f)
    cards = payload.get("cards", payload)
    if not isinstance(cards, list) or len(cards) == 0:
        raise RuntimeError("tarot_deck.json 에 카드 데이터가 비어 있습니다.")
    return cards


def get_kst_now() -> datetime.datetime:
    return datetime.datetime.now(KST)


def get_kst_date_key() -> str:
    return get_kst_now().strftime("%Y-%m-%d")


def format_uptime(started_at: datetime.datetime) -> str:
    delta = get_kst_now() - started_at
    total_seconds = max(0, int(delta.total_seconds()))
    days, rem = divmod(total_seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, seconds = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days}일")
    if hours or days:
        parts.append(f"{hours}시간")
    if minutes or hours or days:
        parts.append(f"{minutes}분")
    parts.append(f"{seconds}초")
    return " ".join(parts)


TAROT_THEMES: dict[str, dict[str, str]] = {
    "general": {"label": "전반적 흐름", "hint": "하루와 마음의 전체적인 균형과 결"},
    "love": {"label": "연애 · 관계", "hint": "감정의 거리, 표현의 온도, 서로를 이해하는 방식"},
    "career": {"label": "일 · 진로", "hint": "일의 방향, 집중할 과제, 성과와 보폭"},
    "choice": {"label": "선택 · 갈림길", "hint": "결정의 기준, 망설임의 근원, 한 걸음의 타이밍"},
    "mind": {"label": "마음 · 휴식", "hint": "지친 감정의 회복, 내면의 신호, 내려놓을 짐"},
    "finance": {"label": "금전 · 일상", "hint": "현실적 자원, 생활 리듬, 차곡차곡 쌓이는 기반"},
}

THREE_SPREAD_LAYOUTS: dict[str, dict[str, Any]] = {
    "timeline": {
        "label": "시간의 흐름",
        "positions": ["지난날", "오늘", "내일"],
        "hints": [
            "지금의 마음을 만든 지나온 배경으로 작용했습니다.",
            "현재 가장 또렷하게 마주한 마음의 온도이자 중심 장면입니다.",
            "지금의 태도가 이어질 때 서서히 열릴 다음 페이지의 결입니다.",
        ],
        "descs": [
            "지금의 마음을 만든 지난날의 카드를 천천히 뒤집어 봅니다.",
            "지금 이 순간 가장 또렷한 오늘의 카드를 펼쳐 봅니다.",
            "서서히 열릴 내일의 페이지를 조용히 뒤집어 봅니다.",
        ],
    },
    "insight": {
        "label": "상황과 해법",
        "positions": ["현재 상황", "숨은 걸림돌", "지금의 조언"],
        "hints": [
            "지금 눈앞에 놓인 문제의 본질과 핵심 풍경입니다.",
            "스스로 놓치고 있거나 마음을 붙잡고 있는 보이지 않는 변수입니다.",
            "지금 이 국면을 가장 차분하고 현명하게 건너기 위한 실천의 결입니다.",
        ],
        "descs": [
            "지금 마주한 현재 상황의 핵심 카드를 뒤집어 봅니다.",
            "눈에 잘 띄지 않던 숨은 걸림돌 카드를 펼쳐 봅니다.",
            "지금 가장 도움이 될 조언의 카드를 조용히 뒤집어 봅니다.",
        ],
    },
    "relation": {
        "label": "관계의 거울",
        "positions": ["나의 마음", "상대의 결", "관계의 흐름"],
        "hints": [
            "이 관계 안에서 내가 품고 있는 기대와 감정의 자리입니다.",
            "상대방이 지금 머물고 있는 태도와 말하지 못한 속마음의 결입니다.",
            "두 사람의 결이 만날 때 자연스럽게 그려질 관계의 방향입니다.",
        ],
        "descs": [
            "관계 속에 담긴 나의 마음을 비추는 카드를 뒤집어 봅니다.",
            "상대가 머물고 있는 태도와 속마음의 결을 펼쳐 봅니다.",
            "두 사람 사이에 열릴 관계의 흐름을 조용히 확인합니다.",
        ],
    },
    "crossroads": {
        "label": "갈림길 선택",
        "positions": ["선택 A의 결", "선택 B의 결", "중심이 될 기준"],
        "hints": [
            "첫 번째 선택지를 택했을 때 펼쳐질 분위기와 무게감입니다.",
            "두 번째 선택지를 택했을 때 마주하게 될 흐름과 배움입니다.",
            "어느 쪽을 고르더라도 흔들리지 않기 위해 붙잡아야 할 내면의 기준입니다.",
        ],
        "descs": [
            "첫 번째 선택지(A)가 품은 결을 천천히 뒤집어 봅니다.",
            "두 번째 선택지(B)가 품은 결을 나란히 펼쳐 봅니다.",
            "흔들리지 않기 위해 붙잡아야 할 내면의 기준을 확인합니다.",
        ],
    },
}


def draw_daily_for_user(deck: list[dict[str, Any]], user_id: int) -> tuple[dict[str, Any], bool]:
    seed_raw = f"{get_kst_date_key()}:{user_id}:yeobaek".encode("utf-8")
    digest = int(hashlib.sha256(seed_raw).hexdigest(), 16)
    card = deck[digest % len(deck)]
    is_reversed = ((digest >> 16) % 100) < 32
    return card, is_reversed


def draw_random_card(deck: list[dict[str, Any]]) -> tuple[dict[str, Any], bool]:
    card = random.choice(deck)
    is_reversed = random.random() < 0.32
    return card, is_reversed


def draw_three_cards(
    deck: list[dict[str, Any]],
    layout: str = "timeline",
) -> list[tuple[str, dict[str, Any], bool]]:
    picked = random.sample(deck, 3)
    layout_meta = THREE_SPREAD_LAYOUTS.get(layout, THREE_SPREAD_LAYOUTS["timeline"])
    positions = layout_meta["positions"]
    return [(pos, card, random.random() < 0.32) for pos, card in zip(positions, picked)]


ARCANA_SYMBOLISM: dict[str, str] = {
    "major": "메이저 아르카나는 스쳐 가는 사건보다 지금 삶의 국면과 마음의 태도를 비추는 큰 장면에 가깝습니다.",
    "wands": "완드(불)의 카드는 마음속 열정, 하고 싶은 일의 불씨, 그리고 앞으로 나아가려는 의지의 온도를 이야기합니다.",
    "cups": "컵(물)의 카드는 감정의 결, 사람 사이의 다정한 거리, 그리고 말로 다 적지 못한 속마음의 깊이를 비춥니다.",
    "swords": "소드(바람)의 카드는 생각의 명료함, 고민을 가르는 기준, 그리고 스스로에게 건네는 정직한 언어와 맞닿아 있습니다.",
    "pentacles": "펜타클(대지)의 카드는 매일의 습관, 현실의 자리, 그리고 시간을 들여 차곡차곡 쌓아 올리는 단단한 결실을 뜻합니다.",
}

ELEMENT_BY_ARCANA: dict[str, tuple[str, str]] = {
    "major": ("원형(에테르)", "삶의 큰 전환과 가치관"),
    "wands": ("불(火)", "의지·추진·창조의 열기"),
    "cups": ("물(水)", "감정·공감·관계의 흐름"),
    "swords": ("바람(風)", "이성·언어·결단의 명료함"),
    "pentacles": ("대지(土)", "현실·습관·물질적 기반"),
}

THEME_ARCANA_LENS: dict[str, dict[str, tuple[str, str]]] = {
    "general": {
        "major": ("일시적 해프닝보다 지금 삶의 굵직한 방향을 조용히 확인하라는 신호입니다.", "바깥의 변화보다 내면의 준비와 태도 조율이 먼저 필요한 전환기입니다."),
        "wands": ("생각만 하던 일을 작게라도 직접 움직여 볼 때 활력이 살아납니다.", "열정이 분산되었거나 숨이 찬 상태일 수 있어 우선순위를 덜어내는 편이 좋습니다."),
        "cups": ("논리보다 마음의 온도와 진심을 따를 때 자연스럽게 매듭이 풀립니다.", "남을 먼저 챙기느라 미뤄 둔 내 감정의 신호를 조용히 들여다볼 차례입니다."),
        "swords": ("모호함을 덜어내고 솔직한 언어로 기준을 세우면 시야가 맑아집니다.", "과도한 걱정이나 스스로를 몰아붙이는 생각을 잠시 내려놓을 때 숨통이 트입니다."),
        "pentacles": ("화려한 도약보다 오늘의 작은 습관과 현실적 한 걸음이 가장 확실한 답입니다.", "속도를 내기 전에 현재의 기반과 체력, 자원이 새고 있지 않은지 점검해 보세요."),
    },
    "love": {
        "major": ("관계의 흐름을 바꾸는 깊은 이해나 중요한 전환의 문턱에 서 있습니다.", "상대에게서 답을 재촉하기보다 내가 관계에서 진짜 원하는 바를 먼저 정리할 때입니다."),
        "wands": ("따뜻한 호기심과 먼저 건네는 작은 표현이 관계의 온도를 부드럽게 높입니다.", "서두르거나 기대가 앞서면 어긋날 수 있으니 호흡을 맞추는 여유가 필요합니다."),
        "cups": ("마음이 자연스럽게 통하고 정서적 공감이 깊어지는 다정한 흐름입니다.", "서운함을 속으로만 삭이거나 혼자 짐작하기보다 담백하게 마음을 확인해 보세요."),
        "swords": ("애매한 침묵보다 차분하고 정직한 대화가 오해를 걷어내는 열쇠가 됩니다.", "날 선 말이나 지나친 방어심을 누그러뜨리고, 사실과 감정을 나누어 살펴보세요."),
        "pentacles": ("거창한 고백보다 꾸준한 신뢰와 일상의 배려가 관계를 단단히 지킵니다.", "익숙함에 가려진 소중함을 돌아보고, 관계에 쏟는 시간과 정성의 균형을 살펴보세요."),
    },
    "career": {
        "major": ("일과 진로에서 장기적인 방향성과 자신의 역할을 새롭게 정립할 시기입니다.", "외부의 평가나 조급함에 흔들리지 말고 원래의 기준과 강점을 다시 점검해 보세요."),
        "wands": ("주도적으로 기획하고 실행할수록 좋은 추진력과 주목을 얻기 쉽습니다.", "한 번에 너무 많은 과제를 떠안지 말고, 핵심 하나에 불씨를 모으는 편이 효율적입니다."),
        "cups": ("동료와의 협업, 일에 대한 애정과 보람이 성과로 자연스럽게 이어집니다.", "감정 소모가 업무 피로로 번질 수 있으니 일과 마음의 경계를 부드럽게 세워 두세요."),
        "swords": ("객관적인 분석, 문서·전략 정리, 명확한 의사결정이 돌파구를 열어 줍니다.", "완벽주의로 시작을 미루거나 불필요한 자기검열에 갇히지 않도록 초안을 먼저 열어 보세요."),
        "pentacles": ("실무의 완성도와 꾸준한 축적이 신뢰와 실질적인 결실로 돌아오는 흐름입니다.", "루틴의 비효율이나 놓친 세부 사항을 다듬으면 곧 안정적인 궤도를 되찾습니다."),
    },
    "choice": {
        "major": ("단기적 유불리보다 앞으로의 나다움에 가까운 선택이 오래 남습니다.", "지금 당장 결론을 밀어붙이기보다 결정 뒤에 숨은 두려움을 먼저 살펴볼 때입니다."),
        "wands": ("가슴이 먼저 반응하고 직접 움직여 보고 싶은 쪽에 생동감이 실려 있습니다.", "충동적인 도피가 아닌지 한 박자만 숨을 고른 뒤 방향을 정해도 늦지 않습니다."),
        "cups": ("계산보다 마음이 편안해지고 오래 후회하지 않을 선택지가 답에 가깝습니다.", "타인의 시선이나 미안함 때문에 내 진심과 다른 선택을 하려는지 돌아보세요."),
        "swords": ("장단점을 종이에 적어 냉정하게 비교하면 이미 마음속 결론이 선명해집니다.", "정보를 더 모으느라 결정이 마비되고 있다면, 가장 덜 부담스러운 기준 하나만 남겨 보세요."),
        "pentacles": ("지속 가능하고 현실적으로 감당할 수 있는 선택이 결국 가장 단단한 결과를 만듭니다.", "당장의 손실만 피하려다 장기적인 기회를 놓치고 있지 않은지 차분히 가늠해 보세요."),
    },
    "mind": {
        "major": ("마음의 한 챕터가 성숙하게 넘어가고 있으니 지금의 감정을 있는 그대로 존중해 주세요.", "억지로 괜찮은 척하기보다 잠시 속도를 줄이고 내면의 피로를 인정하는 것이 회복의 시작입니다."),
        "wands": ("가벼운 산책이나 작은 몰입처럼 몸을 조금 움직일 때 마음의 활기가 돌아옵니다.", "번아웃 직전의 신호일 수 있으니 오늘은 해야 할 일 목록에서 하나를 과감히 비워 보세요."),
        "cups": ("감정이 부드럽게 흐르고 있으니 따뜻한 대화나 음악, 기록으로 마음을 어루만져 보세요.", "남에게 내어 주느라 비어버린 마음의 컵을 오늘은 온전히 나 자신을 위해 채울 차례입니다."),
        "swords": ("머릿속 복잡한 생각을 몇 줄의 문장으로 적어 내려가면 불안의 크기가 확연히 줄어듭니다.", "이미 지나간 일의 되새김질을 멈추고, 지금 당장 바꿀 수 없는 생각에서 한 발 물러서 보세요."),
        "pentacles": ("따뜻한 식사, 충분한 수면, 정돈된 책상 같은 작은 일상의 감각이 마음을 가장 잘 지켜 줍니다.", "몸의 피로가 마음의 무게로 번진 상태일 수 있으니 단순하고 규칙적인 휴식을 먼저 챙겨 보세요."),
    },
    "finance": {
        "major": ("소비와 자원의 흐름을 장기적인 가치 기준에 맞춰 재정비하기 좋은 때입니다.", "불안감에 따른 충동 지출이나 과도한 위축 사이에서 현실적인 균형을 찾아보세요."),
        "wands": ("새로운 수입 아이디어나 자기계발에 쓰는 에너지가 활기찬 기회로 이어집니다.", "당장 눈앞의 유행이나 조급한 결정보다 실행 가능한 계획인지 먼저 점검해 보세요."),
        "cups": ("기분 좋은 나눔과 만족감 있는 소비가 일상의 풍요로움을 키워 줍니다.", "감정적 위로용 소비가 늘고 있지 않은지 가볍게 지출 내역을 살펴볼 때입니다."),
        "swords": ("계약·예산·고정 지출을 냉정하고 투명하게 정리할수록 불필요한 손실을 막을 수 있습니다.", "모호한 조건이나 막연한 낙관으로 넘기지 말고 숫자와 기한을 한 번 더 확인해 보세요."),
        "pentacles": ("저축, 관리, 꾸준한 수익 기반이 안정적으로 자리 잡는 든든한 흐름입니다.", "작은 누수나 미뤄 둔 정산을 정리하면 곧 현실 감각과 여유가 단단히 돌아옵니다."),
    },
}

ATTENDANCE_CHAPTERS: list[tuple[int, str]] = [
    (100, "오래된 서재의 벗"),
    (60, "계절을 건너는 독자"),
    (30, "한 달을 채운 기록자"),
    (14, "조용한 서재의 단골"),
    (7, "일주일의 책갈피"),
    (3, "여백에 머무는 이"),
    (1, "첫 장을 펼친 독자"),
]

ATTENDANCE_QUOTES: list[str] = [
    "하루의 틈에 잠시 앉아 숨을 고르는 일만으로도, 오늘은 충분히 잘 지나가고 있습니다.",
    "서두르지 않고 펼쳐 둔 한 페이지가 오늘의 마음을 조용히 지켜 줍니다.",
    "어제의 문장을 다 읽지 못했어도 괜찮습니다. 오늘의 여백은 늘 새 종이로 열립니다.",
    "작은 도장 하나가 쌓여, 어느 날 돌아보면 한 권의 조용한 계절이 되어 있습니다.",
    "바쁜 하루 사이로 잠깐 고개를 들어 숨 쉬는 이 시간이 당신의 책갈피가 되기를 바랍니다.",
    "큰 결심보다 매일 책상 앞에 잠시 머무는 다정한 습관이 마음을 오래 붙들어 줍니다.",
    "아직 적히지 않은 오늘의 페이지에는 서두르지 않아도 될 만큼의 여백이 남아 있습니다.",
    "고요히 문을 두드린 오늘의 발자국이, 내일의 당신에게 잔잔한 안부가 되어 줄 것입니다.",
    "지나간 문장에 오래 머물지 않아도 됩니다. 지금 손끝에 닿은 오늘의 장만 천천히 읽어 보세요.",
    "계절이 바뀌는 동안에도 변함없이 서재를 찾는 마음은 생각보다 단단합니다.",
    "아무 일도 서두르지 않는 몇 분의 정적이, 하루 전체의 결을 부드럽게 바꾸어 놓습니다.",
    "오늘 남긴 작은 발자국 하나가 언젠가 마음을 기대어 쉴 수 있는 페이지가 됩니다.",
    "완벽하게 채우려 하지 않아도 좋습니다. 여백이 있어야 문장도 숨을 쉴 수 있으니까요.",
    "잠시 멈춰 서서 오늘의 날짜를 확인하는 것만으로도 하루는 조금 더 선명해집니다.",
    "조용히 켜 둔 책상 스탠드처럼, 오늘의 기록이 당신의 저녁을 은은히 비추길 바랍니다.",
    "어제보다 조금 느려도 괜찮습니다. 오늘도 서재의 문을 열어 준 것만으로 충분합니다.",
]

ATTENDANCE_MILESTONES: dict[int, str] = {
    3: "사흘째 서재에 발걸음을 남겨 주셨습니다. 조용한 습관의 첫 문장이 열렸습니다.",
    7: "일주일의 여백이 고르게 이어졌습니다. 하루를 돌보는 다정한 리듬이 자리 잡았네요.",
    14: "보름 가까운 날들을 차곡차곡 채워 오셨습니다. 서재가 한결 익숙해졌을 시간입니다.",
    30: "서른 날의 도장이 한 권의 계절처럼 모였습니다. 오래 머물러 주셔서 고맙습니다.",
    50: "쉰 번째 페이지에 조용히 책갈피가 꽂혔습니다. 꾸준한 호흡이 참 아름답습니다.",
    100: "백 날의 여백이 쌓여 하나의 서재가 되었습니다. 오래된 벗처럼 늘 이 자리에 있겠습니다.",
}


SOLAR_TERMS_24: list[tuple[int, int, str, str, str, str]] = [
    (1, 5, "소한", "小寒", "winter", "가장 시린 바람 사이로도 서재의 온기는 조용히 남습니다."),
    (1, 20, "대한", "大寒", "winter", "깊은 겨울 끝자락, 차분히 숨을 고르며 다음 장을 기다립니다."),
    (2, 4, "입춘", "立春", "spring", "아직 찬 공기 너머로 새 계절의 첫 문장이 조심스레 열립니다."),
    (2, 19, "우수", "雨水", "spring", "얼어 있던 마음의 틈이 봄비처럼 서서히 풀려 가는 때입니다."),
    (3, 5, "경칩", "驚蟄", "spring", "잠들어 있던 작은 다짐들이 기지개를 켜며 깨어나는 절기입니다."),
    (3, 20, "춘분", "春分", "spring", "낮과 밤이 고르게 마주 앉듯, 마음의 무게도 잠시 균형을 찾습니다."),
    (4, 4, "청명", "淸明", "spring", "하늘이 맑게 트이는 날, 복잡한 생각도 한 줄로 단정해집니다."),
    (4, 20, "곡우", "穀雨", "spring", "조용히 내리는 비가 씨앗을 적시듯, 오늘의 기록이 천천히 자랍니다."),
    (5, 5, "입하", "立夏", "summer", "초록이 짙어지는 문턱에서, 마음의 페이지도 한결 선명해집니다."),
    (5, 21, "소만", "小滿", "summer", "햇살이 차오르는 계절, 크지 않은 기쁨들이 촘촘히 채워집니다."),
    (6, 5, "망종", "芒種", "summer", "지금 심어 두는 다정한 습관 하나가 머지않은 계절의 볕이 됩니다."),
    (6, 21, "하지", "夏至", "summer", "해가 가장 오래 머무는 날, 서두르지 않고 하루의 빛을 건넵니다."),
    (7, 7, "소서", "小暑", "summer", "더위가 스며드는 오후, 서재의 그늘 아래서 잠시 숨을 식혀 보세요."),
    (7, 22, "대서", "大暑", "summer", "뜨거운 한여름 한가운데일수록 차분한 여백 한 뼘이 귀해집니다."),
    (8, 7, "입추", "立秋", "autumn", "아직 남은 더위 끝자락에 선선한 저녁 바람 한 줄기가 섞입니다."),
    (8, 23, "처서", "處暑", "autumn", "여름의 소란이 물러나고, 책장을 넘기기 좋은 고요가 돌아옵니다."),
    (9, 7, "백로", "白露", "autumn", "아침 풀잎에 맑은 이슬이 맺히듯, 생각도 또렷한 문장으로 고입니다."),
    (9, 22, "추분", "秋分", "autumn", "빛과 어둠이 나란히 서는 날, 지나온 계절을 담담히 돌아봅니다."),
    (10, 8, "한로", "寒露", "autumn", "공기가 제법 서늘해지는 저녁, 따뜻한 차와 짧은 글귀가 어울립니다."),
    (10, 23, "상강", "霜降", "autumn", "서리가 내리기 전 마지막 단풍처럼, 오늘의 하루를 곱게 접어 둡니다."),
    (11, 7, "입동", "立冬", "winter", "겨울의 문턱에 서서, 올해 채워 온 페이지들을 조용히 어루만집니다."),
    (11, 22, "소설", "小雪", "winter", "첫눈을 기다리는 마음으로, 하얀 여백 위에 짧은 안부를 남깁니다."),
    (12, 7, "대설", "大雪", "winter", "눈이 소복이 쌓이는 계절, 바깥보다 안쪽의 고요에 귀 기울여 보세요."),
    (12, 21, "동지", "冬至", "winter", "가장 긴 밤의 끝에서, 내일은 아주 조금 더 긴 빛이 찾아옵니다."),
]

SEASON_META: dict[str, dict[str, Any]] = {
    "spring": {"season_kr": "봄", "motif_name": "매화 인장", "color": 0x943E4A},
    "summer": {"season_kr": "여름", "motif_name": "송엽 인장", "color": 0x14533E},
    "autumn": {"season_kr": "가을", "motif_name": "단풍 인장", "color": 0x8E4424},
    "winter": {"season_kr": "겨울", "motif_name": "설화 인장", "color": 0x263E5C},
}


def get_solar_term_info(date_key: str) -> dict[str, Any]:
    """한국 시간 날짜(YYYY-MM-DD)에 해당하는 24절기 및 계절 인장 정보를 반환합니다."""
    try:
        dt = datetime.date.fromisoformat(date_key)
    except ValueError:
        dt = get_kst_now().date()
    md = (dt.month, dt.day)
    chosen = SOLAR_TERMS_24[-1]  # 1월 1~4일은 직전 해 동지 구간
    for term in SOLAR_TERMS_24:
        if (term[0], term[1]) <= md:
            chosen = term
        else:
            break
    _, _, name, hanja, season, whisper = chosen
    meta = SEASON_META[season]
    return {
        "name": name,
        "hanja": hanja,
        "season": season,
        "season_kr": meta["season_kr"],
        "motif_name": meta["motif_name"],
        "color": meta["color"],
        "whisper": whisper,
    }


def get_attendance_chapter(total_days: int) -> str:
    for threshold, title in ATTENDANCE_CHAPTERS:
        if total_days >= threshold:
            return title
    return "첫 장을 펼친 독자"


def get_attendance_quote(date_key: str, user_id: int) -> str:
    digest = int(hashlib.sha256(f"attendance:{date_key}:{user_id}:yeobaek".encode("utf-8")).hexdigest(), 16)
    return ATTENDANCE_QUOTES[digest % len(ATTENDANCE_QUOTES)]


def get_attendance_milestone_whisper(summary: dict[str, Any]) -> str | None:
    if summary.get("already_checked"):
        return None
    streak = int(summary.get("current_streak", 0))
    total = int(summary.get("total_days", 0))
    if streak in ATTENDANCE_MILESTONES:
        return ATTENDANCE_MILESTONES[streak]
    if total in ATTENDANCE_MILESTONES:
        return ATTENDANCE_MILESTONES[total]
    return None


def build_attendance_stamp_board_text(
    summary: dict[str, Any],
    solar_term: dict[str, Any] | None = None,
) -> str:
    recent_days = summary.get("recent_7_days", [])
    strip = " · ".join(
        f"{d['weekday']} {'●' if d['checked'] else '○'}"
        for d in recent_days
    )
    detail_lines = [
        f"• \`{d['short_date']} ({d['weekday']})\` — {'**도장 찍힘 (●)**' if d['checked'] else '비어 있는 여백 (○)'}"
        for d in recent_days
    ]
    first_date = summary.get("first_date") or summary.get("date_key", "")
    term = solar_term or get_solar_term_info(str(summary.get("date_key", get_kst_date_key())))
    return (
        f"**최근 7일 출석 도장판 · {term['name']}({term['hanja']}) {term['motif_name']}**\\n"
        f"\`{strip}\`\\n\\n"
        + "\\n".join(detail_lines)
        + f"\\n\\n-# 절기 메모: {term['whisper']}\\n"
        + f"-# 최장 연속 출석 **{summary.get('longest_streak', 0)}일** · 이번 달 **{summary.get('month_days', 0)}일** · 첫 방문 **{first_date}**"
    )


def build_attendance_history_text(summary: dict[str, Any]) -> str:
    entries = summary.get("recent_entries", [])
    if not entries:
        return "_아직 기록된 출석 이력이 없습니다._"
    lines = ["**최근 서재 발자국 (최대 7건)**"]
    for item in entries:
        note = (item.get("note") or "").strip()
        note_part = f" — “{note}”" if note else " — _남긴 한마디 없음_"
        lines.append(f"• \`{item['date_key']}\` ({item['checked_at']}){note_part}")
    return "\\n".join(lines)


def build_attendance_guild_visitors_text(summary: dict[str, Any]) -> str:
    visitors = summary.get("guild_today_visitors", [])
    total = int(summary.get("guild_today_count", 0))
    if not visitors or total <= 0:
        return "_오늘 이 서재의 첫 번째 방문객이십니다._"
    lines = [f"**오늘 이 서재에 다녀간 분들 (총 {total}명)**"]
    for idx, v in enumerate(visitors, start=1):
        time_only = str(v.get("checked_at", "")).split(" ")
        hm = time_only[1] if len(time_only) >= 2 else ""
        note = (v.get("note") or "").strip()
        note_part = f" · “{note}”" if note else ""
        lines.append(f"{idx}. <@{v['user_id']}> \`{hm}\`{note_part}")
    if total > len(visitors):
        lines.append(f"-# 외 {total - len(visitors)}명이 오늘 서재에 도장을 찍었습니다.")
    return "\\n".join(lines)


def build_attendance_embed(
    summary: dict[str, Any],
    chapter_title: str,
    quote: str,
    expanded: bool = False,
    solar_term: dict[str, Any] | None = None,
) -> discord.Embed:
    term = solar_term or get_solar_term_info(str(summary.get("date_key", get_kst_date_key())))
    already = bool(summary.get("already_checked"))
    title = (
        "오늘은 이미 서재에 다녀가셨습니다"
        if already
        else "오늘의 서재에 도장을 찍었습니다"
    )
    today_note = (summary.get("today_note") or "").strip()
    note_line = f"\\n\\n**오늘 남긴 한마디**\\n{today_note}" if today_note else ""
    milestone = get_attendance_milestone_whisper(summary)
    milestone_line = f"\\n\\n_{milestone}_" if milestone else ""

    embed = discord.Embed(
        title=title,
        description=(
            f"**{term['name']}({term['hanja']}) · {term['motif_name']}** · **{chapter_title}**\\n"
            f"누적 **{summary['total_days']}일** · 연속 **{summary['current_streak']}일째** · 이번 달 **{summary['month_days']}일**\\n\\n"
            f"> {quote}{milestone_line}{note_line}"
        ),
        color=COLOR_PAPER if already else int(term["color"]),
    )
    if expanded:
        embed.add_field(
            name="최근 7일 출석 도장판",
            value=build_attendance_stamp_board_text(summary, solar_term=term)[:1024],
            inline=False,
        )
        embed.add_field(
            name="최근 출석 기록",
            value=build_attendance_history_text(summary)[:1024],
            inline=False,
        )
    embed.set_footer(text=f"여백 서재 출석부 · {term['name']}({term['hanja']}) · {summary['date_key']}")
    return embed


RANK_TIERS: list[tuple[int, str]] = [
    (40, "여백의 고전"),
    (25, "달빛 아래 책장을 넘기는 이"),
    (15, "오래된 서재의 사서"),
    (10, "계절을 기록하는 문장가"),
    (6, "조용한 서재의 단골"),
    (3, "여백을 채우는 이"),
    (1, "첫 페이지를 연 독자"),
]


def get_rank_tier_title(level: int) -> str:
    for threshold, title in RANK_TIERS:
        if level >= threshold:
            return title
    return "첫 페이지를 연 독자"


def get_next_rank_tier_info(level: int, total_pages: int) -> dict[str, Any] | None:
    ascending = sorted(RANK_TIERS, key=lambda item: item[0])
    for threshold, title in ascending:
        if threshold > level:
            needed_total = sum(100 + max(0, lv - 1) * 60 for lv in range(1, threshold))
            pages_left = max(0, needed_total - int(total_pages))
            return {
                "target_level": threshold,
                "title": title,
                "levels_left": threshold - level,
                "pages_left": pages_left,
            }
    return None


def build_rank_roadmap_text(current_level: int) -> str:
    ascending = sorted(RANK_TIERS, key=lambda item: item[0])
    current_tier = get_rank_tier_title(current_level)
    lines = ["**여백 서재 칭호 단계 (7단계)**"]
    for threshold, title in ascending:
        if title == current_tier:
            lines.append(f"• **제{threshold}권 — {title}**  ◀ 현재 자리")
        elif current_level > threshold:
            lines.append(f"• ~~제{threshold}권 — {title}~~ (지나온 권)")
        else:
            lines.append(f"• 제{threshold}권 — {title}")
    return "\\n".join(lines)


def build_rank_detail_text(profile: dict[str, Any]) -> str:
    lv = int(profile["level"])
    total_pages = int(profile["total_pages"])
    remaining = max(0, int(profile["needed_pages"]) - int(profile["current_pages"]))
    gap = int(profile.get("pages_to_next_rank", 0))
    rank_pos = int(profile.get("rank_position", 1))
    next_tier = get_next_rank_tier_info(lv, total_pages)

    gap_line = (
        "• 서재 순위 위치: **현재 이 서재 1위 독자**입니다."
        if rank_pos <= 1
        else f"• 윗자리까지: **#{rank_pos - 1}위까지 {gap:,}쪽** 남음"
    )
    tier_line = (
        f"• 다음 칭호: **제{next_tier['target_level']}권 「{next_tier['title']}」** 까지 "
        f"{next_tier['levels_left']}권 · **{next_tier['pages_left']:,}쪽** 남음"
        if next_tier
        else "• 다음 칭호: **최고 칭호 「여백의 고전」**에 도달했습니다."
    )

    return (
        f"**서재 독서 기록 상세**\\n"
        f"• 현재 권수: **제{lv}권 ({get_rank_tier_title(lv)})**\\n"
        f"• 누적 쪽수: **{total_pages:,}쪽** (다음 권까지 **{remaining:,}쪽** 남음)\\n"
        f"{gap_line}\\n"
        f"{tier_line}\\n"
        f"• 활동 내역: 대화 **{profile['message_count']:,}회** · 출석 **{profile['attendance_count']:,}일** · "
        f"타로 **{profile['tarot_count']:,}회** · 책갈피 **{profile['bookmark_count']:,}건**\\n\\n"
        "**쪽수(경험치)가 조용히 쌓이는 순간**\\n"
        "• 서버 대화: 1분마다 \`8~14쪽\`\\n"
        "• \`/출석\` 서재 도장: \`+30쪽\` (연속 출석 시 최대 \`+30쪽\` 추가)\\n"
        "• \`/오늘의카드\` · \`/세장뽑기\`: \`+10~12쪽\` (3분 쿨다운)\\n"
        "• 책갈피 저장: \`+15쪽\`"
    )


LEADERBOARD_SORT_LABELS: dict[str, str] = {
    "pages": "누적 쪽수순",
    "attendance": "서재 출석순",
    "tarot": "타로 열람순",
    "message": "서재 대화순",
}


def build_leaderboard_text(
    entries: list[dict[str, Any]],
    *,
    viewer_id: int | None = None,
    viewer_profile: dict[str, Any] | None = None,
    sort_by: str = "pages",
    page: int = 1,
    total_pages_count: int = 1,
    total_members: int = 0,
) -> str:
    if not entries:
        return "_아직 이 서재에 쌓인 독서 기록이 없습니다. 대화나 \`/출석\`, \`/오늘의카드\` 로 첫 쪽을 채워 보세요._"

    sort_label = LEADERBOARD_SORT_LABELS.get(sort_by, "누적 쪽수순")
    page_tag = f" · {page}/{total_pages_count}쪽" if total_pages_count > 1 else ""
    count_tag = f" (총 {total_members:,}명)" if total_members > 0 else ""
    lines = [f"**이 서재의 독자 순위표 · {sort_label}{count_tag}{page_tag}**"]

    start_rank = (max(1, page) - 1) * 10 + 1
    for offset_idx, row in enumerate(entries):
        rank_no = start_rank + offset_idx
        uid = int(row["user_id"])
        lv = int(row["level"])
        tier = get_rank_tier_title(lv)
        marker = " **(나)**" if (viewer_id is not None and uid == viewer_id) else ""
        if sort_by == "attendance":
            metric = f"\`출석 {int(row['attendance_count']):,}일\` · {int(row['total_pages']):,}쪽"
        elif sort_by == "tarot":
            metric = f"\`타로 {int(row['tarot_count']):,}회\` · {int(row['total_pages']):,}쪽"
        elif sort_by == "message":
            metric = f"\`대화 {int(row['message_count']):,}회\` · {int(row['total_pages']):,}쪽"
        else:
            metric = f"\`{int(row['total_pages']):,}쪽\`"
        lines.append(f"**{rank_no}위.** <@{uid}>{marker} — 제{lv}권 · {tier} · {metric}")

    if viewer_profile and sort_by == "pages":
        v_pos = int(viewer_profile.get("rank_position", 0))
        v_lv = int(viewer_profile["level"])
        gap = int(viewer_profile.get("pages_to_next_rank", 0))
        gap_note = f" · #{v_pos - 1}위까지 {gap:,}쪽" if v_pos > 1 and gap > 0 else ""
        lines.append(
            f"\\n-# 나의 현재 자리: **{v_pos}위 / {viewer_profile['total_members']}명** "
            f"(제{v_lv}권 · {int(viewer_profile['total_pages']):,}쪽{gap_note})"
        )
    return "\\n".join(lines)


def build_rank_embed(
    profile: dict[str, Any],
    reader_name: str,
    leaderboard: list[dict[str, Any]],
    expanded: bool = False,
) -> discord.Embed:
    lv = int(profile["level"])
    tier = get_rank_tier_title(lv)
    rank_label = (
        f"서버 #{profile['rank_position']}위 / {profile['total_members']}명"
        if int(profile.get("total_members", 0)) > 0
        else "개인 서재 기록"
    )
    embed = discord.Embed(
        title=f"{reader_name}님의 서재 랭크 카드",
        description=(
            f"**{rank_label}** · **제{lv}권 ({tier})**\\n"
            f"진행도: \`{profile['current_pages']:,} / {profile['needed_pages']:,}쪽 ({profile['progress_pct']}%)\` · "
            f"누적 \`{profile['total_pages']:,}쪽\`"
        ),
        color=COLOR_UPRIGHT,
    )
    if expanded:
        embed.add_field(
            name="상세 독서 기록",
            value=build_rank_detail_text(profile)[:1024],
            inline=False,
        )
        embed.add_field(
            name="서재 순위표",
            value=build_leaderboard_text(leaderboard, viewer_id=int(profile["user_id"]))[:1024],
            inline=False,
        )
    embed.set_footer(text=f"여백 서재 랭크 · {get_kst_date_key()}")
    return embed


def search_tarot_cards(
    deck: list[dict[str, Any]],
    query: str,
    limit: int = 25,
) -> list[dict[str, Any]]:
    """카드 이름(한/영), 코드, 로마 숫자, 아르카나, 키워드로 78장 도감을 검색합니다."""
    q = (query or "").strip().lower()
    if not q:
        return deck[:limit]
    q_compact = q.replace(" ", "")

    scored: list[tuple[int, int, dict[str, Any]]] = []
    for idx, card in enumerate(deck):
        code = str(card.get("code", "")).lower()
        name_kr = str(card.get("nameKr", "")).lower()
        name_kr_compact = name_kr.replace(" ", "")
        name_en = str(card.get("nameEn", "")).lower()
        numeral = str(card.get("numeral", "")).lower()
        arcana_label = str(card.get("arcanaLabel", "")).lower()
        up_keywords = [str(k).lower() for k in card.get("upright", {}).get("keywords", [])]
        rev_keywords = [str(k).lower() for k in card.get("reversed", {}).get("keywords", [])]
        all_keywords = up_keywords + rev_keywords
        text_blob = " ".join(
            [
                str(card.get("upright", {}).get("quote", "")),
                str(card.get("upright", {}).get("note", "")),
                str(card.get("reversed", {}).get("quote", "")),
                str(card.get("reversed", {}).get("note", "")),
            ]
        ).lower()

        score = 0
        if q in (code, name_kr, name_en, numeral) or q_compact == name_kr_compact:
            score = 100
        elif (
            name_kr.startswith(q)
            or name_kr_compact.startswith(q_compact)
            or name_en.startswith(q)
            or code.startswith(q)
            or arcana_label.startswith(q)
        ):
            score = 80
        elif (
            q in name_kr
            or q_compact in name_kr_compact
            or q in name_en
            or q in code
            or q in arcana_label
            or (len(q) >= 2 and q in numeral)
        ):
            score = 65
        elif any(q in kw or q_compact in kw.replace(" ", "") for kw in all_keywords):
            score = 45
        elif len(q) >= 2 and q in text_blob:
            score = 25

        if score > 0:
            scored.append((score, -idx, card))

    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [item[2] for item in scored[:limit]]


def find_tarot_card(deck: list[dict[str, Any]], query: str) -> dict[str, Any] | None:
    """입력된 검색어에 가장 잘 맞는 카드 1장을 찾아 반환합니다."""
    q = (query or "").strip().lower()
    if not q:
        return None
    q_compact = q.replace(" ", "")
    for card in deck:
        if q in (
            str(card.get("code", "")).lower(),
            str(card.get("nameKr", "")).lower(),
            str(card.get("nameEn", "")).lower(),
        ) or q_compact == str(card.get("nameKr", "")).lower().replace(" ", ""):
            return card
    matches = search_tarot_cards(deck, query, limit=1)
    return matches[0] if matches else None


def build_tarot_dict_embed(card: dict[str, Any]) -> discord.Embed:
    up = card["upright"]
    rev = card["reversed"]
    symbolism = ARCANA_SYMBOLISM.get(card.get("arcana", ""), "")
    embed = discord.Embed(
        title=f"{card['numeral']}. {card['nameKr']} ({card['nameEn']})",
        description=(
            f"**{card['arcanaLabel']}** · 코드 \`{card['code']}\`\\n"
            f"> {symbolism}"
        ),
        color=COLOR_UPRIGHT,
    )
    embed.add_field(
        name=f"정방향 · {' · '.join(up['keywords'])}",
        value=(
            f"> {up['quote']}\\n"
            f"**질문:** {up['question']}\\n"
            f"_{up['note']}_"
        )[:1024],
        inline=False,
    )
    embed.add_field(
        name=f"역방향 · {' · '.join(rev['keywords'])}",
        value=(
            f"> {rev['quote']}\\n"
            f"**질문:** {rev['question']}\\n"
            f"_{rev['note']}_"
        )[:1024],
        inline=False,
    )
    embed.set_footer(text=f"여백 78장 서재 도감 · {get_kst_date_key()}")
    return embed


ARCANA_DISPLAY_META: list[tuple[str, str, str]] = [
    ("major", "메이저 아르카나 (큰 장면)", "삶의 큰 국면과 마음의 태도를 비추는 문장이 자주 머뭅니다."),
    ("wands", "완드 · 불 (열정과 의지)", "마음속 불씨와 앞으로 나아가려는 의지의 온기가 자주 찾아옵니다."),
    ("cups", "컵 · 물 (감정과 다정함)", "감정의 결, 사람 사이의 거리, 속마음을 비추는 문장이 자주 스칩니다."),
    ("swords", "소드 · 바람 (사유와 기준)", "생각을 맑게 정돈하고 스스로에게 정직해지는 언어가 자주 놓입니다."),
    ("pentacles", "펜타클 · 대지 (일상과 결실)", "매일의 습관과 시간을 들여 쌓아 올리는 단단한 결이 자주 모입니다."),
]


def build_my_library_arcana_text(library: dict[str, Any]) -> str:
    counts = library.get("arcana_counts", {})
    total = int(library.get("total_arcana_draws", 0))
    dominant = library.get("dominant_arcana")
    if total <= 0:
        return (
            "**내 마음에 자주 머문 결 (아르카나 분포)**\\n"
            "_아직 펼쳐진 타로 카드가 없습니다. \`/오늘의카드\` 나 \`/세장뽑기\` 를 펼치면 서재에 머무는 결이 조용히 기록됩니다._"
        )

    lines = [f"**내 마음에 자주 머문 결 (총 {total}장 기록)**"]
    for key, label, _ in ARCANA_DISPLAY_META:
        cnt = int(counts.get(key, 0))
        pct = int(round((cnt / total) * 100)) if total > 0 else 0
        mark = " **← 가장 자주 마주친 결**" if dominant == key and cnt > 0 else ""
        lines.append(f"• **{label}**: \`{cnt}장\` ({pct}%){mark}")

    for key, _, desc in ARCANA_DISPLAY_META:
        if key == dominant:
            lines.append(f"\\n> {desc}")
            break
    return "\\n".join(lines)


def build_my_library_footprint_text(
    library: dict[str, Any],
    chapter_title: str,
    tier_title: str,
    *,
    is_self: bool,
) -> str:
    rank = library.get("rank_profile", {})
    att = library.get("attendance", {})
    bm_cnt = int(library.get("bookmark_count", 0))
    latest_bm = library.get("latest_bookmark")

    lines = [
        "**서재 발자취 요약**",
        f"• **서재 권수 · 칭호**: 제{rank.get('level', 1)}권 ({tier_title}) · 서버 **#{rank.get('rank_position', 1)}위 / {rank.get('total_members', 1)}명**",
        f"• **누적 쪽수**: \`{int(rank.get('total_pages', 0)):,}쪽\` (대화 {rank.get('message_count', 0)}회 · 출석 {rank.get('attendance_count', 0)}회 · 타로 {rank.get('tarot_count', 0)}회)",
        f"• **서재 출석부**: {chapter_title} · 누적 **{att.get('total_days', 0)}일** · 연속 **{att.get('current_streak', 0)}일째** (최장 {att.get('longest_streak', 0)}일)",
        f"• **보관 중인 책갈피**: \`{bm_cnt}개\`",
    ]
    if is_self and latest_bm:
        cards = latest_bm.get("cards") or []
        card_names = ", ".join(str(c.get("name_kr", "")) for c in cards if c.get("name_kr"))
        memo = (latest_bm.get("memo") or "").strip()
        memo_part = f" — “{memo}”" if memo else ""
        lines.append(f"\\n-# 가장 최근 끼워 둔 책갈피 ({latest_bm.get('created_at', '')}): **{card_names}**{memo_part}")
    elif not is_self and bm_cnt > 0:
        lines.append("\\n-# 개인 책갈피의 상세 문장과 한 줄 기록은 본인만 열람할 수 있습니다.")
    return "\\n".join(lines)


def build_my_library_embed(
    library: dict[str, Any],
    reader_name: str,
    tier_title: str,
    chapter_title: str,
    solar_term: dict[str, Any],
    *,
    is_self: bool,
) -> discord.Embed:
    rank = library.get("rank_profile", {})
    att = library.get("attendance", {})
    embed = discord.Embed(
        title=f"{reader_name}님의 서재 요약표",
        description=(
            f"**제{rank.get('level', 1)}권 ({tier_title})** · 서버 **#{rank.get('rank_position', 1)}위** · "
            f"출석 **{att.get('total_days', 0)}일** · 책갈피 **{library.get('bookmark_count', 0)}개**\\n"
            f"-# {solar_term['name']}({solar_term['hanja']}) · {solar_term['motif_name']}"
        ),
        color=int(solar_term["color"]),
    )
    embed.add_field(
        name="내 마음에 자주 머문 결",
        value=build_my_library_arcana_text(library)[:1024],
        inline=False,
    )
    embed.add_field(
        name="서재 발자취 요약",
        value=build_my_library_footprint_text(library, chapter_title, tier_title, is_self=is_self)[:1024],
        inline=False,
    )
    embed.set_footer(text=f"여백 내 서재 · {att.get('date_key', get_kst_date_key())}")
    return embed

HAS_COMPONENTS_V2 = (
    hasattr(discord.ui, "LayoutView")
    and hasattr(discord.ui, "Container")
    and hasattr(discord.ui, "TextDisplay")
    and hasattr(discord.ui, "Separator")
    and hasattr(discord.ui, "ActionRow")
    and hasattr(discord.ui, "MediaGallery")
    and hasattr(discord, "MediaGalleryItem")
)


async def _send_ephemeral_error(interaction: discord.Interaction, message: str) -> None:
    try:
        if interaction.response.is_done():
            await interaction.followup.send(message, ephemeral=True)
        else:
            await interaction.response.send_message(message, ephemeral=True)
    except Exception:
        pass


def build_collapsible_item(
    label: str,
    components: list[dict[str, Any]],
    *,
    description: str | None = None,
    expanded: bool = False,
) -> dict[str, Any]:
    """Discord Components V2 Collapsible(type=24) 하위 항목 생성"""
    item: dict[str, Any] = {
        "label": label[:100],
        "expanded": expanded,
        "components": components,
    }
    if description:
        item["description"] = description[:100]
    return item


def build_collapsible_component(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Discord Components V2 네이티브 접기 컴포넌트(type=24) 페이로드 생성"""
    return {
        "type": 24,
        "items": items[:10],
    }


def inject_collapsible_into_v2_payload(
    payload: list[dict[str, Any]],
    collapsible: dict[str, Any],
    placement: str = "inside_container",
) -> list[dict[str, Any]]:
    result = [dict(comp) for comp in payload]
    if placement == "inside_container":
        for comp in result:
            if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                children = list(comp["components"])
                insert_idx = len(children)
                for idx, child in enumerate(children):
                    if child.get("type") == 1:  # ActionRow 바로 위에 접기(Collapsible) 배치
                        insert_idx = idx
                        break
                children.insert(insert_idx, collapsible)
                children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                comp["components"] = children
                return result
    result.append(collapsible)
    return result


def _get_card_number_rank(card: dict[str, Any]) -> tuple[int | None, str | None]:
    code = str(card.get("code", ""))
    arcana = str(card.get("arcana", ""))
    suffix = code[1:]
    if not suffix.isdigit():
        return None, None
    n = int(suffix)
    if arcana == "major":
        return n, None
    if 1 <= n <= 10:
        return n, None
    court_map = {
        11: "시종(탐구와 첫 배움)",
        12: "기사(실행과 움직임)",
        13: "여왕(내면의 수용과 성숙)",
        14: "왕(책임과 노련한 통솔)",
    }
    return n, court_map.get(n)


def _get_numerology_nuance(rank: int | None, is_major: bool, court_role: str | None) -> str:
    if court_role:
        return f"인물 카드인 {court_role}의 결이 담겨 있어, 주변의 특정 인물 또는 지금 내가 취해야 할 성숙한 태도를 비춥니다."
    if rank is None:
        return ""
    if is_major:
        if rank <= 7:
            return "메이저 전반부(0~VII)에 해당해 자아를 세우고 세상으로 첫 발을 내딛는 국면입니다."
        if rank <= 14:
            return "메이저 중반부(VIII~XIV)에 해당해 내면의 시험을 거쳐 균형과 성숙을 배우는 국면입니다."
        return "메이저 후반부(XV~XXI)에 해당해 오래된 틀을 벗고 더 깊은 해방과 완성으로 나아가는 국면입니다."
    pip_map = {
        1: "숫자 1(에이스)은 순수한 씨앗과 새로운 가능성의 시작을 뜻합니다.",
        2: "숫자 2는 두 마음이나 선택 사이의 균형과 조율을 뜻합니다.",
        3: "숫자 3은 첫 결실과 확장, 타인과의 협력을 뜻합니다.",
        4: "숫자 4는 안정된 틀과 잠시 숨을 고르는 휴식을 뜻합니다.",
        5: "숫자 5는 익숙한 균형이 흔들리며 찾아오는 변화와 성장통을 뜻합니다.",
        6: "숫자 6은 흔들림 뒤 찾아오는 조화, 회복, 나눔의 흐름을 뜻합니다.",
        7: "숫자 7은 내면의 점검, 신중한 전략과 인내의 시간을 뜻합니다.",
        8: "숫자 8은 속도감 있는 전개, 숙련, 몰입의 단계를 뜻합니다.",
        9: "숫자 9는 완성 직전의 충만함과 홀로 서는 성숙을 뜻합니다.",
        10: "숫자 10은 한 주기의 매듭과 다음 장으로 넘어가기 전의 정리를 뜻합니다.",
    }
    return pip_map.get(rank, "")


def build_card_structural_notes(
    card: dict[str, Any],
    is_reversed: bool,
    theme: str = "general",
) -> list[str]:
    arcana = str(card.get("arcana", "major"))
    elem_name, elem_trait = ELEMENT_BY_ARCANA.get(arcana, ELEMENT_BY_ARCANA["major"])
    rank, court_role = _get_card_number_rank(card)
    num_nuance = _get_numerology_nuance(rank, arcana == "major", court_role)
    lens_pair = THEME_ARCANA_LENS.get(theme, THEME_ARCANA_LENS["general"]).get(
        arcana, THEME_ARCANA_LENS["general"]["major"]
    )
    lens_text = lens_pair[1] if is_reversed else lens_pair[0]
    notes = [f"원소·아르카나: {card.get('arcanaLabel', '')} · {elem_name}({elem_trait})"]
    if num_nuance:
        notes.append(f"수비학·단계: {num_nuance}")
    notes.append(f"주제 초점({TAROT_THEMES.get(theme, TAROT_THEMES['general'])['label']}): {lens_text}")
    return notes


def build_card_commentary(
    card: dict[str, Any],
    is_reversed: bool,
    theme: str = "general",
) -> str:
    orientation = card["reversed"] if is_reversed else card["upright"]
    keywords_inline = ", ".join(orientation["keywords"])
    arcana = str(card.get("arcana", "major"))
    symbolism = ARCANA_SYMBOLISM.get(arcana, "")
    elem_name, elem_trait = ELEMENT_BY_ARCANA.get(arcana, ELEMENT_BY_ARCANA["major"])
    rank, court_role = _get_card_number_rank(card)
    num_nuance = _get_numerology_nuance(rank, arcana == "major", court_role)
    theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
    lens_pair = THEME_ARCANA_LENS.get(theme, THEME_ARCANA_LENS["general"]).get(
        arcana, THEME_ARCANA_LENS["general"]["major"]
    )
    theme_lens = lens_pair[1] if is_reversed else lens_pair[0]

    reversal_map = {
        "major": f"역방향 메이저 「{card['nameKr']}」는 변화가 멈춘 것이 아니라, 바깥으로 드러나기 전 내면에서 먼저 익어 가는 전환({keywords_inline})을 뜻합니다.",
        "wands": f"역방향 완드 「{card['nameKr']}」는 열정이 사라진 것이 아니라, 분산된 에너지를 잠시 회수해 불씨({keywords_inline})를 다시 모으라는 신호입니다.",
        "cups": f"역방향 컵 「{card['nameKr']}」는 바깥을 향하던 감정의 결({keywords_inline})을 안쪽으로 돌려, 나 자신의 속마음을 먼저 다독이라는 신호입니다.",
        "swords": f"역방향 소드 「{card['nameKr']}」는 날 선 긴장이 서서히 풀리거나 과도한 생각({keywords_inline})을 내려놓아야 명료함이 돌아옴을 보여 줍니다.",
        "pentacles": f"역방향 펜타클 「{card['nameKr']}」는 결과를 서두르기보다 현실의 기반과 리듬({keywords_inline})을 차분히 재정비할 때임을 알려 줍니다.",
    }
    if is_reversed:
        direction_guide = reversal_map.get(
            arcana,
            f"역방향으로 놓인 「{card['nameKr']}」 카드는 바깥으로 서두르기 전에 안쪽의 흐름({keywords_inline})을 한 번 더 살펴보라는 조용한 쉼표입니다.",
        )
    else:
        direction_guide = (
            f"정방향으로 펼쳐진 「{card['nameKr']}」 카드는 {elem_name}의 결({keywords_inline})이 "
            "막힘없이 자연스럽게 흐르고 있음을 보여 주는 단정한 신호입니다."
        )

    num_line = f" {num_nuance}" if num_nuance else ""
    return (
        f"**해설 · {card['nameKr']} ({'역방향' if is_reversed else '정방향'}) · {theme_meta['label']}**\\n"
        f"-# {card.get('arcanaLabel', '')} · 원소 {elem_name}({elem_trait})\\n"
        f"{orientation['note']} {symbolism}{num_line}\\n\\n"
        f"{direction_guide}\\n"
        f"**[{theme_meta['label']} 초점]** {theme_lens}\\n"
        f"-# 키워드({' · '.join(orientation['keywords'])}) 중 지금 마음에 가장 또렷이 닿는 단어 하나를 골라 질문에 답해 보세요."
    )


def analyze_three_spread(
    drawn: list[tuple[str, dict[str, Any], bool]],
    theme: str = "general",
    layout: str = "timeline",
) -> dict[str, Any]:
    reversed_count = sum(1 for _, _, rev in drawn if rev)
    major_count = sum(1 for _, c, _ in drawn if c.get("arcana") == "major")
    theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
    layout_meta = THREE_SPREAD_LAYOUTS.get(layout, THREE_SPREAD_LAYOUTS["timeline"])

    overview = ""
    if major_count >= 2:
        overview += f"세 장 중 {major_count}장이 메이저 아르카나로 놓여, 가벼운 하루의 기분보다 삶의 태도와 방향을 가르는 묵직한 장면이 펼쳐졌습니다. "
    if reversed_count == 0:
        overview += "세 장 모두 정방향으로 이어져, 에너지가 밖으로 자연스럽게 뻗어 나가며 흐름이 막힘없이 전개되는 국면입니다."
    elif reversed_count == 3:
        overview += "세 장 모두 역방향으로 놓여, 바깥의 속도를 잠시 늦추고 내면의 기준과 호흡을 정돈할 때 가장 단단한 해법이 열리는 시기입니다."
    elif reversed_count == 1:
        rev_pos, rev_card, _ = next((p, c, r) for p, c, r in drawn if r)
        overview += f"대체로 순탄한 흐름 속에 [{rev_pos}]의 「{rev_card['nameKr']}」(역방향)가 핵심 점검 지점으로 놓여, 이 대목만 차분히 살피면 전체가 매끄럽게 풀립니다."
    else:
        up_pos, up_card, _ = next((p, c, r) for p, c, r in drawn if not r)
        overview += f"내면의 재정비가 두드러지는 가운데 [{up_pos}]의 「{up_card['nameKr']}」(정방향)가 지금 가장 믿고 기댈 수 있는 중심축 역할을 합니다."

    suit_counts: dict[str, int] = {"major": 0, "wands": 0, "cups": 0, "swords": 0, "pentacles": 0}
    for _, card, _ in drawn:
        arc = str(card.get("arcana", "major"))
        suit_counts[arc] = suit_counts.get(arc, 0) + 1

    has_fire = suit_counts["wands"] > 0
    has_water = suit_counts["cups"] > 0
    has_air = suit_counts["swords"] > 0
    has_earth = suit_counts["pentacles"] > 0

    if suit_counts["wands"] >= 2:
        elemental = "불(완드)의 결이 강하게 모여 있어, 망설이기보다 직접 실행하고 열정을 표현할 때 답이 또렷해집니다."
    elif suit_counts["cups"] >= 2:
        elemental = "물(컵)의 결이 깊게 모여 있어, 계산이나 조건보다 진심·공감·감정의 온도를 우선해야 흐름이 풀립니다."
    elif suit_counts["swords"] >= 2:
        elemental = "바람(소드)의 결이 강하게 모여 있어, 생각을 맑게 정리하고 솔직한 언어로 선을 긋는 명료함이 핵심입니다."
    elif suit_counts["pentacles"] >= 2:
        elemental = "대지(펜타클)의 결이 단단히 모여 있어, 눈에 보이는 실천·시간·현실적 기반을 차곡차곡 쌓는 편이 가장 정확합니다."
    elif has_fire and has_air and not has_water and not has_earth:
        elemental = "불(완드)과 바람(소드)이 서로를 키우는 상생 배치라, 떠오른 생각과 결단이 빠르게 행동으로 번지는 명쾌한 흐름입니다."
    elif has_water and has_earth and not has_fire and not has_air:
        elemental = "물(컵)과 대지(펜타클)가 서로를 품는 안정적 상생 배치라, 따뜻한 마음이 현실의 신뢰와 꾸준한 결실로 이어집니다."
    elif has_fire and has_water:
        elemental = "불(완드)의 추진력과 물(컵)의 섬세한 감정이 함께 놓여 있어, 서두르고 싶은 마음과 조심스러운 속마음 사이의 온도 조절이 관건입니다."
    elif has_air and has_earth:
        elemental = "바람(소드)의 이상·판단과 대지(펜타클)의 현실 속도가 맞물려 있어, 머릿속 기준을 현실적인 작은 단계로 낮추면 실행력이 살아납니다."
    elif major_count == 3:
        elemental = "세 장 모두 원형(메이저)으로만 구성되어, 일상적 변수보다 내면의 선택과 시대의 흐름이 크게 작동하는 특별한 배치입니다."
    else:
        active_elems = [ELEMENT_BY_ARCANA[k][0] for k in ("major", "wands", "cups", "swords", "pentacles") if suit_counts[k] > 0]
        elemental = f"{' · '.join(active_elems)}의 결이 고루 섞여 있어, 어느 한쪽에 치우치지 않고 균형 있게 상황을 바라볼 수 있는 배치입니다."

    rank_infos = [_get_card_number_rank(c) for _, c, _ in drawn]
    numeric_ranks = [r for r, _ in rank_infos if r is not None]
    court_indices = [idx for idx, (_, role) in enumerate(rank_infos) if role is not None]
    rank_counts: dict[int, int] = {}
    for num in numeric_ranks:
        rank_counts[num] = rank_counts.get(num, 0) + 1
    repeated = next(((k, v) for k, v in rank_counts.items() if v >= 2), None)

    if repeated:
        rep_num, rep_cnt = repeated
        rep_hints = {
            1: "새로운 문이 열리는 시작의 에너지가 겹쳐 있습니다.",
            2: "균형·선택·관계의 조율이 거듭 강조되고 있습니다.",
            3: "확장과 표현, 첫 결실의 흐름이 선명하게 겹칩니다.",
            4: "기반을 다지고 안정된 자리를 지키는 과제가 강조됩니다.",
            5: "변화의 문턱을 건너는 성장통과 전환의 신호가 겹칩니다.",
            6: "조화와 회복, 마음을 주고받는 흐름이 반복됩니다.",
            7: "신중한 성찰과 내면의 전략 점검이 필요한 대목입니다.",
            8: "빠른 전개와 집중, 습관의 축적이 핵심으로 드러납니다.",
            9: "완성에 가까운 성숙과 자기 확신이 거듭 비칩니다.",
            10: "한 챕터를 마무리하고 새 여백을 준비하는 매듭의 신호입니다.",
        }
        structural = f"수비학적으로 숫자 {rep_num}이 {rep_cnt}번 반복되어, {rep_hints.get(rep_num, '같은 단계의 메시지가 강하게 강조되고 있습니다.')}"
    elif len(court_indices) >= 2:
        structural = f"인물(코트) 카드가 {len(court_indices)}장 등장해, 사건 자체보다 사람 사이의 태도와 역할 변화가 핵심 변수로 작용하고 있습니다."
    elif len(numeric_ranks) == 3 and numeric_ranks[0] < numeric_ranks[1] < numeric_ranks[2]:
        structural = f"카드의 숫자가 상승하는 흐름({numeric_ranks[0]} → {numeric_ranks[1]} → {numeric_ranks[2]})을 그려, 시간이 갈수록 경험이 쌓이고 국면이 무르익어 가는 전개입니다."
    elif len(numeric_ranks) == 3 and numeric_ranks[0] > numeric_ranks[1] > numeric_ranks[2]:
        structural = f"카드의 숫자가 비워지는 흐름({numeric_ranks[0]} → {numeric_ranks[1]} → {numeric_ranks[2]})을 그려, 복잡한 짐을 덜어내고 본질과 초심으로 돌아갈수록 명쾌해지는 전개입니다."
    elif len(court_indices) == 1:
        c_idx = court_indices[0]
        c_pos = drawn[c_idx][0]
        c_role = rank_infos[c_idx][1]
        structural = f"[{c_pos}] 자리에 인물 카드({c_role})가 놓여, 그 자리에 해당하는 사람이나 내면의 성숙한 태도가 중요한 열쇠가 됩니다."
    else:
        pos_list = layout_meta["positions"]
        structural = f"세 장이 서로 다른 단계의 수비학 결을 이루며, [{pos_list[0]}]의 씨앗이 [{pos_list[1]}]을 거쳐 [{pos_list[2]}]으로 입체적으로 이어집니다."

    center_card = drawn[1] if len(drawn) > 1 else drawn[0]
    anchor_card = drawn[2] if len(drawn) > 2 else drawn[0]
    anchor_arc = str(anchor_card[1].get("arcana", "major"))
    anchor_pair = THEME_ARCANA_LENS.get(theme, THEME_ARCANA_LENS["general"]).get(
        anchor_arc, THEME_ARCANA_LENS["general"]["major"]
    )
    anchor_lens = anchor_pair[1] if anchor_card[2] else anchor_pair[0]
    theme_synthesis = (
        f"[{theme_meta['label']} 종합] 중심의 「{center_card[1]['nameKr']}」({'역방향' if center_card[2] else '정방향'})를 지나 "
        f"「{anchor_card[1]['nameKr']}」({'역방향' if anchor_card[2] else '정방향'})로 향하는 흐름입니다. {anchor_lens}"
    )

    return {
        "overview": overview,
        "elemental": elemental,
        "structural": structural,
        "theme_synthesis": theme_synthesis,
        "structural_notes": [overview, f"원소 역학: {elemental}", f"수비학·인물 구조: {structural}", theme_synthesis],
    }


def build_three_spread_commentary(
    drawn: list[tuple[str, dict[str, Any], bool]],
    theme: str = "general",
    layout: str = "timeline",
) -> str:
    analysis = analyze_three_spread(drawn, theme=theme, layout=layout)
    theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
    layout_meta = THREE_SPREAD_LAYOUTS.get(layout, THREE_SPREAD_LAYOUTS["timeline"])

    lines = [
        f"**세 장 흐름 해설 · {layout_meta['label']} ({theme_meta['label']})**",
        analysis["overview"],
        f"• **원소 역학**: {analysis['elemental']}",
        f"• **수비학 · 구조**: {analysis['structural']}",
        f"• **{analysis['theme_synthesis']}**",
        "",
    ]
    hints = layout_meta["hints"]
    for idx, (position, card, is_reversed) in enumerate(drawn):
        orientation = card["reversed"] if is_reversed else card["upright"]
        direction_label = "역방향" if is_reversed else "정방향"
        kw = " · ".join(orientation["keywords"])
        hint = hints[idx] if idx < len(hints) else ""
        lines.append(
            f"**[{position}] {card['nameKr']} ({direction_label})**\\n"
            f"{orientation['note']} ({kw}) — {hint}"
        )

    return "\\n".join(lines)


def build_single_card_embed(
    card: dict[str, Any],
    is_reversed: bool,
    mode_label: str,
    expanded: bool = False,
) -> discord.Embed:
    orientation = card["reversed"] if is_reversed else card["upright"]
    direction_label = "역방향" if is_reversed else "정방향"
    keywords = " · ".join(orientation["keywords"])

    embed = discord.Embed(
        title=f"{card['numeral']}. {card['nameKr']} ({card['nameEn']})",
        description=(
            f"**{card['arcanaLabel']} · {direction_label}**\\n"
            f"_{keywords}_\\n\\n"
            f"> {orientation['quote']}"
        ),
        color=COLOR_REVERSED if is_reversed else COLOR_UPRIGHT,
    )
    embed.add_field(
        name="오늘의 질문 하나",
        value=orientation["question"],
        inline=False,
    )
    if expanded:
        embed.add_field(
            name="카드 해설",
            value=build_card_commentary(card, is_reversed),
            inline=False,
        )
    embed.set_footer(text=f"여백 · {mode_label} · {get_kst_date_key()}")
    return embed


def build_three_cards_embed(
    drawn: list[tuple[str, dict[str, Any], bool]],
    expanded: bool = False,
) -> discord.Embed:
    embed = discord.Embed(
        title="세 장 뽑기 — 지난날과 오늘, 그리고 내일",
        description="시간의 결을 따라 조용히 세 장의 책갈피를 펼쳤습니다.",
        color=COLOR_PAPER,
    )

    for position, card, is_reversed in drawn:
        orientation = card["reversed"] if is_reversed else card["upright"]
        direction_label = "역방향" if is_reversed else "정방향"
        embed.add_field(
            name=f"[{position}] {card['nameKr']} · {direction_label}",
            value=(
                f"_{' · '.join(orientation['keywords'])}_\\n"
                f"{orientation['quote']}\\n"
                f"**질문:** {orientation['question']}"
            ),
            inline=False,
        )

    if expanded:
        embed.add_field(
            name="흐름 해설",
            value=build_three_spread_commentary(drawn)[:1024],
            inline=False,
        )

    embed.set_footer(text=f"여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로 · {get_kst_date_key()}")
    return embed


class BookmarkMemoModal(discord.ui.Modal, title="책갈피에 한 줄 기록 남기기"):
    memo_input = discord.ui.TextInput(
        label="지금 마음을 닮은 한 줄 기록 (선택)",
        style=discord.TextStyle.paragraph,
        placeholder="예: 서두르지 않고 오늘의 문장 하나만 천천히 읽어 보기로 했다.",
        required=False,
        max_length=200,
    )

    def __init__(
        self,
        storage: BookmarkStorage,
        spread_type: str,
        cards_payload: list[dict[str, Any]],
        initial_memo: str = "",
        bookmark_id: int | None = None,
    ) -> None:
        super().__init__()
        self.storage = storage
        self.spread_type = spread_type
        self.cards_payload = cards_payload
        self.bookmark_id = bookmark_id
        if initial_memo:
            self.memo_input.default = initial_memo

    async def on_submit(self, interaction: discord.Interaction) -> None:
        memo_text = (self.memo_input.value or "").strip()
        if self.bookmark_id is not None:
            updated = await self.storage.update_memo(
                user_id=interaction.user.id,
                bookmark_id=self.bookmark_id,
                memo=memo_text,
            )
            if updated:
                await interaction.response.send_message(
                    "책갈피의 한 줄 기록을 고쳐 적었습니다. \`/책갈피\`에서 다시 펼쳐 볼 수 있어요.",
                    ephemeral=True,
                )
            else:
                await interaction.response.send_message(
                    "해당 책갈피를 찾지 못했습니다.",
                    ephemeral=True,
                )
            return

        saved_id = await self.storage.add_bookmark(
            user_id=interaction.user.id,
            spread_type=self.spread_type,
            cards=self.cards_payload,
            memo=memo_text,
        )
        guild_id = interaction.guild_id or 0
        reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
        await self.storage.add_rank_pages(
            guild_id=guild_id,
            user_id=interaction.user.id,
            display_name=reader_name,
            delta_pages=15,
            source="bookmark",
        )
        memo_preview = f"\\n> {memo_text}" if memo_text else ""
        await interaction.response.send_message(
            f"책갈피 #{saved_id} 에 조용히 끼워 두었습니다. (+15쪽 기록){memo_preview}",
            ephemeral=True,
        )


class AttendanceNoteModal(discord.ui.Modal, title="오늘 출석부에 한마디 남기기"):
    note_input = discord.ui.TextInput(
        label="오늘의 마음 한 줄 (선택, 최대 80자)",
        style=discord.TextStyle.short,
        placeholder="예: 따뜻한 차 한 잔과 함께 하루를 천천히 시작해 봅니다.",
        required=False,
        max_length=80,
    )

    def __init__(
        self,
        storage: BookmarkStorage,
        date_key: str,
        initial_note: str = "",
    ) -> None:
        super().__init__()
        self.storage = storage
        self.date_key = date_key
        if initial_note:
            self.note_input.default = initial_note

    async def on_submit(self, interaction: discord.Interaction) -> None:
        note_text = (self.note_input.value or "").strip()
        updated = await self.storage.update_attendance_note(
            user_id=interaction.user.id,
            date_key=self.date_key,
            note=note_text,
        )
        if not updated:
            await interaction.response.send_message(
                "오늘 출석 기록을 찾지 못했습니다. 먼저 \`/출석\` 으로 도장을 찍어 주세요.",
                ephemeral=True,
            )
            return
        if note_text:
            await interaction.response.send_message(
                f"오늘({self.date_key}) 출석부에 한마디를 적어 두었습니다.\\n> {note_text}",
                ephemeral=True,
            )
        else:
            await interaction.response.send_message(
                f"오늘({self.date_key}) 출석부의 한마디를 비워 여백으로 남겨 두었습니다.",
                ephemeral=True,
            )


class AttendanceFallbackView(discord.ui.View):
    """discord.py 2.6 미만 환경용 /출석 폴백 뷰"""

    def __init__(
        self,
        storage: BookmarkStorage,
        author_id: int,
        summary: dict[str, Any],
        chapter_title: str,
        quote: str,
    ) -> None:
        super().__init__(timeout=600)
        self.storage = storage
        self.author_id = author_id
        self.summary = summary
        self.chapter_title = chapter_title
        self.quote = quote
        self.expanded = False

    @discord.ui.button(label="7일 도장판 펼치기", style=discord.ButtonStyle.primary)
    async def toggle_board(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        self.expanded = not self.expanded
        button.label = "7일 도장판 접기" if self.expanded else "7일 도장판 펼치기"
        embed = build_attendance_embed(
            self.summary,
            self.chapter_title,
            self.quote,
            expanded=self.expanded,
        )
        await interaction.response.edit_message(embed=embed, view=self)

    @discord.ui.button(label="오늘의 한마디 남기기", style=discord.ButtonStyle.secondary)
    async def edit_note(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if interaction.user.id != self.author_id:
            await interaction.response.send_message(
                "도장을 찍은 본인만 출석부 한마디를 적을 수 있어요.",
                ephemeral=True,
            )
            return
        modal = AttendanceNoteModal(
            storage=self.storage,
            date_key=self.summary["date_key"],
            initial_note=self.summary.get("today_note", ""),
        )
        await interaction.response.send_modal(modal)


class SaveBookmarkView(discord.ui.View):
    """discord.py 2.6 미만 환경용 폴백 뷰 (해설·이미지 접기/펼치기 지원)"""

    def __init__(
        self,
        storage: BookmarkStorage,
        author_id: int,
        spread_type: str,
        cards_payload: list[dict[str, Any]],
        embed_builder: Any,
        image_builder: Any | None = None,
        button_label: str = "책갈피에 끼워 두기",
    ) -> None:
        super().__init__(timeout=600)
        self.storage = storage
        self.author_id = author_id
        self.spread_type = spread_type
        self.cards_payload = cards_payload
        self.embed_builder = embed_builder
        self.image_builder = image_builder
        self.expanded = False
        self.show_images = False
        self.save_button.label = button_label

    async def on_error(
        self,
        interaction: discord.Interaction,
        error: Exception,
        item: discord.ui.Item[Any],
    ) -> None:
        print(f"[여백] 버튼 처리 중 오류 ({type(error).__name__}): {error}")
        traceback.print_exc()
        await _send_ephemeral_error(
            interaction,
            f"요청을 처리하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
        )

    @discord.ui.button(label="해설 펼치기", style=discord.ButtonStyle.primary)
    async def toggle_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        await interaction.response.defer()
        self.expanded = not self.expanded
        button.label = "해설 접기" if self.expanded else "해설 펼치기"
        files = await asyncio.to_thread(self.image_builder) if (self.show_images and self.image_builder) else []
        await interaction.edit_original_response(
            embed=self.embed_builder(self.expanded),
            view=self,
            attachments=files,
        )

    @discord.ui.button(label="카드 이미지 펼치기", style=discord.ButtonStyle.secondary)
    async def toggle_image_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if not HAS_PIL or not self.image_builder:
            await interaction.response.send_message(
                "카드 이미지 렌더링 패키지(Pillow)가 아직 설치되지 않았습니다. 봇주가 \`!여백\` 또는 \`.venv/bin/pip install --upgrade -r requirements.txt\` 를 실행해 주세요.",
                ephemeral=True,
            )
            return
        await interaction.response.defer()
        self.show_images = not self.show_images
        button.label = "카드 이미지 접기" if self.show_images else "카드 이미지 펼치기"
        files = await asyncio.to_thread(self.image_builder) if self.show_images else []
        await interaction.edit_original_response(
            embed=self.embed_builder(self.expanded),
            view=self,
            attachments=files,
        )

    @discord.ui.button(label="책갈피에 끼워 두기", style=discord.ButtonStyle.secondary)
    async def save_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if interaction.user.id != self.author_id:
            await interaction.response.send_message(
                "카드를 뽑은 분만 책갈피에 남길 수 있어요.",
                ephemeral=True,
            )
            return

        modal = BookmarkMemoModal(
            storage=self.storage,
            spread_type=self.spread_type,
            cards_payload=self.cards_payload,
        )
        await interaction.response.send_modal(modal)


if HAS_COMPONENTS_V2:

    class ActionButton(discord.ui.Button):
        """Components V2 ActionRow 내부에서 안정적으로 콜백을 연결하는 버튼"""

        def __init__(
            self,
            *,
            label: str,
            style: discord.ButtonStyle,
            handler: Any,
        ) -> None:
            super().__init__(label=label, style=style)
            self._handler = handler

        async def callback(self, interaction: discord.Interaction) -> None:
            await self._handler(interaction)

    class SingleCardCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /오늘의카드 뷰 (카드 뒤집기 체험)"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            card: dict[str, Any],
            is_reversed: bool,
            mode_label: str,
            cards_payload: list[dict[str, Any]],
            image_filename: str | None = None,
            concern: str = "",
            theme: str = "general",
            ai_reading: str | None = None,
            ai_note: str | None = None,
            level_up_note: str | None = None,
            gemini_reader: GeminiLiteraryReader | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.card = card
            self.is_reversed = is_reversed
            self.mode_label = mode_label
            self.cards_payload = cards_payload
            self.image_filename = image_filename
            self.concern = concern
            self.theme = theme
            self.ai_reading = ai_reading
            self.gemini_reader = gemini_reader
            self.collapsible_placement = collapsible_placement

            theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
            orientation = card["reversed"] if is_reversed else card["upright"]
            direction_label = "역방향" if is_reversed else "정방향"
            keywords = " · ".join(orientation["keywords"])

            # 카드를 직접 뒤집기 전에는 카드 이름과 방향을 스포일러하지 않고 접기 안에 담아 둡니다.
            card_reveal_components: list[dict[str, Any]] = [
                {
                    "type": 10,
                    "content": (
                        f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\\n"
                        f"-# {card['arcanaLabel']} · {direction_label} · {keywords}\\n\\n"
                        f"> {orientation['quote']}\\n\\n"
                        f"**오늘의 질문 하나**\\n{orientation['question']}"
                    ),
                }
            ]
            if image_filename:
                card_reveal_components.append(
                    {
                        "type": 12,
                        "items": [
                            {
                                "media": {"url": f"attachment://{image_filename}"},
                                "description": f"{card['nameKr']} ({direction_label})",
                            }
                        ],
                    }
                )

            commentary_body = build_card_commentary(card, is_reversed, theme=theme)
            if ai_note:
                commentary_body += f"\\n\\n-# {ai_note}"

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label="오늘의 카드 뒤집어 펼치기",
                    description="눌러서 뽑힌 카드의 이름, 문장, 질문과 이미지를 펼쳐 봅니다.",
                    expanded=False,
                    components=card_reveal_components,
                ),
                build_collapsible_item(
                    label=f"카드 해설 펼쳐 보기 ({theme_meta['label']})",
                    description="원소·수비학·주제 초점과 정·역방향 해설을 함께 읽어 보세요.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": commentary_body,
                        }
                    ],
                ),
            ]
            if ai_reading:
                collapsible_items.append(
                    build_collapsible_item(
                        label="여백의 맞춤 문학 해설 펼쳐 보기",
                        description="주제·고민과 뽑힌 카드의 상징을 엮어 쓴 깊은 산문 해설입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": f"**여백의 맞춤 문학 해설 ({theme_meta['label']})**\\n\\n{ai_reading}",
                            }
                        ],
                    )
                )
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            save_btn = ActionButton(
                label="책갈피에 끼워 두기",
                style=discord.ButtonStyle.secondary,
                handler=self._on_save,
            )
            row = discord.ui.ActionRow()
            row.add_item(save_btn)
            if gemini_reader and gemini_reader.is_available() and not ai_reading:
                row.add_item(
                    ActionButton(
                        label="깊은 문학 해설 읽기",
                        style=discord.ButtonStyle.secondary,
                        handler=self._on_ai_reading,
                    )
                )

            concern_block = f"\\n\\n**적어 둔 고민**\\n> {concern}" if concern else ""
            footer_text = (
                f"-# {level_up_note} · 여백 문학 타로"
                if level_up_note
                else "-# 여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로"
            )
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\\n"
                    f"-# 여백 · {mode_label} · {theme_meta['label']} · {get_kst_date_key()}\\n\\n"
                    "> 잠시 숨을 고른 뒤, 아래 접힌 카드를 눌러 조용히 뒤집어 보세요."
                    f"{concern_block}"
                ),
                row,
                discord.ui.TextDisplay(footer_text),
                accent_colour=COLOR_PAPER,
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement=self.collapsible_placement,
            )

        async def on_error(
            self,
            interaction: discord.Interaction,
            error: Exception,
            item: discord.ui.Item[Any],
        ) -> None:
            print(f"[여백] SingleCardCollapsibleV2View 오류 ({type(error).__name__}): {error}")
            traceback.print_exc()
            await _send_ephemeral_error(
                interaction,
                f"요청을 처리하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
            )

        async def _on_save(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 분만 책갈피에 남길 수 있어요.",
                    ephemeral=True,
                )
                return

            modal = BookmarkMemoModal(
                storage=self.storage,
                spread_type="daily",
                cards_payload=self.cards_payload,
            )
            await interaction.response.send_modal(modal)

        async def _on_ai_reading(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 본인만 깊은 문학 해설을 요청할 수 있어요.",
                    ephemeral=True,
                )
                return
            if not self.gemini_reader or not self.gemini_reader.is_available():
                await interaction.response.send_message(
                    "지금은 깊은 문학 해설 기능이 연결되어 있지 않습니다.",
                    ephemeral=True,
                )
                return
            await interaction.response.defer(ephemeral=True)
            theme_meta = TAROT_THEMES.get(self.theme, TAROT_THEMES["general"])
            structural_notes = build_card_structural_notes(
                self.card,
                self.is_reversed,
                theme=self.theme,
            )
            result = await self.gemini_reader.generate_reading(
                user_id=interaction.user.id,
                spread_type="daily",
                drawn_cards=[("오늘의 문장", self.card, self.is_reversed)],
                concern=self.concern,
                theme_label=theme_meta["label"],
                structural_notes=structural_notes,
                date_key=get_kst_date_key(),
            )
            if not result["ok"]:
                await interaction.followup.send(result["error_message"], ephemeral=True)
                return
            direction_label = "역방향" if self.is_reversed else "정방향"
            reply_view = discord.ui.LayoutView(timeout=180)
            reply_view.add_item(
                discord.ui.Container(
                    discord.ui.TextDisplay(
                        f"### 여백의 깊은 문학 해설 ({theme_meta['label']})\\n"
                        f"-# {self.card['numeral']}. {self.card['nameKr']} ({direction_label}) · 오늘 남은 해설 {result['remaining_today']}회\\n\\n"
                        f"{result['text']}"
                    ),
                    accent_colour=COLOR_REVERSED if self.is_reversed else COLOR_UPRIGHT,
                )
            )
            await interaction.followup.send(view=reply_view, ephemeral=True)

    class ThreeCardsCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /세장뽑기 뷰 (한 장씩 뒤집기 체험)"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            drawn: list[tuple[str, dict[str, Any], bool]],
            cards_payload: list[dict[str, Any]],
            image_filenames: list[str] | None = None,
            concern: str = "",
            theme: str = "general",
            layout: str = "timeline",
            ai_reading: str | None = None,
            ai_note: str | None = None,
            level_up_note: str | None = None,
            gemini_reader: GeminiLiteraryReader | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.drawn = drawn
            self.cards_payload = cards_payload
            self.image_filenames = image_filenames or []
            self.concern = concern
            self.theme = theme
            self.layout = layout
            self.ai_reading = ai_reading
            self.gemini_reader = gemini_reader
            self.collapsible_placement = collapsible_placement

            theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
            layout_meta = THREE_SPREAD_LAYOUTS.get(layout, THREE_SPREAD_LAYOUTS["timeline"])
            order_labels = ["첫 번째 카드", "두 번째 카드", "세 번째 카드"]
            pos_descs = layout_meta.get("descs", [])

            collapsible_items: list[dict[str, Any]] = []
            for idx, (position, card, is_reversed) in enumerate(drawn):
                orientation = card["reversed"] if is_reversed else card["upright"]
                direction_label = "역방향" if is_reversed else "정방향"
                kw = " · ".join(orientation["keywords"])
                order_prefix = order_labels[idx] if idx < len(order_labels) else f"{idx + 1}번째 카드"
                pos_desc = pos_descs[idx] if idx < len(pos_descs) else f"{position} 자리에 놓인 카드를 펼쳐 봅니다."

                card_components: list[dict[str, Any]] = [
                    {
                        "type": 10,
                        "content": (
                            f"### [{position}] {card['numeral']}. {card['nameKr']} ({card['nameEn']})\\n"
                            f"-# {card['arcanaLabel']} · {direction_label} · {kw}\\n\\n"
                            f"> {orientation['quote']}\\n\\n"
                            f"**질문 하나**\\n{orientation['question']}"
                        ),
                    }
                ]
                if idx < len(self.image_filenames):
                    fname = self.image_filenames[idx]
                    card_components.append(
                        {
                            "type": 12,
                            "items": [
                                {
                                    "media": {"url": f"attachment://{fname}"},
                                    "description": f"[{position}] {card['nameKr']} ({direction_label})",
                                }
                            ],
                        }
                    )

                collapsible_items.append(
                    build_collapsible_item(
                        label=f"{order_prefix} · {position} 뒤집기",
                        description=pos_desc,
                        expanded=False,
                        components=card_components,
                    )
                )

            spread_commentary = build_three_spread_commentary(drawn, theme=theme, layout=layout)
            if ai_note:
                spread_commentary += f"\\n\\n-# {ai_note}"

            collapsible_items.append(
                build_collapsible_item(
                    label=f"세 장 흐름 해설 펼쳐 보기 ({layout_meta['label']})",
                    description="원소 상생·수비학·주제 초점을 엮은 구조 해설을 함께 읽어 보세요.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": spread_commentary,
                        }
                    ],
                )
            )
            if ai_reading:
                collapsible_items.append(
                    build_collapsible_item(
                        label="여백의 깊은 흐름 해설 펼쳐 보기",
                        description="주제·고민과 세 장의 원소·배열 흐름을 하나의 산문으로 엮어 쓴 해설입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": f"**여백의 깊은 흐름 해설 ({layout_meta['label']} · {theme_meta['label']})**\\n\\n{ai_reading}",
                            }
                        ],
                    )
                )
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            save_btn = ActionButton(
                label="세 장 책갈피 남기기",
                style=discord.ButtonStyle.secondary,
                handler=self._on_save,
            )
            row = discord.ui.ActionRow()
            row.add_item(save_btn)
            if gemini_reader and gemini_reader.is_available() and not ai_reading:
                row.add_item(
                    ActionButton(
                        label="깊은 흐름 해설 읽기",
                        style=discord.ButtonStyle.secondary,
                        handler=self._on_ai_reading,
                    )
                )

            concern_block = f"\\n\\n**적어 둔 고민**\\n> {concern}" if concern else ""
            positions_line = " · ".join(layout_meta["positions"])
            footer_text = (
                f"-# {level_up_note} · 여백 문학 타로"
                if level_up_note
                else "-# 여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로"
            )
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다\\n"
                    f"-# 여백 · {layout_meta['label']} ({positions_line}) · {theme_meta['label']} · {get_kst_date_key()}\\n\\n"
                    f"> {positions_line} — 아래 접힌 카드를 한 장씩 천천히 뒤집어 보세요."
                    f"{concern_block}"
                ),
                row,
                discord.ui.TextDisplay(footer_text),
                accent_colour=COLOR_PAPER,
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement=self.collapsible_placement,
            )

        async def on_error(
            self,
            interaction: discord.Interaction,
            error: Exception,
            item: discord.ui.Item[Any],
        ) -> None:
            print(f"[여백] ThreeCardsCollapsibleV2View 오류 ({type(error).__name__}): {error}")
            traceback.print_exc()
            await _send_ephemeral_error(
                interaction,
                f"요청을 처리하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
            )

        async def _on_save(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 분만 책갈피에 남길 수 있어요.",
                    ephemeral=True,
                )
                return

            modal = BookmarkMemoModal(
                storage=self.storage,
                spread_type="three",
                cards_payload=self.cards_payload,
            )
            await interaction.response.send_modal(modal)

        async def _on_ai_reading(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 본인만 깊은 흐름 해설을 요청할 수 있어요.",
                    ephemeral=True,
                )
                return
            if not self.gemini_reader or not self.gemini_reader.is_available():
                await interaction.response.send_message(
                    "지금은 깊은 흐름 해설 기능이 연결되어 있지 않습니다.",
                    ephemeral=True,
                )
                return
            await interaction.response.defer(ephemeral=True)
            theme_meta = TAROT_THEMES.get(self.theme, TAROT_THEMES["general"])
            layout_meta = THREE_SPREAD_LAYOUTS.get(self.layout, THREE_SPREAD_LAYOUTS["timeline"])
            analysis = analyze_three_spread(self.drawn, theme=self.theme, layout=self.layout)
            result = await self.gemini_reader.generate_reading(
                user_id=interaction.user.id,
                spread_type="three",
                drawn_cards=self.drawn,
                concern=self.concern,
                theme_label=theme_meta["label"],
                spread_layout_label=layout_meta["label"],
                structural_notes=analysis["structural_notes"],
                date_key=get_kst_date_key(),
            )
            if not result["ok"]:
                await interaction.followup.send(result["error_message"], ephemeral=True)
                return
            summary_names = " → ".join(
                f"{card['nameKr']}({'역' if rev else '정'})"
                for _, card, rev in self.drawn
            )
            reply_view = discord.ui.LayoutView(timeout=180)
            reply_view.add_item(
                discord.ui.Container(
                    discord.ui.TextDisplay(
                        f"### 여백의 깊은 흐름 해설 ({layout_meta['label']} · {theme_meta['label']})\\n"
                        f"-# {summary_names} · 오늘 남은 해설 {result['remaining_today']}회\\n\\n"
                        f"{result['text']}"
                    ),
                    accent_colour=COLOR_UPRIGHT,
                )
            )
            await interaction.followup.send(view=reply_view, ephemeral=True)

    class HelpCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /도움말 뷰"""

        def __init__(
            self,
            deck_count: int,
            is_owner: bool = False,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=300)
            self.collapsible_placement = collapsible_placement

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label="카드 뒤집어 펼치기 · 맞춤 문학 해설 사용법",
                    description="처음에는 카드가 덮여 있으며, 고민을 적거나 버튼을 눌러 깊은 문학 해설도 읽습니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/오늘의카드\` 와 \`/세장뽑기\` 를 실행하면 카드가 덮인 채로 놓입니다. 접기 항목을 눌러 카드를 직접 뒤집어 확인해 보세요.\\n"
                                "• 선택 옵션 \`고민\` 에 지금 마음을 담아 둔 짧은 문장을 적으면, 뽑힌 카드와 고민을 엮은 **여백의 맞춤 문학 해설**이 접기 안에 함께 담깁니다. (\`비공개: True\` 로 나만 볼 수 있습니다)\\n"
                                "• 고민을 적지 않았더라도 카드 아래 **깊은 문학 해설 읽기 / 깊은 흐름 해설 읽기** 버튼으로 나에게만 보이는 깊은 해설을 요청할 수 있습니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="서재 출석부 (/출석 · 24절기 계절 도장) 이용 방법",
                    description="24절기와 사계절 인장으로 하루 한 번 도장을 찍고 7일 도장판을 채웁니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/출석\` 을 실행하면 한국 시간(KST) 기준으로 하루 한 번 현재 24절기와 계절(봄 매화 · 여름 송엽 · 가을 단풍 · 겨울 설화)에 맞춘 서재 도장이 찍힙니다.\\n"
                                "• 출석 카드 아래 접기 영역에서 **최근 7일 계절 출석 도장판 이미지**, **최근 출석 기록**, **오늘 이 서재에 다녀간 분들**을 조용히 펼쳐 볼 수 있습니다.\\n"
                                "• 선택 옵션 \`한마디\` 또는 **오늘의 한마디 남기기** 버튼으로 그날의 짧은 메모를 함께 남길 수 있습니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="나의 서재 요약표 (/내서재) · 랭크 (/랭크 · /순위) 안내",
                    description="출석·책갈피·랭크와 자주 마주친 아르카나 결을 한 장의 장서표로 확인합니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/내서재\` 를 실행하면 나의 누적 출석, 책갈피, 권수·쪽수, 그리고 지금까지 가장 자주 마주친 아르카나(메이저·완드·컵·소드·펜타클) 결을 한 장의 **고서 장서표 서재 요약 이미지**로 펼쳐 줍니다.\\n"
                                "• \`/랭크\` 에서는 프로필 이미지와 잉크 진행 바가 담긴 서재 랭크 카드를, \`/순위\` 에서는 이 서버의 상위 독자 순위표를 펼쳐 볼 수 있습니다.\\n"
                                "• 서버 대화(1분마다 8~14쪽), \`/출석\`(+30쪽+연속 보너스), 타로 뽑기(+10~12쪽), 책갈피 저장(+15쪽)으로 조용히 쪽수가 쌓입니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="책갈피 저장 및 한 줄 기록 방법",
                    description="마음에 남은 문장을 개인 책갈피에 끼워 두고 언제든 다시 읽습니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• 카드를 뽑은 뒤 **책갈피에 끼워 두기** 버튼을 누르면 짧은 한 줄 메모와 함께 저장됩니다.\\n"
                                "• \`/책갈피\` 명령어는 본인에게만 보이는 비공개 메시지로 열리며, 이전·다음 넘기기, 한 줄 수정, 삭제를 지원합니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label=f"78장 서재 도감 (/타로사전 · 총 {deck_count}장)",
                    description="카드 이름·영문·코드·키워드로 78장 전체 정·역방향 글귀를 검색합니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/타로사전 검색어:\` 에 카드 이름(\`바보\`, \`달\`, \`컵 에이스\`), 영문명, 코드(\`M00\`), 키워드(\`위로\`, \`시작\`)를 입력하면 자동완성으로 원하는 카드를 바로 찾을 수 있습니다.\\n"
                                "• **메이저 아르카나 (22장)** 와 **마이너 아르카나 (56장 · 완드·컵·소드·펜타클)** 모든 카드의 정·역방향 문학 글귀, 질문, 해설, 활판 이미지를 조용히 펼쳐 읽을 수 있습니다.\\n"
                                "• \`비공개: True\` 옵션을 선택하면 나에게만 보이는 서재 사전으로 열립니다."
                            ),
                        }
                    ],
                ),
            ]

            if is_owner:
                collapsible_items.append(
                    build_collapsible_item(
                        label="봇주 전용 관리 명령어 (!버전 · !여백)",
                        description="GitHub 동기화 상태 확인 및 수동 업데이트 명령어 안내입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": (
                                    "• \`!버전\`: 현재 반영 버전, GitHub 동기화 여부, 미반영 커밋, 가동 시간을 확인합니다.\\n"
                                    "• \`!여백\`: GitHub 최신 코드를 \`git pull --ff-only\` 로 반영하고 패키지를 동기화한 뒤 안전하게 재시작합니다."
                                ),
                            }
                        ],
                    )
                )

            self._collapsible_payload = build_collapsible_component(collapsible_items)

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    "### 여백 (Yeobaek) — 이용 안내\\n"
                    "-# 오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\\n\\n"
                    "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    "**슬래시 명령어**\\n"
                    "• \`/오늘의카드\` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\\n"
                    "• \`/세장뽑기\` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\\n"
                    "• \`/타로사전\` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\\n"
                    "• \`/출석\` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\\n"
                    "• \`/내서재\` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\\n"
                    "• \`/랭크\` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\\n"
                    "• \`/순위\` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\\n"
                    "• \`/책갈피\` — 내가 저장한 카드와 한 줄 기록 열람 · 수정 · 삭제\\n"
                    "• \`/도움말\` — 명령어와 이용 안내 다시 보기"
                ),
                discord.ui.TextDisplay(f"-# 여백 · {deck_count}장 문학 타로 덱 · {get_kst_date_key()}"),
                accent_colour=COLOR_UPRIGHT,
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            if self.collapsible_placement == "inside_container":
                result = [dict(comp) for comp in base_payload]
                for comp in result:
                    if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                        children = list(comp["components"])
                        insert_idx = max(0, len(children) - 1)  # 하단 푸터 바로 위에 삽입
                        children.insert(insert_idx, self._collapsible_payload)
                        children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                        comp["components"] = children
                        return result
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement="top_level",
            )

    class HelpFallbackV2View(discord.ui.LayoutView):
        """Collapsible 미지원 환경 폴백용 /도움말 V2 뷰"""

        def __init__(self, deck_count: int, is_owner: bool = False) -> None:
            super().__init__(timeout=300)
            owner_line = (
                "\\n\\n**봇주 전용 명령어**\\n• \`!버전\` — GitHub 동기화 및 버전 목록 확인\\n• \`!여백\` — GitHub 최신 버전 수동 반영 및 재시작"
                if is_owner
                else ""
            )
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    "### 여백 (Yeobaek) — 이용 안내\\n"
                    "-# 오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\\n\\n"
                    "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    "**슬래시 명령어**\\n"
                    "• \`/오늘의카드\` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\\n"
                    "• \`/세장뽑기\` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\\n"
                    "• \`/타로사전\` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\\n"
                    "• \`/출석\` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\\n"
                    "• \`/내서재\` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\\n"
                    "• \`/랭크\` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\\n"
                    "• \`/순위\` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\\n"
                    "• \`/책갈피\` — 내가 저장한 카드와 한 줄 기록 열람 · 수정 · 삭제\\n"
                    "• \`/도움말\` — 명령어와 이용 안내 다시 보기"
                    f"{owner_line}"
                ),
                discord.ui.TextDisplay(f"-# 여백 · {deck_count}장 문학 타로 덱 · {get_kst_date_key()}"),
                accent_colour=COLOR_UPRIGHT,
            )
            self.add_item(container)

    class AttendanceCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /출석 서재 출석부 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            summary: dict[str, Any],
            chapter_title: str,
            quote: str,
            image_filename: str | None = None,
            solar_term: dict[str, Any] | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.summary = summary
            self.chapter_title = chapter_title
            self.quote = quote
            self.image_filename = image_filename
            self.solar_term = solar_term or get_solar_term_info(str(summary.get("date_key", get_kst_date_key())))
            self.collapsible_placement = collapsible_placement

            already = bool(summary.get("already_checked"))
            headline = (
                "오늘은 이미 서재에 다녀가셨습니다"
                if already
                else "오늘의 서재에 도장을 찍었습니다"
            )
            milestone = get_attendance_milestone_whisper(summary)
            milestone_block = f"\\n\\n_{milestone}_" if milestone else ""
            today_note = (summary.get("today_note") or "").strip()
            note_block = f"\\n\\n**오늘 남긴 한마디**\\n> {today_note}" if today_note else ""

            board_components: list[dict[str, Any]] = [
                {
                    "type": 10,
                    "content": build_attendance_stamp_board_text(summary, solar_term=self.solar_term),
                }
            ]
            if image_filename:
                board_components.append(
                    {
                        "type": 12,
                        "items": [
                            {
                                "media": {"url": f"attachment://{image_filename}"},
                                "description": f"여백 서재 출석 도장판 · {self.solar_term['name']}({self.solar_term['hanja']})",
                            }
                        ],
                    }
                )

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label=f"최근 7일 계절 도장판 펼쳐 보기 ({self.solar_term['name']} · {self.solar_term['motif_name']})",
                    description="지난 일주일의 24절기 계절 인장과 최장 연속 출석 기록을 확인합니다.",
                    expanded=False,
                    components=board_components,
                ),
                build_collapsible_item(
                    label="최근 출석 기록 · 한마디 펼쳐 보기",
                    description="최근에 서재를 찾은 날짜와 남겨 둔 짧은 문장을 돌아봅니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_attendance_history_text(summary),
                        }
                    ],
                ),
            ]

            if int(summary.get("guild_today_count", 0)) > 0:
                collapsible_items.append(
                    build_collapsible_item(
                        label=f"오늘 이 서재에 다녀간 분들 ({summary['guild_today_count']}명)",
                        description="같은 서버에서 오늘 서재 출석 도장을 찍은 분들의 발자국입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": build_attendance_guild_visitors_text(summary),
                            }
                        ],
                    )
                )

            self._collapsible_payload = build_collapsible_component(collapsible_items)

            note_btn = ActionButton(
                label="오늘의 한마디 고치기" if today_note else "오늘의 한마디 남기기",
                style=discord.ButtonStyle.secondary,
                handler=self._on_edit_note,
            )
            row = discord.ui.ActionRow()
            row.add_item(note_btn)

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### {headline}\\n"
                    f"-# 여백 서재 출석부 · {summary['date_key']} · {self.solar_term['name']}({self.solar_term['hanja']}) {self.solar_term['motif_name']} · {chapter_title}\\n\\n"
                    f"> {quote}{milestone_block}\\n\\n"
                    f"누적 **{summary['total_days']}일** · 연속 **{summary['current_streak']}일째** · 이번 달 **{summary['month_days']}일**"
                    f"{note_block}"
                ),
                row,
                discord.ui.TextDisplay(f"-# 여백 · {self.solar_term['whisper']}"),
                accent_colour=COLOR_PAPER if already else int(self.solar_term["color"]),
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement=self.collapsible_placement,
            )

        async def on_error(
            self,
            interaction: discord.Interaction,
            error: Exception,
            item: discord.ui.Item[Any],
        ) -> None:
            print(f"[여백] AttendanceCollapsibleV2View 오류 ({type(error).__name__}): {error}")
            traceback.print_exc()
            await _send_ephemeral_error(
                interaction,
                f"출석부를 처리하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
            )

        async def _on_edit_note(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "도장을 찍은 본인만 출석부 한마디를 적을 수 있어요.",
                    ephemeral=True,
                )
                return
            modal = AttendanceNoteModal(
                storage=self.storage,
                date_key=self.summary["date_key"],
                initial_note=self.summary.get("today_note", ""),
            )
            await interaction.response.send_modal(modal)

    class AttendanceV2View(discord.ui.LayoutView):
        """Collapsible 미지원 클라이언트/API 폴백용 /출석 V2 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            summary: dict[str, Any],
            chapter_title: str,
            quote: str,
            reader_name: str = "",
            solar_term: dict[str, Any] | None = None,
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.summary = summary
            self.chapter_title = chapter_title
            self.quote = quote
            self.reader_name = reader_name
            self.solar_term = solar_term or get_solar_term_info(str(summary.get("date_key", get_kst_date_key())))
            self.show_board = False
            self.show_history = False
            self.image_filename = f"attendance_{summary['date_key']}.png"
            self._cached_png: bytes | None = None
            self._render()

        def _build_attachments_sync(self) -> list[discord.File]:
            if not self.show_board or not HAS_PIL:
                return []
            if self._cached_png is None:
                self._cached_png = render_attendance_stamp_png_bytes(
                    self.summary,
                    self.chapter_title,
                    reader_name=self.reader_name,
                    solar_term=self.solar_term,
                )
            return [discord.File(io.BytesIO(self._cached_png), filename=self.image_filename)]

        def _render(self) -> None:
            self.clear_items()
            already = bool(self.summary.get("already_checked"))
            headline = (
                "오늘은 이미 서재에 다녀가셨습니다"
                if already
                else "오늘의 서재에 도장을 찍었습니다"
            )
            today_note = (self.summary.get("today_note") or "").strip()
            note_block = f"\\n\\n**오늘 남긴 한마디**\\n> {today_note}" if today_note else ""

            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {headline}\\n"
                    f"-# 여백 서재 출석부 · {self.summary['date_key']} · {self.solar_term['name']}({self.solar_term['hanja']}) {self.solar_term['motif_name']} · {self.chapter_title}\\n\\n"
                    f"> {self.quote}\\n\\n"
                    f"누적 **{self.summary['total_days']}일** · 연속 **{self.summary['current_streak']}일째** · 이번 달 **{self.summary['month_days']}일**"
                    f"{note_block}"
                )
            ]
            if self.show_board:
                items.extend(
                    [
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.TextDisplay(build_attendance_stamp_board_text(self.summary, solar_term=self.solar_term)),
                    ]
                )
                if HAS_PIL:
                    items.append(
                        discord.ui.MediaGallery(
                            discord.MediaGalleryItem(
                                f"attachment://{self.image_filename}",
                                description=f"여백 서재 출석 도장판 · {self.solar_term['name']}({self.solar_term['hanja']})",
                            )
                        )
                    )
            if self.show_history:
                items.extend(
                    [
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.TextDisplay(build_attendance_history_text(self.summary)),
                    ]
                )

            row = discord.ui.ActionRow()
            row.add_item(
                ActionButton(
                    label="도장판 접기" if self.show_board else "7일 도장판 펼치기",
                    style=discord.ButtonStyle.secondary if self.show_board else discord.ButtonStyle.primary,
                    handler=self._on_toggle_board,
                )
            )
            row.add_item(
                ActionButton(
                    label="기록 접기" if self.show_history else "최근 기록 펼치기",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_toggle_history,
                )
            )
            row.add_item(
                ActionButton(
                    label="오늘의 한마디 고치기" if today_note else "오늘의 한마디 남기기",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_edit_note,
                )
            )

            items.extend(
                [
                    row,
                    discord.ui.TextDisplay("-# 여백 · 하루의 틈에 조용히 찍어 두는 서재 도장"),
                ]
            )
            container = discord.ui.Container(
                *items,
                accent_colour=COLOR_PAPER if already else COLOR_UPRIGHT,
            )
            self.add_item(container)

        async def _on_toggle_board(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            self.show_board = not self.show_board
            files = await asyncio.to_thread(self._build_attachments_sync)
            self._render()
            await interaction.edit_original_response(view=self, attachments=files)

        async def _on_toggle_history(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            self.show_history = not self.show_history
            files = await asyncio.to_thread(self._build_attachments_sync)
            self._render()
            await interaction.edit_original_response(view=self, attachments=files)

        async def _on_edit_note(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "도장을 찍은 본인만 출석부 한마디를 적을 수 있어요.",
                    ephemeral=True,
                )
                return
            modal = AttendanceNoteModal(
                storage=self.storage,
                date_key=self.summary["date_key"],
                initial_note=self.summary.get("today_note", ""),
            )
            await interaction.response.send_modal(modal)

    class RankCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /랭크 서재 랭크 카드 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            guild_id: int,
            guild_name: str,
            target_user: discord.abc.User,
            profile: dict[str, Any],
            reader_name: str,
            leaderboard: list[dict[str, Any]],
            image_filename: str | None = None,
            solar_term: dict[str, Any] | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.guild_id = guild_id
            self.guild_name = guild_name
            self.target_user = target_user
            self.profile = profile
            self.reader_name = reader_name
            self.leaderboard = leaderboard
            self.image_filename = image_filename
            self.solar_term = solar_term or get_solar_term_info(get_kst_date_key())
            self.collapsible_placement = collapsible_placement

            lv = int(profile["level"])
            tier = get_rank_tier_title(lv)
            rank_pos = int(profile.get("rank_position", 1))
            total_members = int(profile.get("total_members", 0))
            gap = int(profile.get("pages_to_next_rank", 0))
            rank_label = (
                f"서버 #{rank_pos}위 / {total_members}명"
                if total_members > 0
                else "개인 서재 기록"
            )
            gap_suffix = (
                f" · #{rank_pos - 1}위까지 {gap:,}쪽"
                if rank_pos > 1 and gap > 0
                else (" · 서재 1위" if total_members > 1 and rank_pos == 1 else "")
            )
            next_tier = get_next_rank_tier_info(lv, int(profile["total_pages"]))
            tier_hint = (
                f"다음 칭호: 제{next_tier['target_level']}권 「{next_tier['title']}」 ({next_tier['pages_left']:,}쪽 남음)"
                if next_tier
                else "최고 칭호 「여백의 고전」 도달"
            )

            collapsible_items = [
                build_collapsible_item(
                    label="상세 독서 기록 · 다음 칭호까지 펼쳐 보기",
                    description=tier_hint,
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_rank_detail_text(profile),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="여백 서재 칭호 단계표 (7단계) 보기",
                    description="제1권부터 제40권 「여백의 고전」까지 나의 현재 자리를 확인합니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_rank_roadmap_text(lv),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="이 서재 순위표 (상위 10명) 펼쳐 보기",
                    description="같은 서재에서 함께 페이지를 채워 가는 독자들의 순위를 봅니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_leaderboard_text(
                                leaderboard,
                                viewer_id=int(profile["user_id"]),
                                viewer_profile=profile,
                                total_members=total_members,
                            ),
                        }
                    ],
                ),
            ]
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            action_row = discord.ui.ActionRow()
            action_row.add_item(
                ActionButton(
                    label="기록 새로고침",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_refresh,
                )
            )
            action_row.add_item(
                ActionButton(
                    label="전체 순위표 열기",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_open_leaderboard,
                )
            )

            container_items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {reader_name}님의 서재 랭크 카드\\n"
                    f"-# {rank_label}{gap_suffix} · 제{lv}권 ({tier}) · {profile['current_pages']:,} / {profile['needed_pages']:,}쪽 ({profile['progress_pct']}%)"
                )
            ]
            if image_filename:
                container_items.append(
                    discord.ui.MediaGallery(
                        discord.MediaGalleryItem(
                            f"attachment://{image_filename}",
                            description=f"{reader_name}님의 여백 서재 랭크 카드 (제{lv}권)",
                        )
                    )
                )
            container_items.append(action_row)
            container_items.append(
                discord.ui.TextDisplay(
                    f"-# 여백 서재 랭크 · {self.solar_term['name']}({self.solar_term['hanja']}) · 누적 {profile['total_pages']:,}쪽 · {get_kst_date_key()}"
                )
            )
            container = discord.ui.Container(*container_items, accent_colour=int(self.solar_term["color"]))
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            if self.collapsible_placement == "inside_container":
                result = [dict(comp) for comp in base_payload]
                for comp in result:
                    if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                        children = list(comp["components"])
                        insert_idx = max(0, len(children) - 2)
                        children.insert(insert_idx, self._collapsible_payload)
                        children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                        comp["components"] = children
                        return result
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement="top_level",
            )

        async def _on_refresh(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            fresh_profile = await self.storage.get_rank_profile(
                guild_id=self.guild_id,
                user_id=self.target_user.id,
                display_name=self.reader_name,
            )
            fresh_lb = await self.storage.get_leaderboard(guild_id=self.guild_id, limit=10)
            fresh_term = get_solar_term_info(get_kst_date_key())
            tier_title = get_rank_tier_title(int(fresh_profile["level"]))
            next_tier = get_next_rank_tier_info(int(fresh_profile["level"]), int(fresh_profile["total_pages"]))

            files: list[discord.File] = []
            image_filename: str | None = None
            if HAS_PIL:
                avatar_bytes: bytes | None = None
                try:
                    avatar_bytes = await asyncio.wait_for(
                        self.target_user.display_avatar.with_size(256).read(),
                        timeout=3.5,
                    )
                except Exception:
                    avatar_bytes = None
                image_filename = f"rank_{self.target_user.id}.png"
                png_bytes = await asyncio.to_thread(
                    render_rank_card_png_bytes,
                    fresh_profile,
                    self.reader_name,
                    tier_title,
                    avatar_bytes,
                    fresh_term,
                    next_tier,
                )
                files.append(discord.File(io.BytesIO(png_bytes), filename=image_filename))

            fresh_view = RankCollapsibleV2View(
                storage=self.storage,
                guild_id=self.guild_id,
                guild_name=self.guild_name,
                target_user=self.target_user,
                profile=fresh_profile,
                reader_name=self.reader_name,
                leaderboard=fresh_lb,
                image_filename=image_filename,
                solar_term=fresh_term,
                collapsible_placement=self.collapsible_placement,
            )
            await interaction.edit_original_response(view=fresh_view, attachments=files)

        async def _on_open_leaderboard(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer(ephemeral=True)
            viewer_name = getattr(interaction.user, "display_name", "") or interaction.user.name
            page_data = await self.storage.get_leaderboard_page(
                guild_id=self.guild_id,
                sort_by="pages",
                page=1,
                per_page=10,
            )
            viewer_profile = await self.storage.get_rank_profile(
                guild_id=self.guild_id,
                user_id=interaction.user.id,
                display_name=viewer_name,
            )
            lb_view = LeaderboardCollapsibleV2View(
                storage=self.storage,
                guild_id=self.guild_id,
                guild_name=self.guild_name,
                entries=page_data["entries"],
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
                sort_by="pages",
                page=page_data["page"],
                total_pages_count=page_data["total_pages_count"],
                total_members=page_data["total_members"],
                collapsible_placement=self.collapsible_placement,
            )
            await interaction.followup.send(view=lb_view, ephemeral=True)

    class RankV2View(discord.ui.LayoutView):
        """Collapsible 미지원 환경 폴백용 /랭크 V2 뷰"""

        def __init__(
            self,
            profile: dict[str, Any],
            reader_name: str,
            leaderboard: list[dict[str, Any]],
            image_filename: str | None = None,
        ) -> None:
            super().__init__(timeout=600)
            lv = int(profile["level"])
            tier = get_rank_tier_title(lv)
            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {reader_name}님의 서재 랭크 카드\\n"
                    f"-# 서버 #{profile['rank_position']}위 · 제{lv}권 ({tier}) · {profile['current_pages']:,} / {profile['needed_pages']:,}쪽"
                ),
            ]
            if image_filename:
                items.append(
                    discord.ui.MediaGallery(
                        discord.MediaGalleryItem(
                            f"attachment://{image_filename}",
                            description=f"{reader_name}님의 여백 서재 랭크 카드",
                        )
                    )
                )
            items.extend(
                [
                    discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                    discord.ui.TextDisplay(build_rank_detail_text(profile)),
                    discord.ui.TextDisplay(f"-# 여백 서재 랭크 · {get_kst_date_key()}"),
                ]
            )
            self.add_item(discord.ui.Container(*items, accent_colour=COLOR_UPRIGHT))

    class LeaderboardCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /순위 인터랙티브 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            guild_id: int,
            guild_name: str,
            entries: list[dict[str, Any]],
            viewer_id: int,
            viewer_profile: dict[str, Any],
            sort_by: str = "pages",
            page: int = 1,
            total_pages_count: int = 1,
            total_members: int = 0,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=300)
            self.storage = storage
            self.guild_id = guild_id
            self.guild_name = guild_name
            self.viewer_id = viewer_id
            self.viewer_profile = viewer_profile
            self.sort_by = sort_by
            self.page = max(1, page)
            self.total_pages_count = max(1, total_pages_count)
            self.total_members = total_members
            self.collapsible_placement = collapsible_placement

            self._collapsible_payload = build_collapsible_component(
                [
                    build_collapsible_item(
                        label="쪽수(경험치) 적립 및 서재 칭호 안내",
                        description="대화, 출석, 타로, 책갈피를 통해 천천히 권수가 올라갑니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": (
                                    "**쪽수 적립 기준**\\n"
                                    "• 서버 대화: 1분마다 \`8~14쪽\`\\n"
                                    "• \`/출석\`: \`+30쪽\` (연속 출석 시 최대 \`+30쪽\` 보너스)\\n"
                                    "• \`/오늘의카드\` · \`/세장뽑기\`: \`+10~12쪽\` (3분 쿨다운)\\n"
                                    "• 책갈피 저장: \`+15쪽\`\\n\\n"
                                    f"{build_rank_roadmap_text(int(viewer_profile.get('level', 1)))}"
                                ),
                            }
                        ],
                    )
                ]
            )

            sort_row = discord.ui.ActionRow()
            for key, label in (
                ("pages", "쪽수순"),
                ("attendance", "출석순"),
                ("tarot", "타로순"),
                ("message", "대화순"),
            ):
                sort_row.add_item(
                    ActionButton(
                        label=label,
                        style=(
                            discord.ButtonStyle.primary
                            if sort_by == key
                            else discord.ButtonStyle.secondary
                        ),
                        handler=self._make_sort_handler(key),
                    )
                )

            nav_row = discord.ui.ActionRow()
            nav_row.add_item(
                ActionButton(
                    label="이전 쪽",
                    style=discord.ButtonStyle.secondary,
                    disabled=self.page <= 1,
                    handler=self._on_prev_page,
                )
            )
            nav_row.add_item(
                ActionButton(
                    label="다음 쪽",
                    style=discord.ButtonStyle.secondary,
                    disabled=self.page >= self.total_pages_count,
                    handler=self._on_next_page,
                )
            )
            nav_row.add_item(
                ActionButton(
                    label="내 랭크 카드 보기",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_my_rank_card,
                )
            )

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### {guild_name} — 여백 서재 순위표\\n"
                    f"-# {LEADERBOARD_SORT_LABELS.get(sort_by, '누적 쪽수순')} · {self.page}/{self.total_pages_count}쪽 · {get_kst_date_key()}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    build_leaderboard_text(
                        entries,
                        viewer_id=viewer_id,
                        viewer_profile=viewer_profile,
                        sort_by=sort_by,
                        page=self.page,
                        total_pages_count=self.total_pages_count,
                        total_members=total_members,
                    )
                ),
                sort_row,
                nav_row,
                discord.ui.TextDisplay("-# 정렬 버튼으로 출석·타로·대화 기준 순위도 조용히 살펴볼 수 있습니다."),
                accent_colour=COLOR_UPRIGHT,
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            if self.collapsible_placement == "inside_container":
                result = [dict(comp) for comp in base_payload]
                for comp in result:
                    if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                        children = list(comp["components"])
                        insert_idx = max(0, len(children) - 1)
                        children.insert(insert_idx, self._collapsible_payload)
                        children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                        comp["components"] = children
                        return result
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement="top_level",
            )

        def _make_sort_handler(self, target_sort: str):
            async def _handler(interaction: discord.Interaction) -> None:
                await self._reload_page(interaction, sort_by=target_sort, page=1)

            return _handler

        async def _on_prev_page(self, interaction: discord.Interaction) -> None:
            await self._reload_page(interaction, sort_by=self.sort_by, page=max(1, self.page - 1))

        async def _on_next_page(self, interaction: discord.Interaction) -> None:
            await self._reload_page(
                interaction,
                sort_by=self.sort_by,
                page=min(self.total_pages_count, self.page + 1),
            )

        async def _reload_page(
            self,
            interaction: discord.Interaction,
            *,
            sort_by: str,
            page: int,
        ) -> None:
            viewer_name = getattr(interaction.user, "display_name", "") or interaction.user.name
            page_data = await self.storage.get_leaderboard_page(
                guild_id=self.guild_id,
                sort_by=sort_by,
                page=page,
                per_page=10,
            )
            viewer_profile = await self.storage.get_rank_profile(
                guild_id=self.guild_id,
                user_id=interaction.user.id,
                display_name=viewer_name,
            )
            updated_view = LeaderboardCollapsibleV2View(
                storage=self.storage,
                guild_id=self.guild_id,
                guild_name=self.guild_name,
                entries=page_data["entries"],
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
                sort_by=sort_by,
                page=page_data["page"],
                total_pages_count=page_data["total_pages_count"],
                total_members=page_data["total_members"],
                collapsible_placement=self.collapsible_placement,
            )
            await interaction.response.edit_message(view=updated_view)

        async def _on_my_rank_card(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer(ephemeral=True)
            reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
            profile = await self.storage.get_rank_profile(
                guild_id=self.guild_id,
                user_id=interaction.user.id,
                display_name=reader_name,
            )
            leaderboard = await self.storage.get_leaderboard(guild_id=self.guild_id, limit=10)
            solar_term = get_solar_term_info(get_kst_date_key())
            tier_title = get_rank_tier_title(int(profile["level"]))
            next_tier = get_next_rank_tier_info(int(profile["level"]), int(profile["total_pages"]))

            image_filename: str | None = None
            raw_files: list[tuple[str, bytes]] = []
            if HAS_PIL:
                avatar_bytes: bytes | None = None
                try:
                    avatar_bytes = await asyncio.wait_for(
                        interaction.user.display_avatar.with_size(256).read(),
                        timeout=3.5,
                    )
                except Exception:
                    avatar_bytes = None
                image_filename = f"rank_{interaction.user.id}.png"
                png_bytes = await asyncio.to_thread(
                    render_rank_card_png_bytes,
                    profile,
                    reader_name,
                    tier_title,
                    avatar_bytes,
                    solar_term,
                    next_tier,
                )
                raw_files.append((image_filename, png_bytes))

            await _send_collapsible_v2_message(
                interaction=interaction,
                make_collapsible_view=lambda placement: RankCollapsibleV2View(
                    storage=self.storage,
                    guild_id=self.guild_id,
                    guild_name=self.guild_name,
                    target_user=interaction.user,
                    profile=profile,
                    reader_name=reader_name,
                    leaderboard=leaderboard,
                    image_filename=image_filename,
                    solar_term=solar_term,
                    collapsible_placement=placement,
                ),
                raw_files=raw_files,
                make_button_fallback_view=lambda: RankV2View(
                    profile=profile,
                    reader_name=reader_name,
                    leaderboard=leaderboard,
                    image_filename=image_filename,
                ),
                ephemeral=True,
            )

    class LeaderboardFallbackV2View(discord.ui.LayoutView):
        def __init__(
            self,
            guild_name: str,
            entries: list[dict[str, Any]],
            viewer_id: int,
            viewer_profile: dict[str, Any],
        ) -> None:
            super().__init__(timeout=300)
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### {guild_name} — 여백 서재 순위표\\n"
                    f"-# {get_kst_date_key()}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    build_leaderboard_text(
                        entries,
                        viewer_id=viewer_id,
                        viewer_profile=viewer_profile,
                    )
                ),
                accent_colour=COLOR_UPRIGHT,
            )
            self.add_item(container)

    class TarotDictCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /타로사전 도감 뷰"""

        def __init__(
            self,
            card: dict[str, Any],
            upright_filename: str | None = None,
            reversed_filename: str | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.card = card
            self.collapsible_placement = collapsible_placement

            up = card["upright"]
            rev = card["reversed"]
            up_kw = " · ".join(up["keywords"])
            rev_kw = " · ".join(rev["keywords"])
            symbolism = ARCANA_SYMBOLISM.get(card.get("arcana", ""), "")

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label=f"정방향 문장 · 질문 · 해설 펼쳐 보기",
                    description=f"키워드: {up_kw}"[:100],
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                f"**정방향 키워드** · _{up_kw}_\\n\\n"
                                f"> {up['quote']}\\n\\n"
                                f"**오늘의 질문 하나**\\n{up['question']}\\n\\n"
                                f"{build_card_commentary(card, False)}"
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label=f"역방향 문장 · 질문 · 해설 펼쳐 보기",
                    description=f"키워드: {rev_kw}"[:100],
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                f"**역방향 키워드** · _{rev_kw}_\\n\\n"
                                f"> {rev['quote']}\\n\\n"
                                f"**오늘의 질문 하나**\\n{rev['question']}\\n\\n"
                                f"{build_card_commentary(card, True)}"
                            ),
                        }
                    ],
                ),
            ]

            if upright_filename and reversed_filename:
                collapsible_items.append(
                    build_collapsible_item(
                        label="활판 카드 이미지 펼쳐 보기 (정방향 · 역방향)",
                        description="정방향과 180° 뒤집힌 역방향 활판 일러스트를 나란히 감상합니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 12,
                                "items": [
                                    {
                                        "media": {"url": f"attachment://{upright_filename}"},
                                        "description": f"{card['nameKr']} (정방향)",
                                    },
                                    {
                                        "media": {"url": f"attachment://{reversed_filename}"},
                                        "description": f"{card['nameKr']} (역방향)",
                                    },
                                ],
                            }
                        ],
                    )
                )

            self._collapsible_payload = build_collapsible_component(collapsible_items)

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\\n"
                    f"-# 여백 78장 서재 도감 · {card['arcanaLabel']} · 코드 \`{card['code']}\`\\n\\n"
                    f"> {symbolism}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**정방향** — {up_kw}\\n"
                    f"**역방향** — {rev_kw}\\n"
                    "-# 아래 접기에서 정방향·역방향 문장과 해설, 활판 이미지를 조용히 펼쳐 읽을 수 있습니다."
                ),
                discord.ui.TextDisplay(f"-# 여백 서재 도감 · 78장 문학 타로 덱 · {get_kst_date_key()}"),
                accent_colour=COLOR_UPRIGHT,
            )
            self.add_item(container)

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            if self.collapsible_placement == "inside_container":
                result = [dict(comp) for comp in base_payload]
                for comp in result:
                    if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                        children = list(comp["components"])
                        insert_idx = max(0, len(children) - 1)
                        children.insert(insert_idx, self._collapsible_payload)
                        children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                        comp["components"] = children
                        return result
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement="top_level",
            )

    class TarotDictV2View(discord.ui.LayoutView):
        """Collapsible 미지원 환경 폴백용 /타로사전 V2 뷰"""

        def __init__(
            self,
            card: dict[str, Any],
            upright_filename: str | None = None,
            reversed_filename: str | None = None,
        ) -> None:
            super().__init__(timeout=600)
            up = card["upright"]
            rev = card["reversed"]
            symbolism = ARCANA_SYMBOLISM.get(card.get("arcana", ""), "")

            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\\n"
                    f"-# 여백 78장 서재 도감 · {card['arcanaLabel']} · 코드 \`{card['code']}\`\\n\\n"
                    f"> {symbolism}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**정방향** · _{' · '.join(up['keywords'])}_\\n"
                    f"> {up['quote']}\\n"
                    f"**질문:** {up['question']}\\n"
                    f"-# {up['note']}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**역방향** · _{' · '.join(rev['keywords'])}_\\n"
                    f"> {rev['quote']}\\n"
                    f"**질문:** {rev['question']}\\n"
                    f"-# {rev['note']}"
                ),
            ]
            if upright_filename and reversed_filename:
                items.append(
                    discord.ui.MediaGallery(
                        discord.MediaGalleryItem(
                            media=f"attachment://{upright_filename}",
                            description=f"{card['nameKr']} (정방향)",
                        ),
                        discord.MediaGalleryItem(
                            media=f"attachment://{reversed_filename}",
                            description=f"{card['nameKr']} (역방향)",
                        ),
                    )
                )
            items.append(
                discord.ui.TextDisplay(f"-# 여백 서재 도감 · 78장 문학 타로 덱 · {get_kst_date_key()}")
            )
            self.add_item(discord.ui.Container(*items, accent_colour=COLOR_UPRIGHT))

    class MyLibraryCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /내서재 요약표 뷰"""

        def __init__(
            self,
            library: dict[str, Any],
            reader_name: str,
            tier_title: str,
            chapter_title: str,
            solar_term: dict[str, Any],
            *,
            is_self: bool,
            image_filename: str | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.collapsible_placement = collapsible_placement

            rank = library.get("rank_profile", {})
            att = library.get("attendance", {})
            bm_cnt = int(library.get("bookmark_count", 0))

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label="내 마음에 자주 머문 결 (아르카나 분포) 펼쳐 보기",
                    description="메이저·완드·컵·소드·펜타클 중 서재에 자주 찾아온 카드의 결을 읽습니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_my_library_arcana_text(library),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="서재 발자취 요약 (출석 · 책갈피 · 활동) 펼쳐 보기",
                    description="누적 출석·연속 기록·보관 중인 책갈피와 서재 권수를 한눈에 돌아봅니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_my_library_footprint_text(
                                library,
                                chapter_title,
                                tier_title,
                                is_self=is_self,
                            ),
                        }
                    ],
                ),
            ]
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            container_items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {reader_name}님의 서재\\n"
                    f"-# 제{rank.get('level', 1)}권 ({tier_title}) · 서버 #{rank.get('rank_position', 1)}위 · "
                    f"출석 {att.get('total_days', 0)}일 · 책갈피 {bm_cnt}개 · {solar_term['name']}({solar_term['hanja']})"
                )
            ]
            if image_filename:
                container_items.append(
                    discord.ui.MediaGallery(
                        discord.MediaGalleryItem(
                            media=f"attachment://{image_filename}",
                            description=f"{reader_name}님의 여백 서재 요약표",
                        )
                    )
                )
            container_items.append(
                discord.ui.TextDisplay(f"-# 여백 내 서재 · {solar_term['whisper']}")
            )
            self.add_item(discord.ui.Container(*container_items, accent_colour=int(solar_term["color"])))

        def to_components(self) -> list[dict[str, Any]]:
            base_payload = super().to_components()
            if self.collapsible_placement == "inside_container":
                result = [dict(comp) for comp in base_payload]
                for comp in result:
                    if comp.get("type") == 17 and isinstance(comp.get("components"), list):
                        children = list(comp["components"])
                        insert_idx = max(0, len(children) - 1)
                        children.insert(insert_idx, self._collapsible_payload)
                        children.insert(insert_idx, {"type": 14, "divider": True, "spacing": 1})
                        comp["components"] = children
                        return result
            return inject_collapsible_into_v2_payload(
                base_payload,
                self._collapsible_payload,
                placement="top_level",
            )

    class MyLibraryV2View(discord.ui.LayoutView):
        """Collapsible 미지원 환경 폴백용 /내서재 V2 뷰"""

        def __init__(
            self,
            library: dict[str, Any],
            reader_name: str,
            tier_title: str,
            chapter_title: str,
            solar_term: dict[str, Any],
            *,
            is_self: bool,
            image_filename: str | None = None,
        ) -> None:
            super().__init__(timeout=600)
            rank = library.get("rank_profile", {})
            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {reader_name}님의 서재\\n"
                    f"-# 제{rank.get('level', 1)}권 ({tier_title}) · {solar_term['name']}({solar_term['hanja']})"
                )
            ]
            if image_filename:
                items.append(
                    discord.ui.MediaGallery(
                        discord.MediaGalleryItem(
                            media=f"attachment://{image_filename}",
                            description=f"{reader_name}님의 여백 서재 요약표",
                        )
                    )
                )
            items.extend(
                [
                    discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                    discord.ui.TextDisplay(build_my_library_arcana_text(library)),
                    discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                    discord.ui.TextDisplay(
                        build_my_library_footprint_text(
                            library,
                            chapter_title,
                            tier_title,
                            is_self=is_self,
                        )
                    ),
                ]
            )
            self.add_item(discord.ui.Container(*items, accent_colour=int(solar_term["color"])))

    class SingleCardV2View(discord.ui.LayoutView):
        """Collapsible 미지원 클라이언트/API 폴백용 버튼 뒤집기 V2 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            card: dict[str, Any],
            is_reversed: bool,
            mode_label: str,
            cards_payload: list[dict[str, Any]],
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.card = card
            self.is_reversed = is_reversed
            self.mode_label = mode_label
            self.cards_payload = cards_payload
            self.flipped = False
            self.expanded = False
            self.image_filename = f"{card['code']}_{'rev' if is_reversed else 'up'}.png"
            self._cached_png: bytes | None = None
            self._render()

        def _build_attachments_sync(self) -> list[discord.File]:
            if not self.flipped or not HAS_PIL:
                return []
            if self._cached_png is None:
                self._cached_png = render_card_png_bytes(
                    self.card,
                    self.is_reversed,
                    position_label="오늘의 문장",
                )
            return [discord.File(io.BytesIO(self._cached_png), filename=self.image_filename)]

        def _render(self) -> None:
            self.clear_items()
            orientation = self.card["reversed"] if self.is_reversed else self.card["upright"]
            direction_label = "역방향" if self.is_reversed else "정방향"
            keywords = " · ".join(orientation["keywords"])

            items: list[Any] = []
            row = discord.ui.ActionRow()

            if not self.flipped:
                items.append(
                    discord.ui.TextDisplay(
                        f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\\n"
                        f"-# 여백 · {self.mode_label} · {get_kst_date_key()}\\n\\n"
                        "> 잠시 숨을 고른 뒤, 아래 버튼을 눌러 카드를 조용히 뒤집어 보세요."
                    )
                )
                row.add_item(
                    ActionButton(
                        label="오늘의 카드 뒤집어 펼치기",
                        style=discord.ButtonStyle.primary,
                        handler=self._on_toggle_flip,
                    )
                )
                accent = COLOR_PAPER
            else:
                items.extend(
                    [
                        discord.ui.TextDisplay(
                            f"### {self.card['numeral']}. {self.card['nameKr']} ({self.card['nameEn']})\\n"
                            f"-# {self.card['arcanaLabel']} · {direction_label} · {keywords}\\n\\n"
                            f"> {orientation['quote']}"
                        ),
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.TextDisplay(
                            f"**오늘의 질문 하나**\\n{orientation['question']}"
                        ),
                    ]
                )
                if HAS_PIL:
                    items.extend(
                        [
                            discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                            discord.ui.MediaGallery(
                                discord.MediaGalleryItem(
                                    f"attachment://{self.image_filename}",
                                    description=f"{self.card['nameKr']} ({direction_label})",
                                )
                            ),
                        ]
                    )
                if self.expanded:
                    items.extend(
                        [
                            discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                            discord.ui.TextDisplay(build_card_commentary(self.card, self.is_reversed)),
                        ]
                    )
                row.add_item(
                    ActionButton(
                        label="해설 접기" if self.expanded else "카드 해설 펼치기",
                        style=discord.ButtonStyle.secondary if self.expanded else discord.ButtonStyle.primary,
                        handler=self._on_toggle_commentary,
                    )
                )
                row.add_item(
                    ActionButton(
                        label="카드 덮기",
                        style=discord.ButtonStyle.secondary,
                        handler=self._on_toggle_flip,
                    )
                )
                row.add_item(
                    ActionButton(
                        label="책갈피에 끼워 두기",
                        style=discord.ButtonStyle.secondary,
                        handler=self._on_save,
                    )
                )
                accent = COLOR_REVERSED if self.is_reversed else COLOR_UPRIGHT

            items.extend(
                [
                    row,
                    discord.ui.TextDisplay(f"-# 여백 · {self.mode_label} · {get_kst_date_key()}"),
                ]
            )

            container = discord.ui.Container(*items, accent_colour=accent)
            self.add_item(container)

        async def on_error(
            self,
            interaction: discord.Interaction,
            error: Exception,
            item: discord.ui.Item[Any],
        ) -> None:
            print(f"[여백] SingleCardV2View 오류 ({type(error).__name__}): {error}")
            traceback.print_exc()
            await _send_ephemeral_error(
                interaction,
                f"카드를 갱신하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
            )

        async def _on_toggle_flip(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            self.flipped = not self.flipped
            if not self.flipped:
                self.expanded = False
            files = await asyncio.to_thread(self._build_attachments_sync)
            self._render()
            await interaction.edit_original_response(view=self, attachments=files)

        async def _on_toggle_commentary(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            self.expanded = not self.expanded
            files = await asyncio.to_thread(self._build_attachments_sync)
            self._render()
            await interaction.edit_original_response(view=self, attachments=files)

        async def _on_save(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 분만 책갈피에 남길 수 있어요.",
                    ephemeral=True,
                )
                return

            modal = BookmarkMemoModal(
                storage=self.storage,
                spread_type="daily",
                cards_payload=self.cards_payload,
            )
            await interaction.response.send_modal(modal)

    class ThreeCardsV2View(discord.ui.LayoutView):
        """Collapsible 미지원 클라이언트/API 폴백용 한 장씩 뒤집기 V2 뷰"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            drawn: list[tuple[str, dict[str, Any], bool]],
            cards_payload: list[dict[str, Any]],
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.drawn = drawn
            self.cards_payload = cards_payload
            self.revealed = [False, False, False]
            self.expanded = False
            self.image_filenames = [
                f"{idx + 1}_{card['code']}_{'rev' if rev else 'up'}.png"
                for idx, (_, card, rev) in enumerate(drawn)
            ]
            self._cached_pngs: dict[str, bytes] = {}
            self._render()

        def _build_attachments_sync(self) -> list[discord.File]:
            if not HAS_PIL or not any(self.revealed):
                return []
            files: list[discord.File] = []
            for idx, ((position, card, is_reversed), fname) in enumerate(zip(self.drawn, self.image_filenames)):
                if not self.revealed[idx]:
                    continue
                if fname not in self._cached_pngs:
                    self._cached_pngs[fname] = render_card_png_bytes(
                        card,
                        is_reversed,
                        position_label=position,
                    )
                files.append(discord.File(io.BytesIO(self._cached_pngs[fname]), filename=fname))
            return files

        def _render(self) -> None:
            self.clear_items()
            revealed_count = sum(1 for r in self.revealed if r)

            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다 ({revealed_count}/3)\\n"
                    "-# 아래 버튼을 눌러 지난날 · 오늘 · 내일 카드를 한 장씩 뒤집어 보세요."
                ),
            ]

            gallery_items: list[Any] = []
            for idx, ((position, card, is_reversed), fname) in enumerate(zip(self.drawn, self.image_filenames)):
                items.append(discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small))
                if not self.revealed[idx]:
                    items.append(
                        discord.ui.TextDisplay(
                            f"**[{position}] 아직 덮여 있는 카드**\\n"
                            "-# 아래 버튼을 눌러 조용히 뒤집어 보세요."
                        )
                    )
                else:
                    orientation = card["reversed"] if is_reversed else card["upright"]
                    direction_label = "역방향" if is_reversed else "정방향"
                    kw = " · ".join(orientation["keywords"])
                    items.append(
                        discord.ui.TextDisplay(
                            f"**[{position}] {card['nameKr']} · {direction_label}**\\n"
                            f"-# {kw}\\n"
                            f"> {orientation['quote']}\\n"
                            f"질문: {orientation['question']}"
                        )
                    )
                    if HAS_PIL:
                        gallery_items.append(
                            discord.MediaGalleryItem(
                                f"attachment://{fname}",
                                description=f"[{position}] {card['nameKr']} ({direction_label})",
                            )
                        )

            if gallery_items:
                items.extend(
                    [
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.MediaGallery(*gallery_items),
                    ]
                )

            if self.expanded and revealed_count > 0:
                items.extend(
                    [
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.large),
                        discord.ui.TextDisplay(build_three_spread_commentary(self.drawn)),
                    ]
                )

            flip_row = discord.ui.ActionRow()
            for idx, (position, _, _) in enumerate(self.drawn):
                is_open = self.revealed[idx]
                flip_row.add_item(
                    ActionButton(
                        label=f"{position} 덮기" if is_open else f"{position} 뒤집기",
                        style=discord.ButtonStyle.secondary if is_open else discord.ButtonStyle.primary,
                        handler=self._make_flip_handler(idx),
                    )
                )

            action_row = discord.ui.ActionRow()
            if revealed_count > 0:
                action_row.add_item(
                    ActionButton(
                        label="해설 접기" if self.expanded else "세 장 해설 펼치기",
                        style=discord.ButtonStyle.secondary if self.expanded else discord.ButtonStyle.primary,
                        handler=self._on_toggle_commentary,
                    )
                )
            action_row.add_item(
                ActionButton(
                    label="세 장 책갈피 남기기",
                    style=discord.ButtonStyle.secondary,
                    handler=self._on_save,
                )
            )

            items.extend(
                [
                    flip_row,
                    action_row,
                    discord.ui.TextDisplay(
                        f"-# 여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로 · {get_kst_date_key()}"
                    ),
                ]
            )

            container = discord.ui.Container(*items, accent_colour=COLOR_PAPER)
            self.add_item(container)

        def _make_flip_handler(self, idx: int) -> Any:
            async def _handler(interaction: discord.Interaction) -> None:
                await interaction.response.defer()
                self.revealed[idx] = not self.revealed[idx]
                files = await asyncio.to_thread(self._build_attachments_sync)
                self._render()
                await interaction.edit_original_response(view=self, attachments=files)

            return _handler

        async def on_error(
            self,
            interaction: discord.Interaction,
            error: Exception,
            item: discord.ui.Item[Any],
        ) -> None:
            print(f"[여백] ThreeCardsV2View 오류 ({type(error).__name__}): {error}")
            traceback.print_exc()
            await _send_ephemeral_error(
                interaction,
                f"세 장 카드를 갱신하는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
            )

        async def _on_toggle_commentary(self, interaction: discord.Interaction) -> None:
            await interaction.response.defer()
            self.expanded = not self.expanded
            files = await asyncio.to_thread(self._build_attachments_sync)
            self._render()
            await interaction.edit_original_response(view=self, attachments=files)

        async def _on_save(self, interaction: discord.Interaction) -> None:
            if interaction.user.id != self.author_id:
                await interaction.response.send_message(
                    "카드를 뽑은 분만 책갈피에 남길 수 있어요.",
                    ephemeral=True,
                )
                return

            modal = BookmarkMemoModal(
                storage=self.storage,
                spread_type="three",
                cards_payload=self.cards_payload,
            )
            await interaction.response.send_modal(modal)


class BookmarkBrowserView(discord.ui.View):
    def __init__(
        self,
        storage: BookmarkStorage,
        user_id: int,
        entries: list[dict[str, Any]],
        spread_filter: str,
    ) -> None:
        super().__init__(timeout=300)
        self.storage = storage
        self.user_id = user_id
        self.entries = entries
        self.spread_filter = spread_filter
        self.index = 0
        self._sync_buttons()

    def _sync_buttons(self) -> None:
        total = len(self.entries)
        self.prev_button.disabled = total <= 1 or self.index <= 0
        self.next_button.disabled = total <= 1 or self.index >= total - 1
        self.edit_button.disabled = total == 0
        self.delete_button.disabled = total == 0

    def build_embed(self) -> discord.Embed:
        if not self.entries:
            return discord.Embed(
                title="책갈피가 아직 비어 있습니다",
                description="\`/오늘의카드\`나 \`/세장뽑기\`로 카드를 펼친 뒤, 마음에 남는 문장을 책갈피에 끼워 보세요.",
                color=COLOR_PAPER,
            )

        item = self.entries[self.index]
        spread_label = "오늘의 카드" if item["spread_type"] == "daily" else "세 장 뽑기"
        embed = discord.Embed(
            title=f"책갈피 #{item['id']} · {spread_label}",
            description=f"기록한 날: {item['created_at']}",
            color=COLOR_UPRIGHT if item["spread_type"] == "daily" else COLOR_PAPER,
        )

        for card in item["cards"]:
            dir_text = "역방향" if card.get("is_reversed") else "정방향"
            pos = f"[{card['position']}] " if card.get("position") else ""
            embed.add_field(
                name=f"{pos}{card['name_kr']} ({dir_text})",
                value=f"> {card['quote']}\\n질문: {card['question']}",
                inline=False,
            )

        memo = item["memo"] if item["memo"] else "_남겨 둔 한 줄 기록이 없습니다._"
        embed.add_field(name="나의 한 줄 기록", value=memo, inline=False)
        embed.set_footer(text=f"여백 책갈피 · {self.index + 1} / {len(self.entries)}")
        return embed

    async def _guard(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id != self.user_id:
            await interaction.response.send_message(
                "본인의 책갈피만 넘겨 볼 수 있습니다.",
                ephemeral=True,
            )
            return False
        return True

    @discord.ui.button(label="이전", style=discord.ButtonStyle.secondary)
    async def prev_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if not await self._guard(interaction):
            return
        self.index = max(0, self.index - 1)
        self._sync_buttons()
        await interaction.response.edit_message(embed=self.build_embed(), view=self)

    @discord.ui.button(label="다음", style=discord.ButtonStyle.secondary)
    async def next_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if not await self._guard(interaction):
            return
        self.index = min(len(self.entries) - 1, self.index + 1)
        self._sync_buttons()
        await interaction.response.edit_message(embed=self.build_embed(), view=self)

    @discord.ui.button(label="한 줄 수정", style=discord.ButtonStyle.primary)
    async def edit_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if not await self._guard(interaction):
            return
        current = self.entries[self.index]
        modal = BookmarkMemoModal(
            storage=self.storage,
            spread_type=current["spread_type"],
            cards_payload=current["cards"],
            initial_memo=current["memo"],
            bookmark_id=current["id"],
        )
        await interaction.response.send_modal(modal)

    @discord.ui.button(label="삭제", style=discord.ButtonStyle.danger)
    async def delete_button(
        self,
        interaction: discord.Interaction,
        button: discord.ui.Button,
    ) -> None:
        if not await self._guard(interaction):
            return
        current = self.entries[self.index]
        await self.storage.delete_bookmark(self.user_id, current["id"])
        self.entries = await self.storage.list_bookmarks(self.user_id, self.spread_filter)
        if self.index >= len(self.entries):
            self.index = max(0, len(self.entries) - 1)
        self._sync_buttons()
        await interaction.response.edit_message(embed=self.build_embed(), view=self)


class YeobaekBot(commands.Bot):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.message_content = True  # !버전, !여백 접두사 명령어 인식용

        super().__init__(
            command_prefix="!",
            intents=intents,
            help_command=None,
        )
        self.deck = load_tarot_deck()
        self.deck_arcana_by_id: dict[int, str] = {
            int(c["id"]): str(c.get("arcana", ""))
            for c in self.deck
            if "id" in c
        }
        db_path = Path(os.getenv("DB_PATH", str(DATA_DIR / "yeobaek.db")))
        self.storage = BookmarkStorage(db_path)
        self.gemini = GeminiLiteraryReader()
        self.started_at = get_kst_now()
        self.status_index = 0
        self._chat_xp_cooldowns: dict[tuple[int, int], float] = {}
        self._tarot_xp_cooldowns: dict[tuple[int, int], float] = {}

        owner_raw = os.getenv("OWNER_ID", "").strip()
        self.explicit_owner_ids: set[int] = set()
        if owner_raw:
            for part in owner_raw.split(","):
                part = part.strip()
                if part.isdigit():
                    self.explicit_owner_ids.add(int(part))

    async def check_is_bot_owner(self, user: discord.abc.User) -> bool:
        if user.id in self.explicit_owner_ids:
            return True
        return await self.is_owner(user)

    async def award_tarot_pages(self, interaction: discord.Interaction, amount: int) -> str | None:
        guild_id = interaction.guild_id or 0
        key = (guild_id, interaction.user.id)
        now_ts = time.monotonic()
        if now_ts - self._tarot_xp_cooldowns.get(key, 0.0) < 180.0:
            return None
        self._tarot_xp_cooldowns[key] = now_ts
        reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
        try:
            updated = await self.storage.add_rank_pages(
                guild_id=guild_id,
                user_id=interaction.user.id,
                display_name=reader_name,
                delta_pages=amount,
                source="tarot",
            )
            if updated.get("leveled_up"):
                lv = int(updated["level"])
                return f"새 권이 열렸습니다 · 제{lv}권 「{get_rank_tier_title(lv)}」"
        except Exception as exc:
            print(f"[여백] 타로 쪽수 적립 생략: {exc}")
        return None

    async def on_message(self, message: discord.Message) -> None:
        if not message.author.bot:
            content = (message.content or "").strip()
            if message.guild is not None and content and not content.startswith("!"):
                key = (message.guild.id, message.author.id)
                now_ts = time.monotonic()
                if now_ts - self._chat_xp_cooldowns.get(key, 0.0) >= 60.0:
                    self._chat_xp_cooldowns[key] = now_ts
                    reader_name = getattr(message.author, "display_name", "") or message.author.name
                    gain = random.randint(8, 14)
                    try:
                        updated = await self.storage.add_rank_pages(
                            guild_id=message.guild.id,
                            user_id=message.author.id,
                            display_name=reader_name,
                            delta_pages=gain,
                            source="message",
                        )
                        if updated.get("leveled_up"):
                            lv = int(updated["level"])
                            tier = get_rank_tier_title(lv)
                            try:
                                await message.channel.send(
                                    f"-# 서재에 새 권이 열렸습니다 — {message.author.mention}님, **제{lv}권 「{tier}」**에 도달했습니다. (\`/랭크\`로 확인)",
                                    delete_after=25.0,
                                )
                            except discord.HTTPException:
                                pass
                    except Exception as exc:
                        print(f"[여백] 대화 쪽수 적립 생략: {exc}")
        await self.process_commands(message)

    async def setup_hook(self) -> None:
        await self.storage.init_db()

        guild_id_raw = os.getenv("GUILD_ID", "").strip()
        if guild_id_raw.isdigit():
            guild = discord.Object(id=int(guild_id_raw))
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
            print(f"[여백] 테스트 길드({guild_id_raw}) 슬래시 명령어 동기화 완료")
        else:
            await self.tree.sync()
            print("[여백] 전역 슬래시 명령어 동기화 완료")

    async def on_ready(self) -> None:
        print(
            f"[여백] 로그인 완료: {self.user} (총 {len(self.deck)}장 덱 · "
            f"discord.py {discord.__version__} · V2={HAS_COMPONENTS_V2} · Pillow={HAS_PIL} · Gemini={self.gemini.is_available()})"
        )
        if not self.rotate_status.is_running():
            self.rotate_status.start()
        await self._send_post_restart_notice()

    async def _send_post_restart_notice(self) -> None:
        if not RESTART_NOTICE_PATH.exists():
            return
        try:
            payload = json.loads(RESTART_NOTICE_PATH.read_text(encoding="utf-8"))
            RESTART_NOTICE_PATH.unlink(missing_ok=True)
            channel_id = payload.get("channel_id")
            version_label = payload.get("version_label", "최신 버전")
            if not channel_id:
                return
            channel = self.get_channel(int(channel_id)) or await self.fetch_channel(int(channel_id))
            if isinstance(channel, (discord.TextChannel, discord.Thread, discord.DMChannel)):
                embed = discord.Embed(
                    title="여백이 새 버전으로 다시 책장을 펼쳤습니다",
                    description=f"반영된 버전: \`{version_label}\`\\n24시간 상시 구동 상태로 정상 복귀했습니다.",
                    color=COLOR_SYNC_OK,
                )
                await channel.send(embed=embed)
        except Exception as exc:
            print(f"[여백] 재시작 완료 안내 전송 생략: {exc}")

    @tasks.loop(minutes=10)
    async def rotate_status(self) -> None:
        message = STATUS_MESSAGES[self.status_index % len(STATUS_MESSAGES)]
        self.status_index += 1
        await self.change_presence(
            status=discord.Status.online,
            activity=discord.CustomActivity(name=message),
        )

    @rotate_status.before_loop
    async def before_rotate_status(self) -> None:
        await self.wait_until_ready()


bot = YeobaekBot()


@bot.tree.error
async def on_app_command_error(
    interaction: discord.Interaction,
    error: app_commands.AppCommandError,
) -> None:
    original = getattr(error, "original", error)
    print(f"[여백] 슬래시 명령어 오류 ({type(original).__name__}): {original}")
    traceback.print_exc()
    await _send_ephemeral_error(
        interaction,
        f"명령어를 실행하는 중 오류가 발생했습니다: \`{type(original).__name__}: {original}\`",
    )


async def _send_collapsible_v2_message(
    interaction: discord.Interaction,
    make_collapsible_view: Any,
    raw_files: list[tuple[str, bytes]],
    make_button_fallback_view: Any,
    *,
    ephemeral: bool = False,
) -> None:
    def _fresh_files() -> list[discord.File]:
        return [discord.File(io.BytesIO(raw), filename=fname) for fname, raw in raw_files]

    for placement in ("inside_container", "top_level"):
        view = make_collapsible_view(placement)
        try:
            files = _fresh_files()
            if files:
                await interaction.followup.send(view=view, files=files, ephemeral=ephemeral)
            else:
                await interaction.followup.send(view=view, ephemeral=ephemeral)
            return
        except discord.HTTPException as exc:
            print(f"[여백] Components V2 Collapsible(type=24, {placement}) 전송 실패: {exc}")

    # Discord 서버/계정에서 type=24 프리뷰 컴포넌트를 거부할 경우 폴백 V2 뷰로 안전 전송
    fallback_view = make_button_fallback_view()
    await interaction.followup.send(view=fallback_view, ephemeral=ephemeral)


@bot.tree.command(name="오늘의카드", description="하루 한 장, 주제와 마음에 맞춘 오늘의 문장과 질문 하나를 펼쳐 봅니다.")
@app_commands.describe(
    방식="오늘의 고정 카드를 볼지, 새로운 한 장을 뽑을지 고릅니다.",
    주제="해설의 초점을 맞출 주제 (선택 · 연애, 일, 선택, 마음 등)",
    고민="마음속 짧은 고민 (선택 · 입력 시 카드와 고민을 엮은 여백의 맞춤 문학 해설이 함께 열립니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다. (고민을 적을 때 추천)",
)
@app_commands.choices(
    방식=[
        app_commands.Choice(name="오늘의 고정 카드 (하루 한 장)", value="daily"),
        app_commands.Choice(name="새로운 카드 한 장 뽑기", value="random"),
    ],
    주제=[
        app_commands.Choice(name="전반적 흐름", value="general"),
        app_commands.Choice(name="연애 · 관계", value="love"),
        app_commands.Choice(name="일 · 진로", value="career"),
        app_commands.Choice(name="선택 · 갈림길", value="choice"),
        app_commands.Choice(name="마음 · 휴식", value="mind"),
        app_commands.Choice(name="금전 · 일상", value="finance"),
    ],
)
async def slash_daily_card(
    interaction: discord.Interaction,
    방식: app_commands.Choice[str] | None = None,
    주제: app_commands.Choice[str] | None = None,
    고민: str | None = None,
    비공개: bool = False,
) -> None:
    mode = 방식.value if 방식 else "daily"
    theme = 주제.value if 주제 else "general"
    theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
    clean_concern = (고민 or "").strip()[:180]
    if mode == "daily":
        card, is_reversed = draw_daily_for_user(bot.deck, interaction.user.id)
        mode_label = "오늘의 카드"
    else:
        card, is_reversed = draw_random_card(bot.deck)
        mode_label = "한 장 뽑기"

    orientation = card["reversed"] if is_reversed else card["upright"]
    cards_payload = [
        {
            "card_id": card["id"],
            "name_kr": card["nameKr"],
            "name_en": card["nameEn"],
            "numeral": card["numeral"],
            "is_reversed": is_reversed,
            "position": "오늘의 문장",
            "quote": orientation["quote"],
            "question": orientation["question"],
        }
    ]
    level_up_note = await bot.award_tarot_pages(interaction, 10)
    await bot.storage.record_arcana_draws(interaction.user.id, [str(card.get("arcana", ""))])
    structural_notes = build_card_structural_notes(card, is_reversed, theme=theme)

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        image_filename: str | None = None
        raw_files: list[tuple[str, bytes]] = []
        if HAS_PIL:
            image_filename = f"{card['code']}_{'rev' if is_reversed else 'up'}.png"
            png_bytes = await asyncio.to_thread(
                render_card_png_bytes,
                card,
                is_reversed,
                "오늘의 문장",
            )
            raw_files.append((image_filename, png_bytes))

        ai_reading: str | None = None
        ai_note: str | None = None
        if clean_concern:
            if bot.gemini.is_available():
                res = await bot.gemini.generate_reading(
                    user_id=interaction.user.id,
                    spread_type="daily",
                    drawn_cards=[("오늘의 문장", card, is_reversed)],
                    concern=clean_concern,
                    theme_label=theme_meta["label"],
                    structural_notes=structural_notes,
                    date_key=get_kst_date_key(),
                )
                if res["ok"]:
                    ai_reading = res["text"]
                else:
                    ai_note = res["error_message"]
            else:
                ai_note = "맞춤 문학 해설을 쓰려면 서버 .env 에 GEMINI_API_KEY 설정이 필요합니다. 우선 기본 문학 해설로 안내해 드립니다."

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: SingleCardCollapsibleV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                card=card,
                is_reversed=is_reversed,
                mode_label=mode_label,
                cards_payload=cards_payload,
                image_filename=image_filename,
                concern=clean_concern,
                theme=theme,
                ai_reading=ai_reading,
                ai_note=ai_note,
                level_up_note=level_up_note,
                gemini_reader=bot.gemini,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: SingleCardV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                card=card,
                is_reversed=is_reversed,
                mode_label=mode_label,
                cards_payload=cards_payload,
            ),
            ephemeral=비공개,
        )
    else:
        await interaction.response.defer(ephemeral=비공개)
        embed = build_single_card_embed(card, is_reversed, mode_label, expanded=False)
        if clean_concern and bot.gemini.is_available():
            res = await bot.gemini.generate_reading(
                user_id=interaction.user.id,
                spread_type="daily",
                drawn_cards=[("오늘의 문장", card, is_reversed)],
                concern=clean_concern,
                theme_label=theme_meta["label"],
                structural_notes=structural_notes,
                date_key=get_kst_date_key(),
            )
            if res["ok"]:
                embed.add_field(
                    name=f"여백의 맞춤 문학 해설 ({theme_meta['label']})",
                    value=res["text"][:1024],
                    inline=False,
                )
        fallback_filename = f"{card['code']}_{'rev' if is_reversed else 'up'}.png"
        fallback_view = SaveBookmarkView(
            storage=bot.storage,
            author_id=interaction.user.id,
            spread_type="daily",
            cards_payload=cards_payload,
            embed_builder=lambda exp: build_single_card_embed(card, is_reversed, mode_label, expanded=exp),
            image_builder=lambda: [
                discord.File(
                    io.BytesIO(render_card_png_bytes(card, is_reversed, position_label="오늘의 문장")),
                    filename=fallback_filename,
                )
            ],
        )
        await interaction.followup.send(embed=embed, view=fallback_view, ephemeral=비공개)


@bot.tree.command(name="세장뽑기", description="시간·해법·관계·선택 중 원하는 배열로 세 장의 카드를 정밀하게 펼칩니다.")
@app_commands.describe(
    배열="세 장의 카드가 놓일 자리 구성을 고릅니다.",
    주제="해설의 초점을 맞출 주제 (선택 · 연애, 일, 선택, 마음 등)",
    고민="세 장의 흐름으로 읽어 보고 싶은 짧은 고민 (선택 · 입력 시 맞춤 흐름 해설이 함께 열립니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다. (고민을 적을 때 추천)",
)
@app_commands.choices(
    배열=[
        app_commands.Choice(name="시간의 흐름 (지난날 · 오늘 · 내일)", value="timeline"),
        app_commands.Choice(name="상황과 해법 (현재 상황 · 숨은 걸림돌 · 지금의 조언)", value="insight"),
        app_commands.Choice(name="관계의 거울 (나의 마음 · 상대의 결 · 관계의 흐름)", value="relation"),
        app_commands.Choice(name="갈림길 선택 (선택 A · 선택 B · 중심 기준)", value="crossroads"),
    ],
    주제=[
        app_commands.Choice(name="전반적 흐름", value="general"),
        app_commands.Choice(name="연애 · 관계", value="love"),
        app_commands.Choice(name="일 · 진로", value="career"),
        app_commands.Choice(name="선택 · 갈림길", value="choice"),
        app_commands.Choice(name="마음 · 휴식", value="mind"),
        app_commands.Choice(name="금전 · 일상", value="finance"),
    ],
)
async def slash_three_cards(
    interaction: discord.Interaction,
    배열: app_commands.Choice[str] | None = None,
    주제: app_commands.Choice[str] | None = None,
    고민: str | None = None,
    비공개: bool = False,
) -> None:
    layout = 배열.value if 배열 else "timeline"
    theme = 주제.value if 주제 else "general"
    theme_meta = TAROT_THEMES.get(theme, TAROT_THEMES["general"])
    layout_meta = THREE_SPREAD_LAYOUTS.get(layout, THREE_SPREAD_LAYOUTS["timeline"])
    clean_concern = (고민 or "").strip()[:180]
    drawn = draw_three_cards(bot.deck, layout=layout)
    cards_payload = []
    for position, card, is_reversed in drawn:
        orientation = card["reversed"] if is_reversed else card["upright"]
        cards_payload.append(
            {
                "card_id": card["id"],
                "name_kr": card["nameKr"],
                "name_en": card["nameEn"],
                "numeral": card["numeral"],
                "is_reversed": is_reversed,
                "position": position,
                "quote": orientation["quote"],
                "question": orientation["question"],
            }
        )
    level_up_note = await bot.award_tarot_pages(interaction, 12)
    await bot.storage.record_arcana_draws(
        interaction.user.id,
        [str(c.get("arcana", "")) for _, c, _ in drawn],
    )
    analysis = analyze_three_spread(drawn, theme=theme, layout=layout)

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        image_filenames: list[str] = []
        raw_files: list[tuple[str, bytes]] = []
        if HAS_PIL:
            def _render_all() -> list[tuple[str, bytes]]:
                out: list[tuple[str, bytes]] = []
                for idx, (pos, c, rev) in enumerate(drawn):
                    fname = f"{idx + 1}_{c['code']}_{'rev' if rev else 'up'}.png"
                    out.append((fname, render_card_png_bytes(c, rev, position_label=pos)))
                return out

            raw_files = await asyncio.to_thread(_render_all)
            image_filenames = [fname for fname, _ in raw_files]

        ai_reading: str | None = None
        ai_note: str | None = None
        if clean_concern:
            if bot.gemini.is_available():
                res = await bot.gemini.generate_reading(
                    user_id=interaction.user.id,
                    spread_type="three",
                    drawn_cards=drawn,
                    concern=clean_concern,
                    theme_label=theme_meta["label"],
                    spread_layout_label=layout_meta["label"],
                    structural_notes=analysis["structural_notes"],
                    date_key=get_kst_date_key(),
                )
                if res["ok"]:
                    ai_reading = res["text"]
                else:
                    ai_note = res["error_message"]
            else:
                ai_note = "맞춤 흐름 해설을 쓰려면 서버 .env 에 GEMINI_API_KEY 설정이 필요합니다. 우선 기본 흐름 해설로 안내해 드립니다."

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: ThreeCardsCollapsibleV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                drawn=drawn,
                cards_payload=cards_payload,
                image_filenames=image_filenames,
                concern=clean_concern,
                theme=theme,
                layout=layout,
                ai_reading=ai_reading,
                ai_note=ai_note,
                level_up_note=level_up_note,
                gemini_reader=bot.gemini,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: ThreeCardsV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                drawn=drawn,
                cards_payload=cards_payload,
            ),
            ephemeral=비공개,
        )
    else:
        await interaction.response.defer(ephemeral=비공개)
        embed = build_three_cards_embed(drawn, expanded=False)
        if clean_concern and bot.gemini.is_available():
            res = await bot.gemini.generate_reading(
                user_id=interaction.user.id,
                spread_type="three",
                drawn_cards=drawn,
                concern=clean_concern,
                theme_label=theme_meta["label"],
                spread_layout_label=layout_meta["label"],
                structural_notes=analysis["structural_notes"],
                date_key=get_kst_date_key(),
            )
            if res["ok"]:
                embed.add_field(
                    name=f"여백의 깊은 흐름 해설 ({layout_meta['label']})",
                    value=res["text"][:1024],
                    inline=False,
                )
        fallback_view = SaveBookmarkView(
            storage=bot.storage,
            author_id=interaction.user.id,
            spread_type="three",
            cards_payload=cards_payload,
            embed_builder=lambda exp: build_three_cards_embed(drawn, expanded=exp),
            image_builder=lambda: [
                discord.File(
                    io.BytesIO(render_card_png_bytes(c, rev, position_label=pos)),
                    filename=f"{idx + 1}_{c['code']}_{'rev' if rev else 'up'}.png",
                )
                for idx, (pos, c, rev) in enumerate(drawn)
            ],
            button_label="세 장 모두 책갈피에 남기기",
        )
        await interaction.followup.send(embed=embed, view=fallback_view, ephemeral=비공개)


@bot.tree.command(name="책갈피", description="내가 모아 둔 카드와 한 줄 기록을 펼쳐 봅니다.")
@app_commands.describe(보기="보고 싶은 책갈피 유형을 선택합니다.")
@app_commands.choices(
    보기=[
        app_commands.Choice(name="전체 책갈피", value="all"),
        app_commands.Choice(name="오늘의 카드만", value="daily"),
        app_commands.Choice(name="세 장 뽑기만", value="three"),
    ]
)
async def slash_bookmarks(
    interaction: discord.Interaction,
    보기: app_commands.Choice[str] | None = None,
) -> None:
    spread_filter = 보기.value if 보기 else "all"
    entries = await bot.storage.list_bookmarks(interaction.user.id, spread_filter)
    view = BookmarkBrowserView(
        storage=bot.storage,
        user_id=interaction.user.id,
        entries=entries,
        spread_filter=spread_filter,
    )
    await interaction.response.send_message(embed=view.build_embed(), view=view, ephemeral=True)


@bot.tree.command(name="출석", description="오늘의 서재에 도장을 찍고, 출석 기록과 조용한 문장을 받습니다.")
@app_commands.describe(한마디="오늘 출석부에 함께 남겨 둘 짧은 한 줄 (선택, 최대 80자)")
async def slash_attendance(
    interaction: discord.Interaction,
    한마디: str | None = None,
) -> None:
    date_key = get_kst_date_key()
    guild_id = interaction.guild_id or 0
    clean_note = (한마디 or "").strip()[:80]
    reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name

    summary = await bot.storage.record_attendance(
        user_id=interaction.user.id,
        guild_id=guild_id,
        date_key=date_key,
        note=clean_note,
    )
    if not summary.get("already_checked"):
        streak_bonus = min(int(summary.get("current_streak", 1)) * 3, 30) if int(summary.get("current_streak", 1)) >= 3 else 0
        await bot.storage.add_rank_pages(
            guild_id=guild_id,
            user_id=interaction.user.id,
            display_name=reader_name,
            delta_pages=30 + streak_bonus,
            source="attendance",
        )
    chapter_title = get_attendance_chapter(int(summary["total_days"]))
    quote = get_attendance_quote(date_key, interaction.user.id)
    solar_term = get_solar_term_info(date_key)

    if HAS_COMPONENTS_V2:
        await interaction.response.defer()
        image_filename: str | None = None
        raw_files: list[tuple[str, bytes]] = []
        if HAS_PIL:
            image_filename = f"attendance_{date_key}.png"
            png_bytes = await asyncio.to_thread(
                render_attendance_stamp_png_bytes,
                summary,
                chapter_title,
                reader_name,
                solar_term,
            )
            raw_files.append((image_filename, png_bytes))

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: AttendanceCollapsibleV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                summary=summary,
                chapter_title=chapter_title,
                quote=quote,
                image_filename=image_filename,
                solar_term=solar_term,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: AttendanceV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                summary=summary,
                chapter_title=chapter_title,
                quote=quote,
                reader_name=reader_name,
                solar_term=solar_term,
            ),
        )
    else:
        embed = build_attendance_embed(summary, chapter_title, quote, expanded=False, solar_term=solar_term)
        view = AttendanceFallbackView(
            storage=bot.storage,
            author_id=interaction.user.id,
            summary=summary,
            chapter_title=chapter_title,
            quote=quote,
        )
        await interaction.response.send_message(embed=embed, view=view)


@bot.tree.command(name="내서재", description="출석·책갈피·랭크와 자주 마주친 아르카나 결을 한 장의 서재 요약표로 펼쳐 봅니다.")
@app_commands.describe(
    대상="서재 요약표를 볼 독자 (비워 두면 본인의 서재를 봅니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다.",
)
async def slash_my_library(
    interaction: discord.Interaction,
    대상: discord.Member | None = None,
    비공개: bool = False,
) -> None:
    target = 대상 or interaction.user
    if target.bot:
        await interaction.response.send_message(
            "봇은 개인 서재를 가지고 있지 않습니다.",
            ephemeral=True,
        )
        return

    guild_id = interaction.guild_id or 0
    date_key = get_kst_date_key()
    reader_name = getattr(target, "display_name", "") or target.name
    is_self = target.id == interaction.user.id
    solar_term = get_solar_term_info(date_key)

    library = await bot.storage.get_library_summary(
        user_id=target.id,
        guild_id=guild_id,
        date_key=date_key,
        display_name=reader_name,
        deck_arcana_by_id=bot.deck_arcana_by_id,
    )
    tier_title = get_rank_tier_title(int(library["rank_profile"]["level"]))
    chapter_title = get_attendance_chapter(max(1, int(library["attendance"]["total_days"])))

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        image_filename: str | None = None
        raw_files: list[tuple[str, bytes]] = []
        if HAS_PIL:
            avatar_bytes: bytes | None = None
            try:
                avatar_bytes = await asyncio.wait_for(
                    target.display_avatar.with_size(256).read(),
                    timeout=3.5,
                )
            except Exception:
                avatar_bytes = None
            image_filename = f"library_{target.id}.png"
            png_bytes = await asyncio.to_thread(
                render_my_library_card_png_bytes,
                library,
                reader_name,
                tier_title,
                chapter_title,
                solar_term,
                avatar_bytes,
            )
            raw_files.append((image_filename, png_bytes))

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: MyLibraryCollapsibleV2View(
                library=library,
                reader_name=reader_name,
                tier_title=tier_title,
                chapter_title=chapter_title,
                solar_term=solar_term,
                is_self=is_self,
                image_filename=image_filename,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: MyLibraryV2View(
                library=library,
                reader_name=reader_name,
                tier_title=tier_title,
                chapter_title=chapter_title,
                solar_term=solar_term,
                is_self=is_self,
                image_filename=image_filename,
            ),
            ephemeral=비공개,
        )
    else:
        embed = build_my_library_embed(
            library,
            reader_name,
            tier_title,
            chapter_title,
            solar_term,
            is_self=is_self,
        )
        files: list[discord.File] = []
        if HAS_PIL:
            avatar_bytes = None
            try:
                avatar_bytes = await asyncio.wait_for(
                    target.display_avatar.with_size(256).read(),
                    timeout=3.5,
                )
            except Exception:
                avatar_bytes = None
            png_bytes = await asyncio.to_thread(
                render_my_library_card_png_bytes,
                library,
                reader_name,
                tier_title,
                chapter_title,
                solar_term,
                avatar_bytes,
            )
            fname = f"library_{target.id}.png"
            files.append(discord.File(io.BytesIO(png_bytes), filename=fname))
            embed.set_image(url=f"attachment://{fname}")
        await interaction.response.send_message(embed=embed, files=files, ephemeral=비공개)


@bot.tree.command(name="랭크", description="서재 랭크 카드(이미지)와 현재 권수·쪽수·다음 칭호·서버 순위를 펼쳐 봅니다.")
@app_commands.describe(
    대상="랭크 카드를 확인할 독자 (비워 두면 본인의 랭크 카드를 봅니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다.",
)
async def slash_rank(
    interaction: discord.Interaction,
    대상: discord.Member | None = None,
    비공개: bool = False,
) -> None:
    target = 대상 or interaction.user
    if target.bot:
        await interaction.response.send_message(
            "봇은 서재 랭크 카드를 보유하지 않습니다.",
            ephemeral=True,
        )
        return

    guild_id = interaction.guild_id or 0
    guild_name = interaction.guild.name if interaction.guild else "개인 서재"
    reader_name = getattr(target, "display_name", "") or target.name
    profile = await bot.storage.get_rank_profile(
        guild_id=guild_id,
        user_id=target.id,
        display_name=reader_name,
    )
    leaderboard = await bot.storage.get_leaderboard(guild_id=guild_id, limit=10)
    solar_term = get_solar_term_info(get_kst_date_key())
    tier_title = get_rank_tier_title(int(profile["level"]))
    next_tier = get_next_rank_tier_info(int(profile["level"]), int(profile["total_pages"]))

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        image_filename: str | None = None
        raw_files: list[tuple[str, bytes]] = []
        if HAS_PIL:
            avatar_bytes: bytes | None = None
            try:
                avatar_bytes = await asyncio.wait_for(
                    target.display_avatar.with_size(256).read(),
                    timeout=3.5,
                )
            except Exception:
                avatar_bytes = None

            image_filename = f"rank_{target.id}.png"
            png_bytes = await asyncio.to_thread(
                render_rank_card_png_bytes,
                profile,
                reader_name,
                tier_title,
                avatar_bytes,
                solar_term,
                next_tier,
            )
            raw_files.append((image_filename, png_bytes))

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: RankCollapsibleV2View(
                storage=bot.storage,
                guild_id=guild_id,
                guild_name=guild_name,
                target_user=target,
                profile=profile,
                reader_name=reader_name,
                leaderboard=leaderboard,
                image_filename=image_filename,
                solar_term=solar_term,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: RankV2View(
                profile=profile,
                reader_name=reader_name,
                leaderboard=leaderboard,
                image_filename=image_filename,
            ),
            ephemeral=비공개,
        )
    else:
        embed = build_rank_embed(profile, reader_name, leaderboard, expanded=True)
        files: list[discord.File] = []
        if HAS_PIL:
            avatar_bytes = None
            try:
                avatar_bytes = await asyncio.wait_for(
                    target.display_avatar.with_size(256).read(),
                    timeout=3.5,
                )
            except Exception:
                avatar_bytes = None
            png_bytes = await asyncio.to_thread(
                render_rank_card_png_bytes,
                profile,
                reader_name,
                tier_title,
                avatar_bytes,
                solar_term,
                next_tier,
            )
            fname = f"rank_{target.id}.png"
            files.append(discord.File(io.BytesIO(png_bytes), filename=fname))
            embed.set_image(url=f"attachment://{fname}")
        await interaction.response.send_message(embed=embed, files=files, ephemeral=비공개)


@bot.tree.command(name="순위", description="이 서재의 독자 순위표를 쪽수·출석·타로·대화 기준으로 펼쳐 봅니다.")
@app_commands.describe(
    정렬="순위표를 정렬할 기준을 고릅니다.",
    비공개="나에게만 조용히 보이게 할지 선택합니다.",
)
@app_commands.choices(
    정렬=[
        app_commands.Choice(name="누적 쪽수순 (기본)", value="pages"),
        app_commands.Choice(name="서재 출석순", value="attendance"),
        app_commands.Choice(name="타로 열람순", value="tarot"),
        app_commands.Choice(name="서재 대화순", value="message"),
    ]
)
async def slash_leaderboard(
    interaction: discord.Interaction,
    정렬: app_commands.Choice[str] | None = None,
    비공개: bool = False,
) -> None:
    sort_by = 정렬.value if 정렬 else "pages"
    guild_id = interaction.guild_id or 0
    guild_name = interaction.guild.name if interaction.guild else "개인 서재"
    reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
    page_data = await bot.storage.get_leaderboard_page(
        guild_id=guild_id,
        sort_by=sort_by,
        page=1,
        per_page=10,
    )
    viewer_profile = await bot.storage.get_rank_profile(
        guild_id=guild_id,
        user_id=interaction.user.id,
        display_name=reader_name,
    )

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: LeaderboardCollapsibleV2View(
                storage=bot.storage,
                guild_id=guild_id,
                guild_name=guild_name,
                entries=page_data["entries"],
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
                sort_by=sort_by,
                page=page_data["page"],
                total_pages_count=page_data["total_pages_count"],
                total_members=page_data["total_members"],
                collapsible_placement=placement,
            ),
            raw_files=[],
            make_button_fallback_view=lambda: LeaderboardFallbackV2View(
                guild_name=guild_name,
                entries=page_data["entries"],
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
            ),
            ephemeral=비공개,
        )
    else:
        embed = discord.Embed(
            title=f"{guild_name} — 여백 서재 순위표 ({LEADERBOARD_SORT_LABELS.get(sort_by, '누적 쪽수순')})",
            description=build_leaderboard_text(
                page_data["entries"],
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
                sort_by=sort_by,
                page=page_data["page"],
                total_pages_count=page_data["total_pages_count"],
                total_members=page_data["total_members"],
            ),
            color=COLOR_UPRIGHT,
        )
        embed.set_footer(text=f"여백 서재 랭크 · {get_kst_date_key()}")
        await interaction.response.send_message(embed=embed, ephemeral=비공개)


@bot.tree.command(name="타로사전", description="78장 서재 도감에서 원하는 카드의 정·역방향 문장과 해설을 찾아봅니다.")
@app_commands.describe(
    검색어="카드 이름(예: 바보, 달, 컵 에이스), 영문명, 코드(M00) 또는 키워드",
    비공개="나에게만 조용히 보이게 할지 선택합니다.",
)
async def slash_tarot_dict(
    interaction: discord.Interaction,
    검색어: str,
    비공개: bool = False,
) -> None:
    card = find_tarot_card(bot.deck, 검색어)
    if not card:
        await interaction.response.send_message(
            f"서재 도감에서 **「{검색어}」** 와 맞는 카드를 찾지 못했습니다.\\n"
            "-# 예시: \`바보\`, \`달\`, \`별\`, \`컵 에이스\`, \`소드 3\`, \`M00\` 또는 키워드(\`위로\`, \`시작\`)로 검색해 보세요.",
            ephemeral=True,
        )
        return

    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=비공개)
        raw_files: list[tuple[str, bytes]] = []
        up_fname: str | None = None
        rev_fname: str | None = None
        if HAS_PIL:
            up_fname = f"dict_{card['code']}_up.png"
            rev_fname = f"dict_{card['code']}_rev.png"
            up_png, rev_png = await asyncio.gather(
                asyncio.to_thread(render_card_png_bytes, card, False, "서재 도감 · 정방향"),
                asyncio.to_thread(render_card_png_bytes, card, True, "서재 도감 · 역방향"),
            )
            raw_files.append((up_fname, up_png))
            raw_files.append((rev_fname, rev_png))

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: TarotDictCollapsibleV2View(
                card=card,
                upright_filename=up_fname,
                reversed_filename=rev_fname,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: TarotDictV2View(
                card=card,
                upright_filename=up_fname,
                reversed_filename=rev_fname,
            ),
            ephemeral=비공개,
        )
    else:
        embed = build_tarot_dict_embed(card)
        files: list[discord.File] = []
        if HAS_PIL:
            up_png = await asyncio.to_thread(
                render_card_png_bytes,
                card,
                False,
                "서재 도감 · 정방향",
            )
            up_fname = f"dict_{card['code']}_up.png"
            files.append(discord.File(io.BytesIO(up_png), filename=up_fname))
            embed.set_image(url=f"attachment://{up_fname}")
        await interaction.response.send_message(embed=embed, files=files, ephemeral=비공개)


@slash_tarot_dict.autocomplete("검색어")
async def slash_tarot_dict_autocomplete(
    interaction: discord.Interaction,
    current: str,
) -> list[app_commands.Choice[str]]:
    matches = search_tarot_cards(bot.deck, current, limit=25)
    choices: list[app_commands.Choice[str]] = []
    for card in matches:
        label = f"[{card['code']}] {card['numeral']}. {card['nameKr']} ({card['nameEn']}) · {card['arcanaLabel']}"
        choices.append(app_commands.Choice(name=label[:100], value=str(card["code"])))
    return choices


def build_help_embed(deck_count: int, is_owner: bool = False) -> discord.Embed:
    embed = discord.Embed(
        title="여백 (Yeobaek) — 이용 안내",
        description=(
            "오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\\n"
            "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
        ),
        color=COLOR_UPRIGHT,
    )
    embed.add_field(
        name="슬래시 명령어",
        value=(
            "• \`/오늘의카드\` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\\n"
            "• \`/세장뽑기\` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\\n"
            "• \`/타로사전\` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\\n"
            "• \`/출석\` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\\n"
            "• \`/내서재\` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\\n"
            "• \`/랭크\` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\\n"
            "• \`/순위\` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\\n"
            "• \`/책갈피\` — 저장해 둔 카드와 한 줄 기록 열람 · 수정 · 삭제\\n"
            "• \`/도움말\` — 명령어와 이용 안내 다시 보기"
        ),
        inline=False,
    )
    embed.add_field(
        name="이용 팁",
        value=(
            "• 카드 아래 접기 영역에서 카드를 직접 뒤집어 **이름·문장·이미지**와 **해설**을 펼쳐 볼 수 있습니다.\\n"
            "• \`/오늘의카드\` · \`/세장뽑기\` 에서 \`고민\` 을 적거나 **깊은 문학 해설 읽기** 버튼을 누르면 여백의 맞춤 산문 해설을 받아 볼 수 있습니다.\\n"
            "• \`/타로사전\` 으로 궁금한 카드의 이름·영문·코드·키워드를 입력해 78장 도감을 바로 찾아보세요.\\n"
            "• \`/출석\` 으로 하루 한 번 24절기 계절 도장을 찍고, \`/내서재\` · \`/랭크\` 에서 나의 서재 기록을 확인해 보세요."
        ),
        inline=False,
    )
    if is_owner:
        embed.add_field(
            name="봇주 전용 관리 명령어",
            value=(
                "• \`!버전\` — GitHub 동기화 상태와 반영된 버전 목록 확인\\n"
                "• \`!여백\` — GitHub 최신 버전 수동 반영 및 안전 재시작"
            ),
            inline=False,
        )
    embed.set_footer(text=f"여백 · 총 {deck_count}장 문학 타로 덱 · {get_kst_date_key()}")
    return embed


@bot.tree.command(name="도움말", description="여백 타로 봇의 명령어와 이용 방법을 조용히 안내합니다.")
async def slash_help(interaction: discord.Interaction) -> None:
    is_owner = await bot.check_is_bot_owner(interaction.user)
    if HAS_COMPONENTS_V2:
        await interaction.response.defer(ephemeral=True)
        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: HelpCollapsibleV2View(
                deck_count=len(bot.deck),
                is_owner=is_owner,
                collapsible_placement=placement,
            ),
            raw_files=[],
            make_button_fallback_view=lambda: HelpFallbackV2View(
                deck_count=len(bot.deck),
                is_owner=is_owner,
            ),
            ephemeral=True,
        )
    else:
        embed = build_help_embed(deck_count=len(bot.deck), is_owner=is_owner)
        await interaction.response.send_message(embed=embed, ephemeral=True)


@bot.command(name="버전")
async def prefix_version(ctx: commands.Context) -> None:
    if not await bot.check_is_bot_owner(ctx.author):
        await ctx.reply("이 명령어는 봇주만 사용할 수 있습니다.", mention_author=False)
        return

    async with ctx.typing():
        report = await get_version_report(BASE_DIR)

    if not report["is_git_repo"]:
        embed = discord.Embed(
            title="여백 버전 및 GitHub 동기화 상태",
            description=(
                "현재 폴더가 Git 저장소로 연결되어 있지 않습니다.\\n"
                "우분투 서버에서 \`git init && git remote add origin <GitHub주소>\` 로 연결하면 "
                "\`!버전\` 과 \`!여백\` 을 바로 사용하실 수 있습니다."
            ),
            color=COLOR_SYNC_WARN,
        )
        embed.add_field(
            name="24시간 구동 상태",
            value=f"가동 시간: \`{format_uptime(bot.started_at)}\` · 내장 덱: \`{len(bot.deck)}장\`",
            inline=False,
        )
        await ctx.reply(embed=embed, mention_author=False)
        return

    sync_state = report["sync_status"]
    is_synced = sync_state == "synced"
    embed = discord.Embed(
        title="여백 GitHub 버전 목록 및 동기화 상태",
        description=f"**동기화 여부:** {report['sync_label']}",
        color=COLOR_SYNC_OK if is_synced else COLOR_SYNC_WARN,
    )

    current_tag_text = f" · 태그 \`{report['current_tag']}\`" if report["current_tag"] else ""
    embed.add_field(
        name="현재 반영된 버전",
        value=(
            f"브랜치: \`{report['branch']}\` · 커밋 \`{report['local_hash']}\`{current_tag_text}\\n"
            f"{report['local_subject']} ({report['local_date']})"
        ),
        inline=False,
    )

    if report["remote_url"]:
        embed.add_field(
            name="연결된 GitHub 저장소",
            value=f"\`{report['remote_url']}\` (원격 최신: \`{report['remote_hash'] or '확인 불가'}\`)",
            inline=False,
        )

    if report["applied_versions"]:
        version_lines = "\\n".join(report["applied_versions"])
    else:
        version_lines = "_기록된 버전 이력이 없습니다._"

    embed.add_field(
        name=report["applied_versions_title"],
        value=version_lines[:1000],
        inline=False,
    )

    if report["pending_commits"]:
        pending_text = "\\n".join(report["pending_commits"])
        embed.add_field(
            name=f"미반영 원격 커밋 ({report['behind']}건) — !여백 으로 반영",
            value=pending_text[:1000],
            inline=False,
        )

    if os.getenv("INVOCATION_ID"):
        runtime_mode = "systemd 24시간 서비스"
    elif os.getenv("YEOBAEK_WATCHDOG"):
        runtime_mode = "백그라운드 24시간 구동"
    else:
        runtime_mode = "수동 실행"
    embed.set_footer(
        text=(
            f"가동 시간: {format_uptime(bot.started_at)} · 실행 방식: {runtime_mode} · "
            f"V2 {'ON' if HAS_COMPONENTS_V2 else 'OFF'} · 이미지 {'ON' if HAS_PIL else 'OFF'}"
        )
    )
    await ctx.reply(embed=embed, mention_author=False)


@bot.command(name="여백")
async def prefix_update(ctx: commands.Context) -> None:
    if not await bot.check_is_bot_owner(ctx.author):
        await ctx.reply("이 명령어는 봇주만 사용할 수 있습니다.", mention_author=False)
        return

    status_msg = await ctx.reply("GitHub 원격 저장소의 변경 사항과 패키지를 확인하는 중입니다...", mention_author=False)
    needs_pkg_repair = (not HAS_COMPONENTS_V2) or (not HAS_PIL)
    result = await perform_manual_update(BASE_DIR, sys.executable, force_pip=needs_pkg_repair)

    if not result["ok"]:
        embed = discord.Embed(
            title="수동 업데이트를 진행할 수 없습니다",
            description=result["message"],
            color=COLOR_SYNC_WARN,
        )
        await status_msg.edit(content=None, embed=embed)
        return

    if not result["updated"]:
        embed = discord.Embed(
            title="이미 최신 버전입니다",
            description=(
                f"현재 버전 \`{result['new_version']}\` 이 GitHub 원격 저장소와 완전히 동기화되어 있습니다.\\n"
                "재시작 없이 24시간 구동을 계속 유지합니다."
            ),
            color=COLOR_SYNC_OK,
        )
        await status_msg.edit(content=None, embed=embed)
        return

    applied_summary = "\\n".join(result["pulled_commits"]) if result["pulled_commits"] else "패키지 및 환경 동기화가 반영되었습니다."
    pip_note = "\\n· \`requirements.txt\` 패키지 자동 업그레이드/동기화 완료" if result["pip_updated"] else ""

    embed = discord.Embed(
        title="GitHub 업데이트 반영 완료 — 잠시 후 재시작합니다",
        description=(
            f"이전 \`{result['old_hash']}\` → 최신 \`{result['new_version']}\`{pip_note}\\n\\n"
            f"**새로 반영된 변경 목록**\\n{applied_summary[:900]}"
        ),
        color=COLOR_SYNC_OK,
    )
    embed.set_footer(text="약 5초 안에 새 버전으로 자동 복귀합니다.")
    await status_msg.edit(content=None, embed=embed)

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    RESTART_NOTICE_PATH.write_text(
        json.dumps(
            {
                "channel_id": ctx.channel.id,
                "version_label": result["new_version"],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    await asyncio.sleep(1.5)
    if os.getenv("INVOCATION_ID") or os.getenv("YEOBAEK_WATCHDOG"):
        # systemd 또는 watchdog.sh 가 프로세스 종료를 감지해 약 5초 내 새 코드로 자동 재기동합니다.
        await bot.close()
        os._exit(0)
    else:
        await bot.close()
        os.execv(sys.executable, [sys.executable, str(BASE_DIR / "bot.py")])


def main() -> None:
    token = os.getenv("DISCORD_TOKEN", "").strip()
    if not token:
        raise SystemExit(
            "[오류] .env 파일에서 DISCORD_TOKEN 을 찾을 수 없습니다.\\n"
            "기존 .env 파일에 DISCORD_TOKEN=발급받은토큰 형식으로 들어 있는지 확인해 주세요."
        )
    bot.run(token)


if __name__ == "__main__":
    main()
`;

export const STORAGE_PY_CONTENT = `"""
여백 (Yeobaek) — 비동기 SQLite 책갈피 저장소
별도 데이터베이스 서버 없이 우분투 로컬에서 안전하게 사용자별 책갈피를 보관합니다.
"""

from __future__ import annotations

import datetime
import json
from pathlib import Path
from typing import Any

import aiosqlite

KST = datetime.timezone(datetime.timedelta(hours=9))


class BookmarkStorage:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path

    async def init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        async with aiosqlite.connect(self.db_path) as db:
            await db.execute(
                """
                CREATE TABLE IF NOT EXISTS bookmarks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    spread_type TEXT NOT NULL,
                    cards_json TEXT NOT NULL,
                    memo TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                )
                """
            )
            await db.execute(
                "CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks (user_id, id DESC)"
            )
            await db.execute(
                """
                CREATE TABLE IF NOT EXISTS attendances (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    guild_id INTEGER NOT NULL DEFAULT 0,
                    date_key TEXT NOT NULL,
                    checked_at TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    UNIQUE(user_id, date_key)
                )
                """
            )
            await db.execute(
                "CREATE INDEX IF NOT EXISTS idx_attendances_user_date ON attendances (user_id, date_key DESC)"
            )
            await db.execute(
                "CREATE INDEX IF NOT EXISTS idx_attendances_guild_date ON attendances (guild_id, date_key, id ASC)"
            )
            await db.execute(
                """
                CREATE TABLE IF NOT EXISTS user_ranks (
                    guild_id INTEGER NOT NULL,
                    user_id INTEGER NOT NULL,
                    display_name TEXT NOT NULL DEFAULT '',
                    total_pages INTEGER NOT NULL DEFAULT 0,
                    message_count INTEGER NOT NULL DEFAULT 0,
                    attendance_count INTEGER NOT NULL DEFAULT 0,
                    tarot_count INTEGER NOT NULL DEFAULT 0,
                    bookmark_count INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (guild_id, user_id)
                )
                """
            )
            await db.execute(
                "CREATE INDEX IF NOT EXISTS idx_user_ranks_board ON user_ranks (guild_id, total_pages DESC, user_id ASC)"
            )
            await db.execute(
                """
                CREATE TABLE IF NOT EXISTS user_arcana_stats (
                    user_id INTEGER NOT NULL,
                    arcana TEXT NOT NULL,
                    draw_count INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (user_id, arcana)
                )
                """
            )
            await db.commit()

    async def add_bookmark(
        self,
        user_id: int,
        spread_type: str,
        cards: list[dict[str, Any]],
        memo: str,
    ) -> int:
        created_at = datetime.datetime.now(KST).strftime("%Y-%m-%d %H:%M KST")
        cards_json = json.dumps(cards, ensure_ascii=False)
        async with aiosqlite.connect(self.db_path) as db:
            cursor = await db.execute(
                """
                INSERT INTO bookmarks (user_id, spread_type, cards_json, memo, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (user_id, spread_type, cards_json, memo, created_at),
            )
            await db.commit()
            return int(cursor.lastrowid or 0)

    async def list_bookmarks(
        self,
        user_id: int,
        spread_filter: str = "all",
    ) -> list[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            if spread_filter in ("daily", "three"):
                cursor = await db.execute(
                    """
                    SELECT id, spread_type, cards_json, memo, created_at
                    FROM bookmarks
                    WHERE user_id = ? AND spread_type = ?
                    ORDER BY id DESC
                    LIMIT 100
                    """,
                    (user_id, spread_filter),
                )
            else:
                cursor = await db.execute(
                    """
                    SELECT id, spread_type, cards_json, memo, created_at
                    FROM bookmarks
                    WHERE user_id = ?
                    ORDER BY id DESC
                    LIMIT 100
                    """,
                    (user_id,),
                )
            rows = await cursor.fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            results.append(
                {
                    "id": row["id"],
                    "spread_type": row["spread_type"],
                    "cards": json.loads(row["cards_json"]),
                    "memo": row["memo"],
                    "created_at": row["created_at"],
                }
            )
        return results

    async def update_memo(self, user_id: int, bookmark_id: int, memo: str) -> bool:
        async with aiosqlite.connect(self.db_path) as db:
            cursor = await db.execute(
                """
                UPDATE bookmarks
                SET memo = ?
                WHERE id = ? AND user_id = ?
                """,
                (memo, bookmark_id, user_id),
            )
            await db.commit()
            return cursor.rowcount > 0

    async def delete_bookmark(self, user_id: int, bookmark_id: int) -> bool:
        async with aiosqlite.connect(self.db_path) as db:
            cursor = await db.execute(
                """
                DELETE FROM bookmarks
                WHERE id = ? AND user_id = ?
                """,
                (bookmark_id, user_id),
            )
            await db.commit()
            return cursor.rowcount > 0

    @staticmethod
    def _compute_streaks(date_keys: list[str], today_key: str) -> tuple[int, int]:
        parsed_dates: list[datetime.date] = []
        for raw in sorted(set(date_keys)):
            try:
                parsed_dates.append(datetime.date.fromisoformat(raw))
            except ValueError:
                continue
        if not parsed_dates:
            return 0, 0

        longest = 1
        run = 1
        for idx in range(1, len(parsed_dates)):
            if (parsed_dates[idx] - parsed_dates[idx - 1]).days == 1:
                run += 1
                if run > longest:
                    longest = run
            else:
                run = 1

        date_set = set(parsed_dates)
        try:
            cursor_day = datetime.date.fromisoformat(today_key)
        except ValueError:
            cursor_day = parsed_dates[-1]

        current = 0
        while cursor_day in date_set:
            current += 1
            cursor_day -= datetime.timedelta(days=1)

        return current, longest

    async def record_attendance(
        self,
        user_id: int,
        guild_id: int,
        date_key: str,
        note: str = "",
    ) -> dict[str, Any]:
        checked_at = datetime.datetime.now(KST).strftime("%Y-%m-%d %H:%M KST")
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                "SELECT id, note FROM attendances WHERE user_id = ? AND date_key = ?",
                (user_id, date_key),
            )
            existing = await cursor.fetchone()
            if existing is None:
                await db.execute(
                    """
                    INSERT INTO attendances (user_id, guild_id, date_key, checked_at, note)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (user_id, guild_id, date_key, checked_at, note),
                )
                already_checked = False
            else:
                already_checked = True
                if note:
                    await db.execute(
                        "UPDATE attendances SET note = ? WHERE user_id = ? AND date_key = ?",
                        (note, user_id, date_key),
                    )
            await db.commit()

        return await self.get_attendance_summary(
            user_id=user_id,
            guild_id=guild_id,
            date_key=date_key,
            already_checked=already_checked,
        )

    async def update_attendance_note(self, user_id: int, date_key: str, note: str) -> bool:
        async with aiosqlite.connect(self.db_path) as db:
            cursor = await db.execute(
                """
                UPDATE attendances
                SET note = ?
                WHERE user_id = ? AND date_key = ?
                """,
                (note, user_id, date_key),
            )
            await db.commit()
            return cursor.rowcount > 0

    async def get_attendance_summary(
        self,
        user_id: int,
        guild_id: int,
        date_key: str,
        *,
        already_checked: bool = False,
    ) -> dict[str, Any]:
        weekdays_kr = ["월", "화", "수", "목", "금", "토", "일"]
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                """
                SELECT date_key, checked_at, note
                FROM attendances
                WHERE user_id = ?
                ORDER BY date_key ASC
                """,
                (user_id,),
            )
            rows = await cursor.fetchall()

            guild_today_count = 0
            guild_today_visitors: list[dict[str, Any]] = []
            if guild_id > 0:
                cnt_cur = await db.execute(
                    "SELECT COUNT(*) AS cnt FROM attendances WHERE guild_id = ? AND date_key = ?",
                    (guild_id, date_key),
                )
                cnt_row = await cnt_cur.fetchone()
                guild_today_count = int(cnt_row["cnt"]) if cnt_row else 0

                vis_cur = await db.execute(
                    """
                    SELECT user_id, checked_at, note
                    FROM attendances
                    WHERE guild_id = ? AND date_key = ?
                    ORDER BY id ASC
                    LIMIT 10
                    """,
                    (guild_id, date_key),
                )
                for v in await vis_cur.fetchall():
                    guild_today_visitors.append(
                        {
                            "user_id": v["user_id"],
                            "checked_at": v["checked_at"],
                            "note": v["note"],
                        }
                    )

        date_keys = [row["date_key"] for row in rows]
        date_key_set = set(date_keys)
        current_streak, longest_streak = self._compute_streaks(date_keys, date_key)

        month_prefix = date_key[:7]
        month_days = sum(1 for dk in date_keys if dk.startswith(month_prefix))
        first_date = date_keys[0] if date_keys else date_key

        today_note = ""
        today_checked_at = ""
        for row in rows:
            if row["date_key"] == date_key:
                today_note = row["note"]
                today_checked_at = row["checked_at"]
                break

        try:
            today_dt = datetime.date.fromisoformat(date_key)
        except ValueError:
            today_dt = datetime.datetime.now(KST).date()

        recent_7_days: list[dict[str, Any]] = []
        for offset in range(6, -1, -1):
            day = today_dt - datetime.timedelta(days=offset)
            dk = day.isoformat()
            recent_7_days.append(
                {
                    "date_key": dk,
                    "short_date": day.strftime("%m.%d"),
                    "weekday": weekdays_kr[day.weekday()],
                    "checked": dk in date_key_set,
                }
            )

        recent_entries = [
            {
                "date_key": row["date_key"],
                "checked_at": row["checked_at"],
                "note": row["note"],
            }
            for row in reversed(rows[-7:])
        ]

        return {
            "already_checked": already_checked,
            "date_key": date_key,
            "today_checked_at": today_checked_at,
            "today_note": today_note,
            "total_days": len(date_keys),
            "current_streak": current_streak,
            "longest_streak": longest_streak,
            "month_days": month_days,
            "first_date": first_date,
            "recent_7_days": recent_7_days,
            "recent_entries": recent_entries,
            "guild_today_count": guild_today_count,
            "guild_today_visitors": guild_today_visitors,
        }

    @staticmethod
    def _pages_for_next_level(level: int) -> int:
        return 100 + max(0, level - 1) * 60

    @classmethod
    def compute_level_progress(cls, total_pages: int) -> tuple[int, int, int, int]:
        remaining = max(0, int(total_pages))
        level = 1
        while True:
            needed = cls._pages_for_next_level(level)
            if remaining < needed:
                pct = int(round((remaining / needed) * 100)) if needed > 0 else 0
                return level, remaining, needed, pct
            remaining -= needed
            level += 1

    async def add_rank_pages(
        self,
        guild_id: int,
        user_id: int,
        display_name: str,
        delta_pages: int,
        source: str = "message",
    ) -> dict[str, Any]:
        now_str = datetime.datetime.now(KST).strftime("%Y-%m-%d %H:%M KST")
        inc_msg = 1 if source == "message" else 0
        inc_att = 1 if source == "attendance" else 0
        inc_tarot = 1 if source == "tarot" else 0
        inc_bm = 1 if source == "bookmark" else 0
        safe_pages = max(0, int(delta_pages))

        async with aiosqlite.connect(self.db_path) as db:
            prev_cur = await db.execute(
                "SELECT total_pages FROM user_ranks WHERE guild_id = ? AND user_id = ?",
                (guild_id, user_id),
            )
            prev_row = await prev_cur.fetchone()
            prev_total = int(prev_row[0]) if prev_row else 0
            old_level = self.compute_level_progress(prev_total)[0]

            await db.execute(
                """
                INSERT INTO user_ranks (
                    guild_id, user_id, display_name, total_pages,
                    message_count, attendance_count, tarot_count, bookmark_count, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(guild_id, user_id) DO UPDATE SET
                    display_name = excluded.display_name,
                    total_pages = user_ranks.total_pages + excluded.total_pages,
                    message_count = user_ranks.message_count + excluded.message_count,
                    attendance_count = user_ranks.attendance_count + excluded.attendance_count,
                    tarot_count = user_ranks.tarot_count + excluded.tarot_count,
                    bookmark_count = user_ranks.bookmark_count + excluded.bookmark_count,
                    updated_at = excluded.updated_at
                """,
                (
                    guild_id,
                    user_id,
                    display_name[:40],
                    safe_pages,
                    inc_msg,
                    inc_att,
                    inc_tarot,
                    inc_bm,
                    now_str,
                ),
            )
            await db.commit()

        profile = await self.get_rank_profile(guild_id, user_id, display_name=display_name)
        new_level = int(profile["level"])
        profile["old_level"] = old_level
        profile["new_level"] = new_level
        profile["leveled_up"] = bool(prev_row is not None and new_level > old_level) or (
            prev_row is None and new_level > 1
        )
        return profile

    async def get_rank_profile(
        self,
        guild_id: int,
        user_id: int,
        display_name: str = "",
    ) -> dict[str, Any]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cur = await db.execute(
                """
                SELECT display_name, total_pages, message_count, attendance_count, tarot_count, bookmark_count, updated_at
                FROM user_ranks
                WHERE guild_id = ? AND user_id = ?
                """,
                (guild_id, user_id),
            )
            row = await cur.fetchone()

            if row is not None:
                total_pages = int(row["total_pages"])
                message_count = int(row["message_count"])
                attendance_count = int(row["attendance_count"])
                tarot_count = int(row["tarot_count"])
                bookmark_count = int(row["bookmark_count"])
                saved_name = row["display_name"] or display_name
            else:
                total_pages = 0
                message_count = 0
                attendance_count = 0
                tarot_count = 0
                bookmark_count = 0
                saved_name = display_name

            total_cur = await db.execute(
                "SELECT COUNT(*) AS cnt FROM user_ranks WHERE guild_id = ?",
                (guild_id,),
            )
            total_row = await total_cur.fetchone()
            total_members = int(total_row["cnt"]) if total_row else 0

            pages_to_next_rank = 0
            if row is not None:
                rank_cur = await db.execute(
                    """
                    SELECT COUNT(*) AS ahead
                    FROM user_ranks
                    WHERE guild_id = ?
                      AND (total_pages > ? OR (total_pages = ? AND user_id < ?))
                    """,
                    (guild_id, total_pages, total_pages, user_id),
                )
                rank_row = await rank_cur.fetchone()
                rank_position = (int(rank_row["ahead"]) if rank_row else 0) + 1

                if rank_position > 1:
                    ahead_cur = await db.execute(
                        """
                        SELECT total_pages
                        FROM user_ranks
                        WHERE guild_id = ?
                          AND (total_pages > ? OR (total_pages = ? AND user_id < ?))
                        ORDER BY total_pages ASC, user_id DESC
                        LIMIT 1
                        """,
                        (guild_id, total_pages, total_pages, user_id),
                    )
                    ahead_row = await ahead_cur.fetchone()
                    if ahead_row is not None:
                        ahead_pages = int(ahead_row["total_pages"])
                        pages_to_next_rank = max(1, ahead_pages - total_pages)
            else:
                rank_position = total_members + 1
                total_members = max(total_members, 1)
                if total_members > 0:
                    min_cur = await db.execute(
                        "SELECT MIN(total_pages) AS min_p FROM user_ranks WHERE guild_id = ?",
                        (guild_id,),
                    )
                    min_row = await min_cur.fetchone()
                    if min_row is not None and min_row["min_p"] is not None:
                        pages_to_next_rank = max(1, int(min_row["min_p"]) - total_pages)

        level, current_pages, needed_pages, progress_pct = self.compute_level_progress(total_pages)
        return {
            "guild_id": guild_id,
            "user_id": user_id,
            "display_name": saved_name,
            "total_pages": total_pages,
            "level": level,
            "current_pages": current_pages,
            "needed_pages": needed_pages,
            "progress_pct": progress_pct,
            "rank_position": rank_position,
            "total_members": total_members,
            "pages_to_next_rank": pages_to_next_rank,
            "message_count": message_count,
            "attendance_count": attendance_count,
            "tarot_count": tarot_count,
            "bookmark_count": bookmark_count,
        }

    async def get_leaderboard(self, guild_id: int, limit: int = 10) -> list[dict[str, Any]]:
        page_data = await self.get_leaderboard_page(
            guild_id=guild_id,
            sort_by="pages",
            page=1,
            per_page=max(1, int(limit)),
        )
        return page_data["entries"]

    async def get_leaderboard_page(
        self,
        guild_id: int,
        sort_by: str = "pages",
        page: int = 1,
        per_page: int = 10,
    ) -> dict[str, Any]:
        order_map = {
            "pages": "total_pages DESC, user_id ASC",
            "attendance": "attendance_count DESC, total_pages DESC, user_id ASC",
            "tarot": "tarot_count DESC, total_pages DESC, user_id ASC",
            "message": "message_count DESC, total_pages DESC, user_id ASC",
        }
        safe_sort = sort_by if sort_by in order_map else "pages"
        order_clause = order_map[safe_sort]
        safe_per_page = max(1, min(20, int(per_page)))

        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cnt_cur = await db.execute(
                "SELECT COUNT(*) AS cnt FROM user_ranks WHERE guild_id = ?",
                (guild_id,),
            )
            cnt_row = await cnt_cur.fetchone()
            total_members = int(cnt_row["cnt"]) if cnt_row else 0
            total_pages_count = max(1, (total_members + safe_per_page - 1) // safe_per_page)
            safe_page = max(1, min(int(page), total_pages_count))
            offset = (safe_page - 1) * safe_per_page

            cur = await db.execute(
                f"""
                SELECT user_id, display_name, total_pages, message_count, attendance_count, tarot_count, bookmark_count
                FROM user_ranks
                WHERE guild_id = ?
                ORDER BY {order_clause}
                LIMIT ? OFFSET ?
                """,
                (guild_id, safe_per_page, offset),
            )
            rows = await cur.fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            total_pages = int(row["total_pages"])
            level, current_pages, needed_pages, progress_pct = self.compute_level_progress(total_pages)
            results.append(
                {
                    "user_id": int(row["user_id"]),
                    "display_name": row["display_name"],
                    "total_pages": total_pages,
                    "level": level,
                    "current_pages": current_pages,
                    "needed_pages": needed_pages,
                    "progress_pct": progress_pct,
                    "message_count": int(row["message_count"]),
                    "attendance_count": int(row["attendance_count"]),
                    "tarot_count": int(row["tarot_count"]),
                    "bookmark_count": int(row["bookmark_count"]),
                }
            )
        return {
            "entries": results,
            "page": safe_page,
            "total_pages_count": total_pages_count,
            "total_members": total_members,
            "sort_by": safe_sort,
        }

    async def record_arcana_draws(self, user_id: int, arcanas: list[str]) -> None:
        valid = [a for a in arcanas if a in ("major", "wands", "cups", "swords", "pentacles")]
        if not valid:
            return
        now_str = datetime.datetime.now(KST).strftime("%Y-%m-%d %H:%M KST")
        counts: dict[str, int] = {}
        for arc in valid:
            counts[arc] = counts.get(arc, 0) + 1

        async with aiosqlite.connect(self.db_path) as db:
            for arc, inc in counts.items():
                await db.execute(
                    """
                    INSERT INTO user_arcana_stats (user_id, arcana, draw_count, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(user_id, arcana) DO UPDATE SET
                        draw_count = user_arcana_stats.draw_count + excluded.draw_count,
                        updated_at = excluded.updated_at
                    """,
                    (user_id, arc, inc, now_str),
                )
            await db.commit()

    async def get_library_summary(
        self,
        user_id: int,
        guild_id: int,
        date_key: str,
        display_name: str,
        deck_arcana_by_id: dict[int, str],
    ) -> dict[str, Any]:
        rank_profile = await self.get_rank_profile(
            guild_id=guild_id,
            user_id=user_id,
            display_name=display_name,
        )
        attendance = await self.get_attendance_summary(
            user_id=user_id,
            guild_id=guild_id,
            date_key=date_key,
            already_checked=False,
        )

        arcana_counts: dict[str, int] = {
            "major": 0,
            "wands": 0,
            "cups": 0,
            "swords": 0,
            "pentacles": 0,
        }
        latest_bookmark: dict[str, Any] | None = None
        bookmark_count = 0

        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            bm_cnt_cur = await db.execute(
                "SELECT COUNT(*) AS cnt FROM bookmarks WHERE user_id = ?",
                (user_id,),
            )
            bm_cnt_row = await bm_cnt_cur.fetchone()
            bookmark_count = int(bm_cnt_row["cnt"]) if bm_cnt_row else 0

            bm_latest_cur = await db.execute(
                """
                SELECT id, spread_type, cards_json, memo, created_at
                FROM bookmarks
                WHERE user_id = ?
                ORDER BY id DESC
                LIMIT 1
                """,
                (user_id,),
            )
            bm_latest_row = await bm_latest_cur.fetchone()
            if bm_latest_row is not None:
                try:
                    latest_cards = json.loads(bm_latest_row["cards_json"])
                except Exception:
                    latest_cards = []
                latest_bookmark = {
                    "id": bm_latest_row["id"],
                    "spread_type": bm_latest_row["spread_type"],
                    "cards": latest_cards,
                    "memo": bm_latest_row["memo"],
                    "created_at": bm_latest_row["created_at"],
                }

            arc_cur = await db.execute(
                "SELECT arcana, draw_count FROM user_arcana_stats WHERE user_id = ?",
                (user_id,),
            )
            for row in await arc_cur.fetchall():
                arc = str(row["arcana"])
                if arc in arcana_counts:
                    arcana_counts[arc] = int(row["draw_count"])

            # 기존 이용자의 저장된 책갈피가 있고 아직 아르카나 통계가 비어 있다면 책갈피 기반으로 보완
            if sum(arcana_counts.values()) == 0 and bookmark_count > 0:
                bm_all_cur = await db.execute(
                    "SELECT cards_json FROM bookmarks WHERE user_id = ? ORDER BY id DESC LIMIT 100",
                    (user_id,),
                )
                for row in await bm_all_cur.fetchall():
                    try:
                        cards = json.loads(row["cards_json"])
                    except Exception:
                        continue
                    for item in cards:
                        cid = item.get("card_id")
                        if isinstance(cid, int) and cid in deck_arcana_by_id:
                            arc = deck_arcana_by_id[cid]
                            if arc in arcana_counts:
                                arcana_counts[arc] += 1

        total_arcana_draws = sum(arcana_counts.values())
        dominant_arcana: str | None = None
        if total_arcana_draws > 0:
            dominant_arcana = max(
                ("major", "wands", "cups", "swords", "pentacles"),
                key=lambda key: arcana_counts[key],
            )

        return {
            "rank_profile": rank_profile,
            "attendance": attendance,
            "bookmark_count": bookmark_count,
            "latest_bookmark": latest_bookmark,
            "arcana_counts": arcana_counts,
            "total_arcana_draws": total_arcana_draws,
            "dominant_arcana": dominant_arcana,
        }
`;

export const GIT_MANAGER_PY_CONTENT = `"""
여백 (Yeobaek) — 봇주 전용 GitHub 버전 조회(!버전) 및 수동 업데이트(!여백) 모듈
모든 Git 명령은 비동기 서브프로세스로 안전하게 실행하며 .env 와 data/ 를 건드리지 않습니다.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any


async def _run_cmd(args: list[str], cwd: Path) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=str(cwd),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout_bytes, stderr_bytes = await proc.communicate()
    stdout = stdout_bytes.decode("utf-8", errors="replace").strip()
    stderr = stderr_bytes.decode("utf-8", errors="replace").strip()
    return proc.returncode or 0, stdout, stderr


def _sanitize_remote_url(raw: str) -> str:
    # 토큰이 포함된 HTTPS 원격 URL일 경우 민감 정보를 마스킹합니다.
    if "@" in raw and raw.startswith("https://"):
        after_at = raw.split("@", 1)[1]
        return f"https://{after_at}"
    return raw


async def get_version_report(repo_dir: Path) -> dict[str, Any]:
    code, inside, _ = await _run_cmd(["git", "rev-parse", "--is-inside-work-tree"], repo_dir)
    if code != 0 or inside != "true":
        return {"is_git_repo": False}

    _, branch, _ = await _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], repo_dir)
    _, remote_url_raw, _ = await _run_cmd(["git", "remote", "get-url", "origin"], repo_dir)
    remote_url = _sanitize_remote_url(remote_url_raw) if remote_url_raw else ""

    # 원격 최신 상태 및 태그 조회 (로컬 파일 변경 없음)
    fetch_ok = False
    if remote_url:
        f_code, _, _ = await _run_cmd(["git", "fetch", "origin", "--tags", "--prune"], repo_dir)
        fetch_ok = f_code == 0

    _, local_hash, _ = await _run_cmd(["git", "rev-parse", "--short", "HEAD"], repo_dir)
    _, local_subject, _ = await _run_cmd(["git", "log", "-1", "--format=%s"], repo_dir)
    _, local_date, _ = await _run_cmd(["git", "log", "-1", "--format=%cs"], repo_dir)
    _, current_tag, _ = await _run_cmd(["git", "describe", "--tags", "--exact-match"], repo_dir)
    _, dirty_out, _ = await _run_cmd(["git", "status", "--porcelain", "--untracked-files=no"], repo_dir)
    is_dirty = bool(dirty_out.strip())

    remote_ref = f"origin/{branch}"
    r_code, remote_hash, _ = await _run_cmd(["git", "rev-parse", "--short", remote_ref], repo_dir)
    has_remote_branch = r_code == 0 and bool(remote_hash)

    ahead = 0
    behind = 0
    pending_commits: list[str] = []

    if has_remote_branch:
        c_code, counts, _ = await _run_cmd(
            ["git", "rev-list", "--left-right", "--count", f"HEAD...{remote_ref}"],
            repo_dir,
        )
        if c_code == 0 and counts:
            parts = counts.split()
            if len(parts) == 2:
                ahead = int(parts[0])
                behind = int(parts[1])

        if behind > 0:
            _, pending_raw, _ = await _run_cmd(
                ["git", "log", f"HEAD..{remote_ref}", "--format=\`%h\` · %cs · %s", "-n", "5"],
                repo_dir,
            )
            if pending_raw:
                pending_commits = [f"· {line}" for line in pending_raw.splitlines()]

    # 반영된 GitHub 태그 목록(없으면 최근 커밋 버전 목록)
    _, tags_raw, _ = await _run_cmd(
        [
            "git",
            "tag",
            "--merged",
            "HEAD",
            "--sort=-creatordate",
            "--format=\`%(refname:short)\` · %(creatordate:short) · %(contents:subject)",
        ],
        repo_dir,
    )
    if tags_raw:
        applied_versions_title = "반영된 GitHub 버전 목록 (태그 기준)"
        applied_versions = [f"· {line}" for line in tags_raw.splitlines()[:7]]
    else:
        applied_versions_title = "반영된 GitHub 버전 목록 (최근 커밋 7건)"
        _, log_raw, _ = await _run_cmd(
            ["git", "log", "-n", "7", "--format=\`%h\` · %cs · %s"],
            repo_dir,
        )
        applied_versions = [f"· {line}" for line in log_raw.splitlines()] if log_raw else []

    if not remote_url or not fetch_ok or not has_remote_branch:
        sync_status = "no_remote"
        sync_label = "원격 GitHub 브랜치 정보를 확인하지 못했습니다 (원격 설정 확인 필요)"
    elif behind == 0 and ahead == 0 and not is_dirty:
        sync_status = "synced"
        sync_label = "동기화 완료 (GitHub 최신 버전 반영됨)"
    elif behind > 0 and ahead == 0:
        sync_status = "behind"
        sync_label = f"업데이트 가능 (GitHub보다 {behind}개 커밋 뒤처짐 · !여백 실행 가능)"
    else:
        sync_status = "diverged"
        dirty_hint = " · 수정된 추적 파일 있음" if is_dirty else ""
        sync_label = f"로컬 변경 감지 (앞섬 {ahead} / 뒤처짐 {behind}{dirty_hint})"

    return {
        "is_git_repo": True,
        "branch": branch,
        "remote_url": remote_url,
        "local_hash": local_hash,
        "local_subject": local_subject,
        "local_date": local_date,
        "current_tag": current_tag if current_tag else "",
        "remote_hash": remote_hash if has_remote_branch else "",
        "ahead": ahead,
        "behind": behind,
        "is_dirty": is_dirty,
        "sync_status": sync_status,
        "sync_label": sync_label,
        "applied_versions_title": applied_versions_title,
        "applied_versions": applied_versions,
        "pending_commits": pending_commits,
    }


async def perform_manual_update(
    repo_dir: Path,
    python_executable: str,
    force_pip: bool = False,
) -> dict[str, Any]:
    report = await get_version_report(repo_dir)
    if not report.get("is_git_repo"):
        return {
            "ok": False,
            "message": "현재 폴더가 Git 저장소가 아닙니다. GitHub 저장소에서 클론한 뒤 다시 시도해 주세요.",
        }

    if report["sync_status"] == "no_remote":
        return {
            "ok": False,
            "message": "원격 GitHub 저장소(origin)에 접근할 수 없습니다. 원격 주소와 네트워크를 확인해 주세요.",
        }

    if report["is_dirty"]:
        return {
            "ok": False,
            "message": "로컬에서 직접 수정된 추적 파일이 있어 안전을 위해 중단했습니다. 서버에서 \`git status\`를 확인해 주세요.",
        }

    req_file = repo_dir / "requirements.txt"

    if report["behind"] == 0:
        ver_label = report["current_tag"] or report["local_hash"]
        if force_pip and req_file.exists():
            pip_code, _, pip_err = await _run_cmd(
                [python_executable, "-m", "pip", "install", "--upgrade", "--quiet", "-r", str(req_file)],
                repo_dir,
            )
            if pip_code != 0:
                return {
                    "ok": False,
                    "message": f"누락 패키지 설치에 실패했습니다.\\n\`\`\`\\n{pip_err[:500]}\\n\`\`\`",
                }
            return {
                "ok": True,
                "updated": True,
                "old_hash": report["local_hash"],
                "new_version": ver_label,
                "pulled_commits": ["· 누락된 필수 패키지(discord.py>=2.6.0, Pillow 등)를 자동 설치·업그레이드했습니다."],
                "pip_updated": True,
            }
        return {
            "ok": True,
            "updated": False,
            "new_version": ver_label,
        }

    old_hash = report["local_hash"]
    branch = report["branch"]
    pulled_commits = report["pending_commits"]

    # 하위 디렉터리(예: yeobaek-bot/requirements.txt)까지 포함해 변경 여부 확인
    _, diff_files, _ = await _run_cmd(
        ["git", "diff", "--name-only", f"HEAD..origin/{branch}"],
        repo_dir,
    )
    req_changed = any(Path(line.strip()).name == "requirements.txt" for line in diff_files.splitlines() if line.strip())

    pull_code, _, pull_err = await _run_cmd(
        ["git", "pull", "--ff-only", "origin", branch],
        repo_dir,
    )
    if pull_code != 0:
        return {
            "ok": False,
            "message": f"Fast-forward 병합에 실패했습니다.\\n\`\`\`\\n{pull_err[:500]}\\n\`\`\`",
        }

    # 수동 업데이트 시 requirements.txt 가 있으면 항상 안전하게 동기화(하위 폴더 구조에서도 누락 방지)
    pip_updated = False
    if req_file.exists() and (req_changed or force_pip or True):
        pip_code, _, pip_err = await _run_cmd(
            [python_executable, "-m", "pip", "install", "--upgrade", "--quiet", "-r", str(req_file)],
            repo_dir,
        )
        if pip_code != 0:
            return {
                "ok": False,
                "message": f"코드는 받았으나 패키지 설치에 실패했습니다.\\n\`\`\`\\n{pip_err[:500]}\\n\`\`\`",
            }
        pip_updated = True

    _, new_hash, _ = await _run_cmd(["git", "rev-parse", "--short", "HEAD"], repo_dir)
    _, new_tag, _ = await _run_cmd(["git", "describe", "--tags", "--exact-match"], repo_dir)
    new_version = f"{new_tag} ({new_hash})" if new_tag else new_hash

    return {
        "ok": True,
        "updated": True,
        "old_hash": old_hash,
        "new_version": new_version,
        "pulled_commits": pulled_commits,
        "pip_updated": pip_updated,
    }
`;

export const CARD_RENDERER_PY_CONTENT = `"""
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
`;

export const GEMINI_READER_PY_CONTENT = `"""
여백 (Yeobaek) — 선택형 Gemini 문학 타로 해설 모듈
- .env 의 GEMINI_API_KEY 가 설정된 경우에만 조용히 활성화됩니다.
- 키가 없거나 일일 호출 한도를 넘겨도 봇의 기본 문학 타로 기능은 중단되지 않습니다.
"""

from __future__ import annotations

import asyncio
import os
from typing import Any

try:
    from google import genai
    from google.genai import types as genai_types

    HAS_GEMINI_SDK = True
except ImportError:
    genai = None  # type: ignore[assignment]
    genai_types = None  # type: ignore[assignment]
    HAS_GEMINI_SDK = False

DEFAULT_GEMINI_MODEL = "gemini-helium"

YEOBAEK_SYSTEM_INSTRUCTION = (
    "당신은 라이더-웨이트-스미스(RWS) 전통 타로 상징학에 깊은 식견을 지닌 문학 타로 서재 「여백(Yeobaek)」의 조용한 사서입니다.\\n"
    "아래 원칙을 반드시 지키며 한국어로만 답합니다.\\n"
    "1. 누구에게나 들어맞는 뻔한 위로(바넘 효과)나 과장된 예언('반드시 잘 됩니다', '큰 행운이 찾아옵니다')을 절대 쓰지 않습니다.\\n"
    "2. 뽑힌 카드의 실제 RWS 도상·원소(불/물/공기/흙)·수비학 단계·정역방향의 구체적 차이·카드 간 상호작용(원소 조화/긴장, 메이저 비중, 흐름의 방향)을 근거로 문장을 세웁니다.\\n"
    "3. 이모지, 느낌표 남발, 글머리 기호 목록이나 제목 없이, 책 갈피에 끼워 둔 짧은 편지 같은 차분한 경어체 산문(단일 카드 4~5문장, 세 장 배열 6~7문장)으로 씁니다.\\n"
    "4. 이용자가 선택한 주제(연애·일·선택·마음·금전 등), 배열 자리(현재/걸림돌/조언 등), 그리고 적어 둔 고민이 있다면 그 맥락에 카드의 상징을 정확히 맞물려 구체적인 통찰 하나를 짚어 줍니다.\\n"
    "5. 의학적·법률적·재무적·심리치료적 전문 조언은 하지 않습니다.\\n"
    "6. 마지막 문장은 이용자가 오늘 바로 떠올려 볼 수 있는 담백하고 예리한 질문 하나로 부드럽게 마무리합니다."
)


class GeminiLiteraryReader:
    def __init__(self) -> None:
        self.api_key = os.getenv("GEMINI_API_KEY", "").strip()
        self.model = os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
        limit_raw = os.getenv("GEMINI_DAILY_LIMIT", "8").strip()
        self.daily_limit = int(limit_raw) if limit_raw.isdigit() and int(limit_raw) > 0 else 8
        self._daily_usage: dict[tuple[str, int], int] = {}
        self._client: Any | None = None

        if HAS_GEMINI_SDK and self.api_key:
            try:
                self._client = genai.Client(api_key=self.api_key)
            except Exception as exc:
                print(f"[여백] Gemini 클라이언트 초기화 생략: {exc}")
                self._client = None

    def is_available(self) -> bool:
        return bool(self._client is not None and self.api_key)

    def _build_prompt(
        self,
        spread_type: str,
        drawn_cards: list[tuple[str, dict[str, Any], bool]],
        concern: str,
        theme_label: str = "",
        spread_layout_label: str = "",
        structural_notes: list[str] | None = None,
    ) -> str:
        card_blocks: list[str] = []
        for position, card, is_reversed in drawn_cards[:3]:
            orientation = card["reversed"] if is_reversed else card["upright"]
            direction = "역방향" if is_reversed else "정방향"
            kw = ", ".join(orientation.get("keywords", []))
            arcana_label = str(card.get("arcanaLabel", "")).strip()
            note_text = str(card.get("note", "")).strip()
            block = (
                f"[{position}] {card['nameKr']} ({card['nameEn']})"
                f"{f' · {arcana_label}' if arcana_label else ''} · {direction}\\n"
                f"키워드: {kw}\\n"
                f"카드 문장: {orientation.get('quote', '')}\\n"
                f"기본 질문: {orientation.get('question', '')}"
            )
            if note_text:
                block += f"\\n상징 메모: {note_text}"
            card_blocks.append(block)

        cards_text = "\\n\\n".join(card_blocks)
        context_lines: list[str] = []
        if theme_label.strip():
            context_lines.append(f"선택한 리딩 주제: {theme_label.strip()}")
        if spread_layout_label.strip():
            context_lines.append(f"선택한 배열 구조: {spread_layout_label.strip()}")
        if concern:
            context_lines.append(f"이용자가 적어 둔 마음속 고민: “{concern}”")
        else:
            context_lines.append("이용자가 별도 고민 없이 조용히 카드를 펼쳤습니다.")

        if structural_notes:
            clean_notes = [n.strip() for n in structural_notes[:4] if n and n.strip()]
            if clean_notes:
                context_lines.append("전통 타로 구조 분석 참고:\\n- " + "\\n- ".join(clean_notes))

        header = "\\n".join(context_lines)
        if spread_type == "three":
            return (
                f"{header}\\n\\n"
                f"위 세 장의 카드가 각 자리와 원소·수비학 흐름 속에서 어떻게 맞물리는지 근거를 살려 "
                f"여백의 문체로 6~7문장 산문으로 풀어 주세요. 일반론 대신 이 세 카드 조합에서만 나올 수 있는 결을 짚어 주세요.\\n\\n"
                f"{cards_text}"
            )
        return (
            f"{header}\\n\\n"
            f"위 한 장의 카드가 지닌 원소·수비학·정역방향의 구체적 결을 살려 "
            f"여백의 문체로 4~5문장 산문으로 풀어 주세요.\\n\\n"
            f"{cards_text}"
        )

    def _call_sync(self, prompt: str) -> str:
        if self._client is None:
            raise RuntimeError("Gemini 클라이언트가 초기화되지 않았습니다.")

        # 최신 google-genai Interactions API 우선 사용 (미지원 버전이면 models.generate_content 폴백)
        if hasattr(self._client, "interactions") and hasattr(self._client.interactions, "create"):
            try:
                interaction = self._client.interactions.create(
                    model=self.model,
                    input=prompt,
                    system_instruction=YEOBAEK_SYSTEM_INSTRUCTION,
                    generation_config={"thinking_level": "medium"},
                    store=False,
                )
                text = getattr(interaction, "output_text", None)
                if isinstance(text, str) and text.strip():
                    return text.strip()
            except TypeError:
                try:
                    interaction = self._client.interactions.create(
                        model=self.model,
                        input=prompt,
                        system_instruction=YEOBAEK_SYSTEM_INSTRUCTION,
                        store=False,
                    )
                    text = getattr(interaction, "output_text", None)
                    if isinstance(text, str) and text.strip():
                        return text.strip()
                except (AttributeError, TypeError):
                    pass
            except AttributeError:
                pass

        config = (
            genai_types.GenerateContentConfig(system_instruction=YEOBAEK_SYSTEM_INSTRUCTION)
            if genai_types is not None
            else {"system_instruction": YEOBAEK_SYSTEM_INSTRUCTION}
        )
        response = self._client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=config,
        )
        text = getattr(response, "text", None)
        if isinstance(text, str) and text.strip():
            return text.strip()
        raise RuntimeError("빈 응답이 반환되었습니다.")

    async def generate_reading(
        self,
        *,
        user_id: int,
        spread_type: str,
        drawn_cards: list[tuple[str, dict[str, Any], bool]],
        concern: str = "",
        theme_label: str = "",
        spread_layout_label: str = "",
        structural_notes: list[str] | None = None,
        date_key: str = "",
    ) -> dict[str, Any]:
        if not self.is_available():
            return {
                "ok": False,
                "text": "",
                "error_message": "서버 .env 에 GEMINI_API_KEY 가 설정되어 있지 않아 깊은 문학 해설을 불러올 수 없습니다.",
                "remaining_today": 0,
            }

        usage_key = (date_key, user_id)
        used = self._daily_usage.get(usage_key, 0)
        if used >= self.daily_limit:
            return {
                "ok": False,
                "text": "",
                "error_message": f"오늘의 깊은 문학 해설({self.daily_limit}회)을 모두 펼쳐 보셨습니다. 내일 다시 조용히 열어 주세요.",
                "remaining_today": 0,
            }

        prompt = self._build_prompt(
            spread_type,
            drawn_cards,
            concern.strip()[:180],
            theme_label=theme_label,
            spread_layout_label=spread_layout_label,
            structural_notes=structural_notes,
        )
        try:
            text = await asyncio.wait_for(asyncio.to_thread(self._call_sync, prompt), timeout=28.0)
        except asyncio.TimeoutError:
            return {
                "ok": False,
                "text": "",
                "error_message": "여백의 사서가 문장을 고르는 데 시간이 조금 길어졌습니다. 잠시 후 다시 시도해 주세요.",
                "remaining_today": max(0, self.daily_limit - used),
            }
        except Exception as exc:
            err_str = str(exc)
            print(f"[여백] Gemini 해설 생성 오류 ({type(exc).__name__}): {err_str}")
            if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str:
                msg = "잠시 요청이 몰려 깊은 문학 해설을 쉬어 가고 있습니다. 조금 뒤에 다시 시도해 주세요."
            elif "403" in err_str or "API_KEY" in err_str or "PERMISSION_DENIED" in err_str:
                msg = "GEMINI_API_KEY 권한을 확인하지 못했습니다. 서버 .env 설정을 확인해 주세요."
            else:
                msg = "지금은 깊은 문학 해설을 불러오지 못했습니다. 기본 문학 해설로 마음을 천천히 읽어 보세요."
            return {
                "ok": False,
                "text": "",
                "error_message": msg,
                "remaining_today": max(0, self.daily_limit - used),
            }

        # 오래된 날짜 키 정리 (메모리 누적 방지)
        if len(self._daily_usage) > 1000:
            self._daily_usage = {k: v for k, v in self._daily_usage.items() if k[0] == date_key}

        new_used = used + 1
        self._daily_usage[usage_key] = new_used
        return {
            "ok": True,
            "text": text[:1600],
            "error_message": "",
            "remaining_today": max(0, self.daily_limit - new_used),
        }
`;

export const REQUIREMENTS_TXT_CONTENT = `discord.py>=2.6.0
python-dotenv>=1.0.1
aiosqlite>=0.20.0
Pillow>=10.4.0
google-genai>=1.0.0
`;

export const GITIGNORE_CONTENT = `# 기존 .env 및 사용자 책갈피 DB는 GitHub 수동 업데이트(!여백) 시 절대 건드리지 않습니다.
.env
.venv/
__pycache__/
*.py[cod]
data/
*.db
*.log
`;

export const INSTALL_SH_CONTENT = `#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 문학 타로 디스코드 봇 「여백」 — 우분투(Ubuntu) 24시간 자동 설치·구동 스크립트
#
# 기능:
#   1. python3, python3-venv, python3-pip, git 미설치 시 apt 로 자동 설치
#   2. 독립 가상환경(.venv) 자동 구성 및 requirements.txt 설치
#   3. 기존 .env 파일 보호 (절대 덮어쓰지 않음) 및 DISCORD_TOKEN 존재 여부 확인
#   4. 일반 우분투: systemd 서비스(yeobaek-bot.service)로 24시간 무중단 구동
#      컨테이너/WSL(systemd 미사용): nohup 백그라운드 자동 재시작 루프로 24시간 구동
#
# 사용법:
#   chmod +x install_and_run.sh
#   ./install_and_run.sh              # 자동 설치 + 24시간 상시 구동
#   ./install_and_run.sh --foreground # 자동 설치 + 터미널 포그라운드 실행
#   ./install_and_run.sh --status     # 24시간 구동 상태 확인
#   ./install_and_run.sh --logs       # 실시간 봇 로그 보기
#   ./install_and_run.sh --uninstall  # 24시간 구동 중지 및 해제 (.env·데이터 유지)
# ==============================================================================

BOT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="yeobaek-bot"
SERVICE_FILE="/etc/systemd/system/\${SERVICE_NAME}.service"
VENV_DIR="\${BOT_DIR}/.venv"
DATA_DIR="\${BOT_DIR}/data"
LOG_FILE="\${DATA_DIR}/yeobaek.log"
PID_FILE="\${DATA_DIR}/yeobaek.pid"
MODE="\${1:-service}"

if [[ "\${EUID}" -eq 0 ]]; then
  SUDO=""
  RUN_USER="\${SUDO_USER:-root}"
else
  SUDO="sudo"
  RUN_USER="$(id -un)"
fi

log() {
  printf "\\n[여백 설치기] %s\\n" "$1"
}

has_systemd() {
  command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]] && [[ "$(ps -p 1 -o comm= 2>/dev/null || true)" == "systemd" ]]
}

stop_background_bot() {
  if [[ -f "\${PID_FILE}" ]]; then
    local old_pid
    old_pid="$(cat "\${PID_FILE}" 2>/dev/null || true)"
    if [[ -n "\${old_pid}" ]] && kill -0 "\${old_pid}" 2>/dev/null; then
      kill -- -"\${old_pid}" 2>/dev/null || kill "\${old_pid}" 2>/dev/null || true
      sleep 1
    fi
    rm -f "\${PID_FILE}"
  fi
  pkill -f "\${VENV_DIR}/bin/python \${BOT_DIR}/bot.py" 2>/dev/null || true
}

start_background_watchdog() {
  mkdir -p "\${DATA_DIR}"
  stop_background_bot

  cat > "\${DATA_DIR}/watchdog.sh" <<EOF
#!/usr/bin/env bash
cd "\${BOT_DIR}"
while true; do
  PYTHONUNBUFFERED=1 YEOBAEK_WATCHDOG=1 "\${VENV_DIR}/bin/python" "\${BOT_DIR}/bot.py"
  EXIT_CODE=\$?
  echo "[여백] 봇이 종료되었습니다(코드 \${EXIT_CODE}). 5초 후 자동으로 다시 시작합니다..."
  sleep 5
done
EOF
  chmod +x "\${DATA_DIR}/watchdog.sh"

  setsid nohup "\${DATA_DIR}/watchdog.sh" >> "\${LOG_FILE}" 2>&1 < /dev/null &
  echo $! > "\${PID_FILE}"
  sleep 1
}

case "\${MODE}" in
  --status)
    if has_systemd; then
      \${SUDO} systemctl status "\${SERVICE_NAME}" --no-pager || true
    elif [[ -f "\${PID_FILE}" ]] && kill -0 "$(cat "\${PID_FILE}")" 2>/dev/null; then
      echo "[여백] 백그라운드 24시간 구동 중 (PID: $(cat "\${PID_FILE}"))"
      tail -n 10 "\${LOG_FILE}" 2>/dev/null || true
    else
      echo "[여백] 현재 실행 중인 백그라운드 프로세스가 없습니다."
    fi
    exit 0
    ;;
  --logs)
    if has_systemd; then
      \${SUDO} journalctl -u "\${SERVICE_NAME}" -f -n 50
    else
      mkdir -p "\${DATA_DIR}"
      touch "\${LOG_FILE}"
      tail -f -n 50 "\${LOG_FILE}"
    fi
    exit 0
    ;;
  --uninstall)
    log "24시간 구동을 중지하고 해제합니다. (.env 와 data/ DB는 유지됩니다)"
    if has_systemd; then
      \${SUDO} systemctl disable --now "\${SERVICE_NAME}" 2>/dev/null || true
      \${SUDO} rm -f "\${SERVICE_FILE}"
      \${SUDO} systemctl daemon-reload
    fi
    stop_background_bot
    log "중지 및 해제가 완료되었습니다."
    exit 0
    ;;
esac

# 1. 우분투 필수 패키지(Python 3, venv, pip, git) 자동 점검 및 설치
NEED_APT_INSTALL=()

if ! command -v python3 >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3")
fi

if ! command -v git >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("git")
fi

if ! python3 -m pip --version >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3-pip")
fi

if ! python3 -c "import venv, ensurepip" >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3-venv")
fi

if [[ ! -f /usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf ]] && [[ ! -f /usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc ]]; then
  NEED_APT_INSTALL+=("fonts-nanum")
fi

if [[ \${#NEED_APT_INSTALL[@]} -gt 0 ]]; then
  if command -v apt-get >/dev/null 2>&1; then
    log "누락된 시스템 패키지를 자동으로 설치합니다: \${NEED_APT_INSTALL[*]}"
    \${SUDO} apt-get update -y
    \${SUDO} apt-get install -y "\${NEED_APT_INSTALL[@]}"
  else
    echo "[오류] apt-get 을 찾을 수 없습니다. Ubuntu/Debian 환경에서 실행해 주세요."
    exit 1
  fi
else
  log "필수 패키지(python3, venv, pip, git)가 모두 준비되어 있습니다."
fi

# 2. 기존 .env 파일 검증 (기존 .env 는 절대 수정·덮어쓰지 않습니다)
if [[ ! -f "\${BOT_DIR}/.env" ]]; then
  echo ""
  echo "[안내] \${BOT_DIR}/.env 파일이 현재 폴더에 없습니다."
  echo "기존에 준비해 두신 .env 파일을 이 폴더(\${BOT_DIR})에 두고 다시 실행해 주세요."
  echo "필수 항목 예시: DISCORD_TOKEN=여기에_디스코드_봇_토큰"
  exit 1
fi

if ! grep -Eq '^[[:space:]]*DISCORD_TOKEN[[:space:]]*=[[:space:]]*.+' "\${BOT_DIR}/.env"; then
  echo ""
  echo "[안내] .env 파일은 있지만 DISCORD_TOKEN 값이 비어 있습니다."
  echo ".env 파일에 DISCORD_TOKEN=발급받은토큰 이 올바르게 들어 있는지 확인해 주세요."
  exit 1
fi

# 3. 독립 가상환경(.venv) 생성 및 Python 의존성 설치
if [[ ! -d "\${VENV_DIR}" ]]; then
  log "Python 가상환경(.venv)을 생성합니다..."
  python3 -m venv "\${VENV_DIR}"
fi

log "필요한 Python 라이브러리를 설치·동기화합니다..."
"\${VENV_DIR}/bin/python" -m pip install --upgrade pip
"\${VENV_DIR}/bin/pip" install --upgrade -r "\${BOT_DIR}/requirements.txt"

mkdir -p "\${DATA_DIR}"

# 4. 포그라운드 실행 모드 분기
if [[ "\${MODE}" == "--foreground" ]]; then
  log "포그라운드 모드로 타로 봇 「여백」을 실행합니다. (종료: Ctrl+C)"
  exec "\${VENV_DIR}/bin/python" "\${BOT_DIR}/bot.py"
fi

# 5. systemd 지원 여부에 따라 24시간 구동 방식 자동 선택
if has_systemd; then
  log "24시간 상시 구동 systemd 서비스(\${SERVICE_NAME})를 등록합니다..."

  \${SUDO} tee "\${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=Yeobaek Literary Tarot Discord Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=\${RUN_USER}
WorkingDirectory=\${BOT_DIR}
ExecStart=\${VENV_DIR}/bin/python \${BOT_DIR}/bot.py
Restart=always
RestartSec=5
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=multi-user.target
EOF

  \${SUDO} systemctl daemon-reload
  \${SUDO} systemctl enable "\${SERVICE_NAME}"
  \${SUDO} systemctl restart "\${SERVICE_NAME}"
  log "설치 및 systemd 24시간 상시 구동이 완료되었습니다!"
else
  log "이 환경은 systemd(PID 1)를 쓰지 않는 컨테이너/WSL 환경입니다."
  log "자동 재시작 백그라운드 모드(nohup)로 24시간 구동을 시작합니다..."
  start_background_watchdog
  log "백그라운드 24시간 구동이 시작되었습니다! (로그: \${LOG_FILE})"
fi

echo "  · 상태 확인 : ./install_and_run.sh --status"
echo "  · 로그 보기 : ./install_and_run.sh --logs"
echo "  · 구동 중지 : ./install_and_run.sh --uninstall"
echo "  · 수동 갱신 : 디스코드에서 봇주가 !버전 또는 !여백 입력"
`;

export const README_MD_CONTENT = `# 여백 (Yeobaek) — 문학 타로 디스코드 봇

> 오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.  
> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다.

## 주요 기능

- **78장 전체 문학 타로 덱 내장**: 메이저 아르카나 22장 + 마이너 아르카나 56장(완드·컵·소드·펜타클), 정방향·역방향 총 156개의 문학 글귀와 사색 질문
- **슬래시 명령어**
  - \`/오늘의카드\` — 하루 한 장, 오늘의 문장 (고정 일일 카드 / 새로 뽑기, 선택형 고민 맞춤 Gemini 문학 해설, 책갈피 저장)
  - \`/세장뽑기\` — 지난날과 오늘, 그리고 내일 (3장 흐름 스프레드, 선택형 고민 맞춤 / 깊은 흐름 Gemini 해설, 책갈피 저장)
  - \`/타로사전\` — 78장 서재 도감 검색 (카드 이름·영문·코드·키워드 자동완성, 정·역방향 문장·해설·활판 이미지)
  - \`/출석\` — 24절기 · 사계절 서재 출석 도장 (계절별 인장 7일 도장판 PNG 이미지, 연속·누적 출석, 서재 칭호, 오늘의 한마디)
  - \`/내서재\` — 나의 서재 요약표 (출석·책갈피·랭크·자주 마주친 아르카나 분포를 담은 고서 장서표 PNG 이미지)
  - \`/랭크\` — 나의 서재 랭크 카드 (프로필·권수·칭호·잉크 진행 바 PNG 이미지 및 서버 순위)
  - \`/순위\` — 이 서버의 서재 독자 순위표 (상위 10명)
  - \`/책갈피\` — 내가 모아 둔 카드와 한 줄 기록 (페이지 열람, 한 줄 수정, 삭제)
  - \`/도움말\` — 여백 명령어 및 이용 방법 안내 (Components V2 접기 포함)
- **봇주 전용 GitHub 수동 관리 명령어**
  - \`!버전\` — 현재 반영 버전, GitHub 원격 동기화 여부, 반영된 버전 목록, 미반영 커밋 및 24시간 가동 시간 확인
  - \`!여백\` — 봇주가 원할 때만 GitHub 최신 코드를 \`git pull --ff-only\` 로 반영하고 필요 시 패키지를 갱신한 뒤 자동 재기동
- **상태 메시지 자동 순환**: \`조용히 책장을 넘기는 중\` / \`오늘의 여백을 펼치는 중\`

## 시작 전 Discord 설정 (1분)

1. [Discord Developer Portal](https://discord.com/developers/applications) → 봇 선택 → **Bot** 메뉴 이동
2. **Privileged Gateway Intents** 에서 **Message Content Intent** 활성화 (\`!버전\`, \`!여백\` 인식에 필요)
3. 기존 \`.env\` 파일에 \`DISCORD_TOKEN\` 이 들어 있는지 확인 (선택적으로 \`GEMINI_API_KEY=제미나이키\`, \`GEMINI_DAILY_LIMIT=8\`, \`OWNER_ID=봇주디스코드ID\`, \`GUILD_ID=테스트서버ID\` 추가 가능)

## 우분투(Ubuntu) 24시간 원클릭 설치 및 구동

기존 \`.env\` 파일이 있는 폴더에 봇 파일들을 두고 아래 두 줄만 실행하세요.  
Python 3, \`venv\`, \`pip\`, \`git\` 이 없으면 자동으로 설치하고 \`systemd\` 24시간 서비스까지 등록합니다.

\`\`\`bash
chmod +x install_and_run.sh
./install_and_run.sh
\`\`\`

### 자주 쓰는 관리 명령어

\`\`\`bash
./install_and_run.sh --status      # 24시간 구동 상태 확인
./install_and_run.sh --logs        # 실시간 로그 확인
./install_and_run.sh --foreground  # 테스트용 터미널 직접 실행
./install_and_run.sh --uninstall   # 24시간 서비스 해제 (.env·책갈피 DB 유지)
\`\`\`

## GitHub 수동 업데이트 연동 방법

우분투 서버에서 이 폴더를 본인 GitHub 저장소와 연결해 두면, 이후에는 SSH에 접속하지 않고도 디스코드에서 \`!버전\` 과 \`!여백\` 으로 직접 버전을 관리할 수 있습니다.

\`\`\`bash
git init
git remote add origin https://github.com/아이디/저장소이름.git
git fetch origin
git checkout -f main
\`\`\`

> \`.gitignore\` 에 \`.env\` 와 \`data/\` 가 포함되어 있어 \`!여백\` 을 실행해도 토큰과 이용자 책갈피 기록은 안전하게 보존됩니다.

## 정책 문서 (GitHub 게시용)

- [이용약관 (TERMS_OF_SERVICE.md)](./TERMS_OF_SERVICE.md)
- [개인정보처리방침 (PRIVACY_POLICY.md)](./PRIVACY_POLICY.md)
`;

export function getBotSourceFiles(deckJson: string): BotSourceFile[] {
  return [
    {
      filename: 'install_and_run.sh',
      label: '우분투 24시간 설치기',
      language: 'bash',
      summary: 'Python 3·venv·pip·git 자동 설치, 기존 .env 보호, systemd 24시간 상시 서비스 등록',
      content: INSTALL_SH_CONTENT,
    },
    {
      filename: 'bot.py',
      label: '봇 본체 (bot.py)',
      language: 'python',
      summary: 'Components V2 접기(Collapsible) 카드 뒤집기·78장 도감·24절기 출석부·내 서재·랭크 카드, /오늘의카드·/세장뽑기·/타로사전·/출석·/내서재·/랭크·/순위·/책갈피·/도움말, !버전·!여백',
      content: BOT_PY_CONTENT,
    },
    {
      filename: 'card_renderer.py',
      label: '카드·도장·서재·랭크 이미지 생성기',
      language: 'python',
      summary: 'Pillow 기반 78장 활판 타로 카드, 24절기 계절 출석 도장판, 장서표 /내서재·/랭크 카드 PNG 렌더링',
      content: CARD_RENDERER_PY_CONTENT,
    },
    {
      filename: 'git_manager.py',
      label: 'GitHub 동기화 모듈',
      language: 'python',
      summary: '비동기 git fetch/pull, 반영된 버전(태그·커밋) 목록, 동기화 여부 판정 및 안전 갱신',
      content: GIT_MANAGER_PY_CONTENT,
    },
    {
      filename: 'storage.py',
      label: '책갈피·출석·서재·랭크 DB',
      language: 'python',
      summary: 'aiosqlite 기반 책갈피, 서재 출석부(누적·연속·7일), 아르카나 분포 통계, 서재 랭크·순위표 저장 모듈',
      content: STORAGE_PY_CONTENT,
    },
    {
      filename: 'gemini_reader.py',
      label: 'Gemini 문학 해설 모듈',
      language: 'python',
      summary: '.env GEMINI_API_KEY 기반 선택형 고민 맞춤·깊은 흐름 문학 해설 (일일 한도·자동 폴백)',
      content: GEMINI_READER_PY_CONTENT,
    },
    {
      filename: 'requirements.txt',
      label: '의존성 목록',
      language: 'text',
      summary: 'discord.py, python-dotenv, aiosqlite, Pillow, google-genai 필수 패키지 목록',
      content: REQUIREMENTS_TXT_CONTENT,
    },
    {
      filename: '.gitignore',
      label: '.gitignore',
      language: 'text',
      summary: '수동 업데이트 시 기존 .env 및 책갈피 DB를 안전하게 격리',
      content: GITIGNORE_CONTENT,
    },
    {
      filename: 'README.md',
      label: '설치·운영 안내서',
      language: 'markdown',
      summary: 'Discord Intent 설정, 우분투 24시간 설치, GitHub 수동 업데이트 가이드',
      content: README_MD_CONTENT,
    },
    {
      filename: 'tarot_deck.json',
      label: '78장 타로 덱 JSON',
      language: 'json',
      summary: '메이저 22장 + 마이너 56장 정/역방향 문학 글귀 156편 전체 데이터',
      content: deckJson,
    },
  ];
}
