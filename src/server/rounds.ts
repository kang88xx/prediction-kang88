import type { Db, Queryable } from "./db";
import { AppError, audit, bad, conflict, getSettings, notFound } from "./common";
import { parseAmount } from "@/lib/validation";

export type RoundStatus = "draft" | "open" | "closed" | "resulted" | "cancelled";
/** 화면에 보이는 실제 상태. 예약 시각(opens_at/closes_at)까지 반영한다. */
export type Phase = "draft" | "scheduled" | "open" | "closed" | "resulted" | "cancelled";

export interface RoundRow {
  id: number;
  title: string;
  day_label: string;
  points: number;
  candidate_count: number;
  status: RoundStatus;
  opens_at: Date | null;
  closes_at: Date | null;
  opened_at: Date | null;
  closed_at: Date | null;
  resulted_at: Date | null;
}

export interface Candidate {
  id: number;
  round_id: number;
  name: string;
  display_order: number;
  withdrawn: boolean;
}

export interface RoundView extends RoundRow {
  phase: Phase;
  candidates: Candidate[];
  winner_ids: number[];
}

export function phaseOf(r: Pick<RoundRow, "status" | "opens_at" | "closes_at">, now: Date): Phase {
  if (r.status !== "open") return r.status;
  if (r.opens_at && now < new Date(r.opens_at)) return "scheduled";
  if (r.closes_at && now >= new Date(r.closes_at)) return "closed";
  return "open";
}

export async function listRounds(q: Queryable): Promise<{ now: Date; rounds: RoundView[] }> {
  const [{ rows: rounds }, { rows: cands }, { rows: winners }, { rows: nowRows }] = await Promise.all([
    q.query<RoundRow>("SELECT * FROM rounds ORDER BY id", []),
    q.query<Candidate>("SELECT * FROM candidates ORDER BY round_id, display_order, id", []),
    q.query<{ round_id: number; candidate_id: number }>("SELECT round_id, candidate_id FROM round_winners", []),
    q.query<{ now: Date }>("SELECT now() AS now", []),
  ]);
  const now = new Date(nowRows[0].now);
  return {
    now,
    rounds: rounds.map((r) => ({
      ...r,
      phase: phaseOf(r, now),
      candidates: cands.filter((c) => c.round_id === r.id),
      winner_ids: winners.filter((w) => w.round_id === r.id).map((w) => w.candidate_id),
    })),
  };
}

async function lockRound(q: Queryable, id: number): Promise<RoundRow & { now: Date }> {
  const { rows } = await q.query<RoundRow & { now: Date }>("SELECT *, now() AS now FROM rounds WHERE id = $1 FOR UPDATE", [id]);
  if (!rows[0]) throw notFound("회차를 찾을 수 없습니다.");
  return rows[0];
}

// ---------------------------------------------------------------- 참가자 예측

/**
 * 예측 저장(신규 또는 변경). 마감 판정은 DB 시각 기준이며, 회차 행에 FOR SHARE를 걸어
 * 운영자의 마감 처리와 동시에 들어온 제출이 마감 이후에 커밋되지 않게 한다.
 */
export async function submitPrediction(
  db: Db,
  participantId: number,
  roundId: number,
  candidateId: number,
): Promise<{ savedAt: Date }> {
  const { rows } = await db.query<{ updated_at: Date }>(
    `INSERT INTO predictions (participant_id, round_id, candidate_id)
     SELECT $1, r.id, c.id
       FROM rounds r
       JOIN candidates c ON c.round_id = r.id AND c.id = $3 AND NOT c.withdrawn
      WHERE r.id = $2
        AND r.status = 'open'
        AND (r.opens_at IS NULL OR r.opens_at <= now())
        AND (r.closes_at IS NULL OR now() < r.closes_at)
      FOR SHARE OF r, c
     ON CONFLICT (participant_id, round_id)
     DO UPDATE SET candidate_id = EXCLUDED.candidate_id, updated_at = now()
     RETURNING updated_at`,
    [participantId, roundId, candidateId],
  );
  if (rows[0]) return { savedAt: rows[0].updated_at };

  // 저장되지 않은 이유를 찾아 안내한다.
  const { rounds, now } = await listRounds(db);
  const r = rounds.find((x) => x.id === roundId);
  if (!r) throw notFound("회차를 찾을 수 없습니다.");
  if (r.phase === "scheduled") throw new AppError(403, "아직 예측이 시작되지 않았습니다.");
  if (r.phase !== "open") throw new AppError(403, `예측이 마감되었습니다. (서버 시각 ${now.toISOString()})`);
  const c = r.candidates.find((x) => x.id === candidateId);
  if (!c) throw bad("이 회차의 후보가 아닙니다.");
  if (c.withdrawn) throw bad("기권한 후보는 선택할 수 없습니다. 다른 후보를 선택하세요.");
  throw new AppError(409, "예측을 저장하지 못했습니다. 다시 시도하세요.");
}

// ---------------------------------------------------------------- 운영자: 회차 관리

export interface RoundUpdate {
  title?: string;
  dayLabel?: string;
  opensAt?: string | null;
  closesAt?: string | null;
  candidates?: string[];
}

function parseTime(v: string | null | undefined, label: string): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw bad(`${label} 형식이 올바르지 않습니다.`);
  return d;
}

export async function updateRound(db: Db, id: number, u: RoundUpdate): Promise<void> {
  await db.tx(async (q) => {
    const r = await lockRound(q, id);
    if (r.status === "resulted" || r.status === "cancelled") {
      if (u.candidates || u.opensAt !== undefined || u.closesAt !== undefined) {
        throw conflict("결과가 확정되었거나 취소된 회차는 후보·시각을 수정할 수 없습니다.");
      }
    }
    if (u.title !== undefined) {
      if (!u.title.trim()) throw bad("회차 이름을 입력하세요.");
      await q.query("UPDATE rounds SET title = $2 WHERE id = $1", [id, u.title.trim()]);
    }
    if (u.dayLabel !== undefined) await q.query("UPDATE rounds SET day_label = $2 WHERE id = $1", [id, u.dayLabel.trim()]);

    if (u.opensAt !== undefined || u.closesAt !== undefined) {
      const opensAt = u.opensAt !== undefined ? parseTime(u.opensAt, "시작 시각") : r.opens_at;
      const closesAt = u.closesAt !== undefined ? parseTime(u.closesAt, "마감 시각") : r.closes_at;
      if (opensAt && closesAt && closesAt <= opensAt) throw bad("마감 시각은 시작 시각보다 뒤여야 합니다.");
      await q.query("UPDATE rounds SET opens_at = $2, closes_at = $3 WHERE id = $1", [id, opensAt, closesAt]);
    }

    if (u.candidates !== undefined) {
      if (!Array.isArray(u.candidates) || u.candidates.some((n) => typeof n !== "string")) throw bad("후보 명단 형식이 올바르지 않습니다.");
      if (r.status !== "draft") throw conflict("후보 명단은 회차를 열기 전에만 바꿀 수 있습니다. (열린 뒤에는 기권 처리만 가능)");
      const names = u.candidates.map((n) => n.trim()).filter(Boolean);
      if (names.length > r.candidate_count) throw bad(`이 회차의 후보는 ${r.candidate_count}명이어야 합니다.`);
      if (new Set(names).size !== names.length) throw bad("후보 이름이 중복되었습니다.");
      await q.query("DELETE FROM candidates WHERE round_id = $1", [id]);
      for (let i = 0; i < names.length; i++) {
        await q.query("INSERT INTO candidates (round_id, name, display_order) VALUES ($1, $2, $3)", [id, names[i], i + 1]);
      }
    }
    await q.query("UPDATE rounds SET updated_at = now() WHERE id = $1", [id]);
    await audit(q, "round.update", { roundId: id, ...u });
  });
}

/** 회차 열기 (처음 열기 또는 마감 후 재개). 처음 회차를 열면 보상 규칙이 잠긴다. */
export async function openRound(db: Db, id: number): Promise<void> {
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (s.final_locked_at) throw conflict("최종 결과가 확정되어 회차를 열 수 없습니다.");
    const r = await lockRound(q, id);
    if (r.status === "open" && phaseOf(r, r.now) !== "closed") throw conflict("이미 열려 있는 회차입니다.");
    if (!["draft", "closed", "open"].includes(r.status)) throw conflict("결과가 확정되었거나 취소된 회차는 다시 열 수 없습니다.");

    if (r.status === "draft") {
      const { rows } = await q.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM candidates WHERE round_id = $1 AND NOT withdrawn",
        [id],
      );
      if (rows[0].n !== r.candidate_count) {
        throw conflict(`후보가 정확히 ${r.candidate_count}명 등록되어야 회차를 열 수 있습니다. (현재 ${rows[0].n}명)`);
      }
    }
    const missing = [
      !s.network_type && "지급 네트워크",
      !s.token_symbol && "토큰",
      !(s.total_amount && (parseAmount(s.total_amount, s.amount_decimals) ?? 0n) > 0n) && "총 지급 수량",
    ].filter(Boolean);
    if (missing.length) throw conflict(`예측을 받기 전에 보상 규칙을 정해야 합니다: ${missing.join(", ")}`);

    await q.query(
      `UPDATE rounds SET status = 'open', opened_at = COALESCE(opened_at, now()), closed_at = NULL,
              closes_at = CASE WHEN closes_at <= now() THEN NULL ELSE closes_at END, updated_at = now()
        WHERE id = $1`,
      [id],
    );
    await q.query("UPDATE settings SET rules_locked_at = COALESCE(rules_locked_at, now()) WHERE id = 1", []);
    await audit(q, r.status === "draft" ? "round.open" : "round.reopen", { roundId: id });
  });
}

/** 즉시 마감 (대회 시작 시 운영자가 누른다). */
export async function closeRound(db: Db, id: number): Promise<void> {
  await db.tx(async (q) => {
    const r = await lockRound(q, id);
    if (r.status !== "open") throw conflict("열려 있는 회차만 마감할 수 있습니다.");
    await q.query(
      `UPDATE rounds SET status = 'closed',
              -- clock_timestamp(): 잠금을 얻은 실제 시각. 이보다 늦게 저장된 예측은 존재할 수 없다.
              closed_at = CASE WHEN closes_at IS NOT NULL AND closes_at <= now() THEN closes_at ELSE clock_timestamp() END,
              updated_at = now()
        WHERE id = $1`,
      [id],
    );
    await audit(q, "round.close", { roundId: id });
  });
}

export async function setCandidateWithdrawn(db: Db, candidateId: number, withdrawn: boolean): Promise<void> {
  await db.tx(async (q) => {
    const { rows } = await q.query<{ round_id: number; status: RoundStatus; name: string }>(
      "SELECT c.round_id, r.status, c.name FROM candidates c JOIN rounds r ON r.id = c.round_id WHERE c.id = $1 FOR UPDATE OF r",
      [candidateId],
    );
    if (!rows[0]) throw notFound("후보를 찾을 수 없습니다.");
    if (rows[0].status === "resulted" || rows[0].status === "cancelled") throw conflict("결과가 확정된 회차입니다.");
    await q.query("UPDATE candidates SET withdrawn = $2 WHERE id = $1", [candidateId, withdrawn]);
    await audit(q, withdrawn ? "candidate.withdraw" : "candidate.restore", { roundId: rows[0].round_id, name: rows[0].name });
  });
}

/** 공식 우승자 등록 또는 정정. 점수는 저장하지 않고 매번 계산하므로 정정해도 중복 가산이 없다. */
export async function setResult(db: Db, id: number, winnerIds: number[], reason?: string): Promise<void> {
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (s.final_locked_at) throw conflict("최종 결과가 확정되어 정정할 수 없습니다. 먼저 최종 확정을 해제하세요.");
    const r = await lockRound(q, id);
    const phase = phaseOf(r, r.now);
    if (!["closed", "resulted"].includes(phase)) throw conflict("예측이 마감된 회차에만 결과를 등록할 수 있습니다.");

    const ids = [...new Set(winnerIds.map(Number))];
    if (ids.length === 0) throw bad("공식 우승자를 1명 이상 선택하세요. (공동 우승이면 모두 선택)");
    const { rows: valid } = await q.query<{ id: number }>(
      "SELECT id FROM candidates WHERE round_id = $1 AND id = ANY($2::int[]) AND NOT withdrawn",
      [id, ids],
    );
    if (valid.length !== ids.length) throw bad("이 회차의 (기권하지 않은) 후보만 우승자로 지정할 수 있습니다.");

    const isCorrection = r.status === "resulted";
    if (isCorrection && !reason?.trim()) throw bad("결과 정정 사유를 입력하세요.");
    const { rows: before } = await q.query<{ candidate_id: number }>(
      "SELECT candidate_id FROM round_winners WHERE round_id = $1 ORDER BY candidate_id",
      [id],
    );

    await q.query("DELETE FROM round_winners WHERE round_id = $1", [id]);
    for (const cid of ids) await q.query("INSERT INTO round_winners (round_id, candidate_id) VALUES ($1, $2)", [id, cid]);
    await q.query(
      `UPDATE rounds SET status = 'resulted', resulted_at = now(), updated_at = now(),
              closed_at = COALESCE(closed_at, LEAST(now(), closes_at)) WHERE id = $1`,
      [id],
    );
    await q.query(
      "INSERT INTO result_history (round_id, action, before_ids, after_ids, reason) VALUES ($1, $2, $3, $4, $5)",
      [id, isCorrection ? "correct" : "set", before.map((b) => b.candidate_id), ids.sort((a, b) => a - b), reason ?? null],
    );
    await audit(q, isCorrection ? "result.correct" : "result.set", { roundId: id, winners: ids, reason });
  });
}

/** 회차 취소(대회 무산 등). 해당 회차는 전원 0점. */
export async function cancelRound(db: Db, id: number, reason: string): Promise<void> {
  if (!reason?.trim()) throw bad("취소 사유를 입력하세요.");
  await db.tx(async (q) => {
    const s = await getSettings(q, true);
    if (s.final_locked_at) throw conflict("최종 결과가 확정되어 취소할 수 없습니다.");
    const r = await lockRound(q, id);
    if (r.status === "cancelled") throw conflict("이미 취소된 회차입니다.");
    const { rows: before } = await q.query<{ candidate_id: number }>(
      "SELECT candidate_id FROM round_winners WHERE round_id = $1",
      [id],
    );
    await q.query("DELETE FROM round_winners WHERE round_id = $1", [id]);
    await q.query(
      `UPDATE rounds SET status = 'cancelled', closed_at = COALESCE(closed_at, now()), updated_at = now() WHERE id = $1`,
      [id],
    );
    await q.query("INSERT INTO result_history (round_id, action, before_ids, reason) VALUES ($1, 'cancel', $2, $3)", [
      id,
      before.map((b) => b.candidate_id),
      reason,
    ]);
    await audit(q, "round.cancel", { roundId: id, reason });
  });
}
