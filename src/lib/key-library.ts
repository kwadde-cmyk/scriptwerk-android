import { collectKeys, type MsNode } from "./miniscript/ast.ts";
import {
  applyKeyMaterial,
  baseKeyName,
  emptyKey,
  formatFingerprint,
  normalizeKeyEntry,
  type KeyChild,
  type KeyEntry,
} from "./miniscript/keys.ts";
import type { SavedPolicy } from "./policy-library.ts";
import type { Stage } from "./miniscript/stages.ts";
import { uid } from "./utils.ts";

export const KEY_LIBRARY_STORAGE_KEY = "scriptwerk-key-library-v1";
export const KEY_LIBRARY_EXPORT_FORMAT = "scriptwerk-keys";

export type KeyStatus = "active" | "rotated" | "compromised" | "lost";
export type RotationReason = "routine" | "compromised" | "lost";

export type RotationHistoryEntry = {
  at: number;
  reason: RotationReason;
  status: KeyStatus;
  sourceWallet?: string;
  targetWallet?: string;
  replacedByKeyId?: string;
  replacedByFingerprint?: string;
};

export type GlobalKey = {
  id: string;
  label: string;
  note: string;
  fingerprint: string;
  derivation: string;
  xpub: string;
  multipath: string;
  childPath: string;
  children: KeyChild[];
  status: KeyStatus;
  statusReason?: string;
  statusChangedAt?: number;
  replacedByKeyId?: string;
  walletName?: string;
  rotationHistory: RotationHistoryEntry[];
  createdAt: number;
  updatedAt: number;
};

export type KeyLibraryFile = {
  format: typeof KEY_LIBRARY_EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  keys: GlobalKey[];
};

const XPUB_BODY = /(?:xpub|tpub|ypub|zpub|vpub|Ypub|Zpub|Vpub)[1-9A-HJ-NP-Za-km-z]+/;

export function isKeyStatus(v: unknown): v is KeyStatus {
  return v === "active" || v === "rotated" || v === "compromised" || v === "lost";
}

export function isRotationReason(v: unknown): v is RotationReason {
  return v === "routine" || v === "compromised" || v === "lost";
}

export function statusFromReason(reason: RotationReason): KeyStatus {
  if (reason === "compromised") return "compromised";
  if (reason === "lost") return "lost";
  return "rotated";
}

export function isRiskyStatus(status: KeyStatus | undefined): boolean {
  return status === "compromised" || status === "lost";
}

export function normalizeDerivation(path: string): string {
  return (path || "").replace(/h/gi, "'").replace(/^m\//, "").trim();
}

export function xpubBody(raw: string): string {
  const m = (raw || "").match(XPUB_BODY);
  return m ? m[0]! : (raw || "").trim();
}

export function hasRealMaterial(key: { xpub?: string } | null | undefined): boolean {
  return Boolean(xpubBody(key?.xpub ?? ""));
}

function childrenSignature(children: KeyChild[] | undefined): string {
  return (children ?? [])
    .map((c) => `${normalizeDerivation(c.path)}:${xpubBody(c.xpub)}`)
    .filter((s) => !s.endsWith(":"))
    .sort()
    .join(",");
}

/** Cryptographic identity: fingerprint + derivation + xpub, plus children when present. */
export function keyIdentity(key: {
  fingerprint?: string;
  derivation?: string;
  xpub?: string;
  children?: KeyChild[];
}): string {
  const fp = formatFingerprint(key.fingerprint ?? "");
  const der = normalizeDerivation(key.derivation ?? "");
  const xpub = xpubBody(key.xpub ?? "");
  const kids = childrenSignature(key.children);
  return kids ? `${fp}|${der}|${xpub}|${kids}` : `${fp}|${der}|${xpub}`;
}

export function primaryIdentity(key: {
  fingerprint?: string;
  derivation?: string;
  xpub?: string;
}): string {
  return `${formatFingerprint(key.fingerprint ?? "")}|${normalizeDerivation(key.derivation ?? "")}|${xpubBody(key.xpub ?? "")}`;
}

function cloneChildren(children: KeyChild[] | undefined): KeyChild[] {
  return (children ?? []).map((c) => ({
    id: c.id || uid("ck"),
    path: c.path ?? "",
    xpub: c.xpub ?? "",
    fingerprint: c.fingerprint ?? "",
    note: c.note ?? "",
  }));
}

function mergeChildren(a: KeyChild[], b: KeyChild[]): KeyChild[] {
  const out = cloneChildren(a);
  for (const child of b) {
    const xid = xpubBody(child.xpub);
    const hit = out.find(
      (c) =>
        (xid && xpubBody(c.xpub) === xid) ||
        (!xid && normalizeDerivation(c.path) === normalizeDerivation(child.path)),
    );
    if (hit) {
      if (!hit.xpub && child.xpub) hit.xpub = child.xpub;
      if (!hit.fingerprint && child.fingerprint) hit.fingerprint = child.fingerprint;
      if (!hit.note && child.note) hit.note = child.note;
      if (!hit.path && child.path) hit.path = child.path;
      continue;
    }
    if (!xid && !child.path.trim()) continue;
    out.push({
      id: child.id || uid("ck"),
      path: child.path ?? "",
      xpub: child.xpub ?? "",
      fingerprint: child.fingerprint ?? "",
      note: child.note ?? "",
    });
  }
  return out;
}

function pickLabel(...values: Array<string | undefined>): string {
  for (const v of values) {
    const s = (v ?? "").trim();
    if (s) return s;
  }
  return "";
}

export function emptyLibrary(): GlobalKey[] {
  return [];
}

export function fromKeyEntry(entry: KeyEntry, now = Date.now()): GlobalKey | null {
  const k = normalizeKeyEntry(entry);
  if (!hasRealMaterial(k)) return null;
  const label = pickLabel(k.note);
  return {
    id: uid("gk"),
    label,
    note: label,
    fingerprint: formatFingerprint(k.fingerprint),
    derivation: normalizeDerivation(k.derivation),
    xpub: xpubBody(k.xpub),
    multipath: k.multipath || "<0;1>",
    childPath: k.childPath || "<0;1>/*",
    children: cloneChildren(k.children).filter((c) => hasRealMaterial(c) || c.path.trim()),
    status: "active",
    rotationHistory: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function findLibraryKey(
  library: readonly GlobalKey[],
  probe: { fingerprint?: string; derivation?: string; xpub?: string; children?: KeyChild[]; id?: string },
): GlobalKey | undefined {
  if (probe.id) {
    const byId = library.find((k) => k.id === probe.id);
    if (byId) return byId;
  }
  if (!hasRealMaterial(probe)) return undefined;
  const primary = primaryIdentity(probe);
  const full = keyIdentity(probe);
  return (
    library.find((k) => keyIdentity(k) === full) ??
    library.find((k) => primaryIdentity(k) === primary)
  );
}

export function upsertKeyEntries(
  library: readonly GlobalKey[],
  entries: readonly KeyEntry[],
  now = Date.now(),
): GlobalKey[] {
  let next = library.map(cloneGlobalKey);
  for (const raw of entries) {
    const incoming = fromKeyEntry(raw, now);
    if (!incoming) continue;
    const hit = findLibraryKey(next, incoming);
    if (!hit) {
      next = [...next, incoming];
      continue;
    }
    next = next.map((k) => {
      if (k.id !== hit.id) return k;
      const label = pickLabel(incoming.label, k.label, incoming.note, k.note);
      return {
        ...k,
        label,
        note: label,
        fingerprint: incoming.fingerprint || k.fingerprint,
        derivation: incoming.derivation || k.derivation,
        xpub: incoming.xpub || k.xpub,
        multipath: incoming.multipath || k.multipath,
        childPath: incoming.childPath || k.childPath,
        children: mergeChildren(k.children, incoming.children),
        updatedAt: now,
      };
    });
  }
  return next;
}

export function cloneGlobalKey(key: GlobalKey): GlobalKey {
  return {
    ...key,
    children: cloneChildren(key.children),
    rotationHistory: (key.rotationHistory ?? []).map((h) => ({ ...h })),
  };
}

export function decodeLibrary(raw: string | null | undefined): GlobalKey[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const rows = libraryRows(parsed);
    return rows.map(normalizeGlobalKey).filter((k): k is GlobalKey => Boolean(k));
  } catch {
    return [];
  }
}

function libraryRows(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  const rec = parsed as Record<string, unknown>;
  if (Array.isArray(rec.keys)) return rec.keys;
  if (rec.state && typeof rec.state === "object") {
    const state = rec.state as Record<string, unknown>;
    if (Array.isArray(state.keys)) return state.keys;
  }
  return [];
}

export function encodeLibrary(keys: readonly GlobalKey[]): string {
  return JSON.stringify({ version: 1, keys: keys.map(cloneGlobalKey) });
}

function normalizeHistory(raw: unknown): RotationHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RotationHistoryEntry[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (!isRotationReason(r.reason)) continue;
    out.push({
      at: Number(r.at) || 0,
      reason: r.reason,
      status: isKeyStatus(r.status) ? r.status : statusFromReason(r.reason),
      sourceWallet: typeof r.sourceWallet === "string" ? r.sourceWallet : undefined,
      targetWallet: typeof r.targetWallet === "string" ? r.targetWallet : undefined,
      replacedByKeyId: typeof r.replacedByKeyId === "string" ? r.replacedByKeyId : undefined,
      replacedByFingerprint:
        typeof r.replacedByFingerprint === "string" ? r.replacedByFingerprint : undefined,
    });
  }
  return out;
}

export function normalizeGlobalKey(raw: unknown): GlobalKey | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const xpub = xpubBody(String(r.xpub ?? ""));
  if (!xpub) return null;
  const childrenRaw = Array.isArray(r.children) ? r.children : [];
  const children: KeyChild[] = [];
  for (const child of childrenRaw) {
    if (!child || typeof child !== "object") continue;
    const c = child as Record<string, unknown>;
    children.push({
      id: String(c.id ?? uid("ck")),
      path: String(c.path ?? ""),
      xpub: String(c.xpub ?? ""),
      fingerprint: String(c.fingerprint ?? ""),
      note: String(c.note ?? ""),
    });
  }
  const label = pickLabel(String(r.label ?? ""), String(r.note ?? ""));
  const now = Date.now();
  return {
    id: String(r.id ?? "").trim() || uid("gk"),
    label,
    note: label,
    fingerprint: formatFingerprint(String(r.fingerprint ?? "")),
    derivation: normalizeDerivation(String(r.derivation ?? "")),
    xpub,
    multipath: String(r.multipath ?? "<0;1>") || "<0;1>",
    childPath: String(r.childPath ?? "<0;1>/*") || "<0;1>/*",
    children,
    status: isKeyStatus(r.status) ? r.status : "active",
    statusReason: typeof r.statusReason === "string" ? r.statusReason : undefined,
    statusChangedAt: Number(r.statusChangedAt) || undefined,
    replacedByKeyId: typeof r.replacedByKeyId === "string" ? r.replacedByKeyId : undefined,
    walletName: typeof r.walletName === "string" ? r.walletName : undefined,
    rotationHistory: normalizeHistory(r.rotationHistory),
    createdAt: Number(r.createdAt) || now,
    updatedAt: Number(r.updatedAt) || now,
  };
}

export function migrateLibrary(opts: {
  library?: readonly GlobalKey[];
  policies?: readonly SavedPolicy[];
  studioKeys?: readonly KeyEntry[];
  now?: number;
}): GlobalKey[] {
  const now = opts.now ?? Date.now();
  let next = (opts.library ?? []).map(cloneGlobalKey).filter((k) => hasRealMaterial(k));
  for (const policy of opts.policies ?? []) {
    next = upsertKeyEntries(next, policy.snapshot?.keys ?? [], now);
  }
  next = upsertKeyEntries(next, opts.studioKeys ?? [], now);
  return next;
}

export function exportLibraryFile(keys: readonly GlobalKey[], exportedAt = new Date()): KeyLibraryFile {
  return {
    format: KEY_LIBRARY_EXPORT_FORMAT,
    version: 1,
    exportedAt: exportedAt.toISOString(),
    keys: keys.filter((k) => hasRealMaterial(k)).map(cloneGlobalKey),
  };
}

export function serializeLibraryExport(keys: readonly GlobalKey[], exportedAt = new Date()): string {
  return `${JSON.stringify(exportLibraryFile(keys, exportedAt), null, 2)}\n`;
}

export function isKeyLibraryExport(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const rec = parsed as Record<string, unknown>;
    if (rec.format === KEY_LIBRARY_EXPORT_FORMAT) return true;
    return rec.version === 1 && Array.isArray(rec.keys) && rec.keys.every((k) => k && typeof k === "object" && "xpub" in (k as object) && "status" in (k as object));
  } catch {
    return false;
  }
}

export function parseLibraryImport(text: string): { ok: true; keys: GlobalKey[] } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object") return { ok: false, error: "lib.err.invalid" };
    const rec = parsed as Record<string, unknown>;
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(rec.keys) ? rec.keys : null;
    if (!rows) return { ok: false, error: "lib.err.invalid" };
    if (!Array.isArray(parsed) && rec.format && rec.format !== KEY_LIBRARY_EXPORT_FORMAT) {
      return { ok: false, error: "lib.err.invalid" };
    }
    const keys = rows.map(normalizeGlobalKey).filter((k): k is GlobalKey => Boolean(k));
    if (!keys.length) return { ok: false, error: "lib.err.empty" };
    return { ok: true, keys };
  } catch {
    return { ok: false, error: "lib.err.invalid" };
  }
}

export function mergeImportedLibrary(
  library: readonly GlobalKey[],
  incoming: readonly GlobalKey[],
  now = Date.now(),
): GlobalKey[] {
  let next = library.map(cloneGlobalKey);
  for (const raw of incoming) {
    const key = normalizeGlobalKey(raw);
    if (!key) continue;
    const hit = findLibraryKey(next, key);
    if (!hit) {
      next = [...next, { ...key, id: key.id || uid("gk"), updatedAt: now, createdAt: key.createdAt || now }];
      continue;
    }
    const history = [...hit.rotationHistory];
    for (const row of key.rotationHistory) {
      if (!history.some((h) => h.at === row.at && h.reason === row.reason && h.targetWallet === row.targetWallet)) {
        history.push(row);
      }
    }
    const incomingNewer = (key.statusChangedAt ?? 0) >= (hit.statusChangedAt ?? 0);
    const status = incomingNewer && key.status !== "active" ? key.status : hit.status !== "active" ? hit.status : key.status;
    next = next.map((k) =>
      k.id === hit.id
        ? {
            ...k,
            label: pickLabel(key.label, k.label),
            note: pickLabel(key.note, k.note, key.label, k.label),
            children: mergeChildren(k.children, key.children),
            status,
            statusReason: incomingNewer ? key.statusReason ?? k.statusReason : k.statusReason ?? key.statusReason,
            statusChangedAt: Math.max(k.statusChangedAt ?? 0, key.statusChangedAt ?? 0) || undefined,
            replacedByKeyId: incomingNewer ? key.replacedByKeyId ?? k.replacedByKeyId : k.replacedByKeyId ?? key.replacedByKeyId,
            walletName: incomingNewer ? key.walletName ?? k.walletName : k.walletName ?? key.walletName,
            rotationHistory: history,
            updatedAt: now,
          }
        : k,
    );
  }
  return next;
}

export function referencedKeyNames(stages: readonly Stage[] | undefined, root: MsNode | null | undefined): Set<string> {
  const names = new Set<string>();
  for (const stage of stages ?? []) {
    for (const token of stage.keys ?? []) {
      if (token) names.add(token);
      const base = baseKeyName(token);
      if (base) names.add(base);
    }
    for (const token of stage.required ?? []) {
      if (token) names.add(token);
      const base = baseKeyName(token);
      if (base) names.add(base);
    }
  }
  if (root) {
    for (const token of collectKeys(root)) {
      if (token) names.add(token);
      const base = baseKeyName(token);
      if (base) names.add(base);
    }
  }
  return names;
}

/** Keys actually used by this wallet. Never includes unused leftover slots or the global library. */
export function usedKeysForWallet(
  keys: readonly KeyEntry[],
  stages: readonly Stage[] | undefined,
  root: MsNode | null | undefined,
): KeyEntry[] {
  const normalized = keys.map(normalizeKeyEntry);
  const names = referencedKeyNames(stages, root);
  if (!names.size) {
    return normalized.filter((k) => hasRealMaterial(k) || Boolean(k.fingerprint.trim()));
  }
  return normalized.filter((k) => names.has(k.name) || names.has(baseKeyName(k.name)));
}

export function snapshotKeysUnchanged(before: readonly KeyEntry[], after: readonly KeyEntry[]): boolean {
  const sig = (keys: readonly KeyEntry[]) =>
    JSON.stringify(
      keys.map((k) => [
        k.name,
        k.fingerprint,
        k.derivation,
        k.xpub,
        k.multipath,
        k.childPath,
        (k.children ?? []).map((c) => [c.path, c.xpub, c.fingerprint]),
      ]),
    );
  return sig(before) === sig(after);
}

export function applyLibraryKeyToSlot(slot: KeyEntry, global: GlobalKey): KeyEntry {
  return normalizeKeyEntry({
    ...slot,
    fingerprint: global.fingerprint,
    derivation: global.derivation || slot.derivation,
    xpub: global.xpub,
    multipath: global.multipath || slot.multipath,
    childPath: global.childPath || slot.childPath,
    children: cloneChildren(global.children).map((c) => ({ ...c, id: uid("ck") })),
    note: pickLabel(global.label, global.note, slot.note),
  });
}

export function recordRotationOnLibrary(
  library: readonly GlobalKey[],
  opts: {
    sourceKeys: readonly KeyEntry[];
    targetKeys: readonly KeyEntry[];
    selected: readonly { name: string; reason: RotationReason }[];
    sourceWallet?: string;
    targetWallet?: string;
    now?: number;
  },
): GlobalKey[] {
  const now = opts.now ?? Date.now();
  let next = upsertKeyEntries(library, opts.sourceKeys, now);
  next = upsertKeyEntries(next, opts.targetKeys, now);
  const sourceByName = new Map(opts.sourceKeys.map((k) => [k.name, normalizeKeyEntry(k)]));
  const targetByName = new Map(opts.targetKeys.map((k) => [k.name, normalizeKeyEntry(k)]));

  for (const sel of opts.selected) {
    const oldEntry = sourceByName.get(sel.name);
    const newEntry = targetByName.get(sel.name);
    if (!oldEntry || !hasRealMaterial(oldEntry)) continue;
    if (!newEntry || !hasRealMaterial(newEntry)) continue;
    if (xpubBody(newEntry.xpub) === xpubBody(oldEntry.xpub)) continue;

    const replacement = findLibraryKey(next, newEntry);
    const old = findLibraryKey(next, oldEntry);
    if (!old) continue;
    const status = statusFromReason(sel.reason);
    const already = old.rotationHistory.some(
      (h) =>
        h.reason === sel.reason &&
        h.sourceWallet === (opts.sourceWallet ?? "") &&
        h.targetWallet === (opts.targetWallet ?? "") &&
        h.replacedByFingerprint === formatFingerprint(newEntry.fingerprint),
    );
    next = next.map((k) => {
      if (k.id === old.id) {
        const history = already
          ? k.rotationHistory
          : [
              ...k.rotationHistory,
              {
                at: now,
                reason: sel.reason,
                status,
                sourceWallet: opts.sourceWallet,
                targetWallet: opts.targetWallet,
                replacedByKeyId: replacement?.id,
                replacedByFingerprint: formatFingerprint(newEntry.fingerprint),
              },
            ];
        return {
          ...k,
          status,
          statusReason: sel.reason,
          statusChangedAt: already ? k.statusChangedAt ?? now : now,
          replacedByKeyId: replacement?.id ?? k.replacedByKeyId,
          walletName: opts.sourceWallet || k.walletName,
          rotationHistory: history,
          updatedAt: now,
        };
      }
      if (replacement && k.id === replacement.id) {
        return { ...k, status: "active", updatedAt: now };
      }
      return k;
    });
  }
  return next;
}

export function updateLibraryKey(
  library: readonly GlobalKey[],
  id: string,
  patch: Partial<Pick<GlobalKey, "label" | "note" | "status" | "statusReason" | "walletName">>,
  now = Date.now(),
): GlobalKey[] {
  return library.map((k) => {
    if (k.id !== id) return k;
    const label = patch.label != null || patch.note != null ? pickLabel(patch.label, patch.note, k.label) : k.label;
    const status = patch.status && isKeyStatus(patch.status) ? patch.status : k.status;
    return {
      ...k,
      label,
      note: label,
      status,
      statusReason: patch.statusReason ?? k.statusReason,
      statusChangedAt: patch.status && patch.status !== k.status ? now : k.statusChangedAt,
      walletName: patch.walletName ?? k.walletName,
      updatedAt: now,
    };
  });
}

export function removeLibraryKey(library: readonly GlobalKey[], id: string): GlobalKey[] {
  return library.filter((k) => k.id !== id).map(cloneGlobalKey);
}

export type LibraryKeyDraft = {
  label?: string;
  fingerprint?: string;
  derivation?: string;
  xpub?: string;
  paste?: string;
};

export type ParseLibraryKeyDraftResult =
  | { ok: true; entry: KeyEntry }
  | { ok: false; error: string };

/** Parse a pasted origin / JSON / xpub plus optional form fields into a filled key entry. */
export function parseLibraryKeyDraft(draft: LibraryKeyDraft): ParseLibraryKeyDraftResult {
  const paste = (draft.paste ?? "").trim();
  let entry = emptyKey("A");
  if (paste) {
    const applied = applyKeyMaterial(entry, paste);
    if (!applied.ok) return applied;
    entry = applied.key;
  }
  const fingerprint = formatFingerprint(draft.fingerprint ?? "") || entry.fingerprint;
  const derivation =
    normalizeDerivation(draft.derivation ?? "") || entry.derivation || "48'/0'/0'/2'";
  const xpubRaw = (draft.xpub ?? "").trim();
  if (xpubRaw) {
    const origin = xpubRaw.includes("[")
      ? xpubRaw
      : `[${fingerprint || "00000000"}/${derivation}]${xpubRaw}`;
    const applied = applyKeyMaterial({ ...entry, fingerprint, derivation }, origin);
    if (!applied.ok) return applied;
    entry = applied.key;
  }
  if (fingerprint) entry = { ...entry, fingerprint };
  if (derivation) entry = { ...entry, derivation };
  const label = (draft.label ?? "").trim() || entry.note;
  entry = { ...entry, note: label, derivation: entry.derivation || "48'/0'/0'/2'" };
  if (!hasRealMaterial(entry)) return { ok: false, error: "lib.err.noXpub" };
  return { ok: true, entry };
}

export type AddLibraryKeyResult =
  | { ok: true; library: GlobalKey[]; key: GlobalKey; created: boolean }
  | { ok: false; error: string };

/** Add a key to the global library without assigning it to a wallet slot. */
/** View a library key with the same shape the slot list and import dialog use. */
export function libraryKeyAsEntry(key: GlobalKey, name = ""): KeyEntry {
  return normalizeKeyEntry({
    id: key.id,
    name: name || "K",
    fingerprint: key.fingerprint,
    derivation: key.derivation,
    xpub: key.xpub,
    multipath: key.multipath || "<0;1>",
    childPath: key.childPath || "<0;1>/*",
    children: cloneChildren(key.children),
    note: pickLabel(key.label, key.note),
  });
}

/** Keep library identity, status and history; replace master/child material. */
export function replaceLibraryKeyMaterial(
  library: readonly GlobalKey[],
  id: string,
  entry: KeyEntry,
  now = Date.now(),
): GlobalKey[] {
  return library.map((k) => {
    if (k.id !== id) return cloneGlobalKey(k);
    const label = pickLabel(entry.note, k.label, k.note);
    return {
      ...cloneGlobalKey(k),
      label,
      note: label,
      fingerprint: formatFingerprint(entry.fingerprint) || k.fingerprint,
      derivation: normalizeDerivation(entry.derivation) || k.derivation,
      xpub: xpubBody(entry.xpub) || k.xpub,
      multipath: entry.multipath || k.multipath,
      childPath: entry.childPath || k.childPath,
      children: cloneChildren(entry.children),
      updatedAt: now,
    };
  });
}

export function addLibraryKey(
  library: readonly GlobalKey[],
  draft: LibraryKeyDraft,
  now = Date.now(),
): AddLibraryKeyResult {
  const parsed = parseLibraryKeyDraft(draft);
  if (!parsed.ok) return parsed;
  const incoming = fromKeyEntry(parsed.entry, now);
  if (!incoming) return { ok: false, error: "lib.err.noXpub" };
  const hit = findLibraryKey(library, incoming);
  if (hit) {
    const next = updateLibraryKey(library, hit.id, {
      label: incoming.label || hit.label,
      note: incoming.note || hit.note,
    });
    const key = next.find((k) => k.id === hit.id)!;
    return { ok: true, library: next, key, created: false };
  }
  return {
    ok: true,
    library: [...library.map(cloneGlobalKey), incoming],
    key: incoming,
    created: true,
  };
}
