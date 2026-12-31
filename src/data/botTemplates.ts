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

- 슬래시 명령어: /오늘의카드, /세장뽑기, /출석, /랭크, /순위, /책갈피, /도움말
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
    render_rank_card_png_bytes,
)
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


def build_attendance_stamp_board_text(summary: dict[str, Any]) -> str:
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
    return (
        f"**최근 7일 출석 도장판**\\n"
        f"\`{strip}\`\\n\\n"
        + "\\n".join(detail_lines)
        + f"\\n\\n-# 최장 연속 출석 **{summary.get('longest_streak', 0)}일** · 이번 달 **{summary.get('month_days', 0)}일** · 첫 방문 **{first_date}**"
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
) -> discord.Embed:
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
            f"**{chapter_title}** · 누적 **{summary['total_days']}일** · 연속 **{summary['current_streak']}일째** · 이번 달 **{summary['month_days']}일**\\n\\n"
            f"> {quote}{milestone_line}{note_line}"
        ),
        color=COLOR_PAPER if already else COLOR_UPRIGHT,
    )
    if expanded:
        embed.add_field(
            name="최근 7일 출석 도장판",
            value=build_attendance_stamp_board_text(summary)[:1024],
            inline=False,
        )
        embed.add_field(
            name="최근 출석 기록",
            value=build_attendance_history_text(summary)[:1024],
            inline=False,
        )
    embed.set_footer(text=f"여백 서재 출석부 · {summary['date_key']} · KST 기준")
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
        f"**서재 독서 기록 상세**\\n"
        f"• 현재 권수: **제{profile['level']}권 ({get_rank_tier_title(int(profile['level']))})**\\n"
        f"• 누적 쪽수: **{profile['total_pages']:,}쪽** (다음 권까지 **{remaining:,}쪽** 남음)\\n"
        f"• 활동 내역: 대화 **{profile['message_count']:,}회** · 출석 **{profile['attendance_count']:,}일** · "
        f"타로 **{profile['tarot_count']:,}회** · 책갈피 **{profile['bookmark_count']:,}건**\\n\\n"
        "**쪽수(경험치)가 조용히 쌓이는 순간**\\n"
        "• 서버 대화: 1분마다 \`8~14쪽\`\\n"
        "• \`/출석\` 서재 도장: \`+30쪽\` (연속 출석 시 최대 \`+30쪽\` 추가)\\n"
        "• \`/오늘의카드\` · \`/세장뽑기\`: \`+10~12쪽\` (3분 쿨다운)\\n"
        "• 책갈피 저장: \`+15쪽\`"
    )


def build_leaderboard_text(
    entries: list[dict[str, Any]],
    *,
    viewer_id: int | None = None,
    viewer_profile: dict[str, Any] | None = None,
) -> str:
    if not entries:
        return "_아직 이 서재에 쌓인 독서 기록이 없습니다. 대화나 \`/출석\`, \`/오늘의카드\` 로 첫 쪽을 채워 보세요._"

    lines = ["**이 서재의 독자 순위표 (상위 10명)**"]
    for idx, row in enumerate(entries, start=1):
        uid = int(row["user_id"])
        lv = int(row["level"])
        tier = get_rank_tier_title(lv)
        marker = " **(나)**" if (viewer_id is not None and uid == viewer_id) else ""
        lines.append(
            f"**{idx}위.** <@{uid}>{marker} — 제{lv}권 · {tier} · \`{int(row['total_pages']):,}쪽\`"
        )

    if viewer_profile and int(viewer_profile.get("rank_position", 0)) > len(entries):
        v_lv = int(viewer_profile["level"])
        lines.append(
            f"\\n-# 나의 현재 자리: **{viewer_profile['rank_position']}위 / {viewer_profile['total_members']}명** "
            f"(제{v_lv}권 · {int(viewer_profile['total_pages']):,}쪽)"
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
        f"**해설 · {card['nameKr']} ({'역방향' if is_reversed else '정방향'})**\\n"
        f"{orientation['note']} {symbolism}\\n\\n"
        f"{direction_guide}\\n"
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
            f"**[{position}] {card['nameKr']} ({direction_label})**\\n"
            f"{orientation['note']} ({kw}) — {role_hints.get(position, '')}"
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
            self.collapsible_placement = collapsible_placement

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
                            "content": build_card_commentary(card, is_reversed),
                        }
                    ],
                ),
            ]
            self._collapsible_payload = build_collapsible_component(collapsible_items)

            save_btn = ActionButton(
                label="책갈피에 끼워 두기",
                style=discord.ButtonStyle.secondary,
                handler=self._on_save,
            )
            row = discord.ui.ActionRow()
            row.add_item(save_btn)

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\\n"
                    f"-# 여백 · {mode_label} · {get_kst_date_key()}\\n\\n"
                    "> 잠시 숨을 고른 뒤, 아래 접힌 카드를 눌러 조용히 뒤집어 보세요."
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
                f"책갈피를 여는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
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

    class ThreeCardsCollapsibleV2View(discord.ui.LayoutView):
        """Discord Components V2 네이티브 접기(Collapsible, type=24) 기반 /세장뽑기 뷰 (한 장씩 뒤집기 체험)"""

        def __init__(
            self,
            storage: BookmarkStorage,
            author_id: int,
            drawn: list[tuple[str, dict[str, Any], bool]],
            cards_payload: list[dict[str, Any]],
            image_filenames: list[str] | None = None,
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.drawn = drawn
            self.cards_payload = cards_payload
            self.image_filenames = image_filenames or []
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
                        description=position_descs.get(position, f"{position} 자리에 놓인 카드를 펼쳐 봅니다."),
                        expanded=False,
                        components=card_components,
                    )
                )

            collapsible_items.append(
                build_collapsible_item(
                    label="세 장 흐름 해설 펼쳐 보기",
                    description="세 장을 모두 뒤집은 뒤, 시간의 연결과 해설을 함께 읽어 보세요.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": build_three_spread_commentary(drawn),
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

            container = discord.ui.Container(
                discord.ui.TextDisplay(
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다\\n"
                    f"-# 여백 · 지난날 · 오늘 · 내일 · {get_kst_date_key()}\\n\\n"
                    "> 지난날부터 오늘, 그리고 내일까지 — 아래 접힌 카드를 한 장씩 천천히 뒤집어 보세요."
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
                f"책갈피를 여는 중 오류가 발생했습니다: \`{type(error).__name__}: {error}\`",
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
                    label="카드 뒤집어 펼치기 · 해설 사용법",
                    description="처음에는 카드가 덮여 있으며, 접기 항목을 눌러 직접 뒤집어 확인합니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/오늘의카드\` 를 실행하면 카드가 덮인 채로 놓입니다. **오늘의 카드 뒤집어 펼치기**를 누르면 카드 이름, 문장, 질문과 활판 이미지가 한 번에 열립니다.\\n"
                                "• \`/세장뽑기\` 에서는 **지난날 → 오늘 → 내일** 카드를 한 장씩 직접 뒤집어 본 뒤, 맨 아래 **세 장 흐름 해설**을 펼쳐 읽을 수 있습니다.\\n"
                                "• 역방향 카드가 나오면 일러스트가 180° 뒤집혀 표시됩니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="서재 출석부 (/출석) 이용 방법",
                    description="하루 한 번 조용히 도장을 찍고 7일 도장판과 칭호를 쌓아 갑니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/출석\` 을 실행하면 한국 시간(KST) 기준으로 하루 한 번 서재 도장이 찍히며, 짧은 문학 문장과 누적·연속 출석 기록이 함께 열립니다.\\n"
                                "• 출석 카드 아래 접기 영역에서 **최근 7일 출석 도장판 이미지**, **최근 출석 기록**, **오늘 이 서재에 다녀간 분들**을 조용히 펼쳐 볼 수 있습니다.\\n"
                                "• 선택 옵션 \`한마디\` 또는 **오늘의 한마디 남기기** 버튼으로 그날의 짧은 메모를 함께 남길 수 있습니다."
                            ),
                        }
                    ],
                ),
                build_collapsible_item(
                    label="서재 랭크 카드 (/랭크 · /순위) 안내",
                    description="대화, 출석, 타로 뽑기로 쪽수를 모아 나만의 랭크 카드를 채워 갑니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• \`/랭크\` 를 실행하면 프로필 이미지, 서버 순위, 현재 권수(레벨), 칭호, 잉크 진행 바가 담긴 **여백 서재 랭크 카드 이미지**가 생성됩니다.\\n"
                                "• 서버 대화(1분마다 8~14쪽), \`/출석\`(+30쪽+연속 보너스), 타로 뽑기(+10~12쪽), 책갈피 저장(+15쪽)으로 조용히 쪽수가 쌓입니다.\\n"
                                "• \`/순위\` 또는 랭크 카드 아래 접기 영역에서 이 서버의 상위 독자 순위표를 펼쳐 볼 수 있습니다."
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
                    label=f"78장 문학 타로 덱 구성 안내 (총 {deck_count}장)",
                    description="메이저 22장 + 마이너 56장의 정·역방향 문학 글귀가 내장되어 있습니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• **메이저 아르카나 (22장)**: 삶의 큰 국면과 마음의 태도를 비춥니다.\\n"
                                "• **마이너 아르카나 (56장)**: 완드(불) · 컵(물) · 소드(바람) · 펜타클(대지) 각 14장으로 이루어져 있습니다.\\n"
                                "• 모든 카드에 정방향·역방향 문학 글귀, 키워드, 오늘의 질문 하나가 개별 수록되어 있습니다."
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
                    "• \`/출석\` — 오늘의 서재에 도장 찍기 · 7일 도장판과 짧은 문장\\n"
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
                    "• \`/출석\` — 오늘의 서재에 도장 찍기 · 7일 도장판과 짧은 문장\\n"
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
            collapsible_placement: str = "inside_container",
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.summary = summary
            self.chapter_title = chapter_title
            self.quote = quote
            self.image_filename = image_filename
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
                    "content": build_attendance_stamp_board_text(summary),
                }
            ]
            if image_filename:
                board_components.append(
                    {
                        "type": 12,
                        "items": [
                            {
                                "media": {"url": f"attachment://{image_filename}"},
                                "description": f"여백 서재 출석 도장판 ({summary['date_key']})",
                            }
                        ],
                    }
                )

            collapsible_items: list[dict[str, Any]] = [
                build_collapsible_item(
                    label="최근 7일 출석 도장판 펼쳐 보기",
                    description="지난 일주일의 발자국 도장판과 최장 연속 출석 기록을 확인합니다.",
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
                    f"-# 여백 서재 출석부 · {summary['date_key']} · {chapter_title}\\n\\n"
                    f"> {quote}{milestone_block}\\n\\n"
                    f"누적 **{summary['total_days']}일** · 연속 **{summary['current_streak']}일째** · 이번 달 **{summary['month_days']}일**"
                    f"{note_block}"
                ),
                row,
                discord.ui.TextDisplay("-# 여백 · 하루의 틈에 조용히 찍어 두는 서재 도장"),
                accent_colour=COLOR_PAPER if already else COLOR_UPRIGHT,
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
        ) -> None:
            super().__init__(timeout=600)
            self.storage = storage
            self.author_id = author_id
            self.summary = summary
            self.chapter_title = chapter_title
            self.quote = quote
            self.reader_name = reader_name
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
                    f"-# 여백 서재 출석부 · {self.summary['date_key']} · {self.chapter_title}\\n\\n"
                    f"> {self.quote}\\n\\n"
                    f"누적 **{self.summary['total_days']}일** · 연속 **{self.summary['current_streak']}일째** · 이번 달 **{self.summary['month_days']}일**"
                    f"{note_block}"
                )
            ]
            if self.show_board:
                items.extend(
                    [
                        discord.ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small),
                        discord.ui.TextDisplay(build_attendance_stamp_board_text(self.summary)),
                    ]
                )
                if HAS_PIL:
                    items.append(
                        discord.ui.MediaGallery(
                            discord.MediaGalleryItem(
                                f"attachment://{self.image_filename}",
                                description=f"여백 서재 출석 도장판 ({self.summary['date_key']})",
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
                    f"### {reader_name}님의 서재 랭크 카드\\n"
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
                                    "**쪽수 적립 기준**\\n"
                                    "• 서버 대화: 1분마다 \`8~14쪽\`\\n"
                                    "• \`/출석\`: \`+30쪽\` (연속 출석 시 최대 \`+30쪽\` 보너스)\\n"
                                    "• \`/오늘의카드\` · \`/세장뽑기\`: \`+10~12쪽\` (3분 쿨다운)\\n"
                                    "• 책갈피 저장: \`+15쪽\`\\n\\n"
                                    "**서재 칭호 단계**\\n"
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
                    f"### {guild_name} — 여백 서재 순위표\\n"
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
        db_path = Path(os.getenv("DB_PATH", str(DATA_DIR / "yeobaek.db")))
        self.storage = BookmarkStorage(db_path)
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
            f"discord.py {discord.__version__} · V2={HAS_COMPONENTS_V2} · Pillow={HAS_PIL})"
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


@bot.tree.command(name="오늘의카드", description="하루 한 장, 오늘의 문장과 질문 하나를 펼쳐 봅니다.")
@app_commands.describe(방식="오늘의 고정 카드를 볼지, 새로운 한 장을 뽑을지 고릅니다.")
@app_commands.choices(
    방식=[
        app_commands.Choice(name="오늘의 고정 카드 (하루 한 장)", value="daily"),
        app_commands.Choice(name="새로운 카드 한 장 뽑기", value="random"),
    ]
)
async def slash_daily_card(
    interaction: discord.Interaction,
    방식: app_commands.Choice[str] | None = None,
) -> None:
    mode = 방식.value if 방식 else "daily"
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
    if HAS_COMPONENTS_V2:
        await interaction.response.defer()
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
        )
    else:
        embed = build_single_card_embed(card, is_reversed, mode_label, expanded=False)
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
        await interaction.response.send_message(embed=embed, view=fallback_view)


@bot.tree.command(name="세장뽑기", description="지난날과 오늘, 그리고 내일의 흐름을 세 장의 카드로 펼칩니다.")
async def slash_three_cards(interaction: discord.Interaction) -> None:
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
    if HAS_COMPONENTS_V2:
        await interaction.response.defer()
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

        await _send_collapsible_v2_message(
            interaction=interaction,
            make_collapsible_view=lambda placement: ThreeCardsCollapsibleV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                drawn=drawn,
                cards_payload=cards_payload,
                image_filenames=image_filenames,
                collapsible_placement=placement,
            ),
            raw_files=raw_files,
            make_button_fallback_view=lambda: ThreeCardsV2View(
                storage=bot.storage,
                author_id=interaction.user.id,
                drawn=drawn,
                cards_payload=cards_payload,
            ),
        )
    else:
        embed = build_three_cards_embed(drawn, expanded=False)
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
        await interaction.response.send_message(embed=embed, view=fallback_view)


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
            ),
        )
    else:
        embed = build_attendance_embed(summary, chapter_title, quote, expanded=False)
        view = AttendanceFallbackView(
            storage=bot.storage,
            author_id=interaction.user.id,
            summary=summary,
            chapter_title=chapter_title,
            quote=quote,
        )
        await interaction.response.send_message(embed=embed, view=view)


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
            "• \`/출석\` — 오늘의 서재에 도장 찍기 · 7일 도장판과 짧은 문장\\n"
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
            "• \`/출석\` 으로 하루 한 번 서재 도장을 찍고, \`/랭크\` 에서 나만의 서재 랭크 카드를 확인해 보세요.\\n"
            "• 마음에 남는 문장은 **책갈피에 끼워 두기** 버튼으로 한 줄 기록과 함께 보관하세요."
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
        return await self.get_rank_profile(guild_id, user_id, display_name=display_name)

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
            else:
                rank_position = total_members + 1
                total_members = max(total_members, 1)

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
            "message_count": message_count,
            "attendance_count": attendance_count,
            "tarot_count": tarot_count,
            "bookmark_count": bookmark_count,
        }

    async def get_leaderboard(self, guild_id: int, limit: int = 10) -> list[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cur = await db.execute(
                """
                SELECT user_id, display_name, total_pages, message_count, attendance_count, tarot_count, bookmark_count
                FROM user_ranks
                WHERE guild_id = ?
                ORDER BY total_pages DESC, user_id ASC
                LIMIT ?
                """,
                (guild_id, limit),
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
        return results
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
`;

export const REQUIREMENTS_TXT_CONTENT = `discord.py>=2.6.0
python-dotenv>=1.0.1
aiosqlite>=0.20.0
Pillow>=10.4.0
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
  - \`/오늘의카드\` — 하루 한 장, 오늘의 문장 (고정 일일 카드 / 새로 뽑기 선택, 책갈피 저장)
  - \`/세장뽑기\` — 지난날과 오늘, 그리고 내일 (3장 흐름 스프레드, 책갈피 저장)
  - \`/출석\` — 오늘의 서재 출석 도장 (7일 도장판 PNG 이미지, 연속·누적 출석, 서재 칭호, 오늘의 한마디)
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
3. 기존 \`.env\` 파일에 \`DISCORD_TOKEN\` 이 들어 있는지 확인 (선택적으로 \`OWNER_ID=봇주디스코드ID\`, \`GUILD_ID=테스트서버ID\` 추가 가능)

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
      summary: 'Components V2 접기(Collapsible) 카드 뒤집기·서재 출석부·랭크 카드, /오늘의카드·/세장뽑기·/출석·/랭크·/순위·/책갈피·/도움말, !버전·!여백',
      content: BOT_PY_CONTENT,
    },
    {
      filename: 'card_renderer.py',
      label: '카드·도장·랭크 이미지 생성기',
      language: 'python',
      summary: 'Pillow 기반 78장 활판 타로 카드, 서재 7일 출석 도장판, 장서표 스타일 랭크 카드 PNG 렌더링',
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
      label: '책갈피·출석·랭크 DB',
      language: 'python',
      summary: 'aiosqlite 기반 책갈피, 서재 출석부(누적·연속·7일), 서재 랭크·순위표 저장 모듈',
      content: STORAGE_PY_CONTENT,
    },
    {
      filename: 'requirements.txt',
      label: '의존성 목록',
      language: 'text',
      summary: 'discord.py, python-dotenv, aiosqlite 필수 패키지 목록',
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
