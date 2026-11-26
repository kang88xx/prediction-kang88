"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { fmtCountdown, fmtTime, rankLabel, rankSummary } from "@/lib/format";
import { isValidPin, NETWORK_TYPES, normalizeTelegram, validateWallet, type NetworkType } from "@/lib/validation";
import { Rules, type PublicSettings } from "./rules";

type Phase = "draft" | "scheduled" | "open" | "closed" | "resulted" | "cancelled";
type Outcome = "waiting" | "hit" | "miss" | "none" | "cancelled" | null;

interface MyRound {
  id: number;
  title: string;
  dayLabel: string;
  points: number;
  phase: Phase;
  opensAt: string | null;
  closesAt: string | null;
  closedAt: string | null;
  candidates: { id: number; name: string; withdrawn: boolean }[];
  winnerIds: number[];
  myPick: number | null;
  myPickAt: string | null;
  outcome: Outcome;
  earned: number | null;
}

interface MeData {
  serverNow: string;
  settings: PublicSettings;
  me: { publicNo: number; telegram: string; wallet: string; verified: boolean };
  summary: { rank: number | null; tied: boolean; score: number; resolvedRounds: number; totalRounds: number; rankedCount: number };
  rounds: MyRound[];
  final: null | {
    role: "candidate" | "standby" | null;
    verified: boolean;
    result: "won" | "not_drawn" | "not_succeeded" | "unverified" | "none" | null;
    amount: string | null;
    payStatus: "pending" | "paid" | null;
    txHash: string | null;
    decisionNote: string | null;
    drawSeed: string | null;
  };
}

interface PublicData {
  serverNow: string;
  settings: PublicSettings;
  rounds: { id: number; title: string; dayLabel: string; points: number; phase: Phase; candidateCount: number }[];
}

type Toast = { msg: string; error?: boolean } | null;

function useToast() {
  const [toast, setToast] = useState<Toast>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 3500);
  }, []);
  return { toast, show };
}

/** 서버 시각 기준 현재 시각 (1초마다 갱신) */
function useServerNow(offsetMs: number) {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    setNow(Date.now() + offsetMs);
    const t = setInterval(() => setNow(Date.now() + offsetMs), 1000);
    return () => clearInterval(t);
  }, [offsetMs]);
  return now;
}

export default function ParticipantApp() {
  const [me, setMe] = useState<MeData | null>(null);
  const [pub, setPub] = useState<PublicData | null>(null);
  const [offset, setOffset] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { toast, show } = useToast();

  const load = useCallback(async () => {
    const t0 = Date.now();
    try {
      const data = await api<MeData>("me");
      setOffset(new Date(data.serverNow).getTime() - (t0 + Date.now()) / 2);
      setMe(data);
      setLoadError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setMe(null);
        try {
          const p = await api<PublicData>("public");
          setOffset(new Date(p.serverNow).getTime() - (t0 + Date.now()) / 2);
          setPub(p);
          setLoadError(null);
        } catch (e2) {
          setLoadError((e2 as Error).message);
        }
      } else {
        setLoadError((e as Error).message);
      }
    }
  }, []);

  useEffect(() => {
    load();
    const tick = () => document.visibilityState === "visible" && load();
    const t = setInterval(tick, 15000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  return (
    <div className="app">
      {!me && !pub && (
        <div className="hero">
          <p className="muted">{loadError ?? "불러오는 중…"}</p>
          {loadError && (
            <button className="btn" onClick={load}>
              다시 시도
            </button>
          )}
        </div>
      )}
      {me ? (
        <Main data={me} offset={offset} reload={load} toast={show} />
      ) : pub ? (
        <AuthScreen pub={pub} onDone={load} toast={show} />
      ) : null}
      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.msg}</div>}
    </div>
  );
}

// ======================================================================= 가입 / 로그인

function AuthScreen({ pub, onDone, toast }: { pub: PublicData; onDone: () => void; toast: (m: string, e?: boolean) => void }) {
  const [tab, setTab] = useState<"signup" | "login">("signup");
  const s = pub.settings;
  return (
    <>
      <div className="hero">
        <h1>{s.eventName}</h1>
        <p className="muted">팔찌 번호로 가입하고, 회차마다 우승자를 예측하세요.</p>
      </div>
      <div className="tabs">
        <button className={tab === "signup" ? "active" : ""} onClick={() => setTab("signup")}>
          처음 참여 (가입)
        </button>
        <button className={tab === "login" ? "active" : ""} onClick={() => setTab("login")}>
          이어서 참여 (로그인)
        </button>
      </div>
      <div className="card">
        {tab === "signup" ? (
          <SignupForm pub={pub} onDone={onDone} toast={toast} toLogin={() => setTab("login")} />
        ) : (
          <LoginForm onDone={onDone} toast={toast} />
        )}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3>참가 규정</h3>
        <Rules s={s} rounds={pub.rounds} />
      </div>
    </>
  );
}

function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>팔찌 번호</span>
      <input
        className="input mono"
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        placeholder="예: AB3CD-EF4GH"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        required
      />
    </label>
  );
}

function PinInput({ label, value, onChange, autoComplete }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input num"
        type="password"
        inputMode="numeric"
        pattern="\d*"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
        autoComplete={autoComplete}
        required
      />
    </label>
  );
}

function WalletField({ networkType, networkLabel, value, onChange }: { networkType: string | null; networkLabel: string | null; value: string; onChange: (v: string) => void }) {
  const net = NETWORK_TYPES.find((n) => n.key === networkType);
  const check = networkType && value ? validateWallet(networkType as NetworkType, value) : null;
  return (
    <label className="field">
      <span>토큰 수령 지갑주소</span>
      <div className="netbox">
        지급 네트워크: <b>{networkLabel ?? net?.label ?? "미정"}</b>
        <div className="hint">이 네트워크에서 받을 수 있는 주소만 입력하세요. 거래소 입금 주소는 권장하지 않습니다.</div>
      </div>
      <input
        className="input mono"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
        placeholder={net?.hint}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        required
      />
      {check && !check.ok && <div className="err">{check.error}</div>}
      {check?.ok && <div className="hint" style={{ color: "var(--ok)" }}>주소 형식 확인됨</div>}
    </label>
  );
}

function SignupForm({ pub, onDone, toast, toLogin }: { pub: PublicData; onDone: () => void; toast: (m: string, e?: boolean) => void; toLogin: () => void }) {
  const s = pub.settings;
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [telegram, setTelegram] = useState("");
  const [wallet, setWallet] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!s.signupOpen || !s.networkType) {
    return <p className="muted">{s.finalLocked ? "이벤트가 종료되었습니다." : "아직 가입을 받지 않습니다. 현장 안내를 확인하세요."}</p>;
  }

  const tgOk = !telegram || normalizeTelegram(telegram) !== null;
  const walletOk = validateWallet(s.networkType as NetworkType, wallet).ok;
  const pinOk = isValidPin(pin) && pin === pin2;
  const canSubmit = code && pinOk && telegram && tgOk && walletOk && agree && !busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("auth/signup", { body: { code, pin, telegram, wallet, agree } });
      toast("가입 완료! 이제 예측에 참여하세요.");
      onDone();
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof ApiError && err.status === 409 && /이미 가입된/.test(err.message)) setTimeout(toLogin, 1200);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <CodeInput value={code} onChange={setCode} />
      <PinInput label="PIN 설정 (숫자 4~6자리)" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinInput label="PIN 확인" value={pin2} onChange={setPin2} autoComplete="new-password" />
      {pin2 && pin !== pin2 && <div className="err" style={{ marginTop: -8, marginBottom: 12 }}>PIN이 일치하지 않습니다.</div>}
      <p className="hint" style={{ marginTop: -6, marginBottom: 14 }}>
        다른 기기나 브라우저에서는 팔찌 번호와 PIN으로 이어서 참여합니다. PIN을 잊으면 운영 데스크에서 실물 팔찌를 확인한 뒤 재설정할 수 있습니다.
      </p>
      <label className="field">
        <span>텔레그램 핸들</span>
        <input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} placeholder="@username" autoCapitalize="off" autoCorrect="off" required />
        {!tgOk && <div className="err">영문으로 시작하는 5~32자(영문·숫자·_)여야 합니다.</div>}
        <div className="hint">당첨 시 현장에서 이 계정의 소유를 확인합니다.</div>
      </label>
      <WalletField networkType={s.networkType} networkLabel={s.networkLabel} value={wallet} onChange={setWallet} />
      <details className="small muted" style={{ marginBottom: 8 }}>
        <summary>참가 규정 및 개인정보 수집·이용 안내 보기</summary>
        <div style={{ marginTop: 8 }}>
          <Rules s={s} rounds={pub.rounds} />
        </div>
      </details>
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>참가 규정에 동의하며, 당첨 확인과 토큰 지급을 위한 텔레그램 핸들·지갑주소 수집·이용에 동의합니다. (1인 1팔찌)</span>
      </label>
      {error && <p className="err">{error}</p>}
      <button className="btn primary block" disabled={!canSubmit}>
        {busy ? "가입 중…" : "가입하고 참여하기"}
      </button>
    </form>
  );
}

function LoginForm({ onDone, toast }: { onDone: () => void; toast: (m: string, e?: boolean) => void }) {
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("auth/login", { body: { code, pin } });
      toast("로그인되었습니다.");
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      <CodeInput value={code} onChange={setCode} />
      <PinInput label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
      {error && <p className="err">{error}</p>}
      <button className="btn primary block" disabled={!code || !pin || busy}>
        {busy ? "확인 중…" : "로그인"}
      </button>
      <p className="hint" style={{ marginTop: 12 }}>
        PIN을 잊었나요? 실물 팔찌를 가지고 운영 데스크를 방문하면 PIN을 재설정해 드립니다.
      </p>
    </form>
  );
}

// ======================================================================= 메인

function Main({ data, offset, reload, toast }: { data: MeData; offset: number; reload: () => Promise<void>; toast: (m: string, e?: boolean) => void }) {
  const [tab, setTab] = useState<"history" | "board" | "profile" | "rules">("history");
  const now = useServerNow(offset);
  const active = data.rounds.filter((r) => r.phase === "open" || r.phase === "scheduled");
  const s = data.summary;

  return (
    <>
      <div className="topbar">
        <div className="summary num">{rankSummary(s)}</div>
        <div className="sub">
          참가번호 <b className="num">{data.me.publicNo}</b>
          {s.rankedCount > 0 && <> · 참가자 {s.rankedCount}명</>}
        </div>
      </div>

      <div className="stack">
        <FinalBanner data={data} />
        {active.map((r) => (
          <RoundCard key={r.id} round={r} now={now} reload={reload} toast={toast} />
        ))}
        {active.length === 0 && !data.settings.finalLocked && (
          <div className="card muted small">지금 열린 예측이 없습니다. 다음 회차가 열리면 이 화면에 표시됩니다.</div>
        )}
      </div>

      <div className="tabs">
        {(
          [
            ["history", "내 예측"],
            ["board", "순위표"],
            ["profile", "내 정보"],
            ["rules", "규정"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "history" && <History rounds={data.rounds} />}
      {tab === "board" && <Board />}
      {tab === "profile" && <Profile data={data} reload={reload} toast={toast} />}
      {tab === "rules" && (
        <div className="card">
          <Rules s={data.settings} rounds={data.rounds} />
        </div>
      )}
    </>
  );
}

function RoundCard({ round: r, now, reload, toast }: { round: MyRound; now: number; reload: () => Promise<void>; toast: (m: string, e?: boolean) => void }) {
  const [pending, setPending] = useState<number | null>(null);
  const closesIn = r.closesAt ? new Date(r.closesAt).getTime() - now : null;
  const startsIn = r.opensAt ? new Date(r.opensAt).getTime() - now : null;
  const scheduled = r.phase === "scheduled" && (startsIn === null || startsIn > 0);
  const closedByClock = closesIn !== null && closesIn <= 0;
  const canPick = !scheduled && !closedByClock && pending === null;
  const pick = r.candidates.find((c) => c.id === r.myPick);

  const choose = async (candidateId: number) => {
    if (!canPick || candidateId === r.myPick) return;
    setPending(candidateId);
    try {
      await api("predictions", { method: "PUT", body: { roundId: r.id, candidateId } });
      toast(r.myPick ? "예측을 변경했습니다." : "예측을 제출했습니다.");
      await reload();
    } catch (e) {
      toast((e as Error).message, true);
      await reload();
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="card highlight">
      <div className="spread">
        <div>
          <h2>
            {r.title} 우승자 예측 <span className="muted small">({r.dayLabel})</span>
          </h2>
          <div className="small muted">
            {r.candidates.length}명 중 1명 선택 · 적중 시 <b style={{ color: "var(--accent)" }}>{r.points}점</b>
          </div>
        </div>
        {scheduled ? <span className="badge wait">시작 전</span> : closedByClock ? <span className="badge">마감</span> : <span className="badge open">진행 중</span>}
      </div>

      <div className="small" style={{ marginTop: 8 }}>
        {scheduled
          ? `${fmtTime(r.opensAt)} 시작 (${fmtCountdown(startsIn ?? 0).replace("남음", "후")})`
          : closesIn !== null
            ? `마감 ${fmtTime(r.closesAt)} · ${fmtCountdown(closesIn)}`
            : "대회가 시작되면 즉시 마감됩니다. 미리 제출하세요."}
      </div>

      <div className="candidates">
        {r.candidates.map((c) => (
          <button
            key={c.id}
            className={`cand ${r.myPick === c.id ? "selected" : ""}`}
            disabled={!canPick || c.withdrawn}
            onClick={() => choose(c.id)}
          >
            {c.name}
            <span className="tag">{c.withdrawn ? "기권" : pending === c.id ? "저장 중…" : r.myPick === c.id ? "✓ 내 선택" : " "}</span>
          </button>
        ))}
      </div>

      {pick ? (
        <div className={`receipt ${pick.withdrawn ? "warn" : ""}`}>
          {pick.withdrawn ? (
            <>⚠ 선택한 후보 <b>{pick.name}</b>이(가) 기권했습니다. 마감 전에 다른 후보를 선택하세요.</>
          ) : (
            <>
              ✓ <b>제출 완료</b> · {r.title} · <b>{pick.name}</b>
              <div className="small muted">
                {fmtTime(r.myPickAt)} 저장 ·{" "}
                {r.closesAt ? `${fmtTime(r.closesAt)} 마감 전까지 변경 가능` : "대회 시작(마감) 전까지 변경 가능"}
              </div>
            </>
          )}
        </div>
      ) : (
        !scheduled && <div className="receipt warn">아직 제출하지 않았습니다. 후보를 눌러 예측을 제출하세요.</div>
      )}
    </div>
  );
}

const OUTCOME: Record<string, [string, string]> = {
  hit: ["적중", "hit"],
  miss: ["오답", "miss"],
  none: ["미참여", ""],
  waiting: ["결과 대기", "wait"],
  cancelled: ["회차 취소", ""],
};

function History({ rounds }: { rounds: MyRound[] }) {
  return (
    <div className="card" style={{ padding: 8 }}>
      <table className="table">
        <thead>
          <tr>
            <th>회차</th>
            <th>내 선택</th>
            <th>공식 우승자</th>
            <th className="r">결과</th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => {
            const name = (id: number | null) => r.candidates.find((c) => c.id === id)?.name ?? "-";
            const winners = r.winnerIds.map((id) => name(id)).join(", ");
            const o = r.outcome ? OUTCOME[r.outcome] : null;
            return (
              <tr key={r.id}>
                <td>
                  {r.title}
                  <div className="small muted">{r.points}점</div>
                </td>
                <td>{r.myPick ? name(r.myPick) : <span className="muted">-</span>}</td>
                <td>{winners || <span className="muted">-</span>}</td>
                <td className="r">
                  {o ? <span className={`badge ${o[1]}`}>{o[0]}</span> : <span className="badge">{r.phase === "draft" ? "예정" : "진행 중"}</span>}
                  {r.earned !== null && <div className="small num" style={{ marginTop: 4 }}>+{r.earned}점</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface BoardRow {
  i: number;
  rank: number;
  tied: boolean;
  publicNo: number;
  score: number;
  me: boolean;
}

function Board() {
  const [data, setData] = useState<{ total: number; top: BoardRow[]; near: BoardRow[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api("leaderboard").then(setData).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, []);
  if (err) return <div className="card err">{err}</div>;
  if (!data) return <div className="card muted">불러오는 중…</div>;
  if (data.total === 0) return <div className="card muted small">아직 순위가 없습니다. 예측에 참여한 사람부터 순위에 표시됩니다.</div>;
  const row = (r: BoardRow) => (
    <tr key={r.i} className={r.me ? "me" : ""}>
      <td className="num">{rankLabel(r.rank, r.tied)}</td>
      <td className="num">
        {r.publicNo}
        {r.me && " (나)"}
      </td>
      <td className="r num">{r.score}점</td>
    </tr>
  );
  return (
    <div className="card" style={{ padding: 8 }}>
      <table className="table">
        <thead>
          <tr>
            <th>순위</th>
            <th>참가번호</th>
            <th className="r">누적 점수</th>
          </tr>
        </thead>
        <tbody>
          {data.top.map(row)}
          {data.near.length > 0 && (
            <tr>
              <td colSpan={3} className="muted small" style={{ textAlign: "center" }}>
                ⋯
              </td>
            </tr>
          )}
          {data.near.map(row)}
        </tbody>
      </table>
      <p className="small muted" style={{ padding: "0 8px" }}>
        참가자 {data.total}명 · 상위 50명과 내 주변 순위를 표시합니다.
      </p>
    </div>
  );
}

function FinalBanner({ data }: { data: MeData }) {
  const f = data.final;
  const s = data.settings;
  if (!f) return null;
  const where = `${s.verifyLocation ?? "현장 확인 장소(현장 안내 참조)"} · ${s.verifyDeadline ? `${fmtTime(s.verifyDeadline)}까지` : "마감 시각 현장 안내"}`;

  if (f.result === "won") {
    return (
      <div className="card highlight">
        <span className="badge gold">당첨</span>
        <h2 style={{ marginTop: 8 }}>
          축하합니다! {f.amount} {s.tokenSymbol} 당첨
        </h2>
        <p className="small">
          {f.payStatus === "paid" ? (
            <>
              지급 완료 · 거래 해시 <span className="mono">{f.txHash}</span>
            </>
          ) : (
            <>행사 종료 후 등록한 지갑({s.networkLabel ?? s.networkType})으로 지급됩니다.</>
          )}
        </p>
        {f.decisionNote && <p className="small muted">{f.decisionNote}</p>}
      </div>
    );
  }
  if (f.result) {
    const msg: Record<string, string> = {
      not_drawn: "현장 확인을 마쳤지만 추첨에서 당첨되지 않았습니다.",
      not_succeeded: "1위 그룹에서 확인자가 나와 승계가 이루어지지 않았습니다.",
      unverified: "현장 확인 마감까지 확인을 받지 않아 보상 대상에서 제외되었습니다.",
      none: "최종 결과가 확정되었습니다. 참여해 주셔서 감사합니다.",
    };
    return (
      <div className="card">
        <h3>최종 결과</h3>
        <p className="small">{msg[f.result]}</p>
        {f.decisionNote && <p className="small muted">보상 결정: {f.decisionNote}</p>}
        {f.drawSeed && <p className="small muted">추첨 시드: <span className="mono">{f.drawSeed}</span></p>}
      </div>
    );
  }
  if (f.role === "candidate" || f.role === "standby") {
    return (
      <div className="card highlight">
        <span className="badge gold">{f.role === "candidate" ? "최종 1위 후보" : "예비 후보"}</span>
        <h2 style={{ marginTop: 8 }}>{f.verified ? "현장 확인 완료" : "현장 확인이 필요합니다"}</h2>
        {f.verified ? (
          <p className="small">보상 결정을 기다리고 있습니다. 결과는 이 화면에 표시됩니다.</p>
        ) : (
          <p className="small">
            실물 팔찌를 가지고 <b>{where}</b> 방문하세요. 등록한 텔레그램 계정과 지갑주소를 함께 확인합니다.
            {f.role === "standby" && " 1위 전원이 확인하지 않을 때 승계 대상이 됩니다."}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="card">
      <h3>최종 순위 확정</h3>
      <p className="small muted">모든 회차 결과가 확정되었습니다. 참여해 주셔서 감사합니다.</p>
    </div>
  );
}

function Profile({ data, reload, toast }: { data: MeData; reload: () => Promise<void>; toast: (m: string, e?: boolean) => void }) {
  const [editing, setEditing] = useState(false);
  const [telegram, setTelegram] = useState(data.me.telegram);
  const [wallet, setWallet] = useState(data.me.wallet);
  const [busy, setBusy] = useState(false);
  const s = data.settings;
  const locked = data.me.verified || data.final?.result != null;

  const save = async () => {
    setBusy(true);
    try {
      await api("me", { method: "PATCH", body: { telegram, wallet } });
      toast("저장했습니다.");
      setEditing(false);
      await reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const logout = async () => {
    await api("auth/logout", { body: {} }).catch(() => {});
    location.reload();
  };

  return (
    <div className="card">
      {editing ? (
        <>
          <label className="field">
            <span>텔레그램 핸들</span>
            <input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} />
          </label>
          <WalletField networkType={s.networkType} networkLabel={s.networkLabel} value={wallet} onChange={setWallet} />
          <div className="row">
            <button className="btn primary grow" onClick={save} disabled={busy}>
              저장
            </button>
            <button className="btn" onClick={() => setEditing(false)}>
              취소
            </button>
          </div>
        </>
      ) : (
        <>
          <dl className="small" style={{ margin: 0 }}>
            <dt className="muted">참가번호 (순위표 공개용)</dt>
            <dd className="num" style={{ margin: "2px 0 10px" }}>{data.me.publicNo}</dd>
            <dt className="muted">텔레그램</dt>
            <dd style={{ margin: "2px 0 10px" }}>@{data.me.telegram}</dd>
            <dt className="muted">지갑주소 ({s.networkLabel ?? s.networkType})</dt>
            <dd className="mono" style={{ margin: "2px 0 10px" }}>{data.me.wallet}</dd>
          </dl>
          {locked ? (
            <p className="small muted">현장 확인을 마쳐 정보를 수정할 수 없습니다. 변경이 필요하면 운영 데스크에 문의하세요.</p>
          ) : (
            <button className="btn" onClick={() => setEditing(true)}>
              정보 수정
            </button>
          )}
        </>
      )}
      <div className="divider" />
      <button className="btn danger" onClick={logout}>
        로그아웃
      </button>
      <p className="hint">로그아웃 후에는 팔찌 번호와 PIN으로 다시 로그인할 수 있습니다.</p>
    </div>
  );
}
