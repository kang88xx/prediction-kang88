"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { fmtCountdown, fmtTime, rankLabel } from "@/lib/format";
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

type Notify = (m: string, e?: boolean) => void;
type Tab = "home" | "history" | "board" | "profile";

function useToast() {
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 3000);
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

// ----------------------------------------------------------------------- 선 아이콘 · 일러스트

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M7 14.5l3-3 2.5 2.5L17 9.5" />
    </svg>
  );
}

/** 히어로용 선 일러스트: 가는 캔들 차트 */
function CandleArt() {
  const candles = [
    [10, 70, 50, 85], [26, 60, 42, 78], [42, 66, 46, 90], [58, 40, 30, 62], [74, 48, 36, 70], [90, 30, 20, 52],
    [106, 38, 24, 58], [122, 22, 12, 46], [138, 30, 18, 50], [154, 16, 8, 34], [170, 24, 14, 44], [186, 10, 4, 28],
  ];
  return (
    <svg className="hero-art" viewBox="0 0 200 100" preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor" strokeWidth="0.8">
      {candles.map(([x, top, hi, lo], i) => (
        <g key={i}>
          <line x1={x} y1={hi} x2={x} y2={lo} />
          <rect x={x - 3} y={top} width={6} height={Math.max(6, (lo - top) * 0.55)} rx={0.5} fill={i % 3 === 2 ? "currentColor" : "none"} />
        </g>
      ))}
      <path d="M4 92 C 60 80, 110 60, 196 8" strokeDasharray="2 3" />
    </svg>
  );
}

const TAB_ICONS: Record<Tab, React.ReactNode> = {
  home: (
    <svg viewBox="0 0 24 24" {...stroke}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.8" fill="currentColor" />
    </svg>
  ),
  history: (
    <svg viewBox="0 0 24 24" {...stroke}>
      <path d="M5 6h14M5 12h14M5 18h9" />
    </svg>
  ),
  board: (
    <svg viewBox="0 0 24 24" {...stroke}>
      <path d="M5 20V12M12 20V5M19 20v-5" />
    </svg>
  ),
  profile: (
    <svg viewBox="0 0 24 24" {...stroke}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c1.2-3.6 4-5.2 7-5.2s5.8 1.6 7 5.2" />
    </svg>
  ),
};

// ======================================================================= 루트

export default function ParticipantApp() {
  const [me, setMe] = useState<MeData | null>(null);
  const [pub, setPub] = useState<PublicData | null>(null);
  const [offset, setOffset] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { toast, show } = useToast();

  const first = useRef(true);
  const load = useCallback(async () => {
    const t0 = Date.now();
    // 첫 접속(대부분 QR 스캔 직후 비로그인)에는 공개 정보를 동시에 받아 왕복 1회를 줄인다.
    const pubPromise = first.current ? api<PublicData>("public").catch(() => null) : null;
    first.current = false;
    try {
      const data = await api<MeData>("me");
      setOffset(new Date(data.serverNow).getTime() - (t0 + Date.now()) / 2);
      setMe(data);
      setLoadError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setMe(null);
        try {
          const p = (await pubPromise) ?? (await api<PublicData>("public"));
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
    <div className={`app ${me ? "" : "guest"}`}>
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
      {me ? <Main data={me} offset={offset} reload={load} toast={show} /> : pub ? <AuthScreen pub={pub} onDone={load} toast={show} /> : null}
      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.msg}</div>}
    </div>
  );
}

// ======================================================================= 가입 / 로그인

function AuthScreen({ pub, onDone, toast }: { pub: PublicData; onDone: () => void; toast: Notify }) {
  const [tab, setTab] = useState<"signup" | "login">("signup");
  const s = pub.settings;
  const open = pub.rounds.find((r) => r.phase === "open");
  return (
    <>
      {open && (
        <div className="announce">
          <span className="dot live" /> {open.title} 예측 진행 중 · 가입하고 바로 참여하세요
        </div>
      )}
      <div className="header">
        <span className="brand">
          <BrandMark /> 우승자 예측
        </span>
      </div>
      <div className="hero">
        <CandleArt />
        <p className="eyebrow">트레이딩 대회 · 무료 이벤트</p>
        <h1>{s.eventName}</h1>
        <p>
          회차마다 우승자를 예측하고, 최종 1위에 오르면 {s.totalAmount ? <b style={{ color: "var(--text)" }}>{s.totalAmount} {s.tokenSymbol}</b> : "토큰"}을 받습니다.
        </p>
      </div>
      <div className="segment">
        <button className={tab === "signup" ? "active" : ""} onClick={() => setTab("signup")}>
          처음 참여
        </button>
        <button className={tab === "login" ? "active" : ""} onClick={() => setTab("login")}>
          이어서 참여
        </button>
      </div>
      {tab === "signup" ? <SignupForm pub={pub} onDone={onDone} toast={toast} toLogin={() => setTab("login")} /> : <LoginForm onDone={onDone} toast={toast} />}
      <div className="section-title">
        <h2>참가 규정</h2>
      </div>
      <div className="card">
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
        지급 네트워크 <b>{networkLabel ?? net?.label ?? "미정"}</b>
        <div className="hint" style={{ color: "inherit", opacity: 0.75 }}>
          이 네트워크에서 받을 수 있는 주소만 입력하세요. 거래소 입금 주소는 권장하지 않습니다.
        </div>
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
      {check?.ok && <div className="hint" style={{ color: "var(--ok)" }}>✓ 주소 형식 확인됨</div>}
    </label>
  );
}

function SignupForm({ pub, onDone, toast, toLogin }: { pub: PublicData; onDone: () => void; toast: Notify; toLogin: () => void }) {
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
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>
          {s.finalLocked ? "이벤트가 종료되었습니다." : "아직 가입을 받지 않습니다. 현장 안내를 확인하세요."}
        </p>
      </div>
    );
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
      <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
        <div className="grow">
          <PinInput label="PIN (숫자 4~6자리)" value={pin} onChange={setPin} autoComplete="new-password" />
        </div>
        <div className="grow">
          <PinInput label="PIN 확인" value={pin2} onChange={setPin2} autoComplete="new-password" />
        </div>
      </div>
      {pin2 && pin !== pin2 && <div className="err" style={{ marginTop: -8, marginBottom: 12 }}>PIN이 일치하지 않습니다.</div>}
      <p className="hint" style={{ marginTop: -6, marginBottom: 16 }}>
        다른 기기에서는 팔찌 번호와 PIN으로 이어서 참여합니다. PIN을 잊으면 운영 데스크에서 실물 팔찌 확인 후 재설정할 수 있습니다.
      </p>
      <label className="field">
        <span>텔레그램 핸들</span>
        <input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} placeholder="@username" autoCapitalize="off" autoCorrect="off" required />
        {!tgOk && <div className="err">영문으로 시작하는 5~32자(영문·숫자·_)여야 합니다.</div>}
        <div className="hint">당첨 시 현장에서 이 계정의 소유를 확인합니다.</div>
      </label>
      <WalletField networkType={s.networkType} networkLabel={s.networkLabel} value={wallet} onChange={setWallet} />
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>
          아래 참가 규정에 동의하며, 당첨 확인과 토큰 지급을 위한 텔레그램 핸들·지갑주소 수집·이용에 동의합니다. (1인 1팔찌)
        </span>
      </label>
      {error && <p className="err">{error}</p>}
      <button className="btn primary block" disabled={!canSubmit}>
        {busy ? "가입 중…" : "가입하고 참여하기"} <span className="arrow">→</span>
      </button>
    </form>
  );
}

function LoginForm({ onDone, toast }: { onDone: () => void; toast: Notify }) {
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
        {busy ? "확인 중…" : "로그인"} <span className="arrow">→</span>
      </button>
      <p className="hint" style={{ marginTop: 12, textAlign: "center" }}>
        PIN을 잊었다면 실물 팔찌를 가지고 운영 데스크를 방문하세요.
      </p>
    </form>
  );
}

// ======================================================================= 메인 (로그인 후)

function Main({ data, offset, reload, toast }: { data: MeData; offset: number; reload: () => Promise<void>; toast: Notify }) {
  const [tab, setTab] = useState<Tab>("home");
  const now = useServerNow(offset);
  const active = data.rounds.filter((r) => r.phase === "open" || r.phase === "scheduled");
  const live = data.rounds.find((r) => r.phase === "open");
  const s = data.summary;

  const go = (t: Tab) => {
    setTab(t);
    window.scrollTo({ top: 0 });
  };

  return (
    <>
      {live && tab !== "home" && (
        <button className="announce" onClick={() => go("home")}>
          <span className="dot live" /> {live.title} 예측 진행 중 {live.myPick ? "· 제출 완료" : "· 아직 제출하지 않았어요"} <span className="arrow">→</span>
        </button>
      )}
      <div className="header">
        <span className="brand">
          <BrandMark /> 우승자 예측
        </span>
        <span className="muted num">참가번호 {data.me.publicNo}</span>
      </div>

      {tab === "home" && (
        <>
          <div className="score">
            <p className="eyebrow">
              {s.resolvedRounds}/{s.totalRounds}회차 결과 확정{s.rankedCount > 0 && ` · 참가자 ${s.rankedCount}명`}
            </p>
            <p className="display num">
              {s.rank === null ? "순위 없음" : rankLabel(s.rank, s.tied)} · {s.score}점
            </p>
          </div>
          <div className="stack">
            <FinalBanner data={data} />
            {active.map((r) => (
              <RoundCard key={r.id} round={r} now={now} reload={reload} toast={toast} />
            ))}
            {active.length === 0 && !data.settings.finalLocked && (
              <div className="card">
                <p className="eyebrow">다음 예측</p>
                <p style={{ margin: 0 }}>지금 열린 예측이 없습니다. 다음 회차가 열리면 이 화면에 표시됩니다.</p>
              </div>
            )}
          </div>
          <div className="section-title">
            <h2>회차별 기록</h2>
            <button className="btn sm ghost" onClick={() => go("history")}>
              전체 보기 <span className="arrow">↗</span>
            </button>
          </div>
          <History rounds={data.rounds} compact />
        </>
      )}
      {tab === "history" && (
        <>
          <div className="score">
            <p className="eyebrow">내 예측 기록</p>
            <p className="display num">{s.score}점</p>
          </div>
          <History rounds={data.rounds} />
        </>
      )}
      {tab === "board" && <Board />}
      {tab === "profile" && <Profile data={data} reload={reload} toast={toast} />}

      <nav className="tabbar">
        <div className="tabbar-inner">
          {(
            [
              ["home", "예측"],
              ["history", "기록"],
              ["board", "순위표"],
              ["profile", "내 정보"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={tab === k ? "active" : ""} onClick={() => go(k)}>
              {TAB_ICONS[k]}
              {label}
            </button>
          ))}
        </div>
      </nav>
    </>
  );
}

function RoundCard({ round: r, now, reload, toast }: { round: MyRound; now: number; reload: () => Promise<void>; toast: Notify }) {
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
    <div className="card">
      <div className="spread" style={{ alignItems: "flex-start" }}>
        <div>
          <p className="eyebrow">
            {r.dayLabel} · {r.candidates.length}명 중 1명 · 적중 {r.points}점
          </p>
          <h2>{r.title} 우승자는?</h2>
        </div>
        {scheduled ? (
          <span className="badge wait">시작 전</span>
        ) : closedByClock ? (
          <span className="badge">마감</span>
        ) : (
          <span className="badge open">
            <span className="dot live" /> 진행 중
          </span>
        )}
      </div>

      <p className="small muted" style={{ margin: "8px 0 0" }}>
        {scheduled
          ? `${fmtTime(r.opensAt)} 시작 · ${fmtCountdown(startsIn ?? 0).replace("남음", "후")}`
          : closesIn !== null
            ? `${fmtTime(r.closesAt)} 마감 · ${fmtCountdown(closesIn)}`
            : "대회가 시작되면 즉시 마감됩니다. 미리 제출하세요."}
      </p>

      <div className="candidates">
        {r.candidates.map((c, i) => (
          <button key={c.id} className={`cand ${r.myPick === c.id ? "selected" : ""}`} disabled={!canPick || c.withdrawn} onClick={() => choose(c.id)}>
            <span className="idx num">{String(i + 1).padStart(2, "0")}</span>
            <span>{c.name}</span>
            <span className="tag">{c.withdrawn ? "기권" : pending === c.id ? "저장 중…" : r.myPick === c.id ? "✓ 내 선택" : ""}</span>
          </button>
        ))}
      </div>

      {pick ? (
        <div className={`receipt ${pick.withdrawn ? "warn" : ""}`}>
          {pick.withdrawn ? (
            <>
              선택한 <b>{pick.name}</b>이(가) 기권했습니다. 마감 전에 다른 후보를 선택하세요.
            </>
          ) : (
            <>
              <b>✓ 제출 완료</b> · {r.title} · <b>{pick.name}</b>
              <div className="small muted" style={{ marginTop: 2 }}>
                {fmtTime(r.myPickAt)} 저장 · {r.closesAt ? `${fmtTime(r.closesAt)} 마감 전까지 변경 가능` : "대회 시작(마감) 전까지 변경 가능"}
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

function History({ rounds, compact = false }: { rounds: MyRound[]; compact?: boolean }) {
  const shown = compact ? rounds.filter((r) => r.phase !== "draft") : rounds;
  if (compact && shown.length === 0) return <p className="small muted">아직 진행된 회차가 없습니다.</p>;
  return (
    <div className="list">
      {shown.map((r) => {
        const name = (id: number | null) => r.candidates.find((c) => c.id === id)?.name ?? "-";
        const winners = r.winnerIds.map((id) => name(id)).join(", ");
        const o = r.outcome ? OUTCOME[r.outcome] : null;
        return (
          <div key={r.id} className="list-item">
            <div className="spread">
              <span className="small muted">
                {r.title} · {r.dayLabel} · {r.points}점
              </span>
              {o ? <span className={`badge ${o[1]}`}>{o[0]}</span> : <span className="badge">{r.phase === "draft" ? "예정" : "진행 중"}</span>}
            </div>
            <div className="spread" style={{ marginTop: 6, alignItems: "flex-end" }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 16 }}>{r.myPick ? name(r.myPick) : <span className="muted">선택 없음</span>}</div>
                <div className="small muted">공식 우승자 {winners || "-"}</div>
              </div>
              {r.earned !== null && <div className="num" style={{ fontWeight: 600, fontSize: 18 }}>+{r.earned}</div>}
            </div>
          </div>
        );
      })}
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
  const row = (r: BoardRow) => (
    <tr key={r.i} className={r.me ? "me" : ""}>
      <td className="num nowrap">{rankLabel(r.rank, r.tied)}</td>
      <td className="num">
        {r.publicNo}
        {r.me && " · 나"}
      </td>
      <td className="r num">{r.score}점</td>
    </tr>
  );
  return (
    <>
      <div className="score">
        <p className="eyebrow">전체 순위표{data ? ` · 참가자 ${data.total}명` : ""}</p>
        <p className="display">순위표</p>
      </div>
      {err ? (
        <p className="err">{err}</p>
      ) : !data ? (
        <p className="muted">불러오는 중…</p>
      ) : data.total === 0 ? (
        <div className="card muted small">아직 순위가 없습니다. 예측에 참여한 사람부터 순위에 표시됩니다.</div>
      ) : (
        <>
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
          <p className="small muted">상위 50명과 내 주변 순위를 표시합니다. 개인정보 없이 참가번호만 공개됩니다.</p>
        </>
      )}
    </>
  );
}

function FinalBanner({ data }: { data: MeData }) {
  const f = data.final;
  const s = data.settings;
  if (!f) return null;
  const where = `${s.verifyLocation ?? "현장 확인 장소(현장 안내 참조)"} · ${s.verifyDeadline ? `${fmtTime(s.verifyDeadline)}까지` : "마감 시각 현장 안내"}`;

  if (f.result === "won") {
    return (
      <div className="card ink">
        <span className="badge gold">당첨</span>
        <p className="display" style={{ margin: "14px 0 6px", fontSize: 28 }}>
          {f.amount} {s.tokenSymbol}
        </p>
        <p className="small" style={{ margin: 0 }}>
          {f.payStatus === "paid" ? (
            <>
              지급 완료 · <span className="mono">{f.txHash}</span>
            </>
          ) : (
            <>행사 종료 후 등록한 지갑({s.networkLabel ?? s.networkType})으로 지급됩니다.</>
          )}
        </p>
        {f.decisionNote && <p className="small muted" style={{ margin: "8px 0 0" }}>{f.decisionNote}</p>}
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
        <p className="eyebrow">최종 결과</p>
        <p style={{ margin: 0, fontWeight: 600 }}>{msg[f.result]}</p>
        {f.decisionNote && <p className="small muted" style={{ margin: "8px 0 0" }}>보상 결정 · {f.decisionNote}</p>}
        {f.drawSeed && (
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            추첨 시드 <span className="mono">{f.drawSeed}</span>
          </p>
        )}
      </div>
    );
  }
  if (f.role === "candidate" || f.role === "standby") {
    return (
      <div className="card outline">
        <span className="badge gold">{f.role === "candidate" ? "최종 1위 후보" : "예비 후보"}</span>
        <h2 style={{ marginTop: 12 }}>{f.verified ? "현장 확인 완료" : "현장 확인이 필요합니다"}</h2>
        {f.verified ? (
          <p className="small muted" style={{ marginBottom: 0 }}>보상 결정을 기다리고 있습니다. 결과는 이 화면에 표시됩니다.</p>
        ) : (
          <p className="small" style={{ marginBottom: 0 }}>
            실물 팔찌를 가지고 <b>{where}</b> 방문하세요. 등록한 텔레그램 계정과 지갑주소를 함께 확인합니다.
            {f.role === "standby" && " 1위 전원이 확인하지 않을 때 승계 대상이 됩니다."}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="card">
      <p className="eyebrow">최종 순위 확정</p>
      <p style={{ margin: 0 }}>모든 회차 결과가 확정되었습니다. 참여해 주셔서 감사합니다.</p>
    </div>
  );
}

function Profile({ data, reload, toast }: { data: MeData; reload: () => Promise<void>; toast: Notify }) {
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
    <>
      <div className="score">
        <p className="eyebrow">참가번호 (순위표 공개용)</p>
        <p className="display num">{data.me.publicNo}</p>
      </div>
      <div className="card">
        {editing ? (
          <>
            <label className="field">
              <span>텔레그램 핸들</span>
              <input className="input" value={telegram} onChange={(e) => setTelegram(e.target.value)} style={{ background: "var(--bg)" }} />
            </label>
            <WalletField networkType={s.networkType} networkLabel={s.networkLabel} value={wallet} onChange={setWallet} />
            <div className="row">
              <button className="btn primary grow" onClick={save} disabled={busy}>
                저장
              </button>
              <button className="btn ghost" onClick={() => setEditing(false)}>
                취소
              </button>
            </div>
          </>
        ) : (
          <>
            <dl style={{ margin: 0 }}>
              <dt>텔레그램</dt>
              <dd>@{data.me.telegram}</dd>
              <dt>지갑주소 · {s.networkLabel ?? s.networkType}</dt>
              <dd className="mono small">{data.me.wallet}</dd>
            </dl>
            {locked ? (
              <p className="small muted" style={{ margin: 0 }}>현장 확인을 마쳐 정보를 수정할 수 없습니다. 변경이 필요하면 운영 데스크에 문의하세요.</p>
            ) : (
              <button className="btn" onClick={() => setEditing(true)} style={{ background: "var(--bg)" }}>
                정보 수정
              </button>
            )}
          </>
        )}
      </div>
      <div className="section-title">
        <h2>참가 규정</h2>
      </div>
      <div className="card">
        <Rules s={s} rounds={data.rounds} />
      </div>
      <div style={{ marginTop: 24 }}>
        <button className="btn danger block" onClick={logout}>
          로그아웃
        </button>
        <p className="hint" style={{ textAlign: "center" }}>
          로그아웃 후에는 팔찌 번호와 PIN으로 다시 로그인할 수 있습니다.
        </p>
      </div>
    </>
  );
}
