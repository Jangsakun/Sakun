"use client";

import { CSSProperties, useCallback, useEffect, useState } from "react";
import {
  EMPLOYEE_MARK_LABEL,
  EmployeeMark,
  nextEmployeeMark,
  toEmployeeMark,
} from "@/app/lib/employeeMark";

// 관리자 평가 표시 ○ △ ✕ (2026-11-30). 스케줄 조회 탭·직원관리가 같은 값을 씁니다.

type Marks = Record<string, EmployeeMark>;

// 스케줄 조회 탭과 직원관리가 같은 값을 보도록 화면 안에서 한 곳에 둡니다.
let sharedMarks: Marks = {};
const listeners = new Set<(marks: Marks) => void>();

function setShared(next: Marks) {
  sharedMarks = next;
  listeners.forEach((listener) => listener(next));
}

async function loadShared() {
  try {
    const r = await fetch("/api/admin/employee-marks", { cache: "no-store" });
    const j = await r.json();
    if (!j.success) return;
    const next: Marks = {};
    for (const [id, value] of Object.entries(j.marks || {})) {
      const mark = toEmployeeMark(value);
      if (mark) next[id] = mark;
    }
    setShared(next);
  } catch {
    // 표시만 안 될 뿐 다른 기능에는 영향 없음
  }
}

/** 화면에서 쓰는 평가 표시 목록. 바꾸면 바로 저장합니다. */
export function useEmployeeMarks() {
  const [marks, setMarks] = useState<Marks>(sharedMarks);

  useEffect(() => {
    listeners.add(setMarks);
    loadShared();
    return () => {
      listeners.delete(setMarks);
    };
  }, []);

  const cycle = useCallback(async (employeeId: number | string) => {
    const key = String(employeeId);
    const after = nextEmployeeMark(sharedMarks[key] ?? null);
    const copy = { ...sharedMarks };
    if (after) copy[key] = after;
    else delete copy[key];
    setShared(copy);

    try {
      const r = await fetch("/api/admin/employee-marks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId: Number(employeeId), mark: after }),
      });
      const j = await r.json();
      if (!j.success) throw new Error(j.message);
    } catch (error) {
      alert(error instanceof Error && error.message ? error.message : "평가 표시를 저장하지 못했습니다.");
      await loadShared();
    }
  }, []);

  return { marks, cycle };
}

const COLORS: Record<EmployeeMark, [string, string]> = {
  o: ["#dcfce7", "#15803d"],
  triangle: ["#fef3c7", "#b45309"],
  x: ["#fee2e2", "#b91c1c"],
};

export function EmployeeMarkButton({
  mark,
  onClick,
  size = 24,
}: {
  mark: EmployeeMark | null;
  onClick: () => void;
  size?: number;
}) {
  const [bg, fg] = mark ? COLORS[mark] : ["#f9fafb", "#6b7280"];
  const style: CSSProperties = {
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: "999px",
    border: mark ? "none" : "1.5px dashed #9ca3af",
    backgroundColor: bg,
    color: fg,
    fontSize: `${Math.round(size * 0.55)}px`,
    fontWeight: 900,
    lineHeight: 1,
    padding: 0,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  };

  return (
    <button
      type="button"
      title="누를 때마다 ○ → △ → ✕ → 없음"
      aria-label={mark ? `평가 ${EMPLOYEE_MARK_LABEL[mark]}` : "평가 없음"}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      style={style}
    >
      {mark ? EMPLOYEE_MARK_LABEL[mark] : "+"}
    </button>
  );
}
