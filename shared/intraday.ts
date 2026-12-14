// 장중 매매 실험 (모델 성적표의 '실험 항목' 전용)
// 1) 당일 시가 → 종가 상승 확률의 사후 성적과, 확률 상위 종목을 시가에 사서 종가에 팔았을 때의 비용 뒤 수익
// 2) 분봉으로 시험하는 단순 장중 규칙들
// 둘 다 '이렇게 매매하면 된다'는 뜻이 아니라, 우위가 있는지 확인하는 시험입니다.

import { probability, type OosPrediction } from "./model";
import type { Calibration, IntradayExperiment, IntradayRules, Metrics, RuleResult } from "./types";

/** 가정한 왕복 비용 (%): 증권거래세 약 0.20% + 수수료 왕복 약 0.03%. 시가 체결 미끄러짐은 제외 */
export const ROUND_TRIP_COST = 0.23;
/** 사전 등록 규칙의 평가 시작일 */
export const PREREG_FROM = "2026-12-15";
/** 장중 규칙을 판단하기 위한 최소 거래일 수 (약 2개월) */
export const RULE_DAYS_NEEDED = 40;

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
function tStat(v: number[]): number | null {
  if (v.length < 5) return null;
  const mu = mean(v);
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / (v.length - 1));
  return sd > 0 ? r2(mu / (sd / Math.sqrt(v.length))) : null;
}

/** 시가→종가 사후 예측(뒤 절반)과 그 보정으로 실험 결과 요약 */
export function summarizeIntraday(preds: OosPrediction[], cal: Calibration | null, metrics: Metrics | null, k = 5, cost = ROUND_TRIP_COST): IntradayExperiment {
  const byDay = new Map<string, OosPrediction[]>();
  for (const p of preds) byDay.set(p.date, [...(byDay.get(p.date) ?? []), p]);
  const net: number[] = [];
  const vsAll: number[] = [];
  for (const arr of byDay.values()) {
    if (arr.length < k * 2) continue;
    const avg = mean(arr.map((p) => p.actual));
    const pick = [...arr].sort((a, b) => b.expected / (b.sigma || 1) - a.expected / (a.sigma || 1)).slice(0, k);
    const r = mean(pick.map((p) => p.actual));
    net.push(r - cost);
    vsAll.push(r - avg);
  }
  const ps = preds.map((p) => probability(p.expected, p.sigma, cal).pUp);
  return {
    metrics,
    cost,
    allAvgNet: preds.length ? r3(mean(preds.map((p) => p.actual)) - cost) : 0,
    topK: {
      k,
      days: net.length,
      avgNet: net.length ? r3(mean(net)) : 0,
      t: tStat(net),
      vsAll: vsAll.length ? r3(mean(vsAll)) : 0,
      tVsAll: tStat(vsAll),
      winDays: net.filter((x) => x > 0).length,
    },
    share55: ps.length ? r2((ps.filter((p) => p >= 0.55).length / ps.length) * 100) : 0,
  };
}

/** [시각 hhmm, 가격, 누적거래량] — 정규장 09:00~15:30만 씀 */
export type MinuteBar = [number, number, number];
export interface DayPath {
  code: string;
  date: string;
  prevClose: number; // 전일 종가 (일봉)
  open: number; // 당일 시가 (일봉)
  close: number; // 당일 종가 (일봉)
  bars: MinuteBar[];
}

type Trade = { entry: number; exit: number } | null;
/** hhmm 이하에서 마지막 분봉 가격 */
const priceAt = (bars: MinuteBar[], hhmm: number) => {
  let v: number | null = null;
  for (const b of bars) if (b[0] <= hhmm) v = b[1];
  return v;
};

export const RULES: Array<{ id: string; name: string; description: string; from?: string; trade: (d: DayPath) => Trade }> = [
  {
    id: "openClose",
    name: "시가 매수 → 종가 매도",
    description: "모든 종목, 매일 (비교 기준)",
    trade: (d) => ({ entry: d.open, exit: d.close }),
  },
  {
    id: "gapDown",
    name: "갭 하락 되돌림",
    description: "전일 종가보다 1% 넘게 낮게 시작하면 시가 매수 → 종가 매도",
    trade: (d) => (d.open < d.prevClose * 0.99 ? { entry: d.open, exit: d.close } : null),
  },
  {
    id: "gapUp",
    name: "갭 상승 추격",
    description: "전일 종가보다 1% 넘게 높게 시작하면 시가 매수 → 종가 매도",
    trade: (d) => (d.open > d.prevClose * 1.01 ? { entry: d.open, exit: d.close } : null),
  },
  {
    id: "first30Up",
    name: "첫 30분 상승 추종",
    description: "09:30 가격이 시가보다 높으면 09:30 매수 → 종가 매도",
    trade: (d) => {
      const p = priceAt(d.bars, 929); // 09:29분 봉이 끝난 시각(≈09:30) 가격
      return p && p > d.open ? { entry: p, exit: d.close } : null;
    },
  },
  {
    id: "first30Down",
    name: "첫 30분 하락 되돌림",
    description: "09:30 가격이 시가보다 낮으면 09:30 매수 → 종가 매도",
    trade: (d) => {
      const p = priceAt(d.bars, 929); // 09:29분 봉이 끝난 시각(≈09:30) 가격
      return p && p < d.open ? { entry: p, exit: d.close } : null;
    },
  },
  {
    id: "orb",
    name: "30분 고점 돌파",
    description: "09:00~09:29 최고가를 그 뒤 처음 넘는 분에 매수 → 종가 매도",
    trade: (d) => {
      const early = d.bars.filter((b) => b[0] < 930);
      if (!early.length) return null;
      const hi = Math.max(...early.map((b) => b[1]));
      const hit = d.bars.find((b) => b[0] >= 930 && b[0] < 1500 && b[1] > hi);
      return hit ? { entry: hit[1], exit: d.close } : null;
    },
  },
  {
    id: "tpsl",
    name: "시가 매수, +2% 익절 / −2% 손절",
    description: "시가 매수 후 분봉 가격이 +2%나 −2%에 먼저 닿으면 그 가격에 매도, 아니면 종가 매도",
    trade: (d) => {
      for (const b of d.bars) {
        if (b[0] <= 900) continue;
        if (b[1] >= d.open * 1.02 || b[1] <= d.open * 0.98) return { entry: d.open, exit: b[1] };
      }
      return { entry: d.open, exit: d.close };
    },
  },
  // ── 사전 등록 규칙 (2026-12-14 고정) ──
  // 처음 19거래일에서 '갭 하락 되돌림'만 t ≈ 2가 나왔지만, 규칙 7개를 함께 본 결과라 우연일 수 있음.
  // 조건을 지금 고정하고 등록 이후 새로 쌓이는 날로만 평가한다. 이후 결과를 보고 조건을 바꾸지 않는다.
  {
    id: "gapDownReg",
    name: "갭 하락 되돌림 (사전 등록)",
    description: "전일 종가 대비 −3%~−1%로 시작하면 시가 매수 → 종가 매도. 12/15 이후 데이터로만 평가",
    from: PREREG_FROM,
    trade: (d) => (d.open < d.prevClose * 0.99 && d.open >= d.prevClose * 0.97 ? { entry: d.open, exit: d.close } : null),
  },
  {
    id: "gapDownReg904",
    name: "갭 하락 되돌림 (사전 등록, 09:04 진입)",
    description: "위와 같되 시가 대신 09:04 가격에 매수 (시가 체결을 못 했을 때의 현실 점검)",
    from: PREREG_FROM,
    trade: (d) => {
      if (!(d.open < d.prevClose * 0.99 && d.open >= d.prevClose * 0.97)) return null;
      const p = priceAt(d.bars, 904);
      return p ? { entry: p, exit: d.close } : null;
    },
  },
];

/** 규칙별 비용 뒤 성적 */
export function evaluateRules(days: DayPath[], cost = ROUND_TRIP_COST): IntradayRules {
  const dates = [...new Set(days.map((d) => d.date))].sort();
  const rules: RuleResult[] = RULES.map((rule) => {
    const byDay = new Map<string, number[]>();
    let wins = 0;
    let n = 0;
    for (const d of days) {
      if (rule.from && d.date < rule.from) continue;
      const t = rule.trade(d);
      if (!t || !(t.entry > 0)) continue;
      const r = (t.exit / t.entry - 1) * 100 - cost;
      byDay.set(d.date, [...(byDay.get(d.date) ?? []), r]);
      n++;
      if (r > 0) wins++;
    }
    const all = [...byDay.values()].flat();
    const daily = [...byDay.values()].map(mean);
    return {
      id: rule.id,
      name: rule.name,
      description: rule.description,
      trades: n,
      days: byDay.size,
      avgNet: n ? r3(mean(all)) : null,
      t: tStat(daily),
      winRate: n ? r2((wins / n) * 100) : null,
      from: rule.from ?? null,
      evalDays: rule.from ? dates.filter((x) => x >= rule.from!).length : dates.length,
    };
  });
  return { days: dates.length, needed: RULE_DAYS_NEEDED, firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null, cost, rules };
}
