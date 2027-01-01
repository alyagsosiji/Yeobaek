import { useEffect, useState } from 'react';
import {
  Award,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Edit3,
  Feather,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Shuffle,
  Stamp,
  Trash2,
  X,
} from 'lucide-react';
import {
  TAROT_THEMES,
  THREE_SPREAD_LAYOUTS,
  buildCardCommentary,
  buildThreeSpreadCommentary,
  drawDailyCard,
  drawRandomCard,
  drawThreeCardSpread,
  getKstDateKey,
  getTarotThemeMeta,
  getThreeSpreadLayoutMeta,
} from '../data/tarotDeck';
import type {
  BookmarkEntry,
  DrawnCard,
  TarotTheme,
  ThreeSpreadLayout,
} from '../data/tarotTypes';
import { TarotCardArt } from './TarotCardArt';

const HERO_IMAGE = '/src/assets/images/yeobaek_hero_still_life_1798703129069.jpg';
const CARD_BACK_IMAGE = '/src/assets/images/yeobaek_card_back_1798703129876.jpg';

type CommandMode = 'daily' | 'three' | 'attendance' | 'rank' | 'bookmarks' | 'owner';
type RankSortBy = 'pages' | 'attendance' | 'tarot' | 'message';

interface RankState {
  readerName: string;
  totalPages: number;
  messageCount: number;
  attendanceCount: number;
  tarotCount: number;
  bookmarkCount: number;
}

const RANK_STORAGE_KEY = 'yeobaek_web_rank_v1';

const RANK_TIERS: { minLevel: number; title: string }[] = [
  { minLevel: 1, title: '첫 페이지를 연 독자' },
  { minLevel: 3, title: '여백을 채우는 이' },
  { minLevel: 6, title: '조용한 서재의 단골' },
  { minLevel: 10, title: '계절을 기록하는 문장가' },
  { minLevel: 15, title: '오래된 서재의 사서' },
  { minLevel: 25, title: '달빛 아래 책장을 넘기는 이' },
  { minLevel: 40, title: '여백의 고전' },
];

const RANK_SORT_OPTIONS: { id: RankSortBy; label: string }[] = [
  { id: 'pages', label: '쪽수순' },
  { id: 'attendance', label: '출석순' },
  { id: 'tarot', label: '타로순' },
  { id: 'message', label: '대화순' },
];

function getRankTierTitle(level: number): string {
  for (let i = RANK_TIERS.length - 1; i >= 0; i -= 1) {
    if (level >= RANK_TIERS[i].minLevel) return RANK_TIERS[i].title;
  }
  return RANK_TIERS[0].title;
}

function totalPagesToReachLevel(targetLevel: number): number {
  let total = 0;
  for (let lv = 1; lv < targetLevel; lv += 1) {
    total += 100 + (lv - 1) * 60;
  }
  return total;
}

function getNextRankTierInfo(level: number, totalPages: number) {
  const next = RANK_TIERS.find((t) => t.minLevel > level);
  if (!next) return null;
  const targetPages = totalPagesToReachLevel(next.minLevel);
  return {
    targetLevel: next.minLevel,
    title: next.title,
    levelsLeft: next.minLevel - level,
    pagesLeft: Math.max(0, targetPages - totalPages),
  };
}

function computeRankProgress(totalPages: number) {
  let remaining = Math.max(0, Math.floor(totalPages));
  let level = 1;
  while (true) {
    const needed = 100 + (level - 1) * 60;
    if (remaining < needed) {
      return {
        level,
        currentPages: remaining,
        neededPages: needed,
        progressPct: Math.round((remaining / needed) * 100),
        tierTitle: getRankTierTitle(level),
      };
    }
    remaining -= needed;
    level += 1;
  }
}

function loadInitialRankState(): RankState {
  try {
    const raw = localStorage.getItem(RANK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.totalPages === 'number') {
        return {
          readerName: typeof parsed.readerName === 'string' && parsed.readerName.trim() ? parsed.readerName : '여백의 독자',
          totalPages: parsed.totalPages,
          messageCount: parsed.messageCount ?? 0,
          attendanceCount: parsed.attendanceCount ?? 0,
          tarotCount: parsed.tarotCount ?? 0,
          bookmarkCount: parsed.bookmarkCount ?? 0,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    readerName: '여백의 독자',
    totalPages: 342,
    messageCount: 18,
    attendanceCount: 2,
    tarotCount: 6,
    bookmarkCount: 2,
  };
}

interface AttendanceRecord {
  dateKey: string;
  checkedAt: string;
  note: string;
}

const ATTENDANCE_STORAGE_KEY = 'yeobaek_web_attendance_v1';

const ATTENDANCE_QUOTES = [
  '하루의 틈에 잠시 앉아 숨을 고르는 일만으로도, 오늘은 충분히 잘 지나가고 있습니다.',
  '서두르지 않고 펼쳐 둔 한 페이지가 오늘의 마음을 조용히 지켜 줍니다.',
  '어제의 문장을 다 읽지 못했어도 괜찮습니다. 오늘의 여백은 늘 새 종이로 열립니다.',
  '작은 도장 하나가 쌓여, 어느 날 돌아보면 한 권의 조용한 계절이 되어 있습니다.',
  '바쁜 하루 사이로 잠깐 고개를 들어 숨 쉬는 이 시간이 당신의 책갈피가 되기를 바랍니다.',
  '큰 결심보다 매일 책상 앞에 잠시 머무는 다정한 습관이 마음을 오래 붙들어 줍니다.',
  '아직 적히지 않은 오늘의 페이지에는 서두르지 않아도 될 만큼의 여백이 남아 있습니다.',
  '고요히 문을 두드린 오늘의 발자국이, 내일의 당신에게 잔잔한 안부가 되어 줄 것입니다.',
];

function shiftDateKey(baseDateKey: string, deltaDays: number): string {
  const [y, m, d] = baseDateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getWeekdayKr(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return ['일', '월', '화', '수', '목', '금', '토'][dt.getUTCDay()];
}

function getAttendanceChapterTitle(totalDays: number): string {
  if (totalDays >= 100) return '오래된 서재의 벗';
  if (totalDays >= 60) return '계절을 건너는 독자';
  if (totalDays >= 30) return '한 달을 채운 기록자';
  if (totalDays >= 14) return '조용한 서재의 단골';
  if (totalDays >= 7) return '일주일의 책갈피';
  if (totalDays >= 3) return '여백에 머무는 이';
  return '첫 장을 펼친 독자';
}

const SOLAR_TERMS_24: Array<[number, number, string, string, 'spring' | 'summer' | 'autumn' | 'winter', string]> = [
  [1, 5, '소한', '小寒', 'winter', '가장 시린 바람 사이로도 서재의 온기는 조용히 남습니다.'],
  [1, 20, '대한', '大寒', 'winter', '깊은 겨울 끝자락, 차분히 숨을 고르며 다음 장을 기다립니다.'],
  [2, 4, '입춘', '立春', 'spring', '아직 찬 공기 너머로 새 계절의 첫 문장이 조심스레 열립니다.'],
  [2, 19, '우수', '雨水', 'spring', '얼어 있던 마음의 틈이 봄비처럼 서서히 풀려 가는 때입니다.'],
  [3, 5, '경칩', '驚蟄', 'spring', '잠들어 있던 작은 다짐들이 기지개를 켜며 깨어나는 절기입니다.'],
  [3, 20, '춘분', '春分', 'spring', '낮과 밤이 고르게 마주 앉듯, 마음의 무게도 잠시 균형을 찾습니다.'],
  [4, 4, '청명', '淸明', 'spring', '하늘이 맑게 트이는 날, 복잡한 생각도 한 줄로 단정해집니다.'],
  [4, 20, '곡우', '穀雨', 'spring', '조용히 내리는 비가 씨앗을 적시듯, 오늘의 기록이 천천히 자랍니다.'],
  [5, 5, '입하', '立夏', 'summer', '초록이 짙어지는 문턱에서, 마음의 페이지도 한결 선명해집니다.'],
  [5, 21, '소만', '小滿', 'summer', '햇살이 차오르는 계절, 크지 않은 기쁨들이 촘촘히 채워집니다.'],
  [6, 5, '망종', '芒種', 'summer', '지금 심어 두는 다정한 습관 하나가 머지않은 계절의 볕이 됩니다.'],
  [6, 21, '하지', '夏至', 'summer', '해가 가장 오래 머무는 날, 서두르지 않고 하루의 빛을 건넵니다.'],
  [7, 7, '소서', '小暑', 'summer', '더위가 스며드는 오후, 서재의 그늘 아래서 잠시 숨을 식혀 보세요.'],
  [7, 22, '대서', '大暑', 'summer', '뜨거운 한여름 한가운데일수록 차분한 여백 한 뼘이 귀해집니다.'],
  [8, 7, '입추', '立秋', 'autumn', '아직 남은 더위 끝자락에 선선한 저녁 바람 한 줄기가 섞입니다.'],
  [8, 23, '처서', '處暑', 'autumn', '여름의 소란이 물러나고, 책장을 넘기기 좋은 고요가 돌아옵니다.'],
  [9, 7, '백로', '白露', 'autumn', '아침 풀잎에 맑은 이슬이 맺히듯, 생각도 또렷한 문장으로 고입니다.'],
  [9, 22, '추분', '秋分', 'autumn', '빛과 어둠이 나란히 서는 날, 지나온 계절을 담담히 돌아봅니다.'],
  [10, 8, '한로', '寒露', 'autumn', '공기가 제법 서늘해지는 저녁, 따뜻한 차와 짧은 글귀가 어울립니다.'],
  [10, 23, '상강', '霜降', 'autumn', '서리가 내리기 전 마지막 단풍처럼, 오늘의 하루를 곱게 접어 둡니다.'],
  [11, 7, '입동', '立冬', 'winter', '겨울의 문턱에 서서, 올해 채워 온 페이지들을 조용히 어루만집니다.'],
  [11, 22, '소설', '小雪', 'winter', '첫눈을 기다리는 마음으로, 하얀 여백 위에 짧은 안부를 남깁니다.'],
  [12, 7, '대설', '大雪', 'winter', '눈이 소복이 쌓이는 계절, 바깥보다 안쪽의 고요에 귀 기울여 보세요.'],
  [12, 21, '동지', '冬至', 'winter', '가장 긴 밤의 끝에서, 내일은 아주 조금 더 긴 빛이 찾아옵니다.'],
];

function getSolarTermInfo(dateKey: string) {
  const [, mmStr, ddStr] = dateKey.split('-');
  const m = Number(mmStr || 12);
  const d = Number(ddStr || 21);
  let chosen = SOLAR_TERMS_24[SOLAR_TERMS_24.length - 1];
  for (const term of SOLAR_TERMS_24) {
    if (term[0] < m || (term[0] === m && term[1] <= d)) {
      chosen = term;
    } else {
      break;
    }
  }
  const [, , name, hanja, season, whisper] = chosen;
  const styles = {
    spring: {
      motifName: '매화 인장',
      eng: 'SPRING SEAL',
      borderClass: 'border-[#943E4A]',
      textClass: 'text-[#943E4A]',
      stampClass: 'border-2 border-[#943E4A] bg-[#F9EFF0] text-[#943E4A]',
    },
    summer: {
      motifName: '송엽 인장',
      eng: 'SUMMER SEAL',
      borderClass: 'border-[#14533E]',
      textClass: 'text-[#14533E]',
      stampClass: 'border-2 border-[#14533E] bg-[#EAF4EF] text-[#14533E]',
    },
    autumn: {
      motifName: '단풍 인장',
      eng: 'AUTUMN SEAL',
      borderClass: 'border-[#8E4424]',
      textClass: 'text-[#8E4424]',
      stampClass: 'border-2 border-[#8E4424] bg-[#F8F0E7] text-[#8E4424]',
    },
    winter: {
      motifName: '설화 인장',
      eng: 'WINTER SEAL',
      borderClass: 'border-[#263E5C]',
      textClass: 'text-[#263E5C]',
      stampClass: 'border-2 border-[#263E5C] bg-[#EDF1F7] text-[#263E5C]',
    },
  }[season];

  return { name, hanja, season, whisper, ...styles };
}

function loadInitialAttendance(todayKey: string): AttendanceRecord[] {
  try {
    const raw = localStorage.getItem(ATTENDANCE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  const dMinus2 = shiftDateKey(todayKey, -2);
  const dMinus1 = shiftDateKey(todayKey, -1);
  return [
    { dateKey: dMinus2, checkedAt: `${dMinus2} 21:14 KST`, note: '비 오는 저녁, 조용히 책장을 넘겼다.' },
    { dateKey: dMinus1, checkedAt: `${dMinus1} 09:32 KST`, note: '따뜻한 차 한 잔과 함께 하루를 열었다.' },
  ];
}

function computeAttendanceStats(records: AttendanceRecord[], todayKey: string) {
  const map = new Map(records.map((r) => [r.dateKey, r]));
  const sortedDates = Array.from(map.keys()).sort();

  let longest = sortedDates.length > 0 ? 1 : 0;
  let run = sortedDates.length > 0 ? 1 : 0;
  for (let i = 1; i < sortedDates.length; i += 1) {
    const prevNext = shiftDateKey(sortedDates[i - 1], 1);
    if (prevNext === sortedDates[i]) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  let currentStreak = 0;
  let cursor = todayKey;
  while (map.has(cursor)) {
    currentStreak += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  const monthPrefix = todayKey.slice(0, 7);
  const monthDays = sortedDates.filter((dk) => dk.startsWith(monthPrefix)).length;
  const recent7 = Array.from({ length: 7 }, (_, idx) => {
    const dk = shiftDateKey(todayKey, idx - 6);
    return {
      dateKey: dk,
      shortDate: `${dk.slice(5, 7)}.${dk.slice(8, 10)}`,
      weekday: getWeekdayKr(dk),
      checked: map.has(dk),
    };
  });

  const todayRecord = map.get(todayKey) ?? null;
  const quoteIdx = todayKey.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % ATTENDANCE_QUOTES.length;
  const solarTerm = getSolarTermInfo(todayKey);

  return {
    checkedToday: Boolean(todayRecord),
    todayRecord,
    totalDays: sortedDates.length,
    currentStreak,
    longestStreak: longest,
    monthDays,
    firstDate: sortedDates[0] ?? todayKey,
    chapterTitle: getAttendanceChapterTitle(Math.max(1, sortedDates.length)),
    quote: ATTENDANCE_QUOTES[quoteIdx],
    solarTerm,
    recent7,
    recentEntries: [...records].sort((a, b) => b.dateKey.localeCompare(a.dateKey)).slice(0, 7),
  };
}

interface SimulatorViewProps {
  bookmarks: BookmarkEntry[];
  onAddBookmark: (spreadType: 'daily' | 'three', cards: DrawnCard[], memo: string) => void;
  onUpdateBookmarkMemo: (id: string, memo: string) => void;
  onDeleteBookmark: (id: string) => void;
  onNavigateTab: (tab: 'simulator' | 'archive' | 'code' | 'legal') => void;
}

interface PendingSave {
  spreadType: 'daily' | 'three';
  cards: DrawnCard[];
}

export function SimulatorView({
  bookmarks,
  onAddBookmark,
  onUpdateBookmarkMemo,
  onDeleteBookmark,
  onNavigateTab,
}: SimulatorViewProps) {
  const [commandMode, setCommandMode] = useState<CommandMode>('daily');
  const [embedPreview, setEmbedPreview] = useState(false);

  // /오늘의카드 state
  const [dailyType, setDailyType] = useState<'fixed' | 'random'>('fixed');
  const [dailyTheme, setDailyTheme] = useState<TarotTheme>('general');
  const [dailyDrawn, setDailyDrawn] = useState<DrawnCard | null>(null);
  const [dailyExpanded, setDailyExpanded] = useState(false);
  const [dailyShowImage, setDailyShowImage] = useState(false);
  const [dailyConcern, setDailyConcern] = useState('');
  const [dailyAiReading, setDailyAiReading] = useState<string | null>(null);
  const [dailyAiLoading, setDailyAiLoading] = useState(false);
  const [dailyAiError, setDailyAiError] = useState<string | null>(null);
  const [dailyAiOpen, setDailyAiOpen] = useState(true);

  // /세장뽑기 state
  const [threeLayout, setThreeLayout] = useState<ThreeSpreadLayout>('timeline');
  const [threeTheme, setThreeTheme] = useState<TarotTheme>('general');
  const [threeDrawn, setThreeDrawn] = useState<DrawnCard[] | null>(null);
  const [revealedCount, setRevealedCount] = useState<number>(0);
  const [threeExpanded, setThreeExpanded] = useState(false);
  const [threeShowImages, setThreeShowImages] = useState(false);
  const [threeFlipped, setThreeFlipped] = useState<[boolean, boolean, boolean]>([false, false, false]);
  const [threeConcern, setThreeConcern] = useState('');
  const [threeAiReading, setThreeAiReading] = useState<string | null>(null);
  const [threeAiLoading, setThreeAiLoading] = useState(false);
  const [threeAiError, setThreeAiError] = useState<string | null>(null);
  const [threeAiOpen, setThreeAiOpen] = useState(true);

  // /책갈피 state
  const [bookmarkFilter, setBookmarkFilter] = useState<'all' | 'daily' | 'three'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingMemo, setEditingMemo] = useState('');

  // Modal state for saving bookmark memo
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);
  const [memoDraft, setMemoDraft] = useState('');

  // !버전 & !여백 owner simulation state
  const [ownerSynced, setOwnerSynced] = useState(false);
  const [updatingSim, setUpdatingSim] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [cardImgFailed, setCardImgFailed] = useState(false);

  const todayKey = getKstDateKey();

  // /출석 state (persisted locally for preview)
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>(() =>
    loadInitialAttendance(todayKey)
  );
  const [attendanceNoteDraft, setAttendanceNoteDraft] = useState('');
  const [attendanceJustStamped, setAttendanceJustStamped] = useState(false);
  const [attendanceBoardOpen, setAttendanceBoardOpen] = useState(false);
  const [attendanceHistoryOpen, setAttendanceHistoryOpen] = useState(false);
  const [attendanceVisitorsOpen, setAttendanceVisitorsOpen] = useState(false);

  // /랭크 · /순위 state
  const [rankState, setRankState] = useState<RankState>(loadInitialRankState);
  const [rankSortBy, setRankSortBy] = useState<RankSortBy>('pages');
  const [rankDetailOpen, setRankDetailOpen] = useState(false);
  const [rankRoadmapOpen, setRankRoadmapOpen] = useState(false);
  const [rankBoardOpen, setRankBoardOpen] = useState(false);
  const [levelUpNotice, setLevelUpNotice] = useState<{
    oldLevel: number;
    newLevel: number;
    tierTitle: string;
  } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(attendanceRecords));
    } catch {
      // Ignore storage quota errors
    }
  }, [attendanceRecords]);

  useEffect(() => {
    try {
      localStorage.setItem(RANK_STORAGE_KEY, JSON.stringify(rankState));
    } catch {
      // Ignore storage quota errors
    }
  }, [rankState]);

  const attendanceStats = computeAttendanceStats(attendanceRecords, todayKey);
  const rankProgress = computeRankProgress(rankState.totalPages);
  const nextTierInfo = getNextRankTierInfo(rankProgress.level, rankState.totalPages);

  const rawLeaderboard = [
    { name: '서재지기', pages: 780, attendance: 14, tarot: 18, message: 42, isSelf: false },
    { name: '밤의 책갈피', pages: 520, attendance: 9, tarot: 12, message: 29, isSelf: false },
    {
      name: rankState.readerName || '여백의 독자',
      pages: rankState.totalPages,
      attendance: rankState.attendanceCount,
      tarot: rankState.tarotCount,
      message: rankState.messageCount,
      isSelf: true,
    },
    { name: '고요한 새벽', pages: 215, attendance: 6, tarot: 8, message: 14, isSelf: false },
    { name: '잉크 한 방울', pages: 110, attendance: 3, tarot: 4, message: 7, isSelf: false },
  ];

  const pagesSortedLeaderboard = [...rawLeaderboard].sort((a, b) => b.pages - a.pages);
  const selfRankPosition = Math.max(1, pagesSortedLeaderboard.findIndex((entry) => entry.isSelf) + 1);
  const aheadEntry = selfRankPosition > 1 ? pagesSortedLeaderboard[selfRankPosition - 2] : null;
  const pagesToNextRank = aheadEntry ? Math.max(1, aheadEntry.pages - rankState.totalPages) : 0;

  const sampleLeaderboard = [...rawLeaderboard].sort((a, b) => {
    if (rankSortBy === 'attendance') return b.attendance - a.attendance || b.pages - a.pages;
    if (rankSortBy === 'tarot') return b.tarot - a.tarot || b.pages - a.pages;
    if (rankSortBy === 'message') return b.message - a.message || b.pages - a.pages;
    return b.pages - a.pages;
  });

  const addSimPages = (
    delta: number,
    source: 'message' | 'attendance' | 'tarot' | 'bookmark'
  ) => {
    setRankState((prev) => {
      const oldLevel = computeRankProgress(prev.totalPages).level;
      const nextTotal = prev.totalPages + delta;
      const nextProgress = computeRankProgress(nextTotal);
      if (nextProgress.level > oldLevel) {
        setLevelUpNotice({
          oldLevel,
          newLevel: nextProgress.level,
          tierTitle: nextProgress.tierTitle,
        });
      }
      return {
        ...prev,
        totalPages: nextTotal,
        messageCount: prev.messageCount + (source === 'message' ? 1 : 0),
        attendanceCount: prev.attendanceCount + (source === 'attendance' ? 1 : 0),
        tarotCount: prev.tarotCount + (source === 'tarot' ? 1 : 0),
        bookmarkCount: prev.bookmarkCount + (source === 'bookmark' ? 1 : 0),
      };
    });
  };

  const handleCheckInToday = () => {
    const cleanNote = attendanceNoteDraft.trim().slice(0, 80);
    const nowTime = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());

    const wasAlreadyChecked = attendanceStats.checkedToday;
    setAttendanceRecords((prev) => {
      const exists = prev.find((item) => item.dateKey === todayKey);
      if (exists) {
        if (!cleanNote) return prev;
        return prev.map((item) =>
          item.dateKey === todayKey ? { ...item, note: cleanNote } : item
        );
      }
      return [
        ...prev,
        {
          dateKey: todayKey,
          checkedAt: `${todayKey} ${nowTime} KST`,
          note: cleanNote,
        },
      ];
    });
    if (!wasAlreadyChecked) {
      addSimPages(30, 'attendance');
    }
    setAttendanceJustStamped(!wasAlreadyChecked);
    setAttendanceNoteDraft('');
  };

  const handleResetAttendanceSim = () => {
    setAttendanceRecords([]);
    setAttendanceJustStamped(false);
    setAttendanceNoteDraft('');
  };

  const handleDrawDaily = (mode: 'fixed' | 'random') => {
    setDailyType(mode);
    setDailyExpanded(false);
    setDailyShowImage(false);
    setDailyAiReading(null);
    setDailyAiError(null);
    setDailyDrawn(mode === 'fixed' ? drawDailyCard('yeobaek-reader', todayKey) : drawRandomCard());
    addSimPages(10, 'tarot');
  };

  const handleDrawThree = (layoutOverride?: ThreeSpreadLayout) => {
    const activeLayout = layoutOverride ?? threeLayout;
    setThreeExpanded(false);
    setThreeShowImages(false);
    setThreeFlipped([false, false, false]);
    setThreeAiReading(null);
    setThreeAiError(null);
    setThreeDrawn(drawThreeCardSpread(activeLayout));
    setRevealedCount(3);
    addSimPages(12, 'tarot');
  };

  const handleChangeThreeLayout = (nextLayout: ThreeSpreadLayout) => {
    setThreeLayout(nextLayout);
    if (threeDrawn) {
      const nextMeta = getThreeSpreadLayoutMeta(nextLayout);
      setThreeDrawn(
        threeDrawn.map((item, idx) => ({
          ...item,
          positionLabel: nextMeta.positions[idx] ?? item.positionLabel,
        }))
      );
      setThreeAiReading(null);
      setThreeAiError(null);
    }
  };

  const requestGeminiReading = async (
    spreadType: 'daily' | 'three',
    cards: DrawnCard[],
    concern: string
  ) => {
    const isDaily = spreadType === 'daily';
    if (isDaily) {
      setDailyAiLoading(true);
      setDailyAiError(null);
    } else {
      setThreeAiLoading(true);
      setThreeAiError(null);
    }

    try {
      const themeMeta = getTarotThemeMeta(isDaily ? dailyTheme : threeTheme);
      const layoutMeta = !isDaily ? getThreeSpreadLayoutMeta(threeLayout) : null;

      let structuralNotes: string[] = [];
      if (isDaily && cards[0]) {
        const singleCom = buildCardCommentary(cards[0].card, cards[0].isReversed, dailyTheme);
        structuralNotes = [singleCom.symbolMeta, singleCom.themeLens, singleCom.directionGuide];
      } else if (!isDaily && cards.length >= 3) {
        const spreadCom = buildThreeSpreadCommentary(cards, threeTheme, threeLayout);
        structuralNotes = [
          spreadCom.elementalDynamic,
          spreadCom.structuralPattern,
          spreadCom.themeSynthesis,
        ];
      }

      const payloadCards = cards.map((item) => {
        const copy = item.isReversed ? item.card.reversed : item.card.upright;
        return {
          position: item.positionLabel,
          nameKr: item.card.nameKr,
          nameEn: item.card.nameEn,
          arcanaLabel: item.card.arcanaLabel,
          isReversed: item.isReversed,
          keywords: copy.keywords,
          quote: copy.quote,
          question: copy.question,
          note: copy.note,
        };
      });

      const response = await fetch('/api/gemini/reading', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spreadType,
          concern: concern.trim().slice(0, 150),
          themeLabel: themeMeta.label,
          spreadLayoutLabel: layoutMeta ? `${layoutMeta.label} (${layoutMeta.positions.join(' · ')})` : '',
          structuralNotes,
          cards: payloadCards,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        reading?: string;
        error?: string;
      };

      if (!response.ok || !data.reading) {
        const errMsg =
          data.error || '여백의 깊은 해설을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
        if (isDaily) {
          setDailyAiError(errMsg);
        } else {
          setThreeAiError(errMsg);
        }
        return;
      }

      if (isDaily) {
        setDailyAiReading(data.reading);
        setDailyAiOpen(true);
      } else {
        setThreeAiReading(data.reading);
        setThreeAiOpen(true);
      }
    } catch {
      const errMsg = '서버와 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.';
      if (isDaily) {
        setDailyAiError(errMsg);
      } else {
        setThreeAiError(errMsg);
      }
    } finally {
      if (isDaily) {
        setDailyAiLoading(false);
      } else {
        setThreeAiLoading(false);
      }
    }
  };

  const toggleThreeFlip = (idx: number) => {
    setThreeFlipped((prev) => {
      const next: [boolean, boolean, boolean] = [...prev];
      next[idx] = !next[idx];
      return next;
    });
  };

  const openSaveModal = (spreadType: 'daily' | 'three', cards: DrawnCard[]) => {
    setPendingSave({ spreadType, cards });
    setMemoDraft('');
  };

  const submitSaveModal = () => {
    if (!pendingSave) return;
    onAddBookmark(pendingSave.spreadType, pendingSave.cards, memoDraft.trim());
    addSimPages(15, 'bookmark');
    setPendingSave(null);
    setMemoDraft('');
  };

  const filteredBookmarks = bookmarks.filter((entry) =>
    bookmarkFilter === 'all' ? true : entry.spreadType === bookmarkFilter
  );

  const handleSimulateUpdate = () => {
    if (updatingSim || ownerSynced) return;
    setUpdatingSim(true);
    window.setTimeout(() => {
      setOwnerSynced(true);
      setUpdatingSim(false);
    }, 650);
  };

  return (
    <div className="space-y-16">
      {/* Editorial Hero Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch pt-4">
        <div className="lg:col-span-7 flex flex-col justify-between py-2">
          <div className="space-y-6">
            <p className="text-xs tracking-[0.14em] text-[#6B655E]">
              문학 타로 디스코드 봇 · 78장 전체 덱 · 우분투 24시간 구동
            </p>
            <h1 className="font-serif-kr text-3xl sm:text-4xl lg:text-[2.75rem] leading-[1.28] text-[#1C1917] font-normal [text-wrap:balance]">
              오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.
            </h1>
            <p className="text-[15px] sm:text-base leading-[1.85] text-[#44403C] max-w-[62ch]">
              거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다.
              바쁜 하루 끝, 잠시 책장을 덮고 쉬어 가고 싶을 때 언제든 한 장 펼쳐 보세요.
            </p>
          </div>

          <div className="mt-10 pt-6 border-t border-[#E5DFD5] flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setCommandMode('daily');
                handleDrawDaily('fixed');
              }}
              className="px-5 py-2.5 text-sm font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              오늘의 카드 펼치기
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('code')}
              className="px-5 py-2.5 text-sm font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              우분투 24시간 설치 보기
            </button>
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="h-full min-h-[260px] rounded-md overflow-hidden border border-[#E5DFD5] bg-[#F3EFE8]">
            {!heroImgFailed ? (
              <img
                src={HERO_IMAGE}
                alt="열린 문학 책 사이에 조용히 놓인 여백 타로 카드"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center">
                <p className="font-serif-kr text-2xl text-[#1C1917]">여백</p>
                <p className="text-xs text-[#6B655E] mt-2">오늘의 문장 사이에 조용히 놓아 두는 문학 타로</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Operational Utility Ribbon (Bot Profile Copy from Reference) */}
      <section className="border-y border-[#E5DFD5] py-5 grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
        <div>
          <p className="text-xs text-[#6B655E] mb-1">한 줄 소개</p>
          <p className="text-[#1C1917]">오늘의 문장 사이에 조용히 놓아 두는 문학 타로, 여백.</p>
        </div>
        <div>
          <p className="text-xs text-[#6B655E] mb-1">상태 메시지 자동 순환</p>
          <p className="text-[#1C1917]">
            조용히 책장을 넘기는 중 <span className="text-[#A8A29E] mx-1">/</span> 오늘의 여백을 펼치는 중
          </p>
        </div>
        <div>
          <p className="text-xs text-[#6B655E] mb-1">지원 명령어</p>
          <p className="font-mono-code text-xs text-[#1C1917] leading-6">
            /오늘의카드 · /세장뽑기 · /타로사전 · /출석 · /내서재 · /랭크 · /순위 · /책갈피 · /도움말 · !버전 · !여백
          </p>
        </div>
      </section>

      {/* Interactive Command Simulator Workspace */}
      <section className="space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <p className="text-xs text-[#6B655E] mb-1">01. 디스코드 명령어 체험</p>
            <h2 className="font-serif-kr text-2xl sm:text-3xl text-[#1C1917] font-normal">
              실제 봇처럼 펼쳐 보기
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Command Selector */}
            <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5] overflow-x-auto">
              {(
                [
                  { id: 'daily', label: '/오늘의카드' },
                  { id: 'three', label: '/세장뽑기' },
                  { id: 'attendance', label: '/출석' },
                  { id: 'rank', label: '/랭크 · /순위' },
                  { id: 'bookmarks', label: `/책갈피 (${bookmarks.length})` },
                  { id: 'owner', label: '!버전 · !여백' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCommandMode(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    commandMode === tab.id
                      ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs'
                      : 'text-[#6B655E] hover:text-[#1C1917]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {commandMode !== 'owner' && (
              <button
                type="button"
                onClick={() => setEmbedPreview((prev) => !prev)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  embedPreview
                    ? 'bg-[#2B2D31] text-[#F2F3F5] border-[#2B2D31]'
                    : 'bg-transparent text-[#44403C] border-[#D6CEBE] hover:bg-[#F3EFE8]'
                }`}
              >
                {embedPreview ? '에디토리얼 보기' : '디스코드 V2 미리보기'}
              </button>
            )}
          </div>
        </div>

        {/* Mode 1: /오늘의카드 */}
        {commandMode === 'daily' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4 space-y-5">
              <button
                type="button"
                onClick={() => handleDrawDaily(dailyDrawn ? 'random' : 'fixed')}
                className="group w-full max-w-[280px] mx-auto lg:mx-0 block text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#14532D] cursor-pointer"
              >
                <div className="aspect-[3/4] rounded-md overflow-hidden border border-[#D6CEBE] bg-[#F3EFE8] transition-transform duration-200 group-hover:-translate-y-1">
                  {!cardImgFailed ? (
                    <img
                      src={CARD_BACK_IMAGE}
                      alt="여백 타로 카드 뒷면"
                      referrerPolicy="no-referrer"
                      onError={() => setCardImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center">
                      <span className="font-serif-kr text-xl text-[#14532D]">여백</span>
                      <span className="text-xs text-[#6B655E] mt-2">눌러서 한 장 펼치기</span>
                    </div>
                  )}
                </div>
              </button>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => handleDrawDaily('fixed')}
                  className="px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  오늘의 고정 카드
                </button>
                <button
                  type="button"
                  onClick={() => handleDrawDaily('random')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  새로 한 장 뽑기
                </button>
              </div>
              <p className="text-xs text-[#6B655E] leading-relaxed">
                한국 시간({todayKey}) 기준으로 하루에 한 장의 고정 카드를 열거나, 원할 때 새 카드를 펼쳐 볼 수 있습니다.
              </p>

              <div className="pt-4 border-t border-[#E5DFD5] space-y-2.5">
                <p className="text-xs font-medium text-[#44403C]">리딩 초점 주제 (타로 정확도)</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {TAROT_THEMES.map((themeItem) => (
                    <button
                      key={themeItem.id}
                      type="button"
                      onClick={() => {
                        setDailyTheme(themeItem.id);
                        setDailyAiReading(null);
                      }}
                      className={`px-2 py-1.5 text-[11px] rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        dailyTheme === themeItem.id
                          ? 'bg-[#14532D] text-[#FBF9F5] border-[#14532D]'
                          : 'bg-[#FFFFFF] text-[#44403C] border-[#D6CEBE] hover:bg-[#F3EFE8]'
                      }`}
                    >
                      {themeItem.shortLabel}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[#6B655E] leading-relaxed">
                  {getTarotThemeMeta(dailyTheme).focusHint}
                </p>
              </div>

              <div className="pt-4 border-t border-[#E5DFD5] space-y-2">
                <label
                  htmlFor="yeobaek-daily-concern"
                  className="block text-xs font-medium text-[#44403C]"
                >
                  마음속 고민 한 줄 (선택 · 최대 150자)
                </label>
                <input
                  id="yeobaek-daily-concern"
                  type="text"
                  maxLength={150}
                  value={dailyConcern}
                  onChange={(e) => setDailyConcern(e.target.value)}
                  placeholder="예: 요즘 마음이 자꾸 급해지는데 잠시 쉬어가도 될까요?"
                  className="w-full px-3 py-2 text-xs bg-[#FFFFFF] border border-[#D6CEBE] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#14532D]"
                />
                <p className="text-[11px] text-[#6B655E] leading-relaxed">
                  주제와 원소·수비학 구조가 기본 해설과 Gemini 깊은 해설 모두에 반영됩니다.
                </p>
              </div>
            </div>

            <div className="lg:col-span-8">
              {!dailyDrawn ? (
                <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-10 text-center space-y-4">
                  <p className="text-xs text-[#6B655E]">
                    /오늘의카드 · {getTarotThemeMeta(dailyTheme).label}
                  </p>
                  <p className="font-serif-kr text-xl text-[#1C1917]">
                    잠시 책장을 덮고, 오늘의 마음을 닮은 한 장을 펼쳐 보세요.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleDrawDaily('fixed')}
                    className="px-5 py-2.5 text-sm font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    오늘의 카드 펼치기
                  </button>
                </div>
              ) : (
                <SingleReadingCard
                  drawn={dailyDrawn}
                  modeLabel={dailyType === 'fixed' ? '오늘의 카드' : '한 장 뽑기'}
                  theme={dailyTheme}
                  dateKey={todayKey}
                  embedPreview={embedPreview}
                  expanded={dailyExpanded}
                  showImage={dailyShowImage}
                  concern={dailyConcern}
                  aiReading={dailyAiReading}
                  aiLoading={dailyAiLoading}
                  aiError={dailyAiError}
                  aiOpen={dailyAiOpen}
                  onToggleExpand={() => setDailyExpanded((prev) => !prev)}
                  onToggleImage={() => setDailyShowImage((prev) => !prev)}
                  onToggleAiOpen={() => setDailyAiOpen((prev) => !prev)}
                  onRequestAi={() => requestGeminiReading('daily', [dailyDrawn], dailyConcern)}
                  onSave={() => openSaveModal('daily', [dailyDrawn])}
                />
              )}
            </div>
          </div>
        )}

        {/* Mode 2: /세장뽑기 */}
        {commandMode === 'three' && (() => {
          const activeLayoutMeta = getThreeSpreadLayoutMeta(threeLayout);
          const activeThemeMeta = getTarotThemeMeta(threeTheme);
          return (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD5] pb-5">
              <div>
                <p className="text-xs text-[#6B655E]">
                  /세장뽑기 · {activeLayoutMeta.label} ({activeLayoutMeta.positions.join(' · ')}) · {activeThemeMeta.label}
                </p>
                <p className="text-sm text-[#44403C] mt-1">{activeLayoutMeta.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleDrawThree()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  {threeDrawn ? '세 장 다시 펼치기' : '세 장 펼치기'}
                </button>
                {threeDrawn && (
                  <>
                    <button
                      type="button"
                      disabled={threeAiLoading}
                      onClick={() => requestGeminiReading('three', threeDrawn, threeConcern)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#14532D]/40 bg-[#FBF9F5] text-[#14532D] rounded-md hover:bg-[#EBF3ED] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {threeAiLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Feather className="w-3.5 h-3.5" />
                      )}
                      {threeAiLoading
                        ? '흐름을 엮는 중...'
                        : threeAiReading
                          ? '깊은 흐름 해설 다시 읽기'
                          : '깊은 흐름 해설 읽기'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openSaveModal('three', threeDrawn)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                      세 장 모두 책갈피에 남기기
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Spread Layout + Theme Precision Controls */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 bg-[#FFFFFF] border border-[#E5DFD5] rounded-md p-4">
              <div className="lg:col-span-6 space-y-2">
                <p className="text-xs font-medium text-[#44403C]">배열 구조 (질문의 성격에 맞춰 선택)</p>
                <div className="flex flex-wrap gap-1.5">
                  {THREE_SPREAD_LAYOUTS.map((layoutItem) => (
                    <button
                      key={layoutItem.id}
                      type="button"
                      onClick={() => handleChangeThreeLayout(layoutItem.id)}
                      className={`px-3 py-1.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        threeLayout === layoutItem.id
                          ? 'bg-[#14532D] text-[#FBF9F5] border-[#14532D]'
                          : 'bg-[#FBF9F5] text-[#44403C] border-[#D6CEBE] hover:bg-[#F3EFE8]'
                      }`}
                    >
                      {layoutItem.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-6 space-y-2">
                <p className="text-xs font-medium text-[#44403C]">리딩 초점 주제</p>
                <div className="flex flex-wrap gap-1.5">
                  {TAROT_THEMES.map((themeItem) => (
                    <button
                      key={themeItem.id}
                      type="button"
                      onClick={() => {
                        setThreeTheme(themeItem.id);
                        setThreeAiReading(null);
                      }}
                      className={`px-2.5 py-1.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        threeTheme === themeItem.id
                          ? 'bg-[#14532D] text-[#FBF9F5] border-[#14532D]'
                          : 'bg-[#FBF9F5] text-[#44403C] border-[#D6CEBE] hover:bg-[#F3EFE8]'
                      }`}
                    >
                      {themeItem.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-12 pt-3 border-t border-[#E5DFD5] flex flex-col sm:flex-row sm:items-center gap-3">
                <label
                  htmlFor="yeobaek-three-concern"
                  className="text-xs font-medium text-[#44403C] shrink-0"
                >
                  마음속 고민 한 줄 (선택)
                </label>
                <input
                  id="yeobaek-three-concern"
                  type="text"
                  maxLength={150}
                  value={threeConcern}
                  onChange={(e) => setThreeConcern(e.target.value)}
                  placeholder="예: 새로운 일을 시작하려는데 지난 경험 때문에 망설여집니다."
                  className="w-full px-3 py-1.5 text-xs bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#14532D]"
                />
              </div>
            </div>

            {!threeDrawn ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {activeLayoutMeta.positions.map((pos, idx) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => handleDrawThree()}
                    className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-8 text-center hover:bg-[#F3EFE8]/60 transition-colors cursor-pointer space-y-2"
                  >
                    <p className="font-serif-latin text-xs tracking-widest text-[#6B655E]">
                      0{idx + 1}
                    </p>
                    <p className="font-serif-kr text-xl text-[#1C1917]">{pos}</p>
                    <p className="text-xs text-[#6B655E] leading-relaxed">
                      {activeLayoutMeta.positionHints[idx]}
                    </p>
                  </button>
                ))}
              </div>
            ) : embedPreview ? (
              (() => {
                const commentary = buildThreeSpreadCommentary(threeDrawn, threeTheme, threeLayout);
                const orderLabels = ['첫 번째 카드', '두 번째 카드', '세 번째 카드'];
                return (
                  <div className="bg-[#313338] text-[#DBDEE1] rounded-md p-6 max-w-2xl">
                    <div className="flex items-center gap-2 text-xs text-[#949BA4] mb-3">
                      <span className="font-semibold text-[#F2F3F5]">여백</span>
                      <span>·</span>
                      <span>APP</span>
                      <span>·</span>
                      <span>Components V2</span>
                    </div>
                    <div className="bg-[#2B2D31] rounded p-5 border border-[#3F4147] space-y-4">
                      <div>
                        <p className="text-sm font-semibold text-[#F2F3F5]">
                          세 장의 카드를 책상 위에 나란히 내려두었습니다
                        </p>
                        <p className="text-xs text-[#949BA4] mt-1">
                          여백 · {activeLayoutMeta.label} ({activeLayoutMeta.positions.join(' · ')}) · {activeThemeMeta.label} · {todayKey}
                        </p>
                        <p className="text-xs text-[#DBDEE1] mt-3 bg-[#1E1F22]/70 rounded p-3">
                          {activeLayoutMeta.positions.join(' → ')} 순서로 아래 접힌 카드를 한 장씩 천천히 뒤집어 보세요.
                        </p>
                      </div>

                      {/* Components V2 Collapsible (type: 24) — Spoiler-free face-down cards */}
                      <div className="pt-3 border-t border-[#4E5058]">
                        <div className="rounded border border-[#3F4147] bg-[#1E1F22]/75 divide-y divide-[#3F4147] overflow-hidden">
                          {threeDrawn.slice(0, revealedCount).map((item, idx) => {
                            const copy = item.isReversed ? item.card.reversed : item.card.upright;
                            const dirText = item.isReversed ? '역방향' : '정방향';
                            const isCardOpen = threeFlipped[idx];
                            const pos = item.positionLabel ?? activeLayoutMeta.positions[idx] ?? '';
                            return (
                              <div key={`v2-col-${pos}-${idx}`}>
                                <button
                                  type="button"
                                  onClick={() => toggleThreeFlip(idx)}
                                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                      {orderLabels[idx]} · {pos} 뒤집기
                                    </p>
                                    <p className="text-[11px] text-[#949BA4] truncate">
                                      {activeLayoutMeta.positionHints[idx] ?? `${pos} 자리에 놓인 카드를 펼쳐 봅니다.`}
                                    </p>
                                  </div>
                                  {isCardOpen ? (
                                    <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                                  ) : (
                                    <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                                  )}
                                </button>
                                {isCardOpen && (
                                  <div className="px-4 pb-4 pt-3 space-y-3 bg-[#2B2D31]/40">
                                    <div className="space-y-1">
                                      <p className="text-sm font-semibold text-[#F2F3F5]">
                                        [{pos}] {item.card.numeral}. {item.card.nameKr} ({item.card.nameEn})
                                      </p>
                                      <p className="text-[11px] text-[#949BA4]">
                                        {item.card.arcanaLabel} · {dirText} · {copy.keywords.join(' · ')}
                                      </p>
                                      <p className="text-xs text-[#F2F3F5] leading-relaxed bg-[#1E1F22]/70 rounded p-2.5 mt-2">
                                        {copy.quote}
                                      </p>
                                      <p className="text-xs text-[#DBDEE1] pt-1">
                                        <span className="font-semibold text-[#F2F3F5]">질문 하나:</span> {copy.question}
                                      </p>
                                    </div>
                                    <div className="flex justify-center pt-1">
                                      <TarotCardArt
                                        card={item.card}
                                        isReversed={item.isReversed}
                                        positionLabel={pos}
                                        compact
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          <div>
                            <button
                              type="button"
                              onClick={() => setThreeExpanded((prev) => !prev)}
                              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                  세 장 흐름 · 원소 구조 해설 펼쳐 보기
                                </p>
                                <p className="text-[11px] text-[#949BA4] truncate">
                                  원소 조화, 수비학 흐름, {activeThemeMeta.label} 초점 해설을 함께 읽습니다.
                                </p>
                              </div>
                              {threeExpanded ? (
                                <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                              )}
                            </button>
                            {threeExpanded && (
                              <div className="px-4 pb-4 pt-2.5 space-y-2.5 bg-[#2B2D31]/40">
                                <p className="text-xs font-semibold text-[#F2F3F5]">
                                  {activeLayoutMeta.label} · {activeThemeMeta.label} 구조 해설
                                </p>
                                <p className="text-xs text-[#DBDEE1] leading-relaxed">{commentary.overview}</p>
                                <p className="text-xs text-[#B5BAC1] leading-relaxed">
                                  <span className="font-semibold text-[#F2F3F5]">원소 흐름:</span> {commentary.elementalDynamic}
                                </p>
                                <p className="text-xs text-[#B5BAC1] leading-relaxed">
                                  <span className="font-semibold text-[#F2F3F5]">수비·구조:</span> {commentary.structuralPattern}
                                </p>
                                <p className="text-xs text-[#DBDEE1] leading-relaxed bg-[#1E1F22]/70 rounded p-2.5">
                                  {commentary.themeSynthesis}
                                </p>
                                <div className="space-y-1.5 pt-1">
                                  {commentary.items.map((row) => (
                                    <p key={row.position} className="text-xs text-[#B5BAC1] leading-relaxed">
                                      <span className="font-semibold text-[#F2F3F5]">
                                        [{row.position}] {row.title}:
                                      </span>{' '}
                                      {row.detail}
                                    </p>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>

                          {threeAiReading && (
                            <div>
                              <button
                                type="button"
                                onClick={() => setThreeAiOpen((prev) => !prev)}
                                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                    여백의 깊은 흐름 해설 (AI)
                                  </p>
                                  <p className="text-[11px] text-[#949BA4] truncate">
                                    {threeConcern.trim()
                                      ? '적어 두신 고민과 세 장의 시간 흐름을 엮어 적은 문장입니다.'
                                      : '세 장의 결을 이어 천천히 적은 문학 해설입니다.'}
                                  </p>
                                </div>
                                {threeAiOpen ? (
                                  <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                                ) : (
                                  <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                                )}
                              </button>
                              {threeAiOpen && (
                                <div className="px-4 pb-4 pt-2.5 space-y-2 bg-[#2B2D31]/40">
                                  {threeConcern.trim() && (
                                    <p className="text-[11px] text-[#949BA4]">
                                      적어 둔 고민: “{threeConcern.trim()}”
                                    </p>
                                  )}
                                  <p className="text-xs text-[#F2F3F5] leading-[1.85] whitespace-pre-line">
                                    {threeAiReading}
                                  </p>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {threeAiError && (
                        <p className="text-xs text-[#F87171] bg-[#1E1F22]/70 rounded px-3 py-2">
                          {threeAiError}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openSaveModal('three', threeDrawn)}
                          className="px-3.5 py-1.5 text-xs font-medium bg-[#4E5058] hover:bg-[#6D6F78] text-[#FFFFFF] rounded transition-colors cursor-pointer"
                        >
                          세 장 책갈피 남기기
                        </button>
                        <button
                          type="button"
                          disabled={threeAiLoading}
                          onClick={() => requestGeminiReading('three', threeDrawn, threeConcern)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#3B4A41] hover:bg-[#495C51] disabled:opacity-60 text-[#F2F3F5] rounded transition-colors cursor-pointer"
                        >
                          {threeAiLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                          {threeAiLoading ? '흐름 해설을 고르는 중...' : '깊은 흐름 해설 읽기'}
                        </button>
                      </div>

                      <p className="text-[11px] text-[#949BA4] pt-1">
                        여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로
                      </p>
                    </div>
                  </div>
                );
              })()
            ) : (
              (() => {
                const commentary = buildThreeSpreadCommentary(threeDrawn, threeTheme, threeLayout);
                return (
                  <div className="space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                      {threeDrawn.slice(0, revealedCount).map((item) => {
                        const copy = item.isReversed ? item.card.reversed : item.card.upright;
                        return (
                          <article
                            key={item.positionLabel}
                            className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 flex flex-col justify-between space-y-5"
                          >
                            <div className="space-y-4">
                              <div className="flex items-center justify-between text-xs text-[#6B655E]">
                                <span className="font-medium text-[#1C1917]">{item.positionLabel}</span>
                                <span>
                                  {item.card.numeral} ·{' '}
                                  <span className={item.isReversed ? 'text-[#78350F]' : 'text-[#14532D]'}>
                                    {item.isReversed ? '역방향' : '정방향'}
                                  </span>
                                </span>
                              </div>

                              <div>
                                <h3 className="font-serif-kr text-xl text-[#1C1917]">{item.card.nameKr}</h3>
                                <p className="font-serif-latin italic text-sm text-[#6B655E]">
                                  {item.card.nameEn}
                                </p>
                              </div>

                              <p className="text-xs text-[#6B655E]">{copy.keywords.join(' · ')}</p>

                              <blockquote className="font-serif-kr text-[15px] leading-[1.8] text-[#1C1917] py-4 border-y border-[#E5DFD5]">
                                “{copy.quote}”
                              </blockquote>
                            </div>

                            <div className="space-y-1.5">
                              <p className="text-xs text-[#6B655E]">질문 하나</p>
                              <p className="text-sm text-[#44403C] leading-relaxed">{copy.question}</p>
                            </div>
                          </article>
                        );
                      })}
                    </div>

                    {/* Collapsible Three-Card Images Gallery */}
                    <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setThreeShowImages((prev) => !prev)}
                        className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-[#F3EFE8]/60 transition-colors cursor-pointer"
                      >
                        <div>
                          <p className="text-xs text-[#6B655E]">Components V2 MediaGallery 접기·펼치기</p>
                          <p className="font-serif-kr text-base text-[#1C1917] mt-0.5">
                            {threeShowImages ? '나온 카드 이미지 접기 (3장)' : '나온 카드 이미지 펼치기 (3장)'}
                          </p>
                        </div>
                        {threeShowImages ? (
                          <ChevronUp className="w-4 h-4 text-[#6B655E]" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-[#6B655E]" />
                        )}
                      </button>

                      {threeShowImages && (
                        <div className="px-6 pb-6 pt-5 border-t border-[#E5DFD5] grid grid-cols-1 sm:grid-cols-3 gap-6 place-items-center bg-[#FBF9F5]">
                          {threeDrawn.slice(0, revealedCount).map((item) => (
                            <TarotCardArt
                              key={`ed-img-${item.positionLabel}`}
                              card={item.card}
                              isReversed={item.isReversed}
                              positionLabel={item.positionLabel}
                              compact
                            />
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Collapsible Three-Card Commentary Block */}
                    <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setThreeExpanded((prev) => !prev)}
                        className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-[#F3EFE8]/60 transition-colors cursor-pointer"
                      >
                        <div>
                          <p className="text-xs text-[#6B655E]">
                            원소 조화 · 수비학 · {activeThemeMeta.label} 구조 해설
                          </p>
                          <p className="font-serif-kr text-base text-[#1C1917] mt-0.5">
                            {threeExpanded ? '세 장 흐름·구조 해설 접기' : '세 장 흐름·구조 해설 펼치기'}
                          </p>
                        </div>
                        {threeExpanded ? (
                          <ChevronUp className="w-4 h-4 text-[#6B655E]" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-[#6B655E]" />
                        )}
                      </button>

                      {threeExpanded && (
                        <div className="px-6 pb-6 pt-4 border-t border-[#E5DFD5] space-y-4 text-sm">
                          <p className="text-[#1C1917] leading-[1.8]">{commentary.overview}</p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#FBF9F5] border border-[#E5DFD5] rounded-md p-4 text-xs">
                            <div className="space-y-1">
                              <p className="font-medium text-[#14532D]">원소 조화와 긴장</p>
                              <p className="text-[#44403C] leading-[1.75]">{commentary.elementalDynamic}</p>
                            </div>
                            <div className="space-y-1">
                              <p className="font-medium text-[#14532D]">수비·구조 흐름</p>
                              <p className="text-[#44403C] leading-[1.75]">{commentary.structuralPattern}</p>
                            </div>
                          </div>
                          <p className="text-xs text-[#1C1917] leading-[1.8] bg-[#F3EFE8]/60 rounded px-4 py-3">
                            {commentary.themeSynthesis}
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-2">
                            {commentary.items.map((row) => (
                              <div key={row.position} className="space-y-1.5">
                                <p className="text-xs font-medium text-[#14532D]">
                                  {row.position} · {row.title}
                                </p>
                                <p className="text-xs text-[#44403C] leading-[1.75]">{row.detail}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Optional Live Gemini Three-Card Literary Reading */}
                    {(threeAiLoading || threeAiError || threeAiReading) && (
                      <div className="border border-[#14532D]/30 rounded-md bg-[#FBF9F5] overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setThreeAiOpen((prev) => !prev)}
                          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-[#F3EFE8]/70 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5">
                            <Feather className="w-4 h-4 text-[#14532D] shrink-0" />
                            <div>
                              <p className="text-xs text-[#14532D]">
                                Gemini 문학 해설 · {activeLayoutMeta.label} · {activeThemeMeta.label}
                              </p>
                              <p className="font-serif-kr text-base text-[#1C1917] mt-0.5">
                                여백의 깊은 흐름 해설
                              </p>
                            </div>
                          </div>
                          {threeAiOpen ? (
                            <ChevronUp className="w-4 h-4 text-[#6B655E]" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[#6B655E]" />
                          )}
                        </button>

                        {threeAiOpen && (
                          <div className="px-6 pb-6 pt-4 border-t border-[#E5DFD5] space-y-3">
                            {threeConcern.trim() && (
                              <p className="text-xs text-[#6B655E]">
                                적어 둔 고민 · “{threeConcern.trim()}”
                              </p>
                            )}
                            {threeAiLoading ? (
                              <div className="flex items-center gap-2.5 text-sm text-[#44403C] py-2">
                                <Loader2 className="w-4 h-4 animate-spin text-[#14532D]" />
                                <span className="font-serif-kr">
                                  여백의 사서가 원소와 수비학 흐름을 천천히 엮고 있습니다...
                                </span>
                              </div>
                            ) : threeAiError ? (
                              <p className="text-xs text-[#991B1B] leading-relaxed">{threeAiError}</p>
                            ) : (
                              <p className="font-serif-kr text-[15px] leading-[1.95] text-[#1C1917] whitespace-pre-line">
                                {threeAiReading}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </div>
          );
        })()}

        {/* Mode 3: /출석 (서재 출석부) */}
        {commandMode === 'attendance' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4 space-y-5">
              <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-4">
                <div>
                  <p className="text-xs text-[#6B655E]">/출석 · 하루 한 번 서재 도장</p>
                  <h3 className="font-serif-kr text-xl text-[#1C1917] mt-1">
                    오늘의 서재에 발자국 남기기
                  </h3>
                  <p className="text-xs text-[#44403C] leading-[1.75] mt-2">
                    요란한 점수 대신 고요한 독서 카드에 하루 한 번 도장을 찍습니다. 최근 7일 도장판
                    PNG 이미지와 서재 칭호, 오늘의 짧은 문장을 함께 받아 보세요.
                  </p>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="yeobaek-attendance-note"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    오늘의 한마디 (선택, 최대 80자)
                  </label>
                  <input
                    id="yeobaek-attendance-note"
                    type="text"
                    maxLength={80}
                    value={attendanceNoteDraft}
                    onChange={(e) => setAttendanceNoteDraft(e.target.value)}
                    placeholder="예: 창밖 바람을 들으며 하루를 시작합니다."
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleCheckInToday}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Stamp className="w-3.5 h-3.5" />
                    {attendanceStats.checkedToday
                      ? attendanceNoteDraft.trim()
                        ? '오늘의 한마디 고치기'
                        : '오늘 출석 확인하기'
                      : '오늘의 서재에 도장 찍기'}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetAttendanceSim}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs border border-[#D6CEBE] text-[#44403C] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    초기화
                  </button>
                </div>

                <p className="text-[11px] text-[#6B655E] leading-relaxed pt-2 border-t border-[#E5DFD5]">
                  한국 시간({todayKey}) 기준으로 하루 한 번 도장이 찍히며, 실제 봇에서는 SQLite
                  출석부에 안전하게 누적됩니다.
                </p>
              </div>
            </div>

            <div className="lg:col-span-8">
              {embedPreview ? (
                <div className="bg-[#313338] text-[#DBDEE1] rounded-md p-6">
                  <div className="flex items-center gap-2 text-xs text-[#949BA4] mb-3">
                    <span className="font-semibold text-[#F2F3F5]">여백</span>
                    <span>·</span>
                    <span>APP</span>
                    <span>·</span>
                    <span>Components V2</span>
                  </div>
                  <div className="bg-[#2B2D31] rounded p-5 border border-[#3F4147] space-y-4">
                    <div className="space-y-1">
                      <p className="text-base font-semibold text-[#F2F3F5]">
                        {attendanceStats.checkedToday && !attendanceJustStamped
                          ? '오늘은 이미 서재에 다녀가셨습니다'
                          : attendanceStats.checkedToday
                            ? '오늘의 서재에 도장을 찍었습니다'
                            : '아직 오늘의 도장을 찍지 않았습니다'}
                      </p>
                      <p className="text-xs text-[#949BA4]">
                        여백 서재 출석부 · {todayKey} · {attendanceStats.solarTerm.name}({attendanceStats.solarTerm.hanja}){' '}
                        {attendanceStats.solarTerm.motifName} · {attendanceStats.chapterTitle}
                      </p>
                    </div>

                    <p className="text-xs text-[#DBDEE1] leading-relaxed bg-[#1E1F22]/70 rounded p-3">
                      {attendanceStats.quote}
                    </p>

                    <p className="text-xs text-[#DBDEE1]">
                      누적 <strong className="text-[#F2F3F5]">{attendanceStats.totalDays}일</strong> ·
                      연속 <strong className="text-[#F2F3F5]">{attendanceStats.currentStreak}일째</strong> ·
                      이번 달 <strong className="text-[#F2F3F5]">{attendanceStats.monthDays}일</strong>
                    </p>

                    {attendanceStats.todayRecord?.note && (
                      <div className="text-xs space-y-1">
                        <p className="font-semibold text-[#F2F3F5]">오늘 남긴 한마디</p>
                        <p className="text-[#DBDEE1] bg-[#1E1F22]/70 rounded p-2.5">
                          {attendanceStats.todayRecord.note}
                        </p>
                      </div>
                    )}

                    {/* Components V2 Collapsible (type: 24) */}
                    <div className="pt-3 border-t border-[#4E5058]">
                      <div className="rounded border border-[#3F4147] bg-[#1E1F22]/75 divide-y divide-[#3F4147] overflow-hidden">
                        <div>
                          <button
                            type="button"
                            onClick={() => setAttendanceBoardOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                최근 7일 계절 도장판 펼쳐 보기 ({attendanceStats.solarTerm.name} ·{' '}
                                {attendanceStats.solarTerm.motifName})
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                지난 일주일의 24절기 계절 인장과 최장 연속 출석 기록을 확인합니다.
                              </p>
                            </div>
                            {attendanceBoardOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {attendanceBoardOpen && (
                            <div className="px-4 pb-4 pt-3 space-y-3 bg-[#2B2D31]/40">
                              <p className="font-mono-code text-[11px] text-[#DBDEE1] bg-[#1E1F22] rounded px-2.5 py-1.5">
                                {attendanceStats.recent7
                                  .map((d) => `${d.weekday} ${d.checked ? '●' : '○'}`)
                                  .join(' · ')}
                              </p>
                              {/* Vintage Seasonal Stamp Card Preview */}
                              <div
                                className={`rounded border-2 ${attendanceStats.solarTerm.borderClass} bg-[#FBF7EE] text-[#1C1917] p-4 space-y-3`}
                              >
                                <div className="text-center border-b border-[#D6CEBE] pb-2.5">
                                  <p className="font-serif-latin text-[10px] tracking-[0.2em] text-[#A68A64]">
                                    YEOBAEK READING ROOM · {attendanceStats.solarTerm.eng}
                                  </p>
                                  <p className="font-serif-kr text-sm text-[#1C1917] mt-0.5">
                                    여백 서재 출석부
                                  </p>
                                  <p className={`text-[11px] ${attendanceStats.solarTerm.textClass}`}>
                                    {attendanceStats.solarTerm.name}({attendanceStats.solarTerm.hanja}) ·{' '}
                                    {attendanceStats.solarTerm.motifName} · {todayKey}
                                  </p>
                                </div>
                                <div className="grid grid-cols-7 gap-1.5 text-center">
                                  {attendanceStats.recent7.map((day) => (
                                    <div key={day.dateKey} className="flex flex-col items-center gap-1">
                                      <div
                                        className={`w-9 h-9 rounded-full flex items-center justify-center text-[10px] font-serif-kr ${
                                          day.checked
                                            ? attendanceStats.solarTerm.stampClass
                                            : 'border border-[#D6CEBE] text-[#A8A29E]'
                                        }`}
                                      >
                                        {day.checked ? '여백' : '·'}
                                      </div>
                                      <span className="text-[10px] text-[#44403C]">{day.weekday}</span>
                                      <span className="text-[9px] text-[#6B655E] font-mono-code">
                                        {day.shortDate}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                                <div className="text-center border-t border-[#D6CEBE] pt-2 space-y-1">
                                  <p className="text-[11px] text-[#44403C]">
                                    {attendanceStats.chapterTitle} · 누적 {attendanceStats.totalDays}일 · 연속{' '}
                                    {attendanceStats.currentStreak}일째 · 이번 달 {attendanceStats.monthDays}일
                                  </p>
                                  <p className="text-[10px] text-[#6B655E] font-serif-kr">
                                    “{attendanceStats.solarTerm.whisper}”
                                  </p>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setAttendanceHistoryOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                최근 출석 기록 · 한마디 펼쳐 보기
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                최근에 서재를 찾은 날짜와 남겨 둔 짧은 문장을 돌아봅니다.
                              </p>
                            </div>
                            {attendanceHistoryOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {attendanceHistoryOpen && (
                            <div className="px-4 pb-4 pt-2 space-y-1.5 bg-[#2B2D31]/40 text-xs text-[#DBDEE1]">
                              {attendanceStats.recentEntries.length === 0 ? (
                                <p className="text-[#949BA4]">아직 기록된 출석 이력이 없습니다.</p>
                              ) : (
                                attendanceStats.recentEntries.map((item) => (
                                  <p key={item.dateKey} className="leading-relaxed">
                                    · <code className="bg-[#1E1F22] px-1 rounded">{item.dateKey}</code>{' '}
                                    {item.note ? `— “${item.note}”` : '— 남긴 한마디 없음'}
                                  </p>
                                ))
                              )}
                            </div>
                          )}
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setAttendanceVisitorsOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                오늘 이 서재에 다녀간 분들 ({attendanceStats.checkedToday ? 1 : 0}명)
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                같은 서버에서 오늘 서재 출석 도장을 찍은 분들의 발자국입니다.
                              </p>
                            </div>
                            {attendanceVisitorsOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {attendanceVisitorsOpen && (
                            <div className="px-4 pb-4 pt-2 bg-[#2B2D31]/40 text-xs text-[#DBDEE1]">
                              {attendanceStats.todayRecord ? (
                                <p>
                                  1. @나 · {attendanceStats.todayRecord.checkedAt.split(' ')[1] ?? ''}
                                  {attendanceStats.todayRecord.note
                                    ? ` · “${attendanceStats.todayRecord.note}”`
                                    : ''}
                                </p>
                              ) : (
                                <p className="text-[#949BA4]">오늘 이 서재의 첫 번째 방문객이 되어 보세요.</p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] text-[#949BA4]">
                      여백 · 하루의 틈에 조용히 찍어 두는 서재 도장
                    </p>
                  </div>
                </div>
              ) : (
                <article className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-7 sm:p-9 space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B655E]">
                    <span>여백 서재 출석부 · {attendanceStats.chapterTitle}</span>
                    <span className="font-mono-code">{todayKey} KST</span>
                  </div>

                  <div>
                    <h3 className="font-serif-kr text-2xl sm:text-3xl text-[#1C1917] font-normal">
                      {attendanceStats.checkedToday
                        ? '오늘의 서재에 도장을 찍었습니다'
                        : '오늘의 출석 도장이 기다리고 있습니다'}
                    </h3>
                    <p className="text-xs text-[#6B655E] mt-2">
                      누적 {attendanceStats.totalDays}일 · 연속 {attendanceStats.currentStreak}일째 ·
                      최장 {attendanceStats.longestStreak}일 · 이번 달 {attendanceStats.monthDays}일
                    </p>
                  </div>

                  <blockquote className="font-serif-kr text-base sm:text-lg leading-[1.8] text-[#1C1917] py-5 border-y border-[#E5DFD5]">
                    “{attendanceStats.quote}”
                  </blockquote>

                  {/* 7-Day Vintage Stamp Board */}
                  <div className="rounded-md border border-[#D6CEBE] bg-[#FBF7EE] p-5 space-y-4">
                    <div className="flex items-center justify-between text-xs text-[#6B655E]">
                      <span>최근 7일 출석 도장판</span>
                      <span className="font-serif-latin tracking-widest text-[11px] text-[#A68A64]">
                        YEOBAEK STAMP CARD
                      </span>
                    </div>
                    <div className="grid grid-cols-7 gap-2 text-center">
                      {attendanceStats.recent7.map((day) => (
                        <div key={day.dateKey} className="flex flex-col items-center gap-1.5">
                          <div
                            className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center font-serif-kr text-xs transition-colors ${
                              day.checked
                                ? 'border-2 border-[#14532D] bg-[#EBF3ED] text-[#14532D]'
                                : 'border border-dashed border-[#D6CEBE] bg-[#FBF9F5] text-[#A8A29E]'
                            }`}
                          >
                            {day.checked ? '여백' : '·'}
                          </div>
                          <span className="text-xs text-[#1C1917]">{day.weekday}</span>
                          <span className="text-[11px] text-[#6B655E] font-mono-code">
                            {day.shortDate}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {attendanceStats.todayRecord?.note && (
                    <div className="space-y-1 text-sm">
                      <p className="text-xs text-[#6B655E]">오늘 남긴 한마디</p>
                      <p className="text-[#1C1917]">“{attendanceStats.todayRecord.note}”</p>
                    </div>
                  )}

                  {attendanceStats.recentEntries.length > 0 && (
                    <div className="pt-4 border-t border-[#E5DFD5] space-y-2">
                      <p className="text-xs text-[#6B655E]">최근 서재 발자국</p>
                      <ul className="space-y-1.5 text-xs text-[#44403C]">
                        {attendanceStats.recentEntries.map((item) => (
                          <li key={item.dateKey} className="flex flex-wrap gap-2">
                            <span className="font-mono-code text-[#6B655E]">{item.dateKey}</span>
                            <span>{item.note ? `“${item.note}”` : '조용히 도장만 남김'}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </article>
              )}
            </div>
          </div>
        )}

        {/* Mode 4: /랭크 · /순위 (서재 랭크 카드) */}
        {commandMode === 'rank' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4 space-y-5">
              <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-4">
                <div>
                  <p className="text-xs text-[#6B655E]">/랭크 · /순위 · 24절기 고서 장서표 랭크 카드</p>
                  <h3 className="font-serif-kr text-xl text-[#1C1917] mt-1">
                    조용히 쌓이는 서재의 쪽수
                  </h3>
                  <p className="text-xs text-[#44403C] leading-[1.75] mt-2">
                    서버 대화, 출석, 타로, 책갈피 활동이 쪽수로 쌓입니다. 실제 봇에서는 현재 24절기
                    잉크 색과 다음 칭호 이정표가 담긴 900×360 고서 장서표 PNG 랭크 카드를 생성하고,
                    새 권에 오르면 조용한 축하 안내를 건넵니다.
                  </p>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="yeobaek-rank-name"
                    className="block text-xs font-medium text-[#44403C]"
                  >
                    랭크 카드에 표시할 독자 이름
                  </label>
                  <input
                    id="yeobaek-rank-name"
                    type="text"
                    maxLength={18}
                    value={rankState.readerName}
                    onChange={(e) =>
                      setRankState((prev) => ({ ...prev, readerName: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => addSimPages(12, 'message')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    대화 +12쪽
                  </button>
                  <button
                    type="button"
                    onClick={() => addSimPages(30, 'attendance')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Award className="w-3.5 h-3.5" />
                    출석 +30쪽
                  </button>
                  <button
                    type="button"
                    onClick={() => addSimPages(90, 'tarot')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    승급 체험 +90쪽
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRankState({
                        readerName: '여백의 독자',
                        totalPages: 0,
                        messageCount: 0,
                        attendanceCount: 0,
                        tarotCount: 0,
                        bookmarkCount: 0,
                      });
                      setLevelUpNotice(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs border border-[#D6CEBE] text-[#44403C] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    초기화
                  </button>
                </div>

                <div className="pt-3 border-t border-[#E5DFD5] space-y-1 text-[11px] text-[#6B655E]">
                  <p>· 서버 대화: 1분마다 8~14쪽 (조용히 자동 적립 · 승급 시 25초 뒤 자동 소멸 안내)</p>
                  <p>· /출석: +30쪽 (연속 3일 이상 최대 +30쪽 보너스)</p>
                  <p>· /오늘의카드 · /세장뽑기: +10~12쪽 / 책갈피: +15쪽</p>
                  <p>· /랭크 · /순위 모두 비공개 옵션과 실시간 새로고침 지원</p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-8 space-y-6">
              {levelUpNotice && (
                <div className="border border-[#14532D]/35 bg-[#F4F8F5] rounded-md px-5 py-3.5 flex items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-[#14532D]">
                      새 권이 조용히 열렸습니다 · 제{levelUpNotice.oldLevel}권 → 제{levelUpNotice.newLevel}권
                    </p>
                    <p className="font-serif-kr text-sm text-[#1C1917]">
                      {rankState.readerName || '여백의 독자'}님의 서재가 이제 제{levelUpNotice.newLevel}권 「
                      {levelUpNotice.tierTitle}」에 닿았습니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLevelUpNotice(null)}
                    aria-label="승급 안내 닫기"
                    className="p-1 text-[#6B655E] hover:text-[#1C1917] cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {embedPreview ? (
                <div className="bg-[#313338] text-[#DBDEE1] rounded-md p-6">
                  <div className="flex items-center gap-2 text-xs text-[#949BA4] mb-3">
                    <span className="font-semibold text-[#F2F3F5]">여백</span>
                    <span>·</span>
                    <span>APP</span>
                    <span>·</span>
                    <span>Components V2</span>
                  </div>
                  <div className="bg-[#2B2D31] rounded p-5 border border-[#3F4147] space-y-4">
                    <div className="space-y-1">
                      <p className="text-base font-semibold text-[#F2F3F5]">
                        {rankState.readerName || '여백의 독자'}님의 서재 랭크 카드
                      </p>
                      <p className="text-xs text-[#949BA4] tabular-nums">
                        서버 #{selfRankPosition}위 / {rawLeaderboard.length}명
                        {selfRankPosition === 1
                          ? ' (서재 1위)'
                          : ` (#${selfRankPosition - 1}위까지 ${pagesToNextRank.toLocaleString()}쪽)`}{' '}
                        · 제{rankProgress.level}권 ({rankProgress.tierTitle}) ·{' '}
                        {rankProgress.currentPages.toLocaleString()} /{' '}
                        {rankProgress.neededPages.toLocaleString()}쪽 ({rankProgress.progressPct}%)
                      </p>
                    </div>

                    {/* Rendered Ex-Libris Rank Card Image Preview */}
                    <ExLibrisRankCard
                      readerName={rankState.readerName || '여백의 독자'}
                      rankPosition={selfRankPosition}
                      totalMembers={rawLeaderboard.length}
                      pagesToNextRank={pagesToNextRank}
                      level={rankProgress.level}
                      tierTitle={rankProgress.tierTitle}
                      nextTier={nextTierInfo}
                      solarTerm={attendanceStats.solarTerm}
                      totalPages={rankState.totalPages}
                      currentPages={rankProgress.currentPages}
                      neededPages={rankProgress.neededPages}
                      progressPct={rankProgress.progressPct}
                      attendanceCount={rankState.attendanceCount}
                      tarotCount={rankState.tarotCount}
                      messageCount={rankState.messageCount}
                      bookmarkCount={rankState.bookmarkCount}
                    />

                    {/* Components V2 Collapsible (type: 24) */}
                    <div className="pt-3 border-t border-[#4E5058]">
                      <div className="rounded border border-[#3F4147] bg-[#1E1F22]/75 divide-y divide-[#3F4147] overflow-hidden">
                        <div>
                          <button
                            type="button"
                            onClick={() => setRankDetailOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                상세 독서 기록 · 쪽수 적립 기준 펼쳐 보기
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                앞 순위까지 남은 쪽수, 다음 칭호 이정표, 활동별 기록을 확인합니다.
                              </p>
                            </div>
                            {rankDetailOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {rankDetailOpen && (
                            <div className="px-4 pb-4 pt-2.5 space-y-1.5 bg-[#2B2D31]/40 text-xs text-[#DBDEE1] tabular-nums">
                              <p>
                                · 현재 권수:{' '}
                                <strong className="text-[#F2F3F5]">
                                  제{rankProgress.level}권 ({rankProgress.tierTitle})
                                </strong>
                              </p>
                              <p>
                                · 누적 쪽수:{' '}
                                <strong className="text-[#F2F3F5]">
                                  {rankState.totalPages.toLocaleString()}쪽
                                </strong>{' '}
                                (다음 권까지{' '}
                                {(rankProgress.neededPages - rankProgress.currentPages).toLocaleString()}쪽 남음)
                              </p>
                              <p>
                                · 다음 칭호:{' '}
                                {nextTierInfo ? (
                                  <strong className="text-[#F2F3F5]">
                                    제{nextTierInfo.targetLevel}권 「{nextTierInfo.title}」까지{' '}
                                    {nextTierInfo.levelsLeft}권 · {nextTierInfo.pagesLeft.toLocaleString()}쪽 남음
                                  </strong>
                                ) : (
                                  <strong className="text-[#F2F3F5]">최고 칭호 「여백의 고전」 도달</strong>
                                )}
                              </p>
                              <p>
                                · 활동 내역: 대화 {rankState.messageCount}회 · 출석{' '}
                                {rankState.attendanceCount}일 · 타로 {rankState.tarotCount}회 · 책갈피{' '}
                                {rankState.bookmarkCount}건
                              </p>
                            </div>
                          )}
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setRankRoadmapOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                여백 서재 칭호 단계표 (7단계) 펼쳐 보기
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                제1권부터 제40권 「여백의 고전」까지의 여정을 확인합니다.
                              </p>
                            </div>
                            {rankRoadmapOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {rankRoadmapOpen && (
                            <div className="px-4 pb-4 pt-2.5 space-y-1.5 bg-[#2B2D31]/40 text-xs text-[#DBDEE1] tabular-nums">
                              {RANK_TIERS.map((tier, idx) => {
                                const nextMin = RANK_TIERS[idx + 1]?.minLevel ?? Infinity;
                                const isCurrent =
                                  rankProgress.level >= tier.minLevel && rankProgress.level < nextMin;
                                const isReached = rankProgress.level >= tier.minLevel;
                                return (
                                  <p
                                    key={tier.minLevel}
                                    className={
                                      isCurrent
                                        ? 'text-[#86EFAC] font-semibold'
                                        : isReached
                                          ? 'text-[#DBDEE1]'
                                          : 'text-[#949BA4]'
                                    }
                                  >
                                    {isCurrent ? '▸' : isReached ? '✓' : '·'} 제{tier.minLevel}권 ·{' '}
                                    {tier.title}
                                    {isCurrent ? ' (현재 자리)' : ''}
                                  </p>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setRankBoardOpen((prev) => !prev)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                                이 서재 순위표 ({RANK_SORT_OPTIONS.find((o) => o.id === rankSortBy)?.label}) 펼쳐 보기
                              </p>
                              <p className="text-[11px] text-[#949BA4] truncate">
                                쪽수·출석·타로·대화 기준으로 독자 순위를 전환해 봅니다.
                              </p>
                            </div>
                            {rankBoardOpen ? (
                              <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                            )}
                          </button>
                          {rankBoardOpen && (
                            <div className="px-4 pb-4 pt-2.5 space-y-2.5 bg-[#2B2D31]/40 text-xs text-[#DBDEE1]">
                              <div className="flex flex-wrap gap-1.5">
                                {RANK_SORT_OPTIONS.map((opt) => (
                                  <button
                                    key={`v2-sort-${opt.id}`}
                                    type="button"
                                    onClick={() => setRankSortBy(opt.id)}
                                    className={`px-2.5 py-1 text-[11px] rounded transition-colors cursor-pointer ${
                                      rankSortBy === opt.id
                                        ? 'bg-[#3B4A41] text-[#F2F3F5] font-medium'
                                        : 'bg-[#1E1F22] text-[#949BA4] hover:text-[#F2F3F5]'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                              <div className="space-y-1.5 tabular-nums">
                                {sampleLeaderboard.map((entry, idx) => {
                                  const info = computeRankProgress(entry.pages);
                                  const metricLabel =
                                    rankSortBy === 'attendance'
                                      ? `출석 ${entry.attendance}일`
                                      : rankSortBy === 'tarot'
                                        ? `타로 ${entry.tarot}회`
                                        : rankSortBy === 'message'
                                          ? `대화 ${entry.message}회`
                                          : `${entry.pages.toLocaleString()}쪽`;
                                  return (
                                    <p key={`${entry.name}-${idx}`}>
                                      <strong className="text-[#F2F3F5]">{idx + 1}위.</strong>{' '}
                                      {entry.name}
                                      {entry.isSelf ? ' (나)' : ''} — 제{info.level}권 · {info.tierTitle}{' '}
                                      · <code className="bg-[#1E1F22] px-1 rounded">{metricLabel}</code>
                                    </p>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] text-[#949BA4] tabular-nums">
                      여백 서재 랭크 · {attendanceStats.solarTerm.name}({attendanceStats.solarTerm.hanja}) · 누적{' '}
                      {rankState.totalPages.toLocaleString()}쪽 · {todayKey}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  <ExLibrisRankCard
                    readerName={rankState.readerName || '여백의 독자'}
                    rankPosition={selfRankPosition}
                    totalMembers={rawLeaderboard.length}
                    pagesToNextRank={pagesToNextRank}
                    level={rankProgress.level}
                    tierTitle={rankProgress.tierTitle}
                    nextTier={nextTierInfo}
                    solarTerm={attendanceStats.solarTerm}
                    totalPages={rankState.totalPages}
                    currentPages={rankProgress.currentPages}
                    neededPages={rankProgress.neededPages}
                    progressPct={rankProgress.progressPct}
                    attendanceCount={rankState.attendanceCount}
                    tarotCount={rankState.tarotCount}
                    messageCount={rankState.messageCount}
                    bookmarkCount={rankState.bookmarkCount}
                  />

                  {/* Sortable Leaderboard */}
                  <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DFD5] pb-3">
                      <div>
                        <p className="font-serif-kr text-lg text-[#1C1917]">이 서재의 독자 순위표 (/순위)</p>
                        <p className="text-xs text-[#6B655E] tabular-nums mt-0.5">
                          나의 쪽수 자리 #{selfRankPosition}위 / {rawLeaderboard.length}명
                          {selfRankPosition === 1
                            ? ' · 현재 서재 1위'
                            : ` · #${selfRankPosition - 1}위까지 ${pagesToNextRank.toLocaleString()}쪽 남음`}
                        </p>
                      </div>
                      <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
                        {RANK_SORT_OPTIONS.map((opt) => (
                          <button
                            key={`ed-sort-${opt.id}`}
                            type="button"
                            onClick={() => setRankSortBy(opt.id)}
                            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              rankSortBy === opt.id
                                ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs'
                                : 'text-[#6B655E] hover:text-[#1C1917]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <ul className="divide-y divide-[#F3EFE8] text-sm tabular-nums">
                      {sampleLeaderboard.map((entry, idx) => {
                        const info = computeRankProgress(entry.pages);
                        const metricText =
                          rankSortBy === 'attendance'
                            ? `출석 ${entry.attendance}일`
                            : rankSortBy === 'tarot'
                              ? `타로 ${entry.tarot}회`
                              : rankSortBy === 'message'
                                ? `대화 ${entry.message}회`
                                : `${entry.pages.toLocaleString()}쪽`;
                        return (
                          <li
                            key={`ed-lb-${entry.name}-${idx}`}
                            className={`py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                              entry.isSelf ? 'text-[#14532D] font-medium' : 'text-[#1C1917]'
                            }`}
                          >
                            <div className="flex items-center gap-3">
                              <span className="font-mono-code text-xs text-[#6B655E] w-6">
                                #{idx + 1}
                              </span>
                              <span>
                                {entry.name}
                                {entry.isSelf && (
                                  <span className="ml-1.5 text-xs text-[#14532D]">(나)</span>
                                )}
                              </span>
                              <span className="text-xs text-[#6B655E]">
                                제{info.level}권 · {info.tierTitle}
                              </span>
                            </div>
                            <span className="font-mono-code text-xs text-[#44403C]">
                              {metricText}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* 7-Tier Reading Room Roadmap */}
                  <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5DFD5] pb-3">
                      <p className="font-serif-kr text-lg text-[#1C1917]">여백 서재 칭호 단계표</p>
                      <span className="text-xs text-[#6B655E] tabular-nums">
                        {nextTierInfo
                          ? `다음 칭호 「${nextTierInfo.title}」까지 ${nextTierInfo.pagesLeft.toLocaleString()}쪽`
                          : '최고 칭호 도달'}
                      </span>
                    </div>
                    <ol className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-xs tabular-nums">
                      {RANK_TIERS.map((tier, idx) => {
                        const nextMin = RANK_TIERS[idx + 1]?.minLevel ?? Infinity;
                        const isCurrent =
                          rankProgress.level >= tier.minLevel && rankProgress.level < nextMin;
                        const isReached = rankProgress.level >= tier.minLevel;
                        return (
                          <li
                            key={`road-${tier.minLevel}`}
                            className={`flex items-center justify-between py-1.5 border-b border-[#F3EFE8] ${
                              isCurrent
                                ? 'text-[#14532D] font-semibold'
                                : isReached
                                  ? 'text-[#1C1917]'
                                  : 'text-[#6B655E]'
                            }`}
                          >
                            <span>
                              {isCurrent ? '▸ ' : isReached ? '✓ ' : ''}제{tier.minLevel}권 · {tier.title}
                            </span>
                            <span className="font-mono-code text-[11px] text-[#6B655E]">
                              {isCurrent ? '현재' : `${totalPagesToReachLevel(tier.minLevel).toLocaleString()}쪽~`}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Mode 5: /책갈피 */}
        {commandMode === 'bookmarks' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD5] pb-4">
              <div className="inline-flex items-center gap-1 p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
                {(
                  [
                    { id: 'all', label: '전체' },
                    { id: 'daily', label: '오늘의 카드' },
                    { id: 'three', label: '세 장 뽑기' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setBookmarkFilter(f.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      bookmarkFilter === f.id
                        ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs'
                        : 'text-[#6B655E] hover:text-[#1C1917]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-[#6B655E]">
                실제 봇에서는 본인에게만 보이는 비공개 응답(Ephemeral)으로 SQLite에서 불러옵니다.
              </p>
            </div>

            {filteredBookmarks.length === 0 ? (
              <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-10 text-center space-y-4">
                <p className="font-serif-kr text-lg text-[#1C1917]">
                  아직 끼워 둔 책갈피가 없습니다.
                </p>
                <p className="text-sm text-[#6B655E]">
                  /오늘의카드 또는 /세장뽑기에서 마음에 남는 문장을 저장해 보세요.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setCommandMode('daily');
                    if (!dailyDrawn) handleDrawDaily('fixed');
                  }}
                  className="px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  오늘의 카드 뽑으러 가기
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredBookmarks.map((entry) => (
                  <article
                    key={entry.id}
                    className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B655E]">
                      <div>
                        <span className="font-medium text-[#1C1917]">
                          {entry.spreadType === 'daily' ? '오늘의 카드' : '세 장 뽑기'}
                        </span>
                        <span className="mx-2">·</span>
                        <span className="font-mono-code">{entry.createdAt}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(entry.id);
                            setEditingMemo(entry.memo);
                          }}
                          className="inline-flex items-center gap-1 text-[#44403C] hover:text-[#1C1917] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          한 줄 수정
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteBookmark(entry.id)}
                          className="inline-flex items-center gap-1 text-[#78350F] hover:text-[#1C1917] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          삭제
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {entry.cards.map((c, i) => (
                        <div
                          key={`${entry.id}-${c.cardId}-${i}`}
                          className={entry.cards.length === 1 ? 'md:col-span-3 space-y-1.5' : 'space-y-1.5'}
                        >
                          <p className="text-sm font-medium text-[#1C1917]">
                            {c.positionLabel ? `[${c.positionLabel}] ` : ''}
                            {c.nameKr}{' '}
                            <span className="text-xs font-normal text-[#6B655E]">
                              · {c.isReversed ? '역방향' : '정방향'}
                            </span>
                          </p>
                          <p className="font-serif-kr text-sm text-[#44403C] leading-relaxed">
                            “{c.quote}”
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="pt-4 border-t border-[#E5DFD5]">
                      {editingId === entry.id ? (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={editingMemo}
                            onChange={(e) => setEditingMemo(e.target.value)}
                            maxLength={200}
                            placeholder="한 줄 기록을 입력해 주세요"
                            className="flex-1 px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateBookmarkMemo(entry.id, editingMemo.trim());
                              setEditingId(null);
                            }}
                            className="px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            저장
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-3 py-2 text-xs border border-[#D6CEBE] rounded-md text-[#44403C] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            취소
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm text-[#44403C]">
                          <span className="text-xs text-[#6B655E] mr-2">나의 한 줄 기록</span>
                          {entry.memo ? entry.memo : '남겨 둔 한 줄 기록이 없습니다.'}
                        </p>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mode 4: !버전 & !여백 (Bot Owner GitHub Sync Preview) */}
        {commandMode === 'owner' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5 space-y-5">
              <div className="space-y-2">
                <p className="text-xs text-[#6B655E]">봇주 전용 관리 명령어 (GitHub 수동 동기화)</p>
                <h3 className="font-serif-kr text-2xl text-[#1C1917]">
                  원할 때만 !버전 확인 후 !여백
                </h3>
                <p className="text-sm text-[#44403C] leading-[1.8]">
                  봇은 우분투 <span className="font-mono-code text-xs">systemd</span> 서비스로 24시간
                  상시 구동됩니다. 자동 업데이트로 예기치 않게 중단되는 대신, 봇주가 직접{' '}
                  <span className="font-mono-code text-xs">!버전</span>으로 GitHub 반영 이력과 동기화
                  여부를 확인한 뒤 <span className="font-mono-code text-xs">!여백</span>을 실행하면
                  새 커밋을 받고 5초 내 안전하게 재기동합니다.
                </p>
              </div>

              <div className="flex flex-wrap gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handleSimulateUpdate}
                  disabled={updatingSim || ownerSynced}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${updatingSim ? 'animate-spin' : ''}`} />
                  {updatingSim
                    ? 'GitHub 반영 및 재기동 중...'
                    : ownerSynced
                      ? '최신 버전 동기화 완료'
                      : '!여백 실행 시뮬레이션'}
                </button>
                {ownerSynced && (
                  <button
                    type="button"
                    onClick={() => setOwnerSynced(false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    미반영 상태로 되돌리기
                  </button>
                )}
              </div>

              <div className="pt-4 border-t border-[#E5DFD5] space-y-2 text-xs text-[#6B655E]">
                <p>· Discord 애플리케이션 소유자 자동 인식 (선택적으로 .env에 OWNER_ID 추가 가능)</p>
                <p>· .env와 data/yeobaek.db는 .gitignore로 격리되어 업데이트 시 절대 손실되지 않음</p>
                <p>· requirements.txt가 바뀌었을 때만 .venv 패키지 자동 동기화</p>
              </div>
            </div>

            {/* Realistic Discord Embed Preview of !버전 */}
            <div className="lg:col-span-7 bg-[#313338] text-[#DBDEE1] rounded-md p-6 space-y-4">
              <div className="flex items-center justify-between text-xs text-[#949BA4]">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-3.5 h-3.5" />
                  <span className="font-mono-code text-[#F2F3F5]">봇주: !버전</span>
                </div>
                <span>디스코드 응답 미리보기</span>
              </div>

              <div className="bg-[#2B2D31] rounded p-5 border border-[#3F4147] space-y-4">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[#F2F3F5]">
                    여백 GitHub 버전 목록 및 동기화 상태
                  </p>
                  <p className="text-xs">
                    <span className="text-[#B5BAC1]">동기화 여부: </span>
                    <span className={ownerSynced ? 'text-[#86EFAC] font-medium' : 'text-[#FDBA74] font-medium'}>
                      {ownerSynced
                        ? '동기화 완료 (GitHub 최신 버전 반영됨)'
                        : '업데이트 가능 (GitHub보다 2개 커밋 뒤처짐 · !여백 실행 가능)'}
                    </span>
                  </p>
                </div>

                <div className="pt-3 border-t border-[#3F4147] space-y-1 text-xs">
                  <p className="font-semibold text-[#F2F3F5]">현재 반영된 버전</p>
                  <p className="text-[#DBDEE1]">
                    브랜치: <code className="bg-[#1E1F22] px-1 py-0.5 rounded">main</code> · 커밋{' '}
                    <code className="bg-[#1E1F22] px-1 py-0.5 rounded">
                      {ownerSynced ? 'e9c41a2' : 'b41f08c'}
                    </code>{' '}
                    · 태그{' '}
                    <code className="bg-[#1E1F22] px-1 py-0.5 rounded">
                      {ownerSynced ? 'v1.2.0' : 'v1.1.0'}
                    </code>
                  </p>
                  <p className="text-[#B5BAC1]">
                    {ownerSynced
                      ? '78장 역방향 문장 다듬기 및 책갈피 필터 개선 (2026-12-31)'
                      : '세 장 뽑기 책갈피 묶음 저장 기능 추가 (2026-12-28)'}
                  </p>
                </div>

                <div className="pt-3 border-t border-[#3F4147] space-y-1.5 text-xs">
                  <p className="font-semibold text-[#F2F3F5]">반영된 GitHub 버전 목록 (태그 기준)</p>
                  <ul className="space-y-1 text-[#DBDEE1] font-mono-code text-[11px]">
                    {ownerSynced && (
                      <li>· v1.2.0 · 2026-12-31 · 78장 역방향 문장 다듬기 및 책갈피 필터 개선</li>
                    )}
                    <li>· v1.1.0 · 2026-12-28 · 세 장 뽑기 책갈피 묶음 저장 기능 추가</li>
                    <li>· v1.0.1 · 2026-12-24 · 상태 메시지 10분 순환 및 KST 날짜 고정</li>
                    <li>· v1.0.0 · 2026-12-20 · 여백 문학 타로 78장 첫 배포</li>
                  </ul>
                </div>

                {!ownerSynced && (
                  <div className="pt-3 border-t border-[#3F4147] space-y-1.5 text-xs">
                    <p className="font-semibold text-[#FDBA74]">
                      미반영 원격 커밋 (2건) — !여백 으로 반영
                    </p>
                    <ul className="space-y-1 text-[#DBDEE1] font-mono-code text-[11px]">
                      <li>· e9c41a2 · 2026-12-31 · 78장 역방향 문장 다듬기 및 책갈피 필터 개선</li>
                      <li>· 7a3d91f · 2026-12-30 · 책갈피 한 줄 수정 모달 기본값 유지</li>
                    </ul>
                  </div>
                )}

                <p className="text-[11px] text-[#949BA4] pt-2 font-mono-code">
                  가동 시간: {ownerSynced ? '0일 0시간 0분 6초' : '4일 12시간 18분 42초'} · 실행 방식: systemd 24시간 서비스 · 덱 78장
                </p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Bookmark Memo Modal */}
      {pendingSave && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="책갈피에 한 줄 기록 남기기"
          className="fixed inset-0 z-50 bg-[#1C1917]/40 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-[#FBF9F5] border border-[#D6CEBE] rounded-md p-6 space-y-5 shadow-lg">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-kr text-xl text-[#1C1917]">책갈피에 끼워 두기</h3>
              <button
                type="button"
                onClick={() => setPendingSave(null)}
                aria-label="닫기"
                className="p-1 text-[#6B655E] hover:text-[#1C1917] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[#6B655E] space-y-1">
              {pendingSave.cards.map((item) => (
                <p key={`${item.card.id}-${item.positionLabel}`}>
                  {item.positionLabel ? `${item.positionLabel} · ` : ''}
                  {item.card.nameKr} ({item.isReversed ? '역방향' : '정방향'})
                </p>
              ))}
            </div>

            <div className="space-y-2">
              <label htmlFor="yeobaek-memo" className="block text-xs font-medium text-[#44403C]">
                지금 마음을 닮은 한 줄 기록 (선택)
              </label>
              <textarea
                id="yeobaek-memo"
                rows={3}
                maxLength={200}
                value={memoDraft}
                onChange={(e) => setMemoDraft(e.target.value)}
                placeholder="예: 서두르지 않고 오늘의 문장 하나만 천천히 읽어 보기로 했다."
                className="w-full px-3 py-2 text-sm bg-[#FFFFFF] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
              />
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPendingSave(null)}
                className="px-4 py-2 text-xs font-medium border border-[#D6CEBE] rounded-md text-[#44403C] hover:bg-[#F3EFE8] cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={submitSaveModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                책갈피 저장
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface SingleReadingCardProps {
  drawn: DrawnCard;
  modeLabel: string;
  theme: TarotTheme;
  dateKey: string;
  embedPreview: boolean;
  expanded: boolean;
  showImage: boolean;
  concern: string;
  aiReading: string | null;
  aiLoading: boolean;
  aiError: string | null;
  aiOpen: boolean;
  onToggleExpand: () => void;
  onToggleImage: () => void;
  onToggleAiOpen: () => void;
  onRequestAi: () => void;
  onSave: () => void;
}

function SingleReadingCard({
  drawn,
  modeLabel,
  theme,
  dateKey,
  embedPreview,
  expanded,
  showImage,
  concern,
  aiReading,
  aiLoading,
  aiError,
  aiOpen,
  onToggleExpand,
  onToggleImage,
  onToggleAiOpen,
  onRequestAi,
  onSave,
}: SingleReadingCardProps) {
  const { card, isReversed } = drawn;
  const copy = isReversed ? card.reversed : card.upright;
  const directionLabel = isReversed ? '역방향' : '정방향';
  const themeMeta = getTarotThemeMeta(theme);
  const commentary = buildCardCommentary(card, isReversed, theme);

  if (embedPreview) {
    return (
      <div className="bg-[#313338] text-[#DBDEE1] rounded-md p-6">
        <div className="flex items-center gap-2 text-xs text-[#949BA4] mb-3">
          <span className="font-semibold text-[#F2F3F5]">여백</span>
          <span>·</span>
          <span>APP</span>
          <span>·</span>
          <span>Components V2</span>
        </div>
        <div className="bg-[#2B2D31] rounded p-5 border border-[#3F4147] space-y-4">
          <div className="space-y-1">
            <p className="text-base font-semibold text-[#F2F3F5]">
              오늘의 카드 한 장을 책상 위에 내려두었습니다
            </p>
            <p className="text-xs text-[#949BA4]">
              여백 · {modeLabel} · {themeMeta.label} · {dateKey}
            </p>
          </div>
          <p className="text-xs text-[#DBDEE1] leading-relaxed bg-[#1E1F22]/70 rounded p-3">
            잠시 숨을 고른 뒤, 아래 접힌 카드를 눌러 조용히 뒤집어 보세요.
          </p>

          {/* Components V2 Collapsible (type: 24) — Spoiler-free face-down card */}
          <div className="pt-3 border-t border-[#4E5058]">
            <div className="rounded border border-[#3F4147] bg-[#1E1F22]/75 divide-y divide-[#3F4147] overflow-hidden">
              <div>
                <button
                  type="button"
                  onClick={onToggleImage}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                      오늘의 카드 뒤집어 펼치기
                    </p>
                    <p className="text-[11px] text-[#949BA4] truncate">
                      눌러서 뽑힌 카드의 이름, 문장, 질문과 이미지를 펼쳐 봅니다.
                    </p>
                  </div>
                  {showImage ? (
                    <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  )}
                </button>
                {showImage && (
                  <div className="px-4 pb-4 pt-3 space-y-3 bg-[#2B2D31]/40">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#F2F3F5]">
                        {card.numeral}. {card.nameKr} ({card.nameEn})
                      </p>
                      <p className="text-[11px] text-[#949BA4]">
                        {card.arcanaLabel} · {directionLabel} · {copy.keywords.join(' · ')}
                      </p>
                      <p className="text-xs text-[#F2F3F5] leading-relaxed bg-[#1E1F22]/70 rounded p-2.5 mt-2">
                        {copy.quote}
                      </p>
                      <p className="text-xs text-[#DBDEE1] pt-1">
                        <span className="font-semibold text-[#F2F3F5]">오늘의 질문 하나:</span> {copy.question}
                      </p>
                    </div>
                    <div className="flex justify-center pt-1">
                      <TarotCardArt card={card} isReversed={isReversed} positionLabel="오늘의 문장" compact />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  onClick={onToggleExpand}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                      카드 원소·수비학 해설 펼쳐 보기
                    </p>
                    <p className="text-[11px] text-[#949BA4] truncate">
                      {themeMeta.label} 초점과 전통 상징 구조를 함께 읽어 보세요.
                    </p>
                  </div>
                  {expanded ? (
                    <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  )}
                </button>
                {expanded && (
                  <div className="px-4 pb-4 pt-2.5 space-y-2 bg-[#2B2D31]/40">
                    <p className="text-xs font-semibold text-[#F2F3F5]">{commentary.headline}</p>
                    <p className="text-[11px] text-[#949BA4]">{commentary.symbolMeta}</p>
                    <p className="text-xs text-[#DBDEE1] leading-relaxed">{commentary.body}</p>
                    <p className="text-xs text-[#B5BAC1] leading-relaxed">{commentary.directionGuide}</p>
                    <p className="text-xs text-[#DBDEE1] leading-relaxed bg-[#1E1F22]/70 rounded p-2.5">
                      {commentary.themeLens}
                    </p>
                    <p className="text-[11px] text-[#949BA4]">{commentary.closingTip}</p>
                  </div>
                )}
              </div>

              {aiReading && (
                <div>
                  <button
                    type="button"
                    onClick={onToggleAiOpen}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#2B2D31]/70 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#F2F3F5] truncate">
                        여백의 깊은 문학 해설 (AI · {themeMeta.label})
                      </p>
                      <p className="text-[11px] text-[#949BA4] truncate">
                        {concern.trim()
                          ? '적어 두신 고민과 카드의 상징 구조를 엮어 적은 문장입니다.'
                          : '카드의 원소·수비학과 문장을 천천히 풀어 적은 해설입니다.'}
                      </p>
                    </div>
                    {aiOpen ? (
                      <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                    )}
                  </button>
                  {aiOpen && (
                    <div className="px-4 pb-4 pt-2.5 space-y-2 bg-[#2B2D31]/40">
                      {concern.trim() && (
                        <p className="text-[11px] text-[#949BA4]">적어 둔 고민: “{concern.trim()}”</p>
                      )}
                      <p className="text-xs text-[#F2F3F5] leading-[1.85] whitespace-pre-line">
                        {aiReading}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {aiError && (
            <p className="text-xs text-[#F87171] bg-[#1E1F22]/70 rounded px-3 py-2">{aiError}</p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onSave}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#4E5058] hover:bg-[#6D6F78] text-[#FFFFFF] rounded transition-colors cursor-pointer"
            >
              책갈피에 끼워 두기
            </button>
            <button
              type="button"
              disabled={aiLoading}
              onClick={onRequestAi}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#3B4A41] hover:bg-[#495C51] disabled:opacity-60 text-[#F2F3F5] rounded transition-colors cursor-pointer"
            >
              {aiLoading && <Loader2 className="w-3 h-3 animate-spin" />}
              {aiLoading ? '문장을 고르는 중...' : '깊은 문학 해설 읽기'}
            </button>
          </div>

          <p className="text-[11px] text-[#949BA4]">
            여백 · 오늘의 문장 사이에 조용히 끼워 두는 타로
          </p>
        </div>
      </div>
    );
  }

  return (
    <article className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-7 sm:p-9 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B655E]">
        <div>
          <span>{card.arcanaLabel}</span>
          <span className="mx-2">·</span>
          <span className={isReversed ? 'text-[#78350F] font-medium' : 'text-[#14532D] font-medium'}>
            {directionLabel}
          </span>
          <span className="mx-2">·</span>
          <span>{modeLabel}</span>
          <span className="mx-2">·</span>
          <span>{themeMeta.label}</span>
        </div>
        <span className="font-mono-code">{card.code}</span>
      </div>

      <div>
        <h3 className="font-serif-kr text-2xl sm:text-3xl text-[#1C1917] font-normal">
          {card.numeral}. {card.nameKr}
        </h3>
        <p className="font-serif-latin italic text-base text-[#6B655E] mt-1">{card.nameEn}</p>
        <p className="text-xs text-[#6B655E] mt-3">{copy.keywords.join(' · ')}</p>
      </div>

      <blockquote className="font-serif-kr text-lg sm:text-xl leading-[1.8] text-[#1C1917] py-6 border-y border-[#E5DFD5]">
        “{copy.quote}”
      </blockquote>

      <div className="space-y-1.5 text-sm">
        <p className="text-xs text-[#6B655E]">오늘의 질문 하나</p>
        <p className="text-[#1C1917] leading-relaxed">{copy.question}</p>
      </div>

      {showImage && (
        <div className="pt-5 border-t border-[#E5DFD5] flex justify-center bg-[#FBF9F5] rounded-md p-6">
          <TarotCardArt card={card} isReversed={isReversed} positionLabel="오늘의 문장" />
        </div>
      )}

      {expanded && (
        <div className="pt-5 border-t border-[#E5DFD5] space-y-3 text-sm bg-[#FBF9F5] rounded-md p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#14532D]">{commentary.headline}</p>
            <p className="text-[11px] text-[#6B655E]">{commentary.symbolMeta}</p>
          </div>
          <p className="text-[#1C1917] leading-[1.8]">{commentary.body}</p>
          <p className="text-[#44403C] leading-[1.8]">{commentary.directionGuide}</p>
          <p className="text-xs text-[#1C1917] leading-[1.8] bg-[#F3EFE8]/70 rounded px-3.5 py-2.5">
            {commentary.themeLens}
          </p>
          <p className="text-xs text-[#6B655E] pt-1">{commentary.closingTip}</p>
        </div>
      )}

      {(aiLoading || aiError || aiReading) && (
        <div className="border border-[#14532D]/30 rounded-md bg-[#FBF9F5] overflow-hidden">
          <button
            type="button"
            onClick={onToggleAiOpen}
            className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-[#F3EFE8]/70 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <Feather className="w-3.5 h-3.5 text-[#14532D] shrink-0" />
              <div>
                <p className="text-[11px] text-[#14532D]">
                  Gemini 문학 해설 · {themeMeta.label} 초점
                </p>
                <p className="font-serif-kr text-sm text-[#1C1917]">여백의 깊은 문학 해설</p>
              </div>
            </div>
            {aiOpen ? (
              <ChevronUp className="w-4 h-4 text-[#6B655E]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#6B655E]" />
            )}
          </button>

          {aiOpen && (
            <div className="px-5 pb-5 pt-3.5 border-t border-[#E5DFD5] space-y-2.5">
              {concern.trim() && (
                <p className="text-xs text-[#6B655E]">적어 둔 고민 · “{concern.trim()}”</p>
              )}
              {aiLoading ? (
                <div className="flex items-center gap-2 text-sm text-[#44403C] py-1">
                  <Loader2 className="w-4 h-4 animate-spin text-[#14532D]" />
                  <span className="font-serif-kr">
                    여백의 사서가 원소와 상징의 결을 천천히 고르고 있습니다...
                  </span>
                </div>
              ) : aiError ? (
                <p className="text-xs text-[#991B1B] leading-relaxed">{aiError}</p>
              ) : (
                <p className="font-serif-kr text-[15px] leading-[1.95] text-[#1C1917] whitespace-pre-line">
                  {aiReading}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="pt-4 border-t border-[#E5DFD5] flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-[#6B655E] font-mono-code">{dateKey} KST</span>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleExpand}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {expanded ? '해설 접기' : '해설 펼치기'}
          </button>
          <button
            type="button"
            disabled={aiLoading}
            onClick={onRequestAi}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#14532D]/40 bg-[#FBF9F5] text-[#14532D] rounded-md hover:bg-[#EBF3ED] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {aiLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Feather className="w-3.5 h-3.5" />
            )}
            {aiLoading
              ? '문장을 고르는 중...'
              : aiReading
                ? '깊은 해설 다시 읽기'
                : '깊은 문학 해설 읽기'}
          </button>
          <button
            type="button"
            onClick={onToggleImage}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            {showImage ? '카드 이미지 접기' : '카드 이미지 펼치기'}
          </button>
          <button
            type="button"
            onClick={onSave}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Bookmark className="w-3.5 h-3.5" />
            책갈피에 끼워 두기
          </button>
        </div>
      </div>
    </article>
  );
}

interface ExLibrisRankCardProps {
  readerName: string;
  rankPosition: number;
  totalMembers: number;
  pagesToNextRank: number;
  level: number;
  tierTitle: string;
  nextTier: {
    targetLevel: number;
    title: string;
    levelsLeft: number;
    pagesLeft: number;
  } | null;
  solarTerm: ReturnType<typeof getSolarTermInfo>;
  totalPages: number;
  currentPages: number;
  neededPages: number;
  progressPct: number;
  attendanceCount: number;
  tarotCount: number;
  messageCount: number;
  bookmarkCount: number;
}

function ExLibrisRankCard({
  readerName,
  rankPosition,
  totalMembers,
  pagesToNextRank,
  level,
  tierTitle,
  nextTier,
  solarTerm,
  totalPages,
  currentPages,
  neededPages,
  progressPct,
  attendanceCount,
  tarotCount,
  messageCount,
  bookmarkCount,
}: ExLibrisRankCardProps) {
  const initial = readerName.trim().slice(0, 1) || '여';
  const remaining = Math.max(0, neededPages - currentPages);
  const seasonBarBg = {
    spring: 'bg-[#943E4A]',
    summer: 'bg-[#14533E]',
    autumn: 'bg-[#8E4424]',
    winter: 'bg-[#263E5C]',
  }[solarTerm.season];

  return (
    <div className={`rounded-md border-2 ${solarTerm.borderClass} bg-[#FBF7EE] p-2 text-[#1C1917] shadow-xs`}>
      <div className="border border-[#A68A64]/70 rounded-xs grid grid-cols-1 sm:grid-cols-12 overflow-hidden">
        {/* Left Seal Column */}
        <div className="sm:col-span-4 bg-[#F4EFE5] sm:border-r border-b sm:border-b-0 border-[#D6CEBE] p-5 flex flex-col items-center justify-center gap-2.5">
          <div className="p-1 rounded-full border border-[#A68A64]/70">
            <div
              className={`w-20 h-20 rounded-full flex items-center justify-center font-serif-kr text-3xl ${solarTerm.stampClass}`}
            >
              {initial}
            </div>
          </div>
          <p className={`font-serif-kr text-sm ${solarTerm.textClass}`}>제{level}권</p>
          <p className="text-[11px] text-[#6B655E]">
            {solarTerm.name}({solarTerm.hanja}) 서재
          </p>
        </div>

        {/* Right Editorial Metrics Column */}
        <div className="sm:col-span-8 p-5 sm:p-6 flex flex-col justify-between gap-4 tabular-nums">
          <div className="space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <p className="font-serif-latin text-[10px] tracking-[0.18em] text-[#A68A64]">
                YEOBAEK READING ROOM · EX-LIBRIS RANK
              </p>
              <div className="text-right shrink-0">
                <p className={`font-serif-latin text-base font-semibold leading-none ${solarTerm.textClass}`}>
                  RANK #{rankPosition}
                </p>
                <p className="text-[10px] text-[#6B655E] mt-1">
                  {rankPosition === 1
                    ? `${totalMembers}명 중 1위`
                    : `${totalMembers}명 중 · #${rankPosition - 1}위까지 ${pagesToNextRank.toLocaleString()}쪽`}
                </p>
              </div>
            </div>

            <p className="font-serif-kr text-2xl text-[#1C1917] leading-tight truncate">
              {readerName}
            </p>
            <p className={`text-xs font-medium ${solarTerm.textClass}`}>
              제{level}권 · {tierTitle}
            </p>
            <p className="text-[11px] text-[#6B655E] pt-1">
              누적 {totalPages.toLocaleString()}쪽 · 출석 {attendanceCount}일 · 타로 {tarotCount}회 · 대화{' '}
              {messageCount}회 · 책갈피 {bookmarkCount}건
            </p>
          </div>

          {/* Ink Fill Progress Bar + Milestone Footer */}
          <div className="space-y-2 pt-1">
            <div className="space-y-1.5">
              <div className="h-3.5 w-full rounded-full bg-[#EBE5DA] border border-[#D6CEBE] overflow-hidden">
                <div
                  className={`h-full rounded-full ${seasonBarBg} transition-all duration-300`}
                  style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-mono-code text-[#1C1917]">
                  {currentPages.toLocaleString()} / {neededPages.toLocaleString()} 쪽
                </span>
                <span className="text-[#6B655E]">
                  다음 권까지 {remaining.toLocaleString()}쪽 ({progressPct}%)
                </span>
              </div>
            </div>
            <p className="text-[11px] text-[#6B655E] pt-2 border-t border-[#E5DFD5]">
              {nextTier
                ? `다음 칭호 · 제${nextTier.targetLevel}권 「${nextTier.title}」까지 ${nextTier.levelsLeft}권 · ${nextTier.pagesLeft.toLocaleString()}쪽 남음`
                : '최고 칭호 「여백의 고전」 도달 · 서재의 모든 계절을 품은 독자'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

