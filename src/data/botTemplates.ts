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

- 슬래시 명령어: /오늘의카드, /세장뽑기, /책갈피
- 봇주 전용 명령어: !버전, !업데이트 (GitHub 수동 동기화 & 안전 재시작)
- 기존 .env 파일의 DISCORD_TOKEN 을 그대로 읽어 동작합니다.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import json
import os
import random
import sys
from pathlib import Path
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands, tasks
from dotenv import load_dotenv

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


def build_single_card_embed(
    card: dict[str, Any],
    is_reversed: bool,
    mode_label: str,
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
    embed.add_field(
        name="여백의 메모",
        value=orientation["note"],
        inline=False,
    )
    embed.set_footer(text=f"여백 · {mode_label} · {get_kst_date_key()}")
    return embed


def build_three_cards_embed(
    drawn: list[tuple[str, dict[str, Any], bool]],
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
        memo_preview = f"\\n> {memo_text}" if memo_text else ""
        await interaction.response.send_message(
            f"책갈피 #{saved_id} 에 조용히 끼워 두었습니다.{memo_preview}",
            ephemeral=True,
        )


class SaveBookmarkView(discord.ui.View):
    def __init__(
        self,
        storage: BookmarkStorage,
        author_id: int,
        spread_type: str,
        cards_payload: list[dict[str, Any]],
        button_label: str = "책갈피에 끼워 두기",
    ) -> None:
        super().__init__(timeout=300)
        self.storage = storage
        self.author_id = author_id
        self.spread_type = spread_type
        self.cards_payload = cards_payload
        self.save_button.label = button_label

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
        intents.message_content = True  # !버전, !업데이트 접두사 명령어 인식용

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
        print(f"[여백] 로그인 완료: {self.user} (총 {len(self.deck)}장 덱 로드)")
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
    embed = build_single_card_embed(card, is_reversed, mode_label)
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
    view = SaveBookmarkView(
        storage=bot.storage,
        author_id=interaction.user.id,
        spread_type="daily",
        cards_payload=cards_payload,
    )
    await interaction.response.send_message(embed=embed, view=view)


@bot.tree.command(name="세장뽑기", description="지난날과 오늘, 그리고 내일의 흐름을 세 장의 카드로 펼칩니다.")
async def slash_three_cards(interaction: discord.Interaction) -> None:
    drawn = draw_three_cards(bot.deck)
    embed = build_three_cards_embed(drawn)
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
    view = SaveBookmarkView(
        storage=bot.storage,
        author_id=interaction.user.id,
        spread_type="three",
        cards_payload=cards_payload,
        button_label="세 장 모두 책갈피에 남기기",
    )
    await interaction.response.send_message(embed=embed, view=view)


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
                "\`!버전\` 과 \`!업데이트\` 를 바로 사용하실 수 있습니다."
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
            name=f"미반영 원격 커밋 ({report['behind']}건) — !업데이트 로 반영",
            value=pending_text[:1000],
            inline=False,
        )

    runtime_mode = "systemd 24시간 서비스" if os.getenv("INVOCATION_ID") else "수동 실행"
    embed.set_footer(
        text=f"가동 시간: {format_uptime(bot.started_at)} · 실행 방식: {runtime_mode} · 덱 {len(bot.deck)}장"
    )
    await ctx.reply(embed=embed, mention_author=False)


@bot.command(name="업데이트")
async def prefix_update(ctx: commands.Context) -> None:
    if not await bot.check_is_bot_owner(ctx.author):
        await ctx.reply("이 명령어는 봇주만 사용할 수 있습니다.", mention_author=False)
        return

    status_msg = await ctx.reply("GitHub 원격 저장소의 변경 사항을 확인하는 중입니다...", mention_author=False)
    result = await perform_manual_update(BASE_DIR, sys.executable)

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

    applied_summary = "\\n".join(result["pulled_commits"]) if result["pulled_commits"] else "변경 사항이 반영되었습니다."
    pip_note = "\\n· \`requirements.txt\` 변경 감지 → 가상환경 패키지 자동 동기화 완료" if result["pip_updated"] else ""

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
    if os.getenv("INVOCATION_ID"):
        # systemd Restart=always 가 프로세스 종료를 감지해 약 5초 내 새 코드로 자동 재기동합니다.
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
`;

export const GIT_MANAGER_PY_CONTENT = `"""
여백 (Yeobaek) — 봇주 전용 GitHub 버전 조회(!버전) 및 수동 업데이트(!업데이트) 모듈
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
        sync_label = f"업데이트 가능 (GitHub보다 {behind}개 커밋 뒤처짐 · !업데이트 실행 가능)"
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


async def perform_manual_update(repo_dir: Path, python_executable: str) -> dict[str, Any]:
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

    if report["behind"] == 0:
        ver_label = report["current_tag"] or report["local_hash"]
        return {
            "ok": True,
            "updated": False,
            "new_version": ver_label,
        }

    old_hash = report["local_hash"]
    branch = report["branch"]
    pulled_commits = report["pending_commits"]

    # 변경된 파일 목록을 미리 확인해 requirements.txt 갱신 여부 판별
    _, diff_files, _ = await _run_cmd(
        ["git", "diff", "--name-only", f"HEAD..origin/{branch}"],
        repo_dir,
    )
    req_changed = "requirements.txt" in diff_files.splitlines()

    pull_code, _, pull_err = await _run_cmd(
        ["git", "pull", "--ff-only", "origin", branch],
        repo_dir,
    )
    if pull_code != 0:
        return {
            "ok": False,
            "message": f"Fast-forward 병합에 실패했습니다.\\n\`\`\`\\n{pull_err[:500]}\\n\`\`\`",
        }

    pip_updated = False
    if req_changed and (repo_dir / "requirements.txt").exists():
        pip_code, _, pip_err = await _run_cmd(
            [python_executable, "-m", "pip", "install", "-r", "requirements.txt"],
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

export const REQUIREMENTS_TXT_CONTENT = `discord.py>=2.4.0
python-dotenv>=1.0.1
aiosqlite>=0.20.0
`;

export const GITIGNORE_CONTENT = `# 기존 .env 및 사용자 책갈피 DB는 GitHub 수동 업데이트(!업데이트) 시 절대 건드리지 않습니다.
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
#   4. systemd 서비스(yeobaek-bot.service) 자동 등록으로 24시간 무중단 구동
#      (!업데이트 후 프로세스가 종료되어도 5초 내 자동으로 새 버전 재기동)
#
# 사용법:
#   chmod +x install_and_run.sh
#   ./install_and_run.sh              # 자동 설치 + 24시간 상시 구동(systemd)
#   ./install_and_run.sh --foreground # 자동 설치 + 터미널 포그라운드 실행
#   ./install_and_run.sh --status     # 24시간 서비스 상태 확인
#   ./install_and_run.sh --logs       # 실시간 봇 로그 보기
#   ./install_and_run.sh --uninstall  # 24시간 서비스 해제 (.env·데이터 유지)
# ==============================================================================

BOT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="yeobaek-bot"
SERVICE_FILE="/etc/systemd/system/\${SERVICE_NAME}.service"
VENV_DIR="\${BOT_DIR}/.venv"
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

case "\${MODE}" in
  --status)
    \${SUDO} systemctl status "\${SERVICE_NAME}" --no-pager || true
    exit 0
    ;;
  --logs)
    \${SUDO} journalctl -u "\${SERVICE_NAME}" -f -n 50
    exit 0
    ;;
  --uninstall)
    log "24시간 서비스(\${SERVICE_NAME})를 중지하고 해제합니다. (.env 와 data/ 는 유지됩니다)"
    \${SUDO} systemctl disable --now "\${SERVICE_NAME}" 2>/dev/null || true
    \${SUDO} rm -f "\${SERVICE_FILE}"
    \${SUDO} systemctl daemon-reload
    log "서비스 해제가 완료되었습니다."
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
"\${VENV_DIR}/bin/pip" install -r "\${BOT_DIR}/requirements.txt"

mkdir -p "\${BOT_DIR}/data"

# 4. 포그라운드 실행 모드 분기
if [[ "\${MODE}" == "--foreground" ]]; then
  log "포그라운드 모드로 타로 봇 「여백」을 실행합니다. (종료: Ctrl+C)"
  exec "\${VENV_DIR}/bin/python" "\${BOT_DIR}/bot.py"
fi

# 5. 우분투 24시간 상시 구동(systemd) 서비스 등록 및 시작
if ! command -v systemctl >/dev/null 2>&1; then
  log "systemd 를 사용할 수 없는 환경입니다. 포그라운드 모드로 실행합니다."
  exec "\${VENV_DIR}/bin/python" "\${BOT_DIR}/bot.py"
fi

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

log "설치 및 24시간 상시 구동이 완료되었습니다!"
echo "  · 상태 확인 : ./install_and_run.sh --status"
echo "  · 로그 보기 : ./install_and_run.sh --logs"
echo "  · 수동 갱신 : 디스코드에서 봇주가 !버전 또는 !업데이트 입력"
`;

export const README_MD_CONTENT = `# 여백 (Yeobaek) — 문학 타로 디스코드 봇

> 오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.  
> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다.

## 주요 기능

- **78장 전체 문학 타로 덱 내장**: 메이저 아르카나 22장 + 마이너 아르카나 56장(완드·컵·소드·펜타클), 정방향·역방향 총 156개의 문학 글귀와 사색 질문
- **슬래시 명령어**
  - \`/오늘의카드\` — 하루 한 장, 오늘의 문장 (고정 일일 카드 / 새로 뽑기 선택, 책갈피 저장)
  - \`/세장뽑기\` — 지난날과 오늘, 그리고 내일 (3장 흐름 스프레드, 책갈피 저장)
  - \`/책갈피\` — 내가 모아 둔 카드와 한 줄 기록 (페이지 열람, 한 줄 수정, 삭제)
- **봇주 전용 GitHub 수동 관리 명령어**
  - \`!버전\` — 현재 반영 버전, GitHub 원격 동기화 여부, 반영된 버전 목록, 미반영 커밋 및 24시간 가동 시간 확인
  - \`!업데이트\` — 봇주가 원할 때만 GitHub 최신 코드를 \`git pull --ff-only\` 로 반영하고 필요 시 패키지를 갱신한 뒤 자동 재기동
- **상태 메시지 자동 순환**: \`조용히 책장을 넘기는 중\` / \`오늘의 여백을 펼치는 중\`

## 시작 전 Discord 설정 (1분)

1. [Discord Developer Portal](https://discord.com/developers/applications) → 봇 선택 → **Bot** 메뉴 이동
2. **Privileged Gateway Intents** 에서 **Message Content Intent** 활성화 (\`!버전\`, \`!업데이트\` 인식에 필요)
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

우분투 서버에서 이 폴더를 본인 GitHub 저장소와 연결해 두면, 이후에는 SSH에 접속하지 않고도 디스코드에서 \`!버전\` 과 \`!업데이트\` 로 직접 버전을 관리할 수 있습니다.

\`\`\`bash
git init
git remote add origin https://github.com/아이디/저장소이름.git
git fetch origin
git checkout -f main
\`\`\`

> \`.gitignore\` 에 \`.env\` 와 \`data/\` 가 포함되어 있어 \`!업데이트\` 를 실행해도 토큰과 이용자 책갈피 기록은 안전하게 보존됩니다.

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
      summary: '/오늘의카드 · /세장뽑기 · /책갈피 슬래시 명령어 및 봇주 전용 !버전 · !업데이트',
      content: BOT_PY_CONTENT,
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
      label: '책갈피 DB (SQLite)',
      language: 'python',
      summary: 'aiosqlite 기반 사용자별 책갈피 저장·조회·수정·삭제 모듈',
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
