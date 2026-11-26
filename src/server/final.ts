import { createHash, randomBytes } from "node:crypto";
import type { Db, Queryable } from "./db";
import { AppError, audit, bad, conflict, getSettings, notFound, trimDecimal, type Settings } from "./common";
import { leaderboard, scoreGroups, type LeaderRow } from "./scoring";
import { normalizeCode, splitAmount } from "@/lib/validation";

/** candidate = 최종 1위 후보, standby = 승계용 예비 후보 */
export type FinalRole = "candidate" | "standby" | null;

export function roleFor(score: number, groups: number[], s: Settings): FinalRole {
  const idx = groups.indexOf(score);
  if (idx === 0) return "candidate";
  if (idx > 0 && s.succession_enabled && idx <= s.standby_groups) return "standby";
  return null;
}

export async function lockFinal(db: Db): Promise<void> {
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (s.final_locked_at) throw conflict("이미 최종 확정되었습니다.");
    const { rows } = await q.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM rounds WHERE status NOT IN ('resulted', 'cancelled')",
      [],
    );
    if (rows[0].n > 0) throw conflict(`모든 회차의 결과가 확정(또는 취소)되어야 합니다. 남은 회차 ${rows[0].n}개`);
    await q.query("UPDATE settings SET final_locked_at = now(), signup_open = false WHERE id = 1", []);
    await audit(q, "final.lock", {});
  });
}

export async function unlockFinal(db: Db): Promise<void> {
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (!s.final_locked_at) throw conflict("최종 확정 상태가 아닙니다.");
    const d = await q.query("SELECT 1 FROM award_decision", []);
    if (d.rows.length) throw conflict("보상이 이미 결정되었습니다. 먼저 보상 결정을 취소하세요.");
    await q.query("UPDATE settings SET final_locked_at = NULL WHERE id = 1", []);
    await audit(q, "final.unlock", {});
  });
}

// ---------------------------------------------------------------- 현장 확인

export interface VerificationTarget {
  participant_id: number;
  public_no: number;
  bracelet_code: string;
  telegram: string;
  wallet: string;
  score: number;
  rank: number | null;
  role: FinalRole;
  verified_at: Date | null;
  telegram_checked: boolean | null;
  wallet_checked: boolean | null;
  note: string | null;
}

/** 현장 확인 대상(1위 후보 + 예비 후보) 목록 */
export async function verificationList(q: Queryable): Promise<{ settings: Settings; groups: number[]; targets: VerificationTarget[] }> {
  const s = await getSettings(q);
  const board = await leaderboard(q);
  const groups = scoreGroups(board);
  const targetRows = board.filter((r) => roleFor(r.score, groups, s) !== null);
  const targets = await attachDetails(q, targetRows, s, groups);
  return { settings: s, groups, targets };
}

async function attachDetails(q: Queryable, rows: LeaderRow[], s: Settings, groups: number[]): Promise<VerificationTarget[]> {
  if (rows.length === 0) return [];
  const { rows: details } = await q.query<{
    id: number;
    bracelet_code: string;
    telegram: string;
    wallet: string;
    verified_at: Date | null;
    telegram_checked: boolean | null;
    wallet_checked: boolean | null;
    note: string | null;
  }>(
    `SELECT p.id, p.bracelet_code, p.telegram, p.wallet, v.verified_at, v.telegram_checked, v.wallet_checked, v.note
       FROM participants p LEFT JOIN verifications v ON v.participant_id = p.id
      WHERE p.id = ANY($1::int[])`,
    [rows.map((r) => r.participant_id)],
  );
  const byId = new Map(details.map((d) => [d.id, d]));
  return rows.map((r) => {
    const d = byId.get(r.participant_id)!;
    return {
      participant_id: r.participant_id,
      public_no: r.public_no,
      bracelet_code: d.bracelet_code,
      telegram: d.telegram,
      wallet: d.wallet,
      score: r.score,
      rank: r.rank,
      role: roleFor(r.score, groups, s),
      verified_at: d.verified_at,
      telegram_checked: d.telegram_checked,
      wallet_checked: d.wallet_checked,
      note: d.note,
    };
  });
}

/** 운영 데스크: 실물 팔찌 번호로 참가자 조회 */
export async function lookupByBracelet(q: Queryable, codeRaw: string): Promise<VerificationTarget> {
  const code = normalizeCode(codeRaw ?? "");
  const { rows } = await q.query<{ id: number; public_no: number }>(
    "SELECT id, public_no FROM participants WHERE bracelet_code = $1",
    [code],
  );
  if (!rows[0]) throw notFound("해당 팔찌로 가입한 참가자가 없습니다.");
  const s = await getSettings(q);
  const board = await leaderboard(q);
  const groups = scoreGroups(board);
  const row = board.find((r) => r.participant_id === rows[0].id) ?? {
    participant_id: rows[0].id,
    public_no: rows[0].public_no,
    score: 0,
    rank: null as unknown as number,
    tied: false,
  };
  const [t] = await attachDetails(q, [row], s, groups);
  return { ...t, rank: row.rank ?? null, role: s.final_locked_at ? t.role : null };
}

export async function verifyParticipant(
  db: Db,
  codeRaw: string,
  input: { telegramChecked: boolean; walletChecked: boolean; note?: string },
): Promise<void> {
  if (!input.telegramChecked || !input.walletChecked) {
    throw bad("텔레그램 계정 소유 확인과 지갑주소 재확인을 모두 마쳐야 현장 확인을 완료할 수 있습니다.");
  }
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (!s.final_locked_at) throw conflict("최종 결과가 확정된 뒤에 현장 확인을 할 수 있습니다.");
    const { rows: nowRows } = await q.query<{ past: boolean }>("SELECT ($1::timestamptz < now()) AS past", [s.verify_deadline]);
    if (s.verify_deadline && nowRows[0].past) throw conflict("현장 확인 마감 시각이 지났습니다.");
    const decided = await q.query("SELECT 1 FROM award_decision", []);
    if (decided.rows.length) throw conflict("보상이 이미 결정되었습니다.");

    // 참가자 행을 잠가 지갑 수정(updateProfile)과 직렬화한 뒤, 잠근 상태의 값을 스냅샷으로 저장한다.
    await q.query("SELECT 1 FROM participants WHERE bracelet_code = $1 FOR UPDATE", [normalizeCode(codeRaw ?? "")]);
    const t = await lookupByBracelet(q, codeRaw);
    if (!t.role) throw conflict("이 참가자는 1위 후보나 예비 후보가 아닙니다.");
    await q.query(
      `INSERT INTO verifications (participant_id, telegram_checked, wallet_checked, telegram, wallet, note) VALUES ($1, true, true, $2, $3, $4)
       ON CONFLICT (participant_id) DO UPDATE
         SET telegram_checked = true, wallet_checked = true, telegram = $2, wallet = $3, note = $4, verified_at = now()`,
      [t.participant_id, t.telegram, t.wallet, input.note ?? null],
    );
    await audit(q, "verify.confirm", { publicNo: t.public_no, role: t.role, note: input.note });
  });
}

export async function unverifyParticipant(db: Db, codeRaw: string): Promise<void> {
  await db.tx(async (q) => {
    const decided = await q.query("SELECT 1 FROM award_decision", []);
    if (decided.rows.length) throw conflict("보상이 이미 결정되어 취소할 수 없습니다.");
    const t = await lookupByBracelet(q, codeRaw);
    await q.query("DELETE FROM verifications WHERE participant_id = $1", [t.participant_id]);
    await audit(q, "verify.revoke", { publicNo: t.public_no });
  });
}

// ---------------------------------------------------------------- 보상 결정

/**
 * 공개 검증 가능한 추첨: 각 참가자의 sha256(seed + ":" + 참가번호) 값을 오름차순 정렬해 앞에서 k명.
 * seed는 사전에 공지한 공개 난수(예: 특정 블록 해시)를 쓰면 누구나 같은 결과를 재현할 수 있다.
 */
export function drawWinners(seed: string, publicNos: number[], k: number): number[] {
  return publicNos
    .map((no) => ({ no, h: createHash("sha256").update(`${seed}:${no}`).digest("hex") }))
    .sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : a.no - b.no))
    .slice(0, k)
    .map((x) => x.no);
}

export interface DecisionResult {
  groupScore: number | null;
  winners: number[]; // public_no
  amountEach: string | null;
  remainder: string | null;
  drawSeed: string | null;
  note: string;
}

export async function decideAwards(db: Db, opts: { seed?: string; force?: boolean } = {}): Promise<DecisionResult> {
  return db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (!s.final_locked_at) throw conflict("최종 결과를 먼저 확정하세요.");
    const existing = await q.query("SELECT 1 FROM award_decision", []);
    if (existing.rows.length) throw conflict("이미 보상이 결정되었습니다.");
    if (s.verify_deadline && !opts.force) {
      const { rows } = await q.query<{ before: boolean }>("SELECT now() < $1::timestamptz AS before", [s.verify_deadline]);
      if (rows[0].before) throw new AppError(409, "현장 확인 마감 전입니다. 마감 후 결정하거나 '마감 전 강제 결정'을 선택하세요.");
    }
    if (!s.total_amount) throw conflict("총 지급 수량이 설정되지 않았습니다.");

    const { groups, targets } = await verificationList(q);
    const consider = s.succession_enabled ? groups.slice(0, 1 + s.standby_groups) : groups.slice(0, 1);

    let groupScore: number | null = null;
    let pool: VerificationTarget[] = [];
    for (const g of consider) {
      const verified = targets.filter((t) => t.score === g && t.verified_at);
      if (verified.length) {
        groupScore = g;
        pool = verified;
        break;
      }
    }

    let winners: number[] = [];
    let drawId: number | null = null;
    let seed: string | null = null;
    let note: string;
    if (pool.length === 0) {
      note = consider.length === 0 ? "1점 이상 득점자가 없어 당첨자가 없습니다." : "현장 확인을 마친 대상자가 없어 당첨자가 없습니다.";
    } else if (pool.length <= s.max_winners) {
      winners = pool.map((t) => t.public_no).sort((a, b) => a - b);
      note = `${groupScore}점 그룹 현장 확인 ${pool.length}명 전원 당첨 (균등 분배)`;
    } else {
      seed = opts.seed?.trim() || randomBytes(32).toString("hex");
      const eligible = pool.map((t) => t.public_no).sort((a, b) => a - b);
      winners = drawWinners(seed, eligible, s.max_winners);
      const { rows } = await q.query<{ id: number }>(
        "INSERT INTO draws (seed, group_score, eligible, winners) VALUES ($1, $2, $3, $4) RETURNING id",
        [seed, groupScore, eligible, winners],
      );
      drawId = rows[0].id;
      note = `${groupScore}점 그룹 현장 확인 ${pool.length}명 중 ${s.max_winners}명 추첨 (균등 분배)`;
    }
    if (groupScore !== null && groupScore !== consider[0]) note += " · 차순위 승계";

    let amountEach: string | null = null;
    let remainder: string | null = null;
    if (winners.length) {
      ({ each: amountEach, remainder } = splitAmount(s.total_amount, winners.length, s.amount_decimals));
      const idByNo = new Map(pool.map((t) => [t.public_no, t.participant_id]));
      for (const no of winners) {
        await q.query(
          `INSERT INTO awards (participant_id, telegram, wallet, amount)
           SELECT participant_id, telegram, wallet, $2 FROM verifications WHERE participant_id = $1`,
          [idByNo.get(no), amountEach],
        );
      }
    }
    await q.query(
      `INSERT INTO award_decision (id, group_score, winner_count, amount_each, remainder, draw_id, note)
       VALUES (1, $1, $2, $3, $4, $5, $6)`,
      [groupScore, winners.length, amountEach, remainder, drawId, note],
    );
    await audit(q, "award.decide", { groupScore, winners, amountEach, remainder, seed, note, forced: !!opts.force });
    return { groupScore, winners, amountEach, remainder, drawSeed: seed, note };
  });
}

export async function resetAwards(db: Db, reason: string): Promise<void> {
  if (!reason?.trim()) throw bad("보상 결정 취소 사유를 입력하세요.");
  await db.tx(async (q) => {
    const paid = await q.query("SELECT 1 FROM awards WHERE status = 'paid'", []);
    if (paid.rows.length) throw conflict("이미 지급 완료된 건이 있어 취소할 수 없습니다.");
    await q.query("DELETE FROM awards", []);
    await q.query("DELETE FROM award_decision", []);
    await audit(q, "award.reset", { reason });
  });
}

export interface AwardRow {
  id: number;
  public_no: number;
  telegram: string;
  wallet: string;
  amount: string;
  status: "pending" | "paid";
  tx_hash: string | null;
  paid_at: Date | null;
}

export async function listAwards(q: Queryable) {
  const { rows: decision } = await q.query<{
    group_score: number | null;
    winner_count: number;
    amount_each: string | null;
    remainder: string | null;
    note: string;
    decided_at: Date;
    seed: string | null;
    eligible: number[] | null;
    draw_winners: number[] | null;
  }>(
    `SELECT d.group_score, d.winner_count, d.amount_each::text, d.remainder::text, d.note, d.decided_at,
            dr.seed, dr.eligible, dr.winners AS draw_winners
       FROM award_decision d LEFT JOIN draws dr ON dr.id = d.draw_id`,
    [],
  );
  const { rows: awards } = await q.query<AwardRow>(
    `SELECT a.id, p.public_no, a.telegram, a.wallet, a.amount::text AS amount, a.status, a.tx_hash, a.paid_at
       FROM awards a JOIN participants p ON p.id = a.participant_id ORDER BY p.public_no`,
    [],
  );
  // 결정 취소 후 재추첨한 이력까지 모두 공개해 "원하는 결과가 나올 때까지 재추첨"을 감출 수 없게 한다.
  const { rows: draws } = await q.query<{ id: number; seed: string; group_score: number; eligible: number[]; winners: number[]; created_at: Date }>(
    "SELECT id, seed, group_score, eligible, winners, created_at FROM draws ORDER BY id",
    [],
  );
  const d = decision[0];
  return {
    decision: d
      ? {
          ...d,
          amount_each: d.amount_each && trimDecimal(d.amount_each),
          remainder: d.remainder && trimDecimal(d.remainder),
        }
      : null,
    awards: awards.map((a) => ({ ...a, amount: trimDecimal(a.amount) })),
    draws,
  };
}

export async function markPaid(db: Db, awardId: number, txHash: string): Promise<void> {
  const tx = txHash?.trim();
  if (!tx) throw bad("거래 해시를 입력하세요.");
  await db.tx(async (q) => {
    const { rows } = await q.query<{ public_no: number }>(
      `UPDATE awards a SET status = 'paid', tx_hash = $2, paid_at = now()
         FROM participants p WHERE a.id = $1 AND p.id = a.participant_id RETURNING p.public_no`,
      [awardId, tx],
    );
    if (!rows[0]) throw notFound("지급 건을 찾을 수 없습니다.");
    await audit(q, "award.paid", { awardId, publicNo: rows[0].public_no, txHash: tx });
  });
}

export async function markUnpaid(db: Db, awardId: number): Promise<void> {
  await db.tx(async (q) => {
    const r = await q.query("UPDATE awards SET status = 'pending', tx_hash = NULL, paid_at = NULL WHERE id = $1", [awardId]);
    if (!r.rowCount) throw notFound("지급 건을 찾을 수 없습니다.");
    await audit(q, "award.unpaid", { awardId });
  });
}

export function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
  // 스프레드시트 수식 주입 방지
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function awardsCsv(q: Queryable): Promise<string> {
  const s = await getSettings(q);
  const { awards } = await listAwards(q);
  const header = ["참가번호", "텔레그램 핸들(@ 생략)", "지갑주소", "네트워크", "토큰", "배정수량", "지급상태", "거래해시", "지급시각"];
  const lines = awards.map((a) =>
    [a.public_no, a.telegram, a.wallet, s.network_label ?? s.network_type, s.token_symbol, a.amount, a.status, a.tx_hash, a.paid_at]
      .map(csvEscape)
      .join(","),
  );
  return "﻿" + [header.join(","), ...lines].join("\n");
}
