# Azure Live for Codex — Spec

**Status:** v1 (Live Agent mode first) · **Date:** 2026-12-22 · **Repo:** public
**Lineage:** [`docs/planning/requirements-analysis.md`](docs/planning/requirements-analysis.md) →
owner handoff (2026-12-22, kept private) → spikes ([`docs/SPIKE-live-and-codex.md`](docs/SPIKE-live-and-codex.md)) → this file.

## 1. Goal

Open one app on the Mac, talk to it in Chinese in real time, show it the camera, one window or the
whole desktop, choose the backend reasoning model, and let the local Codex agent do the work in the
background. The owner's existing Azure deployments and Codex configuration are reused unchanged.

## 2. First acceptance scenario

The user shares an application window and says: “看看这里的报错，帮我检查当前项目，先不要改代码”.
Live keeps talking while Codex inspects the chosen folder read-only. The user says “等一下，先查 API
版本”; the running task receives the extra instruction. The UI shows verified progress, and Live
speaks the conclusion. The user can stop sharing, interrupt speech, or cancel the background task
independently at any time.

## 3. Architecture

```
Renderer (React)                Main process (Node)                         Azure / local
 mic, camera, window/desktop     environment: login-shell env, codex path
 RTCPeerConnection  ──SDP──▶     live: POST /openai/v1/live/sessions  ─────▶ gpt-live-1.2
   audio+video ◀──────────────── media flows directly ───────────────────▶ (WebRTC)
   oai-events data channel ─IPC▶ bridge: delegations → Codex turns
                          ◀IPC─  bridge: thinking/commentary appends
 task panel, approvals           codex: own `codex app-server` child  ─stdio▶ Codex agent ─▶ gpt-6.3-astra
```

- **Same stack as the ChatGPT/Codex desktop app:** Electron + Electron Forge (Vite plugin) +
  TypeScript, React renderer, packaged as `Azure Live for Codex.app`.
- The Azure key never leaves the main process. The renderer runs with `contextIsolation`, no Node
  integration, a sandboxed preload, and a fixed IPC surface (`window.azureLive`).
- Endpoint and key come from `~/.codex/config.toml` (`model_provider` → `base_url`, `env_key`) and the
  login shell environment, so Finder launches work without a terminal.

## 4. Requirements (v1)

| ID | Requirement |
|---|---|
| R1 | Launch from Finder; find `codex`, the Codex config and the key; show a specific message for each missing piece. Quit closes the Live session, media and only our own app-server child. |
| R2 | Live session with `gpt-live-1.2`, client delegation, voice `marin` (configurable). If video negotiation fails, explain why and offer voice-only with the fallback model. |
| R3 | Microphone (always sending; silent track when muted), camera, single window, whole desktop — one video sender, switched with `replaceTrack`, old tracks stopped, system-ended shares handled, denied permissions reported. No frames after sharing stops. |
| R3a | Windows: add a camera by local click. Compose it with the selected display or window on one fixed-size track. Default to picture-in-picture; offer swap, side by side and each source alone by button or standalone voice/text command. The two-row Skydive bar shows mic, camera, layout, a collapsible outgoing preview and main-window toggle alongside approvals, control, pause and stop. Moving it never changes the selected display. Hiding the display revokes control; showing it again never grants control. Never reveal a hidden display on camera loss or in a keyframe. |
| R4 | Share changes are told to Live quietly (`session.instructions.append`, “不要播报”). |
| R5 | Codex: `initialize`/`initialized`, `model/list`, new thread by default in the chosen folder, optional resume of an existing thread, restart on crash. |
| R6 | Delegation bridge: transcript-based request, quiet acknowledgement suppression, one task per real request, follow-ups via `turn/steer` with `expectedTurnId`, cancel via `turn/interrupt`, progress via `thinking.append`, result via `commentary.append` (≤ 500 tokens) on the right delegation; four IDs (Live session, delegation, thread, turn) correlated; stale-session events dropped. |
| R7 | Backend model and effort chosen independently of the Live model; Auto picks an effort the model supports; the task panel shows the values actually sent. |
| R8 | Approvals from Codex are shown in the UI (accept/decline); Live is told to ask the user to confirm there. Screen content never authorises anything. |
| R9 | Keyframe: when sharing, a still of the shared source is attached to the delegated Codex turn (configurable). |
| R10 | Interrupt speech without cancelling the task; cancelling a task says that executed actions are not rolled back. |
| R11 | On macOS, Codex uses its own computer-use tools; each tool class needs approval, with an optional “allow for this session” and a disable switch. On Windows, only the local Skydive helper operates the desktop. Sharing never grants control. The floating **Desktop control** switch starts off. One local click grants the current shared display for this call, for new requests only. Prefer UI Automation; request foreground for switching or focus-dependent input. Turning it off stops actions without ending the call. Reset on source or call changes. Advanced settings retain manual consent for one window or the shared display, bound to the mode and request or call, and Never. Only display grants allow cross-app operations, supported launches, window management, Start and specific Settings pages. Outlook is launch/switch only: ask which edition if both are installed, never inspect its titles or controls. Require local confirmation for Settings, writes, shortcuts and sensitive steps. Reject ambiguous or changed targets, check results and pause if focus is refused. Mouse takeover applies during actions, not passive window waits. Keep Codex computer use disabled. On explicit request, use an isolated, read-only Codex proposal for supported app opens, switches and pairs; execute only the exact locally recognized action after a match. Never launch Terminal. Combine project task details for local review; require fresh approval after each change and separately for steering. Keep Live results linked to the original delegation. |
| R11a | Windows Skydive uses one Microsoft Decision-1.1 `choice` for typed and spoken intent, including implicit project work and follow-ups. Select GPT-Realtime for one named control, Terra for routine desktop work or Astra for dependent, cross-app workflows. Retain the route across permission prompts and clarifications. Send only the request and relevant user-supplied task context, never screen observations. Resolve stop, cancel, permission and approval locally. Clarify uncertain decisions; reject failed, malformed or stale decisions. No keyword fallback or automatic planner transfer to Codex. Validate desktop targets and proposals locally after routing. |
| R11b | If Windows cannot read controls, find the target window, find a supported step or finish planning before any action, offer Codex once. End the native request and require a fresh local **Run** on the original request. Never forward planner text, window contents or screenshots. Keep the original delegation and project permissions. Never offer after a native action attempt (including window selection), during preview, on ambiguous or protected targets, on denial, after cancellation or after a Decision failure. |
| R11c | Before reporting planner-driven desktop success, require native verification of every action and an independent Decision `noul` check against the user request and verified operation metadata only. No screenshots, titles, control contents, payloads or planner claims as evidence. Never override a failed or unverified step. On a low score, allow one read-only review by the selected planner to choose a fixed explanation, never to act or claim success. On check failure report uncertainty; discard cancelled results. Locally recognized app commands remain locally verified. |
| R11d | Windows Realtime: send only the request and numbered names and roles of eligible controls in the authorized window. Accept one completed tool call selecting a unique control explicitly named in the request. Require local **Run** and send one press bound to its original UI Automation snapshot. No coordinates, typing, retries or automatic handoff. For a natively verified press, identify the target to Decision using only the matching words from the request. |

Next (owner wants the full scope): Live Chat / Live Reasoning modes (Responses delegation),
macOS camera + screen picture-in-picture, Skydive-style top-centre mini panel, circle / text ink on the
overlay (numbered marks exist since 0.2.3.0, with act modes, confirmations and Esc-twice stop:
[`docs/planning/skydive-safety-and-modes.md`](docs/planning/skydive-safety-and-modes.md)), voice choice with the owner, Entra ID auth,
signing/notarisation.

## 5. Owner decisions

- 2026-12-22: native macOS app, same stack as the current ChatGPT desktop app (Electron) — not a web page.
- 2026-12-22: public GitHub repo, same process as AI-interview-vibe-coding; commit and push continuously.
- Open: final voice (source, timbre, speed) — needs the owner's listening check; macOS system TTS is not used.
