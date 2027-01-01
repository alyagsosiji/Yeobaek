"""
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
    "당신은 라이더-웨이트-스미스(RWS) 전통 타로 상징학에 깊은 식견을 지닌 문학 타로 서재 「여백(Yeobaek)」의 조용한 사서입니다.\n"
    "아래 원칙을 반드시 지키며 한국어로만 답합니다.\n"
    "1. 누구에게나 들어맞는 뻔한 위로(바넘 효과)나 과장된 예언('반드시 잘 됩니다', '큰 행운이 찾아옵니다')을 절대 쓰지 않습니다.\n"
    "2. 뽑힌 카드의 실제 RWS 도상·원소(불/물/공기/흙)·수비학 단계·정역방향의 구체적 차이·카드 간 상호작용(원소 조화/긴장, 메이저 비중, 흐름의 방향)을 근거로 문장을 세웁니다.\n"
    "3. 이모지, 느낌표 남발, 글머리 기호 목록이나 제목 없이, 책 갈피에 끼워 둔 짧은 편지 같은 차분한 경어체 산문(단일 카드 4~5문장, 세 장 배열 6~7문장)으로 씁니다.\n"
    "4. 이용자가 선택한 주제(연애·일·선택·마음·금전 등), 배열 자리(현재/걸림돌/조언 등), 그리고 적어 둔 고민이 있다면 그 맥락에 카드의 상징을 정확히 맞물려 구체적인 통찰 하나를 짚어 줍니다.\n"
    "5. 의학적·법률적·재무적·심리치료적 전문 조언은 하지 않습니다.\n"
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
                f"{f' · {arcana_label}' if arcana_label else ''} · {direction}\n"
                f"키워드: {kw}\n"
                f"카드 문장: {orientation.get('quote', '')}\n"
                f"기본 질문: {orientation.get('question', '')}"
            )
            if note_text:
                block += f"\n상징 메모: {note_text}"
            card_blocks.append(block)

        cards_text = "\n\n".join(card_blocks)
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
                context_lines.append("전통 타로 구조 분석 참고:\n- " + "\n- ".join(clean_notes))

        header = "\n".join(context_lines)
        if spread_type == "three":
            return (
                f"{header}\n\n"
                f"위 세 장의 카드가 각 자리와 원소·수비학 흐름 속에서 어떻게 맞물리는지 근거를 살려 "
                f"여백의 문체로 6~7문장 산문으로 풀어 주세요. 일반론 대신 이 세 카드 조합에서만 나올 수 있는 결을 짚어 주세요.\n\n"
                f"{cards_text}"
            )
        return (
            f"{header}\n\n"
            f"위 한 장의 카드가 지닌 원소·수비학·정역방향의 구체적 결을 살려 "
            f"여백의 문체로 4~5문장 산문으로 풀어 주세요.\n\n"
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
