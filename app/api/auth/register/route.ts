import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPendingContract } from "@/app/lib/contracts/lifecycle";
import { serviceClient } from "@/app/lib/contracts/server";
import { addEmployeeDevice, createDeviceLinkToken } from "@/app/lib/deviceLink";

function maskResidentNumber(value: string) {
  const digits = value.replace(/[^0-9]/g, "");

  if (digits.length !== 13) {
    return value;
  }

  return `${digits.slice(0, 6)}-${digits.slice(6, 7)}******`;
}

function getBirthDateFromResidentNumber(residentNumber: string) {
  const digits = residentNumber.replace(/[^0-9]/g, "");

  if (digits.length !== 13) {
    return null;
  }

  const yy = digits.slice(0, 2);
  const mm = digits.slice(2, 4);
  const dd = digits.slice(4, 6);
  const genderCode = digits[6];

  let century = "";

  if (
    genderCode === "1" ||
    genderCode === "2" ||
    genderCode === "5" ||
    genderCode === "6"
  ) {
    century = "19";
  } else if (
    genderCode === "3" ||
    genderCode === "4" ||
    genderCode === "7" ||
    genderCode === "8"
  ) {
    century = "20";
  } else if (genderCode === "9" || genderCode === "0") {
    century = "18";
  } else {
    return null;
  }

  const birthDate = `${century}${yy}-${mm}-${dd}`;

  const date = new Date(birthDate);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return birthDate;
}

function getGenderFromResidentNumber(residentNumber: string) {
  const digits = residentNumber.replace(/[^0-9]/g, "");

  if (digits.length !== 13) {
    return null;
  }

  const genderCode = digits[6];

  if (
    genderCode === "1" ||
    genderCode === "3" ||
    genderCode === "5" ||
    genderCode === "7" ||
    genderCode === "9"
  ) {
    return "남성";
  }

  if (
    genderCode === "2" ||
    genderCode === "4" ||
    genderCode === "6" ||
    genderCode === "8" ||
    genderCode === "0"
  ) {
    return "여성";
  }

  return null;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const {
      name,
      phone,
      residentNumber,
      bankName,
      accountNumber,
      workplaceName,
      employmentType,
      reconnectCode,
      deviceId,
    } = body;

    const trimmedName = String(name || "").trim();
    const trimmedPhone = String(phone || "").trim();
    const trimmedResidentNumber = String(residentNumber || "").trim();
    const trimmedBankName = String(bankName || "").trim();
    const trimmedAccountNumber = String(accountNumber || "").trim();

    const trimmedWorkplaceName = String(
      workplaceName || "장사꾼"
    ).trim();

    const trimmedEmploymentType = String(
      employmentType || "fixed"
    ).trim();

    const trimmedReconnectCode = String(reconnectCode || "")
      .trim()
      .toUpperCase();

    const trimmedDeviceId = String(deviceId || "").trim();

    const phoneDigits = trimmedPhone.replace(/[^0-9]/g, "");
    const residentDigits = trimmedResidentNumber.replace(/[^0-9]/g, "");
    const accountDigits = trimmedAccountNumber.replace(/[^0-9]/g, "");
    const phoneLast4 = phoneDigits.slice(-4);

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || (!serviceRoleKey && !anonKey)) {
      return NextResponse.json(
        {
          success: false,
          message: "환경변수 없음",
        },
        { status: 500 }
      );
    }

    const supabase = createClient(
      supabaseUrl,
      serviceRoleKey || anonKey || ""
    );

    if (!trimmedDeviceId) {
      return NextResponse.json(
        {
          success: false,
          message: "기기 정보가 없습니다. 다시 시도해주세요.",
        },
        { status: 400 }
      );
    }

    // 재연결 코드 = 주민번호 뒷자리 7자리(사람마다 고정, 2026-12-15 사용자 요청).
    // 관리자 발급 코드(영문+숫자 6자리)와 겹치지 않습니다. 뒷자리만으로는 사람을 하나로 못 박을 수 있어 이름도 같이 확인합니다.
    // 기존 연결은 그대로 두고 이 브라우저를 추가합니다(최대 3개).
    if (/^[0-9]{7}$/.test(trimmedReconnectCode)) {
      if (!trimmedName) {
        return NextResponse.json(
          { success: false, message: "이름을 입력하고 재연결 코드 칸에 주민번호 뒷자리 7자리를 넣어주세요." },
          { status: 400 }
        );
      }

      const { data: matches, error: matchError } = await supabase
        .from("employees")
        .select("id, name, phone, phone_last4, resident_number, resident_number_masked, birth_date, gender, bank_name, account_number, workplace_name, employment_type, is_active")
        .eq("name", trimmedName)
        .like("resident_number", `%${trimmedReconnectCode}`);

      if (matchError) {
        return NextResponse.json(
          { success: false, message: "재연결 대상 확인 중 오류가 발생했습니다." },
          { status: 500 }
        );
      }

      const candidates = (matches ?? []).filter(
        (e) => String(e.resident_number || "").replace(/[^0-9]/g, "").slice(6) === trimmedReconnectCode
      );
      const active = candidates.filter((e) => e.is_active !== false);

      if (active.length === 0) {
        return NextResponse.json(
          {
            success: false,
            message: candidates.length > 0
              ? "비활성화된 직원은 재연결할 수 없습니다."
              : "이름과 주민번호 뒷자리가 맞는 직원을 찾을 수 없습니다. 다시 확인해주세요.",
          },
          { status: candidates.length > 0 ? 403 : 404 }
        );
      }

      if (active.length > 1) {
        return NextResponse.json(
          { success: false, message: "같은 정보의 직원이 여러 명입니다. 관리자에게 문의해주세요." },
          { status: 409 }
        );
      }

      const target = active[0];
      const linkError = await addEmployeeDevice(supabase, target.id, trimmedDeviceId);

      if (linkError) {
        return NextResponse.json(
          { success: false, message: "기기 연결 중 오류가 발생했습니다." },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        message: "기기 재연결이 완료되었습니다.",
        employee: {
          id: target.id,
          name: target.name,
          phone: target.phone,
          phoneLast4: target.phone_last4,
          residentNumberMasked: target.resident_number_masked || maskResidentNumber(target.resident_number || ""),
          birthDate: target.birth_date,
          gender: target.gender,
          bankName: target.bank_name,
          accountNumber: target.account_number,
          workplaceName: target.workplace_name,
          employmentType: target.employment_type,
        },
        reconnected: true,
        linkToken: createDeviceLinkToken(target.id, trimmedDeviceId),
      });
    }

    // 관리자가 발급한 재연결 코드(영문+숫자)는 예전처럼 코드만으로 재연결 처리
    if (trimmedReconnectCode) {
      const { data: reconnectEmployee, error: reconnectFindError } =
        await supabase
          .from("employees")
          .select(
            `
            id,
            name,
            phone,
            phone_last4,
            resident_number,
            resident_number_masked,
            birth_date,
            gender,
            bank_name,
            account_number,
            workplace_name,
            employment_type,
            reconnect_code,
            reconnect_code_fixed,
            reconnect_expires_at,
            is_active
            `
          )
          .eq("reconnect_code", trimmedReconnectCode)
          .maybeSingle();

      if (reconnectFindError) {
        return NextResponse.json(
          {
            success: false,
            message: "재연결 대상 확인 중 오류가 발생했습니다.",
            debug: {
              message: reconnectFindError.message,
              details: reconnectFindError.details,
              hint: reconnectFindError.hint,
              code: reconnectFindError.code,
            },
          },
          { status: 500 }
        );
      }

      if (!reconnectEmployee) {
        return NextResponse.json(
          {
            success: false,
            message:
              "재연결 대상 직원을 찾을 수 없습니다. 재연결 코드를 다시 확인해주세요.",
          },
          { status: 404 }
        );
      }

      if (reconnectEmployee.is_active === false) {
        return NextResponse.json(
          {
            success: false,
            message: "비활성화된 직원은 재연결할 수 없습니다.",
          },
          { status: 403 }
        );
      }

      const isFixedReconnectCode =
        reconnectEmployee.reconnect_code_fixed === true;

      if (!isFixedReconnectCode) {
        if (!reconnectEmployee.reconnect_expires_at) {
          return NextResponse.json(
            {
              success: false,
              message:
                "재연결 코드 만료시간이 없습니다. 관리자에게 다시 발급 요청해주세요.",
            },
            { status: 400 }
          );
        }

        const expiresAtTime = new Date(
          reconnectEmployee.reconnect_expires_at
        ).getTime();

        if (Number.isNaN(expiresAtTime) || expiresAtTime < Date.now()) {
          return NextResponse.json(
            {
              success: false,
              message:
                "재연결 코드가 만료되었습니다. 관리자에게 다시 요청해주세요.",
            },
            { status: 400 }
          );
        }
      }

      let updatedEmployee = reconnectEmployee;

      if (!isFixedReconnectCode) {
        const { data, error: updateReconnectError } = await supabase
          .from("employees")
          .update({
            reconnect_code: null,
            reconnect_expires_at: null,
          })
          .eq("id", reconnectEmployee.id)
          .select()
          .single();

        if (updateReconnectError) {
          return NextResponse.json(
            {
              success: false,
              message: "재연결 코드 초기화 중 오류가 발생했습니다.",
              debug: {
                message: updateReconnectError.message,
                details: updateReconnectError.details,
                hint: updateReconnectError.hint,
                code: updateReconnectError.code,
              },
            },
            { status: 500 }
          );
        }

        updatedEmployee = data;
      }

      const { error: deleteDeviceError } = await supabase
        .from("employee_devices")
        .delete()
        .eq("employee_id", reconnectEmployee.id);

      if (deleteDeviceError) {
        return NextResponse.json(
          {
            success: false,
            message: "기존 기기 정보 삭제 중 오류가 발생했습니다.",
            debug: {
              message: deleteDeviceError.message,
              details: deleteDeviceError.details,
              hint: deleteDeviceError.hint,
              code: deleteDeviceError.code,
            },
          },
          { status: 500 }
        );
      }

      const { error: insertDeviceError } = await supabase
        .from("employee_devices")
        .insert([
          {
            employee_id: reconnectEmployee.id,
            device_id: trimmedDeviceId,
          },
        ]);

      if (insertDeviceError) {
        return NextResponse.json(
          {
            success: false,
            message: "새 기기 정보 저장 중 오류가 발생했습니다.",
            debug: {
              message: insertDeviceError.message,
              details: insertDeviceError.details,
              hint: insertDeviceError.hint,
              code: insertDeviceError.code,
            },
          },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        message: "기기 재연결이 완료되었습니다.",
        employee: {
          id: updatedEmployee.id,
          name: updatedEmployee.name,
          phone: updatedEmployee.phone,
          phoneLast4: updatedEmployee.phone_last4,
          residentNumberMasked:
            updatedEmployee.resident_number_masked ||
            maskResidentNumber(updatedEmployee.resident_number || ""),
          birthDate: updatedEmployee.birth_date,
          gender: updatedEmployee.gender,
          bankName: updatedEmployee.bank_name,
          accountNumber: updatedEmployee.account_number,
          workplaceName: updatedEmployee.workplace_name,
          employmentType: updatedEmployee.employment_type,
        },
        reconnected: true,
        linkToken: createDeviceLinkToken(reconnectEmployee.id, trimmedDeviceId),
      });
    }

    // 은행·계좌는 신규 가입에서만 확인합니다(아래). 이미 가입한 당근 근무자 재연결은 이름·휴대폰·주민번호만 맞으면 됩니다.
    if (!trimmedName || !trimmedPhone || !trimmedResidentNumber) {
      return NextResponse.json(
        {
          success: false,
          message: "이름, 휴대폰번호, 주민번호를 모두 입력해주세요.",
        },
        { status: 400 }
      );
    }

    if (phoneDigits.length < 4) {
      return NextResponse.json(
        {
          success: false,
          message: "휴대폰번호는 최소 4자리 이상이어야 합니다.",
        },
        { status: 400 }
      );
    }

    if (residentDigits.length !== 13) {
      return NextResponse.json(
        {
          success: false,
          message: "주민번호는 숫자 기준 13자리여야 합니다.",
        },
        { status: 400 }
      );
    }

    const birthDate = getBirthDateFromResidentNumber(residentDigits);
    const gender = getGenderFromResidentNumber(residentDigits);

    if (!birthDate) {
      return NextResponse.json(
        {
          success: false,
          message: "주민번호에서 생년월일을 추출할 수 없습니다.",
        },
        { status: 400 }
      );
    }

    if (!gender) {
      return NextResponse.json(
        {
          success: false,
          message: "주민번호에서 성별을 추출할 수 없습니다.",
        },
        { status: 400 }
      );
    }

    const { data: existingEmployee, error: findError } = await supabase
      .from("employees")
      .select(
        `
        id,
        name,
        phone,
        resident_number,
        resident_number_masked,
        reconnect_code,
        reconnect_expires_at,
        is_active,
        phone_last4,
        birth_date,
        gender,
        bank_name,
        account_number,
        workplace_name,
        employment_type
        `
      )
      .eq("resident_number", residentDigits)
      .maybeSingle();

    if (findError) {
      return NextResponse.json(
        {
          success: false,
          message: "기존 회원 확인 중 오류가 발생했습니다.",
          debug: {
            message: findError.message,
            details: findError.details,
            hint: findError.hint,
            code: findError.code,
          },
        },
        { status: 500 }
      );
    }

    const maskedResidentNumber = maskResidentNumber(residentDigits);

    if (existingEmployee) {
      if (existingEmployee.is_active === false) {
        return NextResponse.json(
          {
            success: false,
            message: "비활성화된 직원은 등록할 수 없습니다.",
          },
          { status: 403 }
        );
      }

      // 당근 가입자는 이름·휴대폰·주민번호를 모두 똑같이 다시 입력하면 재연결 코드 없이 이 브라우저로 연결합니다(2026-10-30).
      // 당근 앱 안에서 가입한 뒤 크롬/사파리로 sakun.kr 에 들어오면 처음 보는 기기로 보여 막히던 문제.
      const sameCarrotPerson =
        existingEmployee.employment_type === "carrot" &&
        String(existingEmployee.name || "").trim() === trimmedName &&
        String(existingEmployee.phone || "").replace(/[^0-9]/g, "") === phoneDigits;

      if (sameCarrotPerson) {
        // 기존 연결은 그대로 두고 이 브라우저를 추가합니다(최대 3개, 2026-12-07).
        const relinkError = await addEmployeeDevice(supabase, existingEmployee.id, trimmedDeviceId);

        if (relinkError) {
          return NextResponse.json(
            { success: false, message: "기기 연결 중 오류가 발생했습니다." },
            { status: 500 }
          );
        }

        return NextResponse.json({
          success: true,
          message: "기기 재연결이 완료되었습니다.",
          employee: {
            id: existingEmployee.id,
            name: existingEmployee.name,
            phone: existingEmployee.phone,
            phoneLast4: existingEmployee.phone_last4,
            residentNumberMasked: existingEmployee.resident_number_masked,
            birthDate: existingEmployee.birth_date,
            gender: existingEmployee.gender,
            bankName: existingEmployee.bank_name,
            accountNumber: existingEmployee.account_number,
            workplaceName: existingEmployee.workplace_name,
            employmentType: existingEmployee.employment_type,
          },
          reconnected: true,
          linkToken: createDeviceLinkToken(existingEmployee.id, trimmedDeviceId),
        });
      }

      return NextResponse.json(
        {
          success: false,
          message: "이미 등록된 회원입니다. 재연결 코드로 다시 시도해주세요.",
          employee: {
            id: existingEmployee.id,
            name: existingEmployee.name,
            phone: existingEmployee.phone,
            residentNumberMasked:
              existingEmployee.resident_number_masked,
          },
        },
        { status: 409 }
      );
    }

    // 주민번호를 한 자리 잘못 입력해 같은 사람이 계정을 하나 더 만드는 일을 막습니다(2026-11-25, 김은정·조금선 사례).
    // 이름·생년월일·휴대폰번호가 모두 같은 회원이 이미 있으면 새로 가입시키지 않습니다.
    const { data: samePeople, error: samePersonError } = await supabase
      .from("employees")
      .select("id, phone")
      .eq("name", trimmedName)
      .eq("birth_date", birthDate);

    if (samePersonError) {
      return NextResponse.json(
        { success: false, message: "기존 회원 확인 중 오류가 발생했습니다." },
        { status: 500 }
      );
    }

    const samePhone = (samePeople ?? []).some(
      (person) => String(person.phone || "").replace(/[^0-9]/g, "") === phoneDigits
    );

    if (samePhone) {
      return NextResponse.json(
        {
          success: false,
          message:
            "이미 같은 이름·생년월일·휴대폰번호로 가입된 회원이 있습니다. 주민번호를 처음 가입할 때와 똑같이 입력했는지 확인하시고, 그래도 안 되면 관리자에게 재연결 코드를 받아주세요.",
        },
        { status: 409 }
      );
    }

    if (!trimmedBankName || !trimmedAccountNumber) {
      return NextResponse.json(
        { success: false, message: "은행명과 계좌번호를 입력해주세요." },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from("employees")
      .insert([
        {
          name: trimmedName,
          phone: phoneDigits,
          phone_last4: phoneLast4,
          resident_number: residentDigits,
          resident_number_masked: maskedResidentNumber,
          birth_date: birthDate,
          gender,
          bank_name: trimmedBankName,
          account_number: accountDigits,
          workplace_name: trimmedWorkplaceName,
          employment_type: trimmedEmploymentType,
          hourly_wage: 10320,
          weekly_allowance_status: "비대상",
          is_active: true,
        },
      ])
      .select()
      .single();

    if (error) {
      return NextResponse.json(
        {
          success: false,
          message: "회원 등록 실패",
          debug: {
            message: error.message,
            details: error.details,
            hint: error.hint,
            code: error.code,
          },
        },
        { status: 500 }
      );
    }

    const { error: deviceInsertError } = await supabase
      .from("employee_devices")
      .insert([
        {
          employee_id: data.id,
          device_id: trimmedDeviceId,
        },
      ]);

    if (deviceInsertError) {
      return NextResponse.json(
        {
          success: false,
          message: "기기 정보 저장 실패",
          debug: {
            message: deviceInsertError.message,
            details: deviceInsertError.details,
            hint: deviceInsertError.hint,
            code: deviceInsertError.code,
          },
        },
        { status: 500 }
      );
    }

    // 신규 가입자는 근로계약서를 작성해야 합니다(재등록코드 재가입은 위에서 이미 끝나 여기 오지 않음).
    // 계약서 대상이 아니면(헤모즈, 도급) 만들지 않습니다.
    // 계약서 준비가 실패해도 가입은 성공으로 둡니다 — 기존 가입 흐름을 바꾸지 않기 위해서입니다.
    let contractRequired = false;
    const contractDb = serviceClient();

    if (contractDb) {
      const pending = await createPendingContract(contractDb, request, {
        employeeId: data.id,
        triggerReason: "signup",
        actor: "worker",
      });

      contractRequired = pending.ok;

      if (!pending.ok && !/대상이 아닙니다/.test(pending.reason)) {
        console.error("[register] 근로계약서 준비 실패:", pending.reason);
      }
    }

    return NextResponse.json({
      success: true,
      message: "등록 성공",
      employee: {
        id: data.id,
        name: data.name,
        phone: data.phone,
        phoneLast4: data.phone_last4,
        residentNumberMasked: data.resident_number_masked,
        birthDate: data.birth_date,
        gender: data.gender,
        bankName: data.bank_name,
        accountNumber: data.account_number,
        workplaceName: data.workplace_name,
        employmentType: data.employment_type,
      },
      reconnected: false,
      contractRequired,
      // 앱 안 브라우저에서 가입했으면 이 연결표로 기본 브라우저를 엽니다.
      linkToken: createDeviceLinkToken(data.id, trimmedDeviceId),
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        message: "route 전체 에러",
        debug: {
          text: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : null,
        },
      },
      { status: 500 }
    );
  }
}