import type { MsNode } from "./miniscript/ast.ts";
import type { KeyEntry } from "./miniscript/keys.ts";
import type { MaxOlder, Nesting, Stage } from "./miniscript/stages.ts";
import type { PolicyMode } from "./miniscript/policy-mode.ts";
import { compileDescriptor } from "./miniscript/compile.ts";
import { compileStages } from "./miniscript/stages.ts";
import { isTaprootDescriptor } from "./miniscript/policy-mode.ts";
import { uid } from "./utils.ts";

export const POLICY_LIBRARY_KEY = "scriptwerk-policies-v1";
const MAX = 40;

export type PolicySnapshot = {
  keys: KeyEntry[];
  root: MsNode | null;
  stages: Stage[];
  network: "mainnet";
  reuseKeys: boolean;
  nesting: Nesting;
  mode: "easy" | "expert";
  outputKind?: "segwit" | "taproot";
  taprootKeys?: "pkh" | "multi_a";
  maxOlder: MaxOlder;
  policyName: string;
  policyMode?: PolicyMode;
  originalDescriptor?: string;
  liftWarning?: string;
};

export type SavedPolicy = {
  id: string;
  name: string;
  savedAt: number;
  checksum: string;
  network: "mainnet";
  snapshot: PolicySnapshot;
};

export function peekChecksum(descriptor: string): string {
  const m = descriptor.trim().match(/#([a-z0-9]{8})\s*$/i);
  return m ? m[1]!.toLowerCase() : "";
}

/** Restore SegWit vs Taproot from a saved snapshot, including older saves without `outputKind`. */
export function inferSavedOutputKind(
  snap: Pick<PolicySnapshot, "outputKind" | "originalDescriptor" | "root" | "keys" | "stages" | "reuseKeys" | "nesting">,
  checksum?: string,
): "segwit" | "taproot" {
  if (snap.outputKind === "taproot" || snap.outputKind === "segwit") return snap.outputKind;
  if (isTaprootDescriptor(snap.originalDescriptor ?? "")) return "taproot";
  const want = (checksum ?? "").trim().toLowerCase();
  const roots = [];
  if (snap.root) roots.push(snap.root);
  if (snap.stages?.length) {
    roots.push(compileStages(snap.stages, Boolean(snap.reuseKeys), snap.nesting === "early" ? "early" : "late").root);
  }
  if (want) {
    for (const root of roots) {
      const tapCompact = compileDescriptor(root, snap.keys ?? [], Boolean(snap.reuseKeys), "taproot", "multi_a");
      if (tapCompact.ok && peekChecksum(tapCompact.descriptor) === want) return "taproot";
      const tapPkh = compileDescriptor(root, snap.keys ?? [], Boolean(snap.reuseKeys), "taproot", "pkh");
      if (tapPkh.ok && peekChecksum(tapPkh.descriptor) === want) return "taproot";
      const seg = compileDescriptor(root, snap.keys ?? [], Boolean(snap.reuseKeys), "segwit");
      if (seg.ok && peekChecksum(seg.descriptor) === want) return "segwit";
    }
  }
  if ((snap.keys ?? []).some((k) => /^(m\/)?86'/.test((k.derivation || "").trim()))) return "taproot";
  return "segwit";
}

/** Old Taproot saves stay `pkh` so addresses do not change. `multi_a` is restored from the snapshot or descriptor. */
export function inferSavedTaprootKeys(
  snap: Pick<PolicySnapshot, "taprootKeys" | "originalDescriptor" | "root" | "keys" | "stages" | "reuseKeys" | "nesting">,
  checksum?: string,
): "pkh" | "multi_a" {
  if (snap.taprootKeys === "multi_a" || snap.taprootKeys === "pkh") return snap.taprootKeys;
  const src = `${snap.originalDescriptor ?? ""}`;
  if (/\b(?:sorted)?multi_a\(/.test(src)) return "multi_a";
  const want = (checksum ?? "").trim().toLowerCase();
  const roots = [];
  if (snap.root) roots.push(snap.root);
  if (snap.stages?.length) {
    roots.push(compileStages(snap.stages, Boolean(snap.reuseKeys), snap.nesting === "early" ? "early" : "late").root);
  }
  if (want) {
    for (const root of roots) {
      const compact = compileDescriptor(root, snap.keys ?? [], Boolean(snap.reuseKeys), "taproot", "multi_a");
      if (compact.ok && peekChecksum(compact.descriptor) === want) return "multi_a";
      const hashed = compileDescriptor(root, snap.keys ?? [], Boolean(snap.reuseKeys), "taproot", "pkh");
      if (hashed.ok && peekChecksum(hashed.descriptor) === want) return "pkh";
    }
  }
  return "pkh";
}

/** Stable fingerprint of the design (ids ignored). Used to detect unsaved edits. */
export function policySig(s: {
  policyName: string;
  keys: KeyEntry[];
  stages: Stage[];
  reuseKeys: boolean;
  nesting: Nesting;
  maxOlder: MaxOlder;
  policyMode: PolicyMode;
  originalDescriptor: string;
}): string {
  return JSON.stringify({
    n: s.policyName.trim(),
    keys: s.keys.map((k) => [
      k.name,
      k.fingerprint,
      k.derivation,
      k.xpub,
      k.multipath,
      k.childPath,
      k.note,
      (k.children ?? []).map((c) => [c.path, c.xpub, c.fingerprint, c.note]),
    ]),
    stages: s.stages.map((st) => [
      st.delay,
      st.lock === "after" ? "after" : "older",
      st.k,
      [...st.keys],
      [...(st.required ?? [])],
      Boolean(st.sorted),
      Boolean(st.hash),
      Boolean(st.andv),
    ]),
    reuse: s.reuseKeys,
    nesting: s.nesting,
    maxOlder: s.maxOlder,
    mode: s.policyMode,
    frozen: s.policyMode === "stages" ? "" : s.originalDescriptor,
  });
}

export function policyIsDirty(s: {
  savedId: string | null;
  cleanSig: string;
  policyName: string;
  keys: KeyEntry[];
  stages: Stage[];
  reuseKeys: boolean;
  nesting: Nesting;
  maxOlder: MaxOlder;
  policyMode: PolicyMode;
  originalDescriptor: string;
}): boolean {
  if (!s.savedId) return true;
  return policySig(s) !== s.cleanSig;
}

export function decodeLibrary(raw: string): SavedPolicy[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SavedPolicy[] = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const snap = r.snapshot;
      if (!snap || typeof snap !== "object") continue;
      const name = String(r.name ?? "").trim();
      const id = String(r.id ?? "").trim();
      if (!name || !id) continue;
      out.push({
        id,
        name,
        savedAt: Number(r.savedAt) || 0,
        checksum: String(r.checksum ?? ""),
        network: "mainnet",
        snapshot: snap as PolicySnapshot,
      });
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function encodeLibrary(items: SavedPolicy[]): string {
  return JSON.stringify(items.slice(0, MAX));
}

function readRaw(): SavedPolicy[] {
  try {
    if (typeof localStorage === "undefined") return [];
    return decodeLibrary(localStorage.getItem(POLICY_LIBRARY_KEY) ?? "[]");
  } catch {
    return [];
  }
}

function writeRaw(items: SavedPolicy[]) {
  try {
    localStorage.setItem(POLICY_LIBRARY_KEY, encodeLibrary(items));
  } catch {
    /* quota */
  }
}

export function listPolicies(): SavedPolicy[] {
  return readRaw();
}

export function savePolicy(input: {
  name: string;
  checksum: string;
  network: "mainnet";
  snapshot: PolicySnapshot;
  id?: string;
}): SavedPolicy {
  const name = input.name.trim() || "Scriptwerk";
  const items = readRaw();
  const existing = input.id
    ? items.find((p) => p.id === input.id)
    : items.find((p) => p.name.toLowerCase() === name.toLowerCase());
  const saved: SavedPolicy = {
    id: existing?.id ?? uid("pol"),
    name,
    savedAt: Date.now(),
    checksum: input.checksum,
    network: input.network,
    snapshot: { ...input.snapshot, policyName: name },
  };
  const next = [saved, ...items.filter((p) => p.id !== saved.id)].slice(0, MAX);
  writeRaw(next);
  return saved;
}

export function deletePolicy(id: string): void {
  writeRaw(readRaw().filter((p) => p.id !== id));
}
