import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileText } from 'lucide-react';
import { generatePrivacyPolicyMd, generateTermsOfServiceMd } from '../data/policyTemplates';
import type { PolicyMeta } from '../data/tarotTypes';
import { copyToClipboard, downloadTextFile } from '../utils/packageExporter';

interface LegalDocsViewProps {
  policyMeta: PolicyMeta;
  onChangePolicyMeta: (next: PolicyMeta) => void;
  onNotify: (message: string) => void;
}

export function LegalDocsView({ policyMeta, onChangePolicyMeta, onNotify }: LegalDocsViewProps) {
  const [activeDoc, setActiveDoc] = useState<'terms' | 'privacy'>('terms');
  const [viewMode, setViewMode] = useState<'editorial' | 'raw'>('editorial');
  const [copied, setCopied] = useState(false);

  const termsMd = useMemo(() => generateTermsOfServiceMd(policyMeta), [policyMeta]);
  const privacyMd = useMemo(() => generatePrivacyPolicyMd(policyMeta), [policyMeta]);

  const currentFilename = activeDoc === 'terms' ? 'TERMS_OF_SERVICE.md' : 'PRIVACY_POLICY.md';
  const currentContent = activeDoc === 'terms' ? termsMd : privacyMd;

  const handleCopy = async () => {
    const ok = await copyToClipboard(currentContent);
    if (ok) {
      setCopied(true);
      onNotify(`${currentFilename} 마크다운 원문을 복사했습니다.`);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="space-y-10">
      <header className="space-y-3 border-b border-[#E5DFD5] pb-8">
        <p className="text-xs text-[#6B655E]">04. GitHub 게시용 정책 문서 · Markdown (.md)</p>
        <h1 className="font-serif-kr text-3xl sm:text-4xl text-[#1C1917] font-normal">
          이용약관 및 개인정보처리방침
        </h1>
        <p className="text-sm text-[#44403C] max-w-[66ch] leading-relaxed">
          Discord Developer Portal 등록과 GitHub 저장소 게시에 바로 쓸 수 있는{' '}
          <span className="font-mono-code text-xs">TERMS_OF_SERVICE.md</span> 및{' '}
          <span className="font-mono-code text-xs">PRIVACY_POLICY.md</span> 문서입니다. 아래 운영자
          정보를 고치면 미리보기와 다운로드 파일(ZIP 포함)에 즉시 반영됩니다.
        </p>
      </header>

      {/* Customizable Metadata Strip */}
      <section className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] p-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="meta-bot-name" className="block text-xs text-[#6B655E]">
              봇 이름
            </label>
            <input
              id="meta-bot-name"
              type="text"
              value={policyMeta.botName}
              onChange={(e) => onChangePolicyMeta({ ...policyMeta, botName: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="meta-operator" className="block text-xs text-[#6B655E]">
              운영자 / 팀명
            </label>
            <input
              id="meta-operator"
              type="text"
              value={policyMeta.operatorName}
              onChange={(e) => onChangePolicyMeta({ ...policyMeta, operatorName: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="meta-email" className="block text-xs text-[#6B655E]">
              문의 이메일
            </label>
            <input
              id="meta-email"
              type="email"
              value={policyMeta.contactEmail}
              onChange={(e) => onChangePolicyMeta({ ...policyMeta, contactEmail: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] focus:outline-none focus:border-[#14532D]"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="meta-date" className="block text-xs text-[#6B655E]">
              시행일
            </label>
            <input
              id="meta-date"
              type="date"
              value={policyMeta.effectiveDate}
              onChange={(e) => onChangePolicyMeta({ ...policyMeta, effectiveDate: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md text-[#1C1917] font-mono-code focus:outline-none focus:border-[#14532D]"
            />
          </div>
        </div>
      </section>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
          <button
            type="button"
            onClick={() => setActiveDoc('terms')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeDoc === 'terms' ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs' : 'text-[#6B655E]'
            }`}
          >
            이용약관 (TERMS_OF_SERVICE.md)
          </button>
          <button
            type="button"
            onClick={() => setActiveDoc('privacy')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeDoc === 'privacy' ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs' : 'text-[#6B655E]'
            }`}
          >
            개인정보처리방침 (PRIVACY_POLICY.md)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center p-1 bg-[#F3EFE8] rounded-md border border-[#E5DFD5]">
            <button
              type="button"
              onClick={() => setViewMode('editorial')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'editorial' ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs' : 'text-[#6B655E]'
              }`}
            >
              문서 미리보기
            </button>
            <button
              type="button"
              onClick={() => setViewMode('raw')}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'raw' ? 'bg-[#FFFFFF] text-[#1C1917] shadow-xs' : 'text-[#6B655E]'
              }`}
            >
              Markdown 원문
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-[#D6CEBE] bg-[#FFFFFF] text-[#1C1917] rounded-md hover:bg-[#F3EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#14532D]" /> : <Copy className="w-3.5 h-3.5" />}
            원문 복사
          </button>
          <button
            type="button"
            onClick={() => {
              downloadTextFile(currentFilename, currentContent, 'text/markdown;charset=utf-8');
              onNotify(`${currentFilename} 파일을 내려받았습니다.`);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#14532D] text-[#FBF9F5] rounded-md hover:bg-[#0F3E21] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            .md 받기
          </button>
        </div>
      </div>

      {/* Document Body */}
      <article className="border border-[#E5DFD5] rounded-md bg-[#FFFFFF] overflow-hidden">
        <div className="px-6 py-3.5 bg-[#F3EFE8] border-b border-[#E5DFD5] flex items-center justify-between text-xs text-[#6B655E]">
          <span className="inline-flex items-center gap-2 font-mono-code text-[#1C1917]">
            <FileText className="w-3.5 h-3.5 text-[#6B655E]" />
            yeobaek-bot/{currentFilename}
          </span>
          <span>GitHub 바로 게시 가능</span>
        </div>

        {viewMode === 'raw' ? (
          <pre className="p-6 font-mono-code text-xs leading-[1.8] text-[#1C1917] bg-[#FBF9F5] overflow-x-auto whitespace-pre-wrap">
            {currentContent}
          </pre>
        ) : (
          <div className="p-7 sm:p-10 max-w-[74ch] space-y-5 text-sm leading-[1.85] text-[#292524]">
            {currentContent.split('\n').map((line, index) => {
              if (line.startsWith('# ')) {
                return (
                  <h2 key={index} className="font-serif-kr text-2xl sm:text-3xl text-[#1C1917] font-normal pb-2">
                    {line.slice(2)}
                  </h2>
                );
              }
              if (line.startsWith('## ')) {
                return (
                  <h3
                    key={index}
                    className="font-serif-kr text-lg text-[#1C1917] font-bold pt-4 border-t border-[#F3EFE8]"
                  >
                    {line.slice(3)}
                  </h3>
                );
              }
              if (line.trim() === '---') {
                return <hr key={index} className="border-[#E5DFD5]" />;
              }
              if (line.startsWith('|')) {
                return (
                  <p key={index} className="font-mono-code text-xs text-[#44403C] bg-[#FBF9F5] px-3 py-1.5 rounded">
                    {line}
                  </p>
                );
              }
              if (line.trim() === '') {
                return null;
              }
              return (
                <p key={index} className="text-[#44403C]">
                  {line.replaceAll('**', '').replaceAll('`', '')}
                </p>
              );
            })}
          </div>
        )}
      </article>
    </div>
  );
}
