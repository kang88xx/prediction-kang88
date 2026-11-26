import type { Queryable } from "./db";
import { getSettings, type Settings } from "./common";
import { listRounds, type Phase } from "./rounds";
import { leaderboard, scoreGroups, type LeaderRow } from "./scoring";
import { listAwards, roleFor, type FinalRole } from "./final";

/** 참가자에게 공개해도 되는 설정 */
export function publicSettings(s: Settings) {
  return {
    eventName: s.event_name,
    networkType: s.network_type,
    networkLabel: s.network_label,
    tokenSymbol: s.token_symbol,
    totalAmount: s.total_amount,
    maxWinners: s.max_winners,
    successionEnabled: s.succession_enabled,
    standbyGroups: s.standby_groups,
    verifyLocation: s.verify_location,
    verifyDeadline: s.verify_deadline,
    signupOpen: s.signup_open,
    rulesLocked: !!s.rules_locked_at,
    finalLocked: !!s.final_locked_at,
  };
}

export type Outcome = "waiting" | "hit" | "miss" | "none" | "cancelled" | null;

export interface MyRound {
  id: number;
  title: string;
  dayLabel: string;
  points: number;
  phase: Phase;
  opensAt: Date | null;
  closesAt: Date | null;
  closedAt: Date | null;
  candidates: { id: number; name: string; withdrawn: boolean }[];
  winnerIds: number[];
  myPick: number | null;
  myPickAt: Date | null;
  /** waiting: 결과 대기, none: 미참여, null: 아직 진행 중 */
  outcome: Outcome;
  earned: number | null;
}

export type FinalStatus =
  | null
  | {
      role: FinalRole;
      verified: boolean;
      result: "won" | "not_drawn" | "not_succeeded" | "unverified" | "none" | null;
      amount: string | null;
      payStatus: "pending" | "paid" | null;
      txHash: string | null;
      decisionNote: string | null;
      drawSeed: string | null;
    };

export async function buildMe(q: Queryable, participantId: number) {
  const s = await getSettings(q);
  const { now, rounds } = await listRounds(q);
  const board = await leaderboard(q);
  const { rows: preds } = await q.query<{ round_id: number; candidate_id: number; updated_at: Date }>(
    "SELECT round_id, candidate_id, updated_at FROM predictions WHERE participant_id = $1",
    [participantId],
  );
  const { rows: pRows } = await q.query<{ public_no: number; telegram: string; wallet: string; verified_at: Date | null }>(
    `SELECT p.public_no, p.telegram, p.wallet, v.verified_at
       FROM participants p LEFT JOIN verifications v ON v.participant_id = p.id WHERE p.id = $1`,
    [participantId],
  );
  const me = pRows[0];

  const myRounds: MyRound[] = rounds.map((r) => {
    const pred = preds.find((p) => p.round_id === r.id);
    let outcome: Outcome = null;
    let earned: number | null = null;
    if (r.phase === "cancelled") {
      outcome = "cancelled";
      earned = 0;
    } else if (r.phase === "resulted") {
      if (!pred) outcome = "none";
      else outcome = r.winner_ids.includes(pred.candidate_id) ? "hit" : "miss";
      earned = outcome === "hit" ? r.points : 0;
    } else if (r.phase === "closed") {
      outcome = pred ? "waiting" : "none";
    }
    return {
      id: r.id,
      title: r.title,
      dayLabel: r.day_label,
      points: r.points,
      phase: r.phase,
      opensAt: r.opens_at,
      closesAt: r.closes_at,
      closedAt: r.closed_at,
      candidates: r.candidates.map((c) => ({ id: c.id, name: c.name, withdrawn: c.withdrawn })),
      winnerIds: r.phase === "resulted" ? r.winner_ids : [],
      myPick: pred?.candidate_id ?? null,
      myPickAt: pred?.updated_at ?? null,
      outcome,
      earned,
    };
  });

  const mine = board.find((b) => b.participant_id === participantId);
  const resolved = rounds.filter((r) => r.status === "resulted" || r.status === "cancelled").length;
  const summary = {
    rank: mine?.rank ?? null,
    tied: mine?.tied ?? false,
    score: mine?.score ?? 0,
    resolvedRounds: resolved,
    totalRounds: rounds.length,
    rankedCount: board.length,
  };

  let final: FinalStatus = null;
  if (s.final_locked_at) {
    const groups = scoreGroups(board);
    const role = mine ? roleFor(mine.score, groups, s) : null;
    const { decision, awards } = await listAwards(q);
    const award = awards.find((a) => a.public_no === me.public_no);
    let result: NonNullable<FinalStatus>["result"] = null;
    if (decision) {
      if (award) result = "won";
      else if (!role) result = "none";
      else if (!me.verified_at) result = "unverified";
      else if (decision.group_score === mine?.score) result = "not_drawn";
      else result = "not_succeeded";
    }
    final = {
      role,
      verified: !!me.verified_at,
      result,
      amount: award?.amount ?? null,
      payStatus: award?.status ?? null,
      txHash: award?.tx_hash ?? null,
      decisionNote: decision?.note ?? null,
      drawSeed: decision?.seed ?? null,
    };
  }

  return {
    serverNow: now,
    settings: publicSettings(s),
    me: { publicNo: me.public_no, telegram: me.telegram, wallet: me.wallet, verified: !!me.verified_at },
    summary,
    rounds: myRounds,
    final,
  };
}

/** 공개 순위표: 상위 N명 + 내 주변. 개인정보(팔찌·텔레그램·지갑)는 포함하지 않는다. */
export function publicLeaderboard(board: LeaderRow[], participantId: number | null, top = 50, around = 3) {
  const idx = participantId ? board.findIndex((b) => b.participant_id === participantId) : -1;
  const pick = (r: LeaderRow, i: number) => ({ i, rank: r.rank, tied: r.tied, publicNo: r.public_no, score: r.score, me: i === idx });
  const topRows = board.slice(0, top).map(pick);
  const nearRows = idx >= top ? board.slice(Math.max(top, idx - around), idx + around + 1).map((r, k) => pick(r, Math.max(top, idx - around) + k)) : [];
  return { total: board.length, top: topRows, near: nearRows };
}
