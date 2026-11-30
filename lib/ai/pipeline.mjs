import { characters } from '../game/data/characters.mjs';
import { availableFacts, roles } from '../game/data/ransomware.mjs';
import { fill } from '../game/josa.mjs';
import { applyJudgement, attachList, attachListEvidence, factStatus, factView, lowFlags, needAtoms, templateVars } from '../game/game.mjs';
import { deadlineSignal, LlmError } from './llm.mjs';
import * as P from './prompts.mjs';

const UNKNOWN_REPLY = {
  kim: '그건 잘 모르겠어.',
  hwangyc: '그건 잘 모르겠음.',
  won: '그건 잘 모르겠어.',
  hwanggh: '그건 잘 모르겠어요.'
};

export function cacheKeyOf(game) {
  const text = game.id ?? JSON.stringify([game.cast, game.victim]);
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return 'gotbong-' + hash.toString(16);
}

function describeAttachment(item, speaker) {
  if (item.type === 'turn') {
    return { 종류: '발언 인용', 말한사람: characters[item.npc]?.name ?? speaker.name, 내용: item.reply };
  }
  return { 종류: item.type === 'record' ? '출입기록' : '단서', 제목: item.title, 내용: item.detail };
}

function turnData(attach, history, speaker) {
  const items = attachList(attach);
  return {
    attachment: items.map(item => describeAttachment(item, speaker)),
    history: history.slice(-20).map(turn => ({
      질문: turn.question, 답: turn.reply,
      첨부: attachList(turn.attach).map(item => describeAttachment(item, speaker))
    })),
    evidence: attachListEvidence(items),
    disclosed: history.flatMap(turn => turn.facts ?? [])
  };
}

const isAdmission = fact => /^d_(?:stage[123]|motive)_[ab]$/.test(fact.id);

function evidenceTargets(facts, statuses) {
  return facts.filter(fact => isAdmission(fact) &&
    statuses.some(entry => entry.id === fact.id && ['available', 'blocked'].includes(entry.status)));
}

/** 증거가 붙은 D 질문의 의미만 해석한다. 해금은 게임 규칙이 결정한다. */
async function inspectEvidenceQuestion({ call, game, question, input, targets, statuses }) {
  const schema = P.inspectionSchema(targets);
  const value = await call('judge', {
    tier: 'fast', maxTokens: 500, cacheKey: cacheKeyOf(game),
    system: P.INSPECTION_RULES,
    user: P.inspectionUser({ game, question, input, targets, statuses }),
    schema,
    meta: { question, facts: targets, statuses, evidenceNow: input.evidence, recentQuestions: [] }
  });
  return value;
}

function evidenceOnlyTarget(targets, statuses, evidence) {
  return targets.findLast(fact =>
    statuses.some(entry => entry.id === fact.id && entry.status === 'available' && entry.needsMet) &&
    needAtoms(fact.needs).some(atom => evidence.includes(atom)))?.id ?? 'none';
}

function dialogueFacts(roleId, facts, state, fresh) {
  if (roleId === 'D') {
    const view = factView(roleId, state, fresh);
    // 저장 기록은 D가 물음에 답하며 보여 주는 자료다. 실제로 말한 뒤에만 증거의 선행 조건이 된다.
    const record = facts.find(fact => fact.id === 'd_savelog_b');
    if (record && !state.unlocked.includes(record.id)) view.active.push(record);
    return view;
  }
  const hasMentoring = state.evidence.includes('clue:mentoring');
  return {
    active: facts.filter(fact => {
      if (fact.id === 'a_message') return hasMentoring && state.unlocked.includes('a_message_hint');
      if (fact.id === 'a_message_hint') return hasMentoring;
      return true;
    }),
    fresh: [], revoked: [], hidden: []
  };
}

function usableReply(value) {
  return typeof value?.reply === 'string' && value.reply.trim() && value.reply.length <= 1200
    && !/(?:기본 성격|시나리오 성격|지금 태도)\s*[:\]]/.test(value.reply);
}

export async function runQuestion({ model, game, roleId, question, attach, history, remaining = Infinity }) {
  const speakerId = game.cast[roleId];
  const input = turnData(attach, history, characters[speakerId]);
  const attached = input.attachment.length > 0;
  const evidenceOnly = attached && !question.trim();
  const count = evidenceOnly ? 0 : 1;
  const calls = [];
  const debug = { calls, unlocked: [] };
  if (count > remaining) return { status: 'rejected', reason: 'over_remaining', count: 0, debug };

  const signal = deadlineSignal(25000);
  const call = async (task, request) => {
    const result = await model(task, { ...request, signal });
    calls.push(result.metric);
    return result.value;
  };
  const facts = availableFacts(roleId, game.cast._alibi ?? 'A');
  const before = game.state[roleId];
  let target = 'none';
  let kind = 'case';
  if (roleId === 'D' && attached) {
    const statuses = factStatus(roleId, before, input.evidence, input.disclosed);
    const targets = evidenceTargets(facts, statuses);
    if (evidenceOnly) {
      target = evidenceOnlyTarget(targets, statuses, input.evidence);
    } else {
      const inspection = await inspectEvidenceQuestion({ call, game, question, input, targets, statuses });
      if (inspection.status !== 'single') {
        return {
          status: inspection.status === 'multiple' ? 'rejected' : 'clarify',
          reason: inspection.status === 'multiple' ? 'too_many' : undefined, count: 0, debug
        };
      }
      kind = inspection.kind;
      if (targets.some(fact => fact.id === inspection.target)) target = inspection.target;
    }
  }

  const applied = roleId === 'D'
    ? applyJudgement(roleId, before, target, input)
    : { state: { ...before, evidence: [...new Set([...before.evidence, ...input.evidence])] }, newly: [], conditions: null };
  const view = dialogueFacts(roleId, facts, applied.state, applied.newly.filter(id => id === target));
  const vars = templateVars(game);
  const branch = applied.state.branch ?? 'A';
  const branchSuffix = branch.toLowerCase();
  const cover = roleId === 'D' && applied.state.unlocked.includes('d_stage1_' + branchSuffix)
    && !applied.state.unlocked.includes('d_stage2_' + branchSuffix)
    ? roles.D.coversAfterFirstAdmission[branch] : null;
  const options = [...view.active, ...view.fresh];
  const modelFacts = options.map(fact => ({ ...fact, say: fill(fact.say, vars) }));
  let draft;
  try {
    draft = await call('draft', {
      tier: 'main', maxTokens: 850, cacheKey: cacheKeyOf(game),
      system: P.draftSystem(game, roleId),
      user: P.draftUser({ game, roleId, view, history: input.history, attachment: input.attachment, question, evidenceOnly, cover }),
      schema: P.dialogueSchema(options),
      meta: { question, kind, evidenceOnly, modelFacts, memories: roles[roleId].memories ?? [],
        mandatory: view.fresh.map(fact => fact.id) }
    });
  } catch (error) {
    if (!(error instanceof LlmError) || !view.fresh.length) throw error;
  }
  if (draft?.status === 'multiple' && !view.fresh.length && !evidenceOnly) {
    return { status: 'rejected', reason: 'too_many', count: 0, debug };
  }
  if (draft?.status === 'unclear' && !view.fresh.length && !evidenceOnly) {
    return { status: 'clarify', count: 0, debug };
  }

  const matching = new Set((draft?.disclosed ?? []).filter(id => options.some(fact => fact.id === id)));
  const hasAdmission = view.fresh.every(fact => matching.has(fact.id));
  const fallback = !usableReply(draft) || !hasAdmission;
  const disclosed = fallback ? view.fresh.map(fact => fact.id) : [...matching];
  const reply = fallback
    ? view.fresh.map(fact => fill(fact.fallback ?? fact.say, vars)).join(' ') || UNKNOWN_REPLY[speakerId]
    : draft.reply.trim();

  if (roleId !== 'D') {
    applied.state.unlocked = [...new Set([...applied.state.unlocked, ...disclosed])];
  }
  return {
    status: 'answered', pass: true, count, reply, emotion: fallback ? '기본' : draft.emotion,
    state: applied.state, disclosed, attached,
    hintFlags: lowFlags({ kind: draft?.kind ?? kind, conditions: applied.conditions, hasRelevantFacts: !!disclosed.length }),
    debug: { ...debug, kind: draft?.kind ?? kind, conditions: applied.conditions, unlocked: applied.newly, fallback }
  };
}

export async function gradeMotive({ model, reference, answer }) {
  const result = await model('motive', {
    tier: 'fast', maxTokens: 100,
    system: P.motiveSystem(reference), user: P.motiveUser({ answer }),
    schema: P.MOTIVE_SCHEMA, meta: { answer }
  });
  return { match: result.value.match, metric: result.metric };
}
