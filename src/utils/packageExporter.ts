import JSZip from 'jszip';
import { getBotSourceFiles } from '../data/botTemplates';
import { generatePrivacyPolicyMd, generateTermsOfServiceMd } from '../data/policyTemplates';
import { buildTarotDeckJson } from '../data/tarotDeck';
import type { PolicyMeta } from '../data/tarotTypes';

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadBotZipBundle(policyMeta: PolicyMeta): Promise<void> {
  const zip = new JSZip();
  const root = zip.folder('yeobaek-bot');
  if (!root) {
    throw new Error('ZIP 패키지 폴더를 생성하지 못했습니다.');
  }

  const deckJson = buildTarotDeckJson();
  const sourceFiles = getBotSourceFiles(deckJson);

  for (const file of sourceFiles) {
    if (file.filename === 'install_and_run.sh') {
      root.file(file.filename, file.content, { unixPermissions: '755' });
    } else {
      root.file(file.filename, file.content);
    }
  }

  root.file('TERMS_OF_SERVICE.md', generateTermsOfServiceMd(policyMeta));
  root.file('PRIVACY_POLICY.md', generatePrivacyPolicyMd(policyMeta));

  const blob = await zip.generateAsync({
    type: 'blob',
    platform: 'UNIX',
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'yeobaek-tarot-bot-ubuntu.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  }
}
