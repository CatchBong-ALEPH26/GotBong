# GotBong · 방과후 탐정단

**스무 번의 질문으로 진실을 밝혀라.**

점심시간이 끝난 뒤 강사님의 PC가 잠겼습니다. 교실에서 단서를 찾고, 네 명의 AI 용의자에게 직접 질문해 **범인과 동기**를 밝혀내는 1인용 웹 추리게임입니다. 새 판마다 역할을 다시 배정해 범인과 알리바이가 달라질 수 있습니다.

**[브라우저에서 플레이하기](https://gotbong.aleph26.workers.dev/)**

![용의자 네 명이 앉아 있는 방과후 탐정단의 픽셀 아트 교실](public/game/scenes/classroom.png)

## 플레이 방법

1. **조사하기.** 교실의 물건과 기록을 살펴보고 단서를 수첩에 모읍니다.
2. **심문하기.** “점심시간에 어디 있었어?”처럼 직접 질문합니다. 진술이 어긋나면 기록이나 다른 용의자의 말을 증거로 내밀 수 있습니다.
3. **추리 제출하기.** 최대 20번의 질문으로 모은 단서를 대조해, 범인을 고르고 동기를 적습니다.

## 아키텍처

게임 화면에서 질문을 보내면 서버가 AI 모듈에 대사를 요청합니다. 서버는 대화 기록과 남은 질문 횟수를 데이터베이스에 저장한 뒤 답변을 화면에 돌려줍니다.

```mermaid
flowchart LR
    UI["게임 화면"] <-->|질문과 답변| Server["게임 서버"]
    Server <-->|증거 검토와 대사 생성| AI["AI 모듈"]
    Server <-->|게임 상태 조회·저장| DB["데이터베이스"]
```

<details>
<summary>게임 서버 내부 구조 보기</summary>

플레이어의 질문과 증거는 게임 API가 받습니다. 심문 처리가 현재 상태와 증거를 게임 규칙에 전달하면, 규칙은 공개할 수 있는 진술을 정합니다. 게임 API는 결과를 저장한 뒤 답변과 남은 질문 횟수를 화면에 돌려줍니다. AI 모듈은 게임 서버에서 실행됩니다.

```mermaid
flowchart TB
    Input["게임 화면 · 입력"]
    Output["게임 화면 · 출력"]

    subgraph Server["게임 서버"]
        API["게임 API"]
        Q["심문 처리"]
        S["최종 추리 판정"]
        Store["저장 모듈"]
        R["게임 규칙"]

        API <-->|질문 ↔ 답변| Q
        API <-->|제출 ↔ 판정| S
        API <-->|조회·저장| Store
        Q -->|현재 상태·증거| R
        R -->|공개할 진술| Q
    end

    Input -->|질문·증거 / 범인·동기| API
    API -->|대사·남은 횟수·최종 결과| Output

    Q <--->|대사 생성·증거 검토| AI["AI 모듈 · 답변과 검증"]:::major
    S <--->|동기 평가| AI
    Store <--->|상태 조회·저장| DB["데이터베이스 · D1"]:::major

    style Server fill:none,stroke:#8b949e
    classDef major font-size:18px,stroke-width:1.5px
```

</details>

## AI 심문은 어떻게 작동하나요?

답변 AI는 용의자의 기억, 성격, 이전 대화를 바탕으로 대사를 씁니다. **어떤 자백을 공개할지는 서버가 정합니다.**

평상시에는 “점심시간에 어디 있었어?”처럼 물으면 답변 AI가 바로 답합니다. 범인에게 질문과 증거를 함께 보내고 아직 인정하지 않은 자백 항목이 있을 때 증거 검증 AI를 호출합니다. 질문 없이 증거만 내밀면 서버가 공개 조건을 확인합니다.

### 질문 하나로 보는 각 요소의 역할

출입 기록을 붙여서 **“이 시간에 교실에 들어갔어?”**라고 물었다고 해봅시다.

| 요소 | 이 질문에서 하는 일 |
| --- | --- |
| 게임 화면 | 선택한 용의자와 질문, 첨부한 출입 기록을 서버로 보내고 답변을 보여줍니다. |
| 게임 API | 질문 횟수가 남았는지, 이 판에서 확보한 기록인지 확인하고 심문을 요청합니다. |
| 심문 처리 | 이전 대화와 제출한 증거를 모아, 이번에 증거 검증 AI를 호출할지 확인합니다. |
| 증거 검증 AI | 호출 조건이 맞으면 “이 출입 기록이 그 시간에 교실에 없었다는 말을 반박하는가?”를 판단합니다. |
| 게임 규칙 | 판정 결과와 시나리오의 필수 증거를 대조해, 이번에 입실 사실을 인정할 수 있는지 결정합니다. |
| 답변 AI | 입실을 인정할 수 있다면 “그때 교실에 들어갔어.”처럼 그 인물의 말투로 대사를 씁니다. |
| 저장 모듈과 D1 | 대화, 인정한 사실, 남은 질문 횟수를 저장해 다음 심문에서 이어서 사용합니다. |

**최종 추리 판정**은 수사가 끝나고 범인과 동기를 제출할 때 작동합니다. 서버가 범인 지목을 확인하고, 범인이 맞으면 AI가 플레이어가 적은 동기를 평가합니다.

<details>
<summary>AI 심문 흐름 보기</summary>

```mermaid
flowchart LR
  input["입력 확인"]
  judge["증거 검증 AI"]
  rules["자백 여부·범위 결정"]
  reply["답변 AI"]
  save["응답 확인·저장"]
  input -->|범인에게 증거를 붙여 질문| judge
  input -->|평상시| rules
  judge -->|검증 AI의 판정| rules
  rules --> reply
  reply --> save
```

</details>

## 구현 포인트

| 구현 | 게임에서 하는 일 |
| --- | --- |
| 진술 범위 제어 | 인물과 사건 갈래에 맞는 기억을 제공합니다. 범인의 숨겨진 사실은 공개 조건을 충족한 뒤 대사 생성에 사용하고, 인정한 사실은 다음 질문에도 반영합니다. [심문 파이프라인](lib/ai/pipeline.mjs) |
| 조건부 증거 검증 | 판정이 필요한 증거 첨부 질문에 검증 AI를 호출합니다. 서버는 시나리오에 정의한 필수 증거와 선행 진술을 대조합니다. [게임 규칙](lib/game/game.mjs) |
| 프롬프트 캐싱 | 공통 답변 규칙과 캐릭터 설정을 앞에 배치합니다. 캐시 적중 시 일치하는 앞부분의 입력 처리를 재사용할 수 있습니다. [프롬프트 조립](lib/ai/prompts.mjs) |
| 중복 차감 방지 | 같은 요청 ID가 재전송되면 저장된 응답을 돌려줍니다. 질문 횟수와 대화는 D1에 한 트랜잭션으로 저장합니다. [질문 API](app/api/question/route.js) · [D1 저장](lib/server/db-d1.mjs) |

## 기술 스택

![웹 브라우저, Cloudflare Workers와 vinext, Cloudflare D1과 OpenAI API의 연결 구조](docs/design/service-architecture-diagram.png)

화면과 API는 vinext를 통해 하나의 Cloudflare Worker에서 실행됩니다. 로컬 개발에서는 고정 응답(Fixture)으로 AI 키 없이 게임 흐름을 확인할 수 있습니다.

## 로컬에서 실행하기

Node.js 24 이상이 필요합니다. 저장소를 내려받은 뒤 루트에서 실행하세요.

```sh
npm ci
npm run db:migrate:local
npm run dev
```

브라우저에서 [localhost:3000](http://localhost:3000)을 열면 됩니다. 로컬 D1에만 테이블을 만듭니다.

```sh
npm test
npm run build
```

자동 테스트는 게임 규칙, 증거와 자백 조건, API 계약, 요청 재전송과 동시 저장을 검사합니다. 실제 모델 호출 없이 실행됩니다. [게임 규칙 테스트](test/game.test.mjs) · [API 테스트](test/api.test.mjs)

<details>
<summary>실제 모델로 로컬에서 실행하기</summary>

루트의 Git 제외 파일인 `.dev.vars`에 `OPENAI_API_KEY`를 설정한 뒤 `npm run dev:ai`를 실행하세요. 실제 AI 호출에는 비용이 발생합니다.

</details>

## 팀과 프로젝트 자료

CatchBong 팀이 함께 만든 프로젝트입니다. 작업별 변경과 기여 내역은 GitHub에서 확인할 수 있습니다. [Pull Requests](https://github.com/CatchBong-ALEPH26/GotBong/pulls?q=is%3Apr) · [기여자](https://github.com/CatchBong-ALEPH26/GotBong/graphs/contributors)

[AI 설계 기록](docs/game/AI_REDESIGN_DECISIONS.md) · [운영 가이드](docs/CLOUDFLARE_DEPLOYMENT.md) · [음원 크레딧](public/audio/CREDITS.md)
