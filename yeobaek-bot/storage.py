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
