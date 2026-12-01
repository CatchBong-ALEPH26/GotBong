import { env } from "cloudflare:workers";

import { openD1 } from "../../../lib/server/db-d1.mjs";
import { characters } from "../../../lib/game/data/characters.mjs";
import { unsupportedAccusationLines } from "../../../lib/game/data/reactions.mjs";
import { getMaterial, FIXED_VICTIM, accessLog, accessRowOf, accessRow, availableFacts } from "../../../lib/game/data/ransomware.mjs";
import { clues, clueIds } from "../../../lib/game/data/case.mjs";
import { fill } from "../../../lib/game/josa.mjs";
import { roleOf, templateVars, chargeFor, updateLows, MAX_ATTACH_PER_MESSAGE } from "../../../lib/game/game.mjs";
import { modelFromEnv, LlmError } from "../../../lib/ai/llm.mjs";
import { runQuestion } from "../../../lib/ai/pipeline.mjs";
import { say, hints, pickThought, rejectThought, mentoringFollowUp } from "../../../lib/game/data/thoughts.mjs";

import {
  GameHttpError,
  getGameId,
  readGameJson,
  publicTurn,
  commitOrReplay,
  checkRoom,
  errorBody,
} from "../../../lib/server/game-http.mjs";

const MAX_INPUT = 500;

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

// 첨부된 단서 또는 이 게임의 증언 확인.
// 묻는 사람 본인의 지난 말도 내밀 수 있다("아까 이렇게 말했잖아요", 플레이 테스트 2026-11-29).
// 해금 근거(needs)의 cite: 는 모두 다른 사람의 사실이라 본인 말을 내밀어도 본인 사실이 풀리지는 않는다(테스트가 검사).
async function resolveAttach(db, game, npc, attach) {
  if (attach == null) return null;

  if (
    typeof attach !== "object" ||
    Array.isArray(attach) ||
    typeof attach.id !== "string"
  ) {
    throw new GameHttpError(400, "첨부 형식이 올바르지 않습니다.");
  }

  if (attach.type === "clue") {
    if (!clueIds.includes(attach.id)) {
      throw new GameHttpError(400, "없는 단서입니다.");
    }

    // 현장에서 찾은(조사 API가 기록한) 단서만 내밀 수 있다.
    // 기록 열이 없는 D1(0006 적용 전)이면 cluesFound 가 null 이라 예전처럼 확인하지 않는다
    if (game.cluesFound && !game.cluesFound.includes(attach.id)) {
      throw new GameHttpError(400, say("clueNotFound"));
    }

    const clue = clues.find((c) => c.id === attach.id);

    const vars = templateVars(game);

    // detail 은 AI용 카드 내용이다. 브라우저 응답(publicAttach)에는 넣지 않는다.
    return {
      type: "clue",
      id: attach.id,
      title: fill(clue.title, vars),
      detail: fill(clue.detail, vars),
    };
  }

  // 출입기록 한 줄 (id 'accesslog:<순번>'). 출입통제 장치를 조회한 뒤에만 내밀 수 있다.
  if (attach.type === "record") {
    const row = accessRowOf(game.cast._alibi, attach.id);
    if (!row) throw new GameHttpError(400, "없는 기록입니다.");
    if (game.cluesFound && !game.cluesFound.includes(accessLog.id)) {
      throw new GameHttpError(400, say("clueNotFound"));
    }
    const r = accessRow(row, templateVars(game), fill);
    // who(역할)는 해금 근거 계산에만 쓰고 브라우저로 보내지 않는다(publicAttach 참고)
    return {
      type: "record",
      id: attach.id,
      who: row.who,
      title: `출입기록 ${r.time} ${r.kind} · ${r.name}`,
      detail: `${accessLog.title}: ${r.text}`,
    };
  }

  if (attach.type === "turn") {
    const turn = await db.turn(game.id, attach.id);

    if (!turn) {
      throw new GameHttpError(
        400,
        "이 게임에서 용의자가 한 발언을 선택해 주세요."
      );
    }

    return {
      type: "turn",
      id: turn.id,
      npc: turn.npc,
      reply: turn.reply,
      facts: turn.facts,
    };
  }

  throw new GameHttpError(400, "첨부 종류가 올바르지 않습니다.");
}

/**
 * 요청의 첨부를 목록으로 확인한다 (모양만. 실제 단서·증언 확인은 resolveAttach).
 * 하나(객체) 또는 여러 개(배열, 1~MAX_ATTACH_PER_MESSAGE 개). 같은 증거를 두 번 넣으면 400.
 */
function readAttachInput(raw) {
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const shapeOk = (a) =>
    a != null &&
    typeof a === "object" &&
    !Array.isArray(a) &&
    typeof a.type === "string" &&
    typeof a.id === "string";
  if (list.length === 0 || !list.every(shapeOk)) {
    throw new GameHttpError(400, "첨부 형식이 올바르지 않습니다.");
  }
  if (list.length > MAX_ATTACH_PER_MESSAGE) {
    throw new GameHttpError(
      400,
      `증거는 한 번에 ${MAX_ATTACH_PER_MESSAGE}개까지 내밀 수 있습니다.`
    );
  }
  const keys = list.map((a) => `${a.type}:${a.id}`);
  if (new Set(keys).size !== keys.length) {
    throw new GameHttpError(400, "같은 증거를 두 번 내밀 수 없습니다.");
  }
  return list.map((a) => ({ type: a.type, id: a.id }));
}

export async function POST(request) {
  try {
    const db = openD1(env.DB);

    // 1. 게임 세션 확인
    const gameId = getGameId(request);
    const game = gameId ? await db.getGame(gameId) : null;

    if (!game) {
      throw new GameHttpError(409, say("noSession"));
    }

    if (game.victim !== FIXED_VICTIM) throw new GameHttpError(409, say('noSession'));

    // 2. 요청 데이터 검증
    const input = await readGameJson(request);
    const { npc, requestId } = input;

    if (
      typeof npc !== "string" ||
      !Object.hasOwn(characters, npc) ||
      !roleOf(game.cast, npc) ||
      typeof requestId !== "string" ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId) ||
      typeof input.question !== "string" ||
      input.question.length > MAX_INPUT
    ) {
      throw new GameHttpError(
        400,
        `용의자와 질문을 확인해 주세요. 최대 ${MAX_INPUT}자입니다.`
      );
    }

    const question = input.question.trim();

    // 3. 중복 요청 판별용 지문 생성
    // 첨부 모양을 먼저 확인해야, 잘못된 첨부가 예전 응답의 재생으로 새지 않는다.
    // 첨부는 하나(객체) 또는 함께 내민 여러 개(배열, 최대 MAX_ATTACH_PER_MESSAGE 개, 같은 증거 중복 불가)
    const attachInput = readAttachInput(input.attach);
    if (!question && !attachInput.length) {
      throw new GameHttpError(400, "질문을 입력하거나 증거를 첨부해 주세요.");
    }

    // 첨부 하나면 예전과 같은 지문이 나온다 (배포 전후 같은 요청의 재생이 깨지지 않게)
    const attachKey = attachInput.length
      ? attachInput.map((a) => `${a.type}:${a.id}`).join("|")
      : null;

    const fingerprint = JSON.stringify([
      "/api/question",
      npc,
      question,
      attachKey,
    ]);

    // 4. 이전에 처리한 요청인지 확인
    const prior = await db.getRequest(game.id, requestId);

    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new GameHttpError(
          409,
          "요청 ID가 다른 입력에 사용됐습니다."
        );
      }

      const response = JSON.parse(prior.response);
      const latest = await db.getGame(game.id);
      response.remaining = latest.remaining;

      return json(response);
    }

    if (game.result) {
      throw new GameHttpError(409, say("gameOver", game.revision));
    }

    // 차단(휴면 만료·관리자)된 방은 질문을 받지 않는다 (410 + 속마음 + closed)
    await checkRoom(db, game);

    if (game.remaining <= 0 && question) {
      throw new GameHttpError(409, say("noQuestionsLeft", game.revision));
    }

    // 5. NPC 역할, 첨부 증거, 이전 대화 확인
    const roleId = roleOf(game.cast, npc);
    const attachList = [];
    for (const a of attachInput) {
      attachList.push(await resolveAttach(db, game, npc, a));
    }
    // 판정·저장에는 예전 모양을 유지한다: 없으면 null, 하나면 객체, 여러 개면 배열
    const attach =
      attachList.length === 0
        ? null
        : attachList.length === 1
          ? attachList[0]
          : attachList;
    const history = await db.turnsOf(game.id, npc);

    // 6. D의 질문이 제출된 증거로 어떤 사실을 반박하는지 판정하고 대사를 생성한다.
    const { model } = modelFromEnv(env);

    const answer = await runQuestion({
      model,
      game,
      roleId,
      question,
      attach,
      history,
      remaining: game.remaining,
    });

    // 7. 유효한 질문은 대사로 응답한다. 여러 질문은 무료로 돌려보내고, 반복 되묻기는 기존 차감을 적용한다.
    const answered = answer.status === "answered";
    const free = game.tally.free ?? 0;
    const charge = answer.reason === "too_many"
      ? { used: 0, free, forced: false }
      : chargeFor({ answered, count: answer.count, free, remaining: game.remaining });
    const remaining = game.remaining - charge.used;
    const tally = { ...game.tally, free: charge.free };

    // 반복 실패 힌트: 답한 메시지만 센다 (게임 단위, 기준별 연속 3번 낮으면 한 번)
    let thought;
    if (answered) {
      const { lows, hint } = updateLows(game.tally.lows, answer.hintFlags);
      tally.lows = lows;
      if (hint) thought = pickThought(hints[hint], game.revision);
      if (question && roleId === 'D' && answer.disclosed.includes('d_mood') && !tally.mentoringThoughtShown) {
        thought = mentoringFollowUp;
        tally.mentoringThoughtShown = true;
      }
    }

    if (!answered) {
      const response = {
        status: answer.status === "clarify" ? "clarify" : "rejected",
        // 탐정 속마음 고정 문장. 차감 여부는 used 로 알려 준다 (화면이 한 줄로 표시)
        // 연속 무차감 뒤 차감된 경우 "질문 한 번을 쓴 셈"이라는 속마음을 덧붙인다 (입력은 화면에 그대로 남는다)
        message:
          (answer.status === "clarify"
            ? say("unclear", game.revision)
            : rejectThought(answer.reason, game.remaining, game.revision)) +
          (charge.forced ? " " + say("forcedCharge", game.revision) : ""),
        remaining,
        used: charge.used,
      };

      const replay = await commitOrReplay(db, game, { requestId, fingerprint }, () =>
        db.commit({
          gameId: game.id,
          requestId,
          fingerprint,
          response,
          expectedRevision: game.revision,
          remaining,
          tally,
        })
      );

      return json(replay ?? response);
    }

    const vars = templateVars(game);
    const material = answered ? getMaterial(answer.disclosed, game.cast._alibi, vars, fill, history.map((t) => t.material?.id).filter(Boolean)) : null;
    // 대화로 얻는 단서 카드: 이번 답에 털어놓은 사실에 gives(카드 id)가 있고 아직 못 얻은 카드면 준다.
    // ({A}의 푸념 메시지 → message, {D}가 보여 준 보조배터리 → powerbank)
    const givesId = answered
      ? availableFacts(roleId, game.cast._alibi ?? 'A').find((f) => f.gives && answer.disclosed.includes(f.id) && !(game.cluesFound ?? []).includes(f.gives))?.gives
      : undefined;
    const card = givesId ? clues.find((c) => c.id === givesId) : null;
    const gained = card ? { id: card.id, title: fill(card.title, vars), detail: fill(card.detail, vars) } : null;

    // 8. 클라이언트에 공개할 첨부 정보 (증언의 사실 태그·카드 내용은 빼고)
    const publicOne = (a) =>
      a.type === "turn"
        ? { type: "turn", id: a.id, npc: a.npc, reply: a.reply }
        : { type: a.type, id: a.id, title: a.title }; // clue 또는 record (record 의 who 는 빼고)
    const publicAttach =
      attachList.length === 0
        ? null
        : attachList.length === 1
          ? publicOne(attachList[0])
          : attachList.map(publicOne);

    // 9. NPC 대화 데이터 생성
    const turn = {
      id: crypto.randomUUID(),
      npc,
      role: roleId,
      question,
      reply: answer.reply,
      emotion: answer.emotion,
      attach: publicAttach,
      facts: answer.disclosed,
      material,
      gained,
    };

    const accusations = tally.unsupportedAccusations ?? {};
    const count = accusations[npc]?.count ?? 0;
    if (answer.unsupportedAccusation && count < 2) {
      tally.unsupportedAccusations = {
        ...accusations,
        [npc]: count === 1
          ? { count: 2, shownOn: turn.id, line: unsupportedAccusationLines[npc] }
          : { count: 1 },
      };
    }

    // 받아들인 질문 한 회를 차감한다.
    const response = {
      status: "accepted",
      turn: publicTurn(turn, tally),
      remaining,
      used: charge.used,
      ...(thought ? { thought } : {}),
    };

    // 10. 대화·상태·요청 기록을 D1에 저장
    // 동시에 다른 질문이 먼저 저장됐으면 409, 같은 요청이 먼저 저장됐으면 그 응답을 재생한다.
    const replay = await commitOrReplay(db, game, { requestId, fingerprint }, () =>
      db.commit({
        gameId: game.id,
        expectedRevision: game.revision,
        requestId,
        fingerprint,
        response,
        turn,
        // 0006 미적용 D1(cluesFound === null)에는 찾은 단서 열이 없다: 카드는 응답으로만 주고 기록은 건너뛴다
        gainedClue: game.cluesFound ? gained?.id : undefined,
        state: {
          ...game.state,
          [roleId]: answer.state,
        },
        remaining,
        tally,
      })
    );

    return json(replay ?? response);
  } catch (error) {
    if (error instanceof GameHttpError) {
      return json(errorBody(error), error.status);
    }

    // 기술적인 원인은 로그에만 남기고 화면에는 속마음만 보낸다
    if (error instanceof LlmError) {
      console.error("NPC 질문 AI 호출 실패:", error.message);
      return json({ error: say("aiError") }, 502);
    }

    console.error("NPC 질문 API 오류:", error);

    return json({ error: say("serverError") }, 500);
  }
}
