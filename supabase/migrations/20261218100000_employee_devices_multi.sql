-- ============================================================
-- 근태 SaaS — 직원 1명당 기기(브라우저) 최대 3개 연결 허용 (2026-12-18)
-- Supabase Dashboard > SQL Editor 에 그대로 붙여넣고 Run
--
-- ⚠️ 근태 SaaS Supabase(weaydriyldnfuotzigzh) 에만 실행합니다.
--
-- 문제: employee_devices.employee_id 에 unique 제약이 있어 직원 1명당 기기 1개만 저장됐다.
--       12/7 에 만든 "3개까지 연결"(app/lib/deviceLink.ts addEmployeeDevice)이 추가 단계에서 막혀
--       재연결이 "기기 연결 중 오류가 발생했습니다"로 실패했다(로엔티크 김선주 등).
-- 해결: employee_id unique 제약을 지우고 일반 인덱스로 바꾼다. 3개 제한은 코드가 지킨다.
--       device_id 는 계속 한 직원에게만 연결된다(코드에서 먼저 지움).
-- ============================================================

begin;

alter table public.employee_devices drop constraint if exists employee_devices_employee_id_key;

create index if not exists employee_devices_employee_id_idx on public.employee_devices (employee_id);

commit;

notify pgrst, 'reload schema';

select conname from pg_constraint where conrelid = 'public.employee_devices'::regclass;
