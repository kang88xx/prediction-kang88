import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db, Queryable } from "./db";
import { AppError, audit, bad, conflict, getSettings, isUniqueViolation } from "./common";
import { isValidPin, normalizeCode, normalizeTelegram, validateWallet } from "@/lib/validation";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 10;
export const SESSION_DAYS = 14; // 이틀 행사 + 지급 확인 기간

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pin, salt, 32);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(":");
  const hash = await scrypt(pin, Buffer.from(saltHex, "hex"), 32);
  return timingSafeEqual(hash, Buffer.from(hashHex, "hex"));
}

const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");

async function createSession(q: Queryable, participantId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await q.query("INSERT INTO sessions (token_hash, participant_id) VALUES ($1, $2)", [sha256hex(token), participantId]);
  return token;
}

export async function revokeSessions(q: Queryable, participantId: number): Promise<void> {
  await q.query("UPDATE sessions SET revoked_at = now() WHERE participant_id = $1 AND revoked_at IS NULL", [participantId]);
}

export async function participantIdFromToken(q: Queryable, token: string | undefined): Promise<number | null> {
  if (!token) return null;
  const { rows } = await q.query<{ participant_id: number }>(
    `SELECT participant_id FROM sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND created_at > now() - interval '${SESSION_DAYS} days'`,
    [sha256hex(token)],
  );
  return rows[0]?.participant_id ?? null;
}

export async function logout(q: Queryable, token: string | undefined): Promise<void> {
  if (token) await q.query("UPDATE sessions SET revoked_at = now() WHERE token_hash = $1", [sha256hex(token)]);
}

export interface SignupInput {
  code: string;
  pin: string;
  telegram: string;
  wallet: string;
  agree: boolean;
}

export async function signup(db: Db, input: SignupInput): Promise<{ token: string; participantId: number }> {
  const code = normalizeCode(input.code ?? "");
  if (!code) throw bad("팔찌 번호를 입력하세요.");
  if (!isValidPin(input.pin ?? "")) throw bad("PIN은 숫자 4~6자리로 입력하세요.");
  if (!input.agree) throw bad("참가 규정과 개인정보 수집·이용에 동의해야 가입할 수 있습니다.");
  const telegram = normalizeTelegram(input.telegram ?? "");
  if (!telegram) throw bad("텔레그램 핸들 형식이 올바르지 않습니다. (영문으로 시작, 영문·숫자·_ 5~32자)");

  const pinHash = await hashPin(input.pin);

  return db.tx(async (q) => {
    const s = await getSettings(q, "share"); // 네트워크 변경과 동시에 가입이 커밋되지 않게
    if (!s.network_type) throw new AppError(403, "아직 가입을 받지 않습니다. (지급 네트워크 미설정)");
    if (!s.signup_open) throw new AppError(403, "지금은 가입을 받지 않습니다.");
    if (s.final_locked_at) throw new AppError(403, "이벤트가 종료되어 가입할 수 없습니다.");

    const wallet = validateWallet(s.network_type, input.wallet ?? "");
    if (!wallet.ok) throw bad(wallet.error!);

    const { rows: br } = await q.query<{ participant_id: number | null }>(
      "SELECT participant_id FROM bracelets WHERE code = $1 FOR UPDATE",
      [code],
    );
    if (br.length === 0) throw bad("등록되지 않은 팔찌 번호입니다. 번호를 다시 확인하세요.");
    if (br[0].participant_id) throw conflict("이미 가입된 팔찌입니다. 로그인 탭에서 팔찌 번호와 PIN으로 로그인하세요.");

    const dup = await q.query("SELECT 1 FROM participants WHERE wallet_key = $1", [wallet.key]);
    if (dup.rows.length) throw conflict("이미 다른 참가자가 등록한 지갑주소입니다. 1인 1팔찌·1지갑만 참여할 수 있습니다.");

    let participantId: number;
    try {
      const { rows } = await q.query<{ id: number }>(
        `INSERT INTO participants (public_no, bracelet_code, pin_hash, telegram, wallet, wallet_key)
         VALUES (nextval('public_no_seq'), $1, $2, $3, $4, $5) RETURNING id`,
        [code, pinHash, telegram, input.wallet.trim(), wallet.key],
      );
      participantId = rows[0].id;
    } catch (e) {
      if (isUniqueViolation(e, "wallet")) throw conflict("이미 다른 참가자가 등록한 지갑주소입니다.");
      throw e;
    }
    await q.query("UPDATE bracelets SET participant_id = $1, used_at = now() WHERE code = $2", [participantId, code]);
    const token = await createSession(q, participantId);
    return { token, participantId };
  });
}

export async function login(db: Db, codeRaw: string, pin: string): Promise<{ token: string }> {
  const code = normalizeCode(codeRaw ?? "");
  if (!code || !pin) throw bad("팔찌 번호와 PIN을 입력하세요.");
  if (!isValidPin(pin)) throw bad("PIN은 숫자 4~6자리입니다.");

  // PIN을 검사하기 전에 시도 1회를 원자적으로 "예약"한다. 동시에 수백 개를 보내도
  // 잠금 기간당 최대 MAX_FAILED_LOGINS번만 PIN이 검사된다. (잠금이 끝나면 1부터 다시 센다)
  const { rows } = await db.query<{ id: number; pin_hash: string; failed_logins: number }>(
    // SET 식은 모두 갱신 전 행 값을 참조하며, 동시 요청은 행 잠금 뒤 최신 행으로 재평가된다.
    `UPDATE participants
        SET failed_logins = CASE WHEN locked_until <= now() THEN 1 ELSE failed_logins + 1 END,
            locked_until  = CASE WHEN (CASE WHEN locked_until <= now() THEN 1 ELSE failed_logins + 1 END) >= $2
                                 THEN now() + ($3 || ' minutes')::interval ELSE NULL END
      WHERE bracelet_code = $1 AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id, pin_hash, failed_logins`,
    [code, MAX_FAILED_LOGINS, String(LOCK_MINUTES)],
  );
  const p = rows[0];
  if (!p) {
    const exists = await db.query("SELECT 1 FROM participants WHERE bracelet_code = $1", [code]);
    if (!exists.rows.length) throw new AppError(401, "가입되지 않은 팔찌 번호입니다. 가입 탭에서 먼저 가입하세요.");
    throw new AppError(429, `PIN을 여러 번 틀려 잠시 잠겼습니다. ${LOCK_MINUTES}분 후 다시 시도하거나 운영 데스크에 문의하세요.`);
  }

  if (!(await verifyPin(pin, p.pin_hash))) {
    if (p.failed_logins >= MAX_FAILED_LOGINS) throw new AppError(429, `PIN을 ${MAX_FAILED_LOGINS}회 틀려 ${LOCK_MINUTES}분간 잠겼습니다.`);
    throw new AppError(401, `PIN이 맞지 않습니다. (${MAX_FAILED_LOGINS - p.failed_logins}회 남음)`);
  }

  return db.tx(async (q) => {
    // 검증한 해시가 그대로일 때만 성공. 데스크 PIN 재설정과 동시에 들어온 옛 PIN 로그인은 여기서 막힌다.
    const ok = await q.query("UPDATE participants SET failed_logins = 0, locked_until = NULL WHERE id = $1 AND pin_hash = $2 RETURNING id", [
      p.id,
      p.pin_hash,
    ]);
    if (!ok.rows.length) throw new AppError(401, "PIN이 방금 변경되었습니다. 새 PIN으로 다시 로그인하세요.");
    return { token: await createSession(q, p.id) };
  });
}

/** 운영 데스크: 실물 팔찌 확인 후 PIN 재설정. 기존 기기 로그인은 모두 해제된다. */
export async function resetPin(db: Db, codeRaw: string, newPin: string): Promise<{ publicNo: number }> {
  const code = normalizeCode(codeRaw ?? "");
  if (!isValidPin(newPin ?? "")) throw bad("새 PIN은 숫자 4~6자리로 입력하세요.");
  const pinHash = await hashPin(newPin);
  return db.tx(async (q) => {
    const { rows } = await q.query<{ id: number; public_no: number }>(
      `UPDATE participants SET pin_hash = $2, failed_logins = 0, locked_until = NULL, updated_at = now()
        WHERE bracelet_code = $1 RETURNING id, public_no`,
      [code, pinHash],
    );
    if (!rows[0]) throw bad("해당 팔찌로 가입한 참가자가 없습니다.");
    await revokeSessions(q, rows[0].id);
    await audit(q, "pin.reset", { publicNo: rows[0].public_no });
    return { publicNo: rows[0].public_no };
  });
}

/** 참가자 본인의 텔레그램/지갑 수정. 현장 확인을 받은 뒤에는 수정할 수 없다. */
export async function updateProfile(
  db: Db,
  participantId: number,
  input: { telegram?: string; wallet?: string },
): Promise<void> {
  await db.tx(async (q) => {
    const s = await getSettings(q, "share");
    // 현장 확인·보상 결정과 직렬화: 참가자 행을 잠근 뒤 확인 여부를 읽는다.
    await q.query("SELECT 1 FROM participants WHERE id = $1 FOR UPDATE", [participantId]);
    const v = await q.query("SELECT 1 FROM verifications WHERE participant_id = $1", [participantId]);
    if (v.rows.length) throw new AppError(403, "현장 확인을 마쳐 정보를 수정할 수 없습니다. 운영 데스크에 문의하세요.");
    const aw = await q.query("SELECT 1 FROM award_decision", []);
    if (aw.rows.length) throw new AppError(403, "보상이 확정되어 정보를 수정할 수 없습니다.");

    if (input.telegram !== undefined) {
      const t = normalizeTelegram(input.telegram);
      if (!t) throw bad("텔레그램 핸들 형식이 올바르지 않습니다.");
      await q.query("UPDATE participants SET telegram = $2, updated_at = now() WHERE id = $1", [participantId, t]);
    }
    if (input.wallet !== undefined) {
      const w = validateWallet(s.network_type!, input.wallet);
      if (!w.ok) throw bad(w.error!);
      const dup = await q.query("SELECT 1 FROM participants WHERE wallet_key = $1 AND id <> $2", [w.key, participantId]);
      if (dup.rows.length) throw conflict("이미 다른 참가자가 등록한 지갑주소입니다.");
      try {
        await q.query("UPDATE participants SET wallet = $2, wallet_key = $3, updated_at = now() WHERE id = $1", [
          participantId,
          input.wallet.trim(),
          w.key,
        ]);
      } catch (e) {
        if (isUniqueViolation(e, "wallet")) throw conflict("이미 다른 참가자가 등록한 지갑주소입니다.");
        throw e;
      }
    }
  });
}
