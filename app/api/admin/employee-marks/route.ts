import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { toEmployeeMark } from "@/app/lib/employeeMark";

// 관리자 평가 표시 ○ △ ✕ (2026-11-30). /api/admin 은 middleware 가 관리자 쿠키를 검사합니다.

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key) : null;
}

const notReady = (message?: string) =>
  /admin_mark/.test(message || "")
    ? "DB 준비가 안 됐습니다. 평가 표시 SQL(20261130100000_employee_mark.sql)을 먼저 실행해주세요."
    : message || "처리하지 못했습니다.";

// { marks: { [employeeId]: "o" | "triangle" | "x" } } — 표시가 있는 직원만
export async function GET() {
  const supabase = admin();
  if (!supabase) return NextResponse.json({ success: false, message: "환경변수 없음" }, { status: 500 });

  const { data, error } = await supabase.from("employees").select("id, admin_mark").not("admin_mark", "is", null);

  if (error) return NextResponse.json({ success: false, message: notReady(error.message), marks: {} });

  const marks: Record<string, string> = {};
  for (const row of data || []) {
    const mark = toEmployeeMark(row.admin_mark);
    if (mark) marks[String(row.id)] = mark;
  }

  return NextResponse.json({ success: true, marks });
}

// { employeeId, mark: "o" | "triangle" | "x" | null }
export async function POST(request: NextRequest) {
  const supabase = admin();
  if (!supabase) return NextResponse.json({ success: false, message: "환경변수 없음" }, { status: 500 });

  const body = await request.json().catch(() => ({}));
  const employeeId = Number(body?.employeeId);
  const mark = body?.mark === null ? null : toEmployeeMark(body?.mark);

  if (!Number.isInteger(employeeId) || employeeId <= 0 || (body?.mark !== null && !mark)) {
    return NextResponse.json({ success: false, message: "잘못된 요청입니다." }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("employees")
    .update({ admin_mark: mark })
    .eq("id", employeeId)
    .select("id")
    .maybeSingle();

  if (error) return NextResponse.json({ success: false, message: notReady(error.message) }, { status: 500 });
  if (!data) return NextResponse.json({ success: false, message: "직원을 찾을 수 없습니다." }, { status: 404 });

  return NextResponse.json({ success: true, mark });
}
