import { env } from "cloudflare:workers";

import { openD1 } from "../../../lib/server/db-d1.mjs";
import { characters } from "../../../lib/game/data/characters.mjs";
import { scoreGrade, FIXED_VICTIM } from "../../../lib/game/data/ransomware.mjs";
import { culprit } from "../../../lib/game/data/case.mjs";

import {
  roleOf,
  motiveText,
  truthText,
  revealCast,
  progressOf,
} from "../../../lib/game/game.mjs";

import { modelFromEnv, LlmError } from "../../../lib/ai/llm.mjs";
import { gradeMotive } from "../../../lib/ai/pipeline.mjs";

import {
  GameHttpError,
  getGameId,
  readGameJson,
  commitOrReplay,
  checkRoom,
  errorBody,
} from "../../../lib/server/game-http.mjs";
import { say } from "../../../lib/game/data/thoughts.mjs";

const MAX_INPUT = 500;
const MOTIVE_POINTS = { none: 50, core: 100, detail: 120 };

// JSON 응답 공통 함수
function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request) {
  try {
    const db = openD1(env.DB);

    // 1. 쿠키로 현재 게임을 찾는다.
    const gameId = getGameId(request);
    const game = gameId ? await db.getGame(gameId) : null;

    if (!game) {
      throw new GameHttpError(409, say("noSession"));
    }

    // 2. 최종 제출 입력을 검사한다.
    const input = await readGameJson(request);
    const { npc, requestId, motive: rawMotive = "" } = input;

    if (
      typeof npc !== "string" ||
      !Object.hasOwn(characters, npc) ||
      !roleOf(game.cast, npc) ||
      typeof requestId !== "string" ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId) ||
      typeof rawMotive !== "string" ||
      rawMotive.length > MAX_INPUT
    ) {
      throw new GameHttpError(
        400,
        `용의자를 선택해 주세요. 동기는 최대 ${MAX_INPUT}자입니다.`
      );
    }

    const motive = rawMotive.trim();

    // 기존 Node API와 동일한 fingerprint 형식을 유지한다.
    const fingerprint = JSON.stringify([
      "/api/submit",
      npc,
      motive,
      null,
    ]);

    // 3. 같은 요청 ID를 재시도한 경우
    // 저장된 결과를 그대로 반환한다.
    const prior = await db.getRequest(game.id, requestId);

    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new GameHttpError(
          409,
          "요청 ID가 다른 입력에 사용됐습니다."
        );
      }

      return json(JSON.parse(prior.response));
    }

    // 이미 종료된 게임에는 다시 제출할 수 없다.
    if (game.result) {
      throw new GameHttpError(409, say("gameOver", game.revision));
    }

    // 차단(휴면 만료·관리자)된 방은 제출을 받지 않는다
    await checkRoom(db, game);

    if (game.victim !== FIXED_VICTIM) throw new GameHttpError(409, say('noSession'));

    // 4. 범인이 맞을 때만 동기를 채점한다.
    const culpritOk = roleOf(game.cast, npc) === culprit;
    let points = culpritOk ? 50 : 0;
    // 어떤 채점기로 동기를 판정했는지 결과에 남긴다.
    // 'fixture'는 키워드 비교(테스트 모드), 'gemini'·'openai'는 실제 AI. 범인을 틀리면 채점하지 않으므로 null.
    let grader = null;

    if (culpritOk && motive) {
      const { model, mode } = modelFromEnv(env);
      grader = mode;

      const graded = await gradeMotive({
        model,
        reference: motiveText(game),
        answer: motive,
      });

      points = MOTIVE_POINTS[graded.level];
    }

    // 5. 최종 판정 결과 생성
    const cleared = points >= 100;
    const progress = progressOf(game.state);
    const result = {
      score: cleared ? 1 : 0,
      points,
      grader,
      truth: truthText(game),
      cast: revealCast(game),
      // 밝혀낸 모순 (해금 기록에서 계산). 범인 쪽 정보라 제출 뒤에만 보낸다
      progress,
      grade: scoreGrade(cleared, progress.solved.map(s => s.id)),
    };

    const response = { result };

    // 6. 결과와 요청 이력을
    // 하나의 D1 트랜잭션으로 저장한다.
    // 동시에 같은 요청이 성공했다면 저장된 결과를 재사용하고,
    // 다른 질문 또는 최종 제출이 먼저 반영됐다면 409를 돌려준다.
    const replay = await commitOrReplay(db, game, { requestId, fingerprint }, () =>
      db.commit({
        gameId: game.id,
        expectedRevision: game.revision,
        requestId,
        fingerprint,
        response,
        result,
      })
    );

    // 7. 최종 결과 반환
    return json(replay ?? response);

  } catch (error) {
    // 입력 오류, 세션 오류, 중복 요청 등
    if (error instanceof GameHttpError) {
      return json(errorBody(error), error.status);
    }

    // AI 모델 호출 실패
    if (error instanceof LlmError) {
      console.error("동기 채점 AI 호출 실패:", error.message);
      return json({ error: say("aiError") }, 502);
    }

    // 예상하지 못한 서버 오류
    console.error("범인 지목 API 오류:", error);

    return json({ error: say("serverError") }, 500);
  }
}
