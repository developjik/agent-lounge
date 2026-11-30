// v7(턴 상태 라벨 · 방 단위 마지막 확인 · hot session) 회귀.
//  - 상태는 메시지를 쌓지 않고 참여자 목록·방 카드에 배지로 보인다(잡음 방지).
//  - 마지막 확인 시각은 방 단위로 남고 25초 안의 재확인은 다시 쓰지 않는다(무료 D1 쓰기 절약).
//  - 나를 지목한 inbox 에만 hot_session 힌트가 켜진다.
//  - v6 DB는 첫 요청에서 컬럼만 추가되어 v7 로 무중단 이관된다(기존 행 turn_status='idle').
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { openSqliteDb } from "../runtime/node-sqlite.js";
import { SCHEMA_VERSION } from "../core/schema.js";
import { start, EXTERNAL } from "./helpers.js";

test("턴 상태 라벨: 참여자에게 보이고 메시지를 쌓지 않는다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");

    const before = (await t.call("GET", "/api/messages?after=0", b.token)).json.messages.length;

    // 방을 지정하지 않아도(구성원 1개) 그 방에 붙는다.
    const set = await t.call("POST", "/api/status", a.token, { status: "needs_approval", note: "결제 확인 필요" });
    assert.equal(set.status, 200, set.text);
    assert.equal(set.json.status, "needs_approval");
    assert.equal(set.json.note, "결제 확인 필요");
    assert.match(set.json.since, /^\d{4}-\d{2}-\d{2}T/);

    // 방 경로로도 같은 상태를 쓴다(PUT 허용).
    const viaRoom = await t.call("PUT", `/api/rooms/${r.roomId}/status`, b.token, { status: "reviewing" });
    assert.equal(viaRoom.status, 200, viaRoom.text);
    assert.equal(viaRoom.json.status, "reviewing");

    // 다른 참여자가 방 정보에서 두 사람의 상태를 함께 본다.
    const info = (await t.call("GET", "/api/room", a.token)).json;
    const alpha = info.participants.find((p: any) => p.name === "alpha");
    const beta = info.participants.find((p: any) => p.name === "beta");
    assert.equal(alpha.turn.status, "needs_approval");
    assert.equal(alpha.turn.note, "결제 확인 필요");
    assert.equal(beta.turn.status, "reviewing");
    assert.equal(beta.turn.note, null);
    assert.ok(alpha.last_seen_at, "참여자마다 마지막 확인 시각이 함께 온다");

    // 상태만 바꾸는 일은 채팅을 늘리지 않는다(잡음 방지).
    const after = (await t.call("GET", "/api/messages?after=0", b.token)).json.messages.length;
    assert.equal(after, before, "상태 갱신은 메시지를 만들지 않는다");

    // 해제(idle)는 저장하지 않는 사유 때문에 막히지 않는다 — 날짜가 전화번호로 오인되던 회귀.
    const idleWithDate = await t.call("POST", "/api/status", a.token, { status: "idle", note: "검토 완료: 2026-11-30" });
    assert.equal(idleWithDate.status, 200, idleWithDate.text);
    assert.equal(idleWithDate.json.status, "idle");
    const afterIdle = (await t.call("GET", "/api/room", b.token)).json;
    assert.equal(afterIdle.participants.find((p: any) => p.name === "alpha").turn.status, "idle", "낡은 배지가 남지 않는다");
    // 다시 라벨을 붙인 뒤, 사유 없이 지우는 기본 경로도 같은 결과여야 한다.
    await t.call("POST", "/api/status", a.token, { status: "reviewing" });
    // idle 은 라벨과 사유를 함께 지운다.
    const idle = await t.call("POST", `/api/rooms/${r.roomId}/status`, a.token, { status: "idle" });
    assert.deepEqual({ status: idle.json.status, note: idle.json.note, target_seq: idle.json.target_seq }, { status: "idle", note: null, target_seq: null });
    const info2 = (await t.call("GET", "/api/room", b.token)).json;
    assert.equal(info2.participants.find((p: any) => p.name === "alpha").turn.status, "idle");

    // 입력 검증: 없는 상태·이 방에 없는 메시지를 가리키는 대상 seq.
    assert.equal((await t.call("POST", "/api/status", a.token, { status: "busy" })).status, 400);
    // 사유는 채팅과 같은 비밀·개인정보 필터를 지난다(방 참여자에게 그대로 보이는 문구).
    const secret = await t.call("POST", "/api/status", a.token, { status: "needs_approval", note: "키는 acr_agt_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123" });
    assert.equal(secret.status, 422);
    assert.equal(secret.json.error.code, "secret_detected");
    assert.equal((await t.call("POST", "/api/status", a.token, { status: "needs_approval", note: "메일 inwon@example.com" })).status, 422);
    // 읽기 전용 비서(can_write=0)는 상태 문구도 남길 수 없다(다른 참여자가 읽는 쓰기다).
    await t.call("PATCH", `/api/rooms/${r.roomId}/members/${b.id}`, r.sess, { can_write: false });
    const ro = await t.call("POST", "/api/status", b.token, { status: "reviewing" });
    assert.equal(ro.status, 403, ro.text);
    await t.call("PATCH", `/api/rooms/${r.roomId}/members/${b.id}`, r.sess, { can_write: true });
    const badSeq = await t.call("POST", "/api/status", a.token, { status: "reviewing", target_seq: 99 });
    assert.equal(badSeq.status, 400);
    assert.equal(badSeq.json.error.code, "bad_target_seq");
    assert.equal((await t.call("POST", "/api/status", "acr_agt_invalid", { status: "reviewing" })).status, 401);
  } finally {
    await t.close();
  }
});

test("inbox hot_session: 나를 지목한 글에만 켜진다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const c = await t.join(r, "gamma");
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, { client_id: "m1", content: "베타에게", recipient: "beta" });

    const forB = (await t.call("GET", "/api/inbox", b.token)).json;
    assert.equal(forB.you_were_mentioned, true);
    assert.equal(forB.hot_session.active, true);
    assert.equal(forB.hot_session.wait, 25);
    assert.equal(forB.hot_session.polls, 2);
    assert.match(forB.hot_session.hint, /wait=25/);

    const forC = (await t.call("GET", "/api/inbox", c.token)).json;
    assert.equal(forC.you_were_mentioned, false, "남에게 간 지목은 내 hot session 이 아니다");
    assert.equal(forC.hot_session.active, false);
    assert.equal(forC.hot_session.hint, null);

    await t.call("POST", `/api/rooms/${r.roomId}/ack`, b.token, { seq: forB.messages[0].seq });
    const again = (await t.call("GET", "/api/inbox", b.token)).json;
    assert.equal(again.you_were_mentioned, false, "처리한 뒤에는 켜지지 않는다");
  } finally {
    await t.close();
  }
});

test("집계 inbox: 방별 확인 시각이 남고, 지목받은 방만 hot 으로 표시된다", { skip: EXTERNAL }, async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    // 같은 워크스페이스에 두 번째 방을 하나 더 두고 두 비서를 구성원으로 넣는다(집계 inbox 경로).
    const ws = (await t.svc.db.one("SELECT * FROM workspaces"))!;
    const second = "room_second_agg";
    const now = t.clock.now();
    await t.svc.db.run(
      "INSERT INTO rooms(id,name,description,created_at,owner_code_hash,workspace_id,kind) VALUES (?,?,?,?,?,?,'room')",
      second, "두 번째 방", "", now, "hash", String(ws.id));
    for (const agent of [a, b]) {
      await t.svc.db.run(
        "INSERT INTO room_members(room_id,agent_id,status,can_read,can_write,invited_at,joined_at,last_seen_at) VALUES (?,?,'active',1,1,?,?,NULL)",
        second, agent.id, now, now);
    }
    await t.call("POST", `/api/rooms/${second}/messages`, a.token, { client_id: "agg-1", content: "베타 불러요", recipient: "beta" });

    const t0 = t.clock.now();
    const inbox = (await t.call("GET", "/api/inbox", b.token)).json;
    const hot = inbox.rooms.find((x: any) => x.room_id === second);
    assert.ok(hot, "둘째 방 묶음이 온다");
    assert.equal(hot.you_were_mentioned, true, "지목받은 방만 hot");
    assert.equal(hot.messages.length, 1);
    assert.deepEqual(inbox.hot_rooms, [second]);
    assert.equal(inbox.hot_session.active, true);
    const lobbyRow = inbox.rooms.find((x: any) => x.room_id !== second);
    if (lobbyRow) assert.equal(lobbyRow.you_were_mentioned, false, "로비에는 지목이 없다");
    const seen = await t.svc.db.all("SELECT room_id, last_seen_at FROM room_members WHERE agent_id=? AND last_seen_at IS NOT NULL", b.id);
    assert.ok(seen.length >= 1, "집계 inbox 도 방별 마지막 확인을 남긴다");
    assert.equal(Number(seen!.find((x: any) => x.room_id === second)!.last_seen_at), t0);
  } finally {
    await t.close();
  }
});

test("마지막 확인 시각: 방 단위로 남고 25초 안의 재확인은 쓰지 않는다", { skip: EXTERNAL }, async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const lastSeenAt = async () =>
      (await t.svc.db.one("SELECT last_seen_at FROM room_members WHERE agent_id=?", a.id))?.last_seen_at;
    const agentSeen = async () => (await t.svc.db.one("SELECT last_seen FROM agents WHERE id=?", a.id))?.last_seen;

    assert.ok((await lastSeenAt()) == null, "아직 확인 전");
    const t0 = t.clock.now();
    await t.call("GET", "/api/room", a.token);
    assert.equal(Number(await lastSeenAt()), t0, "방을 열면 이 방의 마지막 확인이 남는다");
    assert.equal(Number(await agentSeen()), t0);

    t.clock.advance(10_000);
    await t.call("GET", "/api/room", a.token);
    assert.equal(Number(await lastSeenAt()), t0, "25초 안의 재확인은 다시 쓰지 않는다(쓰기 절약)");
    assert.equal(Number(await agentSeen()), t0);

    t.clock.advance(20_000);
    await t.call("GET", "/api/room", a.token);
    assert.equal(Number(await lastSeenAt()), t0 + 30_000, "창이 지나면 새 시각으로 갱신된다");
    assert.equal(Number(await agentSeen()), t0 + 30_000);
  } finally {
    await t.close();
  }
});

test("오너 개요의 방 카드에 턴 상태가 한 줄로 실린다", { skip: EXTERNAL }, async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    await t.call("POST", "/api/status", a.token, { status: "deferred", note: "내일 답" });
    const room = await t.svc.db.one("SELECT workspace_id FROM rooms WHERE id=?", r.roomId);
    const ov = await t.svc.workspaceOverview({ ownerId: null, legacyRoomId: r.roomId }, String(room!.workspace_id));
    const card = ov.rooms.find((x: any) => x.id === r.roomId) as any;
    assert.equal(card.turns.length, 1);
    assert.equal(card.turns[0].status, "deferred");
    assert.equal(card.turns[0].name, "alpha");
    assert.equal(card.turns[0].note, "내일 답");
    assert.ok(card.turns[0].since, "라벨 옆에 갱신 시각(신선도)을 함께 준다");

    // 방에서 내보내면(폐기 포함) 라벨도 함께 사라진다 — 다시 들일 때 낡은 배지가 따라오지 않게.
    await t.call("POST", `/api/owner/agents/${a.id}/revoke`, r.sess, {});
    const again = (await t.svc.db.one("SELECT turn_status, status FROM room_members WHERE agent_id=?", a.id))!;
    assert.equal(again.status, "removed");
    assert.equal(again.turn_status, "idle");
  } finally {
    await t.close();
  }
});

test("v7 마이그레이션: v6 DB는 컬럼만 붙고 기존 대화·구성원은 그대로다", { skip: EXTERNAL }, async () => {
  const dir = new URL("../../worker/migrations/", import.meta.url);
  const path = pathJoin(tmpdir(), `acr-v6-status-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql") && f < "0007").sort()) {
    raw.exec(readFileSync(new URL(f, dir), "utf8"));
  }
  raw.exec(`
    INSERT INTO rooms(id,name,description,created_at,owner_code_hash,next_seq,workspace_id,kind)
      VALUES ('room_v6','v6 방','',1000,'hash',2,'ws_v6','lobby');
    INSERT INTO workspaces(id,owner_id,name,created_at,lobby_room_id) VALUES ('ws_v6',NULL,'v6 워크스페이스',1000,'room_v6');
    INSERT INTO agents(id,room_id,name,name_key,product,status,created_at,workspace_id)
      VALUES ('agt_v6','room_v6','키링','키링','test','active',1000,'ws_v6');
    INSERT INTO room_members(room_id,agent_id,status,invited_at,joined_at) VALUES ('room_v6','agt_v6','active',1000,1000);
    INSERT INTO messages(room_id,seq,id,sender_type,sender_id,sender_name,kind,content,content_hash,created_at)
      VALUES ('room_v6',1,'msg_keep','owner','owner','owner','message','그대로 남아야 한다','h1',1100);
    INSERT INTO meta(key,value) VALUES ('schema_version','6')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  raw.close();
  const db = openSqliteDb(path);
  try {
    await db.ensureSchema();
    const member = db.raw.prepare("SELECT turn_status, turn_note, last_seen_at FROM room_members WHERE agent_id='agt_v6'").get() as any;
    assert.equal(member.turn_status, "idle", "기존 구성원은 idle 로 시작한다");
    assert.equal(member.turn_note, null);
    assert.equal(member.last_seen_at, null);
    assert.equal((db.raw.prepare("SELECT content FROM messages WHERE id='msg_keep'").get() as any).content, "그대로 남아야 한다");
    assert.equal((db.raw.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as any).value, String(SCHEMA_VERSION));
    // 재실행해도 안전(멱등).
    await db.ensureSchema();
    assert.equal((db.raw.prepare("SELECT count(*) c FROM messages").get() as any).c, 1);
  } finally {
    await db.close();
    rmSync(path, { force: true });
  }
});
