export interface RankInfo {
  rank: number | null;
  tied: boolean;
  score: number;
  resolvedRounds: number;
  totalRounds: number;
}

/** 예: "공동 2위 · 50점 · 3/4회차 결과 확정" */
export function rankSummary(r: RankInfo): string {
  const rankText = r.rank === null ? "순위 없음" : `${r.tied ? "공동 " : ""}${r.rank}위`;
  return `${rankText} · ${r.score}점 · ${r.resolvedRounds}/${r.totalRounds}회차 결과 확정`;
}

export function rankLabel(rank: number, tied: boolean): string {
  return `${tied ? "공동 " : ""}${rank}위`;
}

const KST = "Asia/Seoul";

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: KST,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function fmtCountdown(ms: number): string {
  if (ms <= 0) return "마감";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}시간 ${m}분 남음` : m > 0 ? `${m}분 ${sec}초 남음` : `${sec}초 남음`;
}
