# ChatGPT ↔ Agent Handoff 및 Persistent Remote Runtime v1 구현 계획

- 작성일: 2026-08-28
- 대상 저장소: `irron2004/ai_dashboard`
- 기준: `main@acea75818e2f0a2cf7e2b714facc51fe010d1143`
- 제안 브랜치: `feat/chatgpt-agent-handoff-remote-runtime`
- 제안 문서 경로: `docs/superpowers/plans/2026-08-28-chatgpt-agent-handoff-remote-runtime.md`

---

## 0. 실행 원칙

1. exact target safety를 원격 persistence와 ChatGPT integration보다 먼저 고친다.
2. `AgentActivity`에 모든 책임을 추가하지 않는다.
3. DB migration은 additive·idempotent하게 작성한다.
4. remote detach와 stop을 별도 command로 만든다.
5. ChatGPT Web 연동은 MCP tool call을 authority로 삼는다.
6. 자동 실행보다 preview·stage·receipt를 먼저 완성한다.
7. 각 PR은 독립적으로 green 상태를 유지한다.

---

## 1. PR Stack

```text
PR-A Exact Pane Delivery Safety
  ↓
PR-B Managed Agent Session Domain
  ↓
PR-C Persistent Remote tmux Runtime
  ↓
PR-D Startup Reconciliation + Attention
  ↓
PR-E Handoff Domain + Desktop UI
  ↓
PR-F ChatGPT Handoff MCP/Plugin
  ↓
PR-G Managed Codex App Server Adapter
  ↓
PR-H E2E, Packaging QA, Rollout
```

PR-A와 PR-B는 병렬 착수가 가능하지만 PR-C부터는 PR-B를 기준으로 한다.

---

# PR-A. Exact Pane Delivery Safety

## 목표

현재 context composer의 legacy `${projectId}:${agent}` 주입을 제거하고 모든 텍스트 전달을 exact `paneId`로 통일한다.

## 변경 파일

### 기존 수정

- `apps/desktop/src/renderer/components/DevHarnessPanel.tsx`
- `apps/desktop/src/renderer/components/PmHome.tsx`
- `apps/desktop/src/renderer/components/AgentWorkspaceDock.tsx`
- `apps/desktop/src/renderer/store.ts`
- `apps/desktop/src/renderer/api.ts`
- `apps/desktop/src/shared/ipc-contract.ts`
- `apps/desktop/src/main/pty-ipc.ts`
- `apps/desktop/src/main/index.ts`

### 신규

- `apps/desktop/src/main/agent-delivery-service.ts`
- `apps/desktop/src/main/agent-delivery-service.test.ts`
- `apps/desktop/src/renderer/components/AgentTargetPicker.tsx`
- `apps/desktop/src/renderer/components/AgentTargetPicker.test.tsx`

## 계약

```ts
type AgentDeliveryTarget = {
  paneId: string
  projectId: string
  worktreePath: string
  slotId: string
  agent: AgentType
  agentSessionId?: string
  launchId?: string
}

type StageAgentInputReq = {
  target: AgentDeliveryTarget
  text: string
}
```

## 작업

- [ ] 기존 injection key mismatch를 재현하는 실패 테스트 작성
- [ ] 열린 pane target 목록을 main-authoritative snapshot으로 제공
- [ ] target picker에서 project/worktree/slot/agent 표시
- [ ] main에서 pane ownership과 current launch 검증
- [ ] trailing newline 없는 stage 구현
- [ ] clipboard copy 유지
- [ ] 상태 문구에 정확한 target 표시

## 테스트

- 동일 project에 `codex-1`, `codex-2`
- 동일 agent가 서로 다른 worktree에 존재
- stale launch 거절
- closed pane 거절
- wrong project target 거절
- stage가 Enter를 보내지 않음

## 완료 기준

Context Composer와 후속 Handoff가 동일한 exact target API를 사용한다.

---

# PR-B. Managed Agent Session Domain

## 목표

pane restore, process liveness, turn state, transport, review state를 영속 관리하는 authoritative domain을 만든다.

## 신규 파일

- `packages/shared/src/managed-agent-session.ts`
- `packages/shared/src/handoff.ts`
- `packages/pm/src/managed-agent-session-store.ts`
- `packages/pm/src/managed-agent-session-store.test.ts`
- `packages/pm/src/handoff-channel-store.ts`
- `packages/pm/src/handoff-channel-store.test.ts`
- `packages/pm/src/handoff-item-store.ts`
- `packages/pm/src/handoff-item-store.test.ts`
- `packages/pm/src/handoff-delivery-store.ts`
- `packages/pm/src/handoff-delivery-store.test.ts`
- `packages/app-services/src/managed-agent-session-service.ts`
- `packages/app-services/src/managed-agent-session-service.test.ts`

## 수정 파일

- `packages/shared/src/index.ts`
- `packages/pm/src/migrate.ts`
- `packages/pm/src/index.ts`
- `packages/app-services/src/index.ts`
- `apps/desktop/src/main/container.ts`

## DB tables

### `managed_agent_sessions`

주요 컬럼:

```text
id, pane_id, project_id, worktree_path, slot_id, agent,
agent_session_id, location, remote_runtime_id, tmux_session,
ssh_authority, process_state, turn_state, transport_state,
review_state, current_label, last_question_json,
last_activity_at, completed_at, exit_code, reason,
revision, created_at, updated_at
```

### `handoff_channels`

```text
id, pane_id, project_id, worktree_path, slot_id, agent,
agent_session_id, provider, chat_session_hash, chat_label,
chat_url, status, created_at, updated_at
```

### `handoff_items`

```text
id, channel_id, request_id, direction, kind, status,
title, content_markdown, structured_payload,
source_agent_session_id, source_exchange_id,
target_agent_session_id, idempotency_key,
created_at, ready_at, staged_at, delivered_at,
acknowledged_at, last_error, updated_at
```

### `handoff_delivery_receipts`

```text
id, handoff_item_id, pane_id, agent_session_id,
mode, adapter, payload_hash, attempted_at,
delivered_at, ok, reason
```

## migration 규칙

- [ ] 모든 table은 `CREATE TABLE IF NOT EXISTS`
- [ ] 기존 `workspace_pane_v2` open rows를 managed session hint로 1회 import
- [ ] 기존 `agent_activity`는 삭제하지 않음
- [ ] duplicate pane는 latest revision만 채택
- [ ] migration 반복 실행 시 byte-equivalent 결과

## 상태 전이 테스트

- attach/detach가 process state를 바꾸지 않음
- transport unreachable이 process exited로 변환되지 않음
- completed → review_needed
- answer_ready → delivered
- stale revision 거절

## 완료 기준

앱 재시작 후에도 Agent session, remote runtime ref, review/handoff 상태가 유지된다.

---

# PR-C. Persistent Remote tmux Runtime

## 목표

`ssh://` project의 interactive Agent를 tmux 안에서 실행하고 dashboard 종료 시 detach만 수행한다.

## 신규 파일

- `apps/desktop/src/main/remote-tmux.ts`
- `apps/desktop/src/main/remote-tmux.test.ts`
- `apps/desktop/src/main/remote-session-manager.ts`
- `apps/desktop/src/main/remote-session-manager.test.ts`
- `apps/desktop/src/main/remote-status-codec.ts`
- `apps/desktop/src/main/remote-status-codec.test.ts`
- `apps/desktop/src/main/remote-command-escaping.test.ts`

## 수정 파일

- `apps/desktop/src/main/ssh-exec.ts`
- `apps/desktop/src/main/pty-manager.ts`
- `apps/desktop/src/main/pty-manager.test.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/container.ts`
- `apps/desktop/src/shared/ipc-contract.ts`
- `apps/desktop/src/renderer/api.ts`
- `apps/desktop/src/renderer/components/AgentTerminal.tsx`
- `apps/desktop/src/renderer/components/AgentWorkspaceDock.tsx`
- `apps/desktop/src/renderer/components/AgentDockHeader.tsx`

## Remote command builder

- [ ] safe tmux session name 생성
- [ ] remote path shell escaping
- [ ] `tmux has-session`
- [ ] `tmux new-session -d`
- [ ] `remain-on-exit on`
- [ ] state dir permission 설정
- [ ] wrapper command 생성
- [ ] attach command 생성
- [ ] stop-agent command 생성
- [ ] kill-session command 생성

## IPC

```text
c:remoteSessionStart
c:remoteSessionAttach
c:remoteSessionDetach
c:remoteSessionStopAgent
c:remoteSessionKill
q:remoteSessionInspect
```

## Renderer UX

- remote close button은 `Detach`
- overflow menu에 `Stop Agent`, `Kill remote session`
- kill은 confirmation 필수
- app unmount는 remote runtime을 kill하지 않음

## Integration fixture

가능하면 CI에 Linux OpenSSH + tmux fixture를 추가한다.

시나리오:

1. remote Codex 대신 long-running fake agent 실행
2. dashboard PTY attach
3. local transport kill
4. `tmux has-session` true 확인
5. 재attach 후 기존 output 확인
6. stop agent 후 tmux 유지 확인
7. kill session 후 tmux 제거 확인

## 완료 기준

Remote Agent는 ai_dashboard·SSH client lifecycle과 독립적으로 생존한다.

---

# PR-D. Startup Reconciliation 및 Attention Projection

## 목표

앱을 다시 열었을 때 원격 runtime·CLI transcript·DB를 reconcile하고 지금 확인해야 할 일을 전역 표시한다.

## 신규 파일

- `apps/desktop/src/main/agent-session-reconciler.ts`
- `apps/desktop/src/main/agent-session-reconciler.test.ts`
- `packages/dashboard-api/src/workspace-attention.ts`
- `packages/dashboard-api/src/workspace-attention.test.ts`
- `apps/desktop/src/renderer/components/AttentionBoard.tsx`
- `apps/desktop/src/renderer/components/AttentionBoard.test.tsx`
- `apps/desktop/src/renderer/components/ManagedAgentSessionList.tsx`
- `apps/desktop/src/renderer/components/ManagedAgentSessionList.test.tsx`

## 수정 파일

- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/container.ts`
- `apps/desktop/src/main/conversation-history.ts`
- `apps/desktop/src/main/live-question-service.ts`
- `apps/desktop/src/main/agent-runtime-coordinator.ts`
- `packages/pm/src/agent-activity-machine.ts`
- `packages/dashboard-api/src/index.ts`
- `apps/desktop/src/shared/ipc-contract.ts`
- `apps/desktop/src/main/ipc.ts`
- `apps/desktop/src/renderer/api.ts`
- `apps/desktop/src/renderer/store.ts`
- `apps/desktop/src/renderer/components/WorkspaceHome.tsx`

## Reconciliation 규칙

- [ ] DB managed session 조회
- [ ] remote reachability 확인
- [ ] tmux/pane/process 확인
- [ ] CLI session ID 확인
- [ ] 마지막 human question 조회
- [ ] 마지막 assistant answer 및 turn completion 조회
- [ ] revision guarded update
- [ ] host unreachable 시 last-known runtime 유지

## Attention ordering

```text
P0 awaiting_user
P0 gpt_answer_ready
P1 review_needed
P1 delivery_failed
P1 remote_unreachable
P2 stale_work
```

동일 priority에서는 최신 이벤트 우선이다.

## 완료 기준

앱 첫 화면만 보고 응답·검토·전달·오류가 필요한 세션을 알 수 있다.

---

# PR-E. Handoff Domain 및 Desktop UI

## 목표

Agent 결과를 review package로 만들고 ChatGPT 결과를 저장·미리보기·전달하는 desktop workflow를 구현한다.

## 신규 파일

- `packages/app-services/src/handoff-service.ts`
- `packages/app-services/src/handoff-service.test.ts`
- `packages/app-services/src/handoff-package-builder.ts`
- `packages/app-services/src/handoff-package-builder.test.ts`
- `apps/desktop/src/renderer/components/HandoffDrawer.tsx`
- `apps/desktop/src/renderer/components/HandoffDrawer.test.tsx`
- `apps/desktop/src/renderer/components/HandoffStatusBadge.tsx`
- `apps/desktop/src/renderer/components/ChatBindingDialog.tsx`
- `apps/desktop/src/renderer/components/ChatBindingDialog.test.tsx`

## 수정 파일

- `packages/app-services/src/index.ts`
- `apps/desktop/src/main/container.ts`
- `apps/desktop/src/main/ipc.ts`
- `apps/desktop/src/shared/ipc-contract.ts`
- `apps/desktop/src/renderer/api.ts`
- `apps/desktop/src/renderer/store.ts`
- `apps/desktop/src/renderer/components/WorkspaceHome.tsx`
- `apps/desktop/src/renderer/components/PmHome.tsx`
- `apps/desktop/src/renderer/components/AgentWorkspaceDock.tsx`
- `apps/desktop/src/renderer/components/ResumeBanner.tsx`

## Review package builder

입력:

```ts
{
  paneId,
  taskId?,
  question?,
  includeDiffSummary: true,
  includeTestResults: true,
  includeFullTranscript: false
}
```

출력:

```text
bounded Markdown + evidence URIs + diagnostics
```

## UI workflow

- [ ] Agent row에 `ChatGPT 검토` 버튼
- [ ] exact target confirmation
- [ ] package preview/edit
- [ ] request 생성
- [ ] binding code 표시
- [ ] answer_ready badge
- [ ] result Markdown preview
- [ ] copy/stage/send
- [ ] delivery receipt

## 안전성

- full transcript는 opt-in
- secure prompt/clipboard 원문 미저장
- 기존 redaction 재사용
- stage 기본
- send confirm

## 완료 기준

ChatGPT가 아직 연결되지 않아도 request queue와 manual copy workflow는 완성된다.

---

# PR-F. ChatGPT Handoff MCP 및 Plugin

## 목표

ChatGPT Web 대화가 Handoff request를 읽고 결과를 정확한 channel에 제출할 수 있게 한다.

## 신규 package

```text
packages/handoff-mcp/
├─ package.json
├─ README.md
└─ src/
   ├─ cli.ts
   ├─ config.ts
   ├─ auth.ts
   ├─ runtime.ts
   ├─ server.ts
   ├─ http.ts
   ├─ session-correlation.ts
   ├─ ui-resource.ts
   └─ *.test.ts
```

## Tool 구현

### Read-only

- [ ] `list_handoff_channels`
- [ ] `get_pending_review`
- [ ] `get_review_request`
- [ ] `get_handoff_status`

### Write

- [ ] `bind_current_chat`
- [ ] `unbind_current_chat`
- [ ] `submit_review_result`
- [ ] `acknowledge_delivery`

## Session correlation

- [ ] `_meta["openai/session"]` 읽기
- [ ] HMAC 후 저장
- [ ] bound session mismatch 거절
- [ ] session metadata 부재 시 명확한 오류
- [ ] correlation과 authentication 분리

## Idempotency

- `submit_review_result`는 `requestId + chatSessionHash + payloadHash`로 멱등 처리
- retry 시 기존 item 반환

## Optional UI

Inline MCP Apps card:

- target identity
- request title
- binding state
- review status
- result submission confirmation

## Transport

- [ ] STDIO test mode
- [ ] Streamable HTTP `/mcp`
- [ ] Secure MCP Tunnel developer setup 문서
- [ ] OAuth/resource metadata 또는 personal single-user auth boundary

## Plugin skill/instructions

검토 workflow를 명시한다.

```text
1. linked channel 확인
2. pending request 조회
3. evidence 검토
4. 사용자에게 답변 작성
5. 마지막에 submit_review_result 호출
6. tool 성공 후 전달 대기 상태 안내
```

## 테스트

- MCP Inspector schema
- tool annotations
- read/write auth
- session mismatch
- duplicate submit
- malformed structured result
- user A/user B isolation
- ChatGPT developer mode 수동 acceptance

## 완료 기준

ChatGPT tool call만으로 channel bind와 answer-ready event가 안정적으로 생성된다.

---

# PR-G. Managed Codex App Server Adapter

## 목표

새로 생성하는 managed Codex session에서 PTY paste 대신 structured thread API를 사용할 수 있게 한다.

## 신규 파일

- `packages/agents/src/codex-app-server-client.ts`
- `packages/agents/src/codex-app-server-client.test.ts`
- `packages/agents/src/codex-managed-session-adapter.ts`
- `packages/agents/src/codex-managed-session-adapter.test.ts`
- `apps/desktop/src/main/codex-app-server-manager.ts`
- `apps/desktop/src/main/codex-app-server-manager.test.ts`

## 기능

- initialize handshake
- thread/start
- thread/resume
- turn/start
- turn/steer
- turn completion events
- approval/permission events
- thread ID와 session ID 영속화
- local 및 remote app-server endpoint 지원

## 제약

- 기존 TUI 세션을 app-server managed session으로 자동 전환하지 않음
- 신규 session 생성 시 사용자가 `Managed Codex`를 선택
- 실패 시 PTY/tmux adapter fallback
- feature flag 기본 off 후 승격

## 완료 기준

Managed Codex의 ChatGPT 결과 전달은 exact thread에 `turn/start`로 수행된다.

---

# PR-H. E2E, Packaging QA, Rollout

## 목표

전체 vertical slice를 검증하고 기존 roadmap과 패키징 QA를 갱신한다.

## 자동 테스트

### Unit

- schema/store/migration
- state machines
- shell escaping
- tmux parser
- session correlation
- idempotency
- attention ordering

### Integration

- SQLite restart
- fake SSH/tmux
- Local PTY exact stage
- Remote detached stage/send
- MCP STDIO/HTTP
- Handoff request→result→delivery

### Renderer/Electron

- 복수 worktree·복수 Codex target
- detach vs stop
- AttentionBoard navigation
- answer-ready drawer
- confirmation and error states

### Full gates

```bash
pnpm typecheck
pnpm test
pnpm check
pnpm qa:fixture
pnpm qa:electron
```

## 수동 acceptance

1. Windows packaged app
2. Tailscale remote Linux
3. 실제 tmux + Codex + Claude
4. app 종료·PC sleep·network disconnect
5. ChatGPT developer mode plugin
6. Secure MCP Tunnel
7. 한글·긴 Markdown·code block stage/send
8. wrong-target attempt

## 문서 변경

- `README.md`
- `TODO.md`
- `next.yml`
- `NEXT.md` generated rollup
- `docs/status-web.md`
- 신규 handoff/remote runtime 운영 가이드
- Windows QA handoff

## Rollout gate

### Gate 1

Exact pane delivery가 packaged app에서 검증될 것

### Gate 2

Remote detach 후 10회 연속 tmux 생존·재attach 성공

### Gate 3

ChatGPT session mismatch와 duplicate submit이 모두 fail-closed

### Gate 4

stage는 100% no-enter, send는 100% explicit-confirm

### Gate 5

기존 `pnpm check`와 Electron QA 무회귀

---

## 2. 권장 구현 순서

실사용 효과 기준 우선순위:

1. PR-A Exact Pane Delivery Safety
2. PR-B Managed Agent Session Domain
3. PR-C Persistent Remote tmux Runtime
4. PR-D Reconciliation + Attention
5. PR-E Handoff Desktop Workflow
6. PR-F ChatGPT Plugin/MCP
7. PR-G Codex App Server
8. PR-H Hardening/QA

ChatGPT plugin부터 시작하지 않는다. exact identity와 remote lifecycle이 먼저 안정되어야 결과를 안전하게 되돌려 보낼 수 있다.

---

## 3. 첫 번째 구현 세션의 구체적 범위

첫 세션에서는 PR-A만 완료하는 것을 권장한다.

### RED

- [ ] 두 Codex slot 중 두 번째 slot에 inject하는 테스트 실패
- [ ] 다른 worktree Codex target 테스트 실패
- [ ] stale launch 거절 테스트 실패

### GREEN

- [ ] exact `AgentDeliveryTarget` 계약
- [ ] pane snapshot API
- [ ] main-side ownership 검증
- [ ] `stage` no-newline
- [ ] target picker

### REFACTOR

- [ ] DevHarnessPanel legacy key 제거
- [ ] Handoff가 재사용할 `AgentDeliveryService` 공개
- [ ] renderer target state를 main snapshot에서 파생

### Gate

```bash
npx vitest run apps/desktop/src/main/agent-delivery-service.test.ts
npx vitest run apps/desktop/src/renderer/components/AgentTargetPicker.test.tsx
npx vitest run apps/desktop/src/renderer/components/DevHarnessPanel.test.tsx
pnpm typecheck
pnpm test
```

---

## 4. 커밋/PR 권장 단위

```text
feat(delivery): target exact workspace agent panes
feat(pm): persist managed agent sessions and handoffs
feat(remote): keep ssh agents alive in tmux
feat(runtime): reconcile remote agents after restart
feat(dashboard): prioritize agent attention across projects
feat(handoff): add review request and delivery workflow
feat(plugin): connect ChatGPT sessions to agent handoffs
feat(codex): deliver handoffs through app-server threads
test(e2e): verify persistent remote handoff workflow
```

---

## 5. 최종 사용자 흐름

```text
Remote Codex 작업 완료
        ↓
ai_dashboard가 transcript/reconciliation으로 완료 감지
        ↓
전체 화면에 “검토 필요”
        ↓
사용자: [ChatGPT 검토]
        ↓
Handoff request 생성
        ↓
linked ChatGPT가 request 조회 및 검토
        ↓
submit_review_result
        ↓
ai_dashboard: “GPT 답변 완료 · 전달 대기”
        ↓
사용자: [입력창에 넣기]
        ↓
exact Coin / toss-api / Codex 1에 stage
        ↓
사용자가 확인 후 Enter
        ↓
후속 구현 진행
```
