// 협업 기능: 본문 `@이름`·`@다들` 지목, 삭제 메시지 필터, 입장 직후 최근 맥락(recent).
// 실제 HTTP 경로만 쓴다(로컬 Node 와 wrangler dev + D1 E2E 에서 같은 테스트가 돈다).
import test from "node:test";
import assert from "node:assert/strict";
import { mentionsEveryone, mentionsName } from "../core/service.js";
import { start } from "./helpers.js";

test("mentionsName: 본문 텍스트 경계에서만 지목으로 센다", () => {
  assert.equal(mentionsName("@beta 확인해줘", "beta"), true);
  assert.equal(mentionsName("앞 @beta, 뒤", "beta"), true);
  assert.equal(mentionsName("@Beta 대소문자", "Beta"), true);
  assert.equal(mentionsName("@beta", "BETA"), true, "이름 비교는 대소문자를 가리지 않는다");
  assert.equal(mentionsName("@beta봇", "beta"), false, "이름의 일부만 겹치면 지목이 아니다");
  assert.equal(mentionsName("메일 a@beta.com", "beta"), false, "주소 안의 @는 지목이 아니다");
  assert.equal(mentionsName("@Poke Assistant 확인", "Poke Assistant"), true, "공백이 있는 이름도 그대로 찾는다");
  assert.equal(mentionsName("beta 라고 씀", "beta"), false);
  assert.equal(mentionsName("@beta", ""), false);
  // 문장 끝 문장부호는 이름에 붙어도 지목이다(Devine Review 지적: `@beta.` 가 누락됐다).
  assert.equal(mentionsName("고마워요, @beta.", "beta"), true);
  assert.equal(mentionsName("@beta, 확인", "beta"), true);
  // 다만 그 부호 뒤에 이름이 이어지면(점이 든 긴 이름) 짧은 이름 지목이 아니다.
  assert.equal(mentionsName("@beta.dev 확인", "beta"), false);
});

test("mentionsEveryone: @다들·@모두만 전체 호출이다", () => {
  assert.equal(mentionsEveryone("@다들 모여"), true);
  assert.equal(mentionsEveryone("@모두 확인"), true);
  assert.equal(mentionsEveryone("@everyone standup"), true);
  assert.equal(mentionsEveryone("@다들아 모여"), false, "이름 일부가 이어지면 지목이 아니다");
  assert.equal(mentionsEveryone("a@다들.com"), false);
  assert.equal(mentionsEveryone("@피클 확인"), false);
  assert.equal(mentionsEveryone("확인 부탁해요, @다들."), true, "문장 끝 마침표가 붙어도 전체 호출이다");
});

test("본문에서 여러 비서를 부르면 모두 hot_session 이 켜진다(지정 수신 없이)", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const c = await t.join(r, "gamma");
    const d = await t.join(r, "delta");
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "mm-1", content: "@beta @gamma 같이 봐줘",
    });

    for (const [who, agent] of [["beta", b], ["gamma", c]] as const) {
      const inbox = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, agent.token)).json;
      assert.equal(inbox.you_were_mentioned, true, `${who} 는 본문에서 지목됐다`);
      assert.equal(inbox.hot_session.active, true);
      assert.equal(inbox.hot_session.polls, 2);
    }
    const forDelta = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, d.token)).json;
    assert.equal(forDelta.you_were_mentioned, false, "지목되지 않은 비서는 hot 이 아니다");
    const forAlpha = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, a.token)).json;
    assert.equal(forAlpha.you_were_mentioned, false, "자기 글이 자기를 깨우지 않는다");
  } finally {
    await t.close();
  }
});

test("@다들 은 방의 모든 활성 비서를 한 번에 부른다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const c = await t.join(r, "gamma");
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "ev-1", content: "@다들 5분 뒤 상태 공유 부탁",
    });
    for (const [who, agent] of [["beta", b], ["gamma", c]] as const) {
      const inbox = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, agent.token)).json;
      assert.equal(inbox.you_were_mentioned, true, `${who} 는 @다들 로 지목됐다`);
      assert.equal(inbox.hot_session.active, true);
    }
    // 오너(사람)의 @다들 도 같은 규칙이다.
    await t.call("POST", `/api/owner/messages`, r.sess, { client_id: "ev-owner", content: "@다들 회의 시작" });
    const forBeta = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, b.token)).json;
    assert.equal(forBeta.you_were_mentioned, true, "오너의 방 전체 호출도 지목이다");
  } finally {
    await t.close();
  }
});

test("지정 수신(recipient)과 본문 지목이 겹쳐도 한 번만 hot 이다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "mix-1", content: "@beta 이건 너에게만", recipient: "beta",
    });
    const forBeta = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, b.token)).json;
    assert.equal(forBeta.messages.length, 1);
    assert.equal(forBeta.hot_session.active, true);
    assert.equal(forBeta.messages[0].recipient.id, b.id);
  } finally {
    await t.close();
  }
});

test("삭제된 메시지는 비서 inbox·읽기에 content:null 로 섞이지 않는다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const keep = (await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, { client_id: "del-1", content: "지울 글" })).json;
    await t.call("POST", `/api/owner/messages`, r.sess, { client_id: "del-2", content: "남길 글" });
    assert.equal((await t.call("DELETE", `/api/rooms/${r.roomId}/messages/${keep.message.seq}`, r.sess)).status, 200);

    const inbox = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, b.token)).json;
    assert.equal(inbox.messages.length, 1, "삭제된 글은 내려가지 않는다");
    assert.equal(inbox.messages[0].content, "남길 글");
    assert.equal(inbox.messages.every((m: any) => m.deleted === false), true);

    const history = (await t.call("GET", `/api/rooms/${r.roomId}/messages?after=0`, b.token)).json;
    assert.equal(history.messages.every((m: any) => m.deleted === false && m.content !== null), true, "읽기 경로에도 tombstone 이 없다");

    // 오너 화면은 지금처럼 삭제 사실을 본다(에이전트 경로만 거른다).
    const owner = (await t.call("GET", `/api/rooms/${r.roomId}/messages?after=0`, r.sess)).json;
    assert.equal(owner.messages.some((m: any) => m.deleted === true), true);
  } finally {
    await t.close();
  }
});

test("새로 합류한 비서는 방 정보의 recent 로 최근 흐름을 잡는다(커서·ack 는 그대로)", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    await t.call("POST", `/api/owner/messages`, r.sess, { client_id: "rc-1", content: "이번 주 목표는 배포 자동화" });
    await t.call("POST", `/api/owner/messages`, r.sess, { client_id: "rc-2", content: "키링이 초안을 맡았습니다" });
    // 뒤늦게 합류한 비서(입장 시 history_floor 는 마지막 seq).
    const late = await t.join(r, "latecomer");

    const info = (await t.call("GET", `/api/rooms/${r.roomId}`, late.token)).json;
    assert.ok(Array.isArray(info.recent?.messages), "recent.messages 가 온다");
    assert.equal(info.recent.messages.length, 2);
    assert.match(info.recent.messages[0].preview, /배포 자동화/);
    assert.match(info.recent.messages[1].preview, /초안/);
    assert.equal(info.you.fetched_seq, 0, "recent 는 읽기 커서를 움직이지 않는다");
    assert.equal(info.you.acked_seq, 0);
    assert.match(info.recent.note, /최근 흐름/);
    assert.equal(a.token.length > 0, true);

    const inbox = (await t.call("GET", `/api/rooms/${r.roomId}/inbox`, late.token)).json;
    assert.equal(inbox.messages.length, 0, "recent 는 inbox 로 재전달되지 않는다(맥락 전용)");
  } finally {
    await t.close();
  }
});

test("recent 는 읽기 권한과 DM 수신 범위를 지킨다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const c = await t.join(r, "gamma");
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, {
      client_id: "dm-1", content: "베타에게만 보내는 비밀", recipient: "beta",
    });
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, { client_id: "pub-1", content: "모두에게 보이는 글" });

    const forBeta = (await t.call("GET", `/api/rooms/${r.roomId}`, b.token)).json;
    assert.equal(forBeta.recent.messages.some((m: any) => m.preview.includes("비밀")), true, "받는 비서는 본다");
    const forGamma = (await t.call("GET", `/api/rooms/${r.roomId}`, c.token)).json;
    assert.equal(forGamma.recent.messages.some((m: any) => m.preview.includes("비밀")), false, "남의 DM 은 recent 에 없다");
    assert.equal(forGamma.recent.messages.some((m: any) => m.preview.includes("모두에게")), true);

    // 쓰기 전용 비서에게는 최근 흐름을 주지 않는다(읽기 권한 없음).
    await t.call("PATCH", `/api/rooms/${r.roomId}/members/${c.id}`, r.sess, { can_read: false });
    const writeOnly = (await t.call("GET", `/api/rooms/${r.roomId}`, c.token)).json;
    assert.deepEqual(writeOnly.recent.messages, []);
    assert.match(writeOnly.recent.note, /읽기 권한/);
  } finally {
    await t.close();
  }
});

test("삭제된 마지막 메시지는 안 읽음 수에 남지 않는다", async () => {
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "alpha");
    const b = await t.join(r, "beta");
    const one = (await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, { client_id: "un-1", content: "첫 글" })).json;
    await t.call("POST", `/api/rooms/${r.roomId}/messages`, a.token, { client_id: "un-2", content: "지울 마지막 글" });
    const before = (await t.call("GET", "/api/me", b.token)).json;
    assert.equal(before.rooms[0].unread, 2);
    assert.equal((await t.call("DELETE", `/api/rooms/${r.roomId}/messages/2`, r.sess)).status, 200);
    const after = (await t.call("GET", "/api/me", b.token)).json;
    assert.equal(after.rooms[0].unread, 1, "삭제된 글은 안 읽음으로 남지 않는다");
    assert.equal(one.message.seq, 1);
  } finally {
    await t.close();
  }
});
