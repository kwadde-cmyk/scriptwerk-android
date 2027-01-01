import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BIP32 } from "@bitcoinerlab/descriptors";
import { addLibraryKey, fromKeyEntry, type GlobalKey } from "./key-library.ts";
import {
  activeWalletUtxoCount,
  assignLibraryKeyToNamedSlot,
  isLibraryKeyUnused,
  planLibraryMaterialEdit,
  planUnassignSlotToLibrary,
  shiftSlotMaterials,
  walletSlotsForLibraryKey,
} from "./key-slots.ts";
import { findLibraryKey, upsertKeyEntries } from "./key-library.ts";
import type { KeyEntry } from "./miniscript/keys.ts";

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
    children: extra?.children ?? [],
    note: extra?.note ?? name,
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

function names(keys: KeyEntry[]): string[] {
  return keys.map((k) => k.name);
}

function notes(keys: KeyEntry[]): string[] {
  return keys.map((k) => k.note || (k.xpub ? k.name : ""));
}

function materialIds(keys: KeyEntry[]): string[] {
  return keys.map((k) => k.xpub || "");
}

describe("shiftSlotMaterials", () => {
  it("moves D onto A and shifts A→B, B→C, C→D", () => {
    const slots = [key("A", 1), key("B", 2), key("C", 3), key("D", 4)];
    const next = shiftSlotMaterials(slots, "D", "A");
    assert.deepEqual(names(next), ["A", "B", "C", "D"]);
    assert.deepEqual(notes(next), ["D", "A", "B", "C"]);
    assert.deepEqual(materialIds(next), [slots[3]!.xpub, slots[0]!.xpub, slots[1]!.xpub, slots[2]!.xpub]);
    assert.equal(next[0]?.id, "k_A");
    assert.equal(next[3]?.id, "k_D");
  });

  it("moves A onto D and shifts B→A, C→B, D→C", () => {
    const slots = [key("A", 1), key("B", 2), key("C", 3), key("D", 4)];
    const next = shiftSlotMaterials(slots, "A", "D");
    assert.deepEqual(names(next), ["A", "B", "C", "D"]);
    assert.deepEqual(notes(next), ["B", "C", "D", "A"]);
    assert.deepEqual(materialIds(next), [slots[1]!.xpub, slots[2]!.xpub, slots[3]!.xpub, slots[0]!.xpub]);
  });

  it("shifts a partial range when C is dropped onto B", () => {
    const slots = [key("A", 1), key("B", 2), key("C", 3), key("D", 4)];
    const next = shiftSlotMaterials(slots, "C", "B");
    assert.deepEqual(notes(next), ["A", "C", "B", "D"]);
    assert.equal(next[0]?.xpub, slots[0]?.xpub);
    assert.equal(next[3]?.xpub, slots[3]?.xpub);
  });

  it("lets empty slots participate in the shift", () => {
    const slots = [key("A", 1), emptySlot("B"), key("C", 3), emptySlot("D")];
    const next = shiftSlotMaterials(slots, "D", "A");
    assert.deepEqual(names(next), ["A", "B", "C", "D"]);
    assert.equal(next[0]?.xpub, "");
    assert.equal(next[1]?.xpub, slots[0]?.xpub);
    assert.equal(next[2]?.xpub, "");
    assert.equal(next[3]?.xpub, slots[2]?.xpub);
    assert.equal(next[1]?.note, "A");
    assert.equal(next[3]?.note, "C");
  });

  it("keeps later slots unchanged when D moves onto A", () => {
    const slots = [key("A", 1), key("B", 2), key("C", 3), key("D", 4), key("E", 5)];
    const next = shiftSlotMaterials(slots, "D", "A");
    assert.deepEqual(notes(next), ["D", "A", "B", "C", "E"]);
    assert.equal(next[4]?.xpub, slots[4]?.xpub);
    assert.equal(next[4]?.name, "E");
  });

  it("moves children and derivation with the key material", () => {
    const child = {
      id: "ck1",
      path: "48'/0'/1'/2'",
      xpub: xpub(1, "m/48'/0'/1'/2'"),
      fingerprint: "00000001",
      note: "A1",
    };
    const slots = [
      key("A", 1, { children: [child], derivation: "48'/0'/0'/2'" }),
      key("B", 2),
      emptySlot("C"),
    ];
    const next = shiftSlotMaterials(slots, "A", "C");
    assert.equal(next[0]?.xpub, slots[1]?.xpub);
    assert.equal(next[2]?.xpub, slots[0]?.xpub);
    assert.equal(next[2]?.children[0]?.xpub, child.xpub);
    assert.equal(next[2]?.name, "C");
    assert.equal(next[0]?.children.length, 0);
  });
});

describe("assign unused global key to a wallet slot", () => {
  it("fills an empty slot and replaces an occupied slot without dropping the previous key from the library", () => {
    const added = addLibraryKey([], {
      label: "Spare Coldcard",
      paste: `[aabbccdd/48'/0'/0'/2']${xpub(9)}`,
    });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    const spare = added.key;
    const wallet = [key("A", 1, { note: "Ledger" }), key("B", 2), emptySlot("D")];
    assert.equal(isLibraryKeyUnused(wallet, spare), true);

    const ontoEmpty = assignLibraryKeyToNamedSlot(wallet, "D", spare);
    assert.equal(ontoEmpty.find((k) => k.name === "D")?.xpub, spare.xpub);
    assert.equal(ontoEmpty.find((k) => k.name === "D")?.note, "Spare Coldcard");
    assert.equal(ontoEmpty.find((k) => k.name === "D")?.name, "D");
    assert.deepEqual(walletSlotsForLibraryKey(ontoEmpty, spare), ["D"]);
    assert.equal(isLibraryKeyUnused(ontoEmpty, spare), false);

    const previousA = fromKeyEntry(wallet[0]!) as GlobalKey;
    const ontoOccupied = assignLibraryKeyToNamedSlot(wallet, "A", spare);
    assert.equal(ontoOccupied.find((k) => k.name === "A")?.xpub, spare.xpub);
    assert.equal(ontoOccupied.find((k) => k.name === "A")?.id, "k_A");
    assert.equal(ontoOccupied.find((k) => k.name === "B")?.xpub, wallet[1]?.xpub);
    assert.equal(isLibraryKeyUnused(ontoOccupied, previousA), true);
    assert.equal(isLibraryKeyUnused(ontoOccupied, spare), false);
  });
});

describe("add a key directly to the global library", () => {
  it("stores a newly added key as unused until a wallet slot takes it", () => {
    const result = addLibraryKey([], {
      label: "BitBox spare",
      fingerprint: "deadbeef",
      derivation: "48'/0'/0'/2'",
      xpub: xpub(11),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.created, true);
    assert.equal(result.library.length, 1);
    assert.equal(result.key.label, "BitBox spare");
    assert.equal(result.key.status, "active");
    assert.equal(result.key.derivation, "48'/0'/0'/2'");
    const wallet = [key("A", 1), emptySlot("B")];
    assert.equal(isLibraryKeyUnused(wallet, result.key), true);
    assert.deepEqual(walletSlotsForLibraryKey(wallet, result.key), []);
  });

  it("parses a pasted origin descriptor and JSON blob", () => {
    const origin = addLibraryKey([], {
      paste: `[cafebabe/48'/0'/0'/2']${xpub(12)}`,
    });
    assert.equal(origin.ok, true);
    if (!origin.ok) return;
    assert.equal(origin.key.fingerprint, "cafebabe");
    assert.equal(origin.key.xpub, xpub(12));

    const json = addLibraryKey([], {
      paste: JSON.stringify({
        fingerprint: "11223344",
        derivation: "48'/0'/0'/2'",
        xpub: xpub(13),
        label: "JSON key",
      }),
    });
    assert.equal(json.ok, true);
    if (!json.ok) return;
    assert.equal(json.key.fingerprint, "11223344");
    assert.equal(json.key.label, "JSON key");
  });

  it("stores a hardware-style origin as an unused library key without filling a wallet slot", () => {
    const wallet = [key("A", 1), emptySlot("B")];
    const before = wallet.map((k) => k.xpub);
    const added = addLibraryKey([], {
      paste: `[b17b0b02/48'/0'/0'/2']${xpub(14)}`,
      label: "BitBox spare",
    });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    assert.equal(added.key.fingerprint, "b17b0b02");
    assert.equal(added.key.derivation, "48'/0'/0'/2'");
    assert.equal(isLibraryKeyUnused(wallet, added.key), true);
    assert.deepEqual(wallet.map((k) => k.xpub), before);
  });
});

describe("library material edits while a wallet is locked", () => {
  it("lets unused library keys change material and sends used keys to rotation", () => {
    assert.deepEqual(planLibraryMaterialEdit({ locked: true, usedSlots: [] }), { action: "allow" });
    assert.deepEqual(planLibraryMaterialEdit({ locked: false, usedSlots: ["A"] }), { action: "allow" });
    const blocked = planLibraryMaterialEdit({ locked: true, usedSlots: ["B"] });
    assert.equal(blocked.action, "rotate");
    if (blocked.action !== "rotate") return;
    assert.equal(blocked.slotName, "B");
    assert.equal(blocked.notice, "lock.migrateIn");
  });
});

describe("drop a wallet slot onto the global library", () => {
  it("clears the slot when the wallet has 0 UTXOs, keeps the key unused in the library, and can undo", () => {
    const wallet = [key("A", 1, { note: "Ledger" }), key("B", 2), key("C", 3)];
    const before = wallet.map((k) => ({ ...k, children: [...k.children] }));
    const plan = planUnassignSlotToLibrary({
      keys: wallet,
      library: [],
      slotName: "A",
      utxoCount: activeWalletUtxoCount({ lastWatch: { checksum: "abcd", unspents: [] }, checksum: "abcd" }),
    });
    assert.equal(plan.action, "clear");
    const cleared = plan.keys.find((k) => k.name === "A");
    assert.equal(cleared?.name, "A");
    assert.equal(cleared?.id, "k_A");
    assert.equal(cleared?.xpub, "");
    assert.equal(cleared?.fingerprint, "");
    assert.equal(cleared?.note, "");
    assert.equal(cleared?.children.length, 0);
    assert.equal(plan.keys.find((k) => k.name === "B")?.xpub, wallet[1]?.xpub);
    const stored = findLibraryKey(plan.library, wallet[0]!);
    assert.ok(stored);
    assert.equal(isLibraryKeyUnused(plan.keys, stored!), true);
    const undone = before;
    assert.equal(undone.find((k) => k.name === "A")?.xpub, wallet[0]?.xpub);
    assert.equal(undone.find((k) => k.name === "A")?.note, "Ledger");
  });

  it("leaves the slot untouched and asks for rotation when the wallet still has UTXOs", () => {
    const wallet = [key("A", 1, { note: "Ledger" }), key("B", 2)];
    const library = upsertKeyEntries([], wallet);
    const utxoCount = activeWalletUtxoCount({
      lastWatch: { checksum: "ffffeeee", unspents: [{ txid: "aa" }] },
      checksum: "ffffeeee",
    });
    assert.equal(utxoCount, 1);
    const plan = planUnassignSlotToLibrary({
      keys: wallet,
      library,
      slotName: "A",
      utxoCount,
    });
    assert.equal(plan.action, "rotate");
    if (plan.action !== "rotate") return;
    assert.equal(plan.slotName, "A");
    assert.equal(plan.notice, "lib.unassignUtxo");
    assert.equal(plan.keys.find((k) => k.name === "A")?.xpub, wallet[0]?.xpub);
    assert.equal(plan.keys.find((k) => k.name === "A")?.note, "Ledger");
    assert.equal(findLibraryKey(plan.library, wallet[0]!)?.xpub, wallet[0]?.xpub);
  });

  it("ignores UTXOs from a different wallet checksum", () => {
    assert.equal(
      activeWalletUtxoCount({
        lastWatch: { checksum: "oldwallet", unspents: [{}, {}] },
        checksum: "newwallet",
      }),
      0,
    );
  });

  it("counts lastUtxo coins when lastWatch is null", () => {
    assert.equal(
      activeWalletUtxoCount({
        lastWatch: null,
        lastUtxo: { coins: [{}] },
        checksum: "abcd",
      }),
      1,
    );
  });
});
