import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const host = request.headers.get("host") || "";
  const { pathname, search } = request.nextUrl;

  // 0) 관리자 API 는 관리자 로그인 쿠키가 있어야 합니다(2026-11-30).
  //    이전에는 /api/admin 전체가 검사 없이 열려 있어 직원 주민번호·계좌가 로그인 없이 조회됐습니다.
  //    로그인/로그아웃만 예외. BISEO 는 /api/internal 을 쓰므로 영향 없음.
  if (
    pathname.startsWith("/api/admin") &&
    !pathname.startsWith("/api/admin/login") &&
    !pathname.startsWith("/api/admin/logout") &&
    request.cookies.get("admin_auth")?.value !== "ok"
  ) {
    return NextResponse.json(
      { success: false, message: "관리자 로그인이 필요합니다." },
      { status: 401 }
    );
  }

  // 1) admin.sakun.kr 로 접속하면 /admin 으로 보내기
  if (host === "admin.sakun.kr") {
    // 정적 파일, Next 내부 경로, 관리자 API, BISEO 전용 내부 API는 그대로 통과
    if (
      pathname.startsWith("/_next") ||
      pathname.startsWith("/favicon.ico") ||
      pathname.startsWith("/robots.txt") ||
      pathname.startsWith("/sitemap.xml") ||
      pathname.match(/\.[^/]+$/) ||
      pathname.startsWith("/api/admin") ||
      pathname.startsWith("/api/internal")
    ) {
      return NextResponse.next();
    }

    // 이미 /admin 경로면 그대로 통과
    if (!pathname.startsWith("/admin")) {
      const url = request.nextUrl.clone();
      url.pathname = `/admin${pathname === "/" ? "" : pathname}`;
      url.search = search;
      return NextResponse.redirect(url);
    }
  }

  // 2) 기존 관리자 보호 로직
  const isAdminPage = pathname.startsWith("/admin");
  const isAdminLoginPage = pathname.startsWith("/admin/login");
  const isAdminApi = pathname.startsWith("/api/admin");

  if (!isAdminPage || isAdminLoginPage || isAdminApi) {
    return NextResponse.next();
  }

  const adminAuth = request.cookies.get("admin_auth")?.value;

  if (adminAuth === "ok") {
    return NextResponse.next();
  }

  const loginUrl = new URL("/admin/login", request.url);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};