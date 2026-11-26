import { SCHEMA_SQL } from "./schema";

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** DATABASE_URL이 있으면 Postgres(node-postgres), 없으면 로컬 파일 기반 PGlite. */
export async function createDb(url: string | undefined, pgliteDir?: string): Promise<Db> {
  const db = url ? await createPgDb(url) : await createPgliteDb(pgliteDir);
  await db.tx(async (q) => {
    // 서버리스 인스턴스가 동시에 떠도 DDL이 겹치지 않게 잠근다.
    await q.query("SELECT pg_advisory_xact_lock(424242)");
    await q.query(SCHEMA_SQL);
  });
  return db;
}

async function createPgDb(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_MAX ?? 5),
    // 인증서 검증을 기본으로 한다. 공급자 인증서 체인 문제로 연결이 안 될 때만 DB_SSL_NO_VERIFY=1.
    ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: process.env.DB_SSL_NO_VERIFY !== "1" },
  });
  const run = async <T>(c: { query: typeof pool.query }, sql: string, params?: unknown[]) => {
    const r = await c.query(sql, params as unknown[]);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  };
  return {
    query: (sql, params) => run(pool, sql, params),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: (sql, params) => run(client, sql, params) });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPgliteDb(dir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const path = dir ?? "./.data/pglite";
  if (path !== "memory://") (await import("node:fs")).mkdirSync(path, { recursive: true });
  const pg = path === "memory://" ? new PGlite() : new PGlite(path);
  await pg.waitReady;
  // SCHEMA_SQL처럼 여러 문장은 exec, 파라미터가 있는 단일 문장은 query.
  const run = async <T>(
    c: { query: typeof pg.query; exec: typeof pg.exec },
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> => {
    if (!params || params.length === 0) {
      const results = await c.exec(sql);
      const last = results[results.length - 1];
      return { rows: (last?.rows ?? []) as T[], rowCount: last?.affectedRows ?? last?.rows.length ?? 0 };
    }
    const r = await c.query<T>(sql, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  };
  // PGlite는 단일 연결이므로 트랜잭션을 직렬화한다.
  return {
    query: (sql, params) => run(pg, sql, params),
    tx: (fn) => pg.transaction((t) => fn({ query: (sql, params) => run(t as never, sql, params) })),
    close: () => pg.close(),
  };
}

const g = globalThis as unknown as { __eventDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!g.__eventDb) {
    g.__eventDb = createDb(process.env.DATABASE_URL || undefined).catch((e) => {
      g.__eventDb = undefined;
      throw e;
    });
  }
  return g.__eventDb;
}
