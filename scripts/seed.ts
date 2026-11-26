/**
 * 테스트용 초기 데이터: 보상 규칙·네트워크 설정, 팔찌 20개 생성, 4개 회차 후보 등록, 가입 열기.
 * 사용법: 서버 실행 중에  npm run db:seed -- http://localhost:3000
 */
const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");

async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${data.error ?? res.status}`);
  return data;
}

async function main() {
  await call("admin/settings", "PUT", {
    network_type: "EVM",
    network_label: "BNB Smart Chain (BEP-20)",
    token_symbol: "USDT",
    total_amount: "1000",
    max_winners: 5,
    verify_location: "메인홀 입구 운영 데스크",
  });
  const traders8 = ["알파", "브라보", "찰리", "델타", "에코", "폭스트롯", "골프", "호텔"];
  for (const id of [1, 2, 4]) await call(`admin/rounds/${id}`, "PUT", { candidates: traders8.map((n) => `트레이더 ${n}`) });
  await call("admin/rounds/3", "PUT", { candidates: traders8.slice(0, 4).map((n) => `트레이더 ${n}`) });
  const { codes } = await call("admin/bracelets/generate", "POST", { count: 20 });
  await call("admin/settings", "PUT", { signup_open: true });
  console.log("시드 완료. 테스트용 팔찌 코드:");
  for (const c of codes.slice(0, 10)) console.log(`  ${c.slice(0, 5)}-${c.slice(5)}`);
  console.log(`참가자 화면: ${base}/   운영자 화면: ${base}/admin`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
