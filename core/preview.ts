// Cloudflare Workers Builds 프리뷰 URL 의 익명 접근을 코드에서 막는다.
//
// 배경: 이 프로젝트는 `main` 이 아닌 브랜치를 푸시하면 Workers Builds 가 프리뷰 배포와
// `<브랜치>-<워커이름>.<계정>.workers.dev` 주소를 만든다. 프리뷰는 기본이 **공개**이고,
// 버전 배포는 프로덕션과 같은 바인딩(D1)을 쓰기 때문에 그 주소로 프로덕션 데이터에 닿을 수 있다.
// Cloudflare 대시보드의 Access(Zero Trust)로 막는 것이 가장 확실하지만, 그 설정 없이도
// 코드 선에서 "프리뷰 호스트에서는 자격 증명 없는 데이터 API 호출을 거부"한다.
//
// 판별 규칙(외우기 쉽게):
//   프로덕션  <워커이름>.<계정>.workers.dev            예: agent-common-room.developjik.workers.dev
//   프리뷰    <별칭>-<워커이름>.<계정>.workers.dev      예: feat-ui-agent-common-room.developjik.workers.dev
//             <버전해시>-<워커이름>.<계정>.workers.dev
//   그 밖(사용자 지정 도메인·localhost·다른 워커)은 프로덕션으로 본다(잘못 잠그지 않는다).
// `ACR_PREVIEW_GUARD=off` 로 끌 수 있고, `ACR_PROD_HOSTS`(쉼표 구분)로 프로덕션 호스트를 더 넣을 수 있다.

export interface PreviewEnv {
  /** "off" 면 이 가드를 끈다(프리뷰 환경에서 직접 쓰는 경우). */
  ACR_PREVIEW_GUARD?: string;
  /** 이 워커의 이름. wrangler.toml 의 name 과 같아야 프리뷰 별칭을 알아본다. */
  ACR_WORKER_NAME?: string;
  /** 프로덕션으로 취급할 호스트(쉼표 구분). 사용자 지정 도메인을 붙였을 때 넣는다. */
  ACR_PROD_HOSTS?: string;
  /** 공개 주소. 그 호스트도 프로덕션으로 취급한다. */
  ACR_PUBLIC_URL?: string;
}

const DEFAULT_WORKER_NAME = "agent-common-room";
const WORKERS_DEV = /^[a-z0-9-]+\.workers\.dev$/;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** 이 요청이 프리뷰(브랜치/버전) 배포 주소인가. */
export function isPreviewHost(env: PreviewEnv, hostname: string): boolean {
  if ((env.ACR_PREVIEW_GUARD ?? "").trim().toLowerCase() === "off") return false;
  const host = String(hostname ?? "").toLowerCase().replace(/:\d+$/, "");
  if (!host) return false;
  const allowed = new Set<string>();
  for (const h of (env.ACR_PROD_HOSTS ?? "").split(",")) {
    const v = h.trim().toLowerCase();
    if (v) allowed.add(v);
  }
  const publicHost = hostOf(env.ACR_PUBLIC_URL ?? "");
  if (publicHost) allowed.add(publicHost);
  if (allowed.has(host)) return false;
  const worker = (env.ACR_WORKER_NAME ?? DEFAULT_WORKER_NAME).trim().toLowerCase().replace(/:$/, "");
  if (!worker) return false;
  // <별칭>-<워커이름>.<계정>.workers.dev — 별칭·버전 접두사는 항상 워커 이름 앞에 붙는다.
  const label = host.split(".")[0];
  const rest = host.slice(label.length + 1);
  if (!WORKERS_DEV.test(rest)) return false;
  return label !== worker && label.endsWith(`-${worker}`);
}

/**
 * 프리뷰 호스트에서 자격 증명 없이 허용되는 경로.
 *  - 정적 UI(/)·앱 번들은 데이터가 없으므로 공개해도 된다(로그인 화면이 떠야 한다).
 *  - 로그인·로그아웃·계정 연결과 `GET /api/setup` 만 공개한다.
 *  - `/api/setup/bootstrap`(관리자 키 최초 발급)과 데이터·쓰기 API, `/mcp`, 초대 입장(POST /api/join/…)은
 *    모두 자격 증명을 요구한다 — 프리뷰가 프로덕션 D1 을 보고 있어도 익명으로는 아무것도 못 바꾼다.
 */
export function previewAllowsAnonymous(pathname: string, method: string): boolean {
  const m = (method || "GET").toUpperCase();
  const path = pathname || "/";
  // /mcp 는 비서 토큰이 곧 권한이지만, 프리뷰에서는 자격 증명을 먼저 확인한다(아래에서 잠근다).
  if (path === "/mcp") return false;
  if (!path.startsWith("/api/")) return true; // 정적 파일·/join/:tok 안내 페이지(토큰이 곧 권한)
  if (path === "/api/setup" && m === "GET") return true;
  return m === "POST" && /^\/api\/auth\/(login|logout|legacy|upgrade)$/.test(path);
}

/** 프리뷰 호스트 + 익명 + 데이터 API/ MCP 조합인가(자격 증명 확인이 필요한 요청). */
export function needsCredentialOnPreview(env: PreviewEnv, hostname: string, pathname: string, method: string): boolean {
  return isPreviewHost(env, hostname) && !previewAllowsAnonymous(pathname, method);
}

/** 거부 응답. 브라우저·스크립트 모두 이해할 수 있게 JSON 으로 짧게 알린다. */
export function previewDeniedBody(hostname: string) {
  return {
    error: {
      code: "preview_locked",
      message: `이 주소(${hostname})는 미리보기 배포입니다. 소유자로 로그인하거나 비서 토큰(Authorization: Bearer)으로만 데이터 API 를 쓸 수 있습니다. 프로덕션은 https://agent-common-room.developjik.workers.dev 입니다.`,
    },
    preview: true,
  };
}
