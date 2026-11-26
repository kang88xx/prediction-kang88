import type { Queryable } from "./db";

export interface LeaderRow {
  participant_id: number;
  public_no: number;
  score: number;
  rank: number;
  tied: boolean;
}

/**
 * 순위 계산. 결과가 확정된 회차의 점수만 합산하고, 동점은 같은 순위(1,1,3 방식).
 * 순위 대상은 한 번 이상 예측한 참가자다.
 */
export async function leaderboard(q: Queryable): Promise<LeaderRow[]> {
  const { rows } = await q.query<LeaderRow>(
    `WITH pool AS (
       SELECT p.id, p.public_no,
              COALESCE(SUM(CASE WHEN r.status = 'resulted' AND w.candidate_id IS NOT NULL THEN r.points ELSE 0 END), 0)::int AS score
         FROM participants p
         JOIN predictions pr ON pr.participant_id = p.id
         JOIN rounds r ON r.id = pr.round_id
         LEFT JOIN round_winners w ON w.round_id = pr.round_id AND w.candidate_id = pr.candidate_id
        GROUP BY p.id, p.public_no
     )
     SELECT id AS participant_id, public_no, score,
            RANK() OVER (ORDER BY score DESC)::int AS rank,
            (COUNT(*) OVER (PARTITION BY score) > 1) AS tied
       FROM pool
      ORDER BY score DESC, public_no`,
    [],
  );
  return rows;
}

export async function roundProgress(q: Queryable): Promise<{ resolved: number; total: number }> {
  const { rows } = await q.query<{ resolved: number; total: number }>(
    "SELECT count(*) FILTER (WHERE status IN ('resulted', 'cancelled'))::int AS resolved, count(*)::int AS total FROM rounds",
    [],
  );
  return rows[0];
}

/** 1점 이상인 점수를 높은 순으로 나열. [0]이 1위 그룹, [1]이 다음 순위 그룹. */
export function scoreGroups(board: LeaderRow[]): number[] {
  return [...new Set(board.filter((r) => r.score > 0).map((r) => r.score))].sort((a, b) => b - a);
}
