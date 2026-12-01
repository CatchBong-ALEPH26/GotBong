import { characters } from '../game/data/characters.mjs';
import { accessLog, accessRow, availableFacts, clues, roleIds, roles } from '../game/data/ransomware.mjs';
import { hasAccusationReaction, unsupportedAccusationLines } from '../game/data/reactions.mjs';
import { fill } from '../game/josa.mjs';
import { applyJudgement, attachList, attachListEvidence, dialogueVars, evaluate, factStatus, factView, lowFlags, needAtoms, templateVars } from '../game/game.mjs';
import { deadlineSignal, LlmError } from './llm.mjs';
import * as P from './prompts.mjs';

const UNKNOWN_REPLY = {
  kim: '그건 잘 모르겠어.',
  hwangyc: '그건 잘 모르겠어요.',
  won: '그건 잘 모르겠어.',
  hwanggh: '그건 잘 모르겠어요.'
};

export function cacheKeyOf(game) {
  const text = game.id ?? JSON.stringify([game.cast, game.victim]);
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return 'gotbong-' + hash.toString(16);
}

const ACCUSATION_REACTION_CONTEXT = '범행 근거가 부족한 추궁에 불쾌감을 표현했다.';

function describeAttachment(item, speaker, tally) {
  if (item.type === 'turn') {
    return {
      종류: '발언 인용', 말한사람: characters[item.npc]?.name ?? speaker.name, 내용: item.reply,
      ...(hasAccusationReaction(item, tally) ? { 반응: ACCUSATION_REACTION_CONTEXT } : {})
    };
  }
  return { 종류: item.type === 'record' ? '출입기록' : '단서', 제목: item.title, 내용: item.detail };
}

function turnData(attach, history, speaker, tally) {
  const items = attachList(attach);
  return {
    attachment: items.map(item => describeAttachment(item, speaker, tally)),
    history: history.slice(-20).map(turn => ({
      질문: turn.question, 답: turn.reply,
      ...(hasAccusationReaction(turn, tally) ? { 반응: ACCUSATION_REACTION_CONTEXT } : {}),
      첨부: attachList(turn.attach).map(item => describeAttachment(item, speaker, tally))
    })),
    evidence: attachListEvidence(items),
    disclosed: history.flatMap(turn => turn.facts ?? [])
  };
}

/** 이 인물에게 제출한 증거의 내용만 복원한다. */
function inspectionEvidence(game, evidenceIds) {
  if (!evidenceIds.length) return [];
  const branch = game.cast._alibi ?? 'A';
  const vars = templateVars(game);
  const known = new Map(clues.map(clue => ['clue:' + clue.id, fill(clue.detail, vars)]));
  for (const row of accessLog.rows[branch]) {
    if (row.kind === '입실' && row.who) known.set('log:' + row.who, accessRow(row, vars, fill).text);
  }
  for (const role of roleIds) {
    for (const fact of availableFacts(role, branch)) known.set('cite:' + fact.id, fill(fact.say, vars));
  }
  return evidenceIds.filter(id => known.has(id)).map(id => ({ id, 내용: known.get(id) }));
}

async function inspectEvidenceQuestion({ call, game, question, evidence, evidenceNow, targets, statuses }) {
  return call('judge', {
    tier: 'fast', maxTokens: 500, cacheKey: cacheKeyOf(game),
    system: P.INSPECTION_RULES,
    user: P.inspectionUser({ game, question, evidence, targets, statuses }),
    schema: P.inspectionSchema(targets, evidence),
    meta: { question, facts: targets, statuses, evidenceNow, evidenceIds: evidence.map(item => item.id) }
  });
}

function dialogueFacts(roleId, facts, state, fresh) {
  if (roleId === 'D') {
    const view = factView(roleId, state, fresh);
    // 저장 기록은 D가 물음에 답하며 보여 주는 자료다. 실제로 말한 뒤에만 증거의 선행 조건이 된다.
    const record = facts.find(fact => fact.id === 'd_savelog_b');
    if (record && !state.unlocked.includes(record.id)) view.active.push(record);
    return view;
  }
  return {
    active: facts.filter(fact => {
      if (fact.id === 'a_message') return state.unlocked.includes('a_message_hint');
      if (fact.id === 'a_message_hint') return false;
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
  const input = turnData(attach, history, characters[speakerId], game.tally);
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
  const targets = roleId === 'D' && attached ? facts.filter(fact => fact.admission && !before.unlocked.includes(fact.id)) : [];
  const statuses = targets.length ? factStatus(roleId, before, input.evidence, input.disclosed) : [];
  const readyIds = new Set(statuses.filter(entry => entry.status === 'available' && entry.needsMet).map(entry => entry.id));
  const submitted = new Set([...before.evidence, ...input.evidence]);
  const evidence = targets.length ? inspectionEvidence(game, [...submitted]) : [];
  let findings = [];
  let kind = 'case';
  if (evidenceOnly) {
    findings = targets.filter(fact => readyIds.has(fact.id) && needAtoms(fact.needs).some(id => input.evidence.includes(id)))
      .map(fact => ({ fact: fact.id, evidence: needAtoms(fact.needs).filter(id => submitted.has(id)) }));
  } else if (targets.length) {
    const inspection = await inspectEvidenceQuestion({ call, game, question, evidence, evidenceNow: input.evidence, targets, statuses });
    if (inspection.status !== 'single') {
      return {
        status: inspection.status === 'multiple' ? 'rejected' : 'clarify',
        reason: inspection.status === 'multiple' ? 'too_many' : undefined, count: 0, debug
      };
    }
    kind = inspection.kind;
    findings = inspection.findings
      .map(finding => ({ ...finding, evidence: finding.evidence.filter(id => submitted.has(id)) }))
      .filter(finding => finding.evidence.length && targets.some(fact => fact.id === finding.fact));
  }

  const applied = roleId === 'D'
    ? applyJudgement(roleId, before, findings.map(finding => finding.fact), input)
    : { state: { ...before, evidence: [...new Set([...before.evidence, ...input.evidence])] }, newly: [], conditions: null };
  const view = dialogueFacts(roleId, facts, applied.state, applied.newly);
  const admitted = roleId === 'D'
    ? facts.filter(fact => fact.admission && before.unlocked.includes(fact.id)) : [];
  const vars = dialogueVars(game, speakerId);
  const branch = applied.state.branch ?? 'A';
  const recognized = new Set(facts.filter(fact => applied.state.unlocked.includes(fact.id)).map(fact => fact.admission));
  let cover = null;
  if (roleId === 'D' && !recognized.has('crime')) {
    if (recognized.has('scene')) {
      cover = '장치에 대해 물으면 보조배터리라서 강사님 PC에 꽂아 충전했다고 주장한다.';
    } else if (recognized.has('alibi')) {
      cover = roles.D.alibiCover[branch];
    }
  }
  const adoptedIds = new Set(findings.filter(finding => applied.newly.includes(finding.fact)).flatMap(finding => finding.evidence));
  const attachment = roleId === 'D' ? evidence.filter(item => adoptedIds.has(item.id)) : input.attachment;
  const crime = facts.find(fact => fact.admission === 'crime');
  const crimeProved = crime && (applied.state.unlocked.includes(crime.id) || evaluate(crime.needs, applied.state.evidence));
  const lacksCrimeEvidence = count > 0 && !crimeProved;
  const priorAccusations = game.tally?.unsupportedAccusations?.[speakerId]?.count ?? 0;
  const firstUnsupportedAccusation = lacksCrimeEvidence && priorAccusations === 0;
  const fixedReactionEligible = lacksCrimeEvidence && priorAccusations === 1;
  const draftInput = { game, roleId, view, history: input.history, attachment, question, cover, admitted, firstUnsupportedAccusation };

  const options = [...view.active, ...view.fresh];
  const modelFacts = options.map(fact => ({ ...fact, say: fill(fact.say, vars) }));
  const mandatory = view.fresh.map(fact => fact.id);
  let draft;
  try {
    draft = await call('draft', {
      tier: 'main', maxTokens: 850, cacheKey: cacheKeyOf(game),
      system: roleId === 'D' ? [...P.draftSystem(game, roleId), ...P.draftContext(draftInput)] : P.draftSystem(game, roleId),
      user: P.draftUser(draftInput),
      schema: P.dialogueSchema(options),
      meta: { question, kind, evidenceOnly, modelFacts, castNames: templateVars(game), memories: roles[roleId].memories ?? [],
        previousQuestion: input.history.at(-1)?.질문 ?? '',
        mandatory }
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

  const unsupportedAccusation = lacksCrimeEvidence && draft?.directAccusation === true;
  const reactionLine = fixedReactionEligible && unsupportedAccusation ? unsupportedAccusationLines[speakerId] : null;
  let spoken = draft;
  if (reactionLine) {
    spoken = null;
    const eligibleFacts = options.filter(fact => mandatory.includes(fact.id) || draft.disclosed?.includes(fact.id));
    if (eligibleFacts.length) {
      const continuation = {
        ...draftInput,
        view: { ...view, active: view.active.filter(fact => eligibleFacts.includes(fact)) }
      };
      const context = P.draftContext(continuation);
      try {
        spoken = await call('continue_reaction', {
          tier: 'main', maxTokens: 450, cacheKey: cacheKeyOf(game),
          system: [...P.draftSystem(game, roleId), ...(roleId === 'D' ? context : []), P.CONTINUATION_RULES],
          user: P.draftUser(continuation) + '\n\n[이미 말한 고정 대사]\n' + JSON.stringify(reactionLine),
          schema: P.continuationSchema(eligibleFacts),
          meta: { mandatory, modelFacts }
        });
        const continuationReply = spoken.reply.trim();
        if (continuationReply.startsWith(reactionLine)) spoken.reply = continuationReply.slice(reactionLine.length).trim();
      } catch (error) {
        if (!(error instanceof LlmError)) throw error;
      }
    }
  }

  const hasReply = usableReply(spoken);
  const matching = new Set(hasReply ? (spoken.disclosed ?? []).filter(id => options.some(fact => fact.id === id)) : []);
  const fallback = (!hasReply && !reactionLine) || mandatory.some(id => !matching.has(id));
  const disclosed = fallback ? mandatory : [...matching];
  let reply = fallback
    ? view.fresh.map(fact => fill(fact.fallback ?? fact.say, vars)).join(' ') || UNKNOWN_REPLY[speakerId]
    : hasReply ? spoken.reply.trim() : '';

  // 지적을 말한 답변에 메시지의 존재를 덧붙인다. 메시지 내용은 다음 질문부터 보여 줄 수 있다.
  if (roleId === 'A' && disclosed.includes('a_correction') && !before.unlocked.includes('a_message_hint')) {
    const messageHint = facts.find(fact => fact.id === 'a_message_hint');
    reply += '\n' + fill(speakerId === 'hwangyc' ? messageHint.politeFallback : messageHint.fallback, vars);
    disclosed.push(messageHint.id);
  }
  if (roleId !== 'D') {
    applied.state.unlocked = [...new Set([...applied.state.unlocked, ...disclosed])];
  }
  return {
    status: 'answered', pass: true, count, reply, emotion: fallback ? '기본' : draft.emotion,
    state: applied.state, disclosed, attached,
    unsupportedAccusation, reactionLine,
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
  return { level: result.value.level, metric: result.metric };
}
