// Cloudflare Workers 진입점. 로컬 Node·Vercel과 같은 코어(core/)를 쓰고,
// 저장소만 D1 어댑터(worker/db.ts)로 바꾼다.
// UI 정적 파일은 Workers Static Assets([assets])가 서빙하고 CSP는 public/_headers가 붙인다.
import { handleFetch, type Env as CoreEnv } from "../core/http.js";
import { RoomService } from "../core/service.js";
import { needsCredentialOnPreview, previewDeniedBody, type PreviewEnv } from "../core/preview.js";
import { D1Db } from "./db.js";

export interface Env extends CoreEnv, PreviewEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  ACR_BOOTSTRAP?: string;
  CRON_SECRET?: string;
  ACR_RUNTIME?: string;
  ACR_WEBHOOK_ALLOW_INSECURE?: string;
}

/** 오너 쿠키(코어와 같은 이름) 또는 Bearer 로 온 자격 증명이 실제로 유효한지. */
async function hasCredential(svc: RoomService, request: Request, env: Env): Promise<boolean> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  const cookie = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("acr_owner="))
    ?.slice("acr_owner=".length) ?? "";
  const token = bearer || decodeURIComponent(cookie);
  if (!token) return false;
  if (token.startsWith("acr_osess_")) return !!(await svc.authOwnerSession(token));
  if (token.startsWith("acr_ses_")) return !!(await svc.authSession(token));
  if (token.startsWith("acr_agt_")) return !!(await svc.authAgent(token));
  // 관리자 키(시크릿)는 별도 자격 증명이다. 프리뷰에서도 최초 계정 생성·관리자 CLI 가 동작해야 한다
  // (이 키를 아는 사람은 이미 이 배포의 소유자다).
  return svc.checkAdminKey(env.ACR_ADMIN_KEY, token);
}

// 격리(isolate)마다 한 번만 스키마를 준비한다. 실패하면 다음 요청에서 다시 시도한다.
let dbReady: Promise<D1Db> | null = null;
function readyDb(env: Env): Promise<D1Db> {
  if (!dbReady) {
    const db = new D1Db(env.DB);
    dbReady = db.ensureSchema().then(() => db).catch((e) => { dbReady = null; throw e; });
  }
  return dbReady;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const db = await readyDb(env);
    // 웹훅 발송은 응답을 막지 않도록 waitUntil 로 붙인다(오너·비서의 전송 응답은 그대로 빠르게).
    const svc = new RoomService(db, undefined, {
      allowInsecure: env.ACR_WEBHOOK_ALLOW_INSECURE === "1",
      background: (p) => ctx.waitUntil(p),
    });
    // Workers 환경 객체는 바인딩을 포함하므로 코어가 쓰는 문자열 변수만 추려 넘긴다.
    const coreEnv: CoreEnv = {
      ACR_ADMIN_KEY: env.ACR_ADMIN_KEY,
      ACR_PUBLIC_URL: env.ACR_PUBLIC_URL,
      ACR_BOOTSTRAP: env.ACR_BOOTSTRAP,
      CRON_SECRET: env.CRON_SECRET,
      ACR_RUNTIME: env.ACR_RUNTIME ?? "cloudflare",
    };
    // 프리뷰(브랜치/버전) 배포 주소는 기본이 공개이고 프로덕션 D1 을 볼 수 있다. 자격 증명 없이
    // 데이터 API·MCP·초대 입장을 쓰지 못하게 여기서 먼저 막는다(정적 셸과 로그인 화면은 통과).
    const url = new URL(request.url);
    if (needsCredentialOnPreview(env, url.hostname, url.pathname, request.method) && !(await hasCredential(svc, request, env))) {
      return new Response(JSON.stringify(previewDeniedBody(url.hostname)), {
        status: 401,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "x-agent-lounge-preview": "locked",
        },
      });
    }
    return handleFetch(svc, coreEnv, request, ctx);
  },

  // 매시간: 보존기간 만료 메시지와 만료 세션 정리. 웹훅 발송은 메시지 저장 시점의 waitUntil 이 맡는다.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const db = await readyDb(env);
    const svc = new RoomService(db);
    ctx.waitUntil(svc.purgeExpired().then(() => undefined));
  },
};
