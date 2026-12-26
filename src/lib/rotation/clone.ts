import { normalizeKeyEntry, type KeyEntry } from "../miniscript/keys.ts";
import type { PolicySnapshot } from "../policy-library.ts";
import { uniqueWalletName } from "./naming.ts";

export function cloneKeyEntry(key: KeyEntry): KeyEntry {
  const next = normalizeKeyEntry(key);
  return {
    ...next,
    children: (next.children ?? []).map((c) => ({ ...c })),
  };
}

export function clearKeyMaterial(key: KeyEntry): KeyEntry {
  const next = cloneKeyEntry(key);
  return {
    ...next,
    fingerprint: "",
    xpub: "",
    children: [],
  };
}

export function cloneSnapshot(source: PolicySnapshot, targetName: string): PolicySnapshot {
  return {
    keys: (source.keys ?? []).map(cloneKeyEntry),
    root: source.root,
    stages: (source.stages ?? []).map((s) => ({
      ...s,
      keys: [...s.keys],
      required: s.required ? [...s.required] : undefined,
    })),
    network: "mainnet",
    reuseKeys: Boolean(source.reuseKeys),
    nesting: source.nesting === "early" ? "early" : "late",
    mode: source.mode === "expert" ? "expert" : "easy",
    outputKind: source.outputKind === "taproot" ? "taproot" : "segwit",
    taprootKeys: source.taprootKeys === "pkh" ? "pkh" : "multi_a",
    maxOlder: source.maxOlder === 65535 ? 65535 : 65534,
    policyName: targetName.slice(0, 80),
    policyMode: source.policyMode,
    originalDescriptor: source.originalDescriptor,
    liftWarning: source.liftWarning,
  };
}

export function cloneForRotation(
  source: PolicySnapshot,
  selectedNames: readonly string[],
  existingNames: readonly string[],
): PolicySnapshot {
  const name = uniqueWalletName(source.policyName, existingNames);
  const selected = new Set(selectedNames);
  const cloned = cloneSnapshot(source, name);
  cloned.keys = cloned.keys.map((k) => (selected.has(k.name) ? clearKeyMaterial(k) : k));
  cloned.policyMode = source.policyMode === "raw" || source.policyMode === "display" ? source.policyMode : "stages";
  if (cloned.policyMode === "stages") {
    cloned.originalDescriptor = "";
    cloned.liftWarning = "";
  }
  return cloned;
}

export function replacedKeyNames(
  source: PolicySnapshot,
  current: readonly KeyEntry[],
  selectedNames: readonly string[],
): string[] {
  const before = new Map((source.keys ?? []).map((k) => [k.name, normalizeKeyEntry(k)]));
  const now = new Map(current.map((k) => [k.name, normalizeKeyEntry(k)]));
  const out: string[] = [];
  for (const name of selectedNames) {
    const prev = before.get(name);
    const next = now.get(name);
    if (!next?.xpub.trim()) continue;
    if (!prev?.xpub.trim() || next.xpub.trim() !== prev.xpub.trim()) out.push(name);
  }
  return out;
}

export function duplicateXpubSlots(keys: readonly KeyEntry[], reuse: boolean): string[] {
  if (reuse) return [];
  const groups = new Map<string, string[]>();
  for (const raw of keys) {
    const key = normalizeKeyEntry(raw);
    const xpub = key.xpub.trim();
    if (!xpub) continue;
    const slot = `${xpub}|${(key.derivation || "").trim()}|${(key.multipath || "<0;1>").trim()}`;
    const list = groups.get(slot) ?? [];
    list.push(key.name);
    groups.set(slot, list);
  }
  return [...groups.values()].filter((names) => names.length > 1).flat();
}
