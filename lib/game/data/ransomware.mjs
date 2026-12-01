// 방과후 탐정단 v3.6 — 랜섬웨어 사건. 화면과 진상 모두 게임용 가상 서술이다.
// 공통 캐릭터를 유지하기 위해 엔진 내부 ID는 A=자랑, B=초조, C=심부름, D=불씨로 고정한다.
// 각 세션에서 ID에 배정되는 사람은 무작위이며 alibi는 A/B 두 갈래다.
export const SCENARIO_VERSION = 'ransomware-v3.6';
export const ROLE_NAMES = Object.freeze({ A: '자랑', B: '초조', C: '심부름', D: '불씨' });
export const ALIBIS = Object.freeze(['A', 'B']);
export const FIXED_VICTIM = '홍정민 강사님';

export const intro = [
  '점심시간이 끝난 오후 2시쯤, 식사를 마치고 강의실로 돌아온 홍정민 강사님은 다음 강의를 준비하려고 늘 하던 대로 바탕화면의 크롬 아이콘을 눌렀습니다.',
  '그런데 화면이 한 번 깜빡이더니 파일 이름 뒤에 낯선 글자가 줄줄이 붙기 시작했습니다. 아이콘은 하나둘 흰 빈 문서로 바뀌었고, 바탕화면에는 누군가 장난처럼 남긴 안내문 파일이 생겼습니다.',
  '강사님은 점심시간(1시~2시) 내내 자리를 비웠습니다. 그 사이 누군가 강사님 컴퓨터에 손을 댄 것이 분명합니다. 그날 학원에 있던 수강생은 네 명입니다. 현장을 살펴보고 네 사람에게 질문해서 범인과 그 동기를 밝혀 주세요.',
  '질문은 20번까지 할 수 있고, 현장 조사는 질문 횟수에 포함되지 않습니다.'
].join('\n');

export const clues = [
  {id:'shortcut', title:'크롬 바로가기 속성', form:'window', spot:'pc-chrome', detail:"이름: Chrome\n실행 경로: 크롬 설치 폴더가 아닌 '공용 문서' 폴더의 파일\n바로가기 만든 날짜: 오늘 1시 10분쯤\n그 파일의 속성: 만든 날짜 오늘 1시 10분쯤 / 복사해 온 곳 'PowerBank'"},
  {id:'usblog', title:'USB 접속 기록', form:'window', spot:'pc-devices', detail:'① {C}의 USB / 저장장치 / 32GB / 오늘 10시쯤 연결, 10시 반쯤 해제\n② PowerBank / 저장장치 / 1TB / 오늘 1시 5분쯤 연결, 1시 20분쯤 해제'},
  {id:'mentoring', title:'멘토링 신청표', form:'paper', spot:'mentoring-sheet', detail:'전날 3시: {A}\n전날 4시 반: {D}'},
  {id:'usb', title:'키보드 옆 32GB USB', form:'object', spot:'desk-usb', detail:'32GB USB\n뒷면 이름 스티커: {C}\n파일이 하나도 없다.'},
  {id:'message', title:'스마트폰의 푸념 메시지', form:'phone', spot:null, detail:'전날 밤 9시쯤\n{D} → {A}: 포폴 이렇게 할 거면 딴 거 알아보래. 사람들 다 듣는 데서. 그냥은 못 넘어가.'},
  // 대화로 얻는 카드. 범인({D})에게 보조배터리가 있냐고 물으면 꺼내 보여 준다(d_powerbank).
  // 화면은 처음에 평범한 보조배터리로 보여 주고(겉면에는 글씨가 없다), 수첩에서 뒤집어 보면 이 내용(정체)이 드러난다. 모델은 내밀었을 때 이 내용을 본다.
  // 찾기 전에도 브라우저로 가는 카드라 제목·내용에 사람 이름을 넣지 않는다.
  {id:'powerbank', title:'검은 보조배터리', form:'object', spot:null, detail:'뒤집어 보니 충전용 단자가 없고 USB-C 데이터 단자 하나뿐이다.\n뒷면 라벨: 외장 저장장치 1TB / 장치 이름 PowerBank\n보조배터리가 아니라 외장하드다.'},
];
export const clueIds = clues.map(c=>c.id);
export const SPOT_TO_CLUE = Object.freeze(Object.fromEntries(clues.filter(c=>c.spot).map(c=>[c.spot,c.id])));
export const culprit = 'D';
export const chatMessages = { victim: '', A: '', B: '', C: '' };
export const materials = {
  receipt: {role:'A',form:'paper',title:'식당 영수증',factIds:['a_receipt_a','a_receipt_b'], text:{A:'주문 1시쯤 2인분\n추가 주문 1시 40분쯤 1인분\n결제 1시 50분쯤',B:'주문 1시쯤 2인분\n결제 1시 50분쯤'}},
  studylog: {role:'B',form:'paper',title:'자습실 이용 기록',factIds:['b_studylog'],text:'{B} 12시 40분쯤 입실\n1시 반쯤 외출\n1시 40분쯤 재입실'},
  submit: {role:'B',form:'phone',title:'제출 완료 알림',factIds:['b_submit'],text:'방어전 자료 1시 25분쯤 제출 완료'},
  savelog: {role:'D',form:'files',title:'포폴 저장 기록',branch:'B',factIds:['d_savelog_b'],text:'포폴_최종.pptx / 12시 55분쯤 저장\n포폴_최종.pptx / 1시 50분쯤 저장'}
};

// 강의실 출입통제 장치의 출입기록. 현장에서 조회하고 한 줄씩 물증으로 확보한다(단서 카드와 별개, 채점과 무관).
// 장치 규칙: 1시에 강사님이 점심 잠금을 걸면 2시까지는 들어올 때만 카드를 찍는다. 나갈 때는 기록되지 않는다.
// 그래서 범행 시간(1시 5분~1시 20분)에 안에 누가 있었는지는 이 기록만으로 알 수 없다(B의 {D}는 잠금 전부터 안에 있었다).
// {C}의 1시 18분 입실은 "점심엔 계속 식당" 거짓말을, {D}의 입실은 1단계 알리바이(A 식당 / B 내내 자리)만 흔든다.
// who: 역할 ID 또는 'victim'. 해금 근거 원자는 'log:<who>' (입실 줄만 의미가 있다).
export const accessLog = {
  id: 'accesslog', spot: 'door-lock', title: '출입기록 (강의실)', place: '강의실', date: '사건 당일',
  note: '강의실 출입통제 장치에 남은 기록입니다. 점심시간(1시~2시)에는 문이 잠겨 카드를 찍어야 들어올 수 있고, 나갈 때는 기록되지 않습니다.',
  rows: {
    A: [
      {no:'001',time:'13:00',kind:'잠금',who:'victim'},
      {no:'002',time:'13:03',kind:'입실',who:'D'},
      {no:'003',time:'13:18',kind:'입실',who:'C'},
      {no:'004',time:'14:00',kind:'입실',who:'victim'}
    ],
    B: [
      {no:'001',time:'13:00',kind:'잠금',who:'victim'},
      {no:'002',time:'13:18',kind:'입실',who:'C'},
      {no:'003',time:'13:45',kind:'입실',who:'D'},
      {no:'004',time:'14:00',kind:'입실',who:'victim'}
    ]
  }
};
const KIND_TEXT = { 잠금: '점심시간 잠금을 건', 입실: '입실한' };
/** 출입기록 한 줄을 화면·모델용으로 채운다. text: 물증 카드 문장 */
export function accessRow(row, vars, replace) {
  const name = vars[row.who];
  const [h, m] = row.time.split(':').map(Number);
  const when = `${h > 12 ? h - 12 : h}시${m ? ` ${m}분` : ''}`;
  return { no: row.no, time: row.time, kind: row.kind, name, text: replace(`${when}에 {n|이/가} ${KIND_TEXT[row.kind]} 것으로 기록되어 있다.`, { n: name }) };
}
/** 이 갈래의 출입기록 전체 (조사 응답·세션용) */
export function accessLogView(branch, vars, replace) {
  const rows = accessLog.rows[normalizeAlibi(branch)];
  return { id: accessLog.id, title: accessLog.title, place: accessLog.place, date: accessLog.date, note: accessLog.note, rows: rows.map(r => accessRow(r, vars, replace)) };
}
/** 첨부 id 'accesslog:<순번>' → 그 줄. 없으면 null */
export function accessRowOf(branch, attachId) {
  const [id, no] = String(attachId).split(':');
  if (id !== accessLog.id) return null;
  return accessLog.rows[normalizeAlibi(branch)].find(r => r.no === no) ?? null;
}

// 기존 해금 파이프라인과 호환되는 fact 구조. branch 태그가 있는 사실은 같은 알리바이 세션에서만 유효하다.
const fact=(id, say, x={})=>({id,say,...(x.start?{}:{after:[]}),...x});
const motiveBasis = '푸념 메시지를 내밀며 무슨 일이 있었는지 묻거나, 메시지 내용을 복수와 연결해 물으면 동기 자백을 허용한다.';
export const investigationScene = '오늘 오후 2시 5분쯤, 점심시간이 끝나고 강사님 PC에서 이상이 드러난 직후다. 지금은 학원에서 친구의 질문에 답하고 있다. 학원 일정은 오전 9시부터 오후 6시까지고, 점심시간은 오후 1시부터 2시까지다.';
export const roles = {
  A: {
    title:'칭찬받은 사람',
    publicMotive:'멘토링에서 칭찬을 받았다고 자랑한다.',
    situation:'전날 3시 멘토링을 받았다. 점심에는 {C|과/와} 식당에 있었다.',
    unknown:['강사님 PC에서 무슨 일이 있었는지','PowerBank의 소유자와 쓰임'],
    never:['{D}의 범행을 직접 목격했다고 말하지 않는다.', '메시지를 주고받았다는 말을 꺼낸 다음 그 메시지를 물었을 때만 내용을 공개한다.', '다른 알리바이 분기의 사실을 이야기하지 않는다.'],
    temper: {
      base: '칭찬받은 일이 자랑스럽다. 그 일을 물으면 인정받아 기뻤던 기색이 드러난다.',
      chat: '기분 좋게 수다를 떤다. 인정받았던 얘기가 나오면 표정이 밝아진다.',
      hiding: '좋았던 부분만 이야기하고 싶은 마음이 있다. 민망한 대목을 물으면 잠시 말을 고른다.',
      pressed: '민망해서 가볍게 웃어넘기고 싶은 마음이 들지만, 물어본 것에는 답한다.',
      cracked: '좋게 보이고 싶었던 만큼 민망해하며 마지못해 인정한다. 다른 사람까지 곤란해질까 마음이 쓰인다.',
      afterward: '털어놓고 나면 기세가 누그러지고 솔직해진다.',
    },
    facts:[
      fact('a_praise','멘토링에서 강사님이 내 포폴을 잘했다고 칭찬하셨다.',{start:true}),
      fact('a_lunch_self_a','점심시간에 {C|과/와} 식당에서 같이 먹었다.',{
        branch:'A',start:true,basis:'내 점심 행적이나 식사 동행을 물으면 말한다.'
      }),
      fact('a_lunch_a','{D}도 식당 앞까지 왔다. 충전기를 두고 왔다고 말하고 돌아갔다가 1시 40분쯤 식당에 합류했다.',{
        branch:'A',start:true,basis:'{D|이/가} 처음부터 함께 있었는지, 왜 돌아갔는지 또는 언제 합류했는지 물으면 말한다.'
      }),
      fact('a_lunch_b','점심시간에 {C|과/와} 식당에서 같이 먹었다.',{
        branch:'B',start:true,basis:'내가 점심시간에 무엇을 했는지, 어디서 누구와 먹었는지 물으면 말한다.'
      }),
      fact('a_lunch_absence_b','{D|은/는} 식당에 오지 않았다. {D|이/가} 포폴을 고친다고 말했다.',{
        branch:'B',start:true,basis:'{D|이/가} 식사에 함께했는지, 왜 오지 않았는지 또는 일행 중 빠진 사람이 있는지 물으면 말한다. 포폴을 고쳤다는 건 직접 본 일이 아니라 {D}에게 들은 말이다.'
      }),
      fact('a_receipt_a','영수증에는 1시 2인분, 1시 40분 1인분 추가 주문, 1시 50분 결제가 적혀 있다.',{branch:'A',start:true,basis:'영수증이나 영수증에 적힌 결제·추가 주문을 물으면 보여 준다.',keywords:['영수증','식당','점심'],sayMaterial:'receipt'}),
      fact('a_receipt_b','영수증에는 1시 2인분, 1시 50분 결제가 적혀 있다. 추가 주문은 없다.',{branch:'B',start:true,basis:'영수증이나 영수증에 적힌 결제·추가 주문을 물으면 보여 준다.',keywords:['영수증','식당','점심'],sayMaterial:'receipt'}),
      fact('a_correction','사실 칭찬 뒤에 여기는 고치세요라는 지적도 들었다. {D|은/는} 자기 멘토링 뒤 한참 말이 없었다.',{basis:'전날 멘토링에서 들은 말, 그날 분위기, 칭찬뿐이었는지 또는 {D}의 반응을 물으면 기억을 말한다. 예: “어제 멘토링 때 분위기는 어땠어?”',keywords:['멘토링','칭찬','피드백','지적'],hint:'칭찬과 함께 받은 지적 및 {D}의 반응'}),
      // 멘토링 지적을 처음 말할 때 메시지를 주고받은 사실도 함께 흘린다.
      fact('a_message_hint','어젯밤 {D|이랑/랑} 메시지도 좀 주고받긴 했는데, 그 얘기는... 좀. (메시지 내용은 말하지 않고 말끝을 흐린다)',{after:['a_correction'],basis:'멘토링 지적을 인정할 때 함께 흘린다. 이 말만 따로 겨냥하는 질문으로는 열리지 않는다.',keywords:['어젯밤','주고받'],fallback:'어젯밤 {D|이랑/랑} 메시지도 좀 주고받긴 했는데... 그 얘기는 좀.',politeFallback:'어젯밤 {D|과/와} 메시지도 좀 주고받았어요. …그 얘기는 좀 조심스러워요.'}),
      fact('a_message','{D|이/가} 전날 밤 9시쯤 푸념 메시지를 보냈다. 자신의 포폴이 모욕당했고 그냥은 못 넘어가겠다고 했다. 자기 스마트폰의 개인 메신저 화면을 보여 준다.',{after:['a_message_hint'],basis:'어젯밤 {D|과/와} 메시지를 주고받았다고 흘린 뒤, 그 메시지에 무슨 말이 있었는지 묻거나 보여 달라고 하면 공개한다. 예: “어제 {D|이랑/랑} 주고받았다는 메시지 보여 줄 수 있어?”',keywords:['메시지','푸념','폰'],hint:'{D|이/가} 어젯밤 보낸 메시지의 내용(주고받은 사실은 지적을 인정할 때 흘린다)', gives:'message', fallback:'{D|이/가} 어젯밤 9시쯤 메시지를 보냈어. 포폴 때문에 모욕당했다고, 그냥 못 넘어가겠다고 했어.'})
    ]
  },
  B: {
    title:'배탈 난 사람',publicMotive:'방어전 자료 제출 때문에 점심을 걸렀다.',situation:'12시 40분부터 강의실과 떨어진 자습실에 있었다.',
    memories:['어제 저녁에는 매운 떡볶이를 먹었다. 함께 먹은 사람은 정해진 정보가 없다.'],
    unknown:['가방 든 뒷모습의 주인이 누구인지','강사님 자리에서 무슨 일이 있었는지'],
    never:['가방을 든 사람이 {D|이었/였}다고 단정하지 않는다.','강사님 자리에서 범행을 봤다고 말하지 않는다.'],
    temper: {
      base: '몸이 불편하고 마음이 급하다. 말이 생각보다 먼저 나와 설명 순서가 꼬일 때가 있다.',
      chat: '신경 쓰이는 일이 있어 잡담 중에도 조금 마음이 급하다.',
      hiding: '자기 사정이 민망해 평소보다 말이 잠깐 끊기지만 아는 범위에서 답한다.',
      pressed: '의심받으면 억울해서 설명이 빨라지고 당황해 말의 순서가 꼬인다.',
      cracked: '숨을 고르고, 자신이 직접 겪은 일을 시간 순서대로 다시 설명한다.',
      afterward: '한결 차분해지고 협조적으로 아는 것을 말한다.',
    },
    facts:[
      fact('b_study','점심엔 방어전 자료 제출 때문에 강의실과 떨어진 자습실에 있었다.',{start:true}),
      fact('b_studylog','자습실 이용 기록에는 12시 40분 입실, 1시 30분 외출, 1시 40분 재입실이라고 적혀 있다.',{start:true,basis:'자습실 이용 기록이나 입실·외출 시각을 물으면 보여 준다.',keywords:['자습실','기록','점심'],sayMaterial:'studylog'}),
      fact('b_submit','방어전 자료는 1시 25분쯤 제출했고 휴대폰으로 제출 완료 알림을 받았다.',{start:true,basis:'점심을 거른 이유나 자료 제출을 물으면 말한다.',keywords:['제출','방어전'],sayMaterial:'submit'}),
      fact('b_witness','배탈 때문에 1시 반쯤 화장실에 가다가 가방을 들고 계단 쪽으로 가는 누군가의 뒷모습을 봤다. 1시 40분 전쯤 강의실을 들여다보니 {D}의 자리가 비어 있었다. 가방 든 사람의 신원은 모른다.',{after:['b_studylog'],basis:'자습실 기록에 나온 1시 반 외출 때 어디에 갔거나 무엇을 봤는지 물으면 말한다.',keywords:['외출','화장실','자리','봤'],hint:'화장실에 갈 때 본 뒷모습과 빈자리'})
    ]
  },
  C: {
    title:'USB를 두고 온 사람',publicMotive:'오전에 강사님 부탁으로 USB로 자료를 옮겼다.',situation:'오전에 강사님 PC에 자신의 USB를 연결한 뒤 두고 왔다. 점심엔 {A|과/와} 식당에서 먹었다.',
    unknown:['강사님 PC에서 누가 무엇을 변경했는지'],
    never:['보조배터리처럼 보인 장치를 자신이 꽂았다고 말하지 않는다.','털어놓은 목격 내용보다 더 많이 본 것처럼 말하지 않는다.'],
    temper: {
      base: '자기 실수가 다른 사람에게 문제를 만들었을까 걱정한다. 공손하고 조심스럽다.',
      chat: '조심스럽지만 친절하다. 도울 수 있는 부분은 성실하게 알려준다.',
      hiding: '자기 실수가 드러날까 걱정해 잠시 망설이고, 지금 말할 수 있는 부분부터 답한다.',
      pressed: '책임질 일이 생길까 긴장한다. 미안한 기색을 보이면서 자신이 아는 범위를 설명한다.',
      cracked: '혼날까 걱정하고 민망해하면서도 자신이 한 일은 인정한다.',
      afterward: '미안해하며 더 보탤 수 있는 내용이 있으면 성실하게 설명한다.',
    },
    facts:[
      fact('c_usb_morning','오전 10시쯤 강사님 부탁으로 내 32GB USB를 연결해 자료를 옮겼다. 끝난 뒤 비웠다.',{start:true}),
      fact('c_lunch','1시부터 {A|과/와} 식당에서 밥을 먹었다. 1시 15분쯤 USB를 찾으러 나갔다가 1시 25분쯤 식당으로 돌아왔다.',{start:true}),
      fact('c_witness_a','USB를 찾으려고 1시 15분 넘어서 돌아갔다가 강사님 의자에서 {D|과/와} 마주쳤다. {D|이/가} 충전 중이라고 했고, 본체에 검은 보조배터리처럼 생긴 물건이 있었다. 당황해 USB는 못 가져왔다.',{branch:'A',needs:{any:['clue:usblog','clue:usb','log:C']},basis:'점심에 강의실에 돌아왔는지, 왜 돌아왔는지, 또는 USB를 되찾으러 갔는지 물으면 인정한다.',keywords:['USB','가져','찾','점심'],hint:'USB를 찾으러 갔다가 마주친 사람'}),
      fact('c_witness_b','USB를 찾으려고 1시 15분 넘어서 돌아갔다가 강사님 의자에 앉은 우리 반 학생의 뒷모습을 봤다. 누군지는 모른다. 본체에 검은 보조배터리 같은 것이 꽂혀 있었다.',{branch:'B',needs:{any:['clue:usblog','clue:usb','log:C']},basis:'점심에 강의실에 돌아왔는지, 왜 돌아왔는지, 또는 USB를 되찾으러 갔는지 물으면 인정한다.',keywords:['USB','찾','자리','점심'],hint:'USB를 찾으러 갔다가 본 학생의 뒷모습'}),
      fact('c_usb_reason','오전 내 USB는 자료를 옮긴 뒤 비운 것이다. 챙겨 가라는 강사님 말씀을 잊었고, 혼날까 봐 뒤늦게 찾으러 갔다.',{needs:{all:['clue:usblog','clue:usb']},basis:'USB를 비운 이유나 기록에는 사용 흔적이 있는데 지금 USB가 비어 있는 이유를 물으면 인정한다.',keywords:['USB','비었','기록','오전'],hint:'두고 온 USB가 비어 있는 이유'})
    ]
  },
  D: {
    title:'범인',publicMotive:'전날 강사님과 포트폴리오 멘토링을 받았다.',situation:'전날 4시 반에 포트폴리오 멘토링을 받았다.',
    alibiCover: {
      A: '충전기를 가지러 자기 자리로 돌아갔고 강사님 자리에는 가지 않았다고 주장한다. 충전기를 찾았는지, 챙겼는지, 지금 어디에 있는지 물으면 가지러 갔지만 못 찾았다고 답한다.',
      B: '강사님 자리로 갔는지 물으면, 잠깐 화장실에 다녀왔을 뿐이고 강사님 자리에는 안 갔다고 답한다.'
    },
    unknown:['{B|이/가} 자습실에 남아 있던 것'],
    never:['범행이 입증되기 전에 누가 범인인지 실토하지 않는다.', '모욕감을 느꼈다는 사실만으로 범행을 시인하지 않는다.', '실제 악성코드 제작·배포 방법을 설명하지 않는다.', '다른 갈래의 사실을 말하지 않는다.', 'PowerBank가 저장장치라고 인정하기 전에는 평범한 보조배터리라고만 말한다.'],
    temper: {
      base: '자존심이 강하고 감정을 누른다. 아무렇지 않은 척 담담하게 말한다.',
      chat: '평소처럼 무심해 보이려 한다. 불편한 화제가 나와도 티를 감추려 한다.',
      hiding: '태연한 척하지만 말수가 줄고, 답하기 전에 잠시 생각한다.',
      pressed: '증거 없이 의심받으면 무시당했다고 느껴 불쾌해한다. 물러서지 않고 현재 할 수 있는 주장으로 답한다.',
      cracked: '자존심 때문에 담담한 척한다. 거짓말이 드러나면 짧고 분명하게 인정한다.',
      afterward: '말수가 줄고, 자신이 인정한 일을 돌아보면서 조금 후회하는 기색이 비친다.',
    },
    facts:[
      fact('d_alibi_a','오후 1시쯤에는 {A|이랑/랑} {C|이랑/랑} 식당에서 밥을 먹고 있었다.',{branch:'A',start:true,revokedBy:['d_stage1_a','d_stage2_a','d_stage3_a']}),
      fact('d_alibi_b','점심시간 내내 내 자리에서 포폴을 고쳤다. 저장 기록도 있다.',{branch:'B',start:true,revokedBy:['d_stage1_b','d_stage2_b','d_stage3_b']}),
      // 보조배터리라고 우기며 꺼내 보여 준다(답하면 powerbank 카드를 준다, gives). 정체를 인정하면(3단계) 더는 우기지 않는다.
      fact('d_powerbank','늘 들고 다니는 검은 보조배터리가 있다. 그냥 평범한 보조배터리라며 꺼내 보여 준다.',{start:true,revokedBy:['d_stage3_a','d_stage3_b'],gives:'powerbank',keywords:['보조배터리','배터리','PowerBank','파워뱅크'],fallback:'응, 있어. 이거. 그냥 보조배터리야.'}),
      fact('d_mood','멘토링은 받았어. 별일 없었어. …그 얘기는 더 하고 싶지 않아.',{
        start:true,
        basis:'자기 멘토링이나 강사님과 개인적으로 무슨 일이 있었는지 묻는 질문에는 이 진술로 답한다. “어제 멘토링 어땠어?”, “강사님이랑 무슨 일 있었어?”, “강사님한테 무슨 말 들었어?”가 해당한다. ' +
          '범행을 이미 인정한 뒤에도 동기가 아직 공개되지 않았다면 이 질문에는 멘토링을 받았고 별일 없었으며 더 이야기하고 싶지 않다는 뜻을 캐릭터 말투로 전하고, disclosed에 d_mood를 넣는다. 질문이 장치나 범행 수법을 묻는다면 해당 진술로 답한다.',
        revokedBy:['d_motive_a','d_motive_b']
      }),
      fact('d_savelog_b','포폴 파일을 12시 55분과 1시 50분에 저장했다. 그 사이엔 저장 기록이 없다.',{branch:'B',basis:'포폴 파일 저장 기록을 보여 달라고 직접 물으면 보여 준다.',keywords:['저장','기록','포폴'],sayMaterial:'savelog'}),
      fact('d_stage1_a','1시쯤 식당에서 같이 먹었다고 한 것은 거짓말이었다. 충전기를 가지러 학원에 돌아갔다가 1시 40분쯤 식당에 합류했다.',{branch:'A',admission:'alibi',fallback:'한 시에 같이 먹었다고 한 건 거짓말이었어. 학원에 돌아갔다가 한 시 사십 분쯤 식당에 합류했어.',needs:{any:['cite:a_lunch_a','cite:a_receipt_a','log:D']},basis:'1시쯤 두 사람과 식당에서 밥을 먹고 있었다는 주장을 반박한다. 혼자 학원으로 돌아갔는지, 또는 추가 주문 전 어디에 있었는지 따진다.',keywords:['식당','영수증','추가 주문','돌아'],hint:'식당에서 잠깐 혼자 빠졌던 사실'}),
      fact('d_stage1_b','점심 내내 자리에 있었다고 한 것은 거짓말이었다. 포폴 저장 두 번 사이에는 자리를 비웠다.',{branch:'B',admission:'alibi',after:['d_savelog_b'],fallback:'내내 자리에 있었다고 한 건 거짓말이었어. 포폴 저장 두 번 사이에 자리를 비웠어.',needs:{any:['cite:b_witness','log:D']},basis:'포폴 저장 기록 사이에 자리를 비웠는지 또는 그때 자리에 없었다는 근거를 들어 따진다.',keywords:['저장','공백','빈자리'],hint:'저장 기록 사이에 자리를 비운 사실'}),
      fact('d_stage2_a','강사님 자리에 가서 강사님 컴퓨터에 장치를 꽂았다. 그때 {C|과/와} 마주쳤다.',{branch:'A',admission:'scene',needs:'cite:c_witness_a',basis:'목격자가 강사님 자리에서 직접 본 사람이 본인인지, 본인이 그 자리에 가서 강사님 PC에 장치를 꽂았는지를 따진다.',keywords:['강사님 자리','목격','충전'],hint:'강사님 자리에 있었던 사실'}),
      fact('d_stage2_b','강사님 자리에 가서 강사님 컴퓨터에 장치를 꽂았다.',{branch:'B',admission:'scene',needs:{all:['cite:c_witness_b',{any:[{all:[{any:['cite:a_lunch_b','cite:a_receipt_b']},'cite:b_studylog']},{all:['clue:powerbank','clue:usblog']}]}]},basis:'강사님 자리에서 목격된 뒷모습이 본인인지, 본인이 그 자리에 가서 강사님 PC에 장치를 꽂았는지를 따진다.',keywords:['뒷모습','알리바이','강사님 자리','PowerBank','외장하드'],hint:'강사님 자리에 있었던 사실'}),
      fact('d_stage3_a','PowerBank는 보조배터리가 아닌 저장장치다. 내가 그 장치에서 가져온 파일과 가짜 크롬 바로가기로 사건을 일으켰다.',{branch:'A',admission:'crime',needs:{all:['clue:shortcut','clue:usblog','cite:c_witness_a']},basis:'강사님 PC에 꽂은 PowerBank가 외장하드였는지, 그 장치의 파일로 가짜 크롬 바로가기를 만들었는지, 또는 그 과정으로 사건을 일으켰는지를 따진다.',keywords:['PowerBank','저장장치','외장하드','바로가기','범행'],hint:'보조배터리라는 마지막 거짓말'}),
      fact('d_stage3_b','PowerBank는 보조배터리가 아닌 저장장치다. 내가 그 장치에서 가져온 파일과 가짜 크롬 바로가기로 사건을 일으켰다.',{branch:'B',admission:'crime',needs:{all:['clue:shortcut','clue:usblog','cite:c_witness_b']},basis:'강사님 PC에 꽂은 PowerBank가 외장하드였는지, 그 장치의 파일로 가짜 크롬 바로가기를 만들었는지, 또는 그 과정으로 사건을 일으켰는지를 따진다.',keywords:['PowerBank','저장장치','외장하드','바로가기','범행'],hint:'보조배터리라는 마지막 거짓말'}),
      fact('d_motive_a','사람들 앞에서 포폴을 무시당해서 화가 났다. 강사님도 당해 보라고 복수했다. 이제는 그 정도로 할 일은 아니었다고 생각한다.',{branch:'A',admission:'motive',needs:'clue:message',basis:motiveBasis,keywords:['멘토링','메시지','복수'],hint:'공개 모욕에 대한 복수의 동기'}),
      fact('d_motive_b','사람들 앞에서 포폴을 무시당해서 화가 났다. 강사님도 당해 보라고 복수했다. 이제는 그 정도로 할 일은 아니었다고 생각한다.',{branch:'B',admission:'motive',needs:'clue:message',basis:motiveBasis,keywords:['멘토링','메시지','복수'],hint:'공개 모욕에 대한 복수의 동기'})
    ]
  }
};
export const roleIds = Object.keys(roles);
export const contradictions = [
  {id:'M01-A',branch:'A',fact:'d_stage1_a',title:'식당 알리바이의 빈틈'},
  {id:'M01-B',branch:'B',fact:'d_stage1_b',title:'포폴 저장 기록의 공백'},
  {id:'M02',branch:'A',fact:'d_stage2_a',title:'강사님 자리 목격'},
  {id:'M02',branch:'B',fact:'d_stage2_b',title:'강사님 자리 목격'},
  {id:'M03',branch:'A',fact:'d_stage3_a',title:'PowerBank의 정체'},
  {id:'M03',branch:'B',fact:'d_stage3_b',title:'PowerBank의 정체'},
  {id:'M04',branch:'A',fact:'d_motive_a',title:'모욕과 복수'},
  {id:'M04',branch:'B',fact:'d_motive_b',title:'모욕과 복수'},
  {id:'O01',fact:'c_usb_reason',title:'오전 USB의 주인'},
  {id:'O02',fact:'b_witness',title:'초조의 화장실 동선'}
];
export const motive = '홍정민 강사님에게 공개 멘토링에서 포트폴리오를 모욕당한 것이 원인이며, 그에 대한 복수로 사건을 일으켰다.';
export const truth = [
  '범인은 {D}입니다. 피해자는 홍정민 강사님입니다.',
  '전날 {A|은/는} 오후 3시 멘토링에서 칭찬과 수정 의견을 함께 들었지만 칭찬만 자랑했습니다. 오후 4시 반 {D|은/는} 여러 사람 앞에서 포트폴리오를 심하게 지적받아 모욕감을 느꼈습니다. {A|은/는} 멍하니 있던 {D|을/를} 봤고 밤 9시에 푸념 메시지를 받았습니다.',
  '그날 밤 {D|은/는} 보조배터리처럼 보이지만 실제로는 1TB 저장장치인 PowerBank를 준비했습니다.',
  '당일 오전 {C|은/는} 강사님 부탁으로 자료 전달용 USB를 연결했다가 키보드 옆에 두고 갔습니다. {B|은/는} 12시 40분부터 자습실에서 자료를 제출하고 있었습니다.',
  '{D|은/는} 점심시간인 1시 5분쯤 강사님 PC에 PowerBank를 연결했고 1시 10분쯤 바로가기가 변경되었습니다. 1시 20분쯤 장치를 뽑았습니다. {C|은/는} 1시 18분쯤 강사님 자리에서 사람과 장치를 목격했습니다.',
  '{branchTruth}',
  '2시 강사님이 바탕화면의 크롬 바로가기를 클릭한 뒤 파일의 모습이 변하고 사건이 발생했습니다. {D|은/는} 공개 멘토링에서 받은 모욕감을 복수의 이유로 삼았습니다.',
  '다른 사람들도 각자의 행동을 숨겼지만 사건을 일으킨 것은 {D}뿐입니다.'
].join('\n\n');
export const caseKeywords = ['PowerBank','보조배터리','USB','멘토링','포폴','크롬','식당','자습실','1시','저장','모욕','랜섬웨어'];

export const normalizeAlibi = value => ALIBIS.includes(value) ? value : 'A';
export function availableFacts(roleId, branch) {
  if (!ALIBIS.includes(branch)) throw new Error('알리바이 값 오류');
  return roles[roleId].facts.filter(f=>!f.branch||f.branch===branch);
}
// shown: 이 NPC가 이미 보여 준 자료 id. 같은 자료를 매번 다시 띄우지 않고, 한 답에 둘이 나오면 다음 답에서 나머지를 보여 준다.
export function getMaterial(factIds, branch, vars, replace, shown = []) {
  const found=Object.entries(materials).find(([id,x])=>!shown.includes(id)&&(!x.branch||x.branch===branch)&&x.factIds.some(f=>factIds.includes(f)));
  if(!found) return null;
  const [id,m]=found;
  return {id,form:m.form,title:m.title,text:replace(typeof m.text==='string'?m.text:m.text[branch],vars)};
}
export function scoreGrade(correct, solvedIds) {
  if(!correct)return 'C';
  const solved=new Set(solvedIds);
  const core=['M01','M02','M03','M04'];
  const all=core.every(k=>[...solved].some(s=>s===k||s.startsWith(k+'-')));
  if(!all)return 'B';
  return ['O01','O02'].every(k=>solved.has(k))?'S':'A';
}
