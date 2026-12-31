import { MAJOR_ARCANA } from './deckMajor';
import { WANDS_ARCANA, CUPS_ARCANA } from './deckMinorWandsCups';
import { SWORDS_ARCANA, PENTACLES_ARCANA } from './deckMinorSwordsPentacles';
import type { DrawnCard, TarotCard } from './tarotTypes';

export const TAROT_DECK_78: TarotCard[] = [
  ...MAJOR_ARCANA,
  ...WANDS_ARCANA,
  ...CUPS_ARCANA,
  ...SWORDS_ARCANA,
  ...PENTACLES_ARCANA,
];

export function getKstDateKey(date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function drawDailyCard(seedSalt = 'yeobaek-web-reader', dateKey = getKstDateKey()): DrawnCard {
  const seed = hashSeed(`${dateKey}:${seedSalt}`);
  const index = seed % TAROT_DECK_78.length;
  const isReversed = ((seed >>> 8) % 100) < 35;
  return {
    card: TAROT_DECK_78[index],
    isReversed,
    positionLabel: '오늘의 문장',
  };
}

export function drawRandomCard(): DrawnCard {
  const index = Math.floor(Math.random() * TAROT_DECK_78.length);
  const isReversed = Math.random() < 0.35;
  return {
    card: TAROT_DECK_78[index],
    isReversed,
    positionLabel: '오늘의 문장',
  };
}

export function drawThreeCardSpread(): DrawnCard[] {
  const pool = [...TAROT_DECK_78];
  const positions = ['지난날', '오늘', '내일'];
  const picked: DrawnCard[] = [];

  for (let i = 0; i < 3; i += 1) {
    const idx = Math.floor(Math.random() * pool.length);
    const [card] = pool.splice(idx, 1);
    picked.push({
      card,
      isReversed: Math.random() < 0.35,
      positionLabel: positions[i],
    });
  }

  return picked;
}

export interface CardCommentary {
  headline: string;
  body: string;
  directionGuide: string;
  closingTip: string;
}

const ARCANA_SYMBOLISM: Record<string, string> = {
  major: '메이저 아르카나는 스쳐 가는 사건보다 지금 삶의 국면과 마음의 태도를 비추는 큰 장면에 가깝습니다.',
  wands: '완드(불)의 카드는 마음속 열정, 하고 싶은 일의 불씨, 그리고 앞으로 나아가려는 의지의 온도를 이야기합니다.',
  cups: '컵(물)의 카드는 감정의 결, 사람 사이의 다정한 거리, 그리고 말로 다 적지 못한 속마음의 깊이를 비춥니다.',
  swords: '소드(바람)의 카드는 생각의 명료함, 고민을 가르는 기준, 그리고 스스로에게 건네는 정직한 언어와 맞닿아 있습니다.',
  pentacles: '펜타클(대지)의 카드는 매일의 습관, 현실의 자리, 그리고 시간을 들여 차곡차곡 쌓아 올리는 단단한 결실을 뜻합니다.',
};

export function buildCardCommentary(card: TarotCard, isReversed: boolean): CardCommentary {
  const copy = isReversed ? card.reversed : card.upright;
  const keywordSentence = copy.keywords.join(', ');
  const directionGuide = isReversed
    ? `역방향으로 놓인 「${card.nameKr}」 카드는 나쁜 징조라기보다, 바깥으로 서두르기 전에 안쪽의 흐름(${keywordSentence})을 한 번 더 살펴보라는 조용한 쉼표입니다.`
    : `정방향으로 펼쳐진 「${card.nameKr}」 카드는 지금 이 순간의 자연스러운 결(${keywordSentence})을 그대로 신뢰해도 좋다는 다정한 신호입니다.`;

  return {
    headline: `${card.nameKr} · ${isReversed ? '역방향' : '정방향'} 해설`,
    body: `${copy.note} ${ARCANA_SYMBOLISM[card.arcana] ?? ''}`,
    directionGuide,
    closingTip: `오늘의 키워드(${copy.keywords.join(' · ')}) 중 가장 마음에 걸리는 단어 하나만 골라, 위의 질문에 짧게 답해 보세요.`,
  };
}

export function buildThreeSpreadCommentary(drawn: DrawnCard[]): {
  overview: string;
  items: { position: string; title: string; detail: string }[];
} {
  const reversedCount = drawn.filter((d) => d.isReversed).length;
  const overview =
    reversedCount === 0
      ? '세 장 모두 정방향으로 놓여, 지나온 시간에서 오늘과 내일로 이어지는 흐름이 비교적 막힘없이 순탄하게 흐르고 있습니다.'
      : reversedCount === 3
        ? '세 장 모두 역방향으로 놓여, 바깥의 속도를 잠시 늦추고 내면의 여백과 호흡을 정돈할 때 가장 큰 힘이 돌아오는 시기입니다.'
        : '정방향의 추진력과 역방향의 돌아봄이 함께 섞여 있어, 밀고 나갈 일과 잠시 숨 고를 일을 가려내면 하루가 한결 가벼워집니다.';

  const items = drawn.map((item) => {
    const copy = item.isReversed ? item.card.reversed : item.card.upright;
    const pos = item.positionLabel ?? '흐름';
    const roleHint =
      pos === '지난날'
        ? '지금의 마음을 만든 배경으로 작용했습니다.'
        : pos === '오늘'
          ? '현재 가장 또렷하게 마주한 마음의 온도입니다.'
          : '앞으로 서서히 열릴 다음 페이지의 결을 예고합니다.';

    return {
      position: pos,
      title: `${item.card.nameKr} (${item.isReversed ? '역방향' : '정방향'})`,
      detail: `${copy.note} [${copy.keywords.join(' · ')}]의 결이 ${roleHint}`,
    };
  });

  return { overview, items };
}

export function buildTarotDeckJson(): string {
  return JSON.stringify(
    {
      meta: {
        botName: '여백',
        tagline: '오늘의 문장 사이에 조용히 놓아 두는 문학 타로, 여백.',
        totalCards: TAROT_DECK_78.length,
        version: '1.1.0',
      },
      cards: TAROT_DECK_78,
    },
    null,
    2
  );
}
