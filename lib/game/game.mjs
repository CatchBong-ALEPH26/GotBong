// 게임 규칙의 순수 함수 모음: 배정, 이름 치환, 상태 기계(해금 판정).
// LLM·DB·HTTP 를 모른다. 그래서 24가지 배정 전부를 빠르게 테스트할 수 있다.

import { randomInt } from 'node:crypto';
import { fill } from './josa.mjs';
import { characters, characterIds } from './data/characters.mjs';
import { victims } from './data/victims.mjs';
import { availableFacts, normalizeAlibi, accessLog, accessLogView } from './data/ransomware.mjs';
import * as scenario from './data/case.mjs';
import { SPOT_TO_CLUE } from './data/spots.mjs';

const { roles, roleIds } = scenario;

// ── 배정 ────────────────────────────────────────────────

export function shuffle(items, rand = randomInt) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * 새 배정. fixed 로 테스트용 고정 배정을 줄 수 있다.
 * @returns {{ cast: Record<'A'|'B'|'C'|'D', string>, victim: string }}
 */
export function newCasting(fixed = {}, rand = randomInt) {
  let cast;
  if (fixed.cast) {
    cast = { ...fixed.cast };
    const people = roleIds.map(r=>cast[r]).sort();
    if (roleIds.some(r => !characters[cast[r]]) || people.join() !== [...characterIds].sort().join()) {
      throw new Error('고정 배정이 올바르지 않습니다: ' + JSON.stringify(fixed.cast));
    }
  } else {
    const people = shuffle(characterIds, rand);
    cast = Object.fromEntries(roleIds.map((r, i) => [r, people[i]]));
  }
  const victim = fixed.victim ?? victims[rand(victims.length)];
  if (!victims.includes(victim)) throw new Error('피해자 후보가 아닙니다: ' + victim);
  const alibi = fixed.alibi ?? fixed.cast?._alibi ?? (rand(2) === 0 ? 'A' : 'B');
  if (!['A','B'].includes(alibi)) throw new Error('알리바이 분기 오류: '+alibi);
  cast._alibi = alibi;
  return { cast, victim };
}

/** 고정 배정 환경변수 파싱. "A:kim,B:won,C:hwangyc,D:hwanggh" */
export function parseCast(text) {
  if (!text) return undefined;
  return Object.fromEntries(text.split(',').map(pair => pair.split(':').map(s => s.trim())));
}

export const roleOf = (cast, person) => roleIds.find(r => cast[r] === person) ?? null;

// ── 이름 치환 ────────────────────────────────────────────

const byName = (a, b) => a.localeCompare(b, 'ko');

// 추가 분기 설명은 정답 공개에만 쓰며, 플레이어에게 제공하지 않는다.
function gameBranchTruth(branch) {
  return branch === 'B'
    ? '{D}는 포폴을 고친다며 식당에 가지 않았고 12시 55분과 1시 50분에만 파일을 저장했다. 1시 30분쯤 편의점에 나갔다가 돌아왔다. {C}는 강사님 자리에 앉은 학생의 뒷모습만 봤다.'
    : '{D}는 식당 앞에서 충전기를 핑계로 돌아가 1시 40분쯤 식당에 합류해 1인분을 추가 주문했다. {C}는 강사님 자리에서 {D}를 직접 봤다.';
}

/** 템플릿에 들어갈 변수. 목록은 항상 이름순으로 만들어 역할 순서가 드러나지 않게 한다. */
export function templateVars({ cast, victim }) {
  const vars = { victim };
  for (const r of roleIds) vars[r] = characters[cast[r]].name;
  const names = roleIds.map(r => vars[r]);
  vars.suspects = [...names].sort(byName).join(', ');
  vars.wireless = [vars.A, vars.C, vars.D].sort(byName).join(', ');
  const [w1, w2] = [vars.B, victim].sort(byName);
  vars.wired = fill('{x|과/와} {y}', { x: w1, y: w2 });
  const chatOrder = ['A', 'B', 'C'].sort((x, y) => byName(vars[x], vars[y]));
  vars.chatlog = [
    victim + ': ' + fill(scenario.chatMessages.victim, vars),
    ...chatOrder.map(r => vars[r] + ': ' + fill(scenario.chatMessages[r], vars))
  ].join('\n');
  vars.branchTruth = fill(gameBranchTruth(cast._alibi),vars);
  return vars;
}

export function publicCase(game) {
  const vars = templateVars(game);
  return {
    intro: fill(scenario.intro, vars),
    victim: game.victim,
    clues: scenario.clues.map(c => ({ id: c.id, title: fill(c.title, vars), ...(game.cluesFound === null || (game.cluesFound ?? []).includes(c.id) ? { detail: fill(c.detail, vars) } : {}) })),
    // 출입기록(물증)은 조회한 뒤에만 보낸다. 이름과 갈래가 들어 있어 미리 보내면 안 된다
    ...((game.cluesFound ?? []).includes(accessLog.id) ? { records: [accessLogView(game.cast._alibi, vars, fill)] } : {}),
    npcs: roleIds.map(r => game.cast[r]).sort((a, b) => byName(characters[a].name, characters[b].name))
      .map(id => ({ id, name: characters[id].name, summary: characters[id].summary }))
  };
}

export function revealCast(game) {
  const vars = templateVars(game);
  return roleIds.map(r => ({
    npc: game.cast[r], name: characters[game.cast[r]].name, role: r, title: fill(roles[r].title, vars), culprit: r === scenario.culprit
  }));
}

/**
 * 장면의 한 곳을 조사했을 때 나오는 단서 카드 id. 모든 단서를 서버가 판정한다 (찾은 단서만 첨부할 수 있게 기록하려고).
 * 고정된 곳은 data/spots.mjs 표, 사람 모니터는 배정을 보고 판정한다: 빌드 기록은 범인(D) 자리의 모니터에서만 나온다.
 * 단서가 없는 곳은 null.
 */
export function clueAtSpot(_game, spot) {
  return Object.hasOwn(SPOT_TO_CLUE, spot) ? SPOT_TO_CLUE[spot] : null;
}

/** 출입통제 장치 자리면 그 기록 id, 아니면 null */
export const recordAtSpot = spot => spot === accessLog.spot ? accessLog.id : null;

export const truthText = game => fill(scenario.truth, templateVars(game));
export const motiveText = game => fill(scenario.motive, templateVars(game));

// ── 상태 기계 ────────────────────────────────────────────
// 역할별 상태: { unlocked: [factId], evidence: ['cite:x' | 'clue:x'] }
// - evidence 는 그 NPC에게 지금까지 첨부로 보여 준 것 (누적, 순서 무관). 사실의 필요 근거(needs) 확인에 쓴다
// - unlocked 는 단조 증가. 거짓말(cover)은 revokedBy 사실이 풀리면 "철회" 상태가 된다.

export function initialState(alibi = 'A') {
  const branch = normalizeAlibi(alibi);
  return Object.fromEntries(roleIds.map(r => [r, {
    branch, unlocked: availableFacts(r, branch).filter(f=>f.start).map(f=>f.id), evidence: []
  }]));
}

/** 근거 조건식(needs)을 증거 원자 목록으로 평가한다. 원자: 'cite:<factId>' 'clue:<clueId>' 'log:<역할>'(출입기록 입실 줄), 조합 all/any */
export function evaluate(cond, evidence) {
  if (cond == null) return true;
  if (typeof cond === 'string') return evidence.includes(cond);
  if (cond.all) return cond.all.every(c => evaluate(c, evidence));
  if (cond.any) return cond.any.some(c => evaluate(c, evidence));
  throw new Error('알 수 없는 조건: ' + JSON.stringify(cond));
}

/** 근거 조건식에 나오는 원자 목록 */
export function needAtoms(cond) {
  if (cond == null) return [];
  if (typeof cond === 'string') return [cond];
  return (cond.all ?? cond.any ?? []).flatMap(needAtoms);
}

export function isRevoked(fact, unlocked) {
  return (fact.revokedBy ?? []).some(id => unlocked.includes(id));
}

/** 프롬프트용으로 현재 상태를 나눈다. */
export function factView(roleId, state, newly = []) {
  const facts = availableFacts(roleId, state.branch ?? 'A');
  const active = [], revoked = [], hidden = [], fresh = [];
  for (const f of facts) {
    if (state.unlocked.includes(f.id)) {
      if (isRevoked(f, state.unlocked)) revoked.push(f);
      else if (newly.includes(f.id)) fresh.push(f);
      else active.push(f);
    } else if (f.hint) {
      hidden.push(f);
    }
  }
  return { active, revoked, hidden, fresh };
}

/**
 * 밝혀낸 모순 (수사 진행도). 따로 저장하지 않고 해금 기록에서 계산한다 (data/case.mjs contradictions).
 * 범인 쪽 정보라 최종 제출 결과에만 싣는다.
 */
export function progressOf(state) {
  const branch = state.D?.branch ?? 'A';
  const unlockedAll = roleIds.flatMap(r => state[r]?.unlocked ?? []);
  const selected = scenario.contradictions.filter(c => !c.branch || c.branch === branch);
  const solved = selected.filter(c => unlockedAll.includes(c.fact)).map(({ id,title }) => ({ id,title }));
  return { solved, total: selected.length };
}

/** 첨부를 증거 원자로 바꾼다. turnFacts 는 첨부한 턴에 태그된 사실 ID들. */
export function attachEvidence(attach, turnFacts = []) {
  if (!attach) return [];
  if (attach.type === 'clue') return ['clue:' + attach.id];
  // 출입기록 한 줄: 그 줄의 사람(역할) 기준 원자. 입실 줄만 해금 근거에 쓰인다
  if (attach.type === 'record') return attach.who ? ['log:' + attach.who] : [];
  return turnFacts.map(id => 'cite:' + id);
}

/** 한 메시지에 함께 내밀 수 있는 증거(단서 카드·증언) 수. 질문 횟수는 증거 수와 관계없이 센 질문 수만큼만 쓴다. */
export const MAX_ATTACH_PER_MESSAGE = 3;

/** 첨부를 목록으로 맞춘다. 예전 기록·요청은 하나(객체), 여러 개를 내밀면 배열이다. */
export function attachList(attach) {
  if (attach == null) return [];
  return Array.isArray(attach) ? attach : [attach];
}

/** 함께 내민 증거 전체를 증거 원자로 바꾼다 (증언은 각 턴의 사실 태그). */
export function attachListEvidence(attach) {
  return [...new Set(attachList(attach).flatMap(a => attachEvidence(a, a.facts)))];
}

// 빠른 모델은 질문에 해당하는 사실을 고르고, 서버가 선행 증언과 필수 근거를 대조한다.

/** 차감 없는 응답(되묻기·반려)이 이만큼 연속되면 다음 응답은 1회 차감한다 */
export const FREE_STREAK_LIMIT = 3;

/**
 * 이번 응답이 질문을 몇 회 쓰는지 정한다.
 * - 답한 메시지: 질문 한 회 차감, 연속 횟수 초기화
 * - 되묻기·반려·답변 실패: 차감 없음. 단 이미 연속 FREE_STREAK_LIMIT 번이었다면 1회 차감하고 초기화
 * - 남은 횟수 아래로는 차감하지 않는다
 * @returns {{ used: number, free: number, forced: boolean }} free = 갱신된 연속 횟수, forced = 무차감 응답인데 차감됨
 */
export function chargeFor({ answered, count = 0, free = 0, remaining = Infinity }) {
  if (answered) return { used: Math.min(count, remaining), free: 0, forced: false };
  if (free >= FREE_STREAK_LIMIT && remaining > 0) return { used: 1, free: 0, forced: true };
  return { used: 0, free: free + 1, forced: false };
}

/**
 * 메시지를 받기 전 상태 기준으로 사실마다 상태를 정한다 (판정 프롬프트의 가변 부분, 코드의 G1·근거 확인).
 * status: 'start'(처음부터 앎) | 'opened'(이미 털어놓음) | 'available'(해금 후보) | 'blocked'(앞 단계 미충족) | 'revoked'(철회)
 * needsMet: 필요 근거가 이번 첨부 + 이 NPC에게 지난번에 보여 준 첨부에서 확인되는지
 */
export function factStatus(roleId, state, evidence = [], disclosed = []) {
  const shown = [...new Set([...state.evidence, ...evidence])];
  const facts = availableFacts(roleId, state.branch ?? 'A');
  const initialFacts = new Set(facts.filter(f => f.start).map(f => f.id));
  // 처음부터 말할 수 있는 사실은 이전 대화에서 실제로 나왔을 때 선행 증언으로 센다.
  const heard = new Set([...state.unlocked.filter(id => !initialFacts.has(id)), ...disclosed]);
  return facts.map(f => {
    const missingAfter = (f.after ?? []).filter(id => !heard.has(id));
    const status = isRevoked(f, state.unlocked) ? 'revoked' : f.start ? 'start'
      : state.unlocked.includes(f.id) ? 'opened'
      : missingAfter.length ? 'blocked' : 'available';
    return { id: f.id, status, needsMet: evaluate(f.needs, shown), missingAfter };
  });
}

/** 질문 한 건의 해금 대상을 확인하고, 실제로 내민 증거는 이 NPC에게 누적한다. */
export function applyJudgement(roleId, state, target, { evidence = [], disclosed = [] } = {}) {
  const conditions = factStatus(roleId, state, evidence, disclosed)
    .find(f => f.id === target && (f.status === 'available' || f.status === 'blocked')) ?? null;
  const next = {
    ...state,
    unlocked: [...state.unlocked],
    evidence: [...new Set([...state.evidence, ...evidence])]
  };
  const newly = [];
  if (conditions?.status === 'available' && conditions.needsMet) {
    next.unlocked.push(target);
    newly.push(target);
  }
  // 멘토링 지적을 인정하는 답에서 메시지를 주고받았다는 말을 함께 흘린다(별도 증언이라 검증이 따로 확인한다)
  if (roleId === 'A' && next.unlocked.includes('a_correction') && !next.unlocked.includes('a_message_hint')) {
    next.unlocked.push('a_message_hint'); newly.push('a_message_hint');
  }
  if (roleId === 'D') {
    const branch = state.branch ?? 'A';
    const add = id => { if (!next.unlocked.includes(id)) { next.unlocked.push(id); newly.push(id); } };
    if (next.unlocked.includes('d_stage3_'+branch.toLowerCase())) {
      add('d_stage2_'+branch.toLowerCase()); add('d_stage1_'+branch.toLowerCase());
    } else if (next.unlocked.includes('d_stage2_'+branch.toLowerCase())) {
      add('d_stage1_'+branch.toLowerCase());
    }
  }
  return { state: next, newly, conditions };
}

// ── 반복 실패 힌트 (6.3) ─────────────────────────────────
/** 같은 기준이 이만큼 연속 낮으면 그 기준의 힌트를 한 번 보여 준다 */
export const LOW_STREAK_LIMIT = 3;
// 기존 게임의 힌트 누적 기록과 같은 키를 쓴다.
const HINT_ORDER = ['G1', 'G4', 'G3'];

/** 해금에 영향을 주지 않는 반복 힌트용 조건이다. */
export function lowFlags({ kind, conditions, hasRelevantFacts }) {
  if (kind === 'chat') return {};
  return {
    G1: conditions?.status === 'blocked',
    G4: conditions?.needsMet === false,
    G3: !conditions && !hasRelevantFacts
  };
}

/**
 * 기준별 연속 낮음 횟수를 갱신한다. 낮으면 +1, 좋은 값이면 0, 해당 없으면 그대로.
 * 한도에 닿은 기준이 있으면 HINT_ORDER 순으로 하나만 골라 힌트로 쓰고 그 기준만 0으로 되돌린다.
 * @returns {{ lows: Record<string, number>, hint: string|null }}
 */
export function updateLows(lows = {}, flags = {}) {
  const next = Object.fromEntries(HINT_ORDER.filter(key => key in lows).map(key => [key, lows[key]]));
  for (const [key, low] of Object.entries(flags)) next[key] = low ? (next[key] ?? 0) + 1 : 0;
  const hint = HINT_ORDER.find(key => (next[key] ?? 0) >= LOW_STREAK_LIMIT) ?? null;
  if (hint) next[hint] = 0;
  return { lows: next, hint };
}
