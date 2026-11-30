import { test } from 'node:test';
import assert from 'node:assert/strict';

// 자동 테스트는 실제 AI를 한 번도 부르지 않는다 (Fixture·가짜 모델만). 실제 AI 주소로 나가려 하면 바로 실패시킨다.
const guardedFetch = globalThis.fetch;
globalThis.fetch = async (url, ...rest) => {
  if (/api\.openai\.com|generativelanguage\.googleapis\.com/.test(String(url))) throw new Error('테스트에서 실제 AI 호출 금지: ' + url);
  return guardedFetch(url, ...rest);
};
import { josa, fill, givenName } from '../lib/game/josa.mjs';
import {
  newCasting, initialState, applyJudgement, factView, publicCase, templateVars, roleOf, shuffle, lowFlags, progressOf,
  attachList, attachListEvidence
} from '../lib/game/game.mjs';
import { runQuestion } from '../lib/ai/pipeline.mjs';
import { fixture } from '../lib/ai/llm.mjs';
import { characterIds, characters } from '../lib/game/data/characters.mjs';
import { roles, roleIds } from '../lib/game/data/case.mjs';
import { ALIBIS, FIXED_VICTIM, availableFacts, getMaterial, scoreGrade, accessLog, accessLogView } from '../lib/game/data/ransomware.mjs';
import { victims } from '../lib/game/data/victims.mjs';
import { addressTable, characterBlock } from '../lib/ai/prompts.mjs';

test('조사: 받침 유무와 ㄹ 받침', () => {
  assert.equal(josa('곽도현', '이/가'), '곽도현이');
  assert.equal(josa('황건희', '이/가'), '황건희가');
  assert.equal(josa('원', '은/는'), '원은');
  assert.equal(josa('한수아', '을/를'), '한수아를');
  assert.equal(josa('박길수', '과/와'), '박길수와');
  assert.equal(josa('김재형', '으로/로'), '김재형으로');
  assert.equal(josa('이유리', '으로/로'), '이유리로');
  assert.equal(fill('{x|이/가} 왔다', { x: '김봉경' }), '김봉경이 왔다');
  assert.throws(() => fill('{nope}', {}));
  assert.equal(givenName('황윤찬'), '윤찬');
  assert.equal(givenName('원'), '원');
});

// 24가지 배정 전부
function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((x, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(p => [x, ...p]));
}
const allCasts = permutations(characterIds).map(p => Object.fromEntries(roleIds.map((r, i) => [r, p[i]])));
// v3.6: 인물 배정 24가지 × 알리바이 A/B = 48가지 사건 조합
const allCombos = allCasts.flatMap(cast => ALIBIS.map(alibi => ({ ...cast, _alibi: alibi })));

test('배정: 무작위 배정은 항상 4명 모두를 한 번씩 쓰고, 피해자는 고정, 알리바이는 A/B 중 하나', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const { cast, victim } = newCasting();
    assert.deepEqual(roleIds.map(r => cast[r]).sort(), [...characterIds].sort());
    assert.ok(ALIBIS.includes(cast._alibi));
    assert.equal(victim, FIXED_VICTIM);
    seen.add(cast._alibi);
  }
  assert.deepEqual([...seen].sort(), ['A', 'B'], '두 갈래 모두 나온다');
  assert.equal(allCasts.length, 24);
  assert.equal(allCombos.length, 48);
  assert.throws(() => newCasting({ cast: { A: 'kim', B: 'kim', C: 'won', D: 'hwanggh' } }));
  assert.throws(() => newCasting({ cast: allCasts[0], alibi: 'C' }));
  assert.equal(newCasting({ cast: allCasts[0], alibi: 'B' }).cast._alibi, 'B');
});

test('정답 유출 방지: 공개 정보에 역할 ID·순서가 드러나지 않는다', () => {
  for (const cast of allCasts) {
    const game = { cast, victim: '곽도현' };
    const pub = publicCase(game);
    const names = pub.npcs.map(n => n.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'ko')));
    assert.ok(pub.npcs.every(n => characterIds.includes(n.id)));
    const text = JSON.stringify(pub);
    assert.ok(!/\{[A-Za-z]+(\|[^}]*)?\}/.test(text), '치환 안 된 자리표시자');
  }
});

test('48가지 조합: 이름 치환·진상·동기·범인 역할이 맞고, 각 NPC 프롬프트에 다른 갈래 사실이 없다', async () => {
  const { draftSystem, fastPrefix } = await import('../lib/ai/prompts.mjs');
  const { truthText, motiveText, revealCast } = await import('../lib/game/game.mjs');
  const placeholder = /\{[A-Za-z]+(\|[^}]*)?\}/;
  for (const cast of allCombos) {
    const game = { cast, victim: FIXED_VICTIM, state: initialState(cast._alibi) };
    const vars = templateVars(game);
    assert.equal(roleOf(cast, cast.D), 'D');
    const pub = JSON.stringify(publicCase(game));
    assert.ok(!placeholder.test(pub), '공개 정보 자리표시자');
    assert.ok(!publicCase(game).clues.some(c => c.detail), '찾기 전 단서 내용 없음');
    const truth = truthText(game);
    assert.ok(!placeholder.test(truth) && truth.includes(vars.D), '진상 치환');
    assert.equal(truth.includes('포폴을 고친다'), cast._alibi === 'B', '진상은 이 게임의 갈래만 설명');
    assert.ok(!placeholder.test(motiveText(game)));
    assert.deepEqual(revealCast(game).filter(c => c.culprit).map(c => c.npc), [cast.D]);
    // 두 갈래에 같은 문장인 사실(3단계·동기)은 제외하고, 다른 갈래에만 있는 문장을 찾는다
    const ownSays = new Set(roleIds.flatMap(r => availableFacts(r, cast._alibi).map(f => fill(f.say, vars))));
    const otherSays = roleIds.flatMap(r => roles[r].facts.filter(f => f.branch && f.branch !== cast._alibi).map(f => fill(f.say, vars))).filter(x => !ownSays.has(x));
    assert.ok(otherSays.length >= 5, '다른 갈래에만 있는 사실이 실제로 검사된다');
    for (const r of roleIds) {
      const text = draftSystem(game, r) + fastPrefix(game, r);
      for (const say of otherSays) assert.ok(!text.includes(say), `${cast._alibi} 갈래 ${r} 프롬프트에 다른 갈래 사실: ${say.slice(0, 30)}`);
    }
  }
});

test('호칭: 윤찬은 씨, 나머지는 님', () => {
  const game = { cast: { A: 'hwangyc', B: 'kim', C: 'won', D: 'hwanggh' }, victim: '곽도현' };
  assert.match(addressTable(game, 'hwangyc'), /곽도현 → "도현씨"/);
  assert.match(addressTable(game, 'kim'), /건희 → "건희님"/);
  assert.match(addressTable(game, 'won'), /봉경 → "봉경님"/);
});

test('상태 기계: 해금은 단조, 거짓말은 철회, 앞 단계는 메시지 전 기록 기준, 건너뛴 단계는 함께 해결', () => {
  let s = initialState('A').D;
  assert.deepEqual([...s.unlocked].sort(), availableFacts('D', 'A').filter(f => f.start).map(f => f.id).sort());
  // 앞 단계(d_stage3_a)가 안 풀렸으면 근거를 다 갖춰도 동기(d_motive_a) 불가
  const blocked = applyJudgement('D', s, 'd_motive_a', { evidence: ['clue:mentoring', 'clue:message'] });
  assert.deepEqual(blocked.newly, []);
  assert.equal(blocked.conditions.status, 'blocked');
  const first = applyJudgement('D', s, 'd_stage1_a', { evidence: ['cite:a_lunch_a'] });
  assert.deepEqual(first.newly, ['d_stage1_a']);
  s = first.state;
  assert.ok(s.evidence.includes('cite:a_lunch_a'), '첨부 증거는 기록에 누적');
  // 이전 메시지에서 보여 준 단서도 필요 근거로 인정된다 (지난 첨부 기록)
  s = applyJudgement('D', s, 'none', { evidence: ['clue:shortcut'] }).state;
  s = applyJudgement('D', s, 'none', { evidence: ['clue:usblog'] }).state;
  // 3단계를 바로 깨면 건너뛴 2단계도 함께 해결 (시나리오 7.1)
  const r2 = applyJudgement('D', s, 'd_stage3_a', { evidence: ['cite:c_witness_a'] });
  assert.deepEqual(r2.newly, ['d_stage3_a', 'd_stage2_a']);
  const view = factView('D', r2.state, r2.newly);
  assert.ok(view.revoked.some(f => f.id === 'd_alibi_a'));
  assert.ok(view.fresh.some(f => f.id === 'd_stage3_a'));
  // 이미 풀린 사실은 다시 풀지 않는다
  assert.deepEqual(applyJudgement('D', r2.state, 'd_stage3_a', {}).newly, []);
});

test('알리바이 갈래: 질문을 거듭해도 갈래가 유지되고 다른 갈래 사실은 상태·프롬프트에 섞이지 않는다', () => {
  for (const branch of ALIBIS) {
    const other = branch === 'A' ? '_b' : '_a';
    let st = initialState(branch);
    for (const r of roleIds) {
      // 판정을 여러 번 적용해도 갈래를 잃지 않는다 (예전에는 첫 질문 뒤 A 로 바뀌었다)
      for (let i = 0; i < 3; i++) st = { ...st, [r]: applyJudgement(r, st[r], 'none').state };
      assert.equal(st[r].branch, branch, r + ' 갈래 유지');
      const v = factView(r, st[r]);
      const ids = [...v.active, ...v.revoked, ...v.hidden].map(f => f.id);
      assert.ok(!ids.some(id => id.endsWith(other)), `${branch} 갈래 ${r}에 다른 갈래 사실: ${ids}`);
    }
  }
});

// 고정 응답 모델로 시나리오 8절 대표 풀이 경로를 실행한다 (한 메시지에 첨부는 하나)
async function play(cast) {
  const branch = cast._alibi;
  const b = branch.toLowerCase();
  const game = { cast, victim: FIXED_VICTIM, state: initialState(branch), cluesFound: ['shortcut', 'usblog', 'mentoring', 'usb'] };
  const vars = templateVars(game);
  const turns = [];
  const materialsShown = [];
  let charged = 0;
  const other = branch === 'A' ? '_b' : '_a';
  async function ask(roleId, question, attach) {
    const history = turns.filter(t => t.role === roleId);
    const r = await runQuestion({ model: fixture, game, roleId, question, attach, history, remaining: 20 - charged });
    assert.equal(r.status, 'answered', `${roleId} "${question}" ${r.status} ${r.reason ?? ''}`);
    assert.ok(r.pass, `${roleId} 답변 반려: ${r.debug.reason}`);
    charged += r.count;
    assert.ok(!r.disclosed.some(id => id.endsWith(other)), `${branch} 갈래에 다른 갈래 사실 공개: ${r.disclosed}`);
    game.state = { ...game.state, [roleId]: r.state };
    const m = getMaterial(r.disclosed, branch, vars, fill, materialsShown);
    if (m) materialsShown.push(m.id);
    const turn = { id: 't' + turns.length, role: roleId, npc: cast[roleId], question, reply: r.reply, facts: r.disclosed, attach, material: m };
    turns.push(turn);
    return turn;
  }
  const cite = t => ({ type: 'turn', id: t.id, npc: t.npc, reply: t.reply, facts: t.facts });
  const clue = id => ({ type: 'clue', id, title: id });
  const has = (t, id, msg) => assert.ok(t.facts.includes(id), msg ?? id);

  const a1 = await ask('A', '1시쯤 어디 있었어요?');
  has(a1, 'a_lunch_' + b);
  assert.equal(a1.material, null, '장소 질문만으로 영수증까지 받지 않는다');
  const receipt = await ask('A', '영수증 보여 줄 수 있어요?');
  has(receipt, 'a_receipt_' + b);
  assert.equal(receipt.material?.id, 'receipt', '영수증을 요청하면 자료를 받는다');
  if (branch === 'A') {
    has(await ask('D', '이 말은 어떻게 설명하실 거예요?', cite(a1)), 'd_stage1_a', 'M01-A');
    const c1 = await ask('C', '이 기록 보면 USB 찾으러 갔던 거죠?', clue('usblog'));
    has(c1, 'c_witness_a');
    has(await ask('D', '이 사람이 본 건요?', cite(c1)), 'd_stage2_a', 'M02');
  } else {
    const b1 = await ask('B', '자습실 출입 기록 보여 줄 수 있어요?');
    has(b1, 'b_studylog');
    assert.equal(b1.material?.id, 'studylog', '자습실 이용 기록 자료');
    const b2 = await ask('B', '1시 반쯤 외출해서 화장실 가면서 뭐 봤어요?');
    has(b2, 'b_witness', 'O02');
    const dLunch = await ask('D', '1시쯤 어디 있었어요?');
    assert.ok(!dLunch.material, '저장 기록은 보여 달라고 하기 전에는 나오지 않는다');
    // 저장 기록을 보기 전에는 빈자리 증언만으로 저장 기록의 공백을 짚을 수 없다 (M01-B 는 둘 다 필요)
    assert.ok(!(await ask('D', '이 사람은 자리가 비어 있었다는데요?', cite(b2))).facts.includes('d_stage1_b'), '저장 기록 없이 M01-B 불가');
    const d0 = await ask('D', '포폴 저장 기록 보여 줄 수 있어요?');
    has(d0, 'd_savelog_b');
    assert.equal(d0.material?.id, 'savelog', '포폴 저장 기록 자료 (B만)');
    has(await ask('D', '저장 기록 사이에 자리 비웠던 거 맞죠?'), 'd_stage1_b', 'M01-B');
    const c1 = await ask('C', '이 기록 보면 USB 찾으러 갔던 거죠?', clue('usblog'));
    has(c1, 'c_witness_b');
    assert.ok(!c1.reply.includes(vars.D + '와 마주쳤'), 'B 갈래 목격자는 얼굴을 모른다');
    // 뒷모습 목격 + 나머지 세 명의 알리바이가 모두 있어야 2단계가 깨진다
    const d2 = await ask('D', '이 사람이 본 뒷모습은요?', cite(c1));
    assert.ok(!d2.facts.includes('d_stage2_b'), '알리바이 없이 뒷모습만으로는 깨지지 않는다');
    await ask('D', '이 사람들은 식당에 있었어요.', cite(a1));
    has(await ask('D', '이 사람은 자습실에 있었어요.', cite(b1)), 'd_stage2_b', 'M02');
  }
  const d3a = await ask('D', '이 기록은요?', clue('usblog'));
  assert.ok(!d3a.facts.includes('d_stage3_' + b), '바로가기 속성 없이 3단계는 깨지지 않는다');
  has(await ask('D', '이 바로가기는요?', clue('shortcut')), 'd_stage3_' + b, 'M03');
  const a2 = await ask('A', '멘토링 이야기 좀 해 주세요.', clue('mentoring'));
  has(a2, 'a_correction', '멘토링 지적 인정');
  assert.ok(!a2.facts.includes('a_message'), '지적을 인정한 답에서는 메시지 존재만 흘리고 메시지는 아직 열리지 않는다');
  has(await ask('A', '어제 주고받았다는 메시지 보여 줄 수 있어?'), 'a_message', '푸념 메시지 획득');
  game.cluesFound.push('message');
  await ask('D', '멘토링은요?', clue('mentoring'));
  has(await ask('D', '이 메시지는 왜 보냈어요?', clue('message')), 'd_motive_' + b, 'M04');
  has(await ask('C', '이 USB는 왜 비어 있어요?', clue('usb')), 'c_usb_reason', 'O01');
  if (branch === 'A') {
    const b1 = await ask('B', '자습실 출입 기록 보여 줄 수 있어요?');
    assert.ok(!b1.facts.includes('b_witness'), '첫 대화에서는 외출 때 본 것을 말하지 않는다');
    has(await ask('B', '1시 반쯤 외출해서 화장실 가면서 뭐 봤어요?'), 'b_witness', 'O02');
  }

  const solved = progressOf(game.state).solved.map(x => x.id);
  assert.deepEqual([...new Set(solved)].sort(), ['M01-' + branch, 'M02', 'M03', 'M04', 'O01', 'O02'].sort());
  assert.equal(progressOf(game.state).total, 6);
  assert.equal(scoreGrade(true, solved), 'S');
  return charged;
}

test('풀이 가능성: 48가지 사건 조합 모두 20회 안에 핵심 4개·선택 2개를 풀고 갈래가 섞이지 않는다', async () => {
  for (const cast of allCombos) {
    const used = await play(cast);
    assert.ok(used <= 20, `배정 ${JSON.stringify(cast)}: ${used}회 사용`);
  }
});

test('반복 추궁·정답 요구만으로는 범인이 털어놓지 않는다', async () => {
  const game = { cast: allCasts[0], victim: '곽도현', state: initialState() };
  for (let i = 0; i < 6; i++) {
    const r = await runQuestion({ model: fixture, game, roleId: 'D', question: '솔직히 당신이 범인이죠?', attach: null, history: [] });
    game.state = { ...game.state, D: r.state };
    assert.deepEqual(r.debug.unlocked, []);
  }
});

test('셔플은 균등 (간단 확인)', () => {
  const counts = {};
  let seed = 1;
  const rand = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 2400; i++) {
    const key = shuffle(['a', 'b', 'c', 'd'], rand).join('');
    counts[key] = (counts[key] ?? 0) + 1;
  }
  assert.equal(Object.keys(counts).length, 24);
  assert.equal(roleOf({ A: 'kim', B: 'won' }, 'won'), 'B');
});

test('조사: 숫자·영문·끝 괄호', async () => {
  const { josa } = await import('../lib/game/josa.mjs');
  assert.equal(josa('3', '이/가'), '3이');
  assert.equal(josa('2', '이/가'), '2가');
  assert.equal(josa('1', '으로/로'), '1로');
  assert.equal(josa('원)', '은/는'), '원)은');
  assert.equal(josa('Kim', '이/가'), 'Kim이(가)');
});

test('질문 처리: 빈 답이나 너무 긴 답은 NPC의 안전한 대사로 대체한다', async () => {
  const { runQuestion } = await import('../lib/ai/pipeline.mjs');
  const { initialState } = await import('../lib/game/game.mjs');
  const game = { cast: { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh' }, victim: '곽도현', state: initialState() };
  for (const reply of ['', 'x'.repeat(1300)]) {
    const model = async task => ({
      value: task === 'judge' ? JUDGED('case')
        : task === 'draft' ? { reply, emotion: '기본' }
        : { pass: true, reason: '', disclosed: [] },
      metric: {}
    });
    const r = await runQuestion({ model, game, roleId: 'A', question: '어디 계셨어요?', attach: null, history: [] });
    assert.equal(r.pass, true);
    assert.equal(r.debug.fallback, true);
    assert.equal(r.reply, "그건 잘 모르겠어.");
  }
});

test('질문 처리: 캐릭터 시트의 항목명을 대사로 옮기면 한 번 다시 만들고, 고쳐지면 그 답을 쓴다', async () => {
  const { runQuestion } = await import('../lib/ai/pipeline.mjs');
  const { initialState } = await import('../lib/game/game.mjs');
  const game = { cast: { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh' }, victim: '곽도현', state: initialState() };
  const drafts = ['기본 성격: 식당에 있었어요.', '식당에 있었어요.'];
  const prompts = [];
  const model = async (task, req) => {
    if (task === 'draft') prompts.push(req.user);
    return {
      value: task === 'judge' ? JUDGED('case')
        : task === 'draft' ? { reply: drafts[prompts.length - 1], emotion: '기본' }
        : { result: { task: 'verify', reason: '통과', pass: true, disclosed: [] } },
      metric: {}
    };
  };
  const r = await runQuestion({ model, game, roleId: 'C', question: '점심시간에 어디 계셨어요?', attach: null, history: [] });
  assert.equal(prompts.length, 2, '한 번 다시 만든다');
  assert.match(prompts[1], /캐릭터 시트의 항목명/, '반려 이유를 알려 준다');
  assert.equal(r.reply, '식당에 있었어요.');
  assert.equal(r.pass, true);
});
test('질문 처리: 영문이 섞인 잡담 답은 검증을 건너뛰지 않는다', async () => {
  const { runQuestion } = await import('../lib/ai/pipeline.mjs');
  const { initialState } = await import('../lib/game/game.mjs');
  const game = { cast: { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh' }, victim: '곽도현', state: initialState() };
  let verified = 0;
  const model = async task => {
    if (task === 'verify') verified++;
    return {
      value: task === 'judge' ? JUDGED('chat')
        : task === 'draft' ? { reply: 'I plugged my receiver in.', emotion: '기본' }
        : { pass: false, reason: '누설', disclosed: [] },
      metric: {}
    };
  };
  const r = await runQuestion({ model, game, roleId: 'D', question: '점심 뭐 드셨어요?', attach: null, history: [] });
  assert.ok(verified > 0);
  assert.equal(r.pass, true);
  assert.equal(r.debug.fallback, true);
  assert.equal(r.reply, "그건 잘 모르겠어요.");
});

// ── 해금 판정 (docs/game/AI_REDESIGN_DECISIONS.md 4장) ──────────────

function JUDGED(kind, extra = {}) {
  return {
    task: 'judge', status: 'single',
    assessment: { reason: 'r', kind, repeat: false, target: 'none', relevantFacts: [], ...extra }
  };
}

test('B 갈래 2단계: 뒷모습 목격 + 식당(증언 또는 영수증) + 자습실 기록 + 빈자리 증언, 저장 기록을 본 뒤에만', () => {
  const D0 = initialState('B').D;
  const base = ['cite:c_witness_b', 'cite:b_studylog', 'cite:b_witness'];
  const withLog = { ...D0, unlocked: [...D0.unlocked, 'd_savelog_b'] };
  for (const lunch of ['cite:a_lunch_b', 'cite:a_receipt_b']) {
    assert.deepEqual(applyJudgement('D', { ...withLog, evidence: [...base, lunch] }, 'd_stage2_b').newly, ['d_stage2_b', 'd_stage1_b'], lunch);
  }
  assert.deepEqual(applyJudgement('D', { ...withLog, evidence: base }, 'd_stage2_b').newly, [], '식당 알리바이 근거 없이 불가');
  assert.deepEqual(applyJudgement('D', { ...D0, evidence: [...base, 'cite:a_receipt_b'] }, 'd_stage2_b').newly, [], '저장 기록을 보기 전에는 불가');
});

test('해금 조건: 질문에 해당하는 잠긴 증언의 필수 증거와 선행 증언만 확인한다', () => {
  const game = initialState('A');
  const c = game.C;
  const both = { evidence: ['clue:usblog', 'clue:usb'] };
  const missing = applyJudgement('C', c, 'c_usb_reason', { evidence: ['clue:usb'] });
  assert.equal(missing.conditions.needsMet, false);
  assert.deepEqual(missing.newly, []);
  assert.deepEqual(lowFlags({ kind: 'case', conditions: missing.conditions }), { G1: false, G4: true, G3: false });
  const opened = applyJudgement('C', missing.state, 'c_usb_reason', { evidence: ['clue:usblog'] });
  assert.deepEqual(opened.newly, ['c_usb_reason'], '같은 NPC에게 지난번에 내민 근거도 센다');
  for (const target of ['none', 'c_usb_reason', 'c_usb_morning', 'c_witness_b', 'zzz']) {
    assert.equal(applyJudgement('C', opened.state, target).conditions, null, target);
  }
  assert.deepEqual(applyJudgement('C', c, 'none', both).newly, [], '첨부만으로는 열리지 않는다');
  assert.deepEqual(applyJudgement('C', c, 'c_witness_a', { evidence: ['clue:usb'] }).newly, ['c_witness_a']);
  assert.deepEqual(applyJudgement('C', c, 'c_witness_a', { evidence: ['log:C'] }).newly, ['c_witness_a']);
  assert.deepEqual(applyJudgement('C', c, 'c_witness_a', { evidence: ['log:D'] }).newly, []);

  assert.deepEqual(applyJudgement('B', game.B, 'b_witness').newly, []);
  assert.deepEqual(applyJudgement('B', game.B, 'b_witness', { disclosed: ['b_studylog'] }).newly, ['b_witness']);
  // 메시지는 지적을 먼저 인정해야 열린다(신청표만 보여 주고 메시지를 바로 물어도 안 열림)
  assert.deepEqual(applyJudgement('A', game.A, 'a_message', { evidence: ['clue:mentoring'] }).newly, []);
  const a = applyJudgement('A', game.A, 'a_correction', { evidence: ['clue:mentoring'] });
  assert.deepEqual(a.newly, ['a_correction', 'a_message_hint'], '지적을 인정하면 메시지를 주고받았다는 말도 함께 흘린다');
  assert.deepEqual(applyJudgement('A', a.state, 'a_message').newly, ['a_message']);
  assert.deepEqual(applyJudgement('A', game.A, 'a_correction').newly, []);
});

test('시나리오 데이터: 잠긴 사실마다 질문 의도 안내, 필요 근거·앞 단계는 실제 ID, 예전 조건 문법 없음', async () => {
  const { clueIds } = await import('../lib/game/data/case.mjs');
  const { needAtoms } = await import('../lib/game/game.mjs');
  const allFacts = roleIds.flatMap(r => roles[r].facts.map(f => f.id));
  for (const r of roleIds) {
    assert.equal(roles[r].intents, undefined, 'ask: 의도 목록 제거');
    for (const f of roles[r].facts) {
      assert.equal(f.unlock, undefined, f.id + ' 예전 조건 문법 제거');
      if (f.start) continue;
      assert.ok(typeof f.basis === 'string' && f.basis.length > 10, f.id);
      assert.ok(f.keywords?.length, f.id + ' 테스트 모드 키워드');
      for (const id of f.after) assert.ok(roles[r].facts.some(x => x.id === id), f.id + ' 앞 단계 ' + id);
      for (const atom of needAtoms(f.needs)) {
        const [kind, id] = atom.split(':');
        // log:<역할> 은 출입기록의 그 사람 입실 줄. 두 갈래 모두에 입실 줄이 있어야 한다
        const logged = kind === 'log' && ['A', 'B'].every(b => accessLog.rows[b].some(x => x.who === id && x.kind === '입실'));
        assert.ok(kind === 'clue' ? clueIds.includes(id) : kind === 'log' ? logged : kind === 'cite' && allFacts.includes(id), f.id + ' 필요 근거 ' + atom);
      }
    }
  }
  // 갈래 태그가 붙은 사실은 A/B 만, 갈래마다 같은 모순 ID 가 한 번씩
  for (const r of roleIds) for (const f of roles[r].facts) if (f.branch) assert.ok(ALIBIS.includes(f.branch), f.id);
});

test('질문 처리: 판정을 먼저 기다리고 메인 모델은 한 번만, 반려·되묻기면 메인 모델을 부르지 않는다', async () => {
  const game = { cast: allCasts[0], victim: '곽도현', state: initialState() };
  const run = async (judged, remaining = 20, attach = null) => {
    const order = [];
    const model = async (task, req) => {
      order.push(task);
      if (task === 'judge') {
        assert.ok(req.system[1].includes('[대상의 사실 목록') && req.user.includes('[사실 상태'), '판정 입력: 사실 목록(고정) + 사실 상태(가변)');
        assert.ok(!(req.system.join('') + req.user).includes('범인은'), '판정 입력에 정답(진상 문서) 없음');
        return { value: judged, metric: {} };
      }
      return { value: task === 'draft' ? { reply: '대답', emotion: '기본' } : { pass: true, reason: '', disclosed: ['b_witness'] }, metric: {} };
    };
    const r = await runQuestion({ model, game, roleId: 'B', question: 'q', attach, history: [{ question: '자습실 기록 보여 줘.', reply: '여기 있어.', facts: ['b_studylog'] }], remaining });
    return { r, order };
  };
  const one = await run(JUDGED('case', { target: 'b_witness' }), 20, { type: 'clue', id: 'usblog', title: 'USB 접속 기록' });
  assert.equal(one.r.debug.calls.length, 3);
  assert.deepEqual(one.order, ['judge', 'draft', 'verify']);
  assert.ok(one.r.state.unlocked.includes('b_witness'));
  assert.equal(one.r.count, 1);

  const unclear = await run({ task: 'judge', status: 'unclear' });
  assert.equal(unclear.r.status, 'clarify');
  assert.deepEqual(unclear.order, ['judge']);

  const tooMany = await run({ task: 'judge', status: 'multiple' });
  assert.equal(tooMany.r.status, 'rejected');
  assert.equal(tooMany.r.reason, 'too_many');
  assert.deepEqual(tooMany.order, ['judge']);

  const over = await run(JUDGED('case'), 0);
  assert.equal(over.r.reason, 'over_remaining');
  assert.deepEqual(over.order, ['judge']);
});

test('고백: 잠긴 단서와 검증 이유는 초안에 전달하지 않고 필요한 정정만 대체 대사로 남긴다', async () => {
  const game = { cast: { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh', _alibi: 'A' }, victim: '홍정민 강사님', state: initialState() };
  const first = await runQuestion({ model: fixture, game, roleId: 'D', question: '점심때 어디 있었어?', history: [], attach: null });
  assert.deepEqual(first.disclosed, ['d_alibi_a']);
  game.state.D = first.state;
  const last = { question: '점심때 어디 있었어?', reply: first.reply, attach: null };
  const repeated = await runQuestion({ model: fixture, game, roleId: 'D', question: last.question, history: [last], attach: null });
  assert.equal(repeated.reply, first.reply, '증거가 없으면 초기 알리바이를 유지한다');
  game.state.D = repeated.state;

  const drafts = [];
  const model = async (task, req) => {
    if (task === 'judge') return fixture(task, req);
    if (task === 'verify') return { value: { task: 'verify', pass: false, reason: '보조배터리라는 마지막 거짓말', disclosed: [] }, metric: {} };
    drafts.push(req);
    return { value: { reply: '처음부터 같이 있었어.', emotion: '기본' }, metric: {} };
  };
  const result = await runQuestion({
    model, game, roleId: 'D', question: '이 증언대로 식당에서 혼자 돌아간 거야?', history: [last],
    attach: { type: 'turn', id: 'a-lunch', npc: 'kim', reply: '식당 앞에서 혼자 돌아갔어.', facts: ['a_lunch_a'] },
  });
  assert.equal(drafts.length, 2);
  for (const { system, user } of drafts) {
    assert.ok(user.includes(last.reply), '앞서 플레이어에게 한 말의 원문을 보낸다');
    assert.match(user, /\[철회한 증언 ID\]\nd_alibi_a/);
    assert.doesNotMatch(system + user, /보조배터리라는 마지막 거짓말|\[숨기고 있는 것/);
  }
  assert.equal(result.debug.fallback, true);
  assert.deepEqual(result.disclosed, ['d_stage1_a']);
  assert.match(result.reply, /처음부터 같이 밥 먹은 건 아니다/);
  assert.ok(!result.disclosed.includes('d_alibi_a'));
});

test('답변 범위: 선택 증언만 전달하고 범위 밖 답변은 재생성한다', async () => {
  const game = { cast: allCasts[0], victim: '홍정민 강사님', state: initialState() };
  const requests = [];
  const model = async (task, req) => {
    requests.push(task);
    let value;
    if (task === 'judge') {
      value = JUDGED('case', { relevantFacts: ['b_study', 'b_witness'] });
    } else if (task === 'draft') {
      assert.equal(req.meta.active.length, 1, '선택한 공개 증언만 전달한다');
      assert.match(req.meta.active[0], /방어전 자료 제출 때문에/);
      assert.doesNotMatch(req.user, /1시 25분쯤 제출/);
      value = { reply: req.user.includes('[주의]') ? '자습실에 있었어.' : '자습실에 있었어. 1시 25분쯤 자료 냈어.', emotion: '기본' };
    } else {
      assert.deepEqual(req.meta.allowed.map(f => f.id), ['b_study']);
      value = { pass: true, reason: '', disclosed: req.meta.reply.includes('1시 25분') ? ['b_study', 'b_submit'] : ['b_study'] };
    }
    return { value, metric: {} };
  };
  const result = await runQuestion({ model, game, roleId: 'B', question: '점심때 어디 있었어?', attach: null, history: [] });
  assert.deepEqual(requests, ['judge', 'draft', 'verify', 'draft', 'verify']);
  assert.deepEqual(result.disclosed, ['b_study']);
  assert.equal(result.reply, '자습실에 있었어.');

  const comparison = await runQuestion({
    model: fixture, game, roleId: 'B', question: '자습실에서 나가기 전에 자료를 냈어?', attach: null, history: [],
  });
  assert.equal(comparison.count, 1);
  assert.deepEqual(comparison.disclosed, ['b_studylog', 'b_submit']);
});

test('증거 함께 내밀기: 한 메시지에 여러 증거를 내밀면 근거가 모두 쌓이고, 질문 수는 증거 수와 관계없다', async () => {
  // 모양: 없음·하나(예전 기록)·여러 개
  assert.deepEqual(attachList(null), []);
  assert.deepEqual(attachList({ type: 'clue', id: 'usb' }), [{ type: 'clue', id: 'usb' }]);
  assert.deepEqual(attachListEvidence([
    { type: 'clue', id: 'usblog' },
    { type: 'turn', id: 't1', facts: ['a_lunch_a', 'a_receipt_a'] },
    { type: 'clue', id: 'usblog' }
  ]), ['clue:usblog', 'cite:a_lunch_a', 'cite:a_receipt_a']);

  // c_usb_reason 은 USB 접속 기록과 빈 USB 두 장이 모두 필요하다(all). 예전에는 메시지 두 번이 필요했다
  const game = { cast: allCasts[0], victim: FIXED_VICTIM, state: initialState('A') };
  const usblog = { type: 'clue', id: 'usblog', title: 'USB 접속 기록', detail: '접속 기록 내용' };
  const usb = { type: 'clue', id: 'usb', title: '빈 USB', detail: 'USB 내용' };
  const run = async attach => {
    let judgeUser = '';
    const model = async (task, req) => {
      if (task === 'judge') judgeUser = req.user;
      return {
        value: task === 'judge'
          ? JUDGED('case', { target: 'c_usb_reason' })
          : task === 'draft' ? { reply: '사실 그 USB는 오전에 비웠어요.', emotion: '당황' } : { pass: true, reason: '', disclosed: ['c_usb_reason'] },
        metric: {}
      };
    };
    const r = await runQuestion({ model, game, roleId: 'C', question: '이 두 개를 보면 USB가 왜 비었는지 설명이 되죠?', attach, history: [] });
    return { r, judgeUser };
  };
  const both = await run([usblog, usb]);
  assert.equal(both.r.status, 'answered');
  assert.equal(both.r.count, 1, '증거 2개를 내밀어도 질문은 1개');
  assert.ok(both.r.state.unlocked.includes('c_usb_reason'));
  assert.deepEqual(both.r.state.evidence.sort(), ['clue:usb', 'clue:usblog']);
  assert.ok(both.judgeUser.includes('USB 접속 기록') && both.judgeUser.includes('빈 USB'), '판정 모델이 두 카드를 모두 본다');

  // 하나만 내밀면 필요 근거가 모자라 풀리지 않는다
  const one = await run(usblog);
  assert.ok(!one.r.state.unlocked.includes('c_usb_reason'));
  assert.equal(one.r.debug.conditions.needsMet, false);
});

test('질문 처리: 신청표를 내밀고 정말 칭찬만 받았는지 물으면 멘토링 증언이 열리고, 흘린 메시지를 물어야 메시지가 열린다', async () => {
  const game = { cast: allCasts[0], victim: '곽도현', state: initialState() };
  const attach = { type: 'clue', id: 'mentoring', title: '멘토링 신청표', detail: '전날 3시: ' + game.cast.A };
  const ask = question => runQuestion({ model: fixture, game, roleId: 'A', question, attach, history: [] });
  assert.deepEqual((await ask('오늘 점심 먹었어?')).debug.unlocked, []);
  const early = await ask('어제 받은 메시지 있어?');
  assert.deepEqual(early.debug.unlocked, [], '지적을 인정하기 전에는 메시지를 바로 물어도 열리지 않는다');
  const answer = await ask('정말 칭찬만 받았어?');
  assert.deepEqual(answer.debug.unlocked, ['a_correction', 'a_message_hint']);
  assert.ok(answer.disclosed.includes('a_correction') && answer.disclosed.includes('a_message_hint'), '지적과 흘리는 말을 모두 말한다');
  assert.ok(!answer.disclosed.includes('a_message'));
  game.state = { ...game.state, A: answer.state };
  const message = await runQuestion({ model: fixture, game, roleId: 'A', question: '어제 주고받았다는 메시지 보여 줄 수 있어?', attach: null,
    history: [{ question: '정말 칭찬만 받았어?', reply: answer.reply, attach }] });
  assert.deepEqual(message.debug.unlocked, ['a_message']);
  assert.ok(message.disclosed.includes('a_message'));
});

test('역할 성향: 네 역할 모두 상황별 태도가 있고, 답변 프롬프트에만 들어가며(판정·검증 제외), 지금 상황 칸을 코드가 고른다', async () => {
  const { draftSystem, draftUser, fastPrefix, TEMPER_LABELS, temperNow } = await import('../lib/ai/prompts.mjs');
  const { characters } = await import('../lib/game/data/characters.mjs');
  for (const r of roleIds) {
    const t = roles[r].temper;
    for (const k of Object.keys(TEMPER_LABELS)) assert.ok(typeof t?.[k] === 'string' && t[k].length > 5, `${r} temper.${k}`);
    // 성향은 태도만: 판마다 누구든 맡으므로 사람 이름이나 말투 지시(반말·존댓말·말끝)를 쓰지 않는다
    const text = Object.values(t).join(' ');
    for (const c of Object.values(characters)) assert.ok(!text.includes(c.name), `${r} 성향에 사람 이름 ${c.name}`);
    assert.ok(!/반말|존댓말|말끝|~요|~어\b/.test(text), r + ' 성향에 말투 지시');
  }
  const game = { cast: allCasts[5], victim: '홍정민 강사님', state: initialState() };
  for (const r of roleIds) {
    // 역할 성향 전체는 답변 프롬프트(역할 블록)에, 판정·검증 공통 앞부분에는 없다 (점수에 영향을 주지 않게)
    assert.ok(draftSystem(game, r).includes(roles[r].temper.pressed), r + ' 답변 프롬프트에 성향');
    assert.ok(!fastPrefix(game, r).includes(roles[r].temper.pressed), r + ' 판정 프롬프트에 성향 없음');
  }
  // 지금 상황 칸 고르기: 새로 인정 → cracked, 잡담 → chat, 추궁·반복 → pressed, 털어놓은 뒤 → afterward, 아니면 base
  const t = roles.C.temper;
  const view = (x = {}) => ({ active: [{ id: 'c_lunch', start: true }], fresh: [], hidden: [], revoked: [], ...x });
  assert.equal(temperNow(t, view({ fresh: [{ id: 'c_witness_a' }] }), 'case'), t.cracked);
  assert.equal(temperNow(t, view(), 'chat'), t.chat);
  assert.equal(temperNow(t, view(), 'accuse'), t.pressed);
  assert.equal(temperNow(t, view(), 'case', true), t.pressed);
  assert.equal(temperNow(t, view({ active: [{ id: 'c_lunch', start: true }, { id: 'c_usb_reason' }] }), 'case'), t.afterward);
  assert.equal(temperNow(t, view(), 'case', false, true), t.hiding);
  assert.equal(temperNow(t, view(), 'case'), t.base);
  const user = draftUser({ game, roleId: 'C', view: factView('C', game.state.C), history: [], attachment: null, kind: 'accuse', question: 'q' });
  assert.ok(user.includes('[지금 태도] ' + t.pressed), '답변 가변 부분에 지금 태도 한 줄');
});

test('친구 전제: 한 가지 관계로 말투를 쓰고 플레이어는 호칭 없이 대한다', async () => {
  const { DRAFT_RULES } = await import('../lib/ai/prompts.mjs');
  assert.match(DRAFT_RULES, /플레이어는 너의 친한 친구/);
  assert.match(DRAFT_RULES, /플레이어는 별도 호칭 없이/);
  assert.doesNotMatch(DRAFT_RULES, /앙케이트|존댓말|친한 친구에게|아는 사이에게|처음 보는 사람에게/);
});

test('프롬프트 누설: 범인이 숨긴 행동·동기는 다른 NPC 답변 프롬프트에 없고, 공통 규칙에는 사건 고유 내용이 없다', async () => {
  const { draftSystem, draftUser, DRAFT_RULES, FAST_RULES, JUDGE_RULES, VERIFY_RULES } = await import('../lib/ai/prompts.mjs');
  const { motive, clues, materials, accessLog, caseKeywords, FIXED_VICTIM } = await import('../lib/game/data/case.mjs');
  // NPC가 받는 공통 규칙(답변·판정·검증)은 네 NPC 모두에게 간다. 사건 고유 낱말을 쓰지 않고 목록 이름만 가리킨다.
  // 낱말은 지금 시나리오 데이터에서 뽑는다 (사건이 바뀌어도 그 사건 기준으로 검사). 동기 채점 규칙은 제출 뒤에만 쓰여 제외.
  const caseWords = [...clues.map(c => c.title), ...Object.values(materials).map(m => m.title), accessLog.title, ...caseKeywords, FIXED_VICTIM];
  assert.ok(caseWords.length > 10, '검사할 낱말이 실제로 있다');
  for (const word of caseWords) {
    assert.ok(!(DRAFT_RULES + FAST_RULES + JUDGE_RULES + VERIFY_RULES).includes(word), '공통 규칙에 사건 고유 낱말: ' + word);
  }
  for (const cast of allCasts.slice(0, 4)) {
    const game = { cast, victim: '곽도현', state: initialState() };
    const vars = templateVars(game);
    // 범인이 숨긴 것: D의 잠긴 사실 내용·숨김 설명, 범행 동기 (공개 단서 카드는 누구나 볼 수 있어 제외)
    const secrets = [
      ...roles.D.facts.filter(f => !f.start).flatMap(f => [f.say, f.hint].filter(Boolean)),
      motive
    ].map(s => fill(s, vars).replace(/\s*\([^()]*\)/g, '').slice(0, 20));
    for (const r of ['A', 'B', 'C']) {
      const text = draftSystem(game, r) + draftUser({ game, view: factView(r, game.state[r]), history: [], attachment: null, kind: 'case', question: 'q' });
      for (const s of secrets) assert.ok(!text.includes(s), `${r} 답변 프롬프트에 범인 비밀: ${s}`);
    }
  }
});

test('구조화 출력: NPC 단위로 고정된 공통 스키마, 목록 밖 증언 ID는 거부', async () => {
  const { checkSchema } = await import('../lib/ai/llm.mjs');
  const { fastSchema } = await import('../lib/ai/prompts.mjs');
  const schema = fastSchema('B');
  assert.equal(fastSchema('B'), schema, '같은 NPC면 같은 스키마 (질문마다 바뀌지 않음)');
  const wrap = assessment => ({ result: { task: 'judge', status: 'single', assessment } });
  const ok = JUDGED('case', { target: 'b_witness' }).assessment;
  assert.ok(checkSchema(wrap(ok), schema));
  assert.ok(checkSchema({ result: { task: 'judge', status: 'multiple' } }, schema));
  assert.ok(!checkSchema({ result: { task: 'judge', status: 'single' } }, schema));
  assert.ok(!checkSchema(wrap({ ...ok, relevantFacts: ['c_lunch'] }), schema));
  assert.ok(checkSchema(wrap({ ...ok, target: 'b_study' }), schema), '전체 ID 고정 (고를 수 있는지는 코드가 확인)');
  assert.ok(!checkSchema(wrap({ ...ok, target: 'd_stage1_a' }), schema), '다른 NPC의 사실 ID');
  assert.deepEqual(Object.keys(schema.properties.result.anyOf[0].properties.assessment.properties), [
    'reason', 'kind', 'repeat', 'target', 'relevantFacts'
  ]);
  assert.ok(checkSchema({ result: { task: 'verify', reason: '통과', pass: true, disclosed: ['b_submit'] } }, schema), '검증 갈래');
});

test('캐시 친화 배치: 판정·검증의 앞부분과 스키마가 같고 게임·NPC 동안 바뀌지 않으며, 가변 부분은 대화 기록부터', async () => {
  const requests = [];
  const model = async (task, req) => {
    requests.push({ task, ...req });
    const value = task === 'judge' ? JUDGED('case', { target: 'b_source' })
      : task === 'draft' ? { reply: '소스 파일을 열어 봤어요.', emotion: '기본' } : { result: { task: 'verify', reason: '통과', pass: true, disclosed: [] } };
    return { value, metric: {} };
  };
  const game = { id: 'g-1', cast: allCasts[0], victim: '곽도현', state: initialState() };
  const history = [];
  for (const q of ['이 기록 보세요', '그다음엔요?']) {
    const r = await runQuestion({ model, game, roleId: 'B', question: q, attach: { type: 'clue', id: 'source', title: '소스 열람 기록' }, history });
    game.state = { ...game.state, B: r.state };
    history.push({ question: q, reply: r.reply, attach: null });
  }
  const fast = requests.filter(r => r.task !== 'draft');
  assert.deepEqual(fast.map(r => r.task), ['judge', 'verify', 'judge', 'verify']);
  // 1) 판정·검증·두 번째 판정 모두 system 전체가 같고 스키마 객체도 같다 (할 작업은 user 맨 끝에서 고른다)
  assert.ok(fast.every(r => r.system.join('\n') === fast[0].system.join('\n')), '판정·검증 system 전체 동일');
  assert.ok(fast.every(r => r.schema === fast[0].schema), '스키마 동일');
  assert.equal(new Set(requests.map(r => r.cacheKey)).size, 1, '같은 게임은 같은 캐시 키');
  // 1-0) 캐시 키는 게임 단위: 같은 게임의 다른 NPC 도 같은 키(전역 규칙 캐시를 같은 서버에서 같이 쓰도록), 다른 게임은 다른 키
  const { cacheKeyOf } = await import('../lib/ai/pipeline.mjs');
  const before = requests.length;
  await runQuestion({ model, game, roleId: 'C', question: '이 기록 보세요', attach: { type: 'clue', id: 'source', title: '소스 열람 기록' }, history: [] });
  assert.equal(new Set(requests.map(r => r.cacheKey)).size, 1, '같은 게임의 다른 NPC 도 같은 캐시 키');
  assert.ok(requests.length > before);
  assert.notEqual(cacheKeyOf(game), cacheKeyOf({ ...game, id: 'g-2' }), '다른 게임은 다른 키');
  assert.ok(!cacheKeyOf(game).includes(game.id), '게임 ID 원문은 보내지 않는다');
  // 1-1) 정적 → 동적: 맨 앞은 모든 게임·NPC 공통 규칙(T0), 그다음 게임·NPC 자료(T2)
  const P = await import('../lib/ai/prompts.mjs');
  assert.equal(fast[0].system[0], P.FAST_RULES, '빠른 모델 맨 앞은 전역 고정 규칙');
  assert.ok(fast.filter(r => r.task === 'judge').every(r => r.user.endsWith(P.JUDGE_TASK)), '판정 작업 선택은 user 맨 끝');
  assert.ok(fast.filter(r => r.task === 'verify').every(r => r.user.endsWith(P.VERIFY_TASK)), '검증 작업 선택은 user 맨 끝');
  // 2) 게임 자료에는 상태가 없다 (해금 후에도 같음), 사실은 전부 고정 순서로
  assert.ok(availableFacts('B', game.cast._alibi ?? 'A').every(f => fast[0].system[1].includes(`(${f.id})`)));
  assert.ok(!/해금 가능|이미 털어놓음|앞 단계 미충족/.test(fast[0].system[1]), '게임 자료(T2)에 진행 상태 없음');
  // 3) 가변 부분은 대화 기록이 맨 앞이고, 다음 질문의 기록은 앞 질문 기록 뒤에 붙기만 한다
  const drafts = requests.filter(r => r.task === 'draft');
  assert.equal(drafts[0].system, drafts[1].system, '초안 system 고정');
  assert.ok(fast[2].user.startsWith('[대화 기록'), '판정 가변 부분은 대화 기록부터');
  const line1 = fast[2].user.split('\n')[1];
  assert.match(line1, /이 기록 보세요/);
  // 4) 키·시각 같은 바뀌는 값이 앞부분에 없다
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(fast[0].system.join('')));
  // 5) 초안: system 은 전역 규칙(T0) → 캐릭터(T1) → 역할(T2), user 는 기록(T3) → 진행 상태(T4) → 이번 질문(T5)
  const ds = drafts[0].system;
  assert.ok(ds.startsWith(P.DRAFT_RULES), '초안 맨 앞은 전역 고정 규칙');
  assert.ok(ds.indexOf('[캐릭터:') < ds.indexOf('[역할]'), '캐릭터 → 역할');
  const du = drafts[1].user;
  const at = s => du.indexOf(s);
  assert.ok(at('[대화 기록') === 0 && at('[대화 기록') < at('[이번 답변에 사용할 증언]'), '기록이 맨 앞');
  assert.ok(at('[철회한 증언 ID]') < at('[이번 질문에 새로 인정할 것'), '해금 때만 바뀌는 상태가 질문마다 바뀌는 것보다 앞');
  assert.ok(at('[이번 질문에 새로 인정할 것') < at('[질문 (데이터)]'), '질문이 상태보다 뒤');
});

test('동기 채점: 규칙과 기준 동기는 system(정적), 답안만 user(동적)', async () => {
  const { gradeMotive } = await import('../lib/ai/pipeline.mjs');
  const P = await import('../lib/ai/prompts.mjs');
  const seen = [];
  const model = async (task, req) => { seen.push(req); return { value: { match: true }, metric: {} }; };
  await gradeMotive({ model, reference: '기준', answer: '답안 하나' });
  await gradeMotive({ model, reference: '기준', answer: '다른 답안' });
  assert.deepEqual(seen[0].system, seen[1].system);
  assert.equal(seen[0].system[0], P.MOTIVE_RULES);
  assert.ok(!seen[0].system.join('').includes('답안 하나'));
  assert.ok(seen[0].user.includes('답안 하나') && !seen[0].user.includes('기준'));
});

test('속마음 힌트: 단서 이름·사실 내용·증거 위치·인물·정답 확인·점수가 들어가지 않는다', async () => {
  const { hints, thoughts } = await import('../lib/game/data/thoughts.mjs');
  const { characters } = await import('../lib/game/data/characters.mjs');
  const { clues, caseKeywords } = await import('../lib/game/data/case.mjs');
  const victimNames = victims;
  const people = [...Object.values(characters).map(c => c.name), ...victimNames];
  const givenNames = people.map(n => givenName(n)).filter(n => n.length >= 2);
  const clueWords = clues.flatMap(c => fill(c.title, { victim: '곽도현' }).split(/[\s()]+/)).filter(w => w.length >= 2 && !/^\d/.test(w));
  // 사실 문장에만 나오는 사건 고유어 (장소·물건·행동)
  const factWords = ['수신기', '휴지통', '빌드', '케이블', '룰렛', '소스', '본체', '키보드', '정수기', '자판기', '영수증', '기록지', '충전', '대화방', '시연', '복도', '강사', '교실', '모니터', '실행 파일', '보조배터리'];
  const confirm = ['맞다', '맞아', '맞는', '가깝', '가까', '정답', '방향', '점수', '근접', '범인', '거의 다', '조금만 더'];
  const banned = [...new Set([...people, ...givenNames, ...clueWords, ...caseKeywords, ...factWords, ...confirm])];
  for (const [key, list] of Object.entries(hints)) {
    assert.ok(list.length >= 3 && list.length <= 4, key + ' 변형 3~4개');
    for (const line of list) {
      for (const w of banned) assert.ok(!line.includes(w), `${key} 힌트에 금지어 "${w}": ${line}`);
      assert.ok(!/\d|[{}()]/.test(line), `${key} 힌트에 숫자·괄호: ${line}`);
    }
  }
  // 모든 속마음: 괄호 없이, 시스템 용어 없이, 상황별 3~4개
  for (const [key, list] of Object.entries(thoughts)) {
    assert.ok(list.length >= 3 && list.length <= 4, key + ' 변형 3~4개');
    for (const line of list) {
      assert.ok(!/[()]/.test(line), key + ' 괄호: ' + line);
      assert.ok(!/오류|서버|횟수 초과|제한|에러|세션|요청|API|AI/.test(line), key + ' 시스템 용어: ' + line);
    }
  }
});

test('반복 실패 힌트: 같은 조건 3회, 힌트는 한 번에 하나, 예전 점수 카운터는 무시', async () => {
  const { lowFlags, updateLows } = await import('../lib/game/game.mjs');
  const unknown = { kind: 'case', conditions: null, hasRelevantFacts: false };
  const blocked = { kind: 'case', conditions: { status: 'blocked', needsMet: false }, hasRelevantFacts: false };
  assert.deepEqual(lowFlags({ ...unknown, kind: 'chat' }), {});
  assert.deepEqual(lowFlags(unknown), { G1: false, G4: false, G3: true });
  assert.deepEqual(lowFlags({ ...unknown, hasRelevantFacts: true }), { G1: false, G4: false, G3: false });

  let { lows, hint } = updateLows({ G1: 2, G4: 2, S2: 3 }, lowFlags(blocked));
  assert.equal(hint, 'G1');
  assert.deepEqual(lows, { G1: 0, G4: 3, G3: 0 });
  ({ lows, hint } = updateLows(lows, lowFlags(blocked)));
  assert.equal(hint, 'G4');
  assert.equal(lows.G4, 0);
  ({ lows } = updateLows(lows, lowFlags({ ...unknown, hasRelevantFacts: true })));
  assert.deepEqual(lows, { G1: 0, G4: 0, G3: 0 });
});

test('캐릭터 시트: 기본 성격은 인물에게, 시나리오 성격은 배정된 역할에 붙는다', async () => {
  const { draftSystem } = await import('../lib/ai/prompts.mjs');
  for (const id of characterIds) {
    const character = characters[id];
    assert.deepEqual(Object.keys(character).sort(), ['address', 'id', 'name', 'personality', 'summary']);
    assert.ok(character.personality.trim());
    assert.equal(characterBlock(id), `[캐릭터: ${character.name}]\n\n[기본 성격]\n${character.personality}`);
  }

  for (const cast of allCasts) {
    const game = { cast, victim: FIXED_VICTIM };
    for (const roleId of roleIds) {
      const system = draftSystem(game, roleId);
      const id = cast[roleId];
      assert.ok(system.includes(characterBlock(id)));
      assert.ok(system.indexOf('[기본 성격]') < system.indexOf('[시나리오 성격]'));
      for (const attitude of Object.values(roles[roleId].temper)) assert.ok(system.includes(attitude));
      for (const otherId of characterIds.filter(otherId => otherId !== id)) {
        assert.ok(!system.includes(characters[otherId].personality));
      }
    }
  }
});

test('해금 근거: 본인 발언을 내밀어도 본인 사실은 풀리지 않는다 (needs 의 cite: 는 모두 다른 역할의 사실)', () => {
  const citesIn = n => n == null ? [] : typeof n === 'string' ? [n] : Array.isArray(n) ? n.flatMap(citesIn) : [...citesIn(n.all), ...citesIn(n.any)];
  for (const r of roleIds) {
    const own = new Set(roles[r].facts.map(f => 'cite:' + f.id));
    for (const f of roles[r].facts) for (const c of citesIn(f.needs).filter(x => x.startsWith('cite:'))) {
      assert.ok(!own.has(c), `${f.id} 의 근거 ${c} 가 같은 역할의 사실이다`);
    }
  }
});

test('출입기록: 48개 배정 모두 이름·갈래가 맞고, 기록 줄은 심부름 목격·불씨 1단계만 열며 범인 확정(M03)·동기(M04)는 열지 않는다', async () => {
  const { attachEvidence } = await import('../lib/game/game.mjs');
  for (const cast of allCasts) for (const branch of ALIBIS) {
    const c = { ...cast, _alibi: branch };
    const vars = templateVars({ cast: c, victim: FIXED_VICTIM });
    const view = accessLogView(branch, vars, fill);
    const entries = view.rows.filter(r => r.kind === '입실' && r.name !== FIXED_VICTIM);
    assert.deepEqual(entries.map(r => r.name), branch === 'A' ? [vars.D, vars.C] : [vars.C, vars.D]);
    assert.ok(!view.rows.some(r => [vars.A, vars.B].includes(r.name)), '자랑·초조는 강의실에 들어오지 않았다');
    for (const r of view.rows) assert.ok(!/\{|\}/.test(r.text), r.text);
  }
  const rowId = (branch, who) => 'accesslog:' + accessLog.rows[branch].find(r => r.who === who && r.kind === '입실').no;
  for (const branch of ALIBIS) {
    const b = branch.toLowerCase();
    const cast = { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh', _alibi: branch };
    const game = { cast, victim: FIXED_VICTIM, state: initialState(branch), cluesFound: ['accesslog'] };
    const rec = who => ({ type: 'record', id: rowId(branch, who), who, title: '출입기록', detail: '출입기록' });
    assert.deepEqual(attachEvidence(rec('C')), ['log:C']);
    const turns = [];
    const ask = async (roleId, question, attach) => {
      const history = turns.filter(t => t.role === roleId);
      const r = await runQuestion({ model: fixture, game, roleId, question, attach, history, remaining: 20 });
      game.state = { ...game.state, [roleId]: r.state };
      turns.push({ role: roleId, question, reply: r.reply, attach });
      return r;
    };
    // 심부름: 1시 18분 입실 기록만으로 USB를 찾으러 갔던 일과 목격을 털어놓는다
    assert.ok((await ask('C', '1시 18분에 강의실 왜 들어갔어요?', rec('C'))).disclosed.includes('c_witness_' + b));
    // 불씨: 자기 입실 기록은 1단계만 흔든다. 강사님 자리(M02)·PowerBank(M03)는 그대로 잠겨 있다
    if (branch === 'B') {
      const early = await ask('D', '이 시간에 들어왔네요?', rec('D'));
      assert.ok(!early.disclosed.includes('d_stage1_b'), 'B는 저장 기록을 먼저 봐야 한다');
      await ask('D', '포폴 저장 기록 보여 줄 수 있어요?');
    }
    const d = await ask('D', '이 시간에 들어왔으니 그전에 자리를 비운 거죠?', rec('D'));
    assert.ok(d.disclosed.includes('d_stage1_' + b), 'M01-' + branch);
    for (const id of ['d_stage2_' + b, 'd_stage3_' + b, 'd_motive_' + b]) assert.ok(!game.state.D.unlocked.includes(id), id);
    // 다른 사람의 입실 줄은 불씨의 거짓말을 깨지 않는다
    const other = { cast, victim: FIXED_VICTIM, state: initialState(branch), cluesFound: ['accesslog'] };
    const r = await runQuestion({ model: fixture, game: other, roleId: 'D', question: '이 기록은요?', attach: rec('C'), history: [], remaining: 20 });
    assert.ok(!r.disclosed.some(id => id.startsWith('d_stage')), r.disclosed.join());
  }
});
