// 기기 연결표 (2026-10-30 사용자 요청) — 서버 전용
//
// 당근·카톡 같은 앱 안의 브라우저에서 가입하면, 폰 기본 브라우저(크롬/사파리)는 그 가입을 모릅니다
// (브라우저끼리 저장 공간이 따로라서). 가입 직후 1회용 연결표를 만들어 주소에 붙여 기본 브라우저로 열면,
// 기본 브라우저가 다시 입력 없이 그 직원으로 연결됩니다.
//
// 연결표 = 직원 id + 가입한 기기 id + 만료 시각에 서버 비밀값으로 서명한 값.
// 1회용: 연결하면 가입한 기기 id 의 연결이 새 기기로 바뀌므로, 같은 연결표는 다시 쓸 수 없습니다.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const DEVICE_LINK_TTL_MS = 10 * 60 * 1000;

type Payload = { e: number; d: string; x: number };

function secret() {
  const value = process.env.DEVICE_LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  if (!value) throw new Error("연결표 비밀값 없음");

  return value;
}

function sign(body: string) {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

export function createDeviceLinkToken(employeeId: number, deviceId: string, now = Date.now()) {
  const body = Buffer.from(
    JSON.stringify({ e: employeeId, d: deviceId, x: now + DEVICE_LINK_TTL_MS } satisfies Payload)
  ).toString("base64url");

  return `${body}.${sign(body)}`;
}

/** 서명·만료 확인. 틀리면 null */
export function readDeviceLinkToken(token: string, now = Date.now()): Payload | null {
  const [body, mac] = String(token || "").split(".");

  if (!body || !mac) return null;

  const expected = Buffer.from(sign(body));
  const actual = Buffer.from(mac);

  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Payload;

    if (!Number.isFinite(payload.e) || !payload.d || !Number.isFinite(payload.x)) return null;
    if (payload.x < now) return null;

    return payload;
  } catch {
    return null;
  }
}

/** 직원 1명이 동시에 연결해 둘 수 있는 화면(브라우저) 수(2026-12-07) */
export const MAX_DEVICES_PER_EMPLOYEE = 3;

/**
 * 이 브라우저를 직원 기기 목록에 추가합니다(2026-12-07 사용자 요청).
 * 같은 폰이라도 당근 앱 안 / 크롬 / 카톡 링크는 저장 공간이 달라 서로 다른 기기로 보입니다.
 * 예전에는 한 곳을 연결하면 다른 곳이 끊겨 "자꾸 회원가입 창이 뜨는" 문제가 있었습니다(서문숙진).
 * → 최근 MAX_DEVICES_PER_EMPLOYEE 개까지 함께 연결해 두고, 넘치면 가장 오래된 연결부터 풉니다.
 * 한 브라우저 = 한 직원 규칙은 그대로입니다.
 */
export async function addEmployeeDevice(supabase: SupabaseClient, employeeId: number, deviceId: string) {
  const { error: deleteOtherError } = await supabase.from("employee_devices").delete().eq("device_id", deviceId);

  if (deleteOtherError) return deleteOtherError;

  const { error: insertError } = await supabase
    .from("employee_devices")
    .insert([{ employee_id: employeeId, device_id: deviceId }]);

  if (insertError) {
    // DB 에 "직원 1명당 기기 1개" 제약(employee_devices_employee_id_key)이 남아 있으면 추가가 막힙니다(2026-12-18 발견).
    // 그때는 예전처럼 이 기기 하나로 바꿔 연결합니다. 제약을 지우는 SQL(20261218100000_employee_devices_multi.sql)을 실행하면 3개까지 연결됩니다.
    if (insertError.code === "23505" && /employee_id/.test(`${insertError.message} ${insertError.details ?? ""}`)) {
      return relinkEmployeeDevice(supabase, employeeId, deviceId);
    }

    return insertError;
  }

  const { data: rows, error: listError } = await supabase
    .from("employee_devices")
    .select("id")
    .eq("employee_id", employeeId)
    .order("id", { ascending: false });

  if (listError) return listError;

  const overflow = (rows || []).slice(MAX_DEVICES_PER_EMPLOYEE).map((row) => row.id);

  if (overflow.length > 0) {
    const { error: trimError } = await supabase.from("employee_devices").delete().in("id", overflow);
    if (trimError) return trimError;
  }

  return null;
}

/** 직원의 기기 연결을 이 기기 하나로 바꿉니다(재등록코드 재연결과 같은 방식). */
export async function relinkEmployeeDevice(supabase: SupabaseClient, employeeId: number, deviceId: string) {
  const { error: deleteError } = await supabase.from("employee_devices").delete().eq("employee_id", employeeId);

  if (deleteError) return deleteError;

  // 이 브라우저가 다른 직원으로 연결돼 있었다면 그 연결은 풉니다(한 브라우저 = 한 직원).
  const { error: deleteOtherError } = await supabase.from("employee_devices").delete().eq("device_id", deviceId);

  if (deleteOtherError) return deleteOtherError;

  const { error: insertError } = await supabase
    .from("employee_devices")
    .insert([{ employee_id: employeeId, device_id: deviceId }]);

  return insertError;
}
