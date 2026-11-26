"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { fmtTime, rankLabel } from "@/lib/format";
import { formatCode, NETWORK_TYPES } from "@/lib/validation";

type Section = "overview" | "settings" | "bracelets" | "rounds" | "board" | "desk" | "verify" | "awards" | "audit";

const SECTIONS: [Section, string][] = [
  ["overview", "개요"],
  ["settings", "설정·보상 규칙"],
  ["bracelets", "팔찌 관리"],
  ["rounds", "회차·결과"],
  ["board", "순위"],
  ["desk", "운영 데스크"],
  ["verify", "현장 확인"],
  ["awards", "보상·지급"],
  ["audit", "변경 이력"],
];

const PHASE_LABEL: Record<string, [string, string]> = {
  draft: ["준비", ""],
  scheduled: ["시작 예약", "wait"],
  open: ["예측 진행 중", "open"],
  closed: ["마감 · 결과 대기", "wait"],
  resulted: ["결과 확정", "hit"],
  cancelled: ["취소", "miss"],
};

type Notify = (msg: string, error?: boolean) => void;

/** ISO → datetime-local 입력값 (브라우저 로컬 시간) */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export default function AdminApp() {
  const [section, setSection] = useState<Section>("overview");
  const [overview, setOverview] = useState<any>(null);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify: Notify = useCallback((msg, error = false) => {
    setToast({ msg, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const reload = useCallback(async () => {
    try {
      setOverview(await api("admin/overview"));
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [notify]);

  useEffect(() => {
    reload();
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [reload]);

  /** 버튼 동작 공통 처리: 확인창 → 호출 → 알림 → 새로고침 */
  const act = useCallback(
    async (fn: () => Promise<unknown>, okMsg: string, confirmMsg?: string) => {
      if (confirmMsg && !window.confirm(confirmMsg)) return false;
      try {
        await fn();
        notify(okMsg);
        await reload();
        return true;
      } catch (e) {
        notify((e as Error).message, true);
        return false;
      }
    },
    [notify, reload],
  );

  const props = { overview, reload, notify, act };

  return (
    <div className="admin">
      <nav>
        <div className="brand">운영자 대시보드</div>
        {SECTIONS.map(([k, label]) => (
          <button key={k} className={section === k ? "active" : ""} onClick={() => setSection(k)}>
            {label}
          </button>
        ))}
      </nav>
      <main>
        <div className="warnbar">⚠ 테스트 단계: 관리자 페이지에 비밀번호가 없습니다. 실제 행사 전에 ADMIN_PASSWORD 환경변수를 설정하세요.</div>
        {!overview ? (
          <p className="muted">불러오는 중…</p>
        ) : (
          <>
            {section === "overview" && <Overview {...props} go={setSection} />}
            {section === "settings" && <SettingsSection {...props} />}
            {section === "bracelets" && <Bracelets {...props} />}
            {section === "rounds" && <Rounds {...props} />}
            {section === "board" && <Board />}
            {section === "desk" && <Desk {...props} />}
            {section === "verify" && <Verify {...props} />}
            {section === "awards" && <Awards {...props} />}
            {section === "audit" && <Audit />}
          </>
        )}
      </main>
      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.msg}</div>}
    </div>
  );
}

interface Props {
  overview: any;
  reload: () => Promise<void>;
  notify: Notify;
  act: (fn: () => Promise<unknown>, okMsg: string, confirmMsg?: string) => Promise<boolean>;
}

// ======================================================================= 개요

function Overview({ overview: o, go }: Props & { go: (s: Section) => void }) {
  const s = o.settings;
  const st = o.stats;
  const todo: [string, Section][] = [];
  if (!s.network_type) todo.push(["지급 네트워크 설정 (지갑주소를 받기 전에 필요)", "settings"]);
  if (!s.token_symbol || !s.total_amount) todo.push(["토큰·총 지급 수량 설정 (첫 회차를 열기 전에 필요)", "settings"]);
  if (!s.verify_location || !s.verify_deadline) todo.push(["현장 확인 장소·마감 시각 설정", "settings"]);
  if (st.bracelets === 0) todo.push(["팔찌 코드 생성 또는 등록", "bracelets"]);
  if (s.network_type && !s.signup_open && !s.final_locked_at) todo.push(["가입 열기", "settings"]);
  for (const r of o.rounds) if (r.phase === "draft" && r.candidates.length !== r.candidate_count) todo.push([`${r.title} 후보 ${r.candidate_count}명 등록`, "rounds"]);

  return (
    <>
      <h1>개요</h1>
      <div className="grid4">
        <Stat k="등록 팔찌" v={st.bracelets} />
        <Stat k="가입자" v={st.used} sub={st.bracelets ? `${Math.round((st.used / st.bracelets) * 100)}%` : ""} />
        <Stat k="로그인 중인 참가자" v={st.active_sessions} />
        <Stat k="결과 확정 회차" v={`${o.progress.resolved}/${o.progress.total}`} />
      </div>
      {todo.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>행사 전 할 일</h3>
          <ul className="small">
            {todo.map(([t, sec], i) => (
              <li key={i}>
                <a href="#" onClick={(e) => (e.preventDefault(), go(sec))}>
                  {t}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid2" style={{ marginTop: 16 }}>
        {o.rounds.map((r: any) => {
          const count = st.perRound.find((p: any) => p.round_id === r.id)?.predictions ?? 0;
          const [label, cls] = PHASE_LABEL[r.phase];
          return (
            <div key={r.id} className="card">
              <div className="spread">
                <h3 style={{ margin: 0 }}>
                  {r.title} <span className="muted small">{r.day_label} · {r.points}점</span>
                </h3>
                <span className={`badge ${cls}`}>{label}</span>
              </div>
              <p className="small muted">
                예측 {count}건 · 후보 {r.candidates.length}/{r.candidate_count}
              </p>
            </div>
          );
        })}
      </div>
      <p className="small muted" style={{ marginTop: 16 }}>
        서버 시각 {fmtTime(o.serverNow)} · 10초마다 자동 새로고침
      </p>
    </>
  );
}

function Stat({ k, v, sub }: { k: string; v: React.ReactNode; sub?: string }) {
  return (
    <div className="card stat">
      <div className="k">{k}</div>
      <div className="v num">{v}</div>
      {sub && <div className="small muted">{sub}</div>}
    </div>
  );
}

// ======================================================================= 설정

function SettingsSection({ overview, act }: Props) {
  const s = overview.settings;
  const [f, setF] = useState(() => ({
    event_name: s.event_name ?? "",
    network_type: s.network_type ?? "",
    network_label: s.network_label ?? "",
    token_symbol: s.token_symbol ?? "",
    total_amount: s.total_amount ?? "",
    amount_decimals: s.amount_decimals,
    max_winners: s.max_winners,
    succession_enabled: s.succession_enabled,
    standby_groups: s.standby_groups,
    verify_location: s.verify_location ?? "",
    verify_deadline: toLocalInput(s.verify_deadline),
  }));
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const rulesLocked = !!s.rules_locked_at;
  const netLocked = overview.stats.participants > 0;

  const save = () =>
    act(
      () =>
        api("admin/settings", {
          method: "PUT",
          body: {
            ...f,
            network_type: f.network_type || null,
            amount_decimals: Number(f.amount_decimals),
            max_winners: Number(f.max_winners),
            standby_groups: Number(f.standby_groups),
            verify_deadline: fromLocalInput(f.verify_deadline),
          },
        }),
      "설정을 저장했습니다.",
    );

  return (
    <>
      <h1>설정 · 보상 규칙</h1>
      <div className="grid2">
        <div className="card">
          <h3>가입</h3>
          <p className="small">
            현재 상태: <b>{s.signup_open ? "가입 받는 중" : "가입 닫힘"}</b>
          </p>
          <button
            className={`btn ${s.signup_open ? "danger" : "primary"}`}
            onClick={() => act(() => api("admin/settings", { method: "PUT", body: { signup_open: !s.signup_open } }), s.signup_open ? "가입을 닫았습니다." : "가입을 열었습니다.")}
          >
            {s.signup_open ? "가입 닫기" : "가입 열기"}
          </button>
          <p className="hint">지급 네트워크를 정해야 가입을 열 수 있습니다. 가입자가 생기면 네트워크는 바꿀 수 없습니다.</p>
          <div className="divider" />
          <label className="field">
            <span>이벤트 이름</span>
            <input className="input" value={f.event_name} onChange={(e) => set("event_name", e.target.value)} />
          </label>
        </div>

        <div className="card">
          <h3>
            지급 네트워크 {netLocked && <span className="locked">🔒 가입자 있음</span>}
          </h3>
          <label className="field">
            <span>주소 형식</span>
            <select className="input" value={f.network_type} disabled={netLocked} onChange={(e) => set("network_type", e.target.value)}>
              <option value="">선택</option>
              {NETWORK_TYPES.map((n) => (
                <option key={n.key} value={n.key}>
                  {n.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>참가자에게 보일 네트워크 이름</span>
            <input className="input" value={f.network_label} disabled={netLocked} placeholder="예: BNB Smart Chain (BEP-20)" onChange={(e) => set("network_label", e.target.value)} />
          </label>
        </div>

        <div className="card">
          <h3>
            보상 규칙 {rulesLocked && <span className="locked">🔒 첫 회차 오픈 후 잠김</span>}
          </h3>
          <div className="row">
            <label className="field grow">
              <span>토큰</span>
              <input className="input" value={f.token_symbol} disabled={rulesLocked} placeholder="예: USDT" onChange={(e) => set("token_symbol", e.target.value)} />
            </label>
            <label className="field grow">
              <span>총 지급 수량</span>
              <input className="input num" value={f.total_amount} disabled={rulesLocked} inputMode="decimal" onChange={(e) => set("total_amount", e.target.value)} />
            </label>
          </div>
          <div className="row">
            <label className="field grow">
              <span>분배 소수 자릿수</span>
              <input className="input num" type="number" min={0} max={18} value={f.amount_decimals} disabled={rulesLocked} onChange={(e) => set("amount_decimals", e.target.value)} />
            </label>
            <label className="field grow">
              <span>최대 당첨 인원</span>
              <input className="input num" type="number" min={1} value={f.max_winners} disabled={rulesLocked} onChange={(e) => set("max_winners", e.target.value)} />
            </label>
          </div>
          <p className="hint">현장 확인을 마친 공동 1위가 최대 인원 이하면 전원 균등 분배, 초과하면 최대 인원만큼 추첨 후 균등 분배합니다.</p>
          <label className="check">
            <input type="checkbox" checked={f.succession_enabled} disabled={rulesLocked} onChange={(e) => set("succession_enabled", e.target.checked)} />
            <span>
              차순위 승계 사용 — 1위 전원이 현장 확인 마감까지 오지 않으면 다음 점수 그룹에게 넘깁니다. 다음 그룹에게도 처음부터 &quot;예비 후보&quot; 안내가 나갑니다.
            </span>
          </label>
          {f.succession_enabled && (
            <label className="field">
              <span>예비 후보로 안내할 점수 그룹 수 (1 = 2위 그룹까지)</span>
              <input className="input num" type="number" min={1} max={5} value={f.standby_groups} disabled={rulesLocked} onChange={(e) => set("standby_groups", e.target.value)} />
            </label>
          )}
        </div>

        <div className="card">
          <h3>현장 확인</h3>
          <label className="field">
            <span>확인 장소</span>
            <input className="input" value={f.verify_location} placeholder="예: B홀 입구 운영 데스크" onChange={(e) => set("verify_location", e.target.value)} />
          </label>
          <label className="field">
            <span>확인 마감 시각</span>
            <input className="input" type="datetime-local" value={f.verify_deadline} onChange={(e) => set("verify_deadline", e.target.value)} />
          </label>
        </div>
      </div>
      <div style={{ marginTop: 16 }}>
        <button className="btn primary" onClick={save}>
          설정 저장
        </button>
      </div>
    </>
  );
}

// ======================================================================= 팔찌

function Bracelets({ overview, act }: Props) {
  const [count, setCount] = useState(100);
  const [importText, setImportText] = useState("");
  const [list, setList] = useState<{ total: number; rows: any[] } | null>(null);
  const [search, setSearch] = useState("");
  const [used, setUsed] = useState("all");
  const [offset, setOffset] = useState(0);
  const [generated, setGenerated] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ search, used, offset: String(offset) });
    setList(await api(`admin/bracelets?${qs}`));
  }, [search, used, offset]);
  useEffect(() => {
    load().catch(() => {});
  }, [load, overview]);

  return (
    <>
      <h1>팔찌 관리</h1>
      <div className="grid4">
        <Stat k="등록" v={overview.stats.bracelets} />
        <Stat k="가입 완료" v={overview.stats.used} />
        <Stat k="미사용" v={overview.stats.bracelets - overview.stats.used} />
      </div>
      <div className="grid2" style={{ marginTop: 16 }}>
        <div className="card">
          <h3>무작위 코드 생성</h3>
          <p className="small muted">혼동 문자(0/O, 1/I/L)를 뺀 10자리 코드(약 2^49가지)를 만듭니다. 생성 후 CSV를 받아 팔찌 인쇄에 사용하세요.</p>
          <div className="row">
            <input className="input num" type="number" min={1} max={10000} value={count} onChange={(e) => setCount(Number(e.target.value))} style={{ maxWidth: 140 }} />
            <button
              className="btn primary"
              onClick={() =>
                act(async () => {
                  const r = await api("admin/bracelets/generate", { body: { count } });
                  setGenerated(r.codes);
                }, `${count}개 생성했습니다.`, `팔찌 코드 ${count}개를 생성할까요?`)
              }
            >
              생성
            </button>
          </div>
          {generated && <p className="small">방금 생성: {generated.slice(0, 3).map(formatCode).join(", ")} 외 {Math.max(0, generated.length - 3)}개</p>}
        </div>
        <div className="card">
          <h3>기존 코드 일괄 등록</h3>
          <textarea className="input mono" placeholder="한 줄에 하나씩 (영문·숫자 8~32자)" value={importText} onChange={(e) => setImportText(e.target.value)} />
          <button
            className="btn"
            style={{ marginTop: 8 }}
            onClick={() =>
              act(async () => {
                const r = await api("admin/bracelets/import", { body: { text: importText } });
                setImportText("");
                window.alert(`등록 ${r.added}개 · 중복 ${r.duplicates}개 · 형식 오류 ${r.invalid.length}개${r.invalid.length ? `\n${r.invalid.slice(0, 20).join(", ")}` : ""}`);
              }, "등록했습니다.")
            }
          >
            등록
          </button>
        </div>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="spread" style={{ marginBottom: 8 }}>
          <div className="row wrap">
            <input className="input" placeholder="코드 검색" value={search} onChange={(e) => (setSearch(e.target.value), setOffset(0))} style={{ maxWidth: 220 }} />
            <select className="input" value={used} onChange={(e) => (setUsed(e.target.value), setOffset(0))} style={{ maxWidth: 140 }}>
              <option value="all">전체</option>
              <option value="used">가입</option>
              <option value="unused">미사용</option>
            </select>
          </div>
          <a className="btn" href="/api/admin/bracelets.csv">
            CSV 다운로드
          </a>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>팔찌 코드</th>
              <th>상태</th>
              <th>참가번호</th>
              <th>가입 시각</th>
            </tr>
          </thead>
          <tbody>
            {list?.rows.map((r) => (
              <tr key={r.code}>
                <td className="mono">{formatCode(r.code)}</td>
                <td>{r.public_no ? <span className="badge hit">가입</span> : <span className="badge">미사용</span>}</td>
                <td className="num">{r.public_no ?? "-"}</td>
                <td className="small">{fmtTime(r.used_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list && (
          <div className="spread small muted" style={{ marginTop: 8 }}>
            <span>
              {list.total}개 중 {list.total ? offset + 1 : 0}–{Math.min(offset + 100, list.total)}
            </span>
            <span className="row">
              <button className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>
                이전
              </button>
              <button className="btn sm" disabled={offset + 100 >= list.total} onClick={() => setOffset(offset + 100)}>
                다음
              </button>
            </span>
          </div>
        )}
      </div>
    </>
  );
}

// ======================================================================= 회차

function Rounds(props: Props) {
  const [history, setHistory] = useState<any[]>([]);
  useEffect(() => {
    api("admin/history").then(setHistory).catch(() => {});
  }, [props.overview]);
  return (
    <>
      <h1>회차 · 결과</h1>
      <p className="small muted">
        서버 시각 {fmtTime(props.overview.serverNow)} · 대회가 시작되면 해당 회차의 <b>지금 마감</b>을 누르세요. 결과 정정은 최종 확정 전까지만 가능합니다.
      </p>
      <div className="stack">
        {props.overview.rounds.map((r: any) => (
          <RoundAdmin key={`${r.id}-${r.status}-${r.candidates.length}`} round={r} {...props} history={history.filter((h) => h.round_id === r.id)} />
        ))}
      </div>
    </>
  );
}

function RoundAdmin({ round: r, overview, act, history }: Props & { round: any; history: any[] }) {
  const [names, setNames] = useState<string>(r.candidates.map((c: any) => c.name).join("\n"));
  const [opensAt, setOpensAt] = useState(toLocalInput(r.opens_at));
  const [closesAt, setClosesAt] = useState(toLocalInput(r.closes_at));
  const [winners, setWinners] = useState<number[]>(r.winner_ids);
  const [reason, setReason] = useState("");
  const dist = overview.stats.distribution.filter((d: any) => d.round_id === r.id);
  const total = dist.reduce((a: number, d: any) => a + d.n, 0);
  const [label, cls] = PHASE_LABEL[r.phase];
  const nameCount = names.split("\n").map((n) => n.trim()).filter(Boolean).length;
  const finalLocked = !!overview.settings.final_locked_at;
  const id = r.id;
  const candName = (cid: number) => r.candidates.find((c: any) => c.id === cid)?.name ?? `#${cid}`;

  return (
    <div className="card">
      <div className="spread">
        <h2>
          {r.title} <span className="muted small">{r.day_label} · {r.candidate_count}명 중 1명 · {r.points}점</span>
        </h2>
        <span className={`badge ${cls}`}>{label}</span>
      </div>
      <p className="small muted">
        시작 {fmtTime(r.opened_at)} · 마감 {fmtTime(r.closed_at ?? r.closes_at)} · 예측 {total}건
      </p>

      {r.status === "draft" ? (
        <label className="field">
          <span>
            후보 명단 (한 줄에 한 명, 정확히 {r.candidate_count}명) — 현재 {nameCount}명
          </span>
          <textarea className="input" value={names} onChange={(e) => setNames(e.target.value)} />
        </label>
      ) : (
        <table className="table" style={{ marginBottom: 12 }}>
          <thead>
            <tr>
              <th>후보</th>
              <th>예측 수</th>
              <th style={{ width: "30%" }}>비율</th>
              <th className="r">기권</th>
            </tr>
          </thead>
          <tbody>
            {r.candidates.map((c: any) => {
              const n = dist.find((d: any) => d.candidate_id === c.id)?.n ?? 0;
              return (
                <tr key={c.id}>
                  <td>
                    {c.name} {r.winner_ids.includes(c.id) && <span className="badge hit">우승</span>}
                    {c.withdrawn && <span className="badge miss">기권</span>}
                  </td>
                  <td className="num">{n}</td>
                  <td>
                    <div className="bar">
                      <i style={{ width: `${total ? (n / total) * 100 : 0}%` }} />
                    </div>
                  </td>
                  <td className="r">
                    {!["resulted", "cancelled"].includes(r.status) && (
                      <button
                        className="btn sm"
                        onClick={() =>
                          act(
                            () => api(`admin/candidates/${c.id}/withdraw`, { body: { withdrawn: !c.withdrawn } }),
                            c.withdrawn ? "기권을 취소했습니다." : "기권 처리했습니다.",
                            c.withdrawn ? undefined : `${c.name}을(를) 기권 처리할까요? 이미 이 후보를 고른 참가자에게는 다시 선택하라는 안내가 표시됩니다.`,
                          )
                        }
                      >
                        {c.withdrawn ? "복구" : "기권"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {!["resulted", "cancelled"].includes(r.status) && (
        <div className="row wrap">
          <label className="field grow">
            <span>예약 시작 (선택)</span>
            <input className="input" type="datetime-local" value={opensAt} onChange={(e) => setOpensAt(e.target.value)} />
          </label>
          <label className="field grow">
            <span>예약 마감 (선택, 비우면 수동 마감)</span>
            <input className="input" type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
          </label>
        </div>
      )}

      <div className="row wrap">
        {!["resulted", "cancelled"].includes(r.status) && (
          <button
            className="btn"
            onClick={() =>
              act(
                () =>
                  api(`admin/rounds/${id}`, {
                    method: "PUT",
                    body: {
                      opensAt: fromLocalInput(opensAt),
                      closesAt: fromLocalInput(closesAt),
                      ...(r.status === "draft" ? { candidates: names.split("\n") } : {}),
                    },
                  }),
                "저장했습니다.",
              )
            }
          >
            저장
          </button>
        )}
        {r.status === "draft" && (
          <button className="btn primary" onClick={() => act(() => api(`admin/rounds/${id}/open`, { body: {} }), `${r.title}을(를) 열었습니다.`, `${r.title} 예측을 시작할까요? 저장하지 않은 변경은 반영되지 않습니다.${overview.settings.rules_locked_at ? "" : "\n\n첫 회차를 열면 보상 규칙이 잠깁니다."}`)}>
            예측 시작
          </button>
        )}
        {r.phase === "open" || r.phase === "scheduled" ? (
          <button className="btn danger" onClick={() => act(() => api(`admin/rounds/${id}/close`, { body: {} }), `${r.title}을(를) 마감했습니다.`, `${r.title} 예측을 지금 마감할까요? (대회 시작)`)}>
            지금 마감
          </button>
        ) : null}
        {r.phase === "closed" && (
          <button className="btn" onClick={() => act(() => api(`admin/rounds/${id}/open`, { body: {} }), "다시 열었습니다.", "마감을 취소하고 예측을 다시 받을까요? (대회 지연 시)")}>
            마감 취소(재개)
          </button>
        )}
        {r.status !== "cancelled" && !finalLocked && (
          <button
            className="btn danger"
            onClick={() => {
              const why = window.prompt(`${r.title}을(를) 취소합니다. 전원 0점 처리됩니다. 사유를 입력하세요.`);
              if (why) act(() => api(`admin/rounds/${id}/cancel`, { body: { reason: why } }), "회차를 취소했습니다.");
            }}
          >
            회차 취소
          </button>
        )}
      </div>

      {(r.phase === "closed" || r.phase === "resulted") && !finalLocked && (
        <>
          <div className="divider" />
          <h3>{r.status === "resulted" ? "결과 정정" : "공식 우승자 등록"}</h3>
          <p className="small muted">공동 우승이면 해당 후보를 모두 선택하세요.</p>
          <div className="row wrap" style={{ marginBottom: 12 }}>
            {r.candidates
              .filter((c: any) => !c.withdrawn)
              .map((c: any) => (
                <label key={c.id} className="check" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={winners.includes(c.id)}
                    onChange={(e) => setWinners(e.target.checked ? [...winners, c.id] : winners.filter((x) => x !== c.id))}
                  />
                  <span>{c.name}</span>
                </label>
              ))}
          </div>
          {r.status === "resulted" && (
            <label className="field">
              <span>정정 사유 (필수)</span>
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
          <button
            className="btn primary"
            disabled={winners.length === 0}
            onClick={() =>
              act(
                () => api(`admin/rounds/${id}/result`, { body: { winnerIds: winners, reason: reason || undefined } }),
                "결과를 반영했습니다.",
                `${r.title} 공식 우승자: ${winners.map(candName).join(", ")}\n이대로 ${r.status === "resulted" ? "정정" : "확정"}할까요?`,
              )
            }
          >
            {r.status === "resulted" ? "정정 반영" : "결과 확정"}
          </button>
        </>
      )}

      {history.length > 0 && (
        <details className="small" style={{ marginTop: 12 }}>
          <summary className="muted">결과 변경 이력 {history.length}건</summary>
          <ul>
            {history.map((h) => (
              <li key={h.id}>
                {fmtTime(h.created_at)} · {h.action === "set" ? "등록" : h.action === "correct" ? "정정" : "취소"} ·{" "}
                {h.before_ids.map(candName).join(", ") || "-"} → {h.after_ids.map(candName).join(", ") || "-"}
                {h.reason && ` · 사유: ${h.reason}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// ======================================================================= 순위

function Board() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    api("admin/leaderboard").then(setRows).catch(() => setRows([]));
  }, []);
  if (!rows) return <p className="muted">불러오는 중…</p>;
  return (
    <>
      <h1>순위 (전체 {rows.length}명)</h1>
      <p className="small muted">예측에 1회 이상 참여한 참가자만 순위에 포함됩니다. 운영자 화면에만 텔레그램이 보입니다.</p>
      <div className="card" style={{ padding: 8 }}>
        <table className="table">
          <thead>
            <tr>
              <th>순위</th>
              <th>참가번호</th>
              <th>텔레그램</th>
              <th className="r">점수</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 500).map((r) => (
              <tr key={r.participant_id}>
                <td className="num">{rankLabel(r.rank, r.tied)}</td>
                <td className="num">{r.public_no}</td>
                <td>@{r.telegram}</td>
                <td className="r num">{r.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 500 && <p className="small muted">상위 500명만 표시합니다.</p>}
      </div>
    </>
  );
}

// ======================================================================= 운영 데스크 (조회·PIN 재설정)

function Desk({ act }: Props) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<any[] | null>(null);
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");

  const search = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setRows(await api(`admin/participants?q=${encodeURIComponent(q)}`));
  };

  return (
    <>
      <h1>운영 데스크</h1>
      <div className="grid2">
        <div className="card">
          <h3>PIN 재설정 (기기 변경·PIN 분실)</h3>
          <p className="small muted">
            반드시 <b>실물 팔찌</b>를 확인한 뒤 팔찌에 적힌 번호를 입력하세요. 참가자가 정한 새 PIN으로 바뀌고, 기존 기기의 로그인은 모두 해제됩니다.
          </p>
          <label className="field">
            <span>실물 팔찌 번호</span>
            <input className="input mono" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          </label>
          <label className="field">
            <span>새 PIN (숫자 4~6자리)</span>
            <input className="input num" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
          </label>
          <button
            className="btn primary"
            disabled={!code || pin.length < 4}
            onClick={async () => {
              const ok = await act(() => api("admin/participants/reset-pin", { body: { code, pin } }), "PIN을 재설정했습니다. 참가자에게 새 PIN으로 로그인하도록 안내하세요.", `팔찌 ${code}의 PIN을 재설정할까요?`);
              if (ok) {
                setCode("");
                setPin("");
              }
            }}
          >
            PIN 재설정
          </button>
        </div>
        <div className="card">
          <h3>참가자 조회</h3>
          <form className="row" onSubmit={search}>
            <input className="input" placeholder="팔찌 번호 / 참가번호 / 텔레그램 / 지갑주소" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn">조회</button>
          </form>
          {rows && rows.length === 0 && <p className="small muted">결과 없음</p>}
          {rows?.map((p) => (
            <div key={p.id} className="small" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
              <div>
                <b>참가번호 {p.public_no}</b> · 팔찌 <span className="mono">{formatCode(p.bracelet_code)}</span>
              </div>
              <div>
                @{p.telegram} · {p.score}점 · {p.rank ? rankLabel(p.rank, p.tied) : "순위 없음"}
              </div>
              <div className="mono muted">{p.wallet}</div>
              <div className="muted">
                가입 {fmtTime(p.created_at)} · 로그인 기기 {p.sessions}개 {p.locked && <span className="badge miss">PIN 잠김</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// ======================================================================= 현장 확인

function Verify({ overview, act }: Props) {
  const s = overview.settings;
  const [data, setData] = useState<any>(null);
  const [code, setCode] = useState("");
  const [found, setFound] = useState<any>(null);
  const [tgOk, setTgOk] = useState(false);
  const [walletOk, setWalletOk] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => api("admin/verification").then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load, overview]);

  const lookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setErr(null);
    setFound(null);
    setTgOk(false);
    setWalletOk(false);
    setNote("");
    try {
      setFound(await api(`admin/verification/lookup?code=${encodeURIComponent(code)}`));
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  const groups: number[] = data?.groups ?? [];
  const roleText = (role: string | null) => (role === "candidate" ? "최종 1위 후보" : role === "standby" ? "예비 후보" : "대상 아님");

  return (
    <>
      <h1>현장 확인</h1>
      {!s.final_locked_at ? (
        <div className="card">
          <h3>최종 결과 확정</h3>
          <p className="small">
            4개 회차 결과가 모두 확정(또는 취소)되면 최종 결과를 확정하세요. 확정하면 참가자 화면에 1위 후보·예비 후보 안내가 나가고, 결과 정정과 가입이 막힙니다.
          </p>
          <p className="small muted">
            결과 확정 {overview.progress.resolved}/{overview.progress.total} · 확인 장소: {s.verify_location ?? "미설정"} · 마감: {fmtTime(s.verify_deadline)}
          </p>
          <button className="btn primary" onClick={() => act(() => api("admin/final/lock", { body: {} }), "최종 결과를 확정했습니다.", "최종 결과를 확정할까요?")}>
            최종 결과 확정
          </button>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="spread">
              <div className="small">
                최종 확정 {fmtTime(s.final_locked_at)} · 확인 장소 <b>{s.verify_location ?? "미설정"}</b> · 마감 <b>{fmtTime(s.verify_deadline)}</b>
                <div className="muted">
                  1위 그룹 {groups[0] ?? "-"}점
                  {s.succession_enabled && groups.length > 1 && ` · 예비 그룹 ${groups.slice(1, 1 + s.standby_groups).join(", ")}점`}
                </div>
              </div>
              <button className="btn sm danger" onClick={() => act(() => api("admin/final/unlock", { body: {} }), "최종 확정을 해제했습니다.", "최종 확정을 해제할까요? (결과 정정이 필요할 때만)")}>
                확정 해제
              </button>
            </div>
          </div>

          <div className="grid2" style={{ marginTop: 16 }}>
            <div className="card">
              <h3>실물 팔찌 확인</h3>
              <form className="row" onSubmit={lookup}>
                <input className="input mono" placeholder="팔찌에 적힌 번호" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                <button className="btn">조회</button>
              </form>
              {err && <p className="err">{err}</p>}
              {found && (
                <div style={{ marginTop: 12 }}>
                  <div className="spread">
                    <b>참가번호 {found.public_no}</b>
                    <span className={`badge ${found.role ? "gold" : ""}`}>{roleText(found.role)}</span>
                  </div>
                  <p className="small">
                    {found.score}점 · {found.rank ? `${found.rank}위` : "순위 없음"}
                    {found.verified_at && <> · <span className="badge hit">확인 완료 {fmtTime(found.verified_at)}</span></>}
                  </p>
                  {found.role && !found.verified_at && (
                    <>
                      <label className="check">
                        <input type="checkbox" checked={tgOk} onChange={(e) => setTgOk(e.target.checked)} />
                        <span>
                          텔레그램 <b>@{found.telegram}</b> 계정 소유 확인 (예: 참가자가 운영 계정으로 메시지 전송)
                        </span>
                      </label>
                      <label className="check">
                        <input type="checkbox" checked={walletOk} onChange={(e) => setWalletOk(e.target.checked)} />
                        <span>
                          지갑주소를 참가자와 함께 재확인
                          <div className="mono small">{found.wallet}</div>
                        </span>
                      </label>
                      <input className="input" placeholder="메모 (선택)" value={note} onChange={(e) => setNote(e.target.value)} />
                      <button
                        className="btn ok block"
                        style={{ marginTop: 12 }}
                        disabled={!tgOk || !walletOk}
                        onClick={async () => {
                          const ok = await act(() => api("admin/verification/confirm", { body: { code, telegramChecked: tgOk, walletChecked: walletOk, note } }), `참가번호 ${found.public_no} 현장 확인 완료`);
                          if (ok) lookup();
                        }}
                      >
                        현장 확인 완료
                      </button>
                    </>
                  )}
                  {found.verified_at && (
                    <button className="btn sm danger" onClick={async () => (await act(() => api("admin/verification/revoke", { body: { code } }), "확인을 취소했습니다.", "현장 확인을 취소할까요?")) && lookup()}>
                      확인 취소
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="card">
              <h3>확인 대상 ({data?.targets.length ?? 0}명)</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>참가번호</th>
                    <th>구분</th>
                    <th>점수</th>
                    <th>텔레그램</th>
                    <th>확인</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.targets.map((t: any) => (
                    <tr key={t.participant_id}>
                      <td className="num">{t.public_no}</td>
                      <td className="nowrap">{roleText(t.role)}</td>
                      <td className="num">{t.score}</td>
                      <td>@{t.telegram}</td>
                      <td>{t.verified_at ? <span className="badge hit">{fmtTime(t.verified_at)}</span> : <span className="badge">미확인</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ======================================================================= 보상·지급

function Awards({ overview, act }: Props) {
  const s = overview.settings;
  const [data, setData] = useState<any>(null);
  const [seed, setSeed] = useState("");
  const [tx, setTx] = useState<Record<number, string>>({});
  useEffect(() => {
    api("admin/awards").then(setData).catch(() => {});
  }, [overview]);
  const deadlinePassed = !s.verify_deadline || new Date(s.verify_deadline).getTime() <= new Date(overview.serverNow).getTime();

  if (!s.final_locked_at) return (
    <>
      <h1>보상 · 지급</h1>
      <p className="muted">최종 결과를 확정하고 현장 확인을 마친 뒤 보상을 결정합니다.</p>
    </>
  );

  return (
    <>
      <h1>보상 · 지급</h1>
      {!data?.decision ? (
        <div className="card">
          <h3>보상 결정</h3>
          <ul className="small">
            <li>현장 확인을 마친 1위가 {s.max_winners}명 이하 → 전원 균등 분배</li>
            <li>{s.max_winners}명 초과 → {s.max_winners}명 추첨 후 균등 분배 (sha256(시드:참가번호) 오름차순)</li>
            <li>{s.succession_enabled ? `1위 확인자가 없으면 다음 점수 그룹(최대 ${s.standby_groups}개)으로 승계` : "1위 확인자가 없으면 당첨자 없음 (승계 미사용)"}</li>
            <li>
              총 {s.total_amount} {s.token_symbol} · 소수 {s.amount_decimals}자리에서 내림, 잔여분은 별도 표시
            </li>
          </ul>
          <label className="field">
            <span>추첨 시드 (선택) — 사전에 공지한 공개 난수(예: 특정 블록 해시). 비우면 서버가 무작위로 만들고 공개합니다.</span>
            <input className="input mono" value={seed} onChange={(e) => setSeed(e.target.value)} />
          </label>
          {!deadlinePassed && <p className="err">현장 확인 마감({fmtTime(s.verify_deadline)}) 전입니다.</p>}
          <button
            className="btn primary"
            onClick={() =>
              act(
                () => api("admin/awards/decide", { body: { seed: seed || undefined, force: !deadlinePassed } }),
                "보상을 결정했습니다.",
                deadlinePassed ? "보상을 결정할까요? 결정 후에는 현장 확인을 더 받을 수 없습니다." : "현장 확인 마감 전입니다. 그래도 지금 결정할까요?",
              )
            }
          >
            보상 결정{!deadlinePassed && " (마감 전 강제)"}
          </button>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="spread">
              <div>
                <h3 style={{ margin: 0 }}>{data.decision.note}</h3>
                <p className="small muted">
                  결정 {fmtTime(data.decision.decided_at)} · 1인당 {data.decision.amount_each ?? "-"} {s.token_symbol} · 잔여 {data.decision.remainder ?? "-"}
                </p>
                {data.decision.seed && (
                  <p className="small">
                    추첨 시드 <span className="mono">{data.decision.seed}</span>
                    <br />
                    추첨 대상 {data.decision.eligible.join(", ")} → 당첨 {data.decision.draw_winners.join(", ")}
                  </p>
                )}
              </div>
              <div className="row">
                <a className="btn" href="/api/admin/awards.csv">
                  지급 명단 CSV
                </a>
                <button
                  className="btn sm danger"
                  onClick={() => {
                    const why = window.prompt("보상 결정을 취소합니다(지급 기록이 없을 때만 가능). 사유를 입력하세요.");
                    if (why) act(() => api("admin/awards/reset", { body: { reason: why } }), "보상 결정을 취소했습니다.");
                  }}
                >
                  결정 취소
                </button>
              </div>
            </div>
          </div>
          {data.draws.length > 1 && (
            <div className="card" style={{ marginTop: 16 }}>
              <h3>전체 추첨 이력 ({data.draws.length}회 — 결정 취소 후 재추첨 포함, 참가자 공개용)</h3>
              <ul className="small">
                {data.draws.map((d: any) => (
                  <li key={d.id}>
                    {fmtTime(d.created_at)} · 시드 <span className="mono">{d.seed}</span> · 당첨 {d.winners.join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="small muted" style={{ marginTop: 16 }}>지갑·텔레그램은 현장 확인 때 확인한 값으로 고정되어 지급 명단에 들어갑니다.</p>
          <div className="card" style={{ padding: 8 }}>
            <table className="table">
              <thead>
                <tr>
                  <th>참가번호</th>
                  <th>텔레그램</th>
                  <th>지갑 ({s.network_label ?? s.network_type})</th>
                  <th>수량</th>
                  <th>지급</th>
                </tr>
              </thead>
              <tbody>
                {data.awards.map((a: any) => (
                  <tr key={a.id}>
                    <td className="num">{a.public_no}</td>
                    <td>@{a.telegram}</td>
                    <td className="mono small">{a.wallet}</td>
                    <td className="num">
                      {a.amount} {s.token_symbol}
                    </td>
                    <td>
                      {a.status === "paid" ? (
                        <div className="small">
                          <span className="badge hit">지급 완료</span> {fmtTime(a.paid_at)}
                          <div className="mono">{a.tx_hash}</div>
                          <button className="btn sm" onClick={() => act(() => api(`admin/awards/${a.id}/unpaid`, { body: {} }), "지급 기록을 되돌렸습니다.", "지급 기록을 되돌릴까요?")}>
                            되돌리기
                          </button>
                        </div>
                      ) : (
                        <div className="row">
                          <input className="input mono" placeholder="거래 해시" value={tx[a.id] ?? ""} onChange={(e) => setTx({ ...tx, [a.id]: e.target.value })} />
                          <button className="btn sm ok" disabled={!tx[a.id]} onClick={() => act(() => api(`admin/awards/${a.id}/paid`, { body: { txHash: tx[a.id] } }), "지급 완료로 기록했습니다.")}>
                            기록
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ======================================================================= 변경 이력

const ACTION_LABEL: Record<string, string> = {
  "settings.update": "설정 변경",
  "bracelet.generate": "팔찌 생성",
  "bracelet.import": "팔찌 등록",
  "pin.reset": "PIN 재설정",
  "round.update": "회차 수정",
  "round.open": "회차 시작",
  "round.reopen": "회차 재개",
  "round.close": "회차 마감",
  "round.cancel": "회차 취소",
  "candidate.withdraw": "후보 기권",
  "candidate.restore": "기권 취소",
  "result.set": "결과 등록",
  "result.correct": "결과 정정",
  "final.lock": "최종 확정",
  "final.unlock": "최종 확정 해제",
  "verify.confirm": "현장 확인",
  "verify.revoke": "현장 확인 취소",
  "award.decide": "보상 결정",
  "award.reset": "보상 결정 취소",
  "award.paid": "지급 기록",
  "award.unpaid": "지급 기록 취소",
};

function Audit() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    api("admin/audit").then(setRows).catch(() => setRows([]));
  }, []);
  return (
    <>
      <h1>변경 이력</h1>
      <div className="card" style={{ padding: 8 }}>
        <table className="table">
          <thead>
            <tr>
              <th>시각</th>
              <th>작업</th>
              <th>내용</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td className="small" style={{ whiteSpace: "nowrap" }}>{fmtTime(r.created_at)}</td>
                <td className="nowrap">{ACTION_LABEL[r.action] ?? r.action}</td>
                <td className="mono small">{JSON.stringify(r.detail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
