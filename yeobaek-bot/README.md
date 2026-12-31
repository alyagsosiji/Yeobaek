# 여백 (Yeobaek) — 문학 타로 디스코드 봇

> 오늘의 문장 사이에 조용히 끼워 두는 타로 카드, 여백입니다.  
> 거창한 예언 대신 지금 마음을 닮은 짧은 글귀와 질문 하나를 건넵니다.

## 주요 기능

- **78장 전체 문학 타로 덱 내장**: 메이저 아르카나 22장 + 마이너 아르카나 56장(완드·컵·소드·펜타클), 정방향·역방향 총 156개의 문학 글귀와 사색 질문
- **슬래시 명령어**
  - `/오늘의카드` — 하루 한 장, 오늘의 문장 (고정 일일 카드 / 새로 뽑기, 선택형 고민 맞춤 Gemini 문학 해설, 책갈피 저장)
  - `/세장뽑기` — 지난날과 오늘, 그리고 내일 (3장 흐름 스프레드, 선택형 고민 맞춤 / 깊은 흐름 Gemini 해설, 책갈피 저장)
  - `/타로사전` — 78장 서재 도감 검색 (카드 이름·영문·코드·키워드 자동완성, 정·역방향 문장·해설·활판 이미지)
  - `/출석` — 24절기 · 사계절 서재 출석 도장 (계절별 인장 7일 도장판 PNG 이미지, 연속·누적 출석, 서재 칭호, 오늘의 한마디)
  - `/내서재` — 나의 서재 요약표 (출석·책갈피·랭크·자주 마주친 아르카나 분포를 담은 고서 장서표 PNG 이미지)
  - `/랭크` — 나의 서재 랭크 카드 (프로필·권수·칭호·잉크 진행 바 PNG 이미지 및 서버 순위)
  - `/순위` — 이 서버의 서재 독자 순위표 (상위 10명)
  - `/책갈피` — 내가 모아 둔 카드와 한 줄 기록 (페이지 열람, 한 줄 수정, 삭제)
  - `/도움말` — 여백 명령어 및 이용 방법 안내 (Components V2 접기 포함)
- **봇주 전용 GitHub 수동 관리 명령어**
  - `!버전` — 현재 반영 버전, GitHub 원격 동기화 여부, 반영된 버전 목록, 미반영 커밋 및 24시간 가동 시간 확인
  - `!여백` — 봇주가 원할 때만 GitHub 최신 코드를 `git pull --ff-only` 로 반영하고 필요 시 패키지를 갱신한 뒤 자동 재기동
- **상태 메시지 자동 순환**: `조용히 책장을 넘기는 중` / `오늘의 여백을 펼치는 중`

## 시작 전 Discord 설정 (1분)

1. [Discord Developer Portal](https://discord.com/developers/applications) → 봇 선택 → **Bot** 메뉴 이동
2. **Privileged Gateway Intents** 에서 **Message Content Intent** 활성화 (`!버전`, `!여백` 인식에 필요)
3. 기존 `.env` 파일에 `DISCORD_TOKEN` 이 들어 있는지 확인 (선택적으로 `GEMINI_API_KEY=제미나이키`, `GEMINI_DAILY_LIMIT=8`, `OWNER_ID=봇주디스코드ID`, `GUILD_ID=테스트서버ID` 추가 가능)

## 우분투(Ubuntu) 24시간 원클릭 설치 및 구동

기존 `.env` 파일이 있는 폴더에 봇 파일들을 두고 아래 두 줄만 실행하세요.  
Python 3, `venv`, `pip`, `git` 이 없으면 자동으로 설치하고 `systemd` 24시간 서비스까지 등록합니다.

```bash
chmod +x install_and_run.sh
./install_and_run.sh
```

### 자주 쓰는 관리 명령어

```bash
./install_and_run.sh --status      # 24시간 구동 상태 확인
./install_and_run.sh --logs        # 실시간 로그 확인
./install_and_run.sh --foreground  # 테스트용 터미널 직접 실행
./install_and_run.sh --uninstall   # 24시간 서비스 해제 (.env·책갈피 DB 유지)
```

## GitHub 수동 업데이트 연동 방법

우분투 서버에서 이 폴더를 본인 GitHub 저장소와 연결해 두면, 이후에는 SSH에 접속하지 않고도 디스코드에서 `!버전` 과 `!여백` 으로 직접 버전을 관리할 수 있습니다.

```bash
git init
git remote add origin https://github.com/아이디/저장소이름.git
git fetch origin
git checkout -f main
```

> `.gitignore` 에 `.env` 와 `data/` 가 포함되어 있어 `!여백` 을 실행해도 토큰과 이용자 책갈피 기록은 안전하게 보존됩니다.

## 정책 문서 (GitHub 게시용)

- [이용약관 (TERMS_OF_SERVICE.md)](./TERMS_OF_SERVICE.md)
- [개인정보처리방침 (PRIVACY_POLICY.md)](./PRIVACY_POLICY.md)
