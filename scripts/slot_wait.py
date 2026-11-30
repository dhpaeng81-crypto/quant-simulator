"""정해진 시각까지 대기 (이어달리기).

GitHub 예약 실행은 몇 시간씩 늦거나 아예 오지 않는 일이 있어(2026-12-01: 장전 예약 5개 모두 안 옴,
16:40 예약은 13시간 늦음), 실행이 끝날 때 다음 대기 실행을 스스로 겁니다(workflow_dispatch는 보통 몇 초 안에 시작).
한 번에 최대 5시간 40분 기다리고, 그래도 시각이 안 됐으면 다음 대기 실행에 넘깁니다.
예약 실행은 사슬이 끊겼을 때 다시 잇는 예비용입니다.

정해진 시각(평일, KST): 08:05 장 시작 전 전망, 16:40 장 마감 후 갱신

출력(GITHUB_OUTPUT): go=true|false (수집·배포할지)
- 수동 실행·코드 반영(push)이면 바로 진행
- 가장 최근 정해진 시각 이후 배포가 없으면 바로 진행 (놓친 실행 따라잡기)
- NOT_BEFORE(유닉스 초)가 있으면 그때까지 먼저 기다림 (수집 실패 뒤 30분 간격 재시도)
- 다음 정해진 시각까지 5시간 40분 이내면 그때까지 기다린 뒤 진행
- 그보다 멀면 5시간 40분 기다리고 진행하지 않음 (다음 대기 실행이 이어 받음)
"""

import datetime as dt
import json
import os
import sys
import time
import urllib.request

KST = dt.timezone(dt.timedelta(hours=9))
MAX_WAIT = 5 * 3600 + 40 * 60  # GitHub 작업 최대 6시간 안에서 여유를 둠
SLOTS = [(8, 5), (16, 40)]


def slots_around(now: dt.datetime) -> tuple[dt.datetime, dt.datetime]:
    """now 이전(같은 시각 포함) 마지막 정해진 시각과, now 이후 첫 정해진 시각"""
    days = [now.date() + dt.timedelta(days=d) for d in range(-4, 5)]
    ts = sorted(
        dt.datetime(d.year, d.month, d.day, h, m, tzinfo=KST) for d in days if d.weekday() < 5 for h, m in SLOTS
    )
    prev = max(t for t in ts if t <= now)
    nxt = min(t for t in ts if t > now)
    return prev, nxt


def decide(now: dt.datetime, deployed_at: dt.datetime | None, manual: bool = False) -> tuple[float, bool]:
    """(기다릴 초, 기다린 뒤 수집·배포할지)"""
    if manual:
        return 0.0, True
    prev, nxt = slots_around(now)
    # 사이트를 못 읽으면(None) 따라잡기는 하지 않음: 사슬이 몇 분마다 수집을 반복하지 않게
    if deployed_at is not None and deployed_at < prev:
        return 0.0, True
    wait = (nxt - now).total_seconds()
    if wait <= MAX_WAIT:
        return wait, True
    return float(MAX_WAIT), False


def deployed_at() -> dt.datetime | None:
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if "/" not in repo:
        return None
    owner, name = repo.split("/", 1)
    url = f"https://{owner.lower()}.github.io/{name}/data/index.json?t={int(time.time())}"
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            iso = json.load(r)["generatedAt"]
        return dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(KST)
    except Exception as e:  # 사이트를 못 읽으면 중복 확인 없이 진행
        print(f"배포된 데이터 확인 실패: {e}")
        return None


def main() -> None:
    manual = os.environ.get("MANUAL") == "true"
    hold = min(float(os.environ.get("NOT_BEFORE") or 0) - time.time(), 3600.0)
    if hold > 0:
        print(f"재시도 간격: {hold / 60:.0f}분 기다림")
        time.sleep(hold)
    now = dt.datetime.now(KST)
    wait, go = decide(now, deployed_at(), manual)
    budget = MAX_WAIT - max(0.0, hold)  # 작업 시간 제한(6시간) 안에 끝나도록
    if wait > budget:
        wait, go = budget, False
    print(f"지금 {now:%m/%d %H:%M} KST · 대기 {wait / 60:.0f}분 · 그 뒤 진행 {go}")
    if wait > 0:
        time.sleep(wait + (5 if go else 0))
        if go:  # 기다리는 동안 다른 실행이 이미 배포했을 수 있음
            again, go = decide(dt.datetime.now(KST), deployed_at())
            go = go and again == 0
            print(f"대기 끝 · 진행 {go}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"go={'true' if go else 'false'}\n")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        k = lambda s: dt.datetime.fromisoformat(s).replace(tzinfo=KST)
        wed_close = k("2026-11-25T16:41")
        assert decide(k("2026-11-26T02:30"), wed_close) == ((5 * 60 + 35) * 60, True)  # 새벽 → 08:05까지 대기 후 진행
        assert decide(k("2026-11-25T20:20"), wed_close) == (MAX_WAIT, False)  # 너무 이름 → 대기만 하고 넘김
        assert decide(k("2026-11-26T13:15"), wed_close) == (0, True)  # 08:05를 놓침 → 바로 따라잡기
        assert decide(k("2026-11-26T08:30"), k("2026-11-26T08:07")) == (MAX_WAIT, False)  # 이미 배포됨, 16:40은 멂
        assert decide(k("2026-11-26T11:30"), k("2026-11-26T08:07")) == ((5 * 60 + 10) * 60, True)  # 16:40까지 대기
        assert decide(k("2026-11-26T16:45"), k("2026-11-26T08:07")) == (0, True)  # 16:40 놓침 → 바로
        assert decide(k("2026-12-01T05:29"), k("2026-11-30T08:09")) == (0, True)  # 12/1 사례: 16:40을 놓쳤으면 바로
        assert decide(k("2026-11-28T06:00"), k("2026-11-27T16:41")) == (MAX_WAIT, False)  # 토요일 → 월요일은 멂
        assert decide(k("2026-11-30T03:00"), k("2026-11-27T16:41")) == ((5 * 60 + 5) * 60, True)  # 월요일 새벽
        assert decide(k("2026-11-26T10:00"), k("2026-11-26T09:00"), manual=True) == (0, True)  # 수동 실행
        assert decide(k("2026-11-26T13:15"), None) == ((3 * 60 + 25) * 60, True)  # 사이트를 못 읽으면 따라잡지 않고 다음 시각까지
        print("self-test ok")
    else:
        main()
