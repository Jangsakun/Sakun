// 관리자 평가 표시 ○ △ ✕ — 직원 1명당 1개(2026-11-30). 당근 직원에게만 씁니다.
// DB: employees.admin_mark (supabase/migrations/20261130100000_employee_mark.sql)

export type EmployeeMark = "o" | "triangle" | "x";

export const EMPLOYEE_MARKS: readonly EmployeeMark[] = ["o", "triangle", "x"];

export function toEmployeeMark(value: unknown): EmployeeMark | null {
  return EMPLOYEE_MARKS.includes(value as EmployeeMark) ? (value as EmployeeMark) : null;
}

/** 누를 때마다 ○ → △ → ✕ → 없음 → ○ */
export function nextEmployeeMark(current: EmployeeMark | null): EmployeeMark | null {
  if (current === null) return "o";
  const index = EMPLOYEE_MARKS.indexOf(current);
  return index === EMPLOYEE_MARKS.length - 1 ? null : EMPLOYEE_MARKS[index + 1];
}

export const EMPLOYEE_MARK_LABEL: Record<EmployeeMark, string> = {
  o: "○",
  triangle: "△",
  x: "✕",
};
