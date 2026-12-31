"""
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


def draw_daily_for_user(deck: list[dict[str, Any]], user_id: int) -> tuple[dict[str, Any], bool]:
    seed_raw = f"{get_kst_date_key()}:{user_id}:yeobaek".encode("utf-8")
    digest = int(hashlib.sha256(seed_raw).hexdigest(), 16)
    card = deck[digest % len(deck)]
    is_reversed = ((digest >> 16) % 100) < 35
    return card, is_reversed


def draw_random_card(deck: list[dict[str, Any]]) -> tuple[dict[str, Any], bool]:
    card = random.choice(deck)
    is_reversed = random.random() < 0.35
    return card, is_reversed


def draw_three_cards(deck: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any], bool]]:
    picked = random.sample(deck, 3)
    positions = ["지난날", "오늘", "내일"]
    return [(pos, card, random.random() < 0.35) for pos, card in zip(positions, picked)]


ARCANA_SYMBOLISM: dict[str, str] = {
    "major": "메이저 아르카나는 스쳐 가는 사건보다 지금 삶의 국면과 마음의 태도를 비추는 큰 장면에 가깝습니다.",
    "wands": "완드(불)의 카드는 마음속 열정, 하고 싶은 일의 불씨, 그리고 앞으로 나아가려는 의지의 온도를 이야기합니다.",
    "cups": "컵(물)의 카드는 감정의 결, 사람 사이의 다정한 거리, 그리고 말로 다 적지 못한 속마음의 깊이를 비춥니다.",
    "swords": "소드(바람)의 카드는 생각의 명료함, 고민을 가르는 기준, 그리고 스스로에게 건네는 정직한 언어와 맞닿아 있습니다.",
    "pentacles": "펜타클(대지)의 카드는 매일의 습관, 현실의 자리, 그리고 시간을 들여 차곡차곡 쌓아 올리는 단단한 결실을 뜻합니다.",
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
        f"• `{d['short_date']} ({d['weekday']})` — {'**도장 찍힘 (●)**' if d['checked'] else '비어 있는 여백 (○)'}"
        for d in recent_days
    ]
    first_date = summary.get("first_date") or summary.get("date_key", "")
    term = solar_term or get_solar_term_info(str(summary.get("date_key", get_kst_date_key())))
    return (
        f"**최근 7일 출석 도장판 · {term['name']}({term['hanja']}) {term['motif_name']}**\n"
        f"`{strip}`\n\n"
        + "\n".join(detail_lines)
        + f"\n\n-# 절기 메모: {term['whisper']}\n"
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
        lines.append(f"• `{item['date_key']}` ({item['checked_at']}){note_part}")
    return "\n".join(lines)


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
        lines.append(f"{idx}. <@{v['user_id']}> `{hm}`{note_part}")
    if total > len(visitors):
        lines.append(f"-# 외 {total - len(visitors)}명이 오늘 서재에 도장을 찍었습니다.")
    return "\n".join(lines)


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
    note_line = f"\n\n**오늘 남긴 한마디**\n{today_note}" if today_note else ""
    milestone = get_attendance_milestone_whisper(summary)
    milestone_line = f"\n\n_{milestone}_" if milestone else ""

    embed = discord.Embed(
        title=title,
        description=(
            f"**{term['name']}({term['hanja']}) · {term['motif_name']}** · **{chapter_title}**\n"
            f"누적 **{summary['total_days']}일** · 연속 **{summary['current_streak']}일째** · 이번 달 **{summary['month_days']}일**\n\n"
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


def build_rank_detail_text(profile: dict[str, Any]) -> str:
    remaining = max(0, int(profile["needed_pages"]) - int(profile["current_pages"]))
    return (
        f"**서재 독서 기록 상세**\n"
        f"• 현재 권수: **제{profile['level']}권 ({get_rank_tier_title(int(profile['level']))})**\n"
        f"• 누적 쪽수: **{profile['total_pages']:,}쪽** (다음 권까지 **{remaining:,}쪽** 남음)\n"
        f"• 활동 내역: 대화 **{profile['message_count']:,}회** · 출석 **{profile['attendance_count']:,}일** · "
        f"타로 **{profile['tarot_count']:,}회** · 책갈피 **{profile['bookmark_count']:,}건**\n\n"
        "**쪽수(경험치)가 조용히 쌓이는 순간**\n"
        "• 서버 대화: 1분마다 `8~14쪽`\n"
        "• `/출석` 서재 도장: `+30쪽` (연속 출석 시 최대 `+30쪽` 추가)\n"
        "• `/오늘의카드` · `/세장뽑기`: `+10~12쪽` (3분 쿨다운)\n"
        "• 책갈피 저장: `+15쪽`"
    )


def build_leaderboard_text(
    entries: list[dict[str, Any]],
    *,
    viewer_id: int | None = None,
    viewer_profile: dict[str, Any] | None = None,
) -> str:
    if not entries:
        return "_아직 이 서재에 쌓인 독서 기록이 없습니다. 대화나 `/출석`, `/오늘의카드` 로 첫 쪽을 채워 보세요._"

    lines = ["**이 서재의 독자 순위표 (상위 10명)**"]
    for idx, row in enumerate(entries, start=1):
        uid = int(row["user_id"])
        lv = int(row["level"])
        tier = get_rank_tier_title(lv)
        marker = " **(나)**" if (viewer_id is not None and uid == viewer_id) else ""
        lines.append(
            f"**{idx}위.** <@{uid}>{marker} — 제{lv}권 · {tier} · `{int(row['total_pages']):,}쪽`"
        )

    if viewer_profile and int(viewer_profile.get("rank_position", 0)) > len(entries):
        v_lv = int(viewer_profile["level"])
        lines.append(
            f"\n-# 나의 현재 자리: **{viewer_profile['rank_position']}위 / {viewer_profile['total_members']}명** "
            f"(제{v_lv}권 · {int(viewer_profile['total_pages']):,}쪽)"
        )
    return "\n".join(lines)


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
            f"**{rank_label}** · **제{lv}권 ({tier})**\n"
            f"진행도: `{profile['current_pages']:,} / {profile['needed_pages']:,}쪽 ({profile['progress_pct']}%)` · "
            f"누적 `{profile['total_pages']:,}쪽`"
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
            f"**{card['arcanaLabel']}** · 코드 `{card['code']}`\n"
            f"> {symbolism}"
        ),
        color=COLOR_UPRIGHT,
    )
    embed.add_field(
        name=f"정방향 · {' · '.join(up['keywords'])}",
        value=(
            f"> {up['quote']}\n"
            f"**질문:** {up['question']}\n"
            f"_{up['note']}_"
        )[:1024],
        inline=False,
    )
    embed.add_field(
        name=f"역방향 · {' · '.join(rev['keywords'])}",
        value=(
            f"> {rev['quote']}\n"
            f"**질문:** {rev['question']}\n"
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
            "**내 마음에 자주 머문 결 (아르카나 분포)**\n"
            "_아직 펼쳐진 타로 카드가 없습니다. `/오늘의카드` 나 `/세장뽑기` 를 펼치면 서재에 머무는 결이 조용히 기록됩니다._"
        )

    lines = [f"**내 마음에 자주 머문 결 (총 {total}장 기록)**"]
    for key, label, _ in ARCANA_DISPLAY_META:
        cnt = int(counts.get(key, 0))
        pct = int(round((cnt / total) * 100)) if total > 0 else 0
        mark = " **← 가장 자주 마주친 결**" if dominant == key and cnt > 0 else ""
        lines.append(f"• **{label}**: `{cnt}장` ({pct}%){mark}")

    for key, _, desc in ARCANA_DISPLAY_META:
        if key == dominant:
            lines.append(f"\n> {desc}")
            break
    return "\n".join(lines)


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
        f"• **누적 쪽수**: `{int(rank.get('total_pages', 0)):,}쪽` (대화 {rank.get('message_count', 0)}회 · 출석 {rank.get('attendance_count', 0)}회 · 타로 {rank.get('tarot_count', 0)}회)",
        f"• **서재 출석부**: {chapter_title} · 누적 **{att.get('total_days', 0)}일** · 연속 **{att.get('current_streak', 0)}일째** (최장 {att.get('longest_streak', 0)}일)",
        f"• **보관 중인 책갈피**: `{bm_cnt}개`",
    ]
    if is_self and latest_bm:
        cards = latest_bm.get("cards") or []
        card_names = ", ".join(str(c.get("name_kr", "")) for c in cards if c.get("name_kr"))
        memo = (latest_bm.get("memo") or "").strip()
        memo_part = f" — “{memo}”" if memo else ""
        lines.append(f"\n-# 가장 최근 끼워 둔 책갈피 ({latest_bm.get('created_at', '')}): **{card_names}**{memo_part}")
    elif not is_self and bm_cnt > 0:
        lines.append("\n-# 개인 책갈피의 상세 문장과 한 줄 기록은 본인만 열람할 수 있습니다.")
    return "\n".join(lines)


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
            f"출석 **{att.get('total_days', 0)}일** · 책갈피 **{library.get('bookmark_count', 0)}개**\n"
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


def build_card_commentary(card: dict[str, Any], is_reversed: bool) -> str:
    orientation = card["reversed"] if is_reversed else card["upright"]
    keywords_inline = ", ".join(orientation["keywords"])
    symbolism = ARCANA_SYMBOLISM.get(card.get("arcana", ""), "")
    if is_reversed:
        direction_guide = (
            f"역방향으로 놓인 「{card['nameKr']}」 카드는 나쁜 징조라기보다, "
            f"바깥으로 서두르기 전에 안쪽의 흐름({keywords_inline})을 한 번 더 살펴보라는 조용한 쉼표입니다."
        )
    else:
        direction_guide = (
            f"정방향으로 펼쳐진 「{card['nameKr']}」 카드는 지금 이 순간의 자연스러운 결({keywords_inline})을 "
            "그대로 신뢰해도 좋다는 다정한 신호입니다."
        )

    return (
        f"**해설 · {card['nameKr']} ({'역방향' if is_reversed else '정방향'})**\n"
        f"{orientation['note']} {symbolism}\n\n"
        f"{direction_guide}\n"
        f"-# 오늘의 키워드({' · '.join(orientation['keywords'])}) 중 가장 마음에 걸리는 단어 하나만 골라 질문에 답해 보세요."
    )


def build_three_spread_commentary(
    drawn: list[tuple[str, dict[str, Any], bool]],
) -> str:
    reversed_count = sum(1 for _, _, rev in drawn if rev)
    if reversed_count == 0:
        overview = (
            "세 장 모두 정방향으로 놓여, 지나온 시간에서 오늘과 내일로 이어지는 흐름이 "
            "비교적 막힘없이 순탄하게 이어지고 있습니다."
        )
    elif reversed_count == 3:
        overview = (
            "세 장 모두 역방향으로 놓여, 바깥의 속도를 잠시 늦추고 내면의 여백과 호흡을 "
            "정돈할 때 가장 큰 힘이 돌아오는 시기입니다."
        )
    else:
        overview = (
            "정방향의 추진력과 역방향의 돌아봄이 함께 섞여 있어, 밀고 나갈 일과 "
            "잠시 숨 고를 일을 가려내면 하루가 한결 가벼워집니다."
        )

    lines = ["**세 장 흐름 해설**", overview, ""]
    role_hints = {
        "지난날": "지금의 마음을 만든 배경으로 작용했습니다.",
        "오늘": "현재 가장 또렷하게 마주한 마음의 온도입니다.",
        "내일": "앞으로 서서히 열릴 다음 페이지의 결을 예고합니다.",
    }
    for position, card, is_reversed in drawn:
        orientation = card["reversed"] if is_reversed else card["upright"]
        direction_label = "역방향" if is_reversed else "정방향"
        kw = " · ".join(orientation["keywords"])
        lines.append(
            f"**[{position}] {card['nameKr']} ({direction_label})**\n"
            f"{orientation['note']} ({kw}) — {role_hints.get(position, '')}"
        )

    return "\n".join(lines)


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
            f"**{card['arcanaLabel']} · {direction_label}**\n"
            f"_{keywords}_\n\n"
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
                f"_{' · '.join(orientation['keywords'])}_\n"
                f"{orientation['quote']}\n"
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
                    "책갈피의 한 줄 기록을 고쳐 적었습니다. `/책갈피`에서 다시 펼쳐 볼 수 있어요.",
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
        memo_preview = f"\n> {memo_text}" if memo_text else ""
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
                "오늘 출석 기록을 찾지 못했습니다. 먼저 `/출석` 으로 도장을 찍어 주세요.",
                ephemeral=True,
            )
            return
        if note_text:
            await interaction.response.send_message(
                f"오늘({self.date_key}) 출석부에 한마디를 적어 두었습니다.\n> {note_text}",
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
            f"요청을 처리하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
                "카드 이미지 렌더링 패키지(Pillow)가 아직 설치되지 않았습니다. 봇주가 `!여백` 또는 `.venv/bin/pip install --upgrade -r requirements.txt` 를 실행해 주세요.",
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
            ai_reading: str | None = None,
            ai_note: str | None = None,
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
            self.ai_reading = ai_reading
            self.gemini_reader = gemini_reader
            self.collapsible_placement = collapsible_placement

            orientation = card["reversed"] if is_reversed else card["upright"]
            direction_label = "역방향" if is_reversed else "정방향"
            keywords = " · ".join(orientation["keywords"])

            # 카드를 직접 뒤집기 전에는 카드 이름과 방향을 스포일러하지 않고 접기 안에 담아 둡니다.
            card_reveal_components: list[dict[str, Any]] = [
                {
                    "type": 10,
                    "content": (
                        f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\n"
                        f"-# {card['arcanaLabel']} · {direction_label} · {keywords}\n\n"
                        f"> {orientation['quote']}\n\n"
                        f"**오늘의 질문 하나**\n{orientation['question']}"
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

            commentary_body = build_card_commentary(card, is_reversed)
            if ai_note:
                commentary_body += f"\n\n-# {ai_note}"

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label="오늘의 카드 뒤집어 펼치기",
                    description="눌러서 뽑힌 카드의 이름, 문장, 질문과 이미지를 펼쳐 봅니다.",
                    expanded=False,
                    components=card_reveal_components,
                ),
                build_collapsible_item(
                    label="카드 해설 펼쳐 보기",
                    description="카드를 뒤집은 뒤, 문장과 키워드가 전하는 조용한 해설을 읽어 보세요.",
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
                        description="남겨 두신 고민과 뽑힌 카드의 결을 엮어 쓴 짧은 산문 해설입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": f"**여백의 맞춤 문학 해설**\n\n{ai_reading}",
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

            concern_block = f"\n\n**적어 둔 고민**\n> {concern}" if concern else ""
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\n"
                    f"-# 여백 · {mode_label} · {get_kst_date_key()}\n\n"
                    "> 잠시 숨을 고른 뒤, 아래 접힌 카드를 눌러 조용히 뒤집어 보세요."
                    f"{concern_block}"
                ),
                row,
                discord.ui.TextDisplay("-# 여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로"),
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
                f"요청을 처리하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
            result = await self.gemini_reader.generate_reading(
                user_id=interaction.user.id,
                spread_type="daily",
                drawn_cards=[("오늘의 문장", self.card, self.is_reversed)],
                concern=self.concern,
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
                        f"### 여백의 깊은 문학 해설\n"
                        f"-# {self.card['numeral']}. {self.card['nameKr']} ({direction_label}) · 오늘 남은 해설 {result['remaining_today']}회\n\n"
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
            ai_reading: str | None = None,
            ai_note: str | None = None,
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
            self.ai_reading = ai_reading
            self.gemini_reader = gemini_reader
            self.collapsible_placement = collapsible_placement

            order_labels = ["첫 번째 카드", "두 번째 카드", "세 번째 카드"]
            position_descs = {
                "지난날": "지금의 마음을 만든 지난날의 카드를 천천히 뒤집어 봅니다.",
                "오늘": "지금 이 순간 가장 또렷한 오늘의 카드를 펼쳐 봅니다.",
                "내일": "서서히 열릴 내일의 페이지를 조용히 뒤집어 봅니다.",
            }

            collapsible_items: list[dict[str, Any]] = []
            for idx, (position, card, is_reversed) in enumerate(drawn):
                orientation = card["reversed"] if is_reversed else card["upright"]
                direction_label = "역방향" if is_reversed else "정방향"
                kw = " · ".join(orientation["keywords"])
                order_prefix = order_labels[idx] if idx < len(order_labels) else f"{idx + 1}번째 카드"

                card_components: list[dict[str, Any]] = [
                    {
                        "type": 10,
                        "content": (
                            f"### [{position}] {card['numeral']}. {card['nameKr']} ({card['nameEn']})\n"
                            f"-# {card['arcanaLabel']} · {direction_label} · {kw}\n\n"
                            f"> {orientation['quote']}\n\n"
                            f"**질문 하나**\n{orientation['question']}"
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
                        description=position_descs.get(position, f"{position} 자리에 놓인 카드를 펼쳐 봅니다."),
                        expanded=False,
                        components=card_components,
                    )
                )

            spread_commentary = build_three_spread_commentary(drawn)
            if ai_note:
                spread_commentary += f"\n\n-# {ai_note}"

            collapsible_items.append(
                build_collapsible_item(
                    label="세 장 흐름 해설 펼쳐 보기",
                    description="세 장을 모두 뒤집은 뒤, 시간의 연결과 해설을 함께 읽어 보세요.",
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
                        description="남겨 두신 고민과 세 장의 흐름을 하나의 산문으로 엮어 쓴 해설입니다.",
                        expanded=False,
                        components=[
                            {
                                "type": 10,
                                "content": f"**여백의 깊은 흐름 해설**\n\n{ai_reading}",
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

            concern_block = f"\n\n**적어 둔 고민**\n> {concern}" if concern else ""
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다\n"
                    f"-# 여백 · 지난날 · 오늘 · 내일 · {get_kst_date_key()}\n\n"
                    "> 지난날부터 오늘, 그리고 내일까지 — 아래 접힌 카드를 한 장씩 천천히 뒤집어 보세요."
                    f"{concern_block}"
                ),
                row,
                discord.ui.TextDisplay("-# 여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로"),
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
                f"요청을 처리하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
            result = await self.gemini_reader.generate_reading(
                user_id=interaction.user.id,
                spread_type="three",
                drawn_cards=self.drawn,
                concern=self.concern,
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
                        f"### 여백의 깊은 흐름 해설\n"
                        f"-# {summary_names} · 오늘 남은 해설 {result['remaining_today']}회\n\n"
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
                                "• `/오늘의카드` 와 `/세장뽑기` 를 실행하면 카드가 덮인 채로 놓입니다. 접기 항목을 눌러 카드를 직접 뒤집어 확인해 보세요.\n"
                                "• 선택 옵션 `고민` 에 지금 마음을 담아 둔 짧은 문장을 적으면, 뽑힌 카드와 고민을 엮은 **여백의 맞춤 문학 해설**이 접기 안에 함께 담깁니다. (`비공개: True` 로 나만 볼 수 있습니다)\n"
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
                                "• `/출석` 을 실행하면 한국 시간(KST) 기준으로 하루 한 번 현재 24절기와 계절(봄 매화 · 여름 송엽 · 가을 단풍 · 겨울 설화)에 맞춘 서재 도장이 찍힙니다.\n"
                                "• 출석 카드 아래 접기 영역에서 **최근 7일 계절 출석 도장판 이미지**, **최근 출석 기록**, **오늘 이 서재에 다녀간 분들**을 조용히 펼쳐 볼 수 있습니다.\n"
                                "• 선택 옵션 `한마디` 또는 **오늘의 한마디 남기기** 버튼으로 그날의 짧은 메모를 함께 남길 수 있습니다."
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
                                "• `/내서재` 를 실행하면 나의 누적 출석, 책갈피, 권수·쪽수, 그리고 지금까지 가장 자주 마주친 아르카나(메이저·완드·컵·소드·펜타클) 결을 한 장의 **고서 장서표 서재 요약 이미지**로 펼쳐 줍니다.\n"
                                "• `/랭크` 에서는 프로필 이미지와 잉크 진행 바가 담긴 서재 랭크 카드를, `/순위` 에서는 이 서버의 상위 독자 순위표를 펼쳐 볼 수 있습니다.\n"
                                "• 서버 대화(1분마다 8~14쪽), `/출석`(+30쪽+연속 보너스), 타로 뽑기(+10~12쪽), 책갈피 저장(+15쪽)으로 조용히 쪽수가 쌓입니다."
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
                                "• 카드를 뽑은 뒤 **책갈피에 끼워 두기** 버튼을 누르면 짧은 한 줄 메모와 함께 저장됩니다.\n"
                                "• `/책갈피` 명령어는 본인에게만 보이는 비공개 메시지로 열리며, 이전·다음 넘기기, 한 줄 수정, 삭제를 지원합니다."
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
                                "• `/타로사전 검색어:` 에 카드 이름(`바보`, `달`, `컵 에이스`), 영문명, 코드(`M00`), 키워드(`위로`, `시작`)를 입력하면 자동완성으로 원하는 카드를 바로 찾을 수 있습니다.\n"
                                "• **메이저 아르카나 (22장)** 와 **마이너 아르카나 (56장 · 완드·컵·소드·펜타클)** 모든 카드의 정·역방향 문학 글귀, 질문, 해설, 활판 이미지를 조용히 펼쳐 읽을 수 있습니다.\n"
                                "• `비공개: True` 옵션을 선택하면 나에게만 보이는 서재 사전으로 열립니다."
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
                                    "• `!버전`: 현재 반영 버전, GitHub 동기화 여부, 미반영 커밋, 가동 시간을 확인합니다.\n"
                                    "• `!여백`: GitHub 최신 코드를 `git pull --ff-only` 로 반영하고 패키지를 동기화한 뒤 안전하게 재시작합니다."
                                ),
                            }
                        ],
                    )
                )

            self._collapsible_payload = build_collapsible_component(collapsible_items)

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    "### 여백 (Yeobaek) — 이용 안내\n"
                    "-# 오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\n\n"
                    "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    "**슬래시 명령어**\n"
                    "• `/오늘의카드` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\n"
                    "• `/세장뽑기` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\n"
                    "• `/타로사전` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\n"
                    "• `/출석` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\n"
                    "• `/내서재` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\n"
                    "• `/랭크` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\n"
                    "• `/순위` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\n"
                    "• `/책갈피` — 내가 저장한 카드와 한 줄 기록 열람 · 수정 · 삭제\n"
                    "• `/도움말` — 명령어와 이용 안내 다시 보기"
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
                "\n\n**봇주 전용 명령어**\n• `!버전` — GitHub 동기화 및 버전 목록 확인\n• `!여백` — GitHub 최신 버전 수동 반영 및 재시작"
                if is_owner
                else ""
            )
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    "### 여백 (Yeobaek) — 이용 안내\n"
                    "-# 오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\n\n"
                    "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    "**슬래시 명령어**\n"
                    "• `/오늘의카드` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\n"
                    "• `/세장뽑기` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\n"
                    "• `/타로사전` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\n"
                    "• `/출석` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\n"
                    "• `/내서재` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\n"
                    "• `/랭크` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\n"
                    "• `/순위` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\n"
                    "• `/책갈피` — 내가 저장한 카드와 한 줄 기록 열람 · 수정 · 삭제\n"
                    "• `/도움말` — 명령어와 이용 안내 다시 보기"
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
            milestone_block = f"\n\n_{milestone}_" if milestone else ""
            today_note = (summary.get("today_note") or "").strip()
            note_block = f"\n\n**오늘 남긴 한마디**\n> {today_note}" if today_note else ""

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
                    f"### {headline}\n"
                    f"-# 여백 서재 출석부 · {summary['date_key']} · {self.solar_term['name']}({self.solar_term['hanja']}) {self.solar_term['motif_name']} · {chapter_title}\n\n"
                    f"> {quote}{milestone_block}\n\n"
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
                f"출석부를 처리하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
            note_block = f"\n\n**오늘 남긴 한마디**\n> {today_note}" if today_note else ""

            items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {headline}\n"
                    f"-# 여백 서재 출석부 · {self.summary['date_key']} · {self.solar_term['name']}({self.solar_term['hanja']}) {self.solar_term['motif_name']} · {self.chapter_title}\n\n"
                    f"> {self.quote}\n\n"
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
            profile: dict[str, Any],
            reader_name: str,
            leaderboard: list[dict[str, Any]],
            image_filename: str | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.profile = profile
            self.reader_name = reader_name
            self.leaderboard = leaderboard
            self.image_filename = image_filename
            self.collapsible_placement = collapsible_placement

            lv = int(profile["level"])
            tier = get_rank_tier_title(lv)
            rank_label = (
                f"서버 #{profile['rank_position']}위 / {profile['total_members']}명"
                if int(profile.get("total_members", 0)) > 0
                else "개인 서재 기록"
            )

            collapsible_items = [
                build_collapsible_item(
                    label="상세 독서 기록 · 쪽수 적립 기준 펼쳐 보기",
                    description="대화, 출석, 타로, 책갈피 활동 내역과 쪽수 적립 안내를 확인합니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_rank_detail_text(profile),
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
                            ),
                        }
                    ],
                ),
            ]
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            container_items: list[Any] = [
                discord.ui.TextDisplay(
                    f"### {reader_name}님의 서재 랭크 카드\n"
                    f"-# {rank_label} · 제{lv}권 ({tier}) · {profile['current_pages']:,} / {profile['needed_pages']:,}쪽 ({profile['progress_pct']}%)"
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
            container_items.append(
                discord.ui.TextDisplay(
                    f"-# 여백 서재 랭크 · 누적 {profile['total_pages']:,}쪽 · {get_kst_date_key()}"
                )
            )
            container = discord.ui.Container(*container_items, accent_colour=COLOR_UPRIGHT)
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
                    f"### {reader_name}님의 서재 랭크 카드\n"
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
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /순위 뷰"""

        def __init__(
            self,
            guild_name: str,
            entries: list[dict[str, Any]],
            viewer_id: int,
            viewer_profile: dict[str, Any],
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=300)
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
                                    "**쪽수 적립 기준**\n"
                                    "• 서버 대화: 1분마다 `8~14쪽`\n"
                                    "• `/출석`: `+30쪽` (연속 출석 시 최대 `+30쪽` 보너스)\n"
                                    "• `/오늘의카드` · `/세장뽑기`: `+10~12쪽` (3분 쿨다운)\n"
                                    "• 책갈피 저장: `+15쪽`\n\n"
                                    "**서재 칭호 단계**\n"
                                    "제1권 첫 페이지를 연 독자 → 제3권 여백을 채우는 이 → 제6권 조용한 서재의 단골 → "
                                    "제10권 계절을 기록하는 문장가 → 제15권 오래된 서재의 사서 → 제25권 달빛 아래 책장을 넘기는 이 → 제40권 여백의 고전"
                                ),
                            }
                        ],
                    )
                ]
            )
            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### {guild_name} — 여백 서재 순위표\n"
                    f"-# 조용히 책장을 넘기며 쌓아 올린 독자들의 기록 · {get_kst_date_key()}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    build_leaderboard_text(
                        entries,
                        viewer_id=viewer_id,
                        viewer_profile=viewer_profile,
                    )
                ),
                discord.ui.TextDisplay("-# /랭크 로 나만의 서재 랭크 카드 이미지를 펼쳐 볼 수 있습니다."),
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
                    f"### {guild_name} — 여백 서재 순위표\n"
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
                                f"**정방향 키워드** · _{up_kw}_\n\n"
                                f"> {up['quote']}\n\n"
                                f"**오늘의 질문 하나**\n{up['question']}\n\n"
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
                                f"**역방향 키워드** · _{rev_kw}_\n\n"
                                f"> {rev['quote']}\n\n"
                                f"**오늘의 질문 하나**\n{rev['question']}\n\n"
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
                    f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\n"
                    f"-# 여백 78장 서재 도감 · {card['arcanaLabel']} · 코드 `{card['code']}`\n\n"
                    f"> {symbolism}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**정방향** — {up_kw}\n"
                    f"**역방향** — {rev_kw}\n"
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
                    f"### {card['numeral']}. {card['nameKr']} ({card['nameEn']})\n"
                    f"-# 여백 78장 서재 도감 · {card['arcanaLabel']} · 코드 `{card['code']}`\n\n"
                    f"> {symbolism}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**정방향** · _{' · '.join(up['keywords'])}_\n"
                    f"> {up['quote']}\n"
                    f"**질문:** {up['question']}\n"
                    f"-# {up['note']}"
                ),
                discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                discord.ui.TextDisplay(
                    f"**역방향** · _{' · '.join(rev['keywords'])}_\n"
                    f"> {rev['quote']}\n"
                    f"**질문:** {rev['question']}\n"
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
                    f"### {reader_name}님의 서재\n"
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
                    f"### {reader_name}님의 서재\n"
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
                        f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\n"
                        f"-# 여백 · {self.mode_label} · {get_kst_date_key()}\n\n"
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
                            f"### {self.card['numeral']}. {self.card['nameKr']} ({self.card['nameEn']})\n"
                            f"-# {self.card['arcanaLabel']} · {direction_label} · {keywords}\n\n"
                            f"> {orientation['quote']}"
                        ),
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.TextDisplay(
                            f"**오늘의 질문 하나**\n{orientation['question']}"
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
                f"카드를 갱신하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다 ({revealed_count}/3)\n"
                    "-# 아래 버튼을 눌러 지난날 · 오늘 · 내일 카드를 한 장씩 뒤집어 보세요."
                ),
            ]

            gallery_items: list[Any] = []
            for idx, ((position, card, is_reversed), fname) in enumerate(zip(self.drawn, self.image_filenames)):
                items.append(discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small))
                if not self.revealed[idx]:
                    items.append(
                        discord.ui.TextDisplay(
                            f"**[{position}] 아직 덮여 있는 카드**\n"
                            "-# 아래 버튼을 눌러 조용히 뒤집어 보세요."
                        )
                    )
                else:
                    orientation = card["reversed"] if is_reversed else card["upright"]
                    direction_label = "역방향" if is_reversed else "정방향"
                    kw = " · ".join(orientation["keywords"])
                    items.append(
                        discord.ui.TextDisplay(
                            f"**[{position}] {card['nameKr']} · {direction_label}**\n"
                            f"-# {kw}\n"
                            f"> {orientation['quote']}\n"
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
                f"세 장 카드를 갱신하는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
                description="`/오늘의카드`나 `/세장뽑기`로 카드를 펼친 뒤, 마음에 남는 문장을 책갈피에 끼워 보세요.",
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
                value=f"> {card['quote']}\n질문: {card['question']}",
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

    async def award_tarot_pages(self, interaction: discord.Interaction, amount: int) -> None:
        guild_id = interaction.guild_id or 0
        key = (guild_id, interaction.user.id)
        now_ts = time.monotonic()
        if now_ts - self._tarot_xp_cooldowns.get(key, 0.0) < 180.0:
            return
        self._tarot_xp_cooldowns[key] = now_ts
        reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
        try:
            await self.storage.add_rank_pages(
                guild_id=guild_id,
                user_id=interaction.user.id,
                display_name=reader_name,
                delta_pages=amount,
                source="tarot",
            )
        except Exception as exc:
            print(f"[여백] 타로 쪽수 적립 생략: {exc}")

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
                        await self.storage.add_rank_pages(
                            guild_id=message.guild.id,
                            user_id=message.author.id,
                            display_name=reader_name,
                            delta_pages=gain,
                            source="message",
                        )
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
                    description=f"반영된 버전: `{version_label}`\n24시간 상시 구동 상태로 정상 복귀했습니다.",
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
        f"명령어를 실행하는 중 오류가 발생했습니다: `{type(original).__name__}: {original}`",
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


@bot.tree.command(name="오늘의카드", description="하루 한 장, 오늘의 문장과 질문 하나를 펼쳐 봅니다.")
@app_commands.describe(
    방식="오늘의 고정 카드를 볼지, 새로운 한 장을 뽑을지 고릅니다.",
    고민="마음속 짧은 고민 (선택 · 입력 시 카드와 고민을 엮은 여백의 맞춤 문학 해설이 함께 열립니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다. (고민을 적을 때 추천)",
)
@app_commands.choices(
    방식=[
        app_commands.Choice(name="오늘의 고정 카드 (하루 한 장)", value="daily"),
        app_commands.Choice(name="새로운 카드 한 장 뽑기", value="random"),
    ]
)
async def slash_daily_card(
    interaction: discord.Interaction,
    방식: app_commands.Choice[str] | None = None,
    고민: str | None = None,
    비공개: bool = False,
) -> None:
    mode = 방식.value if 방식 else "daily"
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
    await bot.award_tarot_pages(interaction, 10)
    await bot.storage.record_arcana_draws(interaction.user.id, [str(card.get("arcana", ""))])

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
                ai_reading=ai_reading,
                ai_note=ai_note,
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
                date_key=get_kst_date_key(),
            )
            if res["ok"]:
                embed.add_field(
                    name="여백의 맞춤 문학 해설",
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


@bot.tree.command(name="세장뽑기", description="지난날과 오늘, 그리고 내일의 흐름을 세 장의 카드로 펼칩니다.")
@app_commands.describe(
    고민="세 장의 흐름으로 읽어 보고 싶은 짧은 고민 (선택 · 입력 시 맞춤 흐름 해설이 함께 열립니다)",
    비공개="나에게만 조용히 보이게 할지 선택합니다. (고민을 적을 때 추천)",
)
async def slash_three_cards(
    interaction: discord.Interaction,
    고민: str | None = None,
    비공개: bool = False,
) -> None:
    clean_concern = (고민 or "").strip()[:180]
    drawn = draw_three_cards(bot.deck)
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
    await bot.award_tarot_pages(interaction, 12)
    await bot.storage.record_arcana_draws(
        interaction.user.id,
        [str(c.get("arcana", "")) for _, c, _ in drawn],
    )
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
                ai_reading=ai_reading,
                ai_note=ai_note,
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
                date_key=get_kst_date_key(),
            )
            if res["ok"]:
                embed.add_field(
                    name="여백의 깊은 흐름 해설",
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


@bot.tree.command(name="랭크", description="서재 랭크 카드(이미지)와 현재 권수·쪽수·서버 순위를 펼쳐 봅니다.")
@app_commands.describe(대상="랭크 카드를 확인할 독자 (비워 두면 본인의 랭크 카드를 봅니다)")
async def slash_rank(
    interaction: discord.Interaction,
    대상: discord.Member | None = None,
) -> None:
    target = 대상 or interaction.user
    if target.bot:
        await interaction.response.send_message(
            "봇은 서재 랭크 카드를 보유하지 않습니다.",
            ephemeral=True,
        )
        return

    guild_id = interaction.guild_id or 0
    reader_name = getattr(target, "display_name", "") or target.name
    profile = await bot.storage.get_rank_profile(
        guild_id=guild_id,
        user_id=target.id,
        display_name=reader_name,
    )
    leaderboard = await bot.storage.get_leaderboard(guild_id=guild_id, limit=10)
    tier_title = get_rank_tier_title(int(profile["level"]))

    if HAS_COMPONENTS_V2:
        await interaction.response.defer()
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
            )
            raw_files.append((image_filename, png_bytes))

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: RankCollapsibleV2View(
                profile=profile,
                reader_name=reader_name,
                leaderboard=leaderboard,
                image_filename=image_filename,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: RankV2View(
                profile=profile,
                reader_name=reader_name,
                leaderboard=leaderboard,
                image_filename=image_filename,
            ),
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
            )
            fname = f"rank_{target.id}.png"
            files.append(discord.File(io.BytesIO(png_bytes), filename=fname))
            embed.set_image(url=f"attachment://{fname}")
        await interaction.response.send_message(embed=embed, files=files)


@bot.tree.command(name="순위", description="이 서재에서 가장 많은 쪽수를 쌓은 독자 순위표를 펼쳐 봅니다.")
async def slash_leaderboard(interaction: discord.Interaction) -> None:
    guild_id = interaction.guild_id or 0
    guild_name = interaction.guild.name if interaction.guild else "개인 서재"
    reader_name = getattr(interaction.user, "display_name", "") or interaction.user.name
    entries = await bot.storage.get_leaderboard(guild_id=guild_id, limit=10)
    viewer_profile = await bot.storage.get_rank_profile(
        guild_id=guild_id,
        user_id=interaction.user.id,
        display_name=reader_name,
    )

    if HAS_COMPONENTS_V2:
        await interaction.response.defer()
        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: LeaderboardCollapsibleV2View(
                guild_name=guild_name,
                entries=entries,
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
                collapsible_placement=placement,
            ),
            raw_files=[],
            make_button_fallback_view=lambda: LeaderboardFallbackV2View(
                guild_name=guild_name,
                entries=entries,
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
            ),
        )
    else:
        embed = discord.Embed(
            title=f"{guild_name} — 여백 서재 순위표",
            description=build_leaderboard_text(
                entries,
                viewer_id=interaction.user.id,
                viewer_profile=viewer_profile,
            ),
            color=COLOR_UPRIGHT,
        )
        embed.set_footer(text=f"여백 서재 랭크 · {get_kst_date_key()}")
        await interaction.response.send_message(embed=embed)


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
            f"서재 도감에서 **「{검색어}」** 와 맞는 카드를 찾지 못했습니다.\n"
            "-# 예시: `바보`, `달`, `별`, `컵 에이스`, `소드 3`, `M00` 또는 키워드(`위로`, `시작`)로 검색해 보세요.",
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
            "오늘의 문장 사이에 조용히 끼워 두는 문학 타로 카드, 여백입니다.\n"
            "> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다."
        ),
        color=COLOR_UPRIGHT,
    )
    embed.add_field(
        name="슬래시 명령어",
        value=(
            "• `/오늘의카드` — 하루 한 장 고정 카드 또는 새로운 한 장 뽑기\n"
            "• `/세장뽑기` — 지난날 · 오늘 · 내일의 흐름을 세 장으로 펼치기\n"
            "• `/타로사전` — 78장 서재 도감에서 원하는 카드 정·역방향 검색\n"
            "• `/출석` — 24절기 계절 도장 찍기 · 7일 도장판과 짧은 문장\n"
            "• `/내서재` — 출석·책갈피·랭크·아르카나 결을 한 장의 서재 요약표로 보기\n"
            "• `/랭크` — 나의 서재 랭크 카드 이미지와 권수·쪽수 확인\n"
            "• `/순위` — 이 서재의 독자 순위표(상위 10명) 펼쳐 보기\n"
            "• `/책갈피` — 저장해 둔 카드와 한 줄 기록 열람 · 수정 · 삭제\n"
            "• `/도움말` — 명령어와 이용 안내 다시 보기"
        ),
        inline=False,
    )
    embed.add_field(
        name="이용 팁",
        value=(
            "• 카드 아래 접기 영역에서 카드를 직접 뒤집어 **이름·문장·이미지**와 **해설**을 펼쳐 볼 수 있습니다.\n"
            "• `/오늘의카드` · `/세장뽑기` 에서 `고민` 을 적거나 **깊은 문학 해설 읽기** 버튼을 누르면 여백의 맞춤 산문 해설을 받아 볼 수 있습니다.\n"
            "• `/타로사전` 으로 궁금한 카드의 이름·영문·코드·키워드를 입력해 78장 도감을 바로 찾아보세요.\n"
            "• `/출석` 으로 하루 한 번 24절기 계절 도장을 찍고, `/내서재` · `/랭크` 에서 나의 서재 기록을 확인해 보세요."
        ),
        inline=False,
    )
    if is_owner:
        embed.add_field(
            name="봇주 전용 관리 명령어",
            value=(
                "• `!버전` — GitHub 동기화 상태와 반영된 버전 목록 확인\n"
                "• `!여백` — GitHub 최신 버전 수동 반영 및 안전 재시작"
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
                "현재 폴더가 Git 저장소로 연결되어 있지 않습니다.\n"
                "우분투 서버에서 `git init && git remote add origin <GitHub주소>` 로 연결하면 "
                "`!버전` 과 `!여백` 을 바로 사용하실 수 있습니다."
            ),
            color=COLOR_SYNC_WARN,
        )
        embed.add_field(
            name="24시간 구동 상태",
            value=f"가동 시간: `{format_uptime(bot.started_at)}` · 내장 덱: `{len(bot.deck)}장`",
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

    current_tag_text = f" · 태그 `{report['current_tag']}`" if report["current_tag"] else ""
    embed.add_field(
        name="현재 반영된 버전",
        value=(
            f"브랜치: `{report['branch']}` · 커밋 `{report['local_hash']}`{current_tag_text}\n"
            f"{report['local_subject']} ({report['local_date']})"
        ),
        inline=False,
    )

    if report["remote_url"]:
        embed.add_field(
            name="연결된 GitHub 저장소",
            value=f"`{report['remote_url']}` (원격 최신: `{report['remote_hash'] or '확인 불가'}`)",
            inline=False,
        )

    if report["applied_versions"]:
        version_lines = "\n".join(report["applied_versions"])
    else:
        version_lines = "_기록된 버전 이력이 없습니다._"

    embed.add_field(
        name=report["applied_versions_title"],
        value=version_lines[:1000],
        inline=False,
    )

    if report["pending_commits"]:
        pending_text = "\n".join(report["pending_commits"])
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
                f"현재 버전 `{result['new_version']}` 이 GitHub 원격 저장소와 완전히 동기화되어 있습니다.\n"
                "재시작 없이 24시간 구동을 계속 유지합니다."
            ),
            color=COLOR_SYNC_OK,
        )
        await status_msg.edit(content=None, embed=embed)
        return

    applied_summary = "\n".join(result["pulled_commits"]) if result["pulled_commits"] else "패키지 및 환경 동기화가 반영되었습니다."
    pip_note = "\n· `requirements.txt` 패키지 자동 업그레이드/동기화 완료" if result["pip_updated"] else ""

    embed = discord.Embed(
        title="GitHub 업데이트 반영 완료 — 잠시 후 재시작합니다",
        description=(
            f"이전 `{result['old_hash']}` → 최신 `{result['new_version']}`{pip_note}\n\n"
            f"**새로 반영된 변경 목록**\n{applied_summary[:900]}"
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
            "[오류] .env 파일에서 DISCORD_TOKEN 을 찾을 수 없습니다.\n"
            "기존 .env 파일에 DISCORD_TOKEN=발급받은토큰 형식으로 들어 있는지 확인해 주세요."
        )
    bot.run(token)


if __name__ == "__main__":
    main()
