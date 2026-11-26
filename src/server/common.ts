import type { Queryable } from "./db";
import type { NetworkType } from "@/lib/validation";

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const bad = (msg: string) => new AppError(400, msg);
export const conflict = (msg: string) => new AppError(409, msg);
export const notFound = (msg: string) => new AppError(404, msg);

export interface Settings {
  event_name: string;
  network_type: NetworkType | null;
  network_label: string | null;
  token_symbol: string | null;
  total_amount: string | null;
  amount_decimals: number;
  max_winners: number;
  succession_enabled: boolean;
  standby_groups: number;
  verify_location: string | null;
  verify_deadline: Date | null;
  signup_open: boolean;
  rules_locked_at: Date | null;
  final_locked_at: Date | null;
}

/** lock: true = FOR UPDATE(설정 변경·규칙 판정), "share" = FOR SHARE(설정 변경과 겹치지 않게만) */
export async function getSettings(q: Queryable, lock: boolean | "share" = false): Promise<Settings> {
  const { rows } = await q.query<Settings>(
    `SELECT event_name, network_type, network_label, token_symbol, total_amount::text AS total_amount, amount_decimals, max_winners, succession_enabled, standby_groups, verify_location,
            verify_deadline, signup_open, rules_locked_at, final_locked_at
       FROM settings WHERE id = 1 ${lock === "share" ? "FOR SHARE" : lock ? "FOR UPDATE" : ""}`,
    [],
  );
  const s = rows[0];
  return { ...s, total_amount: s.total_amount === null ? null : trimDecimal(s.total_amount) };
}

/** numeric 문자열의 불필요한 소수점 0 제거: "1000.500000" → "1000.5" */
export function trimDecimal(v: string): string {
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}

export async function dbNow(q: Queryable): Promise<Date> {
  const { rows } = await q.query<{ now: Date }>("SELECT now() AS now", []);
  return new Date(rows[0].now);
}

export async function audit(q: Queryable, action: string, detail: unknown): Promise<void> {
  await q.query("INSERT INTO audit_log (action, detail) VALUES ($1, $2)", [action, JSON.stringify(detail ?? null)]);
}

/** Postgres unique 위반(23505)인지 확인 */
export function isUniqueViolation(e: unknown, constraintPart?: string): boolean {
  const err = e as { code?: string; constraint?: string; message?: string };
  if (err?.code !== "23505") return false;
  if (!constraintPart) return true;
  return (err.constraint ?? err.message ?? "").includes(constraintPart);
}
