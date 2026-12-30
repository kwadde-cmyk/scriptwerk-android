import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BIP32, Output } from "@bitcoinerlab/descriptors";
import { observationFromUtxoScan } from "../wallet-usage.ts";
import { expandDescriptorSpots } from "../../../scripts/electrum-proxy.mjs";
import {
  groupUsedFlags,
  mapElectrumScan,
  mapElectrumUnspents,
  nativeExpandSpots,
} from "./native-electrum.ts";

function accountKey(fill: number): { xpub: string; fp: string } {
  const node = BIP32.fromSeed(new Uint8Array(64).fill(fill));
  return {
    xpub: node.neutered().toBase58(),
    fp: Buffer.from(node.fingerprint).toString("hex"),
  };
}

const KEY_A = accountKey(1);
const KEY_B = accountKey(2);
const WPKH = `wpkh([${KEY_A.fp}/84h/0h/0h]${KEY_A.xpub}/<0;1>/*)`;
const WSH = `wsh(multi(2,[${KEY_A.fp}/48h/0h/0h/2h]${KEY_A.xpub}/<0;1>/*,[${KEY_B.fp}/48h/0h/0h/2h]${KEY_B.xpub}/<0;1>/*))`;
const TR_KEY = `tr([${KEY_A.fp}/86h/0h/0h]${KEY_A.xpub}/<0;1>/*)`;
const TR_TREE = `tr([${KEY_A.fp}/86h/0h/0h]${KEY_A.xpub}/<0;1>/*,{pk([${KEY_B.fp}/86h/0h/0h]${KEY_B.xpub}/<0;1>/*),pk([${KEY_A.fp}/86h/0h/0h]${KEY_A.xpub}/<0;1>/*)})`;

function addrOf(descriptor: string, change: number, index: number): string {
  const body = descriptor.replace(/\/<(\d+);(\d+)>(\/\*)?/g, (_m, a, b, star) => `/${change ? b : a}${star ?? "/*"}`);
  return new Output({ descriptor: body.replace(/#[a-z0-9]+$/i, ""), index, checksumRequired: false }).getAddress();
}

describe("mapElectrumScan usage and history", () => {
  const hashes = [
    { address: "bc1qfunded", scripthash: "aa" },
    { address: "bc1qspent", scripthash: "bb" },
    { address: "bc1qempty", scripthash: "cc" },
  ];

  it("reports UTXOs and marks funded addresses used", () => {
    const rows = [
      { height: 800000 },
      [{ tx_hash: "11".repeat(32), tx_pos: 1, value: 15000, height: 799990 }],
      [],
      [],
      [],
      [],
      [],
    ];
    const scanned = mapElectrumScan(hashes, rows);
    assert.equal(scanned.height, 800000);
    assert.equal(scanned.unspents.length, 1);
    assert.equal(scanned.unspents[0]?.address, "bc1qfunded");
    assert.equal(scanned.unspents[0]?.amount, 0.00015);
    assert.deepEqual(scanned.usedFlat, [true, false, false]);
    const obs = observationFromUtxoScan({
      unspents: scanned.unspents,
      total: scanned.total,
      used: groupUsedFlags([3], scanned.usedFlat),
    });
    assert.equal(obs?.hasUtxos, true);
    assert.equal(obs?.hasHistory, true);
  });

  it("marks spent-only history as used even when listunspent is empty", () => {
    const rows = [
      { height: 800000 },
      [],
      [],
      [],
      [],
      [{ tx_hash: "22".repeat(32), height: 12 }],
      [],
    ];
    const scanned = mapElectrumScan(hashes, rows);
    assert.equal(scanned.unspents.length, 0);
    assert.equal(scanned.total, 0);
    assert.deepEqual(scanned.usedFlat, [false, true, false]);
    const used = groupUsedFlags([1, 2], scanned.usedFlat);
    assert.deepEqual(used, [[false], [true, false]]);
    const obs = observationFromUtxoScan({ unspents: scanned.unspents, total: scanned.total, used });
    assert.equal(obs?.hasUtxos, false);
    assert.equal(obs?.hasHistory, true);
  });

  it("leaves unused addresses unmarked so a fresh wallet stays unlocked", () => {
    const rows = [{ height: 1 }, [], [], [], [], [], []];
    const scanned = mapElectrumScan(hashes, rows);
    assert.deepEqual(scanned.usedFlat, [false, false, false]);
    const obs = observationFromUtxoScan({
      unspents: scanned.unspents,
      total: 0,
      used: [scanned.usedFlat],
    });
    assert.equal(obs?.hasUtxos, false);
    assert.equal(obs?.hasHistory, false);
  });

  it("keeps mapElectrumUnspents compatible with the previous unspent shape", () => {
    const rows = [
      { height: 42 },
      [{ tx_hash: "ab", tx_pos: 0, value: 100000000, height: 40 }],
    ];
    const mapped = mapElectrumUnspents([{ address: "bc1qfunded", scripthash: "aa" }], rows);
    assert.equal(mapped.height, 42);
    assert.equal(mapped.total, 1);
    assert.equal(mapped.unspents[0]?.txid, "ab");
    assert.equal(mapped.used, undefined);
  });
});

describe("nativeExpandSpots matches the web Electrum expand", () => {
  async function both(descriptor: string) {
    const spots = [
      { change: 0, index: 0 },
      { change: 1, index: 0 },
    ];
    const native = await nativeExpandSpots(descriptor, spots);
    const web = JSON.parse((await expandDescriptorSpots(descriptor, spots)).body).result.items;
    return { native, web, spots };
  }

  it("keeps Native SegWit wpkh addresses, scripts, and derivations", async () => {
    const { native, web } = await both(WPKH);
    assert.equal(native[0]?.address, addrOf(WPKH, 0, 0));
    assert.equal(native[1]?.address, addrOf(WPKH, 1, 0));
    assert.equal(native[0]?.witnessScript, "");
    assert.equal(native[0]?.tapInternal, "");
    assert.deepEqual(native[0]?.tapLeaves, []);
    assert.equal(native[0]?.derivations.length, 1);
    assert.equal(native[0]?.derivations[0]?.pubkey.length, 66);
    assert.deepEqual(native, web);
  });

  it("keeps Native SegWit wsh witness scripts", async () => {
    const { native, web } = await both(WSH);
    assert.equal(native[0]?.address, addrOf(WSH, 0, 0));
    assert.match(native[0]?.address ?? "", /^bc1q/);
    assert.equal((native[0]?.witnessScript ?? "").length > 0, true);
    assert.equal(native[0]?.tapInternal, "");
    assert.equal(native[0]?.derivations.length, 2);
    assert.deepEqual(native, web);
  });

  it("fills Taproot tr(KEY) key-path internals without inventing script leaves", async () => {
    const { native, web } = await both(TR_KEY);
    assert.equal(native[0]?.address, addrOf(TR_KEY, 0, 0));
    assert.match(native[0]?.address ?? "", /^bc1p/);
    assert.equal(native[0]?.tapInternal?.length, 64);
    assert.deepEqual(native[0]?.tapLeaves, []);
    assert.equal((native[0]?.derivations.length ?? 0) >= 1, true);
    assert.notEqual(native[0]?.tapInternal, native[1]?.tapInternal);
    assert.deepEqual(native, web);
  });

  it("fills Taproot script-path internals, leaves, and x-only derivations", async () => {
    const { native, web } = await both(TR_TREE);
    assert.equal(native[0]?.address, addrOf(TR_TREE, 0, 0));
    assert.equal(native[0]?.tapInternal?.length, 64);
    assert.equal((native[0]?.tapLeaves?.length ?? 0) >= 2, true);
    assert.equal((native[0]?.tapLeaves?.[0]?.controlBlock.length ?? 0) >= 66, true);
    assert.equal(native[0]?.derivations.some((d) => d.pubkey.length === 64), true);
    assert.deepEqual(native, web);
  });
});
