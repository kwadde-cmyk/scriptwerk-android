import { compileMiniscript } from "@bitcoinerlab/miniscript";
import { scriptPubKeyFromAddress } from "../electrum.ts";
import { taggedHash } from "./sha256.ts";

const DUST_SATS = 546;
const RBF_SEQUENCE = 0xfffffffd;
const FINAL_SEQUENCE = 0xffffffff;

/** nSequence and nLockTime a signer needs in order to see the chosen miniscript branch. */
export function sequenceAndLocktime(opts: {
  older?: number;
  after?: number;
  tip?: number;
  rbf?: boolean;
}): { sequence: number; locktime: number } {
  const older = Math.max(0, Math.floor(Number(opts.older) || 0));
  const after = Math.max(0, Math.floor(Number(opts.after) || 0));
  const tip = Math.max(0, Math.floor(Number(opts.tip) || 0));
  const sequence =
    older > 0 ? Math.min(older, 0xffff) : opts.rbf === false ? FINAL_SEQUENCE : RBF_SEQUENCE;
  if (sequence === FINAL_SEQUENCE) return { sequence, locktime: 0 };
  const locktime = after > 0 ? Math.max(after, tip) : tip;
  return { sequence, locktime };
}

export type SpendCoin = {
  txid: string;
  vout: number;
  amountBtc: number;
  address: string;
};

export type SpendPlan = {
  inputs: SpendCoin[];
  outputs: { address: string; sats: number }[];
  feeSats: number;
  inputSats: number;
  rbf: boolean;
  sequence: number;
  locktime: number;
  dustChange?: boolean;
};

export function satsFromDecimal(text: string): number {
  const t = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,8})?$/.test(t)) return Number.NaN;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100_000_000 + Number(frac.padEnd(8, "0").slice(0, 8));
}

export function satsToDecimal(sats: number): string {
  const n = Math.max(0, Math.floor(sats));
  const whole = Math.floor(n / 100_000_000);
  const frac = String(n % 100_000_000).padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

export function btcToSats(btc: number): number {
  if (!Number.isFinite(btc) || btc < 0) return 0;
  const [whole, frac = ""] = btc.toFixed(8).split(".");
  return Number(whole) * 100_000_000 + Number(frac.padEnd(8, "0").slice(0, 8));
}

/** Virtual bytes for a segwit spend. `scriptBytes` is the full witness script, not just the branch being spent. */
export function estimateVbytes(opts: { inputs: number; outputs: string[]; sigs: number; keys: number; scriptBytes?: number; taproot?: boolean; taprootTree?: boolean }): number {
  if (opts.taprootTree) {
    const inputs = Math.max(0, Math.floor(opts.inputs));
    let outputs = 0;
    for (const address of opts.outputs) outputs += outputVbytes(address);
    const script = opts.scriptBytes && opts.scriptBytes > 0 ? Math.floor(opts.scriptBytes) : 35;
    const control = 33 + 32;
    const witness = 1 + 65 + 1 + script + 1 + control;
    const nonWitness = 4 + 1 + inputs * 41 + 1 + outputs + 4;
    const weight = nonWitness * 4 + 2 + inputs * witness;
    return Math.max(1, Math.ceil(weight / 4));
  }
  if (opts.taproot) {
    const inputs = Math.max(0, Math.floor(opts.inputs));
    let outputs = 0;
    for (const address of opts.outputs) outputs += outputVbytes(address);
    const witness = 1 + 65;
    const nonWitness = 4 + 1 + inputs * 41 + 1 + outputs + 4;
    const weight = nonWitness * 4 + 2 + inputs * witness;
    return Math.max(1, Math.ceil(weight / 4));
  }
  const inputs = Math.max(0, Math.floor(opts.inputs));
  const sigs = Math.max(1, Math.floor(opts.sigs));
  const keys = Math.max(sigs, Math.floor(opts.keys));
  const script = opts.scriptBytes && opts.scriptBytes > 0 ? Math.floor(opts.scriptBytes) : keys * 35 + 15;
  const witness = 1 + sigs * 74 + 1 + script;
  let outputs = 0;
  for (const address of opts.outputs) outputs += outputVbytes(address);
  const nonWitness = 4 + 1 + inputs * 41 + 1 + outputs + 4;
  const weight = nonWitness * 4 + 2 + inputs * witness;
  return Math.max(1, Math.ceil(weight / 4));
}

const scriptLenCache = new Map<string, number>();

/** Byte length of the compiled witness script. Same for every address of the policy. */
export function witnessScriptBytes(miniscript: string): number {
  const src = miniscript.trim();
  if (!src) return 0;
  const cached = scriptLenCache.get(src);
  if (cached != null) return cached;
  let len = 0;
  try {
    const compiled = compileMiniscript(withDummyKeys(src));
    if (compiled.asm) len = asmBytes(compiled.asm);
  } catch {
    len = 0;
  }
  scriptLenCache.set(src, len);
  return len;
}

function withDummyKeys(miniscript: string): string {
  let n = 0;
  const key = () => {
    n += 1;
    return `02${n.toString(16).padStart(2, "0")}${"11".repeat(31)}`;
  };
  return miniscript
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\/(?:\*|<\d+(?:;\d+)*>)(?:\/\*)?/g, "")
    .replace(/[txyzuv]pub[1-9A-HJ-NP-Za-km-z]+/gi, key)
    .replace(/\b[A-Za-z_][A-Za-z0-9_]*\b(?!\s*[(:])/g, key);
}

function asmBytes(asm: string): number {
  let n = 0;
  for (const tok of asm.split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith("<") && tok.endsWith(">")) {
      const len = (tok.length - 2) / 2;
      n += (len < 76 ? 1 : len < 256 ? 2 : 3) + len;
    } else n += 1;
  }
  return n;
}

export function feeFromRate(satPerVb: number, vbytes: number): number {
  if (!Number.isFinite(satPerVb) || satPerVb <= 0 || !Number.isFinite(vbytes) || vbytes < 1) return 0;
  return Math.max(1, Math.ceil(satPerVb * vbytes));
}

function outputVbytes(address: string): number {
  try {
    const script = scriptPubKeyFromAddress(address.trim()).length / 2;
    if (script > 0) return 8 + 1 + script;
  } catch {
    /* unknown address: assume p2wsh */
  }
  return 43;
}

export function planSpend(opts: {
  coins: SpendCoin[];
  payTo: string;
  paySats: number;
  feeSats: number;
  changeAddress?: string;
  sendAll?: boolean;
  rbf?: boolean;
  older?: number;
  after?: number;
  tip?: number;
}): SpendPlan {
  const inputs = opts.coins.filter((c) => c.txid && c.address && c.amountBtc > 0);
  if (!inputs.length) throw new Error("tx.needCoins");
  const payTo = opts.payTo.trim();
  if (!payTo) throw new Error("tx.needAddr");
  scriptPubKeyFromAddress(payTo);
  const feeSats = Math.floor(opts.feeSats);
  if (!Number.isFinite(feeSats) || feeSats < 1) throw new Error("tx.err.fee");
  const inputSats = inputs.reduce((s, c) => s + btcToSats(c.amountBtc), 0);
  if (inputSats <= feeSats) throw new Error("tx.funds");

  const budget = inputSats - feeSats;
  const paySats = opts.sendAll ? budget : Math.floor(opts.paySats);
  if (!Number.isFinite(paySats) || paySats < DUST_SATS) throw new Error("tx.dust");
  if (paySats > budget) throw new Error("tx.funds");

  const outputs: { address: string; sats: number }[] = [{ address: payTo, sats: paySats }];
  const changeSats = budget - paySats;
  let dustChange = false;
  let fee = feeSats;
  if (changeSats > 0 && changeSats < DUST_SATS) {
    dustChange = true;
    fee += changeSats;
  } else if (changeSats > 0) {
    const change = (opts.changeAddress || "").trim();
    if (!change) throw new Error("tx.err.change");
    scriptPubKeyFromAddress(change);
    outputs.push({ address: change, sats: changeSats });
  }
  return finishPlan({ inputs, outputs, feeSats: fee, inputSats, rbf: opts.rbf !== false, dustChange }, opts);
}

export function planPayments(opts: {
  coins: SpendCoin[];
  payments: { address: string; sats: number }[];
  feeSats: number;
  changeAddress?: string;
  rbf?: boolean;
  older?: number;
  after?: number;
  tip?: number;
}): SpendPlan {
  const inputs = opts.coins.filter((c) => c.txid && c.address && c.amountBtc > 0);
  if (!inputs.length) throw new Error("tx.needCoins");
  const feeSats = Math.floor(opts.feeSats);
  if (!Number.isFinite(feeSats) || feeSats < 1) throw new Error("tx.err.fee");
  const payments = opts.payments.filter((p) => p.address.trim());
  if (!payments.length) throw new Error("tx.needAddr");
  for (const p of payments) {
    scriptPubKeyFromAddress(p.address.trim());
    if (!Number.isFinite(p.sats) || p.sats < DUST_SATS) throw new Error("tx.dust");
  }
  const inputSats = inputs.reduce((s, c) => s + btcToSats(c.amountBtc), 0);
  const paySats = payments.reduce((s, p) => s + Math.floor(p.sats), 0);
  if (inputSats < paySats + feeSats) throw new Error("tx.funds");
  const outputs = payments.map((p) => ({ address: p.address.trim(), sats: Math.floor(p.sats) }));
  const changeSats = inputSats - paySats - feeSats;
  let dustChange = false;
  let fee = feeSats;
  if (changeSats > 0 && changeSats < DUST_SATS) {
    dustChange = true;
    fee += changeSats;
  } else if (changeSats > 0) {
    const change = (opts.changeAddress || "").trim();
    if (!change) throw new Error("tx.err.change");
    scriptPubKeyFromAddress(change);
    outputs.push({ address: change, sats: changeSats });
  }
  return finishPlan({ inputs, outputs, feeSats: fee, inputSats, rbf: opts.rbf !== false, dustChange }, opts);
}

function finishPlan(
  plan: Omit<SpendPlan, "sequence" | "locktime">,
  opts: { older?: number; after?: number; tip?: number; rbf?: boolean },
): SpendPlan {
  const locks = sequenceAndLocktime(opts);
  return { ...plan, sequence: locks.sequence, locktime: locks.locktime, rbf: locks.sequence !== FINAL_SEQUENCE };
}

export function addressFromScan(text: string): string {
  const raw = text.trim();
  const uri = raw.match(/bitcoin:([a-z0-9]+)/i);
  const body = (uri?.[1] || raw).split("?")[0]?.trim() ?? "";
  return body;
}

export type KeyDerivation = { pubkey: string; fingerprint: string; path: string };

export type TapLeaf = { script: string; controlBlock: string; version: number };

export type ScriptSpot = {
  address: string;
  witnessScript: string;
  derivations: KeyDerivation[];
  tapInternal?: string;
  tapLeaves?: TapLeaf[];
};

export function buildPsbt(plan: SpendPlan, meta?: { inputs?: ScriptSpot[]; outputs?: (ScriptSpot | null)[] }): string {
  const tx = unsignedTx(plan);
  const parts: Uint8Array[] = [bytes("psbt"), Uint8Array.of(0xff)];
  parts.push(mapOf([{ key: Uint8Array.of(0x00), value: tx }]));
  plan.inputs.forEach((coin, i) => {
    const script = hexToBytes(scriptPubKeyFromAddress(coin.address));
    const value = new Uint8Array(8 + 1 + script.length);
    writeU64(value, 0, btcToSats(coin.amountBtc));
    value[8] = script.length;
    value.set(script, 9);
    const entries: { key: Uint8Array; value: Uint8Array }[] = [{ key: Uint8Array.of(0x01), value }];
    const spot = meta?.inputs?.[i];
    if (spot?.tapInternal) {
      const internal = hexToBytes(spot.tapInternal);
      if (internal.length === 32) entries.push({ key: Uint8Array.of(0x17), value: internal });
      for (const deriv of spot?.derivations ?? []) entries.push(tapDerivationEntry(deriv));
      for (const leaf of spot.tapLeaves ?? []) {
        const control = hexToBytes(leaf.controlBlock);
        const script = hexToBytes(leaf.script);
        if (control.length < 33 || !script.length) continue;
        const key = new Uint8Array(1 + control.length);
        key[0] = 0x15;
        key.set(control, 1);
        const value = new Uint8Array(script.length + 1);
        value.set(script, 0);
        value[script.length] = leaf.version & 0xff;
        entries.push({ key, value });
      }
    } else {
      if (spot?.witnessScript) entries.push({ key: Uint8Array.of(0x05), value: hexToBytes(spot.witnessScript) });
      for (const deriv of spot?.derivations ?? []) entries.push(derivationEntry(0x06, deriv));
    }
    parts.push(mapOf(entries));
  });
  plan.outputs.forEach((_, i) => {
    const spot = meta?.outputs?.[i];
    const entries: { key: Uint8Array; value: Uint8Array }[] = [];
    for (const deriv of spot?.derivations ?? []) entries.push(derivationEntry(0x02, deriv));
    parts.push(mapOf(entries));
  });
  return bytesToBase64(concat(parts));
}

export async function expandSpots(
  descriptor: string,
  spots: { change: number; index: number }[],
): Promise<ScriptSpot[]> {
  const { nativeRpcAvailable } = await import("../bitcoind/native-http.ts");
  if (nativeRpcAvailable()) {
    const { nativeExpandSpots } = await import("../bitcoind/native-electrum.ts");
    return nativeExpandSpots(descriptor, spots);
  }
  const res = await fetch("/electrum", {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ expand: true, descriptor, spots }),
  });
  const body = (await res.json().catch(() => null)) as {
    result?: { items?: ScriptSpot[] };
    error?: { message?: string };
  } | null;
  if (!body) throw new Error("tx.err.script");
  if (body.error?.message) throw new Error(body.error.message);
  if (res.status >= 400 || !Array.isArray(body.result?.items)) throw new Error("tx.err.script");
  return body.result.items;
}

function tapDerivationEntry(deriv: KeyDerivation): { key: Uint8Array; value: Uint8Array } {
  const pub = hexToBytes(deriv.pubkey);
  if (pub.length !== 32) throw new Error("tx.err.script");
  const key = new Uint8Array(1 + pub.length);
  key[0] = 0x16;
  key.set(pub, 1);
  const idxs = pathIndexes(deriv.path);
  const fp = hexToBytes(deriv.fingerprint.replace(/^0x/i, "").padStart(8, "0").slice(0, 8));
  if (fp.length !== 4) throw new Error("tx.err.script");
  const value = new Uint8Array(4 + idxs.length * 4);
  value.set(fp, 0);
  idxs.forEach((n, i) => value.set(u32(n), 4 + i * 4));
  return { key, value };
}

function derivationEntry(scope: number, deriv: KeyDerivation): { key: Uint8Array; value: Uint8Array } {
  const pub = hexToBytes(deriv.pubkey);
  if (pub.length !== 33) throw new Error("tx.err.script");
  const key = new Uint8Array(1 + pub.length);
  key[0] = scope;
  key.set(pub, 1);
  const idxs = pathIndexes(deriv.path);
  const fp = hexToBytes(deriv.fingerprint.replace(/^0x/i, "").padStart(8, "0").slice(0, 8));
  if (fp.length !== 4) throw new Error("tx.err.script");
  const value = new Uint8Array(4 + idxs.length * 4);
  value.set(fp, 0);
  idxs.forEach((n, i) => {
    const part = u32(n);
    value.set(part, 4 + i * 4);
  });
  return { key, value };
}

function pathIndexes(path: string): number[] {
  const body = path.trim().replace(/^m\/?/, "");
  if (!body) throw new Error("tx.err.script");
  return body.split("/").filter(Boolean).map((step) => {
    const hardened = step.endsWith("'") || step.toLowerCase().endsWith("h");
    const n = Number.parseInt(step, 10);
    if (!Number.isFinite(n) || n < 0 || n > 0x7fffffff) throw new Error("tx.err.script");
    return (hardened ? 0x80000000 : 0) + n;
  });
}

function mapOf(entries: { key: Uint8Array; value: Uint8Array }[]): Uint8Array {
  const sorted = entries.slice().sort((a, b) => compareBytes(a.key, b.key));
  return concat([...sorted.map((e) => mapEntry(e.key, e.value)), Uint8Array.of(0x00)]);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

function unsignedTx(plan: SpendPlan): Uint8Array {
  const seq = plan.sequence;
  const body: Uint8Array[] = [];
  body.push(u32(2));
  body.push(compact(plan.inputs.length));
  for (const coin of plan.inputs) {
    body.push(txidInternal(coin.txid));
    body.push(u32(coin.vout >>> 0));
    body.push(Uint8Array.of(0x00));
    body.push(u32(seq));
  }
  body.push(compact(plan.outputs.length));
  for (const out of plan.outputs) {
    const script = hexToBytes(scriptPubKeyFromAddress(out.address));
    const value = new Uint8Array(8);
    writeU64(value, 0, out.sats);
    body.push(value);
    body.push(compact(script.length));
    body.push(script);
  }
  body.push(u32(plan.locktime));
  return concat(body);
}

function mapEntry(key: Uint8Array, value: Uint8Array): Uint8Array {
  return concat([compact(key.length), key, compact(value.length), value]);
}

function txidInternal(txid: string): Uint8Array {
  const raw = hexToBytes(txid.trim());
  if (raw.length !== 32) throw new Error("tx.txid");
  return raw.reverse();
}

function hexToBytes(hex: string): Uint8Array {
  const h = hex.trim().toLowerCase();
  if (!h || h.length % 2) throw new Error("tx.txid");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    const n = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(n)) throw new Error("tx.txid");
    out[i] = n;
  }
  return out;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

function writeU64(buf: Uint8Array, offset: number, n: number): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const hi = Math.floor(n / 2 ** 32);
  view.setUint32(offset, n >>> 0, true);
  view.setUint32(offset + 4, hi, true);
}

function compact(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) {
    const b = new Uint8Array(3);
    b[0] = 0xfd;
    new DataView(b.buffer).setUint16(1, n, true);
    return b;
  }
  const b = new Uint8Array(5);
  b[0] = 0xfe;
  new DataView(b.buffer).setUint32(1, n, true);
  return b;
}

function bytes(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function extractSignedTx(text: string): string {
  const raw = text.trim().replace(/\s+/g, "");
  if (!raw) throw new Error("tx.err.empty");
  if (/^[0-9a-fA-F]+$/.test(raw)) {
    if (raw.length < 20 || raw.length % 2) throw new Error("tx.err.signed");
    return raw.toLowerCase();
  }
  const decoded = base64ToBytes(raw);
  if (!decoded || !isPsbt(decoded)) throw new Error("tx.err.signed");
  return bytesToHex(finalizePsbt(decoded));
}

function bytesToBase64(data: Uint8Array): string {
  let bin = "";
  for (const b of data) bin += String.fromCharCode(b);
  if (typeof btoa === "function") return btoa(bin);
  return Buffer.from(data).toString("base64");
}

function isPsbt(buf: Uint8Array): boolean {
  return buf.length > 5 && buf[0] === 0x70 && buf[1] === 0x73 && buf[2] === 0x62 && buf[3] === 0x74 && buf[4] === 0xff;
}

function finalizePsbt(buf: Uint8Array): Uint8Array {
  let i = 5;
  const maps: { key: Uint8Array; value: Uint8Array }[][] = [];
  while (i < buf.length) {
    const map: { key: Uint8Array; value: Uint8Array }[] = [];
    for (;;) {
      const keyLen = readCompact(buf, i);
      i = keyLen.next;
      if (keyLen.n === 0) break;
      const key = readBytes(buf, i, keyLen.n);
      i = key.next;
      const valLen = readCompact(buf, i);
      i = valLen.next;
      const value = readBytes(buf, i, valLen.n);
      i = value.next;
      map.push({ key: key.bytes, value: value.bytes });
    }
    maps.push(map);
    if (i >= buf.length) break;
  }
  const unsigned = (maps[0] ?? []).find((e) => e.key.length === 1 && e.key[0] === 0x00)?.value;
  if (!unsigned) throw new Error("tx.err.signed");
  const parsed = parseUnsigned(unsigned);
  const inputMaps = maps.slice(1, 1 + parsed.inputs.length);
  if (inputMaps.length !== parsed.inputs.length) throw new Error("tx.err.signed");
  const locktime = u32le(parsed.locktime);
  const finals = inputMaps.map((map, n) => {
    const scriptSig = map.find((e) => e.key.length === 1 && e.key[0] === 0x07)?.value ?? new Uint8Array();
    let witness = map.find((e) => e.key.length === 1 && e.key[0] === 0x08)?.value ?? new Uint8Array();
    if (!scriptSig.length && !witness.length) {
      const built = witnessFromPartial(map, { sequence: u32le(parsed.inputs[n]!.sequence), locktime });
      if (!built) throw new Error("tx.err.unsigned");
      witness = built;
    }
    return { scriptSig, witness };
  });
  const witnessFlag = finals.some((f) => f.witness.length > 0);
  const out: Uint8Array[] = [parsed.version];
  if (witnessFlag) out.push(Uint8Array.of(0x00, 0x01));
  out.push(compact(parsed.inputs.length));
  parsed.inputs.forEach((vin, n) => {
    out.push(vin.outpoint, compact(finals[n]!.scriptSig.length), finals[n]!.scriptSig, vin.sequence);
  });
  out.push(parsed.outputs);
  if (witnessFlag) {
    for (const f of finals) out.push(witnessStack(f.witness));
  }
  out.push(parsed.locktime);
  return concat(out);
}

function parseUnsigned(tx: Uint8Array): {
  version: Uint8Array;
  inputs: { outpoint: Uint8Array; sequence: Uint8Array }[];
  outputs: Uint8Array;
  locktime: Uint8Array;
} {
  let i = 0;
  const version = readBytes(tx, i, 4);
  i = version.next;
  const nIn = readCompact(tx, i);
  i = nIn.next;
  const inputs: { outpoint: Uint8Array; sequence: Uint8Array }[] = [];
  for (let n = 0; n < nIn.n; n++) {
    const outpoint = readBytes(tx, i, 36);
    i = outpoint.next;
    const scriptLen = readCompact(tx, i);
    i = scriptLen.next + scriptLen.n;
    const sequence = readBytes(tx, i, 4);
    i = sequence.next;
    inputs.push({ outpoint: outpoint.bytes, sequence: sequence.bytes });
  }
  const outputsAt = i;
  const nOut = readCompact(tx, i);
  i = nOut.next;
  for (let n = 0; n < nOut.n; n++) {
    i += 8;
    const scriptLen = readCompact(tx, i);
    i = scriptLen.next + scriptLen.n;
  }
  const outputs = tx.slice(outputsAt, i);
  const locktime = readBytes(tx, i, 4);
  return { version: version.bytes, inputs, outputs, locktime: locktime.bytes };
}

function xOnlyHex(pubkey: Uint8Array): string {
  if (pubkey.length === 32) return bytesToHex(pubkey);
  if (pubkey.length === 33) return bytesToHex(pubkey.slice(1));
  return "";
}

function tapLeavesOf(map: { key: Uint8Array; value: Uint8Array }[]): { script: Uint8Array; control: Uint8Array; version: number; hash: string }[] {
  const leaves: { script: Uint8Array; control: Uint8Array; version: number; hash: string }[] = [];
  for (const entry of map) {
    const leafKey = entry.key[0] === 0x15 || (entry.key[0] === 0x14 && entry.key.length !== 65);
    if (!leafKey || entry.key.length < 34 || entry.value.length < 2) continue;
    const script = entry.value.slice(0, -1);
    const version = entry.value[entry.value.length - 1] ?? 0xc0;
    if (!script.length) continue;
    leaves.push({ script, control: entry.key.slice(1), version, hash: bytesToHex(tapLeafHash(script, version)) });
  }
  return leaves;
}

export function tapLeafHash(script: Uint8Array, version = 0xc0): Uint8Array {
  const body = new Uint8Array(1 + compact(script.length).length + script.length);
  body[0] = version & 0xff;
  const size = compact(script.length);
  body.set(size, 1);
  body.set(script, 1 + size.length);
  return taggedHash("TapLeaf", body);
}

function collectSpendSigs(map: { key: Uint8Array; value: Uint8Array }[]): Map<string, Uint8Array> {
  const sigs = new Map<string, Uint8Array>();
  for (const entry of map) {
    if (!entry.value.length) continue;
    if (entry.key[0] === 0x02 && (entry.key.length === 34 || entry.key.length === 33)) {
      const pub = entry.key.slice(1);
      sigs.set(bytesToHex(pub), entry.value);
      const xonly = xOnlyHex(pub);
      if (xonly) sigs.set(xonly, entry.value);
    }
    if (entry.key[0] === 0x14 && entry.key.length === 65) {
      sigs.set(bytesToHex(entry.key.slice(1, 33)), entry.value);
    }
  }
  return sigs;
}

function witnessFromPartial(map: { key: Uint8Array; value: Uint8Array }[], locks: SpendLocks): Uint8Array | null {
  const tapInternal = map.find((e) => e.key.length === 1 && e.key[0] === 0x17)?.value;
  const tapKeySig = map.find((e) => e.key.length === 1 && e.key[0] === 0x13)?.value;
  if (tapInternal?.length === 32 || tapKeySig?.length) {
    if (tapKeySig?.length) return encodeStack([tapKeySig]);
    const leaves = tapLeavesOf(map);
    const sigs = collectSpendSigs(map);
    if (!sigs.size) return null;
    for (const leaf of leaves) {
      const wit = satisfyScript(parseScript(leaf.script), sigs, locks);
      if (!wit) continue;
      return encodeStack([...wit, leaf.script, leaf.control]);
    }
    return null;
  }
  const sigs = collectSpendSigs(map);
  if (!sigs.size) return null;
  const script = map.find((e) => e.key.length === 1 && e.key[0] === 0x05)?.value;
  if (script?.length) {
    const wit = satisfyScript(parseScript(script), sigs, locks);
    if (!wit) return null;
    return encodeStack([...wit, script]);
  }
  const ecdsa = [...sigs.entries()].filter(([pub]) => pub.length === 66);
  if (ecdsa.length !== 1) return null;
  const utxo = map.find((e) => e.key.length === 1 && e.key[0] === 0x01)?.value;
  if (!utxo || utxo.length < 10) return null;
  const spkLen = utxo[8] ?? 0;
  const spk = utxo.slice(9, 9 + spkLen);
  if (spk.length !== 22 || spk[0] !== 0x00 || spk[1] !== 0x14) return null;
  const [pub, sig] = ecdsa[0]!;
  return encodeStack([sig, hexToBytes(pub)]);
}

type ScriptTok = { t: "push"; data: Uint8Array } | { t: "op"; op: number };

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_DROP = 0x75;
const OP_CHECKSIG = 0xac;
const OP_CHECKSIGVERIFY = 0xad;
const OP_CHECKMULTISIG = 0xae;
const OP_CHECKMULTISIGVERIFY = 0xaf;
const OP_CLTV = 0xb1;
const OP_CSV = 0xb2;

function parseScript(script: Uint8Array): ScriptTok[] {
  const out: ScriptTok[] = [];
  let i = 0;
  while (i < script.length) {
    const op = script[i]!;
    if (op === 0) {
      out.push({ t: "push", data: new Uint8Array() });
      i += 1;
      continue;
    }
    if (op <= 75) {
      out.push({ t: "push", data: script.slice(i + 1, i + 1 + op) });
      i += 1 + op;
      continue;
    }
    if (op === 0x4c && i + 1 < script.length) {
      const n = script[i + 1]!;
      out.push({ t: "push", data: script.slice(i + 2, i + 2 + n) });
      i += 2 + n;
      continue;
    }
    out.push({ t: "op", op });
    i += 1;
  }
  return out;
}

function isNum(tok: ScriptTok | undefined): boolean {
  if (!tok) return false;
  if (tok.t === "op") return tok.op >= 0x51 && tok.op <= 0x60;
  return tok.data.length <= 4;
}

function isPub(tok: ScriptTok | undefined): tok is { t: "push"; data: Uint8Array } {
  return Boolean(tok && tok.t === "push" && tok.data.length === 33 && (tok.data[0] === 2 || tok.data[0] === 3));
}

function isXonly(tok: ScriptTok | undefined): tok is { t: "push"; data: Uint8Array } {
  return Boolean(tok && tok.t === "push" && tok.data.length === 32);
}

const OP_CHECKSIGADD = 0xba;
const OP_NUMEQUAL = 0x9c;

type SpendLocks = { sequence: number; locktime: number };

function u32le(buf: Uint8Array): number {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
}

function csvOk(sequence: number, need: number): boolean {
  if (sequence & 0x80000000) return false;
  if (sequence & 0x00400000) return false;
  return (sequence & 0xffff) >= need;
}

function cltvOk(locktime: number, sequence: number, need: number): boolean {
  if (sequence === 0xffffffff) return false;
  const timed = need >= 500_000_000;
  if (timed !== (locktime >= 500_000_000)) return false;
  return locktime >= need;
}

function satisfyScript(toks: ScriptTok[], sigs: Map<string, Uint8Array>, locks: SpendLocks): Uint8Array[] | null {
  return satisfySeq(toks, 0, toks.length, sigs, locks);
}

function satisfySeq(
  toks: ScriptTok[],
  from: number,
  to: number,
  sigs: Map<string, Uint8Array>,
  locks: SpendLocks,
): Uint8Array[] | null {
  const parts: Uint8Array[][] = [];
  let i = from;
  while (i < to) {
    const one = satisfyOne(toks, i, to, sigs, locks);
    if (!one) return null;
    parts.push(one.wit);
    i = one.next;
  }
  const wit: Uint8Array[] = [];
  for (let n = parts.length - 1; n >= 0; n--) wit.push(...parts[n]!);
  return wit;
}

function satisfyOne(
  toks: ScriptTok[],
  i: number,
  end: number,
  sigs: Map<string, Uint8Array>,
  locks: SpendLocks,
): { wit: Uint8Array[]; next: number } | null {
  const tok = toks[i];
  if (!tok || i >= end) return null;
  if (tok.t === "op" && tok.op === OP_IF) {
    let depth = 1;
    let elseAt = -1;
    let j = i + 1;
    for (; j < end; j++) {
      const cur = toks[j]!;
      if (cur.t !== "op") continue;
      if (cur.op === OP_IF) depth += 1;
      else if (cur.op === OP_ELSE && depth === 1 && elseAt < 0) elseAt = j;
      else if (cur.op === OP_ENDIF) {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (elseAt < 0 || j >= end) return null;
    const left = satisfySeq(toks, i + 1, elseAt, sigs, locks);
    if (left) return { wit: [...left, Uint8Array.of(1)], next: j + 1 };
    const right = satisfySeq(toks, elseAt + 1, j, sigs, locks);
    if (right) return { wit: [...right, new Uint8Array()], next: j + 1 };
    return null;
  }
  if (isNum(tok)) {
    let p = i + 1;
    const pubs: Uint8Array[] = [];
    while (p < end && isPub(toks[p])) {
      const pub = toks[p];
      if (pub?.t === "push") pubs.push(pub.data);
      p += 1;
    }
    const count = toks[p];
    const cms = toks[p + 1];
    if (pubs.length && isNum(count) && cms?.t === "op" && (cms.op === OP_CHECKMULTISIG || cms.op === OP_CHECKMULTISIGVERIFY)) {
      const k = numOf(tok);
      const picked: Uint8Array[] = [];
      for (const pub of pubs) {
        const sig = sigs.get(bytesToHex(pub));
        if (!sig) continue;
        picked.push(sig);
        if (picked.length === k) break;
      }
      if (picked.length < k) return null;
      return { wit: [new Uint8Array(), ...picked], next: p + 2 };
    }
    const lock = toks[i + 1];
    if (lock?.t === "op" && (lock.op === OP_CSV || lock.op === OP_CLTV)) {
      const need = numOf(tok);
      const ok = lock.op === OP_CSV ? csvOk(locks.sequence, need) : cltvOk(locks.locktime, locks.sequence, need);
      if (!ok) return null;
      let next = i + 2;
      const drop = toks[next];
      if (drop?.t === "op" && drop.op === OP_DROP) next += 1;
      return { wit: [], next };
    }
  }
  if (isXonly(tok)) {
    const multi = satisfyMultiA(toks, i, end, sigs);
    if (multi) return multi;
  }
  if (isPub(tok) || isXonly(tok)) {
    const op = toks[i + 1];
    if (op?.t === "op" && (op.op === OP_CHECKSIG || op.op === OP_CHECKSIGVERIFY)) {
      const sig = sigs.get(bytesToHex(tok.data)) ?? sigs.get(xOnlyHex(tok.data));
      if (!sig) return null;
      return { wit: [sig], next: i + 2 };
    }
  }
  return null;
}

function satisfyMultiA(
  toks: ScriptTok[],
  i: number,
  end: number,
  sigs: Map<string, Uint8Array>,
): { wit: Uint8Array[]; next: number } | null {
  if (!isXonly(toks[i])) return null;
  const pubs: Uint8Array[] = [];
  let p = i;
  const first = toks[p];
  const check = toks[p + 1];
  if (!isXonly(first) || check?.t !== "op" || check.op !== OP_CHECKSIG) return null;
  pubs.push(first.data);
  p += 2;
  while (p + 1 < end && isXonly(toks[p]) && toks[p + 1]?.t === "op" && (toks[p + 1] as { t: "op"; op: number }).op === OP_CHECKSIGADD) {
    const pub = toks[p];
    if (pub?.t === "push") pubs.push(pub.data);
    p += 2;
  }
  if (pubs.length < 2) return null;
  const need = toks[p];
  const eq = toks[p + 1];
  if (!isNum(need) || eq?.t !== "op" || eq.op !== OP_NUMEQUAL) return null;
  const k = numOf(need);
  const wit: Uint8Array[] = [];
  let have = 0;
  for (let n = pubs.length - 1; n >= 0; n--) {
    const sig = sigs.get(bytesToHex(pubs[n]!));
    if (sig && have < k) {
      wit.push(sig);
      have += 1;
    } else wit.push(new Uint8Array());
  }
  if (have < k) return null;
  return { wit, next: p + 2 };
}

function numOf(tok: ScriptTok): number {
  if (tok.t === "op") return tok.op - 0x50;
  let n = 0;
  for (let i = 0; i < tok.data.length; i++) n |= tok.data[i]! << (8 * i);
  return n;
}

function encodeStack(items: Uint8Array[]): Uint8Array {
  return concat(items.map((item) => concat([compact(item.length), item])));
}

function witnessStack(blob: Uint8Array): Uint8Array {
  if (!blob.length) return compact(0);
  let i = 0;
  let count = 0;
  while (i < blob.length) {
    const len = readCompact(blob, i);
    i = len.next + len.n;
    if (i > blob.length) throw new Error("tx.err.signed");
    count++;
  }
  return concat([compact(count), blob]);
}

function readCompact(buf: Uint8Array, i: number): { n: number; next: number } {
  if (i >= buf.length) throw new Error("tx.err.signed");
  const flag = buf[i]!;
  if (flag < 0xfd) return { n: flag, next: i + 1 };
  if (flag === 0xfd) return { n: new DataView(buf.buffer, buf.byteOffset + i + 1, 2).getUint16(0, true), next: i + 3 };
  if (flag === 0xfe) return { n: new DataView(buf.buffer, buf.byteOffset + i + 1, 4).getUint32(0, true), next: i + 5 };
  throw new Error("tx.err.signed");
}

function readBytes(buf: Uint8Array, i: number, n: number): { bytes: Uint8Array; next: number } {
  if (i + n > buf.length) throw new Error("tx.err.signed");
  return { bytes: buf.slice(i, i + n), next: i + n };
}

function base64ToBytes(text: string): Uint8Array | null {
  try {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesToHex(data: Uint8Array): string {
  return [...data].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type SigInput = {
  index: number;
  pubkeys: string[];
  finalized: boolean;
  derivations: { pubkey: string; fingerprint: string; path: string }[];
};

export function inspectSignatures(text: string): { inputs: SigInput[] } {
  const raw = text.trim().replace(/\s+/g, "");
  if (!raw) throw new Error("tx.err.empty");
  const hexPsbt = /^[0-9a-fA-F]+$/.test(raw) && raw.toLowerCase().startsWith("70736274");
  if (/^[0-9a-fA-F]+$/.test(raw) && !hexPsbt) return { inputs: [] };
  const decoded = hexPsbt ? hexToBytes(raw) : base64ToBytes(raw);
  if (!decoded || !isPsbt(decoded)) throw new Error("tx.err.signed");
  const maps = parseMaps(decoded);
  const unsigned = (maps[0] ?? []).find((e) => e.key.length === 1 && e.key[0] === 0x00)?.value;
  const count = unsigned ? parseUnsigned(unsigned).inputs.length : 0;
  const inputs: SigInput[] = [];
  for (let n = 0; n < count; n++) {
    const map = maps[1 + n] ?? [];
    const pubkeys: string[] = [];
    const seen = new Set<string>();
    const addPub = (pk: string) => {
      const id = pk.toLowerCase();
      if (!id || seen.has(id)) return;
      seen.add(id);
      pubkeys.push(id);
    };
    for (const entry of map) {
      if (entry.key[0] === 0x02 && entry.key.length > 1 && entry.value.length) addPub(bytesToHex(entry.key.slice(1)));
      if (entry.key[0] === 0x14 && entry.key.length === 65 && entry.value.length) addPub(bytesToHex(entry.key.slice(1, 33)));
    }
    if (map.some((e) => e.key.length === 1 && e.key[0] === 0x13 && e.value.length)) {
      const tapDeriv = map.find((e) => e.key[0] === 0x16 && e.key.length === 33);
      const internal = map.find((e) => e.key.length === 1 && e.key[0] === 0x17)?.value;
      if (tapDeriv) addPub(bytesToHex(tapDeriv.key.slice(1)));
      else if (internal?.length === 32) addPub(bytesToHex(internal));
      else addPub("tapkey");
    }
    const derivations = [
      ...map
        .filter((e) => e.key.length > 1 && e.key[0] === 0x06)
        .map((e) => ({ pubkey: bytesToHex(e.key.slice(1)), ...pathOf(e.value) })),
      ...map
        .filter((e) => e.key.length === 33 && e.key[0] === 0x16)
        .map((e) => ({ pubkey: bytesToHex(e.key.slice(1)), ...tapPathOf(e.value) })),
    ].filter((d) => d.fingerprint && d.path);
    const finalized = map.some((e) => e.key.length === 1 && (e.key[0] === 0x07 || e.key[0] === 0x08) && e.value.length > 0);
    inputs.push({ index: n, pubkeys, finalized, derivations });
  }
  return { inputs };
}

/** Pubkeys that were not partial signatures in `before`. */
export function addedSignaturePubkeys(before: string, after: string): string[] {
  let prev = new Set<string>();
  try {
    prev = new Set(inspectSignatures(before).inputs.flatMap((input) => input.pubkeys));
  } catch {
    prev = new Set();
  }
  return inspectSignatures(after).inputs.flatMap((input) => input.pubkeys).filter((pk) => !prev.has(pk));
}

/** True when both strings are PSBTs of the same unsigned transaction. */
export function samePsbtTransaction(a: string, b: string): boolean {
  const left = psbtMaps(a);
  const right = psbtMaps(b);
  if (!left || !right) return false;
  const ua = unsignedOf(left);
  const ub = unsignedOf(right);
  return Boolean(ua && ub && compareBytes(ua, ub) === 0);
}

/**
 * Copy partial signatures from `extra` onto `base` when they spend the same
 * unsigned transaction. A different transaction, or an empty base, replaces.
 */
export function mergePsbtSignatures(base: string, extra: string): string {
  const next = extra.trim();
  const prev = base.trim();
  if (!next) return prev;
  if (!prev || !samePsbtTransaction(prev, next)) return next;
  const left = psbtMaps(prev);
  const right = psbtMaps(next);
  if (!left || !right) return next;
  const count = Math.min(left.length, right.length);
  for (let n = 1; n < count; n++) {
    const dst = left[n];
    const src = right[n];
    if (!dst || !src) continue;
    let touched = false;
    for (const entry of src) {
      const tapKeySig = entry.key.length === 1 && entry.key[0] === 0x13;
      const partial = entry.key.length > 1 && entry.key[0] === 0x02;
      const tapScriptSig = entry.key.length === 65 && entry.key[0] === 0x14;
      if (!tapKeySig && !partial && !tapScriptSig) continue;
      const hit = dst.findIndex((e) => compareBytes(e.key, entry.key) === 0);
      if (hit >= 0) dst[hit] = { key: entry.key, value: entry.value };
      else dst.push({ key: entry.key, value: entry.value });
      touched = true;
    }
    if (touched) dst.sort((a, b) => compareBytes(a.key, b.key));
  }
  return bytesToBase64(encodePsbt(left));
}

function psbtMaps(text: string): { key: Uint8Array; value: Uint8Array }[][] | null {
  const raw = text.trim().replace(/\s+/g, "");
  if (!raw) return null;
  const hexPsbt = /^[0-9a-fA-F]+$/.test(raw) && raw.toLowerCase().startsWith("70736274");
  if (/^[0-9a-fA-F]+$/.test(raw) && !hexPsbt) return null;
  let decoded: Uint8Array | null = null;
  try {
    decoded = hexPsbt ? hexToBytes(raw) : base64ToBytes(raw);
  } catch {
    return null;
  }
  if (!decoded || !isPsbt(decoded)) return null;
  return parseMaps(decoded);
}

function unsignedOf(maps: { key: Uint8Array; value: Uint8Array }[][]): Uint8Array | null {
  const value = (maps[0] ?? []).find((e) => e.key.length === 1 && e.key[0] === 0x00)?.value;
  return value?.length ? value : null;
}

function pathOf(value: Uint8Array): { fingerprint: string; path: string } {
  if (value.length < 4 || (value.length - 4) % 4 !== 0) return { fingerprint: "", path: "" };
  const steps: string[] = [];
  for (let i = 4; i < value.length; i += 4) {
    const n = new DataView(value.buffer, value.byteOffset + i, 4).getUint32(0, true);
    const hard = n >= 0x80000000;
    steps.push(hard ? `${n - 0x80000000}'` : String(n));
  }
  return { fingerprint: bytesToHex(value.slice(0, 4)), path: `m/${steps.join("/")}` };
}

function tapPathOf(value: Uint8Array): { fingerprint: string; path: string } {
  if (value.length >= 5) {
    const hashes = value[0]!;
    if (hashes < 0xfd) {
      const start = 1 + hashes * 32;
      if (start + 4 <= value.length && (value.length - start - 4) % 4 === 0) {
        const parsed = pathOf(value.slice(start));
        if (parsed.fingerprint && parsed.path) return parsed;
      }
    }
  }
  return pathOf(value);
}

function xOnlyBytes(pubkey: Uint8Array): Uint8Array | null {
  if (pubkey.length === 32) return pubkey;
  if (pubkey.length === 33) return pubkey.slice(1);
  return null;
}

function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  if (!needle.length || hay.length < needle.length) return false;
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

export function withPartialSigs(
  psbt: string,
  sigs: { input: number; pubkey: Uint8Array; signature: Uint8Array; tapleafHash?: Uint8Array }[],
): string {
  const decoded = base64ToBytes(psbt);
  if (!decoded || !isPsbt(decoded)) throw new Error("tx.err.signed");
  const maps = parseMaps(decoded);
  for (const sig of sigs) {
    const map = maps[1 + sig.input];
    if (!map) throw new Error("tx.err.signed");
    const tap = map.some((e) => e.key.length === 1 && e.key[0] === 0x17);
    const leaves = tap ? tapLeavesOf(map) : [];
    if (tap && !leaves.length) {
      map.push({ key: Uint8Array.of(0x13), value: sig.signature });
      continue;
    }
    if (tap) {
      const xonly = xOnlyBytes(sig.pubkey);
      if (!xonly) throw new Error("tx.err.signed");
      const hashes: Uint8Array[] = [];
      if (sig.tapleafHash?.length === 32) hashes.push(sig.tapleafHash);
      else {
        for (const leaf of leaves) {
          if (containsBytes(leaf.script, xonly)) hashes.push(hexToBytes(leaf.hash));
        }
      }
      if (!hashes.length && leaves[0]) hashes.push(hexToBytes(leaves[0].hash));
      for (const hash of hashes) {
        const key = new Uint8Array(65);
        key[0] = 0x14;
        key.set(xonly, 1);
        key.set(hash, 33);
        map.push({ key, value: sig.signature });
      }
      continue;
    }
    const key = new Uint8Array(1 + sig.pubkey.length);
    key[0] = 0x02;
    key.set(sig.pubkey, 1);
    map.push({ key, value: sig.signature });
  }
  for (let n = 1; n < maps.length; n++) {
    const map = maps[n];
    if (map) map.sort((a, b) => compareBytes(a.key, b.key));
  }
  return bytesToBase64(encodePsbt(maps));
}

function parseMaps(buf: Uint8Array): { key: Uint8Array; value: Uint8Array }[][] {
  let i = 5;
  const maps: { key: Uint8Array; value: Uint8Array }[][] = [];
  while (i < buf.length) {
    const map: { key: Uint8Array; value: Uint8Array }[] = [];
    for (;;) {
      const keyLen = readCompact(buf, i);
      i = keyLen.next;
      if (keyLen.n === 0) break;
      const key = readBytes(buf, i, keyLen.n);
      i = key.next;
      const valLen = readCompact(buf, i);
      i = valLen.next;
      const value = readBytes(buf, i, valLen.n);
      i = value.next;
      map.push({ key: key.bytes, value: value.bytes });
    }
    maps.push(map);
  }
  return maps;
}

function encodePsbt(maps: { key: Uint8Array; value: Uint8Array }[][]): Uint8Array {
  const parts: Uint8Array[] = [bytes("psbt"), Uint8Array.of(0xff)];
  for (const map of maps) {
    for (const entry of map) parts.push(mapEntry(entry.key, entry.value));
    parts.push(Uint8Array.of(0x00));
  }
  return concat(parts);
}
