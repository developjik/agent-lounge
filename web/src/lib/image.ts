// 그림 첨부의 브라우저 쪽 규칙: 형식·크기 검사, 긴 변 리사이즈, base64 만들기.
// 서버(core/service.ts)의 상한과 같은 값을 쓴다. 여기서 줄여 두면 D1(행 2MB)과 무료 플랜 쓰기를
// 넘지 않고, 모바일 회선에서도 전송이 빠르다. R2 없이 D1 에 base64 로 담는 경로다.
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
/** 서버와 같은 장당 상한(base64 로 바꾸기 전 바이트). */
export const MAX_IMAGE_BYTES = 400_000;
/** 서버와 같은 한 메시지 합계 상한. */
export const MAX_IMAGES_TOTAL_BYTES = 900_000;
export const MAX_IMAGES = 3;
/** 원본 파일 허용 크기(휴대폰 스크린샷·카메라 사진). 이보다 크면 고르는 순간 알려 준다. */
export const MAX_SOURCE_BYTES = 12_000_000;
/** 긴 변 기준 리사이즈 목표. 텍스트(스크린샷)도 읽히고 파일은 작아진다. */
export const MAX_EDGE = 1400;

export interface OutgoingImage {
  name: string;
  mime: string;
  /** base64(접두사 없는) — 서버 attachments[].data 로 그대로 보낸다. */
  data: string;
  bytes: number;
  width: number | null;
  height: number | null;
  /** 전송 전 화면 미리보기(data URL). 서버에는 보내지 않는다. */
  preview: string;
}

export function isAllowedImage(mime: string): boolean {
  return (IMAGE_MIMES as readonly string[]).includes(mime);
}

/** base64 문자열의 디코딩 후 바이트 수(패딩 반영). */
export function base64Bytes(data: string): number {
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
}

/** 긴 변이 max 를 넘으면 비율을 지켜 줄인다. 원본보다 키우지는 않는다. */
export function fitWithin(width: number, height: number, max = MAX_EDGE): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w <= max && h <= max) return { width: w, height: h };
  const scale = max / Math.max(w, h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** 고른 파일을 그대로 보낼 수 있는지. 문제가 있으면 그 이유(사용자 문장)를 돌려준다. */
export function imageRejectReason(file: { type?: string; size?: number }): string | null {
  const type = (file.type ?? "").toLowerCase();
  if (!isAllowedImage(type)) return "PNG·JPG·WebP·GIF 그림만 올릴 수 있습니다.";
  if (Number(file.size ?? 0) > MAX_SOURCE_BYTES) return "그림이 너무 큽니다(12MB 이하). 화면을 캡처해 다시 올려 주세요.";
  if (Number(file.size ?? 0) <= 0) return "빈 파일입니다.";
  return null;
}

/**
 * 고른 파일들을 메시지 첨부로 준비한다. 장수·합계 상한을 넘으면 그만큼만 받는다.
 * 실패한 파일은 이유와 함께 돌려주고(화면이 토스트로 알린다), 나머지는 그대로 보낸다.
 */
export async function prepareImages(files: File[], alreadyCount: number, alreadyBytes = 0): Promise<{ images: OutgoingImage[]; errors: string[] }> {
  const images: OutgoingImage[] = [];
  const errors: string[] = [];
  // 이미 붙인 그림의 크기까지 합쳐서 센다 — 나눠 붙였을 때 서버(합계 900KB)에서 거부되지 않게.
  let total = alreadyBytes;
  for (const file of files) {
    if (alreadyCount + images.length >= MAX_IMAGES) {
      errors.push(`그림은 한 메시지에 ${MAX_IMAGES}장까지입니다.`);
      break;
    }
    const reason = imageRejectReason(file);
    if (reason) {
      errors.push(reason);
      continue;
    }
    try {
      const img = await prepareImage(file);
      if (total + img.bytes > MAX_IMAGES_TOTAL_BYTES) {
        errors.push("그림 합계가 너무 큽니다. 장수를 줄여 주세요.");
        continue;
      }
      total += img.bytes;
      images.push(img);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "그림을 읽지 못했습니다.");
    }
  }
  return { images, errors };
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("그림을 읽지 못했습니다."));
    reader.readAsDataURL(file);
  });
}

/** 대체 경로는 이미 만든 data URL 로 연다(blob: URL 은 CSP img-src 'self' data: 가 막는다). */
async function decode(file: File, dataUrl: string): Promise<CanvasImageSource & { width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return bitmap as CanvasImageSource & { width: number; height: number };
    } catch {
      // Safari 구버전 등: 아래 이미지 엘리먼트 경로로.
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img as unknown as CanvasImageSource & { width: number; height: number });
    img.onerror = () => reject(new Error("그림을 열지 못했습니다."));
    img.src = dataUrl;
  });
}

/** 파일 하나를 리사이즈·압축해 base64 첨부로. */
export async function prepareImage(file: File): Promise<OutgoingImage> {
  const reason = imageRejectReason(file);
  if (reason) throw new Error(reason);
  const source = await readAsDataUrl(file);
  const dataUrl = /^data:([^;,]+);base64,(.*)$/is.exec(source);
  if (!dataUrl) throw new Error("그림을 읽지 못했습니다.");
  const original = { data: dataUrl[2], bytes: base64Bytes(dataUrl[2]) };
  // GIF 는 애니메이션을 살리려고 리사이즈하지 않는다(작을 때만 허용).
  if (file.type === "image/gif") {
    if (original.bytes > MAX_IMAGE_BYTES) throw new Error("GIF 는 400KB 이하만 올릴 수 있습니다.");
    const bitmap = await decode(file, source).catch(() => null);
    return {
      name: file.name || "image.gif", mime: "image/gif", data: original.data, bytes: original.bytes,
      width: bitmap?.width ?? null, height: bitmap?.height ?? null, preview: source,
    };
  }
  const bitmap = await decode(file, source);
  const size = fitWithin(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("그림을 줄이지 못했습니다.");
  // 투명 PNG 를 JPEG 로 바꿀 때 검게 나오지 않도록 흰 바탕을 깐다.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  if ("close" in bitmap && typeof (bitmap as ImageBitmap).close === "function") (bitmap as ImageBitmap).close();

  // PNG 스크린샷은 글자가 또렷하도록 PNG 로 먼저 시도하고, 상한을 넘으면 JPEG 로.
  const attempts: Array<[string, number]> = file.type === "image/png"
    ? [["image/png", 1], ["image/jpeg", 0.82], ["image/jpeg", 0.7]]
    : [["image/jpeg", 0.85], ["image/jpeg", 0.72]];
  for (const [mime, quality] of attempts) {
    const out = canvas.toDataURL(mime, quality);
    const match = /^data:([^;,]+);base64,(.*)$/is.exec(out);
    if (!match) continue;
    const bytes = base64Bytes(match[2]);
    if (bytes > MAX_IMAGE_BYTES) continue;
    return { name: file.name || "image.jpg", mime, data: match[2], bytes, width: size.width, height: size.height, preview: out };
  }
  throw new Error("그림을 400KB 아래로 줄이지 못했습니다. 더 작은 그림을 올려 주세요.");
}

/** 12.3KB 처럼 사람이 읽는 크기. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0KB";
  if (bytes < 1000) return `${bytes}B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)}KB`;
  return `${(bytes / 1_000_000).toFixed(1)}MB`;
}
