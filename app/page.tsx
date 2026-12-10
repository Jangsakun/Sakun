"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { attendanceWorkDateKey, calcDayWork } from "@/app/lib/workTime";
import { isTimeRuleExempt } from "@/app/lib/timeRuleExempt";
import {
  checkAttendanceAction,
  defaultSegmentFor,
  PIECE_ONLY_CONFIRM_MESSAGE,
  type AttendanceAction,
} from "@/app/lib/attendanceFlow";
import {
  toContractType,
  toSegmentType,
  type ContractType,
  type SegmentType,
} from "@/app/lib/contractType";

// 문의하기 버튼 노출 여부(2026-12-10 사용자 요청으로 숨김). 기능(/inquiry, 관리자 문의사항 탭)은 그대로 남아 있습니다.
// 다시 쓰려면 true 로 바꾸면 됩니다.
const SHOW_WORKER_INQUIRY = false;

// Noto Sans KR 은 app/layout.tsx 의 구글 폰트 링크로 불러옵니다(빌드 때 다운로드하지 않음, 2026-11-27).
const notoSansKr = {
  className: "",
  style: { fontFamily: '"Noto Sans KR"' },
};

type Employee = {
  id?: string;
  name: string;
  birthDate: string;
  phoneLast4: string;
  workplaceName?: string;
  workplace_name?: string;
  employmentType?: string;
};

type AttendanceResponse = {
  success: boolean;
  message: string;
  /** "contract_expired": 계약 기간이 끝나 기록하지 않음(2026-10-30) */
  code?: string;
  received?: {
    lat: number;
    lng: number;
    checkedAt: string;
    accuracy?: number;
  };
  distance?: number;
  accuracy?: number | null;
  normalizedCheckedAt?: string;
};

type TodayAttendanceResponse = {
  success: boolean;
  contractType?: string;
  today?: {
    checkIn: string | null;
    checkOut: string | null;
    records: {
      id: number;
      record_type: string;
      checked_at: string;
      lat: number;
      lng: number;
    }[];
  };
  message?: string;
};

type ValidateEmployeeResponse = {
  success: boolean;
  exists: boolean;
  message?: string;
  employee?: {
    id?: string;
    name?: string;
    employment_type?: string | null;
    workplace_name?: string | null;
  };
};

type DeviceStatusResponse = {
  success: boolean;
  exists: boolean;
  deviceId?: string;
  message?: string;
  employee?: {
    id?: string;
    name?: string;
    birthDate?: string;
    phoneLast4?: string;
    workplaceName?: string;
    workplace_name?: string;
    employmentType?: string;
  };
};

type CheckoutAvailability = {
  enabled: boolean;
  notice: string;
  nextAvailableLabel: string;
};

type TodayRecord = {
  id: number;
  record_type: string;
  /** hourly=시급 구간, piece=도급 구간. 구버전 응답에는 없을 수 있음(=hourly). */
  segment_type?: string | null;
  checked_at: string;
  lat: number;
  lng: number;
};

type ScheduleStatus = "pending" | "submitted";

type HolidayItem = {
  date: string;
  localName?: string;
  name?: string;
};

type ShiftType = "day" | "night";

type WeeklyScheduleInput = {
  key: string;
  dayLabel: string;
  dateLabel: string;
  fullDate: string;
  isHoliday: boolean;
  holidayName: string;
  available: boolean;
  shift: ShiftType | null;
};

type SubmittedScheduleDay = {
  dayLabel?: string;
  dateLabel?: string;
  fullDate?: string;
  available?: boolean;
  shift?: ShiftType | null;
  shiftType?: ShiftType | null;
  shiftLabel?: string;
};

type WeeklyScheduleStatusResponse = {
  success: boolean;
  submitted: boolean;
  message?: string;
  schedule?: {
    id?: string;
    employee_id?: string | null;
    name?: string;
    birth_date?: string;
    phone_last4?: string;
    week_start_date?: string;
    week_end_date?: string;
    schedule?: SubmittedScheduleDay[];
  } | null;
};

type WorkerContract = {
  id: number | string;
  employee_id?: number | string | null;
  contract_type?: string | null;
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  content_html: string;
  signature_employee?: string | null;
  signed_at_employee?: string | null;
  status: "draft" | "pending" | "signed" | string;
};

type WorkerContractResponse = {
  success: boolean;
  message?: string;
  contract?: WorkerContract | null;
};

type SignContractResponse = {
  success: boolean;
  message?: string;
  contract?: WorkerContract | null;
};

function getOrCreateDeviceId() {
  let deviceId = localStorage.getItem("device_id");

  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem("device_id", deviceId);
  }

  return deviceId;
}

function getKstParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const parts = formatter.formatToParts(date);

  const getPart = (type: string) =>
    parts.find((part) => part.type === type)?.value || "00";

  return {
    year: Number(getPart("year")),
    month: Number(getPart("month")),
    day: Number(getPart("day")),
    hour: Number(getPart("hour")),
    minute: Number(getPart("minute")),
  };
}

function formatTimeLabel(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * 출퇴근 위치 받기 (2026-10-21).
 *   1차: 정밀 GPS, 최대 25초 (이전 10초 — 실내·구형 폰에서 시간 초과가 잦았음)
 *   2차: 1차가 시간 초과/위치 확인 불가면 와이파이·통신망 위치로 한 번 더(최대 15초, 30초 이내 위치 재사용 허용)
 *   위치 권한 거부는 다시 시도해도 같으므로 바로 실패.
 * 2차 위치는 오차가 클 수 있지만, 정확도 기준(120m)은 서버가 그대로 검사합니다.
 */
function getPositionWithFallback(
  onFallback: () => void,
  onSuccess: (position: GeolocationPosition) => void,
  onError: (error: GeolocationPositionError) => void
) {
  navigator.geolocation.getCurrentPosition(
    onSuccess,
    (error) => {
      if (error.code === error.PERMISSION_DENIED) {
        onError(error);
        return;
      }

      onFallback();
      navigator.geolocation.getCurrentPosition(onSuccess, onError, {
        enableHighAccuracy: false,
        timeout: 15000,
        maximumAge: 30000,
      });
    },
    { enableHighAccuracy: true, timeout: 25000, maximumAge: 0 }
  );
}

/** DB 직원 정보 기준 당근 근로자인지. 확인에 실패하면 false(기존처럼 위치를 받음). */
async function isCarrotWorker(current: { name: string; birthDate: string; phoneLast4: string }) {
  try {
    const response = await fetch("/api/auth/validate-employee", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ name: current.name, birthDate: current.birthDate, phoneLast4: current.phoneLast4 }),
    });
    const data: ValidateEmployeeResponse = await response.json();

    return data.success === true && data.employee?.employment_type === "carrot";
  } catch {
    return false;
  }
}

/**
 * 다음 주 스케줄 미제출 알림 대상인지(2026-11-30 사용자 요청).
 * 고정 근로자 + 근무지 장사꾼(비어 있으면 장사꾼)만. 당근은 제외. DB 직원 정보 기준, 확인 실패 시 false.
 */
async function isScheduleReminderTarget(current: { name: string; birthDate: string; phoneLast4: string }) {
  try {
    const response = await fetch("/api/auth/validate-employee", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ name: current.name, birthDate: current.birthDate, phoneLast4: current.phoneLast4 }),
    });
    const data: ValidateEmployeeResponse = await response.json();
    const employmentType = data.employee?.employment_type || "fixed";
    const workplace = String(data.employee?.workplace_name || "").trim() || "장사꾼";

    return data.success === true && employmentType === "fixed" && workplace === "장사꾼";
  } catch {
    return false;
  }
}

/** 목·금·토·일(KST)이면 스케줄 칸이 "다음 주"를 받고 있습니다(getScheduleTargetMondayInKst 와 같은 기준). */
function isNextWeekScheduleDay(date = new Date()) {
  const day = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Seoul" })).getDay();
  return day === 0 || day >= 4;
}

function getCheckoutAvailability(date = new Date(), exempt = false): CheckoutAvailability {
  // 시각 보정 제외 직원은 언제든 퇴근 가능(app/lib/timeRuleExempt.ts).
  if (exempt) {
    return { enabled: true, notice: "퇴근 시각은 누른 시각 그대로 기록됩니다.", nextAvailableLabel: "" };
  }

  const { hour, minute } = getKstParts(date);
  const totalMinutes = hour * 60 + minute;
  const checkoutStartMinutes = 12 * 60 + 30;

  // 야간 근무(2026-10-27): 새벽 06:00 전에는 언제든 퇴근 가능(10분 단위로 기록). DB 함수와 같은 규칙.
  if (hour < 6) {
    return {
      enabled: true,
      notice: "야간 근무 퇴근은 10분 단위로 기록됩니다.",
      nextAvailableLabel: "",
    };
  }

  if (totalMinutes < checkoutStartMinutes) {
    return {
      enabled: false,
      notice: "12시 30분 이후 퇴근은 30분 단위로 10분 동안만 가능합니다.",
      nextAvailableLabel: "12:30",
    };
  }

  // 22:00 이후에는 언제든 퇴근 가능(10분 단위로 기록). DB 함수 attendance_checkout_block_reason 과 같은 규칙.
  if (hour >= 22) {
    return {
      enabled: true,
      notice: "오후 10시 이후 퇴근은 10분 단위로 기록됩니다.",
      nextAvailableLabel: "",
    };
  }

  const isOpenWindow =
    (minute >= 0 && minute <= 10) || (minute >= 30 && minute <= 40);

  if (isOpenWindow) {
    return {
      enabled: true,
      notice: "지금은 퇴근 가능한 시간입니다.",
      nextAvailableLabel: "",
    };
  }

  let nextHour = hour;
  let nextMinute = 0;

  if (minute >= 11 && minute <= 29) {
    nextMinute = 30;
  } else if (minute >= 41) {
    nextHour = hour + 1;
    nextMinute = 0;
  }

  return {
    enabled: false,
    notice: "12시 30분 이후 퇴근은 30분 단위로 10분 동안만 가능합니다.",
    nextAvailableLabel: formatTimeLabel(nextHour, nextMinute),
  };
}

function getSeoulDateKey(value: string | Date) {
  const date = typeof value === "string" ? new Date(value) : value;

  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function getSeoulHourMinute(value: string | Date) {
  const date = typeof value === "string" ? new Date(value) : value;

  const hhmm = date.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const [hourText, minuteText] = hhmm.split(":");

  return {
    hour: Number(hourText),
    minute: Number(minuteText),
    totalMinutes: Number(hourText) * 60 + Number(minuteText),
  };
}

function createSeoulDateTime(dateKey: string, hour: number, minute: number) {
  return new Date(
    `${dateKey}T${String(hour).padStart(2, "0")}:${String(minute).padStart(
      2,
      "0"
    )}:00+09:00`
  );
}

function isCheckInType(value: string) {
  const normalized = String(value || "").toLowerCase().trim();
  return (
    normalized === "check_in" ||
    normalized === "checkin" ||
    normalized === "in" ||
    normalized === "출근"
  );
}

function isCheckOutType(value: string) {
  const normalized = String(value || "").toLowerCase().trim();
  return (
    normalized === "check_out" ||
    normalized === "checkout" ||
    normalized === "out" ||
    normalized === "퇴근"
  );
}

function normalizeDisplayCheckIn(value: string) {
  const source = new Date(value);
  const dateKey = getSeoulDateKey(source);
  const { totalMinutes } = getSeoulHourMinute(source);

  const start0900Window = 8 * 60 + 45;
  const end0910Window = 9 * 60 + 10;
  const start0930Window = 9 * 60 + 11;
  const end0930Window = 9 * 60 + 30;
  const start1800Window = 17 * 60 + 50;
  const end1800Window = 18 * 60 + 10;

  // 토·일 10:00 전 출근 → 10:00 (DB 함수 attendance_normalize_check_in 과 같은 규칙, 2026-10-27)
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", weekday: "short" }).format(source);

  if ((weekday === "Sat" || weekday === "Sun") && totalMinutes < 10 * 60) {
    return createSeoulDateTime(dateKey, 10, 0);
  }

  if (totalMinutes >= start0900Window && totalMinutes <= end0910Window) {
    return createSeoulDateTime(dateKey, 9, 0);
  }

  if (totalMinutes >= start0930Window && totalMinutes <= end0930Window) {
    return createSeoulDateTime(dateKey, 9, 30);
  }

  // 야간 출근자: 17:50 ~ 18:10 출근 시 18:00으로 계산
  if (totalMinutes >= start1800Window && totalMinutes <= end1800Window) {
    return createSeoulDateTime(dateKey, 18, 0);
  }

  return source;
}

function normalizeDisplayCheckOut(value: string) {
  const source = new Date(value);
  const dateKey = getSeoulDateKey(source);
  const { hour, minute, totalMinutes } = getSeoulHourMinute(source);
  const checkoutStartMinutes = 12 * 60 + 30;

  // 22:00 이후, 새벽 06:00 전(야간 근무): 10분 단위 내림 (DB 함수 attendance_normalize_check_out 과 같은 규칙)
  if (hour >= 22 || hour < 6) {
    return createSeoulDateTime(dateKey, hour, Math.floor(minute / 10) * 10);
  }

  if (totalMinutes >= checkoutStartMinutes) {
    if (minute <= 10) {
      return createSeoulDateTime(dateKey, hour, 0);
    }

    if (minute <= 40) {
      return createSeoulDateTime(dateKey, hour, 30);
    }

    return createSeoulDateTime(dateKey, hour + 1, 0);
  }

  return source;
}

function formatDisplayAttendanceTime(
  value: string,
  recordType: string,
  shouldNormalize = true
) {
  const normalizedDate = shouldNormalize
    ? isCheckInType(recordType)
      ? normalizeDisplayCheckIn(value)
      : isCheckOutType(recordType)
      ? normalizeDisplayCheckOut(value)
      : new Date(value)
    : new Date(value);

  return normalizedDate.toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
  });
}

/** 보정 없이 찍힌 시각 그대로 (도급 구간 표시용) */
function formatKstClock(value: string) {
  return new Date(value).toLocaleTimeString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function getElapsedMinutes(from: string, to: string) {
  return Math.max(
    0,
    Math.floor((new Date(to).getTime() - new Date(from).getTime()) / 60000)
  );
}

function formatOnlyTime(value: string, recordType: string) {
  const normalizedDate = isCheckInType(recordType)
    ? normalizeDisplayCheckIn(value)
    : isCheckOutType(recordType)
    ? normalizeDisplayCheckOut(value)
    : new Date(value);

  return normalizedDate.toLocaleTimeString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatMinutesToKorean(totalMinutes: number) {
  if (totalMinutes <= 0) return "0분";

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours}시간 ${minutes}분`;
  }

  if (hours > 0) {
    return `${hours}시간`;
  }

  return `${minutes}분`;
}

function getScheduleTargetMondayInKst() {
  const now = new Date();
  const seoulNow = new Date(
    now.toLocaleString("en-US", { timeZone: "Asia/Seoul" })
  );

  const day = seoulNow.getDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;

  const shouldUseNextWeek = day === 0 || day >= 4;
  const addWeekDays = shouldUseNextWeek ? 7 : 0;

  seoulNow.setHours(0, 0, 0, 0);
  seoulNow.setDate(seoulNow.getDate() + diffToMonday + addWeekDays);

  return seoulNow;
}

function getScheduleWeekTitleInKst() {
  const now = new Date();
  const seoulNow = new Date(
    now.toLocaleString("en-US", { timeZone: "Asia/Seoul" })
  );

  const day = seoulNow.getDay();
  const shouldUseNextWeek = day === 0 || day >= 4;

  return shouldUseNextWeek ? "다음 주" : "이번 주";
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function formatDateKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getTomorrowKstDateKey() {
  const now = new Date();
  const seoulNow = new Date(
    now.toLocaleString("en-US", { timeZone: "Asia/Seoul" })
  );

  seoulNow.setHours(0, 0, 0, 0);
  seoulNow.setDate(seoulNow.getDate() + 1);

  return formatDateKey(seoulNow);
}

function isTomorrowSchedule(fullDate: string) {
  return fullDate === getTomorrowKstDateKey();
}

function formatShortDate(date: Date) {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${m}.${d}`;
}

function getKoreanDayLabel(date: Date) {
  const labels = ["일", "월", "화", "수", "목", "금", "토"];
  return labels[date.getDay()];
}

function formatKstHeaderDate(date = new Date()) {
  const { year, month, day } = getKstParts(date);
  const weekday = date.toLocaleDateString("ko-KR", {
    timeZone: "Asia/Seoul",
    weekday: "long",
  });

  return `${year}.${String(month).padStart(2, "0")}.${String(day).padStart(
    2,
    "0"
  )} ${weekday}`;
}

function formatWeekRangeLabel(startDate: Date, endDate: Date) {
  const startYear = startDate.getFullYear();
  const startMonth = String(startDate.getMonth() + 1).padStart(2, "0");
  const startDay = String(startDate.getDate()).padStart(2, "0");
  const endMonth = String(endDate.getMonth() + 1).padStart(2, "0");
  const endDay = String(endDate.getDate()).padStart(2, "0");

  return `${startYear}.${startMonth}.${startDay} (${getKoreanDayLabel(
    startDate
  )}) ~ ${endMonth}.${endDay} (${getKoreanDayLabel(endDate)})`;
}

// 공휴일이지만 정상 근무하는 날. 여기 넣으면 스케줄에서 선택할 수 있게 열립니다.
// 공휴일 목록은 date.nager.at 에서 받아오므로 대체공휴일도 자동으로 잡힙니다.
const WORKABLE_HOLIDAYS = new Set([
  "2026-08-17", // 광복절 대체공휴일(8/15 토)
  "2026-10-05", // 개천절 대체공휴일(10/3 토) — 정상 근무
]);

function createWeekdaysWithHolidayInfo(holidays: HolidayItem[]) {
  const monday = getScheduleTargetMondayInKst();
  const weekdays = [0, 1, 2, 3, 4, 5].map((offset) => addDays(monday, offset));

  return weekdays.map((date, index) => {
    const fullDate = formatDateKey(date);
    const matchedHoliday = holidays.find((holiday) => holiday.date === fullDate);

    return {
      key: `weekday-${index}`,
      dayLabel: getKoreanDayLabel(date),
      dateLabel: formatShortDate(date),
      fullDate,
      isHoliday:
        Boolean(matchedHoliday) &&
        !WORKABLE_HOLIDAYS.has(fullDate),
      holidayName: matchedHoliday?.localName || matchedHoliday?.name || "",
      available: false,
      shift: null,
    };
  });
}

function applySubmittedScheduleToWeek(
  baseWeek: WeeklyScheduleInput[],
  submittedDays?: SubmittedScheduleDay[]
) {
  if (!Array.isArray(submittedDays) || submittedDays.length === 0) {
    return baseWeek;
  }

  return baseWeek.map((day) => {
    if (day.isHoliday) {
      return day;
    }

    const matched = submittedDays.find(
      (item) => item.fullDate === day.fullDate && item.available
    );

    const submittedShift =
      matched?.shift === "night" || matched?.shiftType === "night"
        ? "night"
        : matched?.shift === "day" || matched?.shiftType === "day"
        ? "day"
        : null;

    return {
      ...day,
      available: Boolean(matched),
      shift: matched ? submittedShift || "day" : null,
    };
  });
}

// 전자 근로계약서: 근로자가 계약서 화면에서 "나중에 작성"을 누르면 30분 동안은 앱을 열어도
// 계약서 화면으로 다시 보내지 않습니다(출근을 막지 않기로 했기 때문 — 2026-10-14).
const CONTRACT_DEFER_KEY = "econtract_deferred_at";
const CONTRACT_DEFER_MS = 30 * 60 * 1000;

function isContractDeferred() {
  try {
    const at = Number(sessionStorage.getItem(CONTRACT_DEFER_KEY) || 0);
    return at > 0 && Date.now() - at < CONTRACT_DEFER_MS;
  } catch {
    return false;
  }
}

export default function Home() {
  const router = useRouter();

  const [employee, setEmployee] = useState<Employee | null>(null);
  // 기기 연결 확인이 네트워크/서버 오류로 실패한 경우(2026-11-06): 가입 화면으로 보내지 않고 다시 시도 버튼을 보여 줍니다.
  const [deviceCheckFailed, setDeviceCheckFailed] = useState(false);
  const [deviceCheckAttempt, setDeviceCheckAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // 근로형태. 오늘 기록 API 가 알려줍니다. 시급+도급이면 도급 버튼을 추가로 보여줍니다.
  const [contractType, setContractType] = useState<ContractType>("hourly");
  const [todayRecords, setTodayRecords] = useState<TodayRecord[]>([]);
  const [now, setNow] = useState(new Date());

  const [scheduleStatus, setScheduleStatus] =
    useState<ScheduleStatus>("pending");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [isScheduleSaving, setIsScheduleSaving] = useState(false);
  const [isScheduleChecking, setIsScheduleChecking] = useState(false);
  const [weeklySchedule, setWeeklySchedule] = useState<WeeklyScheduleInput[]>([]);
  const [weekRangeLabel, setWeekRangeLabel] = useState("");
  const [weekStartDate, setWeekStartDate] = useState("");
  const [weekEndDate, setWeekEndDate] = useState("");
  const [isHolidayLoading, setIsHolidayLoading] = useState(true);

  // 문의사항에 새 답변이 있으면 버튼에 표시(2026-11-26)
  const [inquiryNewAnswers, setInquiryNewAnswers] = useState(0);

  useEffect(() => {
    if (!SHOW_WORKER_INQUIRY || !employee?.id) return;

    fetch("/api/worker/inquiries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: getOrCreateDeviceId(), action: "summary" }),
      cache: "no-store",
    })
      .then((r) => r.json())
      .then((j) => setInquiryNewAnswers(j.success ? j.unreadAnswers ?? 0 : 0))
      .catch(() => undefined);
  }, [employee?.id]);

  const [workerContract, setWorkerContract] = useState<WorkerContract | null>(
    null
  );
  const [isContractLoading, setIsContractLoading] = useState(false);
  const [isContractOpen, setIsContractOpen] = useState(false);
  const [contractAgree, setContractAgree] = useState(false);
  const [isSigningContract, setIsSigningContract] = useState(false);
  const [signatureTouched, setSignatureTouched] = useState(false);
  const signatureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingSignatureRef = useRef(false);

  const scheduleWeekTitle = useMemo(() => getScheduleWeekTitleInKst(), []);

  const clearEmployeeStorage = () => {
    localStorage.removeItem("employee");
  };

  const getCanvasPosition = (event: React.MouseEvent | React.TouchEvent) => {
    const canvas = signatureCanvasRef.current;

    if (!canvas) {
      return null;
    }

    const rect = canvas.getBoundingClientRect();
    const clientX =
      "touches" in event
        ? event.touches[0]?.clientX ?? event.changedTouches[0]?.clientX
        : event.clientX;
    const clientY =
      "touches" in event
        ? event.touches[0]?.clientY ?? event.changedTouches[0]?.clientY
        : event.clientY;

    if (typeof clientX !== "number" || typeof clientY !== "number") {
      return null;
    }

    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const startSignatureDrawing = (event: React.MouseEvent | React.TouchEvent) => {
    event.preventDefault();

    const canvas = signatureCanvasRef.current;
    const position = getCanvasPosition(event);

    if (!canvas || !position) {
      return;
    }

    const context = canvas.getContext("2d");

    if (!context) {
      return;
    }

    isDrawingSignatureRef.current = true;
    setSignatureTouched(true);

    context.beginPath();
    context.moveTo(position.x, position.y);
  };

  const drawSignature = (event: React.MouseEvent | React.TouchEvent) => {
    event.preventDefault();

    if (!isDrawingSignatureRef.current) {
      return;
    }

    const canvas = signatureCanvasRef.current;
    const position = getCanvasPosition(event);

    if (!canvas || !position) {
      return;
    }

    const context = canvas.getContext("2d");

    if (!context) {
      return;
    }

    context.lineWidth = 2.5;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#111827";
    context.lineTo(position.x, position.y);
    context.stroke();
  };

  const stopSignatureDrawing = () => {
    isDrawingSignatureRef.current = false;

    const canvas = signatureCanvasRef.current;
    const context = canvas?.getContext("2d");

    if (context) {
      context.beginPath();
    }
  };

  const clearSignature = () => {
    const canvas = signatureCanvasRef.current;
    const context = canvas?.getContext("2d");

    if (!canvas || !context) {
      return;
    }

    context.clearRect(0, 0, canvas.width, canvas.height);
    setSignatureTouched(false);
  };

  const fetchWorkerContract = async (currentEmployee: Employee) => {
    if (!currentEmployee?.id) {
      console.warn("근로계약서 조회 실패: employee.id가 없습니다.", currentEmployee);
      setWorkerContract(null);
      setIsContractOpen(false);
      return;
    }

    try {
      setIsContractLoading(true);

      console.log("근로계약서 조회 employeeId:", currentEmployee.id);

      const response = await fetch(
        `/api/worker/contracts?employeeId=${currentEmployee.id}`,
        {
          method: "GET",
          cache: "no-store",
        }
      );

      const data: WorkerContractResponse = await response.json();

      console.log("근로계약서 조회 응답:", data);

      if (data.success && data.contract) {
        setWorkerContract(data.contract);
        setIsContractOpen(data.contract.status === "pending");
      } else {
        setWorkerContract(null);
        setIsContractOpen(false);
      }
    } catch (error) {
      console.error("근로계약서 조회 실패:", error);
      setWorkerContract(null);
      setIsContractOpen(false);
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleSignContract = async () => {
    if (!employee || !workerContract) {
      alert("서명할 계약서가 없습니다.");
      return;
    }

    if (!contractAgree) {
      alert("계약 내용을 확인하고 동의 체크를 해주세요.");
      return;
    }

    if (!signatureTouched) {
      alert("서명란에 직접 서명해주세요.");
      return;
    }

    const canvas = signatureCanvasRef.current;

    if (!canvas) {
      alert("서명 정보를 찾을 수 없습니다.");
      return;
    }

    try {
      setIsSigningContract(true);

      const signatureImage = canvas.toDataURL("image/png");

      const response = await fetch("/api/worker/contracts/sign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contractId: workerContract.id,
          employeeId: employee.id,
          name: employee.name,
          birthDate: employee.birthDate,
          phoneLast4: employee.phoneLast4,
          signature: signatureImage,
          signatureEmployee: signatureImage,
        }),
      });

      const data: SignContractResponse = await response.json();

      if (!data.success) {
        alert(data.message || "계약서 서명 저장에 실패했습니다.");
        return;
      }

      setMessage("근로계약서 서명이 완료되었습니다.");
      setContractAgree(false);
      clearSignature();
      await fetchWorkerContract(employee);
    } catch (error) {
      console.error("근로계약서 서명 실패:", error);
      alert("계약서 서명 중 오류가 발생했습니다.");
    } finally {
      setIsSigningContract(false);
    }
  };

  const fetchTodayAttendance = async (currentEmployee: Employee) => {
    try {
      const response = await fetch("/api/attendance/today", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: currentEmployee.name,
          birthDate: currentEmployee.birthDate,
          phoneLast4: currentEmployee.phoneLast4,
        }),
      });

      const data: TodayAttendanceResponse = await response.json();

      if (data.success && data.today) {
        setTodayRecords(data.today.records || []);
        setContractType(toContractType(data.contractType));
      }
    } catch (error) {
      console.error("오늘 기록 불러오기 실패:", error);
    }
  };

  const checkScheduleSubmitted = async (
    currentEmployee: Employee,
    currentWeekStartDate: string,
    currentWeekEndDate: string,
    currentWeeklySchedule?: WeeklyScheduleInput[]
  ) => {
    if (
      !currentEmployee.name ||
      !currentEmployee.birthDate ||
      !currentEmployee.phoneLast4 ||
      !currentWeekStartDate ||
      !currentWeekEndDate
    ) {
      return;
    }

    try {
      setIsScheduleChecking(true);

      const params = new URLSearchParams({
        name: String(currentEmployee.name).trim(),
        birthDate: String(currentEmployee.birthDate).trim(),
        phoneLast4: String(currentEmployee.phoneLast4).trim(),
        weekStartDate: String(currentWeekStartDate).trim(),
        weekEndDate: String(currentWeekEndDate).trim(),
      });

      const response = await fetch(
        `/api/worker/schedule/status?${params.toString()}`,
        {
          method: "GET",
          cache: "no-store",
        }
      );

      const data: WeeklyScheduleStatusResponse = await response.json();

      if (!data.success) {
        setScheduleStatus("pending");
        return;
      }

      if (data.submitted) {
        setScheduleStatus("submitted");
        setScheduleOpen(false);

        if (Array.isArray(currentWeeklySchedule) && currentWeeklySchedule.length) {
          const submittedDays: SubmittedScheduleDay[] = Array.isArray(
            data.schedule?.schedule
          )
            ? data.schedule.schedule
            : [];

          const mergedSchedule: WeeklyScheduleInput[] = currentWeeklySchedule.map(
            (day) => {
              if (day.isHoliday) {
                return day;
              }

              const matched = submittedDays.find(
                (item) => item.fullDate === day.fullDate && item.available
              );

              const submittedShift: ShiftType | null =
                matched?.shift === "night" || matched?.shiftType === "night"
                  ? "night"
                  : matched?.shift === "day" || matched?.shiftType === "day"
                  ? "day"
                  : null;

              return {
                ...day,
                available: Boolean(matched),
                shift: matched ? submittedShift || "day" : null,
              };
            }
          );

          setWeeklySchedule(mergedSchedule);
        }
      } else {
        setScheduleStatus("pending");

        if (Array.isArray(currentWeeklySchedule) && currentWeeklySchedule.length) {
          setWeeklySchedule(currentWeeklySchedule);
        }
      }
    } catch (error) {
      console.error("스케줄 제출 여부 조회 실패:", error);
      setScheduleStatus("pending");
    } finally {
      setIsScheduleChecking(false);
    }
  };

  useEffect(() => {
    const initializeEmployee = async () => {
      const deviceId = getOrCreateDeviceId();

      setDeviceCheckFailed(false);

      let storedEmployee: Partial<Employee> = {};

      try {
        storedEmployee = JSON.parse(localStorage.getItem("employee") || "{}");
      } catch {
        storedEmployee = {};
      }

      try {
        const deviceResponse = await fetch("/api/device/status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          cache: "no-store",
          body: JSON.stringify({
            deviceId,
          }),
        });

        const deviceData: DeviceStatusResponse = await deviceResponse.json();

        // 폰 저장값이 지워져 서버 쿠키로 다시 찾은 경우, 그 기기 ID를 다시 저장합니다.
        if (deviceData.success && deviceData.exists && deviceData.deviceId && deviceData.deviceId !== deviceId) {
          localStorage.setItem("device_id", deviceData.deviceId);
        }

        if (
          deviceData.success &&
          deviceData.exists &&
          deviceData.employee?.name &&
          deviceData.employee?.birthDate &&
          deviceData.employee?.phoneLast4
        ) {
          const connectedEmployee: Employee = {
            id: deviceData.employee.id,
            name: deviceData.employee.name,
            birthDate: deviceData.employee.birthDate,
            phoneLast4: deviceData.employee.phoneLast4,
            workplaceName:
              deviceData.employee.workplaceName ||
              deviceData.employee.workplace_name ||
              storedEmployee.workplaceName ||
              storedEmployee.workplace_name,
            employmentType: deviceData.employee.employmentType,
          };

          localStorage.setItem("employee", JSON.stringify(connectedEmployee));
          setEmployee(connectedEmployee);
          fetchTodayAttendance(connectedEmployee);
          fetchWorkerContract(connectedEmployee);

          // 전자 근로계약서: 작성할 계약서가 있으면 계약서 화면을 먼저 보여 줍니다.
          // 근로자가 "나중에 작성"을 누른 뒤 30분 동안은 다시 보내지 않습니다.
          if (!isContractDeferred()) {
            checkContractRequirement(connectedEmployee, false).then((needed) => {
              if (needed) router.push("/contract");
            });
          }

          return;
        }

        // 서버가 "연결된 기기 없음"이라고 확실히 답한 경우에만 가입 화면으로 보냅니다.
        if (deviceData.success && !deviceData.exists) {
          clearEmployeeStorage();
          router.push("/register-device");
          return;
        }

        console.error("device status 확인 실패:", deviceData);
        setDeviceCheckFailed(true);
      } catch (error) {
        // 앱을 다시 열 때 인터넷이 잠깐 끊긴 경우 등. 기기 연결 정보는 그대로 둡니다.
        console.error("device status 확인 에러:", error);
        setDeviceCheckFailed(true);
      }
    };

    initializeEmployee();
  }, [router, deviceCheckAttempt]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 30000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const employeeWorkplace = String(
      employee?.workplaceName || employee?.workplace_name || ""
    ).trim();

    if (
      employee &&
      (employeeWorkplace === "헤모즈" || employeeWorkplace === "깨소금")
    ) {
      setIsHolidayLoading(false);
      setScheduleOpen(false);
      return;
    }

    const loadWeekAndHolidays = async () => {
      try {
        setIsHolidayLoading(true);

        const monday = getScheduleTargetMondayInKst();
        const saturday = addDays(monday, 5);
        const years = Array.from(
          new Set([monday.getFullYear(), saturday.getFullYear()])
        );

        const holidayResults = await Promise.all(
          years.map(async (year) => {
            const response = await fetch(
              `https://date.nager.at/api/v3/PublicHolidays/${year}/KR`,
              {
                cache: "no-store",
              }
            );

            if (!response.ok) {
              throw new Error("공휴일 데이터를 불러오지 못했습니다.");
            }

            return (await response.json()) as HolidayItem[];
          })
        );

        const holidays = holidayResults.flat();
        const nextWeeklySchedule = createWeekdaysWithHolidayInfo(holidays);
        const nextWeekStartDate = formatDateKey(monday);
        const nextWeekEndDate = formatDateKey(saturday);
        const nextWeekRangeLabel = formatWeekRangeLabel(monday, saturday);

        setWeeklySchedule(nextWeeklySchedule);
        setWeekStartDate(nextWeekStartDate);
        setWeekEndDate(nextWeekEndDate);
        setWeekRangeLabel(nextWeekRangeLabel);

        if (employee) {
          await checkScheduleSubmitted(
            employee,
            nextWeekStartDate,
            nextWeekEndDate,
            nextWeeklySchedule
          );
        }
      } catch (error) {
        console.error("공휴일/주간 일정 생성 실패:", error);

        const monday = getScheduleTargetMondayInKst();
        const saturday = addDays(monday, 5);
        const fallbackWeek = [0, 1, 2, 3, 4, 5].map((offset, index) => {
          const date = addDays(monday, offset);

          return {
            key: `weekday-${index}`,
            dayLabel: getKoreanDayLabel(date),
            dateLabel: formatShortDate(date),
            fullDate: formatDateKey(date),
            isHoliday: false,
            holidayName: "",
            available: false,
            shift: null,
          };
        });

        const nextWeekStartDate = formatDateKey(monday);
        const nextWeekEndDate = formatDateKey(saturday);
        const nextWeekRangeLabel = formatWeekRangeLabel(monday, saturday);

        setWeeklySchedule(fallbackWeek);
        setWeekStartDate(nextWeekStartDate);
        setWeekEndDate(nextWeekEndDate);
        setWeekRangeLabel(nextWeekRangeLabel);

        if (employee) {
          await checkScheduleSubmitted(
            employee,
            nextWeekStartDate,
            nextWeekEndDate,
            fallbackWeek
          );
        }
      } finally {
        setIsHolidayLoading(false);
      }
    };

    loadWeekAndHolidays();
  }, [employee]);

  const checkoutAvailability = useMemo(() => {
    return getCheckoutAvailability(now, isTimeRuleExempt(employee?.id));
  }, [now, employee?.id]);

  // [출근]/[퇴근] 버튼이 기록하는 구간. 도급 직원은 도급, 그 외는 시급.
  const mainSegment: SegmentType = defaultSegmentFor(contractType);
  const isHybrid = contractType === "hybrid";

  const todaySummary = useMemo(() => {
    const sortedRecords = [...todayRecords].sort(
      (a, b) =>
        new Date(a.checked_at).getTime() - new Date(b.checked_at).getTime()
    );

    const recordsOf = (segment: SegmentType) =>
      sortedRecords.filter(
        (record) => toSegmentType(record.segment_type) === segment
      );

    const firstOf = (records: TodayRecord[], test: (v: string) => boolean) =>
      records.find((record) => test(record.record_type)) || null;
    const lastOf = (records: TodayRecord[], test: (v: string) => boolean) =>
      [...records].reverse().find((record) => test(record.record_type)) || null;

    const mainRecords = recordsOf(mainSegment);
    const firstCheckIn = firstOf(mainRecords, isCheckInType);
    const lastCheckOut = lastOf(mainRecords, isCheckOutType);

    // 시급 구간은 급여 계산과 같은 모듈(app/lib/workTime.ts)로 계산합니다.
    // 도급 구간은 급여와 무관하므로 실제 경과 시간만 보여줍니다.
    let totalWorkMinutes = 0;

    if (firstCheckIn && lastCheckOut) {
      totalWorkMinutes =
        mainSegment === "hourly"
          ? calcDayWork(attendanceWorkDateKey(firstCheckIn), mainRecords)
              .workedMinutes
          : getElapsedMinutes(firstCheckIn.checked_at, lastCheckOut.checked_at);
    }

    // 도급 구간 시각은 보정하지 않고 찍힌 그대로 보여줍니다.
    const formatSegmentTime = (record: TodayRecord | null) =>
      record
        ? mainSegment === "hourly" && toSegmentType(record.segment_type) === "hourly"
          ? formatOnlyTime(record.checked_at, record.record_type)
          : formatKstClock(record.checked_at)
        : "";

    const pieceRecords = recordsOf("piece");
    const pieceCheckIn = firstOf(pieceRecords, isCheckInType);
    const pieceCheckOut = lastOf(pieceRecords, isCheckOutType);

    return {
      checkIn: formatSegmentTime(firstCheckIn),
      checkOut: formatSegmentTime(lastCheckOut),
      totalWorkMinutes,
      pieceCheckIn: pieceCheckIn ? formatKstClock(pieceCheckIn.checked_at) : "",
      pieceCheckOut: pieceCheckOut ? formatKstClock(pieceCheckOut.checked_at) : "",
    };
  }, [todayRecords, mainSegment]);

  // 버튼 활성 여부. 서버(출퇴근 API)도 같은 규칙으로 다시 검사합니다.
  const flowOf = (segment: SegmentType, action: AttendanceAction) =>
    checkAttendanceAction(contractType, segment, action, todayRecords);
  const canMainCheckIn = flowOf(mainSegment, "check-in").allowed;
  const canMainCheckOut =
    flowOf(mainSegment, "check-out").allowed &&
    // 퇴근 시간대 제한은 시급 구간만. 도급 퇴근은 언제든 가능합니다.
    (mainSegment === "piece" || checkoutAvailability.enabled);
  const canPieceCheckIn = isHybrid && flowOf("piece", "check-in").allowed;
  const canPieceCheckOut = isHybrid && flowOf("piece", "check-out").allowed;

  const selectedScheduleCount = useMemo(() => {
    return weeklySchedule.filter((day) => !day.isHoliday && day.available).length;
  }, [weeklySchedule]);

  const selectedNightScheduleCount = useMemo(() => {
    return weeklySchedule.filter(
      (day) => !day.isHoliday && day.available && day.shift === "night"
    ).length;
  }, [weeklySchedule]);

  // 전자 근로계약서 — 서명할 계약서가 있는지. 확인에 실패해도 출퇴근은 그대로 됩니다.
  const checkContractRequirement = async (current: Employee, onCheckIn: boolean) => {
    try {
      const response = await fetch("/api/worker/econtract/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          name: current.name,
          birthDate: current.birthDate,
          phoneLast4: current.phoneLast4,
          onCheckIn,
        }),
      });
      const data = await response.json();

      return data.success === true && data.required === true;
    } catch {
      return false;
    }
  };

  const sendAttendance = async (
    type: AttendanceAction,
    segment: SegmentType = mainSegment
  ) => {
    if (!employee) {
      alert("직원 정보가 없습니다. 다시 등록해주세요.");
      clearEmployeeStorage();
      router.push("/register-device");
      return;
    }

    if (workerContract?.status === "pending") {
      alert("근로계약서 확인 및 서명을 먼저 완료해주세요.");
      setIsContractOpen(true);
      setMessage("근로계약서 서명이 필요합니다.");
      return;
    }

    // 버튼이 비활성이어도 오래 열어둔 화면 등에서 눌릴 수 있으므로 한 번 더 확인합니다.
    const flow = flowOf(segment, type);

    if (!flow.allowed) {
      alert(flow.message);
      setMessage(flow.message);
      return;
    }

    // 다음 주 스케줄 미제출 알림(2026-11-30): 목~일, 고정·장사꾼 근로자만. 출퇴근은 막지 않습니다.
    if (
      isNextWeekScheduleDay() &&
      !isScheduleChecking &&
      scheduleStatus === "pending" &&
      (await isScheduleReminderTarget(employee)) &&
      window.confirm(
        "다음 주 스케줄을 아직 선택하지 않았습니다.\n지금 선택하시겠어요?\n\n[취소]를 누르면 " +
          (type === "check-in" ? "출근" : "퇴근") +
          "만 기록합니다."
      )
    ) {
      setScheduleOpen(true);
      setMessage("다음 주 스케줄을 선택한 뒤 제출해주세요.");
      setTimeout(() => {
        document.getElementById("weekly-schedule")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 50);
      return;
    }

    // 전자 근로계약서: 작성할 계약서가 있으면 출근 전에 먼저 안내합니다.
    // 출근을 막지는 않습니다(2026-10-14 결정) — [취소]를 누르면 출근만 기록합니다.
    // 당근 근로자의 1주 계약이 끝났으면 여기서 새 1주 계약서가 준비됩니다.
    if (type === "check-in") {
      const contractNeeded = await checkContractRequirement(employee, true);

      if (
        contractNeeded &&
        window.confirm("작성할 근로계약서가 있습니다.\n지금 작성하시겠어요?\n\n[취소]를 누르면 출근만 기록합니다.\n(계약 기간이 끝났으면 서명 전에는 출근할 수 없습니다.)")
      ) {
        router.push("/contract");
        return;
      }
    }

    // 시급+도급 직원이 시급 출근 없이 도급 출근하는 날
    if (flow.confirmPieceOnly && !window.confirm(PIECE_ONLY_CONFIRM_MESSAGE)) {
      return;
    }

    if (
      type === "check-out" &&
      segment === "hourly" &&
      !checkoutAvailability.enabled
    ) {
      const blockedMessage = checkoutAvailability.nextAvailableLabel
        ? `지금은 퇴근 가능한 시간이 아닙니다. 다음 퇴근 가능 시간: ${checkoutAvailability.nextAvailableLabel}`
        : "지금은 퇴근 가능한 시간이 아닙니다.";

      alert(blockedMessage);
      setMessage(blockedMessage);
      return;
    }

    setIsLoading(true);
    const actionLabel = `${isHybrid && segment === "piece" ? "도급 " : ""}${
      type === "check-in" ? "출근" : "퇴근"
    }`;

    // 당근 근로자는 위치를 묻지 않습니다(2026-10-27 사용자 결정).
    // 당근 여부는 휴대폰 저장값이 아니라 DB 직원 정보로 판단하고, 서버도 같은 기준으로 위치 검사를 건너뜁니다.
    const skipLocation = await isCarrotWorker(employee);

    if (!skipLocation && !navigator.geolocation) {
      alert("GPS를 지원하지 않는 브라우저입니다.");
      setIsLoading(false);
      return;
    }

    setMessage(
      skipLocation
        ? `${actionLabel} 처리 중...`
        : `${actionLabel} 처리 중... (위치 확인 중, 최대 40초)`
    );

    const handlePosition = async (position: GeolocationPosition | null) => {
        const lat = position ? position.coords.latitude : null;
        const lng = position ? position.coords.longitude : null;
        const accuracy = position ? position.coords.accuracy : null;
        const checkedAt = new Date().toISOString();

        try {
          const validateResponse = await fetch("/api/auth/validate-employee", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            cache: "no-store",
            body: JSON.stringify({
              name: employee.name,
              birthDate: employee.birthDate,
              phoneLast4: employee.phoneLast4,
            }),
          });

          const validateData: ValidateEmployeeResponse =
            await validateResponse.json();

          if (!validateData.success || !validateData.exists) {
            clearEmployeeStorage();
            alert("등록된 직원 정보가 삭제되어 다시 등록이 필요합니다.");
            setMessage("등록 정보가 없어 다시 등록이 필요합니다.");
            setIsLoading(false);
            router.push("/register-device");
            return;
          }

          const response = await fetch(`/api/attendance/${type}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              name: employee.name,
              birthDate: employee.birthDate,
              phoneLast4: employee.phoneLast4,
              lat,
              lng,
              accuracy,
              checkedAt,
              segment,
            }),
          });

          const data: AttendanceResponse = await response.json();

          if (data.success) {
            setMessage(data.message || `${actionLabel}이 정상 처리되었습니다.`);
          } else if (data.code === "contract_expired") {
            // 계약 기간이 끝났으면 계약서 화면으로 보냅니다. 쓸 계약서가 없으면 그 화면이 관리자 문의를 안내합니다.
            setMessage(data.message);
            alert(`${data.message}\n\n근로계약서 화면으로 이동합니다.`);
            router.push("/contract");
            return;
          } else {
            setMessage(data.message || "기록 전송에 실패했습니다.");
          }

          // 실패해도 다시 불러옵니다(다른 기기에서 이미 찍은 경우 버튼 상태를 맞추기 위해).
          fetchTodayAttendance(employee);
        } catch (error) {
          console.error(error);
          setMessage("서버 요청 중 오류가 발생했습니다.");
        } finally {
          setIsLoading(false);
        }
    };

    if (skipLocation) {
      await handlePosition(null);
      return;
    }

    getPositionWithFallback(
      () => setMessage(`${actionLabel} 처리 중... (GPS가 늦어 다른 방법으로 위치 확인 중)`),
      handlePosition,
      (error) => {
        console.error("geolocation error:", error);

        let errorMessage = "위치를 가져오지 못했습니다.";

        if (error.code === error.PERMISSION_DENIED) {
          errorMessage = "위치 권한이 거부되었습니다.";
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          errorMessage = "현재 위치를 확인할 수 없습니다.";
        } else if (error.code === error.TIMEOUT) {
          errorMessage = "위치 요청 시간이 초과되었습니다.";
        }

        // 서버까지 오지 못한 실패도 원인 확인용으로 남깁니다(attendance_failures). 실패해도 무시.
        fetch("/api/attendance/failure", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          body: JSON.stringify({
            name: employee.name,
            birthDate: employee.birthDate,
            phoneLast4: employee.phoneLast4,
            recordType: type === "check-in" ? "check_in" : "check_out",
            segment,
            geoErrorCode: error.code,
            message: errorMessage,
          }),
        }).catch(() => {});

        alert(errorMessage);
        setMessage(errorMessage);
        setIsLoading(false);
      }
    );
  };

  const handleToggleScheduleAvailable = (key: string) => {
    setWeeklySchedule((prev) =>
      prev.map((day) => {
        if (day.key !== key || day.isHoliday) return day;

        if (isTomorrowSchedule(day.fullDate)) {
          alert("다음날 스케줄은 전날에 수정할 수 없습니다.");
          return day;
        }

        const nextAvailable = !day.available;

        return {
          ...day,
          available: nextAvailable,
          shift: nextAvailable ? day.shift || "day" : null,
        };
      })
    );
  };

  const handleShiftChange = (key: string, shift: ShiftType) => {
    setWeeklySchedule((prev) =>
      prev.map((day) => {
        if (day.key !== key || day.isHoliday || !day.available) return day;

        if (isTomorrowSchedule(day.fullDate)) {
          alert("다음날 스케줄은 전날에 수정할 수 없습니다.");
          return day;
        }

        return {
          ...day,
          shift,
        };
      })
    );
  };

  const handleSubmitSchedule = async () => {
    if (!employee) return;

    const isUpdateMode = scheduleStatus === "submitted";

    const activeDays = weeklySchedule
      .filter((day) => !day.isHoliday && day.available)
      .map((day) => ({
        dayLabel: day.dayLabel,
        dateLabel: day.dateLabel,
        fullDate: day.fullDate,
        available: true,
        shift: day.shift || "day",
        shiftType: day.shift || "day",
        shiftLabel: day.shift === "night" ? "야간" : "주간",
      }));

    if (activeDays.length === 0) {
      alert("최소 1일 이상 출근 가능으로 선택해주세요.");
      return;
    }

    try {
      setIsScheduleSaving(true);

      const response = await fetch("/api/worker/schedule", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: employee.name,
          birthDate: employee.birthDate,
          phoneLast4: employee.phoneLast4,
          weekStartDate,
          weekEndDate,
          schedule: activeDays,
        }),
      });

      const data = await response.json();

      if (!data.success) {
        alert(data.message || "스케줄 제출에 실패했습니다.");
        return;
      }

      setScheduleStatus("submitted");
      setScheduleOpen(false);
      setMessage(
        isUpdateMode
          ? `${scheduleWeekTitle} 스케줄이 수정되었습니다.`
          : `${scheduleWeekTitle} 스케줄 제출이 완료되었습니다.`
      );

      await checkScheduleSubmitted(
        employee,
        weekStartDate,
        weekEndDate,
        weeklySchedule
      );
    } catch (error) {
      console.error(error);
      alert("스케줄 제출 중 오류가 발생했습니다.");
    } finally {
      setIsScheduleSaving(false);
    }
  };

  if (!employee) {
    return (
      <main style={pageStyle} className={notoSansKr.className}>
        {deviceCheckFailed ? (
          <div style={{ ...cardStyle, textAlign: "center" }}>
            <p style={{ margin: "0 0 16px", lineHeight: 1.6 }}>
              인터넷 연결이 불안정해서 확인하지 못했습니다.
              <br />
              다시 가입할 필요는 없습니다.
            </p>
            <button
              type="button"
              onClick={() => setDeviceCheckAttempt((n) => n + 1)}
              style={{
                width: "100%",
                padding: "14px",
                borderRadius: 12,
                border: "none",
                background: "#2563eb",
                color: "#fff",
                fontSize: 16,
                fontWeight: 700,
              }}
            >
              다시 시도
            </button>
          </div>
        ) : (
          <div style={cardStyle}>불러오는 중...</div>
        )}
      </main>
    );
  }

  const employeeWorkplace = String(
    employee.workplaceName || employee.workplace_name || ""
  ).trim();
  // 당근은 스케줄을 내지 않습니다. 출근하면 관리자 스케줄 조회에 자동으로 나옵니다(2026-10-30).
  const shouldShowSchedule =
    employeeWorkplace !== "헤모즈" &&
    employeeWorkplace !== "깨소금" &&
    employee?.employmentType !== "carrot";

  const isSchedulePending = scheduleStatus === "pending";
  const todayDateLabel = formatKstHeaderDate(now);
  const isPieceWorking =
    isHybrid && !!todaySummary.pieceCheckIn && !todaySummary.pieceCheckOut;
  const isPieceDone = isHybrid && !!todaySummary.pieceCheckOut;

  const todayWorkStatus = isPieceWorking
    ? "도급 근무 중"
    : isPieceDone
    ? "근무 완료"
    : todaySummary.checkOut
    ? "퇴근 완료"
    : todaySummary.checkIn
    ? "근무 중"
    : "대기 중";
  const todayWorkDescription =
    message ||
    (isPieceWorking
      ? "도급 근무 중입니다. 끝나면 [도급 퇴근]을 눌러주세요."
      : isPieceDone
      ? "오늘 근무가 완료되었습니다."
      : todaySummary.checkOut
      ? isHybrid
        ? "시급 근무가 끝났습니다. 도급 근무가 있으면 [도급 출근]을 눌러주세요."
        : "오늘 근무가 완료되었습니다."
      : todaySummary.checkIn
      ? "현재 근무 중입니다."
      : "아직 출근 기록이 없습니다.");

  // 누를 수 없는 버튼은 회색으로 표시합니다.
  const attendanceButtonStyle = (
    base: React.CSSProperties,
    enabled: boolean
  ): React.CSSProperties =>
    isLoading
      ? { ...base, opacity: 0.6, cursor: "not-allowed" }
      : enabled
      ? { ...base, cursor: "pointer" }
      : { ...base, ...disabledAttendanceButtonStyle };

  return (
    <main style={pageStyle} className={notoSansKr.className}>
      <section style={cardStyle}>
        <div style={headerWrapStyle}>
          <div>
            <h1 style={titleStyle}>통합 관리 시스템</h1>
            <p style={subtitleStyle}>
              <strong>{employee.name}</strong>님, 오늘도 좋은 하루 되세요.
            </p>
          </div>
          <div style={headerDateWrapStyle}>
            <div style={headerDateIconStyle}>📅</div>
            <div style={headerDateTextStyle}>{todayDateLabel}</div>
          </div>
        </div>

        {isContractLoading && (
          <div style={contractLoadingCardStyle}>근로계약서 확인 중...</div>
        )}

        {workerContract && (
          <div
            style={
              workerContract.status === "pending"
                ? contractPendingCardStyle
                : contractSignedCardStyle
            }
          >
            <div style={contractHeaderRowStyle}>
              <div style={contractTitleWrapStyle}>
                <div
                  style={
                    workerContract.status === "pending"
                      ? contractPendingIconStyle
                      : contractSignedIconStyle
                  }
                >
                  ✍️
                </div>
                <div>
                  <div style={contractTitleStyle}>근로계약서</div>
                  <div style={contractSubTitleStyle}>
                    {workerContract.contract_type === "freelance_11"
                      ? "11개월 용역계약서"
                      : "일용직 7일 근로계약서"}
                    {workerContract.contract_start_date &&
                    workerContract.contract_end_date
                      ? ` · ${workerContract.contract_start_date} ~ ${workerContract.contract_end_date}`
                      : ""}
                  </div>
                </div>
              </div>

              <div
                style={
                  workerContract.status === "pending"
                    ? contractPendingBadgeStyle
                    : contractSignedBadgeStyle
                }
              >
                {workerContract.status === "pending" ? "서명 필요" : "서명 완료"}
              </div>
            </div>

            <div style={contractInfoTextStyle}>
              {workerContract.status === "pending"
                ? "근로계약서 내용을 확인하고 서명을 완료해야 출퇴근 기능을 사용할 수 있습니다."
                : "서명이 완료된 계약서입니다."}
            </div>

            <button
              type="button"
              onClick={() => setIsContractOpen((prev) => !prev)}
              style={
                workerContract.status === "pending"
                  ? contractOpenPendingButtonStyle
                  : contractOpenSignedButtonStyle
              }
            >
              {isContractOpen ? "계약서 접기" : "계약서 확인하기"}
            </button>

            {isContractOpen && (
              <div style={contractViewerWrapStyle}>
                <div
                  style={contractHtmlBoxStyle}
                  dangerouslySetInnerHTML={{
                    __html: workerContract.content_html || "",
                  }}
                />

                {workerContract.status === "pending" && (
                  <div style={signatureBoxStyle}>
                    <label style={contractAgreeLabelStyle}>
                      <input
                        type="checkbox"
                        checked={contractAgree}
                        onChange={(event) =>
                          setContractAgree(event.target.checked)
                        }
                      />
                      <span>
                        위 근로계약서 내용을 모두 확인하였고 이에 동의합니다.
                      </span>
                    </label>

                    <div style={signatureGuideStyle}>
                      아래 서명란에 손가락으로 직접 서명해주세요.
                    </div>

                    <canvas
                      ref={signatureCanvasRef}
                      width={900}
                      height={260}
                      style={signatureCanvasStyle}
                      onMouseDown={startSignatureDrawing}
                      onMouseMove={drawSignature}
                      onMouseUp={stopSignatureDrawing}
                      onMouseLeave={stopSignatureDrawing}
                      onTouchStart={startSignatureDrawing}
                      onTouchMove={drawSignature}
                      onTouchEnd={stopSignatureDrawing}
                    />

                    <div style={signatureButtonRowStyle}>
                      <button
                        type="button"
                        onClick={clearSignature}
                        style={signatureClearButtonStyle}
                      >
                        서명 지우기
                      </button>

                      <button
                        type="button"
                        onClick={handleSignContract}
                        disabled={isSigningContract}
                        style={{
                          ...signatureSubmitButtonStyle,
                          opacity: isSigningContract ? 0.7 : 1,
                          cursor: isSigningContract
                            ? "not-allowed"
                            : "pointer",
                        }}
                      >
                        {isSigningContract ? "서명 저장 중..." : "서명 완료"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div style={todayWorkCardStyle}>
          <div style={todayWorkHeaderStyle}>
            <div style={todayWorkTitleWrapStyle}>
              <div style={todayWorkIconStyle}>👤</div>
              <div style={todayWorkTitleStyle}>오늘 근무</div>
            </div>
          </div>

          <div style={todayWorkPanelStyle}>
            <div style={todayStatusWrapStyle}>
              <div style={todayStatusIconStyle}>🕘</div>
              <div>
                <div style={todayStatusTextStyle}>{todayWorkStatus}</div>
                <div style={todayDescriptionStyle}>{todayWorkDescription}</div>
              </div>
            </div>

            <div style={todayInfoDividerStyle} />

            <div style={todayInfoRowsStyle}>
              <div style={todayInfoRowStyle}>
                <span style={todayInfoLabelStyle}>출근</span>
                <strong style={todayInfoValueStyle}>
                  {todaySummary.checkIn || "-"}
                </strong>
              </div>
              <div style={todayInfoRowStyle}>
                <span style={todayInfoLabelStyle}>퇴근</span>
                <strong style={todayInfoValueStyle}>
                  {todaySummary.checkOut || "-"}
                </strong>
              </div>
              <div style={todayInfoRowStyle}>
                <span style={todayInfoLabelStyle}>근무시간</span>
                <strong style={todayInfoValueStyle}>
                  {todaySummary.totalWorkMinutes > 0
                    ? formatMinutesToKorean(todaySummary.totalWorkMinutes)
                    : "-"}
                </strong>
              </div>
              {isHybrid && (
                <>
                  <div style={todayInfoRowStyle}>
                    <span style={todayInfoLabelStyle}>도급 출근</span>
                    <strong style={todayInfoValueStyle}>
                      {todaySummary.pieceCheckIn || "-"}
                    </strong>
                  </div>
                  <div style={todayInfoRowStyle}>
                    <span style={todayInfoLabelStyle}>도급 퇴근</span>
                    <strong style={todayInfoValueStyle}>
                      {todaySummary.pieceCheckOut || "-"}
                    </strong>
                  </div>
                </>
              )}
            </div>
          </div>

          <div style={buttonRowStyle}>
            <button
              onClick={() => sendAttendance("check-in")}
              disabled={isLoading || !canMainCheckIn}
              style={attendanceButtonStyle(primaryButtonStyle, canMainCheckIn)}
            >
              {isLoading ? "처리 중..." : "출근하기"}
            </button>

            <button
              onClick={() => sendAttendance("check-out")}
              disabled={isLoading || !canMainCheckOut}
              style={attendanceButtonStyle(secondaryButtonStyle, canMainCheckOut)}
            >
              {isLoading ? "처리 중..." : "퇴근하기"}
            </button>
          </div>

          {/* 시급+도급 직원만: 시급 근무 뒤 이어서(또는 도급만 하는 날) 도급 구간 기록 */}
          {isHybrid && (
            <div style={buttonRowStyle}>
              <button
                onClick={() => sendAttendance("check-in", "piece")}
                disabled={isLoading || !canPieceCheckIn}
                style={attendanceButtonStyle(pieceButtonStyle, canPieceCheckIn)}
              >
                {isLoading ? "처리 중..." : "도급 출근"}
              </button>

              <button
                onClick={() => sendAttendance("check-out", "piece")}
                disabled={isLoading || !canPieceCheckOut}
                style={attendanceButtonStyle(
                  pieceOutlineButtonStyle,
                  canPieceCheckOut
                )}
              >
                {isLoading ? "처리 중..." : "도급 퇴근"}
              </button>
            </div>
          )}

          <div style={noticeInlineStyle}>
            <div style={noticeIconStyle}>i</div>
            <div style={noticeTextBlockStyle}>
              <div>
                <span style={noticeEmphasisStyle}>12시 30분 이후</span> 퇴근은
                30분 단위로 10분 동안만 가능합니다.
              </div>
              <div>
                <span style={noticeEmphasisStyle}>12시 30분 이전</span> 퇴근은
                관리자에게 문의 바랍니다.
              </div>
              {!checkoutAvailability.enabled &&
                checkoutAvailability.nextAvailableLabel && (
                  <div>
                    다음 퇴근 가능 시간:{" "}
                    <strong>{checkoutAvailability.nextAvailableLabel}</strong>
                  </div>
                )}
            </div>
          </div>
        </div>

        {shouldShowSchedule && (
          <div
            id="weekly-schedule"
            style={
              isSchedulePending
                ? schedulePendingCardStyle
                : scheduleDoneCardStyle
            }
          >
          <div style={scheduleHeaderRowStyle}>
            <div style={scheduleTitleWrapStyle}>
              <div
                style={
                  isSchedulePending
                    ? schedulePendingIconStyle
                    : scheduleDoneIconStyle
                }
              >
                📅
              </div>
              <div>
                <div style={scheduleTitleStyle}>{scheduleWeekTitle} 스케줄</div>
                <div style={scheduleDateStyle}>
                  {isHolidayLoading ? "주간 일정 불러오는 중..." : weekRangeLabel}
                </div>
              </div>
            </div>

            <div
              style={
                isSchedulePending
                  ? schedulePendingBadgeStyle
                  : scheduleDoneBadgeStyle
              }
            >
              {isScheduleChecking
                ? "확인 중"
                : isSchedulePending
                ? "미제출"
                : "제출 완료"}
            </div>
          </div>

          <div style={{ marginBottom: "16px" }}>
            <div style={scheduleMainTextStyle}>
              {isScheduleChecking
                ? "제출 여부를 확인하고 있습니다."
                : isSchedulePending
                ? `${scheduleWeekTitle} 스케줄이 아직 제출되지 않았습니다.`
                : "스케줄 제출이 완료되었습니다."}
            </div>
            <div style={scheduleSubTextStyle}>
              {isScheduleChecking
                ? "잠시만 기다려주세요."
                : isSchedulePending
                ? "아래에서 출근 가능 요일과 주간/야간을 선택 후 제출해주세요."
                : "다음날 스케줄은 전날에 수정할 수 없고, 그 외 날짜는 수정 가능합니다."}
            </div>
          </div>

          <div style={scheduleMiniDayRowStyle}>
            {weeklySchedule.map((day) => (
              <div key={day.key} style={scheduleMiniDayCardStyle}>
                <div style={scheduleMiniDayLabelStyle}>{day.dayLabel}</div>
                <div style={scheduleMiniDayDateStyle}>{day.dateLabel}</div>
                <div
                  style={
                    day.isHoliday
                      ? scheduleHolidayStatusStyle
                      : day.available
                      ? isSchedulePending
                        ? schedulePendingDotStyle
                        : scheduleDoneDotStyle
                      : scheduleMiniEmptyDotStyle
                  }
                >
        {day.isHoliday ? (
  <span style={{ color: "#ef4444", fontWeight: 700 }}>공휴일</span>
) : day.available ? (
  <div
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      marginTop: "6px",
      padding: "3px 8px",
      borderRadius: "999px",
      fontSize: "11px",
      fontWeight: 700,
      background: day.shift === "night" ? "#ede9fe" : "#e0f2fe",
      color: day.shift === "night" ? "#6d28d9" : "#0369a1",
    }}
  >
    {day.shift === "night" ? "🌙 야간" : "☀️ 주간"}
  </div>
) : (
  <span style={{ color: "#9ca3af" }}>-</span>
)}
                </div>
              </div>
            ))}
          </div>

          {scheduleOpen && !isScheduleChecking && (
            <div style={scheduleEditorWrapStyle}>
              {weeklySchedule.map((day) => {
                if (day.isHoliday) {
                  return (
                    <div key={day.key} style={scheduleEditorHolidayRowStyle}>
                      <div style={scheduleEditorLeftStyle}>
                        <div style={scheduleEditorDayStyle}>
                          {day.dayLabel} ({day.dateLabel})
                        </div>
                        <div style={scheduleEditorHolidayTextStyle}>
                          {day.holidayName || "공휴일"} 자동 제외
                        </div>
                      </div>
                      <div style={scheduleEditorDashStyle}>-</div>
                    </div>
                  );
                }

                const isLockedTomorrow = isTomorrowSchedule(day.fullDate);

                return (
                  <div
                    key={day.key}
                    style={{
                      ...scheduleEditorRowStyle,
                      opacity: isLockedTomorrow ? 0.55 : 1,
                    }}
                  >
                    <div style={scheduleEditorLeftStyle}>
                      <div style={scheduleEditorDayStyle}>
                        {day.dayLabel} ({day.dateLabel})
                      </div>

                      <label style={scheduleCheckboxLabelStyle}>
                        <input
                          type="checkbox"
                          checked={day.available}
                          disabled={isLockedTomorrow}
                          onChange={() => handleToggleScheduleAvailable(day.key)}
                        />
                        <span>{isLockedTomorrow ? "전날 수정불가" : "출근 가능"}</span>
                      </label>

                      {day.available && (
                        <div style={scheduleShiftButtonRowStyle}>
                          <button
                            type="button"
                            disabled={isLockedTomorrow}
                            onClick={() => handleShiftChange(day.key, "day")}
                            style={{
                              ...(day.shift === "day"
                                ? scheduleShiftSelectedButtonStyle
                                : scheduleShiftButtonStyle),
                              cursor: isLockedTomorrow ? "not-allowed" : "pointer",
                            }}
                          >
                            주간
                          </button>

                          <button
                            type="button"
                            disabled={isLockedTomorrow}
                            onClick={() => handleShiftChange(day.key, "night")}
                            style={{
                              ...(day.shift === "night"
                                ? scheduleNightSelectedButtonStyle
                                : scheduleShiftButtonStyle),
                              cursor: isLockedTomorrow ? "not-allowed" : "pointer",
                            }}
                          >
                            야간
                          </button>
                        </div>
                      )}
                    </div>

                    <div
                      style={
                        day.available
                          ? scheduleSelectedBadgeStyle
                          : scheduleUnselectedBadgeStyle
                      }
                    >
                      {day.available
                        ? day.shift === "night"
                          ? "야간"
                          : "주간"
                        : "미선택"}
                    </div>
                  </div>
                );
              })}

              <div style={scheduleHelperTextStyle}>
                선택된 출근 가능 요일: <strong>{selectedScheduleCount}일</strong>
                {selectedNightScheduleCount > 0 && (
                  <>
                    {" "}/ 야간: <strong>{selectedNightScheduleCount}일</strong>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={handleSubmitSchedule}
                disabled={isScheduleSaving || isHolidayLoading || isScheduleChecking}
                style={{
                  ...scheduleSubmitButtonStyle,
                  opacity:
                    isScheduleSaving || isHolidayLoading || isScheduleChecking
                      ? 0.7
                      : 1,
                  cursor:
                    isScheduleSaving || isHolidayLoading || isScheduleChecking
                      ? "not-allowed"
                      : "pointer",
                }}
              >
                {isScheduleSaving
                  ? isSchedulePending
                    ? "제출 중..."
                    : "수정 중..."
                  : isSchedulePending
                  ? "스케줄 제출하기"
                  : "스케줄 수정하기"}
              </button>
            </div>
          )}

          {!scheduleOpen && !isScheduleChecking && (
            <button
              type="button"
              onClick={() => setScheduleOpen(true)}
              disabled={isHolidayLoading}
              style={{
                ...scheduleOpenButtonStyle,
                opacity: isHolidayLoading ? 0.7 : 1,
                cursor: isHolidayLoading ? "not-allowed" : "pointer",
              }}
            >
              {isHolidayLoading
                ? "주간 일정 불러오는 중..."
                : isSchedulePending
                ? "스케줄 제출하기"
                : "스케줄 수정하기"}
            </button>
          )}

          {scheduleOpen && !isScheduleChecking && (
            <button
              type="button"
              onClick={() => setScheduleOpen(false)}
              style={scheduleCloseButtonStyle}
            >
              입력 닫기
            </button>
          )}

          </div>
        )}


        <Link href="/worker/payroll" style={payrollLinkStyle}>
          <div style={payrollIconStyle}>💰</div>
          <div style={payrollTextWrapStyle}>
            <div style={payrollTitleStyle}>근로자 급여조회</div>
            <div style={payrollDescStyle}>
              실시간 주단위 급여 / 날짜별 조회 / 주급 명세서 확인
            </div>
          </div>
          <div style={payrollArrowStyle}>›</div>
        </Link>

        <Link href="/contract/mine" style={{ ...payrollLinkStyle, marginTop: "10px", border: "1px solid #e5e7eb", background: "#ffffff" }}>
          <div style={{ ...payrollIconStyle, backgroundColor: "#f3f4f6" }}>📄</div>
          <div style={payrollTextWrapStyle}>
            <div style={payrollTitleStyle}>내 계약서</div>
            <div style={payrollDescStyle}>서명한 근로계약서를 언제든 다시 받을 수 있습니다</div>
          </div>
          <div style={payrollArrowStyle}>›</div>
        </Link>

        {SHOW_WORKER_INQUIRY && (
        <Link href="/inquiry" style={{ ...payrollLinkStyle, marginTop: "10px", border: "1px solid #e5e7eb", background: "#ffffff" }}>
          <div style={{ ...payrollIconStyle, backgroundColor: "#f3f4f6" }}>💬</div>
          <div style={payrollTextWrapStyle}>
            <div style={payrollTitleStyle}>
              문의사항
              {inquiryNewAnswers > 0 && (
                <span
                  style={{
                    marginLeft: "6px",
                    backgroundColor: "#ef4444",
                    color: "#ffffff",
                    borderRadius: "999px",
                    padding: "2px 8px",
                    fontSize: "12px",
                    fontWeight: 800,
                    verticalAlign: "middle",
                  }}
                >
                  새 답변 {inquiryNewAnswers}
                </span>
              )}
            </div>
            <div style={payrollDescStyle}>궁금한 점을 남기면 관리자가 답변드립니다</div>
          </div>
          <div style={payrollArrowStyle}>›</div>
        </Link>
        )}

      </section>
    </main>
  );
}


const headerWrapStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: "10px",
  marginBottom: "20px",
};

const headerDateWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  color: "#64748b",
  fontSize: "13px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const headerDateIconStyle: React.CSSProperties = {
  width: "38px",
  height: "38px",
  minWidth: "38px",
  borderRadius: "12px",
  border: "1px solid #e2e8f0",
  backgroundColor: "#ffffff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  boxShadow: "0 6px 14px rgba(15, 23, 42, 0.05)",
};

const headerDateTextStyle: React.CSSProperties = {
  color: "#64748b",
  fontSize: "13px",
  fontWeight: 700,
  lineHeight: 1.4,
};

const todayWorkCardStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  backgroundColor: "#ffffff",
  borderRadius: "20px",
  padding: "14px",
  marginBottom: "16px",
  boxShadow: "0 10px 24px rgba(15, 23, 42, 0.06)",
};

const todayWorkHeaderStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  marginBottom: "14px",
};

const todayWorkTitleWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
};

const todayWorkIconStyle: React.CSSProperties = {
  width: "48px",
  height: "48px",
  minWidth: "48px",
  borderRadius: "16px",
  backgroundColor: "#eaf3ff",
  color: "#1d4ed8",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "22px",
};

const todayWorkTitleStyle: React.CSSProperties = {
  fontSize: "18px",
  fontWeight: 700,
  color: "#08224a",
  letterSpacing: "-0.01em",
};

const todayWorkPanelStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "stretch",
  gap: "12px",
  background: "linear-gradient(135deg, #f0f7ff 0%, #f8fbff 100%)",
  borderRadius: "18px",
  padding: "14px",
  marginBottom: "12px",
};

const todayStatusWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
  minWidth: 0,
};

const todayStatusIconStyle: React.CSSProperties = {
  width: "50px",
  height: "50px",
  minWidth: "50px",
  borderRadius: "999px",
  background: "linear-gradient(135deg, #60a5fa 0%, #2563eb 100%)",
  color: "#ffffff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "22px",
  boxShadow: "0 8px 14px rgba(37, 99, 235, 0.16)",
};

const todayStatusTextStyle: React.CSSProperties = {
  color: "#0b2a5b",
  fontSize: "clamp(20px, 7vw, 26px)",
  fontWeight: 700,
  lineHeight: 1.15,
  marginBottom: "4px",
  wordBreak: "keep-all",
};

const todayDescriptionStyle: React.CSSProperties = {
  color: "#475569",
  fontSize: "13px",
  fontWeight: 600,
  lineHeight: 1.45,
  wordBreak: "keep-all",
};

const todayInfoDividerStyle: React.CSSProperties = {
  width: "100%",
  height: "1px",
  minHeight: "1px",
  backgroundColor: "#dbeafe",
};

const todayInfoRowsStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

const todayInfoRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "12px",
};

const todayInfoLabelStyle: React.CSSProperties = {
  color: "#0f172a",
  fontSize: "13px",
  fontWeight: 700,
};

const todayInfoValueStyle: React.CSSProperties = {
  color: "#0f172a",
  fontSize: "13px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const noticeInlineStyle: React.CSSProperties = {
  display: "flex",
  gap: "8px",
  alignItems: "flex-start",
  marginTop: "8px",
  color: "#334155",
  fontSize: "13px",
  fontWeight: 600,
  lineHeight: 1.7,
  wordBreak: "keep-all",
};

const noticeIconStyle: React.CSSProperties = {
  width: "22px",
  height: "22px",
  minWidth: "22px",
  borderRadius: "999px",
  border: "2px solid #f97316",
  color: "#f97316",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "13px",
  fontWeight: 700,
  marginTop: "2px",
};

const noticeTextBlockStyle: React.CSSProperties = {
  flex: 1,
};

const noticeEmphasisStyle: React.CSSProperties = {
  color: "#f97316",
  fontWeight: 700,
};

const pageStyle: React.CSSProperties = {
  minHeight: "100vh",
  background: "linear-gradient(180deg, #f8fbff 0%, #f3f6fb 100%)",
  display: "flex",
  justifyContent: "center",
  alignItems: "flex-start",
  padding: "10px 8px 24px",
  fontFamily:
    `${notoSansKr.style.fontFamily}, "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif`,
  WebkitFontSmoothing: "antialiased",
  MozOsxFontSmoothing: "grayscale",
};

const cardStyle: React.CSSProperties = {
  width: "100%",
  maxWidth: "430px",
  backgroundColor: "#ffffff",
  borderRadius: "24px",
  padding: "18px 14px",
  boxShadow: "0 18px 36px rgba(15, 23, 42, 0.08)",
  border: "1px solid rgba(226, 232, 240, 0.9)",
};

const titleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: "clamp(22px, 8vw, 30px)",
  fontWeight: 700,
  color: "#08224a",
  letterSpacing: "-0.03em",
  lineHeight: 1.2,
  wordBreak: "keep-all",
};

const subtitleStyle: React.CSSProperties = {
  marginTop: "8px",
  marginBottom: 0,
  fontSize: "15px",
  color: "#0f172a",
  lineHeight: 1.55,
  wordBreak: "keep-all",
};

const buttonRowStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: "10px",
  marginBottom: "8px",
};

const primaryButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "15px 12px",
  border: "none",
  borderRadius: "16px",
  background: "linear-gradient(135deg, #08224a 0%, #0f3b7a 100%)",
  color: "#ffffff",
  fontSize: "15px",
  fontWeight: 700,
  boxShadow: "0 10px 18px rgba(8, 34, 74, 0.15)",
};

const secondaryButtonStyle: React.CSSProperties = {
  width: "100%",
  padding: "15px 12px",
  border: "1.5px solid #0f3b7a",
  borderRadius: "16px",
  backgroundColor: "#ffffff",
  color: "#08224a",
  fontSize: "15px",
  fontWeight: 700,
};

const pieceButtonStyle: React.CSSProperties = {
  ...primaryButtonStyle,
  background: "linear-gradient(135deg, #78350f 0%, #b45309 100%)",
  boxShadow: "0 10px 18px rgba(120, 53, 15, 0.15)",
};

const pieceOutlineButtonStyle: React.CSSProperties = {
  ...secondaryButtonStyle,
  border: "1.5px solid #b45309",
  color: "#78350f",
};

const disabledAttendanceButtonStyle: React.CSSProperties = {
  background: "#e5e7eb",
  border: "1.5px solid #e5e7eb",
  color: "#9ca3af",
  boxShadow: "none",
  cursor: "not-allowed",
};

const noticeBoxStyle: React.CSSProperties = {
  backgroundColor: "#fff7ed",
  border: "1px solid #fed7aa",
  borderRadius: "14px",
  padding: "14px 16px",
  marginBottom: "16px",
};

const noticeTitleStyle: React.CSSProperties = {
  fontSize: "13px",
  fontWeight: 700,
  color: "#9a3412",
  marginBottom: "4px",
};

const noticeTextStyle: React.CSSProperties = {
  fontSize: "14px",
  color: "#7c2d12",
  lineHeight: 1.6,
};

const payrollLinkStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
  textDecoration: "none",
  border: "1px solid #bfdbfe",
  background: "linear-gradient(135deg, #eff6ff 0%, #f8fbff 100%)",
  borderRadius: "18px",
  padding: "14px",
  marginBottom: 0,
  boxShadow: "0 8px 18px rgba(59, 130, 246, 0.07)",
};

const payrollIconStyle: React.CSSProperties = {
  width: "50px",
  height: "50px",
  minWidth: "50px",
  borderRadius: "16px",
  backgroundColor: "#dbeafe",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "24px",
};

const payrollTitleStyle: React.CSSProperties = {
  fontSize: "16px",
  fontWeight: 700,
  color: "#08224a",
  marginBottom: "4px",
};

const payrollDescStyle: React.CSSProperties = {
  fontSize: "12px",
  color: "#475569",
  lineHeight: 1.5,
  fontWeight: 600,
};


const payrollTextWrapStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
};

const payrollArrowStyle: React.CSSProperties = {
  width: "34px",
  height: "34px",
  minWidth: "34px",
  borderRadius: "999px",
  backgroundColor: "#ffffff",
  color: "#08224a",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "26px",
  fontWeight: 700,
  boxShadow: "0 6px 14px rgba(15, 23, 42, 0.07)",
};

const scheduleBaseCardStyle: React.CSSProperties = {
  borderRadius: "20px",
  padding: "14px",
  marginBottom: "16px",
  boxShadow: "0 10px 24px rgba(15, 23, 42, 0.05)",
};

const schedulePendingCardStyle: React.CSSProperties = {
  ...scheduleBaseCardStyle,
  background: "linear-gradient(135deg, #fff8f1 0%, #fffdf9 100%)",
  border: "1px solid #fed7aa",
};

const scheduleDoneCardStyle: React.CSSProperties = {
  ...scheduleBaseCardStyle,
  background: "linear-gradient(135deg, #f0f9ff 0%, #f8fbff 100%)",
  border: "1px solid #bfdbfe",
};

const scheduleHeaderRowStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "10px",
  marginBottom: "14px",
};

const scheduleTitleWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
};

const schedulePendingIconStyle: React.CSSProperties = {
  width: "46px",
  height: "46px",
  minWidth: "46px",
  borderRadius: "14px",
  backgroundColor: "#ffedd5",
  color: "#f97316",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "22px",
};

const scheduleDoneIconStyle: React.CSSProperties = {
  width: "46px",
  height: "46px",
  minWidth: "46px",
  borderRadius: "14px",
  backgroundColor: "#dbeafe",
  color: "#2563eb",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "22px",
};

const scheduleTitleStyle: React.CSSProperties = {
  fontSize: "18px",
  fontWeight: 700,
  color: "#08224a",
  letterSpacing: "-0.01em",
  marginBottom: "4px",
};

const scheduleDateStyle: React.CSSProperties = {
  fontSize: "13px",
  color: "#64748b",
  fontWeight: 700,
};

const schedulePendingBadgeStyle: React.CSSProperties = {
  padding: "7px 12px",
  borderRadius: "999px",
  backgroundColor: "#ffe4e6",
  color: "#dc2626",
  fontSize: "13px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const scheduleDoneBadgeStyle: React.CSSProperties = {
  padding: "7px 12px",
  borderRadius: "999px",
  backgroundColor: "#dbeafe",
  color: "#2563eb",
  fontSize: "13px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const scheduleMainTextStyle: React.CSSProperties = {
  fontSize: "16px",
  fontWeight: 700,
  marginBottom: "6px",
  color: "#08224a",
  letterSpacing: "-0.02em",
  lineHeight: 1.45,
  wordBreak: "keep-all",
};

const scheduleSubTextStyle: React.CSSProperties = {
  fontSize: "13px",
  color: "#475569",
  lineHeight: 1.6,
  fontWeight: 600,
  wordBreak: "keep-all",
};

const scheduleMiniDayRowStyle: React.CSSProperties = {
  display: "flex",
  gap: "8px",
  overflowX: "auto",
  WebkitOverflowScrolling: "touch",
  paddingBottom: "4px",
  marginBottom: "14px",
};

const scheduleMiniDayCardStyle: React.CSSProperties = {
  flex: "0 0 66px",
  border: "1px solid #e2e8f0",
  borderRadius: "16px",
  backgroundColor: "#ffffff",
  padding: "12px 6px",
  textAlign: "center",
  boxShadow: "0 6px 14px rgba(15, 23, 42, 0.04)",
};

const scheduleMiniDayLabelStyle: React.CSSProperties = {
  fontSize: "12px",
  fontWeight: 700,
  color: "#0f172a",
  marginBottom: "6px",
};

const scheduleMiniDayDateStyle: React.CSSProperties = {
  fontSize: "11px",
  color: "#334155",
  fontWeight: 700,
  marginBottom: "8px",
};

const scheduleHolidayStatusStyle: React.CSSProperties = {
  fontSize: "13px",
  fontWeight: 700,
  color: "#ef4444",
};

const schedulePendingDotStyle: React.CSSProperties = {
  fontSize: "22px",
  lineHeight: 1,
  color: "#ef4444",
};

const scheduleDoneDotStyle: React.CSSProperties = {
  fontSize: "22px",
  lineHeight: 1,
  color: "#3b82f6",
};

const scheduleMiniEmptyDotStyle: React.CSSProperties = {
  fontSize: "22px",
  lineHeight: 1,
  color: "#9ca3af",
};

const scheduleEditorWrapStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "12px",
  marginBottom: "14px",
};

const scheduleEditorRowStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: "10px",
  border: "1px solid #fecaca",
  backgroundColor: "#ffffff",
  borderRadius: "14px",
  padding: "13px 12px",
};

const scheduleEditorHolidayRowStyle: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: "10px",
  border: "1px solid #e5e7eb",
  backgroundColor: "#fff7f7",
  borderRadius: "14px",
  padding: "13px 12px",
};

const scheduleEditorLeftStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

const scheduleEditorDayStyle: React.CSSProperties = {
  fontSize: "14px",
  fontWeight: 700,
  color: "#111827",
};

const scheduleEditorHolidayTextStyle: React.CSSProperties = {
  fontSize: "14px",
  color: "#dc2626",
  fontWeight: 700,
};

const scheduleCheckboxLabelStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  fontSize: "13px",
  color: "#374151",
  fontWeight: 600,
};

const scheduleShiftButtonRowStyle: React.CSSProperties = {
  display: "flex",
  gap: "8px",
  flexWrap: "wrap",
};

const scheduleShiftButtonStyle: React.CSSProperties = {
  border: "1px solid #d1d5db",
  borderRadius: "999px",
  backgroundColor: "#ffffff",
  color: "#374151",
  padding: "8px 12px",
  fontSize: "13px",
  fontWeight: 700,
  cursor: "pointer",
};

const scheduleShiftSelectedButtonStyle: React.CSSProperties = {
  ...scheduleShiftButtonStyle,
  border: "1px solid #ef4444",
  backgroundColor: "#fee2e2",
  color: "#dc2626",
};

const scheduleNightSelectedButtonStyle: React.CSSProperties = {
  ...scheduleShiftButtonStyle,
  border: "1px solid #6366f1",
  backgroundColor: "#e0e7ff",
  color: "#4338ca",
};

const scheduleEditorDashStyle: React.CSSProperties = {
  fontSize: "18px",
  color: "#9ca3af",
  fontWeight: 700,
};

const scheduleSelectedBadgeStyle: React.CSSProperties = {
  minWidth: "72px",
  textAlign: "center",
  padding: "8px 12px",
  borderRadius: "999px",
  backgroundColor: "#fee2e2",
  color: "#dc2626",
  fontSize: "13px",
  fontWeight: 700,
};

const scheduleUnselectedBadgeStyle: React.CSSProperties = {
  minWidth: "72px",
  textAlign: "center",
  padding: "8px 12px",
  borderRadius: "999px",
  backgroundColor: "#f3f4f6",
  color: "#6b7280",
  fontSize: "13px",
  fontWeight: 700,
};

const scheduleHelperTextStyle: React.CSSProperties = {
  fontSize: "13px",
  color: "#374151",
  marginTop: "2px",
  lineHeight: 1.5,
};

const scheduleOpenButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  border: "none",
  textAlign: "center",
  padding: "15px 16px",
  borderRadius: "16px",
  background: "linear-gradient(135deg, #08224a 0%, #0f3b7a 100%)",
  color: "#ffffff",
  fontSize: "16px",
  fontWeight: 700,
  cursor: "pointer",
  marginBottom: "14px",
  boxShadow: "0 10px 18px rgba(8, 34, 74, 0.12)",
};

const scheduleCloseButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  border: "1px solid #cbd5e1",
  textAlign: "center",
  padding: "13px 16px",
  borderRadius: "16px",
  backgroundColor: "#ffffff",
  color: "#334155",
  fontSize: "15px",
  fontWeight: 700,
  cursor: "pointer",
};

const scheduleSubmitButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  border: "none",
  textAlign: "center",
  padding: "15px 16px",
  borderRadius: "16px",
  background: "linear-gradient(135deg, #08224a 0%, #0f3b7a 100%)",
  color: "#ffffff",
  fontSize: "16px",
  fontWeight: 700,
};

const scheduleDoneButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "center",
  padding: "16px 20px",
  borderRadius: "14px",
  backgroundColor: "#dbeafe",
  color: "#2563eb",
  fontSize: "18px",
  fontWeight: 700,
};

const statusBoxStyle: React.CSSProperties = {
  backgroundColor: "#f9fafb",
  border: "1px solid #e5e7eb",
  borderRadius: "14px",
  padding: "16px",
  marginBottom: "16px",
};

const statusHeaderStyle: React.CSSProperties = {
  fontSize: "14px",
  fontWeight: 700,
  color: "#6b7280",
  marginBottom: "6px",
};

const statusTextStyle: React.CSSProperties = {
  margin: 0,
  fontSize: "16px",
  color: "#111827",
  fontWeight: 600,
};

const todaySummarySectionStyle: React.CSSProperties = {
  border: "1px solid #bfdbfe",
  backgroundColor: "#f8fbff",
  borderRadius: "16px",
  padding: "14px",
  marginBottom: "16px",
};

const todaySummaryHeaderStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "12px",
  marginBottom: "14px",
};

const todaySummaryTitleWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
};

const todaySummaryIconStyle: React.CSSProperties = {
  width: "40px",
  height: "40px",
  minWidth: "40px",
  borderRadius: "12px",
  backgroundColor: "#dbeafe",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "20px",
};

const todaySummaryTitleStyle: React.CSSProperties = {
  fontSize: "18px",
  fontWeight: 700,
  color: "#111827",
};

const todaySummaryEmptyStyle: React.CSSProperties = {
  padding: "16px",
  borderRadius: "12px",
  backgroundColor: "#ffffff",
  color: "#6b7280",
  border: "1px dashed #d1d5db",
};

const todaySummaryGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr auto 1fr auto 1fr",
  alignItems: "stretch",
  gap: "0",
  backgroundColor: "#ffffff",
  borderRadius: "14px",
  border: "1px solid #dbeafe",
  overflow: "hidden",
};

const todaySummaryItemStyle: React.CSSProperties = {
  padding: "20px 14px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "8px",
};

const todaySummaryDividerStyle: React.CSSProperties = {
  width: "1px",
  backgroundColor: "#e5e7eb",
};

const todaySummaryLabelStyle: React.CSSProperties = {
  fontSize: "14px",
  color: "#6b7280",
  fontWeight: 700,
};

const todaySummaryValueStyle: React.CSSProperties = {
  fontSize: "22px",
  color: "#111827",
  fontWeight: 700,
  textAlign: "center",
  lineHeight: 1.2,
};

const todaySummaryPillStyle: React.CSSProperties = {
  padding: "6px 10px",
  borderRadius: "999px",
  backgroundColor: "#3b82f6",
  color: "#ffffff",
  fontSize: "13px",
  fontWeight: 700,
};

const contractLoadingCardStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  backgroundColor: "#f9fafb",
  borderRadius: "16px",
  padding: "16px",
  marginBottom: "16px",
  color: "#374151",
  fontSize: "15px",
  fontWeight: 700,
};

const contractBaseCardStyle: React.CSSProperties = {
  borderRadius: "18px",
  padding: "18px 16px",
  marginBottom: "16px",
};

const contractPendingCardStyle: React.CSSProperties = {
  ...contractBaseCardStyle,
  backgroundColor: "#fff7ed",
  border: "1px solid #fb923c",
};

const contractSignedCardStyle: React.CSSProperties = {
  ...contractBaseCardStyle,
  backgroundColor: "#f0fdf4",
  border: "1px solid #86efac",
};

const contractHeaderRowStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "10px",
  marginBottom: "12px",
};

const contractTitleWrapStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
};

const contractPendingIconStyle: React.CSSProperties = {
  width: "54px",
  height: "54px",
  minWidth: "54px",
  borderRadius: "14px",
  backgroundColor: "#f97316",
  color: "#ffffff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "26px",
};

const contractSignedIconStyle: React.CSSProperties = {
  width: "54px",
  height: "54px",
  minWidth: "54px",
  borderRadius: "14px",
  backgroundColor: "#22c55e",
  color: "#ffffff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: "26px",
};

const contractTitleStyle: React.CSSProperties = {
  fontSize: "18px",
  fontWeight: 700,
  color: "#111827",
  marginBottom: "4px",
};

const contractSubTitleStyle: React.CSSProperties = {
  fontSize: "13px",
  color: "#6b7280",
  lineHeight: 1.5,
  fontWeight: 700,
};

const contractPendingBadgeStyle: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: "999px",
  backgroundColor: "#ffedd5",
  color: "#c2410c",
  fontSize: "14px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const contractSignedBadgeStyle: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: "999px",
  backgroundColor: "#dcfce7",
  color: "#15803d",
  fontSize: "14px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const contractInfoTextStyle: React.CSSProperties = {
  fontSize: "15px",
  color: "#374151",
  lineHeight: 1.6,
  marginBottom: "14px",
  fontWeight: 600,
};

const contractOpenPendingButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  border: "none",
  textAlign: "center",
  padding: "15px 18px",
  borderRadius: "14px",
  backgroundColor: "#f97316",
  color: "#ffffff",
  fontSize: "17px",
  fontWeight: 700,
  cursor: "pointer",
};

const contractOpenSignedButtonStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  border: "none",
  textAlign: "center",
  padding: "15px 18px",
  borderRadius: "14px",
  backgroundColor: "#22c55e",
  color: "#ffffff",
  fontSize: "17px",
  fontWeight: 700,
  cursor: "pointer",
};

const contractViewerWrapStyle: React.CSSProperties = {
  marginTop: "14px",
  display: "flex",
  flexDirection: "column",
  gap: "14px",
};

const contractHtmlBoxStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  backgroundColor: "#ffffff",
  borderRadius: "14px",
  padding: "14px",
  maxHeight: "420px",
  overflow: "auto",
  WebkitOverflowScrolling: "touch",
  fontSize: "13px",
};

const signatureBoxStyle: React.CSSProperties = {
  border: "1px solid #fed7aa",
  backgroundColor: "#ffffff",
  borderRadius: "14px",
  padding: "14px",
};

const contractAgreeLabelStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: "10px",
  fontSize: "14px",
  color: "#111827",
  fontWeight: 700,
  lineHeight: 1.5,
  marginBottom: "12px",
};

const signatureGuideStyle: React.CSSProperties = {
  fontSize: "13px",
  color: "#6b7280",
  fontWeight: 700,
  marginBottom: "8px",
};

const signatureCanvasStyle: React.CSSProperties = {
  width: "100%",
  height: "160px",
  border: "1px solid #d1d5db",
  borderRadius: "12px",
  backgroundColor: "#ffffff",
  touchAction: "none",
  display: "block",
};

const signatureButtonRowStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "10px",
  marginTop: "12px",
};

const signatureClearButtonStyle: React.CSSProperties = {
  flex: 1,
  border: "1px solid #d1d5db",
  textAlign: "center",
  padding: "14px 12px",
  borderRadius: "14px",
  backgroundColor: "#ffffff",
  color: "#374151",
  fontSize: "15px",
  fontWeight: 700,
  cursor: "pointer",
};

const signatureSubmitButtonStyle: React.CSSProperties = {
  flex: 1,
  border: "none",
  textAlign: "center",
  padding: "14px 12px",
  borderRadius: "14px",
  backgroundColor: "#111827",
  color: "#ffffff",
  fontSize: "15px",
  fontWeight: 700,
};