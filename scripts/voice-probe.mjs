// 캐릭터 말투 비교 (실제 모델, 유료 호출, 기본 최대 8회).
// 같은 역할(C)·같은 상태·같은 질문에 사람만 바꿔 답변 초안만 받는다. 판정·검증은 부르지 않는다.
//   node --env-file=.env scripts/voice-probe.mjs [--max-calls=8]
// 결과: 화면 출력, 호출마다 docs/game/eval/ai-calls.jsonl 에도 남는다.
import { modelFromEnv } from '../lib/ai/llm.mjs';
import { budgeted } from '../lib/ai/budget.mjs';
import * as P from '../lib/ai/prompts.mjs';
import { characterIds, characters } from '../lib/game/data/characters.mjs';
import { initialState, factView, newCasting } from '../lib/game/game.mjs';

const { mode, model: rawModel } = modelFromEnv(process.env, { maxWaitMs: 20000, maxRetries: 1 });
if (mode === 'fixture') {
  console.error('OPENAI_API_KEY 가 필요합니다 (.env).');
  process.exit(1);
}
const MAX = Number(process.argv.find(a => a.startsWith('--max-calls='))?.split('=')[1] ?? 8);
let calls = 0;
const ledgered = budgeted(rawModel, { label: 'voice-probe' });
const model = async (task, req) => {
  if (++calls > MAX) throw new Error(`이 스크립트의 호출 상한 ${MAX}회`);
  return ledgered(task, req);
};

const ROLE = 'C';
const questions = [
  { kind: 'case', q: '점심시간에 어디 계셨어요?' },
  { kind: 'chat', q: '요즘 학원 다니는 거 어때요?' }
];
const { cast: baseCast, victim } = newCasting();
for (const person of characterIds) {
  // 이 사람이 C 역할을 맡도록 배정을 바꾼다 (C에 있던 사람과 자리 교환)
  const cast = { ...baseCast };
  const other = Object.keys(cast).find(r => r !== '_alibi' && cast[r] === person);
  [cast[other], cast[ROLE]] = [cast[ROLE], person];
  const game = { id: 'voice-probe', cast, victim, state: initialState(cast._alibi ?? 'A') };
  const view = factView(ROLE, game.state[ROLE]);
  for (const { kind, q } of questions) {
    const r = await model('draft', {
      tier: 'main', maxTokens: 400,
      system: P.draftSystem(game, ROLE),
      user: P.draftUser({ game, view, history: [], attachment: null, kind, repeat: false, question: q, questions: [q] }),
      schema: P.DRAFT_SCHEMA
    });
    console.log(`[${characters[person].name}] (${kind}) ${q}\n   → ${r.value.reply}`);
  }
}
