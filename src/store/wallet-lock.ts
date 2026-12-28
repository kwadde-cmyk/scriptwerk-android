import { create } from "zustand";
import {
  defaultLocked,
  liveWalletUsed,
  nextUnlockStep,
  planLockClick,
  type UnlockStep,
} from "@/lib/wallet-lock";
import {
  observeWalletUsage,
  observationFromUtxoScan,
  observationFromWatch,
  readUsageMap,
  usageFor,
  walletIsUsed,
  type WalletUsageMap,
} from "@/lib/wallet-usage";
import { useBitcoind } from "@/store/bitcoind";

const MANUAL_KEY = "scriptwerk-wallet-lock-manual-v1";

type WalletLockState = {
  checksum: string;
  locked: boolean;
  used: boolean;
  usage: WalletUsageMap;
  manual: Record<string, boolean>;
  unlockedVisit: string | null;
  unlockStep: UnlockStep;
  hydrate: () => void;
  syncChecksum: (checksum: string) => void;
  observeWatch: (snap: Parameters<typeof observationFromWatch>[0]) => void;
  observeUtxoScan: (checksum: string, scan: Parameters<typeof observationFromUtxoScan>[0]) => void;
  clickLock: () => void;
  openBackup: () => void;
  backupClosed: () => void;
  confirmUnlock: () => void;
  cancelUnlock: () => void;
  setManualLocked: (locked: boolean) => void;
};

function readManual(): Record<string, boolean> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(MANUAL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v) out[k.trim().toLowerCase()] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function writeManual(manual: Record<string, boolean>) {
  try {
    localStorage.setItem(MANUAL_KEY, JSON.stringify(manual));
  } catch {
    /* quota */
  }
}

function evaluate(opts: {
  checksum: string;
  usage: WalletUsageMap;
  manual: Record<string, boolean>;
  unlockedVisit: string | null;
}): { locked: boolean; used: boolean } {
  const checksum = opts.checksum.trim().toLowerCase();
  const node = useBitcoind.getState();
  const liveUsed = liveWalletUsed({
    checksum,
    lastWatch: node.lastWatch,
    lastUtxo: node.lastUtxo,
  });
  const used = liveUsed || walletIsUsed(checksum, opts.usage);
  const locked = defaultLocked({
    used,
    manualLocked: Boolean(opts.manual[checksum]),
    unlockedThisVisit: Boolean(checksum) && opts.unlockedVisit === checksum,
  });
  return { locked, used };
}

export const useWalletLock = create<WalletLockState>((set, get) => ({
  checksum: "",
  locked: false,
  used: false,
  usage: {},
  manual: {},
  unlockedVisit: null,
  unlockStep: "idle",
  hydrate: () => {
    const usage = readUsageMap();
    const manual = readManual();
    const checksum = get().checksum;
    const next = evaluate({ checksum, usage, manual, unlockedVisit: get().unlockedVisit });
    set({ usage, manual, checksum, ...next });
  },
  syncChecksum: (checksum) => {
    const nextCs = checksum.trim().toLowerCase();
    const prev = get();
    const switched = prev.checksum !== nextCs;
    const unlockedVisit = switched ? null : prev.unlockedVisit;
    const unlockStep = switched ? "idle" : prev.unlockStep;
    const next = evaluate({
      checksum: nextCs,
      usage: prev.usage,
      manual: prev.manual,
      unlockedVisit,
    });
    set({ checksum: nextCs, unlockedVisit, unlockStep, ...next });
  },
  observeWatch: (snap) => {
    const obs = observationFromWatch(snap);
    const checksum = (snap?.checksum ?? get().checksum).trim().toLowerCase();
    if (!obs || !checksum) return;
    const usage = observeWalletUsage(checksum, obs, get().usage);
    const next = evaluate({
      checksum: get().checksum || checksum,
      usage,
      manual: get().manual,
      unlockedVisit: get().unlockedVisit,
    });
    set({ usage, ...next });
  },
  observeUtxoScan: (checksum, scan) => {
    const obs = observationFromUtxoScan(scan);
    const key = checksum.trim().toLowerCase();
    if (!obs || !key) return;
    const usage = observeWalletUsage(key, obs, get().usage);
    const next = evaluate({
      checksum: get().checksum || key,
      usage,
      manual: get().manual,
      unlockedVisit: get().unlockedVisit,
    });
    set({ usage, ...next });
  },
  clickLock: () => {
    const { locked, used } = get();
    const plan = planLockClick({ locked, used });
    if (plan.kind === "lock") {
      get().setManualLocked(true);
      return;
    }
    if (plan.kind === "unlock-now") {
      get().setManualLocked(false);
      set({ unlockedVisit: get().checksum, locked: false, unlockStep: "idle" });
      return;
    }
    set({ unlockStep: "warn" });
  },
  openBackup: () => set({ unlockStep: "backup" }),
  backupClosed: () => set({ unlockStep: nextUnlockStep(get().unlockStep, "backup-closed") }),
  confirmUnlock: () => {
    const checksum = get().checksum;
    set({
      unlockStep: "idle",
      unlockedVisit: checksum,
      locked: false,
    });
  },
  cancelUnlock: () => set({ unlockStep: "idle" }),
  setManualLocked: (locked) => {
    const checksum = get().checksum;
    if (!checksum) {
      set({ locked });
      return;
    }
    const manual = { ...get().manual };
    if (locked) manual[checksum] = true;
    else delete manual[checksum];
    writeManual(manual);
    const used = get().used;
    set({
      manual,
      locked: defaultLocked({
        used,
        manualLocked: locked,
        unlockedThisVisit: !locked && used ? true : get().unlockedVisit === checksum,
      }),
      unlockedVisit: !locked && used ? checksum : locked ? null : get().unlockedVisit,
    });
  },
}));

export function walletEditsBlocked(): boolean {
  return useWalletLock.getState().locked;
}

export function currentWalletUsage() {
  const checksum = useWalletLock.getState().checksum;
  return usageFor(checksum, useWalletLock.getState().usage);
}
