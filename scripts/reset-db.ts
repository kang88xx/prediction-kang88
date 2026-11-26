/**
 * DB 초기화: 모든 참가자·예측·결과·팔찌·설정을 지우고 처음 상태(회차 4개 기본값)로 되돌린다.
 * 되돌릴 수 없다. 리허설 후 실제 행사 전에 사용.
 *
 *   DATABASE_URL=... npx tsx scripts/reset-db.ts --confirm-reset
 *
 * 테이블 구조는 그대로 두고 내용만 비우므로 실행 중인 서버를 다시 띄울 필요가 없다.
 */
import { createDb } from "../src/server/db";
import { SCHEMA_SQL } from "../src/server/schema";

const TABLES = [
  "audit_log", "award_decision", "awards", "draws", "verifications", "result_history",
  "round_winners", "predictions", "candidates", "rounds", "sessions", "bracelets", "participants", "settings",
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!process.argv.includes("--confirm-reset")) {
    console.error("모든 데이터가 삭제됩니다. 실행하려면 --confirm-reset 을 붙이세요.");
    process.exit(1);
  }
  const db = await createDb(url || undefined);
  const before = await db.query<{ p: number; b: number }>(
    "SELECT (SELECT count(*)::int FROM participants) AS p, (SELECT count(*)::int FROM bracelets) AS b",
  );
  console.log(`대상: ${url ? new URL(url).host : "로컬 PGlite"} · 참가자 ${before.rows[0].p}명 · 팔찌 ${before.rows[0].b}개`);
  await db.tx(async (q) => {
    await q.query(`TRUNCATE ${TABLES.join(", ")} RESTART IDENTITY CASCADE`);
    await q.query("ALTER SEQUENCE public_no_seq RESTART WITH 1001");
    await q.query(SCHEMA_SQL); // 설정 기본행·회차 4개 다시 생성
  });
  const after = await db.query<{ p: number; r: number; s: boolean }>(
    "SELECT (SELECT count(*)::int FROM participants) AS p, (SELECT count(*)::int FROM rounds WHERE status = 'draft') AS r, (SELECT signup_open FROM settings) AS s",
  );
  console.log(`초기화 완료 · 참가자 ${after.rows[0].p}명 · 준비 상태 회차 ${after.rows[0].r}개 · 가입 ${after.rows[0].s ? "열림" : "닫힘"}`);
  await db.close();
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
