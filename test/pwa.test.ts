// 홈 화면 앱(PWA) 검증. 아이폰 '홈 화면에 추가'로 전체 화면 앱처럼 뜨는 데 필요한 것만 보장한다:
// 매니페스트·아이콘 파일(실제 PNG 크기까지), HTML 메타 태그, CSP가 매니페스트·이미지를 막지 않는지,
// 그리고 /api 응답을 캐시해 로그인·폴링을 꼬이게 할 서비스 워커가 없는지.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
const exists = (rel: string) => existsSync(new URL(`../../${rel}`, import.meta.url));

/** PNG IHDR에서 폭·높이·색 타입을 읽는다(외부 라이브러리 없이 파일 자체를 검사). */
function pngHeader(rel: string): { width: number; height: number; colorType: number } {
  const buf = readFileSync(new URL(`../../${rel}`, import.meta.url));
  const signature = "89504e470d0a1a0a";
  assert.equal(buf.subarray(0, 8).toString("hex"), signature, `${rel}는 PNG여야 한다`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `${rel}에 IHDR 청크가 있어야 한다`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25] };
}

const SHELLS = ["web/index.html", "public/index.html", "public/app/index.html"];

test("매니페스트는 홈 화면 앱에 필요한 값을 갖는다", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(manifest.name, "Agent Lounge");
  assert.equal(manifest.short_name, "Agent Lounge");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone", "standalone이어야 사파리 UI 없이 전체 화면으로 뜬다");
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);

  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
  assert.ok(sizes.includes("192x192"), "192x192 아이콘이 있어야 한다");
  assert.ok(sizes.includes("512x512"), "512x512 아이콘이 있어야 한다");
  assert.ok(
    manifest.icons.some((i: { purpose?: string }) => (i.purpose ?? "").includes("maskable")),
    "마스킹 아이콘(안드로이드 적응형) 하나는 maskable이어야 한다",
  );
});

test("매니페스트가 가리키는 아이콘 파일이 실제 그 크기의 PNG로 존재한다", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  for (const icon of manifest.icons as { src: string; sizes: string; type: string }[]) {
    assert.ok(icon.src.startsWith("/"), `${icon.src}는 루트 기준 경로여야 한다`);
    assert.equal(icon.type, "image/png");
    const rel = "public" + icon.src;
    assert.ok(exists(rel), `${rel} 파일이 없다`);
    const h = pngHeader(rel);
    const [w, hh] = icon.sizes.split("x").map(Number);
    assert.deepEqual({ width: h.width, height: h.height }, { width: w, height: hh }, `${rel} 크기가 sizes와 다르다`);
    assert.ok(h.colorType !== 4 && h.colorType !== 6, `${rel}는 투명 배경이면 안 된다(아이폰이 검게 칠한다)`);
  }
});

test("애플 터치 아이콘은 180x180 불투명 PNG다", () => {
  const h = pngHeader("public/icons/apple-touch-icon.png");
  assert.deepEqual({ width: h.width, height: h.height }, { width: 180, height: 180 });
  assert.ok(h.colorType !== 4 && h.colorType !== 6, "투명 배경이면 홈 화면 아이콘이 검게 나온다");
});

test("셸 HTML(소스·빌드 산출물·루트)에 홈 화면 앱 메타 태그가 모두 있다", () => {
  const required: [string, RegExp][] = [
    ["manifest 링크", /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/],
    ["apple-touch-icon", /<link[^>]+rel="apple-touch-icon"[^>]+href="\/icons\/apple-touch-icon\.png"/],
    ["apple-mobile-web-app-capable", /<meta[^>]+name="apple-mobile-web-app-capable"[^>]+content="yes"/],
    ["mobile-web-app-capable", /<meta[^>]+name="mobile-web-app-capable"[^>]+content="yes"/],
    ["apple-mobile-web-app-title", /<meta[^>]+name="apple-mobile-web-app-title"[^>]+content="Agent Lounge"/],
    ["apple-mobile-web-app-status-bar-style", /<meta[^>]+name="apple-mobile-web-app-status-bar-style"[^>]+content="default"/],
    ["theme-color", /<meta[^>]+name="theme-color"[^>]+content="#[0-9a-f]{6}"/i],
    ["viewport-fit=cover", /<meta[^>]+name="viewport"[^>]+content="[^"]*viewport-fit=cover/],
  ];
  for (const shell of SHELLS) {
    const html = read(shell);
    for (const [label, re] of required) {
      assert.match(html, re, `${shell}에 ${label} 가 없다`);
    }
  }
});

test("CSP가 매니페스트와 아이콘을 막지 않는다(default-src 'none' 아래에서는 허용 목록이 필요)", () => {
  const headers = read("public/_headers");
  const blocks = headers.split(/\n(?=\S)/);
  for (const path of ["/", "/app/*"]) {
    const block = blocks.find((b) => b.split("\n")[0].trim() === path);
    assert.ok(block, `_headers에 ${path} 규칙이 없다`);
    const csp = block.split("\n").find((l) => l.trim().startsWith("Content-Security-Policy:"));
    assert.ok(csp, `${path}에 CSP가 없다`);
    assert.match(csp!, /manifest-src 'self'/, `${path} CSP에 manifest-src 'self' 가 없으면 매니페스트 요청이 막힌다`);
    assert.match(csp!, /img-src 'self'/, `${path} CSP에 img-src 'self' 가 없으면 아이콘·이미지가 막힌다`);
  }
  // API 응답을 캐시하지 않는다: HTML·UI는 no-store, API는 _headers가 아니라 코어가 직접 붙이는 no-store.
  const api = headers.split(/\n(?=\S)/).find((b) => b.split("\n")[0].trim().startsWith("/api"));
  assert.equal(api, undefined, "_headers에 /api 규칙을 두지 않는다(코어가 응답별 캐시 헤더를 정한다)");
});

test("서비스 워커를 두지 않는다(/api·HTML 캐시로 로그인·폴링이 꼬이는 것을 피한다)", () => {
  assert.equal(exists("public/sw.js"), false);
  assert.equal(exists("web/public/sw.js"), false);
  const assets = ["public/index.html", "public/app/index.html"].map(read).join("\n");
  assert.doesNotMatch(assets, /serviceWorker\s*\.\s*register/, "셸 HTML이 서비스 워커를 등록하면 안 된다");
  assert.doesNotMatch(read("web/index.html"), /serviceWorker\s*\.\s*register/);
});

// wrangler dev(ACR_EXTERNAL_BASE)로 돌 때만: Cloudflare 정적 자산이 매니페스트·아이콘을
// 올바른 Content-Type으로 200 서빙하는지 확인한다(로컬 파일 검사만으로는 배포 경로를 못 본다).
const EXTERNAL = process.env.ACR_EXTERNAL_BASE;
test("워커가 매니페스트·아이콘을 올바른 Content-Type으로 서빙한다", { skip: !EXTERNAL && "ACR_EXTERNAL_BASE 없음(로컬 파일 검사만)" }, async () => {
  const base = EXTERNAL!.replace(/\/$/, "");
  const cases: [string, RegExp][] = [
    ["/manifest.webmanifest", /^application\/manifest\+json\b/],
    ["/icons/icon-192.png", /^image\/png\b/],
    ["/icons/icon-512.png", /^image\/png\b/],
    ["/icons/apple-touch-icon.png", /^image\/png\b/],
  ];
  for (const [path, type] of cases) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, `${path}가 200이 아니다`);
    assert.match(res.headers.get("content-type") ?? "", type, `${path} Content-Type이 ${type}가 아니다`);
    await res.arrayBuffer();
  }
  // 셸 HTML도 같은 경로에서 200이고 매니페스트를 가리킨다(프로덕션 루트가 React 셸인지).
  const shell = await fetch(base + "/");
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /rel="manifest"[^>]+manifest\.webmanifest/);
});
