// 말투·태도 비교 (실제 모델, 유료 호출, 기본 최대 8회). 답변 초안만 받는다(판정·검증은 부르지 않는다).
// 1) 같은 역할 × 네 사람: 태도는 같고 말투는 달라야 한다.
// 2) 같은 사람 × 네 역할: 말투는 같고 태도는 달라야 한다.
//   node --env-file=.env scripts/voice-probe.mjs [--max-calls=8] [--role=C] [--person=won]
// 호출마다 docs/game/eval/ai-calls.jsonl 에도 남는다.
import { modelFromEnv } from '../lib/ai/llm.mjs';
import { budgeted } from '../lib/ai/budget.mjs';
import * as P from '../lib/ai/prompts.mjs';
import { characterIds, characters } from '../lib/game/data/characters.mjs';
import { roleIds, roles } from '../lib/game/data/case.mjs';
import { initialState, factView, newCasting } from '../lib/game/game.mjs';

const { mode, model: rawModel } = modelFromEnv(process.env, { maxWaitMs: 20000, maxRetries: 1 });
if (mode === 'fixture') {
  console.error('OPENAI_API_KEY 가 필요합니다 (.env).');
  process.exit(1);
}
const arg = (name, dflt) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? dflt;
const MAX = Number(arg('max-calls', 8));
const ROLE = arg('role', 'C');
const PERSON = arg('person', 'won');
let calls = 0;
const ledgered = budgeted(rawModel, { label: 'voice-probe' });
const model = async (task, req) => {
  if (++calls > MAX) throw new Error(`이 스크립트의 호출 상한 ${MAX}회`);
  return ledgered(task, req);
};

const { cast: baseCast, victim } = newCasting();
/** person 이 role 을 맡도록 배정을 바꾼다 (그 역할에 있던 사람과 자리 교환) */
function castWith(person, role) {
  const cast = { ...baseCast };
  const other = roleIds.find(r => cast[r] === person);
  [cast[other], cast[role]] = [cast[role], person];
  return cast;
}
async function ask(person, role, q) {
  const cast = castWith(person, role);
  const game = { id: 'voice-probe', cast, victim, state: initialState(cast._alibi ?? 'A') };
  const view = factView(role, game.state[role]);
  const input = { game, roleId: role, view, history: [], attachment: [], question: q };
  const r = await model('draft', {
    tier: 'main', maxTokens: 400,
    system: role === 'D' ? [...P.draftSystem(game, role), ...P.draftContext(input)] : P.draftSystem(game, role),
    user: P.draftUser(input),
    schema: P.dialogueSchema([...view.active, ...view.fresh])
  });
  console.log(`  [${characters[person].name} / ${roles[role].title}] → ${r.value.reply}`);
}

const pressQ = '점심때 진짜 계속 그 자리에 있었어? 좀 이상한데.';
console.log(`1) 같은 역할(${roles[ROLE].title}) × 네 사람, 추궁: "${pressQ}"`);
for (const person of characterIds) await ask(person, ROLE, pressQ);
const caseQ = '점심시간에 어디 있었어?';
console.log(`2) 같은 사람(${characters[PERSON].name}) × 네 역할, 사건 질문: "${caseQ}"`);
for (const role of roleIds) await ask(PERSON, role, caseQ);
