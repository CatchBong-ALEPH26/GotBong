// Workers API(app/api/*/route.js)를 Node에서 직접 호출하는 계약 테스트.
// D1은 node:sqlite + migrations/*.sql로 흉내 내고, 'cloudflare:workers'의 env는 테스트가 주입한다.
// 실제 Cloudflare·AI 호출은 하지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 자동 테스트는 실제 AI를 한 번도 부르지 않는다 (Fixture·가짜 모델만). 실제 AI 주소로 나가려 하면 바로 실패시킨다.
const guardedFetch = globalThis.fetch;
globalThis.fetch = async (url, ...rest) => {
  if (/api\.openai\.com|generativelanguage\.googleapis\.com/.test(String(url))) throw new Error('테스트에서 실제 AI 호출 금지: ' + url);
  return guardedFetch(url, ...rest);
};
import { registerHooks } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { initialState } from '../lib/game/game.mjs';
import { FIXED_VICTIM } from '../lib/game/data/ransomware.mjs';

const env = {};
globalThis.__gotbongTestEnv = env;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') {
      return { url: 'data:text/javascript,export const env = globalThis.__gotbongTestEnv;', shortCircuit: true };
    }
    return next(specifier, context);
  }
});

const routes = {
  session: (await import('../app/api/session/route.js')).GET,
  question: (await import('../app/api/question/route.js')).POST,
  submit: (await import('../app/api/submit/route.js')).POST,
  reset: (await import('../app/api/reset/route.js')).POST,
  investigate: (await import('../app/api/investigate/route.js')).POST
};

// D1 바인딩에서 db-d1.mjs가 쓰는 부분만 구현: prepare().bind().first/all/run, batch(트랜잭션)
// skip: 적용하지 않을 마이그레이션 파일 이름 (운영 D1에 아직 없는 상태를 흉내 낸다)
function fakeD1({ skip = [] } = {}) {
  const sql = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && !skip.includes(f)).sort()) {
    sql.exec(readFileSync(new URL(file, dir), 'utf8'));
  }
  const statement = (query, args = []) => ({
    bind: (...values) => statement(query, values),
    first: async () => sql.prepare(query).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...args) }),
    // 실제 D1처럼 바뀐 행 수를 meta.changes로 돌려준다
    run: async () => ({ success: true, meta: { changes: Number(sql.prepare(query).run(...args).changes) } }),
    exec: () => sql.prepare(query).run(...args)
  });
  return {
    sql,
    prepare: query => statement(query),
    async batch(list) {
      sql.exec('BEGIN');
      try {
        for (const s of list) s.exec();
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

const CAST = { A: 'kim', B: 'hwangyc', C: 'won', D: 'hwanggh' };
const cookieOf = r => r.headers.get('set-cookie') ?? '';

function start(t, d1 = {}) {
  const db = fakeD1(d1);
  for (const key of Object.keys(env)) delete env[key];
  env.DB = db;
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  // 쿠키 저장소: game(방), player(플레이어 번호). 지우면 다른 브라우저·다른 사람처럼 동작한다
  const jar = {};
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
  async function request(route, body) {
    const response = await routes[route](new Request('https://gotbong.test/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(Object.keys(jar).length ? { Cookie: cookieHeader() } : {}) },
      body: body ? JSON.stringify(body) : undefined
    }));
    for (const c of response.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0].split('=');
      jar[k] = v;
    }
    return { code: response.status, data: await response.json(), headers: response.headers };
  }
  // 무작위 배정·알리바이를 테스트용 고정 값으로 바꾼다 (갈래가 바뀌면 상태도 그 갈래로 새로 만든다)
  function fixCast(alibi = 'A') {
    db.sql.prepare('UPDATE games SET cast = ?, victim = ?, state = ? WHERE id = ?')
      .run(JSON.stringify({ ...CAST, _alibi: alibi }), FIXED_VICTIM, JSON.stringify(initialState(alibi)), jar.game);
  }
  const unlocked = role => JSON.parse(db.sql.prepare('SELECT state FROM games WHERE id = ?').get(jar.game).state)[role].unlocked;
  let n = 0;
  const ask = (npc, question, attach) => request('question', { npc, question, attach, requestId: 'req-' + String(n++).padStart(4, '0') });
  return { db, request, ask, fixCast, unlocked, jar };
}

test('세션: 쿠키 발급, 사람 ID만 노출, 피해자 고정, 찾기 전 단서 내용 비공개, 사실 태그 비노출', async t => {
  const { request, ask, fixCast } = start(t);
  const first = await request('session');
  assert.equal(first.code, 200);
  const [gameSet, playerSet] = first.headers.getSetCookie();
  assert.match(gameSet, /^game=[a-f0-9-]{36}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000; Secure$/);
  assert.match(playerSet, /^player=[a-f0-9-]{36}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000; Secure$/);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  fixCast();

  const { data, headers } = await request('session');
  assert.equal(headers.get('set-cookie'), null, '기존 게임이면 쿠키를 다시 발급하지 않는다');
  assert.deepEqual(data.npcs.map(p => p.id).sort(), ['hwanggh', 'hwangyc', 'kim', 'won']);
  assert.deepEqual(data.clues.map(c => c.id), ['shortcut', 'usblog', 'mentoring', 'usb', 'message', 'powerbank']);
  assert.equal(data.victim, FIXED_VICTIM);
  assert.match(data.intro, /홍정민 강사님/);
  // 단서 카드는 찾기 전에는 제목만 간다 (내용에 배정된 이름이 들어 있다). 범인(D=건희) 이름도 없어야 한다
  assert.ok(data.clues.every(c => c.detail === undefined), '찾기 전 단서 내용 유출');
  assert.ok(!/건희/.test(JSON.stringify(data.clues) + data.intro), '단서·소개에 범인 이름 유출');
  assert.match(data.gameKey, /^[a-f0-9]{20}$/);
  assert.ok(!cookieOf(first).includes(data.gameKey), '게임 키는 쿠키의 게임 ID가 아니다');
  assert.equal(data.mode, 'fixture');
  assert.equal(data.remaining, 20);

  const r = await ask('hwanggh', '1시쯤 어디 계셨어요?');
  assert.equal(r.data.status, 'accepted');
  const raw = JSON.stringify(r.data) + JSON.stringify((await request('session')).data);
  assert.ok(!/d_alibi|d_stage|d_motive|_alibi|branch|"role"|"facts"|불씨/.test(raw), '역할·갈래·사실 태그 유출');
});

test('세션: 예전 사건(유령 키보드) 쿠키는 v3.6 새 방으로 바꾸고 예전 방은 종료, 기록은 보존', async t => {
  const { db, request, jar } = start(t);
  await request('session');
  const old = jar.game;
  db.sql.prepare('UPDATE games SET cast = ?, victim = ? WHERE id = ?').run(JSON.stringify(CAST), '곽도현', old);
  const s = await request('session');
  assert.equal(s.code, 200);
  assert.notEqual(jar.game, old, '새 게임 쿠키 발급');
  assert.equal(s.data.victim, FIXED_VICTIM);
  assert.equal(db.sql.prepare('SELECT status FROM games WHERE id = ?').get(old).status, 'ended');
  assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM games WHERE status = 'active'").get().n, 1, '방 수를 두 번 세지 않는다');
  // 예전 방 쿠키로 질문·제출이 들어와도 v3.6 규칙으로 처리하지 않는다
  const { jar: j2, request: r2, db: d2 } = start(t);
  await r2('session');
  d2.sql.prepare('UPDATE games SET cast = ?, victim = ? WHERE id = ?').run(JSON.stringify(CAST), '곽도현', j2.game);
  assert.equal((await r2('question', { npc: 'kim', question: '어디 계셨어요?', requestId: 'old-00000001' })).code, 409);
  assert.equal((await r2('submit', { npc: 'kim', motive: '복수', requestId: 'old-00000002' })).code, 409);
  // 예전 방에는 새 사건 단서를 기록하지 않는다
  assert.equal((await r2('investigate', { spot: 'pc-devices' })).code, 409);
  assert.deepEqual(JSON.parse(d2.sql.prepare('SELECT clues_found FROM games WHERE id = ?').get(j2.game).clues_found), []);
});

test('질문: 반려·명확화는 차감 없음, 멱등성, 첨부로 해금, 입력 검증', async t => {
  const { request, ask, fixCast, unlocked } = start(t);
  assert.equal((await ask('kim', '안녕하세요')).code, 409, '세션 없이 질문 불가');
  await request('session');
  fixCast();

  const bad = await ask('kim', '/검증실패');
  assert.equal(bad.data.status, 'accepted');
  assert.equal(bad.data.turn.reply, '그건 잘 모르겠어.');
  assert.equal(bad.data.remaining, 19);
  assert.equal((await ask('kim', '/모호 무슨 말이지')).data.status, 'clarify');
  assert.equal((await ask('kim', '???')).data.status, 'clarify');

  const body = { npc: 'kim', question: '건희는 식당에 언제 합류했어요?', requestId: 'fixed-0001' };
  const a0 = await request('question', body);
  assert.equal(a0.data.remaining, 18);
  const again = await request('question', body);
  assert.equal(again.data.turn.id, a0.data.turn.id, '같은 요청 ID는 같은 결과');
  assert.equal(again.data.remaining, 18, '재시도는 차감하지 않는다');
  assert.equal((await request('question', { ...body, question: '다른 질문' })).code, 409);

  // A(봉경)의 식당 증언을 D(건희)에게 첨부 → 식당 알리바이(M01-A) 붕괴
  const d1 = await ask('hwanggh', '이 말은 어떻게 설명하실 거예요?', { type: 'turn', id: a0.data.turn.id });
  assert.equal(d1.data.status, 'accepted');
  assert.ok(unlocked('D').includes('d_stage1_a'));
  assert.equal(d1.data.turn.attach.npc, 'kim');
  assert.equal(d1.data.turn.attach.facts, undefined, '첨부 발언의 사실 태그 비노출');
  // 자기 발언도 내밀 수 있다("아까 이렇게 말했잖아요"). 없는 발언·없는 단서는 금지
  const own = await ask('kim', '아까 이렇게 말했잖아요?', { type: 'turn', id: a0.data.turn.id });
  assert.equal(own.data.status, 'accepted');
  assert.equal(own.data.turn.attach.npc, 'kim');
  assert.equal((await ask('kim', '?', { type: 'turn', id: 'nope' })).code, 400);
  assert.equal((await ask('won', '이거 봐요', { type: 'clue', id: 'nope' })).code, 400);
  // 단서 첨부: 현장에서 찾기 전에는 내밀 수 없다 (차감 없음)
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  const early = await ask('won', '이 기록 보면 USB 찾으러 갔던 거죠?', { type: 'clue', id: 'usblog' });
  assert.equal(early.code, 400);
  assert.ok(thoughts.clueNotFound.includes(early.data.error), early.data.error);
  assert.ok(!unlocked('C').includes('c_witness_a'));
  assert.equal((await request('investigate', { spot: 'pc-devices' })).data.clue.id, 'usblog');
  await ask('won', '이 기록 보면 USB 찾으러 갔던 거죠?', { type: 'clue', id: 'usblog' });
  assert.ok(unlocked('C').includes('c_witness_a'));
  // 푸념 메시지는 현장에 없다: 대화로 얻기 전에는 내밀 수 없다
  assert.equal((await ask('hwanggh', '이 메시지는요?', { type: 'clue', id: 'message' })).code, 400);

  // 입력 검증
  assert.equal((await ask('nobody', '누구세요')).code, 400);
  assert.equal((await ask('kim', 'x'.repeat(501))).code, 400);
  assert.equal((await request('question', { npc: 'kim', question: '짧은 ID', requestId: 'short' })).code, 400);
});

test('증언 속 자료·대화 단서: 갈래별 영수증, 멘토링 독백, 신청표 없이 푸념 메시지를 얻고 동기를 자백받는다', async t => {
  for (const alibi of ['A', 'B']) {
    const { db, request, ask, fixCast, unlocked, jar } = start(t);
    await request('session');
    fixCast(alibi);
    const location = await ask('kim', '1시쯤 어디 계셨어요?');
    assert.equal(location.data.turn.material, undefined, '장소 질문만으로 영수증까지 주지 않는다');
    const a0 = await ask('kim', '영수증 보여 주세요.');
    assert.equal(a0.data.turn.material?.id, 'receipt');
    assert.equal(a0.data.turn.material.form, 'paper');
    assert.equal(/추가 주문/.test(a0.data.turn.material.text), alibi === 'A', alibi + ' 갈래 영수증 내용');
    assert.equal((await ask('kim', '1시쯤 식당에 누구랑 있었어요?')).data.turn.material, undefined, '같은 자료는 다시 띄우지 않는다');

    assert.equal((await ask('hwanggh', '점심에 뭐 했어요?')).data.thought, undefined);
    const state = JSON.parse(db.sql.prepare('SELECT state FROM games WHERE id = ?').get(jar.game).state);
    state.D.unlocked.push('d_stage3_' + alibi.toLowerCase());
    db.sql.prepare('UPDATE games SET state = ? WHERE id = ?').run(JSON.stringify(state), jar.game);
    const mentoring = await ask('hwanggh', '강사님이랑 무슨 일 있었어?');
    assert.match(mentoring.data.turn.reply, /더 하고 싶지 않아/);
    assert.doesNotMatch(mentoring.data.turn.reply, /PowerBank|바로가기/);
    assert.equal(mentoring.data.thought, '멘토링 얘기를 피하는 게 수상하다. 같은 날 멘토링을 받은 다른 사람에게도 그날 분위기를 물어보자.');
    assert.equal((await ask('hwanggh', '어제 멘토링 어땠어요?')).data.thought, undefined, '한 게임에 한 번만 독백을 표시한다');
    assert.equal((await ask('kim', '어제 주고받은 메시지 보여 줄 수 있어?')).data.turn.gained, undefined, '메시지 얘기를 먼저 들어야 한다');
    const hinted = await ask('kim', '어제 멘토링 때 분위기는 어땠어요?');
    assert.match(hinted.data.turn.reply, /메시지도 좀 주고받/);
    assert.equal(hinted.data.turn.gained, undefined, '지적을 인정하는 답에서는 메시지 카드를 아직 주지 않는다');
    const a1 = await ask('kim', '어제 주고받았다는 메시지 보여 줄 수 있어?');
    assert.equal(a1.data.turn.gained?.id, 'message');
    assert.match(a1.data.turn.gained.detail, /건희/, '메시지 카드는 배정된 이름으로 치환');
    assert.deepEqual(JSON.parse(db.sql.prepare('SELECT clues_found FROM games WHERE id = ?').get(jar.game).clues_found), ['message']);

    // 새로고침: 대화 기록에 자료·얻은 카드가 남고, 메시지 카드는 찾은 단서로 내용이 보인다
    const snap = (await request('session')).data;
    assert.equal(snap.turns.find(t => t.id === a0.data.turn.id).material.id, 'receipt');
    assert.equal(snap.turns.find(t => t.id === a1.data.turn.id).gained.id, 'message');
    assert.ok(snap.found.includes('message'));
    assert.ok(snap.clues.find(c => c.id === 'message').detail);
    const confession = await ask('hwanggh', '', { type: 'clue', id: 'message' });
    assert.equal(confession.code, 200);
    assert.equal(confession.data.used, 0, '증거만 내밀면 질문 횟수를 쓰지 않는다');
    assert.match(confession.data.turn.reply, /복수/);
    assert.ok(unlocked('D').includes('d_motive_' + alibi.toLowerCase()));
  }
});

test('근거가 부족한 직접 추궁의 두 번째에 NPC마다 고정 대사를 한 번 표시한다', async t => {
  const { db, request, ask, fixCast, jar } = start(t);
  await request('session');
  fixCast();
  await request('investigate', { spot: 'pc-devices' });
  const readCounts = () => JSON.parse(db.sql.prepare('SELECT tally FROM games WHERE id = ?').get(jar.game).tally).unsupportedAccusations;

  const first = { npc: 'won', question: '너가 범인이지', requestId: 'accusation-first' };
  const firstReply = await request('question', first);
  assert.doesNotMatch(firstReply.data.turn.reply, /짜증나게 하지마/);
  const replay = await request('question', first);
  assert.equal(replay.data.turn.id, firstReply.data.turn.id);
  await ask('won', '그 장치를 네가 꽂았어?');
  await ask('kim', '네가 범인이지?');
  assert.deepEqual(readCounts(), { won: { count: 1 }, kim: { count: 1 } });

  const second = await ask('won', '너가 범인이지');
  const wonLine = '아까부터 왜 자꾸 나라고 몰아가? 짜증나게 하지마.';
  assert.equal(second.data.turn.reply, wonLine);
  assert.equal(db.sql.prepare('SELECT reply FROM turns WHERE id = ?').get(second.data.turn.id).reply, '');
  assert.doesNotMatch((await ask('won', '너가 범인이잖아')).data.turn.reply, /짜증나게 하지마/);

  const quote = await ask('kim', '이 말을 들었어?', { type: 'turn', id: second.data.turn.id });
  assert.equal(quote.data.turn.attach.reply, wonLine);
  const partial = await ask('kim', '너가 범인이잖아', { type: 'clue', id: 'usblog' });
  assert.match(partial.data.turn.reply, /^아니, 뭐가 수상한지 말을 하세요\./);
  const snapshot = await request('session');
  assert.equal(snapshot.data.turns.find(turn => turn.id === second.data.turn.id).reply, wonLine);
  assert.equal(snapshot.data.tally, undefined);

  const state = JSON.parse(db.sql.prepare('SELECT state FROM games WHERE id = ?').get(jar.game).state);
  state.D.evidence = ['clue:shortcut', 'clue:usblog', 'cite:c_witness_a'];
  db.sql.prepare('UPDATE games SET state = ? WHERE id = ?').run(JSON.stringify(state), jar.game);
  await ask('hwanggh', '네가 범인이지?');
  assert.equal(readCounts().hwanggh, undefined, '이미 D에게 제시한 근거로 범행을 입증할 수 있다');
});

test('보조배터리: 범인만 있다고 답하며 카드를 주고, 한 번만 기록되며, 얻은 뒤에만 내밀 수 있다', async t => {
  for (const alibi of ['A', 'B']) {
    const { db, request, ask, fixCast, jar } = start(t);
    await request('session');
    fixCast(alibi);
    const found = () => JSON.parse(db.sql.prepare('SELECT clues_found FROM games WHERE id = ?').get(jar.game).clues_found);
    // 얻기 전에는 내밀 수 없다
    assert.equal((await ask('hwanggh', '이거 뭐예요?', { type: 'clue', id: 'powerbank' })).code, 400);
    // 범인이 아닌 사람은 카드를 주지 않는다
    for (const npc of ['kim', 'won', 'hwangyc']) {
      assert.equal((await ask(npc, '보조배터리 있어요?')).data.turn.gained, undefined, npc + '는 보조배터리 카드를 주지 않는다');
    }
    const r = await ask('hwanggh', '보조배터리 있어요?');
    assert.equal(r.code, 200);
    assert.match(r.data.turn.reply, /보조배터리/, '있다고 답한다');
    assert.equal(r.data.turn.gained?.id, 'powerbank');
    assert.match(r.data.turn.gained.detail, /외장 저장장치 1TB/, '카드 내용에 정체가 들어 있다(화면이 뒤집어 볼 때 보여 준다)');
    assert.deepEqual(found(), ['powerbank']);
    // 다시 물어도 카드를 또 주지 않는다
    assert.equal((await ask('hwanggh', '그 보조배터리 다시 보여 주세요.')).data.turn.gained, undefined);
    assert.deepEqual(found(), ['powerbank']);
    // 새로고침해도 찾은 단서로 남고, 이제 내밀 수 있다
    const snap = (await request('session')).data;
    assert.ok(snap.found.includes('powerbank'));
    assert.equal((await ask('hwanggh', '이거 진짜 보조배터리예요?', { type: 'clue', id: 'powerbank' })).code, 200);
  }
});

test('최종 제출: 사람 ID로 판정, 채점 실패는 0점이 아닌 502, 새 게임은 기록 보존', async t => {
  const { db, request, fixCast } = start(t);
  await request('session');
  fixCast();
  const answer = { npc: 'hwanggh', motive: '멘토링에서 사람들 앞에서 포폴을 무시당해서 복수하려고', requestId: 'submit-0001' };

  // 채점 모델 연결 실패를 흉내 낸다 (실제 네트워크 호출 없음)
  env.OPENAI_API_KEY = 'test-only';
  globalThis.fetch = async () => { throw new TypeError('network down'); };
  assert.equal((await request('submit', answer)).code, 502);
  assert.equal((await request('session')).data.result, null);
  delete env.OPENAI_API_KEY;

  // 밝혀낸 모순은 제출 전에는 어디에도 보내지 않는다 (범인 쪽 정보)
  const before = await request('session');
  assert.ok(!/M0[1-4]|O0[12]|progress|solved|grade/.test(JSON.stringify(before.data)), '제출 전 세션에 모순 진행도 없음');

  // 첫 모순(식당 알리바이의 빈틈)을 푼 상태에서 제출
  const id = db.sql.prepare('SELECT id, state FROM games').get();
  const state = JSON.parse(id.state);
  state.D.unlocked.push('d_stage1_a');
  db.sql.prepare('UPDATE games SET state = ? WHERE id = ?').run(JSON.stringify(state), id.id);

  const ok = await request('submit', answer);
  assert.equal(ok.data.result.score, 1);
  assert.equal(ok.data.result.points, 120);
  assert.equal(ok.data.result.cast.find(c => c.role === 'D').name, '건희');
  assert.deepEqual(ok.data.result.progress, { solved: [{ id: 'M01-A', title: '식당 알리바이의 빈틈' }], total: 6 });
  assert.equal(ok.data.result.grade, 'B', '범인·동기 정답 + 핵심 일부 = B');
  assert.equal(ok.data.result.cast.find(c => c.culprit).name, '건희');
  assert.ok(/건희/.test(ok.data.result.truth) && !/\{/.test(ok.data.result.truth), '진상은 제출 뒤에만, 자리표시자 없이');
  assert.deepEqual((await request('session')).data.result.progress, ok.data.result.progress, '새로고침해도 결과에 남는다');
  assert.equal((await request('submit', answer)).data.result.score, 1, '같은 요청 ID 재시도는 같은 결과');
  assert.equal((await request('submit', { ...answer, requestId: 'submit-0002' })).code, 409);

  const reset = await request('reset', {});
  assert.equal(reset.code, 200);
  assert.match(reset.headers.get('set-cookie'), /^game=/);
  assert.equal(reset.data.remaining, 20);
  assert.equal(reset.data.result, null);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM games').get().n, 2, '이전 게임은 지우지 않는다');
  fixCast();
  const wrong = await request('submit', { npc: 'kim', motive: '멘토링에서 사람들 앞에서 포폴을 무시당해서 복수하려고', requestId: 'submit-0003' });
  assert.equal(wrong.data.result.score, 0);
  assert.equal(wrong.data.result.points, 0);
  assert.equal(wrong.data.result.grade, 'C');
  await request('reset', {});
  fixCast();
  const jealous = await request('submit', { npc: 'hwanggh', motive: '칭찬받은 친구가 질투 나서', requestId: 'submit-0004' });
  assert.equal(jealous.data.result.score, 0, '질투는 오답 동기 (시나리오 9절)');
  assert.equal(jealous.data.result.points, 50);
  await request('reset', {});
  fixCast();
  const noInsult = await request('submit', { npc: 'hwanggh', motive: '멘토링 시간이 바뀌어서 복수했다', requestId: 'submit-0005' });
  assert.equal(noInsult.data.result.score, 0, '모욕 없이 "멘토링 + 복수" 낱말만으로는 정답이 아니다');
  assert.equal(jealous.data.result.grade, 'C');
  await request('reset', {});
  fixCast();
  const core = await request('submit', { npc: 'hwanggh', motive: '강사님한테 수치심을 당해서 복수하려고 하였다', requestId: 'submit-0006' });
  assert.equal(core.data.result.points, 100);
  assert.equal(core.data.result.score, 1);
  await request('reset', {});
  fixCast();
  const suspectOnly = await request('submit', { npc: 'hwanggh', motive: '', requestId: 'submit-0007' });
  assert.equal(suspectOnly.data.result.points, 50);
  assert.equal(suspectOnly.data.result.grader, null);
});

test('commit: revision이 어긋나면 요청 기록·상태가 모두 저장되지 않는다', async t => {
  const { db, request } = start(t);
  await request('session');
  const { openD1 } = await import('../lib/server/db-d1.mjs');
  const store = openD1(db);
  const id = db.sql.prepare('SELECT id FROM games').get().id;
  await assert.rejects(store.commit({
    gameId: id, expectedRevision: 5, requestId: 'stale-0001', fingerprint: 'x',
    response: {}, state: {}, remaining: 3
  }));
  assert.equal(await store.getRequest(id, 'stale-0001'), null);
  assert.equal((await store.getGame(id)).remaining, 20);
});

test('동시 질문: 늦게 저장하는 쪽은 500이 아니라 409, 같은 요청 ID는 저장된 응답을 재생', async t => {
  const { db, request, fixCast } = start(t);
  await request('session');
  fixCast();
  const results = await Promise.all([
    request('question', { npc: 'kim', question: '쉬는 시간에 어디 계셨어요?', requestId: 'race-0001' }),
    request('question', { npc: 'won', question: '쉬는 시간에 어디 계셨어요?', requestId: 'race-0002' })
  ]);
  const codes = results.map(r => r.code);
  assert.ok(codes.every(c => c === 200 || c === 409), '동시 요청은 200 또는 409: ' + codes);
  assert.ok(codes.includes(200));

  const { openD1 } = await import('../lib/server/db-d1.mjs');
  const { commitOrReplay, GameHttpError } = await import('../lib/server/game-http.mjs');
  const store = openD1(db);
  const game = await store.getGame(db.sql.prepare('SELECT id FROM games').get().id);
  const failing = () => Promise.reject(new Error('constraint'));

  // 다른 요청이 먼저 반영됨 → 409
  await assert.rejects(
    commitOrReplay(store, { ...game, revision: game.revision - 1 }, { requestId: 'race-9999', fingerprint: 'x' }, failing),
    e => e instanceof GameHttpError && e.status === 409
  );
  // 같은 요청이 먼저 저장됨 → 저장된 응답 재생 (남은 질문은 최신 값)
  const saved = await store.getRequest(game.id, codes[0] === 200 ? 'race-0001' : 'race-0002');
  const replay = await commitOrReplay(store, game, { requestId: codes[0] === 200 ? 'race-0001' : 'race-0002', fingerprint: saved.fingerprint }, failing);
  assert.equal(replay.status, 'accepted');
  assert.equal(replay.remaining, game.remaining);
});

test('보호: 새 게임은 JSON 요청만, 잘못된 첨부는 재생 전에 400', async t => {
  const { db, request, fixCast } = start(t);
  await request('session');
  fixCast();
  const form = await routes.reset(new Request('https://gotbong.test/api/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: ''
  }));
  assert.equal(form.status, 415, '다른 사이트의 폼 전송으로 게임을 바꿀 수 없다');
  assert.equal(form.headers.get('set-cookie'), null);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);

  const body = { npc: 'kim', question: '쉬는 시간에 어디 계셨어요?', requestId: 'attach-0001' };
  assert.equal((await request('question', body)).code, 200);
  assert.equal((await request('question', { ...body, attach: 'x' })).code, 400);
});

test('조사: 현장 단서 4장은 정해진 자리에서만, 푸념 메시지는 현장에 없다, 서버가 판정한다', async t => {
  const { request, fixCast } = start(t);
  assert.equal((await request('investigate', { spot: 'pc-chrome' })).code, 409, '세션 없이 조사 불가');
  await request('session');
  fixCast();
  const spots = { 'pc-chrome': 'shortcut', 'pc-devices': 'usblog', 'mentoring-sheet': 'mentoring', 'desk-usb': 'usb' };
  for (const [spot, id] of Object.entries(spots)) {
    const hit = await request('investigate', { spot });
    assert.equal(hit.code, 200);
    assert.equal(hit.data.clue.id, id, spot);
    assert.ok(hit.data.clue.detail && !/\{/.test(hit.data.clue.detail), spot + ' 내용 치환');
  }
  for (const spot of ['monitor-hwanggh', 'monitor-kim', 'desk', 'trash', 'phone', 'message']) {
    assert.equal((await request('investigate', { spot })).data.clue, null, spot);
  }
  assert.equal((await request('investigate', { spot: 42 })).code, 400);
});

test('0006 적용 전 D1: 조사·단서 첨부가 멈추지 않고 예전처럼 동작 (배포와 마이그레이션 순서가 바뀌어도 안전)', async t => {
  const { db, request, ask, fixCast } = start(t, { skip: ['0006_clues_found.sql'] });
  assert.ok(!db.sql.prepare('PRAGMA table_info(games)').all().some(c => c.name === 'clues_found'), '열 없음');
  const s = await request('session');
  assert.equal(s.code, 200);
  assert.equal(s.data.found, undefined, '기록이 없으면 found 를 보내지 않는다 (화면은 브라우저 기록만 씀)');
  fixCast();
  // 단서 있는 곳을 눌러도 500 이 아니라 카드가 나온다 (기록만 건너뜀)
  const hit = await request('investigate', { spot: 'pc-devices' });
  assert.equal(hit.code, 200);
  assert.equal(hit.data.clue.id, 'usblog');
  // 찾은 기록을 확인할 수 없으니 예전처럼 첨부를 받는다
  const attached = await ask('hwangyc', '이 기록 설명해 주세요', { type: 'clue', id: 'shortcut' });
  assert.equal(attached.code, 200);
  // 단서 내용은 예전처럼 처음부터 보낸다 (찾은 기록이 없으니 새로고침 뒤에도 수첩에 내용이 남게)
  assert.ok((await request('session')).data.clues.every(c => c.detail));
  // 대화로 얻는 메시지 카드: 기록 열이 없어도 질문은 저장되고 카드는 응답으로 받는다
  assert.equal((await ask('kim', '멘토링 이야기 좀 해 주세요.', { type: 'clue', id: 'mentoring' })).code, 200);
  const gained = await ask('kim', '어제 주고받았다는 메시지 보여 줄 수 있어?');
  assert.equal(gained.code, 200);
  assert.equal(gained.data.turn.gained?.id, 'message');
  assert.equal((await request('reset', {})).data.found, undefined);
});

test('조사 기록: 찾은 단서를 서버에 한 번만 기록, revision 은 그대로(기다리던 질문과 충돌 없음), 세션에 found', async t => {
  const { db, request, ask, fixCast, jar } = start(t);
  await request('session');
  fixCast();
  const row = () => db.sql.prepare('SELECT revision, clues_found FROM games WHERE id = ?').get(jar.game);
  const before = row().revision;
  // 고정된 곳(공용 표)과 사람 모니터 모두 서버가 판정해 기록한다. 같은 단서를 두 곳·여러 번 눌러도 한 번만
  assert.equal((await request('investigate', { spot: 'pc-chrome' })).data.clue.id, 'shortcut');
  assert.equal((await request('investigate', { spot: 'pc-chrome' })).data.clue.id, 'shortcut');
  assert.equal((await request('investigate', { spot: 'pc-devices' })).data.clue.id, 'usblog');
  assert.equal((await request('investigate', { spot: 'monitor-kim' })).data.clue, null);
  assert.deepEqual(JSON.parse(row().clues_found), ['shortcut', 'usblog']);
  assert.equal(row().revision, before, '조사는 revision 을 올리지 않는다');
  assert.deepEqual((await request('session')).data.found, ['shortcut', 'usblog']);

  // 질문 저장은 state 를 덮어써도 찾은 단서 기록을 지우지 않는다 (다른 열)
  assert.equal((await ask('hwanggh', '이 기록 설명해 주세요', { type: 'clue', id: 'shortcut' })).code, 200);
  assert.deepEqual(JSON.parse(row().clues_found), ['shortcut', 'usblog']);

  // 새 게임은 빈 기록으로 시작, 이전 방 기록은 남는다
  const old = jar.game;
  const next = await request('reset', {});
  assert.deepEqual(next.data.found, []);
  assert.deepEqual(JSON.parse(db.sql.prepare('SELECT clues_found FROM games WHERE id = ?').get(old).clues_found), ['shortcut', 'usblog']);
});

test('출입기록: 출입통제 장치를 조회해야 기록 줄을 내밀 수 있고, 갈래별 내용·찾은 기록·세션 records, 역할은 비노출', async t => {
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  for (const alibi of ['A', 'B']) {
    const { db, request, ask, fixCast, jar } = start(t);
    const s0 = (await request('session')).data;
    fixCast(alibi);
    assert.equal(s0.records, undefined, '조회 전에는 출입기록을 보내지 않는다');
    const early = await ask('won', '이 기록 보세요', { type: 'record', id: 'accesslog:002' });
    assert.equal(early.code, 400);
    assert.ok(thoughts.clueNotFound.includes(early.data.error));

    const revision = db.sql.prepare('SELECT revision FROM games WHERE id = ?').get(jar.game).revision;
    const r = (await request('investigate', { spot: 'door-lock' })).data;
    assert.equal(r.clue, null, '단서 카드가 아니다');
    const rows = r.record.rows.map(x => [x.time, x.kind, x.name]);
    assert.deepEqual(rows, alibi === 'A'
      ? [['13:00', '잠금', FIXED_VICTIM], ['13:03', '입실', '건희'], ['13:18', '입실', '원'], ['14:00', '입실', FIXED_VICTIM]]
      : [['13:00', '잠금', FIXED_VICTIM], ['13:18', '입실', '원'], ['13:45', '입실', '건희'], ['14:00', '입실', FIXED_VICTIM]]);
    assert.equal(r.record.rows[1].text, alibi === 'A' ? '1시 3분에 건희가 입실한 것으로 기록되어 있다.' : '1시 18분에 원이 입실한 것으로 기록되어 있다.');
    assert.ok(!JSON.stringify(r).includes('"who"'), '역할 ID는 브라우저로 보내지 않는다');
    assert.deepEqual(JSON.parse(db.sql.prepare('SELECT clues_found FROM games WHERE id = ?').get(jar.game).clues_found), ['accesslog']);
    assert.equal(db.sql.prepare('SELECT revision FROM games WHERE id = ?').get(jar.game).revision, revision);

    const snap = (await request('session')).data;
    assert.deepEqual(snap.records, [r.record], '새로고침해도 조회한 기록이 온다');
    assert.equal(snap.clues.length, 6, '단서 카드 수는 그대로');

    assert.equal((await ask('won', '이 기록 보세요', { type: 'record', id: 'accesslog:999' })).code, 400);
    assert.equal((await ask('won', '이 기록 보세요', { type: 'record', id: 'shortcut' })).code, 400);
    const shown = await ask('kim', '이 기록 아세요?', { type: 'record', id: 'accesslog:001' });
    assert.equal(shown.code, 200);
    assert.deepEqual(shown.data.turn.attach, { type: 'record', id: 'accesslog:001', title: `출입기록 13:00 잠금 · ${FIXED_VICTIM}` });
    assert.equal((await request('session')).data.turns.at(-1).attach.who, undefined);

    // 여러 증거와 함께 내밀기: 기록 줄 + 단서 카드. 공개 attach 는 배열, 기록 줄의 who 는 빠진다
    assert.equal((await request('investigate', { spot: 'pc-devices' })).data.clue.id, 'usblog');
    const cNo = r.record.rows.find(x => x.name === '원').no;
    const both = await ask('won', '1시 18분에 들어왔고 이 기록도 있죠?', [{ type: 'record', id: 'accesslog:' + cNo }, { type: 'clue', id: 'usblog' }]);
    assert.equal(both.code, 200);
    assert.deepEqual(both.data.turn.attach.map(a => a.type), ['record', 'clue']);
    assert.ok(!JSON.stringify(both.data.turn.attach).includes('"who"'));
  }
});

test('출입기록: 다른 증거 없이 기록 줄만으로 심부름의 목격 고백이 열린다 (봉경 결정 2026-11-30)', async t => {
  for (const alibi of ['A', 'B']) {
    const { request, ask, fixCast, unlocked } = start(t);
    await request('session');
    fixCast(alibi);
    const r = (await request('investigate', { spot: 'door-lock' })).data;
    const cNo = r.record.rows.find(x => x.name === '원').no;
    await ask('won', '1시 18분에 강의실에 왜 들어왔어요?', { type: 'record', id: 'accesslog:' + cNo });
    assert.ok(unlocked('C').includes('c_witness_' + alibi.toLowerCase()));
  }
});

test('방 수 제한: 사람당 진행 중 2개, 서비스 전체 MAX_ACTIVE_ROOMS, 휴면 방은 세지 않는다', async t => {
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  const { db, request, jar } = start(t);
  env.MAX_ACTIVE_ROOMS = '3';
  // 분당 생성 제한은 더 이상 쓰지 않는다 (바인딩이 있어도 호출하지 않음)
  env.GAME_CREATE_LIMITER = { limit: async () => { throw new Error('호출되면 안 됨'); } };
  const status = id => db.sql.prepare('SELECT status FROM games WHERE id = ?').get(id).status;
  const active = () => db.sql.prepare("SELECT COUNT(*) AS n FROM games WHERE status = 'active'").get().n;

  assert.equal((await request('session')).code, 200);
  const first = jar.game;
  // 새 게임: 지금 방은 종료, 새 방은 진행 중 (연속으로 여러 번 눌러도 진행 중 방은 하나)
  for (let i = 0; i < 4; i++) assert.equal((await request('reset', {})).code, 200);
  assert.equal(status(first), 'ended');
  assert.equal(active(), 1);
  // 게임 쿠키를 잃어도 같은 플레이어 번호로 2개까지
  delete jar.game;
  assert.equal((await request('session')).code, 200);
  delete jar.game;
  const third = await request('session');
  assert.equal(third.code, 429);
  assert.equal(third.data.code, 'player_rooms_full');
  assert.ok(thoughts.playerRoomsFull.includes(third.data.error), third.data.error);
  assert.equal(third.headers.get('set-cookie'), null, '방을 만들지 못하면 쿠키를 바꾸지 않는다');

  // 다른 사람: 전체 3개까지
  for (const k of Object.keys(jar)) delete jar[k];
  assert.equal((await request('session')).code, 200);
  const crowd = jar.game;
  for (const k of Object.keys(jar)) delete jar[k];
  const full = await request('session');
  assert.equal(full.code, 429);
  assert.equal(full.data.code, 'rooms_full');
  assert.deepEqual(full.headers.getSetCookie().map(c => c.split('=')[0]), ['player'], '방을 못 만들어도 플레이어 번호는 발급, 게임 쿠키는 없음');
  assert.ok(thoughts.roomsFull.includes(full.data.error), full.data.error);

  // 15분 넘게 쉰 방은 세지 않는다 → 다시 만들 수 있다
  db.sql.prepare('UPDATE games SET last_active_at = ? WHERE id = ?').run(Date.now() - 16 * 60 * 1000, crowd);
  for (const k of Object.keys(jar)) delete jar[k];
  assert.equal((await request('session')).code, 200);
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM games').get().n, 8, '방 기록은 지우지 않는다');
});

test('같은 접속 IP당 진행 중 방 50개: 다른 IP·IP 없는 요청은 따로, IP 원문은 저장하지 않음', async t => {
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  const { db } = start(t);
  // 매번 새 사람(쿠키 없음)으로, 지정한 IP에서 첫 접속
  const visit = async ip => {
    const response = await routes.session(new Request('https://gotbong.test/api/session', { headers: ip ? { 'cf-connecting-ip': ip } : {} }));
    return { code: response.status, data: await response.json(), cookies: response.headers.getSetCookie() };
  };
  for (let i = 0; i < 50; i++) assert.equal((await visit('203.0.113.7')).code, 200, `같은 IP ${i + 1}번째`);
  const overLimit = await visit('203.0.113.7');
  assert.equal(overLimit.code, 429);
  assert.equal(overLimit.data.code, 'ip_rooms_full');
  assert.ok(thoughts.ipRoomsFull.includes(overLimit.data.error), overLimit.data.error);
  assert.deepEqual(overLimit.cookies.map(c => c.split('=')[0]), ['player'], '방을 못 만들면 게임 쿠키는 없음');

  // 다른 IP, IP를 알 수 없는 요청(로컬 개발)은 따로 센다
  assert.equal((await visit('198.51.100.9')).code, 200);
  assert.equal((await visit(null)).code, 200);

  // 15분 넘게 쉰 방은 세지 않는다 → 같은 IP에서 다시 만들 수 있다
  const oldest = db.sql.prepare("SELECT id FROM games WHERE ip_hash IS NOT NULL ORDER BY created_at LIMIT 1").get().id;
  db.sql.prepare('UPDATE games SET last_active_at = ? WHERE id = ?').run(Date.now() - 16 * 60 * 1000, oldest);
  assert.equal((await visit('203.0.113.7')).code, 200);

  const stored = db.sql.prepare('SELECT ip_hash FROM games').all().map(r => r.ip_hash);
  assert.ok(stored.every(h => h === null || /^[0-9a-f]{32}$/.test(h)), '해시만 저장');
  assert.ok(!JSON.stringify(stored).includes('203.0.113.7'), 'IP 원문은 저장하지 않는다');
});

test('휴면 중인 방은 같은 세션으로 이어가고 관리자 차단은 적용된다', async t => {
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  const { db, request, ask, fixCast, jar } = start(t);
  await request('session');
  fixCast();
  await ask('kim', '쉬는 시간에 어디 계셨어요?');
  const old = jar.game;
  const row = () => db.sql.prepare('SELECT status, blocked_at, block_reason FROM games WHERE id = ?').get(old);
  db.sql.prepare('UPDATE games SET last_active_at = ? WHERE id = ?').run(Date.now() - 16 * 60 * 1000, old);
  const snap = await request('session');
  assert.equal(snap.data.closed, undefined);
  assert.equal(snap.data.turns.length, 1);
  assert.equal(jar.game, old);
  assert.equal((await ask('kim', '그다음엔요?')).data.status, 'accepted');
  assert.equal((await request('investigate', { spot: 'desk' })).code, 200);
  assert.deepEqual({ ...row() }, { status: 'active', blocked_at: null, block_reason: null });

  db.sql.prepare("UPDATE games SET status = 'blocked_admin', blocked_at = ?, block_reason = 'admin' WHERE id = ?").run(Date.now(), old);
  const admin = await ask('kim', '쉬는 시간에 어디 계셨어요?');
  assert.equal(admin.code, 410);
  assert.equal(admin.data.closed, 'admin');
  assert.ok(thoughts.blockedAdmin.includes(admin.data.error));
  assert.equal((await request('reset', {})).code, 200);
  assert.notEqual(jar.game, old);
});

test('마지막 활동 시각: 저장할 때 함께 갱신, 조회는 1분 간격으로만 쓴다, 제출하면 종료', async t => {
  const { db, request, ask, fixCast, jar } = start(t);
  await request('session');
  fixCast();
  const at = () => db.sql.prepare('SELECT last_active_at AS t, status FROM games WHERE id = ?').get(jar.game);
  const set = ms => db.sql.prepare('UPDATE games SET last_active_at = ? WHERE id = ?').run(ms, jar.game);

  const recent = Date.now() - 30 * 1000;
  set(recent);
  await request('session');
  assert.equal(at().t, recent, '1분이 안 지났으면 조회만으로는 쓰지 않는다');
  set(Date.now() - 90 * 1000);
  await request('session');
  assert.ok(Date.now() - at().t < 5000, '1분이 지났으면 갱신');

  set(recent);
  await ask('kim', '/모호');
  assert.ok(at().t > recent, '되묻기도 저장 때 갱신');
  await request('submit', { npc: 'hwanggh', motive: '멘토링에서 사람들 앞에서 포폴을 무시당해서 복수하려고', requestId: 'ended-0001' });
  assert.equal(at().status, 'ended');
});

test('접속 IP 허용 목록: 비어 있으면 제한 없음, 정확한 IP·IPv4 CIDR, API는 JSON 403', async () => {
  const { guardRequest, ipAllowed, parseAllowList } = await import('../lib/server/access.mjs');
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  const req = (ip, path = '/api/session') => new Request('https://gotbong.test' + path, { headers: ip ? { 'cf-connecting-ip': ip } : {} });
  assert.equal(guardRequest(req('198.51.100.9'), {}), null);
  assert.equal(guardRequest(req('198.51.100.9'), { ALLOWED_IPS: ' ' }), null);
  const list = parseAllowList('203.0.113.7, 198.51.100.0/24, 2001:db8::1');
  assert.ok(ipAllowed('203.0.113.7', list));
  assert.ok(ipAllowed('198.51.100.200', list));
  assert.ok(ipAllowed('2001:DB8::1', list));
  assert.ok(!ipAllowed('198.51.101.1', list));
  assert.ok(!ipAllowed('203.0.113.70', list));
  assert.ok(ipAllowed('10.1.2.3', parseAllowList('0.0.0.0/0')));
  assert.ok(!ipAllowed(null, list));
  const env2 = { ALLOWED_IPS: '203.0.113.7' };
  assert.equal(guardRequest(req('203.0.113.7'), env2), null);
  const api = guardRequest(req('192.0.2.1'), env2);
  assert.equal(api.status, 403);
  assert.ok(thoughts.ipBlocked.includes((await api.json()).error));
  const page = guardRequest(req(null, '/play'), env2);
  assert.equal(page.status, 403);
  assert.match(page.headers.get('content-type'), /text\/html/);
});

test('빈 게임 정리: 닫힌 오래된 방 중 질문·요청·제출이 모두 없는 방만 지운다', async t => {
  const { db, request, ask, fixCast } = start(t);
  const { openD1 } = await import('../lib/server/db-d1.mjs');
  const store = openD1(db);
  await request('session');
  fixCast();
  await ask('kim', '쉬는 시간에 어디 계셨어요?'); // 플레이한 게임
  const old = Date.now() - 8 * 24 * 3600 * 1000;
  for (const id of ['empty-live-0000000000000000000000000', 'empty-old-0000000000000000000000000', 'empty-new-0000000000000000000000000', 'tried-old-0000000000000000000000000']) {
    await store.createGame({ id, cast: CAST, victim: '곽도현', state: {}, remaining: 20 });
  }
  db.sql.prepare("UPDATE games SET created_at = ? WHERE id != 'empty-new-0000000000000000000000000'").run(old);
  db.sql.prepare("INSERT INTO requests (game_id, id, fingerprint, response) VALUES ('tried-old-0000000000000000000000000', 'r1', 'x', '{}')").run();
  db.sql.prepare("UPDATE games SET status = 'ended' WHERE id LIKE 'empty-old-%' OR id LIKE 'empty-new-%' OR id LIKE 'tried-old-%'").run();
  const deleted = await store.deleteEmptyGames({ olderThanMs: 7 * 24 * 3600 * 1000 });
  assert.equal(deleted, 1);
  const left = db.sql.prepare('SELECT id FROM games ORDER BY id').all().map(r => r.id);
  assert.ok(!left.includes('empty-old-0000000000000000000000000'));
  assert.ok(left.includes('empty-live-0000000000000000000000000'), '오래된 진행 중 방도 계속 쓸 수 있다');
  assert.equal(left.length, 4);
});

test('최종 제출: 결과에 동기 채점 방식이 남는다', async t => {
  const { request, fixCast } = start(t);
  await request('session');
  fixCast();
  const right = await request('submit', { npc: 'hwanggh', motive: '멘토링에서 사람들 앞에서 포폴을 무시당해서 복수하려고', requestId: 'grader-0001' });
  assert.equal(right.data.result.grader, 'fixture');
  await request('reset', {});
  fixCast();
  const wrong = await request('submit', { npc: 'kim', motive: '멘토링에서 사람들 앞에서 포폴을 무시당해서 복수하려고', requestId: 'grader-0002' });
  assert.equal(wrong.data.result.grader, null, '범인이 틀리면 채점하지 않는다');
});

test('질문: 같은 정상 질문에 네 용의자가 모두 대사로 응답한다', async t => {
  const { request, ask, fixCast, unlocked } = start(t);
  await request('session');
  fixCast();
  const roles = ['A', 'B', 'C', 'D'];
  const before = roles.map(role => unlocked(role));
  for (const [index, npc] of ['kim', 'hwangyc', 'won', 'hwanggh'].entries()) {
    const response = await ask(npc, '요즘 강사님이랑 무슨 일 있었어요?');
    assert.equal(response.data.status, 'accepted');
    assert.equal(response.data.remaining, 19 - index);
    assert.ok(response.data.turn.reply.trim());
    assert.doesNotMatch(response.data.turn.reply, /모욕|복수|범인/);
  }
  assert.deepEqual(roles.map(role => unlocked(role)), before);
});

test('질문 차감: 한 번에 한 질문만 받고 여러 질문은 반복해도 차감하지 않는다', async t => {
  const { db, request, ask, fixCast } = start(t);
  await request('session');
  fixCast();
  for (const input of [
    '어디 있었고 자료는 몇 시에 냈어?',
    '어디 있었어요? 누구 보셨어요?',
    '어디요? 언제요? 누구요? 왜요?',
    '몇 시에요? 누구요?',
    '어디서요? 언제요?'
  ]) {
    const response = await ask('kim', input);
    assert.equal(response.data.status, 'rejected');
    assert.equal(response.data.used, 0);
    assert.equal(response.data.remaining, 20);
  }
  db.sql.prepare('UPDATE games SET remaining = 1').run();
  const last = await ask('kim', '쉬는 시간에 어디 계셨어요?');
  assert.equal(last.data.status, 'accepted');
  assert.equal(last.data.used, 1);
  assert.equal(last.data.remaining, 0);
  assert.equal((await ask('kim', '하나 더요')).code, 409, '남은 질문이 없으면 물을 수 없다');
});

test('증거 함께 내밀기: 최대 3개를 한 질문에, 질문 수만큼만 차감, 근거가 모두 쌓임, 잘못된 묶음은 차감 없이 400', async t => {
  const { request, ask, fixCast, unlocked } = start(t);
  await request('session');
  fixCast();
  for (const spot of ['pc-devices', 'desk-usb', 'pc-chrome']) await request('investigate', { spot });
  const a0 = await ask('kim', '1시쯤 어디 계셨어요?');
  assert.equal(a0.data.remaining, 19);

  // 잘못된 묶음: 4개 이상, 같은 증거 두 번, 빈 배열, 찾지 않은 단서·없는 증언이 섞임 → 모두 400, 차감 없음
  const usblog = { type: 'clue', id: 'usblog' }, usb = { type: 'clue', id: 'usb' }, shortcut = { type: 'clue', id: 'shortcut' };
  const said = { type: 'turn', id: a0.data.turn.id };
  assert.equal((await ask('won', '이거 봐요', [usblog, usb, shortcut, said])).code, 400);
  assert.equal((await ask('won', '이거 봐요', [usblog, usblog])).code, 400);
  assert.equal((await ask('won', '이거 봐요', [])).code, 400);
  assert.equal((await ask('won', '이거 봐요', [usblog, { type: 'clue', id: 'mentoring' }])).code, 400, '찾지 않은 단서');
  assert.equal((await ask('won', '이거 봐요', [usblog, { type: 'turn', id: 'nope' }])).code, 400);
  assert.equal((await ask('won', '이거 봐요', [usblog, 'x'])).code, 400);
  assert.equal((await request('session')).data.remaining, 19);

  // 증거 3개(단서 2장 + 다른 사람 증언) + 질문 1개 → 1회 차감
  const three = await ask('won', '이 기록 보면 USB 찾으러 갔던 거죠?', [usblog, usb, said]);
  assert.equal(three.data.status, 'accepted');
  assert.equal(three.data.used, 1);
  assert.equal(three.data.remaining, 18);
  assert.ok(unlocked('C').includes('c_witness_a'));
  assert.deepEqual(three.data.turn.attach.map(a => a.type + ':' + a.id), ['clue:usblog', 'clue:usb', 'turn:' + a0.data.turn.id]);
  assert.ok(three.data.turn.attach.every(a => a.facts === undefined && a.detail === undefined), '사실 태그·카드 내용 비노출');
  // 두 장을 한 번에 보여 줬으니 다음엔 말로만 물어도 둘 다 필요한 사실(c_usb_reason)이 풀린다
  await ask('won', 'USB는 왜 비어 있었어요?');
  assert.ok(unlocked('C').includes('c_usb_reason'));
  // 새로고침해도 여러 증거가 기록에 남는다
  const turns = (await request('session')).data.turns;
  assert.equal(turns.find(x => x.id === three.data.turn.id).attach.length, 3);

  // 증거를 함께 내밀어도 별개 질문이 두 개면 차감 없이 반려한다.
  const two = await ask('hwanggh', '이 기록 설명해 주세요? 1시쯤 어디 계셨어요?', [usblog, shortcut]);
  assert.equal(two.data.status, 'rejected');
  assert.equal(two.data.used, 0);
  // 하나만 내밀면 예전처럼 객체로 온다
  const single = await ask('hwanggh', '이건요?', usb);
  assert.equal(single.data.turn.attach.id, 'usb');

  // 같은 요청 ID에 증거 순서·구성이 다르면 409 (지문에 증거 목록 포함)
  const body = { npc: 'won', question: '이거 둘 다 보세요', attach: [usblog, usb], requestId: 'multi-0001' };
  assert.equal((await request('question', body)).code, 200);
  assert.equal((await request('question', { ...body, attach: [usb, usblog] })).code, 409);
});

test('증거만 제시하는 요청은 질문 없이 저장되고 20회를 다 쓴 뒤에도 차감하지 않는다', async t => {
  const { request, ask, fixCast } = start(t);
  await request('session');
  fixCast();
  await request('investigate', { spot: 'pc-chrome' });
  for (let i = 0; i < 20; i++) {
    const response = await ask('kim', '지금 몇 시야?');
    assert.equal(response.data.remaining, 19 - i);
  }
  const response = await ask('kim', '', { type: 'clue', id: 'shortcut' });
  assert.equal(response.data.status, 'accepted');
  assert.equal(response.data.used, 0);
  assert.equal(response.data.remaining, 0);
  assert.equal(response.data.turn.question, '');
  assert.equal((await ask('kim', '지금 몇 시야?')).code, 409);
});

test('질문 차감: 차감 없는 응답이 연속 3번이면 다음 응답은 1회 차감', async t => {
  const { request, ask, fixCast } = start(t);
  await request('session');
  fixCast();
  for (let i = 0; i < 3; i++) {
    const r = await ask('kim', '/모호 ' + i);
    assert.equal(r.data.used, 0, i + '번째는 차감 없음');
    assert.equal(r.data.remaining, 20);
  }
  const fourth = await ask('kim', '/모호 3');
  assert.equal(fourth.data.status, 'clarify');
  assert.equal(fourth.data.used, 1, '네 번째 연속 무차감 응답은 1회 차감');
  const { thoughts } = await import('../lib/game/data/thoughts.mjs');
  assert.ok(thoughts.forcedCharge.some(t => fourth.data.message.endsWith(t)), '질문 한 번을 쓴 셈이라는 속마음: ' + fourth.data.message);
  assert.equal(fourth.data.remaining, 19);
  // 차감 후 연속 횟수는 초기화된다
  assert.equal((await ask('kim', '/모호 4')).data.used, 0);
  // 답한 메시지도 연속 횟수를 초기화한다
  await ask('kim', '쉬는 시간에 어디 계셨어요?');
  for (let i = 0; i < 3; i++) assert.equal((await ask('kim', '/모호 again ' + i)).data.used, 0);
});

test('속마음 안내: 되묻기·반려·오류는 고정 속마음 문장, 같은 조건을 연속 3번 충족하지 못하면 힌트 한 번', async t => {
  const { thoughts, hints } = await import('../lib/game/data/thoughts.mjs');
  const { request, ask, fixCast } = start(t);
  await request('session');
  fixCast();
  const unclear = await ask('kim', '/모호');
  assert.ok(thoughts.unclear.includes(unclear.data.message), unclear.data.message);
  const many = await ask('kim', '어디요? 언제요? 누구요? 왜요?');
  assert.ok(thoughts.tooMany.includes(many.data.message), many.data.message);

  // 포괄적인 질문 3번 → 구체성(G3) 힌트 한 번
  const vague = [];
  for (const q of ['쉬는 시간에 뭐 하셨어요?', '그때 뭐 하셨는지 말해 주세요', '그냥 아는 거 다 말해 주세요']) vague.push((await ask('hwangyc', q)).data);
  assert.deepEqual(vague.map(v => v.status), ['accepted', 'accepted', 'accepted']);
  assert.equal(vague[0].thought, undefined);
  assert.equal(vague[1].thought, undefined);
  assert.ok(hints.G3.includes(vague[2].thought), '세 번째에 구체성 힌트: ' + vague[2].thought);
  const next = await ask('hwangyc', '또 뭐 하셨어요?');
  assert.equal(next.data.thought, undefined, '구체성 힌트를 보여 준 뒤에는 다시 세기 시작한다');

  // AI 연결 실패: 기술 원인 대신 속마음
  env.OPENAI_API_KEY = 'test-only';
  globalThis.fetch = async () => { throw new TypeError('network down'); };
  const failed = await ask('kim', '쉬는 시간에 어디 계셨어요?');
  delete env.OPENAI_API_KEY;
  assert.equal(failed.code, 502);
  assert.ok(thoughts.aiError.includes(failed.data.error), failed.data.error);
});
