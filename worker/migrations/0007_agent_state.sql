-- 0007: 참여자별 턴 상태 라벨과 방 단위 마지막 확인 시각. core/schema.ts 의 room_members 와 같은 정의다.
-- 전부 추가(additive): 기존 테이블·행은 건드리지 않는다(기존 행은 turn_status='idle' 기본값, 나머지는 NULL).
-- 운영 D1은 첫 요청의 ensureSchema 가 core/migrate.ts 의 addedColumns 로 같은 컬럼을 붙이므로,
-- 이 파일은 새 DB·wrangler d1 migrations 경로용 정본이다.
-- 적용 순서 주의(0005 와 같다): ALTER TABLE 은 한 번만 적용된다(재실행하면 duplicate column).
-- 워커가 먼저 자동 이관한 DB(schema_version=7)에는 `wrangler d1 migrations apply` 를 다시 돌리지 않는다.
ALTER TABLE room_members ADD COLUMN turn_status TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE room_members ADD COLUMN turn_note TEXT;
ALTER TABLE room_members ADD COLUMN turn_seq INTEGER;
ALTER TABLE room_members ADD COLUMN turn_at INTEGER;
ALTER TABLE room_members ADD COLUMN last_seen_at INTEGER;
