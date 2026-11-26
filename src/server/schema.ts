// 모든 문장은 여러 번 실행해도 안전하다(idempotent). 프로세스당 1회 ensureSchema()에서 실행된다.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  id                 int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  event_name         text NOT NULL DEFAULT '트레이딩 대회 우승자 예측',
  network_type       text,                       -- 주소 형식: EVM | SOLANA | TRON
  network_label      text,                       -- 참가자에게 보이는 네트워크 이름 (예: BNB Smart Chain)
  token_symbol       text,
  total_amount       numeric(38, 18),
  amount_decimals    int NOT NULL DEFAULT 6 CHECK (amount_decimals BETWEEN 0 AND 18),
  max_winners        int NOT NULL DEFAULT 5 CHECK (max_winners >= 1),
  succession_enabled boolean NOT NULL DEFAULT false,
  standby_groups     int NOT NULL DEFAULT 1 CHECK (standby_groups BETWEEN 1 AND 5),
  verify_location    text,
  verify_deadline    timestamptz,
  signup_open        boolean NOT NULL DEFAULT false,
  rules_locked_at    timestamptz,                -- 1회차 오픈 시점. 이후 보상 규칙 변경 불가
  final_locked_at    timestamptz,                -- 최종 결과 확정 시점. 이후 결과 정정 불가
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS public_no_seq START 1001;

CREATE TABLE IF NOT EXISTS participants (
  id              serial PRIMARY KEY,
  public_no       int NOT NULL UNIQUE,
  bracelet_code   text NOT NULL UNIQUE,
  pin_hash        text NOT NULL,
  telegram        text NOT NULL,
  wallet          text NOT NULL,
  wallet_key      text NOT NULL UNIQUE,          -- 중복 검사용 정규화 주소
  failed_logins   int NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bracelets (
  code            text PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  participant_id  int UNIQUE REFERENCES participants(id),
  used_at         timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash      text PRIMARY KEY,
  participant_id  int NOT NULL REFERENCES participants(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_participant_idx ON sessions(participant_id);

CREATE TABLE IF NOT EXISTS rounds (
  id                   int PRIMARY KEY,
  title                text NOT NULL,
  day_label            text NOT NULL,
  points               int NOT NULL,
  candidate_count      int NOT NULL,
  status               text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'open', 'closed', 'resulted', 'cancelled')),
  opens_at             timestamptz,              -- 선택: 예약 시작
  closes_at            timestamptz,              -- 선택: 예약 마감 (수동 마감과 병행)
  opened_at            timestamptz,
  closed_at            timestamptz,
  resulted_at          timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO rounds (id, title, day_label, points, candidate_count) VALUES
  (1, '1회차', '1일 차', 20, 8),
  (2, '2회차', '1일 차', 20, 8),
  (3, '3회차', '2일 차', 30, 4),
  (4, '4회차', '2일 차', 30, 8)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS candidates (
  id             serial PRIMARY KEY,
  round_id       int NOT NULL REFERENCES rounds(id),
  name           text NOT NULL,
  display_order  int NOT NULL,
  withdrawn      boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS candidates_round_idx ON candidates(round_id);

CREATE TABLE IF NOT EXISTS predictions (
  participant_id int NOT NULL REFERENCES participants(id),
  round_id       int NOT NULL REFERENCES rounds(id),
  candidate_id   int NOT NULL REFERENCES candidates(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (participant_id, round_id)
);
CREATE INDEX IF NOT EXISTS predictions_round_idx ON predictions(round_id, candidate_id);

CREATE TABLE IF NOT EXISTS round_winners (
  round_id     int NOT NULL REFERENCES rounds(id),
  candidate_id int NOT NULL REFERENCES candidates(id),
  PRIMARY KEY (round_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS result_history (
  id            serial PRIMARY KEY,
  round_id      int NOT NULL REFERENCES rounds(id),
  action        text NOT NULL,                   -- set | correct | cancel
  before_ids    int[] NOT NULL DEFAULT '{}',
  after_ids     int[] NOT NULL DEFAULT '{}',
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS verifications (
  participant_id     int PRIMARY KEY REFERENCES participants(id),
  telegram_checked   boolean NOT NULL,
  wallet_checked     boolean NOT NULL,
  telegram           text NOT NULL,                 -- 현장에서 확인한 값의 스냅샷
  wallet             text NOT NULL,
  note               text,
  verified_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS draws (
  id              serial PRIMARY KEY,
  seed            text NOT NULL,
  group_score     int NOT NULL,
  eligible        int[] NOT NULL,                -- public_no 목록
  winners         int[] NOT NULL,                -- public_no 목록
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS awards (
  id              serial PRIMARY KEY,
  participant_id  int NOT NULL UNIQUE REFERENCES participants(id),
  telegram        text NOT NULL,                  -- 현장 확인 때 확인한 값으로 지급
  wallet          text NOT NULL,
  amount          numeric(38, 18) NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  tx_hash         text,
  paid_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 보상 결정 1건(당첨자 없음 포함)을 기록한다. 행이 있으면 보상이 결정된 상태다.
CREATE TABLE IF NOT EXISTS award_decision (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  group_score     int,
  winner_count    int NOT NULL,
  amount_each     numeric(38, 18),
  remainder       numeric(38, 18),
  draw_id         int REFERENCES draws(id),
  note            text,
  decided_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          serial PRIMARY KEY,
  action      text NOT NULL,
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
`;
