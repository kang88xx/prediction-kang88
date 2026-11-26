import { NextResponse, type NextRequest } from "next/server";
import { getDb, type Db } from "./db";
import { AppError, getSettings } from "./common";
import * as auth from "./auth";
import * as rounds from "./rounds";
import * as admin from "./admin";
import * as final from "./final";
import { leaderboard, roundProgress } from "./scoring";
import { buildMe, publicLeaderboard, publicSettings } from "./me";

export const SESSION_COOKIE = "pe_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 14; // 이틀 행사 + 지급 확인 기간

interface Ctx {
  db: Db;
  req: NextRequest;
  params: Record<string, string>;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  query: URLSearchParams;
}
type Handler = (c: Ctx) => Promise<unknown>;

const json = (data: unknown, status = 200) => NextResponse.json(data, { status });

function csv(name: string, body: string) {
  return new NextResponse(body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` },
  });
}

function withSession(res: NextResponse, token: string | null) {
  res.cookies.set(SESSION_COOKIE, token ?? "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: token ? SESSION_MAX_AGE : 0,
  });
  return res;
}

async function requireParticipant(c: Ctx): Promise<number> {
  const id = await auth.participantIdFromToken(c.db, c.req.cookies.get(SESSION_COOKIE)?.value);
  if (!id) throw new AppError(401, "로그인이 필요합니다.");
  return id;
}

const int = (v: unknown, label = "값") => {
  const n = Number(v);
  if (!Number.isInteger(n) || Math.abs(n) > 2_147_483_647) throw new AppError(400, `${label}이(가) 올바르지 않습니다.`);
  return n;
};

// ---------------------------------------------------------------- 라우트 표

const routes: [string, string, Handler][] = [
  // ---- 참가자 ----
  ["GET", "public", async ({ db }) => {
    const s = await getSettings(db);
    const { now, rounds: rs } = await rounds.listRounds(db);
    return {
      serverNow: now,
      settings: publicSettings(s),
      rounds: rs.map((r) => ({ id: r.id, title: r.title, dayLabel: r.day_label, points: r.points, phase: r.phase, candidateCount: r.candidate_count })),
    };
  }],
  ["POST", "auth/signup", async ({ db, body }) => {
    const { token } = await auth.signup(db, {
      code: String(body.code ?? ""),
      pin: String(body.pin ?? ""),
      telegram: String(body.telegram ?? ""),
      wallet: String(body.wallet ?? ""),
      agree: body.agree === true,
    });
    return withSession(json({ ok: true }), token);
  }],
  ["POST", "auth/login", async ({ db, body }) => {
    const { token } = await auth.login(db, String(body.code ?? ""), String(body.pin ?? ""));
    return withSession(json({ ok: true }), token);
  }],
  ["POST", "auth/logout", async ({ db, req }) => {
    await auth.logout(db, req.cookies.get(SESSION_COOKIE)?.value);
    return withSession(json({ ok: true }), null);
  }],
  ["GET", "me", async (c) => buildMe(c.db, await requireParticipant(c))],
  ["PATCH", "me", async (c) => {
    const id = await requireParticipant(c);
    await auth.updateProfile(c.db, id, {
      telegram: c.body.telegram === undefined ? undefined : String(c.body.telegram),
      wallet: c.body.wallet === undefined ? undefined : String(c.body.wallet),
    });
    return buildMe(c.db, id);
  }],
  ["PUT", "predictions", async (c) => {
    const id = await requireParticipant(c);
    const r = await rounds.submitPrediction(c.db, id, int(c.body.roundId, "회차"), int(c.body.candidateId, "후보"));
    return { ok: true, savedAt: r.savedAt };
  }],
  ["GET", "leaderboard", async (c) => {
    const id = await requireParticipant(c);
    return publicLeaderboard(await leaderboard(c.db), id);
  }],

  // ---- 운영자 ----
  ["GET", "admin/overview", async ({ db }) => {
    const [s, r, st, progress] = await Promise.all([getSettings(db), rounds.listRounds(db), admin.stats(db), roundProgress(db)]);
    return { serverNow: r.now, settings: s, rounds: r.rounds, stats: st, progress };
  }],
  ["PUT", "admin/settings", async ({ db, body }) => admin.updateSettings(db, body)],

  ["POST", "admin/bracelets/generate", async ({ db, body }) => admin.generateBracelets(db, int(body.count, "개수"))],
  ["POST", "admin/bracelets/import", async ({ db, body }) => admin.importBracelets(db, String(body.text ?? ""))],
  ["GET", "admin/bracelets", async ({ db, query }) =>
    admin.listBracelets(db, {
      search: query.get("search") ?? undefined,
      used: (query.get("used") as "all" | "used" | "unused") ?? "all",
      offset: Number(query.get("offset") ?? 0),
    })],
  ["GET", "admin/bracelets.csv", async ({ db }) => csv("bracelets.csv", await admin.braceletsCsv(db))],

  ["GET", "admin/participants", async ({ db, query }) => admin.searchParticipants(db, query.get("q") ?? "")],
  ["POST", "admin/participants/reset-pin", async ({ db, body }) => auth.resetPin(db, String(body.code ?? ""), String(body.pin ?? ""))],

  ["PUT", "admin/rounds/:id", async ({ db, params, body }) => {
    await rounds.updateRound(db, int(params.id), body);
    return { ok: true };
  }],
  ["POST", "admin/rounds/:id/open", async ({ db, params }) => rounds.openRound(db, int(params.id)).then(() => ({ ok: true }))],
  ["POST", "admin/rounds/:id/close", async ({ db, params }) => rounds.closeRound(db, int(params.id)).then(() => ({ ok: true }))],
  ["POST", "admin/rounds/:id/cancel", async ({ db, params, body }) =>
    rounds.cancelRound(db, int(params.id), String(body.reason ?? "")).then(() => ({ ok: true }))],
  ["POST", "admin/rounds/:id/result", async ({ db, params, body }) => {
    const ids = Array.isArray(body.winnerIds) ? body.winnerIds.map((x: unknown) => int(x, "후보")) : [];
    await rounds.setResult(db, int(params.id), ids, body.reason ? String(body.reason) : undefined);
    return { ok: true };
  }],
  ["POST", "admin/candidates/:id/withdraw", async ({ db, params, body }) =>
    rounds.setCandidateWithdrawn(db, int(params.id), body.withdrawn !== false).then(() => ({ ok: true }))],

  ["GET", "admin/leaderboard", async ({ db }) => {
    const board = await leaderboard(db);
    const { rows } = await db.query<{ id: number; telegram: string }>("SELECT id, telegram FROM participants", []);
    const tg = new Map(rows.map((r) => [r.id, r.telegram]));
    return board.map((b) => ({ ...b, telegram: tg.get(b.participant_id) }));
  }],
  ["GET", "admin/history", async ({ db }) => admin.resultHistory(db)],
  ["GET", "admin/audit", async ({ db, query }) => admin.auditList(db, Number(query.get("offset") ?? 0))],

  ["POST", "admin/final/lock", async ({ db }) => final.lockFinal(db).then(() => ({ ok: true }))],
  ["POST", "admin/final/unlock", async ({ db }) => final.unlockFinal(db).then(() => ({ ok: true }))],
  ["GET", "admin/verification", async ({ db }) => final.verificationList(db)],
  ["GET", "admin/verification/lookup", async ({ db, query }) => final.lookupByBracelet(db, query.get("code") ?? "")],
  ["POST", "admin/verification/confirm", async ({ db, body }) =>
    final
      .verifyParticipant(db, String(body.code ?? ""), {
        telegramChecked: body.telegramChecked === true,
        walletChecked: body.walletChecked === true,
        note: body.note ? String(body.note) : undefined,
      })
      .then(() => ({ ok: true }))],
  ["POST", "admin/verification/revoke", async ({ db, body }) => final.unverifyParticipant(db, String(body.code ?? "")).then(() => ({ ok: true }))],

  ["GET", "admin/awards", async ({ db }) => final.listAwards(db)],
  ["GET", "admin/awards.csv", async ({ db }) => csv("payouts.csv", await final.awardsCsv(db))],
  ["POST", "admin/awards/decide", async ({ db, body }) =>
    final.decideAwards(db, { seed: body.seed ? String(body.seed) : undefined, force: body.force === true })],
  ["POST", "admin/awards/reset", async ({ db, body }) => final.resetAwards(db, String(body.reason ?? "")).then(() => ({ ok: true }))],
  ["POST", "admin/awards/:id/paid", async ({ db, params, body }) => final.markPaid(db, int(params.id), String(body.txHash ?? "")).then(() => ({ ok: true }))],
  ["POST", "admin/awards/:id/unpaid", async ({ db, params }) => final.markUnpaid(db, int(params.id)).then(() => ({ ok: true }))],
];

function match(method: string, path: string): { handler: Handler; params: Record<string, string> } | null {
  const parts = path.split("/");
  for (const [m, pattern, handler] of routes) {
    if (m !== method) continue;
    const pp = pattern.split("/");
    if (pp.length !== parts.length) continue;
    const params: Record<string, string> = {};
    if (pp.every((seg, i) => (seg.startsWith(":") ? ((params[seg.slice(1)] = decodeURIComponent(parts[i])), true) : seg === parts[i]))) {
      return { handler, params };
    }
  }
  return null;
}

export async function dispatch(req: NextRequest, pathParts: string[]): Promise<Response> {
  const path = pathParts.join("/");
  try {
    const m = match(req.method, path);
    if (!m) return json({ error: "Not found" }, 404);
    let body: Record<string, unknown> = {};
    if (req.method !== "GET") {
      // CSRF 방어: 다른 사이트의 폼 전송(text/plain 등)과 교차 출처 요청을 거부한다.
      if (req.headers.get("sec-fetch-site") === "cross-site") return json({ error: "허용되지 않은 요청입니다." }, 403);
      if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return json({ error: "Content-Type은 application/json이어야 합니다." }, 415);
      }
      const text = await req.text();
      if (text) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return json({ error: "요청 형식이 올바르지 않습니다." }, 400);
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return json({ error: "요청 형식이 올바르지 않습니다." }, 400);
        }
        body = parsed as Record<string, unknown>;
      }
    }
    const db = await getDb();
    const out = await m.handler({ db, req, params: m.params, body, query: req.nextUrl.searchParams });
    return out instanceof Response ? out : json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof AppError) return json({ error: e.message }, e.status);
    if (e instanceof URIError) return json({ error: "잘못된 경로입니다." }, 400);
    console.error(`[api] ${req.method} /${path}`, e);
    return json({ error: "서버 오류가 발생했습니다. 잠시 후 다시 시도하세요." }, 500);
  }
}
