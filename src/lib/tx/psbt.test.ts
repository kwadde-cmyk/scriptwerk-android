import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { btcToSats, buildPsbt, estimateVbytes, extractSignedTx, feeFromRate, inspectSignatures, mergePsbtSignatures, planPayments, planSpend, samePsbtTransaction, satsToDecimal, sequenceAndLocktime, withPartialSigs, addedSignaturePubkeys, witnessScriptBytes } from "./psbt.ts";
import { broadcastReady, signatureReport } from "./sigs.ts";
import { sha256 } from "./sha256.ts";
import { createQrVideo } from "./qr-video.ts";
import { emptyKey } from "../miniscript/keys.ts";
import { deflateSync } from "node:zlib";
import { UR, UREncoder } from "@ngraveio/bc-ur";

const ADDR = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const TXID = "11".repeat(32);

describe("unsigned psbt", () => {
  it("converts btc to sats without float drift", () => {
    assert.equal(btcToSats(0.1), 10_000_000);
    assert.equal(btcToSats(1.00000001), 100_000_001);
  });

  it("builds a psbt that starts with the psbt magic", () => {
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.01, address: ADDR }],
      payTo: ADDR,
      paySats: 900_000,
      feeSats: 10_000,
      changeAddress: ADDR,
      rbf: true,
    });
    assert.equal(plan.outputs.length, 2);
    assert.equal(plan.outputs[0]!.sats, 900_000);
    assert.equal(plan.feeSats, 10_000);
    const psbt = buildPsbt(plan);
    assert.ok(psbt.startsWith("cHNidP8"));
    assert.ok(psbt.length > 40);
  });

  it("send-all needs no change address", () => {
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 1, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 0,
      feeSats: 2_000,
      sendAll: true,
    });
    assert.equal(plan.outputs.length, 1);
    assert.equal(plan.outputs[0]!.sats, 200_000 - 2_000);
  });

  it("rejects a missing change address when coins are left over", () => {
    assert.throws(
      () =>
        planSpend({
          coins: [{ txid: TXID, vout: 0, amountBtc: 0.01, address: ADDR }],
          payTo: ADDR,
          paySats: 100_000,
          feeSats: 1_000,
        }),
      /tx\.err\.change/,
    );
  });

  it("builds when change is dust and flags it", () => {
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.001, address: ADDR }],
      payments: [{ address: ADDR, sats: 99_500 }],
      feeSats: 200,
    });
    assert.equal(plan.dustChange, true);
    assert.equal(plan.outputs.length, 1);
    assert.equal(plan.feeSats, 500);
    assert.equal(buildPsbt(plan).startsWith("cHNidP"), true);
  });

  it("prices a fee from sat/vB", () => {
    const vb = estimateVbytes({ inputs: 1, outputs: [ADDR, ADDR], sigs: 2, keys: 3 });
    assert.ok(vb > 100 && vb < 400);
    assert.equal(feeFromRate(2, vb), vb * 2);
    assert.equal(feeFromRate(0, vb), 0);
    const policy = "or_i(and_v(v:and_v(v:pk(A1),pk(B1)),older(144)),and_v(v:pk(A),pk(B)))";
    assert.equal(witnessScriptBytes(policy), 147);
    const p2wsh = "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3";
    const full = estimateVbytes({ inputs: 1, outputs: [p2wsh], sigs: 2, keys: 2, scriptBytes: witnessScriptBytes(policy) });
    assert.equal(full, 169);
    assert.equal(feeFromRate(0.25, full), 43);
    assert.equal(satsToDecimal(100_000_001), "1.00000001");
    const report = inspectSignatures(buildPsbt(planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 0,
      feeSats: 2_000,
      sendAll: true,
    })));
    assert.equal(report.inputs.length, 1);
    assert.equal(report.inputs[0]!.pubkeys.length, 0);
    assert.equal(report.inputs[0]!.finalized, false);
  });

  it("keeps a raw signed hex and refuses an unsigned psbt", () => {
    const hex = "0200000001" + "ab".repeat(16);
    assert.equal(extractSignedTx(`  ${hex}  `), hex);
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 0,
      feeSats: 2_000,
      sendAll: true,
    });
    assert.throws(() => extractSignedTx(buildPsbt(plan)), /tx\.err\.unsigned/);
  });

  it("writes older() into nSequence and the tip into nLockTime", () => {
    assert.deepEqual(sequenceAndLocktime({ older: 65534, tip: 968879 }), {
      sequence: 65534,
      locktime: 968879,
    });
    assert.deepEqual(sequenceAndLocktime({ after: 800000, tip: 968879 }), {
      sequence: 0xfffffffd,
      locktime: 968879,
    });
    assert.deepEqual(sequenceAndLocktime({ after: 1_200_000, tip: 968879 }), {
      sequence: 0xfffffffd,
      locktime: 1_200_000,
    });
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 100_000 }],
      feeSats: 2_000,
      changeAddress: ADDR,
      older: 65534,
      tip: 968879,
    });
    assert.equal(plan.sequence, 65534);
    assert.equal(plan.locktime, 968879);
    const raw = Buffer.from(buildPsbt(plan), "base64");
    const txLen = raw[7]!;
    const tx = raw.subarray(8, 8 + txLen);
    assert.equal(tx.subarray(42, 46).readUInt32LE(0), 65534);
    assert.equal(tx.subarray(tx.length - 4).readUInt32LE(0), 968879);
  });

  it("puts the witness script and the derivation into the psbt", () => {
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 100_000 }],
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const pub = "02" + "11".repeat(32);
    const script = "51";
    const psbt = buildPsbt(plan, {
      inputs: [{ address: ADDR, witnessScript: script, derivations: [{ pubkey: pub, fingerprint: "aabbccdd", path: "m/48'/0'/0'/2'/1/0" }] }],
      outputs: [null, { address: ADDR, witnessScript: "", derivations: [{ pubkey: pub, fingerprint: "aabbccdd", path: "m/48'/0'/0'/2'/1/0" }] }],
    });
    const raw = Buffer.from(psbt, "base64");
    assert.ok(raw.includes(Buffer.from("aabbccdd", "hex")));
    assert.ok(raw.includes(Buffer.from(pub, "hex")));
    const hardened = Buffer.alloc(4);
    hardened.writeUInt32LE(0x80000000 + 48);
    assert.ok(raw.includes(hardened));
  });

  it("round-trips through the Ledger signer and keeps partial sigs sorted", async () => {
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 100_000 }],
      feeSats: 2_000,
      changeAddress: ADDR,
      older: 65534,
      tip: 968879,
    });
    const pubA = "02" + "22".repeat(32);
    const pubB = "02" + "11".repeat(32);
    const script = "51";
    const psbt = buildPsbt(plan, {
      inputs: [{
        address: ADDR,
        witnessScript: script,
        derivations: [
          { pubkey: pubB, fingerprint: "bbbbbbbb", path: "m/48'/0'/0'/2'/0/0" },
          { pubkey: pubA, fingerprint: "aaaaaaaa", path: "m/48'/0'/0'/2'/0/0" },
        ],
      }],
      outputs: [null, {
        address: ADDR,
        witnessScript: "",
        derivations: [{ pubkey: pubA, fingerprint: "aaaaaaaa", path: "m/48'/0'/0'/2'/1/0" }],
      }],
    });
    const { PsbtV2 } = await import("ledger-bitcoin");
    const parsed = new PsbtV2();
    parsed.deserialize(Buffer.from(psbt, "base64"));
    assert.equal(parsed.getGlobalTxVersion(), 2);
    assert.equal(parsed.getGlobalFallbackLocktime(), 968879);
    assert.equal(parsed.getInputSequence(0), 65534);
    assert.equal(parsed.getInputWitnessScript(0)?.toString("hex"), script);
    assert.deepEqual(
      [...(parsed.getInputBip32Derivation(0, Buffer.from(pubA, "hex"))?.path ?? [])],
      [0x80000030, 0x80000000, 0x80000000, 0x80000002, 0, 0],
    );
    assert.deepEqual(
      [...(parsed.getOutputBip32Derivation(1, Buffer.from(pubA, "hex"))?.path ?? [])],
      [0x80000030, 0x80000000, 0x80000000, 0x80000002, 1, 0],
    );

    const signed = withPartialSigs(psbt, [
      { input: 0, pubkey: Buffer.from(pubB, "hex"), signature: Buffer.from("aa", "hex") },
      { input: 0, pubkey: Buffer.from(pubA, "hex"), signature: Buffer.from("bb", "hex") },
    ]);
    const again = new PsbtV2();
    again.deserialize(Buffer.from(signed, "base64"));
    assert.equal(again.getInputPartialSig(0, Buffer.from(pubA, "hex"))?.toString("hex"), "bb");
    assert.equal(again.getInputPartialSig(0, Buffer.from(pubB, "hex"))?.toString("hex"), "aa");
    const report = inspectSignatures(signed);
    assert.deepEqual(report.inputs[0]!.pubkeys, [pubB, pubA]);
    assert.equal(report.inputs[0]!.derivations.find((d) => d.pubkey === pubA)?.fingerprint, "aaaaaaaa");
    assert.equal(report.inputs[0]!.derivations.find((d) => d.pubkey === pubA)?.path, "m/48'/0'/0'/2'/0/0");
    assert.deepEqual(addedSignaturePubkeys(psbt, signed), [pubB, pubA]);
    assert.deepEqual(addedSignaturePubkeys(signed, signed), []);
    const keys = [
      { ...emptyKey("A"), fingerprint: "aaaaaaaa", note: "Ledger" },
      { ...emptyKey("B"), fingerprint: "bbbbbbbb", note: "BitBox" },
      { ...emptyKey("C"), fingerprint: "cccccccc", note: "Coldcard" },
    ];
    const onlyA = withPartialSigs(psbt, [{ input: 0, pubkey: Buffer.from(pubA, "hex"), signature: Buffer.from("bb", "hex") }]);
    const status = signatureReport(onlyA, {
      keys,
      stages: [{ id: "s", delay: 0, k: 2, keys: ["A", "B", "C"] }],
      reuse: false,
      pathIndex: 0,
    });
    assert.deepEqual(status.inputs[0]!.present.map((p) => p.label), ["Ledger"]);
    assert.equal(status.inputs[0]!.haveOnPath, 1);
    assert.equal(status.inputs[0]!.need, 2);
    assert.equal(status.inputs[0]!.pathReady, false);
    assert.deepEqual(status.inputs[0]!.missing, ["BitBox", "Coldcard"]);
  });

  it("names partial sigs from xpubs when the PSBT dropped BIP32 derivations", async () => {
    const { BIP32Factory } = await import("bip32");
    const ecc = await import("@bitcoinerlab/secp256k1");
    const api = BIP32Factory(ecc as never);
    const xA = "xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8";
    const xB = "xpub68Gmy5EdvgibQVfPdqkBBCHxA5htiqg55crXYuXoQRKfDBFA1WEjWgP6LHhwBZeNK1VTsfTFUHCdrfp1bgwQ9xv5ski8PX9rL2dZXvgGDnw";
    const pubA = Buffer.from(api.fromBase58(xA).derive(0).derive(0).publicKey).toString("hex");
    const pubB = Buffer.from(api.fromBase58(xB).derive(0).derive(0).publicKey).toString("hex");
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 100_000 }],
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const bare = buildPsbt(plan, {
      inputs: [{ address: ADDR, witnessScript: "51", derivations: [] }],
    });
    const signed = withPartialSigs(bare, [
      { input: 0, pubkey: Buffer.from(pubA, "hex"), signature: Buffer.from("aa", "hex") },
      { input: 0, pubkey: Buffer.from(pubB, "hex"), signature: Buffer.from("bb", "hex") },
    ]);
    const keys = [
      { ...emptyKey("A"), fingerprint: "aaaaaaaa", xpub: xA, derivation: "48'/0'/0'/2'", note: "Ledger" },
      { ...emptyKey("B"), fingerprint: "bbbbbbbb", xpub: xB, derivation: "48'/0'/0'/2'", note: "DIY Love" },
    ];
    const stages = [{ id: "s", delay: 0, k: 2, keys: ["A", "B"] }];
    const both = signatureReport(signed, { keys, stages, reuse: true, pathIndex: 0 });
    assert.deepEqual(both.inputs[0]!.present.map((p) => p.label).sort(), ["DIY Love", "Ledger"]);
    assert.equal(both.inputs[0]!.present.every((p) => p.onPath), true);
    assert.deepEqual(both.inputs[0]!.missing, []);
    assert.equal(both.inputs[0]!.pathReady, true);
    const half = signatureReport(
      withPartialSigs(bare, [{ input: 0, pubkey: Buffer.from(pubA, "hex"), signature: Buffer.from("aa", "hex") }]),
      { keys, stages, reuse: true, pathIndex: 0 },
    );
    assert.deepEqual(half.inputs[0]!.present.map((p) => p.label), ["Ledger"]);
    assert.deepEqual(half.inputs[0]!.missing, ["DIY Love"]);
    assert.equal(half.inputs[0]!.haveOnPath, 1);
    assert.equal(half.inputs[0]!.pathReady, false);
  });

  it("merges partial signatures of the same transaction", () => {
    const plan = planPayments({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 100_000 }],
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const psbt = buildPsbt(plan, {
      inputs: [{ address: ADDR, witnessScript: "51", derivations: [] }],
    });
    const pubA = "02" + "aa".repeat(32);
    const pubB = "03" + "bb".repeat(32);
    const ledger = withPartialSigs(psbt, [{ input: 0, pubkey: Buffer.from(pubA, "hex"), signature: Buffer.from("11", "hex") }]);
    const diy = withPartialSigs(psbt, [{ input: 0, pubkey: Buffer.from(pubB, "hex"), signature: Buffer.from("22", "hex") }]);
    const merged = mergePsbtSignatures(diy, ledger);
    assert.equal(samePsbtTransaction(diy, ledger), true);
    assert.deepEqual(inspectSignatures(merged).inputs[0]!.pubkeys.sort(), [pubA, pubB].sort());
    assert.equal(mergePsbtSignatures("", ledger), ledger);
    assert.equal(mergePsbtSignatures(diy, ""), diy);
    const other = buildPsbt(planPayments({
      coins: [{ txid: TXID, vout: 1, amountBtc: 0.002, address: ADDR }],
      payments: [{ address: ADDR, sats: 50_000 }],
      feeSats: 1_000,
      changeAddress: ADDR,
    }), { inputs: [{ address: ADDR, witnessScript: "51", derivations: [] }] });
    assert.equal(samePsbtTransaction(ledger, other), false);
    assert.equal(mergePsbtSignatures(diy, other), other);
  });
});

describe("finalize partial signatures", () => {
  it("builds a raw transaction from a signed miniscript without a final witness", () => {
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 100_000,
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const keyA = Uint8Array.from([0x02, ...new Array(32).fill(0x11)]);
    const keyB = Uint8Array.from([0x03, ...new Array(32).fill(0x22)]);
    const script = Uint8Array.from([keyA.length, ...keyA, 0xad, keyB.length, ...keyB, 0xac]);
    const bare = buildPsbt(plan, {
      inputs: [{ address: ADDR, witnessScript: Buffer.from(script).toString("hex"), derivations: [] }],
    });
    assert.throws(() => extractSignedTx(bare), /tx\.err\.unsigned/);
    const sigA = Uint8Array.from([0x30, 0x05, 1, 2, 3, 4, 1]);
    const sigB = Uint8Array.from([0x30, 0x05, 5, 6, 7, 8, 1]);
    const signed = withPartialSigs(bare, [
      { input: 0, pubkey: keyA, signature: sigA },
      { input: 0, pubkey: keyB, signature: sigB },
    ]);
    const hex = extractSignedTx(signed);
    assert.equal(hex.includes(Buffer.from(sigB).toString("hex")), true);
    assert.equal(hex.includes(Buffer.from(sigA).toString("hex")), true);
    assert.equal(hex.includes(Buffer.from(script).toString("hex")), true);
  });

  it("spends the open branch when a later timelock also has signatures", () => {
    const keyA = Uint8Array.from([0x02, ...new Array(32).fill(0x11)]);
    const keyB = Uint8Array.from([0x03, ...new Array(32).fill(0x22)]);
    const script = Uint8Array.from([
      0x63,
      keyA.length,
      ...keyA,
      0xad,
      0x01,
      144,
      0xb2,
      0x67,
      keyB.length,
      ...keyB,
      0xac,
      0x68,
    ]);
    const sigA = Uint8Array.from([0x30, 0x05, 1, 2, 3, 4, 1]);
    const sigB = Uint8Array.from([0x30, 0x05, 5, 6, 7, 8, 1]);
    const spot = { address: ADDR, witnessScript: Buffer.from(script).toString("hex"), derivations: [] as [] };
    const coins = [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }];
    const now = planSpend({ coins, payTo: ADDR, paySats: 100_000, feeSats: 2_000, changeAddress: ADDR });
    const open = extractSignedTx(
      withPartialSigs(buildPsbt(now, { inputs: [spot] }), [
        { input: 0, pubkey: keyA, signature: sigA },
        { input: 0, pubkey: keyB, signature: sigB },
      ]),
    );
    assert.equal(open.includes(Buffer.from(sigB).toString("hex")), true);
    assert.equal(open.includes(Buffer.from(sigA).toString("hex")), false);
    const later = planSpend({ coins, payTo: ADDR, paySats: 100_000, feeSats: 2_000, changeAddress: ADDR, older: 144, tip: 1_000 });
    const locked = extractSignedTx(
      withPartialSigs(buildPsbt(later, { inputs: [spot] }), [
        { input: 0, pubkey: keyA, signature: sigA },
        { input: 0, pubkey: keyB, signature: sigB },
      ]),
    );
    assert.equal(locked.includes(Buffer.from(sigA).toString("hex")), true);
  });
});

describe("qr video", () => {
  it("joins a Specter QR video and a BBQr into one PSBT", async () => {
    const specter = createQrVideo();
    assert.equal((await specter.push("p2of2 dP8=")).payload, undefined);
    const joined = await specter.push("p1of2 cHNi");
    assert.equal(joined.payload, "cHNidP8=");
    assert.equal(joined.got, 2);
    assert.equal(joined.total, 2);

    const bb = createQrVideo();
    await bb.push("B$H$P$2/2$74ff");
    const done = await bb.push("B$H$P$1/2$707362");
    assert.equal(done.payload, "cHNidP8=");
  });

  it("inflates a zlib BBQr and reassembles a UR video", async () => {
    const raw = Buffer.from("psbt\xffhi");
    const z = deflateSync(raw);
    let bits = "";
    for (const byte of z) bits += byte.toString(2).padStart(8, "0");
    while (bits.length % 5) bits += "0";
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let b32 = "";
    for (let i = 0; i < bits.length; i += 5) b32 += alphabet[Number.parseInt(bits.slice(i, i + 5), 2)];
    const video = createQrVideo();
    const inflated = await video.push(`B$Z$P$1/1$${b32}`);
    assert.equal(Buffer.from(inflated.payload ?? "", "base64").toString("utf8"), "psbt\xffhi");

    const ur = UR.fromBuffer(raw);
    const enc = new UREncoder(ur, 20);
    const frames: string[] = [];
    const collector = createQrVideo();
    let result = "";
    for (let i = 0; i < 40 && !result; i++) {
      frames.push(enc.nextPart());
      const step = await collector.push(frames[frames.length - 1]!);
      result = step.payload ?? "";
    }
    assert.equal(Buffer.from(result, "base64").toString("utf8"), "psbt\xffhi");
  });
});

describe("2-of-2 broadcast readiness", () => {
  const stages = [{ id: "s", delay: 0, k: 2, keys: ["A", "B"] }];
  const keys = [
    { ...emptyKey("A"), fingerprint: "aaaaaaaa", note: "DIY Love" },
    { ...emptyKey("B"), fingerprint: "bbbbbbbb", note: "Coldcard" },
  ];
  const opts = { keys, stages, reuse: false, pathIndex: 0 };
  const keyA = Uint8Array.from([0x02, ...new Array(32).fill(0x11)]);
  const keyB = Uint8Array.from([0x03, ...new Array(32).fill(0x22)]);
  const script = Uint8Array.from([keyA.length, ...keyA, 0xad, keyB.length, ...keyB, 0xac]);
  const sigA = Uint8Array.from([0x30, 0x05, 1, 2, 3, 4, 1]);
  const sigB = Uint8Array.from([0x30, 0x05, 5, 6, 7, 8, 1]);
  const hex = (data: Uint8Array) => Buffer.from(data).toString("hex");

  function twoOfTwoPsbt(inputs = 1) {
    const coins = Array.from({ length: inputs }, (_, i) => ({ txid: TXID, vout: i, amountBtc: 0.002, address: ADDR }));
    const plan = planSpend({
      coins,
      payTo: ADDR,
      paySats: 100_000,
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    return buildPsbt(plan, {
      inputs: coins.map(() => ({
        address: ADDR,
        witnessScript: hex(script),
        derivations: [
          { pubkey: hex(keyA), fingerprint: "aaaaaaaa", path: "m/48'/0'/0'/2'/0/0" },
          { pubkey: hex(keyB), fingerprint: "bbbbbbbb", path: "m/48'/0'/0'/2'/0/0" },
        ],
      })),
    });
  }

  it("keeps broadcast locked when a 2-of-2 has only one signature", () => {
    const half = withPartialSigs(twoOfTwoPsbt(), [{ input: 0, pubkey: keyA, signature: sigA }]);
    const status = signatureReport(half, opts);
    assert.equal(status.inputs[0]!.haveOnPath, 1);
    assert.equal(status.inputs[0]!.need, 2);
    assert.equal(status.inputs[0]!.pathReady, false);
    assert.equal(broadcastReady(half, opts), false);
    assert.throws(() => extractSignedTx(half), /tx\.err\.unsigned/);
    const full = withPartialSigs(half, [{ input: 0, pubkey: keyB, signature: sigB }]);
    assert.equal(signatureReport(full, opts).inputs[0]!.pathReady, true);
    assert.equal(broadcastReady(full, opts), true);
    assert.ok(extractSignedTx(full).length > 20);
  });

  it("does not count A and A1 aliases of one master key as two signatures", () => {
    const reuseStages = [
      { id: "now", delay: 0, k: 2, keys: ["A", "B"] },
      { id: "later", delay: 144, k: 2, keys: ["A", "B"] },
    ];
    const keyA1 = Uint8Array.from([0x02, ...new Array(32).fill(0x33)]);
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 100_000,
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const bare = buildPsbt(plan, {
      inputs: [{
        address: ADDR,
        witnessScript: hex(script),
        derivations: [
          { pubkey: hex(keyA), fingerprint: "aaaaaaaa", path: "m/48'/0'/0'/2'/0/0" },
          { pubkey: hex(keyA1), fingerprint: "aaaaaaaa", path: "m/48'/0'/1'/2'/0/0" },
          { pubkey: hex(keyB), fingerprint: "bbbbbbbb", path: "m/48'/0'/0'/2'/0/0" },
        ],
      }],
    });
    const mixed = withPartialSigs(bare, [
      { input: 0, pubkey: keyA, signature: sigA },
      { input: 0, pubkey: keyA1, signature: sigA },
    ]);
    const status = signatureReport(mixed, { keys, stages: reuseStages, reuse: false, pathIndex: 0 });
    assert.deepEqual(status.inputs[0]!.present.map((p) => p.label).sort(), ["DIY Love", "DIY Love A1"]);
    assert.equal(status.inputs[0]!.present.filter((p) => p.onPath).length, 1);
    assert.equal(status.inputs[0]!.haveOnPath, 1);
    assert.deepEqual(status.inputs[0]!.missing, ["Coldcard"]);
    assert.equal(status.inputs[0]!.pathReady, false);
    assert.equal(broadcastReady(mixed, { keys, stages: reuseStages, reuse: false, pathIndex: 0 }), false);
  });

  it("stays locked until every input of a 2-of-2 has both signatures", () => {
    const bare = twoOfTwoPsbt(2);
    const oneInput = withPartialSigs(bare, [
      { input: 0, pubkey: keyA, signature: sigA },
      { input: 0, pubkey: keyB, signature: sigB },
      { input: 1, pubkey: keyA, signature: sigA },
    ]);
    const half = signatureReport(oneInput, opts);
    assert.equal(half.inputs[0]!.pathReady, true);
    assert.equal(half.inputs[1]!.pathReady, false);
    assert.equal(broadcastReady(oneInput, opts), false);
    const both = withPartialSigs(oneInput, [{ input: 1, pubkey: keyB, signature: sigB }]);
    assert.equal(signatureReport(both, opts).inputs.every((input) => input.pathReady), true);
    assert.equal(broadcastReady(both, opts), true);
  });

  it("finalizes Taproot multi_a 2-of-2 only after both script-path signatures", () => {
    const xA = Uint8Array.from(new Array(32).fill(0x11));
    const xB = Uint8Array.from(new Array(32).fill(0x22));
    const leaf = Uint8Array.from([0x20, ...xA, 0xac, 0x20, ...xB, 0xba, 0x52, 0x9c]);
    const tapSigA = Uint8Array.from(new Array(64).fill(0xa1));
    const tapSigB = Uint8Array.from(new Array(64).fill(0xb2));
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 100_000,
      feeSats: 2_000,
      changeAddress: ADDR,
    });
    const bare = buildPsbt(plan, {
      inputs: [{
        address: ADDR,
        witnessScript: "",
        tapInternal: "51".repeat(32),
        tapLeaves: [{ script: hex(leaf), controlBlock: `c0${"51".repeat(32)}`, version: 0xc0 }],
        derivations: [
          { pubkey: hex(xA), fingerprint: "aaaaaaaa", path: "m/48'/0'/0'/2'/0/0" },
          { pubkey: hex(xB), fingerprint: "bbbbbbbb", path: "m/48'/0'/0'/2'/0/0" },
        ],
      }],
    });
    const half = withPartialSigs(bare, [{ input: 0, pubkey: xA, signature: tapSigA }]);
    assert.equal(inspectSignatures(half).inputs[0]!.pubkeys.length, 1);
    assert.equal(broadcastReady(half, opts), false);
    const full = withPartialSigs(half, [{ input: 0, pubkey: xB, signature: tapSigB }]);
    assert.equal(signatureReport(full, opts).inputs[0]!.pathReady, true);
    assert.equal(broadcastReady(full, opts), true);
    const tx = extractSignedTx(full);
    assert.equal(tx.includes(hex(tapSigA)), true);
    assert.equal(tx.includes(hex(tapSigB)), true);
    assert.equal(tx.includes(hex(leaf)), true);
  });

  it("still finalizes Taproot key-path and native SegWit wpkh with one signature", () => {
    const plan = planSpend({
      coins: [{ txid: TXID, vout: 0, amountBtc: 0.002, address: ADDR }],
      payTo: ADDR,
      paySats: 0,
      feeSats: 2_000,
      sendAll: true,
    });
    const tapBare = buildPsbt(plan, {
      inputs: [{
        address: ADDR,
        witnessScript: "",
        tapInternal: hex(Uint8Array.from(new Array(32).fill(0x11))),
        tapLeaves: [],
        derivations: [{ pubkey: "11".repeat(32), fingerprint: "aaaaaaaa", path: "m/86'/0'/0'/0/0" }],
      }],
    });
    const tapSigned = withPartialSigs(tapBare, [{
      input: 0,
      pubkey: Uint8Array.from(new Array(32).fill(0x11)),
      signature: Uint8Array.from(new Array(64).fill(0xcc)),
    }]);
    const tapOpts = { keys: [keys[0]!], stages: [{ id: "k", delay: 0, k: 1, keys: ["A"] }], reuse: false, pathIndex: 0 };
    assert.equal(broadcastReady(tapSigned, tapOpts), true);
    assert.equal(extractSignedTx(tapSigned).includes("cc".repeat(64)), true);

    const wpkhBare = buildPsbt(plan, {
      inputs: [{
        address: ADDR,
        witnessScript: "",
        derivations: [{ pubkey: hex(keyA), fingerprint: "aaaaaaaa", path: "m/84'/0'/0'/0/0" }],
      }],
    });
    const wpkhSigned = withPartialSigs(wpkhBare, [{ input: 0, pubkey: keyA, signature: sigA }]);
    assert.equal(broadcastReady(wpkhSigned, tapOpts), true);
    assert.equal(extractSignedTx(wpkhSigned).includes(hex(sigA)), true);
  });

  it("hashes SHA-256 for TapLeaf commitments", () => {
    assert.equal(Buffer.from(sha256(new Uint8Array())).toString("hex"), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
