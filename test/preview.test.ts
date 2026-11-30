// Workers Builds 프리뷰 주소의 익명 노출 차단 규칙(core/preview.ts).
// 대시보드 Access 없이도 코드가 "프리뷰 호스트 + 자격 증명 없음" 조합을 알아보는지 고정한다.
import test from "node:test";
import assert from "node:assert/strict";
import { isPreviewHost, needsCredentialOnPreview, previewAllowsAnonymous } from "../core/preview.js";

const PROD = "agent-common-room.developjik.workers.dev";

test("프리뷰 판별: 프로덕션·사용자 지정 도메인·로컬은 잠그지 않는다", () => {
  assert.equal(isPreviewHost({}, PROD), false);
  assert.equal(isPreviewHost({}, "agent-common-room.example.com"), false, "사용자 지정 도메인은 프리뷰가 아니다");
  assert.equal(isPreviewHost({}, "127.0.0.1"), false);
  assert.equal(isPreviewHost({}, "another-worker.developjik.workers.dev"), false, "다른 워커는 건드리지 않는다");
  assert.equal(isPreviewHost({}, "agent-common-room.developjik.workers.dev:443"), false, "포트가 붙어도 프로덕션");
});

test("프리뷰 판별: <별칭>-<워커이름>.workers.dev 는 프리뷰다", () => {
  assert.equal(isPreviewHost({}, "feat-ui-agent-common-room.developjik.workers.dev"), true);
  assert.equal(isPreviewHost({}, "3f2a1b9c-agent-common-room.developjik.workers.dev"), true, "버전 접두사");
  assert.equal(isPreviewHost({}, "FIX-AGENT-COMMON-ROOM.developjik.workers.dev"), true, "대소문자 무시");
  assert.equal(isPreviewHost({ ACR_WORKER_NAME: "my-lounge" }, "feat-my-lounge.acc.workers.dev"), true);
  assert.equal(isPreviewHost({ ACR_WORKER_NAME: "my-lounge" }, "feat-agent-common-room.acc.workers.dev"), false, "이름이 다르면 남의 워커다");
});

test("프리뷰 판별: ACR_PROD_HOSTS·ACR_PUBLIC_URL 로 프로덕션을 더 넣을 수 있다", () => {
  const env = { ACR_PROD_HOSTS: "chat.example.com, lounge.example.com" };
  assert.equal(isPreviewHost(env, "chat.example.com"), false);
  assert.equal(isPreviewHost({ ACR_PUBLIC_URL: "https://chat.example.com/app" }, "chat.example.com"), false);
  assert.equal(isPreviewHost({ ACR_PREVIEW_GUARD: "off" }, "feat-x-agent-common-room.acc.workers.dev"), false, "끄기 스위치");
});

test("프리뷰 게이트: 데이터 API 는 자격 증명을 요구하고, 로그인 화면은 통과한다", () => {
  // 통과해야 하는 것들: 정적 셸, 로그인, 설정 상태 조회(로그인 화면이 부른다).
  for (const [method, path] of [["GET", "/"], ["GET", "/app/assets/index-abc.js"], ["GET", "/manifest.webmanifest"],
    ["GET", "/api/setup"], ["POST", "/api/auth/login"], ["POST", "/api/auth/legacy"], ["POST", "/api/auth/upgrade"],
    ["POST", "/api/auth/logout"], ["GET", "/join/inv_tok"]] as const) {
    assert.equal(previewAllowsAnonymous(path, method), true, `${method} ${path} 는 공개`);
  }
  // 막아야 하는 것들: 데이터·쓰기·MCP·초대 입장·관리자 키 최초 발급.
  for (const [method, path] of [["GET", "/api/me"], ["GET", "/api/inbox"], ["POST", "/api/rooms/room_1/messages"],
    ["GET", "/api/rooms/room_1/messages"], ["POST", "/api/join/inv_tok"], ["POST", "/mcp"],
    ["POST", "/api/setup/bootstrap"], ["POST", "/api/setup/owner"], ["GET", "/api/workspaces/ws_1/overview"],
    ["GET", "/api/attachments/att_1"]] as const) {
    assert.equal(previewAllowsAnonymous(path, method), false, `${method} ${path} 는 잠근다`);
  }
  assert.equal(needsCredentialOnPreview({}, PROD, "/api/me", "GET"), false, "프로덕션은 영향 없음");
  assert.equal(needsCredentialOnPreview({}, "feat-x-agent-common-room.acc.workers.dev", "/api/me", "GET"), true);
  assert.equal(needsCredentialOnPreview({}, "feat-x-agent-common-room.acc.workers.dev", "/api/auth/login", "POST"), false);
});
