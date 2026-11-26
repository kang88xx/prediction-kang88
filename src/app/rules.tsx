import { fmtTime } from "@/lib/format";

export interface PublicSettings {
  eventName: string;
  networkType: string | null;
  networkLabel: string | null;
  tokenSymbol: string | null;
  totalAmount: string | null;
  maxWinners: number;
  successionEnabled: boolean;
  standbyGroups: number;
  verifyLocation: string | null;
  verifyDeadline: string | null;
  signupOpen: boolean;
  rulesLocked: boolean;
  finalLocked: boolean;
}

export interface RoundInfo {
  id: number;
  title: string;
  dayLabel: string;
  points: number;
  candidateCount?: number;
  candidates?: unknown[];
}

export function Rules({ s, rounds }: { s: PublicSettings; rounds: RoundInfo[] }) {
  const max = rounds.reduce((a, r) => a + r.points, 0);
  const tbd = "추후 공지";
  return (
    <ul className="rules small">
      <li>
        예측은 총 {rounds.length}회입니다.{" "}
        {rounds.map((r) => `${r.title}(${r.dayLabel}) ${r.candidateCount ?? r.candidates?.length ?? "-"}명 중 1명 · 적중 ${r.points}점`).join(", ")}. 최고 {max}점.
      </li>
      <li>각 회차 예측은 해당 대회가 시작되면 즉시 마감됩니다. 마감 전까지는 선택을 바꿀 수 있고, 서버에 마지막으로 저장된 선택이 최종 예측입니다.</li>
      <li>마감 판정은 서버 시각 기준입니다. 마감 직전에는 현장 통신이 혼잡할 수 있으니 미리 제출하세요.</li>
      <li>공식 우승자를 맞히면 해당 회차 점수 전부, 오답·미참여는 0점입니다. 공동 우승이면 공동 우승자 중 한 명을 고른 사람 모두가 점수를 받습니다.</li>
      <li>대회가 취소된 회차는 전원 0점 처리합니다. 공식 우승자는 주최 측 공식 발표 기준입니다.</li>
      <li>결과가 확정된 회차 점수만 합산하며, 동점자는 같은 순위입니다. 1위는 1점 이상인 경우에만 인정합니다.</li>
      <li>
        보상: 총 <b>{s.totalAmount ?? tbd} {s.tokenSymbol ?? ""}</b> ({s.networkLabel ?? s.networkType ?? tbd}). 최종 1위 중 현장 확인을 마친 사람에게 균등 분배하며,
        확인된 1위가 <b>{s.maxWinners}명을 넘으면 {s.maxWinners}명을 무작위 추첨</b>해 균등 분배합니다. 추첨 시드는 공개되어 누구나 결과를 재현할 수 있습니다.
      </li>
      <li>
        현장 확인: {s.verifyLocation ?? tbd} · {s.verifyDeadline ? `${fmtTime(s.verifyDeadline)}까지` : `마감 시각 ${tbd}`}. 실물 팔찌, 등록한 텔레그램 계정, 지갑주소를 확인합니다.
        실물 팔찌가 없으면 현장 확인을 받을 수 없습니다.
      </li>
      <li>
        {s.successionEnabled
          ? `차순위 승계: 1위 전원이 현장 확인 마감까지 확인하지 않으면 다음 점수 그룹(최대 ${s.standbyGroups}개 그룹)의 확인자에게 승계합니다. 예비 후보도 같은 마감 시각까지 확인을 받아야 합니다.`
          : "차순위 승계 없음: 1위 전원이 현장 확인 마감까지 확인하지 않으면 보상을 지급하지 않습니다."}
      </li>
      <li>1인 1팔찌, 1지갑만 참여할 수 있습니다. 토큰은 행사 종료 후 주최 측이 등록 지갑으로 송금합니다.</li>
      <li>개인정보: 텔레그램 핸들과 지갑주소는 당첨 확인과 토큰 지급에만 쓰며, 지급 완료 후 파기합니다. 순위표에는 참가번호만 공개됩니다.</li>
    </ul>
  );
}
