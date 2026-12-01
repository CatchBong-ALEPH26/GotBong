/**
 * GotBong - Cloudflare Workers API 공통 기능
 */
import { say } from "../game/data/thoughts.mjs";
import { hasAccusationReaction } from "../game/data/reactions.mjs";

export class GameHttpError extends Error {
  /** extra: 응답 본문에 덧붙일 선택 필드 (예: { closed: "expired" }) */
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** 오류 응답 본문: { error, ...선택 필드 } */
export const errorBody = (error) => ({ error: error.message, ...(error.extra ?? {}) });

// 요청 쿠키에서 게임 ID 추출
export function getGameId(request) {
  return (
    request.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)game=([a-f0-9-]{36})(?=;|$)/i)?.[1] ??
    null
  );
}

// POST 요청의 JSON 형식 및 크기 검증
export async function readGameJson(request) {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim();

  if (contentType !== "application/json") {
    throw new GameHttpError(415, "JSON 요청이 필요합니다.");
  }

  const reader = request.body?.getReader();

  if (!reader) {
    throw new GameHttpError(400, "요청 형식을 확인해 주세요.");
  }

  const decoder = new TextDecoder();
  let size = 0;
  let text = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    size += value.byteLength;

    if (size > 8192) {
      await reader.cancel();
      throw new GameHttpError(413, "요청이 너무 깁니다.");
    }

    text += decoder.decode(value, { stream: true });
  }

  text += decoder.decode();

  try {
    const data = JSON.parse(text || "{}");

    if (
      data !== null &&
      typeof data === "object" &&
      !Array.isArray(data)
    ) {
      return data;
    }
  } catch {
    // JSON 파싱 실패
  }

  throw new GameHttpError(400, "요청 형식을 확인해 주세요.");
}

function publicReply(turn, tally) {
  return hasAccusationReaction(turn, tally)
    ? [tally.unsupportedAccusations[turn.npc].line, turn.reply].filter(Boolean).join(" ") : turn.reply;
}

// 고정 대사는 브라우저에 보낼 때만 붙인다. 저장된 답과 인용 원문은 대화 AI에서 사용한다.
export function publicTurn(turn, tally) {
  const renderAttachment = item => item?.type === "turn" ? { ...item, reply: publicReply(item, tally) } : item;
  return {
    id: turn.id,
    npc: turn.npc,
    question: turn.question,
    reply: publicReply(turn, tally),
    emotion: turn.emotion,
    attach: Array.isArray(turn.attach) ? turn.attach.map(renderAttachment) : renderAttachment(turn.attach),
    ...(turn.material ? { material: turn.material } : {}),
    ...(turn.gained ? { gained: turn.gained } : {}),
  };
}
// D1 저장(commit)이 실패했을 때의 복구.
// 같은 요청이 먼저 저장됐으면 그 응답을 돌려주고(재생), 다른 요청이 먼저 반영됐으면 409,
// 그 밖의 실패는 그대로 던진다. 저장에 성공하면 null.
export async function commitOrReplay(db, game, { requestId, fingerprint }, save) {
  try {
    await save();
    return null;
  } catch (error) {
    const saved = await db.getRequest(game.id, requestId);

    if (saved) {
      if (saved.fingerprint !== fingerprint) {
        throw new GameHttpError(409, "요청 ID가 다른 입력에 사용됐습니다.");
      }
      const response = JSON.parse(saved.response);
      if ("remaining" in response) {
        const latest = await db.getGame(game.id);
        if (latest) response.remaining = latest.remaining;
      }
      return response;
    }

    const latest = await db.getGame(game.id);
    if (latest?.result || latest?.revision !== game.revision) {
      throw new GameHttpError(409, say("conflict"));
    }

    throw error;
  }
}

// 브라우저가 이 게임의 메모를 따로 저장할 때 쓰는 키.
// 쿠키의 게임 ID(HttpOnly)는 노출하지 않고, 되돌릴 수 없는 해시의 앞부분만 준다.
export async function publicGameKey(gameId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("gotbong:" + gameId));
  return [...new Uint8Array(digest)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── 방 관리 (docs/game/AI_REDESIGN_DECISIONS.md 7장) ─────────────────
// 새 게임 생성의 분당 제한(GAME_CREATE_LIMITER)은 더 이상 호출하지 않는다.
// 접속 IP는 막지 않고(ALLOWED_IPS 비움, 2026-11-25), 서버 기록의 진행 중 방 수로 제한한다:
// 사람당 2개, 같은 접속 IP당 7개(학원처럼 PC 여러 대가 한 공인 IP를 쓰면 동시에 플레이할 PC 수), 전체 30개.

export const ROOM = {
  /** 마지막 요청 후 이만큼 무응답이면 차단(만료) */
  ACTIVE_COUNT_WINDOW_MS: 15 * 60 * 1000,
  /** 마지막 활동 시각 갱신 최소 간격 (조회만 하는 요청에서 쓰기 한도를 아끼려고) */
  TOUCH_MS: 60 * 1000,
  /** 한 사람(플레이어 번호)당 진행 중 방 */
  MAX_PER_PLAYER: 2,
  /** 같은 접속 IP(cf-connecting-ip)당 진행 중 방 */
  MAX_PER_IP: 50,
  /** 서비스 전체 동시 진행 중 방 기본값. 환경 변수 MAX_ACTIVE_ROOMS 로 바꿀 수 있다 */
  MAX_TOTAL: 60,
};

export function maxActiveRooms(env) {
  const n = Number(env?.MAX_ACTIVE_ROOMS);
  return Number.isInteger(n) && n > 0 ? n : ROOM.MAX_TOTAL;
}

// 요청 쿠키에서 플레이어 번호 추출 (한 번 발급, 방 수를 세는 데만 쓴다)
export function getPlayerId(request) {
  return (
    request.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)player=([a-f0-9-]{36})(?=;|$)/i)?.[1] ?? null
  );
}

/**
 * 접속 IP별 방 수를 세는 키. IP를 그대로 저장하지 않고 SHA-256 해시 앞 32자만 쓴다(같은 IP인지만 알면 된다).
 * IP를 알 수 없으면(로컬 개발 등) null → IP별 제한을 적용하지 않는다.
 */
export async function ipKey(request) {
  const ip = request.headers.get("cf-connecting-ip")?.trim().toLowerCase();
  if (!ip) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("gotbong-room-ip:" + ip));
  return [...new Uint8Array(digest)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const secureFlag = (request) => (new URL(request.url).protocol === "https:" ? "; Secure" : "");

export const gameCookie = (request, id) =>
  `game=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secureFlag(request)}`;

export const playerCookie = (request, id) =>
  `player=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secureFlag(request)}`;

const CLOSED = { blocked_expired: "expired", blocked_admin: "admin" };

/**
 * 저장된 차단 상태를 확인한다. 마지막 활동 시각은 동시 접속 방 수 계산에만 사용한다.
 * 차단된 방이면 410 + 속마음 안내 + closed 를 던진다 (새 게임만 가능).
 * @param {{ touch?: boolean, allowClosed?: boolean }} opts touch=true 면 최소 간격이 지났을 때 마지막 활동 시각을 갱신한다
 *   (질문·제출은 저장(commit) 때 함께 갱신하므로 false). allowClosed=true 면 차단돼도 던지지 않는다(세션 조회용)
 */
export async function checkRoom(db, game, { now = Date.now(), touch = false, allowClosed = false } = {}) {
  const { status } = game;
  const closed = CLOSED[status];
  if (closed && !allowClosed) {
    throw new GameHttpError(410, say(closed === "admin" ? "blockedAdmin" : "expired"), { closed });
  }
  if (touch && status === "active" && (game.lastActiveAt == null || now - game.lastActiveAt >= ROOM.TOUCH_MS)) {
    await db.touch(game.id, now);
  }
  return game;
}

/** 방 상태를 화면용 선택 필드로: 차단된 방이면 { reason, message } */
export function closedInfo(game) {
  const reason = CLOSED[game.status];
  return reason ? { reason, message: say(reason === "admin" ? "blockedAdmin" : "expired") } : null;
}
