import { registerPlugin } from "@capacitor/core";
import type { UtxoScanResult } from "../hw/address-check.ts";
import {
  formatElectrumVersion,
  isLoopbackHost,
  isPublicIndexerHost,
  nativeIndexerHostAllowed,
  parseElectrumUrl,
  scripthashForAddress,
  type ElectrumTarget,
} from "../electrum.ts";
import { taggedHash } from "../tx/sha256.ts";
import type { ScriptSpot, TapLeaf } from "../tx/psbt.ts";
import { nativeRpcAvailable, withDeadline } from "./native-http.ts";

type ElectrumCall = { method: string; params: unknown[] };

type ElectrumHostPlugin = {
  ready: () => Promise<{ ok?: boolean; via?: string; sdk?: number }>;
  ping: (opts: {
    host: string;
    port: number;
    tls: boolean;
    sni?: string;
    timeoutMs?: number;
  }) => Promise<{
    ok?: boolean;
    via?: string;
    version?: string;
    host?: string;
    port?: number;
    error?: string;
    detail?: string;
    ip?: string;
    attempt?: string;
    cert?: string;
  }>;
  rpc: (opts: {
    host: string;
    port: number;
    tls: boolean;
    sni?: string;
    callsJson: string;
    timeoutMs?: number;
  }) => Promise<{ ok?: boolean; results?: unknown[]; error?: string; detail?: string }>;
};

export type ElectrumHash = { address: string; scripthash: string };

export type ElectrumScanMapped = {
  height: number;
  total: number;
  unspents: UtxoScanResult["unspents"];
  usedFlat: boolean[];
};

/** Map Electrum listunspent + get_history rows onto UTXOs and per-address used flags. */
export function mapElectrumScan(hashes: ElectrumHash[], rows: unknown[]): ElectrumScanMapped {
  const head = rows[0];
  const chainHeight =
    Number(head && typeof head === "object" && head !== null && "height" in head ? (head as { height?: number }).height : head) ||
    0;
  const unspents: UtxoScanResult["unspents"] = [];
  const usedFlat = hashes.map((h, i) => {
    const list = Array.isArray(rows[i + 1])
      ? (rows[i + 1] as Array<{ tx_hash?: string; tx_pos?: number; value?: number; height?: number }>)
      : [];
    const hist = rows[1 + hashes.length + i];
    for (const u of list) {
      const sats = Number(u.value) || 0;
      unspents.push({
        txid: String(u.tx_hash ?? ""),
        vout: Number(u.tx_pos) || 0,
        amount: sats / 1e8,
        height: Number(u.height) || 0,
        address: h.address,
        desc: h.address,
      });
    }
    return list.length > 0 || (Array.isArray(hist) && hist.length > 0);
  });
  return {
    height: chainHeight,
    total: unspents.reduce((s, u) => s + u.amount, 0),
    unspents,
    usedFlat,
  };
}

/** Keep the older unspent-only mapper; scans that need the wallet lock should use mapElectrumScan. */
export function mapElectrumUnspents(hashes: ElectrumHash[], rows: unknown[]): UtxoScanResult {
  const scanned = mapElectrumScan(hashes, rows);
  return {
    height: scanned.height,
    total: scanned.total,
    unspents: scanned.unspents,
  };
}

/** Split a flat used[] from Electrum into the boolean[][] groups shared scan code expects. */
export function groupUsedFlags(spans: readonly number[], flatUsed: readonly boolean[]): boolean[][] {
  const used: boolean[][] = [];
  let off = 0;
  for (const n of spans) {
    const len = Math.max(0, Math.floor(Number(n) || 0));
    used.push(flatUsed.slice(off, off + len).map(Boolean));
    off += len;
  }
  return used;
}

function assertNativeTarget(server: string): ElectrumTarget {
  const target = parseElectrumUrl(server);
  if (!target) throw new Error("hw.utxo.needElectrum");
  if (isPublicIndexerHost(target.host)) throw new Error("hw.utxo.noPublic");
  if (isLoopbackHost(target.host)) throw new Error("hw.utxo.loopback");
  if (!nativeIndexerHostAllowed(target.host)) throw new Error("hw.utxo.lanOnly");
  return target;
}

const ElectrumHost = registerPlugin<ElectrumHostPlugin>("ElectrumHost");

function electrumHost(): ElectrumHostPlugin {
  return ElectrumHost;
}

function sniHost(target: ElectrumTarget, fallback?: string): string | undefined {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(target.host)) return target.host;
  const extra = (fallback || "").trim();
  if (extra && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(extra)) return extra;
  return undefined;
}

function electrumFail(e: unknown): Error {
  const texts: string[] = [];
  const walk = (x: unknown) => {
    if (x instanceof Error) {
      texts.push(x.message, x.name);
      const agg = x as Error & { errors?: unknown[] };
      if (Array.isArray(agg.errors)) agg.errors.forEach(walk);
    } else if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      for (const k of ["message", "errorMessage", "code", "error", "detail"]) {
        if (typeof o[k] === "string") texts.push(o[k] as string);
      }
    } else if (typeof x === "string") {
      texts.push(x);
    }
  };
  walk(e);
  const blob = texts.join(" ");
  const m = blob.match(/hw\.[a-z0-9.]+/i);
  const key = m ? m[0] : "hw.utxo.unreachable";
  const extra = blob.replace(key, "").replace(/\s+/g, " ").trim().slice(0, 180);
  return new Error(extra ? `${key} · ${extra}` : key);
}

function throwIfNativeFail(res: { ok?: boolean; error?: string; detail?: string; ip?: string; attempt?: string; via?: string; cert?: string } | null | undefined) {
  if (res && res.ok === false) {
    const bits = [res.error || "hw.utxo.unreachable", res.ip, res.attempt, res.detail, res.cert].filter(Boolean);
    throw new Error(bits.join(" · "));
  }
}

export async function nativeElectrumRpc(target: ElectrumTarget, calls: ElectrumCall[], timeoutMs = 25000, sniFallback?: string): Promise<unknown[]> {
  if (!nativeRpcAvailable()) throw new Error("hw.utxo.needElectrum");
  const plugin = electrumHost();
  try {
    const res = await withDeadline(
      plugin.rpc({
        host: target.host,
        port: target.port,
        tls: target.tls,
        sni: sniHost(target, sniFallback),
        callsJson: JSON.stringify(calls),
        timeoutMs,
      }),
      timeoutMs + 4000,
      "hw.utxo.unreachable",
    );
    throwIfNativeFail(res);
    return Array.isArray(res?.results) ? res.results : [];
  } catch (e) {
    throw electrumFail(e);
  }
}

export async function nativeElectrumPing(server: string, sniFallback?: string): Promise<{ version: string; host: string; port: number; cert?: string }> {
  const target = assertNativeTarget(server);
  if (!nativeRpcAvailable()) throw new Error("hw.utxo.needElectrum");
  const plugin = electrumHost();
  try {
    const alive = await withDeadline(plugin.ready(), 2500, "hw.utxo.plugin");
    if (!alive?.ok) throw new Error("hw.utxo.plugin");
    const res = await withDeadline(
      plugin.ping({
        host: target.host,
        port: target.port,
        tls: target.tls,
        sni: sniHost(target, sniFallback),
        timeoutMs: 6000,
      }),
      10000,
      "hw.utxo.unreachable",
    );
    throwIfNativeFail(res);
    if (!res || res.ok === false) throw new Error("hw.utxo.unreachable");
    return {
      version: formatElectrumVersion(res.version) || "server.version",
      host: String(res.host || target.host),
      port: Number(res.port) || target.port,
      cert: res.cert,
    };
  } catch (e) {
    throw electrumFail(e);
  }
}

async function deriveDescriptorAddresses(desc: string, from: number, to: number): Promise<string[]> {
  const { Output } = await import("@bitcoinerlab/descriptors");
  const body = String(desc ?? "").replace(/#[a-z0-9]+$/i, "");
  const start = Math.max(0, Math.floor(Number(from) || 0));
  const end = Math.min(start + 199, Math.max(start, Math.floor(Number(to) || start)));
  const addresses: string[] = [];
  for (let i = start; i <= end; i++) {
    try {
      addresses.push(new Output({ descriptor: body, index: i, checksumRequired: false }).getAddress());
    } catch {
      throw new Error("hw.utxo.derive");
    }
  }
  return addresses;
}

function asHex(value: unknown): string {
  if (typeof value === "string") return value.replace(/^0x/i, "").toLowerCase();
  if (value instanceof Uint8Array) {
    let hex = "";
    for (const b of value) hex += b.toString(16).padStart(2, "0");
    return hex;
  }
  return "";
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") {
    const hex = value.replace(/^0x/i, "");
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  return new Uint8Array();
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function compactSize(n: number): Uint8Array {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, (n >> 8) & 0xff);
  return Uint8Array.of(0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
}

function cmpBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return a.length - b.length;
}

function leafHash(script: Uint8Array, version: number): Uint8Array {
  return taggedHash("TapLeaf", concatBytes([Uint8Array.of(version), compactSize(script.length), script]));
}

function branchHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [l, r] = cmpBytes(a, b) < 0 ? [a, b] : [b, a];
  return taggedHash("TapBranch", concatBytes([l, r]));
}

type TapWalk = { hash: Uint8Array; leaves: { script: Uint8Array; version: number; siblings: Uint8Array[] }[] };

function walkTapTree(node: unknown): TapWalk {
  if (Array.isArray(node)) {
    const L = walkTapTree(node[0]);
    const R = walkTapTree(node[1]);
    return {
      hash: branchHash(L.hash, R.hash),
      leaves: [
        ...L.leaves.map((leaf) => ({ ...leaf, siblings: [...leaf.siblings, R.hash] })),
        ...R.leaves.map((leaf) => ({ ...leaf, siblings: [...leaf.siblings, L.hash] })),
      ],
    };
  }
  const rec = node && typeof node === "object" ? (node as { output?: unknown; version?: unknown }) : {};
  const script = bytesOf(rec.output);
  const version = Number(rec.version ?? 0xc0) & 0xff;
  return { hash: leafHash(script, version), leaves: [{ script, version, siblings: [] }] };
}

async function tapLeavesFromPayment(pay: { scriptTree?: unknown; internalPubkey?: unknown } | null | undefined): Promise<TapLeaf[]> {
  if (!pay?.scriptTree || !pay.internalPubkey) return [];
  let xOnlyPointAddTweak: ((point: Uint8Array, tweak: Uint8Array) => { parity: number; xOnlyPubkey: Uint8Array } | null) | undefined;
  try {
    ({ xOnlyPointAddTweak } = await import("@bitcoinerlab/secp256k1"));
  } catch {
    return [];
  }
  if (!xOnlyPointAddTweak) return [];
  const tree = walkTapTree(pay.scriptTree);
  const internal = bytesOf(pay.internalPubkey);
  const tweak = taggedHash("TapTweak", concatBytes([internal, tree.hash]));
  const tweaked = xOnlyPointAddTweak(internal, tweak);
  if (!tweaked?.xOnlyPubkey) return [];
  return tree.leaves.map((leaf) => ({
    script: asHex(leaf.script),
    version: leaf.version,
    controlBlock: asHex(concatBytes([Uint8Array.of(leaf.version | tweaked.parity), internal, ...leaf.siblings])),
  }));
}

/** BIP-388 `<a;b>/*` → receive `a/*` or change `b/*`. The descriptors library treats `change` as the multipath tuple value, so `<2;3>` cannot use change=0. */
function descriptorForChange(desc: string, change: number): string {
  return String(desc ?? "").replace(/\/<(\d+);(\d+)>(\/\*)?/g, (_m, a, b, star) => {
    const pick = change ? b : a;
    return `/${pick}${star ?? "/*"}`;
  });
}

function collectExpansionMaps(exp: { expansionMap?: Record<string, unknown>; tapTreeInfo?: unknown } | null | undefined): Record<string, unknown>[] {
  const maps: Record<string, unknown>[] = [];
  if (exp?.expansionMap) maps.push(exp.expansionMap);
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const rec = node as { expansionMap?: Record<string, unknown>; left?: unknown; right?: unknown };
    if (rec.expansionMap) maps.push(rec.expansionMap);
    if (rec.left) walk(rec.left);
    if (rec.right) walk(rec.right);
  };
  walk(exp?.tapTreeInfo);
  return maps;
}

/** Same expansion the web host does in /electrum { expand }. The APK has no local server. */
export async function nativeExpandSpots(
  descriptor: string,
  spots: { change: number; index: number }[],
): Promise<ScriptSpot[]> {
  const { Output } = await import("@bitcoinerlab/descriptors");
  const raw = String(descriptor ?? "").replace(/#[a-z0-9]+$/i, "");
  if (!raw) throw new Error("tx.err.script");
  const items: ScriptSpot[] = [];
  for (const spot of spots.slice(0, 40)) {
    const change = Number(spot?.change) ? 1 : 0;
    const index = Math.max(0, Math.floor(Number(spot?.index) || 0));
    const body = descriptorForChange(raw, change);
    let out;
    try {
      out = new Output({ descriptor: body, index, checksumRequired: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      throw new Error(msg.includes("not sane") ? "tx.err.sane" : "tx.err.script");
    }
    const script = out.getWitnessScript();
    const taproot = Boolean(out.isTaproot?.());
    const pay = taproot ? out.getPayment() : null;
    const internal = taproot ? asHex(pay?.internalPubkey) : "";
    const expanded = out.expand() ?? {};
    const derivations: { pubkey: string; fingerprint: string; path: string }[] = [];
    const seen = new Set<string>();
    for (const map of collectExpansionMaps(expanded)) {
      for (const info of Object.values(map) as { pubkey?: unknown; masterFingerprint?: unknown; path?: unknown }[]) {
        const pubkey = asHex(info?.pubkey);
        const fingerprint = asHex(info?.masterFingerprint);
        const path = String(info?.path ?? "");
        const keyOk = pubkey.length === 66 || (taproot && pubkey.length === 64);
        if (!keyOk || fingerprint.length !== 8 || !path || seen.has(pubkey)) continue;
        seen.add(pubkey);
        derivations.push({ pubkey, fingerprint, path });
      }
    }
    items.push({
      address: out.getAddress(),
      witnessScript: script ? asHex(script) : "",
      derivations,
      tapInternal: internal.length === 64 ? internal : "",
      tapLeaves: pay?.scriptTree ? await tapLeavesFromPayment(pay) : [],
    });
  }
  return items;
}

function electrumScanCalls(hashes: ElectrumHash[]): ElectrumCall[] {
  return [
    { method: "blockchain.headers.subscribe", params: [] },
    ...hashes.map((h) => ({ method: "blockchain.scripthash.listunspent", params: [h.scripthash] })),
    ...hashes.map((h) => ({ method: "blockchain.scripthash.get_history", params: [h.scripthash] })),
  ];
}

export async function nativeElectrumDeriveLookup(
  groups: { desc: string; from: number; to: number; addresses?: string[] }[],
  server: string,
): Promise<UtxoScanResult & { groups: string[][]; used: boolean[][]; more: boolean }> {
  const lists: string[][] = [];
  for (const g of groups) {
    if (g.addresses && g.addresses.length > 0) lists.push(g.addresses.map(String));
    else lists.push(await deriveDescriptorAddresses(g.desc, g.from, g.to));
  }
  const flat = lists.flat().slice(0, 200);
  if (!flat.length) throw new Error("hw.utxo.derive");
  const scanned = await nativeElectrumScanOrdered(flat, server);
  const used = groupUsedFlags(
    lists.map((list) => list.length),
    scanned.usedFlat,
  );
  return {
    height: scanned.height,
    total: scanned.total,
    unspents: scanned.unspents,
    groups: lists,
    used,
    more: used.some((list) => list.some(Boolean)) || scanned.unspents.length > 0,
  };
}

async function nativeElectrumScanOrdered(addresses: string[], server: string): Promise<ElectrumScanMapped> {
  const target = assertNativeTarget(server);
  const hashes: ElectrumHash[] = [];
  for (const address of addresses) hashes.push({ address, scripthash: await scripthashForAddress(address) });
  const rows = await nativeElectrumRpc(target, electrumScanCalls(hashes), 20000);
  return mapElectrumScan(hashes, rows);
}

export async function nativeElectrumLookup(addresses: string[], server: string): Promise<UtxoScanResult> {
  const target = assertNativeTarget(server);
  const unique = [...new Set(addresses.filter(Boolean))];
  const hashes: ElectrumHash[] = [];
  for (const address of unique) {
    hashes.push({ address, scripthash: await scripthashForAddress(address) });
  }
  const rows = await nativeElectrumRpc(target, electrumScanCalls(hashes), 20000);
  const scanned = mapElectrumScan(hashes, rows);
  return {
    height: scanned.height,
    total: scanned.total,
    unspents: scanned.unspents,
    used: [scanned.usedFlat],
  };
}

export async function nativeElectrumTip(server: string): Promise<number> {
  const target = assertNativeTarget(server);
  const rows = await nativeElectrumRpc(target, [{ method: "blockchain.headers.subscribe", params: [] }], 8000);
  const head = rows[0];
  const height =
    Number(head && typeof head === "object" && head !== null && "height" in head ? (head as { height?: number }).height : head) ||
    0;
  if (height <= 0) throw new Error("spend.err.tip");
  return height;
}
