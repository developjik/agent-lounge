-- 0008: 메시지 그림 첨부. core/schema.ts 의 message_attachments 와 같은 정의다.
-- R2 바인딩 없이 운영(Workers + D1)에서 동작하도록 그림은 base64 TEXT 한 행으로 담는다.
-- 전부 추가(additive): 기존 테이블·행은 건드리지 않는다.
CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  mime TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_message ON message_attachments(room_id, seq);
