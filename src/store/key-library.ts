import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { KeyEntry } from "@/lib/miniscript/keys";
import {
  addLibraryKey,
  decodeLibrary,
  encodeLibrary,
  KEY_LIBRARY_STORAGE_KEY,
  mergeImportedLibrary,
  migrateLibrary,
  parseLibraryImport,
  recordRotationOnLibrary,
  removeLibraryKey,
  serializeLibraryExport,
  updateLibraryKey,
  upsertKeyEntries,
  type GlobalKey,
  type KeyStatus,
  type LibraryKeyDraft,
  type RotationReason,
} from "@/lib/key-library";
import { listPolicies } from "@/lib/policy-library";
import { useStudio } from "@/store/studio";

type KeyLibraryState = {
  keys: GlobalKey[];
  hydrateAndMigrate: () => void;
  upsertFromKeys: (keys: readonly KeyEntry[]) => void;
  importLibraryText: (text: string) => { ok: true; n: number } | { ok: false; error: string };
  exportLibraryText: () => string;
  patchKey: (id: string, patch: Partial<Pick<GlobalKey, "label" | "note" | "status" | "statusReason" | "walletName">>) => void;
  addKey: (draft: LibraryKeyDraft) => { ok: true; key: GlobalKey; created: boolean } | { ok: false; error: string };
  deleteKey: (id: string) => void;
  recordRotation: (opts: {
    sourceKeys: readonly KeyEntry[];
    targetKeys: readonly KeyEntry[];
    selected: readonly { name: string; reason: RotationReason }[];
    sourceWallet?: string;
    targetWallet?: string;
  }) => void;
};

function readPersisted(): GlobalKey[] {
  try {
    if (typeof localStorage === "undefined") return [];
    return decodeLibrary(localStorage.getItem(KEY_LIBRARY_STORAGE_KEY));
  } catch {
    return [];
  }
}

export const useKeyLibrary = create<KeyLibraryState>()(
  persist(
    (set, get) => ({
      keys: [],
      hydrateAndMigrate: () => {
        const studioKeys = useStudio.getState().keys;
        const next = migrateLibrary({
          library: get().keys.length ? get().keys : readPersisted(),
          policies: listPolicies(),
          studioKeys,
        });
        set({ keys: next });
      },
      upsertFromKeys: (keys) => {
        const next = upsertKeyEntries(get().keys, keys);
        if (JSON.stringify(next) === JSON.stringify(get().keys)) return;
        set({ keys: next });
      },
      importLibraryText: (text) => {
        const parsed = parseLibraryImport(text);
        if (!parsed.ok) return parsed;
        const next = mergeImportedLibrary(get().keys, parsed.keys);
        set({ keys: next });
        return { ok: true, n: parsed.keys.length };
      },
      exportLibraryText: () => serializeLibraryExport(get().keys),
      patchKey: (id, patch) => set({ keys: updateLibraryKey(get().keys, id, patch) }),
      addKey: (draft) => {
        const result = addLibraryKey(get().keys, draft);
        if (!result.ok) return result;
        set({ keys: result.library });
        return { ok: true, key: result.key, created: result.created };
      },
      deleteKey: (id) => set({ keys: removeLibraryKey(get().keys, id) }),
      recordRotation: (opts) => set({ keys: recordRotationOnLibrary(get().keys, opts) }),
    }),
    {
      name: KEY_LIBRARY_STORAGE_KEY,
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
      partialize: (s) => ({ keys: s.keys }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as { keys?: unknown };
        const raw = p.keys ? encodeLibrary(decodeLibrary(JSON.stringify({ keys: p.keys }))) : null;
        return { ...current, keys: decodeLibrary(raw) };
      },
    },
  ),
);

export function persistRotationIfReady(session: {
  step: number;
  selected: readonly { name: string; reason: RotationReason }[];
  sourceSnapshot: { keys: KeyEntry[]; policyName: string };
  targetSnapshot: { keys: KeyEntry[]; policyName: string } | null;
  targetName: string;
}): boolean {
  if (session.step < 2 || !session.targetSnapshot) return false;
  const selected = session.selected;
  if (!selected.length) return false;
  const studio = useStudio.getState();
  const targetKeys =
    studio.policyName.trim() === (session.targetName || session.targetSnapshot.policyName).trim()
      ? studio.keys
      : session.targetSnapshot.keys;
  const sourceByName = new Map(session.sourceSnapshot.keys.map((k) => [k.name, k]));
  const targetByName = new Map(targetKeys.map((k) => [k.name, k]));
  const ready = selected.every((s) => {
    const prev = sourceByName.get(s.name);
    const next = targetByName.get(s.name);
    return Boolean(next?.xpub.trim() && prev?.xpub.trim() && next.xpub.trim() !== prev.xpub.trim());
  });
  if (!ready) return false;
  useKeyLibrary.getState().hydrateAndMigrate();
  useKeyLibrary.getState().recordRotation({
    sourceKeys: session.sourceSnapshot.keys,
    targetKeys,
    selected,
    sourceWallet: session.sourceSnapshot.policyName,
    targetWallet: session.targetName || session.targetSnapshot.policyName,
  });
  return true;
}

export type { GlobalKey, KeyStatus, RotationReason };
