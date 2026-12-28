import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { MsNode, WrapCode } from "@/lib/miniscript/ast";
import { coreOf, findNode, hole, mapKeyStrings, mapNode } from "@/lib/miniscript/ast";
import {
  applyKeyMaterial,
  collapseAliasKeys,
  emptyKey,
  extractKeysFromTree,
  flattenKeysForLookup,
  groupKeysByFingerprint,
  nextKeyName,
  normalizeKeyEntry,
  orderMasterNames,
  parseChildKey,
  parseKeyList,
  pathOutputWarning,
  peelKeysFromText,
  applyKeyNames,
  relabelKeysFromA,
  sanitizeKeyNote,
  sortKeyEntries,
  type KeyEntry,
} from "@/lib/miniscript/keys";
import { clearNamedSlot, shiftSlotMaterials } from "@/lib/key-slots";
import { buildOperator, wrapNode, type BuildParams } from "@/lib/miniscript/operators";
import { parseAny } from "@/lib/miniscript/parser";
import { compileDescriptor } from "@/lib/miniscript/compile";
import { compileStages, defaultStages, inferNesting, inferStages, isDerivedAlias, type MaxOlder, type Nesting, type Stage } from "@/lib/miniscript/stages";
import { materializeWalletPolicy, parseScriptwerkBundle, parseWalletPolicy } from "@/lib/miniscript/bip388";
import {
  assertImportableText,
  classifyImportedPolicy,
  isTaprootDescriptor,
  inferReuse,
  isPolicyMode,
  policyIsFrozen,
  sourceFromParse,
  type PolicyMode,
} from "@/lib/miniscript/policy-mode";
import type { PolicySnapshot } from "@/lib/policy-library";
import { inferSavedOutputKind, inferSavedTaprootKeys, policySig } from "@/lib/policy-library";
import { isLocale, localizeMessage, t, type Locale } from "@/lib/i18n";
import { isAmountUnit, type AmountUnit } from "@/lib/hw/address-check";
import { useBitcoind } from "@/store/bitcoind";
import { walletEditsBlocked } from "@/store/wallet-lock";
import {
  asStoredLabels,
  labelKey,
  storedFromRecords,
  mergeLabels,
  parseBip329,
  labelConflicts,
  type Bip329Type,
  type StoredLabel,
} from "@/lib/bip329";

type Snapshot = {
  keys: KeyEntry[];
  root: MsNode | null;
  stages: Stage[];
  selectedId: string | null;
  selectedStageId: string | null;
  network: "mainnet";
  reuseKeys: boolean;
  nesting: Nesting;
  mode: StudioMode;
  outputKind: OutputKind;
  taprootKeys: "pkh" | "multi_a";
  maxOlder: MaxOlder;
  policyMode: PolicyMode;
  originalDescriptor: string;
  liftWarning: string;
};

function snapOf(s: Snapshot): Snapshot {
  return {
    keys: s.keys,
    root: s.root,
    stages: s.stages,
    selectedId: s.selectedId,
    selectedStageId: s.selectedStageId,
    network: s.network,
    reuseKeys: s.reuseKeys,
    nesting: s.nesting,
    mode: s.mode,
    outputKind: s.outputKind,
    taprootKeys: s.taprootKeys,
    maxOlder: s.maxOlder,
    policyMode: s.policyMode,
    originalDescriptor: s.originalDescriptor,
    liftWarning: s.liftWarning,
  };
}

const HISTORY = 40;

export type StudioMode = "easy" | "expert";
export type OutputKind = "segwit" | "taproot";

export function isOutputKind(v: unknown): v is OutputKind {
  return v === "segwit" || v === "taproot";
}

function looksExpert(s: {
  reuseKeys: boolean;
  nesting: Nesting;
  stages: Stage[];
  maxOlder?: MaxOlder;
  taprootKeys?: "pkh" | "multi_a";
}): boolean {
  return (
    s.reuseKeys ||
    s.nesting === "early" ||
    s.maxOlder === 65535 ||
    s.taprootKeys === "pkh" ||
    s.stages.some((st) => st.hash || st.andv || st.sorted || (st.required?.length ?? 0) > 0 || st.delay >= 65535)
  );
}

function easyStages(stages: Stage[]): Stage[] {
  return stages.map((s) => ({
    ...s,
    hash: false,
    andv: false,
    sorted: false,
    delay: s.lock === "after" ? s.delay : Math.min(s.delay, 65534),
  }));
}

function pkhFallbackStages(stages: Stage[], pkh: boolean): Stage[] {
  return stages.map((s) => ({
    ...s,
    hash: pkh,
    sorted: pkh ? false : s.sorted,
    andv: pkh ? false : s.andv,
  }));
}

function inferSegwitPkh(stages: Stage[]): "pkh" | "multi_a" {
  return stages.some((s) => s.hash) ? "pkh" : "multi_a";
}

interface StudioState {
  keys: KeyEntry[];
  root: MsNode | null;
  stages: Stage[];
  selectedId: string | null;
  selectedStageId: string | null;
  network: "mainnet";
  reuseKeys: boolean;
  nesting: Nesting;
  mode: StudioMode;
  outputKind: OutputKind;
  taprootKeys: "pkh" | "multi_a";
  maxOlder: MaxOlder;
  policyMode: PolicyMode;
  originalDescriptor: string;
  liftWarning: string;
  locale: Locale;
  amountUnit: AmountUnit;
  policyName: string;
  savedId: string | null;
  cleanSig: string;
  labels: Record<string, StoredLabel>;
  importError: string | null;
  past: Snapshot[];
  future: Snapshot[];
  setReuseKeys: (v: boolean) => void;
  setNesting: (v: Nesting) => void;
  setMode: (mode: StudioMode) => void;
  setOutputKind: (kind: OutputKind) => void;
  setTaprootKeys: (keys: "pkh" | "multi_a") => void;
  setPkhFallback: (on: boolean) => void;
  setMaxOlder: (n: MaxOlder) => void;
  setLocale: (locale: Locale) => void;
  setAmountUnit: (unit: AmountUnit) => void;
  setPolicyName: (name: string) => void;
  markSaved: (id: string) => void;
  setLabel: (type: Bip329Type, ref: string, label: string) => void;
  importBip329: (
    text: string,
    labelsMode?: "overwrite" | "keep",
  ) => { ok: true; n: number } | { ok: false; error: string } | { ok: "confirm"; names: string[] };
  loadSnapshot: (snap: PolicySnapshot, meta?: { id?: string; checksum?: string }) => void;
  select: (id: string | null) => void;
  selectStage: (id: string | null) => void;
  undo: () => void;
  redo: () => void;
  setRoot: (node: MsNode | null) => void;
  setStages: (stages: Stage[]) => void;
  applyOperator: (opId: string, params: BuildParams) => void;
  wrapSelected: (wrap: WrapCode) => void;
  unwrapSelected: () => void;
  deleteSelected: () => void;
  patchNode: (id: string, patch: Record<string, unknown>) => void;
  addKey: () => void;
  placeLibraryKey: (entry: KeyEntry, slotId?: string | null) => string;
  shiftKeySlots: (fromName: string, toName: string) => void;
  clearKeySlot: (slotName: string) => void;
  updateKey: (id: string, patch: Partial<KeyEntry>) => void;
  removeKey: (id: string) => void;
  removeUnusedKeys: () => number;
  removeChild: (keyId: string, childId: string) => void;
  importText: (text: string, labelsMode?: "overwrite" | "keep") => void;
  importKeysText: (text: string) => void;
  importKeyText: (id: string, text: string) => string | null;
  importChildText: (id: string, text: string, opts?: { fallbackPath?: string; alias?: string }) => string | null;
  rebuildAsStages: () => void;
  reset: () => void;
}

function adoptImportedTree(node: MsNode, keys: KeyEntry[], opts?: { preserveGroups?: boolean }) {
  const grouped = opts?.preserveGroups
    ? { keys: keys.map(normalizeKeyEntry), rename: new Map<string, string>() }
    : groupKeysByFingerprint(keys);
  const renamed = grouped.rename.size
    ? mapKeyStrings(node, (tok) => grouped.rename.get(tok) ?? tok)
    : node;
  const stages = inferStages(renamed);
  const masters = stages.flatMap((s) => s.keys);
  const folded = masters.length ? collapseAliasKeys(grouped.keys, masters) : grouped.keys;
  const labeled = relabelKeysFromA(folded, stages, renamed);
  const tree = labeled.root ?? renamed;
  return {
    root: tree,
    nesting: inferNesting(tree),
    selectedId: tree.id,
    keys: labeled.keys,
    stages: labeled.stages,
    importError: null as string | null,
  };
}

function finishImportedPolicy(
  node: MsNode,
  keys: KeyEntry[],
  source: string,
  opts?: { preserveGroups?: boolean; reuseKeys?: boolean },
) {
  const adopted = adoptImportedTree(node, keys, { preserveGroups: opts?.preserveGroups });
  const classified = classifyImportedPolicy({
    root: adopted.root,
    stages: adopted.stages,
    keys: adopted.keys,
    source,
    reuseKeys: opts?.reuseKeys,
  });
  return {
    ...adopted,
    stages: classified.mode === "raw" ? [] : classified.stages,
    policyMode: classified.mode,
    originalDescriptor: classified.originalDescriptor,
    liftWarning: classified.liftWarning ?? "",
    reuseKeys: classified.reuseKeys,
    nesting: classified.nesting,
    outputKind:
      isTaprootDescriptor(classified.originalDescriptor || source) || isTaprootDescriptor(source)
        ? ("taproot" as const)
        : ("segwit" as const),
    taprootKeys: classified.taprootKeys,
    selectedStageId: null as string | null,
    savedId: null as string | null,
    cleanSig: "",
  };
}

function insertInto(root: MsNode | null, selectedId: string | null, next: MsNode): MsNode {
  if (!root) return next;
  if (!selectedId) return next;
  if (!findNode(root, selectedId)) return next;
  return mapNode(root, selectedId, () => next);
}

function unwrapOneAround(root: MsNode, targetId: string): MsNode {
  if (root.kind === "wrap" && (root.id === targetId || coreOf(root).id === targetId)) {
    return root.child;
  }
  switch (root.kind) {
    case "thresh":
      return { ...root, children: root.children.map((c) => unwrapOneAround(c, targetId)) };
    case "and_v":
    case "and_b":
    case "or_i":
    case "or_d":
    case "or_c":
    case "or_b":
      return {
        ...root,
        left: unwrapOneAround(root.left, targetId),
        right: unwrapOneAround(root.right, targetId),
      };
    case "andor":
      return {
        ...root,
        x: unwrapOneAround(root.x, targetId),
        y: unwrapOneAround(root.y, targetId),
        z: unwrapOneAround(root.z, targetId),
      };
    case "wrap":
      return { ...root, child: unwrapOneAround(root.child, targetId) };
    default:
      return root;
  }
}

function mergeKeyLists(current: KeyEntry[], incoming: KeyEntry[]): KeyEntry[] {
  const byName = new Map(current.map((k) => [k.name, k]));
  const out = [...current];
  for (const k of incoming) {
    const hit = byName.get(k.name);
    if (hit) {
      const i = out.findIndex((x) => x.id === hit.id);
      out[i] = {
        ...hit,
        fingerprint: k.fingerprint || hit.fingerprint,
        derivation: k.derivation || hit.derivation,
        xpub: k.xpub || hit.xpub,
        multipath: k.multipath || hit.multipath,
        childPath: k.childPath || hit.childPath,
        children: (k.children?.length ? k.children : hit.children) ?? [],
        note: k.note || hit.note,
      };
    } else {
      out.push(k);
      byName.set(k.name, k);
    }
  }
  return out;
}

function keysForStages(stages: Stage[], current: KeyEntry[]): KeyEntry[] {
  const names = orderMasterNames(stages, current);
  const masters = new Set(names);
  const byName = new Map(current.map((k) => [k.name, k]));
  const out: KeyEntry[] = [];
  for (const name of names) {
    const prev = byName.get(name);
    out.push(prev ? normalizeKeyEntry(prev) : emptyKey(name));
  }
  for (const k of current) {
    if (names.includes(k.name)) continue;
    if (isDerivedAlias(k.name, masters)) continue;
    if (k.xpub) out.push(normalizeKeyEntry(k));
  }
  return out;
}

function applyStageTree(
  stages: Stage[],
  current: KeyEntry[],
  _network: "mainnet",
  reuseKeys: boolean,
  nesting: Nesting = "late",
) {
  const { root } = compileStages(stages, reuseKeys, nesting);
  return {
    stages,
    root,
    keys: keysForStages(stages, current),
    selectedId: root.id,
    nesting,
    importError: null,
  };
}

function debounceStorage(inner: { getItem: (n: string) => string | null; setItem: (n: string, v: string) => void; removeItem: (n: string) => void }, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { name: string; value: string } | undefined;
  return {
    getItem: (name: string) => inner.getItem(name),
    setItem: (name: string, value: string) => {
      pending = { name, value };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (pending) inner.setItem(pending.name, pending.value);
        pending = undefined;
      }, ms);
    },
    removeItem: (name: string) => {
      if (timer) clearTimeout(timer);
      pending = undefined;
      inner.removeItem(name);
    },
  };
}

const memoryStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

export const useStudio = create<StudioState>()(
  persist(
    (set, get) => {
      const mutate = (patch: Partial<StudioState>) => {
        const cur = get();
        set({
          ...patch,
          past: [...cur.past, snapOf(cur)].slice(-HISTORY),
          future: [],
        });
      };
      const boot = applyStageTree(
        defaultStages(),
        [emptyKey("A"), emptyKey("B"), emptyKey("C")],
        "mainnet",
        false,
      );
      return {
      keys: boot.keys,
      root: boot.root,
      stages: boot.stages,
      selectedId: boot.selectedId,
      selectedStageId: null,
      network: "mainnet",
      reuseKeys: false,
      nesting: "late",
      mode: "easy",
      outputKind: "segwit",
      taprootKeys: "multi_a",
      maxOlder: 65534,
      policyMode: "stages",
      originalDescriptor: "",
      liftWarning: "",
      locale: "de",
      amountUnit: "auto",
      policyName: "",
      savedId: null,
      cleanSig: "",
      labels: {},
      importError: null,
      past: [],
      future: [],
      setReuseKeys: (reuseKeys) => {
        const cur = get();
        if (policyIsFrozen(cur.policyMode) || walletEditsBlocked()) return;
        const { stages, keys, nesting, network } = cur;
        if (stages.length) {
          mutate({ reuseKeys, ...applyStageTree(stages, keys, network, reuseKeys, nesting) });
          return;
        }
        mutate({ reuseKeys });
      },
      setNesting: (nesting) => {
        const cur = get();
        if (policyIsFrozen(cur.policyMode) || walletEditsBlocked()) return;
        const { stages, keys, network, reuseKeys } = cur;
        if (stages.length) {
          mutate(applyStageTree(stages, keys, network, reuseKeys, nesting));
          return;
        }
        mutate({ nesting });
      },
      setOutputKind: (outputKind) => {
        if (!isOutputKind(outputKind)) return;
        const cur = get();
        if (walletEditsBlocked()) return;
        if (!policyIsFrozen(cur.policyMode)) {
          const pkh = cur.taprootKeys === "pkh" || cur.stages.some((s) => s.hash);
          const taprootKeys = pkh ? "pkh" : "multi_a";
          const stages = pkhFallbackStages(cur.stages, pkh).map((s) => ({ ...s, sorted: false, andv: false }));
          mutate({
            outputKind,
            taprootKeys,
            ...(stages.length
              ? applyStageTree(stages, cur.keys, cur.network, cur.reuseKeys, cur.nesting)
              : { stages }),
          });
          return;
        }
        mutate({ outputKind });
      },
      setTaprootKeys: (taprootKeys) => {
        if (taprootKeys !== "pkh" && taprootKeys !== "multi_a") return;
        get().setPkhFallback(taprootKeys === "pkh");
      },
      setPkhFallback: (on) => {
        const cur = get();
        if (walletEditsBlocked()) return;
        const taprootKeys = on ? "pkh" : "multi_a";
        if (policyIsFrozen(cur.policyMode)) {
          mutate({ taprootKeys });
          return;
        }
        const stages = pkhFallbackStages(cur.stages, on);
        mutate({
          taprootKeys,
          ...(stages.length
            ? applyStageTree(stages, cur.keys, cur.network, cur.reuseKeys, cur.nesting)
            : { stages }),
        });
      },
      setMode: (mode) => {
        if (mode === "expert") {
          mutate({ mode });
          return;
        }
        const cur = get();
        if (cur.mode === "easy") return;
        if (walletEditsBlocked()) {
          mutate({ mode: "easy" });
          return;
        }
        if (policyIsFrozen(cur.policyMode)) {
          mutate({ mode: "easy", reuseKeys: cur.reuseKeys, nesting: cur.nesting, maxOlder: cur.maxOlder });
          return;
        }
        const { stages, keys, network } = cur;
        if (stages.length) {
          mutate({
            mode: "easy",
            reuseKeys: false,
            maxOlder: 65534,
            taprootKeys: "multi_a",
            ...applyStageTree(easyStages(stages), keys, network, false, "late"),
          });
          return;
        }
        mutate({ mode: "easy", reuseKeys: false, nesting: "late", maxOlder: 65534, taprootKeys: "multi_a" });
      },
      setMaxOlder: (n) => {
        const maxOlder = n === 65535 ? 65535 : 65534;
        const cur = get();
        if (policyIsFrozen(cur.policyMode) || walletEditsBlocked()) return;
        const { stages, keys, network, reuseKeys, nesting } = cur;
        const next = stages.map((s) =>
          s.lock === "after" ? s : { ...s, delay: Math.min(s.delay, maxOlder) },
        );
        if (stages.length) {
          mutate({ maxOlder, ...applyStageTree(next, keys, network, reuseKeys, nesting) });
          return;
        }
        mutate({ maxOlder });
      },
      setLocale: (locale) => set({ locale: isLocale(locale) ? locale : "de" }),
      setAmountUnit: (unit) => set({ amountUnit: isAmountUnit(unit) ? unit : "auto" }),
      setPolicyName: (name) => set({ policyName: name.slice(0, 80) }),
      markSaved: (id) => {
        const trimmed = id.trim();
        if (!trimmed) return;
        set({ savedId: trimmed, cleanSig: policySig(get()) });
      },
      setLabel: (type, ref, label) => {
        const key = labelKey(type, ref);
        const labels = { ...get().labels };
        const trimmed = label.trim();
        if (!trimmed) {
          delete labels[key];
        } else {
          const prev = labels[key];
          labels[key] = {
            type,
            ref: key.slice(type.length + 1),
            label: trimmed,
            origin: prev?.origin,
            spendable: prev?.spendable,
          };
        }
        set({ labels });
      },
      importBip329: (text, labelsMode) => {
        const parsed = parseBip329(text);
        const incoming = storedFromRecords(parsed.records);
        const n = Object.keys(incoming).length;
        if (!n) return { ok: false as const, error: "wallet.bip329Empty" };
        const conflicts = labelConflicts(get().labels, incoming);
        if (conflicts.length && !labelsMode) {
          return {
            ok: "confirm" as const,
            names: conflicts.map((c) => c.current || c.incoming).filter(Boolean).slice(0, 8),
          };
        }
        set({ labels: mergeLabels(get().labels, incoming, labelsMode ?? "overwrite") });
        return { ok: true as const, n };
      },
      loadSnapshot: (snap, meta) => {
        const policyMode = isPolicyMode(snap.policyMode) ? snap.policyMode : "stages";
        const savedId = meta?.id?.trim() || null;
        const outputKind = inferSavedOutputKind(snap, meta?.checksum);
        const savedStages = policyMode === "raw" ? [] : (snap.stages ?? []);
        const taprootKeys =
          outputKind === "taproot"
            ? inferSavedTaprootKeys(snap, meta?.checksum)
            : inferSegwitPkh(savedStages);
        const stages =
          outputKind === "taproot"
            ? savedStages.map((s) => ({
                ...s,
                hash: taprootKeys === "pkh",
                sorted: false,
                andv: false,
              }))
            : savedStages;
        mutate({
          keys: (snap.keys ?? []).map(normalizeKeyEntry),
          root: snap.root,
          stages,
          network: "mainnet",
          reuseKeys: Boolean(snap.reuseKeys),
          nesting: snap.nesting === "early" ? "early" : "late",
          mode: snap.mode === "expert" ? "expert" : "easy",
          outputKind,
          taprootKeys,
          maxOlder: snap.maxOlder === 65535 ? 65535 : 65534,
          policyName: (snap.policyName || "").slice(0, 80),
          policyMode,
          originalDescriptor: policyIsFrozen(policyMode) ? (snap.originalDescriptor ?? "") : "",
          liftWarning: policyIsFrozen(policyMode) ? (snap.liftWarning ?? "") : "",
          selectedId: snap.root?.id ?? null,
          selectedStageId: null,
          importError: null,
          savedId,
        });
        set({ cleanSig: savedId ? policySig(get()) : "" });
        useBitcoind.getState().setLastWatch(null);
      },
      select: (selectedId) => set({ selectedId, selectedStageId: null }),
      selectStage: (id) =>
        set({
          selectedStageId: get().selectedStageId === id ? null : id,
          selectedId: get().selectedStageId === id ? get().selectedId : null,
        }),
      undo: () => {
        if (walletEditsBlocked()) return;
        const cur = get();
        if (!cur.past.length) return;
        const prev = cur.past[cur.past.length - 1]!;
        set({
          ...prev,
          past: cur.past.slice(0, -1),
          future: [...cur.future, snapOf(cur)],
          importError: null,
        });
      },
      redo: () => {
        if (walletEditsBlocked()) return;
        const cur = get();
        if (!cur.future.length) return;
        const next = cur.future[cur.future.length - 1]!;
        set({
          ...next,
          future: cur.future.slice(0, -1),
          past: [...cur.past, snapOf(cur)],
          importError: null,
        });
      },
      setRoot: (root) => {
        if (policyIsFrozen(get().policyMode) || walletEditsBlocked()) return;
        mutate({ root, selectedId: root?.id ?? null });
      },
      setStages: (stages) => {
        const cur = get();
        if (policyIsFrozen(cur.policyMode) || walletEditsBlocked()) return;
        const next = applyStageTree(stages, cur.keys, cur.network, cur.reuseKeys, cur.nesting);
        mutate({
          ...next,
          selectedId: cur.selectedStageId ? null : (next.root?.id ?? null),
          selectedStageId: cur.selectedStageId,
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      applyOperator: (opId, params) => {
        if (policyIsFrozen(get().policyMode) || walletEditsBlocked()) return;
        const node = buildOperator(opId, params);
        const { root, selectedId } = get();
        mutate({
          root: insertInto(root, selectedId, node),
          selectedId: node.id,
          importError: null,
          stages: [],
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      wrapSelected: (wrap) => {
        const { root, selectedId, policyMode } = get();
        if (policyIsFrozen(policyMode) || walletEditsBlocked()) return;
        if (!root || !selectedId) return;
        const target = findNode(root, selectedId);
        if (!target) return;
        const wrapped = wrapNode(target, wrap);
        mutate({
          root: mapNode(root, selectedId, () => wrapped),
          selectedId: wrapped.id,
          stages: [],
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      unwrapSelected: () => {
        const { root, selectedId, policyMode } = get();
        if (policyIsFrozen(policyMode) || walletEditsBlocked()) return;
        if (!root || !selectedId) return;
        const target = findNode(root, selectedId);
        if (!target) return;
        if (target.kind === "wrap") {
          mutate({
            root: mapNode(root, selectedId, () => target.child),
            selectedId: target.child.id,
            stages: [],
            policyMode: "stages",
            originalDescriptor: "",
            liftWarning: "",
          });
          return;
        }
        mutate({
          root: unwrapOneAround(root, selectedId),
          stages: [],
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      deleteSelected: () => {
        const { root, selectedId, policyMode } = get();
        if (policyIsFrozen(policyMode) || walletEditsBlocked()) return;
        if (!root || !selectedId) return;
        if (root.id === selectedId) {
          mutate({
            root: null,
            selectedId: null,
            stages: [],
            policyMode: "stages",
            originalDescriptor: "",
            liftWarning: "",
          });
          return;
        }
        const nextHole = hole();
        mutate({
          root: mapNode(root, selectedId, () => nextHole),
          selectedId: nextHole.id,
          stages: [],
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      patchNode: (id, patch) => {
        const { root, policyMode } = get();
        if (policyIsFrozen(policyMode) || walletEditsBlocked() || !root) return;
        mutate({
          root: mapNode(root, id, (n) => ({ ...n, ...patch }) as MsNode),
          stages: [],
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
        });
      },
      addKey: () => {
        if (walletEditsBlocked()) return;
        const names = get().keys.map((k) => k.name);
        mutate({ keys: [...get().keys, emptyKey(nextKeyName(names), get().network)] });
      },
      placeLibraryKey: (entry, slotId) => {
        if (walletEditsBlocked()) {
          const keys = get().keys.map(normalizeKeyEntry);
          const slot = slotId ? keys.find((k) => k.id === slotId) : keys.find((k) => !k.xpub.trim());
          return slot?.name ?? "A";
        }
        const keys = get().keys.map(normalizeKeyEntry);
        const filled = normalizeKeyEntry(entry);
        if (slotId) {
          const slot = keys.find((k) => k.id === slotId);
          if (slot) {
            mutate({
              keys: keys.map((k) =>
                k.id === slotId
                  ? {
                      ...k,
                      fingerprint: filled.fingerprint,
                      derivation: filled.derivation || k.derivation,
                      xpub: filled.xpub,
                      multipath: filled.multipath || k.multipath,
                      childPath: filled.childPath || k.childPath,
                      children: filled.children,
                      note: filled.note || k.note,
                    }
                  : k,
              ),
            });
            return slot.name;
          }
        }
        const empty = keys.find((k) => !k.xpub.trim());
        if (empty) {
          mutate({
            keys: keys.map((k) =>
              k.id === empty.id
                ? {
                    ...k,
                    fingerprint: filled.fingerprint,
                    derivation: filled.derivation || k.derivation,
                    xpub: filled.xpub,
                    multipath: filled.multipath || k.multipath,
                    childPath: filled.childPath || k.childPath,
                    children: filled.children,
                    note: filled.note || k.note,
                  }
                : k,
            ),
          });
          return empty.name;
        }
        const name = nextKeyName(keys.map((k) => k.name));
        const created = { ...emptyKey(name, get().network), ...filled, id: emptyKey(name).id, name };
        mutate({ keys: [...keys, created] });
        return name;
      },
      shiftKeySlots: (fromName, toName) => {
        if (walletEditsBlocked()) return;
        if (!fromName || !toName || fromName === toName) return;
        const stages = get().stages;
        const masters = new Set(stages.flatMap((s) => s.keys));
        const pool = get()
          .keys.map(normalizeKeyEntry)
          .filter((k) => !stages.length || !isDerivedAlias(k.name, masters));
        const ordered = sortKeyEntries(pool, stages);
        if (!ordered.some((k) => k.name === fromName) || !ordered.some((k) => k.name === toName)) return;
        const shifted = shiftSlotMaterials(ordered, fromName, toName);
        const byId = new Map(shifted.map((k) => [k.id, k]));
        mutate({ keys: get().keys.map((k) => byId.get(k.id) ?? k) });
      },
      clearKeySlot: (slotName) => {
        if (walletEditsBlocked()) return;
        const slot = get().keys.find((k) => k.name === slotName);
        if (!slot?.xpub.trim()) return;
        mutate({ keys: clearNamedSlot(get().keys, slotName) });
      },
      updateKey: (id, patch) => {
        if (walletEditsBlocked()) {
          const keys = Object.keys(patch);
          if (!keys.every((k) => k === "note")) return;
        }
        mutate({ keys: get().keys.map((k) => (k.id === id ? { ...k, ...patch } : k)) });
      },
      removeKey: (id) => {
        if (walletEditsBlocked()) return;
        const { keys, stages, reuseKeys, nesting, policyMode } = get();
        const removed = keys.find((k) => k.id === id);
        const nextKeys = keys.filter((k) => k.id !== id);
        if (!removed || !stages.length || policyIsFrozen(policyMode)) {
          mutate({ keys: nextKeys });
          return;
        }
        const nextStages = stages
          .map((s) => {
            const names = s.keys.filter((n) => n !== removed.name);
            return { ...s, keys: names, k: Math.min(s.k, Math.max(names.length, 1)) };
          })
          .filter((s) => s.keys.length);
        mutate(
          applyStageTree(
            nextStages.length ? nextStages : defaultStages(),
            nextKeys,
            get().network,
            reuseKeys,
            nesting,
          ),
        );
      },
      removeUnusedKeys: () => {
        if (walletEditsBlocked()) return 0;
        const { keys, stages } = get();
        const used = new Set(stages.flatMap((s) => s.keys));
        const next = keys.filter((k) => used.has(k.name) || isDerivedAlias(k.name, used));
        const dropped = keys.length - next.length;
        if (!dropped) return 0;
        mutate({ keys: next });
        return dropped;
      },
      removeChild: (keyId, childId) => {
        if (walletEditsBlocked()) return;
        mutate({
          keys: get().keys.map((k) => {
            if (k.id !== keyId) return k;
            const cur = normalizeKeyEntry(k);
            return { ...cur, children: cur.children.filter((c) => c.id !== childId) };
          }),
        });
      },
      importText: (text, labelsMode) => {
        const dropCoins = () => useBitcoind.getState().setLastWatch(null);
        const blocked = assertImportableText(text);
        if (blocked) {
          set({ importError: t(get().locale, blocked) });
          return;
        }
        const fail = (e: unknown) => {
          const msg = e instanceof Error ? e.message : "import.fail";
          set({ importError: localizeMessage(get().locale, msg) || t(get().locale, "import.fail") });
        };
        const bundle = parseScriptwerkBundle(text);
        if (bundle) {
          try {
            const src = bundle.descriptor || bundle.miniscript;
            const parsed = parseAny(src);
            const extracted = extractKeysFromTree(parsed.node, flattenKeysForLookup(bundle.keys));
            const byXpub = new Map(
              flattenKeysForLookup(bundle.keys)
                .filter((k) => k.xpub)
                .map((k) => [k.xpub.match(/(?:xpub|tpub|ypub|zpub|vpub|Ypub|Zpub|Vpub)[1-9A-HJ-NP-Za-km-z]+/)?.[0] ?? k.xpub, k]),
            );
            const byName = new Map(flattenKeysForLookup(bundle.keys).map((k) => [k.name, k]));
            const keys = applyKeyNames(
              extracted.keys.map((k) => {
                const xid = k.xpub.match(/(?:xpub|tpub|ypub|zpub|vpub|Ypub|Zpub|Vpub)[1-9A-HJ-NP-Za-km-z]+/)?.[0] ?? k.xpub;
                const hit = (xid ? byXpub.get(xid) : undefined) ?? byName.get(k.name);
                if (!hit) return k;
                return {
                  ...k,
                  note: hit.note || k.note,
                  children: hit.children.length ? hit.children : k.children,
                  fingerprint: k.fingerprint || hit.fingerprint,
                  derivation: k.derivation || hit.derivation,
                  xpub: k.xpub || hit.xpub,
                };
              }),
              bundle.keys,
            );
            if (isPolicyMode(bundle.policyMode) && policyIsFrozen(bundle.policyMode)) {
              const adopted = adoptImportedTree(extracted.node, keys, { preserveGroups: true });
              mutate({
                ...adopted,
                stages: bundle.policyMode === "raw" ? [] : adopted.stages,
                policyMode: bundle.policyMode,
                originalDescriptor: bundle.originalDescriptor || sourceFromParse(parsed),
                liftWarning: bundle.liftWarning || "",
                reuseKeys: bundle.reuseKeys ?? get().reuseKeys,
                outputKind:
                  bundle.outputKind === "taproot" ||
                  isTaprootDescriptor(bundle.originalDescriptor || bundle.descriptor || sourceFromParse(parsed))
                    ? "taproot"
                    : "segwit",
                savedId: null,
                cleanSig: "",
                ...(bundle.labels
                  ? { labels: mergeLabels(get().labels, bundle.labels, labelsMode ?? "overwrite") }
                  : {}),
              });
              dropCoins();
              return;
            }
            mutate({
              ...finishImportedPolicy(extracted.node, keys, bundle.descriptor || sourceFromParse(parsed), {
                preserveGroups: true,
                reuseKeys: bundle.reuseKeys,
              }),
              ...(bundle.labels
                ? { labels: mergeLabels(get().labels, bundle.labels, labelsMode ?? "overwrite") }
                : {}),
            });
            dropCoins();
          } catch (e) {
            fail(e);
          }
          return;
        }
        const peeled = peelKeysFromText(text);
        const wallet = parseWalletPolicy(peeled.body);
        if (wallet) {
          try {
            const extracted = materializeWalletPolicy(wallet, [...get().keys, ...peeled.keys]);
            const keys = applyKeyNames(extracted.keys, peeled.keys);
            const reuse = inferReuse(inferStages(extracted.node));
            const taproot = /^tr\(/i.test(wallet.template.replace(/\s+/g, ""));
            const compiled = compileDescriptor(
              extracted.node,
              keys,
              reuse,
              taproot ? "taproot" : "segwit",
              /\b(?:sorted)?multi_a\(/.test(wallet.template) ? "multi_a" : "pkh",
            );
            mutate(
              finishImportedPolicy(
                extracted.node,
                keys,
                compiled.ok ? compiled.descriptor : wallet.template || peeled.body,
                { reuseKeys: reuse },
              ),
            );
            dropCoins();
          } catch (e) {
            fail(e);
          }
          return;
        }
        const keyList = parseKeyList(peeled.body) ?? (peeled.keys.length ? peeled.keys : null);
        if (keyList) {
          if (walletEditsBlocked()) {
            set({ importError: t(get().locale, "lock.blocked") });
            return;
          }
          mutate({ keys: mergeKeyLists(get().keys, keyList), importError: null });
          dropCoins();
          return;
        }
        try {
          const parsed = parseAny(peeled.body);
          const extracted = extractKeysFromTree(parsed.node, [...get().keys, ...peeled.keys]);
          mutate(
            finishImportedPolicy(
              extracted.node,
              applyKeyNames(extracted.keys, peeled.keys),
              sourceFromParse(parsed),
            ),
          );
          dropCoins();
        } catch (e) {
          fail(e);
        }
      },
      importKeysText: (text) => {
        if (walletEditsBlocked()) {
          set({ importError: t(get().locale, "lock.blocked") });
          return;
        }
        const keyList = parseKeyList(text);
        if (!keyList) {
          set({ importError: t(get().locale, "import.noXpubs") });
          return;
        }
        const warn = keyList.map((k) => pathOutputWarning(k.derivation, get().outputKind)).find(Boolean);
        mutate({ keys: mergeKeyLists(get().keys, keyList), importError: warn ? t(get().locale, warn) : null });
      },
      importKeyText: (id, text) => {
        if (walletEditsBlocked()) return t(get().locale, "lock.blocked");
        const target = get().keys.find((k) => k.id === id);
        if (!target) return t(get().locale, "err.noKey");
        const bundle = parseScriptwerkBundle(text);
        if (bundle) {
          const hit =
            bundle.keys.find((k) => k.name === target.name) ??
            bundle.keys.find((k) => k.xpub && target.xpub && k.xpub === target.xpub) ??
            bundle.keys.find(
              (k) =>
                k.fingerprint &&
                target.fingerprint &&
                k.fingerprint.toLowerCase() === target.fingerprint.toLowerCase(),
            ) ??
            bundle.keys.find((k) => k.xpub) ??
            bundle.keys[0];
          if (!hit) return t(get().locale, "err.noXpub");
          const origin = hit.xpub.includes("[")
            ? hit.xpub
            : `[${hit.fingerprint || "00000000"}/${(hit.derivation || "").replace(/^m\//, "")}]${hit.xpub}`;
          const result = applyKeyMaterial(target, origin);
          if (!result.ok) return localizeMessage(get().locale, result.error);
          mutate({
            keys: get().keys.map((k) =>
              k.id === id
                ? {
                    ...result.key,
                    note: hit.note || result.key.note,
                    children: hit.children.length ? hit.children : result.key.children,
                  }
                : k,
            ),
            importError: null,
          });
          return null;
        }
        const peeled = peelKeysFromText(text);
        const list = parseKeyList(text) ?? (peeled.keys.length ? peeled.keys : null);
        if (list?.length) {
          const hit =
            list.find((k) => k.name === target.name) ??
            list.find((k) => k.xpub && target.xpub && k.xpub === target.xpub) ??
            list.find(
              (k) =>
                k.fingerprint &&
                target.fingerprint &&
                k.fingerprint.toLowerCase() === target.fingerprint.toLowerCase(),
            ) ??
            list[0]!;
          const origin = hit.xpub.includes("[")
            ? hit.xpub
            : `[${hit.fingerprint || "00000000"}/${(hit.derivation || "").replace(/^m\//, "")}]${hit.xpub}`;
          const result = applyKeyMaterial(target, origin);
          if (!result.ok) return localizeMessage(get().locale, result.error);
          mutate({
            keys: get().keys.map((k) =>
              k.id === id ? { ...result.key, note: hit.note || result.key.note } : k,
            ),
            importError: null,
          });
          return null;
        }
        const wallet = parseWalletPolicy(text);
        if (wallet?.keys.length) {
          const hit =
            wallet.keys.find((k) => k.name === target.name) ??
            wallet.keys.find((k) => k.label && sanitizeKeyNote(k.label) === target.note) ??
            wallet.keys.find((k) => k.xpub && target.xpub && k.xpub === target.xpub) ??
            wallet.keys[0]!;
          const origin = hit.origin || hit.xpub;
          const result = applyKeyMaterial(target, origin);
          if (!result.ok) return localizeMessage(get().locale, result.error);
          const note =
            hit.label && !/^[A-Z]$|^K\d+$/.test(hit.label) ? hit.label : result.key.note;
          mutate({
            keys: get().keys.map((k) => (k.id === id ? { ...result.key, note } : k)),
            importError: null,
          });
          return null;
        }
        const result = applyKeyMaterial(target, text);
        if (!result.ok) return localizeMessage(get().locale, result.error);
        const warn = pathOutputWarning(result.key.derivation, get().outputKind);
        mutate({
          keys: get().keys.map((k) => (k.id === id ? result.key : k)),
          importError: warn ? t(get().locale, warn) : null,
        });
        return warn ? t(get().locale, warn) : null;
      },
      importChildText: (id, text, opts) => {
        if (walletEditsBlocked()) return t(get().locale, "lock.blocked");
        const target = get().keys.find((k) => k.id === id);
        if (!target) return t(get().locale, "err.noKey");
        const parsed = parseChildKey(normalizeKeyEntry(target), text, opts);
        if (!parsed.ok) return localizeMessage(get().locale, parsed.error);
        if (target.children?.some((c) => c.path === parsed.child.path)) {
          return t(get().locale, "err.dupChild");
        }
        mutate({
          keys: get().keys.map((k) =>
            k.id === id
              ? normalizeKeyEntry({ ...k, children: [...(k.children ?? []), parsed.child] })
              : k,
          ),
        });
        return null;
      },
      reset: () =>
        mutate({
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
          policyName: "",
          savedId: null,
          cleanSig: "",
          taprootKeys: "multi_a",
          ...applyStageTree(defaultStages(), [], get().network, get().reuseKeys, get().nesting),
        }),
      rebuildAsStages: () => {
        const cur = get();
        if (walletEditsBlocked()) return;
        if (!policyIsFrozen(cur.policyMode)) return;
        const stages = cur.stages.length ? cur.stages : inferStages(cur.root);
        const next = stages.length ? stages : defaultStages();
        mutate({
          policyMode: "stages",
          originalDescriptor: "",
          liftWarning: "",
          ...applyStageTree(next, cur.keys, cur.network, cur.reuseKeys, cur.nesting),
        });
      },
    };
    },
    {
      name: "scriptwerk-studio-v3",
      storage: createJSONStorage(() => {
        try {
          if (typeof window === "undefined") return memoryStorage;
          return debounceStorage(localStorage, 400);
        } catch {
          return memoryStorage;
        }
      }),
      partialize: (s) => ({
        keys: s.keys,
        root: s.root,
        stages: s.stages,
        network: s.network,
        reuseKeys: s.reuseKeys,
        nesting: s.nesting,
        mode: s.mode,
        maxOlder: s.maxOlder,
        locale: s.locale,
        amountUnit: s.amountUnit,
        policyName: s.policyName,
        savedId: s.savedId,
        cleanSig: s.cleanSig,
        labels: s.labels,
        policyMode: s.policyMode,
        originalDescriptor: s.originalDescriptor,
        liftWarning: s.liftWarning,
        outputKind: s.outputKind,
        taprootKeys: s.taprootKeys,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<StudioState>;
        const next = { ...current, ...p };
        if (p.mode !== "easy" && p.mode !== "expert") {
          next.mode = looksExpert(next) ? "expert" : "easy";
        }
        if (p.maxOlder !== 65534 && p.maxOlder !== 65535) {
          next.maxOlder = next.stages.some((st) => st.delay >= 65535) ? 65535 : 65534;
        }
        if (typeof next.policyName !== "string") next.policyName = "";
        next.savedId = typeof next.savedId === "string" && next.savedId ? next.savedId : null;
        next.cleanSig = typeof next.cleanSig === "string" ? next.cleanSig : "";
        next.labels = asStoredLabels(next.labels);
        if (!isAmountUnit(next.amountUnit)) next.amountUnit = "auto";
        next.policyMode = isPolicyMode(next.policyMode) ? next.policyMode : "stages";
        if (!policyIsFrozen(next.policyMode)) {
          next.originalDescriptor = "";
          next.liftWarning = "";
        } else {
          next.originalDescriptor = next.originalDescriptor ?? "";
          next.liftWarning = next.liftWarning ?? "";
        }
        next.outputKind = inferSavedOutputKind({
          outputKind: isOutputKind(p.outputKind) ? p.outputKind : undefined,
          originalDescriptor: next.originalDescriptor,
          root: next.root,
          keys: next.keys,
          stages: next.stages,
          reuseKeys: next.reuseKeys,
          nesting: next.nesting,
        });
        if (next.outputKind === "segwit") {
          next.taprootKeys = inferSegwitPkh(next.stages);
        } else if (p.taprootKeys === "multi_a" || p.taprootKeys === "pkh") {
          next.taprootKeys = p.taprootKeys;
        } else if (p.outputKind || (p.stages && p.stages.length) || p.root) {
          next.taprootKeys = inferSavedTaprootKeys({
            originalDescriptor: next.originalDescriptor,
            root: next.root,
            keys: next.keys,
            stages: next.stages,
            reuseKeys: next.reuseKeys,
            nesting: next.nesting,
          });
        }
        next.network = "mainnet";
        return next;
      },
      skipHydration: true,
    },
  ),
);
