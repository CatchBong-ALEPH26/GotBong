"use client";
/* eslint-disable @next/next/no-img-element -- 픽셀 아이콘 */
import { useState } from "react";
import type { AccessLog, AccessRow } from "@/lib/view/types";
import { Modal } from "@/components/ui/Modal";
import { PixelIcon } from "@/components/pixel/PixelIcon";
import { ACCESS_LOG_ICON } from "@/lib/scene/classroom";
import { play } from "@/lib/audio/sound";

/** 열릴 때 창으로 포커스를 옮긴다. 모듈 함수라 다시 그려도 다시 불리지 않는다. */
const focusOnOpen = (el: HTMLElement | null) => {
  el?.focus({ preventScroll: true });
};

/** 구분 표시: 입실은 초록 ▶, 그 밖(잠금 등)은 빨간 ■ */
function Kind({ kind }: { kind: string }) {
  return (
    <span className={`access-kind ${kind === "입실" ? "in" : "other"}`}>
      <span aria-hidden="true">{kind === "입실" ? "▶" : "■"}</span> {kind}
    </span>
  );
}

/**
 * 출입통제 장치를 눌렀을 때 뜨는 출입기록 조회 창 (디자인 시안 2026-11-30: 조회 표 → 기록 상세 → 확보 팝업).
 * 줄을 고르면 상세가 뜨고, "이 기록을 물증으로 확보하기"를 누르면 수첩 물증 칸에 들어간다. 확보한 줄은 바로 내밀 수도 있다.
 */
export function AccessLogPanel(props: { log: AccessLog; secured: string[]; done: boolean; onSecure: (no: string) => void; onPresent: (no: string) => void; onClose: () => void }) {
  const { log, secured, done, onSecure, onPresent, onClose } = props;
  const [pick, setPick] = useState<string | null>(null);
  const [gained, setGained] = useState<AccessRow | null>(null);
  const cur = log.rows.find((r) => r.no === pick) ?? null;
  const has = (no: string) => secured.includes(no);

  function secure(r: AccessRow) {
    play("found");
    onSecure(r.no);
    setGained(r);
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="access px" role="dialog" aria-modal="true" aria-label="출입기록 조회" tabIndex={-1} ref={focusOnOpen} onClick={(e) => e.stopPropagation()}>
        <div className="access-head">
          <h2 className="access-title">
            <img src={ACCESS_LOG_ICON} alt="" /> 출입기록 조회
          </h2>
          <button className="px-btn small" onClick={onClose}>
            <PixelIcon name="close" size={12} /> 닫기
          </button>
        </div>
        <p className="access-meta">
          <span>위치 <b>{log.place}</b></span>
          <span aria-hidden="true">|</span>
          <span>기록일 <b>{log.date}</b></span>
        </p>
        <div className={`access-body ${cur ? "has-detail" : ""}`}>
          <div className="access-table" role="group" aria-label="출입기록">
            <div className="access-row head" aria-hidden="true">
              {["순번", "시간", "구분", "이름"].map((h) => (
                <span key={h}>{h}</span>
              ))}
            </div>
            {log.rows.map((r) => (
              <button
                key={r.no}
                className={`access-row ${pick === r.no ? "on" : ""}`}
                onClick={() => {
                  play("tick");
                  setPick(pick === r.no ? null : r.no);
                }}
                aria-pressed={pick === r.no}
                aria-label={`${r.no}번 ${r.time} ${r.kind} ${r.name}${has(r.no) ? " · 확보함" : ""}`}
              >
                <span className="access-no">
                  {has(r.no) && <span className="access-mark" aria-hidden="true">!</span>}
                  {r.no}
                </span>
                <span>{r.time}</span>
                <span><Kind kind={r.kind} /></span>
                <span>{r.name}</span>
              </button>
            ))}
          </div>
          {cur && (
            <section className="access-detail" aria-label="기록 상세">
              <h3 className="access-detail-title">
                <span className="access-mark big" aria-hidden="true">!</span> 기록 상세
              </h3>
              <dl className="access-kv">
                <dt>순번</dt>
                <dd>{cur.no}</dd>
                <dt>시간</dt>
                <dd>{cur.time}</dd>
                <dt>구분</dt>
                <dd><Kind kind={cur.kind} /></dd>
                <dt>이름</dt>
                <dd>{cur.name}</dd>
              </dl>
              {has(cur.no) ? (
                <button className="px-btn block access-secure" disabled={done} onClick={() => onPresent(cur.no)}>
                  <PixelIcon name="clip" size={14} /> 확보한 기록 · 이 기록을 내밀기
                </button>
              ) : (
                <button className="px-btn block access-secure" disabled={done} onClick={() => secure(cur)}>
                  <PixelIcon name="look" size={14} /> 이 기록을 물증으로 확보하기
                </button>
              )}
            </section>
          )}
        </div>
        <p className="access-note">
          <span className="access-i" aria-hidden="true">i</span>
          {log.note}
        </p>
      </div>
      {gained && (
        // 확인창 바깥을 눌러도 조회 창까지 닫히지 않게 클릭을 여기서 멈춘다
        <div onClick={(e) => e.stopPropagation()}>
        <Modal
          title="물증 확보"
          onClose={() => setGained(null)}
          actions={
            <button className="px-btn on block" onClick={() => setGained(null)}>
              확인
            </button>
          }
        >
          <div className="access-gain">
            <img src={ACCESS_LOG_ICON} alt="" />
            <div>
              <p className="access-gain-title">물증을 확보했습니다!</p>
              <p>
                {log.place}의 출입기록({gained.time}, {gained.name})이 수첩 물증 칸에 추가되었습니다.
              </p>
            </div>
          </div>
        </Modal>
        </div>
      )}
    </div>
  );
}

/** 확보한 출입기록 한 줄의 물증 카드 (수첩 상세). 시안 5번 카드 모양. */
export function RecordCard({ row, place }: { row: AccessRow; place: string }) {
  return (
    <figure className="record-card" aria-label={`출입기록 (${place})`}>
      <span className="record-tag">물증 카드</span>
      <span className="record-tape" aria-hidden="true" />
      <div className="record-paper" aria-hidden="true">
        <b>출입기록</b>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} />
        ))}
      </div>
      <figcaption className="record-text">
        <b className="record-title">출입기록 ({place})</b>
        <p>{place}의 출입통제 장치에서 확인한 기록.</p>
        <p>
          <mark>{row.text.replace(/ 것으로 기록되어 있다\.$/, "")}</mark> 것으로 기록되어 있다.
        </p>
        <p className="record-meta">
          <span>종류</span> 출입기록 <span aria-hidden="true">|</span> <span>관련 인물</span> {row.name}
        </p>
      </figcaption>
    </figure>
  );
}
