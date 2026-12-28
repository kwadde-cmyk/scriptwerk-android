import { walletIsUsed, type WalletUsageMap, usageFor } from "./wallet-usage.ts";

export type LockDragPayload =
  | { kind: "slot"; name: string; label?: string; filled?: boolean }
  | { kind: "library"; id: string; label?: string };

export type LockDropTarget = { kind: "slot"; name: string } | { kind: "library" };

export type UnlockStep = "idle" | "warn" | "backup" | "confirm";

export type LockDecision = {
  locked: boolean;
  used: boolean;
  reason: "used" | "manual" | "open";
};

/** Used wallets auto-lock unless this visit was explicitly unlocked. Unused wallets stay open unless manually locked. */
export function defaultLocked(opts: {
  used: boolean;
  manualLocked?: boolean;
  unlockedThisVisit?: boolean;
}): boolean {
  if (opts.used) return !opts.unlockedThisVisit;
  return Boolean(opts.manualLocked);
}

export function lockDecision(opts: {
  checksum: string;
  usage?: WalletUsageMap;
  liveUsed?: boolean;
  manualLocked?: boolean;
  unlockedThisVisit?: boolean;
}): LockDecision {
  const used = Boolean(opts.liveUsed) || walletIsUsed(opts.checksum, opts.usage);
  const locked = defaultLocked({
    used,
    manualLocked: opts.manualLocked,
    unlockedThisVisit: opts.unlockedThisVisit,
  });
  return {
    locked,
    used,
    reason: used ? "used" : locked ? "manual" : "open",
  };
}

export function liveWalletUsed(opts: {
  checksum: string;
  lastWatch?: {
    checksum?: string;
    unspents?: readonly unknown[];
    total?: number;
    addresses?: readonly { used?: boolean }[];
  } | null;
  lastUtxo?: { checksum?: string; coins?: readonly unknown[] } | null;
}): boolean {
  const checksum = opts.checksum.trim().toLowerCase();
  if (!checksum) return false;
  const watch = opts.lastWatch;
  if (watch) {
    const watchSum = (watch.checksum ?? "").trim().toLowerCase();
    if (!watchSum || watchSum === checksum) {
      if ((watch.unspents?.length ?? 0) > 0 || (Number(watch.total) || 0) > 0) return true;
      if (watch.addresses?.some((a) => a.used)) return true;
    }
  }
  const utxo = opts.lastUtxo;
  if (utxo) {
    const utxoSum = (utxo.checksum ?? "").trim().toLowerCase();
    if ((!utxoSum || utxoSum === checksum) && (utxo.coins?.length ?? 0) > 0) return true;
  }
  return false;
}

export type LockedDropPlan =
  | { action: "allow" }
  | { action: "block-reorder" }
  | { action: "rotate"; slotName: string; notice: "lock.migrateIn" | "lock.migrateOut" | "lib.unassignUtxo" };

/** While locked, slot reorder is blocked; library in/out opens key rotation. */
export function planLockedKeyDrop(opts: {
  locked: boolean;
  payload: LockDragPayload;
  target: LockDropTarget;
}): LockedDropPlan {
  if (!opts.locked) return { action: "allow" };
  if (opts.payload.kind === "slot" && opts.target.kind === "slot") {
    return { action: "block-reorder" };
  }
  if (opts.payload.kind === "library" && opts.target.kind === "slot") {
    return { action: "rotate", slotName: opts.target.name, notice: "lock.migrateIn" };
  }
  if (opts.payload.kind === "slot" && opts.target.kind === "library") {
    return { action: "rotate", slotName: opts.payload.name, notice: "lock.migrateOut" };
  }
  return { action: "allow" };
}

export function planLockedTapAssign(opts: { locked: boolean; slotName: string | null }): LockedDropPlan {
  if (!opts.locked) return { action: "allow" };
  return { action: "rotate", slotName: opts.slotName || "A", notice: "lock.migrateIn" };
}

export type UnlockClick =
  | { kind: "unlock-now" }
  | { kind: "warn" }
  | { kind: "lock" };

export function planLockClick(opts: { locked: boolean; used: boolean }): UnlockClick {
  if (!opts.locked) return { kind: "lock" };
  if (!opts.used) return { kind: "unlock-now" };
  return { kind: "warn" };
}

export function nextUnlockStep(step: UnlockStep, event: "open-backup" | "backup-closed" | "confirm" | "cancel"): UnlockStep {
  if (event === "cancel") return "idle";
  if (step === "warn" && event === "open-backup") return "backup";
  if (step === "backup" && event === "backup-closed") return "confirm";
  if ((step === "confirm" || step === "backup") && event === "confirm") return "idle";
  return step;
}

export function usageHasUtxos(checksum: string, map?: WalletUsageMap): boolean {
  return usageFor(checksum, map).hasUtxos;
}
