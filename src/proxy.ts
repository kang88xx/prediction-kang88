import { NextResponse, type NextRequest } from "next/server";

/**
 * 관리자 보호. ADMIN_PASSWORD 환경변수가 비어 있으면 통과(현재 테스트 단계 설정).
 * 값을 넣으면 /admin 과 /api/admin/* 에 HTTP Basic 인증(아이디: admin)이 걸린다.
 */
export function proxy(req: NextRequest) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return NextResponse.next();

  const header = req.headers.get("authorization") ?? "";
  const [scheme, encoded] = header.split(" ");
  if (scheme === "Basic" && encoded) {
    const [user, ...rest] = atob(encoded).split(":");
    if (user === "admin" && rest.join(":") === password) return NextResponse.next();
  }
  return new NextResponse("관리자 인증이 필요합니다.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="admin", charset="UTF-8"' },
  });
}

export const config = { matcher: ["/admin/:path*", "/api/admin/:path*"] };
