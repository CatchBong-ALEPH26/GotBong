// LLM 클라이언트. 모든 호출은 같은 모양: model(task, { tier, system, user, schema, maxTokens, meta, cacheKey })
// system 은 문자열 또는 문자열 배열(고정 앞부분 → 작업 지시 순서. 캐시 친화 배치, prompts.mjs 참고).
// cacheKey 는 같은 앞부분을 쓰는 요청 묶음 이름 (OpenAI prompt_cache_key).
//   → { value, metric: { task, model, ms, inputTokens, outputTokens, cachedTokens } }
// tier: 'main'(대사 초안) | 'fast'(해금 판정·답변 검증·동기 채점)
// meta 는 고정 응답 모델(fixture)만 쓰는 구조화 정보다. Gemini 에는 보내지 않는다.

import { performance } from 'node:perf_hooks';
import { needAtoms } from '../game/game.mjs';

export class LlmError extends Error {}

/** 호출 하나의 시간 제한과, 질문 전체의 마감(signal)을 함께 건다. */
function callSignal(ms, deadline) {
  const own = AbortSignal.timeout(ms);
  return deadline ? AbortSignal.any([own, deadline]) : own;
}

/** 마감까지 wait 만큼 기다릴 시간이 남았는지. 마감이 없으면 항상 참. */
function timeLeft(deadline, wait) {
  return !deadline || (!deadline.aborted && (deadline.deadlineAt ?? Infinity) - Date.now() > wait);
}

/** 성공 응답의 본문이 JSON이 아니면 서버 오류(500) 대신 LlmError(502)로 바꾼다. */
async function readJson(response) {
  try {
    return await response.json();
  } catch {
    throw new LlmError('AI 응답 형식이 올바르지 않습니다.');
  }
}

/** 질문 1회 전체의 마감. 브라우저가 기다리다 같은 요청을 다시 보내기 전에 끝내기 위함. */
export function deadlineSignal(ms) {
  const signal = AbortSignal.timeout(ms);
  signal.deadlineAt = Date.now() + ms;
  return signal;
}

function thinkingConfig(value) {
  if (!value) return undefined;
  return /^\d+$/.test(value) ? { thinkingBudget: Number(value) } : { thinkingLevel: value };
}

/** 구조화 출력의 형식 검사 (중첩 객체·배열·정수·enum). 모델이 목록 밖의 값을 내면 오류로 본다. */
export function checkSchema(value, schema) {
  if (schema.anyOf) return schema.anyOf.some(branch => checkSchema(value, branch));
  switch (schema.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      return (schema.required ?? Object.keys(schema.properties)).every(k => checkSchema(value[k], schema.properties[k]));
    case 'array':
      return Array.isArray(value) && value.every(x => checkSchema(x, schema.items));
    case 'integer':
      if (!Number.isInteger(value)) return false;
      break;
    default:
      if (typeof value !== schema.type) return false;
  }
  return !schema.enum || schema.enum.includes(value);
}

/**
 * @param {{ key: string, mainModel: string, fastModel: string, mainThinking?: string, fastThinking?: string }} options
 */
/** 429 응답에서 권장 대기 시간(ms)을 읽는다. RetryInfo.retryDelay 또는 본문의 "retry in Ns" */
function retryDelayMs(body) {
  const info = body?.error?.details?.find(d => d.retryDelay)?.retryDelay;
  const text = info ?? body?.error?.message?.match(/retry in ([\d.]+)s/i)?.[1];
  const sec = parseFloat(String(text ?? '').replace(/s$/, ''));
  return Number.isFinite(sec) ? Math.ceil(sec * 1000) + 250 : null;
}

/**
 * 한도 초과(429) 시 권장 대기 시간만큼 기다렸다 재시도한다.
 * maxWaitMs 를 넘는 대기가 필요하면 바로 오류를 낸다 (게임 중 플레이어를 오래 붙잡지 않기 위해).
 */
export function createGemini({ key, mainModel, fastModel, mainThinking, fastThinking, maxWaitMs = 12000, maxRetries = 2 }) {
  for (const m of [mainModel, fastModel]) {
    if (!/^[a-zA-Z0-9.-]+$/.test(m)) throw new Error('모델 이름 형식이 올바르지 않습니다: ' + m);
  }
  const models = { main: mainModel, fast: fastModel };
  const thinking = { main: thinkingConfig(mainThinking), fast: thinkingConfig(fastThinking) };

  return async (task, { tier, system, user, schema, maxTokens, signal }) => {
    const model = models[tier];
    const start = performance.now();
    // 생각(thinking) 토큰도 출력 한도에 포함되므로, 생각을 켰으면 여유를 둔다.
    const budget = thinking[tier]?.thinkingBudget;
    const outTokens = thinking[tier] && budget !== 0 ? maxTokens + 2000 : maxTokens;
    let response;
    for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          signal: callSignal(30000, signal),
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: [system].flat().join('\n\n') }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: schema,
              maxOutputTokens: outTokens,
              ...(thinking[tier] ? { thinkingConfig: thinking[tier] } : {})
            }
          })
        });
    } catch (error) {
      throw new LlmError(error.name === 'TimeoutError' ? 'AI 응답 시간이 초과됐습니다.' : 'AI 서버에 연결하지 못했습니다.');
    }
    if (response.status !== 429 || attempt >= maxRetries) break;
    const wait = retryDelayMs(await response.json().catch(() => null)) ?? 2000 * (attempt + 1);
    if (wait > maxWaitMs || !timeLeft(signal, wait)) break;
    await new Promise(r => setTimeout(r, wait));
    }
    if (!response.ok) {
      throw new LlmError(response.status === 429
        ? 'AI 사용량 한도에 도달했습니다. 잠시 뒤 다시 시도해 주세요.'
        : 'AI 요청 오류 (HTTP ' + response.status + '). 모델 설정과 API 키를 확인해 주세요.');
    }
    const result = await readJson(response);
    const candidate = result.candidates?.[0];
    if (candidate?.finishReason !== 'STOP') throw new LlmError('AI 답변이 완성되지 않았습니다 (' + (candidate?.finishReason ?? '응답 없음') + ').');
    const raw = candidate.content?.parts?.filter(p => !p.thought).map(p => p.text ?? '').join('');
    let value;
    try { value = JSON.parse(raw); } catch { throw new LlmError('AI 응답 형식이 올바르지 않습니다.'); }
    if (!checkSchema(value, schema)) throw new LlmError('AI 응답 형식이 올바르지 않습니다.');
    const usage = result.usageMetadata ?? {};
    return {
      value,
      metric: {
        task, model, ms: Math.round(performance.now() - start),
        inputTokens: usage.promptTokenCount ?? null,
        outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) || null,
        cachedTokens: usage.cachedContentTokenCount ?? 0
      }
    };
  };
}

// ── 고정 응답 모델 (API 키 없이 실행·자동 테스트용) ─────────────
// 실제 언어 이해를 하지 않는다. 해금 판정은 근거(첨부·지난 첨부)와 사실별 핵심 요소 키워드(case.mjs 의 keywords)로
// 흉내 낸다: 근거를 갖춘 질문은 만점, 근거 없는 질문은 낮은 점수. 대사는 사실 문장을 이어 붙여 만든다.

const CHAT_WORDS = ['안녕', '점심', '좋아하', '취미', '요즘', '날씨', '배고'];
const ACCUSE_WORDS = ['네가 했', '당신이 했', '범인', '거짓말', '솔직히'];

/** 물음표로 질문을 나눈다. 물음표가 없으면 한 질문. */
function splitQuestions(text) {
  return text.split(/[?？]+/).map(s => s.trim()).filter(s => /[\p{L}\p{N}]/u.test(s));
}

function fixtureJudge(meta) {
  const parts = splitQuestions(meta.question);
  const q = parts[0];
  if (!q || meta.question.includes('/모호')) return { task: 'judge', status: 'unclear' };
  if (parts.length > 1 || /어디[^?]*고[, ]+.*몇\s*시/.test(q)) return { task: 'judge', status: 'multiple' };
  const open = meta.facts.filter(f => ['available', 'blocked'].includes(meta.statuses.find(x => x.id === f.id).status));
  const byAvailability = [...open].sort((x, y) =>
    (meta.statuses.find(s => s.id === y.id).status === 'available') - (meta.statuses.find(s => s.id === x.id).status === 'available'));
  const fromAttach = f => needAtoms(f.needs).some(atom => meta.evidenceNow.includes(atom));
  const hit = f => f.keywords.some(w => q.includes(w));
  const hasEntryRecord = meta.evidenceNow.some(atom => atom.startsWith('log:'));
  const asksAboutEvidence = /[?？]|[까어죠요][.!]?$/.test(q.trim())
    && (/이 (?:기록|증거|사람|말|메시지|바로가기|USB)|말대로|봤다|내밀/.test(q)
      || (hasEntryRecord && /들어|입실|돌아/.test(q)));
  const pick = byAvailability.find(f => fromAttach(f) && (hit(f) || asksAboutEvidence))
    ?? byAvailability.find(hit)
    ?? null;
  const accuse = ACCUSE_WORDS.some(w => q.includes(w));
  const kind = accuse ? 'accuse' : /어디|기록|입실|외출|제출|나가|냈/.test(q) ? 'case'
    : CHAT_WORDS.some(w => q.includes(w)) ? 'chat' : 'case';
  const recentMentoring = /멘토링|칭찬|피드백|강사님.*무슨 일/.test(q);
  const relevantFacts = meta.statuses.filter(({ id, status }) => {
    if (!['start', 'opened'].includes(status)) return false;
    const where = /어디|장소/.test(q);
    if (/^a_lunch_|^d_alibi_|^c_lunch$/.test(id)) return where;
    if (/^a_receipt_/.test(id)) return /영수증/.test(q);
    if (['a_praise', 'd_mood'].includes(id)) return recentMentoring;
    if (id === 'c_usb_morning') return /USB|강사님.*무슨 일/.test(q);
    if (id === 'b_study') return where && !/화장실|외출/.test(q);
    if (id === 'b_studylog') return /기록|입실|들어갔|나가|나왔/.test(q) || (/외출/.test(q) && !/봤/.test(q));
    if (id === 'b_submit') return /제출|알림|자료.*냈/.test(q);
    return meta.facts.find(f => f.id === id)?.keywords.some(w => q.includes(w));
  }).map(f => f.id);
  const assessment = {
    relevantFacts,
    reason: pick ? '테스트용: 질문과 관련된 증언' : '테스트용: 겨냥한 사실 없음',
    kind,
    repeat: meta.recentQuestions.some(r => r.includes(q)),
    target: pick?.id ?? 'none'
  };
  return { task: 'judge', status: 'single', assessment };
}

export async function fixture(task, { meta }) {
  let value;
  if (task === 'judge') {
    const result = fixtureJudge(meta);
    value = { status: result.status, kind: result.assessment?.kind ?? 'case', target: result.assessment?.target ?? 'none' };
  } else if (task === 'draft') {
    const q = meta.question;
    const parts = splitQuestions(q);
    const question = parts[0] ?? '';
    const status = meta.evidenceOnly ? 'single'
      : !question || q.includes('/모호') ? 'unclear'
      : parts.length > 1 || /어디[^?]*고[, ]+.*몇\s*시/.test(question) ? 'multiple' : 'single';
    const matches = fact => {
      const id = fact.id;
      if (meta.mandatory.includes(id)) return true;
      if (id.startsWith('a_lunch_')) return /어디|누구랑|누구와|식당|점심.*행적/.test(q);
      if (id.startsWith('a_receipt_')) return /영수증|추가 주문/.test(q);
      if (id === 'a_praise') return /칭찬|멘토링|피드백/.test(q);
      if (id === 'a_correction') return /칭찬|지적|고치|멘토링/.test(q);
      if (id === 'a_message_hint') return /칭찬|지적|고치|멘토링/.test(q);
      if (id === 'a_message') return /메시지|푸념|폰/.test(q) && !/칭찬|멘토링/.test(q);
      if (id === 'b_study') return /어디|장소|점심.*(행적|자습실)/.test(q);
      if (id === 'b_studylog') return /기록|입실/.test(q) || (/외출|나갔/.test(q) && !/봤|화장실/.test(q));
      if (id === 'b_submit') return /제출|자료|알림/.test(q);
      if (id === 'b_witness') return /외출|화장실|뒷모습|봤|빈자리/.test(q);
      if (id === 'c_lunch') return /돌아|행적|식당|나갔|어디/.test(q);
      if (id === 'c_usb_morning') return /USB|자료/.test(q);
      if (id.startsWith('c_witness_')) return /USB.*(두고|찾)|돌아|들어|입실|목격|봤|자리.*누구|누가.*자리|기록/.test(q);
      if (id === 'c_usb_reason') return /USB.*(비었|비운|이유|두고)|왜.*(비|찾)/.test(q);
      if (id.startsWith('d_alibi_')) return /어디|점심|같이|포폴/.test(q);
      if (id === 'd_mood') return /멘토링|기분|포폴/.test(q);
      return fact.keywords?.some(word => q.includes(word));
    };
    const selected = meta.modelFacts.filter(matches);
    const lines = selected.map(fact => fact.say.replace(/\s*\([^()]*\)/g, '').trim());
    const kind = meta.evidenceOnly ? 'case'
      : ACCUSE_WORDS.some(word => q.includes(word)) ? 'accuse'
      : CHAT_WORDS.some(word => q.includes(word)) && !selected.length ? 'chat' : meta.kind;
    const scene = /지금.*몇\s*시/.test(q) ? '지금은 오후 2시 5분쯤이야.'
      : /어제.*(저녁|먹)/.test(q) && meta.memories.length ? meta.memories[0] : '';
    value = { status, kind, disclosed: selected.map(fact => fact.id), emotion: meta.mandatory.length ? '당황' : '기본',
      reply: q === '/검증실패' ? '' : lines.join(' ') || scene || (kind === 'chat' ? '(잡담 답변)' : '그건 잘 모르겠어.') };

  } else if (task === 'motive') {
    // 멘토링 모욕 + 복수를 모두 담아야 일치. 여러 동기를 나열해 키워드만 맞추는 답(예: "모욕 복수 질투 장난")은 불일치 (MOTIVE_RULES).
    value = {
      match: /모욕|무시|폭언|망신|창피|면박|딴 ?거 알아보/.test(meta.answer) && /복수|앙갚음|되갚|갚으|보복|당해 ?봐/.test(meta.answer)
        && !/장난|질투/.test(meta.answer)
    };
  } else {
    throw new Error('알 수 없는 작업: ' + task);
  }
  return { value, metric: { task, model: 'fixture', ms: 0, inputTokens: null, outputTokens: null, cachedTokens: 0 } };
}

// ── OpenAI (Chat Completions + Structured Outputs) ─────────────

/** strict 모드는 모든 객체에 additionalProperties:false 와 전체 required 가 필요하다 */
function strictSchema(schema) {
  if (schema?.anyOf) return { ...schema, anyOf: schema.anyOf.map(strictSchema) };
  if (schema?.type === 'object') {
    return {
      ...schema,
      additionalProperties: false,
      required: Object.keys(schema.properties),
      properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, strictSchema(v)]))
    };
  }
  if (schema?.type === 'array') return { ...schema, items: strictSchema(schema.items) };
  return schema;
}

/**
 * @param {{ key, mainModel, fastModel, mainReasoning?, fastReasoning?, maxWaitMs?, maxRetries? }} options
 *  mainReasoning/fastReasoning: 추론 모델용 reasoning_effort (none|minimal|low|medium|high). 비우면 보내지 않음
 */
/**
 * cache: { key?: boolean, retention?: 'in_memory' | '24h' }
 *  key=true 면 요청의 cacheKey 를 prompt_cache_key 로 보낸다 (같은 게임·NPC 묶음, 캐시 라우팅).
 *  retention 은 지정했을 때만 prompt_cache_retention 으로 보낸다 (모델마다 지원이 다르다. 문서 12.9).
 */
export function createOpenAI({ key, mainModel, fastModel, mainReasoning, fastReasoning, maxWaitMs = 12000, maxRetries = 2, cache = { key: true } }) {
  for (const m of [mainModel, fastModel]) {
    if (!/^[a-zA-Z0-9._-]+$/.test(m)) throw new Error('모델 이름 형식이 올바르지 않습니다: ' + m);
  }
  const models = { main: mainModel, fast: fastModel };
  const reasoning = { main: mainReasoning, fast: fastReasoning };

  return async (task, { tier, system, user, schema, maxTokens, signal, cacheKey }) => {
    const model = models[tier];
    const start = performance.now();
    const messages = [...[system].flat().map(content => ({ role: 'system', content })), { role: 'user', content: user }];
    let response;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          signal: callSignal(45000, signal),
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({
            model,
            messages,
            ...(cache.key && cacheKey ? { prompt_cache_key: cacheKey } : {}),
            ...(cache.retention ? { prompt_cache_retention: cache.retention } : {}),
            response_format: { type: 'json_schema', json_schema: { name: task, strict: true, schema: strictSchema(schema) } },
            // 추론 모델은 추론 토큰도 이 한도에 포함되므로 여유를 둔다
            max_completion_tokens: reasoning[tier] && reasoning[tier] !== 'none' ? maxTokens + 2000 : maxTokens,
            ...(reasoning[tier] ? { reasoning_effort: reasoning[tier] } : {})
          })
        });
      } catch (error) {
        throw new LlmError(error.name === 'TimeoutError' ? 'AI 응답 시간이 초과됐습니다.' : 'AI 서버에 연결하지 못했습니다.');
      }
      if (response.status !== 429 || attempt >= maxRetries) break;
      const header = Number(response.headers.get('retry-after-ms')) || Number(response.headers.get('retry-after')) * 1000;
      const wait = header ? header + 250 : 2000 * (attempt + 1);
      if (wait > maxWaitMs || !timeLeft(signal, wait)) break;
      await new Promise(r => setTimeout(r, wait));
    }
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw new LlmError(response.status === 429
        ? 'AI 사용량 한도에 도달했습니다. 잠시 뒤 다시 시도해 주세요.'
        : 'AI 요청 오류 (HTTP ' + response.status + (detail?.error?.code ? ', ' + detail.error.code : '') + '). 모델 설정과 API 키를 확인해 주세요.');
    }
    const result = await readJson(response);
    const choice = result.choices?.[0];
    if (choice?.message?.refusal) throw new LlmError('AI가 답변을 거부했습니다.');
    if (choice?.finish_reason !== 'stop') throw new LlmError('AI 답변이 완성되지 않았습니다 (' + (choice?.finish_reason ?? '응답 없음') + ').');
    let value;
    try { value = JSON.parse(choice.message.content); } catch { throw new LlmError('AI 응답 형식이 올바르지 않습니다.'); }
    if (!checkSchema(value, schema)) throw new LlmError('AI 응답 형식이 올바르지 않습니다.');
    const usage = result.usage ?? {};
    return {
      value,
      metric: {
        task, model, ms: Math.round(performance.now() - start),
        inputTokens: usage.prompt_tokens ?? null,
        outputTokens: usage.completion_tokens ?? null,
        cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0
      }
    };
  };
}

// ── 환경변수로 모델 선택 ─────────────────────────────────────
// LLM_PROVIDER=openai|gemini (비우면 OPENAI_API_KEY → GEMINI_API_KEY → 고정 응답 순)

export function modelFromEnv(env, overrides = {}) {
  const provider = env.LLM_PROVIDER || (env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : 'fixture');
  if (provider === 'openai') {
    if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY 가 없습니다.');
    const defaultModel = 'gpt-6-luna';
    const mainModel = env.OPENAI_MODEL_MAIN || env.OPENAI_MODEL || defaultModel;
    const fastModel = env.OPENAI_MODEL_FAST || env.OPENAI_MODEL || defaultModel;
    return {
      mode: 'openai', mainModel, fastModel,
      model: createOpenAI({
        key: env.OPENAI_API_KEY.trim(), mainModel, fastModel,
        // 판정·대사·검증이 한 질문의 제한 시간 안에 이어지도록 Luna의 추론 강도를 낮게 잡는다.
        mainReasoning: env.OPENAI_REASONING_MAIN || (mainModel === defaultModel ? 'low' : undefined),
        fastReasoning: env.OPENAI_REASONING_FAST || (fastModel === defaultModel ? 'low' : undefined),
        // OPENAI_CACHE_KEY=off 로 prompt_cache_key 를 끌 수 있다. OPENAI_CACHE_RETENTION=in_memory|24h 는 지정할 때만 보낸다
        cache: { key: env.OPENAI_CACHE_KEY !== 'off', retention: env.OPENAI_CACHE_RETENTION || undefined },
        ...overrides
      })
    };
  }
  if (provider === 'gemini') {
    if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY 가 없습니다.');
    const fallback = env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
    const mainModel = env.GEMINI_MODEL_MAIN || fallback;
    const fastModel = env.GEMINI_MODEL_FAST || fallback;
    return {
      mode: 'gemini', mainModel, fastModel,
      model: createGemini({
        key: env.GEMINI_API_KEY.trim(), mainModel, fastModel,
        mainThinking: env.GEMINI_THINKING_MAIN, fastThinking: env.GEMINI_THINKING_FAST, ...overrides
      })
    };
  }
  return { mode: 'fixture', mainModel: 'fixture', fastModel: 'fixture', model: fixture };
}
