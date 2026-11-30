// 질문 1회 처리 (순차): ① 해금 판정(빠른 모델) → ② 코드: 반려 여부·절대 기준·근거 확인·점수 합산·해금선 비교
//   → ③ 코드: 상태 갱신·메인 모델 프롬프트 조립 → ④ 메인 모델 1회 → ⑤ 답변 검증(빠른 모델, 기존 규칙).
// 반려·되묻기면 메인 모델을 부르지 않는다. 저장은 하지 않는다. 호출자(route)가 결과를 한 트랜잭션으로 저장한다.
// 캐시: 모든 호출은 정적인 것 → 동적인 것 순서(prompts.mjs 의 T0~T6). 판정·검증은 system 전체(FAST_RULES + fastPrefix)와
// 스키마(fastSchema)가 같고, 할 작업은 user 맨 끝에서 고른다. 같은 게임은 NPC 와 관계없이 같은 cacheKey 로 묶는다.
// 설계: docs/game/AI_REDESIGN_DECISIONS.md

import { fill } from '../game/josa.mjs';
import { availableFacts } from '../game/data/ransomware.mjs';
import { caseKeywords } from '../game/data/case.mjs';
import { characters } from '../game/data/characters.mjs';
import {
  factView, attachList, attachListEvidence, templateVars, factStatus, applyJudgement
} from '../game/game.mjs';
import * as P from './prompts.mjs';
import { deadlineSignal, LlmError } from './llm.mjs';

const MAX_REPLY = 1200;
const UNKNOWN_REPLY = {
  kim: '그건 잘 모르겠어.',
  hwangyc: '그건 잘 모르겠음.',
  won: '그건 잘 모르겠어.',
  hwanggh: '그건 잘 모르겠어요.'
};
const CHARACTER_LABEL_LEAK = /\[(?:캐릭터:\s*[^\]]+|기본 성격|시나리오 성격|지금 태도)\]|(?:기본 성격|시나리오 성격|지금 태도):/;
/** 질문 1회 전체 마감. 호출이 여러 번 이어져도 이 안에서 끝낸다(넘으면 LlmError → 502). */
const QUESTION_DEADLINE_MS = 25000;

/**
 * 같은 게임의 요청 묶음 이름 (OpenAI prompt_cache_key, 캐시 라우팅용). 게임 ID 그대로 보내지 않고 짧은 해시만 쓴다.
 * NPC 단위가 아니라 게임 단위다: 키가 같아야 같은 서버로 가서, 다른 NPC 호출도 전역 규칙(T0) 캐시를 같이 쓴다.
 * (NPC별 키였던 2026-11-28 측정: 여러 NPC에게 한 번씩 물으면 캐시 0%. AI_REDESIGN_DECISIONS.md 12.14)
 */
export function cacheKeyOf(game) {
  const text = game.id ?? JSON.stringify([game.cast, game.victim]);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ text.charCodeAt(i), 2246822519) >>> 0;
  }
  return `gotbong-${h1.toString(16)}${h2.toString(16)}`;
}

/** 첨부 하나를 모델에 보여 줄 모양으로 (카드면 내용 포함) */
function describeAttach(a, speakerId) {
  return a.type === 'turn'
    ? (a.npc === speakerId
      ? { 종류: '네가 앞서 한 발언', 내용: a.reply }
      : { 종류: '다른 사람의 발언', 말한사람: characters[a.npc].name, 내용: a.reply })
    : { 종류: a.type === 'record' ? '출입기록' : '단서 카드', 제목: a.title, ...(a.detail ? { 내용: a.detail } : {}) };
}

/**
 * 판정·초안·검증이 함께 쓰는 입력: 첨부 요약, 대화 기록(오래된 것부터), 이번 첨부의 증거 원자.
 * 첨부가 하나면 예전처럼 객체, 여러 개(최대 3)면 배열로 준다. 없으면 null.
 */
function inputs({ attach, history, speakerId }) {
  const list = attachList(attach);
  const described = list.map(a => describeAttach(a, speakerId));
  const attachment = described.length === 0 ? null : described.length === 1 ? described[0] : described;
  const historyData = history.map(h => {
    const names = attachList(h.attach).map(a => a.title ?? a.reply);
    return { 질문: h.question, 답: h.reply, ...(names.length ? { 첨부: names.length === 1 ? names[0] : names } : {}) };
  });
  return { attachment, historyData, evidence: attachListEvidence(list), attached: list.length > 0 };
}

/** 빠른 모델 공통 출력에서 기대한 갈래(task)를 꺼낸다. 테스트용 가짜 모델은 감싸지 않은 값을 줄 수 있다. */
function branch(value, task) {
  const r = value?.result ?? value;
  if (r?.task && r.task !== task) throw new LlmError('AI 응답 형식이 올바르지 않습니다.');
  return r;
}

/**
 * ① 질문 분류·해금 판정·관련 증언 선택을 한다 (빠른 모델 1회). 평가 도구(scripts/judge-probe.mjs)도 이 함수를 쓴다.
 * @param {{ call: (task, req) => Promise<any> }} p call 은 model 을 감싼 호출 함수 (값만 돌려준다)
 */
export async function judgeMessage({ call, game, roleId, question, attach, history }) {
  const before = game.state[roleId];
  const { attachment, historyData, evidence, attached } = inputs({ attach, history, speakerId: game.cast[roleId] });
  const statuses = factStatus(roleId, before, evidence);
  const value = await call('judge', {
    tier: 'fast', maxTokens: 1200,
    system: [P.FAST_RULES, P.fastPrefix(game, roleId)],
    user: P.judgeUser({ statuses, history: historyData, attachment, question }),
    schema: P.fastSchema(roleId),
    cacheKey: cacheKeyOf(game),
    meta: {
      question,
      statuses,
      facts: availableFacts(roleId, game.cast._alibi ?? 'A').map(f => ({ id: f.id, keywords: f.keywords ?? [], needs: f.needs })),
      evidenceNow: evidence,
      shown: [...new Set([...before.evidence, ...evidence])],
      attached,
      grounded: attached || history.length > 0,
      recentQuestions: history.map(h => h.question)
    }
  });
  return branch(value, 'judge');
}

/**
 * @param {object} p
 * @param {(task, req) => Promise<{value, metric}>} p.model
 * @param {{ id?, cast, victim, state }} p.game
 * @param {'A'|'B'|'C'|'D'} p.roleId
 * @param {string} p.question
 * @param {null | Attach | Attach[]} p.attach 함께 내민 증거 (최대 MAX_ATTACH_PER_MESSAGE 개).
 *   Attach = {type:'turn', id, npc, reply, facts:string[]} | {type:'clue', id, title, detail?}
 * @param {Array<{question, reply, attach}>} p.history 이 NPC와의 지난 대화 (오래된 것부터)
 * @param {number} [p.remaining] 남은 질문 수 (이보다 많이 물으면 반려)
 * @returns {Promise<
 *   { status: 'clarify', debug } |
 *   { status: 'rejected', reason: 'too_many'|'over_remaining', count, debug } |
 *   { status: 'answered', pass, count, reply, emotion, disclosed, state, scored, debug }
 * >}
 */
export async function runQuestion({ model, game, roleId, question, attach, history, remaining = Infinity }) {
  const calls = [];
  const signal = deadlineSignal(QUESTION_DEADLINE_MS);
  const call = async (task, req) => {
    const r = await model(task, { ...req, signal });
    calls.push(r.metric);
    return r.value;
  };
  const vars = templateVars(game);
  const before = game.state[roleId];
  const { attachment, historyData, evidence, attached } = inputs({ attach, history, speakerId: game.cast[roleId] });
  const cacheKey = cacheKeyOf(game);

  const judged = await judgeMessage({ call, game, roleId, question, attach, history });
  const debugBase = { questionStatus: judged.status, calls };

  // 여러 질문과 불명확한 입력은 대사를 만들기 전에 돌려보낸다.
  if (judged.status === 'unclear') return { status: 'clarify', count: 0, debug: debugBase };
  if (judged.status === 'multiple') return { status: 'rejected', reason: 'too_many', count: 0, debug: debugBase };
  if (remaining < 1) return { status: 'rejected', reason: 'over_remaining', count: 0, debug: debugBase };

  const { kind, repeat, relevantFacts } = judged.assessment;
  const applied = applyJudgement(roleId, before, [judged.assessment], { evidence, attached, grounded: attached || history.length > 0 });
  const view = factView(roleId, applied.state, applied.newly);
  const targetsHidden = view.hidden.some(fact => fact.id === judged.assessment.target);
  const selected = new Set(relevantFacts);
  const scopedView = { ...view, active: view.active.filter(fact => selected.has(fact.id)) };

  // ④ 메인 모델: 정확한 상태로 한 번 호출 (system 은 한 게임·NPC 동안 고정)
  const system = P.draftSystem(game, roleId);
  const makeDraft = retryReason => call('draft', {
    tier: 'main', maxTokens: 700,
    system,
    user: P.draftUser({
      game, roleId, view: scopedView, history: historyData, attachment, kind, repeat, question, retryReason,
      temperView: view, targetsHidden
    }),
    schema: P.DRAFT_SCHEMA,
    cacheKey,
    meta: {
      question, kind,
      fresh: view.fresh.map(f => fill(f.say, vars)),
      active: scopedView.active.map(f => fill(f.say, vars))
    }
  });
  // ⑤ 검증에 실패하면 한 번 새로 만든 뒤, 여전히 실패하면 승인된 증언으로 대답한다.
  // 판정과 같은 고정 앞부분·스키마라서 판정 호출이 만든 캐시를 다시 쓴다.
  const allowed = [...scopedView.active, ...scopedView.fresh];
  const verify = async d => {
    const r = branch(await call('verify', {
      tier: 'fast', maxTokens: 300,
      system: [P.FAST_RULES, P.fastPrefix(game, roleId)],
      user: P.verifyUser({ roleId, view: scopedView, kind, history: historyData, question, attachment, draft: d }),
      schema: P.fastSchema(roleId),
      cacheKey,
      meta: { reply: d.reply, allowed: allowed.map(f => ({ id: f.id, say: fill(f.say, vars) })) }
    }), 'verify');
    // 공통 스키마는 NPC의 전체 ID를 허용하므로 이번 답변 범위를 서버에서도 확인한다.
    const disclosed = r.disclosed.filter(id => allowed.some(f => f.id === id));
    if (r.pass && disclosed.length !== r.disclosed.length) {
      return { pass: false, reason: '이번 답변에 지정되지 않은 증언을 빼고 다시 답한다.', disclosed: [] };
    }
    if (r.pass && scopedView.fresh.some(f => !disclosed.includes(f.id))) {
      return { pass: false, reason: '새 증언이 대사에서 확인되지 않았다.', disclosed: [] };
    }
    return { ...r, disclosed };
  };
  // 검증을 건너뛰는 것은 '사건과 무관한 한글 잡담'일 때뿐이다.
  // 영문 등 다른 문자가 섞이면 키워드 검사로는 누설을 못 잡으므로 검증한다.
  const needsVerify = d => kind !== 'chat' || allowed.length > 0 || attached
    || caseKeywords.some(w => d.reply.includes(w)) || /[A-Za-z]/.test(d.reply);

  // 빈 답·너무 긴 답·캐릭터 시트의 항목명을 대사로 옮긴 답은 서버 오류가 아니라 '반려'로 다룬다 (한 번 다시 만든다).
  const shapeOk = d => !!d.reply.trim() && d.reply.length <= MAX_REPLY && !CHARACTER_LABEL_LEAK.test(d.reply);
  const SHAPE_FAIL = { pass: false, reason: '답변 형식 오류 (빈 답, 너무 긴 답, 또는 캐릭터 시트의 항목명이 대사에 들어감)', disclosed: [] };
  const attempt = async retryReason => {
    try {
      const draft = await makeDraft(retryReason);
      if (!shapeOk(draft)) return { draft, verdict: SHAPE_FAIL };
      if (!needsVerify(draft)) {
        return { draft, verdict: { pass: true, reason: '검증 생략 (사건 언급 없는 잡담)', disclosed: [] }, skippedVerify: true };
      }
      return { draft, verdict: await verify(draft) };
    } catch (error) {
      // 질문 판정이 끝났으므로 대사 모델에 오류가 나도 확인된 증언으로 답할 수 있다.
      if (!(error instanceof LlmError)) throw error;
      return { verdict: { pass: false, reason: error.message, disclosed: [] } };
    }
  };

  let { draft, verdict, skippedVerify = false } = await attempt();
  const retried = !verdict.pass;
  if (retried) {
    const first = verdict;
    // 검증 이유에는 잠긴 사실이 적힐 수 있다. 재요청에는 고정 안내만 보낸다.
    const retryReason = first === SHAPE_FAIL
      ? SHAPE_FAIL.reason
      : '질문에 직접 답하고 지정된 증언 범위를 지킨다. 이번에 새로 인정할 증언은 빠짐없이 말한다.';
    ({ draft, verdict, skippedVerify = false } = await attempt(retryReason));
    if (!verdict.pass) verdict.reason = first.reason + ' / 재시도: ' + verdict.reason;
  }

  const fallback = !verdict.pass;
  if (fallback) {
    // 새 고백은 모두 필요하다. 평소 증언은 한 건을 고른 경우에만 승인 문장으로 대답한다.
    const facts = scopedView.fresh.length ? scopedView.fresh
      : scopedView.active.length === 1 ? scopedView.active : [];
    const lines = facts.map(f => fill(f.fallback ?? f.say, vars).replace(/\s*\([^()]*\)/g, '').trim());
    draft = { reply: lines.join(' ') || UNKNOWN_REPLY[game.cast[roleId]], emotion: '기본' };
    verdict = { ...verdict, pass: true, disclosed: facts.map(f => f.id) };
  }

  // 근접(해금선 미만이지만 S1≥1)은 내용을 바꾸지 않고 표정만 바꾼다
  const emotion = applied.near && draft.emotion === '기본' ? '당황' : draft.emotion;

  return {
    status: 'answered',
    pass: verdict.pass,
    count: 1,
    reply: draft.reply.trim(),
    emotion,
    disclosed: verdict.disclosed,
    state: applied.state,
    scored: applied.scored,
    attached,
    debug: {
      ...debugBase, kind, repeat, scored: applied.scored, near: applied.near,
      unlocked: applied.newly, draft: draft.reply, verdict: verdict.pass ? '통과' : '반려', reason: verdict.reason,
      retried, skippedVerify, fallback
    }
  };
}

/** 최종 제출 동기 채점 */
export async function gradeMotive({ model, reference, answer }) {
  const r = await model('motive', {
    tier: 'fast', maxTokens: 100,
    system: P.motiveSystem(reference), user: P.motiveUser({ answer }),
    schema: P.MOTIVE_SCHEMA, meta: { answer }
  });
  return { match: r.value.match, metric: r.metric };
}
