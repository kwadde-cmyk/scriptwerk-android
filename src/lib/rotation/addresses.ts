import { deriveAddressesLocal } from "../bitcoind/derive-local.ts";
import { descriptorForBranch } from "../hw/address-check.ts";
import { compiledForStudio } from "../miniscript/policy-mode.ts";
import type { PolicySnapshot } from "../policy-library.ts";

export function snapshotDescriptor(snap: PolicySnapshot): string {
  const compiled = compiledForStudio({
    policyMode: snap.policyMode,
    originalDescriptor: snap.originalDescriptor,
    root: snap.root,
    keys: snap.keys ?? [],
    reuseKeys: Boolean(snap.reuseKeys),
    outputKind: snap.outputKind,
    taprootKeys: snap.taprootKeys,
  });
  return compiled?.ok ? compiled.descriptor : "";
}

export function deriveReceiveAddresses(descriptor: string, count = 10): string[] {
  const desc = descriptor.trim();
  if (!desc || count < 1) return [];
  try {
    return deriveAddressesLocal(descriptorForBranch(desc, 0), 0, count - 1);
  } catch {
    return [];
  }
}

export function targetReceiveAddresses(snap: PolicySnapshot | null, count = 10): string[] {
  if (!snap) return [];
  return deriveReceiveAddresses(snapshotDescriptor(snap), count);
}
