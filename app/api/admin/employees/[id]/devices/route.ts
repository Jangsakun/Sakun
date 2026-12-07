import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest, serviceClient } from "@/app/lib/contracts/server";

// 직원 기기 연결 수 조회 / 전부 풀기(2026-12-07). 직원 1명당 화면 최대 3개까지 연결됩니다(app/lib/deviceLink.ts).

function employeeIdOf(request: NextRequest) {
  const parts = new URL(request.url).pathname.split("/");
  const id = Number(parts[parts.length - 2]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) return NextResponse.json({ success: false, message: "관리자 로그인이 필요합니다." }, { status: 401 });

  const supabase = serviceClient();
  const id = employeeIdOf(request);
  if (!supabase || !id) return NextResponse.json({ success: false, message: "잘못된 요청입니다." }, { status: 400 });

  const { count, error } = await supabase.from("employee_devices").select("id", { count: "exact", head: true }).eq("employee_id", id);
  if (error) return NextResponse.json({ success: false, message: error.message }, { status: 500 });

  return NextResponse.json({ success: true, count: count ?? 0 });
}

export async function DELETE(request: NextRequest) {
  if (!isAdminRequest(request)) return NextResponse.json({ success: false, message: "관리자 로그인이 필요합니다." }, { status: 401 });

  const supabase = serviceClient();
  const id = employeeIdOf(request);
  if (!supabase || !id) return NextResponse.json({ success: false, message: "잘못된 요청입니다." }, { status: 400 });

  const { data, error } = await supabase.from("employee_devices").delete().eq("employee_id", id).select("id");
  if (error) return NextResponse.json({ success: false, message: error.message }, { status: 500 });

  return NextResponse.json({ success: true, deleted: data?.length ?? 0 });
}
