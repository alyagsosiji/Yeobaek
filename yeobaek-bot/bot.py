"""
여백 (Yeobaek) — 문학 타로 디스코드 봇
오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.

- 슬래시 명령어: /오늘의카드, /세장뽑기, /책갈피, /도움말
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
import traceback
from pathlib import Path
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands, tasks
from dotenv import load_dotenv

from card_renderer import HAS_PIL, render_card_png_bytes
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
        memo_preview = f"\n> {memo_text}" if memo_text else ""
        await interaction.response.send_message(
            f"책갈피 #{saved_id} 에 조용히 끼워 두었습니다.{memo_preview}",
            ephemeral=True,
        )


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
                    f"### 오늘의 카드 한 장을 책상 위에 내려두었습니다\n"
                    f"-# 여백 · {mode_label} · {get_kst_date_key()}\n\n"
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
                f"책갈피를 여는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
                    f"### 세 장의 카드를 책상 위에 나란히 내려두었습니다\n"
                    f"-# 여백 · 지난날 · 오늘 · 내일 · {get_kst_date_key()}\n\n"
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
                f"책갈피를 여는 중 오류가 발생했습니다: `{type(error).__name__}: {error}`",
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
                                "• `/오늘의카드` 를 실행하면 카드가 덮인 채로 놓입니다. **오늘의 카드 뒤집어 펼치기**를 누르면 카드 이름, 문장, 질문과 활판 이미지가 한 번에 열립니다.\n"
                                "• `/세장뽑기` 에서는 **지난날 → 오늘 → 내일** 카드를 한 장씩 직접 뒤집어 본 뒤, 맨 아래 **세 장 흐름 해설**을 펼쳐 읽을 수 있습니다.\n"
                                "• 역방향 카드가 나오면 일러스트가 180° 뒤집혀 표시됩니다."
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
                    label=f"78장 문학 타로 덱 구성 안내 (총 {deck_count}장)",
                    description="메이저 22장 + 마이너 56장의 정·역방향 문학 글귀가 내장되어 있습니다.",
                    expanded=False,
                    components=[
                        {
                            "type": 10,
                            "content": (
                                "• **메이저 아르카나 (22장)**: 삶의 큰 국면과 마음의 태도를 비춥니다.\n"
                                "• **마이너 아르카나 (56장)**: 완드(불) · 컵(물) · 소드(바람) · 펜타클(대지) 각 14장으로 이루어져 있습니다.\n"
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
                    "• `/책갈피` — 내가 저장한 카드와 한 줄 기록 열람 · 수정 · 삭제\n"
                    "• `/도움말` — 명령어와 이용 안내 다시 보기"
                    f"{owner_line}"
                ),
                discord.ui.TextDisplay(f"-# 여백 · {deck_count}장 문학 타로 덱 · {get_kst_date_key()}"),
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
        db_path = Path(os.getenv("DB_PATH", str(DATA_DIR / "yeobaek.db")))
        self.storage = BookmarkStorage(db_path)
        self.started_at = get_kst_now()
        self.status_index = 0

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
            "• `/책갈피` — 저장해 둔 카드와 한 줄 기록 열람 · 수정 · 삭제\n"
            "• `/도움말` — 명령어와 이용 안내 다시 보기"
        ),
        inline=False,
    )
    embed.add_field(
        name="이용 팁",
        value=(
            "• 카드 아래 접기 영역에서 **나온 카드 이미지**와 **해설**을 펼쳐 볼 수 있습니다.\n"
            "• 마음에 남는 문장은 **책갈피에 끼워 두기** 버튼으로 한 줄 기록과 함께 보관하세요."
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
