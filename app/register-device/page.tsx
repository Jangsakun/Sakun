"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { isInAppBrowser, isIos, openInDefaultBrowser } from "@/app/lib/inAppBrowser";

// 은행 선택(2026-11-12). 값은 은행제출용 다건이체 공식 표기(app/lib/bankTransfer.ts OFFICIAL_BANK_NAMES)와 같게 저장합니다.
const BANK_OPTIONS: { value: string; label: string }[] = [
  { value: "국민", label: "KB국민은행" },
  { value: "농협", label: "NH농협은행" },
  { value: "신한", label: "신한은행" },
  { value: "우리", label: "우리은행" },
  { value: "KEB하나", label: "하나은행" },
  { value: "기업", label: "IBK기업은행" },
  { value: "카카오뱅크", label: "카카오뱅크" },
  { value: "토스뱅크", label: "토스뱅크" },
  { value: "케이뱅크", label: "케이뱅크" },
  { value: "새마을금고", label: "새마을금고" },
  { value: "우체국", label: "우체국" },
  { value: "신협", label: "신협" },
  { value: "수협", label: "수협은행" },
  { value: "전북", label: "전북은행" },
  { value: "광주", label: "광주은행" },
  { value: "부산", label: "부산은행" },
  { value: "경남", label: "경남은행" },
  { value: "아이엠뱅크", label: "iM뱅크(대구은행)" },
  { value: "제주", label: "제주은행" },
  { value: "SC", label: "SC제일은행" },
  { value: "씨티", label: "한국씨티은행" },
  { value: "산업", label: "KDB산업은행" },
  { value: "저축", label: "저축은행" },
  { value: "HSBC", label: "HSBC" },
];
const BANK_OTHER = "__other__";

function getOrCreateDeviceId() {
  let deviceId = localStorage.getItem("device_id");

  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem("device_id", deviceId);
  }

  return deviceId;
}

export default function RegisterDevicePage() {
  const router = useRouter();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [residentNumber, setResidentNumber] = useState("");
  const [bankName, setBankName] = useState("");
  // 목록에 없는 은행(증권사 등)은 "기타"를 고르고 직접 입력합니다.
  const [bankChoice, setBankChoice] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [workplaceName, setWorkplaceName] = useState("장사꾼");
  // 고용형태는 근로자가 고르지 않고 가입 주소로 정합니다(2026-10-27).
  //   sakun.kr/register-device?type=carrot → 당근 / 그 밖의 주소 → 고정
  // 당근 공고에는 당근 전용 주소만 걸어 둡니다.
  const [employmentType, setEmploymentType] = useState<"fixed" | "carrot">("fixed");
  const isCarrotSignup = employmentType === "carrot";

  // 앱 안 브라우저(당근·카톡·네이버 등)면 가입 후 폰 기본 브라우저로 넘겨 출퇴근하게 합니다(2026-10-30).
  const [inApp, setInApp] = useState(false);
  const [onIos, setOnIos] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");

  useEffect(() => {
    const type = new URLSearchParams(window.location.search).get("type");
    setEmploymentType(type === "carrot" ? "carrot" : "fixed");
    setInApp(isInAppBrowser());
    setOnIos(isIos());

    // 폰 저장값이 지워졌어도 서버 쿠키로 이미 연결된 폰인지 확인되면 출퇴근 화면으로 돌려보냅니다(2026-11-06).
    const deviceId = getOrCreateDeviceId();
    fetch("/api/device/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ deviceId }),
    })
      .then((response) => response.json())
      .then((data) => {
        if (data.success && data.exists && data.deviceId && data.deviceId !== deviceId) {
          localStorage.setItem("device_id", data.deviceId);
          router.replace("/");
        }
      })
      .catch(() => {});
  }, [router]);
  const [reconnectCode, setReconnectCode] = useState("");
  const [agreedToPrivacy, setAgreedToPrivacy] = useState(false);

  const [message, setMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const inputClassName =
    "w-full h-12 border border-gray-200 rounded px-3 bg-white text-black placeholder-gray-400";

  const handleSubmit = async () => {
    const trimmedReconnectCode = reconnectCode.trim().toUpperCase();
    const isReconnectMode = trimmedReconnectCode.length > 0;

    // 재연결 코드 = 주민번호 뒷자리 7자리. 이름도 같이 확인합니다(2026-12-15).
    if (/^[0-9]{7}$/.test(trimmedReconnectCode) && !name.trim()) {
      setMessage("이름을 입력하고 재연결 코드 칸에 주민번호 뒷자리 7자리를 넣어주세요.");
      return;
    }

    if (!isReconnectMode) {
      if (
        !name ||
        !phone ||
        !residentNumber ||
        // 은행·계좌는 신규 가입만 필수(서버가 확인). 이미 가입한 당근 근무자 재연결은 이름·휴대폰·주민번호만.
        !workplaceName ||
        !employmentType
      ) {
        setMessage("모든 항목을 입력해주세요.");
        return;
      }

      if (residentNumber.replace(/[^0-9]/g, "").length !== 13) {
        setMessage("주민번호 13자리를 정확히 입력해주세요.");
        return;
      }

      if (!agreedToPrivacy) {
        setMessage("개인정보 수집 및 이용 동의가 필요합니다.");
        return;
      }
    }

    const deviceId = getOrCreateDeviceId();

    setIsLoading(true);
    setMessage("처리 중...");

    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          phone,
          residentNumber,
          bankName,
          accountNumber,
          workplaceName,
          employmentType,
          reconnectCode: reconnectCode.trim().toUpperCase(),
          deviceId,
        }),
      });

      const data = await response.json();

      if (data.success) {
        localStorage.setItem("employee", JSON.stringify(data.employee));
        setIsSuccess(true);

        // 신규 가입자 중 근로계약서 대상은 계약서 작성 화면으로 바로 보냅니다.
        // 재등록코드 재가입(reconnected)은 기존 계약 그대로라 보내지 않습니다.
        const goToContract = !data.reconnected && data.contractRequired === true;

        if (data.reconnected) {
          setMessage("기기 재연결 완료!");
        } else if (goToContract) {
          setMessage("등록 완료! 근로계약서 작성 화면으로 이동합니다.");
        } else {
          setMessage("등록 완료!");
        }

        // 앱 안 브라우저면 여기서 머무르지 않고, 연결표를 붙여 기본 브라우저로 출퇴근 화면을 엽니다.
        // 계약서는 기본 브라우저의 출퇴근 화면이 이어서 띄웁니다.
        if (inApp && data.linkToken) {
          const url = `${window.location.origin}/link?t=${encodeURIComponent(data.linkToken)}`;
          setLinkUrl(url);
          setMessage("등록 완료! 아래 버튼을 눌러 출퇴근 화면을 열어주세요.");
          openInDefaultBrowser(url);
          return;
        }

        setTimeout(() => {
          router.push(goToContract ? "/contract" : "/");
        }, 1400);
      } else {
        setMessage(data.message || "등록 실패");
      }
    } catch (error) {
      console.error(error);
      setMessage("서버 오류 발생");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#f5f5f7] text-black flex items-center justify-center px-4 py-8 [color-scheme:light]">
      <div className="w-full max-w-[430px]">
        <div className="rounded-[32px] bg-white text-black shadow px-6 py-7">
          <button
            type="button"
            onClick={() => router.back()}
            className="mb-6 text-sm text-gray-500"
          >
            ← 뒤로가기
          </button>

          <h1 className="text-2xl font-bold text-black">
            {isCarrotSignup ? "당근 단기 근무 가입" : "직원 가입"}
          </h1>
          <p className="mt-2 text-sm text-gray-500">
            {isCarrotSignup
              ? "당근 공고를 보고 오신 단기 근무자용 가입 화면입니다."
              : "고정 근무 직원용 가입 화면입니다. 당근 공고를 보고 오셨다면 공고에 있는 가입 링크로 다시 들어와 주세요."}
          </p>

          {isSuccess && linkUrl ? (
            <div className="py-8 text-center">
              <p className="text-green-600 font-semibold">등록 완료!</p>
              <p className="mt-3 text-sm text-gray-700">
                출퇴근은 휴대폰 기본 브라우저({onIos ? "사파리" : "크롬 등"})에서 합니다.
                <br />
                아래 버튼을 누르면 다시 입력하지 않고 바로 연결됩니다.
              </p>
              <button
                type="button"
                onClick={() => openInDefaultBrowser(linkUrl)}
                className="mt-6 w-full h-12 bg-black text-white rounded font-semibold"
              >
                출퇴근 화면 열기
              </button>
              <p className="mt-4 text-xs text-gray-500">
                버튼을 눌러도 열리지 않으면 화면 오른쪽 위(또는 아래) ⋯ 메뉴에서
                <b> &quot;다른 브라우저로 열기&quot;</b>를 눌러주세요. 10분 안에 열어야 합니다.
              </p>
            </div>
          ) : isSuccess ? (
            <div className="py-10 text-center text-green-600">
              완료! 이동 중...
            </div>
          ) : (
            <>
              {inApp && (
                <div className="mt-5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  지금 앱 안의 브라우저로 열려 있습니다. 출퇴근은 휴대폰 기본 브라우저에서 합니다.
                  <button
                    type="button"
                    onClick={() => openInDefaultBrowser(window.location.href)}
                    className="mt-2 block w-full h-10 rounded bg-amber-500 text-white font-semibold"
                  >
                    기본 브라우저로 열기
                  </button>
                  <span className="mt-2 block text-xs text-amber-800">
                    여기서 그대로 가입해도 가입 후 출퇴근 화면으로 연결해 드립니다.
                  </span>
                </div>
              )}
              <div className="mt-6 space-y-5">
                <input
                  placeholder="이름"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={inputClassName}
                />

                <input
                  placeholder="휴대폰번호 (01012345678)"
                  value={phone}
                  onChange={(e) =>
                    setPhone(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  className={inputClassName}
                />

                <input
                  placeholder="주민번호 (앞6 + 뒤7)"
                  value={residentNumber}
                  onChange={(e) =>
                    setResidentNumber(
                      e.target.value.replace(/[^0-9]/g, "").slice(0, 13)
                    )
                  }
                  className={inputClassName}
                />

                <select
                  value={bankChoice}
                  onChange={(e) => {
                    const choice = e.target.value;
                    setBankChoice(choice);
                    setBankName(choice === BANK_OTHER ? "" : choice);
                  }}
                  className={inputClassName}
                >
                  <option value="">은행 선택</option>
                  {BANK_OPTIONS.map((bank) => (
                    <option key={bank.value} value={bank.value}>
                      {bank.label}
                    </option>
                  ))}
                  <option value={BANK_OTHER}>기타 (직접 입력)</option>
                </select>

                {bankChoice === BANK_OTHER && (
                  <input
                    placeholder="은행명 직접 입력 (예: 카카오페이증권)"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    className={inputClassName}
                  />
                )}

                <input
                  placeholder="계좌번호"
                  value={accountNumber}
                  onChange={(e) =>
                    setAccountNumber(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  className={inputClassName}
                />

                <div>
                  <label className="mb-2 block text-sm font-semibold text-gray-800">
                    근무지 선택
                  </label>

                  <select
  value={workplaceName}
  onChange={(e) => setWorkplaceName(e.target.value)}
  className={inputClassName}
>
  <option value="장사꾼">장사꾼(팔복동)</option>
  <option value="헤모즈">헤모즈(효자동)</option>
  <option value="깨소금">깨소금</option>
  <option value="로엔티크">로엔티크</option>
</select>
                </div>
                <div className="rounded border border-gray-200 bg-gray-50 px-3 py-3 text-sm text-gray-700">
                  고용 형태: <b className="text-black">{isCarrotSignup ? "당근(단기)" : "고정"}</b>
                </div>

                <input
                  placeholder="재연결 코드 = 주민번호 뒷자리 7자리 (재연결 시만 입력)"
                  value={reconnectCode}
                  onChange={(e) =>
                    setReconnectCode(e.target.value.toUpperCase())
                  }
                  className={inputClassName}
                />

                <p className="text-xs text-gray-500">
                  휴대폰을 바꿨거나 다시 연결할 때: 위에 <b>이름</b>만 적고, 이 칸에 <b>주민번호 뒷자리 7자리</b>를 넣은 뒤 기기 재연결하기를 누르세요.
                </p>

                <div className="rounded-lg border border-gray-200 bg-gray-50 text-black px-4 py-4">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={agreedToPrivacy}
                      onChange={(e) => setAgreedToPrivacy(e.target.checked)}
                      className="mt-1 h-4 w-4 accent-blue-600"
                    />
                    <div className="text-sm text-gray-700">
                      <p className="font-medium text-gray-900">
                        개인정보 수집 및 이용에 동의합니다.
                      </p>
                      <ul className="mt-2 space-y-1 text-xs text-gray-600">
                        <li>
                          - 수집항목: 이름, 휴대전화번호, 주민등록번호,
                          은행명, 계좌번호, 근무지, 고용형태
                        </li>
                        <li>
                          - 이용목적: 근태관리, 급여 지급 및 관련 법적 의무
                          이행
                        </li>
                        <li>
                          - 보유기간: 퇴사 후 5년 (관련 법령에 따라 보관이
                          필요한 경우 해당 기간까지 보관)
                        </li>
                        <li>
                          - 동의 거부 시 서비스 이용(회원 등록)이 제한될 수
                          있습니다.
                        </li>
                      </ul>
                    </div>
                  </label>
                </div>
              </div>

              <button
                onClick={handleSubmit}
                disabled={isLoading}
                className="mt-6 w-full h-12 bg-black text-white rounded"
              >
                {isLoading
                  ? "처리 중..."
                  : reconnectCode.trim()
                  ? "기기 재연결하기"
                  : "등록하기"}
              </button>

              {message && (
                <p className="mt-3 text-center text-sm text-red-500">
                  {message}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}