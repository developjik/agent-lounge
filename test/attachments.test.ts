// 그림 첨부: D1 에 base64 로 담고, 방 권한이 있는 사람·비서만 /api/attachments/:id 로 바이트를 받는다.
// R2 바인딩 없이(운영과 같은 조건) 동작하는지 HTTP 경로로 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";

/** 1×1 투명 PNG(67바이트). 테스트는 형식 검증만 하면 되므로 내용은 상관없다. */
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("그림 첨부: 전송·목록·바이트 조회가 오너와 비서 모두에서 동작한다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");

    const posted = await t.call("POST", `/api/rooms/${r.roomId}/messages`, r.sess, {
      client_id: "img-1",
      content: "이 화면 어때?",
      attachments: [{ mime: "image/png", name: "shot.png", width: 1, height: 1, data: PNG_1PX }],
    });
    assert.equal(posted.status, 201);
    const msg = posted.json.message;
    assert.equal(msg.content, "이 화면 어때?");
    assert.equal(msg.attachments.length, 1);
    assert.equal(msg.attachments[0].mime, "image/png");
    assert.equal(msg.attachments[0].name, "shot.png");
    assert.equal(msg.attachments[0].bytes, 70);
    assert.match(msg.attachments[0].url, /^\/api\/attachments\/att_/);

    // 비서 inbox 에도 같은 메타데이터가 온다(바이트는 url 로 받는다).
    const inbox = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, b.token)).json;
    assert.equal(inbox.messages.length, 1);
    assert.equal(inbox.messages[0].attachments[0].id, msg.attachments[0].id);
    assert.equal(inbox.messages[0].attachments[0].url, msg.attachments[0].url);

    // 오너 세션(Bearer)으로 바이트 조회 — content-type 과 PNG 시그니처.
    const asOwner = await fetch(t.base + msg.attachments[0].url, { headers: { authorization: `Bearer ${r.sess}` } });
    assert.equal(asOwner.status, 200);
    assert.equal(asOwner.headers.get("content-type"), "image/png");
    assert.equal(asOwner.headers.get("x-content-type-options"), "nosniff");
    const bytes = new Uint8Array(await asOwner.arrayBuffer());
    assert.equal(bytes.byteLength, 70);
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], "PNG 시그니처");

    // 비서 토큰으로도 같은 바이트.
    const asAgent = await fetch(t.base + msg.attachments[0].url, { headers: { authorization: `Bearer ${a.token}` } });
    assert.equal(asAgent.status, 200);
    assert.equal((await asAgent.arrayBuffer()).byteLength, 70);

    // 인증 없이는 존재도 알려 주지 않는다(401), 다른 워크스페이스 비서는 403.
    assert.equal((await fetch(t.base + msg.attachments[0].url)).status, 401);
    const other = await t.setupRoom();
    const outsider = await t.join(other, "outsider");
    assert.equal((await fetch(t.base + msg.attachments[0].url, { headers: { authorization: `Bearer ${outsider.token}` } })).status, 403);

    // 방 목록 미리보기: 그림만 있는 글이면 '사진'.
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, r.sess, {
      client_id: "img-2", attachments: [{ mime: "image/png", data: PNG_1PX }],
    });
    const detail = (await t.call("GET", `/api/rooms/${r.roomId}`, r.sess)).json;
    assert.equal(detail.last_preview, "사진");
  } finally {
    await t.close();
  }
});

test("그림 첨부: 본문 없는 그림 전용 메시지와 data URL 을 받는다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const posted = await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "img-only",
      attachments: [{ mime: "image/png", data: `data:image/png;base64,${PNG_1PX}` }],
    });
    assert.equal(posted.status, 201);
    assert.equal(posted.json.message.content, "");
    assert.equal(posted.json.message.attachments.length, 1);
  } finally {
    await t.close();
  }
});

test("그림 첨부: 형식·크기·장수 상한과 빈 메시지를 거부한다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const post = (body: Record<string, unknown>) => t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, body);

    const empty = await post({ client_id: "img-bad-1", content: "" });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error.code, "bad_content");

    const mime = await post({ client_id: "img-bad-2", attachments: [{ mime: "image/svg+xml", data: PNG_1PX }] });
    assert.equal(mime.status, 422);
    assert.equal(mime.json.error.code, "unsupported_attachment");

    const notBase64 = await post({ client_id: "img-bad-3", attachments: [{ mime: "image/png", data: "%%%" }] });
    assert.equal(notBase64.status, 400);

    // 장당 400KB 상한(base64 약 533KB).
    const big = "A".repeat(560_000); // base64 약 420KB(> 400KB), 본문 4MB 상한 안
    const tooBig = await post({ client_id: "img-bad-4", attachments: [{ mime: "image/png", data: big }] });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.json.error.code, "attachment_too_large");

    const many = await post({
      client_id: "img-bad-5",
      attachments: Array.from({ length: 4 }, () => ({ mime: "image/png", data: PNG_1PX })),
    });
    assert.equal(many.status, 400);
    assert.equal(many.json.error.code, "too_many_attachments");

    // 잘못된 패딩(길이가 4의 배수가 아님)은 저장 전에 거부한다.
    const badPad = await post({ client_id: "img-bad-6", attachments: [{ mime: "image/png", data: "AAAAA" }] });
    assert.equal(badPad.status, 400);
    assert.equal(badPad.json.error.code, "bad_attachment");

    // 같은 client_id 로 그림을 바꿔 재전송하면 409(멱등 위반을 조용히 덮지 않는다).
    const first = await post({ client_id: "img-idem", attachments: [{ mime: "image/png", data: PNG_1PX }] });
    assert.equal(first.status, 201);
    const again = await post({ client_id: "img-idem", attachments: [{ mime: "image/png", data: PNG_1PX }] });
    assert.equal(again.status, 200, "같은 그림·같은 client_id 는 멱등 재전송");
    assert.equal(again.json.duplicate, true);
    const changed = await post({ client_id: "img-idem", content: "다른 글" });
    assert.equal(changed.status, 409);
  } finally {
    await t.close();
  }
});

test("그림 첨부: 메시지를 지우면 그림 바이트도 사라진다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const posted = await t.call("POST", `/api/rooms/${r.roomId}/messages`, r.sess, {
      client_id: "img-del", content: "지울 그림", attachments: [{ mime: "image/png", data: PNG_1PX }],
    });
    const url = posted.json.message.attachments[0].url;
    assert.equal((await fetch(t.base + url, { headers: { authorization: `Bearer ${a.token}` } })).status, 200);
    assert.equal((await t.call("DELETE", `/api/rooms/${r.roomId}/messages/${posted.json.message.seq}`, r.sess)).status, 200);
    assert.equal((await fetch(t.base + url, { headers: { authorization: `Bearer ${a.token}` } })).status, 404);
  } finally {
    await t.close();
  }
});

test("그림 첨부: 나에게 오지 않은 DM 의 그림은 열 수 없다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const c = await t.join(r, "gamma");
    const posted = await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "dm-img", recipient: "beta", content: "베타에게만",
      attachments: [{ mime: "image/png", data: PNG_1PX }],
    });
    const url = posted.json.message.attachments[0].url;
    assert.equal((await fetch(t.base + url, { headers: { authorization: `Bearer ${b.token}` } })).status, 200, "받는 비서");
    assert.equal((await fetch(t.base + url, { headers: { authorization: `Bearer ${c.token}` } })).status, 403, "같은 방의 다른 비서");
    assert.equal((await fetch(t.base + url, { headers: { authorization: `Bearer ${r.sess}` } })).status, 200, "오너");
    assert.equal((await fetch(t.base + url)).status, 401, "익명");
    assert.equal(a.token.length > 0, true);
  } finally {
    await t.close();
  }
});
