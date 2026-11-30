"use client";
/* eslint-disable @next/next/no-img-element -- 픽셀 아이콘 */
import { useState } from "react";
import { MAX_EVIDENCE, type Evidence, type GameView } from "@/lib/view/types";
import { PixelIcon } from "@/components/pixel/PixelIcon";

const GROUPS: { kind: Evidence["kind"]; label: string }[] = [
  { kind: "scene", label: "단서" },
  { kind: "record", label: "물증" },
  { kind: "testimony", label: "증언" },
];

/**
 * 증거 고르기 창. 단서 카드와 증언을 내밀 수 있다. 지금 묻는 사람 본인의 지난 말도 내밀 수 있다("아까 이렇게 말했잖아요").
 * 칸을 누르면 고르기/빼기, 최대 MAX_EVIDENCE 개를 함께 내민다. 아무것도 고르지 않았으면 지금 보고 있는 증거 하나를 내민다.
 */
/** 열릴 때 창으로 포커스를 옮긴다. 모듈 함수라 다시 그려도 다시 불리지 않는다. */
const focusOnOpen = (el: HTMLElement | null) => {
  el?.focus({ preventScroll: true });
};

export function EvidenceBag({ view, selectedIds, onUse, onClose }: { view: GameView; selectedIds: string[]; onUse: (ids: string[]) => void; onClose: () => void }) {
  const usable = view.evidence;
  const [picked, setPicked] = useState<string[]>(() => selectedIds.filter((id) => usable.some((c) => c.id === id)));
  const [focus, setFocus] = useState<string | null>(selectedIds[0] ?? usable[0]?.id ?? null);
  const cur = usable.find((c) => c.id === focus) ?? null;
  const full = picked.length >= MAX_EVIDENCE;
  const toggle = (id: string) => {
    setFocus(id);
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_EVIDENCE ? p : [...p, id]));
  };
  const sending = picked.length > 0 ? picked : cur ? [cur.id] : [];
  return (
    <div className="overlay" onClick={onClose}>
      <div className="bag px" role="dialog" aria-modal="true" aria-label="증거 고르기" tabIndex={-1} ref={focusOnOpen} onClick={(e) => e.stopPropagation()}>
        <div className="bag-head">
          <span className="px-tag"><PixelIcon name="bag" size={14} /> 내밀 증거 고르기</span>
          <button className="px-btn small icon" onClick={onClose} aria-label="닫기"><PixelIcon name="close" size={14} /></button>
        </div>
        <div className="bag-scroll">
          {GROUPS.map((g) => {
            const list = usable.filter((e) => e.kind === g.kind);
            if (list.length === 0) return null;
            return (
              <section key={g.kind}>
                <p className="bag-group">{g.label}</p>
                <div className="bag-grid">
                  {list.map((c) => (
                    <button key={c.id} className={`slot ${picked.includes(c.id) ? "on" : ""}`} onClick={() => toggle(c.id)} aria-pressed={picked.includes(c.id)}>
                      <img src={c.icon} alt="" />
                      <span>{c.name}</span>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
        {cur ? (
          <div className="bag-detail">
            <img src={cur.icon} alt="" />
            <div>
              <b>{cur.name}</b>
              <p>{cur.text}</p>
            </div>
          </div>
        ) : (
          <p className="bag-empty">아직 수첩이 비어 있다. 장면에서 수상한 곳을 눌러 보자.</p>
        )}
        <p className="bag-count" aria-live="polite">
          고른 증거 {picked.length}/{MAX_EVIDENCE}
          {full ? " · 더 고르려면 고른 것을 다시 눌러 빼자" : ` · 한 번에 ${MAX_EVIDENCE}개까지 함께 내밀 수 있다`}
        </p>
        <div className="bag-actions">
          <button className="px-btn" onClick={onClose}>닫기</button>
          <button className="px-btn on" disabled={sending.length === 0 || view.me.submitted} onClick={() => onUse(sending)}>
            {sending.length > 1 ? `증거 ${sending.length}개를 내민다` : "이 증거를 내민다"}
          </button>
        </div>
      </div>
    </div>
  );
}
