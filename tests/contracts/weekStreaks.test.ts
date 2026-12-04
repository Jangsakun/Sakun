// 1주 계약 연속 2주 이상 목록(주 단위, 2026-12-04). 실행: npx tsx --test tests/contracts/weekStreaks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { findWeekStreaks, isOngoingWeekStreak } from "../../app/lib/contracts/server";

const week = (start: string, end: string, status = "signed") => ({ employee_id: 293, employee_name: "이서정", kind: "week", status, start_date: start, end_date: end });
const weeks = [
  week("2026-10-24", "2026-10-24"),
  week("2026-10-27", "2026-10-30"),
  week("2026-11-02", "2026-11-06"),
  week("2026-11-07", "2026-11-07"),
  week("2026-11-09", "2026-11-13"),
];

test("계약 5건이 4주에 걸쳐 이어지면 4주 연속으로 나옴(같은 주 평일+토요일은 1주)", () => {
  assert.equal(findWeekStreaks(weeks).length, 1);
  assert.equal(findWeekStreaks(weeks)[0].count, 4);
});

test("토요일만 근무: 매주 토요일이 이어지면 나오고, 한 주 비면 끊김", () => {
  const sat = (d: string) => ({ ...week(d, d), employee_id: 335, employee_name: "최준일" });
  const streaks = findWeekStreaks([sat("2026-10-31"), sat("2026-11-07"), sat("2026-11-14"), sat("2026-11-21"), sat("2026-11-28")]);
  assert.equal(streaks.length, 1);
  assert.equal(streaks[0].count, 5);
  assert.equal(streaks[0].saturdayOnly, true);
  assert.equal(findWeekStreaks(weeks)[0].saturdayOnly, false); // 평일+토요일 섞이면 평일 근무

  // 10/31 다음이 11/21(2주 비움) → 끊김, 11/21~11/28 은 2주 연속
  const gap = findWeekStreaks([sat("2026-10-17"), sat("2026-10-31"), sat("2026-11-21"), sat("2026-11-28")]);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].from, "2026-11-21");
  assert.equal(gap[0].count, 2);
});

test("1주짜리 한 번만이면 안 나옴", () => {
  assert.equal(findWeekStreaks([week("2026-11-02", "2026-11-06")]).length, 0);
});

test("그 뒤 11개월 계약으로 전환했으면 목록에서 빠짐(이서정, 2026-11-23)", () => {
  const rows = [...weeks, { ...week("2026-11-16", "2027-10-15"), kind: "month11" }, week("2026-11-16", "2026-11-20", "void")];
  assert.equal(findWeekStreaks(rows).length, 0);
});

test("11개월 계약 뒤에 다시 1주 연속이 생기면 다시 나옴", () => {
  const later = [
    week("2027-11-01", "2027-11-05"),
    week("2027-11-08", "2027-11-12"),
    week("2027-11-15", "2027-11-19"),
    week("2027-11-22", "2027-11-26"),
  ];
  const rows = [...weeks, { ...week("2026-11-16", "2027-10-15"), kind: "month11" }, ...later];
  const streaks = findWeekStreaks(rows);
  assert.equal(streaks.length, 1);
  assert.equal(streaks[0].from, "2027-11-01");
});

test("최근 연속만: 이번 주·지난주에 끝난 연속만 남김", () => {
  const now = new Date("2026-12-04T03:00:00Z"); // 12/4(금) KST, 이번 주 월 11/30, 지난주 월 11/23
  assert.equal(isOngoingWeekStreak({ to: "2026-12-04" }, now), true);
  assert.equal(isOngoingWeekStreak({ to: "2026-11-28" }, now), true); // 지난주 토요일
  assert.equal(isOngoingWeekStreak({ to: "2026-11-23" }, now), true);
  assert.equal(isOngoingWeekStreak({ to: "2026-11-20" }, now), false);
});
