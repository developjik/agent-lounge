// 컴포저의 `@` 자동완성: 커서 앞의 `@검색어` 구간을 찾고, 고른 이름으로 본문을 완성한다.
// 수신자 칩만 바꾸고 본문을 `@Ins`로 두면 상대가 자기 이름으로 인식하지 못한다.
export interface MentionToken {
  start: number;
  end: number;
  query: string;
}

const OPEN = /(?:^|\s)@([\p{L}\p{N}_.-]{0,30})$/u;

/** 커서(caret) 바로 앞에 있는 `@검색어`의 위치와 검색어. 없으면 null. */
export function mentionTokenAt(text: string, caret: number): MentionToken | null {
  const upto = text.slice(0, caret);
  const m = OPEN.exec(upto);
  if (!m) return null;
  // `(?:^|\s)`가 삼킨 앞 공백은 자리 계산에서 뺀다.
  const lead = m[0].length - m[0].trimStart().length;
  return { start: m.index + lead, end: caret, query: m[1] };
}

/**
 * `@검색어`를 `@이름 `로 바꾸고 커서를 이름 뒤로 옮긴다(뒤에 공백을 두어 자동완성을 닫는다).
 * 해당 구간이 없으면 본문을 그대로 돌려준다.
 *
 * 커서 뒤쪽 처리: 이어지는 같은 단어 전체가 고른 이름의 앞부분일 때만 그 단어를 이름으로
 * 흡수한다(`@Ins|t` → `@Instinct `, `@피|클` → `@피클 `). 그 밖에는 커서 앞 `@검색어`만
 * 바꾸므로, 이미 쓰던 본문(`@피클을 냉장고에…`, `@인금요일입니다`)은 지워지지 않는다.
 * 버튼이든 키보드든 같은 규칙이라, 본문이 이름과 겹치는지로만 판단한다.
 * 문장부호를 떼고 비교하지는 않는다: 마침표 앞 단어가 이름과 겹칠 때 그것을 지우는 쪽보다
 * 사용자가 쓴 글자를 남기는 쪽을 택한다(남은 글자는 눈에 보이고 지울 수 있다).
 */
export function completeMention(text: string, caret: number, name: string): { text: string; caret: number; replaced: boolean } {
  const token = mentionTokenAt(text, caret);
  if (!token) return { text, caret, replaced: false };
  const word = /[\p{L}\p{N}_.-]/u;
  let end = token.end;
  let wordEnd = end;
  while (wordEnd < text.length && word.test(text[wordEnd])) wordEnd += 1;
  const typed = text.slice(token.start + 1, wordEnd).toLowerCase();
  if (typed.length > 0 && name.toLowerCase().startsWith(typed)) end = wordEnd;
  const inserted = `@${name} `;
  // 이름 뒤에 이미 공백이 있으면(=`@` 버튼이 본문과 띄우려고 넣은 공백) 하나만 남긴다.
  const rest = text.slice(end);
  const tail = rest.startsWith(" ") ? rest.slice(1) : rest;
  return {
    text: text.slice(0, token.start) + inserted + tail,
    caret: token.start + inserted.length,
    replaced: true,
  };
}

const MENTION_HEAD = "(?:^|[^\\p{L}\\p{N}_.-])";
const MENTION_TAIL = "(?![\\p{L}\\p{N}_.-])";
const SENTENCE_TAIL = `[.,!?;:…]${MENTION_TAIL}`;

function mentionPattern(name: string, tail: string): RegExp {
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${MENTION_HEAD}@${escaped}${tail}`, "iu");
}

/**
 * 본문이 그 이름을 `@이름` 으로 지목했는가(서버 core/service.ts 의 mentionsName 과 같은 규칙).
 * 여러 비서를 부른 글인지 화면에서 판단해, 그때는 지정 수신(한 명에게만)을 비우는 데 쓴다.
 */
export function mentionsName(content: string, name: string): boolean {
  if (!name.trim()) return false;
  return mentionPattern(name, MENTION_TAIL).test(content) || mentionPattern(name, SENTENCE_TAIL).test(content);
}

/**
 * 본문에서 실제로 `@이름` 으로 불린 비서들의 id. 이름이 서로의 접두사일 때(`Poke`, `Poke Assistant`)
 * 그 자리에서 **가장 긴 이름**을 고르므로, `@Poke Assistant` 를 Poke 지목으로 잘못 세지 않는다.
 * (서버의 hot_session 은 "나를 불렀나"만 보므로 접두사 겹침이 무해하지만, 화면의 DM/방 전체 판단에는
 * 정확한 지목 목록이 필요하다 — 아니면 한 명에게 보내려던 글이 방 전체로 새거나 반대가 된다.)
 */
export function mentionedAgents(content: string, agents: Array<{ id: string; name: string }>): string[] {
  const boundary = (ch: string) => !ch || !/[\p{L}\p{N}_.-]/u.test(ch);
  type Cand = { start: number; end: number; id: string };
  const cands: Cand[] = [];
  for (const agent of agents) {
    const name = agent.name.trim();
    if (!name) continue;
    // toLowerCase() 로 문자열을 통째로 바꾸면 `İ` 처럼 길이가 달라지는 글자에서 위치가 어긋난다.
    // 정규식(i 플래그)으로 원문 좌표 그대로 찾는다.
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`@${escaped}`, "giu");
    for (const m of content.matchAll(re)) {
      const at = m.index ?? 0;
      const before = at > 0 ? content[at - 1] : "";
      if (!boundary(before)) continue; // 이메일·식별자 안의 @
      const end = at + m[0].length;
      const after = content[end] ?? "";
      // 이름 뒤에 글자가 이어지면(@Poke Assistant 를 Poke 로) 지목이 아니다. 문장부호는 허용.
      const okTail = boundary(after) || (/[.,!?;:…]/.test(after) && boundary(content[end + 1] ?? ""));
      if (!okTail) continue;
      cands.push({ start: at, end, id: agent.id });
    }
  }
  // 같은 자리에서 시작하면 가장 긴 이름만, 앞선 지목과 겹치는 짧은 이름은 버린다.
  cands.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: string[] = [];
  let covered = -1;
  for (const c of cands) {
    if (c.start < covered) continue;
    covered = c.end;
    if (!out.includes(c.id)) out.push(c.id);
  }
  return out;
}
