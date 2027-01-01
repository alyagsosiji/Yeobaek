"""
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
