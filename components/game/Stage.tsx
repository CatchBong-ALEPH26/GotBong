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
          <svg className="access-panel" style={box(ACCESS_PANEL)} viewBox="0 0 14 26" preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
            <rect x="0" y="0" width="14" height="26" fill="#2a1830" />
            <rect x="1" y="1" width="12" height="24" fill="#4a4f63" />
            <rect x="2" y="2" width="10" height="6" fill="#1d2440" />
            <rect className="access-panel-screen" x="3" y="3" width="8" height="4" fill="#5fb7ff" />
            {[10, 13, 16, 19].map((y) => [3, 6, 9].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="2" height="2" fill="#c9cde0" />))}
            <rect className="access-panel-led" x="10" y="22" width="2" height="2" fill="#7be08a" />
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
