export type ArcanaGroup = 'major' | 'wands' | 'cups' | 'swords' | 'pentacles';

export interface CardOrientationCopy {
  keywords: string[];
  quote: string;
  question: string;
  note: string;
}

export interface TarotCard {
  id: number;
  code: string;
  arcana: ArcanaGroup;
  arcanaLabel: string;
  numeral: string;
  nameKr: string;
  nameEn: string;
  upright: CardOrientationCopy;
  reversed: CardOrientationCopy;
}

export type TarotTheme = 'general' | 'love' | 'career' | 'choice' | 'mind' | 'finance';

export type ThreeSpreadLayout = 'timeline' | 'insight' | 'relation' | 'crossroads';

export interface DrawnCard {
  card: TarotCard;
  isReversed: boolean;
  positionLabel?: string;
}

export interface BookmarkEntry {
  id: string;
  spreadType: 'daily' | 'three';
  createdAt: string;
  cards: {
    cardId: number;
    nameKr: string;
    nameEn: string;
    numeral: string;
    isReversed: boolean;
    positionLabel?: string;
    quote: string;
    question: string;
  }[];
  memo: string;
}

export interface PolicyMeta {
  botName: string;
  operatorName: string;
  contactEmail: string;
  effectiveDate: string;
  repoUrl: string;
}
