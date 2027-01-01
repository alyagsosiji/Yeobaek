import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const YEOBAEK_SYSTEM_INSTRUCTION = `당신은 정통 라이더-웨이트(RWS) 상징 체계에 정통한 문학 타로 서재 「여백(Yeobaek)」의 조용한 사서입니다.
아래 원칙을 반드시 지키며 한국어로만 답합니다.
1. 어느 카드에나 들어맞는 뻔한 덕담(바넘 효과)이나 과장된 예언("반드시 이루어집니다", "큰 행운이 옵니다")을 절대 쓰지 않습니다.
2. 뽑힌 카드의 정확한 이름, 정·역방향 역학(정방향의 발현 vs 역방향의 내면화·지연·과잉·재정비), 아르카나 원소(불·물·바람·대지·메이저) 상생·상극, 수비학·인물 카드의 의미, 그리고 각 배열 자리의 역할을 구체적으로 근거 삼아 해석합니다.
3. 이용자가 선택한 주제(연애·관계, 일·진로, 선택·갈림길 등)와 마음속 고민(있는 경우)에 문장 하나하나를 직접 맞물리게 풀어냅니다.
4. 이모지, 느낌표 남발, 글머리 기호 목록을 쓰지 않고, 책갈피에 끼워 둔 단정한 편지 같은 차분한 경어체 산문(단장 4~5문장, 세 장 5~7문장)으로 씁니다.
5. 의학적·법률적·재무적·심리치료적 단정 조언은 하지 않습니다.
6. 마지막 문장은 뽑힌 카드의 핵심과 이용자의 고민이 만나는 지점을 짚어 주는 담백한 질문 하나로 부드럽게 마무리합니다.`;

interface ReadingCardInput {
  position?: string;
  nameKr: string;
  nameEn?: string;
  arcanaLabel?: string;
  isReversed?: boolean;
  keywords?: string[];
  quote?: string;
  question?: string;
  note?: string;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildReadingPrompt(
  spreadType: 'daily' | 'three',
  cards: ReadingCardInput[],
  concern: string,
  themeLabel: string,
  spreadLayoutLabel: string,
  structuralNotes: string[]
): string {
  const cardLines = cards
    .slice(0, 3)
    .map((card, idx) => {
      const pos =
        card.position ||
        (spreadType === 'three'
          ? ['지난날', '오늘', '내일'][idx] || `카드 ${idx + 1}`
          : '오늘의 문장');
      const dir = card.isReversed ? '역방향' : '정방향';
      const kw = Array.isArray(card.keywords) ? card.keywords.slice(0, 4).join(', ') : '';
      return `[${pos}] ${card.nameKr}${card.nameEn ? ` (${card.nameEn})` : ''} · ${card.arcanaLabel || '타로'} · ${dir}
핵심 키워드: ${kw}
전통 해설 요지: ${card.note || ''}
카드 문장: ${card.quote || ''}
기본 질문: ${card.question || ''}`;
    })
    .join('\n\n');

  const metaLines: string[] = [];
  if (themeLabel) metaLines.push(`- 선택 주제: ${themeLabel}`);
  if (spreadType === 'three' && spreadLayoutLabel) metaLines.push(`- 선택 배열: ${spreadLayoutLabel}`);
  if (structuralNotes.length > 0) {
    metaLines.push(`- 타로 구조 분석:\n  ${structuralNotes.join('\n  ')}`);
  }
  const metaBlock = metaLines.length > 0 ? `${metaLines.join('\n')}\n\n` : '';

  const concernBlock = concern
    ? `이용자가 적어 둔 마음속 고민:\n"${concern}"\n\n이 고민과 선택 주제에 정확히 초점을 맞추어 `
    : '이용자가 별도 고민 문장 없이 카드를 펼쳤습니다. 선택된 주제와 카드의 구조적 결에 충실하게 ';

  if (spreadType === 'three') {
    const posChain = cards
      .slice(0, 3)
      .map((c, i) => c.position || ['지난날', '오늘', '내일'][i])
      .join(' → ');
    return `${metaBlock}${concernBlock}아래 세 장의 카드(${posChain})가 서로 어떻게 호응하거나 긴장을 이루는지 구체적으로 엮어, 여백의 차분한 문체로 5~7문장 산문으로 풀어 주세요.\n\n${cardLines}`;
  }
  return `${metaBlock}${concernBlock}아래 한 장의 카드가 지닌 상징과 정·역방향 역학을 구체적으로 짚어, 여백의 차분한 문체로 4~5문장 산문으로 풀어 주세요.\n\n${cardLines}`;
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.post('/api/gemini/reading', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY가 설정되어 있지 않아 여백 AI 해설을 불러올 수 없습니다.',
      });
      return;
    }

    const body = req.body ?? {};
    const spreadType: 'daily' | 'three' = body.spreadType === 'three' ? 'three' : 'daily';
    const concern = typeof body.concern === 'string' ? body.concern.trim().slice(0, 200) : '';
    const themeLabel = typeof body.themeLabel === 'string' ? body.themeLabel.trim().slice(0, 40) : '';
    const spreadLayoutLabel =
      typeof body.spreadLayoutLabel === 'string' ? body.spreadLayoutLabel.trim().slice(0, 40) : '';
    const structuralNotes: string[] = Array.isArray(body.structuralNotes)
      ? body.structuralNotes
          .filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
          .slice(0, 4)
          .map((s: string) => s.trim().slice(0, 240))
      : [];

    const rawCards: unknown[] = Array.isArray(body.cards) ? body.cards : [];
    const cards: ReadingCardInput[] = rawCards
      .slice(0, 3)
      .filter(
        (item): item is ReadingCardInput =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as ReadingCardInput).nameKr === 'string'
          )
      );

    if (cards.length === 0) {
      res.status(400).json({ error: '해설할 카드 정보가 비어 있습니다.' });
      return;
    }

    const prompt = buildReadingPrompt(
      spreadType,
      cards,
      concern,
      themeLabel,
      spreadLayoutLabel,
      structuralNotes
    );

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        system_instruction: YEOBAEK_SYSTEM_INSTRUCTION,
        generation_config: {
          thinking_level: 'medium',
        },
        store: false,
      });

      const reading = interaction.output_text?.trim();
      if (!reading) {
        res.status(502).json({
          error: '여백의 해설 문장을 생성하지 못했습니다. 잠시 후 다시 시도해 주세요.',
        });
        return;
      }

      res.json({ reading });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '알 수 없는 오류';
      const status =
        typeof err === 'object' &&
        err !== null &&
        'status' in err &&
        typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : 500;
      console.error('[yeobaek] /api/gemini/reading error:', err);
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error:
          status === 429
            ? '잠시 요청이 몰려 있습니다. 조금 뒤에 다시 여백 해설을 펼쳐 주세요.'
            : `Gemini 해설을 불러오는 중 오류가 발생했습니다: ${message}`,
      });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`[yeobaek-web] listening on http://0.0.0.0:${port}`);
  });
}

createServer().catch((err) => {
  console.error('[yeobaek-web] failed to start:', err);
  process.exit(1);
});
