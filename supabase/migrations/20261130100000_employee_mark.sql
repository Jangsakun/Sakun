-- ============================================================
-- 근태 SaaS — 당근 직원 평가 표시 ○ △ ✕ (2026-11-30 사용자 요청)
-- Supabase Dashboard > SQL Editor 에 그대로 붙여넣고 Run
-- ⚠️ 근태 SaaS Supabase(weaydriyldnfuotzigzh) 에만 실행합니다.
--
-- 직원 1명당 1개. 관리자 스케줄 조회 탭(당근 이름표 옆)에서 누르면 바뀌고,
-- 직원관리 목록에도 같은 값이 보입니다. 값: 'o' ○ / 'triangle' △ / 'x' ✕ / null 없음
-- ============================================================

alter table public.employees
  add column if not exists admin_mark text
  check (admin_mark is null or admin_mark in ('o', 'triangle', 'x'));

comment on column public.employees.admin_mark is
  '관리자 평가 표시(당근 직원). o=○, triangle=△, x=✕, null=없음. 2026-11-30';
