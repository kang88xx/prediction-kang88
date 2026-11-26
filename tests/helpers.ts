import { randomBytes } from "node:crypto";
import { createDb, type Db } from "@/server/db";
import { updateSettings, importBracelets } from "@/server/admin";
import { signup } from "@/server/auth";
import { listRounds, openRound, closeRound, setResult, submitPrediction, updateRound } from "@/server/rounds";

export async function freshDb(): Promise<Db> {
  return createDb(undefined, "memory://");
}

export const evm = () => "0x" + randomBytes(20).toString("hex");

export async function configure(db: Db, extra: Parameters<typeof updateSettings>[1] = {}) {
  await updateSettings(db, {
    network_type: "EVM",
    network_label: "BNB Smart Chain (BEP-20)",
    token_symbol: "TKN",
    total_amount: "1000",
    signup_open: true,
    ...extra,
  });
}

let codeCounter = 0;
export async function addParticipants(db: Db, n: number): Promise<{ id: number; code: string }[]> {
  const codes = Array.from({ length: n }, () => `TESTCODE${String(++codeCounter).padStart(6, "0")}`);
  await importBracelets(db, codes.join("\n"));
  const out = [];
  for (const code of codes) {
    const r = await signup(db, { code, pin: "1234", telegram: `user_${code.toLowerCase()}`, wallet: evm(), agree: true });
    out.push({ id: r.participantId, code });
  }
  return out;
}

export const NAMES8 = ["A", "B", "C", "D", "E", "F", "G", "H"];
export const NAMES4 = ["A", "B", "C", "D"];

/** 회차 후보 등록 후 열기. 후보 id 목록을 이름 순서대로 반환 */
export async function openWithCandidates(db: Db, roundId: number): Promise<number[]> {
  await updateRound(db, roundId, { candidates: roundId === 3 ? NAMES4 : NAMES8 });
  await openRound(db, roundId);
  const { rounds } = await listRounds(db);
  return rounds.find((r) => r.id === roundId)!.candidates.map((c) => c.id);
}

/**
 * 한 회차를 처리: picks[i] = i번째 참가자가 고른 후보 인덱스(null = 미참여), winners = 우승 후보 인덱스들
 */
export async function playRound(
  db: Db,
  roundId: number,
  people: { id: number }[],
  picks: (number | null)[],
  winners: number[],
) {
  const cids = await openWithCandidates(db, roundId);
  for (let i = 0; i < people.length; i++) {
    if (picks[i] !== null && picks[i] !== undefined) await submitPrediction(db, people[i].id, roundId, cids[picks[i]!]);
  }
  await closeRound(db, roundId);
  await setResult(db, roundId, winners.map((w) => cids[w]));
  return cids;
}
