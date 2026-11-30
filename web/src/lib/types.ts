// 서버(core/service.ts)가 돌려주는 모양 그대로의 타입. 화면은 여기 있는 것만 말한다.

export type Runtime = string;

export interface SetupState {
  admin_key_configured: boolean;
  bootstrap_allowed: boolean;
  needs_owner?: boolean;
  /** 아직 계정에 연결되지 않은 기존 방(로비) 수. */
  legacy_rooms?: number;
  schema_version: number;
  runtime?: Runtime;
}

export interface Owner {
  id: string;
  login_id: string;
  display_name: string;
  created_at: string;
  last_login_at: string | null;
}

export interface Workspace {
  id: string;
  name: string;
  created_at: string;
  lobby_room_id: string | null;
  legacy: boolean;
}

export interface OwnerMe {
  owner: Owner;
  workspaces: Workspace[];
}

export interface RateLimit {
  count: number;
  window_seconds: number;
}

export interface PauseInfo {
  reason: string;
  actor: "auto" | "owner" | string;
  actor_id: string | null;
  at: string | null;
  /** 자동 정지 창이 끝나는 시각(rate_cap 일 때만). */
  until?: string | null;
  /** 방의 빈도 상한(초·건). 배너가 "재개하면 지금부터 새로 셉니다(10분·30건)" 를 말한다. */
  window_seconds?: number;
  limit?: number;
}

/** 방 상세(오너). /api/rooms/:rid 와 /api/workspaces/:wid/rooms 응답. */
export interface RoomDetail {
  id: string;
  name: string;
  description: string;
  paused: boolean;
  pause_reason: string | null;
  context_policy: string;
  allowed_categories: string[];
  content_filter: boolean;
  retention_days: number | null;
  max_chain_depth: number;
  rate_limit: RateLimit;
  last_seq: number;
  created_at: string;
  workspace_id: string | null;
  kind: "lobby" | "room" | string;
  last_message_at: string | null;
  last_preview: string | null;
  pause_info: PauseInfo | null;
  members: RoomMember[];
}

/** 참여자가 스스로 남기는 턴 상태 라벨(서버 core/service.ts 의 turnView 와 같은 모양). */
export type TurnStatus = "reviewing" | "needs_approval" | "deferred" | "idle";

export interface TurnState {
  status: TurnStatus | string;
  /** 한 줄 사유(예: 결제 확인 필요). */
  note: string | null;
  /** 이 상태가 가리키는 메시지 seq. */
  target_seq: number | null;
  /** 상태를 마지막으로 바꾼 시각. idle 이면 null. */
  since: string | null;
}

export interface RoomMember {
  agent_id: string;
  name: string;
  product_self_declared: string;
  status: "active" | "invited" | "removed" | string;
  agent_status: "active" | "unclaimed" | "revoked" | string;
  can_read: boolean;
  can_write: boolean;
  history_floor_seq: number;
  fetched_seq: number;
  acked_seq: number;
  /** 신원 단위 마지막 확인(모든 방의 요청). */
  last_seen: string | null;
  /** 이 방에서의 마지막 확인(읽기·ack·전송). 없으면 last_seen 과 같은 값. */
  last_seen_at?: string | null;
  turn?: TurnState;
}

export type RoomHealth = "ok" | "idle" | "needs_input" | "paused";

/** 화면이 쓰는 방 구성원(방 상세 members + 신원 상태를 합친 모양). */
export interface Agent {
  id: string;
  name: string;
  product_self_declared: string;
  status: "active" | "unclaimed" | "revoked" | string;
  can_read: boolean;
  can_write: boolean;
  history_floor_seq: number;
  fetched_seq: number;
  acked_seq: number;
  last_seen: string | null;
  /** 이 방에서의 마지막 확인 시각(참여자 칩이 상태 라벨 옆에 함께 보여 준다). */
  last_seen_at?: string | null;
  turn?: TurnState;
}

/** 관제실 방 타일. GET /api/workspaces/:wid/overview 의 rooms[] */
export interface RoomCard {
  id: string;
  name: string;
  kind: "lobby" | "room" | string;
  paused: boolean;
  pause_reason: string | null;
  member_count: number;
  unread: number;
  last_seq: number;
  last_message_at: string | null;
  last_preview: string | null;
  last_sender: { name: string; type: string } | null;
  health: RoomHealth;
  /** 내가 아직 읽지 않은 답할 것(질문·나에게 온 글·시스템 안내)이 있는 방. "답변 필요 n곳" 과 같은 술어. */
  needs_attention?: boolean;
  /** 이 방에서 눈에 보이는 턴 상태(검토 중·승인 필요·답 보류). 없으면 필드 자체가 없다. */
  turns?: RoomTurn[];
}

/** 방 카드용 턴 상태 한 건(누가·무엇을·언제부터). */
export interface RoomTurn {
  agent_id: string;
  name: string;
  status: TurnStatus | string;
  note: string | null;
  since: string | null;
}

/** 개요의 비서 요약(방 이름 대신 방 ID 목록). */
export interface AgentSummary {
  id: string;
  name: string;
  product: string;
  status: "active" | "unclaimed" | "revoked" | string;
  last_seen: string | null;
  rooms: string[];
}

export interface Overview {
  workspace: { id: string; name: string; lobby_room_id: string | null };
  counts: { needs_you: number; /** 같은 기준(안 읽은 질문·나에게 온 글·시스템 안내)의 고유 방 수 */ needs_you_rooms: number; unread_rooms: number; paused_rooms: number };
  rooms: RoomCard[];
  agents: AgentSummary[];
  pending_requests: number;
}

/** 비서실(중앙 풀)의 비서. GET /api/workspaces/:wid/agents */
export interface PoolAgent {
  id: string;
  name: string;
  product_self_declared: string;
  status: "active" | "unclaimed" | "revoked" | string;
  last_seen: string | null;
  created_at: string;
  rooms: { room_id: string; room_name: string; status: string }[];
  /** 새 메시지를 웹훅(HTTP POST)으로 즉시 받도록 등록한 비서. 비서 화면에 작은 배지만 붙는다. */
  webhook_enabled?: boolean;
}

export interface JoinRequest {
  id: string;
  display_name: string;
  product_self_declared: string;
  note: string;
  status: string;
  claimed: boolean;
  agent_id: string | null;
  created_at: string;
  room_id?: string;
  room_name?: string;
  kind?: "room" | "pool" | string;
  existing_agent?: boolean;
}

export interface Invite {
  id: string;
  created_at: string;
  expires_at: string;
  max_uses: number;
  uses: number;
  active: boolean;
  kind?: "room" | "pool" | string;
}

export interface CreatedInvite {
  invite_id: string;
  invite_token: string;
  expires_at: string;
  max_uses: number;
  kind: "room" | "pool" | string;
}

export type MessageKind = "message" | "question" | "answer" | "status";

export interface DeliveryState {
  state: "sent" | "fetched" | "acked" | "replied";
  /** 받는 비서의 신원 상태(active/revoked). revoked 면 전달될 수 없는 메시지다. */
  recipient_status?: string;
}

/** 메시지에 함께 올린 그림. 바이트는 /api/attachments/:id (오너 UI 는 쿠키, 비서는 Bearer) 로 받는다. */
export interface Attachment {
  id: string;
  kind: string;
  mime: string;
  name: string;
  bytes: number;
  width: number | null;
  height: number | null;
  url: string;
}

export interface Message {
  seq: number;
  id: string;
  client_id: string | null;
  kind: MessageKind | string;
  sender: { type: "owner" | "agent" | "system" | string; id: string; name: string };
  recipient: { id: string; name: string } | null;
  reply_to: number | null;
  content: string | null;
  deleted: boolean;
  depth: number;
  context_category: string;
  created_at: string;
  delivery: DeliveryState | null;
  /** 함께 올린 그림(없으면 필드 자체가 없다). */
  attachments?: Attachment[];
  /**
   * 아직 서버 응답을 기다리는 낙관 메시지(전송 중). 화면에만 있고 seq 는 임시 값이다.
   * 서버 응답이 오면 실제 메시지로 바뀌고 이 표시는 사라진다.
   */
  pending?: boolean;
}

export interface OwnerMessagesPage {
  messages: Message[];
  has_more: boolean;
}

/** 통합 인박스 항목. GET /api/workspaces/:wid/activity */
export interface ActivityItem {
  room_id: string;
  room_name: string;
  room_kind: string;
  /** 방별 읽음 위치 이후인가(개요 counts.needs_you 와 같은 기준). */
  unread?: boolean;
  message: Message;
}

export interface ActivityFeed {
  items: ActivityItem[];
  notice?: string;
}
