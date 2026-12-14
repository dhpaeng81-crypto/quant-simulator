import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateRules, RULES, type DayPath, type MinuteBar } from "../shared/intraday";

// 09:00~15:30 분봉: 시가 100에서 시작해 path(분) 가격을 따름
function day(date: string, prevClose: number, path: (min: number) => number): DayPath {
  const bars: MinuteBar[] = [];
  for (let m = 0; m <= 390; m++) {
    const hh = 9 + Math.floor(m / 60);
    bars.push([hh * 100 + (m % 60), path(m), m]);
  }
  return { code: "000000", date, prevClose, open: path(0), close: path(390), bars };
}
const rule = (id: string) => RULES.find((r) => r.id === id)!;

test("갭 하락 규칙: 전일 종가보다 1% 넘게 낮을 때만", () => {
  assert.equal(rule("gapDown").trade(day("2026-11-02", 100.5, () => 100)), null);
  assert.deepEqual(rule("gapDown").trade(day("2026-11-02", 102, (m) => 100 + m / 390)), { entry: 100, exit: 101 });
});

test("익절·손절: 먼저 닿은 쪽에서 팔고, 안 닿으면 종가", () => {
  assert.equal(rule("tpsl").trade(day("d", 100, (m) => (m < 60 ? 100 + m / 20 : 97)))!.exit, 102); // +2% 먼저
  assert.equal(rule("tpsl").trade(day("d", 100, (m) => 100 - m / 20))!.exit, 98); // −2% 먼저
  assert.equal(rule("tpsl").trade(day("d", 100, () => 100.5))!.exit, 100.5);
});

test("30분 규칙은 09:30 전 가격만 보고 진입", () => {
  const d = day("d", 100, (m) => (m < 30 ? 100 + m / 10 : 90));
  assert.equal(rule("first30Up").trade(d)!.entry, 102.9); // 09:29 가격
  assert.equal(rule("first30Down").trade(d), null);
});

test("비용을 빼고 날짜별로 집계", () => {
  const r = evaluateRules([day("2026-11-02", 100, () => 100), day("2026-11-03", 100, () => 100)], 0.23);
  const oc = r.rules.find((x) => x.id === "openClose")!;
  assert.equal(r.days, 2);
  assert.equal(oc.trades, 2);
  assert.equal(oc.avgNet, -0.23);
  assert.equal(oc.winRate, 0);
});

test("사전 등록 규칙: 등록일 이전 날과 −3%보다 큰 갭은 제외", () => {
  const down = (date: string, prevClose: number) => day(date, prevClose, (m) => 100 + m / 390);
  const r = evaluateRules([down("2026-12-14", 102), down("2026-12-15", 102), down("2026-12-16", 104), down("2026-12-17", 100.5)]);
  const reg = r.rules.find((x) => x.id === "gapDownReg")!;
  assert.equal(reg.from, "2026-12-15");
  assert.equal(reg.evalDays, 3); // 12/15~12/17
  assert.equal(reg.trades, 1); // 12/15만 (12/16은 −3.8%, 12/17은 −0.5%)
  assert.equal(r.rules.find((x) => x.id === "gapDown")!.trades, 3); // 일반 규칙은 등록일과 무관
});
