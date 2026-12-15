"use client";

import {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import ScheduleTab from "./components/ScheduleTab";
import DbSizeTab from "./components/DbSizeTab";
import EContractTab from "./components/EContractTab";
import InquiryTab from "./components/InquiryTab";
import { EmployeeMarkButton, useEmployeeMarks } from "./components/EmployeeMarkButton";
import SmsWorkerBanner from "./components/SmsWorkerBanner";
import {
  cell,
  downloadXlsx,
  downloadXlsxNoHeader,
  textCell,
} from "@/app/lib/excelExport";
import { summarizePayrollByEmployee } from "@/app/lib/payrollSummary";
import { getWorkplaceBadgeColor } from "@/app/lib/workplaceBadge";
import {
  calcRenewalDates,
  renewalConfirmText,
} from "@/app/lib/contractRenewal";
import {
  CONTRACT_TYPE_LABEL,
  SEGMENT_TYPE_LABEL,
  getDailyWage,
  toContractType,
  type ContractType,
  type SegmentType,
} from "@/app/lib/contractType";
import { calcDayPay } from "@/app/lib/dayPay";
import {
  OVERNIGHT_CHECKOUT_CUTOFF_HOUR,
  addDaysToDateKey,
  attendanceWorkDateKey,
} from "@/app/lib/workTime";
import {
  ROWS_PER_FILE,
  buildBankTransferRows,
  buildTransferFileName,
} from "@/app/lib/bankTransfer";

type AdminRecord = {
  id: number;
  record_type: string;
  lat: number;
  lng: number;
  checked_at: string;
  created_at: string;
  employee_id: number;
  hourly_wage_snapshot?: number | null;
  /** hourly=시급 구간, piece=도급 구간 */
  segment_type?: string | null;
  piece_daily_wage_snapshot?: number | null;
  employees: {
    id: number;
    name: string;
    phone?: string;
    resident_number?: string;
    resident_number_masked?: string;
    bank_name?: string;
    account_number?: string;
    is_active?: boolean;
    hourly_wage?: number;
    contract_start_date?: string | null;
    contract_end_date?: string | null;
    workplace_name?: string | null;
    employment_type?: string | null;
    schedule_group?: string | null;
  } | null;
};

/** 관리자가 직접 지정한 하루치 세전급여. */
type PayOverrideItem = {
  employeeId: number;
  date: string;
  grossPay: number;
  memo: string | null;
};

type AdminAttendanceResponse = {
  success: boolean;
  records?: AdminRecord[];
  payOverrides?: PayOverrideItem[];
  payOverrideWarning?: string | null;
  message?: string;
};

type PayOverrideResponse = {
  success: boolean;
  changed?: boolean;
  message?: string;
};

type Employee = {
  id: number;
  name: string;
  phone: string;
  resident_number: string;
  resident_number_masked?: string;
  bank_name: string;
  account_number: string;
  workplace_name?: string | null;
  employment_type?: string | null;
  schedule_group?: string | null;
  is_active: boolean;
  created_at?: string;
  hourly_wage?: number;
  contract_type?: string | null;
  daily_wage?: number | null;
  /** 기기 재연결 코드 만료 시각. 지금보다 뒤면 발급된 코드가 살아 있다(코드 값은 내려오지 않음). */
  reconnect_expires_at?: string | null;
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  first_hire_date?: string | null;
};

type EmployeeListResponse = {
  success: boolean;
  employees?: Employee[];
  message?: string;
};

type GroupedAttendanceRow = {
  key: string;
  /** 시급 / 도급 / 시급+도급. 수정 모드에서 어떤 입력칸을 보일지 정한다. */
  contractType: ContractType;
  employeeId: number;
  employeeName: string;
  residentPrefix: string;
  workplaceName: string;
  date: string;
  checkIn: string | null;
  checkOut: string | null;
  checkInRecordId: number | null;
  checkOutRecordId: number | null;
  workMinutes: number | null;
  /** 출근만 있고 퇴근이 없는 지난 날. 급여 0원. */
  missingCheckOut: boolean;
  /** 그 날 시급 구간 기록이 있는지(없으면 "도급만" 한 날) */
  hasHourly: boolean;
  /** 시급분 자동 계산액(시급 출퇴근 완료일 때) */
  hourlyPay: number | null;
  pieceCheckIn: string | null;
  pieceCheckOut: string | null;
  pieceCheckInRecordId: number | null;
  pieceCheckOutRecordId: number | null;
  /** 도급분(일급 스냅샷). 도급 출퇴근 완료일 때만 0 초과 */
  piecePay: number;
  /** 도급 구간 실제 근무시간(분) */
  pieceElapsedMinutes: number | null;
  /** 도급 출근만 있고 퇴근이 없는 지난 날 → 일급 미지급 */
  pieceMissingCheckOut: boolean;
  /** 기록에 일급 스냅샷이 없어 현재 일급으로 계산함 */
  pieceUsedFallbackWage: boolean;
  hourlyWage: number;
  /** 실제로 쓰이는 금액. 수정값이 있으면 수정값, 없으면 자동 계산값. */
  grossPay: number | null;
  netPay: number | null;
  /** 근무시간 × 시급으로 계산한 원래 금액. 수정값과 비교해 보여주기 위한 값. */
  autoGrossPay: number | null;
  /** 관리자가 직접 지정한 금액. 자동 계산이면 null. */
  payOverride: number | null;
  statusText: string;
  statusColor: string;
  statusBg: string;
};

type AttendanceUpdateResponse = {
  success: boolean;
  message?: string;
};

type PayrollRow = {
  employeeId: string;
  employeeName: string;
  workplaceName?: string | null;
  weekStart: string;
  weekEnd: string;
  totalHours: number;
  hourlyWage: number;
  basePay: number;
  weeklyAllowance: number;
  grossPay: number;
  netPay: number;
};

type PayrollResponse = {
  success: boolean;
  payrolls?: PayrollRow[];
  message?: string;
};


type ReconnectIssueResponse = {
  success: boolean;
  reconnectCode?: string;
  expiresAt?: string;
  message?: string;
};

type ReconnectCodeInfo = {
  code: string;
  expiresAt: string;
};

type WorkplaceName = "장사꾼" | "헤모즈" | "깨소금" | "로엔티크";
const WORKPLACE_NAMES: WorkplaceName[] = ["장사꾼", "헤모즈", "깨소금", "로엔티크"];

/** 선택된 근무지가 없으면 "전체"로 봅니다. */
function matchesWorkplaceFilter(selected: WorkplaceName[], workplaceName: string) {
  return selected.length === 0 || selected.includes(workplaceName as WorkplaceName);
}

/** 근무지 다중선택 필터. 칩을 눌러 켜고 끄며, "전체"는 선택을 모두 해제합니다. */
function WorkplaceMultiFilter({
  selected,
  onChange,
}: {
  selected: WorkplaceName[];
  onChange: (next: WorkplaceName[]) => void;
}) {
  const toggle = (name: WorkplaceName) => {
    const next = selected.includes(name)
      ? selected.filter((item) => item !== name)
      : WORKPLACE_NAMES.filter((item) => item === name || selected.includes(item));

    onChange(next.length === WORKPLACE_NAMES.length ? [] : next);
  };

  const chipStyle = (active: boolean): CSSProperties => ({
    // 옆 입력칸과 높이를 맞춥니다.
    padding: "13px 12px",
    borderRadius: 999,
    border: active ? "1px solid #111827" : "1px solid #d1d5db",
    background: active ? "#111827" : "#fff",
    color: active ? "#fff" : "#374151",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  return (
    <div style={{ display: "flex", flexWrap: "nowrap", gap: 6 }}>
      <button type="button" onClick={() => onChange([])} style={chipStyle(selected.length === 0)}>
        전체
      </button>
      {WORKPLACE_NAMES.map((name) => (
        <button
          key={name}
          type="button"
          onClick={() => toggle(name)}
          style={chipStyle(selected.includes(name))}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
type StatusFilter = "전체" | "활성" | "비활성";

const JANGSAGGUN_SCHEDULE_GROUP_OPTIONS = [
  { value: "", label: "선택안함" },
  { value: "랄라", label: "랄라" },
  { value: "모아림", label: "모아림" },
  { value: "몽글솜", label: "몽글솜" },
  { value: "택배", label: "택배" },
  { value: "자수", label: "자수" },
  { value: "꽃메이커", label: "꽃메이커" },
  { value: "알메이커", label: "알메이커" },
];

const HEMOZ_SCHEDULE_GROUP_OPTIONS = [
  { value: "", label: "선택안함" },
  { value: "오픈", label: "오픈" },
  { value: "주간", label: "주간" },
];

const KKAESOGEUM_SCHEDULE_GROUP_OPTIONS = [
  { value: "", label: "선택안함" },
];

function getScheduleGroupOptions(workplaceName: WorkplaceName) {
  if (workplaceName === "헤모즈") {
    return HEMOZ_SCHEDULE_GROUP_OPTIONS;
  }

  if (workplaceName === "깨소금" || workplaceName === "로엔티크") {
    return KKAESOGEUM_SCHEDULE_GROUP_OPTIONS;
  }

  return JANGSAGGUN_SCHEDULE_GROUP_OPTIONS;
}

function isValidScheduleGroupForWorkplace(
  workplaceName: WorkplaceName,
  scheduleGroup: string
) {
  return getScheduleGroupOptions(workplaceName).some(
    (option) => option.value === scheduleGroup
  );
}


// 직원 상태 필터. is_active 는 employees 테이블의 boolean 컬럼입니다.
// 목록의 상태 뱃지(employee.is_active ? "활성" : "비활성")와 같은 truthy 기준으로 판정합니다.
function matchesStatusFilter(
  isActive: boolean | undefined,
  statusFilter: StatusFilter
) {
  if (statusFilter === "전체") return true;

  const isActiveEmployee = Boolean(isActive);

  return statusFilter === "활성" ? isActiveEmployee : !isActiveEmployee;
}

export default function AdminPage() {
  const router = useRouter();

  const [tab, setTab] = useState<
    | "attendance"
    | "employees"
    | "payroll"
    | "contracts"
    | "econtracts"
    | "schedule"
    | "dbSize"
    | "inquiries"
  >("attendance");

  // 문의사항 탭 버튼에 답변 대기 수 표시(2026-11-26)
  const [inquiryPending, setInquiryPending] = useState(0);

  useEffect(() => {
    fetch("/api/admin/inquiries", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.success) setInquiryPending(j.pendingCount ?? 0);
      })
      .catch(() => undefined);
  }, []);

  const [selectedWorkplaces, setSelectedWorkplaces] = useState<WorkplaceName[]>(
    []
  );

  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>("전체");

  const [startDate, setStartDate] = useState(() => {
    const today = new Date();
    return today.toISOString().slice(0, 10);
  });

  const [endDate, setEndDate] = useState(() => {
    const today = new Date();
    return today.toISOString().slice(0, 10);
  });

  const [records, setRecords] = useState<AdminRecord[]>([]);
  const [attendanceLoading, setAttendanceLoading] = useState(true);
  const [attendanceMessage, setAttendanceMessage] = useState("");
  const [attendanceSearch, setAttendanceSearch] = useState("");

  const [employees, setEmployees] = useState<Employee[]>([]);
  // 당근 직원 평가 표시 ○ △ ✕ — 스케줄 조회 탭과 같은 값(2026-11-30)
  const { marks: employeeMarks, cycle: cycleEmployeeMark } = useEmployeeMarks();
  const [employeeLoading, setEmployeeLoading] = useState(false);
  const [employeeMessage, setEmployeeMessage] = useState("");
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [contractSearch, setContractSearch] = useState("");
  // 근로계약서 탭 고용형태 보기(2026-12-03): 전체 / 고정 / 당근
  const [contractTypeFilter, setContractTypeFilter] = useState<"all" | "fixed" | "carrot">("all");

  const [payrollRows, setPayrollRows] = useState<PayrollRow[]>([]);
  const [payrollLoading, setPayrollLoading] = useState(false);
  // 급여 표 세후 급여 정렬. 머리글을 누를 때마다 높은순 → 낮은순 → 이름순(기본).
  const [netPaySort, setNetPaySort] = useState<"desc" | "asc" | null>(null);
  // 은행제출용 제외 직원 목록 펼침 여부(기본 접힘)
  const [bankExcludedOpen, setBankExcludedOpen] = useState(false);
  const [payrollMessage, setPayrollMessage] = useState("");

  const [editingEmployeeId, setEditingEmployeeId] = useState<number | null>(
    null
  );
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editResidentNumber, setEditResidentNumber] = useState("");
  const [editBankName, setEditBankName] = useState("");
  const [editAccountNumber, setEditAccountNumber] = useState("");
  const [editWorkplaceName, setEditWorkplaceName] =
    useState<WorkplaceName>("장사꾼");
  const [editEmploymentType, setEditEmploymentType] = useState<"fixed" | "carrot">(
    "fixed"
  );
  const [editScheduleGroup, setEditScheduleGroup] = useState("");
  const [editContractType, setEditContractType] =
    useState<ContractType>("hourly");
  // 도급일 때만 쓰는 일당(원). 빈 문자열 = 미입력.
  const [editDailyWage, setEditDailyWage] = useState("");
  // 시급(원). 시급 / 시급+도급일 때 입력. 목록 행에 있던 [시급저장] 이 직원 수정 화면으로 옮겨졌다.
  const [editHourlyWage, setEditHourlyWage] = useState("");

  const [editingAttendanceKey, setEditingAttendanceKey] = useState<
    string | null
  >(null);
  const [editCheckInTime, setEditCheckInTime] = useState("");
  const [editCheckOutTime, setEditCheckOutTime] = useState("");
  // 도급 구간 수정값 (시급+도급 / 도급 직원)
  const [editPieceCheckInTime, setEditPieceCheckInTime] = useState("");
  const [editPieceCheckOutTime, setEditPieceCheckOutTime] = useState("");
  // 빈 문자열 = 자동 계산. 숫자를 넣으면 그 날 "시급분"이 그 금액으로 고정됩니다.
  // 도급 일급은 직접지정과 무관하게 따로 더해집니다(app/lib/dayPay.ts).
  const [editGrossPay, setEditGrossPay] = useState("");
  const [attendanceSaving, setAttendanceSaving] = useState(false);

  const [payOverrideItems, setPayOverrideItems] = useState<PayOverrideItem[]>(
    []
  );

  // 갱신 요청이 가는 동안 같은 버튼을 다시 못 누르게 합니다.
  const [renewingContractId, setRenewingContractId] = useState<number | null>(
    null
  );

  // 수동 출퇴근 추가는 행 단위로 입력합니다.
  // 직원마다 날짜·출퇴근시간이 다르기 때문에 한 줄에 하나씩 담습니다.
  const [manualRows, setManualRows] = useState<ManualRow[]>(() => [
    createManualRow(),
  ]);
  const [manualSubmitting, setManualSubmitting] = useState(false);

  const [reconnectLoadingId, setReconnectLoadingId] = useState<number | null>(
    null
  );
  const [reconnectInfoMap, setReconnectInfoMap] = useState<
    Record<number, ReconnectCodeInfo>
  >({});

  const handleLogout = async () => {
    await fetch("/api/admin/logout", {
      method: "POST",
    });

    router.push("/admin/login");
    router.refresh();
  };

  const fetchRecords = async () => {
    try {
      setAttendanceLoading(true);

      const response = await fetch("/api/admin/attendance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startDate,
          endDate,
        }),
      });

      const data: AdminAttendanceResponse = await response.json();

      if (data.success && data.records) {
        setRecords(data.records);
        setPayOverrideItems(data.payOverrides || []);
        // 마이그레이션 전이라 금액 수정 기능이 아직 꺼져 있는 경우입니다.
        // 조용히 넘어가면 수정이 안 되는 이유를 알 수 없습니다.
        setAttendanceMessage(data.payOverrideWarning || "");
      } else {
        setRecords([]);
        setPayOverrideItems([]);
        setAttendanceMessage(data.message || "기록 조회 실패");
      }
    } catch (error) {
      console.error(error);
      setRecords([]);
      setPayOverrideItems([]);
      setAttendanceMessage("서버 요청 중 오류 발생");
    } finally {
      setAttendanceLoading(false);
    }
  };

  // 근로계약 11개월 갱신.
  // 확인창과 서버가 같은 계산 함수(app/lib/contractRenewal.ts)를 씁니다.
  const renewContract = async (emp: Employee) => {
    const currentEnd = emp.contract_end_date || "";

    if (!currentEnd) {
      alert("만료일이 없어 갱신할 수 없습니다(무기계약 또는 미입력).");
      return;
    }

    const dates = calcRenewalDates(currentEnd);

    if (!dates) {
      alert("계약 만료일이 올바른 날짜가 아닙니다.");
      return;
    }

    const confirmed = window.confirm(
      `${emp.name} 님 근로계약을 11개월 갱신합니다.\n\n${renewalConfirmText(currentEnd, dates)}`
    );

    if (!confirmed) return;

    setRenewingContractId(emp.id);

    try {
      const response = await fetch(
        `/api/admin/employees/${emp.id}/renew-contract`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          // 화면에서 본 만료일을 같이 보냅니다.
          // 그 사이 바뀌었으면 서버가 아무것도 바꾸지 않고 거부합니다.
          body: JSON.stringify({ expectedEnd: currentEnd }),
        }
      );

      const data = await response.json();

      if (!data.success) {
        alert(data.message || "갱신 실패");

        // 이미 바뀐 경우 이 행만 실제 값으로 맞춥니다.
        // 전체를 다시 불러오면 다른 행에 입력 중이던 값이 날아갑니다.
        if (data.code === "stale") {
          setEmployees((prev) =>
            prev.map((p) =>
              p.id === emp.id
                ? {
                    ...p,
                    contract_start_date: data.currentStart ?? null,
                    contract_end_date: data.currentEnd ?? null,
                  }
                : p
            )
          );
        }

        return;
      }

      setEmployees((prev) =>
        prev.map((p) =>
          p.id === emp.id
            ? {
                ...p,
                contract_start_date: data.newStart,
                contract_end_date: data.newEnd,
                first_hire_date: data.firstHireDate ?? p.first_hire_date ?? null,
              }
            : p
        )
      );

      alert(
        [
          data.message,
          data.firstHireFilled
            ? `첫입사일이 비어 있어 직전 계약 시작일 ${data.firstHireDate} 로 채웠습니다.`
            : "",
          data.contractRequested
            ? "직원이 앱을 열면 새 11개월 전자 근로계약서가 뜹니다(서명 대기)."
            : "전자 근로계약서는 만들지 않았습니다(계약서 대상이 아닌 직원이거나 이미 서명 대기 중).",
        ]
          .filter(Boolean)
          .join("\n")
      );
    } catch (error) {
      console.error(error);
      alert("갱신 중 오류 발생");
    } finally {
      setRenewingContractId(null);
    }
  };

  const fetchEmployees = async () => {
    try {
      setEmployeeLoading(true);

      const response = await fetch("/api/admin/employees");
      const data: EmployeeListResponse = await response.json();

      if (data.success && data.employees) {
        setEmployees(data.employees);
        setEmployeeMessage("");

      } else {
        setEmployees([]);
        setEmployeeMessage(data.message || "직원 목록 조회 실패");
      }
    } catch (error) {
      console.error(error);
      setEmployees([]);
      setEmployeeMessage("직원 목록 요청 중 오류 발생");
    } finally {
      setEmployeeLoading(false);
    }
  };

  const fetchPayroll = async () => {
    try {
      setPayrollLoading(true);

      const response = await fetch("/api/admin/payroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          startDate,
          endDate,
          name: employeeSearch,
        }),
      });

      const data: PayrollResponse = await response.json();

      if (data.success && data.payrolls) {
        setPayrollRows(data.payrolls);
        setPayrollMessage("");
      } else {
        setPayrollRows([]);
        setPayrollMessage(data.message || "급여 조회 실패");
      }
    } catch (error) {
      console.error(error);
      setPayrollRows([]);
      setPayrollMessage("급여 조회 중 오류 발생");
    } finally {
      setPayrollLoading(false);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, []);

  useEffect(() => {
    fetchEmployees();
  }, []);

  useEffect(() => {
    if (tab === "attendance") {
      fetchRecords();
    }
  }, [startDate, endDate, tab]);

  useEffect(() => {
    if (tab === "employees") {
      fetchEmployees();
    }
  }, [tab]);

  useEffect(() => {
    if (tab === "payroll") {
      fetchPayroll();
    }
  }, [tab]);

  // 수동 출퇴근 추가용 직원 목록.
  // 줄마다 근무지가 다를 수 있으므로 활성 직원 전체를 담고,
  // 동명이인 구분을 위해 주민번호 앞 6자리와 근무지를 함께 보여줍니다.
  const manualEmployeeOptions = useMemo(() => {
    return employees
      .filter((employee) => employee.is_active)
      .map((employee) => {
        const prefix = getResidentPrefix(employee.resident_number_masked);
        const workplace = employee.workplace_name || "장사꾼";
        const name = prefix ? `${employee.name} (${prefix})` : employee.name;

        return {
          id: employee.id,
          name: employee.name,
          workplace,
          label: `${name} · ${workplace}`,
        };
      })
      .sort(
        (a, b) =>
          a.workplace.localeCompare(b.workplace, "ko") ||
          a.label.localeCompare(b.label, "ko")
      );
  }, [employees]);

  // 저장 가능한(직원·날짜·출근시간이 모두 채워진) 줄 수.
  const manualReadyRowCount = useMemo(
    () =>
      manualRows.filter((row) => row.employeeId && row.date && row.checkInTime)
        .length,
    [manualRows]
  );

  const updateManualRow = (index: number, patch: Partial<ManualRow>) => {
    setManualRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row))
    );
  };

  const addManualRow = () => {
    // 같은 날 여러 명을 넣는 경우가 많아 직전 줄의 날짜를 물려줍니다.
    setManualRows((prev) => [
      ...prev,
      createManualRow({ date: prev[prev.length - 1]?.date }),
    ]);
  };

  const copyLastManualRow = () => {
    setManualRows((prev) => {
      const last = prev[prev.length - 1];

      // 직원만 비우고 날짜·시간은 그대로 둡니다.
      // 같은 직원·같은 날을 두 줄 넣으면 어차피 건너뛰기 때문입니다.
      return [
        ...prev,
        createManualRow({
          date: last?.date,
          checkInTime: last?.checkInTime,
          checkOutTime: last?.checkOutTime,
        }),
      ];
    });
  };

  const removeManualRow = (index: number) => {
    setManualRows((prev) =>
      prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)
    );
  };

  const resetManualRows = () => {
    setManualRows([createManualRow()]);
  };

  const submitManualRows = async () => {
    // 아무것도 입력 안 된 빈 줄은 그냥 무시합니다.
    const filled = manualRows
      .map((row, index) => ({ row, rowNo: index + 1 }))
      .filter(
        ({ row }) =>
          row.employeeId || row.date || row.checkInTime || row.checkOutTime
      );

    if (filled.length === 0) {
      alert("추가할 내용을 입력해주세요.");
      return;
    }

    for (const { row, rowNo } of filled) {
      if (!row.employeeId) {
        alert(`${rowNo}번째 줄: 직원을 선택해주세요.`);
        return;
      }

      if (!row.date) {
        alert(`${rowNo}번째 줄: 날짜를 입력해주세요.`);
        return;
      }

      if (!row.checkInTime) {
        alert(`${rowNo}번째 줄: 출근시간을 입력해주세요.`);
        return;
      }

      // 새벽 06:00 전 퇴근은 다음날 새벽 퇴근(야간 근무)으로 저장됩니다.
      if (
        row.checkOutTime &&
        row.checkOutTime < row.checkInTime &&
        !isOvernightCheckOutTime(row.checkOutTime)
      ) {
        alert(`${rowNo}번째 줄: 퇴근시간이 출근시간보다 빠릅니다. (야간 근무는 새벽 06:00 전 퇴근만 다음날로 처리)`);
        return;
      }
    }

    // 같은 직원·같은 날·같은 구간이 두 줄 있으면 뒷줄이 통째로 건너뛰어집니다.
    // 저장하기 전에 알려주는 편이 낫습니다. (시급 줄 + 도급 줄은 같은 날이어도 됩니다)
    const seen = new Map<string, number>();

    for (const { row, rowNo } of filled) {
      const key = `${row.employeeId}|${row.date}|${row.segmentType}`;
      const firstRowNo = seen.get(key);

      if (firstRowNo) {
        alert(
          `${firstRowNo}번째 줄과 ${rowNo}번째 줄이 같은 직원·같은 날짜입니다. 한 줄로 합쳐주세요.`
        );
        return;
      }

      seen.set(key, rowNo);
    }

    setManualSubmitting(true);

    try {
      const response = await fetch("/api/admin/attendance", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          entries: filled.map(({ row }) => ({
            employeeId: Number(row.employeeId),
            date: row.date,
            checkInTime: row.checkInTime,
            checkOutTime: row.checkOutTime,
            segmentType: row.segmentType,
          })),
        }),
      });

      const data = await response.json();

      // 처리 안 된 줄은 조용히 넘기지 않고 전부 보여줍니다.
      const problems: {
        index: number;
        employeeName: string;
        date: string;
        message: string;
      }[] = (data.results || []).filter(
        (item: { success: boolean }) => !item.success
      );

      const lines: string[] = [
        data.message || (data.success ? "추가 완료" : "추가 실패"),
      ];

      if (problems.length > 0) {
        lines.push("", "처리되지 않은 줄:");

        problems.slice(0, 20).forEach((item) => {
          const rowNo = filled[item.index]?.rowNo ?? item.index + 1;

          lines.push(
            `  · ${rowNo}번째 줄 ${item.employeeName} ${item.date}: ${item.message}`
          );
        });

        if (problems.length > 20) {
          lines.push(`  … 외 ${problems.length - 20}줄`);
        }
      }

      alert(lines.join("\n"));

      if (data.success) {
        // 성공한 줄만 치우고, 문제가 있던 줄은 고칠 수 있게 남겨둡니다.
        const failedKeys = new Set(
          problems
            .map((item) => filled[item.index]?.row.key)
            .filter((key): key is string => Boolean(key))
        );

        setManualRows((prev) => {
          const kept = prev.filter((row) => failedKeys.has(row.key));

          return kept.length > 0 ? kept : [createManualRow()];
        });

        fetchRecords();
      }
    } catch (error) {
      console.error(error);
      alert("추가 중 오류 발생");
    } finally {
      setManualSubmitting(false);
    }
  };

  const employeeMap = useMemo(() => {
    const map = new Map<number, Employee>();
    employees.forEach((employee) => {
      map.set(employee.id, employee);
    });
    return map;
  }, [employees]);

  // 출퇴근 기록·급여관리에서 당근 근로자 표시(2026-10-19). 직원 목록의 고용구분을 씁니다.
  const isCarrotEmployeeId = (employeeId: number | string) =>
    employeeMap.get(Number(employeeId))?.employment_type === "carrot";


  const filteredRecords = useMemo(() => {
    return records
      .filter((record) => {
        const matchesName = (record.employees?.name || "")
          .toLowerCase()
          .includes(attendanceSearch.toLowerCase());

        const employeeWorkplace = record.employees?.workplace_name || "장사꾼";

        const matchesWorkplace =
          matchesWorkplaceFilter(selectedWorkplaces, employeeWorkplace);

        return matchesName && matchesWorkplace;
      })
      .sort(
        (a, b) =>
          new Date(b.checked_at).getTime() - new Date(a.checked_at).getTime()
      );
  }, [records, attendanceSearch, selectedWorkplaces]);

  const filteredEmployees = useMemo(() => {
    return employees.filter((employee) => {
      const keyword = employeeSearch.trim().toLowerCase();
      const keywordDigits = keyword.replace(/[^0-9]/g, "");
      const phoneDigits = String(employee.phone || "").replace(/[^0-9]/g, "");

      // 이름 또는 휴대폰번호(숫자만 비교, 하이픈 유무 무관)
      const matchesName =
        employee.name.toLowerCase().includes(keyword) ||
        (keywordDigits.length > 0 && phoneDigits.includes(keywordDigits));

      const employeeWorkplace = employee.workplace_name || "장사꾼";
      const matchesWorkplace =
        matchesWorkplaceFilter(selectedWorkplaces, employeeWorkplace);

      const matchesStatus = matchesStatusFilter(
        employee.is_active,
        selectedStatus
      );

      return matchesName && matchesWorkplace && matchesStatus;
    });
  }, [employees, employeeSearch, selectedWorkplaces, selectedStatus]);

  // (직원, 날짜) → 직접 지정한 세전급여.
  // 서버(app/lib/payOverride.ts)와 같은 키 규칙을 씁니다.
  const payOverrideMap = useMemo(() => {
    const map = new Map<string, number>();

    for (const item of payOverrideItems) {
      map.set(`${item.employeeId}_${item.date}`, item.grossPay);
    }

    return map;
  }, [payOverrideItems]);

  const groupedAttendanceRows = useMemo(() => {
    const grouped = new Map<string, AdminRecord[]>();

    filteredRecords.forEach((record) => {
      // 근무일 기준(새벽 06:00 전 퇴근은 전날 야간 근무).
      const dateKey = attendanceWorkDateKey(record);
      const key = `${record.employee_id}_${dateKey}`;

      if (!grouped.has(key)) {
        grouped.set(key, []);
      }

      grouped.get(key)!.push(record);
    });

    const rows: GroupedAttendanceRow[] = [];

    grouped.forEach((items, key) => {
      const sorted = [...items].sort(
        (a, b) =>
          new Date(a.checked_at).getTime() - new Date(b.checked_at).getTime()
      );

      const employeeName = sorted[0].employees?.name || "알 수 없음";
      const employeeId = sorted[0].employee_id;
      const workplaceName = sorted[0].employees?.workplace_name || "장사꾼";
      const date = attendanceWorkDateKey(sorted[0]);

      // 근무시간은 급여 API 와 같은 모듈(app/lib/workTime.ts)로 계산합니다.
      const employee = employeeMap.get(employeeId);

      // 시급분 + 도급분은 급여 API 와 같은 모듈(app/lib/dayPay.ts)로 계산합니다.
      // now 를 넘겨야 "오늘 아직 퇴근 전"이 "퇴근 누락"으로 잘못 표시되지 않습니다.
      const dayPay = calcDayPay(date, sorted, {
        employeeId,
        fallbackHourlyWage: employee?.hourly_wage,
        fallbackDailyWage: getDailyWage(employee),
        now: new Date(),
        // 표의 금액은 확정분만. 근무 중인 시간은 추정해서 더하지 않습니다.
        estimate: false,
      });
      const dayWork = dayPay.hourly;
      const checkInRecord = dayWork.checkIn;
      const checkOutRecord = dayWork.checkOut;

      const workMinutes: number | null =
        checkInRecord && checkOutRecord ? dayWork.workedMinutes : null;

      const hourlyWage = dayWork.wage;

      // 계산할 수 있는 구간이 하나라도 있을 때만 금액을 표시합니다
      // (시급 출퇴근 완료 또는 도급 출퇴근 완료).
      const hasPayableSegment =
        workMinutes !== null || (dayPay.piece.checkIn && dayPay.piece.checkOut);

      let grossPay: number | null = hasPayableSegment ? dayPay.autoPay : null;
      let netPay: number | null =
        grossPay !== null ? Math.floor(grossPay * 0.967) : null;

      const autoGrossPay = grossPay;

      // 관리자가 금액을 직접 지정한 날은 시급분만 그 금액으로 대체하고,
      // 도급 일급은 따로 더합니다(급여 API 와 같은 규칙, app/lib/dayPay.ts).
      // 근무시간이 0이라 계산값이 없던 날도 지정 금액은 그대로 표시합니다.
      const overrideValue =
        payOverrideMap.get(`${employeeId}_${date}`) ?? null;

      if (overrideValue !== null) {
        grossPay = overrideValue + dayPay.piece.amount;
        netPay = Math.floor(grossPay * 0.967);
      }

      let statusText = "기록 확인 필요";
      let statusColor = "#92400e";
      let statusBg = "#fef3c7";

      const isPieceContract = toContractType(employee?.contract_type) === "piece";

      if (isPieceContract && dayWork.hasHourly) {
        // 도급 직원인데 시급 구간 기록이 남아 있는 날 — 가리지 않고 경고
        statusText = "⚠ 구간 불일치";
        statusColor = "#b45309";
        statusBg = "#fef3c7";
      } else if (isPieceContract && dayPay.piece.hasPiece) {
        if (dayPay.piece.missingCheckOut) {
          statusText = "도급 · 퇴근 누락";
          statusColor = "#b91c1c";
          statusBg = "#fee2e2";
        } else if (dayPay.piece.checkIn && !dayPay.piece.checkOut) {
          statusText = "도급 · 근무 중";
          statusColor = "#9a3412";
          statusBg = "#ffedd5";
        } else if (dayPay.piece.checkIn && dayPay.piece.checkOut) {
          statusText = "도급";
          statusColor = "#9a3412";
          statusBg = "#ffedd5";
        }
      } else if (!dayWork.hasHourly && dayPay.piece.hasPiece) {
        // 시급 기록 없이 도급만 한 날
        if (dayPay.piece.missingCheckOut) {
          statusText = "도급 퇴근 누락";
          statusColor = "#b91c1c";
          statusBg = "#fee2e2";
        } else {
          statusText = "도급만";
          statusColor = "#6b21a8";
          statusBg = "#f3e8ff";
        }
      } else if (dayPay.piece.missingCheckOut) {
        statusText = "도급 퇴근 누락";
        statusColor = "#b91c1c";
        statusBg = "#fee2e2";
      } else if (checkInRecord && checkOutRecord) {
        statusText = "완료";
        statusColor = "#166534";
        statusBg = "#dcfce7";
      } else if (checkInRecord && !checkOutRecord) {
        statusText = "퇴근 없음";
        statusColor = "#1d4ed8";
        statusBg = "#dbeafe";
      } else if (!checkInRecord && checkOutRecord) {
        statusText = "출근 없음";
        statusColor = "#b91c1c";
        statusBg = "#fee2e2";
      }

      rows.push({
        key,
        contractType: toContractType(employee?.contract_type),
        employeeId,
        employeeName,
        residentPrefix: getResidentPrefix(employee?.resident_number_masked),
        workplaceName,
        date,
        checkIn: checkInRecord?.checked_at || null,
        checkOut: checkOutRecord?.checked_at || null,
        checkInRecordId: checkInRecord?.id || null,
        checkOutRecordId: checkOutRecord?.id || null,
        workMinutes,
        missingCheckOut: dayWork.missingCheckOut,
        hasHourly: dayWork.hasHourly,
        hourlyPay: workMinutes !== null ? dayWork.pay : null,
        pieceCheckIn: dayPay.piece.checkIn?.checked_at || null,
        pieceCheckOut: dayPay.piece.checkOut?.checked_at || null,
        pieceCheckInRecordId: dayPay.piece.checkIn?.id || null,
        pieceCheckOutRecordId: dayPay.piece.checkOut?.id || null,
        piecePay: dayPay.piece.amount,
        pieceElapsedMinutes: dayPay.piece.elapsedMinutes,
        pieceMissingCheckOut: dayPay.piece.missingCheckOut,
        pieceUsedFallbackWage: dayPay.piece.usedFallbackWage,
        hourlyWage,
        grossPay,
        netPay,
        autoGrossPay,
        payOverride: overrideValue,
        statusText,
        statusColor,
        statusBg,
      });
    });

    return rows.sort((a, b) => {
      if (a.date === b.date) {
        return a.employeeName.localeCompare(b.employeeName, "ko");
      }
      return b.date.localeCompare(a.date);
    });
  }, [filteredRecords, employeeMap, payOverrideMap]);

  const summaryCheckInCount = groupedAttendanceRows.filter(
    (row) => row.checkIn !== null
  ).length;

  const summaryCheckOutCount = groupedAttendanceRows.filter(
    (row) => row.checkOut !== null
  ).length;

  const activeEmployeeCount = employees.filter((employee) => {
    const employeeWorkplace = employee.workplace_name || "장사꾼";

    const matchesWorkplace =
      matchesWorkplaceFilter(selectedWorkplaces, employeeWorkplace);

    const matchesStatus = matchesStatusFilter(
      employee.is_active,
      selectedStatus
    );

    return employee.is_active && matchesWorkplace && matchesStatus;
  }).length;

  const incompleteAttendanceCount = groupedAttendanceRows.filter(
    (row) => row.checkIn === null || row.checkOut === null
  ).length;

  const totalGrossPay = groupedAttendanceRows.reduce((sum, row) => {
    return sum + (row.grossPay || 0);
  }, 0);

  const totalNetPay = groupedAttendanceRows.reduce((sum, row) => {
    return sum + (row.netPay || 0);
  }, 0);

  const filteredPayrollRows = useMemo(() => {
    return payrollRows.filter((row) => {
      const employee = employeeMap.get(Number(row.employeeId));
      const workplaceName = row.workplaceName || employee?.workplace_name || "장사꾼";

      return matchesWorkplaceFilter(selectedWorkplaces, workplaceName);
    });
  }, [payrollRows, employeeMap, selectedWorkplaces]);

  const monthlyPayrollRows = useMemo(() => {
    const grouped = new Map<string, PayrollRow>();

    filteredPayrollRows.forEach((row) => {
      const key = row.employeeId;

      if (!grouped.has(key)) {
        grouped.set(key, {
          ...row,
          weekStart: startDate,
          weekEnd: endDate,
          totalHours: 0,
          basePay: 0,
          weeklyAllowance: 0,
          grossPay: 0,
          netPay: 0,
        });
      }

      const target = grouped.get(key);
      if (!target) return;

      target.totalHours += row.totalHours || 0;
      target.basePay += row.basePay || 0;
      target.weeklyAllowance += row.weeklyAllowance || 0;
      target.grossPay += row.grossPay || 0;
      target.netPay += row.netPay || 0;
    });

    return Array.from(grouped.values()).sort((a, b) => {
      if (netPaySort) {
        const diff = netPaySort === "desc" ? b.netPay - a.netPay : a.netPay - b.netPay;
        if (diff !== 0) return diff;
      }
      return a.employeeName.localeCompare(b.employeeName, "ko");
    });
  }, [filteredPayrollRows, startDate, endDate, netPaySort]);

  const filteredContractEmployees = useMemo(() => {
    return employees.filter((employee) => {
      const employeeWorkplace = employee.workplace_name || "장사꾼";
      const keyword = contractSearch.trim().toLowerCase();

      const matchesName =
        keyword === "" || employee.name.toLowerCase().includes(keyword);

      const matchesWorkplace =
        matchesWorkplaceFilter(selectedWorkplaces, employeeWorkplace);

      const isCarrot = employee.employment_type === "carrot";
      const matchesType =
        contractTypeFilter === "all" ||
        (contractTypeFilter === "carrot" ? isCarrot : !isCarrot);

      return matchesName && matchesWorkplace && matchesType;
    });
  }, [employees, selectedWorkplaces, contractSearch, contractTypeFilter]);

  const payrollSummary = useMemo(() => {
    return filteredPayrollRows.reduce(
      (acc, row) => {
        acc.totalHours += row.totalHours || 0;
        acc.basePay += row.basePay || 0;
        acc.weeklyAllowance += row.weeklyAllowance || 0;
        acc.grossPay += row.grossPay || 0;
        acc.netPay += row.netPay || 0;
        return acc;
      },
      {
        totalHours: 0,
        basePay: 0,
        weeklyAllowance: 0,
        grossPay: 0,
        netPay: 0,
      }
    );
  }, [filteredPayrollRows]);

  const startEdit = (employee: Employee) => {
    const rawWorkplaceName = employee.workplace_name;
    const workplaceName: WorkplaceName =
      rawWorkplaceName === "헤모즈" ||
      rawWorkplaceName === "깨소금" ||
      rawWorkplaceName === "로엔티크"
        ? rawWorkplaceName
        : "장사꾼";
    const scheduleGroup = employee.schedule_group || "";

    setEditingEmployeeId(employee.id);
    setEditName(employee.name);
    setEditPhone(employee.phone || "");
    setEditResidentNumber(employee.resident_number || "");
    setEditBankName(employee.bank_name || "");
    setEditAccountNumber(employee.account_number || "");
    setEditWorkplaceName(workplaceName);
    setEditEmploymentType(employee.employment_type === "carrot" ? "carrot" : "fixed");
    setEditContractType(toContractType(employee.contract_type));
    setEditDailyWage(employee.daily_wage ? String(employee.daily_wage) : "");
    setEditHourlyWage(String(employee.hourly_wage || 0));
    setEditScheduleGroup(
      isValidScheduleGroupForWorkplace(workplaceName, scheduleGroup)
        ? scheduleGroup
        : ""
    );
  };

  const cancelEdit = () => {
    setEditingEmployeeId(null);
    setEditName("");
    setEditPhone("");
    setEditResidentNumber("");
    setEditBankName("");
    setEditAccountNumber("");
    setEditWorkplaceName("장사꾼");
    setEditEmploymentType("fixed");
    setEditContractType("hourly");
    setEditDailyWage("");
    setEditHourlyWage("");
    setEditScheduleGroup("");
  };

  const updateEmployee = async (employeeId: number) => {
    const dailyWageNumber = Number(editDailyWage);

    if (
      editContractType !== "hourly" &&
      !(Number.isInteger(dailyWageNumber) && dailyWageNumber > 0)
    ) {
      alert("도급 / 시급+도급은 도급 일급을 입력해야 합니다.");
      return;
    }

    // 시급은 시급 / 시급+도급에서만 입력합니다(도급 전용은 시급을 건드리지 않음).
    // 값이 바뀐 경우에만 보냅니다 — 서버가 기존 [시급저장] 과 같은 규칙으로 과거 기록 시급을 전파합니다.
    const hourlyWageNumber = Number(editHourlyWage);
    const originalHourlyWage = Number(
      employees.find((item) => item.id === employeeId)?.hourly_wage || 0
    );
    const sendHourlyWage = editContractType !== "piece";

    if (
      sendHourlyWage &&
      (editHourlyWage.trim() === "" ||
        !Number.isInteger(hourlyWageNumber) ||
        hourlyWageNumber < 0)
    ) {
      alert("시급을 0원 이상의 숫자로 입력해주세요.");
      return;
    }

    try {
      const response = await fetch(`/api/admin/employees/${employeeId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: editName,
          phone: editPhone,
          resident_number: editResidentNumber,
          bank_name: editBankName,
          account_number: editAccountNumber,
          workplaceName: editWorkplaceName,
          employmentType: editEmploymentType,
          employment_type: editEmploymentType,
          scheduleGroup: editScheduleGroup || null,
          schedule_group: editScheduleGroup || null,
          contractType: editContractType,
          // 시급으로 바꿀 때는 예전 일급을 건드리지 않습니다(다시 도급으로 돌릴 때 참고용).
          ...(editContractType !== "hourly" ? { dailyWage: dailyWageNumber } : {}),
          ...(sendHourlyWage && hourlyWageNumber !== originalHourlyWage
            ? { hourlyWage: hourlyWageNumber }
            : {}),
        }),
      });

      const data = await response.json();

      if (!data.success) {
        alert(data.message || "직원 수정 실패");
        return;
      }

      alert("직원 정보가 수정되었습니다.");
      cancelEdit();
      fetchEmployees();
    } catch (error) {
      console.error(error);
      alert("직원 수정 중 오류 발생");
    }
  };

  const [deletingEmployeeId, setDeletingEmployeeId] = useState<number | null>(
    null
  );

  // 직원 완전 삭제. 출퇴근 기록까지 함께 지워지며 되돌릴 수 없습니다.
  // 확인 문구에 실제로 지워질 건수를 띄우기 위해 먼저 dryRun 으로 건수를 받아옵니다.
  const deleteEmployee = async (employee: Employee) => {
    try {
      setDeletingEmployeeId(employee.id);

      const previewResponse = await fetch(
        `/api/admin/employees/${employee.id}?dryRun=1`,
        { method: "DELETE" }
      );

      const preview = await previewResponse.json();

      if (!preview.success) {
        alert(preview.message || "삭제 대상 확인에 실패했습니다.");
        return;
      }

      const { attendance, devices, schedules } = preview.counts;

      const ok = window.confirm(
        [
          `${employee.name} 직원을 완전히 삭제합니다.`,
          ``,
          `함께 삭제되는 데이터`,
          `  · 출퇴근 기록 ${attendance.toLocaleString("ko-KR")}건`,
          `  · 등록 기기 ${devices}건`,
          `  · 주간 스케줄 ${schedules}건`,
          ``,
          attendance > 0
            ? `⚠ 출퇴근 기록 ${attendance.toLocaleString(
                "ko-KR"
              )}건이 사라지며 이 직원의 과거 급여 내역을 다시 조회할 수 없습니다.`
            : `출퇴근 기록은 없습니다.`,
          `⚠ 되돌릴 수 없습니다.`,
          ``,
          `단순히 목록에서 숨기려면 "비활성화"를 쓰세요.`,
          ``,
          `정말 삭제할까요?`,
        ].join("\n")
      );

      if (!ok) return;

      const response = await fetch(`/api/admin/employees/${employee.id}`, {
        method: "DELETE",
      });

      const data = await response.json();

      if (!data.success) {
        alert(data.message || "직원 삭제 실패");
        return;
      }

      alert(
        `${data.deleted.employeeName} 직원이 삭제되었습니다.\n` +
          `출퇴근 기록 ${data.deleted.attendance.toLocaleString(
            "ko-KR"
          )}건 / 기기 ${data.deleted.devices}건 / 스케줄 ${
            data.deleted.schedules
          }건 함께 삭제됨`
      );

      fetchEmployees();
      fetchRecords();
    } catch (error) {
      console.error("직원 삭제 실패:", error);
      alert("직원 삭제 중 오류가 발생했습니다.");
    } finally {
      setDeletingEmployeeId(null);
    }
  };

  const toggleEmployeeActive = async (employee: Employee) => {
    const nextActive = !employee.is_active;
    const actionText = nextActive ? "활성화" : "비활성화";

    const ok = window.confirm(`${employee.name} 직원을 ${actionText}할까요?`);
    if (!ok) return;

    try {
      const response = await fetch(
        `/api/admin/employees/${employee.id}/status`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            is_active: nextActive,
          }),
        }
      );

      const data = await response.json();

      if (!data.success) {
        alert(data.message || `직원 ${actionText} 실패`);
        return;
      }

      alert(`직원이 ${actionText}되었습니다.`);
      fetchEmployees();
    } catch (error) {
      console.error(error);
      alert(`직원 ${actionText} 중 오류 발생`);
    }
  };

  // 기기 연결 초기화(2026-12-07): 직원 1명당 화면 최대 3개까지 연결되므로, 폰 분실·남의 폰 연결 시 모두 풉니다.
  const resetEmployeeDevices = async (employee: Employee) => {
    try {
      const countRes = await fetch(`/api/admin/employees/${employee.id}/devices`, { cache: "no-store" });
      const countJson = await countRes.json();
      const count = Number(countJson.count ?? 0);

      if (count === 0) {
        alert(`${employee.name} 직원은 연결된 기기가 없습니다.`);
        return;
      }

      const ok = window.confirm(
        `${employee.name} 직원의 기기 연결 ${count}개를 모두 풀까요?\n\n당근 직원은 가입 정보를 다시 입력하면 바로 연결되고,\n고정 직원은 재연결 코드가 있어야 다시 연결할 수 있습니다.`
      );

      if (!ok) return;

      const res = await fetch(`/api/admin/employees/${employee.id}/devices`, { method: "DELETE" });
      const json = await res.json();

      alert(json.success ? `${employee.name} 직원의 기기 연결 ${json.deleted ?? count}개를 풀었습니다.` : json.message || "초기화하지 못했습니다.");
    } catch {
      alert("기기 연결 초기화 중 오류가 발생했습니다.");
    }
  };

  const issueReconnectCode = async (employee: Employee) => {
    const ok = window.confirm(
      `${employee.name} 직원의 기기 재연결 코드를 발급할까요?\n\n발급 후 새 휴대폰에서 재연결 코드로 다시 등록할 수 있습니다.`
    );

    if (!ok) return;

    try {
      setReconnectLoadingId(employee.id);

      const response = await fetch("/api/admin/employees/reconnect", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          employeeId: employee.id,
        }),
      });

      const data: ReconnectIssueResponse = await response.json();

      if (!data.success || !data.reconnectCode || !data.expiresAt) {
        alert(data.message || "재연결 코드 발급 실패");
        return;
      }

      setReconnectInfoMap((prev) => ({
        ...prev,
        [employee.id]: {
          code: data.reconnectCode!,
          expiresAt: data.expiresAt!,
        },
      }));

      alert(
        `${employee.name} 직원 재연결 코드가 발급되었습니다.\n코드: ${data.reconnectCode}`
      );
    } catch (error) {
      console.error(error);
      alert("재연결 코드 발급 중 오류 발생");
    } finally {
      setReconnectLoadingId(null);
    }
  };

  const copyReconnectCode = async (employeeId: number) => {
    const reconnectInfo = reconnectInfoMap[employeeId];
    if (!reconnectInfo?.code) {
      alert("복사할 재연결 코드가 없습니다.");
      return;
    }

    try {
      await navigator.clipboard.writeText(reconnectInfo.code);
      alert("재연결 코드가 복사되었습니다.");
    } catch (error) {
      console.error(error);
      alert("코드 복사에 실패했습니다.");
    }
  };

  const startAttendanceEdit = (row: GroupedAttendanceRow) => {
    setEditingAttendanceKey(row.key);
    setEditCheckInTime(toKstTimeValue(row.checkIn));
    setEditCheckOutTime(toKstTimeValue(row.checkOut));
    setEditPieceCheckInTime(toKstTimeValue(row.pieceCheckIn));
    setEditPieceCheckOutTime(toKstTimeValue(row.pieceCheckOut));
    // 고정해둔 금액이 없으면 비워둡니다.
    // 비어 있는 상태 = 근무시간 × 시급 자동 계산.
    setEditGrossPay(row.payOverride !== null ? String(row.payOverride) : "");
  };

  const cancelAttendanceEdit = () => {
    setEditingAttendanceKey(null);
    setEditCheckInTime("");
    setEditCheckOutTime("");
    setEditPieceCheckInTime("");
    setEditPieceCheckOutTime("");
    setEditGrossPay("");
  };

  const saveAttendanceEdit = async (row: GroupedAttendanceRow) => {
    if (
      !editCheckInTime &&
      !editCheckOutTime &&
      !editPieceCheckInTime &&
      !editPieceCheckOutTime
    ) {
      alert("출근 또는 퇴근 시간 중 하나는 입력해야 합니다.");
      return;
    }

    // 같은 날짜의 시각(HH:MM)끼리라 문자열 비교로 충분합니다.
    // 새벽 06:00 전 퇴근은 다음날 새벽 퇴근(야간 근무)이라 비교에서 뺍니다.
    if (
      editPieceCheckInTime &&
      editPieceCheckOutTime &&
      editPieceCheckOutTime < editPieceCheckInTime &&
      !isOvernightCheckOutTime(editPieceCheckOutTime)
    ) {
      alert("도급 퇴근 시간은 도급 출근 시간보다 빠를 수 없습니다.");
      return;
    }

    if (
      editCheckInTime &&
      editCheckOutTime &&
      editCheckOutTime < editCheckInTime &&
      !isOvernightCheckOutTime(editCheckOutTime)
    ) {
      alert("퇴근 시간은 출근 시간보다 빠를 수 없습니다. (야간 근무는 새벽 06:00 전 퇴근만 다음날로 처리)");
      return;
    }

    // 쉼표를 넣어 입력하는 경우가 많아 떼고 읽습니다.
    const typedGrossPay = editGrossPay.replace(/[,\s원]/g, "").trim();
    const nextOverride = typedGrossPay === "" ? null : Number(typedGrossPay);

    if (nextOverride !== null) {
      if (!Number.isFinite(nextOverride) || !Number.isInteger(nextOverride)) {
        alert("세전급여는 숫자만, 원 단위로 입력해주세요.");
        return;
      }

      if (nextOverride < 0) {
        alert("세전급여는 0원 이상이어야 합니다.");
        return;
      }
    }

    // 빈 칸으로 둔 쪽은 "그대로"입니다(지우려면 삭제 버튼).
    const timesChanged =
      (!!editCheckInTime || !!editCheckOutTime) &&
      (editCheckInTime !== toKstTimeValue(row.checkIn) ||
        editCheckOutTime !== toKstTimeValue(row.checkOut));

    const pieceTimesChanged =
      (!!editPieceCheckInTime || !!editPieceCheckOutTime) &&
      (editPieceCheckInTime !== toKstTimeValue(row.pieceCheckIn) ||
        editPieceCheckOutTime !== toKstTimeValue(row.pieceCheckOut));

    const grossChanged = nextOverride !== row.payOverride;

    if (!timesChanged && !pieceTimesChanged && !grossChanged) {
      alert("변경된 내용이 없습니다.");
      return;
    }

    try {
      setAttendanceSaving(true);

      const messages: string[] = [];

      // 시간을 먼저 저장합니다. 금액 고정은 그 날 기록이 있어야 걸 수 있는데,
      // 시간 저장이 실패한 상태에서 금액만 바꿔두면 앞뒤가 안 맞습니다.
      if (timesChanged) {
        const response = await fetch("/api/admin/attendance/update", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            checkInRecordId: row.checkInRecordId,
            checkOutRecordId: row.checkOutRecordId,
            employeeId: row.employeeId,
            employeeName: row.employeeName,
            date: row.date,
            checkInTime: combineDateTime(row.date, editCheckInTime) || null,
            checkOutTime: combineCheckOutDateTime(row.date, editCheckOutTime) || null,
            segment: "hourly",
          }),
        });

        const data: AttendanceUpdateResponse = await response.json();

        if (!data.success) {
          alert(data.message || "출퇴근 수정 실패");
          return;
        }

        messages.push("시급 출퇴근 시간이 수정되었습니다.");
      }

      if (pieceTimesChanged) {
        const response = await fetch("/api/admin/attendance/update", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            checkInRecordId: row.pieceCheckInRecordId,
            checkOutRecordId: row.pieceCheckOutRecordId,
            employeeId: row.employeeId,
            employeeName: row.employeeName,
            date: row.date,
            checkInTime: combineDateTime(row.date, editPieceCheckInTime) || null,
            checkOutTime: combineCheckOutDateTime(row.date, editPieceCheckOutTime) || null,
            segment: "piece",
          }),
        });

        const data: AttendanceUpdateResponse = await response.json();

        if (!data.success) {
          alert(
            [...messages, data.message || "도급 출퇴근 수정 실패"].join("\n")
          );
          fetchRecords();
          return;
        }

        messages.push("도급 출퇴근 시간이 수정되었습니다.");
      }

      if (grossChanged) {
        const response = await fetch("/api/admin/attendance/pay-override", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            employeeId: row.employeeId,
            date: row.date,
            grossPay: nextOverride,
          }),
        });

        const data: PayOverrideResponse = await response.json();

        if (!data.success) {
          // 시간 저장까지는 됐을 수 있으므로 어디까지 됐는지 같이 알려줍니다.
          alert(
            [
              ...messages,
              data.message || "세전급여 수정 실패",
            ].join("\n")
          );
          fetchRecords();
          return;
        }

        messages.push(data.message || "세전급여가 수정되었습니다.");
      }

      alert(messages.join("\n"));
      cancelAttendanceEdit();
      fetchRecords();
    } catch (error) {
      console.error(error);
      alert("출퇴근 수정 중 오류 발생");
    } finally {
      setAttendanceSaving(false);
    }
  };


  // 수정 중 단축키: Enter = 저장, Esc = 취소.
  // 키 이벤트는 한 번만 달아 두고, 항상 "지금 수정 중인 줄"과 최신 저장 함수를 ref 로 읽습니다.
  const latestEditRef = useRef<{
    row: GroupedAttendanceRow | null;
    save: (row: GroupedAttendanceRow) => void;
    cancel: () => void;
    saving: boolean;
  } | null>(null);

  useEffect(() => {
    latestEditRef.current = {
      row:
        editingAttendanceKey === null
          ? null
          : groupedAttendanceRows.find((item) => item.key === editingAttendanceKey) ??
            null,
      save: saveAttendanceEdit,
      cancel: cancelAttendanceEdit,
      saving: attendanceSaving,
    };
  });

  useEffect(() => {
    if (editingAttendanceKey === null) return;

    const onKeyDown = (event: KeyboardEvent) => {
      const latest = latestEditRef.current;

      if (!latest?.row || event.isComposing) return;

      if (event.key === "Escape") {
        event.preventDefault();
        latest.cancel();
        return;
      }

      if (event.key === "Enter") {
        const target = event.target as HTMLElement | null;

        // 버튼 위에서 누른 Enter 는 그 버튼의 원래 동작(클릭)을 따릅니다.
        if (target?.tagName === "BUTTON" || target?.tagName === "TEXTAREA") return;

        event.preventDefault();

        if (!latest.saving) latest.save(latest.row);
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editingAttendanceKey]);

  const deleteAttendanceRow = async (row: GroupedAttendanceRow) => {
    const recordIds = [
      row.checkInRecordId,
      row.checkOutRecordId,
      row.pieceCheckInRecordId,
      row.pieceCheckOutRecordId,
    ].filter((id): id is number => typeof id === "number");

    if (recordIds.length === 0) {
      alert("삭제할 출퇴근 기록이 없습니다.");
      return;
    }

    const ok = window.confirm(
      `${row.employeeName} / ${formatDate(row.date)} 출퇴근 기록을 삭제할까요?\n\n출근 기록과 퇴근 기록이 함께 삭제됩니다.${row.pieceCheckIn || row.pieceCheckOut ? "\n(그 날 도급 출퇴근 기록도 함께 삭제됩니다)" : ""}`
    );

    if (!ok) return;

    try {
      const response = await fetch("/api/admin/attendance/delete", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          recordIds,
        }),
      });

      const data = await response.json();

      if (!data.success) {
        alert(data.message || "출퇴근 기록 삭제 실패");
        return;
      }

      alert("출퇴근 기록이 삭제되었습니다.");
      fetchRecords();
    } catch (error) {
      console.error(error);
      alert("출퇴근 기록 삭제 중 오류 발생");
    }
  };

  const downloadAttendanceExcel = () => {
    if (groupedAttendanceRows.length === 0) {
      alert("다운로드할 출퇴근 기록이 없습니다.");
      return;
    }

    const headers = [
      "이름",
      "근무지",
      "날짜",
      "출근",
      "퇴근",
      "총 근무시간",
      "시급",
      "세전 급여",
      "세후 급여(3.3% 공제)",
      "상태",
    ];

    const rows = groupedAttendanceRows.map((row) => [
      row.employeeName,
      row.workplaceName,
      formatDate(row.date),
      formatCheckInTime(row.checkIn),
      formatCheckOutTime(row.checkOut),
      formatWorkMinutes(row.workMinutes),
      row.hourlyWage ? String(row.hourlyWage) : "0",
      row.grossPay !== null ? String(row.grossPay) : "-",
      row.netPay !== null ? String(row.netPay) : "-",
      row.statusText,
    ]);

    // \uc774 \ud45c\uc5d0\ub294 \uc55e\uc790\ub9ac 0 \uc774 \uc788\uc744 \uc218 \uc788\ub294 \uceec\ub7fc(\uc8fc\ubbfc\ubc88\ud638/\uacc4\uc88c\ubc88\ud638/\uc804\ud654\ubc88\ud638)\uc774 \uc5c6\uc2b5\ub2c8\ub2e4.
    downloadXlsx({
      fileName: `attendance_${startDate}_${endDate}.xlsx`,
      columns: headers.map((header) => ({ header })),
      rows: rows.map((line) => line.map((value) => cell(value))),
    }).catch((error) => {
      console.error("\ucd9c\ud1f4\uadfc \uc5d1\uc140 \ub2e4\uc6b4\ub85c\ub4dc \uc2e4\ud328:", error);
      alert("\uc5d1\uc140 \ud30c\uc77c\uc744 \ub9cc\ub4dc\ub294 \uc911 \uc624\ub958\uac00 \ubc1c\uc0dd\ud588\uc2b5\ub2c8\ub2e4.");
    });
  };

  const downloadPayrollExcel = () => {
    if (filteredPayrollRows.length === 0) {
      alert("다운로드할 급여 데이터가 없습니다.");
      return;
    }

    const headers = [
      "이름",
      "근무지",
      "구분",
      "주민번호",
      "은행",
      "계좌번호",
      "주 시작",
      "주 종료",
      "총 근무시간",
      "시급",
      "기본급",
      "주휴수당",
      "세전 급여",
      "세후 급여",
    ];

    const rows = filteredPayrollRows.map((row) => {
      const employee = employeeMap.get(Number(row.employeeId));
      const workplaceName = row.workplaceName || employee?.workplace_name || "장사꾼";

      return [
        cell(row.employeeName),
        cell(workplaceName),
        cell(isCarrotEmployeeId(row.employeeId) ? "당근" : "고정"),
        // \uc8fc\ubbfc\ubc88\ud638\u00b7\uacc4\uc88c\ubc88\ud638\ub294 \uc55e\uc790\ub9ac 0 \uc774 \uc0ac\ub77c\uc9c0\uc9c0 \uc54a\ub3c4\ub85d \ud14d\uc2a4\ud2b8 \uc140\ub85c \uace0\uc815\ud569\ub2c8\ub2e4.
        textCell(employee?.resident_number || "-"),
        cell(employee?.bank_name || "-"),
        textCell(employee?.account_number || "-"),
        cell(row.weekStart),
        cell(row.weekEnd),
        cell(formatHoursToText(row.totalHours)),
        cell(row.hourlyWage),
        cell(Math.round(row.basePay)),
        cell(Math.round(row.weeklyAllowance)),
        cell(Math.round(row.grossPay)),
        cell(Math.round(row.netPay)),
      ];
    });

    downloadXlsx({
      fileName: `payroll_${startDate}_${endDate}_출력${formatPrintedDateKst()}.xlsx`,
      columns: headers.map((header) => ({ header })),
      rows,
    }).catch((error) => {
      console.error("\uae09\uc5ec \uc5d1\uc140 \ub2e4\uc6b4\ub85c\ub4dc \uc2e4\ud328:", error);
      alert("\uc5d1\uc140 \ud30c\uc77c\uc744 \ub9cc\ub4dc\ub294 \uc911 \uc624\ub958\uac00 \ubc1c\uc0dd\ud588\uc2b5\ub2c8\ub2e4.");
    });
  };


  const downloadPayrollSummaryExcel = () => {
    if (filteredPayrollRows.length === 0) {
      alert("다운로드할 급여 데이터가 없습니다.");
      return;
    }

    // 합산 로직은 app/lib/payrollSummary.ts 로 추출했습니다.
    // 은행제출용 다건이체도 같은 함수를 써서 금액이 갈리지 않게 합니다.
    const grouped = summarizePayrollByEmployee({
      rows: filteredPayrollRows,
      getEmployee: (id) => employeeMap.get(id),
      startDate,
      endDate,
    });

    const headers = [
      "이름",
      "근무지",
      "구분",
      "주민번호",
      "은행",
      "계좌번호",
      "조회 기간",
      "총 근무시간",
      "시급",
      "기본급 합계",
      "주휴수당 합계",
      "세전 급여 합계",
      "세후 급여 합계",
    ];

    const rows = grouped.map((row) => [
      cell(row.employeeName),
      cell(row.workplaceName),
      cell(isCarrotEmployeeId(row.employeeId) ? "당근" : "고정"),
      // \uc8fc\ubbfc\ubc88\ud638\u00b7\uacc4\uc88c\ubc88\ud638\ub294 \uc55e\uc790\ub9ac 0 \uc774 \uc0ac\ub77c\uc9c0\uc9c0 \uc54a\ub3c4\ub85d \ud14d\uc2a4\ud2b8 \uc140\ub85c \uace0\uc815\ud569\ub2c8\ub2e4.
      textCell(row.residentNumber),
      cell(row.bankName),
      textCell(row.accountNumber),
      cell(row.period),
      cell(formatHoursToText(row.totalHours)),
      cell(row.hourlyWage),
      cell(Math.round(row.basePay)),
      cell(Math.round(row.weeklyAllowance)),
      cell(Math.round(row.grossPay)),
      cell(Math.round(row.netPay)),
    ]);

    downloadXlsx({
      fileName: `payroll_summary_${startDate}_${endDate}_출력${formatPrintedDateKst()}.xlsx`,
      columns: headers.map((header) => ({ header })),
      rows,
    }).catch((error) => {
      console.error("\uae09\uc5ec \uc694\uc57d \uc5d1\uc140 \ub2e4\uc6b4\ub85c\ub4dc \uc2e4\ud328:", error);
      alert("\uc5d1\uc140 \ud30c\uc77c\uc744 \ub9cc\ub4dc\ub294 \uc911 \uc624\ub958\uac00 \ubc1c\uc0dd\ud588\uc2b5\ub2c8\ub2e4.");
    });
  };

  // ── 은행제출용(다건이체) ──────────────────────────────────────────
  // 기존 급여대장 다운로드와 완전히 분리된 경로입니다.
  // 금액은 새로 계산하지 않고 summarizePayrollByEmployee 의 netPay 를 그대로 씁니다.
  const bankTransfer = useMemo(() => {
    const summaries = summarizePayrollByEmployee({
      rows: filteredPayrollRows,
      getEmployee: (id) => employeeMap.get(id),
      startDate,
      endDate,
    });

    // 화면 급여 표(monthlyPayrollRows)와 같은 순서로 내려받도록 맞춥니다.
    const screenOrder = new Map(
      monthlyPayrollRows.map((row, index) => [row.employeeId, index])
    );
    summaries.sort(
      (a, b) =>
        (screenOrder.get(a.employeeId) ?? Infinity) -
        (screenOrder.get(b.employeeId) ?? Infinity)
    );

    return buildBankTransferRows({ summaries });
  }, [filteredPayrollRows, monthlyPayrollRows, employeeMap, startDate, endDate]);

  const [bankTransferDownloading, setBankTransferDownloading] = useState(false);

  const downloadBankTransferExcel = async () => {
    const { chunks, rows, excluded } = bankTransfer;

    if (rows.length === 0) {
      alert(
        excluded.length > 0
          ? "이체 가능한 직원이 없습니다. 아래 제외 목록을 확인해주세요."
          : "다운로드할 급여 데이터가 없습니다."
      );
      return;
    }

    const confirmed = window.confirm(
      [
        `은행제출용 다건이체 파일을 받습니다.`,
        ``,
        `대상 ${rows.length}건 / 파일 ${chunks.length}개`,
        excluded.length > 0
          ? `제외 ${excluded.length}명: ${excluded
              .map((item) => item.employeeName)
              .join(", ")}`
          : `제외 없음`,
        ``,
        `진행할까요?`,
      ].join("\n")
    );

    if (!confirmed) return;

    try {
      setBankTransferDownloading(true);

      for (let index = 0; index < chunks.length; index += 1) {
        // A~E 순서 고정. 헤더 행 없음.
        // 계좌번호는 텍스트 셀(textCell) — 숫자로 저장되면 앞자리 0 이 잘려 이체 사고가 납니다.
        const sheetRows = chunks[index].map((row) => [
          cell(row.bankName),
          textCell(row.accountNumber),
          cell(row.amount),
          cell(row.receiverMemo),
          cell(row.senderMemo),
        ]);

        await downloadXlsxNoHeader({
          fileName: buildTransferFileName({
            workplaces: selectedWorkplaces,
            startDate,
            endDate,
            downloadDate: formatPrintedDateKst(),
            index,
            fileCount: chunks.length,
          }),
          rows: sheetRows,
          columnWidths: [14, 22, 14, 14, 18],
        });

        // 브라우저가 연속 다운로드를 팝업으로 보고 막는 경우가 있어 간격을 둡니다.
        if (index < chunks.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    } catch (error) {
      console.error("은행제출용 다운로드 실패:", error);
      alert("은행제출용 파일을 만드는 중 오류가 발생했습니다.");
    } finally {
      setBankTransferDownloading(false);
    }
  };

  return (
    <main style={pageStyle}>
      <div style={containerStyle}>
        <header style={headerStyle}>
          <div>
            <p style={eyebrowStyle}>Admin Dashboard</p>
            <h1 style={titleStyle}>장사꾼/헤모즈/깨소금/로엔티크 관리자 대시보드</h1>
            <p style={descriptionStyle}>
              직원 상태와 출퇴근 기록, 급여를 한 화면에서 관리할 수 있습니다.
            </p>
          </div>

          <div style={headerButtonWrapStyle}>
            <button
              onClick={() => {
                if (tab === "attendance") {
                  fetchRecords();
                } else if (tab === "employees") {
                  fetchEmployees();
                } else if (tab === "payroll") {
                  fetchPayroll();
                }
              }}
              style={secondaryTopButtonStyle}
            >
              새로고침
            </button>

            <button onClick={handleLogout} style={logoutButtonStyle}>
              로그아웃
            </button>
          </div>
        </header>

        <SmsWorkerBanner />

        <section style={summaryGridStyle}>
          <SummaryCard
            label="조회 결과"
            value={`${groupedAttendanceRows.length}건`}
            helper="직원 + 날짜 묶음"
          />
          <SummaryCard
            label="출근 있음"
            value={`${summaryCheckInCount}건`}
            helper="출근 기록 포함"
          />
          <SummaryCard
            label="퇴근 있음"
            value={`${summaryCheckOutCount}건`}
            helper="퇴근 기록 포함"
          />
          <SummaryCard
            label="활성 직원"
            value={`${activeEmployeeCount}명`}
            helper="직원 관리 기준"
          />
        </section>

        {tab === "attendance" && incompleteAttendanceCount > 0 && (
          <div style={warningBoxStyle}>
            출근 또는 퇴근이 비어 있는 기록이{" "}
            <strong>{incompleteAttendanceCount}건</strong> 있습니다.
          </div>
        )}

        <div style={tabWrapStyle}>
          <button
            onClick={() => setTab("attendance")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "attendance" ? "#111827" : "#f3f4f6",
              color: tab === "attendance" ? "#ffffff" : "#111827",
            }}
          >
            출퇴근 기록
          </button>

          <button
            onClick={() => setTab("employees")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "employees" ? "#111827" : "#f3f4f6",
              color: tab === "employees" ? "#ffffff" : "#111827",
            }}
          >
            직원 관리
          </button>

          <button
            onClick={() => setTab("payroll")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "payroll" ? "#111827" : "#f3f4f6",
              color: tab === "payroll" ? "#ffffff" : "#111827",
            }}
          >
            급여 관리
          </button>

          <button
            onClick={() => setTab("contracts")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "contracts" ? "#111827" : "#f3f4f6",
              color: tab === "contracts" ? "#ffffff" : "#111827",
            }}
          >
            근로계약서
          </button>

          <button
            onClick={() => setTab("schedule")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "schedule" ? "#111827" : "#f3f4f6",
              color: tab === "schedule" ? "#ffffff" : "#111827",
            }}
          >
            스케줄 조회
          </button>

          <button
            onClick={() => setTab("dbSize")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "dbSize" ? "#111827" : "#f3f4f6",
              color: tab === "dbSize" ? "#ffffff" : "#111827",
            }}
          >
            DB 용량
          </button>

          <button
            onClick={() => setTab("econtracts")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "econtracts" ? "#111827" : "#f3f4f6",
              color: tab === "econtracts" ? "#ffffff" : "#111827",
            }}
          >
            전자계약
          </button>

          <button
            onClick={() => setTab("inquiries")}
            style={{
              ...tabButtonStyle,
              backgroundColor: tab === "inquiries" ? "#111827" : "#f3f4f6",
              color: tab === "inquiries" ? "#ffffff" : "#111827",
            }}
          >
            문의사항
            {inquiryPending > 0 && (
              <span
                style={{
                  marginLeft: "6px",
                  backgroundColor: "#ef4444",
                  color: "#ffffff",
                  borderRadius: "999px",
                  padding: "1px 7px",
                  fontSize: "12px",
                  fontWeight: 800,
                }}
              >
                {inquiryPending}
              </span>
            )}
          </button>

          <button
            onClick={() => router.push("/admin/weekly-allowance")}
            style={{
              ...tabButtonStyle,
              backgroundColor: "#10b981",
              color: "#ffffff",
            }}
          >
            주휴수당 관리
          </button>
        </div>

        {tab === "attendance" && (
  <section style={cardStyle}>
    <div style={sectionHeaderStyle}>
      <div>
        <h2 style={sectionTitleStyle}>출퇴근 기록</h2>
        <p style={sectionDescriptionStyle}>
          근무시간에 비례한 세전/세후 급여를 함께 확인하고 CSV로 다운로드할 수 있습니다.
        </p>
      </div>

      <div style={sectionHeaderButtonWrapStyle}>
        <button
          onClick={downloadAttendanceExcel}
          style={primaryButtonStyle}
        >
          엑셀 다운로드
        </button>
      </div>
    </div>

    <div
  style={{
    marginTop: "24px",
    marginBottom: "24px",
    padding: "20px",
    borderRadius: "20px",
    border: "1px solid #bbf7d0",
    background: "linear-gradient(to bottom right, #f0fdf4, #ffffff)",
  }}
>
  <div
    style={{
      display: "flex",
      alignItems: "center",
      gap: "8px",
      marginBottom: "8px",
    }}
  >
    <span
      style={{
        width: "22px",
        height: "22px",
        borderRadius: "999px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#d1fae5",
        color: "#059669",
        fontSize: "16px",
        fontWeight: 800,
      }}
    >
      +
    </span>

    <h3
      style={{
        margin: 0,
        fontSize: "19px",
        fontWeight: 800,
        color: "#059669",
      }}
    >
      수동 출퇴근 추가
    </h3>
  </div>

  <p
    style={{
      margin: "0 0 18px 0",
      color: "#64748b",
      fontSize: "13px",
      lineHeight: 1.5,
    }}
  >
    직원마다 날짜와 출퇴근 시간이 달라서 한 줄씩 따로 입력합니다.
    필요한 만큼 행을 추가하면 한 번에 저장됩니다.
    이미 기록이 있는 날은 중복 방지를 위해 자동으로 건너뜁니다.
  </p>

  <div
    style={{
      padding: "14px",
      borderRadius: "14px",
      border: "1px solid #d1fae5",
      background: "#ffffff",
    }}
  >
    {manualEmployeeOptions.length === 0 ? (
      <div
        style={{
          padding: "18px",
          textAlign: "center",
          color: "#9ca3af",
          fontSize: "13px",
          fontWeight: 700,
        }}
      >
        활성 직원이 없습니다.
      </div>
    ) : (
      <div style={{ overflowX: "auto" }}>
        <table
          style={{
            width: "100%",
            minWidth: "720px",
            borderCollapse: "collapse",
          }}
        >
          <thead>
            <tr>
              <th style={{ ...manualThStyle, width: "36px" }}>#</th>
              <th style={manualThStyle}>직원</th>
              <th style={{ ...manualThStyle, width: "150px" }}>날짜</th>
              <th style={{ ...manualThStyle, width: "120px" }}>출근시간</th>
              <th style={{ ...manualThStyle, width: "120px" }}>퇴근시간</th>
              <th style={{ ...manualThStyle, width: "96px" }}>구간</th>
              <th style={{ ...manualThStyle, width: "64px" }}>삭제</th>
            </tr>
          </thead>

          <tbody>
            {manualRows.map((row, index) => (
              <tr key={row.key}>
                <td
                  style={{
                    ...manualTdStyle,
                    textAlign: "center",
                    color: "#9ca3af",
                    fontWeight: 800,
                  }}
                >
                  {index + 1}
                </td>

                <td style={manualTdStyle}>
                  <EmployeePicker
                    options={manualEmployeeOptions}
                    value={row.employeeId}
                    onChange={(employeeId) =>
                      updateManualRow(index, { employeeId })
                    }
                  />
                </td>

                <td style={manualTdStyle}>
                  <input
                    type="date"
                    value={row.date}
                    onChange={(event) =>
                      updateManualRow(index, { date: event.target.value })
                    }
                    style={manualFieldStyle}
                  />
                </td>

                <td style={manualTdStyle}>
                  <input
                    type="time"
                    value={row.checkInTime}
                    onChange={(event) =>
                      updateManualRow(index, {
                        checkInTime: event.target.value,
                      })
                    }
                    style={manualFieldStyle}
                  />
                </td>

                <td style={manualTdStyle}>
                  <input
                    type="time"
                    value={row.checkOutTime}
                    onChange={(event) =>
                      updateManualRow(index, {
                        checkOutTime: event.target.value,
                      })
                    }
                    style={manualFieldStyle}
                  />
                  {row.checkOutTime && isOvernightCheckOutTime(row.checkOutTime) ? (
                    <div style={{ fontSize: "11px", color: "#7c3aed", marginTop: "2px" }}>
                      다음날 새벽 퇴근
                    </div>
                  ) : null}
                </td>

                <td style={manualTdStyle}>
                  <select
                    value={row.segmentType}
                    onChange={(event) =>
                      updateManualRow(index, {
                        segmentType: event.target.value as SegmentType,
                      })
                    }
                    style={manualFieldStyle}
                    title="도급은 시급+도급 / 도급 직원만 넣을 수 있습니다"
                  >
                    <option value="hourly">{SEGMENT_TYPE_LABEL.hourly}</option>
                    <option value="piece">{SEGMENT_TYPE_LABEL.piece}</option>
                  </select>
                </td>

                <td style={{ ...manualTdStyle, textAlign: "center" }}>
                  <button
                    type="button"
                    onClick={() => removeManualRow(index)}
                    disabled={manualRows.length === 1}
                    style={{
                      ...manualSelectButtonStyle,
                      padding: "0 10px",
                      backgroundColor: "#fef2f2",
                      borderColor: "#fecaca",
                      color: "#b91c1c",
                      cursor: manualRows.length === 1 ? "default" : "pointer",
                      opacity: manualRows.length === 1 ? 0.4 : 1,
                    }}
                  >
                    삭제
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}

    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        flexWrap: "wrap",
        marginTop: "14px",
      }}
    >
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={addManualRow}
          style={manualSelectButtonStyle}
        >
          + 행 추가
        </button>

        <button
          type="button"
          onClick={copyLastManualRow}
          style={manualSelectButtonStyle}
          title="마지막 줄의 날짜·출퇴근시간을 그대로 가진 빈 줄을 추가합니다"
        >
          마지막 줄 복사
        </button>

        <button
          type="button"
          onClick={resetManualRows}
          style={manualSelectButtonStyle}
        >
          전체 비우기
        </button>
      </div>

      <button
        onClick={submitManualRows}
        disabled={manualSubmitting || manualReadyRowCount === 0}
        style={{
          height: "44px",
          minWidth: "132px",
          border: "none",
          borderRadius: "12px",
          background: "linear-gradient(to right, #10b981, #22c55e)",
          color: "#ffffff",
          fontWeight: 800,
          fontSize: "14px",
          cursor:
            manualSubmitting || manualReadyRowCount === 0
              ? "default"
              : "pointer",
          opacity: manualSubmitting || manualReadyRowCount === 0 ? 0.5 : 1,
          boxShadow: "0 8px 16px rgba(16,185,129,0.16)",
        }}
      >
        {manualSubmitting
          ? "추가 중..."
          : `${manualReadyRowCount}줄 기록 추가`}
      </button>
    </div>
  </div>
</div>
        
            <div style={paySummaryWrapStyle}>
              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>세전 급여 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(totalGrossPay)}
                </div>
              </div>

              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>세후 급여 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(totalNetPay)}
                </div>
              </div>
            </div>

            <div style={filterRowStyle}>
              <div style={dateFieldGroupStyle}>
                <label style={labelStyle}>시작일</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={dateFieldGroupStyle}>
                <label style={labelStyle}>종료일</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldGroupStyle}>
                <label style={labelStyle}>이름 검색</label>
                <input
                  type="text"
                  placeholder="직원 이름 입력"
                  value={attendanceSearch}
                  onChange={(e) => setAttendanceSearch(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={workplaceFieldGroupStyle}>
                <label style={labelStyle}>근무지 필터</label>
                <WorkplaceMultiFilter
                  selected={selectedWorkplaces}
                  onChange={setSelectedWorkplaces}
                />
              </div>

              <div style={fieldButtonGroupStyle}>
                <button onClick={fetchRecords} style={primaryButtonStyle}>
                  조회하기
                </button>
              </div>
            </div>

            {attendanceLoading ? (
              <div style={emptyBoxStyle}>기록을 불러오는 중입니다...</div>
            ) : attendanceMessage ? (
              <div style={emptyBoxStyle}>{attendanceMessage}</div>
            ) : groupedAttendanceRows.length === 0 ? (
              <div style={emptyBoxStyle}>검색 결과가 없습니다.</div>
            ) : (
              <div style={tableScrollStyle}>
                <table style={attendanceTableStyle}>
                  <thead>
                    <tr>
                      <th style={thStyle}>이름</th>
                      <th style={thStyle}>주민번호</th>
                      <th style={thStyle}>근무지</th>
                      <th style={thStyle}>날짜</th>
                      <th style={thStyle}>시급 출근</th>
                      <th style={thStyle}>시급 퇴근</th>
                      <th style={thStyle}>시급 근무시간</th>
                      <th style={thStyle}>도급 구간</th>
                      <th style={thStyle}>시급</th>
                      <th style={thStyle}>세전 급여</th>
                      <th style={thStyle}>세후 급여</th>
                      <th style={thStyle}>상태</th>
                      {/* 관리 칸은 오른쪽에 고정 — 가로 스크롤을 해도 수정·저장·취소 버튼이 항상 보입니다 */}
                      <th style={{ ...thStyle, ...empStickyRightStyle, zIndex: 3 }}>관리</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupedAttendanceRows.map((row) => {
                      const isEditingAttendance =
                        editingAttendanceKey === row.key;

                      return (
                        <tr key={row.key}>
                          <td style={tdStyle}>
                            <span style={nameTextStyle}>{row.employeeName}</span>
                            {isCarrotEmployeeId(row.employeeId) && <span style={carrotBadgeStyle}>당근</span>}
                          </td>

                          <td style={tdStyle}>{row.residentPrefix || "-"}</td>

                          <td style={tdStyle}>
                            <span
                              style={{
                                ...badgeStyle,
                                ...getWorkplaceBadgeColor(row.workplaceName),
                              }}
                            >
                              {row.workplaceName}
                            </span>
                          </td>

                          <td style={tdStyle}>{formatDate(row.date)}</td>

                          <td style={tdStyle}>
                            {isEditingAttendance ? (
                              row.contractType === "piece" ? (
                                // 도급 직원은 기록이 전부 도급 구간이라 이 칸이 도급 출근입니다.
                                <label style={pieceEditLabelStyle}>
                                  도급 출근
                                  <input
                                    type="time"
                                    step={60}
                                    value={editPieceCheckInTime}
                                    onChange={(e) =>
                                      setEditPieceCheckInTime(e.target.value)
                                    }
                                    style={timeInputStyle}
                                  />
                                </label>
                              ) : (
                                <input
                                  type="time"
                                  step={60}
                                  value={editCheckInTime}
                                  onChange={(e) =>
                                    setEditCheckInTime(e.target.value)
                                  }
                                  style={timeInputStyle}
                                />
                              )
                            ) : row.contractType === "piece" && !row.hasHourly ? (
                              <span style={notApplicableStyle}>해당없음</span>
                            ) : !row.hasHourly &&
                              (row.pieceCheckIn || row.pieceCheckOut) ? (
                              <span
                                style={{
                                  ...badgeStyle,
                                  backgroundColor: "#f3e8ff",
                                  color: "#6b21a8",
                                }}
                                title="이 날은 시급 근무 없이 도급만 했습니다"
                              >
                                도급만
                              </span>
                            ) : (
                              formatCheckInTime(row.checkIn)
                            )}
                          </td>

                          <td style={tdStyle}>
                            {isEditingAttendance ? (
                              row.contractType === "piece" ? (
                                <label style={pieceEditLabelStyle}>
                                  도급 퇴근
                                  <input
                                    type="time"
                                    step={60}
                                    value={editPieceCheckOutTime}
                                    onChange={(e) =>
                                      setEditPieceCheckOutTime(e.target.value)
                                    }
                                    style={timeInputStyle}
                                  />
                                </label>
                              ) : (
                                <input
                                  type="time"
                                  step={60}
                                  value={editCheckOutTime}
                                  onChange={(e) =>
                                    setEditCheckOutTime(e.target.value)
                                  }
                                  style={timeInputStyle}
                                />
                              )
                            ) : row.contractType === "piece" && !row.hasHourly ? (
                              <span style={notApplicableStyle}>해당없음</span>
                            ) : (
                              formatCheckOutTime(row.checkOut)
                            )}
                          </td>

                          <td style={tdStyle}>
                            {row.contractType === "piece" && !row.hasHourly ? (
                              <span style={notApplicableStyle}>해당없음</span>
                            ) : row.missingCheckOut ? (
                              <span style={{ color: "#dc2626", fontWeight: 700 }}>
                                퇴근 누락
                              </span>
                            ) : (
                              formatWorkMinutes(row.workMinutes)
                            )}
                          </td>

                          <td style={tdStyle}>
                            {isEditingAttendance && row.contractType === "hybrid" ? (
                              // 도급 입력칸은 시급+도급 직원에게만 보입니다.
                              // (시급 직원은 도급이 없고, 도급 직원은 앞의 출근/퇴근 칸이 곧 도급 기록입니다.)
                              // 가로로 길어지지 않도록 위아래로 쌓습니다.
                              <div
                                style={{
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: "4px",
                                }}
                              >
                                <label style={pieceEditLabelStyle}>
                                  도급 출근
                                  <input
                                    type="time"
                                    step={60}
                                    value={editPieceCheckInTime}
                                    onChange={(e) =>
                                      setEditPieceCheckInTime(e.target.value)
                                    }
                                    style={timeInputStyle}
                                  />
                                </label>
                                <label style={pieceEditLabelStyle}>
                                  도급 퇴근
                                  <input
                                    type="time"
                                    step={60}
                                    value={editPieceCheckOutTime}
                                    onChange={(e) =>
                                      setEditPieceCheckOutTime(e.target.value)
                                    }
                                    style={timeInputStyle}
                                  />
                                </label>
                              </div>
                            ) : (
                              <PieceSegmentCell row={row} />
                            )}
                          </td>

                          <td style={tdStyle}>
                            {row.contractType === "piece"
                              ? "일급제"
                              : row.hourlyWage > 0
                                ? formatCurrency(row.hourlyWage)
                                : "-"}
                          </td>

                          <td style={tdStyle}>
                            {isEditingAttendance ? (
                              <div>
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  value={editGrossPay}
                                  onChange={(e) =>
                                    setEditGrossPay(e.target.value)
                                  }
                                  placeholder={
                                    row.hourlyPay !== null
                                      ? `자동 ${row.hourlyPay.toLocaleString()}`
                                      : "자동"
                                  }
                                  title="시급분만 대체, 도급 일급은 별도 지급됩니다. 비워두면 근무시간 × 시급으로 자동 계산합니다."
                                  style={{
                                    ...dateTimeInputStyle,
                                    width: "92px",
                                    minWidth: 0,
                                    padding: "7px 8px",
                                    fontSize: "13px",
                                    textAlign: "right",
                                  }}
                                />
                                <div
                                  style={{
                                    marginTop: "2px",
                                    fontSize: "10px",
                                    color: "#6b7280",
                                    whiteSpace: "nowrap",
                                  }}
                                  title="시급분만 대체, 도급 일급은 별도 지급"
                                >
                                  시급분만 대체
                                  {row.piecePay > 0 &&
                                    ` · 도급 +${row.piecePay.toLocaleString()}`}
                                </div>
                              </div>
                            ) : (
                              <div>
                                {row.grossPay !== null
                                  ? formatCurrency(row.grossPay)
                                  : "-"}

                                {row.payOverride !== null && (
                                  <div
                                    style={{
                                      marginTop: "3px",
                                      fontSize: "10px",
                                      fontWeight: 800,
                                      color: "#b45309",
                                    }}
                                    title={
                                      (row.autoGrossPay !== null
                                        ? `자동 계산은 ${row.autoGrossPay.toLocaleString()}원입니다. `
                                        : "자동 계산값이 없는 날입니다. ") +
                                      "직접 지정은 시급분만 대체하고, 도급 일급은 별도로 지급됩니다."
                                    }
                                  >
                                    시급분 직접 지정
                                    {row.piecePay > 0 && (
                                      <span style={{ fontWeight: 600, color: "#6b7280" }}>
                                        {" "}
                                        + 도급 {row.piecePay.toLocaleString()}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td style={tdStyle}>
                            {row.netPay !== null
                              ? formatCurrency(row.netPay)
                              : "-"}
                          </td>

                          <td style={tdStyle}>
                            <span
                              style={{
                                ...badgeStyle,
                                color: row.statusColor,
                                backgroundColor: row.statusBg,
                              }}
                            >
                              {row.statusText}
                            </span>
                          </td>

                          <td style={{ ...tdStyle, ...empStickyRightStyle }}>
                            <div style={actionWrapStyle}>
                              {isEditingAttendance ? (
                                <>
                                  <button
                                    onClick={() => saveAttendanceEdit(row)}
                                    style={primarySmallButtonStyle}
                                    disabled={attendanceSaving}
                                  >
                                    저장
                                  </button>
                                  <button
                                    onClick={cancelAttendanceEdit}
                                    style={secondarySmallButtonStyle}
                                    disabled={attendanceSaving}
                                  >
                                    취소
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    onClick={() => startAttendanceEdit(row)}
                                    style={primarySmallButtonStyle}
                                  >
                                    수정
                                  </button>
                                  <button
                                    onClick={() => deleteAttendanceRow(row)}
                                    style={{
                                      ...secondarySmallButtonStyle,
                                      backgroundColor: "#fee2e2",
                                      color: "#b91c1c",
                                      borderColor: "#fecaca",
                                    }}
                                  >
                                    삭제
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === "employees" && (
          <section style={cardStyle}>
            <div style={employeeHeaderStyle}>
              <div style={{ display: "flex", alignItems: "baseline", gap: "12px", flexWrap: "wrap" }}>
                <h2 style={sectionTitleStyle}>직원 관리</h2>
                <span style={employeeCountStyle}>
                  재직 {employees.filter((employee) => employee.is_active).length}명 · 전체{" "}
                  {employees.length}명
                </span>
              </div>
            </div>

            <div style={employeeFilterRowStyle}>
              <input
                type="text"
                placeholder="이름 · 휴대폰번호 검색"
                value={employeeSearch}
                onChange={(e) => setEmployeeSearch(e.target.value)}
                style={employeeSearchInputStyle}
              />

              <WorkplaceMultiFilter
                selected={selectedWorkplaces}
                onChange={setSelectedWorkplaces}
              />

              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value as StatusFilter)}
                style={employeeStatusSelectStyle}
                aria-label="상태 필터"
              >
                <option value="전체">상태 전체</option>
                <option value="활성">활성</option>
                <option value="비활성">비활성</option>
              </select>

              <button onClick={fetchEmployees} style={employeeRefreshButtonStyle}>
                새로고침
              </button>
            </div>

            <div style={employeeHintStyle}>
              휴대폰을 바꾼 직원은 오른쪽 <strong>⋯</strong> 메뉴에서 기기 재연결 코드를 발급해 새
              휴대폰 회원등록 화면에 입력하게 하면 됩니다.
            </div>

            {employeeLoading ? (
              <div style={emptyBoxStyle}>직원 목록을 불러오는 중입니다...</div>
            ) : employeeMessage ? (
              <div style={emptyBoxStyle}>{employeeMessage}</div>
            ) : filteredEmployees.length === 0 ? (
              <div style={emptyBoxStyle}>직원이 없습니다.</div>
            ) : (
              <div style={tableScrollStyle}>
                <table style={employeeListTableStyle}>
                  <thead>
                    <tr>
                      <th style={{ ...empThStyle, ...empStickyLeftStyle, zIndex: 3 }}>이름</th>
                      <th style={empThStyle}>연락처</th>
                      <th style={empThStyle}>급여 계좌</th>
                      <th style={empThStyle}>근무 정보</th>
                      <th style={empThStyle}>역할그룹</th>
                      <th style={{ ...empThStyle, textAlign: "right" }}>시급</th>
                      <th style={empThStyle}>상태</th>
                      <th
                        style={{
                          ...empThStyle,
                          ...empStickyRightStyle,
                          zIndex: 3,
                          textAlign: "right",
                        }}
                      >
                        관리
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEmployees.map((employee) => {
                      const reconnectInfo = reconnectInfoMap[employee.id];
                      const inactive = !employee.is_active;
                      const rowColor = inactive ? "#9ca3af" : "#111827";
                      const subColor = inactive ? "#b6bcc6" : "#6b7280";
                      const contractType = toContractType(employee.contract_type);
                      const workplace = employee.workplace_name || "장사꾼";
                      const noGroupWorkplace =
                        workplace === "헤모즈" ||
                        workplace === "깨소금" ||
                        workplace === "로엔티크";
                      const codeIssued =
                        !!reconnectInfo ||
                        (!!employee.reconnect_expires_at &&
                          new Date(employee.reconnect_expires_at).getTime() > Date.now());

                      return (
                        <tr key={employee.id} style={{ color: rowColor }}>
                          <td style={{ ...empTdStyle, ...empStickyLeftStyle, color: rowColor }}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                              <span style={{ fontWeight: 800, fontSize: "14px" }}>
                                {employee.name}
                              </span>
                              {employee.employment_type === "carrot" && (
                                <EmployeeMarkButton
                                  size={22}
                                  mark={employeeMarks[String(employee.id)] ?? null}
                                  onClick={() => cycleEmployeeMark(employee.id)}
                                />
                              )}
                            </span>
                          </td>

                          <td style={{ ...empTdStyle, color: rowColor }}>
                            <div style={{ fontWeight: 600 }}>{formatPhone(employee.phone)}</div>
                            <div style={{ ...empSubTextStyle, color: subColor }}>
                              {getMaskedResidentNumber(employee)}
                            </div>
                          </td>

                          <td style={{ ...empTdStyle, color: rowColor }}>
                            <div style={{ fontWeight: 600 }}>{employee.bank_name || "-"}</div>
                            <div style={{ ...empSubTextStyle, color: subColor }}>
                              {employee.account_number || "-"}
                            </div>
                          </td>

                          <td style={empTdStyle}>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
                              <span
                                style={{
                                  ...empBadgeStyle,
                                  backgroundColor: "#e0f2fe",
                                  color: "#075985",
                                  opacity: inactive ? 0.5 : 1,
                                }}
                              >
                                {workplace}
                              </span>
                              <span
                                style={{
                                  ...empBadgeStyle,
                                  backgroundColor:
                                    employee.employment_type === "carrot" ? "#ffedd5" : "#dcfce7",
                                  color:
                                    employee.employment_type === "carrot" ? "#c2410c" : "#166534",
                                  opacity: inactive ? 0.5 : 1,
                                }}
                              >
                                {employee.employment_type === "carrot" ? "당근" : "고정"}
                              </span>
                              {contractType === "hourly" ? (
                                <span
                                  style={{
                                    ...empBadgeStyle,
                                    backgroundColor: "#f3f4f6",
                                    color: "#374151",
                                    opacity: inactive ? 0.5 : 1,
                                  }}
                                >
                                  {CONTRACT_TYPE_LABEL.hourly}
                                </span>
                              ) : (
                                <span
                                  style={{
                                    ...empBadgeStyle,
                                    fontWeight: 800,
                                    backgroundColor:
                                      contractType === "hybrid" ? "#ede9fe" : "#ffedd5",
                                    color: contractType === "hybrid" ? "#5b21b6" : "#9a3412",
                                    opacity: inactive ? 0.5 : 1,
                                  }}
                                >
                                  {CONTRACT_TYPE_LABEL[contractType]} · 일급{" "}
                                  {getDailyWage(employee).toLocaleString("ko-KR")}원
                                </span>
                              )}
                            </div>
                          </td>

                          <td style={empTdStyle}>
                            {!noGroupWorkplace && employee.schedule_group ? (
                              <span
                                style={{
                                  ...empBadgeStyle,
                                  backgroundColor: "#f5f3ff",
                                  color: "#6d28d9",
                                  opacity: inactive ? 0.5 : 1,
                                }}
                              >
                                {employee.schedule_group}
                              </span>
                            ) : (
                              <span style={{ color: subColor }}>—</span>
                            )}
                          </td>

                          <td
                            style={{
                              ...empTdStyle,
                              color: rowColor,
                              textAlign: "right",
                              fontVariantNumeric: "tabular-nums",
                              fontWeight: 700,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {contractType === "piece"
                              ? "일급제"
                              : `${(employee.hourly_wage || 0).toLocaleString("ko-KR")}원`}
                          </td>

                          <td style={empTdStyle}>
                            <div
                              style={{
                                fontWeight: 700,
                                whiteSpace: "nowrap",
                                color: employee.is_active ? "#15803d" : "#9ca3af",
                              }}
                            >
                              {employee.is_active ? "● 활성" : "○ 비활성"}
                            </div>
                            {codeIssued && (
                              <div style={empReconnectNoteStyle}>재연결 코드 발급됨</div>
                            )}
                          </td>

                          <td style={{ ...empTdStyle, ...empStickyRightStyle }}>
                            <div style={empActionWrapStyle}>
                              <button
                                onClick={() => startEdit(employee)}
                                style={primarySmallButtonStyle}
                              >
                                수정
                              </button>

                              <EmployeeActionMenu
                                isActive={employee.is_active}
                                reconnectLoading={reconnectLoadingId === employee.id}
                                deleting={deletingEmployeeId === employee.id}
                                canCopyCode={!!reconnectInfo?.code}
                                onIssueReconnect={() => issueReconnectCode(employee)}
                                onResetDevices={() => resetEmployeeDevices(employee)}
                                onCopyCode={() => copyReconnectCode(employee.id)}
                                onToggleActive={() => toggleEmployeeActive(employee)}
                                onDelete={() => deleteEmployee(employee)}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === "employees" && editingEmployeeId !== null && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 100,
              backgroundColor: "rgba(15, 23, 42, 0.46)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
            }}
          >
            <div
              style={{
                width: "100%",
                maxWidth: "620px",
                borderRadius: "22px",
                backgroundColor: "#ffffff",
                boxShadow: "0 24px 80px rgba(15, 23, 42, 0.28)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  padding: "20px 22px",
                  borderBottom: "1px solid #e5e7eb",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: "12px",
                  background: "linear-gradient(to bottom right, #f8fafc, #ffffff)",
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: "20px",
                      fontWeight: 900,
                      color: "#111827",
                    }}
                  >
                    직원 정보 수정
                  </div>
                  <div
                    style={{
                      marginTop: "6px",
                      fontSize: "13px",
                      color: "#6b7280",
                      fontWeight: 600,
                    }}
                  >
                    기본 정보와 근무지, 고용형태, 근로형태·시급·도급 일급, 역할그룹을 한 번에 수정합니다.
                  </div>
                </div>

                <button
                  type="button"
                  onClick={cancelEdit}
                  style={{
                    width: "36px",
                    height: "36px",
                    borderRadius: "999px",
                    border: "1px solid #e5e7eb",
                    backgroundColor: "#ffffff",
                    color: "#111827",
                    fontSize: "22px",
                    fontWeight: 800,
                    cursor: "pointer",
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </div>

              <div style={{ padding: "22px" }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: "14px",
                  }}
                >
                  <div>
                    <label style={labelStyle}>이름</label>
                    <input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>휴대폰번호</label>
                    <input
                      value={editPhone}
                      onChange={(e) =>
                        setEditPhone(e.target.value.replace(/[^0-9]/g, ""))
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>주민번호</label>
                    <input
                      value={editResidentNumber}
                      onChange={(e) =>
                        setEditResidentNumber(
                          e.target.value.replace(/[^0-9]/g, "").slice(0, 13)
                        )
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>은행</label>
                    <input
                      value={editBankName}
                      onChange={(e) => setEditBankName(e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>계좌번호</label>
                    <input
                      value={editAccountNumber}
                      onChange={(e) =>
                        setEditAccountNumber(
                          e.target.value.replace(/[^0-9-]/g, "")
                        )
                      }
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <label style={labelStyle}>근무지</label>
                    <select
                      value={editWorkplaceName}
                      onChange={(e) => {
                        const nextWorkplace = e.target.value as WorkplaceName;

                        setEditWorkplaceName(nextWorkplace);

                        if (!isValidScheduleGroupForWorkplace(nextWorkplace, editScheduleGroup)) {
                          setEditScheduleGroup("");
                        }
                      }}
                      style={inputStyle}
                    >
                      <option value="장사꾼">장사꾼</option>
                      <option value="헤모즈">헤모즈</option>
                      <option value="깨소금">깨소금</option>
                  <option value="로엔티크">로엔티크</option>
                    </select>
                  </div>

                  <div>
                    <label style={labelStyle}>고용형태</label>
                    <select
                      value={editEmploymentType}
                      onChange={(e) =>
                        setEditEmploymentType(e.target.value as "fixed" | "carrot")
                      }
                      style={inputStyle}
                    >
                      <option value="fixed">고정</option>
                      <option value="carrot">당근</option>
                    </select>
                  </div>

                  <div style={{ gridColumn: "1 / -1" }}>
                    <label style={labelStyle}>근로형태</label>
                    <div style={contractToggleRowStyle}>
                      {(["hourly", "piece", "hybrid"] as ContractType[]).map((type) => {
                        const active = editContractType === type;

                        return (
                          <button
                            key={type}
                            type="button"
                            onClick={() => setEditContractType(type)}
                            aria-pressed={active}
                            style={{
                              ...contractToggleButtonStyle,
                              ...(active
                                ? type === "hybrid"
                                  ? contractToggleActiveHybridStyle
                                  : contractToggleActiveStyle
                                : {}),
                            }}
                          >
                            {CONTRACT_TYPE_LABEL[type]}
                          </button>
                        );
                      })}
                    </div>

                    <div style={contractFieldsRowStyle}>
                      {editContractType !== "piece" && (
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <label style={labelStyle}>시급 (원)</label>
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            placeholder="예: 10320"
                            value={editHourlyWage}
                            onChange={(e) =>
                              setEditHourlyWage(e.target.value.replace(/[^0-9]/g, ""))
                            }
                            style={inputStyle}
                          />
                        </div>
                      )}

                      {editContractType !== "hourly" && (
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <label style={labelStyle}>도급 일급 (세전, 원)</label>
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            placeholder="예: 100000"
                            value={editDailyWage}
                            onChange={(e) =>
                              setEditDailyWage(e.target.value.replace(/[^0-9]/g, ""))
                            }
                            style={
                              editContractType === "hybrid"
                                ? { ...inputStyle, border: "2px solid #7c3aed" }
                                : inputStyle
                            }
                          />
                        </div>
                      )}
                    </div>

                    {editContractType !== "hourly" && (
                      <div style={{ marginTop: "8px", fontSize: "12px", color: "#6b7280" }}>
                        도급 일급은 도급 출근·퇴근을 모두 찍은 날 지급됩니다. 바꾼 일급은 이후 새
                        기록부터 적용됩니다.
                      </div>
                    )}
                  </div>

                  {editWorkplaceName !== "로엔티크" && (
                    <div style={{ gridColumn: "1 / -1" }}>
                      <label style={labelStyle}>역할그룹</label>
                      <select
                        value={editScheduleGroup}
                        onChange={(e) => setEditScheduleGroup(e.target.value)}
                        style={inputStyle}
                      >
                        {getScheduleGroupOptions(editWorkplaceName).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div
                  style={{
                    display: "flex",
                    justifyContent: "flex-end",
                    gap: "10px",
                    marginTop: "22px",
                  }}
                >
                  <button
                    type="button"
                    onClick={cancelEdit}
                    style={secondarySmallButtonStyle}
                  >
                    취소
                  </button>

                  <button
                    type="button"
                    onClick={() => updateEmployee(editingEmployeeId)}
                    style={primarySmallButtonStyle}
                  >
                    저장
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

                {tab === "payroll" && (
          <section style={cardStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>급여 관리</h2>
                <p style={sectionDescriptionStyle}>
                  기간을 직접 선택해서 직원별 합산 급여와 주휴수당을 한 줄로 확인할
                  수 있습니다.
                </p>
              </div>

              <div style={sectionHeaderButtonWrapStyle}>
                <button onClick={downloadPayrollExcel} style={primaryButtonStyle}>
                  상세 엑셀 다운로드
                </button>

                <button
                  onClick={downloadPayrollSummaryExcel}
                  style={primaryButtonStyle}
                >
                  직원별 합산 다운로드
                </button>
              </div>
            </div>

            <div style={bankTransferBoxStyle}>
              <div style={bankTransferHeaderStyle}>
                <div>
                  <h3 style={bankTransferTitleStyle}>은행제출용 (다건이체)</h3>
                  <p style={bankTransferDescStyle}>
                    선택한 기간의 세후 급여를 은행 대량이체 업로드 양식으로
                    받습니다. 금액은 위 급여대장과 같은 값을 씁니다.
                  </p>
                </div>

                <button
                  onClick={downloadBankTransferExcel}
                  disabled={bankTransferDownloading}
                  style={{
                    ...primaryButtonStyle,
                    backgroundColor: "#1d4ed8",
                    opacity: bankTransferDownloading ? 0.6 : 1,
                    cursor: bankTransferDownloading ? "default" : "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {bankTransferDownloading
                    ? "생성 중..."
                    : "은행제출용 다운로드"}
                </button>
              </div>

              <div style={bankTransferStatWrapStyle}>
                <span style={bankTransferStatStyle}>
                  이체 대상 <strong>{bankTransfer.rows.length}건</strong>
                </span>
                <span style={bankTransferStatStyle}>
                  파일 <strong>{bankTransfer.chunks.length}개</strong>
                  {bankTransfer.rows.length > ROWS_PER_FILE &&
                    ` (${ROWS_PER_FILE}건씩 분할)`}
                </span>
                <span style={bankTransferStatStyle}>
                  이체금액 합계{" "}
                  <strong>
                    {formatCurrency(
                      bankTransfer.rows.reduce((sum, row) => sum + row.amount, 0)
                    )}
                  </strong>
                </span>
              </div>

              {bankTransfer.excluded.length > 0 && (
                <div style={bankTransferWarnStyle}>
                  <button
                    type="button"
                    onClick={() => setBankExcludedOpen((prev) => !prev)}
                    aria-expanded={bankExcludedOpen}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      width: "100%",
                      padding: 0,
                      border: "none",
                      background: "none",
                      color: "inherit",
                      font: "inherit",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <strong>
                      {bankTransfer.excluded.length}명 제외됨 — 이 직원은 급여가
                      이체되지 않습니다
                    </strong>
                    <span style={{ marginLeft: "auto", fontSize: "12px", fontWeight: 700, whiteSpace: "nowrap" }}>
                      {bankExcludedOpen ? "접기 ▲" : "펼치기 ▼"}
                    </span>
                  </button>
                  {bankExcludedOpen && (
                  <ul style={bankTransferWarnListStyle}>
                    {bankTransfer.excluded.map((item, index) => (
                      <li key={`${item.employeeName}-${index}`}>
                        {item.employeeName} — {item.reason}
                        {item.detail ? ` ("${item.detail}")` : ""}
                      </li>
                    ))}
                  </ul>
                  )}
                  <div style={bankTransferWarnHelpStyle}>
                    직원 관리에서 은행명·계좌번호를 채우면 다음 다운로드부터
                    포함됩니다.
                  </div>
                </div>
              )}

              <div style={bankTransferHintStyle}>
                파일이 여러 개면 순서대로 자동 다운로드됩니다. 자동으로 안 뜨면
                브라우저의 팝업·다중 다운로드 차단을 해제한 뒤 다시 눌러주세요.
              </div>
            </div>

            <div style={paySummaryWrapStyle}>
              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>총 근무시간 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatHoursToText(payrollSummary.totalHours)}
                </div>
              </div>

              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>기본급 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(Math.round(payrollSummary.basePay))}
                </div>
              </div>

              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>주휴수당 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(Math.round(payrollSummary.weeklyAllowance))}
                </div>
              </div>

              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>세전 급여 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(Math.round(payrollSummary.grossPay))}
                </div>
              </div>

              <div style={paySummaryCardStyle}>
                <div style={paySummaryLabelStyle}>세후 급여 합계</div>
                <div style={paySummaryValueStyle}>
                  {formatCurrency(Math.round(payrollSummary.netPay))}
                </div>
              </div>
            </div>

            <div style={filterRowStyle}>
              <div style={dateFieldGroupStyle}>
                <label style={labelStyle}>시작일</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={dateFieldGroupStyle}>
                <label style={labelStyle}>종료일</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={fieldGroupStyle}>
                <label style={labelStyle}>이름 검색</label>
                <input
                  type="text"
                  placeholder="직원 이름 입력"
                  value={employeeSearch}
                  onChange={(e) => setEmployeeSearch(e.target.value)}
                  style={inputStyle}
                />
              </div>

              <div style={workplaceFieldGroupStyle}>
                <label style={labelStyle}>근무지 필터</label>
                <WorkplaceMultiFilter
                  selected={selectedWorkplaces}
                  onChange={setSelectedWorkplaces}
                />
              </div>

              <div style={fieldButtonGroupStyle}>
                <button onClick={fetchPayroll} style={primaryButtonStyle}>
                  조회하기
                </button>
              </div>
            </div>

            <div style={{ ...warningBoxStyle, marginBottom: "18px" }}>
              화면은 직원별 합산으로 표시됩니다. 상세 엑셀 다운로드는 기존처럼 주차별로 내려받을 수 있습니다.
            </div>

            {payrollLoading ? (
              <div style={emptyBoxStyle}>급여 데이터를 불러오는 중입니다...</div>
            ) : payrollMessage ? (
              <div style={emptyBoxStyle}>{payrollMessage}</div>
            ) : monthlyPayrollRows.length === 0 ? (
              <div style={emptyBoxStyle}>급여 데이터가 없습니다.</div>
            ) : (
              <div style={tableScrollStyle}>
                <table style={tableStyle}>
                  <thead>
                    <tr>
                      <th style={thStyle}>이름</th>
                      <th style={thStyle}>근무지</th>
                      <th style={thStyle}>주민번호</th>
                      <th style={thStyle}>은행</th>
                      <th style={thStyle}>계좌번호</th>
                      <th style={thStyle}>조회 시작</th>
                      <th style={thStyle}>조회 종료</th>
                      <th style={thStyle}>총 근무시간</th>
                      <th style={thStyle}>시급</th>
                      <th style={thStyle}>기본급</th>
                      <th style={thStyle}>주휴수당</th>
                      <th style={thStyle}>세전 급여</th>
                      <th
                        style={{ ...thStyle, cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" }}
                        title="누를 때마다 높은순 → 낮은순 → 이름순"
                        onClick={() =>
                          setNetPaySort((prev) =>
                            prev === null ? "desc" : prev === "desc" ? "asc" : null
                          )
                        }
                      >
                        세후 급여{" "}
                        <span style={{ color: netPaySort ? "#059669" : "#94a3b8" }}>
                          {netPaySort === "desc" ? "▼" : netPaySort === "asc" ? "▲" : "↕"}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyPayrollRows.map((row, index) => {
                      const employee = employeeMap.get(Number(row.employeeId));
                      const workplaceName = row.workplaceName || employee?.workplace_name || "장사꾼";

                      return (
                        <tr key={`${row.employeeId}-${row.weekStart}-${index}`}>
                          <td style={tdStyle}>
                            <span style={nameTextStyle}>{row.employeeName}</span>
                            {isCarrotEmployeeId(row.employeeId) && <span style={carrotBadgeStyle}>당근</span>}
                          </td>
                          <td style={tdStyle}>
                            <span
                              style={{
                                ...badgeStyle,
                                ...getWorkplaceBadgeColor(workplaceName),
                              }}
                            >
                              {workplaceName}
                            </span>
                          </td>
                          <td style={tdStyle}>
                            {getMaskedResidentNumber(employee)}
                          </td>
                          <td style={tdStyle}>{employee?.bank_name || "-"}</td>
                          <td style={tdStyle}>
                            {employee?.account_number || "-"}
                          </td>
                          <td style={tdStyle}>{formatDate(row.weekStart)}</td>
                          <td style={tdStyle}>{formatDate(row.weekEnd)}</td>
                          <td style={tdStyle}>
                            {formatHoursToText(row.totalHours)}
                          </td>
                          <td style={tdStyle}>
                            {formatCurrency(row.hourlyWage)}
                          </td>
                          <td style={tdStyle}>
                            {formatCurrency(Math.round(row.basePay))}
                          </td>
                          <td
                            style={{
                              ...tdStyle,
                              color: "#2563eb",
                              fontWeight: 700,
                            }}
                          >
                            {formatCurrency(Math.round(row.weeklyAllowance))}
                          </td>
                          <td style={tdStyle}>
                            {formatCurrency(Math.round(row.grossPay))}
                          </td>
                          <td
                            style={{
                              ...tdStyle,
                              color: "#059669",
                              fontWeight: 700,
                            }}
                          >
                            {formatCurrency(Math.round(row.netPay))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === "contracts" && (
  <>
    {/* 🔥 만료 임박 경고 카드 */}
    <section
      style={{
        ...warningBoxStyle,
        marginBottom: "16px",
        backgroundColor: "#fef2f2",
        border: "1px solid #fecaca",
        color: "#991b1b",
      }}
    >
      <strong>⚠️ 계약 종료일이 임박한 직원 ({CONTRACT_WARNING_DAYS}일 이내)</strong>

      <div style={{ marginTop: "12px" }}>
        {filteredContractEmployees.filter((emp) => {
          if (!emp.contract_end_date) return false;

          const today = new Date();
          const end = new Date(`${emp.contract_end_date}T00:00:00`);
          const diffDays = Math.ceil(
            (end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
          );

          return diffDays >= 0 && diffDays <= CONTRACT_WARNING_DAYS;
        }).length === 0 ? (
          <div style={{ color: "#6b7280", marginTop: "8px" }}>
            현재 선택한 근무지 기준 {CONTRACT_WARNING_DAYS}일 이내 계약 종료 예정 직원이 없습니다.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {filteredContractEmployees
              .filter((emp) => {
                if (!emp.contract_end_date) return false;

                const today = new Date();
                const end = new Date(`${emp.contract_end_date}T00:00:00`);
                const diffDays = Math.ceil(
                  (end.getTime() - today.getTime()) /
                    (1000 * 60 * 60 * 24)
                );

                return diffDays >= 0 && diffDays <= CONTRACT_WARNING_DAYS;
              })
              // 30일로 늘리면서 인원이 많아져 급한 사람부터 보이게 정렬합니다.
              .sort((a, b) =>
                String(a.contract_end_date).localeCompare(
                  String(b.contract_end_date)
                ) || a.name.localeCompare(b.name, "ko")
              )
              .map((emp) => {
                const today = new Date();
                const end = new Date(`${emp.contract_end_date}T00:00:00`);
                const diffDays = Math.ceil(
                  (end.getTime() - today.getTime()) /
                    (1000 * 60 * 60 * 24)
                );

                const workplaceName = emp.workplace_name || "장사꾼";

                return (
                  <div
                    key={emp.id}
                    style={{
                      backgroundColor: "#ffffff",
                      border: "1px solid #fecaca",
                      borderRadius: "12px",
                      padding: "10px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "12px",
                      flexWrap: "wrap",
                    }}
                  >
                    <span>
                      <strong>{emp.name}</strong> / {formatPhone(emp.phone)} /{" "}
                      <span
                        style={{
                          ...badgeStyle,
                          ...getWorkplaceBadgeColor(workplaceName),
                        }}
                      >
                        {workplaceName}
                      </span>
                    </span>
                    <span>
                      종료일: {formatDate(emp.contract_end_date || "")} /{" "}
                      <strong>
                        {diffDays === 0
                          ? "오늘 만료"
                          : `${diffDays}일 남음`}
                      </strong>
                    </span>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </section>

    {/* 🔥 계약 관리 테이블 */}
    <section style={cardStyle}>
      <div style={sectionHeaderStyle}>
        <div>
          <h2 style={sectionTitleStyle}>근로계약서 관리</h2>
          <p style={sectionDescriptionStyle}>
            직원별 계약 시작일과 종료일을 근무지 기준으로 관리할 수 있습니다.
          </p>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(240px, 1.2fr) 150px minmax(240px, 1fr) auto",
          gap: "12px",
          alignItems: "end",
          marginBottom: "18px",
        }}
      >
        <div style={fieldGroupStyle}>
          <label style={labelStyle}>직원 이름 검색</label>
          <input
            type="text"
            value={contractSearch}
            onChange={(e) => setContractSearch(e.target.value)}
            placeholder="직원 이름을 입력하세요"
            style={{
              ...inputStyle,
              width: "100%",
            }}
          />
        </div>

        <div style={{ ...fieldGroupStyle, minWidth: 0 }}>
          <label style={labelStyle}>고용형태</label>
          <select
            value={contractTypeFilter}
            onChange={(e) => setContractTypeFilter(e.target.value as typeof contractTypeFilter)}
            style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }}
          >
            <option value="all">고정 + 당근</option>
            <option value="fixed">고정만</option>
            <option value="carrot">당근만</option>
          </select>
        </div>

        <div style={workplaceFieldGroupStyle}>
          <label style={labelStyle}>근무지 필터</label>
          <WorkplaceMultiFilter
            selected={selectedWorkplaces}
            onChange={setSelectedWorkplaces}
          />
        </div>

        <div style={fieldButtonGroupStyle}>
          <button onClick={fetchEmployees} style={primaryButtonStyle}>
            직원 새로고침
          </button>
        </div>
      </div>

      {filteredContractEmployees.length === 0 ? (
        <div style={emptyBoxStyle}>선택한 근무지에 해당하는 직원이 없습니다.</div>
      ) : (
        <div style={tableScrollStyle}>
          <table style={employeeTableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>이름</th>
                <th style={thStyle}>근무지</th>
                <th style={thStyle}>휴대폰번호</th>
                <th style={thStyle}>주민번호</th>
                <th style={thStyle}>첫입사일</th>
                <th style={thStyle}>계약 시작일</th>
                <th style={thStyle}>계약 종료일</th>
                <th style={thStyle}>관리</th>
              </tr>
            </thead>

            <tbody>
              {filteredContractEmployees.map((emp) => {
                const workplaceName = emp.workplace_name || "장사꾼";

                const isCarrot = emp.employment_type === "carrot";

                // 비활성 직원은 회색으로 보이고 날짜 수정·저장·갱신을 막습니다(2026-12-15 사용자 요청).
                const isInactive = !emp.is_active;

                return (
                  <tr
                    key={emp.id}
                    style={isInactive ? { backgroundColor: "#f3f4f6", color: "#9ca3af" } : undefined}
                    title={isInactive ? "비활성 직원 — 계약기간을 수정할 수 없습니다" : undefined}
                  >
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                      {emp.name}
                      {isInactive && (
                        <span style={{ ...badgeStyle, marginLeft: 6, backgroundColor: "#e5e7eb", color: "#6b7280" }}>
                          비활성
                        </span>
                      )}
                      {/* 고용형태 표시(2026-11-23 사용자 요청). 직원관리 목록과 같은 색 */}
                      <span
                        style={{
                          ...badgeStyle,
                          marginLeft: 6,
                          backgroundColor: isCarrot ? "#ffedd5" : "#dcfce7",
                          color: isCarrot ? "#c2410c" : "#166534",
                        }}
                      >
                        {isCarrot ? "당근" : "고정"}
                      </span>
                    </td>
                    <td style={tdStyle}>
                      <span
                        style={{
                          ...badgeStyle,
                          ...getWorkplaceBadgeColor(workplaceName),
                        }}
                      >
                        {workplaceName}
                      </span>
                    </td>
                    <td style={tdStyle}>{formatPhone(emp.phone)}</td>
                    <td style={tdStyle}>{getMaskedResidentNumber(emp)}</td>

                    <td style={tdStyle}>
                      <input
                        type="date"
                        value={emp.first_hire_date || ""}
                        onChange={(e) => {
                          const value = e.target.value;
                          setEmployees((prev) =>
                            prev.map((p) =>
                              p.id === emp.id
                                ? { ...p, first_hire_date: value }
                                : p
                            )
                          );
                        }}
                        title="처음 입사한 날. 11개월 갱신할 때 비어 있으면 직전 계약 시작일로 자동으로 채워집니다."
                        disabled={isInactive}
                        style={isInactive ? { ...smallInputStyle, backgroundColor: "#f3f4f6", color: "#9ca3af", cursor: "not-allowed" } : smallInputStyle}
                      />
                    </td>

                    <td style={tdStyle}>
                      <input
                        type="date"
                        value={emp.contract_start_date || ""}
                        onChange={(e) => {
                          const value = e.target.value;
                          setEmployees((prev) =>
                            prev.map((p) =>
                              p.id === emp.id
                                ? { ...p, contract_start_date: value }
                                : p
                            )
                          );
                        }}
                        disabled={isInactive}
                        style={isInactive ? { ...smallInputStyle, backgroundColor: "#f3f4f6", color: "#9ca3af", cursor: "not-allowed" } : smallInputStyle}
                      />
                    </td>

                    <td style={tdStyle}>
                      <input
                        type="date"
                        value={emp.contract_end_date || ""}
                        onChange={(e) => {
                          const value = e.target.value;
                          setEmployees((prev) =>
                            prev.map((p) =>
                              p.id === emp.id
                                ? { ...p, contract_end_date: value }
                                : p
                            )
                          );
                        }}
                        disabled={isInactive}
                        style={isInactive ? { ...smallInputStyle, backgroundColor: "#f3f4f6", color: "#9ca3af", cursor: "not-allowed" } : smallInputStyle}
                      />
                    </td>

                    <td style={tdStyle}>
                      <div style={actionWrapStyle}>
                        <button
                          onClick={async () => {
                            try {
                              const response = await fetch(
                                `/api/admin/employees/${emp.id}`,
                                {
                                  method: "PATCH",
                                  headers: {
                                    "Content-Type": "application/json",
                                  },
                                  body: JSON.stringify({
                                    contract_start_date: emp.contract_start_date,
                                    contract_end_date: emp.contract_end_date,
                                    first_hire_date: emp.first_hire_date,
                                  }),
                                }
                              );

                              const data = await response.json();

                              // 예전에는 응답을 보지 않고 무조건 "저장 완료"를 띄웠습니다.
                              // 실패했는데 저장된 줄 알고 넘어가면 날짜가 조용히 틀어집니다.
                              if (!data.success) {
                                alert(data.message || "저장 실패");
                                return;
                              }

                              alert("저장 완료");
                            } catch (error) {
                              console.error(error);
                              alert("저장 중 오류 발생");
                            }
                          }}
                          disabled={isInactive}
                          style={isInactive ? { ...primarySmallButtonStyle, opacity: 0.35, cursor: "not-allowed" } : primarySmallButtonStyle}
                        >
                          저장
                        </button>

                        <button
                          onClick={() => renewContract(emp)}
                          disabled={
                            isInactive ||
                            !emp.contract_end_date ||
                            renewingContractId === emp.id
                          }
                          title={
                            emp.contract_end_date
                              ? "기존 만료일 다음 날부터 11개월 새 계약"
                              : "만료일이 없어 갱신할 수 없습니다(무기계약 또는 미입력)"
                          }
                          style={{
                            ...secondarySmallButtonStyle,
                            whiteSpace: "nowrap",
                            opacity:
                              isInactive ||
                              !emp.contract_end_date ||
                              renewingContractId === emp.id
                                ? 0.4
                                : 1,
                            cursor:
                              isInactive ||
                              !emp.contract_end_date ||
                              renewingContractId === emp.id
                                ? "default"
                                : "pointer",
                          }}
                        >
                          {renewingContractId === emp.id
                            ? "갱신 중..."
                            : "11개월 갱신"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  </>
)}
        {tab === "schedule" && (
          <section style={cardStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>스케줄 조회</h2>
                <p style={sectionDescriptionStyle}>
                  이번 주 요일별 출근 가능 / 출근 안함 / 미제출 인원을 확인할 수 있습니다.
                </p>
              </div>
            </div>

            <ScheduleTab />
          </section>
        )}

        {tab === "dbSize" && (
          <section style={cardStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>DB 용량 모니터링</h2>
                <p style={sectionDescriptionStyle}>
                  Supabase 데이터베이스 사용량과 일별 증가 추세, 한도 도달 예상
                  시점을 확인할 수 있습니다.
                </p>
              </div>
            </div>

            <DbSizeTab />
          </section>
        )}

        {tab === "econtracts" && (
          <section style={cardStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>전자 근로계약서</h2>
                <p style={sectionDescriptionStyle}>
                  앱에서 작성·서명한 근로계약서를 확인하고, 서명 대기·무효 처리·연도별 최저시급을 관리합니다.
                </p>
              </div>
            </div>

            <EContractTab />
          </section>
        )}

        {tab === "inquiries" && (
          <section style={cardStyle}>
            <div style={sectionHeaderStyle}>
              <div>
                <h2 style={sectionTitleStyle}>문의사항</h2>
                <p style={sectionDescriptionStyle}>
                  근로자가 출퇴근 화면에서 남긴 문의에 답변합니다. 저장한 답변은 근로자 문의사항 화면에 바로 보입니다.
                </p>
              </div>
            </div>

            <InquiryTab onPendingCount={setInquiryPending} />
          </section>
        )}


      </div>
    </main>
  );
}

function SummaryCard({
  label,
  value,
  helper,
}: {
  label: string;
  value: string;
  helper: string;
}) {
  return (
    <div style={summaryCardStyle}>
      <p style={summaryLabelStyle}>{label}</p>
      <p style={summaryValueStyle}>{value}</p>
      <p style={summaryHelperStyle}>{helper}</p>
    </div>
  );
}

// 동명이인 구분용. 직원 목록 API 가 이미 내려주는
// resident_number_masked("710906-2******") 에서 앞 6자리만 사용합니다.
const contractToggleRowStyle: CSSProperties = {
  display: "flex",
  gap: "8px",
  marginBottom: "12px",
};

const contractToggleButtonStyle: CSSProperties = {
  flex: 1,
  padding: "11px 12px",
  borderRadius: "12px",
  border: "1px solid #d1d5db",
  backgroundColor: "#ffffff",
  color: "#374151",
  fontSize: "14px",
  fontWeight: 700,
  cursor: "pointer",
};

const contractToggleActiveStyle: CSSProperties = {
  border: "2px solid #111827",
  backgroundColor: "#111827",
  color: "#ffffff",
};

const contractToggleActiveHybridStyle: CSSProperties = {
  border: "2px solid #7c3aed",
  backgroundColor: "#7c3aed",
  color: "#ffffff",
};

const contractFieldsRowStyle: CSSProperties = {
  display: "flex",
  gap: "12px",
};

// ─────────────────────────────────────────────────────────────
// 직원 목록 화면 (2026-10-02 UI 정리) — 칸 8개 표 + ⋯ 메뉴
// ─────────────────────────────────────────────────────────────

const employeeHeaderStyle: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: "12px",
  marginBottom: "14px",
};

const employeeCountStyle: CSSProperties = {
  fontSize: "13px",
  fontWeight: 700,
  color: "#6b7280",
};

const employeeFilterRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  flexWrap: "wrap",
  marginBottom: "8px",
};

const employeeSearchInputStyle: CSSProperties = {
  flex: "1 1 280px",
  minWidth: "220px",
  padding: "11px 14px",
  borderRadius: "12px",
  border: "1px solid #d1d5db",
  fontSize: "14px",
  outline: "none",
  backgroundColor: "#ffffff",
  color: "#1f2328",
};

const employeeStatusSelectStyle: CSSProperties = {
  padding: "11px 12px",
  borderRadius: "12px",
  border: "1px solid #d1d5db",
  fontSize: "13px",
  fontWeight: 600,
  backgroundColor: "#ffffff",
  color: "#374151",
};

const employeeRefreshButtonStyle: CSSProperties = {
  padding: "11px 14px",
  borderRadius: "12px",
  border: "1px solid #d1d5db",
  backgroundColor: "#ffffff",
  color: "#374151",
  fontSize: "13px",
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const employeeHintStyle: CSSProperties = {
  fontSize: "12px",
  color: "#9ca3af",
  marginBottom: "12px",
};

const employeeListTableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "separate",
  borderSpacing: 0,
  minWidth: "980px",
};

const empThStyle: CSSProperties = {
  textAlign: "left",
  padding: "10px 12px",
  fontSize: "12px",
  fontWeight: 800,
  color: "#475569",
  backgroundColor: "#f8fafc",
  borderBottom: "1px solid #e5e7eb",
  whiteSpace: "nowrap",
};

const empTdStyle: CSSProperties = {
  padding: "12px 12px",
  fontSize: "13px",
  verticalAlign: "middle",
  backgroundColor: "#ffffff",
  borderBottom: "1px solid #f1f5f9",
  lineHeight: 1.4,
  height: "60px",
};

const empSubTextStyle: CSSProperties = {
  marginTop: "2px",
  fontSize: "11px",
  color: "#6b7280",
  fontWeight: 500,
};

// 가로 스크롤이 생겨도 이름(왼쪽)과 관리(오른쪽) 칸은 고정
const empStickyLeftStyle: CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 1,
  backgroundColor: "#ffffff",
};

const empStickyRightStyle: CSSProperties = {
  position: "sticky",
  right: 0,
  zIndex: 1,
  backgroundColor: "#ffffff",
  boxShadow: "-6px 0 8px -6px rgba(15, 23, 42, 0.12)",
};

/** 급여 엑셀 파일 이름의 출력날짜 — 다운로드한 날(한국 시간) 'YYYY-MM-DD' */
function formatPrintedDateKst(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

const empBadgeStyle: CSSProperties = {
  display: "inline-block",
  padding: "3px 9px",
  borderRadius: "999px",
  fontSize: "11px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const carrotBadgeStyle: CSSProperties = {
  ...empBadgeStyle,
  marginLeft: "6px",
  backgroundColor: "#ffedd5",
  color: "#c2410c",
};

const empReconnectNoteStyle: CSSProperties = {
  marginTop: "3px",
  fontSize: "11px",
  fontWeight: 600,
  color: "#2563eb",
  whiteSpace: "nowrap",
};

const empActionWrapStyle: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  alignItems: "center",
  gap: "6px",
};

const empMenuButtonStyle: CSSProperties = {
  width: "30px",
  height: "30px",
  borderRadius: "8px",
  border: "1px solid #d1d5db",
  backgroundColor: "#ffffff",
  color: "#374151",
  fontSize: "16px",
  fontWeight: 900,
  lineHeight: 1,
  cursor: "pointer",
};

const EMPLOYEE_MENU_WIDTH = 190;

const empMenuPanelStyle: CSSProperties = {
  position: "fixed",
  zIndex: 200,
  width: EMPLOYEE_MENU_WIDTH,
  padding: "6px",
  borderRadius: "12px",
  border: "1px solid #e5e7eb",
  backgroundColor: "#ffffff",
  boxShadow: "0 12px 32px rgba(15, 23, 42, 0.18)",
};

const empMenuItemStyle: CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: "9px 12px",
  borderRadius: "8px",
  border: "none",
  backgroundColor: "transparent",
  color: "#111827",
  fontSize: "13px",
  fontWeight: 600,
  cursor: "pointer",
};

// 행 오른쪽 끝 [⋯] 버튼과 작은 메뉴.
//   - 메뉴 바깥을 누르거나 Esc 를 누르면 닫힙니다(스크롤·창 크기 변경에도 닫음).
//   - 가로 스크롤 영역(overflow)에 잘리지 않도록 position: fixed 로 띄웁니다.
//   - 삭제는 부모의 deleteEmployee 가 기존처럼 확인창을 거칩니다.
function EmployeeActionMenu({
  isActive,
  reconnectLoading,
  deleting,
  canCopyCode,
  onIssueReconnect,
  onResetDevices,
  onCopyCode,
  onToggleActive,
  onDelete,
}: {
  isActive: boolean;
  reconnectLoading: boolean;
  deleting: boolean;
  canCopyCode: boolean;
  onIssueReconnect: () => void;
  onResetDevices: () => void;
  onCopyCode: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!position) return;

    const close = () => setPosition(null);

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;

      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) {
        return;
      }

      close();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);

    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [position]);

  const toggle = () => {
    if (position) {
      setPosition(null);
      return;
    }

    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;

    // 메뉴 오른쪽 끝을 [⋯] 버튼 오른쪽 끝에 맞춥니다.
    setPosition({
      top: rect.bottom + 6,
      left: Math.max(8, rect.right - EMPLOYEE_MENU_WIDTH),
    });
  };

  const pick = (action: () => void) => {
    setPosition(null);
    action();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        style={empMenuButtonStyle}
        aria-haspopup="menu"
        aria-expanded={!!position}
        aria-label="더보기 메뉴"
      >
        ⋯
      </button>

      {position &&
        createPortal(
        // 표 칸(sticky) 안에 그리면 아래 줄의 sticky 칸에 가려지므로 body 로 꺼내서 띄웁니다.
        <div
          ref={panelRef}
          role="menu"
          style={{ ...empMenuPanelStyle, top: position.top, left: position.left }}
        >
          <button
            type="button"
            role="menuitem"
            style={empMenuItemStyle}
            disabled={reconnectLoading}
            onClick={() => pick(onIssueReconnect)}
          >
            {reconnectLoading ? "발급중..." : "기기 재연결 코드 발급"}
          </button>

          <button
            type="button"
            role="menuitem"
            style={empMenuItemStyle}
            onClick={() => pick(onResetDevices)}
          >
            기기 연결 초기화
          </button>

          {canCopyCode && (
            <button
              type="button"
              role="menuitem"
              style={empMenuItemStyle}
              onClick={() => pick(onCopyCode)}
            >
              재연결 코드 복사
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            style={empMenuItemStyle}
            onClick={() => pick(onToggleActive)}
          >
            {isActive ? "비활성화" : "활성화"}
          </button>

          <div style={{ height: "1px", margin: "4px 6px", backgroundColor: "#e5e7eb" }} />

          <button
            type="button"
            role="menuitem"
            style={{ ...empMenuItemStyle, color: "#dc2626", fontWeight: 700 }}
            disabled={deleting}
            onClick={() => pick(onDelete)}
          >
            {deleting ? "삭제중..." : "직원 삭제"}
          </button>
        </div>,
        document.body
      )}
    </>
  );
}

/** 이 시간(분)보다 짧은 도급 구간은 눈에 띄게 표시합니다. */
const SHORT_PIECE_MINUTES = 30;

const pieceEditLabelStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "2px",
  fontSize: "10px",
  fontWeight: 800,
  color: "#92400e",
};

function formatKstClock(value: string | null) {
  if (!value) return "-";

  return new Date(value).toLocaleTimeString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const notApplicableStyle: CSSProperties = {
  color: "#9ca3af",
  fontSize: "12px",
  whiteSpace: "nowrap",
};

// 출퇴근 기록 표의 "도급 구간" 칸.
// 시각(보정 없이 찍힌 그대로) / 실제 근무시간 / 일급 / 짧은 구간·누락 표시.
function PieceSegmentCell({ row }: { row: GroupedAttendanceRow }) {
  if (!row.pieceCheckIn && !row.pieceCheckOut) {
    return <span style={{ color: "#9ca3af" }}>-</span>;
  }

  const minutes = row.pieceElapsedMinutes;
  const isShort = minutes !== null && minutes < SHORT_PIECE_MINUTES;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
      <span style={{ fontWeight: 700, color: "#78350f", whiteSpace: "nowrap" }}>
        {formatKstClock(row.pieceCheckIn)} ~{" "}
        {row.pieceMissingCheckOut ? (
          <span style={{ color: "#dc2626" }}>퇴근 누락</span>
        ) : row.pieceCheckOut ? (
          formatKstClock(row.pieceCheckOut)
        ) : (
          "근무 중"
        )}
      </span>

      {minutes !== null && (
        <span
          style={{
            alignSelf: "flex-start",
            padding: "1px 6px",
            borderRadius: "999px",
            fontSize: "11px",
            fontWeight: 800,
            backgroundColor: isShort ? "#fde68a" : "#f3f4f6",
            color: isShort ? "#92400e" : "#374151",
          }}
          title={
            isShort
              ? `도급 구간이 ${SHORT_PIECE_MINUTES}분보다 짧습니다. 일급은 전액 지급됩니다.`
              : "도급 구간 실제 근무시간"
          }
        >
          {isShort ? "⚠ " : ""}
          실제 {formatWorkMinutes(minutes)}
        </span>
      )}

      <span style={{ fontSize: "12px", color: "#374151" }}>
        {row.pieceMissingCheckOut ? (
          <span style={{ color: "#dc2626", fontWeight: 700 }}>일급 미지급</span>
        ) : row.piecePay > 0 ? (
          <>
            일급 {row.piecePay.toLocaleString("ko-KR")}원
            {row.pieceUsedFallbackWage && (
              <span title="기록에 일급 스냅샷이 없어 현재 일급으로 계산했습니다">
                {" "}
                *
              </span>
            )}
          </>
        ) : (
          "-"
        )}
      </span>
    </div>
  );
}

function getResidentPrefix(residentNumberMasked?: string | null) {
  const digits = String(residentNumberMasked || "").replace(/[^0-9]/g, "");

  return digits.length >= 6 ? digits.slice(0, 6) : "";
}

function toSeoulDateKey(value: string) {
  const date = new Date(value);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  return formatter.format(date);
}

function formatTime(value: string | null) {
  if (!value) return "-";

  return new Date(value).toLocaleTimeString("ko-KR", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCheckInTime(value: string | null) {
  if (!value) return "-";
  return formatTime(value);
}

function formatCheckOutTime(value: string | null) {
  if (!value) return "-";
  // 야간 근무의 다음날 새벽 퇴근은 "다음날"을 붙여 보여줍니다.
  const nextDay =
    attendanceWorkDateKey({ record_type: "check_out", checked_at: value }) !==
    toSeoulDateKey(value);
  return nextDay ? `다음날 ${formatTime(value)}` : formatTime(value);
}

function formatDate(value: string) {
  const [year, month, day] = value.split("-");
  return `${year}.${month}.${day}`;
}

function formatWorkMinutes(minutes: number | null) {
  if (minutes === null || minutes < 0) return "-";

  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  if (hours === 0) return `${mins}분`;
  if (mins === 0) return `${hours}시간`;

  return `${hours}시간 ${mins}분`;
}

function formatHoursToText(hours: number | null | undefined) {
  if (hours === null || hours === undefined || Number.isNaN(hours) || hours < 0) {
    return "-";
  }

  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;

  if (h === 0) return `${m}분`;
  if (m === 0) return `${h}시간`;

  return `${h}시간 ${m}분`;
}

function formatCurrency(value: number) {
  return `${value.toLocaleString("ko-KR")}원`;
}

function toDateTimeLocalValue(value: string | null) {
  if (!value) return "";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  const seoulDate = new Date(date.getTime() + 9 * 60 * 60 * 1000);

  const year = seoulDate.getUTCFullYear();
  const month = String(seoulDate.getUTCMonth() + 1).padStart(2, "0");
  const day = String(seoulDate.getUTCDate()).padStart(2, "0");
  const hour = String(seoulDate.getUTCHours()).padStart(2, "0");
  const minute = String(seoulDate.getUTCMinutes()).padStart(2, "0");

  return `${year}-${month}-${day}T${hour}:${minute}`;
}

// 수정 모드는 그 줄의 날짜 칸에 이미 날짜가 있으므로 시각(HH:MM, 한국 시간)만 입력합니다.
function toKstTimeValue(value: string | null) {
  const full = toDateTimeLocalValue(value);

  return full ? full.slice(11, 16) : "";
}

// 줄의 날짜(YYYY-MM-DD)와 시각(HH:MM)을 합쳐 API 가 받는 "YYYY-MM-DDTHH:MM" 로 만듭니다.
function combineDateTime(date: string, time: string) {
  return time ? `${date}T${time}` : "";
}

/** 'HH:MM' 이 새벽 06:00 전인지 — 야간 근무의 다음날 새벽 퇴근 */
function isOvernightCheckOutTime(time: string) {
  return Number(time.slice(0, 2)) < OVERNIGHT_CHECKOUT_CUTOFF_HOUR;
}

/** 퇴근 시각. 새벽 06:00 전이면 근무일 다음날로 붙입니다(야간 근무). */
function combineCheckOutDateTime(date: string, time: string) {
  if (!time) return "";
  return isOvernightCheckOutTime(time)
    ? `${addDaysToDateKey(date, 1)}T${time}`
    : `${date}T${time}`;
}

function getMaskedResidentNumber(
  employee?: Pick<Employee, "resident_number" | "resident_number_masked"> | null
) {
  if (!employee) return "-";

  if (employee.resident_number_masked) {
    return employee.resident_number_masked;
  }

  const digits = String(employee.resident_number || "").replace(/[^0-9]/g, "");
  if (digits.length !== 13) return "-";

  return `${digits.slice(0, 6)}-${digits.slice(6, 7)}******`;
}

function formatPhone(phone?: string | null) {
  const digits = String(phone || "").replace(/[^0-9]/g, "");

  if (digits.length === 11) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  }

  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }

  return phone || "-";
}

const pageStyle: CSSProperties = {
  minHeight: "100vh",
  backgroundColor: "#f8fafc",
  padding: "24px",
  fontFamily: "sans-serif",
};

const containerStyle: CSSProperties = {
  maxWidth: "1400px",
  margin: "0 auto",
};

const headerStyle: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: "16px",
  flexWrap: "wrap",
  marginBottom: "24px",
};

const eyebrowStyle: CSSProperties = {
  margin: 0,
  fontSize: "12px",
  fontWeight: 700,
  color: "#64748b",
  letterSpacing: "0.08em",
  textTransform: "uppercase",
};

const titleStyle: CSSProperties = {
  margin: "8px 0 8px",
  fontSize: "32px",
  fontWeight: 800,
  color: "#0f172a",
};

const descriptionStyle: CSSProperties = {
  margin: 0,
  fontSize: "15px",
  color: "#475569",
};

const headerButtonWrapStyle: CSSProperties = {
  display: "flex",
  gap: "10px",
  flexWrap: "wrap",
};

const summaryGridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: "14px",
  marginBottom: "24px",
};

const summaryCardStyle: CSSProperties = {
  backgroundColor: "#ffffff",
  border: "1px solid #e5e7eb",
  borderRadius: "18px",
  padding: "18px",
  boxShadow: "0 8px 24px rgba(15, 23, 42, 0.05)",
};

const summaryLabelStyle: CSSProperties = {
  margin: 0,
  fontSize: "13px",
  color: "#64748b",
  fontWeight: 600,
};

const summaryValueStyle: CSSProperties = {
  margin: "10px 0 6px",
  fontSize: "28px",
  fontWeight: 800,
  color: "#0f172a",
};

const summaryHelperStyle: CSSProperties = {
  margin: 0,
  fontSize: "13px",
  color: "#94a3b8",
};

const warningBoxStyle: CSSProperties = {
  marginBottom: "20px",
  padding: "14px 16px",
  borderRadius: "14px",
  backgroundColor: "#fff7ed",
  color: "#9a3412",
  border: "1px solid #fed7aa",
};


const tabWrapStyle: CSSProperties = {
  display: "flex",
  gap: "10px",
  marginBottom: "20px",
  flexWrap: "wrap",
};

const tabButtonStyle: CSSProperties = {
  padding: "12px 18px",
  border: "none",
  borderRadius: "12px",
  cursor: "pointer",
  fontWeight: 700,
  fontSize: "14px",
};

const cardStyle: CSSProperties = {
  backgroundColor: "#ffffff",
  border: "1px solid #e5e7eb",
  borderRadius: "20px",
  padding: "22px",
  boxShadow: "0 8px 24px rgba(15, 23, 42, 0.05)",
};

const sectionHeaderStyle: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: "12px",
  marginBottom: "18px",
  flexWrap: "wrap",
};

const sectionHeaderButtonWrapStyle: CSSProperties = {
  display: "flex",
  gap: "8px",
  flexWrap: "wrap",
};

const sectionTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: "22px",
  fontWeight: 800,
  color: "#111827",
};

const sectionDescriptionStyle: CSSProperties = {
  margin: "6px 0 0",
  fontSize: "14px",
  color: "#6b7280",
};

const bankTransferBoxStyle: CSSProperties = {
  marginTop: "20px",
  padding: "20px",
  borderRadius: "18px",
  border: "1px solid #bfdbfe",
  background: "linear-gradient(to bottom right, #eff6ff, #ffffff)",
};

const bankTransferHeaderStyle: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: "16px",
  flexWrap: "wrap",
};

const bankTransferTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: "18px",
  fontWeight: 900,
  color: "#1d4ed8",
};

const bankTransferDescStyle: CSSProperties = {
  margin: "6px 0 0 0",
  fontSize: "13px",
  color: "#64748b",
  lineHeight: 1.5,
};

const bankTransferStatWrapStyle: CSSProperties = {
  display: "flex",
  gap: "10px",
  flexWrap: "wrap",
  marginTop: "16px",
};

const bankTransferStatStyle: CSSProperties = {
  padding: "8px 14px",
  borderRadius: "999px",
  background: "#ffffff",
  border: "1px solid #dbeafe",
  color: "#1e3a8a",
  fontSize: "13px",
  fontWeight: 700,
};

const bankTransferWarnStyle: CSSProperties = {
  marginTop: "14px",
  padding: "14px 16px",
  borderRadius: "14px",
  border: "1px solid #fecaca",
  background: "#fef2f2",
  color: "#b91c1c",
  fontSize: "13px",
  lineHeight: 1.6,
};

const bankTransferWarnListStyle: CSSProperties = {
  margin: "8px 0 0 0",
  paddingLeft: "18px",
  fontWeight: 700,
};

const bankTransferWarnHelpStyle: CSSProperties = {
  marginTop: "8px",
  color: "#7f1d1d",
  fontWeight: 600,
};

const bankTransferHintStyle: CSSProperties = {
  marginTop: "12px",
  fontSize: "12px",
  color: "#64748b",
  fontWeight: 600,
  lineHeight: 1.5,
};

const paySummaryWrapStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
  gap: "12px",
  marginBottom: "18px",
};

const paySummaryCardStyle: CSSProperties = {
  backgroundColor: "#f8fafc",
  border: "1px solid #e5e7eb",
  borderRadius: "16px",
  padding: "16px",
};

const paySummaryLabelStyle: CSSProperties = {
  fontSize: "13px",
  color: "#64748b",
  fontWeight: 700,
  marginBottom: "8px",
};

const paySummaryValueStyle: CSSProperties = {
  fontSize: "24px",
  fontWeight: 800,
  color: "#0f172a",
};

const filterRowStyle: CSSProperties = {
  display: "flex",
  gap: "12px",
  alignItems: "flex-end",
  flexWrap: "wrap",
  marginBottom: "18px",
};

const fieldGroupStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  minWidth: "220px",
  flex: "1 1 220px",
};

// 날짜 칸은 내용 폭이 고정이라 넓힐 필요가 없습니다.
const dateFieldGroupStyle: CSSProperties = {
  ...fieldGroupStyle,
  minWidth: "160px",
  flex: "0 0 160px",
};

// 근무지 칩 5개가 한 줄에 들어가도록 내용 폭만큼 차지합니다.
const workplaceFieldGroupStyle: CSSProperties = {
  ...fieldGroupStyle,
  minWidth: 0,
  flex: "0 0 auto",
};

const fieldButtonGroupStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-end",
};

const labelStyle: CSSProperties = {
  fontSize: "13px",
  fontWeight: 700,
  color: "#374151",
  marginBottom: "8px",
  display: "block",
};

const inputStyle: CSSProperties = {
  padding: "12px 14px",
  borderRadius: "12px",
  border: "1px solid #d1d5db",
  outline: "none",
  fontSize: "14px",
  backgroundColor: "#ffffff",
  color: "#111827",
};

const smallInputStyle: CSSProperties = {
  padding: "6px 8px",
  width: "100%",
  minWidth: "90px",
  borderRadius: "10px",
  border: "1px solid #d1d5db",
  outline: "none",
  fontSize: "14px",
  backgroundColor: "#ffffff",
  color: "#111827",
};

// 수정 모드의 시각 입력칸(날짜 없이 시:분만). 줄이 길어지지 않게 좁게.
const timeInputStyle: CSSProperties = {
  padding: "7px 6px",
  width: "112px",
  minWidth: "112px",
  borderRadius: "10px",
  border: "1px solid #d1d5db",
  outline: "none",
  fontSize: "13px",
  backgroundColor: "#ffffff",
  color: "#111827",
};

// 출퇴근 기록 표 — 수정 모드에서도 가로 스크롤 없이 한 줄이 보이도록 최소 폭을 낮춘 표 스타일
const attendanceTableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "separate",
  borderSpacing: 0,
  minWidth: "1080px",
  // 칸이 좁아져도 이름·금액이 세로로 쪼개져 보이지 않게
  whiteSpace: "nowrap",
};

const dateTimeInputStyle: CSSProperties = {
  padding: "8px 10px",
  width: "100%",
  minWidth: "180px",
  borderRadius: "10px",
  border: "1px solid #d1d5db",
  outline: "none",
  fontSize: "14px",
  backgroundColor: "#ffffff",
  color: "#111827",
};



const primaryButtonStyle: CSSProperties = {
  padding: "12px 16px",
  border: "none",
  borderRadius: "12px",
  cursor: "pointer",
  backgroundColor: "#111827",
  color: "#ffffff",
  fontWeight: 700,
  fontSize: "14px",
};

const secondaryTopButtonStyle: CSSProperties = {
  padding: "10px 14px",
  border: "1px solid #d1d5db",
  borderRadius: "12px",
  cursor: "pointer",
  backgroundColor: "#ffffff",
  color: "#111827",
  fontWeight: 700,
};

const logoutButtonStyle: CSSProperties = {
  padding: "10px 14px",
  border: "none",
  borderRadius: "12px",
  cursor: "pointer",
  backgroundColor: "#111827",
  color: "#ffffff",
  fontWeight: 700,
};

const tableScrollStyle: CSSProperties = {
  width: "100%",
  overflowX: "auto",
};

const tableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "separate",
  borderSpacing: 0,
  minWidth: "1300px",
};

const employeeTableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "separate",
  borderSpacing: 0,
  minWidth: "1180px",
};

const thStyle: CSSProperties = {
  textAlign: "left",
  padding: "8px 10px",
  fontSize: "12px",
  fontWeight: 800,
  color: "#475569",
  backgroundColor: "#f8fafc",
  borderBottom: "1px solid #e5e7eb",
  whiteSpace: "nowrap",
};

const tdStyle: CSSProperties = {
  padding: "7px 10px",
  fontSize: "12px",
  color: "#111827",
  borderBottom: "1px solid #e5e7eb",
  verticalAlign: "middle",
  backgroundColor: "#ffffff",
  lineHeight: 1.35,
};

const nameTextStyle: CSSProperties = {
  fontWeight: 700,
  color: "#111827",
};

type EmployeeOption = {
  id: number;
  name: string;
  workplace: string;
  label: string;
};

// 직원이 100명 가까이 되어 목록을 훑는 것보다 이름을 치는 쪽이 빠릅니다.
// 기본 select 는 한글 검색이 안 돼서 입력칸 + 목록으로 직접 만들었습니다.
function EmployeePicker({
  options,
  value,
  onChange,
}: {
  options: EmployeeOption[];
  value: string;
  onChange: (employeeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [rect, setRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // ↓↓Enter 를 빠르게 누르면 세 이벤트가 한 번에 처리돼서
  // Enter 가 아직 반영 안 된 옛 highlight 를 읽습니다. ref 로 같이 들고 갑니다.
  const highlightRef = useRef(0);

  const applyHighlight = (next: number) => {
    highlightRef.current = next;
    setHighlight(next);
  };

  const selected =
    options.find((option) => String(option.id) === value) ?? null;

  // 이름·주민번호 앞자리·근무지 중 아무거나로 찾을 수 있게 합니다.
  // 공백은 무시해서 "이 은혜" 로 쳐도 걸리게 합니다.
  const filtered = useMemo(() => {
    const keyword = query.replace(/\s+/g, "").toLowerCase();

    if (!keyword) return options;

    return options.filter((option) =>
      option.label.replace(/\s+/g, "").toLowerCase().includes(keyword)
    );
  }, [options, query]);

  const place = () => {
    const box = boxRef.current;

    if (!box) return;

    const bounds = box.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const width = Math.max(bounds.width, 220);

    const spaceBelow = window.innerHeight - bounds.bottom - gap - margin;
    const spaceAbove = bounds.top - gap - margin;

    // 화면 아래쪽 행에서는 목록이 화면 밖으로 밀려 안 보입니다.
    // 아래가 좁으면 위로 펼칩니다.
    const openUp = spaceBelow < 160 && spaceAbove > spaceBelow;
    const height = Math.min(240, Math.max(120, openUp ? spaceAbove : spaceBelow));

    setRect({
      top: openUp ? Math.max(margin, bounds.top - gap - height) : bounds.bottom + gap,
      left: Math.min(
        Math.max(margin, bounds.left),
        Math.max(margin, window.innerWidth - width - margin)
      ),
      width,
      height,
    });
  };

  const openList = () => {
    place();
    setQuery("");
    applyHighlight(0);
    setOpen(true);
  };

  const closeList = () => {
    setOpen(false);
    setQuery("");
  };

  const pick = (option: EmployeeOption) => {
    onChange(String(option.id));
    closeList();
  };

  // 목록은 화면 기준(fixed)으로 띄웁니다.
  // 표가 가로 스크롤되는 상자 안에 있어서 그 안에 그리면 잘립니다.
  useEffect(() => {
    if (!open) return;

    const handleScroll = (event: Event) => {
      // 목록 자체를 스크롤하는 중이면 위치를 다시 잡을 필요가 없습니다.
      if (listRef.current?.contains(event.target as Node)) return;

      place();
    };

    const handleDown = (event: MouseEvent) => {
      const target = event.target as Node;

      if (boxRef.current?.contains(target)) return;
      if (listRef.current?.contains(target)) return;

      closeList();
    };

    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", handleDown);

    return () => {
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", handleDown);
    };
  }, [open]);

  // 키보드로 내려갈 때 가려진 항목이 보이도록 따라 내립니다.
  useEffect(() => {
    if (!open) return;

    const item = listRef.current?.children[highlight] as
      | HTMLElement
      | undefined;

    item?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();

      if (!open) {
        openList();
        return;
      }

      if (filtered.length === 0) return;

      const step = event.key === "ArrowDown" ? 1 : -1;

      applyHighlight(
        (highlightRef.current + step + filtered.length) % filtered.length
      );

      return;
    }

    if (event.key === "Enter" && open) {
      event.preventDefault();

      const option = filtered[highlightRef.current];

      if (option) pick(option);

      return;
    }

    if (event.key === "Escape" && open) {
      event.preventDefault();
      closeList();
    }
  };

  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <input
        type="text"
        data-role="employee-picker-input"
        value={open ? query : selected?.label ?? ""}
        autoComplete="off"
        placeholder="이름 검색"
        onFocus={openList}
        onClick={() => {
          if (!open) openList();
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          applyHighlight(0);

          // 닫힌 상태에서 바로 타이핑하는 경우.
          // openList() 를 쓰면 방금 친 글자가 지워집니다.
          if (!open) {
            place();
            setOpen(true);
          }
        }}
        onKeyDown={handleKeyDown}
        style={{
          ...manualFieldStyle,
          paddingRight: selected ? "30px" : "10px",
          color: selected || open ? "#111827" : "#9ca3af",
        }}
      />

      {selected && (
        <button
          type="button"
          // 입력칸 포커스를 뺏으면 목록이 닫히면서 버튼도 같이 사라집니다.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            closeList();
          }}
          title="선택 해제"
          style={{
            position: "absolute",
            top: "50%",
            right: "6px",
            transform: "translateY(-50%)",
            width: "20px",
            height: "20px",
            padding: 0,
            border: "none",
            borderRadius: "999px",
            background: "#f1f5f9",
            color: "#64748b",
            fontSize: "12px",
            fontWeight: 800,
            lineHeight: 1,
            cursor: "pointer",
          }}
        >
          ×
        </button>
      )}

      {open && rect && (
        <div
          ref={listRef}
          data-role="employee-picker-list"
          style={{
            position: "fixed",
            top: `${rect.top}px`,
            left: `${rect.left}px`,
            width: `${rect.width}px`,
            maxHeight: `${rect.height}px`,
            overflowY: "auto",
            zIndex: 60,
            borderRadius: "12px",
            border: "1px solid #d1d5db",
            background: "#ffffff",
            boxShadow: "0 12px 28px rgba(15,23,42,0.16)",
          }}
        >
          {filtered.length === 0 ? (
            <div
              style={{
                padding: "12px",
                fontSize: "13px",
                color: "#9ca3af",
                textAlign: "center",
              }}
            >
              일치하는 직원이 없습니다
            </div>
          ) : (
            filtered.map((option, index) => (
              <div
                key={option.id}
                // mousedown 을 막아야 input 의 blur 로 목록이 닫히지 않습니다.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => applyHighlight(index)}
                onClick={() => pick(option)}
                style={{
                  padding: "9px 12px",
                  fontSize: "13px",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  color: "#111827",
                  fontWeight: String(option.id) === value ? 800 : 600,
                  backgroundColor:
                    index === highlight ? "#ecfdf5" : "transparent",
                }}
              >
                {option.label}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

type ManualRow = {
  key: string;
  employeeId: string;
  date: string;
  checkInTime: string;
  checkOutTime: string;
  /** 시급 구간 / 도급 구간. 기본 시급. */
  segmentType: SegmentType;
};

// React key 용 일련번호.
// 배열 index 를 key 로 쓰면 중간 줄을 지울 때 입력값이 옆줄로 딸려갑니다.
let manualRowSeq = 0;

function createManualRow(base?: Partial<ManualRow>): ManualRow {
  manualRowSeq += 1;

  return {
    key: `manual-${manualRowSeq}`,
    employeeId: base?.employeeId ?? "",
    date: base?.date ?? "",
    checkInTime: base?.checkInTime ?? "",
    checkOutTime: base?.checkOutTime ?? "",
    segmentType: base?.segmentType ?? "hourly",
  };
}

const manualThStyle: CSSProperties = {
  padding: "8px 10px",
  textAlign: "left",
  fontSize: "12px",
  fontWeight: 800,
  color: "#6b7280",
  borderBottom: "1px solid #e5e7eb",
  whiteSpace: "nowrap",
};

const manualTdStyle: CSSProperties = {
  padding: "6px",
  borderBottom: "1px solid #f1f5f9",
  verticalAlign: "middle",
};

const manualFieldStyle: CSSProperties = {
  width: "100%",
  height: "38px",
  padding: "0 10px",
  borderRadius: "10px",
  border: "1px solid #d1d5db",
  backgroundColor: "#ffffff",
  fontSize: "13px",
  color: "#111827",
  boxSizing: "border-box",
};

/**
 * 근로계약 탭 "계약 종료일이 임박한 직원" 카드에 보여줄 기간(일).
 * 11개월 갱신을 미리 챙기려고 7일 → 30일로 늘렸습니다(2026-10-01).
 * BISEO 만료 알림(CONTRACT_ALERT_MAX_DAYS)도 같은 30일입니다.
 */
const CONTRACT_WARNING_DAYS = 30;

const manualSelectButtonStyle: CSSProperties = {
  height: "30px",
  padding: "0 12px",
  borderRadius: "999px",
  border: "1px solid #d1d5db",
  background: "#ffffff",
  color: "#374151",
  fontSize: "12px",
  fontWeight: 800,
  cursor: "pointer",
};

const badgeStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "4px 8px",
  borderRadius: "999px",
  fontSize: "11px",
  fontWeight: 700,
  whiteSpace: "nowrap",
};

const actionWrapStyle: CSSProperties = {
  display: "inline-flex",
  gap: "6px",
  alignItems: "center",
  flexWrap: "nowrap",
  whiteSpace: "nowrap",
};

const primarySmallButtonStyle: CSSProperties = {
  height: "32px",
  padding: "0 10px",
  border: "none",
  borderRadius: "8px",
  cursor: "pointer",
  backgroundColor: "#111827",
  color: "#ffffff",
  fontWeight: 700,
  fontSize: "12px",
  whiteSpace: "nowrap",
};

const secondarySmallButtonStyle: CSSProperties = {
  height: "32px",
  padding: "0 10px",
  border: "1px solid #d1d5db",
  borderRadius: "8px",
  cursor: "pointer",
  backgroundColor: "#ffffff",
  color: "#111827",
  fontWeight: 700,
  fontSize: "12px",
  whiteSpace: "nowrap",
};








const emptyBoxStyle: CSSProperties = {
  padding: "28px 20px",
  textAlign: "center",
  color: "#6b7280",
  backgroundColor: "#f8fafc",
  border: "1px solid #e5e7eb",
  borderRadius: "16px",

  
};
