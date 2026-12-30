// Sandboxed preload: exposes a fixed, typed API. No credentials and no Node APIs reach the page.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type RendererApi } from "../shared/types";
import { capabilitiesFor } from "../shared/platform";

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]) => cb(...(args as T));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: RendererApi = {
  capabilities: capabilitiesFor(process.platform),
  getState: () => ipcRenderer.invoke(IPC.getState),
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  pickWorkspace: () => ipcRenderer.invoke(IPC.pickWorkspace),
  createSession: (req) => ipcRenderer.invoke(IPC.createSession, req),
  liveEvent: (sessionId, event) => ipcRenderer.send(IPC.liveEvent, sessionId, event),
  liveEnded: (sessionId, reason) => ipcRenderer.send(IPC.liveEnded, sessionId, reason),
  shareChanged: (share) => ipcRenderer.send(IPC.shareChanged, share),
  liveMic: (muted) => ipcRenderer.send(IPC.liveMic, muted),
  previewFrame: (sessionId, frame) => ipcRenderer.send(IPC.livePreview, sessionId, frame),
  onPreview: (cb) => on(IPC.livePreview, cb),
  listCaptureSources: (kind) => ipcRenderer.invoke(IPC.listCaptureSources, kind),
  selectCaptureSource: (id) => ipcRenderer.invoke(IPC.selectCaptureSource, id),
  requestMediaAccess: (kind) => ipcRenderer.invoke(IPC.requestMediaAccess, kind),
  cancelTask: () => ipcRenderer.invoke(IPC.cancelTask),
  submitText: (text) => ipcRenderer.invoke(IPC.submitText, text),
  respondApproval: (id, decision) => ipcRenderer.invoke(IPC.respondApproval, id, decision),
  newThread: () => ipcRenderer.invoke(IPC.newThread),
  listThreads: () => ipcRenderer.invoke(IPC.listThreads),
  resumeThread: (id) => ipcRenderer.invoke(IPC.resumeThread, id),
  restartCodex: () => ipcRenderer.invoke(IPC.restartCodex),
  checkRealtime: (model) => ipcRenderer.invoke(IPC.checkRealtime, model),
  onState: (cb) => on(IPC.state, cb),
  onLiveSend: (cb) => on(IPC.liveSend, cb),
  onKeyframeRequest: (cb) => on(IPC.keyframeRequest, cb),
  keyframeResult: (reqId, dataUrl) => ipcRenderer.send(IPC.keyframeResult, reqId, dataUrl),
  e2eAudio: () => ipcRenderer.invoke(IPC.e2eAudio),
  onShortcut: (cb) => on(IPC.shortcut, cb),
  skydive: (cmd, source) => process.platform === "win32" && (cmd === "confirm" || cmd === "enableDesktop" || cmd === "camera") && !navigator.userActivation.isActive
    ? Promise.resolve() : ipcRenderer.invoke(IPC.skydive, cmd, source),
  decideControl: (decision) => decision.choice === "share" || navigator.userActivation.isActive
    ? ipcRenderer.invoke(IPC.decideControl, decision) : Promise.resolve(),
  createPreviewSession: (req) => ipcRenderer.invoke(IPC.previewSession, req),
  onUiCommand: (cb) => on(IPC.uiCommand, cb),
  onOverlay: (cb) => on(IPC.overlay, cb),
};

contextBridge.exposeInMainWorld("azureLive", api);
