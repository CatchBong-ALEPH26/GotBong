"use client";

// 게임 API(app/api/*)에 붙는 게임 상태. 명세: docs/game/HANDOFF.md §3, 연결 안내: docs/game/INTEGRATION.md
// 서버가 아는 것: 사건 소개, 단서 카드(현장 4장 + 대화 2장), 용의자, 대화 기록, 남은 질문, 결과, 현장에서 찾은 단서(found).
// 화면만 아는 것(이 브라우저의 localStorage): 수사 시작 여부, 단서를 찾은 시각·자리, 밑줄 메모, 연필 선, 내가 낸 답.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccessLog, Accusation, Contradiction, Emotion, Evidence, GameView, Material, Message, Note, PublicScenario } from "@/lib/view/types";
import { ACCESS_LOG_ICON, CLUE_META, RULES, SPOT_TEXT, SUGGESTIONS, TESTIMONY_ICON, art, classroom, closeups, fillVictim } from "@/lib/scene/classroom";
import { isNewCase, previewApi, startPreview } from "@/lib/preview/ransomware";

// ---------- 서버 응답 형태 (HANDOFF.md §3) ----------
type ServerAttachOne = { type: "clue" | "record"; id: string; title: string } | { type: "turn"; id: string; npc: string; reply: string };
/** 내민 증거. 없으면 null, 하나면 객체, 여러 개(최대 3)를 함께 내밀었으면 배열 */
type ServerAttach = ServerAttachOne | ServerAttachOne[] | null;
type ServerClue = { id: string; title: string; detail?: string };
export type ServerTurn = {
  id: string;
  npc: string;
  question: string;
  reply: string;
  emotion: string;
  attach: ServerAttach;
  /** 이 대화에서 상대가 보여 준 자료 (영수증, 이용 기록 등. 선택 필드) */
  material?: Material;
  /** 이 대화에서 새로 얻은 단서 카드 (선택 필드) */
  gained?: ServerClue;
};
export type ServerResult = {
  score: 0 | 1;
  points?: 0 | 50 | 100 | 120;
  grader?: "fixture" | "gemini" | "openai" | null;
  truth: string;
  cast: { npc: string; name: string; role: string; title: string; culprit?: boolean }[];
  /** 등급 S/A/B/C (선택 필드) */
  grade?: string | null;
  /** 밝혀낸 모순 (제출 뒤에만 옴, 화면 표시는 아직 없음) */
  progress?: { solved: { id: string; title: string }[]; total: number };
};
export type Session = {
  intro: string;
  victim: string;
  /** 단서 카드. detail 은 찾은 단서에만 온다 (이름이 든 단서가 찾기 전에 새지 않게) */
  clues: ServerClue[];
  npcs: { id: string; name: string; summary: string }[];
  mode: GameView["mode"];
  /** 화면 미리보기(가짜 서버)가 만든 응답 */
  preview?: boolean;
  /** 이 게임의 메모 저장 칸 이름 (서버가 게임 ID로 만든 되돌릴 수 없는 값) */
  gameKey?: string;
  remaining: number;
  maxQuestions: number;
  turns: ServerTurn[];
  /** 서버에 기록된, 현장에서 찾은 단서 카드 id. 질문에는 이 단서만 내밀 수 있다 (예전 서버면 없음) */
  found?: string[];
  /** 조회한 출입기록 (선택 필드, 조회 전이면 없음) */
  records?: AccessLog[];
  result: ServerResult | null;
  /** 차단된 방이면 { reason, message } (선택 필드) */
  closed?: { reason: "expired" | "admin"; message: string };
};

type Local = {
  started: boolean;
  found: Record<string, number>; // 단서 id → 찾은 시각
  spots: Record<string, string>; // 단서 id → 찾은 곳 (모니터 단서는 누구 자리인지 보여 주려고)
  checked: string[];
  notes: Note[];
  contradictions: Contradiction[];
  mine: Accusation | null;
  secured: Record<string, number>; // 확보한 출입기록 순번 → 확보한 시각
  revealed: string[]; // 수첩에서 뒤집어 정체를 확인한 단서 id (보조배터리)
};
const emptyLocal: Local = { started: false, found: {}, spots: {}, checked: [], notes: [], contradictions: [], mine: null, secured: {}, revealed: [] };

/** record: 출입통제 장치를 조회했을 때의 출입기록 */
export type InvestigateResult = { evidence: Evidence | null; isNew: boolean; text: string; record?: AccessLog };
/** used: 이번에 쓴 질문 수, thought: 반복 실패 힌트(탐정 속마음). 둘 다 서버의 선택 필드 */
export type AskResult = { type: "answer"; message: Message; used?: number; thought?: string } | { type: "notice"; text: string; used?: number };

export type GameActions = {
  beginInvestigation: () => void;
  investigate: (spotId: string) => Promise<InvestigateResult>;
  /** 출입기록 한 줄을 물증으로 확보한다 (이 브라우저에만 기억, 내밀 때 서버가 조회 여부를 확인한다) */
  secureRecord: (no: string) => void;
  /** 뒤집어 보면 정체가 드러나는 단서(보조배터리)를 뒤집어 본다 (이 브라우저에만 기억) */
  reveal: (clueId: string) => void;
  /** clueIds: 함께 내미는 증거 (최대 MAX_EVIDENCE 개, 없으면 빈 배열) */
  ask: (input: { suspectId: string; question: string; clueIds: string[] }) => Promise<AskResult>;
  pinNote: (messageId: string, text: string) => void;
  unpinNote: (noteId: string) => void;
  addContradiction: (a: string, b: string, memo: string) => void;
  removeContradiction: (id: string) => void;
  /** 제출하고 결과(해결/미해결)를 돌려준다. */
  accuse: (a: Accusation) => Promise<"win" | "lose">;
  reset: () => Promise<void>;
};

/** 화면에 보여 줄 수 있는 오류 (서버의 error 문장 그대로). */
export class ApiError extends Error {
  /** closed: 방이 차단돼 새 게임만 가능할 때 서버가 알려 주는 이유 */
  constructor(public status: number, message: string, public closed?: "expired" | "admin") {
    super(message);
  }
}

/** 응답을 이만큼 기다려도 안 오면 끊는다. 서버의 질문 마감(25초)보다 넉넉하게. */
const TIMEOUT_MS = 40_000;

/** 실제 서버가 아직 예전 사건을 주면 켠다. 켜지면 모든 요청이 화면 미리보기(lib/preview)로 간다. */
let usePreview = false;

async function api<T>(path: string, body?: unknown): Promise<T> {
  if (usePreview) return (await previewApi(path, body)) as T;
  let res: Response;
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    res = await fetch(path, body === undefined ? { cache: "no-store", signal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw new ApiError(0, "대답이 너무 늦다. 잠시 뒤에 다시 해 보자.");
    throw new ApiError(0, "연락이 닿지 않는다. 연결 상태를 확인하고 다시 해 보자.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? (res.status >= 500 ? "잠깐 정신이 멍했다. 조금 뒤에 다시 해 보자." : "뭔가 어긋났다. 다시 해 보자."), data?.closed);
  // 성공 응답인데 JSON 객체가 아니면(HTML 오류 페이지 등) 성공으로 다루지 않는다.
  if (!data || typeof data !== "object") throw new ApiError(res.status, "무슨 말인지 알아듣지 못했다. 잠시 뒤에 다시 해 보자.");
  return data as T;
}

/** 저장이 막혀 있거나 가득 차도 게임은 계속된다 (이번 화면에서만 기억). */
function saveLocal(key: string, value: Local) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 저장 실패는 무시 */
  }
}

const EMOTION: Record<string, Emotion> = { 기본: "neutral", 당황: "flustered", 화남: "angry", 웃음: "smile" };
const uid = () => crypto.randomUUID();
const short = (s: string, n = 18) => (s.length > n ? s.slice(0, n) + "…" : s);
/** 게임마다 메모 저장 칸을 따로 쓴다. 서버가 준 게임 키를 쓰고, 예전 서버면 피해자 이름으로 나눈다. */
const storageKey = (s: Session) => (s.gameKey ? `gotbong:game:${s.gameKey}` : `gotbong:${s.victim}`);

function loadLocal(key: string): Local {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...emptyLocal, ...JSON.parse(raw) } : emptyLocal;
  } catch {
    return emptyLocal;
  }
}

function buildScenario(s: Session): PublicScenario {
  const v = (t: string) => fillVictim(t, s.victim);
  const scene = {
    ...classroom,
    hotspots: classroom.hotspots.map((h) => ({ ...h, label: v(h.label) })),
    people: classroom.people.filter((p) => s.npcs.some((n) => n.id === p.suspectId)),
  };
  const cus = Object.fromEntries(
    Object.entries(closeups).map(([id, c]) => [id, c.kind === "image" ? { ...c, title: v(c.title), hotspots: c.hotspots.map((h) => ({ ...h, label: v(h.label) })) } : { ...c, title: v(c.title) }]),
  );
  return {
    title: "랜섬웨어 사건",
    intro: s.intro,
    victim: s.victim,
    rules: RULES,
    scenes: [scene],
    closeups: cus,
    emptyText: "특별한 건 없어 보인다.",
    suspects: s.npcs.map((n) => ({ id: n.id, name: n.name, role: n.summary, ...art(n.id) })),
    suggestions: SUGGESTIONS.map(v),
  };
}

function clueEvidence(s: Session, id: string, foundAt: number, revealed: string[] = []): Evidence | null {
  const c = s.clues.find((x) => x.id === id);
  if (!c) return null;
  const meta = CLUE_META[id];
  // 겉보기와 정체가 다른 물건: 뒤집어 보기 전에는 겉보기 글과 앞면 그림, 뒤집어 본 뒤에는 서버 카드 내용과 뒷면 그림
  const rv = meta?.reveal;
  const done = !!rv && revealed.includes(id);
  return {
    id,
    kind: "scene",
    name: rv && done ? rv.name : c.title,
    text: rv && !done ? rv.cover : c.detail ?? "",
    ...(rv ? { image: done ? rv.back : rv.front, reveal: { done } } : {}),
    icon: meta?.icon ?? TESTIMONY_ICON,
    form: meta?.form ?? "paper",
    place: fillVictim(meta?.place ?? "", s.victim),
    order: meta?.order ?? null,
    timeLabel: meta?.timeLabel,
    exact: false,
    foundAt,
  };
}

/** 확보한 출입기록 줄 → 수첩 물증. 사건 순서 쪽에는 기록된 정확한 시각으로 놓인다. */
export const recordEvidenceId = (log: AccessLog, no: string) => `rec:${log.id}:${no}`;
function recordEvidence(log: AccessLog, no: string, at: number): Evidence | null {
  const row = log.rows.find((r) => r.no === no);
  if (!row) return null;
  const [h, m] = row.time.split(":").map(Number);
  return {
    id: recordEvidenceId(log, no),
    kind: "record",
    name: `출입기록 ${row.time} · ${row.name}`,
    place: `${log.place} 출입통제 장치`,
    text: row.text,
    icon: ACCESS_LOG_ICON,
    row,
    order: h * 100 + m,
    timeLabel: `${h > 12 ? h - 12 : h}시${m ? ` ${m}분` : ""}`,
    exact: true,
    foundAt: at,
  };
}

/** 조사나 대화로 받은 단서 카드의 내용을 세션에 채운다. */
const withClue = (s: Session, clue: ServerClue): Session => ({
  ...s,
  clues: s.clues.some((c) => c.id === clue.id) ? s.clues.map((c) => (c.id === clue.id ? { ...c, ...clue } : c)) : [...s.clues, clue],
  found: s.found && !s.found.includes(clue.id) ? [...s.found, clue.id] : s.found,
});

function toMessage(t: ServerTurn, i: number): Message {
  return {
    id: t.id,
    suspectId: t.npc,
    question: t.question,
    clueIds: (Array.isArray(t.attach) ? t.attach : t.attach ? [t.attach] : []).map((a) => (a.type === "clue" ? a.id : a.type === "record" ? `rec:${a.id}` : `turn:${a.id}`)),
    answer: t.reply,
    emotion: EMOTION[t.emotion] ?? "neutral",
    createdAt: i,
    material: t.material,
    gainedClueId: t.gained?.id,
  };
}

export function useGame(): { view: GameView | null; error: string | null; retry: () => void; actions: GameActions } {
  const [session, setSession] = useState<Session | null>(null);
  const [local, setLocal] = useState<Local>(emptyLocal);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // 실패한 요청을 같은 내용으로 다시 보낼 때는 같은 requestId를 쓴다 (서버의 중복 차감 방지).
  // 내용별로 따로 기억해서, 다른 질문을 먼저 보내도 앞 요청의 id가 지워지지 않는다. 성공하면 지운다.
  const pending = useRef(new Map<string, string>());

  const adopt = useCallback((s: Session) => {
    const key = storageKey(s);
    keyRef.current = key;
    const saved = loadLocal(key);
    if (s.found) {
      // 서버가 기록한 단서는 이 브라우저에 없어도 수첩에 보인다 (다른 기기·지운 저장소)
      const found = { ...saved.found };
      for (const id of s.found) if (!(id in found)) found[id] = Date.now();
      const local = { ...saved, found };
      setLocal(local);
      saveLocal(key, local);
      // 서버 기록 전(예전 버전)에 이 브라우저에서만 찾은 단서는 찾은 자리를 다시 조사해 서버에 등록한다.
      // 등록하지 못하면(방 차단 등) 수첩에는 남지만 질문에 내밀 수는 없다.
      if (!s.result && !s.closed) {
        for (const id of Object.keys(saved.found)) {
          const spot = saved.spots[id];
          if (!s.found.includes(id) && spot) api("/api/investigate", { spot }).catch(() => undefined);
        }
      }
    } else {
      setLocal(saved);
    }
    setSession(s);
  }, []);

  const load = useCallback(() => {
    let ignore = false;
    setError(null);
    api<Session>("/api/session")
      .then(async (s) => {
        // 서버가 아직 예전 사건이면 화면 미리보기로 바꾼다 (사람 목록만 서버 것을 쓴다).
        if (!usePreview && !isNewCase(s)) {
          startPreview(s.npcs);
          usePreview = true;
          s = await api<Session>("/api/session");
        }
        if (!ignore) adopt(s);
      })
      .catch((e: Error) => {
        if (!ignore) setError(e.message);
      });
    return () => {
      ignore = true;
    };
  }, [adopt]);

  useEffect(load, [load]);

  const update = useCallback((f: (l: Local) => Local) => {
    setLocal((l) => {
      const next = f(l);
      if (keyRef.current) saveLocal(keyRef.current, next);
      return next;
    });
  }, []);

  /** 방이 차단됐다는 응답이면 화면을 "새 게임만 가능" 상태로 바꾸고 오류는 그대로 넘긴다 */
  const markClosed = useCallback((e: unknown): never => {
    if (e instanceof ApiError && e.closed) {
      const closed = { reason: e.closed, message: e.message };
      setSession((s) => s && { ...s, closed });
    }
    throw e;
  }, []);

  const requestId = (fingerprint: string) => {
    let id = pending.current.get(fingerprint);
    if (!id) pending.current.set(fingerprint, (id = uid()));
    return id;
  };

  const view = useMemo<GameView | null>(() => {
    if (!session) return null;
    const scenario = buildScenario(session);
    const nameOf = (id: string) => session.npcs.find((n) => n.id === id)?.name ?? "";
    const messages = session.turns.map(toMessage);
    const clues = Object.entries(local.found).flatMap(([id, at]) => clueEvidence(session, id, at, local.revealed) ?? []);
    const said: Evidence[] = session.turns.map((t, i) => ({
      id: `turn:${t.id}`,
      kind: "testimony",
      suspectId: t.npc,
      name: `${nameOf(t.npc)}: “${short(t.reply)}”`,
      place: `${nameOf(t.npc)}의 말`,
      text: t.reply,
      icon: TESTIMONY_ICON,
      material: t.material,
      order: null,
      foundAt: i,
    }));
    const accessLog = session.records?.[0] ?? null;
    const records = accessLog ? Object.entries(local.secured).flatMap(([no, at]) => recordEvidence(accessLog, no, at) ?? []) : [];
    const r = session.result;
    const evidence = [...clues, ...records, ...said];
    return {
      closed: session.result ? null : session.closed?.message ?? null,
      mode: session.mode,
      preview: !!session.preview,
      config: { generalQuestions: session.maxQuestions, questionMaxLength: 500 },
      scenario,
      me: { questionsUsed: session.maxQuestions - session.remaining, started: local.started || session.turns.length > 0 || !!r, submitted: !!r },
      checked: local.checked,
      clues: session.clues.map((c) => {
        const meta = CLUE_META[c.id];
        return { id: c.id, title: c.title, found: c.id in local.found, icon: meta?.icon ?? TESTIMONY_ICON, timeLabel: meta?.timeLabel, form: meta?.form, talk: !!meta?.talk };
      }),
      accessLog,
      secured: Object.keys(local.secured),
      evidence,
      messages,
      notes: local.notes,
      contradictions: local.contradictions,
      report: r
        ? {
            verdict: r.score === 1 ? "win" : "lose",
            points: r.points,
            mine: { culprit: nameOf(local.mine?.suspectId ?? ""), motive: local.mine?.motive ?? "" },
            truth: r.truth,
            grader: r.grader ?? null,
            // 범인 표시는 서버가 준 culprit 을 쓰고, 없으면 역할 이름으로 가린다 (title 이 "범인").
            cast: r.cast.map((c) => ({ name: c.name, title: c.title, culprit: c.culprit ?? (c.role === "D" || c.title === "범인") })),
            grade: r.grade ?? null,
            progress: r.progress ?? null,
            usage: {
              pinned: local.notes.length,
              questionsUsed: session.maxQuestions - session.remaining,
              evidenceShown: [...new Set(messages.flatMap((m) => m.clueIds.map((id) => evidence.find((e) => e.id === id)?.name ?? "")))].filter(Boolean),
            },
          }
        : null,
    };
  }, [session, local]);

  const beginInvestigation = useCallback(() => update((l) => ({ ...l, started: true })), [update]);

  const investigate = useCallback(
    async (spotId: string): Promise<InvestigateResult> => {
      // 어디에 어떤 단서가 있는지는 서버가 판정하고, 찾은 단서를 기록한다 (기록된 단서만 질문에 내밀 수 있다).
      const r = await api<{ clue: ServerClue | null; record?: AccessLog }>("/api/investigate", { spot: spotId }).catch(markClosed);
      const record = r.record;
      if (record) {
        setSession((cur) => cur && { ...cur, records: [record], found: cur.found && !cur.found.includes(record.id) ? [...cur.found, record.id] : cur.found });
        update((l) => ({ ...l, checked: l.checked.includes(spotId) ? l.checked : [...l.checked, spotId] }));
        return { evidence: null, isNew: false, text: "", record };
      }
      const clue = r.clue;
      const clueId = clue?.id ?? "";
      const isNew = !!clueId && !(clueId in local.found);
      const at = local.found[clueId] ?? Date.now();
      const s = clue ? withClue(sessionRef.current!, clue) : sessionRef.current!;
      if (clue) setSession((cur) => cur && withClue(cur, clue));
      update((l) => ({
        ...l,
        checked: l.checked.includes(spotId) ? l.checked : [...l.checked, spotId],
        found: clueId && !(clueId in l.found) ? { ...l.found, [clueId]: at } : l.found,
        spots: clueId && !(clueId in l.spots) ? { ...l.spots, [clueId]: spotId } : l.spots,
      }));
      const evidence = clueId ? clueEvidence(s, clueId, at) : null;
      return { evidence, isNew, text: evidence?.text ?? fillVictim(SPOT_TEXT[spotId] ?? "특별한 건 없어 보인다.", s.victim) };
    },
    [local.found, update, markClosed],
  );

  const ask = useCallback<GameActions["ask"]>(async ({ suspectId, question, clueIds }) => {
    // 증거 id 앞부분으로 종류를 가른다: turn: 증언, rec: 확보한 출입기록 줄, 나머지는 단서 카드
    const list = clueIds.map((id) =>
      id.startsWith("turn:") ? { type: "turn", id: id.slice(5) } : id.startsWith("rec:") ? { type: "record", id: id.slice(4) } : { type: "clue", id },
    );
    // 하나면 예전처럼 객체로 보낸다 (서버는 객체·배열 모두 받는다)
    const attach = list.length === 0 ? undefined : list.length === 1 ? list[0] : list;
    const q = question.trim();
    const fingerprint = JSON.stringify(["q", suspectId, q, clueIds]);
    const body = { npc: suspectId, question: q, attach, requestId: requestId(fingerprint) };
    const r = await api<{ status: "accepted" | "clarify" | "rejected"; turn?: ServerTurn; message?: string; remaining: number; used?: number; thought?: string }>("/api/question", body).catch(markClosed);
    pending.current.delete(fingerprint);
    if (r.status !== "accepted" || !r.turn) {
      setSession((s) => s && { ...s, remaining: r.remaining });
      return { type: "notice", text: r.message ?? "다시 물어보자.", used: r.used };
    }
    const turn = r.turn;
    const gained = turn.gained;
    setSession((s) => {
      if (!s) return s;
      const next = { ...s, remaining: r.remaining, turns: s.turns.some((t) => t.id === turn.id) ? s.turns : [...s.turns, turn] };
      return gained ? withClue(next, gained) : next;
    });
    // 대화로 얻은 단서 카드도 수첩에 들어간다.
    if (gained) update((l) => (gained.id in l.found ? l : { ...l, found: { ...l.found, [gained.id]: Date.now() } }));
    return { type: "answer", message: toMessage(turn, sessionRef.current?.turns.length ?? 0), used: r.used, thought: r.thought };
  }, [markClosed, update]);

  const accuse = useCallback(
    async (a: Accusation) => {
      update((l) => ({ ...l, mine: a }));
      const fingerprint = JSON.stringify(["s", a.suspectId, a.motive]);
      const r = await api<{ result: ServerResult }>("/api/submit", { npc: a.suspectId, motive: a.motive, requestId: requestId(fingerprint) }).catch(markClosed);
      pending.current.delete(fingerprint);
      setSession((s) => s && { ...s, result: r.result });
      return r.result.score === 1 ? "win" : "lose";
    },
    [update, markClosed],
  );

  const reset = useCallback(async () => {
    const old = keyRef.current;
    // 서버가 새 게임을 만든 뒤에만 이전 메모를 지운다 (실패하면 지금 게임과 메모가 그대로 남는다).
    const next = await api<Session>("/api/reset", {});
    if (old) {
      try {
        localStorage.removeItem(old);
      } catch {
        /* 무시 */
      }
    }
    pending.current.clear();
    adopt(next);
  }, [adopt]);

  const pinNote = useCallback(
    (messageId: string, text: string) => {
      const m = sessionRef.current?.turns.find((t) => t.id === messageId);
      if (!m) return;
      update((l) => (l.notes.some((n) => n.messageId === messageId && n.text === text) ? l : { ...l, notes: [...l.notes, { id: uid(), suspectId: m.npc, messageId, text, createdAt: Date.now() }] }));
    },
    [update],
  );
  const reveal = useCallback((id: string) => update((l) => (l.revealed.includes(id) ? l : { ...l, revealed: [...l.revealed, id] })), [update]);
  const secureRecord = useCallback((no: string) => update((l) => (no in l.secured ? l : { ...l, secured: { ...l.secured, [no]: Date.now() } })), [update]);
  const unpinNote = useCallback((noteId: string) => update((l) => ({ ...l, notes: l.notes.filter((n) => n.id !== noteId) })), [update]);
  const addContradiction = useCallback(
    (a: string, b: string, memo: string) =>
      update((l) => (l.contradictions.some((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a)) ? l : { ...l, contradictions: [...l.contradictions, { id: uid(), a, b, memo }] })),
    [update],
  );
  const removeContradiction = useCallback((id: string) => update((l) => ({ ...l, contradictions: l.contradictions.filter((c) => c.id !== id) })), [update]);

  const actions = useMemo(
    () => ({ beginInvestigation, investigate, secureRecord, reveal, ask, pinNote, unpinNote, addContradiction, removeContradiction, accuse, reset }),
    [beginInvestigation, investigate, secureRecord, reveal, ask, pinNote, unpinNote, addContradiction, removeContradiction, accuse, reset],
  );
  return { view, error, retry: load, actions };
}
