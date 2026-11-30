"use client";
/* eslint-disable @next/next/no-img-element -- 픽셀 아이콘 */
import { useState } from "react";
import type { GameView } from "@/lib/view/types";
import { SceneBackdrop } from "@/components/pixel/SceneBackdrop";

const VERDICT = {
  win: { label: "해결", sub: "범인과 동기를 모두 맞혔다" },
  lose: { label: "미해결", sub: "범인이나 동기가 틀렸다" },
} as const;
const PARTIAL = { label: "부분 해결", sub: "범인을 맞혔다" };

/** 서버가 등급을 주지 않을 때만 쓰는 칭호: 해결했을 때 쓴 질문 수로 매긴다 (화면 연출, 서버 판정과 무관). */
function rank(used: number, max: number) {
  if (used <= Math.round(max * 0.4)) return "명탐정";
  if (used <= Math.round(max * 0.7)) return "탐정";
  return "견습 탐정";
}

/**
 * 결과 발표와 사건 보고서. 종이 한 장. 진상과 역할 배정은 서버가 제출 뒤에만 준다.
 * 점수가 없는 이전 보고서는 해결 판정과 제출한 이름으로 범인 맞힘 여부를 표시한다.
 * 인쇄(PDF 저장)용 스타일은 globals.css의 @media print.
 */
export function Report({ view, onNewGame }: { view: GameView; onNewGame: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const r = view.report;
  if (!r) return null;
  const v = r.points === 50 ? PARTIAL : VERDICT[r.verdict];
  const evName = (id: string | null) => view.evidence.find((e) => e.id === id)?.name;
  const nameOf = (id: string) => view.scenario.suspects.find((s) => s.id === id)?.name ?? "";
  const culprit = r.cast.find((c) => c.culprit)?.name ?? "";
  const culpritOk = r.points !== undefined
    ? r.points >= 50
    : r.verdict === "win" || (!!r.mine.culprit && r.mine.culprit === culprit);
  const motiveMark = r.verdict === "win" ? "ok" : culpritOk && (r.points === undefined || r.grader) ? "no" : null;
  const motiveLabel = r.points === 120 ? "○ 구체적 계기까지 맞음" : r.points === 100 ? "○ 핵심 동기 맞음" : "○ 맞음";
  const found = view.clues.filter((c) => c.found).length;
  const timed = view.clues.filter((c) => c.timeLabel).sort((a, b) => a.timeLabel!.localeCompare(b.timeLabel!, "ko", { numeric: true }));

  return (
    <main className="screen report-screen">
      <SceneBackdrop />
      <article className="paper report">
        <header className="report-head">
          <p className="pencil small">사건 보고서 · {view.scenario.title} · 피해자 {view.scenario.victim}</p>
          <p className={`verdict verdict-${r.verdict}`}>
            <span className="verdict-stamp">{v.label}</span>
          </p>
          <p className="pencil">{v.sub}</p>
          {r.points !== undefined ? <p className="rank">점수 · <b>{r.points}점</b></p> : null}
          {r.grade ? (
            <p className="rank">
              등급 · <b className="grade">{r.grade}</b> <span className="pencil small">(질문 {r.usage.questionsUsed}번 사용)</span>
            </p>
          ) : r.verdict === "win" && (
            <p className="rank">
              칭호 · <b>{rank(r.usage.questionsUsed, view.config.generalQuestions)}</b> <span className="pencil small">(질문 {r.usage.questionsUsed}번 만에 해결)</span>
            </p>
          )}
        </header>

        <section className="answer-grid">
          <div>
            <p className="pencil small">내가 지목한 범인</p>
            <p className="ink">
              <b>{r.mine.culprit || (culpritOk ? culprit : "—")}</b>
              <span className={`mark ${culpritOk ? "ok" : "no"}`}>{culpritOk ? "○ 맞음" : "× 틀림"}</span>
            </p>
            {!culpritOk && culprit && <p className="pencil small">진짜 범인 · {culprit}</p>}
          </div>
          <div>
            <p className="pencil small">내가 쓴 동기</p>
            <p className="ink">
              {r.mine.motive ? `“${r.mine.motive}”` : "—"}
              {motiveMark && <span className={`mark ${motiveMark}`}>{motiveMark === "ok" ? motiveLabel : "× 틀림"}</span>}
            </p>
            {!motiveMark && <p className="pencil small">{culpritOk ? "동기를 제출하지 않았다." : "범인이 달라서 동기는 따로 채점하지 않았다."}</p>}
            {r.grader === "fixture" && <p className="pencil small">테스트 모드: 동기는 AI가 아닌 키워드 비교로 채점했다.</p>}
          </div>
        </section>

        <section>
          <h2 className="hand-title small">진상</h2>
          <p className="ink pre">{r.truth}</p>
        </section>

        <section className="report-cols">
          <div>
            <h2 className="hand-title small">모은 단서 {found}/{view.clues.length}</h2>
            <ul className="clue-check">
              {view.clues.map((c) => (
                <li key={c.id} className={c.found ? "got" : "missed"}>
                  <img src={c.icon} alt="" />
                  <span>{c.title}</span>
                  <b aria-label={c.found ? "찾음" : "못 찾음"}>{c.found ? "○" : "×"}</b>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="hand-title small">기록에 남은 시각</h2>
            <ol className="truth-timeline">
              {timed.map((c) => (
                <li key={c.id}>
                  <span>{c.timeLabel}</span>
                  {c.title}
                </li>
              ))}
            </ol>
            {r.progress && (
              <>
                <h2 className="hand-title small">밝혀낸 모순 {r.progress.solved.length}/{r.progress.total}</h2>
                {r.progress.solved.length > 0 ? (
                  <ul className="key-list">
                    {r.progress.solved.map((m) => (
                      <li key={m.id} className="got">{m.title}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="pencil">이번에는 밝혀낸 모순이 없다.</p>
                )}
              </>
            )}
          </div>
        </section>

        <section className="report-cols">
          <div>
            <h2 className="hand-title small">그날의 역할</h2>
            <ul className="key-list">
              {r.cast.map((c) => (
                <li key={c.name} className={`got ${c.culprit ? "culprit" : ""}`}>
                  <b>{c.name}</b> · {c.title}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="hand-title small">사용 현황</h2>
            <ul className="pencil-list">
              <li>쓴 질문 {r.usage.questionsUsed} / {view.config.generalQuestions}</li>
              <li>찾은 단서 {found} / {view.clues.length}</li>
              <li>밑줄 친 말 {r.usage.pinned}개</li>
              <li>내민 증거 {r.usage.evidenceShown.length ? r.usage.evidenceShown.join(", ") : "없음"}</li>
            </ul>
          </div>
        </section>

        <section>
          <h2 className="hand-title small">대화 기록</h2>
          {view.messages.length === 0 ? (
            <p className="pencil">문답이 없다.</p>
          ) : (
            <ol className="log">
              {view.messages.map((m) => (
                <li key={m.id}>
                  <p className="q">
                    {nameOf(m.suspectId)} · Q. {m.question}
                    {m.clueIds.length > 0 && <span className="stamp-mini">증거: {m.clueIds.map(evName).filter(Boolean).join(", ")}</span>}
                  </p>
                  <p className="a">A. {m.answer}</p>
                </li>
              ))}
            </ol>
          )}
        </section>

        <div className="report-actions no-print">
          <button className="paper-btn" onClick={() => window.print()}>인쇄 / PDF 저장</button>
          <button
            className="paper-btn red"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setResetError(null);
              try {
                await onNewGame();
              } catch (e) {
                setResetError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "새 사건 준비 중…" : "새 게임 (범인이 바뀐다)"}
          </button>
          {resetError && <p className="warn" role="alert">{resetError} 새 게임을 시작하지 못했다.</p>}
        </div>
      </article>
    </main>
  );
}
