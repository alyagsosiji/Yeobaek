"""
여백 (Yeobaek) — 봇주 전용 GitHub 버전 조회(!버전) 및 수동 업데이트(!여백) 모듈
모든 Git 명령은 비동기 서브프로세스로 안전하게 실행하며 .env 와 data/ 를 건드리지 않습니다.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any


async def _run_cmd(args: list[str], cwd: Path) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=str(cwd),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout_bytes, stderr_bytes = await proc.communicate()
    stdout = stdout_bytes.decode("utf-8", errors="replace").strip()
    stderr = stderr_bytes.decode("utf-8", errors="replace").strip()
    return proc.returncode or 0, stdout, stderr


def _sanitize_remote_url(raw: str) -> str:
    # 토큰이 포함된 HTTPS 원격 URL일 경우 민감 정보를 마스킹합니다.
    if "@" in raw and raw.startswith("https://"):
        after_at = raw.split("@", 1)[1]
        return f"https://{after_at}"
    return raw


async def get_version_report(repo_dir: Path) -> dict[str, Any]:
    code, inside, _ = await _run_cmd(["git", "rev-parse", "--is-inside-work-tree"], repo_dir)
    if code != 0 or inside != "true":
        return {"is_git_repo": False}

    _, branch, _ = await _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], repo_dir)
    _, remote_url_raw, _ = await _run_cmd(["git", "remote", "get-url", "origin"], repo_dir)
    remote_url = _sanitize_remote_url(remote_url_raw) if remote_url_raw else ""

    # 원격 최신 상태 및 태그 조회 (로컬 파일 변경 없음)
    fetch_ok = False
    if remote_url:
        f_code, _, _ = await _run_cmd(["git", "fetch", "origin", "--tags", "--prune"], repo_dir)
        fetch_ok = f_code == 0

    _, local_hash, _ = await _run_cmd(["git", "rev-parse", "--short", "HEAD"], repo_dir)
    _, local_subject, _ = await _run_cmd(["git", "log", "-1", "--format=%s"], repo_dir)
    _, local_date, _ = await _run_cmd(["git", "log", "-1", "--format=%cs"], repo_dir)
    _, current_tag, _ = await _run_cmd(["git", "describe", "--tags", "--exact-match"], repo_dir)
    _, dirty_out, _ = await _run_cmd(["git", "status", "--porcelain", "--untracked-files=no"], repo_dir)
    is_dirty = bool(dirty_out.strip())

    remote_ref = f"origin/{branch}"
    r_code, remote_hash, _ = await _run_cmd(["git", "rev-parse", "--short", remote_ref], repo_dir)
    has_remote_branch = r_code == 0 and bool(remote_hash)

    ahead = 0
    behind = 0
    pending_commits: list[str] = []

    if has_remote_branch:
        c_code, counts, _ = await _run_cmd(
            ["git", "rev-list", "--left-right", "--count", f"HEAD...{remote_ref}"],
            repo_dir,
        )
        if c_code == 0 and counts:
            parts = counts.split()
            if len(parts) == 2:
                ahead = int(parts[0])
                behind = int(parts[1])

        if behind > 0:
            _, pending_raw, _ = await _run_cmd(
                ["git", "log", f"HEAD..{remote_ref}", "--format=`%h` · %cs · %s", "-n", "5"],
                repo_dir,
            )
            if pending_raw:
                pending_commits = [f"· {line}" for line in pending_raw.splitlines()]

    # 반영된 GitHub 태그 목록(없으면 최근 커밋 버전 목록)
    _, tags_raw, _ = await _run_cmd(
        [
            "git",
            "tag",
            "--merged",
            "HEAD",
            "--sort=-creatordate",
            "--format=`%(refname:short)` · %(creatordate:short) · %(contents:subject)",
        ],
        repo_dir,
    )
    if tags_raw:
        applied_versions_title = "반영된 GitHub 버전 목록 (태그 기준)"
        applied_versions = [f"· {line}" for line in tags_raw.splitlines()[:7]]
    else:
        applied_versions_title = "반영된 GitHub 버전 목록 (최근 커밋 7건)"
        _, log_raw, _ = await _run_cmd(
            ["git", "log", "-n", "7", "--format=`%h` · %cs · %s"],
            repo_dir,
        )
        applied_versions = [f"· {line}" for line in log_raw.splitlines()] if log_raw else []

    if not remote_url or not fetch_ok or not has_remote_branch:
        sync_status = "no_remote"
        sync_label = "원격 GitHub 브랜치 정보를 확인하지 못했습니다 (원격 설정 확인 필요)"
    elif behind == 0 and ahead == 0 and not is_dirty:
        sync_status = "synced"
        sync_label = "동기화 완료 (GitHub 최신 버전 반영됨)"
    elif behind > 0 and ahead == 0:
        sync_status = "behind"
        sync_label = f"업데이트 가능 (GitHub보다 {behind}개 커밋 뒤처짐 · !여백 실행 가능)"
    else:
        sync_status = "diverged"
        dirty_hint = " · 수정된 추적 파일 있음" if is_dirty else ""
        sync_label = f"로컬 변경 감지 (앞섬 {ahead} / 뒤처짐 {behind}{dirty_hint})"

    return {
        "is_git_repo": True,
        "branch": branch,
        "remote_url": remote_url,
        "local_hash": local_hash,
        "local_subject": local_subject,
        "local_date": local_date,
        "current_tag": current_tag if current_tag else "",
        "remote_hash": remote_hash if has_remote_branch else "",
        "ahead": ahead,
        "behind": behind,
        "is_dirty": is_dirty,
        "sync_status": sync_status,
        "sync_label": sync_label,
        "applied_versions_title": applied_versions_title,
        "applied_versions": applied_versions,
        "pending_commits": pending_commits,
    }


async def perform_manual_update(
    repo_dir: Path,
    python_executable: str,
    force_pip: bool = False,
) -> dict[str, Any]:
    report = await get_version_report(repo_dir)
    if not report.get("is_git_repo"):
        return {
            "ok": False,
            "message": "현재 폴더가 Git 저장소가 아닙니다. GitHub 저장소에서 클론한 뒤 다시 시도해 주세요.",
        }

    if report["sync_status"] == "no_remote":
        return {
            "ok": False,
            "message": "원격 GitHub 저장소(origin)에 접근할 수 없습니다. 원격 주소와 네트워크를 확인해 주세요.",
        }

    if report["is_dirty"]:
        return {
            "ok": False,
            "message": "로컬에서 직접 수정된 추적 파일이 있어 안전을 위해 중단했습니다. 서버에서 `git status`를 확인해 주세요.",
        }

    req_file = repo_dir / "requirements.txt"

    if report["behind"] == 0:
        ver_label = report["current_tag"] or report["local_hash"]
        if force_pip and req_file.exists():
            pip_code, _, pip_err = await _run_cmd(
                [python_executable, "-m", "pip", "install", "--upgrade", "--quiet", "-r", str(req_file)],
                repo_dir,
            )
            if pip_code != 0:
                return {
                    "ok": False,
                    "message": f"누락 패키지 설치에 실패했습니다.\n```\n{pip_err[:500]}\n```",
                }
            return {
                "ok": True,
                "updated": True,
                "old_hash": report["local_hash"],
                "new_version": ver_label,
                "pulled_commits": ["· 누락된 필수 패키지(discord.py>=2.6.0, Pillow 등)를 자동 설치·업그레이드했습니다."],
                "pip_updated": True,
            }
        return {
            "ok": True,
            "updated": False,
            "new_version": ver_label,
        }

    old_hash = report["local_hash"]
    branch = report["branch"]
    pulled_commits = report["pending_commits"]

    # 하위 디렉터리(예: yeobaek-bot/requirements.txt)까지 포함해 변경 여부 확인
    _, diff_files, _ = await _run_cmd(
        ["git", "diff", "--name-only", f"HEAD..origin/{branch}"],
        repo_dir,
    )
    req_changed = any(Path(line.strip()).name == "requirements.txt" for line in diff_files.splitlines() if line.strip())

    pull_code, _, pull_err = await _run_cmd(
        ["git", "pull", "--ff-only", "origin", branch],
        repo_dir,
    )
    if pull_code != 0:
        return {
            "ok": False,
            "message": f"Fast-forward 병합에 실패했습니다.\n```\n{pull_err[:500]}\n```",
        }

    # 수동 업데이트 시 requirements.txt 가 있으면 항상 안전하게 동기화(하위 폴더 구조에서도 누락 방지)
    pip_updated = False
    if req_file.exists() and (req_changed or force_pip or True):
        pip_code, _, pip_err = await _run_cmd(
            [python_executable, "-m", "pip", "install", "--upgrade", "--quiet", "-r", str(req_file)],
            repo_dir,
        )
        if pip_code != 0:
            return {
                "ok": False,
                "message": f"코드는 받았으나 패키지 설치에 실패했습니다.\n```\n{pip_err[:500]}\n```",
            }
        pip_updated = True

    _, new_hash, _ = await _run_cmd(["git", "rev-parse", "--short", "HEAD"], repo_dir)
    _, new_tag, _ = await _run_cmd(["git", "describe", "--tags", "--exact-match"], repo_dir)
    new_version = f"{new_tag} ({new_hash})" if new_tag else new_hash

    return {
        "ok": True,
        "updated": True,
        "old_hash": old_hash,
        "new_version": new_version,
        "pulled_commits": pulled_commits,
        "pip_updated": pip_updated,
    }
