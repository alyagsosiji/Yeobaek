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

export function buildTarotDeckJson(): string {
  return JSON.stringify(
    {
      meta: {
        botName: '여백',
        tagline: '오늘의 문장 사이에 조용히 놓아 두는 문학 타로, 여백.',
        totalCards: TAROT_DECK_78.length,
        version: '1.0.0',
      },
      cards: TAROT_DECK_78,
    },
    null,
    2
  );
}
