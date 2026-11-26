# 트레이딩 대회 우승자 예측 이벤트

현장 관객용 모바일 웹(참가자) + 운영자 대시보드. Next.js 16 · Postgres.

- 참가자: `/` — 팔찌 번호 + PIN 가입/로그인, 회차별 예측, 내 기록·순위·당첨 상태
- 운영자: `/admin` — 설정·보상 규칙, 팔찌, 회차·결과, 순위, 운영 데스크(PIN 재설정), 현장 확인, 보상·지급, 변경 이력

## 로컬 실행

```bash
npm install
npm run dev                                  # http://localhost:3000
npm run db:seed -- http://localhost:3000     # (선택) 테스트 데이터: 설정·후보·팔찌 20개
npm test                                     # 도메인 로직 테스트 (in-memory Postgres)
```

`DATABASE_URL`이 없으면 내장 Postgres(PGlite)가 `./.data/pglite`에 저장된다. 초기화하려면 서버를 끄고 `.data` 폴더를 지운다.

## 배포 (Vercel + Postgres)

1. Neon / Supabase 등에서 Postgres 생성 → **pooled 연결 URL**을 Vercel 환경변수 `DATABASE_URL`에 설정
2. Vercel에 배포. 테이블은 첫 요청 때 자동 생성된다(여러 번 실행해도 안전).
3. 실제 행사 전 `ADMIN_PASSWORD` 설정 → `/admin`, `/api/admin/*`에 Basic 인증(아이디 `admin`) 적용

선택: `DB_POOL_MAX`(기본 5) — 서버리스 인스턴스당 DB 연결 수.

현재 배포: Vercel 프로젝트 `prediction-kang88` → https://prediction.kang88.io
DB는 Neon(`prediction-kang88-db`, 싱가포르 `sin1`), 서버 함수도 `vercel.json`에서 `sin1`로 고정(DB와 같은 리전).
`main`에 push하면 자동으로 프로덕션 배포된다.

## 리허설 후 초기화

모든 참가자·예측·결과·팔찌·설정을 지우고 처음 상태로 되돌린다(되돌릴 수 없음). 테이블 구조는 유지되어 서버 재시작이 필요 없다.

```bash
npx vercel env pull .env.prod --environment production   # 운영 DB 주소 받기 (.env* 는 git 제외)
set -a; . ./.env.prod; set +a
npm run db:reset -- --confirm-reset
rm .env.prod
```

## 운영 순서

| 시점 | 할 일 (운영자 화면) |
|---|---|
| 행사 전 | 설정: 지급 네트워크 → 토큰·총수량·최대 당첨 인원(기본 5)·승계 여부 → 현장 확인 장소·마감 |
| 행사 전 | 팔찌: 무작위 코드 생성 → CSV로 인쇄 (또는 기존 코드 일괄 등록) |
| 행사 전 | 회차: 회차별 후보 등록 (1·2·4회차 8명, 3회차 4명) |
| 입장 시 | 설정: **가입 열기** (네트워크가 정해져 있어야 열림) |
| 각 회차 | **예측 시작** → 대회 시작 시 **지금 마감** → 공식 발표 후 **결과 확정** (공동 우승은 복수 선택) |
| 4회차 후 | 현장 확인: **최종 결과 확정** → 데스크에서 실물 팔찌 번호 조회 → 텔레그램 소유·지갑 재확인 → 확인 완료 |
| 확인 마감 후 | 보상·지급: (선택) 공개 시드 입력 → **보상 결정** → 지급 명단 CSV → 송금 후 거래 해시 기록 |

## 규칙이 코드로 강제되는 지점

- 첫 회차를 열면 보상 규칙(토큰·수량·최대 인원·승계)이 잠기고, 가입자가 생기면 네트워크가 잠긴다.
- 예측 마감은 DB 서버 시각 기준. 운영자 마감과 동시에 들어온 제출도 마감 후 커밋되지 않는다(회차 행 잠금).
- 점수는 저장하지 않고 예측·공식 결과로 매번 계산 → 결과 정정 시 중복 가산 없음. 정정은 사유 필수, 최종 확정 후 불가.
- 순위 대상은 1회 이상 예측한 참가자, 동점 같은 순위(1,1,3). 1위는 1점 이상만.
- 보상: 현장 확인한 1위가 최대 인원 이하면 전원, 초과면 `sha256(시드:참가번호)` 오름차순 추첨 → 균등 분배(최소 단위 내림, 잔여 표시).
- 승계 사용 시 다음 점수 그룹을 처음부터 "예비 후보"로 안내하고, 1위 확인자가 없을 때만 승계.
- 현장 확인을 받으면 참가자는 텔레그램·지갑을 수정할 수 없다.

## 구조

```
src/server/   도메인 로직 (auth, rounds, scoring, final, admin, me) + http 라우터 + db(PG/PGlite)
src/lib/      브라우저·서버 공용 (주소 검증, 코드 형식, 수량 계산, 표시 문구)
src/app/      참가자 화면(participant-app.tsx), 운영자 화면(admin/admin-app.tsx), API(api/[...path])
src/proxy.ts  ADMIN_PASSWORD 설정 시 관리자 Basic 인증
tests/        도메인 테스트 (vitest + in-memory PGlite)
```
