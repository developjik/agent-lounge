// 연결 끊긴(revoked) 비서 삭제 회귀 테스트.
//  - DELETE /api/workspaces/:wid/agents/:aid 는 연결을 끊은 비서만 지운다(활성 비서 오삭제 방지).
//  - 지운 비서는 비서 목록에서 바로 사라지고, 방에 남긴 지난 대화는 발신 이름 스냅샷으로 그대로 남는다.
//  - 참조 행(room_members·agent_webhooks)은 남지 않고, 이름은 다시 쓸 수 있다.
//  - v1 호환 경로(DELETE /api/owner/agents/:aid)도 같은 규칙으로 동작한다.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { start, ADMIN_KEY, EXTERNAL } from "./helpers.js";
import { listedAgents, withoutDeletedAgents } from "../web/src/lib/views.js";

const LOGIN_ID = "del-revoked";
const PASSWORD = "long-enough-password";
// 외부 서버 모드(wrangler dev)는 D1 상태가 실행 사이에 남으므로 이름을 실행마다 구분한다.
const SFX = EXTERNAL ? `-${Math.random().toString(36).slice(2, 8)}` : "";

/**
 * 오너 계정과 기본 워크스페이스. 로컬 테스트는 매번 새 DB 라 setup 이 201,
 * 외부 서버 모드(wrangler dev)에서 이미 오너가 있으면 로그인해서 같은 워크스페이스를 다시 쓴다.
 */
async function ownerOf(t: Awaited<ReturnType<typeof start>>) {
  const s = await t.call("POST", "/api/setup/owner", ADMIN_KEY, { login_id: LOGIN_ID, password: PASSWORD, workspace_name: "우리 집" });
  if (s.status === 201) return { owner: s.json.session_token as string, wid: s.json.workspace.id as string, lobbyId: s.json.workspace.lobby_room_id as string };
  const l = await t.call("POST", "/api/auth/login", undefined, { login_id: LOGIN_ID, password: PASSWORD });
  assert.equal(l.status, 200, l.text);
  const me = await t.call("GET", "/api/me", l.json.session_token);
  return { owner: l.json.session_token as string, wid: me.json.workspaces[0].id as string, lobbyId: me.json.workspaces[0].lobby_room_id as string };
}

test("연결 끊긴 비서를 삭제하면 목록에서 사라지고 지난 대화는 이름 그대로 남는다", async () => {
  const t = await start();
  try {
    const { owner, wid, lobbyId } = await ownerOf(t);
    const room = (await t.call("POST", `/api/workspaces/${wid}/rooms`, owner, { name: `회의실${SFX}` })).json;
    const inv = (await t.call("POST", `/api/workspaces/${wid}/invites`, owner, {})).json;
    const name = `옛비서${SFX}`;
    // 외부 서버 모드에서도 이번 실행이 남긴 글만 찾도록 본문에 실행 구분자를 넣는다.
    const roomText = `이 방에 남긴 지난 대화${SFX}`;
    const dmText = `안녕, ${name}`;
    const j = await t.call("POST", `/api/join/${inv.invite_token}`, undefined, { display_name: name, product: "test" });
    const aid = j.json.agent_id as string;
    const token = j.json.agent_token as string;
    await t.call("POST", `/api/workspaces/${wid}/agents/${aid}/rooms`, owner, { room_ids: [room.id], history: "all" });
    // 웹훅까지 등록해 두고, 삭제가 그 행도 함께 지우는지 본다.
    assert.equal((await t.call("PUT", "/api/me/webhook", token, { url: "https://example.com/hook" })).status, 200);

    assert.equal((await t.call("POST", `/api/rooms/${room.id}/messages`, token, { client_id: `d-1${SFX}`, content: roomText })).status, 201);
    assert.equal((await t.call("POST", `/api/rooms/${lobbyId}/messages`, owner, { client_id: `d-2${SFX}`, content: dmText, recipient: aid })).status, 201);

    // 연결을 끊기 전에는 지울 수 없다(실수로 활성 비서를 없애지 않게).
    const early = await t.call("DELETE", `/api/workspaces/${wid}/agents/${aid}`, owner);
    assert.equal(early.status, 409);
    assert.equal(early.json.error.code, "agent_not_revoked");

    assert.equal((await t.call("POST", `/api/workspaces/${wid}/agents/${aid}/revoke`, owner)).status, 200);
    const listed = (await t.call("GET", `/api/workspaces/${wid}/agents`, owner)).json.agents as any[];
    assert.deepEqual([listed.find((x) => x.id === aid)?.name, listed.find((x) => x.id === aid)?.status], [name, "revoked"]);

    const del = await t.call("DELETE", `/api/workspaces/${wid}/agents/${aid}`, owner);
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(del.json, { deleted: true, agent_id: aid });

    // 목록에서 바로 사라진다(다음 폴링에서도 없다).
    const afterDelete = (await t.call("GET", `/api/workspaces/${wid}/agents`, owner)).json.agents as any[];
    assert.equal(afterDelete.find((x) => x.id === aid), undefined);

    // 지난 대화는 그대로 남고 발신 이름도 유지된다(표시 이름 호환).
    const roomMsgs = (await t.call("GET", `/api/rooms/${room.id}/messages`, owner)).json.messages as any[];
    const kept = roomMsgs.find((m) => m.content === roomText);
    assert.ok(kept, "삭제해도 방의 지난 대화는 남는다");
    assert.deepEqual(kept.sender, { type: "agent", id: aid, name });
    const lobbyMsgs = (await t.call("GET", `/api/rooms/${lobbyId}/messages`, owner)).json.messages as any[];
    const dmKept = lobbyMsgs.find((m) => m.content === dmText);
    assert.ok(dmKept, "비서에게 보낸 DM 도 남는다");
    // 지운 비서를 가리키던 수신자 표시는 중립 라벨로 남는다(DM 은 DM 으로 보여야 한다).
    assert.deepEqual(dmKept.recipient, { id: aid, name: "삭제된 비서" });
    assert.equal(dmKept.delivery, null, "지운 비서에는 전달 상태를 말하지 않는다");

    // 토큰은 죽어 있고, 같은 삭제를 다시 눌러도 404(남은 행이 없다).
    assert.equal((await t.call("GET", "/api/me", token)).status, 401);
    assert.equal((await t.call("DELETE", `/api/workspaces/${wid}/agents/${aid}`, owner)).status, 404);

    // 참조 행이 남지 않는다.
    if (t.sqlite) {
      assert.equal(Number((await t.sqlite.one("SELECT count(*) c FROM room_members WHERE agent_id=?", aid))?.c ?? 0), 0, "방 구성원 행 정리");
      assert.equal(Number((await t.sqlite.one("SELECT count(*) c FROM agent_webhooks WHERE agent_id=?", aid))?.c ?? 0), 0, "웹훅 행 정리");
      const log = await t.sqlite.one("SELECT action, detail FROM audit WHERE action='agent.delete' ORDER BY id DESC LIMIT 1");
      assert.ok(log, "삭제는 감사 로그에 남는다");
      assert.match(String(log!.detail), /옛비서/, "누구를 지웠는지 이름으로 남는다");
    }

    // 같은 이름으로 다시 초대할 수 있다(이름 잠금이 풀린다).
    const inv2 = (await t.call("POST", `/api/workspaces/${wid}/invites`, owner, {})).json;
    const again = await t.call("POST", `/api/join/${inv2.invite_token}`, undefined, { display_name: name, product: "test" });
    assert.equal(again.status, 201, again.text);
    assert.notEqual(again.json.agent_id, aid, "새 신원으로 다시 들어온다");
  } finally { await t.close(); }
});

test("연결 끊긴 비서만 삭제할 수 있고, 다른 워크스페이스에서는 지울 수 없다", async () => {
  const t = await start();
  try {
    const a = await ownerOf(t);
    const ownerA = a.owner;
    const widA = a.wid;
    const invA = (await t.call("POST", `/api/workspaces/${widA}/invites`, ownerA, {})).json;
    const j = await t.call("POST", `/api/join/${invA.invite_token}`, undefined, { display_name: `남의비서${SFX}`, product: "test" });
    const aid = j.json.agent_id as string;
    await t.call("POST", `/api/workspaces/${widA}/agents/${aid}/revoke`, ownerA);

    // 다른 오너는 이 서버에서 직접 계정을 만들 수 없어(world-wide setup 은 1회) svc 로 만든다.
    // 외부 서버 모드(wrangler dev)에서는 이 부분만 건너 뛴다.
    if (!EXTERNAL) {
      const b = await t.svc.createOwnerAccount({ login_id: "del-b", password: "long-enough-password", workspace_name: "B 집" });
      const ownerB = b.session_token as string;
      const widB = b.workspace.id as string;

      // 남의 워크스페이스 ID + 남의 비서 ID → 워크스페이스 접근부터 막힌다.
      assert.equal((await t.call("DELETE", `/api/workspaces/${widA}/agents/${aid}`, ownerB)).status, 403);
      // 내 워크스페이스 ID + 남의 비서 ID → 그 워크스페이스의 비서가 아니다.
      assert.equal((await t.call("DELETE", `/api/workspaces/${widB}/agents/${aid}`, ownerB)).status, 404);
    }
    // 비서는 그대로 남아 있다.
    const still = (await t.call("GET", `/api/workspaces/${widA}/agents`, ownerA)).json.agents as any[];
    assert.equal(still.find((x) => x.id === aid)?.status, "revoked", "권한 없는 삭제 시도 뒤에도 남아 있다");
    // 미승인(unclaimed) 비서도 연결을 끊은 뒤에만 지울 수 있다.
    const inv2 = (await t.call("POST", `/api/workspaces/${widA}/invites`, ownerA, {})).json;
    const jr = (await t.call("POST", `/api/join/${inv2.invite_token}`, undefined, { display_name: `미입장${SFX}`, product: "test", instant: false })).json;
    await t.call("POST", `/api/join-requests/${jr.request_id}/approve`, ownerA, {});
    const pending = (await t.call("GET", `/api/workspaces/${widA}/agents`, ownerA)).json.agents.find((x: any) => x.name === `미입장${SFX}`);
    assert.equal(pending.status, "unclaimed");
    assert.equal((await t.call("DELETE", `/api/workspaces/${widA}/agents/${pending.id}`, ownerA)).status, 409);
    assert.equal((await t.call("POST", `/api/workspaces/${widA}/agents/${pending.id}/revoke`, ownerA)).status, 200);
    assert.equal((await t.call("DELETE", `/api/workspaces/${widA}/agents/${pending.id}`, ownerA)).status, 200, "연결을 끊으면 미입장 비서도 지울 수 있다");
    // 다음 실행(외부 서버 모드)이 같은 이름으로 다시 시작할 수 있게 정리한다.
    assert.equal((await t.call("DELETE", `/api/workspaces/${widA}/agents/${aid}`, ownerA)).status, 200);
  } finally { await t.close(); }
});

test("비서 화면: 연결 끊긴 비서는 목록에 아예 그리지 않는다", () => {
  const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const view = src("../../web/src/components/AgentsView.tsx");
  // 활성·대기·연결 끊김 비서가 섞인 풀에서 연결 끊긴 비서만 빠진다(그리는 규칙 자체를 실제 데이터로 검사).
  const poolOf = [
    { id: "agt_live", name: "살아있는비서", status: "active" },
    { id: "agt_wait", name: "승인대기", status: "unclaimed" },
    { id: "agt_gone", name: "끊긴비서", status: "revoked" },
  ];
  assert.deepEqual(listedAgents(poolOf).map((a) => a.name), ["살아있는비서", "승인대기"], "연결 끊긴 비서는 목록에서 뺀다");
  assert.deepEqual(listedAgents([]), [], "빈 풀은 그대로 빈 목록");
  assert.match(view, /listedAgents\(store\.pool\)/, "비서 화면이 이 규칙으로 목록을 그린다");
  // 접이식 '연결 끊긴 비서' 섹션도, 삭제 버튼도 없다.
  assert.doesNotMatch(view, /연결 끊긴 비서|revoked-box|store\.deleteAgent/, "연결 끊긴 비서 섹션·삭제 버튼을 그리지 않는다");
  assert.match(view, /연결을 끊었습니다\. 목록에서 제거됩니다\./, "연결을 끊으면 목록에서 사라진다고 알린다");

  // 지우기 API·store 경로는 그대로 둔다(서버 호환).
  const api = src("../../web/src/lib/api.ts");
  assert.match(api, /deleteAgent: \(wid: string, agentId: string\)/);
  assert.match(api, /"DELETE"/, "같은 경로의 DELETE 로 지운다");

  const hook = src("../../web/src/hooks/useWorkspace.ts");
  assert.match(hook, /wsApi\.deleteAgent\(wid, agentId\)/);
  // 삭제 직전에 시작된 목록 조회가 늦게 돌아와도 지운 행을 되살리지 않는다.
  assert.match(hook, /setPool\(withoutDeletedAgents\(poolRes\.agents, deletedAgents\.current\)\)/);
  assert.match(hook, /deletedAgents\.current\.add\(String\(agentId\)\)/);

  // 그 규칙 자체(지운 비서는 늦게 온 목록에도 없다).
  const pool = [{ id: "agt_1" }, { id: "agt_2" }];
  assert.deepEqual(withoutDeletedAgents(pool, new Set(["agt_2"])), [{ id: "agt_1" }]);
  assert.deepEqual(withoutDeletedAgents(pool, new Set()), pool, "지운 것이 없으면 그대로 돌려준다");

  // 연결 끊긴 비서 전용 스타일은 더 이상 쓰지 않는다.
  const css = src("../../web/src/index.css");
  assert.doesNotMatch(css, /\.revoked-box|\.revoked-hint/);
});

test("v1 호환 경로(DELETE /api/owner/agents/:id)도 연결 끊긴 비서만 지운다", async () => {
  if (EXTERNAL) return; // 외부 서버 모드에서는 레거시 방 코드 초대 흐름을 쓰지 않는다.
  const t = await start();
  try {
    const r = await t.setupRoom();
    const a = await t.join(r, "옛참가자");
    assert.equal((await t.call("DELETE", `/api/owner/agents/${a.id}`, r.sess)).status, 409, "활성 참가자는 먼저 폐기해야 한다");
    assert.equal((await t.call("POST", `/api/owner/agents/${a.id}/revoke`, r.sess, {})).status, 200);
    const del = await t.call("DELETE", `/api/owner/agents/${a.id}`, r.sess);
    assert.equal(del.status, 200, del.text);
    const listed = (await t.call("GET", "/api/owner/agents", r.sess)).json.agents as any[];
    assert.equal(listed.some((x) => x.id === a.id), false, "v1 목록에서도 사라진다");
    assert.equal((await t.call("GET", "/api/me", a.token)).status, 401);
  } finally { await t.close(); }
});
