import {
  applyLibraryKeyToSlot,
  findLibraryKey,
  upsertKeyEntries,
  type GlobalKey,
} from "./key-library.ts";
import { keyIsFilled, normalizeKeyEntry, type KeyChild, type KeyEntry } from "./miniscript/keys.ts";

/** Key material that moves between fixed slot letters. Slot `id` and `name` stay put. */
export type SlotMaterial = Pick<
  KeyEntry,
  "fingerprint" | "derivation" | "xpub" | "multipath" | "childPath" | "children" | "note"
>;

function cloneChildren(children: KeyChild[] | undefined): KeyChild[] {
  return (children ?? []).map((c) => ({ ...c }));
}

export function slotMaterial(entry: KeyEntry): SlotMaterial {
  const k = normalizeKeyEntry(entry);
  return {
    fingerprint: k.fingerprint,
    derivation: k.derivation,
    xpub: k.xpub,
    multipath: k.multipath,
    childPath: k.childPath,
    children: cloneChildren(k.children),
    note: k.note,
  };
}

export function applySlotMaterial(slot: KeyEntry, material: SlotMaterial): KeyEntry {
  return normalizeKeyEntry({
    ...slot,
    fingerprint: material.fingerprint,
    derivation: material.derivation,
    xpub: material.xpub,
    multipath: material.multipath,
    childPath: material.childPath,
    children: cloneChildren(material.children),
    note: material.note,
    id: slot.id,
    name: slot.name,
  });
}

/**
 * Move key material from `fromName` onto `toName`. Slot letters stay in order.
 * D onto A: D, A, B, C. A onto D: B, C, D, A. Empty slots shift like filled ones.
 */
export function shiftSlotMaterials(
  slots: readonly KeyEntry[],
  fromName: string,
  toName: string,
): KeyEntry[] {
  const ordered = slots.map(normalizeKeyEntry);
  const from = ordered.findIndex((s) => s.name === fromName);
  const to = ordered.findIndex((s) => s.name === toName);
  if (from < 0 || to < 0 || from === to) {
    return ordered.map((s) => applySlotMaterial(s, slotMaterial(s)));
  }
  const materials = ordered.map(slotMaterial);
  const [moved] = materials.splice(from, 1);
  materials.splice(to, 0, moved!);
  return ordered.map((slot, i) => applySlotMaterial(slot, materials[i]!));
}

export function assignLibraryKeyToNamedSlot(
  keys: readonly KeyEntry[],
  slotName: string,
  global: GlobalKey,
): KeyEntry[] {
  return keys.map((k) => (k.name === slotName ? applyLibraryKeyToSlot(normalizeKeyEntry(k), global) : normalizeKeyEntry(k)));
}

export function walletSlotsForLibraryKey(
  walletKeys: readonly KeyEntry[],
  global: GlobalKey,
): string[] {
  return walletKeys
    .filter((k) => keyIsFilled(k) && Boolean(findLibraryKey([global], k)))
    .map((k) => k.name);
}

export function isLibraryKeyUnused(walletKeys: readonly KeyEntry[], global: GlobalKey): boolean {
  return walletSlotsForLibraryKey(walletKeys, global).length === 0;
}

export function clearSlotMaterial(slot: KeyEntry): KeyEntry {
  return normalizeKeyEntry({
    ...slot,
    fingerprint: "",
    xpub: "",
    children: [],
    note: "",
    id: slot.id,
    name: slot.name,
  });
}

export function clearNamedSlot(keys: readonly KeyEntry[], slotName: string): KeyEntry[] {
  return keys.map((k) => (k.name === slotName ? clearSlotMaterial(normalizeKeyEntry(k)) : normalizeKeyEntry(k)));
}

/** Count UTXOs that belong to the active wallet. A scan for another checksum does not count. */
export function activeWalletUtxoCount(opts: {
  lastWatch?: { checksum?: string; unspents?: readonly unknown[] } | null;
  lastUtxo?: { checksum?: string; coins?: readonly unknown[] } | null;
  checksum?: string | null;
  usageHasUtxos?: boolean;
}): number {
  const checksum = (opts.checksum ?? "").trim().toLowerCase();
  const watch = opts.lastWatch;
  if (watch) {
    const watchSum = (watch.checksum ?? "").trim().toLowerCase();
    if (!checksum || !watchSum || watchSum === checksum) {
      const n = watch.unspents?.length ?? 0;
      if (n) return n;
    }
  }
  const utxo = opts.lastUtxo;
  if (utxo) {
    const utxoSum = (utxo.checksum ?? "").trim().toLowerCase();
    const watchSum = (watch?.checksum ?? "").trim().toLowerCase();
    const watchMismatch = Boolean(watch && checksum && watchSum && watchSum !== checksum);
    if (!watchMismatch && (!checksum || !utxoSum || utxoSum === checksum)) {
      const n = utxo.coins?.length ?? 0;
      if (n) return n;
    }
  }
  if (opts.usageHasUtxos) return 1;
  return 0;
}

export type UnassignSlotPlan =
  | {
      action: "clear";
      keys: KeyEntry[];
      library: GlobalKey[];
      slotName: string;
    }
  | {
      action: "rotate";
      keys: KeyEntry[];
      library: GlobalKey[];
      slotName: string;
      notice: "lib.unassignUtxo";
    }
  | {
      action: "noop";
      keys: KeyEntry[];
      library: GlobalKey[];
      slotName: string;
    };

/**
 * Drop a wallet slot onto the global library.
 * 0 UTXOs: keep the key in the library and clear the slot.
 * >0 UTXOs: leave the slot alone and ask for key rotation.
 */
export type LibraryMaterialEditPlan =
  | { action: "allow" }
  | { action: "rotate"; slotName: string; notice: "lock.migrateIn" };

/**
 * Changing xpub, fingerprint, derivation or children of a library key that sits
 * in a locked wallet would change that wallet descriptor. Point to key rotation.
 * Unused library keys stay editable while the current wallet is locked.
 */
export function planLibraryMaterialEdit(opts: {
  locked: boolean;
  usedSlots: readonly string[];
}): LibraryMaterialEditPlan {
  if (opts.locked && opts.usedSlots.length) {
    return { action: "rotate", slotName: opts.usedSlots[0]!, notice: "lock.migrateIn" };
  }
  return { action: "allow" };
}

export function planUnassignSlotToLibrary(opts: {
  keys: readonly KeyEntry[];
  library: readonly GlobalKey[];
  slotName: string;
  utxoCount: number;
  locked?: boolean;
  now?: number;
}): UnassignSlotPlan {
  const keys = opts.keys.map(normalizeKeyEntry);
  const library = opts.library.map((k) => ({ ...k, children: [...k.children], rotationHistory: [...k.rotationHistory] }));
  const slot = keys.find((k) => k.name === opts.slotName);
  if (!slot || !keyIsFilled(slot)) {
    return { action: "noop", keys, library, slotName: opts.slotName };
  }
  if (opts.locked || opts.utxoCount > 0) {
    return {
      action: "rotate",
      keys,
      library,
      slotName: opts.slotName,
      notice: "lib.unassignUtxo",
    };
  }
  const nextLibrary = upsertKeyEntries(library, [slot], opts.now);
  return {
    action: "clear",
    keys: clearNamedSlot(keys, opts.slotName),
    library: nextLibrary,
    slotName: opts.slotName,
  };
}
