import type { TarotCard } from '../data/tarotTypes';

interface TarotCardArtProps {
  card: TarotCard;
  isReversed: boolean;
  positionLabel?: string;
  compact?: boolean;
}

export function TarotCardArt({
  card,
  isReversed,
  positionLabel,
  compact = false,
}: TarotCardArtProps) {
  const accent = isReversed ? '#78350F' : '#14532D';
  const secondary = '#A68A64';
  const copy = isReversed ? card.reversed : card.upright;

  return (
    <figure className={`flex flex-col items-center ${compact ? 'w-full max-w-[200px]' : 'w-full max-w-[240px]'}`}>
      <div className="w-full aspect-[9/14] rounded-md overflow-hidden border border-[#D6CEBE] bg-[#FBF7EE] shadow-xs">
        <svg
          viewBox="0 0 360 560"
          role="img"
          aria-label={`${card.nameKr} (${isReversed ? '역방향' : '정방향'}) 카드 이미지`}
          className="w-full h-full block"
        >
          {/* Archival paper background */}
          <rect x="0" y="0" width="360" height="560" fill="#FBF7EE" />
          {/* Outer and inner hairline frames */}
          <rect x="16" y="16" width="328" height="528" rx="4" fill="none" stroke={accent} strokeWidth="1.5" />
          <rect x="24" y="24" width="312" height="512" rx="2" fill="none" stroke={secondary} strokeWidth="0.9" />

          {/* Corner accents */}
          <circle cx="24" cy="24" r="3" fill={accent} />
          <circle cx="336" cy="24" r="3" fill={accent} />
          <circle cx="24" cy="536" r="3" fill={accent} />
          <circle cx="336" cy="536" r="3" fill={accent} />

          {/* Top Roman numeral & orientation */}
          <text
            x="180"
            y="62"
            textAnchor="middle"
            fill={accent}
            fontFamily="Cormorant Garamond, Georgia, serif"
            fontSize="24"
            fontWeight="600"
            letterSpacing="3"
          >
            {card.numeral}
          </text>
          <text
            x="180"
            y="84"
            textAnchor="middle"
            fill="#6B655E"
            fontFamily="Plus Jakarta Sans, Noto Sans KR, sans-serif"
            fontSize="11"
            letterSpacing="1.5"
          >
            {positionLabel ? `${positionLabel} · ` : ''}
            {isReversed ? '역방향 (REVERSED)' : '정방향 (UPRIGHT)'}
          </text>

          {/* Center Emblem (rotates 180deg when reversed) */}
          <g transform={isReversed ? 'rotate(180 180 250)' : undefined}>
            <circle cx="180" cy="250" r="108" fill="none" stroke="#E5DFD5" strokeWidth="1.2" />
            <circle
              cx="180"
              cy="250"
              r="92"
              fill="none"
              stroke={secondary}
              strokeWidth="0.9"
              strokeDasharray="3 5"
            />

            {card.arcana === 'major' && (
              <g stroke={accent} strokeWidth="1.8" fill="none">
                {/* Crescent moon */}
                <path d="M 192 178 A 32 32 0 1 0 192 232 A 24 24 0 1 1 192 178 Z" fill={accent} fillOpacity="0.1" />
                {/* Open literary book */}
                <path d="M 118 272 Q 149 258 180 272 Q 211 258 242 272 L 242 318 Q 211 304 180 318 Q 149 304 118 318 Z" />
                <line x1="180" y1="272" x2="180" y2="318" />
                {/* Starburst rays */}
                <line x1="180" y1="238" x2="180" y2="256" stroke={secondary} />
                <line x1="158" y1="244" x2="167" y2="258" stroke={secondary} />
                <line x1="202" y1="244" x2="193" y2="258" stroke={secondary} />
              </g>
            )}

            {card.arcana === 'wands' && (
              <g stroke={accent} strokeWidth="1.8" fill="none">
                {/* Botanical wand staff & spark */}
                <line x1="180" y1="168" x2="180" y2="334" strokeWidth="2.4" />
                <path d="M 180 184 C 166 170 166 154 180 144 C 194 154 194 170 180 184 Z" fill={secondary} fillOpacity="0.22" />
                <path d="M 180 232 C 154 226 146 212 142 198 C 158 202 172 212 180 232 Z" />
                <path d="M 180 258 C 206 252 214 238 218 224 C 202 228 188 238 180 258 Z" />
                <path d="M 180 292 C 158 288 150 278 148 266 C 162 270 172 278 180 292 Z" />
                <polygon points="180,192 224,250 180,308 136,250" stroke={secondary} strokeWidth="1" />
              </g>
            )}

            {card.arcana === 'cups' && (
              <g stroke={accent} strokeWidth="1.8" fill="none">
                {/* Chalice & water ripples */}
                <path d="M 136 196 L 224 196 C 222 244 202 268 180 268 C 158 268 138 244 136 196 Z" fill={accent} fillOpacity="0.08" />
                <line x1="180" y1="268" x2="180" y2="314" strokeWidth="2.2" />
                <path d="M 148 318 Q 180 308 212 318" strokeWidth="2.2" />
                <path d="M 148 176 Q 164 168 180 176 T 212 176" stroke={secondary} />
                <path d="M 136 332 Q 158 326 180 332 T 224 332" stroke={secondary} />
              </g>
            )}

            {card.arcana === 'swords' && (
              <g stroke={accent} strokeWidth="1.8" fill="none">
                {/* Minimalist upright blade & wind arc */}
                <polygon points="180,158 189,182 186,290 174,290 171,182" fill={accent} fillOpacity="0.08" />
                <line x1="180" y1="164" x2="180" y2="290" stroke={secondary} strokeWidth="1" />
                <path d="M 142 290 Q 180 282 218 290" strokeWidth="2.4" />
                <line x1="180" y1="290" x2="180" y2="330" strokeWidth="2.4" />
                <circle cx="180" cy="336" r="6" />
                <path d="M 122 222 Q 180 202 238 222" stroke={secondary} strokeDasharray="4 4" />
                <path d="M 128 248 Q 180 264 232 248" stroke={secondary} strokeDasharray="4 4" />
              </g>
            )}

            {card.arcana === 'pentacles' && (
              <g stroke={accent} strokeWidth="1.8" fill="none">
                {/* Coin disk & inscribed five-point star */}
                <circle cx="180" cy="250" r="68" fill={accent} fillOpacity="0.07" />
                <circle cx="180" cy="250" r="58" stroke={secondary} strokeWidth="1" />
                <polygon
                  points="180,192 214,297 125,232 235,232 146,297"
                  stroke={accent}
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
                <circle cx="180" cy="250" r="6" fill={secondary} stroke="none" />
              </g>
            )}
          </g>

          {/* Divider hairline */}
          <line x1="68" y1="398" x2="292" y2="398" stroke="#D6CEBE" strokeWidth="1" />

          {/* Korean & English Card Name */}
          <text
            x="180"
            y="442"
            textAnchor="middle"
            fill="#1C1917"
            fontFamily="Gowun Batang, Noto Serif KR, serif"
            fontSize="24"
            fontWeight="700"
          >
            {card.nameKr}
          </text>
          <text
            x="180"
            y="468"
            textAnchor="middle"
            fill="#6B655E"
            fontFamily="Cormorant Garamond, Georgia, serif"
            fontStyle="italic"
            fontSize="16"
          >
            {card.nameEn}
          </text>
          <text
            x="180"
            y="506"
            textAnchor="middle"
            fill="#6B655E"
            fontFamily="Plus Jakarta Sans, Noto Sans KR, sans-serif"
            fontSize="11"
          >
            {copy.keywords.join(' · ')}
          </text>
        </svg>
      </div>
      {positionLabel && (
        <figcaption className="text-[11px] text-[#6B655E] mt-2 text-center">
          {positionLabel} · {card.nameKr} ({isReversed ? '역방향' : '정방향'})
        </figcaption>
      )}
    </figure>
  );
}
