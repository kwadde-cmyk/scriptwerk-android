import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  decodeUsageMap,
  observeWalletUsage,
  observationFromUtxoScan,
  observationFromWatch,
  readUsageMap,
  usageFor,
  walletIsUsed,
  WALLET_USAGE_KEY,
} from "./wallet-usage.ts";
import {
  defaultLocked,
  liveWalletUsed,
  lockDecision,
  nextUnlockStep,
  planLockClick,
  planLockedKeyDrop,
  planLockedTapAssign,
} from "./wallet-lock.ts";
import { activeWalletUtxoCount, planUnassignSlotToLibrary } from "./key-slots.ts";
import { addLibraryKey } from "./key-library.ts";
import { BIP32 } from "@bitcoinerlab/descriptors";
import type { KeyEntry } from "./miniscript/keys.ts";

function mockStorage() {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: Storage };
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  return store;
}

function xpub(seed: number): string {
  return BIP32.fromSeed(new Uint8Array(64).fill(seed)).derivePath("m/48'/0'/0'/2'").neutered().toBase58();
}

function key(name: string, seed: number): KeyEntry {
  return {
    id: `k_${name}`,
    name,
    fingerprint: seed.toString(16).padStart(8, "0"),
    derivation: "48'/0'/0'/2'",
    xpub: xpub(seed),
    multipath: "<0;1>",
    childPath: "<0;1>/*",
    children: [],
    note: name,
  };
}

describe("wallet usage persistence", () => {
  beforeEach(() => {
    mockStorage();
  });

  it("records Electrum watch UTXOs and spent history per checksum", () => {
    const funded = observationFromWatch({
      checksum: "abcd1234",
      unspents: [{ txid: "aa" }],
      total: 0.1,
      addresses: [{ used: true }],
    });
    assert.equal(funded?.hasUtxos, true);
    observeWalletUsage("abcd1234", funded!);
    assert.equal(walletIsUsed("abcd1234"), true);
    assert.equal(usageFor("abcd1234").hasUtxos, true);

    const spent = observationFromWatch({
      checksum: "abcd1234",
      unspents: [],
      total: 0,
      addresses: [{ used: true }],
    });
    assert.equal(spent?.hasUtxos, false);
    assert.equal(spent?.hasHistory, true);
    observeWalletUsage("abcd1234", spent!);
    const rec = usageFor("abcd1234");
    assert.equal(rec.used, true);
    assert.equal(rec.hasUtxos, false);
    assert.equal(rec.hadActivity, true);
    assert.ok(rec.observedAt > 0);
  });

  it("records Core/Electrum UTXO-scan coins and address history flags", () => {
    const coins = observationFromUtxoScan({
      unspents: [{ txid: "bb" }],
      total: 0.02,
      used: [[false, false]],
    });
    observeWalletUsage("core1111", coins!);
    assert.equal(usageFor("core1111").hasUtxos, true);

    const history = observationFromUtxoScan({
      unspents: [],
      total: 0,
      used: [[true, false]],
    });
    observeWalletUsage("hist2222", history!);
    assert.equal(walletIsUsed("hist2222"), true);
    assert.equal(usageFor("hist2222").hadActivity, true);
    assert.equal(usageFor("hist2222").hasUtxos, false);
  });

  it("keeps used=true after a later empty scan and survives reload from localStorage", () => {
    observeWalletUsage("keep3333", { hasUtxos: true, hasHistory: true, observedAt: 10 });
    observeWalletUsage("keep3333", { hasUtxos: false, hasHistory: false, observedAt: 20 });
    assert.equal(walletIsUsed("keep3333"), true);
    const raw = localStorage.getItem(WALLET_USAGE_KEY);
    const decoded = decodeUsageMap(raw);
    assert.equal(decoded.keep3333?.used, true);
    mockStorage();
    localStorage.setItem(WALLET_USAGE_KEY, raw!);
    assert.equal(readUsageMap().keep3333?.used, true);
  });

  it("does not treat another checksum as used", () => {
    observeWalletUsage("aaaa1111", { hasUtxos: true, hasHistory: true });
    assert.equal(walletIsUsed("bbbb2222"), false);
  });
});

describe("active wallet UTXO count", () => {
  it("counts lastUtxo when lastWatch is missing (Android scan path)", () => {
    assert.equal(
      activeWalletUtxoCount({
        lastWatch: null,
        lastUtxo: { checksum: "abcd", coins: [{}, {}] },
        checksum: "abcd",
      }),
      2,
    );
  });

  it("counts persisted usage when live scans are gone", () => {
    assert.equal(
      activeWalletUtxoCount({
        lastWatch: null,
        lastUtxo: null,
        checksum: "abcd",
        usageHasUtxos: true,
      }),
      1,
    );
  });

  it("still ignores UTXOs from a different checksum", () => {
    assert.equal(
      activeWalletUtxoCount({
        lastWatch: { checksum: "oldwallet", unspents: [{}, {}] },
        lastUtxo: { checksum: "oldwallet", coins: [{}, {}] },
        checksum: "newwallet",
      }),
      0,
    );
  });
});

describe("auto-lock", () => {
  it("locks a used wallet and leaves a fresh cloned target unlocked", () => {
    const used = lockDecision({ checksum: "usedwal1", liveUsed: true });
    assert.equal(used.locked, true);
    assert.equal(used.used, true);
    const cloned = lockDecision({ checksum: "clone999", liveUsed: false, usage: {} });
    assert.equal(cloned.locked, false);
    assert.equal(defaultLocked({ used: false }), false);
  });

  it("treats Electrum history without current coins as used", () => {
    assert.equal(
      liveWalletUsed({
        checksum: "spentwal",
        lastWatch: { checksum: "spentwal", unspents: [], total: 0, addresses: [{ used: true }] },
      }),
      true,
    );
  });

  it("lets a used wallet stay unlocked only for this visit after explicit unlock", () => {
    assert.equal(defaultLocked({ used: true, unlockedThisVisit: true }), false);
    assert.equal(defaultLocked({ used: true, unlockedThisVisit: false }), true);
  });
});

describe("locked key moves", () => {
  it("blocks slot reordering while locked", () => {
    const plan = planLockedKeyDrop({
      locked: true,
      payload: { kind: "slot", name: "D" },
      target: { kind: "slot", name: "A" },
    });
    assert.equal(plan.action, "block-reorder");
  });

  it("opens rotation when a library key is dropped onto a locked slot", () => {
    const plan = planLockedKeyDrop({
      locked: true,
      payload: { kind: "library", id: "lib1" },
      target: { kind: "slot", name: "B" },
    });
    assert.equal(plan.action, "rotate");
    if (plan.action !== "rotate") return;
    assert.equal(plan.slotName, "B");
    assert.equal(plan.notice, "lock.migrateIn");
  });

  it("opens rotation when a wallet key is dragged out of a locked slot", () => {
    const plan = planLockedKeyDrop({
      locked: true,
      payload: { kind: "slot", name: "A", filled: true },
      target: { kind: "library" },
    });
    assert.equal(plan.action, "rotate");
    if (plan.action !== "rotate") return;
    assert.equal(plan.slotName, "A");
    assert.equal(plan.notice, "lock.migrateOut");
  });

  it("opens rotation when tapping a library key onto a locked wallet", () => {
    const plan = planLockedTapAssign({ locked: true, slotName: "C" });
    assert.equal(plan.action, "rotate");
    if (plan.action !== "rotate") return;
    assert.equal(plan.slotName, "C");
  });

  it("still asks for rotation on unassign when locked even if live UTXO count is 0", () => {
    const added = addLibraryKey([], { label: "A", paste: `[00000001/48'/0'/0'/2']${xpub(1)}` });
    assert.equal(added.ok, true);
    const plan = planUnassignSlotToLibrary({
      keys: [key("A", 1), key("B", 2)],
      library: [],
      slotName: "A",
      utxoCount: 0,
      locked: true,
    });
    assert.equal(plan.action, "rotate");
  });
});

describe("unlock flow", () => {
  it("unlocks an unused wallet immediately and warns on a used wallet", () => {
    assert.deepEqual(planLockClick({ locked: true, used: false }), { kind: "unlock-now" });
    assert.deepEqual(planLockClick({ locked: true, used: true }), { kind: "warn" });
    assert.deepEqual(planLockClick({ locked: false, used: false }), { kind: "lock" });
  });

  it("requires backup before confirming unlock of a used wallet", () => {
    assert.equal(nextUnlockStep("warn", "open-backup"), "backup");
    assert.equal(nextUnlockStep("backup", "backup-closed"), "confirm");
    assert.equal(nextUnlockStep("confirm", "confirm"), "idle");
    assert.equal(nextUnlockStep("warn", "confirm"), "warn");
    assert.equal(nextUnlockStep("backup", "cancel"), "idle");
  });
});
