// 초단순 모던 컴포저.
// - 입력한 만큼 1줄에서 최대 6줄(160px)까지 자라고, 그 위로는 내부 스크롤. 전송하면 1줄로 돌아온다.
// - 받는 사람은 네이티브 select 대신 `@` 버튼(커서 자리에 @ 삽입 + 자동완성)과
//   선택된 비서 칩(`@이름 ×`)으로만 다룬다. 자동완성 맨 위에는 `@다들`(방의 모든 비서)이 있다.
// - 그림은 고르는 즉시 브라우저에서 줄여(긴 변 1400px·장당 400KB) 미리보기로 보여 주고, 전송할 때 base64 로 보낸다.
// - Enter 전송 / Shift+Enter 줄바꿈, IME(한글) 조합 중 Enter는 보내지 않는다. 보내는 동안 중복 전송을 막는다.
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar.js";
import { Icon } from "./icons.js";
import { completeMention, mentionTokenAt } from "../lib/mention.js";
import { MAX_IMAGES, formatBytes, prepareImages, type OutgoingImage } from "../lib/image.js";
import { activeAgent, plainPreview, senderName } from "../lib/format.js";
import type { Agent, Message } from "../lib/types.js";

export interface SendInput {
  content: string;
  kind: string;
  recipient: string;
  reply_to?: number;
  attachments?: Array<{ name?: string; mime: string; data: string; width?: number | null; height?: number | null }>;
}

interface Props {
  agents: Agent[];
  recipient: string;
  onRecipient: (id: string) => void;
  replyTo?: Message | null;
  onCancelReply?: () => void;
  onSend: (input: SendInput) => Promise<void>;
  seed?: { text: string; nonce: number } | null;
  focusNonce?: number;
  /** false면 @ 수신자 자동완성을 끈다(방 전체 공개 전용인 스레드 입력창). */
  allowRecipientMention?: boolean;
  placeholder?: string;
  compact?: boolean;
  autoFocus?: boolean;
  /** 그림 첨부를 붙일 수 있는가(기본 true). */
  allowImages?: boolean;
  /** 그림 준비·전송 실패 같은 안내를 화면 토스트로 보낸다. */
  notify?: (message: string) => void;
}

/** 한 줄 높이부터 이 높이까지만 자란다(약 6줄). 넘으면 textarea 안에서 스크롤한다. */
export const MAX_TEXTAREA_HEIGHT = 160;
/** 이 컴포저가 보내는 유일한 메시지 종류. 종류 선택 UI는 없앴다. */
const SEND_KIND = "message";
/** `@다들`: 방의 모든 비서를 한 번에 부르는 특수 후보. */
const EVERYONE_LABEL = "다들";
interface EveryoneCandidate { kind: "everyone"; name: string }
type Candidate = EveryoneCandidate | Agent;
const isEveryone = (c: Candidate): c is EveryoneCandidate => "kind" in c && c.kind === "everyone";

/** 내용 높이에 맞춰 textarea 높이를 다시 잡는다(1줄 → 최대 160px, 그 위는 스크롤). */
function autoSize(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  const full = el.scrollHeight;
  el.style.height = `${Math.min(full, MAX_TEXTAREA_HEIGHT)}px`;
  el.style.overflowY = full > MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
}

export function Composer({ agents, recipient, onRecipient, replyTo, onCancelReply, onSend, seed, focusNonce, allowRecipientMention = true, placeholder, compact, autoFocus, allowImages = true, notify }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [images, setImages] = useState<OutgoingImage[]>([]);
  // 이 초안에서 자동완성이 '대신' 정해 둔 받는 사람. 사용자가 직접 고른 받는 사람과 구분해야
  // 여러 비서를 부를 때만 방 전체로 바꾸고, 직접 고른 DM 을 조용히 공개로 넓히지 않는다.
  const [autoRecipient, setAutoRecipient] = useState<string | null>(null);
  // 이 초안에서 두 명 이상을 골라 이미 방 전체로 보내기로 한 상태.
  // 한 번 방 전체가 되면 이후 선택으로 다시 '한 명에게만' 으로 좁히지 않는다(지목 누락 방지).
  const [broadcast, setBroadcast] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // 본문에 이름을 넣은 뒤 커서를 그 뒤로 옮긴다(React 재렌더 후에 적용).
  const pendingCaret = useRef<number | null>(null);
  // 불러오기 지연 시간: 입력창을 떠난 뒤에만 자동완성을 닫는다(다시 들어와 연 목록을 지우지 않게).
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    const at = pendingCaret.current;
    if (at === null) return;
    pendingCaret.current = null;
    const el = taRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(at, at);
  }, [text]);

  // 내용이 바뀔 때마다 높이를 다시 잰다. 전송으로 비면 1줄로 돌아온다.
  useEffect(() => {
    autoSize(taRef.current);
  }, [text]);

  // 화면 폭이 바뀌면(회전·창 크기) 줄바꿈 위치가 달라져 높이도 달라진다.
  // resize 이벤트 직후에는 아직 새 폭으로 레이아웃이 끝나지 않아 높이를 잘못 재는 경우가 있어
  // 다음 프레임에서 한 번 더 잰다(모바일에서 입력창이 160px 로 굳는 문제).
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => autoSize(taRef.current));
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    if (seed) {
      setText(seed.text);
      const el = taRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }, [seed]);

  useEffect(() => {
    if (autoFocus) taRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (focusNonce) {
      // 다른 곳(구성원 목록 등)에서 지목해 포커스를 돌려받으면 열려 있던 자동완성은 닫는다.
      // 그대로 두면 Enter가 메시지 전송 대신 낡은 후보 선택이 되어 방금 지목한 수신자를 덮어쓴다.
      setMention(null);
      taRef.current?.focus();
    }
  }, [focusNonce]);

  useEffect(() => {
    return () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    };
  }, []);

  const live = useMemo(() => agents.filter((a) => a.status === "active"), [agents]);
  const candidates = useMemo<Candidate[]>(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const list: Candidate[] = [];
    // `@다들`: 이름 검색어가 '다들'·'모두'에 걸릴 때, 그리고 이름이 없을 때(그냥 @) 맨 위에.
    if (live.length && ("다들".includes(q) || "모두".includes(q) || EVERYONE_LABEL.startsWith(q))) {
      list.push({ kind: "everyone", name: EVERYONE_LABEL });
    }
    for (const a of live) if (a.name.toLowerCase().includes(q)) list.push(a);
    return list.slice(0, 8);
  }, [mention, live]);

  const closed = mention === null || candidates.length === 0;
  const selected = mention && candidates.length ? Math.min(mention.index, candidates.length - 1) : 0;

  function updateMention(el: HTMLTextAreaElement) {
    if (!allowRecipientMention) {
      setMention(null);
      return;
    }
    const caret = el.selectionStart ?? el.value.length;
    const token = mentionTokenAt(el.value, caret);
    setMention(token ? { query: token.query, index: 0 } : null);
  }

  function choose(c: Candidate) {
    // 칩(받는 사람)만 바꾸고 본문을 `@Ins`로 두면 상대는 자기 지목으로 읽지 못한다.
    // 입력한 검색어 구간을 고른 이름으로 완성한다.
    const everyone = isEveryone(c);
    const name = c.name;
    const el = taRef.current;
    const caret = el?.selectionStart ?? text.length;
    const done = completeMention(text, caret, name);
    if (done.replaced) {
      if (done.text === text) {
        // 뒤 공백을 그대로 쓴 경우처럼 본문이 그대로면, 재렌더가 없으니 커서를 바로 옮긴다.
        el?.focus();
        el?.setSelectionRange(done.caret, done.caret);
      } else {
        pendingCaret.current = done.caret;
        setText(done.text);
      }
    }
    // 받는 사람(지정 수신)은 **이 초안에서 무엇을 골랐는지**로만 정한다. 본문 글자를 훑어
    // "다른 이름이 보이니 방 전체" 같은 추론은 하지 않는다 — 코드·인용 속 이름, 서로의 접두사인
    // 이름 때문에 한 명에게 보내려던 글이 방 전체로 새는 일이 그 경로에서 반복됐다.
    //   1) `@다들`            → 방 전체(명시적 전체 호출)
    //   2) 이미 방 전체로 정함 → 그대로 방 전체(뒤에서 고른 이름이 다시 DM 으로 좁히지 않는다)
    //   3) 자동으로 정해 둔 수신자에서 다른 비서를 또 고름 → 방 전체(여러 명 호출)
    //   4) 그 밖(수신자 없음·사용자가 직접 고른 수신자) → 방금 고른 비서 한 명에게만
    if (everyone) {
      setBroadcast(true);
      setAutoRecipient(null);
      onRecipient("");
      notify?.("방의 모든 비서에게 알립니다(@다들).");
      setMention(null);
      taRef.current?.focus();
      return;
    }
    if (!broadcast) {
      if (autoRecipient && autoRecipient === recipient && autoRecipient !== (c as Agent).id) {
        setBroadcast(true);
        setAutoRecipient(null);
        onRecipient("");
        notify?.("여러 비서를 불렀으니 방 전체로 보냅니다.");
      } else if (autoRecipient !== recipient || !recipient) {
        // 수신자가 없거나 사용자가 직접 고른 수신자다 → 방금 고른 비서로 바꾼다(수신 범위는 1명 그대로).
        setAutoRecipient((c as Agent).id);
        onRecipient((c as Agent).id);
      }
    }
    setMention(null);
    taRef.current?.focus();
  }

  /**
   * `@` 버튼: 커서 자리에 `@`를 넣고 자동완성 목록을 연다.
   * 앞 글자에 붙지 않게 한 칸 띄우고, 뒤에 이미 본문이 있으면 `@`와 본문 사이도 띄운다 —
   * 본문 단어가 검색어로 오인되어 지워지지 않게. 커서는 `@` 바로 뒤에 둔다.
   */
  function insertMentionMark() {
    const el = taRef.current;
    const value = el?.value ?? text;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const leadSpace = start > 0 && !/\s/.test(value[start - 1]);
    const proseFollows = end < value.length;
    const mark = (leadSpace ? " @" : "@") + (proseFollows ? " " : "");
    const next = value.slice(0, start) + mark + value.slice(end);
    pendingCaret.current = start + mark.length - (proseFollows ? 1 : 0);
    setText(next);
    setMention(allowRecipientMention && live.length ? { query: "", index: 0 } : null);
    el?.focus();
  }

  /** 고른 그림을 브라우저에서 줄여 미리보기로 담는다. 실패는 토스트로 알리고 나머지는 그대로 둔다. */
  async function addFiles(files: File[]) {
    if (!allowImages || !files.length) return;
    setPreparing(true);
    try {
      const { images: added, errors } = await prepareImages(files, images.length, images.reduce((n, i) => n + i.bytes, 0));
      if (added.length) setImages((prev) => [...prev, ...added].slice(0, MAX_IMAGES));
      if (errors.length) notify?.(errors[0]);
    } finally {
      setPreparing(false);
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
    if (files.length) void addFiles(files);
  }

  /**
   * 낙관적 전송: 엔터/전송을 누른 즉시 입력창을 비우고(피드는 useWorkspace 가 임시 메시지로 먼저 그린다)
   * 서버 응답을 기다리지 않는다. 실패하면 보내려던 글·그림을 되돌려 다시 보낼 수 있게 하고,
   * 호출부가 토스트로 알린다.
   */
  async function submit() {
    const content = text.trim();
    if (preparing || (!content && !images.length)) return;
    const draft = text;
    const draftImages = images;
    const attachments = draftImages.map((img) => ({
      name: img.name, mime: img.mime, data: img.data, width: img.width, height: img.height,
    }));
    setText("");
    setImages([]);
    setMention(null);
    setAutoRecipient(null);
    setBroadcast(false);
    setSending(true);
    try {
      await onSend({ content, kind: SEND_KIND, recipient, reply_to: replyTo?.seq, attachments: attachments.length ? attachments : undefined });
    } catch {
      // 그 사이에 다른 글을 쓰기 시작했으면 덮지 않는다(초안 보존).
      setText((prev) => (prev ? prev : draft));
      setImages((prev) => (prev.length ? prev : draftImages));
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const composing = e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
    if (!closed) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMention((m) => (m ? { ...m, index: (selected + 1) % candidates.length } : m));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMention((m) => (m ? { ...m, index: (selected - 1 + candidates.length) % candidates.length } : m));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        if (composing) return;
        e.preventDefault();
        choose(candidates[selected]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !composing) {
      e.preventDefault();
      void submit();
    }
  }

  const recipientAgent = activeAgent(agents, recipient);
  const canMention = allowRecipientMention && !compact;
  const hint =
    placeholder ??
    (compact
      ? "답글 입력"
      : recipientAgent
        ? `@${recipientAgent.name}에게만 보내기`
        : canMention && live.length
          ? "메시지 입력 (@로 비서 호출, @다들 전체)"
          : "메시지 입력");
  const empty = !text.trim() && images.length === 0;

  return (
    <form
      className={compact ? "composer composer-compact px-3 pb-3 pt-1" : "composer border-t border-line pt-2"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {replyTo ? (
        <div className="composer-chip">
          <Icon name="reply" size={14} />
          <span className="min-w-0 flex-1 truncate">
            답장 · <strong>{senderName(replyTo)}</strong> · {replyTo.deleted ? "삭제된 메시지" : plainPreview(replyTo.content) || (replyTo.attachments?.length ? "사진" : "")}
          </span>
          <button type="button" className="btn-icon h-6 w-6" onClick={onCancelReply} aria-label="답장 대상 해제">
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}

      <div className="composer-box">
        {!closed ? (
          <div className="mention-popup" role="listbox" aria-label="참여자 지목">
            {candidates.map((c, i) => {
              const everyone = isEveryone(c);
              return (
                <button
                  key={everyone ? "__everyone__" : c.id}
                  type="button"
                  role="option"
                  aria-selected={i === selected}
                  className="mention-item"
                  // 포인터·보조 기술 모두 click 하나로 고른다. mousedown의 기본 동작(포커스 이동)만
                  // 막아 본문 커서를 잃지 않게 한다.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(c)}
                >
                  <Avatar name={c.name} small />
                  <span className="font-semibold">@{c.name}</span>
                  {everyone ? (
                    <span className="mention-sub">방의 모든 비서</span>
                  ) : (c as Agent).product_self_declared ? (
                    <span className="mention-sub">{(c as Agent).product_self_declared}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {images.length ? (
          <div className="composer-images" aria-label="첨부할 그림">
            {images.map((img, i) => (
              <div key={`${img.name}-${i}`} className="composer-image">
                <img src={img.preview} alt={img.name || "첨부 그림"} />
                <button
                  type="button"
                  className="composer-image-x"
                  aria-label="그림 빼기"
                  title="그림 빼기"
                  onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                >
                  <Icon name="close" size={12} />
                </button>
                <span className="composer-image-meta">{formatBytes(img.bytes)}</span>
              </div>
            ))}
          </div>
        ) : null}

        <textarea
          ref={taRef}
          rows={1}
          maxLength={4000}
          placeholder={hint}
          aria-label="메시지 내용"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            updateMention(e.target);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => {
            // 120ms 뒤에도 포커스가 입력창에 없을 때만 닫는다. 그 사이 다시 포커스해 연
            // 목록(예: @ 버튼을 눌러 연 팝업)을 낡은 타이머가 지우지 않게 한다.
            if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
            blurTimer.current = window.setTimeout(() => {
              blurTimer.current = null;
              if (document.activeElement !== taRef.current) setMention(null);
            }, 120);
          }}
        />

        {compact ? (
          <div className="composer-toolbar composer-toolbar-compact">
            <span className="flex-1" />
            <button type="submit" className="composer-send" disabled={empty || sending || preparing} aria-label="스레드에 보내기">
              <Icon name="send" size={14} />
              <span className="composer-send-text">보내기</span>
            </button>
          </div>
        ) : (
          <div className="composer-toolbar">
            {canMention && live.length ? (
              <button
                type="button"
                className="composer-at"
                aria-label="비서 호출 (@)"
                title="비서 호출 (@)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={insertMentionMark}
              >
                <Icon name="at" size={15} />
              </button>
            ) : null}

            {allowImages && images.length < MAX_IMAGES ? (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  hidden
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    void addFiles(files);
                  }}
                />
                <button
                  type="button"
                  className="composer-at"
                  aria-label="그림 첨부"
                  title="그림 첨부 (스크린샷은 붙여넣기도 됩니다)"
                  disabled={preparing}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => fileRef.current?.click()}
                >
                  <Icon name="image" size={15} />
                </button>
              </>
            ) : null}

            {recipientAgent ? (
              <span className="composer-recipient">
                <strong className="truncate">@{recipientAgent.name}</strong>
                <button
                  type="button"
                  className="composer-recipient-x"
                  onClick={() => {
                    setAutoRecipient(null);
                    setBroadcast(false);
                    onRecipient("");
                  }}
                  aria-label="받는 사람 해제 (방 전체로)"
                  title="방 전체로"
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ) : null}

            <span className="composer-hint hidden sm:inline">
              {preparing ? (
                "그림 준비 중…"
              ) : (
                <>
                  <strong>Enter</strong> 전송 · <strong>Shift+Enter</strong> 줄바꿈
                </>
              )}
            </span>
            <span className="flex-1" />
            <button
              type="submit"
              className="composer-send"
              disabled={empty || sending || preparing}
              aria-label={sending ? "보내는 중" : preparing ? "그림 준비 중" : "전송"}
            >
              <Icon name="send" size={14} />
              <span className="composer-send-text">{sending ? "보내는 중" : "전송"}</span>
            </button>
          </div>
        )}
      </div>
    </form>
  );
}
