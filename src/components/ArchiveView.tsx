import { useMemo, useState } from 'react';
import { Bookmark, Search, X } from 'lucide-react';
import { TAROT_DECK_78 } from '../data/tarotDeck';
import type { ArcanaGroup, DrawnCard, TarotCard } from '../data/tarotTypes';

interface ArchiveViewProps {
  onQuickBookmark: (spreadType: 'daily' | 'three', cards: DrawnCard[], memo: string) => void;
}

const GROUP_TABS: { id: 'all' | ArcanaGroup; label: string; count: number }[] = [
  { id: 'all', label: '전체', count: 78 },
  { id: 'major', label: '메이저 아르카나', count: 22 },
  { id: 'wands', label: '완드', count: 14 },
  { id: 'cups', label: '컵', count: 14 },
  { id: 'swords', label: '소드', count: 14 },
  { id: 'pentacles', label: '펜타클', count: 14 },
];

export function ArchiveView({ onQuickBookmark }: ArchiveViewProps) {
  const [group, setGroup] = useState<'all' | ArcanaGroup>('all');
  const [query, setQuery] = useState('');
  const [showReversed, setShowReversed] = useState(false);
  const [selectedCard, setSelectedCard] = useState<TarotCard | null>(null);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TAROT_DECK_78.filter((card) => {
      if (group !== 'all' && card.arcana !== group) return false;
      if (!q) return true;
      return (
        card.nameKr.toLowerCase().includes(q) ||
        card.nameEn.toLowerCase().includes(q) ||
        card.code.toLowerCase().includes(q) ||
        card.upright.quote.toLowerCase().includes(q) ||
        card.reversed.quote.toLowerCase().includes(q) ||
        card.upright.keywords.some((k) => k.toLowerCase().includes(q)) ||
        card.reversed.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [group, query]);

  return (
    <div className="space-y-10">
      <header className="space-y-3 border-b border-[#E5DFD5] pb-8">
        <p className="text-xs text-[#6B655E]">02. 내장 타로 도감 · 78장 · 156편의 문학 글귀</p>
        <h1 className="font-serif-kr text-3xl sm:text-4xl text-[#1C1917] font-normal">
          여백 78장 전체 아카이브
        </h1>
        <p className="text-sm text-[#44403C] max-w-[65ch] leading-relaxed">
          디스코드 봇의 <span className="font-mono-code text-xs">tarot_deck.json</span>에 그대로
          내장되는 메이저 아르카나 22장과 마이너 아르카나 56장의 정방향·역방향 글귀 및 사색 질문입니다.
        </p>
      </header>

      {/* Filters & Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
          {GROUP_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setGroup(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                group === tab.id
                  ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs'
                  : 'text-[#6B655E] hover:text-[#1C1917]'
              }`}
            >
              {tab.label} <span className="font-mono-code opacity-75">{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-[#6B655E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="카드명, 키워드, 문장 검색"
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#FFFFFF] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
            />
          </div>

          <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
            <button
              type="button"
              onClick={() => setShowReversed(false)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                !showReversed ? 'bg-[#FFFFFF] text-[#14532D] shadow-xs' : 'text-[#6B655E]'
              }`}
            >
              정방향
            </button>
            <button
              type="button"
              onClick={() => setShowReversed(true)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                showReversed ? 'bg-[#FFFFFF] text-[#78350F] shadow-xs' : 'text-[#6B655E]'
              }`}
            >
              역방향
            </button>
          </div>
        </div>
      </div>

      {/* Results Count */}
      <p className="text-xs text-[#6B655E] font-mono-code">
        표시 중: {filteredCards.length} / {TAROT_DECK_78.length}장 · {showReversed ? '역방향' : '정방향'} 기준
      </p>

      {/* Catalog Grid */}
      {filteredCards.length === 0 ? (
        <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-12 text-center text-sm text-[#6B655E]">
          검색어와 일치하는 카드가 없습니다. 다른 키워드로 찾아보세요.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredCards.map((card) => {
            const copy = showReversed ? card.reversed : card.upright;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => setSelectedCard(card)}
                className="text-left border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 hover:border-[#A8A29E] transition-colors flex flex-col justify-between space-y-4 cursor-pointer"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#6B655E]">
                    <span>
                      {card.arcanaLabel} · {card.numeral}
                    </span>
                    <span className="font-mono-code">{card.code}</span>
                  </div>
                  <div>
                    <h3 className="font-serif-kr text-xl text-[#1C1917]">{card.nameKr}</h3>
                    <p className="font-serif-latin italic text-xs text-[#6B655E]">{card.nameEn}</p>
                  </div>
                  <p className="font-serif-kr text-sm text-[#44403C] leading-[1.75] line-clamp-3">
                    “{copy.quote}”
                  </p>
                </div>
                <p className="text-xs text-[#6B655E] pt-3 border-t border-[#F3EFE8]">
                  {copy.keywords.join(' · ')}
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* Accession Detail Modal */}
      {selectedCard && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedCard.nameKr} 상세 보기`}
          className="fixed inset-0 z-50 bg-[#1C1917]/40 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#FBF9F5] border border-[#D6CEBE] rounded-md p-6 sm:p-8 space-y-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-[#E5DFD5] pb-4">
              <div>
                <p className="text-xs text-[#6B655E] font-mono-code">
                  {selectedCard.code} · {selectedCard.arcanaLabel} · {selectedCard.numeral}
                </p>
                <h3 className="font-serif-kr text-2xl sm:text-3xl text-[#1C1917] mt-1">
                  {selectedCard.nameKr}
                </h3>
                <p className="font-serif-latin italic text-sm text-[#6B655E]">
                  {selectedCard.nameEn}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCard(null)}
                aria-label="닫기"
                className="p-1.5 text-[#6B655E] hover:text-[#1C1917] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Upright */}
              <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-5 space-y-3">
                <p className="text-xs font-medium text-[#14532D]">
                  정방향 · {selectedCard.upright.keywords.join(' · ')}
                </p>
                <p className="font-serif-kr text-[15px] leading-[1.8] text-[#1C1917]">
                  “{selectedCard.upright.quote}”
                </p>
                <p className="text-xs text-[#44403C] leading-relaxed pt-2 border-t border-[#F3EFE8]">
                  <span className="text-[#6B655E] block mb-1">질문 하나</span>
                  {selectedCard.upright.question}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onQuickBookmark(
                      'daily',
                      [{ card: selectedCard, isReversed: false, positionLabel: '도감에서 저장' }],
                      ''
                    );
                    setSelectedCard(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#14532D] hover:underline pt-1 cursor-pointer"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  정방향 책갈피에 담기
                </button>
              </div>

              {/* Reversed */}
              <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-5 space-y-3">
                <p className="text-xs font-medium text-[#78350F]">
                  역방향 · {selectedCard.reversed.keywords.join(' · ')}
                </p>
                <p className="font-serif-kr text-[15px] leading-[1.8] text-[#1C1917]">
                  “{selectedCard.reversed.quote}”
                </p>
                <p className="text-xs text-[#44403C] leading-relaxed pt-2 border-t border-[#F3EFE8]">
                  <span className="text-[#6B655E] block mb-1">질문 하나</span>
                  {selectedCard.reversed.question}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onQuickBookmark(
                      'daily',
                      [{ card: selectedCard, isReversed: true, positionLabel: '도감에서 저장' }],
                      ''
                    );
                    setSelectedCard(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#78350F] hover:underline pt-1 cursor-pointer"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  역방향 책갈피에 담기
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
