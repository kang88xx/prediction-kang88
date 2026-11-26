import { describe, expect, it } from "vitest";
import { formatAmount, normalizeCode, normalizeTelegram, parseAmount, splitAmount, validateWallet } from "@/lib/validation";
import { rankSummary } from "@/lib/format";
import { generateCode } from "@/server/admin";
import { drawWinners } from "@/server/final";

describe("지갑주소 검증", () => {
  it("EVM: 소문자·체크섬 주소 허용, 잘못된 체크섬 거부", () => {
    expect(validateWallet("EVM", "0x52908400098527886e0f7030069857d2e4169ee7").ok).toBe(true);
    expect(validateWallet("EVM", "0x52908400098527886E0F7030069857D2E4169EE7").ok).toBe(true); // 전부 대문자
    expect(validateWallet("EVM", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed").ok).toBe(true); // EIP-55 예시
    expect(validateWallet("EVM", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD").ok).toBe(false);
    expect(validateWallet("EVM", "0x123").ok).toBe(false);
    expect(validateWallet("EVM", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed").key).toBe("0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed");
  });
  it("Solana: 32바이트 base58", () => {
    expect(validateWallet("SOLANA", "So11111111111111111111111111111111111111112").ok).toBe(true);
    expect(validateWallet("SOLANA", "0OIl").ok).toBe(false);
  });
  it("TRON: base58check", () => {
    expect(validateWallet("TRON", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t").ok).toBe(true); // USDT 컨트랙트
    expect(validateWallet("TRON", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u").ok).toBe(false);
  });
});

describe("입력 정규화", () => {
  it("팔찌 코드는 대문자·하이픈 제거", () => {
    expect(normalizeCode(" abcde-fghjk ")).toBe("ABCDEFGHJK");
  });
  it("생성 코드는 10자, 혼동 문자 없음", () => {
    for (let i = 0; i < 200; i++) expect(generateCode()).toMatch(/^[2-9A-HJKMNP-Z]{10}$/);
  });
  it("텔레그램 핸들", () => {
    expect(normalizeTelegram("@good_name")).toBe("good_name");
    expect(normalizeTelegram("https://t.me/good_name")).toBe("good_name");
    expect(normalizeTelegram("ab")).toBeNull();
    expect(normalizeTelegram("1abcde")).toBeNull();
  });
});

describe("토큰 수량 분배", () => {
  it("나눠떨어지지 않으면 최소 단위로 내림하고 잔여 반환", () => {
    expect(splitAmount("1000", 3, 6)).toEqual({ each: "333.333333", remainder: "0.000001" });
    expect(splitAmount("1000", 5, 6)).toEqual({ each: "200", remainder: "0" });
    expect(splitAmount("10", 3, 0)).toEqual({ each: "3", remainder: "1" });
  });
  it("소수 자릿수 초과 입력 거부", () => {
    expect(parseAmount("1.1234567", 6)).toBeNull();
    expect(formatAmount(parseAmount("12.5", 6)!, 6)).toBe("12.5");
  });
});

describe("추첨", () => {
  it("같은 seed면 같은 결과, 중복 없이 k명", () => {
    const pool = Array.from({ length: 30 }, (_, i) => 1001 + i);
    const a = drawWinners("seed-xyz", pool, 5);
    expect(a).toEqual(drawWinners("seed-xyz", [...pool].reverse(), 5));
    expect(new Set(a).size).toBe(5);
    expect(drawWinners("other-seed", pool, 5)).not.toEqual(a);
  });
});

describe("요약 문구", () => {
  it("기획서 예시와 동일", () => {
    expect(rankSummary({ rank: 2, tied: true, score: 50, resolvedRounds: 3, totalRounds: 4 })).toBe("공동 2위 · 50점 · 3/4회차 결과 확정");
  });
});
