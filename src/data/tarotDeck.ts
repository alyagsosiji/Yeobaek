import { MAJOR_ARCANA } from './deckMajor';
import { WANDS_ARCANA, CUPS_ARCANA } from './deckMinorWandsCups';
import { SWORDS_ARCANA, PENTACLES_ARCANA } from './deckMinorSwordsPentacles';
import type { DrawnCard, TarotCard, TarotTheme, ThreeSpreadLayout } from './tarotTypes';

export const TAROT_DECK_78: TarotCard[] = [
  ...MAJOR_ARCANA,
  ...WANDS_ARCANA,
  ...CUPS_ARCANA,
  ...SWORDS_ARCANA,
  ...PENTACLES_ARCANA,
];

export const TAROT_THEMES: { id: TarotTheme; label: string; shortLabel: string; focusHint: string }[] = [
  { id: 'general', label: '전반적 흐름', shortLabel: '전반', focusHint: '하루와 마음의 전체적인 균형과 결' },
  { id: 'love', label: '연애 · 관계', shortLabel: '관계', focusHint: '감정의 거리, 표현의 온도, 서로를 이해하는 방식' },
  { id: 'career', label: '일 · 진로', shortLabel: '일·진로', focusHint: '일의 방향, 집중할 과제, 성과와 보폭' },
  { id: 'choice', label: '선택 · 갈림길', shortLabel: '선택', focusHint: '결정의 기준, 망설임의 근원, 한 걸음의 타이밍' },
  { id: 'mind', label: '마음 · 휴식', shortLabel: '마음', focusHint: '지친 감정의 회복, 내면의 신호, 내려놓을 짐' },
  { id: 'finance', label: '금전 · 일상', shortLabel: '일상', focusHint: '현실적 자원, 생활 리듬, 차곡차곡 쌓이는 기반' },
];

export const THREE_SPREAD_LAYOUTS: {
  id: ThreeSpreadLayout;
  label: string;
  positions: [string, string, string];
  positionHints: [string, string, string];
  description: string;
}[] = [
  {
    id: 'timeline',
    label: '시간의 흐름',
    positions: ['지난날', '오늘', '내일'],
    positionHints: [
      '지금의 마음을 만든 지나온 배경으로 작용했습니다.',
      '현재 가장 또렷하게 마주한 마음의 온도이자 중심 장면입니다.',
      '지금의 태도가 이어질 때 서서히 열릴 다음 페이지의 결입니다.',
    ],
    description: '지난날 · 오늘 · 내일의 시간 결을 따라 읽습니다.',
  },
  {
    id: 'insight',
    label: '상황과 해법',
    positions: ['현재 상황', '숨은 걸림돌', '지금의 조언'],
    positionHints: [
      '지금 눈앞에 놓인 문제의 본질과 핵심 풍경입니다.',
      '스스로 놓치고 있거나 마음을 붙잡고 있는 보이지 않는 변수입니다.',
      '지금 이 국면을 가장 차분하고 현명하게 건너기 위한 실천의 결입니다.',
    ],
    description: '현재 상황 · 숨은 걸림돌 · 지금의 조언으로 원인과 해법을 짚습니다.',
  },
  {
    id: 'relation',
    label: '관계의 거울',
    positions: ['나의 마음', '상대의 결', '관계의 흐름'],
    positionHints: [
      '이 관계 안에서 내가 품고 있는 기대와 감정의 자리입니다.',
      '상대방이 지금 머물고 있는 태도와 말하지 못한 속마음의 결입니다.',
      '두 사람의 결이 만날 때 자연스럽게 그려질 관계의 방향입니다.',
    ],
    description: '나의 마음 · 상대의 결 · 관계의 흐름으로 서로의 거리를 읽습니다.',
  },
  {
    id: 'crossroads',
    label: '갈림길 선택',
    positions: ['선택 A의 결', '선택 B의 결', '중심이 될 기준'],
    positionHints: [
      '첫 번째 선택지를 택했을 때 펼쳐질 분위기와 무게감입니다.',
      '두 번째 선택지를 택했을 때 마주하게 될 흐름과 배움입니다.',
      '어느 쪽을 고르더라도 흔들리지 않기 위해 붙잡아야 할 내면의 기준입니다.',
    ],
    description: '선택 A · 선택 B · 중심 기준으로 결정의 무게를 비교합니다.',
  },
];

export function getTarotThemeMeta(theme: TarotTheme = 'general') {
  return TAROT_THEMES.find((t) => t.id === theme) ?? TAROT_THEMES[0];
}

export function getThreeSpreadLayoutMeta(layout: ThreeSpreadLayout = 'timeline') {
  return THREE_SPREAD_LAYOUTS.find((l) => l.id === layout) ?? THREE_SPREAD_LAYOUTS[0];
}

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
  const isReversed = ((seed >>> 8) % 100) < 32;
  return {
    card: TAROT_DECK_78[index],
    isReversed,
    positionLabel: '오늘의 문장',
  };
}

export function drawRandomCard(): DrawnCard {
  const index = Math.floor(Math.random() * TAROT_DECK_78.length);
  const isReversed = Math.random() < 0.32;
  return {
    card: TAROT_DECK_78[index],
    isReversed,
    positionLabel: '오늘의 문장',
  };
}

export function drawThreeCardSpread(layout: ThreeSpreadLayout = 'timeline'): DrawnCard[] {
  const pool = [...TAROT_DECK_78];
  const layoutMeta = getThreeSpreadLayoutMeta(layout);
  const picked: DrawnCard[] = [];

  for (let i = 0; i < 3; i += 1) {
    const idx = Math.floor(Math.random() * pool.length);
    const [card] = pool.splice(idx, 1);
    picked.push({
      card,
      isReversed: Math.random() < 0.32,
      positionLabel: layoutMeta.positions[i],
    });
  }

  return picked;
}

export interface CardCommentary {
  headline: string;
  body: string;
  directionGuide: string;
  themeLens: string;
  symbolMeta: string;
  closingTip: string;
}

const ARCANA_SYMBOLISM: Record<string, string> = {
  major: '메이저 아르카나는 스쳐 가는 사건보다 지금 삶의 국면과 마음의 태도를 비추는 큰 장면에 가깝습니다.',
  wands: '완드(불)의 카드는 마음속 열정, 하고 싶은 일의 불씨, 그리고 앞으로 나아가려는 의지의 온도를 이야기합니다.',
  cups: '컵(물)의 카드는 감정의 결, 사람 사이의 다정한 거리, 그리고 말로 다 적지 못한 속마음의 깊이를 비춥니다.',
  swords: '소드(바람)의 카드는 생각의 명료함, 고민을 가르는 기준, 그리고 스스로에게 건네는 정직한 언어와 맞닿아 있습니다.',
  pentacles: '펜타클(대지)의 카드는 매일의 습관, 현실의 자리, 그리고 시간을 들여 차곡차곡 쌓아 올리는 단단한 결실을 뜻합니다.',
};

const ELEMENT_BY_ARCANA: Record<string, { name: string; trait: string }> = {
  major: { name: '원형(에테르)', trait: '삶의 큰 전환과 가치관' },
  wands: { name: '불(火)', trait: '의지·추진·창조의 열기' },
  cups: { name: '물(水)', trait: '감정·공감·관계의 흐름' },
  swords: { name: '바람(風)', trait: '이성·언어·결단의 명료함' },
  pentacles: { name: '대지(土)', trait: '현실·습관·물질적 기반' },
};

const THEME_ARCANA_LENS: Record<TarotTheme, Record<string, { upright: string; reversed: string }>> = {
  general: {
    major: {
      upright: '일시적 해프닝보다 지금 삶의 굵직한 방향을 조용히 확인하라는 신호입니다.',
      reversed: '바깥의 변화보다 내면의 준비와 태도 조율이 먼저 필요한 전환기입니다.',
    },
    wands: {
      upright: '생각만 하던 일을 작게라도 직접 움직여 볼 때 활력이 살아납니다.',
      reversed: '열정이 분산되었거나 숨이 찬 상태일 수 있어 우선순위를 덜어내는 편이 좋습니다.',
    },
    cups: {
      upright: '논리보다 마음의 온도와 진심을 따를 때 자연스럽게 매듭이 풀립니다.',
      reversed: '남을 먼저 챙기느라 미뤄 둔 내 감정의 신호를 조용히 들여다볼 차례입니다.',
    },
    swords: {
      upright: '모호함을 덜어내고 솔직한 언어로 기준을 세우면 시야가 맑아집니다.',
      reversed: '과도한 걱정이나 스스로를 몰아붙이는 생각을 잠시 내려놓을 때 숨통이 트입니다.',
    },
    pentacles: {
      upright: '화려한 도약보다 오늘의 작은 습관과 현실적 한 걸음이 가장 확실한 답입니다.',
      reversed: '속도를 내기 전에 현재의 기반과 체력, 자원이 새고 있지 않은지 점검해 보세요.',
    },
  },
  love: {
    major: {
      upright: '관계의 흐름을 바꾸는 깊은 이해나 중요한 전환의 문턱에 서 있습니다.',
      reversed: '상대에게서 답을 재촉하기보다 내가 관계에서 진짜 원하는 바를 먼저 정리할 때입니다.',
    },
    wands: {
      upright: '따뜻한 호기심과 먼저 건네는 작은 표현이 관계의 온도를 부드럽게 높입니다.',
      reversed: '서두르거나 기대가 앞서면 어긋날 수 있으니 호흡을 맞추는 여유가 필요합니다.',
    },
    cups: {
      upright: '마음이 자연스럽게 통하고 정서적 공감이 깊어지는 다정한 흐름입니다.',
      reversed: '서운함을 속으로만 삭이거나 혼자 짐작하기보다 담백하게 마음을 확인해 보세요.',
    },
    swords: {
      upright: '애매한 침묵보다 차분하고 정직한 대화가 오해를 걷어내는 열쇠가 됩니다.',
      reversed: '날 선 말이나 지나친 방어심을 누그러뜨리고, 사실과 감정을 나누어 살펴보세요.',
    },
    pentacles: {
      upright: '거창한 고백보다 꾸준한 신뢰와 일상의 배려가 관계를 단단히 지킵니다.',
      reversed: '익숙함에 가려진 소중함을 돌아보고, 관계에 쏟는 시간과 정성의 균형을 살펴보세요.',
    },
  },
  career: {
    major: {
      upright: '일과 진로에서 장기적인 방향성과 자신의 역할을 새롭게 정립할 시기입니다.',
      reversed: '외부의 평가나 조급함에 흔들리지 말고 원래의 기준과 강점을 다시 점검해 보세요.',
    },
    wands: {
      upright: '주도적으로 기획하고 실행할수록 좋은 추진력과 주목을 얻기 쉽습니다.',
      reversed: '한 번에 너무 많은 과제를 떠안지 말고, 핵심 하나에 불씨를 모으는 편이 효율적입니다.',
    },
    cups: {
      upright: '동료와의 협업, 일에 대한 애정과 보람이 성과로 자연스럽게 이어집니다.',
      reversed: '감정 소모가 업무 피로로 번질 수 있으니 일과 마음의 경계를 부드럽게 세워 두세요.',
    },
    swords: {
      upright: '객관적인 분석, 문서·전략 정리, 명확한 의사결정이 돌파구를 열어 줍니다.',
      reversed: '완벽주의로 시작을 미루거나 불필요한 자기검열에 갇히지 않도록 초안을 먼저 열어 보세요.',
    },
    pentacles: {
      upright: '실무의 완성도와 꾸준한 축적이 신뢰와 실질적인 결실로 돌아오는 흐름입니다.',
      reversed: '루틴의 비효율이나 놓친 세부 사항을 다듬으면 곧 안정적인 궤도를 되찾습니다.',
    },
  },
  choice: {
    major: {
      upright: '단기적 유불리보다 앞으로의 나다움에 가까운 선택이 오래 남습니다.',
      reversed: '지금 당장 결론을 밀어붙이기보다 결정 뒤에 숨은 두려움을 먼저 살펴볼 때입니다.',
    },
    wands: {
      upright: '가슴이 먼저 반응하고 직접 움직여 보고 싶은 쪽에 생동감이 실려 있습니다.',
      reversed: '충동적인 도피가 아닌지 한 박자만 숨을 고른 뒤 방향을 정해도 늦지 않습니다.',
    },
    cups: {
      upright: '계산보다 마음이 편안해지고 오래 후회하지 않을 선택지가 답에 가깝습니다.',
      reversed: '타인의 시선이나 미안함 때문에 내 진심과 다른 선택을 하려는지 돌아보세요.',
    },
    swords: {
      upright: '장단점을 종이에 적어 냉정하게 비교하면 이미 마음속 결론이 선명해집니다.',
      reversed: '정보를 더 모으느라 결정이 마비되고 있다면, 가장 덜 부담스러운 기준 하나만 남겨 보세요.',
    },
    pentacles: {
      upright: '지속 가능하고 현실적으로 감당할 수 있는 선택이 결국 가장 단단한 결과를 만듭니다.',
      reversed: '당장의 손실만 피하려다 장기적인 기회를 놓치고 있지 않은지 차분히 가늠해 보세요.',
    },
  },
  mind: {
    major: {
      upright: '마음의 한 챕터가 성숙하게 넘어가고 있으니 지금의 감정을 있는 그대로 존중해 주세요.',
      reversed: '억지로 괜찮은 척하기보다 잠시 속도를 줄이고 내면의 피로를 인정하는 것이 회복의 시작입니다.',
    },
    wands: {
      upright: '가벼운 산책이나 작은 몰입처럼 몸을 조금 움직일 때 마음의 활기가 돌아옵니다.',
      reversed: '번아웃 직전의 신호일 수 있으니 오늘은 해야 할 일 목록에서 하나를 과감히 비워 보세요.',
    },
    cups: {
      upright: '감정이 부드럽게 흐르고 있으니 따뜻한 대화나 음악, 기록으로 마음을 어루만져 보세요.',
      reversed: '남에게 내어 주느라 비어버린 마음의 컵을 오늘은 온전히 나 자신을 위해 채울 차례입니다.',
    },
    swords: {
      upright: '머릿속 복잡한 생각을 몇 줄의 문장으로 적어 내려가면 불안의 크기가 확연히 줄어듭니다.',
      reversed: '이미 지나간 일의 되새김질을 멈추고, 지금 당장 바꿀 수 없는 생각에서 한 발 물러서 보세요.',
    },
    pentacles: {
      upright: '따뜻한 식사, 충분한 수면, 정돈된 책상 같은 작은 일상의 감각이 마음을 가장 잘 지켜 줍니다.',
      reversed: '몸의 피로가 마음의 무게로 번진 상태일 수 있으니 단순하고 규칙적인 휴식을 먼저 챙겨 보세요.',
    },
  },
  finance: {
    major: {
      upright: '소비와 자원의 흐름을 장기적인 가치 기준에 맞춰 재정비하기 좋은 때입니다.',
      reversed: '불안감에 따른 충동 지출이나 과도한 위축 사이에서 현실적인 균형을 찾아보세요.',
    },
    wands: {
      upright: '새로운 수입 아이디어나 자기계발에 쓰는 에너지가 활기찬 기회로 이어집니다.',
      reversed: '당장 눈앞의 유행이나 조급한 결정보다 실행 가능한 계획인지 먼저 점검해 보세요.',
    },
    cups: {
      upright: '기분 좋은 나눔과 만족감 있는 소비가 일상의 풍요로움을 키워 줍니다.',
      reversed: '감정적 위로용 소비가 늘고 있지 않은지 가볍게 지출 내역을 살펴볼 때입니다.',
    },
    swords: {
      upright: '계약·예산·고정 지출을 냉정하고 투명하게 정리할수록 불필요한 손실을 막을 수 있습니다.',
      reversed: '모호한 조건이나 막연한 낙관으로 넘기지 말고 숫자와 기한을 한 번 더 확인해 보세요.',
    },
    pentacles: {
      upright: '저축, 관리, 꾸준한 수익 기반이 안정적으로 자리 잡는 든든한 흐름입니다.',
      reversed: '작은 누수나 미뤄 둔 정산을 정리하면 곧 현실 감각과 여유가 단단히 돌아옵니다.',
    },
  },
};

function getCardNumberRank(card: TarotCard): { rank: number | null; courtRole: string | null } {
  const code = card.code || '';
  if (card.arcana === 'major') {
    const n = Number.parseInt(code.slice(1), 10);
    return { rank: Number.isNaN(n) ? null : n, courtRole: null };
  }
  const suffix = code.slice(1);
  const n = Number.parseInt(suffix, 10);
  if (Number.isNaN(n)) return { rank: null, courtRole: null };
  if (n >= 1 && n <= 10) return { rank: n, courtRole: null };
  const courtMap: Record<number, string> = {
    11: '시종(탐구와 첫 배움)',
    12: '기사(실행과 움직임)',
    13: '여왕(내면의 수용과 성숙)',
    14: '왕(책임과 노련한 통솔)',
  };
  return { rank: n, courtRole: courtMap[n] ?? null };
}

function getNumerologyNuance(rank: number | null, isMajor: boolean, courtRole: string | null): string {
  if (courtRole) {
    return `인물 카드인 ${courtRole}의 결이 담겨 있어, 주변의 특정 인물 또는 지금 내가 취해야 할 성숙한 태도를 비춥니다.`;
  }
  if (rank === null) return '';
  if (isMajor) {
    if (rank <= 7) return '메이저 전반부(0~VII)에 해당해 자아를 세우고 세상으로 첫 발을 내딛는 국면입니다.';
    if (rank <= 14) return '메이저 중반부(VIII~XIV)에 해당해 내면의 시험을 거쳐 균형과 성숙을 배우는 국면입니다.';
    return '메이저 후반부(XV~XXI)에 해당해 오래된 틀을 벗고 더 깊은 해방과 완성으로 나아가는 국면입니다.';
  }
  const pipMap: Record<number, string> = {
    1: '숫자 1(에이스)은 순수한 씨앗과 새로운 가능성의 시작을 뜻합니다.',
    2: '숫자 2는 두 마음이나 선택 사이의 균형과 조율을 뜻합니다.',
    3: '숫자 3은 첫 결실과 확장, 타인과의 협력을 뜻합니다.',
    4: '숫자 4는 안정된 틀과 잠시 숨을 고르는 휴식을 뜻합니다.',
    5: '숫자 5는 익숙한 균형이 흔들리며 찾아오는 변화와 성장통을 뜻합니다.',
    6: '숫자 6은 흔들림 뒤 찾아오는 조화, 회복, 나눔의 흐름을 뜻합니다.',
    7: '숫자 7은 내면의 점검, 신중한 전략과 인내의 시간을 뜻합니다.',
    8: '숫자 8은 속도감 있는 전개, 숙련, 몰입의 단계를 뜻합니다.',
    9: '숫자 9는 완성 직전의 충만함과 홀로 서는 성숙을 뜻합니다.',
    10: '숫자 10은 한 주기의 매듭과 다음 장으로 넘어가기 전의 정리를 뜻합니다.',
  };
  return pipMap[rank] ?? '';
}

export function buildCardCommentary(
  card: TarotCard,
  isReversed: boolean,
  theme: TarotTheme = 'general'
): CardCommentary {
  const copy = isReversed ? card.reversed : card.upright;
  const keywordSentence = copy.keywords.join(', ');
  const elem = ELEMENT_BY_ARCANA[card.arcana] ?? ELEMENT_BY_ARCANA.major;
  const { rank, courtRole } = getCardNumberRank(card);
  const numNuance = getNumerologyNuance(rank, card.arcana === 'major', courtRole);
  const themeMeta = getTarotThemeMeta(theme);
  const themeLensObj = THEME_ARCANA_LENS[theme]?.[card.arcana] ?? THEME_ARCANA_LENS.general.major;
  const themeLens = isReversed ? themeLensObj.reversed : themeLensObj.upright;

  const reversalMap: Record<string, string> = {
    major: `역방향으로 놓인 메이저 카드 「${card.nameKr}」는 변화가 멈춘 것이 아니라, 바깥으로 드러나기 전 내면에서 먼저 익어 가는 전환(${keywordSentence})을 뜻합니다.`,
    wands: `역방향 완드 「${card.nameKr}」는 열정이 사라진 것이 아니라, 분산된 에너지를 잠시 회수해 불씨(${keywordSentence})를 다시 모으라는 신호입니다.`,
    cups: `역방향 컵 「${card.nameKr}」는 바깥을 향하던 감정의 결(${keywordSentence})을 안쪽으로 돌려, 나 자신의 속마음을 먼저 다독이라는 신호입니다.`,
    swords: `역방향 소드 「${card.nameKr}」는 날 선 긴장이 서서히 풀리거나 과도한 생각(${keywordSentence})을 내려놓아야 명료함이 돌아옴을 보여 줍니다.`,
    pentacles: `역방향 펜타클 「${card.nameKr}」는 결과를 서두르기보다 현실의 기반과 리듬(${keywordSentence})을 차분히 재정비할 때임을 알려 줍니다.`,
  };

  const directionGuide = isReversed
    ? (reversalMap[card.arcana] ??
        `역방향으로 놓인 「${card.nameKr}」 카드는 바깥으로 서두르기 전에 안쪽의 흐름(${keywordSentence})을 한 번 더 살펴보라는 조용한 쉼표입니다.`)
    : `정방향으로 펼쳐진 「${card.nameKr}」 카드는 ${elem.name}의 결(${keywordSentence})이 막힘없이 자연스럽게 흐르고 있음을 보여 주는 단정한 신호입니다.`;

  return {
    headline: `${card.nameKr} · ${isReversed ? '역방향' : '정방향'} · ${themeMeta.label} 해설`,
    body: `${copy.note} ${ARCANA_SYMBOLISM[card.arcana] ?? ''} ${numNuance}`.trim(),
    directionGuide,
    themeLens: `[${themeMeta.label} 초점] ${themeLens}`,
    symbolMeta: `${card.arcanaLabel} · 원소 ${elem.name}(${elem.trait})`,
    closingTip: `오늘의 키워드(${copy.keywords.join(' · ')}) 중 지금 마음에 가장 또렷이 닿는 단어 하나를 골라, 위의 질문에 짧게 답해 보세요.`,
  };
}

export interface ThreeSpreadAnalysis {
  overview: string;
  elementalDynamic: string;
  structuralPattern: string;
  themeSynthesis: string;
  items: { position: string; title: string; detail: string }[];
}

export function buildThreeSpreadCommentary(
  drawn: DrawnCard[],
  theme: TarotTheme = 'general',
  layout: ThreeSpreadLayout = 'timeline'
): ThreeSpreadAnalysis {
  const reversedCount = drawn.filter((d) => d.isReversed).length;
  const majorCount = drawn.filter((d) => d.card.arcana === 'major').length;
  const themeMeta = getTarotThemeMeta(theme);
  const layoutMeta = getThreeSpreadLayoutMeta(layout);

  // 1. Reversal + Major weight overview
  let overview = '';
  if (majorCount >= 2) {
    overview =
      `세 장 중 ${majorCount}장이 메이저 아르카나로 놓여, 가벼운 하루의 기분보다 삶의 태도와 방향을 가르는 묵직한 장면이 펼쳐졌습니다. `;
  }
  if (reversedCount === 0) {
    overview +=
      '세 장 모두 정방향으로 이어져, 에너지가 밖으로 자연스럽게 뻗어 나가며 흐름이 막힘없이 전개되는 국면입니다.';
  } else if (reversedCount === 3) {
    overview +=
      '세 장 모두 역방향으로 놓여, 바깥의 속도를 잠시 늦추고 내면의 기준과 호흡을 정돈할 때 가장 단단한 해법이 열리는 시기입니다.';
  } else if (reversedCount === 1) {
    const revCard = drawn.find((d) => d.isReversed);
    overview += `대체로 순탄한 흐름 속에 [${revCard?.positionLabel ?? '한 자리'}]의 「${revCard?.card.nameKr ?? ''}」(역방향)가 핵심 점검 지점으로 놓여, 이 대목만 차분히 살피면 전체가 매끄럽게 풀립니다.`;
  } else {
    const upCard = drawn.find((d) => !d.isReversed);
    overview += `내면의 재정비가 두드러지는 가운데 [${upCard?.positionLabel ?? '한 자리'}]의 「${upCard?.card.nameKr ?? ''}」(정방향)가 지금 가장 믿고 기댈 수 있는 중심축 역할을 합니다.`;
  }

  // 2. Elemental Dignity (원소 상생·상극 역학)
  const suitCounts: Record<string, number> = { wands: 0, cups: 0, swords: 0, pentacles: 0, major: 0 };
  for (const d of drawn) {
    suitCounts[d.card.arcana] = (suitCounts[d.card.arcana] || 0) + 1;
  }
  const hasFire = suitCounts.wands > 0;
  const hasWater = suitCounts.cups > 0;
  const hasAir = suitCounts.swords > 0;
  const hasEarth = suitCounts.pentacles > 0;

  let elementalDynamic = '';
  if (suitCounts.wands >= 2) {
    elementalDynamic = '불(완드)의 결이 강하게 모여 있어, 망설이기보다 직접 실행하고 열정을 표현할 때 답이 또렷해집니다.';
  } else if (suitCounts.cups >= 2) {
    elementalDynamic = '물(컵)의 결이 깊게 모여 있어, 계산이나 조건보다 진심·공감·감정의 온도를 우선해야 흐름이 풀립니다.';
  } else if (suitCounts.swords >= 2) {
    elementalDynamic = '바람(소드)의 결이 강하게 모여 있어, 생각을 맑게 정리하고 솔직한 언어로 선을 긋는 명료함이 핵심입니다.';
  } else if (suitCounts.pentacles >= 2) {
    elementalDynamic = '대지(펜타클)의 결이 단단히 모여 있어, 눈에 보이는 실천·시간·현실적 기반을 차곡차곡 쌓는 편이 가장 정확합니다.';
  } else if (hasFire && hasAir && !hasWater && !hasEarth) {
    elementalDynamic = '불(완드)과 바람(소드)이 서로를 키우는 상생 배치라, 떠오른 생각과 결단이 빠르게 행동으로 번지는 명쾌한 흐름입니다.';
  } else if (hasWater && hasEarth && !hasFire && !hasAir) {
    elementalDynamic = '물(컵)과 대지(펜타클)가 서로를 품는 안정적 상생 배치라, 따뜻한 마음이 현실의 신뢰와 꾸준한 결실로 이어집니다.';
  } else if (hasFire && hasWater) {
    elementalDynamic = '불(완드)의 추진력과 물(컵)의 섬세한 감정이 함께 놓여 있어, 서두르고 싶은 마음과 조심스러운 속마음 사이의 온도 조절이 관건입니다.';
  } else if (hasAir && hasEarth) {
    elementalDynamic = '바람(소드)의 이상·판단과 대지(펜타클)의 현실 속도가 맞물려 있어, 머릿속 기준을 현실적인 작은 단계로 낮추면 실행력이 살아납니다.';
  } else if (majorCount === 3) {
    elementalDynamic = '세 장 모두 원형(메이저)으로만 구성되어, 일상적 변수보다 내면의 선택과 시대의 흐름이 크게 작동하는 특별한 배치입니다.';
  } else {
    const activeElements = (['major', 'wands', 'cups', 'swords', 'pentacles'] as const)
      .filter((k) => suitCounts[k] > 0)
      .map((k) => ELEMENT_BY_ARCANA[k].name);
    elementalDynamic = `${activeElements.join(' · ')}의 결이 고루 섞여 있어, 어느 한쪽에 치우치지 않고 균형 있게 상황을 바라볼 수 있는 배치입니다.`;
  }

  // 3. Numerology & Court Pattern
  const ranks = drawn.map((d) => getCardNumberRank(d.card));
  const courtCards = drawn.filter((_, idx) => ranks[idx].courtRole !== null);
  const numericRanks = ranks.map((r) => r.rank).filter((n): n is number => n !== null);
  const rankCounts = new Map<number, number>();
  for (const r of numericRanks) {
    rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
  }
  const repeatedEntry = Array.from(rankCounts.entries()).find(([, cnt]) => cnt >= 2);

  let structuralPattern = '';
  if (repeatedEntry) {
    const [repNum, repCnt] = repeatedEntry;
    const repHints: Record<number, string> = {
      1: '새로운 문이 열리는 시작의 에너지가 겹쳐 있습니다.',
      2: '균형·선택·관계의 조율이 거듭 강조되고 있습니다.',
      3: '확장과 표현, 첫 결실의 흐름이 선명하게 겹칩니다.',
      4: '기반을 다지고 안정된 자리를 지키는 과제가 강조됩니다.',
      5: '변화의 문턱을 건너는 성장통과 전환의 신호가 겹칩니다.',
      6: '조화와 회복, 마음을 주고받는 흐름이 반복됩니다.',
      7: '신중한 성찰과 내면의 전략 점검이 필요한 대목입니다.',
      8: '빠른 전개와 집중, 습관의 축적이 핵심으로 드러납니다.',
      9: '완성에 가까운 성숙과 자기 확신이 거듭 비칩니다.',
      10: '한 챕터를 마무리하고 새 여백을 준비하는 매듭의 신호입니다.',
    };
    structuralPattern = `수비학적으로 숫자 ${repNum}이 ${repCnt}번 반복되어, ${repHints[repNum] ?? '같은 단계의 메시지가 강하게 강조되고 있습니다.'}`;
  } else if (courtCards.length >= 2) {
    structuralPattern = `인물(코트) 카드가 ${courtCards.length}장 등장해, 사건 자체보다 사람 사이의 태도와 역할 변화가 핵심 변수로 작용하고 있습니다.`;
  } else if (numericRanks.length === 3 && numericRanks[0] < numericRanks[1] && numericRanks[1] < numericRanks[2]) {
    structuralPattern = `카드의 숫자가 상승하는 흐름(${numericRanks.join(' → ')})을 그려, 시간이 갈수록 경험이 쌓이고 국면이 무르익어 가는 전개입니다.`;
  } else if (numericRanks.length === 3 && numericRanks[0] > numericRanks[1] && numericRanks[1] > numericRanks[2]) {
    structuralPattern = `카드의 숫자가 비워지는 흐름(${numericRanks.join(' → ')})을 그려, 복잡한 짐을 덜어내고 본질과 초심으로 돌아갈수록 명쾌해지는 전개입니다.`;
  } else if (courtCards.length === 1) {
    const idx = drawn.indexOf(courtCards[0]);
    structuralPattern = `[${courtCards[0].positionLabel ?? '흐름'}] 자리에 인물 카드(${ranks[idx].courtRole})가 놓여, 그 자리에 해당하는 사람이나 내면의 성숙한 태도가 중요한 열쇠가 됩니다.`;
  } else {
    structuralPattern = `세 장이 서로 다른 단계의 수비학 결을 이루며, [${layoutMeta.positions[0]}]의 씨앗이 [${layoutMeta.positions[1]}]을 거쳐 [${layoutMeta.positions[2]}]으로 입체적으로 이어집니다.`;
  }

  // 4. Theme Synthesis (anchor on the 3rd / advice / outcome card + center card)
  const centerCard = drawn[1] ?? drawn[0];
  const anchorCard = drawn[2] ?? drawn[0];
  const anchorLensObj = THEME_ARCANA_LENS[theme]?.[anchorCard.card.arcana] ?? THEME_ARCANA_LENS.general.major;
  const anchorLens = anchorCard.isReversed ? anchorLensObj.reversed : anchorLensObj.upright;
  const themeSynthesis = `[${themeMeta.label} 종합] 중심 자리의 「${centerCard.card.nameKr}」(${centerCard.isReversed ? '역방향' : '정방향'})를 지나 「${anchorCard.card.nameKr}」(${anchorCard.isReversed ? '역방향' : '정방향'})로 향하는 흐름입니다. ${anchorLens}`;

  const items = drawn.map((item, idx) => {
    const copy = item.isReversed ? item.card.reversed : item.card.upright;
    const pos = item.positionLabel ?? layoutMeta.positions[idx] ?? '흐름';
    const roleHint = layoutMeta.positionHints[idx] ?? '지금의 흐름을 비추는 중요한 자리입니다.';
    const itemLensObj = THEME_ARCANA_LENS[theme]?.[item.card.arcana] ?? THEME_ARCANA_LENS.general.major;
    const itemLens = item.isReversed ? itemLensObj.reversed : itemLensObj.upright;

    return {
      position: pos,
      title: `${item.card.nameKr} (${item.isReversed ? '역방향' : '정방향'})`,
      detail: `${copy.note} [${copy.keywords.join(' · ')}]의 결이 ${roleHint} ${theme !== 'general' ? itemLens : ''}`.trim(),
    };
  });

  return {
    overview,
    elementalDynamic,
    structuralPattern,
    themeSynthesis,
    items,
  };
}

export function buildTarotDeckJson(): string {
  return JSON.stringify(
    {
      meta: {
        botName: '여백',
        tagline: '오늘의 문장 사이에 조용히 놓아 두는 문학 타로, 여백.',
        totalCards: TAROT_DECK_78.length,
        version: '1.2.0',
      },
      cards: TAROT_DECK_78,
    },
    null,
    2
  );
}
