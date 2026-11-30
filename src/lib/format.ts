export const won = (v: number) => `${Math.round(v).toLocaleString("ko-KR")}원`;
export const signed = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
export const pct = (v: number, digits = 2) => `${signed(v, digits)}%`;
export const prob = (p: number) => `${(p * 100).toFixed(1)}%`;

/** 한국식: 상승 빨강, 하락 파랑 */
export const toneText = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-slate-600");
export const toneProb = (p: number) => (p > 0.5 ? "text-up" : p < 0.5 ? "text-down" : "text-slate-600");

export function timeAgo(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 60000;
  if (diff < 1) return "방금";
  if (diff < 60) return `${Math.round(diff)}분 전`;
  if (diff < 60 * 24) return `${Math.round(diff / 60)}시간 전`;
  return new Date(iso).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
}

export const shortDate = (ymd: string) => {
  const [, m, d] = ymd.split("-");
  return `${Number(m)}/${Number(d)}`;
};

export const dateTimeKo = (iso: string) =>
  new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 상승 확률을 말로 */
export function probWords(p: number): string {
  if (p >= 0.6) return "상승 쪽으로 기움";
  if (p >= 0.53) return "약간 상승 쪽";
  if (p > 0.47) return "방향 판단 어려움";
  if (p > 0.4) return "약간 하락 쪽";
  return "하락 쪽으로 기움";
}

/** 다음 자동 갱신 시각 (평일 08:05 장전, 16:40 장 마감 후 KST). 16:40은 GitHub 사정으로 늦어질 수 있음 */
export function nextUpdateLabel(now = new Date()): string {
  const KST = 9 * 60 * 60 * 1000;
  const k = new Date(now.getTime() + KST); // UTC 필드로 KST 시각을 읽음
  const slots = [
    [8, 5],
    [16, 40],
  ];
  for (let add = 0; add < 8; add++) {
    const d = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + add));
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    for (const [h, m] of slots) {
      const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m);
      if (t > k.getTime()) {
        const day = add === 0 ? "오늘" : add === 1 ? "내일" : ["일", "월", "화", "수", "목", "금", "토"][wd] + "요일";
        return `${day} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      }
    }
  }
  return "";
}

/** 전망이 언제 만들어졌는지 (한국 시각). 08시 전 새벽 실행은 장 시작 직전 선물(06→08시)이 다 반영되지 않음 */
export function forecastTiming(generatedAt: string, targetDate: string | undefined): "preopen" | "early" | "late" | "previous" {
  const k = new Date(new Date(generatedAt).getTime() + 9 * 3600_000);
  const day = k.toISOString().slice(0, 10);
  if (!targetDate || day < targetDate) return "previous";
  const h = k.getUTCHours();
  return h < 8 ? "early" : h < 9 ? "preopen" : "late";
}
