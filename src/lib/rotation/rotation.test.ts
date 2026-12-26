import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BIP32 } from "@bitcoinerlab/descriptors";
import { compileDescriptor } from "../miniscript/compile.ts";
import { compileStages } from "../miniscript/stages.ts";
import type { KeyEntry } from "../miniscript/keys.ts";
import type { PolicySnapshot } from "../policy-library.ts";
import { savePolicy, listPolicies, POLICY_LIBRARY_KEY } from "../policy-library.ts";
import { cloneForRotation, duplicateXpubSlots, replacedKeyNames } from "./clone.ts";
import { assignTargetDestinations, changeGoesToSource, destinationIsForeign } from "./destinations.ts";
import { uniqueWalletName } from "./naming.ts";
import { rotationSpendability } from "./spendability.ts";
import {
  advanceSession,
  decodeSession,
  encodeSession,
  nextStep,
  pauseSession,
  readSession,
  recordTxid,
  resumeSession,
  ROTATION_SESSION_KEY,
  writeSession,
} from "./session.ts";
import type { RotationSession } from "./types.ts";
import { targetReceiveAddresses } from "./addresses.ts";
import { nodeCheckConfirmsTarget, step5Checked, step5ContinueKey } from "./verify.ts";
import { checksumOf } from "../miniscript/checksum.ts";
import { t } from "../i18n.ts";
import { requestExportOpen, useExportDialog } from "../../store/export-dialog.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function xpub(seed: number, path = "m/48'/0'/0'/2'"): string {
  return BIP32.fromSeed(new Uint8Array(64).fill(seed)).derivePath(path).neutered().toBase58();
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
    note: "",
  };
}

const keys = [key("A", 1), key("B", 2), key("C", 3)];

function snap(partial?: Partial<PolicySnapshot>): PolicySnapshot {
  const stages = partial?.stages ?? [{ id: "now", delay: 0, k: 2, keys: ["A", "B", "C"] }];
  const reuse = Boolean(partial?.reuseKeys);
  const { root } = compileStages(stages, reuse, "late");
  return {
    network: "mainnet",
    reuseKeys: reuse,
    nesting: "late",
    mode: "easy",
    outputKind: "segwit",
    taprootKeys: "multi_a",
    maxOlder: 65534,
    policyName: "Haus",
    policyMode: "stages",
    originalDescriptor: "",
    liftWarning: "",
    ...partial,
    stages: partial?.stages ?? stages,
    root: partial?.root ?? root,
    keys: partial?.keys ?? keys,
  };
}

function sessionOf(partial?: Partial<RotationSession>): RotationSession {
  const source = snap();
  return {
    version: 1,
    status: "active",
    step: 2,
    scope: "keys-only",
    selected: [{ name: "A", reason: "routine" }],
    sourceSnapshot: source,
    sourceSavedId: "pol_src",
    sourceChecksum: "abcd1234",
    targetSnapshot: cloneForRotation(source, ["A"], ["Haus"]),
    targetName: "Haus (v2)",
    targetSavedId: null,
    savedTarget: false,
    exported: false,
    recoverySheet: false,
    nodeVerified: false,
    usbVerified: false,
    verifyOverride: false,
    targetAddresses: [],
    txids: [],
    loaded: "target",
    uiNonce: 1,
    ...partial,
  };
}

describe("rotation spendability", () => {
  const twoOfThree = [{ id: "now", delay: 0, k: 2, keys: ["A", "B", "C"] }];
  const withLock = [
    { id: "now", delay: 0, k: 2, keys: ["A", "B", "C"] },
    { id: "later", delay: 12960, k: 1, keys: ["C"] },
  ];

  it("keeps a 2-of-3 spendable when one routine key is rotated", () => {
    const report = rotationSpendability({
      stages: twoOfThree,
      reuse: true,
      keys,
      selected: [{ name: "A", reason: "routine" }],
    });
    assert.equal(report.blocked, false);
    assert.equal(report.timelockOnly, false);
    assert.ok(report.available.includes("B") && report.available.includes("C") && report.available.includes("A"));
  });

  it("treats compromised keys as still able to sign", () => {
    const report = rotationSpendability({
      stages: twoOfThree,
      reuse: true,
      keys,
      selected: [{ name: "B", reason: "compromised" }],
    });
    assert.equal(report.blocked, false);
    assert.ok(report.available.includes("B"));
  });

  it("drops lost keys from the available set", () => {
    const report = rotationSpendability({
      stages: twoOfThree,
      reuse: true,
      keys,
      selected: [{ name: "A", reason: "lost" }],
    });
    assert.equal(report.blocked, false);
    assert.deepEqual(report.lost, ["A"]);
    assert.equal(report.available.includes("A"), false);
  });

  it("blocks 2-of-3 when two keys are lost", () => {
    const report = rotationSpendability({
      stages: twoOfThree,
      reuse: true,
      keys,
      selected: [
        { name: "A", reason: "lost" },
        { name: "B", reason: "lost" },
      ],
    });
    assert.equal(report.blocked, true);
    assert.equal(report.immediateCount, 0);
  });

  it("detects a timelock-only remaining path", () => {
    const report = rotationSpendability({
      stages: withLock,
      reuse: true,
      keys,
      selected: [
        { name: "A", reason: "lost" },
        { name: "B", reason: "lost" },
      ],
    });
    assert.equal(report.blocked, false);
    assert.equal(report.timelockOnly, true);
    assert.equal(report.laterCount, 1);
    assert.equal(report.immediateCount, 0);
  });

  it("rotates several keys at once when the rest still meet the threshold", () => {
    const report = rotationSpendability({
      stages: twoOfThree,
      reuse: true,
      keys,
      selected: [
        { name: "A", reason: "routine" },
        { name: "B", reason: "compromised" },
      ],
    });
    assert.equal(report.blocked, false);
    assert.equal(report.available.length, 3);
  });
});

describe("rotation naming", () => {
  it("picks a unique v2/v3 name so savePolicy cannot overwrite the source", () => {
    assert.equal(uniqueWalletName("Haus", ["Haus"]), "Haus (v2)");
    assert.equal(uniqueWalletName("Haus", ["Haus", "Haus (v2)"]), "Haus (v3)");
    assert.equal(uniqueWalletName("Haus (v2)", ["Haus", "Haus (v2)"]), "Haus (v3)");
  });

  it("clones with a unique name and cleared selected keys", () => {
    const source = snap({ policyName: "Haus" });
    const cloned = cloneForRotation(source, ["B"], ["Haus"]);
    assert.equal(cloned.policyName, "Haus (v2)");
    assert.equal(cloned.outputKind, source.outputKind);
    assert.equal(cloned.taprootKeys, source.taprootKeys);
    assert.equal(cloned.reuseKeys, source.reuseKeys);
    assert.equal(cloned.stages[0]?.k, 2);
    assert.equal(cloned.keys.find((k) => k.name === "B")?.xpub, "");
    assert.equal(cloned.keys.find((k) => k.name === "A")?.xpub, source.keys[0]?.xpub);
    const replaced = replacedKeyNames(source, cloned.keys, ["B"]);
    assert.deepEqual(replaced, []);
    const filled = cloned.keys.map((k) => (k.name === "B" ? { ...k, xpub: xpub(9), fingerprint: "bbbbbbbb" } : k));
    assert.deepEqual(replacedKeyNames(source, filled, ["B"]), ["B"]);
  });

  it("flags duplicate xpub plus identical derivation when reuse is off", () => {
    const a = key("A", 1);
    const b = { ...key("B", 1), derivation: a.derivation, xpub: a.xpub };
    assert.deepEqual(duplicateXpubSlots([a, b], false).sort(), ["A", "B"]);
    assert.deepEqual(duplicateXpubSlots([a, b], true), []);
  });
});

describe("rotation destination override", () => {
  it("assigns distinct fresh target receives and never a source address", () => {
    const source = ["bc1qsource0", "bc1qsource1"];
    const target = ["bc1qtarget0", "bc1qtarget1", "bc1qtarget2"];
    const dests = assignTargetDestinations(3, target, source);
    assert.deepEqual(dests, ["bc1qtarget0", "bc1qtarget1", "bc1qtarget2"]);
    assert.equal(dests.every((d) => destinationIsForeign(d, source)), true);
    assert.equal(changeGoesToSource(dests, source), false);
    assert.equal(changeGoesToSource(["bc1qtarget0", "bc1qsource0"], source), true);
  });

  it("skips a target address that collides with the source wallet", () => {
    const dests = assignTargetDestinations(2, ["bc1qsame", "bc1qnew0", "bc1qnew1"], ["bc1qsame"]);
    assert.deepEqual(dests, ["bc1qnew0", "bc1qnew1"]);
  });

  it("derives receive addresses from a compiled target snapshot", () => {
    const source = snap();
    const compiled = compileDescriptor(source.root!, source.keys, source.reuseKeys, "segwit", "multi_a");
    assert.equal(compiled.ok, true);
    const addrs = targetReceiveAddresses(source, 3);
    assert.equal(addrs.length, 3);
    assert.equal(new Set(addrs).size, 3);
    assert.match(addrs[0] ?? "", /^bc1q/);
  });
});

describe("rotation session persistence", () => {
  it("round-trips a session and ignores corrupt payloads", () => {
    const session = sessionOf();
    const decoded = decodeSession(encodeSession(session));
    assert.equal(decoded?.targetName, "Haus (v2)");
    assert.equal(decoded?.selected[0]?.name, "A");
    assert.equal(decodeSession("{nope"), null);
    assert.equal(decodeSession(JSON.stringify({ version: 1 })), null);
  });

  it("pauses onto the source wallet and resumes the saved step", () => {
    const paused = pauseSession(sessionOf({ step: 4, loaded: "target" }));
    assert.equal(paused.status, "paused");
    assert.equal(paused.loaded, "source");
    assert.equal(paused.step, 4);
    const resumed = resumeSession(paused);
    assert.equal(resumed.status, "active");
    assert.equal(resumed.loaded, "target");
    assert.equal(resumed.step, 4);
  });

  it("skips the edit step for keys-only and records migration txids", () => {
    const keysOnly = sessionOf({ step: 2, scope: "keys-only" });
    assert.equal(nextStep(keysOnly), 4);
    const edits = sessionOf({ step: 2, scope: "keys-and-edits" });
    assert.equal(nextStep(edits), 3);
    const advanced = advanceSession(sessionOf({ step: 5, nodeVerified: true }));
    assert.equal(advanced.step, 6);
    assert.equal(advanced.loaded, "source");
    const withTx = recordTxid(advanced, "aa".repeat(32));
    assert.equal(withTx.txids.length, 1);
    assert.equal(recordTxid(withTx, "aa".repeat(32)).txids.length, 1);
  });

  it("reads and writes the session in storage", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    writeSession(storage, sessionOf({ step: 6, loaded: "source" }));
    assert.equal(readSession(storage)?.step, 6);
    writeSession(storage, null);
    assert.equal(readSession(storage), null);
    assert.equal(mem.has(ROTATION_SESSION_KEY), false);
  });
});

describe("rotation step 5 verification", () => {
  it("labels Continue without check until node or USB passes", () => {
    const unverified = sessionOf({ step: 5, nodeVerified: false, usbVerified: false });
    assert.equal(step5Checked(unverified), false);
    assert.equal(step5ContinueKey(unverified), "rot.nextUnchecked");
    assert.equal(step5ContinueKey(sessionOf({ step: 5, nodeVerified: true })), "rot.nextContinue");
    assert.equal(step5ContinueKey(sessionOf({ step: 5, usbVerified: true })), "rot.nextContinue");
    assert.equal(step5Checked(sessionOf({ step: 5, usbVerified: true })), true);
    assert.equal(t("de", "rot.nextUnchecked"), "Weiter ohne Prüfung");
    assert.equal(t("en", "rot.nextUnchecked"), "Continue without check");
    assert.equal(t("de", "rot.nextContinue"), "Weiter");
    assert.equal(t("en", "rot.nextContinue"), "Continue");
    assert.equal(t("de", "rot.nodeMatch"), "Core bestätigt Descriptor — Adresse stimmt überein");
  });

  it("accepts a Core descriptor check when the derived receive address matches", () => {
    const source = snap();
    const compiled = compileDescriptor(source.root!, source.keys, source.reuseKeys, "segwit", "multi_a");
    assert.equal(compiled.ok, true);
    const descriptor = compiled.ok ? compiled.descriptor : "";
    const addrs = targetReceiveAddresses(source, 1);
    const cs = checksumOf(descriptor);
    assert.equal(
      nodeCheckConfirmsTarget({
        lastCheck: {
          issolvable: true,
          checksum: "deadbeef",
          exportChecksum: cs,
          checksumNote: "receive",
          addresses: addrs,
          source: "core",
        },
        descriptor,
        targetAddress: addrs[0] ?? "",
      }),
      true,
    );
    assert.equal(
      nodeCheckConfirmsTarget({
        lastCheck: {
          issolvable: true,
          checksum: cs,
          exportChecksum: cs,
          checksumNote: "match",
          addresses: ["bc1qnotthetarget"],
          source: "core",
        },
        descriptor,
        targetAddress: addrs[0] ?? "",
      }),
      false,
    );
  });
});

describe("single export / dialog hosts", () => {
  it("opens export through one shared host instead of duplicate window listeners", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const bar = readFileSync(join(root, "components/import-export.tsx"), "utf8");
    const banner = readFileSync(join(root, "components/rotation-banner.tsx"), "utf8");
    const shell = readFileSync(join(root, "components/studio-shell.tsx"), "utf8");
    const hardware = readFileSync(join(root, "components/hardware-usb.tsx"), "utf8");
    const node = readFileSync(join(root, "components/node-rpc.tsx"), "utf8");
    assert.equal(bar.includes("EXPORT_OPEN_EVENT"), false);
    assert.equal(bar.includes("addEventListener"), false);
    assert.equal(banner.includes("EXPORT_OPEN_EVENT"), false);
    assert.equal(banner.includes("Trotzdem weiter"), false);
    assert.equal(banner.includes("rot.anyway"), false);
    assert.match(shell, /ExportDialogHost/);
    assert.match(shell, /HardwareDialogHost/);
    assert.match(shell, /NodeDialogHost/);
    assert.equal((shell.match(/<ExportDialogHost \/>/g) ?? []).length, 1);
    assert.equal((shell.match(/<HardwareDialogHost \/>/g) ?? []).length, 1);
    assert.equal((shell.match(/<NodeDialogHost \/>/g) ?? []).length, 1);
    assert.match(hardware, /export function HardwareDialogHost/);
    assert.match(node, /export function NodeDialogHost/);
    assert.equal(hardware.includes("<HardwareDialogBody />") && hardware.includes("export function HardwareButton"), true);
    const buttonBlock = hardware.slice(hardware.indexOf("export function HardwareButton"), hardware.indexOf("export function HardwareDialogHost"));
    assert.equal(buttonBlock.includes("<Dialog"), false);
  });

  it("requestExportOpen sets a single shared open flag", () => {
    useExportDialog.setState({ open: false });
    requestExportOpen();
    assert.equal(useExportDialog.getState().open, true);
    requestExportOpen();
    assert.equal(useExportDialog.getState().open, true);
    useExportDialog.getState().setOpen(false);
    assert.equal(useExportDialog.getState().open, false);
  });
});

describe("savePolicy name collision", () => {
  it("would overwrite by name, so rotation must mint a new name first", () => {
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
      const source = snap({ policyName: "Haus" });
      savePolicy({ name: "Haus", checksum: "11111111", network: "mainnet", snapshot: source });
      const clash = uniqueWalletName("Haus", listPolicies().map((p) => p.name));
      assert.equal(clash, "Haus (v2)");
      savePolicy({
        name: clash,
        checksum: "22222222",
        network: "mainnet",
        snapshot: { ...source, policyName: clash },
      });
      const names = listPolicies().map((p) => p.name).sort();
      assert.deepEqual(names, ["Haus", "Haus (v2)"]);
      assert.equal(store.has(POLICY_LIBRARY_KEY), true);
    } finally {
      if (prev) g.localStorage = prev;
      else delete g.localStorage;
    }
  });
});
