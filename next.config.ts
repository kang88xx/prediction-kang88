import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite(로컬 개발용 내장 Postgres)는 번들링하지 않고 Node에서 직접 로드한다.
  serverExternalPackages: ["@electric-sql/pglite"],
  async headers() {
    return [
      { source: "/admin/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
