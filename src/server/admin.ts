import { randomInt } from "node:crypto";
import type { Db, Queryable } from "./db";
import { audit, bad, conflict, getSettings, type Settings } from "./common";
import { leaderboard } from "./scoring";
import { csvEscape } from "./final";
import { CODE_ALPHABET, CODE_LENGTH, NETWORK_TYPES, normalizeCode, parseAmount, type NetworkType } from "@/lib/validation";

export interface SettingsPatch {
  event_name?: string;
  network_type?: NetworkType | null;
  network_label?: string | null;
  token_symbol?: string | null;
  total_amount?: string | null;
  amount_decimals?: number;
  max_winners?: number;
  succession_enabled?: boolean;
  standby_groups?: number;
  verify_location?: string | null;
  verify_deadline?: string | null;
  signup_open?: boolean;
}

const NETWORK_FIELDS = ["network_type", "network_label"] as const;
const RULE_FIELDS = ["token_symbol", "total_amount", "amount_decimals", "max_winners", "succession_enabled", "standby_groups"] as const;
// 요청 본문의 키를 그대로 SQL 컬럼명으로 쓰므로 반드시 이 목록으로 제한한다.
const EDITABLE = new Set<string>([...NETWORK_FIELDS, ...RULE_FIELDS, "event_name", "verify_location", "verify_deadline", "signup_open"]);

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return (a ? new Date(a as string).getTime() : null) === (b ? new Date(b as string).getTime() : null);
  }
  return (a ?? null) === (b ?? null);
}

export async function updateSettings(db: Db, patch: SettingsPatch): Promise<Settings> {
  return db.tx(async (q) => {
    const s = await getSettings(q, true);
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || !EDITABLE.has(k)) continue;
      const cur = (s as unknown as Record<string, unknown>)[k];
      const val = typeof v === "string" ? v.trim() || null : v;
      if (k === "verify_deadline" ? sameValue(cur, val) : (cur ?? null) === (val ?? null)) continue;
      next[k] = val;
    }

    if ("event_name" in next && !next.event_name) throw bad("이벤트 이름을 입력하세요.");
    const changedNetwork = NETWORK_FIELDS.some((f) => f in next);
    if (changedNetwork) {
      const { rows } = await q.query<{ n: number }>("SELECT count(*)::int AS n FROM participants", []);
      if (rows[0].n > 0) throw conflict("이미 가입자가 있어 지급 네트워크를 바꿀 수 없습니다. (지갑주소를 이 네트워크 기준으로 받았음)");
      if ("network_type" in next && next.network_type !== null && !NETWORK_TYPES.some((n) => n.key === next.network_type)) {
        throw bad("지원하지 않는 네트워크 형식입니다.");
      }
    }
    const changedRules = RULE_FIELDS.filter((f) => f in next);
    if (changedRules.length && s.rules_locked_at) {
      throw conflict(`예측이 시작되어 보상 규칙(${changedRules.join(", ")})을 바꿀 수 없습니다.`);
    }
    const decimals = (next.amount_decimals as number | undefined) ?? s.amount_decimals;
    if ("amount_decimals" in next && (!Number.isInteger(decimals) || decimals < 0 || decimals > 18)) throw bad("소수 자릿수는 0~18입니다.");
    if (next.total_amount !== undefined || "amount_decimals" in next) {
      const total = (next.total_amount as string | null | undefined) ?? s.total_amount;
      if (total !== null && total !== undefined) {
        const units = parseAmount(String(total), decimals);
        if (units === null || units <= 0n) throw bad(`총 지급 수량은 0보다 큰 숫자(소수 ${decimals}자리 이내)여야 합니다.`);
      }
    }
    if ("max_winners" in next && !(Number.isInteger(next.max_winners) && (next.max_winners as number) >= 1)) throw bad("최대 당첨 인원은 1 이상입니다.");
    if ("standby_groups" in next && !(Number.isInteger(next.standby_groups) && (next.standby_groups as number) >= 1 && (next.standby_groups as number) <= 5)) {
      throw bad("예비 후보 그룹 수는 1~5입니다.");
    }
    if (next.signup_open === true && !((next.network_type as string | undefined) ?? s.network_type)) {
      throw conflict("지급 네트워크를 먼저 설정해야 가입을 열 수 있습니다. (지갑주소를 받기 전에 네트워크 공개)");
    }
    if (next.signup_open === true && s.final_locked_at) throw conflict("최종 확정 후에는 가입을 열 수 없습니다.");
    if ("verify_deadline" in next && next.verify_deadline !== null) {
      const d = new Date(next.verify_deadline as string);
      if (Number.isNaN(d.getTime())) throw bad("현장 확인 마감 시각 형식이 올바르지 않습니다.");
      next.verify_deadline = d;
    }

    const keys = Object.keys(next);
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
      await q.query(`UPDATE settings SET ${sets}, updated_at = now() WHERE id = 1`, keys.map((k) => next[k]));
      await audit(q, "settings.update", next);
    }
    return getSettings(q);
  });
}

// ---------------------------------------------------------------- 팔찌

export function generateCode(): string {
  let s = "";
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

async function insertCodes(q: Queryable, codes: string[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < codes.length; i += 500) {
    const chunk = codes.slice(i, i + 500);
    const r = await q.query("INSERT INTO bracelets (code) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING", [chunk]);
    added += r.rowCount;
  }
  return added;
}

export async function generateBracelets(db: Db, count: number): Promise<{ codes: string[] }> {
  if (!Number.isInteger(count) || count < 1 || count > 10000) throw bad("한 번에 1~10,000개까지 생성할 수 있습니다.");
  return db.tx(async (q) => {
    const codes = new Set<string>();
    while (codes.size < count) codes.add(generateCode());
    const list = [...codes];
    const added = await insertCodes(q, list);
    if (added !== list.length) throw conflict("코드 충돌이 발생했습니다. 다시 시도하세요.");
    await audit(q, "bracelet.generate", { count });
    return { codes: list };
  });
}

export async function importBracelets(db: Db, raw: string): Promise<{ added: number; duplicates: number; invalid: string[] }> {
  const items = raw.split(/[\s,;]+/).map(normalizeCode).filter(Boolean);
  const invalid = items.filter((c) => !/^[A-Z0-9]{8,32}$/.test(c));
  const valid = [...new Set(items.filter((c) => /^[A-Z0-9]{8,32}$/.test(c)))];
  if (!valid.length) throw bad("등록할 수 있는 코드가 없습니다. (영문·숫자 8~32자)");
  return db.tx(async (q) => {
    const added = await insertCodes(q, valid);
    await audit(q, "bracelet.import", { added, duplicates: valid.length - added, invalid: invalid.length });
    return { added, duplicates: valid.length - added, invalid };
  });
}

export async function listBracelets(q: Queryable, opts: { search?: string; used?: "all" | "used" | "unused"; offset?: number }) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.search) {
    params.push(`%${normalizeCode(opts.search)}%`);
    where.push(`b.code LIKE $${params.length}`);
  }
  if (opts.used === "used") where.push("b.participant_id IS NOT NULL");
  if (opts.used === "unused") where.push("b.participant_id IS NULL");
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(Math.max(0, opts.offset ?? 0));
  const { rows } = await q.query<{ code: string; used_at: Date | null; public_no: number | null; total: number }>(
    `SELECT b.code, b.used_at, p.public_no, count(*) OVER ()::int AS total
       FROM bracelets b LEFT JOIN participants p ON p.id = b.participant_id
       ${w} ORDER BY b.created_at, b.code LIMIT 100 OFFSET $${params.length}`,
    params,
  );
  return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _t, ...r }) => r) };
}

export async function braceletsCsv(q: Queryable): Promise<string> {
  const { rows } = await q.query<{ code: string; used_at: Date | null; public_no: number | null }>(
    "SELECT b.code, b.used_at, p.public_no FROM bracelets b LEFT JOIN participants p ON p.id = b.participant_id ORDER BY b.created_at, b.code",
    [],
  );
  const fmt = (c: string) => (c.length === 10 ? `${c.slice(0, 5)}-${c.slice(5)}` : c);
  return "﻿" + ["팔찌코드,가입여부,참가번호,가입시각", ...rows.map((r) => [fmt(r.code), r.used_at ? "가입" : "미사용", r.public_no, r.used_at].map(csvEscape).join(","))].join("\n");
}

// ---------------------------------------------------------------- 참가자 / 통계 / 로그

export async function searchParticipants(q: Queryable, term: string) {
  const t = term.trim();
  if (!t) return [];
  const board = await leaderboard(q);
  const { rows } = await q.query<{
    id: number;
    public_no: number;
    bracelet_code: string;
    telegram: string;
    wallet: string;
    created_at: Date;
    locked: boolean;
    sessions: number;
  }>(
    `SELECT p.id, p.public_no, p.bracelet_code, p.telegram, p.wallet, p.created_at,
            COALESCE(p.locked_until > now(), false) AS locked,
            (SELECT count(*)::int FROM sessions s WHERE s.participant_id = p.id AND s.revoked_at IS NULL) AS sessions
       FROM participants p
      WHERE p.bracelet_code = $1 OR p.public_no::text = $2 OR lower(p.telegram) = lower($3) OR lower(p.wallet) = lower($2)
      LIMIT 20`,
    [normalizeCode(t), t, t.replace(/^@/, "")],
  );
  return rows.map((r) => {
    const b = board.find((x) => x.participant_id === r.id);
    return { ...r, score: b?.score ?? 0, rank: b?.rank ?? null, tied: b?.tied ?? false };
  });
}

export async function stats(q: Queryable) {
  const [{ rows: totals }, { rows: perRound }, { rows: dist }] = await Promise.all([
    q.query<{ bracelets: number; used: number; participants: number; active_sessions: number }>(
      `SELECT (SELECT count(*)::int FROM bracelets) AS bracelets,
              (SELECT count(*)::int FROM bracelets WHERE participant_id IS NOT NULL) AS used,
              (SELECT count(*)::int FROM participants) AS participants,
              (SELECT count(DISTINCT participant_id)::int FROM sessions WHERE revoked_at IS NULL) AS active_sessions`,
      [],
    ),
    q.query<{ round_id: number; predictions: number }>(
      "SELECT round_id, count(*)::int AS predictions FROM predictions GROUP BY round_id",
      [],
    ),
    q.query<{ round_id: number; candidate_id: number; n: number }>(
      "SELECT round_id, candidate_id, count(*)::int AS n FROM predictions GROUP BY round_id, candidate_id",
      [],
    ),
  ]);
  return { ...totals[0], perRound, distribution: dist };
}

export async function auditList(q: Queryable, offset = 0) {
  const { rows } = await q.query<{ id: number; action: string; detail: unknown; created_at: Date }>(
    "SELECT id, action, detail, created_at FROM audit_log ORDER BY id DESC LIMIT 200 OFFSET $1",
    [Math.max(0, offset)],
  );
  return rows;
}

export async function resultHistory(q: Queryable) {
  const { rows } = await q.query<{
    id: number;
    round_id: number;
    action: string;
    before_ids: number[];
    after_ids: number[];
    reason: string | null;
    created_at: Date;
  }>("SELECT * FROM result_history ORDER BY id DESC", []);
  return rows;
}
