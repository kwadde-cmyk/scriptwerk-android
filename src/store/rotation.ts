import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { checksumOf } from "@/lib/miniscript/checksum";
import { compiledForStudio, policyIsFrozen } from "@/lib/miniscript/policy-mode";
import { listPolicies, peekChecksum, policyIsDirty, savePolicy } from "@/lib/policy-library";
import { cloneForRotation, duplicateXpubSlots, replacedKeyNames } from "@/lib/rotation/clone";
import { uniqueWalletName, namesCollide } from "@/lib/rotation/naming";
import { rotationSpendability, type SpendabilityReport } from "@/lib/rotation/spendability";
import { snapshotFromStudio } from "@/lib/rotation/snapshot";
import { targetReceiveAddresses } from "@/lib/rotation/addresses";
import {
  advanceSession,
  decodeSession,
  encodeSession,
  pauseSession,
  recordTxid,
  resumeSession,
  ROTATION_SESSION_KEY,
  walletForStep,
} from "@/lib/rotation/session";
import type {
  KeyReason,
  RotationScope,
  RotationSession,
  SelectedRotationKey,
} from "@/lib/rotation/types";
import { useBitcoind } from "@/store/bitcoind";
import { persistRotationIfReady } from "@/store/key-library";
import { useStudio } from "@/store/studio";

type RotationState = {
  session: RotationSession | null;
  startOpen: boolean;
  startPreset: string | null;
  startNotice: string | null;
  setStartOpen: (open: boolean) => void;
  openStartForUnassign: (slotName: string) => void;
  openStartForLocked: (slotName: string, notice: string) => void;
  beginDraft: (selected: SelectedRotationKey[], scope: RotationScope) => { ok: true } | { ok: false; error: string };
  cloneAndReplace: () => { ok: true } | { ok: false; error: string };
  syncTargetFromStudio: () => void;
  goNext: () => { ok: true } | { ok: false; error: string };
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  markSavedTarget: (id: string) => void;
  markExported: () => void;
  markRecoverySheet: () => void;
  markNodeVerified: () => void;
  markUsbVerified: () => void;
  markVerifyOverride: () => void;
  refreshTargetAddresses: () => void;
  addTxid: (txid: string) => void;
  spendability: () => SpendabilityReport | null;
};

function studioSnap() {
  return snapshotFromStudio(useStudio.getState());
}

function loadWallet(session: RotationSession, which: "source" | "target") {
  const studio = useStudio.getState();
  if (which === "source") {
    studio.loadSnapshot(session.sourceSnapshot, {
      id: session.sourceSavedId ?? undefined,
      checksum: session.sourceChecksum,
    });
    return;
  }
  if (!session.targetSnapshot) return;
  studio.loadSnapshot(
    { ...session.targetSnapshot, policyName: session.targetName || session.targetSnapshot.policyName },
    { id: session.targetSavedId ?? undefined, checksum: peekChecksum(session.targetSnapshot.originalDescriptor ?? "") },
  );
}

function persistSourceIfNeeded(): { id: string | null; checksum: string } {
  const s = useStudio.getState();
  const compiled = compiledForStudio(s);
  const checksum = compiled?.ok ? peekChecksum(compiled.descriptor) || checksumOf(compiled.descriptor) : "";
  const dirty = policyIsDirty(s);
  const name = s.policyName.trim();
  if (!dirty && s.savedId) return { id: s.savedId, checksum };
  if (!name) return { id: s.savedId, checksum };
  const saved = savePolicy({
    name,
    checksum,
    network: s.network,
    snapshot: { ...studioSnap(), policyName: name },
    id: s.savedId ?? undefined,
  });
  s.markSaved(saved.id);
  return { id: saved.id, checksum };
}

export const useRotation = create<RotationState>()(
  persist(
    (set, get) => ({
      session: null,
      startOpen: false,
      startPreset: null,
      startNotice: null,
      setStartOpen: (startOpen) =>
        set(startOpen ? { startOpen: true, startPreset: null, startNotice: null } : { startOpen: false, startPreset: null, startNotice: null }),
      openStartForUnassign: (slotName) =>
        set({ startOpen: true, startPreset: slotName, startNotice: "lib.unassignUtxo" }),
      openStartForLocked: (slotName, notice) =>
        set({ startOpen: true, startPreset: slotName, startNotice: notice }),
      spendability: () => {
        const session = get().session;
        const studio = useStudio.getState();
        const source = session?.sourceSnapshot;
        const stages = source?.stages ?? studio.stages;
        const keys = source?.keys ?? studio.keys;
        const reuse = source ? Boolean(source.reuseKeys) : studio.reuseKeys;
        const selected = session?.selected ?? [];
        if (!selected.length) return null;
        return rotationSpendability({ stages, reuse, keys, selected });
      },
      beginDraft: (selected, scope) => {
        const studio = useStudio.getState();
        if (policyIsFrozen(studio.policyMode)) return { ok: false, error: "rot.err.frozen" };
        if (!selected.length) return { ok: false, error: "rot.err.needKey" };
        const report = rotationSpendability({
          stages: studio.stages,
          reuse: studio.reuseKeys,
          keys: studio.keys,
          selected,
        });
        if (report.blocked) return { ok: false, error: "rot.err.blocked" };
        const saved = persistSourceIfNeeded();
        const sourceSnapshot = studioSnap();
        const session: RotationSession = {
          version: 1,
          status: "active",
          step: 1,
          scope,
          selected,
          sourceSnapshot,
          sourceSavedId: saved.id,
          sourceChecksum: saved.checksum,
          targetSnapshot: null,
          targetName: "",
          targetSavedId: null,
          savedTarget: false,
          exported: false,
          recoverySheet: false,
          nodeVerified: false,
          usbVerified: false,
          verifyOverride: false,
          targetAddresses: [],
          txids: [],
          loaded: "source",
          uiNonce: 1,
        };
        set({ session, startOpen: false });
        return { ok: true };
      },
      cloneAndReplace: () => {
        const session = get().session;
        if (!session) return { ok: false, error: "rot.err.noSession" };
        const report = rotationSpendability({
          stages: session.sourceSnapshot.stages,
          reuse: Boolean(session.sourceSnapshot.reuseKeys),
          keys: session.sourceSnapshot.keys,
          selected: session.selected,
        });
        if (report.blocked) return { ok: false, error: "rot.err.blocked" };
        const existing = listPolicies().map((p) => p.name);
        existing.push(session.sourceSnapshot.policyName);
        const target = cloneForRotation(
          session.sourceSnapshot,
          session.selected.map((s) => s.name),
          existing,
        );
        const next: RotationSession = {
          ...session,
          step: 2,
          targetSnapshot: target,
          targetName: target.policyName,
          loaded: "target",
          uiNonce: session.uiNonce + 1,
        };
        set({ session: next });
        loadWallet(next, "target");
        return { ok: true };
      },
      syncTargetFromStudio: () => {
        const session = get().session;
        if (!session || session.status !== "active") return;
        if (session.loaded !== "target") return;
        if (session.step < 2 || session.step > 5) return;
        const snap = studioSnap();
        const name = useStudio.getState().policyName.trim() || session.targetName;
        const safeName = namesCollide(name, session.sourceSnapshot.policyName)
          ? uniqueWalletName(session.sourceSnapshot.policyName, [
              ...listPolicies().map((p) => p.name),
              session.sourceSnapshot.policyName,
            ])
          : name;
        if (safeName !== useStudio.getState().policyName) useStudio.getState().setPolicyName(safeName);
        const nextSnap = { ...snap, policyName: safeName };
        const same =
          session.targetName === safeName &&
          JSON.stringify(session.targetSnapshot) === JSON.stringify(nextSnap);
        if (same) return;
        set({
          session: {
            ...session,
            targetSnapshot: nextSnap,
            targetName: safeName,
          },
        });
      },
      goNext: () => {
        const session = get().session;
        if (!session) return { ok: false, error: "rot.err.noSession" };
        if (session.step === 1) return get().cloneAndReplace();
        if (session.step === 2) {
          get().syncTargetFromStudio();
          const cur = get().session!;
          const replaced = replacedKeyNames(
            cur.sourceSnapshot,
            cur.targetSnapshot?.keys ?? [],
            cur.selected.map((s) => s.name),
          );
          if (replaced.length < cur.selected.length) return { ok: false, error: "rot.err.replaceAll" };
          const dups = duplicateXpubSlots(cur.targetSnapshot?.keys ?? [], Boolean(cur.targetSnapshot?.reuseKeys));
          if (dups.length) return { ok: false, error: "rot.err.dupXpub" };
        }
        if (session.step === 5 && !session.nodeVerified && !session.usbVerified && !session.verifyOverride) {
          get().markVerifyOverride();
        }
        get().syncTargetFromStudio();
        const cur = get().session!;
        let next = advanceSession(cur);
        if (next.step === 5 || next.step === 6) {
          const addrs = targetReceiveAddresses(next.targetSnapshot, 12);
          next = { ...next, targetAddresses: addrs.length ? addrs : next.targetAddresses };
        }
        set({ session: next });
        persistRotationIfReady(next);
        loadWallet(next, walletForStep(next.step));
        if (next.step === 6) useBitcoind.getState().setLastWatch(null);
        return { ok: true };
      },
      pause: () => {
        const session = get().session;
        if (!session) return;
        get().syncTargetFromStudio();
        const next = pauseSession(get().session!);
        set({ session: next });
        persistRotationIfReady(next);
        loadWallet(next, "source");
      },
      resume: () => {
        const session = get().session;
        if (!session) return;
        const next = resumeSession(session);
        set({ session: next });
        loadWallet(next, next.loaded);
      },
      cancel: () => {
        const session = get().session;
        if (session) loadWallet(session, "source");
        set({ session: null, startOpen: false });
      },
      markSavedTarget: (id) => {
        const session = get().session;
        if (!session || (session.savedTarget && session.targetSavedId === id)) return;
        get().syncTargetFromStudio();
        const cur = get().session;
        if (!cur) return;
        const next = { ...cur, savedTarget: true, targetSavedId: id };
        set({ session: next });
        persistRotationIfReady(next);
      },
      markExported: () => {
        const session = get().session;
        if (!session || session.exported) return;
        set({ session: { ...session, exported: true } });
      },
      markRecoverySheet: () => {
        const session = get().session;
        if (!session || session.recoverySheet) return;
        set({ session: { ...session, recoverySheet: true } });
      },
      markNodeVerified: () => {
        const session = get().session;
        if (!session || session.nodeVerified) return;
        set({ session: { ...session, nodeVerified: true } });
      },
      markUsbVerified: () => {
        const session = get().session;
        if (!session || session.usbVerified) return;
        set({ session: { ...session, usbVerified: true } });
      },
      markVerifyOverride: () => {
        const session = get().session;
        if (!session || session.verifyOverride) return;
        set({ session: { ...session, verifyOverride: true } });
      },
      refreshTargetAddresses: () => {
        const session = get().session;
        if (!session?.targetSnapshot) return;
        const addrs = targetReceiveAddresses(session.targetSnapshot, 12);
        if (!addrs.length) return;
        if (addrs.join("|") === session.targetAddresses.join("|")) return;
        set({ session: { ...session, targetAddresses: addrs } });
      },
      addTxid: (txid) => {
        const session = get().session;
        if (!session) return;
        set({ session: recordTxid(session, txid) });
      },
    }),
    {
      name: ROTATION_SESSION_KEY,
      storage: createJSONStorage(() => {
        try {
          if (typeof window === "undefined") {
            return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
          }
          return localStorage;
        } catch {
          return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
        }
      }),
      partialize: (s) => ({ session: s.session }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as { session?: unknown };
        const raw = p.session ? encodeSession(p.session as RotationSession) : null;
        return { ...current, session: decodeSession(raw) };
      },
    },
  ),
);

export function rotationActive(): boolean {
  const session = useRotation.getState().session;
  return Boolean(session && session.status === "active");
}

export function rotationSweepOverride(): { addresses: string[]; sourceAddresses: string[] } | null {
  const session = useRotation.getState().session;
  if (!session || session.status !== "active" || session.step !== 6) return null;
  if (session.loaded !== "source") return null;
  return {
    addresses: session.targetAddresses,
    sourceAddresses: [],
  };
}

export type { KeyReason, RotationScope, SelectedRotationKey };
