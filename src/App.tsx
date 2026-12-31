import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { ArchiveView } from './components/ArchiveView';
import { CodeInstallView } from './components/CodeInstallView';
import { LegalDocsView } from './components/LegalDocsView';
import { SimulatorView } from './components/SimulatorView';
import { DEFAULT_POLICY_META } from './data/policyTemplates';
import { getKstDateKey } from './data/tarotDeck';
import type { BookmarkEntry, DrawnCard, PolicyMeta } from './data/tarotTypes';
import { downloadBotZipBundle } from './utils/packageExporter';

type ActiveTab = 'simulator' | 'archive' | 'code' | 'legal';

const BOOKMARKS_STORAGE_KEY = 'yeobaek_web_bookmarks_v1';
const POLICY_STORAGE_KEY = 'yeobaek_policy_meta_v1';

function loadSavedBookmarks(): BookmarkEntry[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadSavedPolicyMeta(): PolicyMeta {
  try {
    const raw = localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_POLICY_META, effectiveDate: getKstDateKey() };
    return { ...DEFAULT_POLICY_META, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_POLICY_META, effectiveDate: getKstDateKey() };
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('simulator');
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>(loadSavedBookmarks);
  const [policyMeta, setPolicyMeta] = useState<PolicyMeta>(loadSavedPolicyMeta);
  const [isExporting, setIsExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(bookmarks));
    } catch {
      // Ignore storage quota errors in private mode
    }
  }, [bookmarks]);

  useEffect(() => {
    try {
      localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(policyMeta));
    } catch {
      // Ignore storage quota errors in private mode
    }
  }, [policyMeta]);

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((current) => (current === message ? null : current));
    }, 2600);
  };

  const handleAddBookmark = (spreadType: 'daily' | 'three', cards: DrawnCard[], memo: string) => {
    const now = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());

    const entry: BookmarkEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      spreadType,
      createdAt: `${now} KST`,
      cards: cards.map((item) => {
        const copy = item.isReversed ? item.card.reversed : item.card.upright;
        return {
          cardId: item.card.id,
          nameKr: item.card.nameKr,
          nameEn: item.card.nameEn,
          numeral: item.card.numeral,
          isReversed: item.isReversed,
          positionLabel: item.positionLabel,
          quote: copy.quote,
          question: copy.question,
        };
      }),
      memo,
    };

    setBookmarks((prev) => [entry, ...prev]);
    showToast('책갈피에 조용히 끼워 두었습니다.');
  };

  const handleUpdateBookmarkMemo = (id: string, memo: string) => {
    setBookmarks((prev) => prev.map((item) => (item.id === id ? { ...item, memo } : item)));
    showToast('책갈피의 한 줄 기록을 수정했습니다.');
  };

  const handleDeleteBookmark = (id: string) => {
    setBookmarks((prev) => prev.filter((item) => item.id !== id));
    showToast('책갈피를 지웠습니다.');
  };

  const handleDownloadZip = async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await downloadBotZipBundle(policyMeta);
      showToast('yeobaek-tarot-bot-ubuntu.zip 패키지를 내려받았습니다.');
    } catch {
      showToast('패키지 생성 중 문제가 발생했습니다. 다시 시도해 주세요.');
    } finally {
      setIsExporting(false);
    }
  };

  const navItems: { id: ActiveTab; label: string }[] = [
    { id: 'simulator', label: '봇 체험' },
    { id: 'archive', label: '78장 도감' },
    { id: 'code', label: '봇 코드·설치' },
    { id: 'legal', label: '약관·정책' },
  ];

  return (
    <div className="min-h-screen bg-[#FBF9F5] text-[#1C1917] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 bg-[#FBF9F5]/95 backdrop-blur-xs border-b border-[#E5DFD5]">
        <div className="max-w-[1200px] mx-auto px-6 md:px-10 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('simulator')}
            className="font-serif-kr text-2xl font-bold tracking-tight text-[#1C1917] whitespace-nowrap shrink-0 cursor-pointer"
          >
            여백
          </button>

          <nav aria-label="주요 메뉴" className="hidden md:flex items-center gap-7 text-sm">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b ${
                  activeTab === item.id
                    ? 'text-[#1C1917] font-medium border-[#14532D]'
                    : 'text-[#6B655E] border-transparent hover:text-[#1C1917]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleDownloadZip}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isExporting ? '묶는 중...' : '전체 패키지 받기'}
            </button>
          </div>
        </div>

        {/* Compact Mobile Navigation Row */}
        <nav
          aria-label="모바일 메뉴"
          className="md:hidden border-t border-[#E5DFD5] px-4 py-2 flex items-center justify-between gap-2 overflow-x-auto"
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`px-2.5 py-1 text-xs whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === item.id ? 'text-[#14532D] font-semibold' : 'text-[#6B655E]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-6 md:px-10 py-10 sm:py-14">
        {activeTab === 'simulator' && (
          <SimulatorView
            bookmarks={bookmarks}
            onAddBookmark={handleAddBookmark}
            onUpdateBookmarkMemo={handleUpdateBookmarkMemo}
            onDeleteBookmark={handleDeleteBookmark}
            onNavigateTab={setActiveTab}
          />
        )}
        {activeTab === 'archive' && <ArchiveView onQuickBookmark={handleAddBookmark} />}
        {activeTab === 'code' && (
          <CodeInstallView onDownloadZip={handleDownloadZip} onNotify={showToast} />
        )}
        {activeTab === 'legal' && (
          <LegalDocsView
            policyMeta={policyMeta}
            onChangePolicyMeta={setPolicyMeta}
            onNotify={showToast}
          />
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-[#E5DFD5] mt-16">
        <div className="max-w-[1200px] mx-auto px-6 md:px-10 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#6B655E]">
          <p>여백 — 오늘의 문장 사이에 조용히 놓아 두는 문학 타로, 여백.</p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('legal')}
              className="hover:text-[#1C1917] transition-colors cursor-pointer"
            >
              이용약관 · 개인정보처리방침
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className="hover:text-[#1C1917] transition-colors cursor-pointer"
            >
              우분투 24시간 설치 가이드
            </button>
          </div>
        </div>
      </footer>

      {/* Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 bg-[#1C1917] text-[#FBF9F5] text-xs px-4 py-3 rounded-md shadow-lg border border-[#292524]"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
