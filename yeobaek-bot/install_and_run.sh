#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 문학 타로 디스코드 봇 「여백」 — 우분투(Ubuntu) 24시간 자동 설치·구동 스크립트
#
# 기능:
#   1. python3, python3-venv, python3-pip, git 미설치 시 apt 로 자동 설치
#   2. 독립 가상환경(.venv) 자동 구성 및 requirements.txt 설치
#   3. 기존 .env 파일 보호 (절대 덮어쓰지 않음) 및 DISCORD_TOKEN 존재 여부 확인
#   4. 일반 우분투: systemd 서비스(yeobaek-bot.service)로 24시간 무중단 구동
#      컨테이너/WSL(systemd 미사용): nohup 백그라운드 자동 재시작 루프로 24시간 구동
#
# 사용법:
#   chmod +x install_and_run.sh
#   ./install_and_run.sh              # 자동 설치 + 24시간 상시 구동
#   ./install_and_run.sh --foreground # 자동 설치 + 터미널 포그라운드 실행
#   ./install_and_run.sh --status     # 24시간 구동 상태 확인
#   ./install_and_run.sh --logs       # 실시간 봇 로그 보기
#   ./install_and_run.sh --uninstall  # 24시간 구동 중지 및 해제 (.env·데이터 유지)
# ==============================================================================

BOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="yeobaek-bot"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
VENV_DIR="${BOT_DIR}/.venv"
DATA_DIR="${BOT_DIR}/data"
LOG_FILE="${DATA_DIR}/yeobaek.log"
PID_FILE="${DATA_DIR}/yeobaek.pid"
MODE="${1:-service}"

if [[ "${EUID}" -eq 0 ]]; then
  SUDO=""
  RUN_USER="${SUDO_USER:-root}"
else
  SUDO="sudo"
  RUN_USER="$(id -un)"
fi

log() {
  printf "\n[여백 설치기] %s\n" "$1"
}

has_systemd() {
  command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]] && [[ "$(ps -p 1 -o comm= 2>/dev/null || true)" == "systemd" ]]
}

stop_background_bot() {
  if [[ -f "${PID_FILE}" ]]; then
    local old_pid
    old_pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
    if [[ -n "${old_pid}" ]] && kill -0 "${old_pid}" 2>/dev/null; then
      kill -- -"${old_pid}" 2>/dev/null || kill "${old_pid}" 2>/dev/null || true
      sleep 1
    fi
    rm -f "${PID_FILE}"
  fi
  pkill -f "${VENV_DIR}/bin/python ${BOT_DIR}/bot.py" 2>/dev/null || true
}

start_background_watchdog() {
  mkdir -p "${DATA_DIR}"
  stop_background_bot

  cat > "${DATA_DIR}/watchdog.sh" <<EOF
#!/usr/bin/env bash
cd "${BOT_DIR}"
while true; do
  PYTHONUNBUFFERED=1 YEOBAEK_WATCHDOG=1 "${VENV_DIR}/bin/python" "${BOT_DIR}/bot.py"
  EXIT_CODE=$?
  echo "[여백] 봇이 종료되었습니다(코드 ${EXIT_CODE}). 5초 후 자동으로 다시 시작합니다..."
  sleep 5
done
EOF
  chmod +x "${DATA_DIR}/watchdog.sh"

  setsid nohup "${DATA_DIR}/watchdog.sh" >> "${LOG_FILE}" 2>&1 < /dev/null &
  echo $! > "${PID_FILE}"
  sleep 1
}

case "${MODE}" in
  --status)
    if has_systemd; then
      ${SUDO} systemctl status "${SERVICE_NAME}" --no-pager || true
    elif [[ -f "${PID_FILE}" ]] && kill -0 "$(cat "${PID_FILE}")" 2>/dev/null; then
      echo "[여백] 백그라운드 24시간 구동 중 (PID: $(cat "${PID_FILE}"))"
      tail -n 10 "${LOG_FILE}" 2>/dev/null || true
    else
      echo "[여백] 현재 실행 중인 백그라운드 프로세스가 없습니다."
    fi
    exit 0
    ;;
  --logs)
    if has_systemd; then
      ${SUDO} journalctl -u "${SERVICE_NAME}" -f -n 50
    else
      mkdir -p "${DATA_DIR}"
      touch "${LOG_FILE}"
      tail -f -n 50 "${LOG_FILE}"
    fi
    exit 0
    ;;
  --uninstall)
    log "24시간 구동을 중지하고 해제합니다. (.env 와 data/ DB는 유지됩니다)"
    if has_systemd; then
      ${SUDO} systemctl disable --now "${SERVICE_NAME}" 2>/dev/null || true
      ${SUDO} rm -f "${SERVICE_FILE}"
      ${SUDO} systemctl daemon-reload
    fi
    stop_background_bot
    log "중지 및 해제가 완료되었습니다."
    exit 0
    ;;
esac

# 1. 우분투 필수 패키지(Python 3, venv, pip, git) 자동 점검 및 설치
NEED_APT_INSTALL=()

if ! command -v python3 >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3")
fi

if ! command -v git >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("git")
fi

if ! python3 -m pip --version >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3-pip")
fi

if ! python3 -c "import venv, ensurepip" >/dev/null 2>&1; then
  NEED_APT_INSTALL+=("python3-venv")
fi

if [[ ! -f /usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf ]] && [[ ! -f /usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc ]]; then
  NEED_APT_INSTALL+=("fonts-nanum")
fi

if [[ ${#NEED_APT_INSTALL[@]} -gt 0 ]]; then
  if command -v apt-get >/dev/null 2>&1; then
    log "누락된 시스템 패키지를 자동으로 설치합니다: ${NEED_APT_INSTALL[*]}"
    ${SUDO} apt-get update -y
    ${SUDO} apt-get install -y "${NEED_APT_INSTALL[@]}"
  else
    echo "[오류] apt-get 을 찾을 수 없습니다. Ubuntu/Debian 환경에서 실행해 주세요."
    exit 1
  fi
else
  log "필수 패키지(python3, venv, pip, git)가 모두 준비되어 있습니다."
fi

# 2. 기존 .env 파일 검증 (기존 .env 는 절대 수정·덮어쓰지 않습니다)
if [[ ! -f "${BOT_DIR}/.env" ]]; then
  echo ""
  echo "[안내] ${BOT_DIR}/.env 파일이 현재 폴더에 없습니다."
  echo "기존에 준비해 두신 .env 파일을 이 폴더(${BOT_DIR})에 두고 다시 실행해 주세요."
  echo "필수 항목 예시: DISCORD_TOKEN=여기에_디스코드_봇_토큰"
  exit 1
fi

if ! grep -Eq '^[[:space:]]*DISCORD_TOKEN[[:space:]]*=[[:space:]]*.+' "${BOT_DIR}/.env"; then
  echo ""
  echo "[안내] .env 파일은 있지만 DISCORD_TOKEN 값이 비어 있습니다."
  echo ".env 파일에 DISCORD_TOKEN=발급받은토큰 이 올바르게 들어 있는지 확인해 주세요."
  exit 1
fi

# 3. 독립 가상환경(.venv) 생성 및 Python 의존성 설치
if [[ ! -d "${VENV_DIR}" ]]; then
  log "Python 가상환경(.venv)을 생성합니다..."
  python3 -m venv "${VENV_DIR}"
fi

log "필요한 Python 라이브러리를 설치·동기화합니다..."
"${VENV_DIR}/bin/python" -m pip install --upgrade pip
"${VENV_DIR}/bin/pip" install --upgrade -r "${BOT_DIR}/requirements.txt"

mkdir -p "${DATA_DIR}"

# 4. 포그라운드 실행 모드 분기
if [[ "${MODE}" == "--foreground" ]]; then
  log "포그라운드 모드로 타로 봇 「여백」을 실행합니다. (종료: Ctrl+C)"
  exec "${VENV_DIR}/bin/python" "${BOT_DIR}/bot.py"
fi

# 5. systemd 지원 여부에 따라 24시간 구동 방식 자동 선택
if has_systemd; then
  log "24시간 상시 구동 systemd 서비스(${SERVICE_NAME})를 등록합니다..."

  ${SUDO} tee "${SERVICE_FILE}" >/dev/null <<EOF
[Unit]
Description=Yeobaek Literary Tarot Discord Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${BOT_DIR}
ExecStart=${VENV_DIR}/bin/python ${BOT_DIR}/bot.py
Restart=always
RestartSec=5
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=multi-user.target
EOF

  ${SUDO} systemctl daemon-reload
  ${SUDO} systemctl enable "${SERVICE_NAME}"
  ${SUDO} systemctl restart "${SERVICE_NAME}"
  log "설치 및 systemd 24시간 상시 구동이 완료되었습니다!"
else
  log "이 환경은 systemd(PID 1)를 쓰지 않는 컨테이너/WSL 환경입니다."
  log "자동 재시작 백그라운드 모드(nohup)로 24시간 구동을 시작합니다..."
  start_background_watchdog
  log "백그라운드 24시간 구동이 시작되었습니다! (로그: ${LOG_FILE})"
fi

echo "  · 상태 확인 : ./install_and_run.sh --status"
echo "  · 로그 보기 : ./install_and_run.sh --logs"
echo "  · 구동 중지 : ./install_and_run.sh --uninstall"
echo "  · 수동 갱신 : 디스코드에서 봇주가 !버전 또는 !여백 입력"
