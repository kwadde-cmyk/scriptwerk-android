import type { PolicySnapshot } from "../policy-library.ts";
import {
  isKeyReason,
  isRotationScope,
  isRotationStep,
  type LoadedWallet,
  type RotationSession,
  type RotationStep,
  type SelectedRotationKey,
} from "./types.ts";

export const ROTATION_SESSION_KEY = "scriptwerk-rotation-v1";

export function emptyRotationSession(): null {
  return null;
}

export function encodeSession(session: RotationSession): string {
  return JSON.stringify(session);
}

function asSnapshot(raw: unknown): PolicySnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const snap = raw as PolicySnapshot;
  if (!Array.isArray(snap.keys) || !Array.isArray(snap.stages)) return null;
  return snap;
}

export function decodeSession(raw: string | null | undefined): RotationSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RotationSession>;
    if (!parsed || parsed.version !== 1) return null;
    const source = asSnapshot(parsed.sourceSnapshot);
    if (!source) return null;
    if (parsed.status !== "active" && parsed.status !== "paused") return null;
    if (!isRotationStep(parsed.step) || !isRotationScope(parsed.scope)) return null;
    const selected: SelectedRotationKey[] = [];
    for (const row of parsed.selected ?? []) {
      if (!row || typeof row !== "object") continue;
      const name = String((row as SelectedRotationKey).name ?? "").trim();
      const reason = (row as SelectedRotationKey).reason;
      if (!name || !isKeyReason(reason)) continue;
      selected.push({ name, reason });
    }
    if (!selected.length) return null;
    const loaded: LoadedWallet = parsed.loaded === "target" ? "target" : "source";
    return {
      version: 1,
      status: parsed.status,
      step: parsed.step,
      scope: parsed.scope,
      selected,
      sourceSnapshot: source,
      sourceSavedId: typeof parsed.sourceSavedId === "string" ? parsed.sourceSavedId : null,
      sourceChecksum: String(parsed.sourceChecksum ?? ""),
      targetSnapshot: asSnapshot(parsed.targetSnapshot),
      targetName: String(parsed.targetName ?? ""),
      targetSavedId: typeof parsed.targetSavedId === "string" ? parsed.targetSavedId : null,
      savedTarget: Boolean(parsed.savedTarget),
      exported: Boolean(parsed.exported),
      recoverySheet: Boolean(parsed.recoverySheet),
      nodeVerified: Boolean(parsed.nodeVerified),
      usbVerified: Boolean(parsed.usbVerified),
      verifyOverride: Boolean(parsed.verifyOverride),
      targetAddresses: Array.isArray(parsed.targetAddresses)
        ? parsed.targetAddresses.map((a) => String(a)).filter(Boolean)
        : [],
      txids: Array.isArray(parsed.txids) ? parsed.txids.map((a) => String(a)).filter(Boolean) : [],
      loaded,
      uiNonce: Number(parsed.uiNonce) || 0,
    };
  } catch {
    return null;
  }
}

export function walletForStep(step: RotationStep): LoadedWallet {
  return step === 6 || step === 1 ? "source" : "target";
}

export function nextStep(session: RotationSession): RotationStep {
  if (session.step === 1) return 2;
  if (session.step === 2) return session.scope === "keys-and-edits" ? 3 : 4;
  if (session.step === 3) return 4;
  if (session.step === 4) return 5;
  if (session.step === 5) return 6;
  return 6;
}

export function pauseSession(session: RotationSession): RotationSession {
  return { ...session, status: "paused", loaded: "source", uiNonce: session.uiNonce + 1 };
}

export function resumeSession(session: RotationSession): RotationSession {
  return {
    ...session,
    status: "active",
    loaded: walletForStep(session.step),
    uiNonce: session.uiNonce + 1,
  };
}

export function advanceSession(session: RotationSession): RotationSession {
  const step = nextStep(session);
  return {
    ...session,
    status: "active",
    step,
    loaded: walletForStep(step),
    uiNonce: session.uiNonce + 1,
  };
}

export function recordTxid(session: RotationSession, txid: string): RotationSession {
  const id = txid.trim();
  if (!id || session.txids.includes(id)) return session;
  return { ...session, txids: [...session.txids, id] };
}

export function readSession(storage: Pick<Storage, "getItem"> | null | undefined): RotationSession | null {
  try {
    return decodeSession(storage?.getItem(ROTATION_SESSION_KEY) ?? null);
  } catch {
    return null;
  }
}

export function writeSession(
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined,
  session: RotationSession | null,
): void {
  try {
    if (!storage) return;
    if (!session) storage.removeItem(ROTATION_SESSION_KEY);
    else storage.setItem(ROTATION_SESSION_KEY, encodeSession(session));
  } catch {
    /* quota */
  }
}
