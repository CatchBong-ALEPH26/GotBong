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
  newCasting, initialState, applyJudgement, dialogueVars, factView, publicCase, templateVars, roleOf, shuffle, lowFlags, progressOf
} from '../lib/game/game.mjs';
import { runQuestion } from '../lib/ai/pipeline.mjs';
import { fixture } from '../lib/ai/llm.mjs';
import { characterAddress, characterIds, characters } from '../lib/game/data/characters.mjs';
import { roles, roleIds } from '../lib/game/data/case.mjs';
import { ALIBIS, FIXED_VICTIM, availableFacts, getMaterial, scoreGrade, accessLog, accessLogView } from '../lib/game/data/ransomware.mjs';
import { victims } from '../lib/game/data/victims.mjs';
import { characterBlock, draftSystem } from '../lib/ai/prompts.mjs';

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
    assert.ok(truth.includes(josa(vars.A, '은/는') + ' 오후 3시 멘토링'));
    assert.ok(truth.includes('멍하니 있던 ' + josa(vars.D, '을/를') + ' 봤고'));
    assert.ok(vars.branchTruth.startsWith(josa(vars.D, '은/는') + ' '));
    assert.equal(truth.includes('포폴을 고친다'), cast._alibi === 'B', '진상은 이 게임의 갈래만 설명');
    assert.ok(!placeholder.test(motiveText(game)));
    assert.deepEqual(revealCast(game).filter(c => c.culprit).map(c => c.npc), [cast.D]);
    for (const r of roleIds) {
      const spoken = dialogueVars(game, cast[r]);
      const ownSays = new Set(roleIds.flatMap(id => availableFacts(id, cast._alibi).map(f => fill(f.say, spoken))));
      const otherSays = roleIds.flatMap(id => roles[id].facts.filter(f => f.branch && f.branch !== cast._alibi).map(f => fill(f.say, spoken))).filter(say => !ownSays.has(say));
      assert.ok(otherSays.length >= 5, '다른 갈래에만 있는 사실이 실제로 검사된다');
      let prompt;
      const capture = async (task, input) => {
        prompt = input.system + input.user;
        return fixture(task, input);
      };
      await runQuestion({ model: capture, game, roleId: r, question: '어디 있었어?', history: [] });
      const text = prompt;
      if (r === 'C') assert.ok(text.includes('1시부터 ' + josa(spoken.A, '과/와') + ' 식당에서 밥을 먹었다.'));
      for (const say of otherSays) assert.ok(!text.includes(say), `${cast._alibi} 갈래 ${r} 프롬프트에 다른 갈래 사실: ${say.slice(0, 30)}`);
    }
  }
});

test('호칭은 화자와 상대에 따라 적용하고 호칭의 끝 글자로 조사를 고른다', () => {
  const game = { cast: { A: 'hwangyc', B: 'kim', C: 'won', D: 'hwanggh' }, victim: '곽도현' };
  assert.deepEqual(dialogueVars(game, 'hwanggh').A, '윤찬 형님');
  assert.equal(josa(characterAddress('hwanggh', 'kim'), '과/와'), '봉경 씨와');
  assert.equal(josa(characterAddress('hwanggh', 'won'), '과/와'), '원 형님과');
  assert.equal(josa(characterAddress('kim', 'won'), '이/가'), '원 님이');
  assert.equal(characterAddress('won', 'hwangyc'), '윤찬 님');
  assert.equal(characterAddress('hwangyc', 'hwanggh'), '건희 씨');
  assert.equal(characterAddress('hwangyc', 'won'), '원 님');
  assert.equal(characterAddress('hwangyc', 'hwangyc'), '윤찬');
  for (const roleId of roleIds) {
    const system = draftSystem(game, roleId);
    assert.match(system, /\[호칭\]/);
    assert.match(system, /강사님이라는 직함/);
    assert.match(system, /자신을 3인칭으로 지칭하지 않는다/);
    assert.ok(!system.includes(characters[game.cast[roleId]].name + ' → '));
  }
});

test('모순은 순서 없이 인정하고, 한 턴에 여러 사실과 누적 증거를 처리한다', () => {
  const before = initialState('A').D;
  assert.deepEqual([...before.unlocked].sort(), availableFacts('D', 'A').filter(f => f.start).map(f => f.id).sort());
  const saved = applyJudgement('D', before, [], { evidence: ['clue:shortcut', 'clue:usblog'] }).state;
  const options = ['d_stage2_a', 'd_stage3_a'];
  const result = applyJudgement('D', saved, options, { evidence: ['cite:c_witness_a'] });
  assert.deepEqual(result.newly, options);
  assert.ok(!result.state.unlocked.includes('d_stage1_a'));
  assert.ok(factView('D', result.state, result.newly).revoked.some(f => f.id === 'd_alibi_a'));
  assert.deepEqual(applyJudgement('D', result.state, options).newly, []);
  for (const branch of ALIBIS) {
    const suffix = branch.toLowerCase();
    const proof = ['clue:shortcut', 'clue:usblog', 'cite:c_witness_' + suffix];
    const crime = 'd_stage3_' + suffix;
    for (const missing of proof) {
      const evidence = [...proof.filter(id => id !== missing), 'clue:powerbank'];
      assert.deepEqual(applyJudgement('D', initialState(branch).D, crime, { evidence }).newly, [], missing);
    }
    assert.deepEqual(applyJudgement('D', initialState(branch).D, crime, { evidence: proof }).newly, [crime]);
  }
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
  has(a1, branch === 'A' ? 'a_lunch_self_a' : 'a_lunch_b');
  const otherLunch = await ask('A', vars.D + (branch === 'A' ? '는 식당에 언제 합류했어요?' : '도 같이 먹었어요?'));
  has(otherLunch, branch === 'A' ? 'a_lunch_a' : 'a_lunch_absence_b');
  assert.ok(a1.reply.includes(vars.C) && !a1.reply.includes(vars.D));
  assert.ok(otherLunch.reply.includes(vars.D) && !otherLunch.reply.includes(vars.C));
  assert.equal(a1.material, null, '장소 질문만으로 영수증까지 받지 않는다');
  const receipt = await ask('A', '영수증 보여 줄 수 있어요?');
  has(receipt, 'a_receipt_' + b);
  assert.equal(receipt.material?.id, 'receipt', '영수증을 요청하면 자료를 받는다');
  if (branch === 'A') {
    const alibi = await ask('D', '1시쯤 어디 있었어요?');
    has(alibi, 'd_alibi_a');
    assert.match(alibi.reply, /1시쯤/);
    assert.ok(alibi.reply.includes(vars.A) && alibi.reply.includes(vars.C));
    assert.doesNotMatch(alibi.reply, /처음부터/);
    has(await ask('D', '이 말은 어떻게 설명하실 거예요?', cite(otherLunch)), 'd_stage1_a', 'M01-A');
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
    has(await ask('D', '저장 기록 사이에 자리 비웠던 거 맞죠?', cite(b2)), 'd_stage1_b', 'M01-B');
    const c1 = await ask('C', '이 기록 보면 USB 찾으러 갔던 거죠?', clue('usblog'));
    has(c1, 'c_witness_b');
    assert.ok(!c1.reply.includes(josa(vars.D, '과/와') + ' 마주쳤'), 'B 갈래 목격자는 얼굴을 모른다');
    // 뒷모습 목격 + 나머지 세 명의 알리바이가 모두 있어야 2단계가 깨진다
    const d2 = await ask('D', '이 사람이 본 뒷모습은요?', cite(c1));
    assert.ok(!d2.facts.includes('d_stage2_b'), '알리바이 없이 뒷모습만으로는 깨지지 않는다');
    await ask('D', '이 사람들은 식당에 있었어요.', cite(a1));
    has(await ask('D', '이 사람은 자습실에 있었어요.', cite(b1)), 'd_stage2_b', 'M02');
  }
  const d3a = await ask('D', '이 기록은요?', clue('usblog'));
  assert.ok(!d3a.facts.includes('d_stage3_' + b), '바로가기 속성 없이 3단계는 깨지지 않는다');
  has(await ask('D', '이 바로가기는요?', clue('shortcut')), 'd_stage3_' + b, 'M03');
  const a2 = await ask('A', '멘토링 이야기 좀 해 주세요.');
  has(a2, 'a_correction', '멘토링 지적 인정');
  assert.ok(!a2.facts.includes('a_message'), '지적을 인정한 답에서는 메시지 존재만 흘리고 메시지는 아직 열리지 않는다');
  has(await ask('A', '어제 주고받았다는 메시지 보여 줄 수 있어?'), 'a_message', '푸념 메시지 획득');
  game.cluesFound.push('message');
  has(await ask('D', '', clue('message')), 'd_motive_' + b, '푸념 메시지만 내밀어 M04');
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

test('대사에 시트 항목명을 쓰면 추가 모델 호출 없이 대체한다', async () => {
  const cast = { ...allCasts[0], _alibi: 'A' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('A') };
  const calls = [];
  const model = async task => {
    calls.push(task);
    return { value: { status: 'single', reply: '기본 성격: 식당에 있었어요.', emotion: '기본', disclosed: [] }, metric: {} };
  };
  const answer = await runQuestion({ model, game, roleId: 'A', question: '어디 계셨어요?', history: [] });
  assert.deepEqual(calls, ['draft']);
  assert.ok(answer.debug.fallback);
  assert.doesNotMatch(answer.reply, /기본 성격/);
});


test('B 갈래 현장 인정: 뒷모습 목격 + 식당(증언 또는 영수증) + 자습실 기록', () => {
  const D0 = initialState('B').D;
  const base = ['cite:c_witness_b', 'cite:b_studylog'];
  const withLog = { ...D0, unlocked: [...D0.unlocked, 'd_savelog_b', 'd_stage1_b'] };
  for (const lunch of ['cite:a_lunch_b', 'cite:a_receipt_b']) {
    assert.deepEqual(applyJudgement('D', { ...withLog, evidence: [...base, lunch] }, 'd_stage2_b').newly, ['d_stage2_b'], lunch);
  }
  assert.deepEqual(applyJudgement('D', { ...withLog, evidence: base }, 'd_stage2_b').newly, [], '식당 알리바이 근거 없이 불가');
  assert.deepEqual(applyJudgement('D', { ...D0, evidence: [...base, 'cite:a_receipt_b'] }, 'd_stage2_b').newly, ['d_stage2_b'], '점심 알리바이 인정과 독립적');
});

test('B 갈래 2단계 대안: 뒷모습 목격 + PowerBank 카드 + USB 접속 기록 (봉경 결정 2026-11-30)', () => {
  const D0 = initialState('B').D;
  const withLog = { ...D0, unlocked: [...D0.unlocked, 'd_savelog_b', 'd_stage1_b'] };
  const alt = ['cite:c_witness_b', 'clue:powerbank', 'clue:usblog'];
  assert.deepEqual(applyJudgement('D', { ...withLog, evidence: alt }, 'd_stage2_b').newly, ['d_stage2_b'], '알리바이 없이 대안 경로');
  for (const drop of alt) {
    const ev = alt.filter(a => a !== drop);
    assert.deepEqual(applyJudgement('D', { ...withLog, evidence: ev }, 'd_stage2_b').newly, [], drop + ' 없이 불가');
  }
  assert.deepEqual(applyJudgement('D', { ...withLog, evidence: ['cite:c_witness_b', 'clue:powerbank', 'cite:b_studylog'] }, 'd_stage2_b').newly, [], '두 경로를 반씩 섞으면 불가');
  assert.deepEqual(applyJudgement('D', { ...D0, evidence: alt }, 'd_stage2_b').newly, ['d_stage2_b'], '점심 알리바이 인정과 독립적');
  // 3단계는 A 갈래처럼 바로가기 속성 + USB 접속 기록 + 목격 증언 (알리바이 증거를 다시 요구하지 않음)
  const s2 = { ...withLog, unlocked: [...withLog.unlocked, 'd_stage2_b'], evidence: alt };
  assert.deepEqual(applyJudgement('D', s2, 'd_stage3_b').newly, [], '바로가기 속성 없이 3단계 불가');
  assert.deepEqual(applyJudgement('D', { ...s2, evidence: [...alt, 'clue:shortcut'] }, 'd_stage3_b').newly, ['d_stage3_b']);
  // A 갈래 조건은 그대로
  const A0 = initialState('A').D;
  assert.deepEqual(applyJudgement('D', { ...A0, unlocked: [...A0.unlocked, 'd_stage1_a'], evidence: ['cite:c_witness_a'] }, 'd_stage2_a').newly, ['d_stage2_a']);
});

test('B 갈래 대안 경로: 외장하드를 따지며 목격·카드·접속 기록을 함께 내밀면 2단계, 바로가기를 더하면 3단계 (Fixture)', async () => {
  const cast = { ...allCasts[0], _alibi: 'B' };
  const state = initialState('B');
  state.D = { ...state.D, unlocked: [...state.D.unlocked, 'd_savelog_b', 'd_stage1_b'] };
  const game = { cast, victim: FIXED_VICTIM, state };
  const witness = { type: 'turn', id: 't1', npc: 'x', reply: '뒷모습을 봤어요.', facts: ['c_witness_b'] };
  const clue = id => ({ type: 'clue', id, title: id });
  const s2 = await runQuestion({ model: fixture, game, roleId: 'D', question: '이 사람이 본 장치가 네 PowerBank잖아?',
    attach: [witness, clue('powerbank'), clue('usblog')], history: [] });
  assert.equal(s2.status, 'answered');
  assert.ok(s2.disclosed.includes('d_stage2_b'), s2.disclosed.join());
  game.state = { ...game.state, D: s2.state };
  const s3 = await runQuestion({ model: fixture, game, roleId: 'D', question: '이 바로가기는요?', attach: clue('shortcut'), history: [] });
  assert.ok(s3.disclosed.includes('d_stage3_b'), s3.disclosed.join());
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
  // 메시지는 신청표 없이 얻을 수 있지만 지적을 먼저 인정해야 열린다.
  assert.deepEqual(applyJudgement('A', game.A, 'a_message', { evidence: ['clue:mentoring'] }).newly, []);
  const a = applyJudgement('A', game.A, 'a_correction');
  assert.deepEqual(a.newly, ['a_correction', 'a_message_hint'], '지적을 인정하면 메시지를 주고받았다는 말도 함께 흘린다');
  assert.deepEqual(applyJudgement('A', a.state, 'a_message').newly, ['a_message']);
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

test('D에게 제시한 증거를 다루는 질문에 검사 모델을 호출한다', async () => {
  const cast = { ...allCasts[0], _alibi: 'A' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('A') };
  const evidence = { type: 'turn', id: 'witness', npc: cast.C, reply: '강사님 자리에서 봤어.', facts: ['c_witness_a'] };
  async function ask(roleId, question, attach, remaining = 20) {
    const calls = [];
    const model = async (task, req) => {
      calls.push(task);
      return fixture(task, req);
    };
    const answer = await runQuestion({ model, game, roleId, question, attach, history: [], remaining });
    return { calls, answer };
  }

  const bare = await ask('D', '심부름이 강사님 자리에서 널 봤대.');
  assert.deepEqual(bare.calls, ['draft']);
  assert.deepEqual(bare.answer.debug.unlocked, []);
  const innocent = await ask('C', 'USB 찾으러 돌아갔어요?', { type: 'clue', id: 'usblog', title: 'USB 기록' });
  assert.deepEqual(innocent.calls, ['draft']);
  assert.ok(innocent.answer.disclosed.includes('c_witness_a'));
  const challenge = await ask('D', '강사님 자리에서 목격됐던 거야?', evidence);
  assert.deepEqual(challenge.calls, ['judge', 'draft']);
  assert.ok(challenge.answer.disclosed.includes('d_stage2_a'));
  assert.ok(!challenge.answer.state.unlocked.includes('d_stage3_a'));
  const both = await ask('D', '강사님 자리에 가서 외장하드를 꽂고 가짜 크롬 바로가기를 만든 거야?', [
    evidence, { type: 'clue', id: 'usblog' }, { type: 'clue', id: 'shortcut' }
  ]);
  assert.deepEqual(both.calls, ['judge', 'draft']);
  assert.deepEqual(both.answer.disclosed, ['d_stage2_a', 'd_stage3_a']);
  assert.ok(!both.answer.state.unlocked.includes('d_stage1_a'));
  const only = await ask('D', '', evidence, 0);
  assert.deepEqual(only.calls, ['draft']);
  assert.equal(only.answer.count, 0);
  assert.ok(only.answer.disclosed.includes('d_stage2_a'));
  assert.deepEqual((await ask('D', '어디에 있었어?', null, 0)).calls, []);

  const message = { type: 'clue', id: 'message' };
  for (const branch of ALIBIS) {
    const branchGame = { ...game, cast: { ...cast, _alibi: branch }, state: initialState(branch) };
    const motiveId = 'd_motive_' + branch.toLowerCase();
    const model = (task, request) => {
      if (task === 'judge') {
        assert.match(request.user, /푸념 메시지를 내밀며 무슨 일이 있었는지 묻거나, 메시지 내용을 복수와 연결해 물으면 동기 자백을 허용한다\./);
      }
      return fixture(task, request);
    };
    for (const question of ['어제 무슨 일이 있었던 거야?', '이 메시지에 나온 일 때문에 강사님한테 복수한 거야?']) {
      const input = { model, game: branchGame, roleId: 'D', question, history: [] };
      assert.deepEqual((await runQuestion({ ...input, attach: message })).disclosed, [motiveId]);
      assert.ok(!(await runQuestion(input)).disclosed.includes(motiveId));
    }
  }
});

test('D는 자백 조건이 충족되면 필요한 인정이 빠진 초안을 시나리오 진술로 대체한다', async () => {
  const cast = { ...allCasts[0], _alibi: 'A' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('A') };
  game.state.D.unlocked.push('d_stage1_a');
  const evidence = { type: 'turn', id: 'witness', npc: cast.C, reply: '강사님 자리에서 봤어.', facts: ['c_witness_a'] };
  const model = async (_task, request) => {
    assert.deepEqual(request.user.split('\n\n').map(part => part.split('\n')[0]), ['[질문]', '[증거]']);
    assert.match(request.user, /cite:c_witness_a/);
    assert.doesNotMatch(request.user, /레퍼런스|가짜 크롬|앞의 일을 복수/);
    assert.match(request.system.join('\n'), /\[이번에 반드시 인정할 진술\]/);
    return { value: { status: 'single', kind: 'case', reply: '아무것도 몰라.', emotion: '기본', disclosed: [] }, metric: {} };
  };
  const result = await runQuestion({ model, game, roleId: 'D', question: '', attach: evidence, history: [] });
  assert.ok(result.debug.fallback);
  assert.deepEqual(result.disclosed, ['d_stage2_a']);
  assert.match(result.reply, /장치를 꽂았다/);
});

test('프롬프트는 인물별 기억·현재 장면·증거를 함께 주고 다른 갈래의 정보를 배제한다', async () => {
  const cast = { ...allCasts[0], _alibi: 'B' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('B') };
  const model = async (task, request) => {
    assert.equal(task, 'draft');
    assert.match(request.user, /오후 2시 5분쯤/);
    assert.match(request.user, /뒷모습을 봤다\. 누군지는 모른다/);
    assert.doesNotMatch(request.user, /그때 누가 범행했|기록 \{C\}|마주쳤다/);
    assert.match(request.user, /오후 1시 18분 출입/);
    return fixture(task, request);
  };
  await runQuestion({ model, game, roleId: 'C', question: '누가 강사님 자리에 있었어?', history: [],
    attach: { type: 'record', id: 'accesslog:002', who: 'C', title: '출입기록', detail: '오후 1시 18분 출입' } });
});

test('무고한 NPC는 첨부와 무관하게 직접 겪은 일을 사실대로 말한다', async () => {
  const cast = { ...allCasts[0], _alibi: 'B' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('B') };
  const clue = id => ({ type: 'clue', id, title: id });
  const evidence = [clue('usb'), clue('usblog')];
  const query = 'USB가 왜 비었어요?';
  const ask = attach => runQuestion({ model: fixture, game, roleId: 'C', question: query, attach, history: [] });
  const bare = await ask(null);
  const shown = await ask(evidence);
  assert.ok(bare.disclosed.includes('c_usb_reason'));
  assert.ok(shown.disclosed.includes('c_usb_reason'));
  assert.equal(shown.count, 1);
  assert.deepEqual(shown.state.evidence, ['clue:usb', 'clue:usblog']);
  assert.equal(shown.debug.calls.length, 1);
});

test('멘토링에서 지적받은 사실은 답하고, 푸념 메시지 카드는 시나리오에 맞춰 보여 준다', async () => {
  const cast = allCasts.find(entry => entry.A === 'hwangyc');
  const game = { cast: { ...cast, _alibi: 'A' }, victim: FIXED_VICTIM, state: initialState('A') };
  const ask = question => runQuestion({ model: fixture, game, roleId: 'A', question, history: [] });
  const answer = await ask('정말 칭찬만 받았어?');
  assert.ok(answer.disclosed.includes('a_correction'));
  assert.ok(answer.disclosed.includes('a_message_hint'));
  assert.match(answer.reply, /메시지도 좀 주고받았어요/);
  assert.ok(!answer.disclosed.includes('a_message'));
  game.state.A = answer.state;
  assert.ok(!(await ask('정말 칭찬만 받았어?')).disclosed.includes('a_message_hint'));
  assert.ok((await ask('멘토링 끝나고 주고받은 메시지 보여 줘.')).disclosed.includes('a_message'));
});

test('역할의 상황별 성격은 대화 AI에 전달하고 증거 검사에는 전달하지 않는다', async () => {
  const { draftSystem, INSPECTION_RULES } = await import('../lib/ai/prompts.mjs');
  const game = { cast: allCombos[0], victim: FIXED_VICTIM };
  for (const role of roleIds) {
    const prompt = draftSystem(game, role);
    assert.match(prompt, /플레이어는 너의 친한 친구/);
    assert.match(prompt, /플레이어를 별도 호칭으로 부르지 않는다/);
    for (const temper of Object.values(roles[role].temper)) {
      assert.ok(prompt.includes(temper));
      assert.ok(!INSPECTION_RULES.includes(temper));
    }
  }
});


test('자백 전에는 D의 실제 범행과 동기를 대사 생성 입력에 넣지 않는다', async () => {
  for (const cast of allCombos) {
    const game = { cast, victim: FIXED_VICTIM, state: initialState(cast._alibi) };
    const model = (task, request) => {
      assert.doesNotMatch(request.system + request.user, /가짜 크롬 바로가기로 사건을|강사님도 당해 보라고 복수/);
      return fixture(task, request);
    };
    for (const roleId of roleIds) {
      await runQuestion({ model, game, roleId, question: '너가 한 일 다 말해.', history: [] });
    }
  }
});

test('구조화 출력은 이번 NPC에게 허용한 진술과 검사 대상 ID만 받는다', async () => {
  const { checkSchema } = await import('../lib/ai/llm.mjs');
  const { dialogueSchema, inspectionSchema } = await import('../lib/ai/prompts.mjs');
  const schema = dialogueSchema([{ id: 'b_witness' }]);
  const answer = { status: 'single', kind: 'case', reply: '봤어요.', emotion: '기본', directAccusation: false, disclosed: ['b_witness'] };
  assert.ok(checkSchema(answer, schema));
  assert.ok(!checkSchema({ ...answer, disclosed: ['d_stage3_a'] }, schema));
  const judge = inspectionSchema([{ id: 'd_stage2_a' }], [{ id: 'cite:c_witness_a' }]);
  const result = { status: 'single', kind: 'accuse', findings: [{ fact: 'd_stage2_a', evidence: ['cite:c_witness_a'] }] };
  assert.ok(checkSchema(result, judge));
  assert.ok(!checkSchema({ ...result, findings: [{ ...result.findings[0], fact: 'd_stage3_a' }] }, judge));
  assert.ok(!checkSchema({ ...result, findings: [{ ...result.findings[0], evidence: ['clue:shortcut'] }] }, judge));
});

test('첫 추궁에만 가벼운 반응을 지시하고, 덧붙일 내용이 없으면 고정 대사에서 끝낸다', async () => {
  const cast = { ...allCasts[0], _alibi: 'A' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('A') };
  const ask = (question, reaction) => runQuestion({
    game, roleId: 'D', question, history: [],
    model: (task, request) => {
      assert.equal(task, 'draft');
      assert.equal(request.user.includes('첫 지목이므로'), reaction === 'first');
      assert.doesNotMatch(request.user, /이미 말한 고정 대사/);
      return fixture(task, request);
    }
  });

  assert.ok((await ask('너가 범인이지', 'first')).unsupportedAccusation);
  assert.ok(!(await ask('그 장치를 네가 꽂았어?', 'first')).unsupportedAccusation);
  game.tally = { unsupportedAccusations: { [cast.D]: { count: 1 } } };
  const fixed = await ask('너가 범인이지');
  assert.ok(fixed.unsupportedAccusation && fixed.reactionLine);
  assert.equal(fixed.reply, '');
  assert.ok(!(await ask('그 장치를 네가 꽂았어?')).unsupportedAccusation);
  game.state.D.evidence = ['clue:shortcut', 'clue:usblog', 'cite:c_witness_a'];
  assert.ok(!(await ask('너가 범인이지')).unsupportedAccusation);
});

test('고정 대사가 발동하고 인정할 내용이 있으면 원문에 이어서 짧게 말한다', async () => {
  const cast = { ...allCasts.find(entry => entry.D === 'hwangyc'), _alibi: 'A' };
  const game = { cast, victim: FIXED_VICTIM, state: initialState('A'), tally: {
    unsupportedAccusations: { hwangyc: { count: 1 } }
  } };
  const fixedLine = '아니, 내가 범인이라는 근거가 뭔데? 아까부터 나라고만 하잖아.';
  const calls = [];
  const model = async (task, request) => {
    calls.push(task);
    if (task === 'judge') return fixture(task, request);
    if (task === 'draft') {
      assert.ok(!request.user.includes(fixedLine));
      return { value: { status: 'single', kind: 'accuse', directAccusation: true,
        reply: '아니요, 제가 범인은 아니에요.', emotion: '기본', disclosed: [] }, metric: {} };
    }
    assert.ok(request.user.includes(fixedLine));
    assert.match(request.system.at(-1), /가능하면 한 문장으로 짧게/);
    return { value: { reply: fixedLine + ' 강사님 PC에 장치를 꽂은 건 맞아.', disclosed: ['d_stage2_a'] }, metric: {} };
  };
  const answer = await runQuestion({
    model, game, roleId: 'D', history: [], question: '이 사람이 봤다는데 강사님 PC에 문제를 일으킨 게 너지?',
    attach: { type: 'turn', id: 'witness', npc: cast.C, reply: '강사님 자리에서 봤어.', facts: ['c_witness_a'] }
  });
  assert.deepEqual(calls, ['judge', 'draft', 'continue_reaction']);
  assert.equal(answer.reactionLine, fixedLine);
  assert.equal(answer.reply, '강사님 PC에 장치를 꽂은 건 맞아.');
  assert.deepEqual(answer.disclosed, ['d_stage2_a']);
});

test('동기 채점: 규칙과 기준 동기는 system(정적), 답안만 user(동적)', async () => {
  const { gradeMotive } = await import('../lib/ai/pipeline.mjs');
  const P = await import('../lib/ai/prompts.mjs');
  const seen = [];
  const model = async (task, req) => { seen.push(req); return { value: { level: 'core' }, metric: {} }; };
  assert.equal((await gradeMotive({ model, reference: '기준', answer: '답안 하나' })).level, 'core');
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
  const { draftContext, draftSystem } = await import('../lib/ai/prompts.mjs');
  for (const id of characterIds) {
    const character = characters[id];
    const fields = id === 'hwangyc' ? ['id', 'name', 'personality', 'speechStyle', 'summary'] : ['id', 'name', 'personality', 'summary'];
    assert.deepEqual(Object.keys(character).sort(), fields);
    assert.ok(character.personality.trim());
    const base = `[캐릭터: ${character.name}]\n\n[기본 성격]\n${character.personality}`;
    assert.equal(characterBlock(id), id === 'hwangyc' ? base + '\n\n[말투]\n' + character.speechStyle : base);
  }

  for (const cast of allCasts) {
    const game = { cast, victim: FIXED_VICTIM };
    for (const roleId of roleIds) {
      const system = draftSystem(game, roleId);
      const id = cast[roleId];
      assert.ok(system.includes(characterBlock(id)));
      assert.equal(system.includes('[말투]'), id === 'hwangyc');
      assert.ok(system.indexOf('[기본 성격]') < system.indexOf('[시나리오 성격]'));
      for (const attitude of Object.values(roles[roleId].temper)) assert.ok(system.includes(attitude));
      for (const otherId of characterIds.filter(otherId => otherId !== id)) {
        assert.ok(!system.includes(characters[otherId].personality));
      }
    }
  }
  const cast = allCasts.find(entry => entry.D === 'hwangyc');
  const game = { cast, victim: FIXED_VICTIM };
  assert.match(draftSystem(game, 'D'), /문장 끝은 해요체/);
  assert.doesNotMatch(draftSystem(game, 'D'), /음슴체/);
  const context = { game, roleId: 'D', view: factView('D', initialState('A').D) };
  const instruction = '이번 답변에는 머뭇거림 표현을 쓰지 않는다.';
  assert.ok(draftContext({ ...context, history: [{ 답: '어… 잠깐만.' }, { 답: '그, 기억났음.' }] }).includes(instruction));
  assert.ok(!draftContext({ ...context, history: [{ 답: '그 사람이 왔음.' }, { 답: '저, 잠깐만.' }] }).includes(instruction));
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
      turns.push({ role: roleId, question, reply: r.reply, attach, facts: r.disclosed });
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
