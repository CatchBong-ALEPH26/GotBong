// 강의실 장면 배치 (화면 담당). 사건: 랜섬웨어 사건(v3.6). 사건 내용은 서버가 주고, 여기는 "어디를 누를 수 있는지"와 그림만 정한다.
// 역할(범인 포함)은 게임마다 바뀌므로 여기에는 역할 기준 정보를 두지 않는다. 사람은 서버의 사람 ID로 가리킨다.
// 좌표는 public/game/scenes/classroom.png(1536×864) 기준 %.
//
// 배경 구조(2026-11-27): 왼쪽 벽에 창문 없음, 게시판 없음. 긴 책상 2줄(왼쪽 4자리, 오른쪽 3자리). 실제 강의실은 4줄이지만 화면에는 2줄만 그렸다.
// 강사님 자리는 오른쪽 뒤, 책상 위에 모니터·본체·키보드·USB가 보인다(2026-11-30: 강사님은 책상 건너편에 앉으므로 모니터는 뒷면, 키보드는 모니터 뒤쪽, 본체는 뒷면이 보인다). 멘토링 신청표는 스크린 오른쪽 벽에 붙은 종이.
// 그림을 다시 그리면 hotspots·people 좌표만 고치면 된다. 그림 지시문: docs/design/drafts/briefs/ransomware-classroom.md
import type { Closeup, ClueForm, Emotion, Scene } from "@/lib/view/types";

/** 서버 사람 ID → 그림 파일 이름. public/game/{portraits,sprites}/<id>-<표정>.png */
export const art = (id: string) => {
  const files = (dir: string): Record<Emotion, string> => ({
    neutral: `/game/${dir}/${id}-neutral.png`,
    flustered: `/game/${dir}/${id}-flustered.png`,
    angry: `/game/${dir}/${id}-angry.png`,
    smile: `/game/${dir}/${id}-smile.png`,
  });
  return { portraits: files("portraits"), sprites: files("sprites") };
};

const icon = (n: number) => `/game/items/gk-${n}.png`;
export const TESTIMONY_ICON = icon(11);
export const CHROME_ICON = "/game/case/chrome.png";
export const RANSOM_NOTE = "/game/case/ransom-note.png";
/** 확보한 출입기록(물증)의 작은 그림 */
export const ACCESS_LOG_ICON = "/game/items/access-log.svg";

/**
 * 강의실 출입구 옆 벽의 출입통제 장치. 배경 그림에 없어서 화면 요소(Stage의 AccessPanel)로 얹는다.
 * 누르면 출입기록 조회 창이 열린다(서버 /api/investigate 의 door-lock). 단서 카드와 별개인 물증이다.
 */
export const ACCESS_PANEL = { x: 89.8, y: 31, w: 2.6, h: 6.6 };

/**
 * 겉보기와 정체가 다른 물건. 얻었을 때와 수첩에서 뒤집어 보기 전까지는 cover(겉보기)로 보여 주고,
 * 뒤집어 보면 서버 카드 내용(정체)과 뒷면 그림으로 바뀐다. 뒤집어 본 기록은 이 브라우저에만 남는다.
 */
export type ClueReveal = { front: string; back: string; cover: string; name: string };

/**
 * 서버 단서 카드(clues[].id)를 화면에 놓을 때 쓰는 형태·그림·자리·시각 (시나리오 5.1절).
 * 시각은 기록에 적힌 대략 표기 그대로다. talk: 현장이 아니라 대화 중에 얻는 단서. reveal: 뒤집어 보면 정체가 드러나는 물건.
 */
export const CLUE_META: Record<string, { form: ClueForm; icon: string; place: string; order: number | null; timeLabel?: string; talk?: boolean; reveal?: ClueReveal }> = {
  shortcut: { form: "window", icon: icon(9), place: "강사님 모니터", order: 1310, timeLabel: "1시 10분쯤" },
  usblog: { form: "window", icon: icon(1), place: "강사님 모니터", order: 1305, timeLabel: "1시 5분쯤" },
  mentoring: { form: "paper", icon: icon(4), place: "벽에 붙은 신청표", order: null },
  usb: { form: "object", icon: icon(5), place: "강사님 키보드 옆", order: null },
  message: { form: "phone", icon: icon(8), place: "대화 중에 보여 준 스마트폰", order: null, talk: true },
  // 범인에게 보조배터리가 있냐고 물으면 꺼내 보여 준다(누가 범인인지는 판마다 다르다). 수첩에서 뒤집어 보면 외장하드.
  powerbank: {
    form: "object",
    icon: "/game/items/powerbank.png",
    place: "대화 중에 꺼내 보여 준 소지품",
    order: null,
    talk: true,
    reveal: {
      front: "/game/items/powerbank-front.png",
      back: "/game/items/powerbank-back.png",
      cover: "겉면 글씨: PowerBank\n충전 잔량 표시등 4칸\n흔히 들고 다니는 보조배터리로 보인다.",
      name: "PowerBank (외장하드)",
    },
  },
};
/** 자료 형태별 작은 그림 (수첩 표시용). */
export const FORM_ICON: Record<ClueForm, string> = { window: icon(9), paper: icon(4), object: icon(5), phone: icon(8), files: icon(1) };

// 누른 곳 → 단서 카드는 서버가 판정하고 기록한다(/api/investigate).
// 이 사건의 단서 자리 id: pc-chrome(바로가기 속성), pc-devices(USB 접속 기록), desk-usb(키보드 옆 USB), mentoring-sheet(신청표).

/** 단서가 없는 곳의 관찰문. {victim}은 피해자 이름으로 바뀐다. */
export const SPOT_TEXT: Record<string, string> = {
  monitor: "실습 화면이 떠 있다. 눈에 띄는 기록은 없다.",
  "teacher-kb": "강사님의 키보드. 자판에는 이상한 점이 없다.",
  "teacher-tower": "강사님 컴퓨터의 본체. USB 포트는 지금 모두 비어 있다.",
  screen: "스크린이 내려와 있다. 오후 강의 자료가 띄워질 자리였다.",
  door: "유리문 너머로 복도가 보인다. 계단은 복도 끝에 있다.",
  trash: "쓰레기통. 구겨진 종이뿐이다.",
  "pc-file": "열리지 않는다. 파일 이름 뒤에 낯선 글자가 붙어 있다.",
  "pc-note": "랜섬웨어에 당해 배경 화면이 안내문으로 바뀌어 있다. 파일이 모두 암호화됐고, 되찾으려면 적힌 대로 따르라는 내용이 영어로 적혀 있다. 이것만으로는 누가 했는지 알 수 없다.",
};

export const classroom: Scene = {
  id: "classroom",
  name: "강의실",
  background: "/game/scenes/classroom.png",
  width: 1536,
  height: 864,
  hotspots: [
    { id: "screen", label: "스크린", x: 37.4, y: 16.2, w: 29.3, h: 25.5 },
    { id: "mentoring-sheet", label: "벽에 붙은 종이", x: 77.4, y: 20, w: 4.6, h: 9.4 },
    { id: "door", label: "유리문", x: 92.8, y: 11, w: 7.2, h: 54 },
    { id: "trash", label: "쓰레기통", x: 88.8, y: 46.6, w: 3.8, h: 11.4 },
    // 출입통제 장치: 그림(ACCESS_PANEL)보다 조금 넓게 눌리게 한다
    { id: "door-lock", label: "출입통제 장치", x: 89.6, y: 29.8, w: 3.2, h: 9.2 },
    // 강사님 자리
    { id: "teacher-monitor", label: "강사님의 모니터", x: 70.6, y: 32.9, w: 6.4, h: 9.6, closeup: "teacher-pc" },
    { id: "teacher-tower", label: "강사님 컴퓨터 본체", x: 77.6, y: 33.8, w: 3.3, h: 8.6 },
    { id: "teacher-kb", label: "강사님의 키보드", x: 71.2, y: 40.6, w: 5.5, h: 1.8 },
    { id: "desk-usb", label: "강사님 키보드 옆", x: 79.9, y: 40.3, w: 3, h: 3.2 },
    // 수강생 자리 (단서 없음)
    { id: "monitor", label: "수강생 자리의 모니터", x: 12.8, y: 46.2, w: 36, h: 8.6 },
    { id: "monitor", label: "수강생 자리의 모니터", x: 60.6, y: 46.2, w: 23.8, h: 8.6 },
    { id: "monitor", label: "수강생 자리의 모니터", x: 8.2, y: 67.8, w: 40.4, h: 9.4 },
    { id: "monitor", label: "수강생 자리의 모니터", x: 56.4, y: 67.8, w: 32.4, h: 9.4 },
  ],
  people: [
    { suspectId: "kim", hit: { x: 21.2, y: 42.4, w: 7.6, h: 24.6 } },
    { suspectId: "hwangyc", hit: { x: 55.2, y: 42.6, w: 8.6, h: 24.8 } },
    { suspectId: "won", hit: { x: 27.4, y: 61.6, w: 8.8, h: 13 } },
    { suspectId: "hwanggh", hit: { x: 76.2, y: 61.6, w: 11.2, h: 13 } },
  ],
};

/**
 * 강사님 = 피해자(이름은 서버의 victim). 심문 대상이 아니라 질문·증거·수첩 기록이 없다. 누르면 당황한 말 한두 문장만 한다.
 * 그림이 아직 없어 여성 실루엣 임시 그림이다. 대사도 시나리오 담당 확인 전 임시 문장이고, 사건 내용은 넣지 않는다.
 * 자리: 오른쪽 유리문 앞에 쭈그려 앉아 있다.
 */
export const TEACHER = {
  hit: { x: 92, y: 49.5, w: 7, h: 19.8 },
  /** 장면에 얹는 그림의 자리. 배경 그림(1536×864)의 x 1250~1536, y 250~679를 그대로 덮는 투명 PNG라 배경과 픽셀이 맞는다. */
  art: { x: 81.38, y: 28.94, w: 18.62, h: 49.65 },
  crouch: "/game/sprites/teacher-crouch.png",
  /** 말을 걸면 용의자처럼 화면 가운데 크게 뜨는 그림. */
  figure: "/game/sprites/teacher-flustered.png",
  lines: [
    "어, 어머… 이게 무슨 일이야. 머릿속이 하얘서 아무 생각이 안 나요…",
    "미, 미안해요! 저도 지금 정신이 하나도 없어서… 조금만 있다가요.",
  ],
};

export const closeups: Record<string, Closeup> = {
  "teacher-pc": { id: "teacher-pc", title: "강사님의 컴퓨터 화면", kind: "screen" },
};

/** 시작 전 수사 규칙 카드. 번호 순서대로 왼쪽 열(1~3) → 오른쪽 열(4~6)에 놓인다. */
export const RULES: { title: string; text: string }[] = [
  { title: "질문하기", text: "용의자 네 명에게 자유롭게 질문한다. 질문은 총 20번이고, 한 번에 한 가지만 물을 수 있다." },
  { title: "현장 조사", text: "현장 조사와 수첩 보기는 질문 횟수를 쓰지 않는다." },
  { title: "최종 제출", text: "범인 1명과 동기를 한 번만 제출한다. 동기는 자유롭게 쓴다." },
  { title: "질문 규칙", text: "답을 받으면 질문 횟수가 1회 줄어든다. 한 번에 두 가지 이상 물으면 차감 없이 한 가지씩 다시 물어봐야 한다." },
  { title: "단서 활용", text: "단서 카드나 다른 사람의 말을 증거로 내밀 수 있다. 숨긴 이야기를 여는 열쇠다." },
  { title: "해결 조건", text: "범인과 동기를 모두 맞히면 해결. 시간 제한은 없다." },
];

export const SUGGESTIONS = ["점심시간에 어디 있었어요?", "강사님 자리 근처에 간 사람을 봤어요?", "요즘 강사님이랑 무슨 일 있었어요?"];

/**
 * 막혔을 때의 혼잣말 힌트 (화면 담당). 아직 못 얻은 단서 카드마다 "어느 쪽을 볼지"만 넌지시 알려 준다. 누를 곳을 콕 집거나 단서의 정체(크롬 등)를 말하지 않는다(플레이 테스트 2026-11-29: 너무 노골적).
 * [흐릿한 힌트, 구체적인 힌트]. HINT_ORDER 순서로 아직 못 얻은 첫 단서를 고른다.
 */
export const HINTS: Record<string, [string, string]> = {
  shortcut: ["강사님이 사건 직전에 무엇을 했는지부터 떠올려 보자.", "강사님 컴퓨터 화면을 좀 더 꼼꼼히 들여다봐야겠다."],
  usblog: ["누군가 이 컴퓨터에 손을 댔다면 어딘가 흔적이 남았을지도 모른다.", "강사님 컴퓨터 화면에 아직 열어 보지 않은 게 있다."],
  usb: ["강사님 책상 위를 한 번 더 둘러보자.", "강사님 자리 근처에 강사님 물건이 아닌 게 있는 것 같다."],
  mentoring: ["강사님과 수강생들 사이에 요즘 무슨 일이 있었을까.", "강의실 벽 쪽도 한 번 둘러보자."],
  message: ["현장에서 볼 건 다 봤다. 나머지는 사람들 입에서 나온다.", "찾은 단서를 사람들에게 내밀어 보자. 숨기던 걸 털어놓을지도 모른다."],
  powerbank: ["강사님 컴퓨터에 꽂혔던 장치는 지금 어디에 있을까.", "사람들이 무엇을 들고 다니는지도 물어보자."],
};
export const HINT_ORDER = ["shortcut", "usblog", "usb", "mentoring", "message", "powerbank"];
export const ALL_FOUND_HINT = "단서는 다 모았다. 이제 단서와 증언을 서로 맞대어 누구 말이 어긋나는지 따져 보자.";

/** "{victim}" 자리표시자를 채운다. */
export const fillVictim = (s: string, victim: string) => s.replaceAll("{victim}", victim);
