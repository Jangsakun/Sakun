import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRequestMeta } from "@/app/lib/attendanceAudit";

// 서버 전용. 근로계약서 API 가 공통으로 쓰는 것들.

export const CONTRACT_BUCKET = "employment-contracts";
/** 서명본 PDF 열람 링크 유효시간(초). 짧게 둡니다. */
export const SIGNED_URL_SECONDS = 60;

export function isAdminRequest(request: Request) {
  const cookie = request.headers.get("cookie") || "";

  return /(?:^|;\s*)admin_auth=ok(?:;|$)/.test(cookie);
}

export function serviceClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) return null;

  return createClient(url, key);
}

export type ContractEventType =
  | "created"
  | "page_opened"
  | "input_started"
  | "preview_read_to_end"
  | "warning_acknowledged"
  | "sign_rejected"
  | "signed"
  | "pdf_downloaded"
  | "voided"
  | "ended"
  | "sms_queued"
  | "sms_queue_failed"
  | "link_verify_failed"
  | "link_locked"
  | "link_downloaded"
  | "field_converted"
  | "field_pin_failed";

/**
 * 증거 기록을 남깁니다. 주민번호(원본·가린 값 모두)를 detail 에 넣지 마세요.
 * 기록 실패는 console.error 로만 남기고 본 요청을 실패시키지 않습니다.
 * (단, 서명 확정처럼 기록이 곧 증거인 경우는 호출한 쪽에서 결과를 확인합니다.)
 */
export async function logContractEvent(
  supabase: SupabaseClient,
  request: Request | null,
  entry: {
    contractId: number;
    employeeId: number;
    eventType: ContractEventType;
    actor: "worker" | "admin-ui" | "system";
    detail?: Record<string, unknown>;
    documentSha256?: string | null;
    deviceId?: string | null;
  }
): Promise<boolean> {
  const meta = request ? getRequestMeta(request) : { requestIp: null, userAgent: null };

  const { error } = await supabase.from("contract_signature_events").insert({
    contract_id: entry.contractId,
    employee_id: entry.employeeId,
    event_type: entry.eventType,
    actor: entry.actor,
    detail: entry.detail ?? {},
    document_sha256: entry.documentSha256 ?? null,
    device_id: entry.deviceId ?? null,
    request_ip: meta.requestIp,
    user_agent: meta.userAgent,
  });

  if (error) {
    console.error("[contract-event] 기록 실패:", error.message);
    return false;
  }

  return true;
}

export type WeekStreak = {
  employeeId: number;
  employeeName: string;
  /** 이어진 주 수(월~일 기준). 같은 주에 평일 계약 + 토요일 계약이 있어도 1주. */
  count: number;
  from: string;
  to: string;
  /** 이어진 계약이 전부 토요일 하루짜리면 true — 토요일 근무자(2026-12-04) */
  saturdayOnly: boolean;
};

/**
 * 같은 근로자의 1주 계약이 빈 주 없이 연속 2주 이상인 경우(2026-12-04 기준 변경: 4회 → 2주).
 * 주(월~일) 단위로 봅니다. 다음 계약이 같은 주이거나 바로 다음 주에 시작하면 "연속".
 * → 토요일만 일하는 근로자(토~토 하루짜리 계약)도 매주 이어지면 잡힙니다.
 *   (이전 규칙은 "3일 안에 다음 계약 시작"이라 토요일 근로자는 7일 간격이라 빠졌음)
 */
export function findWeekStreaks(
  rows: { employee_id: number; employee_name: string; kind: string; status: string; start_date: string | null; end_date: string | null }[],
  minCount = 2
): WeekStreak[] {
  const byEmployee = new Map<number, typeof rows>();
  // 11개월 계약으로 전환한 근로자(2026-11-23): 그 11개월 계약 시작 전의 1주 연속은 이미 해결된 것이므로 표시하지 않습니다.
  const elevenMonthStart = new Map<number, string>();

  for (const row of rows) {
    if (row.kind !== "month11" || (row.status !== "signed" && row.status !== "ended") || !row.start_date) continue;
    const prev = elevenMonthStart.get(row.employee_id);
    if (!prev || row.start_date > prev) elevenMonthStart.set(row.employee_id, row.start_date);
  }

  for (const row of rows) {
    if (row.kind !== "week") continue;
    if (row.status !== "signed" && row.status !== "ended") continue;
    if (!row.start_date || !row.end_date) continue;

    const list = byEmployee.get(row.employee_id) ?? [];
    list.push(row);
    byEmployee.set(row.employee_id, list);
  }

  const dayMs = 86400000;
  // 월요일 시작 주 번호(1970-01-01 은 목요일 → +3 하면 월요일 경계)
  const weekNo = (d: string) => Math.floor((Date.parse(`${d}T00:00:00Z`) / dayMs + 3) / 7);
  const streaks: WeekStreak[] = [];

  for (const [employeeId, list] of byEmployee) {
    list.sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));

    let runStart = 0;

    for (let i = 1; i <= list.length; i++) {
      const continues =
        i < list.length &&
        weekNo(list[i].start_date!) - weekNo(list[i - 1].end_date!) <= 1;

      if (continues) continue;

      const count = weekNo(list[i - 1].end_date!) - weekNo(list[runStart].start_date!) + 1;

      const converted = elevenMonthStart.get(employeeId);
      const resolved = !!converted && converted >= list[i - 1].end_date!;

      if (count >= minCount && !resolved) {
        const run = list.slice(runStart, i);
        const saturdayOnly = run.every(
          (r) => r.start_date === r.end_date && new Date(`${r.start_date}T00:00:00Z`).getUTCDay() === 6
        );

        streaks.push({
          employeeId,
          employeeName: list[runStart].employee_name,
          count,
          from: list[runStart].start_date!,
          to: list[i - 1].end_date!,
          saturdayOnly,
        });
      }

      runStart = i;
    }
  }

  return streaks.sort((a, b) => b.count - a.count);
}

/**
 * 지금도 이어지고 있는 연속만(2026-12-04 사용자 요청: "최근 이어진 사람만").
 * 마지막 계약이 이번 주 또는 지난주(월~일, KST)에 끝났으면 아직 한 주도 비지 않은 것으로 봅니다.
 */
export function isOngoingWeekStreak(streak: Pick<WeekStreak, "to">, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(now);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const daysSinceMonday = (new Date(todayMs).getUTCDay() + 6) % 7;
  const lastWeekMonday = new Date(todayMs - (daysSinceMonday + 7) * 86400000).toISOString().slice(0, 10);

  return streak.to >= lastWeekMonday;
}
