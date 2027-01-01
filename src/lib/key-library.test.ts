import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BIP32 } from "@bitcoinerlab/descriptors";
import { compileStages } from "./miniscript/stages.ts";
import type { KeyEntry } from "./miniscript/keys.ts";
import {
  decodeLibrary,
  encodeLibrary,
  findLibraryKey,
  isKeyLibraryExport,
  mergeImportedLibrary,
  migrateLibrary,
  parseLibraryImport,
  parseLibraryKeyDraft,
  recordRotationOnLibrary,
  replaceLibraryKeyMaterial,
  serializeLibraryExport,
  snapshotKeysUnchanged,
  libraryKeyAsEntry,
  addLibraryKey,
  upsertKeyEntries,
  usedKeysForWallet,
  type GlobalKey,
} from "./key-library.ts";
import {
  decodeLibrary as decodePolicies,
  encodeLibrary as encodePolicies,
  listPolicies,
  POLICY_LIBRARY_KEY,
  savePolicy,
  type PolicySnapshot,
  type SavedPolicy,
} from "./policy-library.ts";
import { applyKeyMaterial, emptyKey, formatKeyList } from "./miniscript/keys.ts";
import { formatScriptwerkJson } from "./miniscript/bip388.ts";

function xpub(seed: number, path = "m/48'/0'/0'/2'"): string {
  return BIP32.fromSeed(new Uint8Array(64).fill(seed)).derivePath(path).neutered().toBase58();
}

function key(name: string, seed: number, extra?: Partial<KeyEntry>): KeyEntry {
  return {
    id: `k_${name}`,
    name,
    fingerprint: seed.toString(16).padStart(8, "0"),
    derivation: "48'/0'/0'/2'",
    xpub: xpub(seed),
    multipath: "<0;1>",
    childPath: "<0;1>/*",
    children: [],
    note: extra?.note ?? "",
    ...extra,
  };
}

function emptySlot(name: string): KeyEntry {
  return {
    id: `k_${name}`,
    name,
    fingerprint: "",
    derivation: "48'/0'/0'/2'",
    xpub: "",
    multipath: "<0;1>",
    childPath: "<0;1>/*",
    children: [],
    note: "",
  };
}

function snap(keys: KeyEntry[], name = "Haus"): PolicySnapshot {
  const stages = [{ id: "now", delay: 0, k: 2, keys: keys.filter((k) => k.xpub).map((k) => k.name) }];
  const { root } = compileStages(stages, false, "late");
  return {
    keys,
    root,
    stages,
    network: "mainnet",
    reuseKeys: false,
    nesting: "late",
    mode: "easy",
    outputKind: "segwit",
    taprootKeys: "multi_a",
    maxOlder: 65534,
    policyName: name,
    policyMode: "stages",
    originalDescriptor: "",
    liftWarning: "",
  };
}

function withStorage(fn: () => void) {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: Storage };
  const prev = g.localStorage;
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  try {
    fn();
  } finally {
    if (prev) g.localStorage = prev;
    else delete g.localStorage;
  }
}

describe("key library identity and upsert", () => {
  it("deduplicates by fingerprint + derivation + xpub and skips empty placeholders", () => {
    const a = key("A", 1, { note: "Ledger" });
    const again = key("B", 1, { note: "Ledger Nano S" });
    const empty = emptySlot("C");
    const next = upsertKeyEntries([], [a, again, empty, key("D", 2)]);
    assert.equal(next.length, 2);
    assert.equal(next.some((k) => k.xpub === ""), false);
    const hit = findLibraryKey(next, a);
    assert.ok(hit);
    assert.equal(hit?.label, "Ledger Nano S");
    assert.equal(findLibraryKey(next, empty), undefined);
  });

  it("treats the same xpub on a different derivation as a distinct key", () => {
    const master = key("A", 1);
    const otherPath = key("A1", 1, { derivation: "48'/0'/1'/2'", xpub: xpub(1, "m/48'/0'/1'/2'") });
    const next = upsertKeyEntries([], [master, otherPath]);
    assert.equal(next.length, 2);
  });

  it("merges children onto the same cryptographic identity", () => {
    const master = key("A", 1);
    const withChild = key("A", 1, {
      children: [
        {
          id: "ck1",
          path: "48'/0'/1'/2'",
          xpub: xpub(1, "m/48'/0'/1'/2'"),
          fingerprint: "00000001",
          note: "",
        },
      ],
    });
    const next = upsertKeyEntries(upsertKeyEntries([], [master]), [withChild]);
    assert.equal(next.length, 1);
    assert.equal(next[0]?.children.length, 1);
  });
});

describe("migration from saved policies", () => {
  it("imports real keys from POLICY_LIBRARY_KEY snapshots and the active studio", () => {
    withStorage(() => {
      const savedKeys = [key("A", 1, { note: "Coldcard" }), key("B", 2), emptySlot("C")];
      savePolicy({
        name: "Haus",
        checksum: "abcd1234",
        network: "mainnet",
        snapshot: snap(savedKeys),
      });
      const migrated = migrateLibrary({
        library: [],
        policies: listPolicies(),
        studioKeys: [key("A", 1), key("D", 4, { note: "BitBox" })],
      });
      assert.equal(migrated.length, 3);
      assert.ok(findLibraryKey(migrated, savedKeys[0]!));
      assert.ok(findLibraryKey(migrated, savedKeys[1]!));
      assert.equal(
        migrated.some((k) => k.label === "BitBox"),
        true,
      );
      assert.equal(
        migrated.some((k) => !k.xpub),
        false,
      );
    });
  });
});

describe("rotation status persistence", () => {
  it("records reason, timestamp, wallets and replacement, and keeps the new key active", () => {
    const source = [key("A", 1, { note: "Old Ledger" }), key("B", 2), key("C", 3)];
    const target = [key("A", 9, { note: "New Ledger" }), key("B", 2), key("C", 3)];
    const now = 1_700_000_000_000;
    const next = recordRotationOnLibrary([], {
      sourceKeys: source,
      targetKeys: target,
      selected: [{ name: "A", reason: "compromised" }],
      sourceWallet: "Haus",
      targetWallet: "Haus (v2)",
      now,
    });
    const old = findLibraryKey(next, source[0]!);
    const neu = findLibraryKey(next, target[0]!);
    assert.equal(old?.status, "compromised");
    assert.equal(old?.statusReason, "compromised");
    assert.equal(old?.statusChangedAt, now);
    assert.equal(old?.walletName, "Haus");
    assert.equal(old?.replacedByKeyId, neu?.id);
    assert.equal(old?.rotationHistory.length, 1);
    assert.equal(old?.rotationHistory[0]?.reason, "compromised");
    assert.equal(old?.rotationHistory[0]?.targetWallet, "Haus (v2)");
    assert.equal(neu?.status, "active");
  });

  it("maps routine to rotated and lost to lost", () => {
    const source = [key("A", 1)];
    const rotated = recordRotationOnLibrary([], {
      sourceKeys: source,
      targetKeys: [key("A", 8)],
      selected: [{ name: "A", reason: "routine" }],
      sourceWallet: "A",
      targetWallet: "B",
    });
    assert.equal(findLibraryKey(rotated, source[0]!)?.status, "rotated");
    const lost = recordRotationOnLibrary([], {
      sourceKeys: source,
      targetKeys: [key("A", 7)],
      selected: [{ name: "A", reason: "lost" }],
    });
    assert.equal(findLibraryKey(lost, source[0]!)?.status, "lost");
  });

  it("does not mark the old key when the replacement is still empty", () => {
    const source = [key("A", 1)];
    const next = recordRotationOnLibrary(upsertKeyEntries([], source), {
      sourceKeys: source,
      targetKeys: [emptySlot("A")],
      selected: [{ name: "A", reason: "lost" }],
    });
    assert.equal(findLibraryKey(next, source[0]!)?.status, "active");
    assert.equal(findLibraryKey(next, source[0]!)?.rotationHistory.length, 0);
  });
});

describe("global export / import", () => {
  it("round-trips versioned JSON including status and history", () => {
    const source = [key("A", 1, { note: "DIY Love" }), key("B", 2)];
    let library = upsertKeyEntries([], source);
    library = recordRotationOnLibrary(library, {
      sourceKeys: source,
      targetKeys: [key("A", 5), source[1]!],
      selected: [{ name: "A", reason: "routine" }],
      sourceWallet: "Haus",
      targetWallet: "Haus (v2)",
      now: 42,
    });
    const text = serializeLibraryExport(library, new Date("2026-12-27T00:00:00.000Z"));
    assert.equal(isKeyLibraryExport(text), true);
    const parsed = parseLibraryImport(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.keys.length, 3);
    const restored = mergeImportedLibrary([], parsed.keys);
    const old = findLibraryKey(restored, source[0]!);
    assert.equal(old?.status, "rotated");
    assert.equal(old?.label, "DIY Love");
    assert.equal(old?.rotationHistory[0]?.at, 42);
    const encoded = encodeLibrary(restored);
    assert.equal(decodeLibrary(encoded).length, 3);
  });
});

describe("per-wallet used-keys export filtering", () => {
  it("exports only keys referenced by stages or the AST", () => {
    const usedA = key("A", 1);
    const usedB = key("B", 2);
    const leftover = key("D", 4, { note: "Spare" });
    const keys = [usedA, usedB, leftover, emptySlot("C")];
    const stages = [{ id: "now", delay: 0, k: 2, keys: ["A", "B"] }];
    const { root } = compileStages(stages, false, "late");
    const used = usedKeysForWallet(keys, stages, root);
    assert.deepEqual(
      used.map((k) => k.name).sort(),
      ["A", "B"],
    );
    const keyFile = formatKeyList(used);
    assert.match(keyFile, new RegExp(usedA.xpub));
    assert.match(keyFile, new RegExp(usedB.xpub));
    assert.equal(keyFile.includes(leftover.xpub), false);
    const json = formatScriptwerkJson({
      name: "Haus",
      miniscript: "multi(2,A,B)",
      descriptor: "wsh(multi(2,A,B))",
      keys: used,
      reuseKeys: false,
      network: "mainnet",
    });
    assert.equal(json.includes(leftover.xpub), false);
    assert.equal(json.includes(usedA.xpub), true);
  });
});

describe("saved wallet snapshot immutability", () => {
  it("keeps frozen snapshot keys when the global library entry is edited or deleted", () => {
    withStorage(() => {
      const original = [key("A", 1, { note: "Ledger" }), key("B", 2), key("C", 3)];
      const saved = savePolicy({
        name: "Haus",
        checksum: "ffffeeee",
        network: "mainnet",
        snapshot: snap(original),
      });
      let library = migrateLibrary({ library: [], policies: listPolicies(), studioKeys: original });
      const hit = findLibraryKey(library, original[0]!) as GlobalKey;
      library = library.map((k) =>
        k.id === hit.id ? { ...k, xpub: xpub(99), label: "Hacked", status: "compromised" as const } : k,
      );
      library = library.filter((k) => k.id !== findLibraryKey(library, original[1]!)?.id);
      const reloaded = listPolicies().find((p) => p.id === saved.id);
      assert.ok(reloaded);
      assert.equal(snapshotKeysUnchanged(original, reloaded!.snapshot.keys), true);
      assert.equal(reloaded!.snapshot.keys[0]?.xpub, original[0]?.xpub);
      assert.equal(reloaded!.snapshot.keys[0]?.note, "Ledger");
      const raw = localStorage.getItem(POLICY_LIBRARY_KEY) ?? "[]";
      const decoded: SavedPolicy[] = decodePolicies(raw);
      assert.equal(decoded[0]?.snapshot.keys[1]?.xpub, original[1]?.xpub);
      assert.equal(encodePolicies(decoded).includes(original[0]!.xpub), true);
    });
  });
});

describe("library add and edit import metadata", () => {
  it("takes fingerprint, derivation and xpub from a hardware origin the same way a slot import does", () => {
    const origin = `[c0ffee01/48'/0'/0'/2']${xpub(21)}`;
    const slot = applyKeyMaterial(emptyKey("A"), origin);
    assert.equal(slot.ok, true);
    if (!slot.ok) return;
    const parsed = parseLibraryKeyDraft({ paste: origin, label: "Ledger spare" });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.entry.fingerprint, slot.key.fingerprint);
    assert.equal(parsed.entry.derivation, slot.key.derivation);
    assert.equal(parsed.entry.xpub, slot.key.xpub);

    const added = addLibraryKey([], { paste: origin, label: "Ledger spare" });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    assert.equal(added.key.fingerprint, "c0ffee01");
    assert.equal(added.key.derivation, "48'/0'/0'/2'");
    assert.equal(added.key.xpub, xpub(21));
    assert.equal(added.key.label, "Ledger spare");
    const wallet = [emptyKey("A")];
    assert.equal(wallet[0]?.xpub, "");
    assert.equal(findLibraryKey(added.library, added.key)?.xpub, added.key.xpub);
  });

  it("keeps child keys when a library record is shown as a slot-shaped entry and later edited", () => {
    const added = addLibraryKey([], { paste: `[aabbccdd/48'/0'/0'/2']${xpub(22)}`, label: "Coldcard" });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    const withChild = {
      ...libraryKeyAsEntry(added.key, "A"),
      children: [
        {
          id: "ck1",
          path: "48'/0'/1'/2'",
          xpub: xpub(22, "m/48'/0'/1'/2'"),
          fingerprint: "aabbccdd",
          note: "",
        },
      ],
    };
    const next = replaceLibraryKeyMaterial(added.library, added.key.id, withChild);
    assert.equal(next[0]?.id, added.key.id);
    assert.equal(next[0]?.status, "active");
    assert.equal(next[0]?.children.length, 1);
    assert.equal(next[0]?.children[0]?.path, "48'/0'/1'/2'");
    const view = libraryKeyAsEntry(next[0]!, "A");
    assert.equal(view.children[0]?.xpub, xpub(22, "m/48'/0'/1'/2'"));
    assert.equal(view.note, "Coldcard");
  });
});
