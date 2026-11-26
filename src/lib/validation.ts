import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes, bytesToHex } from "@noble/hashes/utils.js";

export type NetworkType = "EVM" | "SOLANA" | "TRON";

export const NETWORK_TYPES: { key: NetworkType; label: string; hint: string }[] = [
  { key: "EVM", label: "EVM 계열 (Ethereum, BNB Chain, Base, Arbitrum 등)", hint: "0x로 시작하는 42자리 주소" },
  { key: "SOLANA", label: "Solana", hint: "32~44자리 Base58 주소" },
  { key: "TRON", label: "TRON (TRC-20)", hint: "T로 시작하는 34자리 주소" },
];

// ---------- 팔찌 코드 ----------
// 혼동되는 문자(0/O, 1/I/L)를 뺀 31자. 10자리 = 약 49.5비트 → 추측 불가.
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 10;

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

export function formatCode(code: string): string {
  return code.length === 10 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

export function isValidCodeShape(code: string): boolean {
  return new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(code);
}

// ---------- PIN ----------
export function isValidPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin);
}

// ---------- 텔레그램 ----------
export function normalizeTelegram(input: string): string | null {
  const h = input.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "");
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(h) ? h : null;
}

// ---------- 지갑주소 ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Decode(s: string): Uint8Array | null {
  if (!s) return null;
  let n = 0n;
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

function isEvmChecksumValid(addr: string): boolean {
  const body = addr.slice(2);
  const hash = bytesToHex(keccak_256(utf8ToBytes(body.toLowerCase())));
  for (let i = 0; i < 40; i++) {
    const c = body[i];
    if (/[a-f]/.test(c) && parseInt(hash[i], 16) > 7) return false;
    if (/[A-F]/.test(c) && parseInt(hash[i], 16) <= 7) return false;
  }
  return true;
}

export interface WalletCheck {
  ok: boolean;
  /** 중복 판정용 정규화 값 */
  key?: string;
  error?: string;
}

export function validateWallet(type: NetworkType, raw: string): WalletCheck {
  const addr = raw.trim();
  if (!addr) return { ok: false, error: "지갑주소를 입력하세요." };
  switch (type) {
    case "EVM": {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return { ok: false, error: "0x로 시작하는 42자리 EVM 주소가 아닙니다." };
      const body = addr.slice(2);
      const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
      if (mixed && !isEvmChecksumValid(addr)) return { ok: false, error: "주소 체크섬이 맞지 않습니다. 복사한 주소를 다시 확인하세요." };
      if (/^0x0{40}$/.test(addr)) return { ok: false, error: "사용할 수 없는 주소입니다." };
      return { ok: true, key: addr.toLowerCase() };
    }
    case "SOLANA": {
      const b = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr) ? base58Decode(addr) : null;
      if (!b || b.length !== 32) return { ok: false, error: "올바른 Solana 주소가 아닙니다." };
      return { ok: true, key: addr };
    }
    case "TRON": {
      const b = /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr) ? base58Decode(addr) : null;
      if (!b || b.length !== 25 || b[0] !== 0x41) return { ok: false, error: "올바른 TRON 주소가 아닙니다." };
      const check = sha256(sha256(b.slice(0, 21))).slice(0, 4);
      if (!check.every((v, i) => v === b[21 + i])) return { ok: false, error: "주소 체크섬이 맞지 않습니다. 복사한 주소를 다시 확인하세요." };
      return { ok: true, key: addr };
    }
  }
}

// ---------- 토큰 수량 (소수 문자열, BigInt 연산) ----------
export function parseAmount(s: string, decimals: number): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) return null;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > decimals) return null;
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export function formatAmount(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** 총 수량을 n명에게 균등 분배. 나눠떨어지지 않는 최소 단위 이하 잔여분은 따로 돌려준다. */
export function splitAmount(total: string, n: number, decimals: number): { each: string; remainder: string } {
  const units = parseAmount(total, decimals);
  if (units === null) throw new Error("총 수량 형식이 올바르지 않습니다.");
  const each = units / BigInt(n);
  return { each: formatAmount(each, decimals), remainder: formatAmount(units - each * BigInt(n), decimals) };
}
