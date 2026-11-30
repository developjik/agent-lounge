// 채팅 UX 최적화(낙관적 전송)와 턴 상태 배지의 화면 규칙 회귀.
//  - 전송을 누른 즉시 입력창이 비고 임시 메시지가 먼저 보인다(서버 응답 뒤 pullMessages 를 기다리지 않는다).
//  - 서버가 같은 글을 먼저 가져와도 화면에는 한 번만 보인다(client_id 로 낙관 사본을 버린다).
//  - 상태 배지에는 늘 사유와 갱신 시각·마지막 확인 시각이 함께 붙는다(라벨은 의도, 시각은 신선도).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { turnBadge, topTurnBadge, seenShort } from "../web/src/lib/format.js";
import { clearReplyUnlessRetargeted, clearUnlessRetargeted, optimisticMessage, withOutbox } from "../web/src/lib/views.js";
import type { Agent, Message } from "../web/src/lib/types.js";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("낙관 메시지: 오너 발신·보내는 중 표시·임시 seq", () => {
  const m = optimisticMessage({ client_id: "c1", content: "안녕", kind: "message", seq: 1e15 + 3 });
  assert.equal(m.pending, true);
  assert.equal(m.sender.type, "owner");
  assert.equal(m.content, "안녕");
  assert.equal(m.client_id, "c1");
  assert.equal(m.delivery, null, "서버가 모르는 전달 상태를 지어내지 않는다");
  assert.equal(m.seq, 1e15 + 3);
});

test("피드 합치기: 낙관 메시지는 뒤에 붙고, 서버가 먼저 가져온 같은 글은 한 번만 남는다", () => {
  const posted = optimisticMessage({ client_id: "c9", content: "보냄", kind: "message", seq: 1e15 });
  assert.deepEqual(withOutbox([], [posted]), [posted]);

  const server: Message = { ...posted, seq: 7, id: "msg_7", pending: false };
  const merged = withOutbox([server], [posted]);
  assert.equal(merged.length, 1, "폴링이 먼저 가져와도 중복으로 보이지 않는다");
  assert.equal(merged[0].seq, 7, "남는 것은 서버 판");

  const second = optimisticMessage({ client_id: "c10", content: "두 번째", kind: "message", seq: 1e15 + 1 });
  const both = withOutbox([server], [posted, second]);
  assert.deepEqual(both.map((m) => m.client_id), ["c9", "c10"]);
});

test("턴 상태 배지: idle 은 배지가 없고, 라벨에는 사유와 갱신 시각이 함께 붙는다", () => {
  assert.equal(turnBadge(undefined), null);
  assert.equal(turnBadge({ status: "idle", note: null, target_seq: null, since: null }), null);

  const since = new Date(Date.now() - 5 * 60_000).toISOString();
  const b = turnBadge({ status: "needs_approval", note: "결제 확인 필요", target_seq: 3, since });
  assert.ok(b);
  assert.equal(b.label, "승인 필요: 결제 확인 필요");
  assert.equal(b.status, "needs_approval");
  assert.match(b.title, /5분 전 갱신/, "라벨만으로는 낡았는지 알 수 없으므로 갱신 시각을 같이 쓴다");

  const r = turnBadge({ status: "reviewing", note: null, target_seq: null, since });
  assert.equal(r?.label, "검토 중");
});

test("방 카드 배지: 승인 필요를 먼저 보여 주고 갱신 시각·인원을 함께 쓴다", () => {
  assert.equal(topTurnBadge(undefined), null);
  const since = new Date(Date.now() - 3 * 60_000).toISOString();
  const top = topTurnBadge([
    { agent_id: "a", name: "키링", status: "reviewing", note: null, since },
    { agent_id: "b", name: "Instinct", status: "needs_approval", note: "오너 승인", since },
  ]);
  assert.equal(top?.status, "needs_approval");
  assert.equal(top?.label, "승인 필요 · 3분 전");
  assert.match(top!.title, /Instinct 외 1명/);
});

test("참여자 칩의 마지막 확인은 짧게: 방금/N분/N시간/N일", () => {
  const now = Date.UTC(2026, 10, 30, 5, 0, 0);
  const at = (ms: number) => new Date(now - ms).toISOString();
  const a = (last_seen_at: string | null, last_seen: string | null = null): Agent => ({
    id: "a", name: "피클", product_self_declared: "", status: "active",
    can_read: true, can_write: true, history_floor_seq: 0, fetched_seq: 0, acked_seq: 0,
    last_seen, last_seen_at,
  });
  assert.equal(seenShort(a(at(5_000)), now), "방금");
  assert.equal(seenShort(a(at(5 * 60_000)), now), "5분");
  assert.equal(seenShort(a(at(3 * 3_600_000)), now), "3시간");
  assert.equal(seenShort(a(at(2 * 86_400_000)), now), "2일");
  assert.equal(seenShort(a(null), now), "미확인");
  // 방 단위 확인 시각이 없으면 신원 단위로 대신한다.
  assert.equal(seenShort(a(null, at(90_000)), now), "1분");
  assert.equal(seenShort({ ...a(null), status: "revoked" }, now), "연결 끊김");
});

test("컴포저는 응답을 기다리지 않고 즉시 비운다(실패하면 초안 복원)", () => {
  const composer = src("../../web/src/components/Composer.tsx");
  const submit = composer.slice(composer.indexOf("async function submit()"), composer.indexOf("function onKeyDown"));
  assert.ok(submit.indexOf('setText("")') < submit.indexOf("await onSend("), "비우기가 전송보다 먼저다");
  assert.match(submit, /setText\(\(prev\) => \(prev \? prev : draft\)\)/, "실패하면 보내려던 글로 되돌린다");
  assert.equal(/await onSend\([\s\S]*?setText\(""\)/.test(submit), false, "성공 뒤에야 비우는 예전 순서가 아니다");
});

test("전송은 낙관 메시지를 먼저 띄우고 pullMessages 를 기다리지 않는다", () => {
  const hook = src("../../web/src/hooks/useWorkspace.ts");
  const send = hook.slice(hook.indexOf('const send: WorkspaceStore["send"]'), hook.indexOf("const deleteMessage"));
  assert.match(send, /optimisticMessage\(/);
  assert.match(send, /setOutbox\(\(prev\) => \[\.\.\.prev, optimistic\]\)/);
  assert.match(send, /setMessages\(\(prev\) => mergeMessages\(prev, \[res\.message\]\)\)/, "응답의 실제 메시지로 바로 교체");
  assert.equal(/await pullMessages/.test(send), false, "전송이 폴링을 직렬로 기다리지 않는다");
  assert.match(send, /setOutbox\(\(prev\) => prev\.filter\(\(m\) => m\.client_id !== client_id\)\)/, "성공·실패 모두 임시 메시지를 거둔다");
});

test("방 화면: 참여자 칩은 마지막 확인과 상태 배지를 같은 칩에 보여 준다", () => {
  const view = src("../../web/src/components/RoomView.tsx");
  const strip = view.slice(view.indexOf('className="room-people"'), view.indexOf("room-desc"));
  assert.match(strip, /seenShort\(a\)/, "마지막 확인 시각을 늘 함께 쓴다");
  assert.match(strip, /turnBadge\(a\.turn\)/);
  assert.match(strip, /person-turn/);
  assert.ok(strip.indexOf("person-seen") < strip.indexOf("person-turn"), "이름·확인 시각 다음에 배지가 붙는다");
  const panel = src("../../web/src/components/RoomPanel.tsx");
  assert.match(panel, /turnBadge\(a\.turn\)/);
  assert.match(panel, /seenLabel\(a\)/);
});

test("전송 완료가 그 사이 고른 다음 메시지의 수신자·답장을 지우지 않는다", () => {
  // 보낸 대상과 같은 값일 때만 비운다.
  assert.equal(clearUnlessRetargeted("", ""), "");
  assert.equal(clearUnlessRetargeted("agt_b", "agt_b"), "");
  // 전송 중에 다음 메시지의 수신자를 골랐다 → 응답이 와도 유지된다(DM 이 방 전체로 새지 않게).
  assert.equal(clearUnlessRetargeted("agt_b", ""), "agt_b");
  assert.equal(clearReplyUnlessRetargeted(5, 5), null, "같은 글에 대한 답장은 정리된다");
  assert.equal(clearReplyUnlessRetargeted(9, 5), 9, "전송 중 새로 고른 답장 대상은 남는다");
  assert.equal(clearReplyUnlessRetargeted(null, 5), null);

  const view = src("../../web/src/components/RoomView.tsx");
  const send = view.slice(view.indexOf("const send = async (input: SendInput)"), view.indexOf("/** 원클릭 초대"));
  assert.match(send, /clearUnlessRetargeted\(cur, sentTo\)/);
  assert.match(send, /clearReplyUnlessRetargeted\(cur\?\.seq, sentReply\)/);
  assert.equal(/^\s*setRecipient\(""\);$/m.test(send), false, "응답 뒤 무조건 비우지 않는다(DM 이 방 전체로 새는 회귀)");
});

test("전송 중 메시지에는 서버 작업(답장·지목·삭제)을 붙이지 않는다", () => {
  const row = src("../../web/src/components/MessageRow.tsx");
  assert.match(row, /\{pending \? null : \(/, "임시 seq 로 답장하면 서버가 404 가 된다");
  assert.match(row, /!m\.deleted && !pending/);
});
