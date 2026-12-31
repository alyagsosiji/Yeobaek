import { useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Edit3,
  GitBranch,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildCardCommentary,
  buildThreeSpreadCommentary,
  drawDailyCard,
  drawRandomCard,
  drawThreeCardSpread,
  getKstDateKey,
} from '../data/tarotDeck';
import type { BookmarkEntry, DrawnCard } from '../data/tarotTypes';
import { TarotCardArt } from './TarotCardArt';

const HERO_IMAGE = '/src/assets/images/yeobaek_hero_still_life_1798703129069.jpg';
const CARD_BACK_IMAGE = '/src/assets/images/yeobaek_card_back_1798703129876.jpg';

type CommandMode = 'daily' | 'three' | 'bookmarks' | 'owner';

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
  const [dailyDrawn, setDailyDrawn] = useState<DrawnCard | null>(null);
  const [dailyExpanded, setDailyExpanded] = useState(false);
  const [dailyShowImage, setDailyShowImage] = useState(false);

  // /세장뽑기 state
  const [threeDrawn, setThreeDrawn] = useState<DrawnCard[] | null>(null);
  const [revealedCount, setRevealedCount] = useState<number>(0);
  const [threeExpanded, setThreeExpanded] = useState(false);
  const [threeShowImages, setThreeShowImages] = useState(false);
  const [threeFlipped, setThreeFlipped] = useState<[boolean, boolean, boolean]>([false, false, false]);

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

  const handleDrawDaily = (mode: 'fixed' | 'random') => {
    setDailyType(mode);
    setDailyExpanded(false);
    setDailyShowImage(false);
    setDailyDrawn(mode === 'fixed' ? drawDailyCard('yeobaek-reader', todayKey) : drawRandomCard());
  };

  const handleDrawThree = () => {
    setThreeExpanded(false);
    setThreeShowImages(false);
    setThreeFlipped([false, false, false]);
    setThreeDrawn(drawThreeCardSpread());
    setRevealedCount(3);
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
            /오늘의카드 · /세장뽑기 · /책갈피 · /도움말 · !버전 · !여백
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
            <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
              {(
                [
                  { id: 'daily', label: '/오늘의카드' },
                  { id: 'three', label: '/세장뽑기' },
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
            </div>

            <div className="lg:col-span-8">
              {!dailyDrawn ? (
                <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-10 text-center space-y-4">
                  <p className="text-xs text-[#6B655E]">/오늘의카드 · 하루 한 장, 오늘의 문장</p>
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
                  dateKey={todayKey}
                  embedPreview={embedPreview}
                  expanded={dailyExpanded}
                  showImage={dailyShowImage}
                  onToggleExpand={() => setDailyExpanded((prev) => !prev)}
                  onToggleImage={() => setDailyShowImage((prev) => !prev)}
                  onSave={() => openSaveModal('daily', [dailyDrawn])}
                />
              )}
            </div>
          </div>
        )}

        {/* Mode 2: /세장뽑기 */}
        {commandMode === 'three' && (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD5] pb-5">
              <div>
                <p className="text-xs text-[#6B655E]">/세장뽑기 · 지난날과 오늘, 그리고 내일</p>
                <p className="text-sm text-[#44403C] mt-1">
                  78장 덱에서 서로 겹치지 않는 세 장을 뽑아 시간의 결을 따라 읽습니다.
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDrawThree}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  {threeDrawn ? '세 장 다시 펼치기' : '세 장 펼치기'}
                </button>
                {threeDrawn && (
                  <button
                    type="button"
                    onClick={() => openSaveModal('three', threeDrawn)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-[#D6CEBE] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Bookmark className="w-3.5 h-3.5" />
                    세 장 모두 책갈피에 남기기
                  </button>
                )}
              </div>
            </div>

            {!threeDrawn ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {['지난날', '오늘', '내일'].map((pos, idx) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={handleDrawThree}
                    className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-8 text-center hover:bg-[#F3EFE8]/60 transition-colors cursor-pointer space-y-2"
                  >
                    <p className="font-serif-latin text-xs tracking-widest text-[#6B655E]">
                      0{idx + 1}
                    </p>
                    <p className="font-serif-kr text-xl text-[#1C1917]">{pos}</p>
                    <p className="text-xs text-[#6B655E]">눌러서 세 장의 흐름 펼치기</p>
                  </button>
                ))}
              </div>
            ) : embedPreview ? (
              (() => {
                const commentary = buildThreeSpreadCommentary(threeDrawn);
                const orderLabels = ['첫 번째 카드', '두 번째 카드', '세 번째 카드'];
                const posDescs: Record<string, string> = {
                  지난날: '지금의 마음을 만든 지난날의 카드를 천천히 뒤집어 봅니다.',
                  오늘: '지금 이 순간 가장 또렷한 오늘의 카드를 펼쳐 봅니다.',
                  내일: '서서히 열릴 내일의 페이지를 조용히 뒤집어 봅니다.',
                };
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
                          여백 · 지난날 · 오늘 · 내일 · {todayKey}
                        </p>
                        <p className="text-xs text-[#DBDEE1] mt-3 bg-[#1E1F22]/70 rounded p-3">
                          지난날부터 오늘, 그리고 내일까지 — 아래 접힌 카드를 한 장씩 천천히 뒤집어 보세요.
                        </p>
                      </div>

                      {/* Components V2 Collapsible (type: 24) — Spoiler-free face-down cards */}
                      <div className="pt-3 border-t border-[#4E5058]">
                        <div className="rounded border border-[#3F4147] bg-[#1E1F22]/75 divide-y divide-[#3F4147] overflow-hidden">
                          {threeDrawn.slice(0, revealedCount).map((item, idx) => {
                            const copy = item.isReversed ? item.card.reversed : item.card.upright;
                            const dirText = item.isReversed ? '역방향' : '정방향';
                            const isCardOpen = threeFlipped[idx];
                            const pos = item.positionLabel ?? '';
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
                                      {posDescs[pos] ?? `${pos} 자리에 놓인 카드를 펼쳐 봅니다.`}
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
                                  세 장 흐름 해설 펼쳐 보기
                                </p>
                                <p className="text-[11px] text-[#949BA4] truncate">
                                  세 장을 모두 뒤집은 뒤, 시간의 연결과 해설을 함께 읽어 보세요.
                                </p>
                              </div>
                              {threeExpanded ? (
                                <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                              )}
                            </button>
                            {threeExpanded && (
                              <div className="px-4 pb-4 pt-2 space-y-2.5 bg-[#2B2D31]/40">
                                <p className="text-xs font-semibold text-[#F2F3F5]">세 장 흐름 해설</p>
                                <p className="text-xs text-[#DBDEE1] leading-relaxed">{commentary.overview}</p>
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
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openSaveModal('three', threeDrawn)}
                          className="px-3.5 py-1.5 text-xs font-medium bg-[#4E5058] hover:bg-[#6D6F78] text-[#FFFFFF] rounded transition-colors cursor-pointer"
                        >
                          세 장 책갈피 남기기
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
                const commentary = buildThreeSpreadCommentary(threeDrawn);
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
                          <p className="text-xs text-[#6B655E]">Components V2 해설 접기·펼치기</p>
                          <p className="font-serif-kr text-base text-[#1C1917] mt-0.5">
                            {threeExpanded ? '세 장 흐름 해설 접기' : '세 장 흐름 해설 펼치기'}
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
                  </div>
                );
              })()
            )}
          </div>
        )}

        {/* Mode 3: /책갈피 */}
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
  dateKey: string;
  embedPreview: boolean;
  expanded: boolean;
  showImage: boolean;
  onToggleExpand: () => void;
  onToggleImage: () => void;
  onSave: () => void;
}

function SingleReadingCard({
  drawn,
  modeLabel,
  dateKey,
  embedPreview,
  expanded,
  showImage,
  onToggleExpand,
  onToggleImage,
  onSave,
}: SingleReadingCardProps) {
  const { card, isReversed } = drawn;
  const copy = isReversed ? card.reversed : card.upright;
  const directionLabel = isReversed ? '역방향' : '정방향';
  const commentary = buildCardCommentary(card, isReversed);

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
              여백 · {modeLabel} · {dateKey}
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
                      카드 해설 펼쳐 보기
                    </p>
                    <p className="text-[11px] text-[#949BA4] truncate">
                      카드를 뒤집은 뒤, 문장과 키워드가 전하는 조용한 해설을 읽어 보세요.
                    </p>
                  </div>
                  {expanded ? (
                    <ChevronUp className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#B5BAC1] shrink-0" />
                  )}
                </button>
                {expanded && (
                  <div className="px-4 pb-4 pt-2 space-y-2 bg-[#2B2D31]/40">
                    <p className="text-xs font-semibold text-[#F2F3F5]">{commentary.headline}</p>
                    <p className="text-xs text-[#DBDEE1] leading-relaxed">{commentary.body}</p>
                    <p className="text-xs text-[#B5BAC1] leading-relaxed">{commentary.directionGuide}</p>
                    <p className="text-[11px] text-[#949BA4]">{commentary.closingTip}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onSave}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#4E5058] hover:bg-[#6D6F78] text-[#FFFFFF] rounded transition-colors cursor-pointer"
            >
              책갈피에 끼워 두기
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
          <p className="text-xs font-medium text-[#14532D]">{commentary.headline}</p>
          <p className="text-[#1C1917] leading-[1.8]">{commentary.body}</p>
          <p className="text-[#44403C] leading-[1.8]">{commentary.directionGuide}</p>
          <p className="text-xs text-[#6B655E] pt-1">{commentary.closingTip}</p>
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
