import { useMemo, useState } from 'react';
import { Check, Copy, Download, Terminal } from 'lucide-react';
import { getBotSourceFiles } from '../data/botTemplates';
import { buildTarotDeckJson } from '../data/tarotDeck';
import { copyToClipboard, downloadTextFile } from '../utils/packageExporter';

interface CodeInstallViewProps {
  onDownloadZip: () => void;
  onNotify: (message: string) => void;
}

const UBUNTU_QUICK_CMD = `chmod +x install_and_run.sh
./install_and_run.sh`;

const GITHUB_LINK_CMD = `git init
git remote add origin https://github.com/아이디/저장소이름.git
git fetch origin
git checkout -f main`;

export function CodeInstallView({ onDownloadZip, onNotify }: CodeInstallViewProps) {
  const files = useMemo(() => getBotSourceFiles(buildTarotDeckJson()), []);
  const [selectedName, setSelectedName] = useState<string>(files[0].filename);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeFile = files.find((f) => f.filename === selectedName) ?? files[0];

  const handleCopy = async (id: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      onNotify(`${label} 내용을 복사했습니다.`);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    }
  };

  return (
    <div className="space-y-12">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-[#E5DFD5] pb-8">
        <div className="space-y-3">
          <p className="text-xs text-[#6B655E]">
            03. 우분투(Ubuntu) 24시간 자동 설치 · 기존 .env 보호 · GitHub 수동 업데이트
          </p>
          <h1 className="font-serif-kr text-3xl sm:text-4xl text-[#1C1917] font-normal">
            봇 코드 및 우분투 배포 가이드
          </h1>
          <p className="text-sm text-[#44403C] max-w-[66ch] leading-relaxed">
            배포 패키지에는 <span className="font-mono-code text-xs">.env</span> 파일이 의도적으로
            제외되어 있어, 이미 준비해 두신 <span className="font-mono-code text-xs">DISCORD_TOKEN</span>{' '}
            설정을 덮어쓰지 않고 그대로 연동됩니다.
          </p>
        </div>

        <button
          type="button"
          onClick={onDownloadZip}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-4 h-4" />
          전체 봇 패키지 받기 (.zip)
        </button>
      </header>

      {/* 3-Step Ubuntu 24/7 Checklist */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-3">
          <p className="font-mono-code text-xs text-[#6B655E]">01 · DISCORD 설정</p>
          <h2 className="font-serif-kr text-lg text-[#1C1917]">Message Content Intent 켜기</h2>
          <p className="text-xs text-[#44403C] leading-[1.8]">
            Discord Developer Portal → 봇 선택 → <strong>Bot</strong> 메뉴에서{' '}
            <strong>Message Content Intent</strong>를 활성화해 주세요. 봇주 전용{' '}
            <span className="font-mono-code">!버전</span>과 <span className="font-mono-code">!업데이트</span>{' '}
            명령어 인식에 필요합니다.
          </p>
        </div>

        <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-mono-code text-xs text-[#6B655E]">02 · 우분투 24시간 원클릭 설치</p>
            <button
              type="button"
              onClick={() => handleCopy('ubuntu-cmd', UBUNTU_QUICK_CMD, '우분투 실행 명령어')}
              className="inline-flex items-center gap-1 text-xs text-[#14532D] hover:underline cursor-pointer"
            >
              {copiedId === 'ubuntu-cmd' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              복사
            </button>
          </div>
          <h2 className="font-serif-kr text-lg text-[#1C1917]">Python 자동 설치 + systemd 등록</h2>
          <pre className="font-mono-code text-xs bg-[#F3EFE8] text-[#1C1917] p-3 rounded border border-[#E5DFD5] overflow-x-auto">
            {UBUNTU_QUICK_CMD}
          </pre>
          <p className="text-xs text-[#6B655E] leading-relaxed">
            기존 <span className="font-mono-code">.env</span>가 있는 폴더에서 실행하면 Python 3·venv·pip·git을
            자동 점검·설치하고 24시간 서비스로 바로 가동합니다.
          </p>
        </div>

        <div className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-mono-code text-xs text-[#6B655E]">03 · GITHUB 수동 동기화</p>
            <button
              type="button"
              onClick={() => handleCopy('git-cmd', GITHUB_LINK_CMD, 'GitHub 연결 명령어')}
              className="inline-flex items-center gap-1 text-xs text-[#14532D] hover:underline cursor-pointer"
            >
              {copiedId === 'git-cmd' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              복사
            </button>
          </div>
          <h2 className="font-serif-kr text-lg text-[#1C1917]">!버전 · !업데이트 연동</h2>
          <pre className="font-mono-code text-xs bg-[#F3EFE8] text-[#1C1917] p-3 rounded border border-[#E5DFD5] overflow-x-auto">
            {GITHUB_LINK_CMD}
          </pre>
          <p className="text-xs text-[#6B655E] leading-relaxed">
            저장소 연결 후 디스코드에서 봇주가 <span className="font-mono-code">!버전</span>으로 반영 이력과
            동기화 상태를 보고 <span className="font-mono-code">!업데이트</span>로 수동 반영합니다.
          </p>
        </div>
      </section>

      {/* Source File Inspector */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#6B655E]" />
            <h2 className="font-serif-kr text-2xl text-[#1C1917] font-normal">
              포함된 소스 파일 ({files.length}개)
            </h2>
          </div>
          <p className="text-xs text-[#6B655E]">
            워크스페이스의 <span className="font-mono-code">yeobaek-bot/</span> 폴더에도 동일하게 생성되어 있습니다.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* File Selector Column */}
          <div className="lg:col-span-4 border border-[#E5DFD5] rounded-md bg-[#FFFFFF] divide-y divide-[#F3EFE8]">
            {files.map((file) => {
              const isSelected = file.filename === activeFile.filename;
              return (
                <button
                  key={file.filename}
                  type="button"
                  onClick={() => setSelectedName(file.filename)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#F3EFE8]' : 'hover:bg-[#FBF9F5]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-mono-code text-xs font-medium ${
                        isSelected ? 'text-[#14532D]' : 'text-[#1C1917]'
                      }`}
                    >
                      {file.filename}
                    </span>
                    <span className="text-[11px] text-[#6B655E]">{file.label}</span>
                  </div>
                  <p className="text-xs text-[#6B655E] mt-1 line-clamp-2">{file.summary}</p>
                </button>
              );
            })}
          </div>

          {/* Code Viewer Column */}
          <div className="lg:col-span-8 border border-[#E5DFD5] rounded-md bg-[#FFFFFF] overflow-hidden">
            <div className="px-5 py-3.5 bg-[#F3EFE8] border-b border-[#E5DFD5] flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-mono-code text-xs font-medium text-[#1C1917]">
                  yeobaek-bot/{activeFile.filename}
                </p>
                <p className="text-xs text-[#6B655E] mt-0.5">{activeFile.summary}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(activeFile.filename, activeFile.content, activeFile.filename)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#D6CEBE] bg-[#FFFFFF] text-[#1C1917] rounded hover:bg-[#FBF9F5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedId === activeFile.filename ? (
                    <Check className="w-3.5 h-3.5 text-[#14532D]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  복사
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadTextFile(activeFile.filename, activeFile.content);
                    onNotify(`${activeFile.filename} 파일을 내려받았습니다.`);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  다운로드
                </button>
              </div>
            </div>

            <pre className="p-5 font-mono-code text-xs leading-[1.7] text-[#1C1917] bg-[#FBF9F5] overflow-x-auto max-h-[580px] overflow-y-auto">
              <code>{activeFile.content}</code>
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
