# ChatGPT ↔ Agent Handoff 및 Persistent Remote Runtime v1 스펙

- 작성일: 2026-08-28
- 대상 저장소: `irron2004/ai_dashboard`
- 검토 기준: `main@acea75818e2f0a2cf7e2b714facc51fe010d1143`
- 상태: Proposed
- 제안 문서 경로: `docs/superpowers/specs/2026-08-28-chatgpt-agent-handoff-remote-runtime-design.md`

---

## 0. 한 줄 정의

`ai_dashboard`를 **프로젝트·worktree·Agent 세션·ChatGPT 대화를 정확히 연결하고, 원격 Agent는 앱 종료 후에도 계속 실행하며, 완료·응답 대기·검토 결과를 놓치지 않게 하는 개인용 AI Mission Control**로 확장한다.

---

## 1. 현재 개발 현황

### 1.1 이미 구현된 기반

현재 `main`에는 다음 기반이 있다.

1. 프로젝트·worktree·slot·agent 기반 pane identity
   - `AgentPaneIdentity = paneId + projectId + worktreePath + slotId + agent + optional sessionId`
   - 동일 프로젝트·동일 agent의 복수 세션을 구분할 기반이 존재한다.

2. CLI 세션 복원
   - `workspace_pane_v2`가 pane identity와 `last_session_id`, `was_open`을 보존한다.
   - 앱 재시작 시 이전에 열려 있던 pane을 복원한다.

3. Agent 대화 수집과 Q/A 히스토리
   - Codex·Claude·OpenCode transcript를 읽어 사용자 질문과 assistant 답변을 pair로 구성한다.
   - 최근 질문, 세션 ID, exchange ID, branch, workspace hint를 제공한다.

4. Agent 활동 상태
   - `working`, `awaiting_user`, `idle`, `error`, `disconnected`를 구분한다.
   - 프로세스 생존 여부, 최근 활동 시각, 최근 질문, worktree와 slot을 표시한다.

5. Task·메모·Resume·Context Composer
   - 대화에서 Task 자동 추출, 수동 Task, 프로젝트 메모, ResumeBanner가 구현돼 있다.
   - Task context를 조립해 terminal에 넣거나 clipboard에 복사할 수 있다.

6. SSH·원격 명령·MCP 기반
   - `ssh://` 프로젝트, SSH 명령 실행, 원격 wiki/engine 실행 기반이 있다.
   - read-only Workspace Retrieval MCP가 존재한다.

7. PM 및 UI 재구성
   - `전체`, `홈`, `문서`, `지식`, `위키 생성`, `히스토리`, `회고` 탭이 있다.
   - 프로젝트 카드, 최근 질문, Agent 상태, 다음 할 일을 볼 수 있다.

### 1.2 현재 요구사항 대비 결손

| 요구사항 | 현재 상태 | 판정 |
|---|---|---|
| 프로젝트/worktree/slot/agent 구분 | 구현됨 | 강함 |
| 이전 질문·답변 확인 | 구현됨 | 강함 |
| Agent 세션 ID 복원 | pane restore 중심 | 부분 |
| 정확한 pane에 텍스트 전달 | PTY API는 가능하나 일부 UI가 legacy key 사용 | 위험 |
| 완료 후 `검토 필요` 상태 | 별도 상태 없음 | 미구현 |
| 원격 작업의 앱 종료 후 생존 | SSH PTY가 Electron 프로세스에 귀속 | 미구현 |
| 재실행 후 원격 tmux 발견·재접속 | 없음 | 미구현 |
| Attach/Detach와 Stop/Kill 분리 | 없음 | 미구현 |
| ChatGPT 대화와 Agent 세션 연결 | 저장 모델·API 없음 | 미구현 |
| GPT 답변 완료 감지 | 없음 | 미구현 |
| GPT 답변을 정확한 Agent로 전달 | 없음 | 미구현 |
| Attention-first 전체 화면 | 프로젝트 카드 중심 | 부분 |
| ChatGPT Web용 MCP write workflow | retrieval MCP는 read-only STDIO | 미구현 |

### 1.3 즉시 수정해야 할 기존 위험

`DevHarnessPanel`은 주입 대상을 `${projectId}:${agent}`로 계산하지만 현재 Agent terminal key는 `projectId + worktree hash + slotId`이다. 따라서 복수 worktree 또는 동일 Agent slot 환경에서는 잘못된 대상에 전달하거나 전달에 실패할 가능성이 있다.

이 문제는 신규 기능과 독립적으로 P0에서 먼저 고친다.

---

## 2. 목표

### G1. 정확한 세션 식별

모든 Agent 작업은 다음 identity로 식별한다.

```text
projectId
+ worktreePath
+ slotId
+ agent
+ paneId
+ agentSessionId
```

ChatGPT 답변 전송은 현재 선택된 terminal이 아니라 **저장된 target identity**를 사용한다.

### G2. 원격 작업 지속성

원격 프로젝트에서는 다음이 성립해야 한다.

```text
ai_dashboard 종료 ≠ 원격 Agent 종료
SSH 연결 종료      ≠ 원격 Agent 종료
로컬 PC 종료       ≠ 원격 Agent 종료
```

원격 Agent의 실행 소유자는 Electron PTY가 아니라 원격 tmux session이다.

### G3. ChatGPT ↔ Agent 연결

특정 ChatGPT 대화를 특정 Agent pane과 연결한다.

```text
Coin / toss-api / Codex 1
        ↕
ChatGPT / Toss API architecture review
```

다른 프로젝트·worktree·slot로의 오배송은 명시적 rebind 없이는 불가능해야 한다.

### G4. 답변 완료 및 전달 상태

ChatGPT의 검토 결과가 제출되면 다음 상태로 보인다.

```text
GPT 답변 완료
→ Codex 전달 대기
```

사용자는 `복사`, `입력창에 넣기`, `보내고 실행` 중 하나를 선택한다.

### G5. Attention-first UI

앱 첫 화면은 프로젝트 정보를 모두 읽게 하기보다 다음 항목을 우선 표시한다.

1. 사용자 응답 대기
2. GPT 답변 전달 대기
3. 작업 완료·검토 필요
4. 전달 실패·원격 오류
5. 장시간 무활동 작업

---

## 3. 비목표

v1에서 다음은 범위 밖이다.

1. Local Agent를 앱 종료 후 계속 살리는 기능
2. ChatGPT Web DOM을 기본 방식으로 scraping하는 기능
3. 사용자 확인 없는 완전 자동 ChatGPT→Agent 실행
4. 모든 ChatGPT 과거 대화의 자동 수집
5. 현재 wiki/retrieval 구조의 전면 교체
6. ChatGPT Web 대화에 외부 프로세스가 임의로 메시지를 push하는 기능
7. ChatGPT 세션 correlation ID만으로 사용자를 인증하는 기능

---

## 4. 핵심 용어

### 4.1 Pane Identity

프로젝트 안의 화면상 Agent terminal 위치를 식별한다. 앱 재시작과 무관하게 안정적이어야 한다.

### 4.2 Agent Session ID

Codex thread ID 또는 Claude/OpenCode session ID다. pane은 유지되지만 session ID는 resume·fork·fresh start에 따라 바뀔 수 있다.

### 4.3 Remote Runtime

원격 서버에서 실제 Agent process를 보유하는 tmux session과 wrapper 상태다.

### 4.4 Handoff Channel

특정 Agent pane과 특정 ChatGPT 대화를 연결하는 지속 관계다.

### 4.5 Handoff Item

Agent→ChatGPT 검토 요청 또는 ChatGPT→Agent 검토 결과 한 건이다.

### 4.6 Transport와 Runtime

- Transport: 현재 dashboard가 원격 terminal에 붙어 있는지
- Runtime: 원격 tmux 및 Agent process가 실제 살아 있는지

두 상태를 절대 하나로 합치지 않는다.

---

## 5. 전체 아키텍처

```text
ChatGPT Web
   │
   │ Plugin / MCP
   ▼
Handoff MCP Gateway
   │
   ▼
HandoffService ───────────────┐
   │                          │
   ▼                          ▼
Handoff Stores          Attention Projection
   │                          │
   └────────────┬─────────────┘
                ▼
           ai_dashboard UI
                │
        AgentDeliveryService
          ┌─────┴──────────┐
          ▼                ▼
    Local PTY Adapter   Remote tmux Adapter
          │                │
          ▼                ▼
    Codex/Claude       Codex/Claude on SSH

Optional managed Codex path:
AgentDeliveryService → Codex App Server Adapter → thread/resume + turn/start
```

아키텍처는 세 bounded context로 나눈다.

1. **Managed Agent Runtime**
   - Local/Remote process, transport, turn state, session reconciliation

2. **ChatGPT Handoff**
   - chat binding, review request/result, delivery, receipt

3. **Attention Projection**
   - 지금 사용자가 봐야 하는 항목을 전 프로젝트에서 정렬

---

## 6. 데이터 모델

### 6.1 ManagedAgentSession

기존 `AgentActivity`는 launch-scoped 이벤트 projection으로 유지하고, 재시작·원격 생존을 담당하는 별도 authoritative entity를 만든다.

```ts
type AgentLocation = 'local' | 'remote'
type AgentProcessState = 'unknown' | 'alive' | 'exited'
type AgentTurnState = 'idle' | 'working' | 'awaiting_user' | 'completed' | 'failed'
type AgentTransportState = 'detached' | 'connecting' | 'attached' | 'unreachable' | 'error'
type AgentReviewState = 'none' | 'review_needed' | 'reviewing' | 'answer_ready' | 'delivered'

type ManagedAgentSession = {
  id: string
  paneId: string
  projectId: string
  worktreePath: string
  slotId: string
  agent: 'claude' | 'codex' | 'opencode'

  agentSessionId?: string
  location: AgentLocation

  remoteRuntimeId?: string
  tmuxSession?: string
  sshAuthority?: string

  processState: AgentProcessState
  turnState: AgentTurnState
  transportState: AgentTransportState
  reviewState: AgentReviewState

  currentLabel?: string
  lastQuestion?: AgentQuestionSummary
  lastActivityAt: string
  completedAt?: string
  exitCode?: number
  reason?: string

  revision: number
  createdAt: string
  updatedAt: string
}
```

### 6.2 HandoffChannel

```ts
type HandoffChannel = {
  id: string
  paneId: string
  projectId: string
  worktreePath: string
  slotId: string
  agent: 'claude' | 'codex' | 'opencode'
  agentSessionId?: string

  provider: 'chatgpt'
  chatSessionHash?: string
  chatLabel?: string
  chatUrl?: string

  status: 'unbound' | 'active' | 'paused' | 'archived'
  createdAt: string
  updatedAt: string
}
```

`chatSessionHash`는 ChatGPT tool call의 anonymized session ID를 서버 secret으로 HMAC한 값이다. 원문 session metadata는 로그에 남기지 않는다.

`chatUrl`은 공식 session metadata에서 얻을 수 있다고 가정하지 않는다. 사용자가 직접 저장하거나 별도 browser helper가 제공한 경우에만 존재한다.

### 6.3 HandoffItem

```ts
type HandoffDirection = 'agent_to_chatgpt' | 'chatgpt_to_agent'
type HandoffStatus =
  | 'draft'
  | 'available'
  | 'in_review'
  | 'answer_ready'
  | 'staged'
  | 'delivered'
  | 'failed'
  | 'acknowledged'
  | 'dismissed'
  | 'superseded'

type HandoffItem = {
  id: string
  channelId: string
  requestId?: string
  direction: HandoffDirection
  kind: 'review_request' | 'review_result' | 'instruction'
  status: HandoffStatus

  title: string
  contentMarkdown: string
  structuredPayload?: unknown

  sourceAgentSessionId?: string
  sourceExchangeId?: string
  targetAgentSessionId?: string
  idempotencyKey: string

  createdAt: string
  readyAt?: string
  stagedAt?: string
  deliveredAt?: string
  acknowledgedAt?: string
  lastError?: string
  updatedAt: string
}
```

### 6.4 DeliveryReceipt

```ts
type DeliveryMode = 'copy' | 'stage' | 'send'
type DeliveryAdapter = 'local_pty' | 'remote_tmux' | 'codex_app_server'

type HandoffDeliveryReceipt = {
  id: string
  handoffItemId: string
  paneId: string
  agentSessionId?: string
  mode: DeliveryMode
  adapter: DeliveryAdapter
  payloadHash: string
  attemptedAt: string
  deliveredAt?: string
  ok: boolean
  reason?: string
}
```

### 6.5 AttentionItem

`AttentionItem`은 별도 사용자 입력 저장소가 아니라 ManagedAgentSession·HandoffItem·Task에서 만드는 projection이다.

```ts
type AttentionKind =
  | 'awaiting_user'
  | 'gpt_answer_ready'
  | 'review_needed'
  | 'delivery_failed'
  | 'remote_unreachable'
  | 'stale_work'

type AttentionItem = {
  id: string
  kind: AttentionKind
  priority: number
  projectId: string
  paneId?: string
  title: string
  detail?: string
  at: string
  action: 'open_pane' | 'open_handoff' | 'attach_remote' | 'open_history'
}
```

---

## 7. 상태 모델

### 7.1 원격 Agent 상태는 세 축으로 표시

```text
Location    : Local | Remote
Runtime     : Working | Awaiting user | Completed | Idle | Failed
Transport   : Attached | Detached | Unreachable | Error
```

예:

```text
🌐 Remote · 🟢 작업 중 · ◌ Detach됨
```

이는 정상 상태다. `Detach됨`을 `프로세스 종료`처럼 표현하지 않는다.

### 7.2 Review 상태

```text
none
  └─ Agent turn completed
       → review_needed
            └─ ChatGPT request opened
                 → reviewing
                      └─ submit_review_result
                           → answer_ready
                                └─ stage/send
                                     → delivered
```

### 7.3 Handoff 상태

```text
available → in_review → answer_ready → staged → delivered → acknowledged
                      ↘ failed ────────↗
```

모든 submit/delivery는 `idempotencyKey`로 중복 실행을 막는다.

---

## 8. Persistent Remote Runtime

### 8.1 원칙

원격 Agent process의 소유자는 tmux다. Electron은 tmux에 붙고 떨어지는 client일 뿐이다.

현재:

```text
Electron → node-pty → ssh → remote shell → Codex
```

변경:

```text
Electron → node-pty → ssh → tmux attach
                            └─ Codex/Claude
```

### 8.2 tmux session identity

사용자에게는 읽을 수 있는 label을 보여주되 실제 tmux 이름은 길이·문자 제약과 충돌을 피하기 위해 hash 기반으로 만든다.

```text
runtimeId   = stable UUID
sessionName = apc_<runtimeId short hash>
display     = Coin / toss-api / Codex 1
```

### 8.3 원격 상태 파일

```text
~/.local/state/apc/agent-sessions/<runtimeId>.json
```

```json
{
  "version": 1,
  "runtimeId": "...",
  "paneId": "...",
  "agent": "codex",
  "agentSessionId": "...",
  "processState": "alive",
  "startedAt": "...",
  "lastActivityAt": "...",
  "exitCode": null
}
```

- `0600` 권한
- temp file + atomic rename
- 질문·응답 원문은 저장하지 않음
- output transcript는 기존 Agent CLI 기록을 우선 사용

### 8.4 동작

#### Start

1. remote path와 project ownership 검증
2. tmux 설치 여부 확인
3. 동일 runtime session 존재 시 attach
4. 없으면 detached session 생성
5. wrapper가 Agent command를 실행
6. pane에 `remain-on-exit` 설정
7. tmux에 attach

#### Detach

- terminal pane 닫기
- 프로젝트 전환
- app 종료
- SSH transport 종료

위 행동은 local SSH client만 종료한다. tmux session은 유지한다.

#### Stop Agent

Agent process만 명시적으로 중지한다. tmux session과 마지막 output은 남긴다.

#### Kill Remote Session

확인 dialog 후 `tmux kill-session`을 실행한다. 이는 destructive action이다.

### 8.5 재조정 Reconciliation

앱 시작 또는 원격 프로젝트 선택 시:

1. 저장된 remote ManagedAgentSession 조회
2. SSH reachability 확인
3. `tmux list-sessions` 및 pane 정보 조회
4. remote status file 조회
5. Agent transcript의 마지막 user/assistant turn 조회
6. local DB보다 높은 revision으로 상태 갱신

판정 예:

- tmux 존재 + Agent process 존재 → process alive
- tmux 존재 + 최근 user turn 뒤 assistant final 있음 → turn completed
- tmux 존재 + 입력 대기 prompt → awaiting_user
- host unreachable → transport unreachable, runtime은 마지막 known state 유지
- tmux 없음 + status exit 0 → process exited, turn completed
- tmux 없음 + 비정상 exit → failed

`host unreachable`을 `Agent stopped`로 추정하지 않는다.

---

## 9. ChatGPT Web 연결 방식

### 9.1 기본 결정

v1의 기본 방식은 **ChatGPT Plugin/MCP pull + submit**이다.

브라우저 DOM scraping은 fallback으로만 둔다.

### 9.2 ChatGPT session binding

ChatGPT 대화 안에서 다음 tool을 호출한다.

```text
bind_current_chat(channel_id, binding_code)
```

서버는 tool call metadata의 anonymized ChatGPT session ID를 받아 HMAC 후 channel에 저장한다.

주의:

1. 이 값은 같은 ChatGPT 대화 안의 tool call을 correlate하는 용도다.
2. 인증 수단이 아니다.
3. 사용자가 클릭할 수 있는 ChatGPT URL이라고 가정하지 않는다.
4. chat title이 자동 제공된다고 가정하지 않는다.

### 9.3 Agent → ChatGPT 검토 요청

Dashboard에서 `ChatGPT 검토`를 누르면:

1. exact pane/session target 확정
2. bounded review package 작성
3. 민감정보 redaction
4. HandoffItem `available` 생성
5. linked ChatGPT에서 `get_pending_review` 호출

Review package 기본 구성:

```text
Project / worktree / branch
현재 Task와 목적
사용자의 원래 요청
Agent의 마지막 결과 요약
변경 파일과 diff summary
테스트 결과
검토 질문
필요한 evidence URI
```

전체 transcript를 기본 전송하지 않는다.

### 9.4 GPT 답변 완료 신호

ChatGPT 답변 생성 완료를 DOM으로 추측하지 않는다.

ChatGPT가 검토를 마치면 마지막 단계에서 다음 tool을 호출한다.

```text
submit_review_result(request_id, result)
```

성공한 tool call이 authoritative completion event다.

```ts
type ReviewResultPayload = {
  verdict: 'approved' | 'changes_requested' | 'question'
  summary: string
  findings: Array<{
    severity: 'critical' | 'important' | 'minor' | 'note'
    title: string
    detail: string
  }>
  agentInstructions: string
  fullResponseMarkdown?: string
}
```

Dashboard는 즉시 `GPT 답변 완료 · Agent 전달 대기`를 표시한다.

### 9.5 ChatGPT Web 제약

표준 MCP 흐름에서 dashboard가 닫힌 ChatGPT 대화에 임의로 새 메시지를 push한다고 가정하지 않는다.

v1 workflow는 다음 중 하나다.

1. 사용자가 linked ChatGPT chat을 열고 “대기 중 검토 가져와”라고 요청
2. ChatGPT plugin UI에서 pending review를 선택
3. optional chat URL을 사용자가 저장해 dashboard에서 열기

완전 자동 review generation이 필요하면 별도의 API-based review runner를 후속 기능으로 만든다. 이는 ChatGPT Web session과 동일한 대화가 아니다.

---

## 10. ChatGPT Handoff MCP

기존 `retrieval-mcp`에 write tool을 섞지 않고 `packages/handoff-mcp`를 새로 만든다.

### 10.1 이유

- retrieval MCP는 read-only evidence boundary다.
- handoff는 binding, queue, delivery 같은 write side effect가 있다.
- 권한, 감사 로그, tool annotation을 분리하는 것이 안전하다.

### 10.2 Tool 목록

#### Read-only

```text
list_handoff_channels
get_pending_review
get_review_request
get_handoff_status
```

#### Write

```text
bind_current_chat
unbind_current_chat
submit_review_result
acknowledge_delivery
```

`submit_review_result`는 Agent에 즉시 실행하지 않고 queue만 만든다.

### 10.3 Transport

- 개발·개인 사용: Secure MCP Tunnel 우선
- public deployment: streamable HTTP `/mcp`
- local Codex/Claude testing: STDIO 지원 가능

### 10.4 Authentication

- user account 또는 workspace-scoped OAuth
- write tool은 authenticated principal과 project ownership 검증
- ChatGPT session metadata는 correlation에만 사용
- binding code는 짧은 TTL, 1회 사용

---

## 11. Agent 전달 방식

### 11.1 공통 모드

| 모드 | 동작 | 기본 여부 |
|---|---|---|
| `copy` | OS clipboard에만 복사 | 지원 |
| `stage` | 정확한 Agent 입력창에 넣고 Enter는 누르지 않음 | 기본 |
| `send` | 입력 후 Enter까지 전송 | 명시적 확인 필요 |

### 11.2 LocalPtyDeliveryAdapter

- `paneId + current launchId`로 target 검증
- stale launch 거절
- payload size 제한
- stage는 trailing newline 없음

### 11.3 RemoteTmuxDeliveryAdapter

Attached 상태:
- 현재 SSH PTY에 입력

Detached 상태:
- `tmux load-buffer` + `paste-buffer` 또는 literal `send-keys` 사용
- stage는 Enter를 보내지 않음
- send는 별도 확인 후 Enter를 추가

모든 remote command는 shell escaping과 pane ownership 검증을 거친다.

### 11.4 CodexAppServerDeliveryAdapter

후속 managed Codex mode에서는:

```text
thread/resume(threadId)
turn/start(userInput)
```

로 직접 전달한다.

기존 TUI session과 app-server managed session을 자동으로 동일하다고 가정하지 않는다. v1은 PTY/tmux adapter를 기본으로 하고 Codex App Server adapter는 feature flag로 도입한다.

---

## 12. UI 스펙

### 12.1 전체 화면

```text
지금 확인 필요
────────────────────────────────────
🟠 PE-Agent / Claude 1
   사용자 응답 대기 · 3분 전
   [열기]

🔵 Coin / Codex 1
   GPT 답변 완료 · 전달 대기
   [답변 보기] [Agent에 넣기]

🟣 Math / Codex 2
   작업 완료 · ChatGPT 검토 필요
   [결과 보기] [ChatGPT 검토]

작업 중
────────────────────────────────────
🌐 Coin / toss-api / Codex 1
   작업 중 · Remote · Detached · 38초 전
   [Attach]

모든 프로젝트
────────────────────────────────────
기존 project cards
```

### 12.2 Agent row

필수 표시:

```text
Project / worktree
Agent label / slot
Local 또는 Remote
Runtime state
Transport state
마지막 질문
마지막 활동
ChatGPT 연결 여부
Handoff 상태
```

### 12.3 Dock header

Remote pane의 `×`를 제거하고 의미를 분리한다.

```text
[Detach] [⋯]
           ├ Stop Agent
           └ Kill remote tmux session
```

Local pane은 `Close` 또는 `Stop`으로 표시한다.

### 12.4 Handoff Drawer

```text
ChatGPT Handoff
────────────────────────
Target
Coin / toss-api / Codex 1
Remote server-a
Session thr_123

Linked ChatGPT
Toss API architecture review
상태: 연결됨

Review result
[Markdown preview]

[복사] [입력창에 넣기] [보내고 실행]
```

Target identity는 사용자가 drawer를 연 뒤 암묵적으로 현재 선택 pane에 따라 바뀌지 않는다.

### 12.5 ChatGPT plugin UI

작은 inline card를 기본으로 한다.

```text
AI Dashboard Review
Coin / toss-api / Codex 1
Request: Toss collector architecture review

[검토 요청 보기]
[이 ChatGPT 대화에 연결]
[결과 제출]
```

---

## 13. Desktop IPC 계약

추가 채널 예시:

```ts
managedSessionList
managedSessionGet
remoteSessionStart
remoteSessionAttach
remoteSessionDetach
remoteSessionStopAgent
remoteSessionKill
remoteSessionReconcile

handoffChannelList
handoffChannelBindInfo
handoffRequestCreate
handoffItemList
handoffItemGet
handoffItemDismiss
handoffDeliver
handoffDeliveryReceipts

workspaceAttention
```

모든 mutation request는 `projectId + paneId` ownership을 main에서 재검증한다.

---

## 14. Service Interface

```ts
interface RemoteSessionManager {
  ensure(input: RemoteEnsureInput): Promise<ManagedAgentSession>
  attach(sessionId: string): Promise<AttachSpec>
  detach(sessionId: string): Promise<void>
  stopAgent(sessionId: string): Promise<ManagedAgentSession>
  kill(sessionId: string): Promise<void>
  reconcile(sessionId: string): Promise<ManagedAgentSession>
}

interface HandoffService {
  createReviewRequest(input: CreateReviewRequest): Promise<HandoffItem>
  bindChat(input: BindChatInput): Promise<HandoffChannel>
  submitReviewResult(input: SubmitReviewResult): Promise<HandoffItem>
  deliver(input: DeliverHandoffInput): Promise<HandoffDeliveryReceipt>
}

interface AgentDeliveryAdapter {
  supports(session: ManagedAgentSession): boolean
  stage(input: DeliveryInput): Promise<HandoffDeliveryReceipt>
  send(input: DeliveryInput): Promise<HandoffDeliveryReceipt>
}
```

---

## 15. 보안·개인정보

1. Review package는 allowlist 기반으로 조립한다.
2. 기존 redaction 로직을 재사용한다.
3. raw clipboard와 secure prompt는 저장하지 않는다.
4. ChatGPT session metadata는 HMAC 후 보관한다.
5. full transcript 전송은 명시적 선택만 허용한다.
6. MCP write tools는 정확한 annotation과 인증을 요구한다.
7. `send`는 side effect가 명확한 이름과 확인 UI를 가진다.
8. 모든 delivery는 payload hash와 receipt를 남긴다.
9. remote shell command는 main에서 생성하고 renderer 입력을 그대로 이어붙이지 않는다.
10. project/worktree/pane containment를 매 mutation 시 재검증한다.

---

## 16. 호환성과 migration

1. 기존 `agent_activity`는 한 release 동안 유지한다.
2. `ManagedAgentSession`에서 기존 UI용 `AgentActivity` projection을 만들 수 있게 한다.
3. `workspace_pane_v2`는 restore hint로 유지하되 session authority는 새 table로 이동한다.
4. 기존 Local PTY behavior는 유지한다.
5. SSH project는 feature flag `persistentRemoteAgents`로 점진 활성화한다.
6. 기존 retrieval MCP는 변경하지 않는다.
7. 신규 handoff MCP 장애가 기존 desktop/terminal을 막지 않는다.

---

## 17. Acceptance Criteria

### Remote Persistence

- [ ] Remote Codex를 시작한 뒤 terminal pane을 닫아도 tmux와 Agent가 유지된다.
- [ ] ai_dashboard를 종료해도 remote Agent가 유지된다.
- [ ] 로컬 네트워크를 끊었다가 복구해도 remote runtime 상태를 재조정한다.
- [ ] 앱 재실행 후 같은 tmux 및 Agent session에 attach한다.
- [ ] `Detach`, `Stop Agent`, `Kill remote session`이 서로 다른 결과를 낸다.
- [ ] host unreachable은 Agent stopped로 표시되지 않는다.

### Exact Session Targeting

- [ ] 같은 프로젝트에 Codex 2개가 있어도 exact pane을 선택한다.
- [ ] 서로 다른 worktree의 동일 Agent를 구분한다.
- [ ] stale launch나 변경된 session ID에는 전달하지 않는다.
- [ ] target identity를 confirmation UI에 보여준다.

### ChatGPT Handoff

- [ ] ChatGPT 대화를 exact channel에 bind할 수 있다.
- [ ] 다른 ChatGPT 대화는 기존 channel에 결과를 제출할 수 없다.
- [ ] review request를 linked chat에서 조회할 수 있다.
- [ ] `submit_review_result` 후 dashboard에 `answer_ready`가 나타난다.
- [ ] 중복 submit은 하나의 결과만 생성한다.
- [ ] app restart 후 pending/ready/delivered 상태가 유지된다.

### Delivery

- [ ] `copy`는 clipboard만 변경한다.
- [ ] `stage`는 정확한 입력창에 넣고 실행하지 않는다.
- [ ] `send`는 명시적 확인 후 실행한다.
- [ ] Remote detached session에도 stage/send가 가능하다.
- [ ] delivery receipt와 오류가 사용자에게 표시된다.

### Attention UI

- [ ] awaiting user가 가장 위에 표시된다.
- [ ] GPT answer ready와 review needed가 project card를 열지 않아도 보인다.
- [ ] remote runtime과 transport를 별도 상태로 표시한다.
- [ ] attention item에서 exact pane/handoff로 이동한다.

---

## 18. 최종 설계 결정

1. **원격 Agent persistence는 tmux-first**로 구현한다.
2. **ChatGPT 연결은 Plugin/MCP-first**로 구현한다.
3. **GPT 완료 감지는 explicit result submission**으로 구현한다.
4. **Browser extension/DOM watcher는 fallback**으로만 둔다.
5. **Agent 전달은 exact pane identity 기반**으로 바꾼다.
6. **stage가 기본, send는 opt-in**이다.
7. **Codex App Server는 managed mode의 후속 adapter**로 도입한다.
8. **전체 화면은 Attention-first**로 재구성한다.
