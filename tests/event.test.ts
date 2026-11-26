import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/server/db";
import { login, participantIdFromToken, resetPin, signup, updateProfile } from "@/server/auth";
import { importBracelets, updateSettings } from "@/server/admin";
import {
  cancelRound,
  closeRound,
  listRounds,
  openRound,
  setCandidateWithdrawn,
  setResult,
  submitPrediction,
  updateRound,
} from "@/server/rounds";
import { leaderboard } from "@/server/scoring";
import { buildMe } from "@/server/me";
import { decideAwards, listAwards, lockFinal, markPaid, resetAwards, unlockFinal, verifyParticipant } from "@/server/final";
import { addParticipants, configure, evm, freshDb, openWithCandidates, playRound } from "./helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(async () => {
  await db.close();
});

describe("가입·로그인", () => {
  it("네트워크 설정 전·가입 닫힘 상태에서는 가입 불가", async () => {
    await importBracelets(db, "AAAAAAAAAA");
    const input = { code: "AAAAA-AAAAA", pin: "1234", telegram: "tester1", wallet: evm(), agree: true };
    await expect(signup(db, input)).rejects.toThrow(/네트워크/);
    await updateSettings(db, { network_type: "EVM" });
    await expect(signup(db, input)).rejects.toThrow(/가입을 받지/);
    await updateSettings(db, { signup_open: true });
    const r = await signup(db, input);
    expect(await participantIdFromToken(db, r.token)).toBe(r.participantId);
  });

  it("미등록 번호, 중복 팔찌, 중복 지갑 거부", async () => {
    await configure(db);
    await importBracelets(db, "AAAAAAAAAA BBBBBBBBBB CCCCCCCCCC");
    const wallet = evm();
    await expect(signup(db, { code: "ZZZZZZZZZZ", pin: "1234", telegram: "tester1", wallet, agree: true })).rejects.toThrow(/등록되지 않은/);
    await signup(db, { code: "AAAAAAAAAA", pin: "1234", telegram: "tester1", wallet, agree: true });
    await expect(signup(db, { code: "aaaaa-aaaaa", pin: "1234", telegram: "tester2", wallet: evm(), agree: true })).rejects.toThrow(/이미 가입된/);
    await expect(signup(db, { code: "BBBBBBBBBB", pin: "1234", telegram: "tester2", wallet: wallet.toUpperCase().replace("0X", "0x"), agree: true })).rejects.toThrow(/지갑주소/);
  });

  it("팔찌번호+PIN 로그인, 5회 실패 시 잠금, 데스크 PIN 재설정 시 해제·기존 세션 만료", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const first = await login(db, p.code, "1234");
    for (let i = 0; i < 4; i++) await expect(login(db, p.code, "0000")).rejects.toThrow(/맞지 않습니다/);
    await expect(login(db, p.code, "0000")).rejects.toThrow(/잠겼습니다/);
    await expect(login(db, p.code, "1234")).rejects.toThrow(/잠시 잠겼습니다/);
    await resetPin(db, p.code, "5678");
    expect(await participantIdFromToken(db, first.token)).toBeNull();
    const again = await login(db, p.code, "5678");
    expect(await participantIdFromToken(db, again.token)).toBe(p.id);
  });

  it("네트워크는 가입자가 생기면 변경 불가", async () => {
    await configure(db);
    await addParticipants(db, 1);
    await expect(updateSettings(db, { network_type: "SOLANA" })).rejects.toThrow(/네트워크를 바꿀 수 없/);
  });
});

describe("회차·예측", () => {
  it("후보 수가 정확해야 열리고, 첫 회차를 열면 보상 규칙이 잠긴다", async () => {
    await configure(db);
    await updateRound(db, 1, { candidates: ["A", "B", "C"] });
    await expect(openRound(db, 1)).rejects.toThrow(/정확히 8명/);
    await expect(updateRound(db, 3, { candidates: ["A", "B", "C", "D", "E"] })).rejects.toThrow(/4명/);
    await openWithCandidates(db, 1);
    await expect(updateSettings(db, { max_winners: 3 })).rejects.toThrow(/보상 규칙/);
    await updateSettings(db, { verify_location: "B홀 데스크" }); // 운영 정보는 변경 가능
  });

  it("보상 규칙(토큰·수량) 없이 회차를 열 수 없다", async () => {
    await updateSettings(db, { network_type: "EVM" });
    await updateRound(db, 1, { candidates: ["A", "B", "C", "D", "E", "F", "G", "H"] });
    await expect(openRound(db, 1)).rejects.toThrow(/보상 규칙/);
  });

  it("마감 전 변경은 마지막 선택만 남고, 마감 후 제출·변경 차단", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const cids = await openWithCandidates(db, 1);
    await submitPrediction(db, p.id, 1, cids[0]);
    await submitPrediction(db, p.id, 1, cids[3]);
    const { rows } = await db.query<{ candidate_id: number }>("SELECT candidate_id FROM predictions WHERE participant_id = $1", [p.id]);
    expect(rows).toEqual([{ candidate_id: cids[3] }]);
    await closeRound(db, 1);
    await expect(submitPrediction(db, p.id, 1, cids[1])).rejects.toThrow(/마감/);
  });

  it("예약 마감 시각이 지나면 서버 시각 기준으로 자동 차단", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const cids = await openWithCandidates(db, 1);
    await updateRound(db, 1, { closesAt: new Date(Date.now() - 1000).toISOString() });
    await expect(submitPrediction(db, p.id, 1, cids[0])).rejects.toThrow(/마감/);
    // 재개(연장)하면 지난 마감 시각은 지워지고 다시 받는다
    await openRound(db, 1);
    await submitPrediction(db, p.id, 1, cids[0]);
  });

  it("다른 회차 후보·기권 후보 거부, 예약 시작 전 거부", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const c1 = await openWithCandidates(db, 1);
    await updateRound(db, 2, { candidates: ["A", "B", "C", "D", "E", "F", "G", "H"], opensAt: new Date(Date.now() + 3600e3).toISOString() });
    await openRound(db, 2);
    const { rounds } = await listRounds(db);
    const c2 = rounds[1].candidates.map((c) => c.id);
    expect(rounds[1].phase).toBe("scheduled");
    await expect(submitPrediction(db, p.id, 1, c2[0])).rejects.toThrow(/후보가 아닙니다/);
    await expect(submitPrediction(db, p.id, 2, c2[0])).rejects.toThrow(/시작되지/);
    await setCandidateWithdrawn(db, c1[2], true);
    await expect(submitPrediction(db, p.id, 1, c1[2])).rejects.toThrow(/기권/);
  });

  it("열린 회차의 후보 명단은 바꿀 수 없다", async () => {
    await configure(db);
    await openWithCandidates(db, 1);
    await expect(updateRound(db, 1, { candidates: ["X"] })).rejects.toThrow(/열기 전에만/);
  });
});

describe("점수·순위", () => {
  it("기획서 예시: 100, 100, 80 → 공동1위, 공동1위, 3위 / 미확정 회차는 합산 제외", async () => {
    await configure(db);
    const ps = await addParticipants(db, 3);
    await playRound(db, 1, ps, [0, 0, 0], [0]); // 20,20,20
    await playRound(db, 2, ps, [1, 1, 2], [1]); // 40,40,20
    await playRound(db, 3, ps, [0, 0, 0], [0]); // 70,70,50
    let me = await buildMe(db, ps[2].id);
    expect(me.summary).toMatchObject({ rank: 3, tied: false, score: 50, resolvedRounds: 3, totalRounds: 4 });
    await playRound(db, 4, ps, [5, 5, 5], [5]); // 100,100,80
    const board = await leaderboard(db);
    expect(board.map((b) => [b.score, b.rank, b.tied])).toEqual([
      [100, 1, true],
      [100, 1, true],
      [80, 3, false],
    ]);
    me = await buildMe(db, ps[0].id);
    expect(me.rounds.map((r) => r.outcome)).toEqual(["hit", "hit", "hit", "hit"]);
  });

  it("오답과 미참여는 0점이지만 구분 표시, 결과 전은 결과 대기", async () => {
    await configure(db);
    const ps = await addParticipants(db, 2);
    const cids = await openWithCandidates(db, 1);
    await submitPrediction(db, ps[0].id, 1, cids[0]);
    await submitPrediction(db, ps[1].id, 1, cids[1]); // ps[1]은 2회차 미참여
    await closeRound(db, 1);
    expect((await buildMe(db, ps[0].id)).rounds[0].outcome).toBe("waiting");
    await setResult(db, 1, [cids[1]]);
    await playRound(db, 2, ps, [0, null], [0]);
    const a = await buildMe(db, ps[0].id);
    const b = await buildMe(db, ps[1].id);
    expect([a.rounds[0].outcome, a.rounds[0].earned]).toEqual(["miss", 0]);
    expect([b.rounds[1].outcome, b.rounds[1].earned]).toEqual(["none", 0]);
  });

  it("공동 우승: 공동 우승 후보 중 하나를 고른 모두에게 점수", async () => {
    await configure(db);
    const ps = await addParticipants(db, 3);
    await playRound(db, 1, ps, [0, 1, 2], [0, 1]);
    const board = await leaderboard(db);
    expect(board.filter((b) => b.score === 20)).toHaveLength(2);
  });

  it("결과 정정 시 중복 가산 없이 재계산, 사유 필수", async () => {
    await configure(db);
    const ps = await addParticipants(db, 2);
    const cids = await playRound(db, 1, ps, [0, 1], [0]);
    await expect(setResult(db, 1, [cids[1]])).rejects.toThrow(/사유/);
    await setResult(db, 1, [cids[1]], "공식 발표 정정");
    await setResult(db, 1, [cids[1]], "재확인");
    const board = await leaderboard(db);
    expect(board.find((b) => b.participant_id === ps[0].id)!.score).toBe(0);
    expect(board.find((b) => b.participant_id === ps[1].id)!.score).toBe(20);
    const { rows } = await db.query("SELECT action FROM result_history WHERE round_id = 1 ORDER BY id", []);
    expect(rows.map((r: { action?: unknown }) => r.action)).toEqual(["set", "correct", "correct"]);
  });

  it("취소 회차는 전원 0점이며 확정 회차로 센다", async () => {
    await configure(db);
    const ps = await addParticipants(db, 1);
    await playRound(db, 1, ps, [0], [0]);
    await cancelRound(db, 1, "대회 무산");
    const me = await buildMe(db, ps[0].id);
    expect(me.summary).toMatchObject({ score: 0, resolvedRounds: 1 });
    expect(me.rounds[0].outcome).toBe("cancelled");
  });
});

/** 4회차를 모두 진행. scoreOf[i]번 참가자의 적중 회차 지정 */
async function playAll(db: Db, ps: { id: number }[], hits: boolean[][]) {
  for (let r = 1; r <= 4; r++) {
    await playRound(db, r, ps, ps.map((_, i) => (hits[i][r - 1] ? 0 : 1)), [0]);
  }
}

describe("최종 확정·현장 확인·보상", () => {
  it("모든 회차 확정 전에는 최종 확정 불가, 확정 후 결과 정정 불가", async () => {
    await configure(db);
    const ps = await addParticipants(db, 1);
    await playRound(db, 1, ps, [0], [0]);
    await expect(lockFinal(db)).rejects.toThrow(/남은 회차/);
    for (const r of [2, 3, 4]) await playRound(db, r, ps, [0], [0]);
    await lockFinal(db);
    await expect(setResult(db, 4, [1], "x")).rejects.toThrow(/최종 결과가 확정/);
    await unlockFinal(db);
  });

  it("1위 3명 중 2명 확인 → 2명 균등 분배, 미확인자·비대상자 상태 표시", async () => {
    await configure(db, { total_amount: "1000" });
    const ps = await addParticipants(db, 4);
    const T = [true, true, true, true];
    await playAll(db, ps, [T, T, T, [true, true, true, false]]);
    await lockFinal(db);
    await expect(verifyParticipant(db, ps[3].code, { telegramChecked: true, walletChecked: true })).rejects.toThrow(/후보가 아닙니다/);
    await expect(verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: false })).rejects.toThrow(/모두/);
    await verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: true });
    await verifyParticipant(db, ps[1].code, { telegramChecked: true, walletChecked: true });
    const d = await decideAwards(db);
    expect(d.winners).toHaveLength(2);
    expect(d.amountEach).toBe("500");
    expect((await buildMe(db, ps[0].id)).final).toMatchObject({ result: "won", amount: "500", payStatus: "pending" });
    expect((await buildMe(db, ps[2].id)).final).toMatchObject({ role: "candidate", result: "unverified" });
    expect((await buildMe(db, ps[3].id)).final).toMatchObject({ role: null, result: "none" });
    await expect(updateProfile(db, ps[0].id, { wallet: evm() })).rejects.toThrow(/수정할 수 없습니다/);
  });

  it("확인된 1위가 최대 인원(5)을 넘으면 5명 추첨, seed로 재현 가능", async () => {
    await configure(db, { total_amount: "1000" });
    const ps = await addParticipants(db, 8);
    const T = [true, true, true, true];
    await playAll(db, ps, ps.map(() => T));
    await lockFinal(db);
    for (const p of ps) await verifyParticipant(db, p.code, { telegramChecked: true, walletChecked: true });
    const d = await decideAwards(db, { seed: "block-hash-abc" });
    expect(d.winners).toHaveLength(5);
    expect(d.amountEach).toBe("200");
    expect(d.drawSeed).toBe("block-hash-abc");
    const results = await Promise.all(ps.map((p) => buildMe(db, p.id)));
    expect(results.filter((m) => m.final?.result === "not_drawn")).toHaveLength(3);
    await expect(decideAwards(db)).rejects.toThrow(/이미/);
  });

  it("승계 사용: 1위 전원 미확인이면 확인을 마친 다음 점수 그룹이 받는다", async () => {
    await configure(db, { succession_enabled: true, standby_groups: 1 });
    const ps = await addParticipants(db, 3);
    await playAll(db, ps, [
      [true, true, true, true], // 100 (불참)
      [true, true, true, false], // 70 (예비)
      [true, false, false, false], // 20
    ]);
    await lockFinal(db);
    expect((await buildMe(db, ps[1].id)).final?.role).toBe("standby");
    await expect(verifyParticipant(db, ps[2].code, { telegramChecked: true, walletChecked: true })).rejects.toThrow(/후보가 아닙니다/);
    await verifyParticipant(db, ps[1].code, { telegramChecked: true, walletChecked: true });
    const d = await decideAwards(db);
    expect(d.groupScore).toBe(70);
    expect(d.amountEach).toBe("1000");
    expect(d.note).toMatch(/승계/);
  });

  it("승계 미사용: 1위 전원 미확인이면 당첨자 없음", async () => {
    await configure(db);
    const ps = await addParticipants(db, 2);
    await playAll(db, ps, [
      [true, true, true, true],
      [true, true, true, false],
    ]);
    await lockFinal(db);
    const d = await decideAwards(db);
    expect(d.winners).toHaveLength(0);
  });

  it("전원 0점이면 1위 없음", async () => {
    await configure(db);
    const ps = await addParticipants(db, 2);
    await playAll(db, ps, [
      [false, false, false, false],
      [false, false, false, false],
    ]);
    await lockFinal(db);
    expect((await buildMe(db, ps[0].id)).final?.role).toBeNull();
    expect((await decideAwards(db)).note).toMatch(/득점자가 없어/);
  });

  it("현장 확인 마감 후에는 확인 불가, 마감 전 결정은 강제 옵션 필요", async () => {
    await configure(db, { verify_deadline: new Date(Date.now() + 3600e3).toISOString() });
    const ps = await addParticipants(db, 1);
    await playAll(db, ps, [[true, true, true, true]]);
    await lockFinal(db);
    await verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: true });
    await expect(decideAwards(db)).rejects.toThrow(/마감 전/);
    await updateSettings(db, { verify_deadline: new Date(Date.now() - 1000).toISOString() });
    await expect(verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: true })).rejects.toThrow(/마감 시각이 지났/);
    const d = await decideAwards(db);
    expect(d.winners).toHaveLength(1);
  });

  it("지급 기록 후에는 보상 결정을 취소할 수 없다", async () => {
    await configure(db);
    const ps = await addParticipants(db, 1);
    await playAll(db, ps, [[true, true, true, true]]);
    await lockFinal(db);
    await verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: true });
    await decideAwards(db);
    const { awards } = await listAwards(db);
    await markPaid(db, awards[0].id, "0xabc");
    expect((await buildMe(db, ps[0].id)).final).toMatchObject({ payStatus: "paid", txHash: "0xabc" });
    await expect(resetAwards(db, "실수")).rejects.toThrow(/지급 완료/);
  });
});

describe("리뷰 반영 회귀 테스트", () => {
  it("동시에 PIN을 대량으로 보내도 잠금 기간당 최대 5번만 검사된다", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const attempts = [
      ...Array.from({ length: 50 }, (_, i) => String(1000 + i * 7).padStart(4, "0")).filter((x) => x !== "1234"),
      "1234",
    ];
    const results = await Promise.allSettled(attempts.map((pin) => login(db, p.code, pin)));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const evaluatedWrong = results.filter((r) => r.status === "rejected" && /맞지 않습니다|회 틀려/.test(String((r as PromiseRejectedResult).reason?.message))).length;
    expect(ok).toBe(0); // 정답은 마지막이라 잠금에 걸려야 한다
    expect(evaluatedWrong).toBeLessThanOrEqual(5);
    await expect(login(db, p.code, "1234")).rejects.toThrow(/잠/);
  });

  it("PIN 형식이 아니면 검사 없이 거부(시도 횟수 소모 없음)", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    await expect(login(db, p.code, "x".repeat(10000))).rejects.toThrow(/4~6자리/);
    await login(db, p.code, "1234");
  });

  it("지급 명단은 현장 확인 때 확인한 지갑으로 고정된다", async () => {
    await configure(db);
    const ps = await addParticipants(db, 1);
    await playAll(db, ps, [[true, true, true, true]]);
    await lockFinal(db);
    const { rows } = await db.query<{ wallet: string }>("SELECT wallet FROM participants WHERE id = $1", [ps[0].id]);
    await verifyParticipant(db, ps[0].code, { telegramChecked: true, walletChecked: true });
    // 확인 이후 DB에서 지갑이 바뀌어도(관리 실수 등) 지급은 확인 당시 값
    await db.query("UPDATE participants SET wallet = '0x9999999999999999999999999999999999999999' WHERE id = $1", [ps[0].id]);
    await decideAwards(db);
    const { awards } = await listAwards(db);
    expect(awards[0].wallet).toBe(rows[0].wallet);
  });

  it("결정 취소 후 재추첨하면 이전 추첨도 이력에 남는다", async () => {
    await configure(db);
    const ps = await addParticipants(db, 7);
    await playAll(db, ps, ps.map(() => [true, true, true, true]));
    await lockFinal(db);
    for (const p of ps) await verifyParticipant(db, p.code, { telegramChecked: true, walletChecked: true });
    await decideAwards(db, { seed: "s1" });
    await resetAwards(db, "테스트");
    await decideAwards(db, { seed: "s2" });
    expect((await listAwards(db)).draws.map((d) => d.seed)).toEqual(["s1", "s2"]);
  });

  it("세션은 14일 후 만료", async () => {
    await configure(db);
    const [p] = await addParticipants(db, 1);
    const { token } = await login(db, p.code, "1234");
    await db.query("UPDATE sessions SET created_at = now() - interval '15 days' WHERE participant_id = $1", [p.id]);
    expect(await participantIdFromToken(db, token)).toBeNull();
  });
});
