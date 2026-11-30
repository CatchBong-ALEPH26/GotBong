"use client";
/* eslint-disable @next/next/no-img-element -- 픽셀 배경은 원본 그대로 계단을 유지해 확대한다 */
import type { GameView, Hotspot, Scene } from "@/lib/view/types";
import { ACCESS_PANEL, TEACHER } from "@/lib/scene/classroom";

export type Hit = { type: "suspect"; id: string } | { type: "teacher" } | { type: "spot"; spot: Hotspot } | { type: "empty" };

const area = (h: { w: number; h: number }) => h.w * h.h;

/**
 * 현재 장소의 장면. 조사할 수 있는 곳은 화면에 아무 표시도 하지 않는다.
 * 커서는 장면 어디서나 같은 모양이라 마우스를 움직여 위치를 알아낼 수도 없다.
 * 겹치는 영역은 큰 사물 → 사람 → 작은 사물(키보드, 휴대폰 등) 순으로 위에 쌓는다.
 */
export function Stage(props: { view: GameView; scene: Scene; target: string | null; disabled: boolean; onHit: (h: Hit) => void }) {
  const { view, scene, target, disabled, onHit } = props;
  const box = (r: { x: number; y: number; w: number; h: number }) => ({ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
  const fire = (h: Hit) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!disabled) onHit(h);
  };
  const nameOf = (id: string) => view.scenario.suspects.find((s) => s.id === id)?.name ?? "";
  const big = scene.hotspots.filter((h) => area(h) >= 150);
  const small = scene.hotspots.filter((h) => area(h) < 150);
  const spot = (h: Hotspot) => <button key={`${h.id}-${h.x}-${h.y}`} className="hit" style={box(h)} tabIndex={-1} aria-label={h.label} onClick={fire({ type: "spot", spot: h })} />;

  return (
    <div key={scene.id} className="stage scene-in cursor-look" onClick={fire({ type: "empty" })}>
      <img className="stage-img" src={scene.background} alt={`학원 ${scene.name}`} draggable={false} />
      {big.map(spot)}
      {scene.people.map((p) => (
        <button key={p.suspectId} className="hit suspect" style={box(p.hit)} aria-label={nameOf(p.suspectId)} aria-pressed={target === p.suspectId} onClick={fire({ type: "suspect", id: p.suspectId })}>
          {/* 마우스를 올리면 머리 위에 뜨는 이름표 (누가 누구인지 알 수 있게) */}
          <span className="name-tag" aria-hidden="true">{nameOf(p.suspectId)}</span>
        </button>
      ))}
      {scene.id === "classroom" && (
        <>
          <img className="npc-art" style={box(TEACHER.art)} src={TEACHER.crouch} alt="" draggable={false} />
          {/* 출입구 옆 벽의 출입통제 장치 (배경 그림에 없어 화면 요소로 얹는다. 누르는 곳은 아래 small 의 door-lock) */}
          <svg className="access-panel" style={box(ACCESS_PANEL)} viewBox="0 0 20 32" preserveAspectRatio="none" aria-hidden="true">
            {/* 카드 리더기 (봉경 시안 2026-11-30): 짙은 몸체, 위 초록 표시등, 파란 화면의 카드 그림, 아래 무선 신호. 벽 각도는 CSS(.access-panel)의 원근 회전 */}
            <rect x="1" y="1" width="18" height="30" rx="2.5" fill="#15161e" />
            <rect x="2" y="2" width="16" height="28" rx="2" fill="#2e3040" />
            <rect x="2" y="2" width="1.2" height="28" rx="0.6" fill="#4a4d61" />
            {/* 가까운 쪽(오른쪽) 옆면: 벽에서 튀어나온 두께 */}
            <rect x="16.6" y="2" width="1.6" height="28" rx="0.6" fill="#1d1f2a" />
            <rect className="access-panel-led" x="6" y="4" width="8" height="1.4" rx="0.7" fill="#4fe07a" />
            <rect x="4.5" y="8" width="11" height="9" rx="1" fill="#16285e" />
            <rect className="access-panel-screen" x="5.3" y="8.8" width="9.4" height="7.4" rx="0.6" fill="#2f5fd6" />
            <rect x="7.2" y="10.6" width="5.6" height="3.8" rx="0.6" fill="#cfe6ff" />
            <rect x="7.2" y="11.4" width="5.6" height="0.8" fill="#6f9fe8" />
            <rect x="7.9" y="13.1" width="1.8" height="0.6" fill="#6f9fe8" />
            <circle cx="10" cy="23.5" r="0.9" fill="#c9cde0" />
            <path d="M7.9 21.4 A3 3 0 0 0 7.9 25.6 M12.1 21.4 A3 3 0 0 1 12.1 25.6" stroke="#c9cde0" strokeWidth="0.8" fill="none" strokeLinecap="round" />
            <path d="M6.3 19.8 A5.2 5.2 0 0 0 6.3 27.2 M13.7 19.8 A5.2 5.2 0 0 1 13.7 27.2" stroke="#9ea3b8" strokeWidth="0.8" fill="none" strokeLinecap="round" />
          </svg>
          <button className="hit npc" style={box(TEACHER.hit)} aria-label={view.scenario.victim} onClick={fire({ type: "teacher" })}>
            <span className="name-tag" aria-hidden="true">{view.scenario.victim}</span>
          </button>
        </>
      )}
      {small.map(spot)}
    </div>
  );
}
