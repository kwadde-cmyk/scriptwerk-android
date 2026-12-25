import type { KeyEntry } from "./keys.ts";
import { accountPathFrom, childForAccount, reuseBranchPath } from "./keys.ts";
import type { MsNode } from "./ast.ts";
import { collectKeys, hasHoles } from "./ast.ts";
import { descsumCreate, CHILD_PATH_FORMS, rewriteDescriptorChildPath, stripChecksum } from "./checksum.ts";
import { deriveAddressesLocal } from "../bitcoind/derive-local.ts";
import { compileStages, aliasReuseKeys, splitDisjuncts, stageKeyOrderVariants, type Nesting, type Stage } from "./stages.ts";
import { TAPROOT_NUMS_HEX, taprootNumsDescriptorKeyFor } from "./nums.ts";


export type TaprootKeys = "pkh" | "multi_a";

function unwrapNode(n: MsNode): MsNode {
  while (n.kind === "wrap") n = n.child;
  return n;
}

function keyOnly(n: MsNode): boolean {
  const cur = unwrapNode(n);
  return cur.kind === "pk" || cur.kind === "pkh";
}

function keyName(n: MsNode): string | null {
  const cur = unwrapNode(n);
  return cur.kind === "pk" || cur.kind === "pkh" ? cur.key : null;
}

function collectAndKeys(n: MsNode): string[] | null {
  const cur = unwrapNode(n);
  if (cur.kind === "pk" || cur.kind === "pkh") return [cur.key];
  if (cur.kind === "multi" && cur.k >= cur.keys.length) return [...cur.keys];
  if (cur.kind === "and_v" || cur.kind === "and_b") {
    const left = collectAndKeys(cur.left);
    const right = collectAndKeys(cur.right);
    if (!left || !right) return null;
    return [...left, ...right];
  }
  return null;
}

function collectOrKeys(n: MsNode): string[] | null {
  const cur = unwrapNode(n);
  if (cur.kind === "pk" || cur.kind === "pkh") return [cur.key];
  if (cur.kind === "multi" && cur.k === 1) return [...cur.keys];
  if (cur.kind === "or_i" || cur.kind === "or_d" || cur.kind === "or_c" || cur.kind === "or_b") {
    const left = collectOrKeys(cur.left);
    const right = collectOrKeys(cur.right);
    if (!left || !right) return null;
    return [...left, ...right];
  }
  if (cur.kind === "thresh" && cur.k === 1 && cur.children.every(keyOnly)) {
    return cur.children.map((c) => keyName(c)!);
  }
  return null;
}

function asMultiA(id: string, k: number, keys: string[], sorted = false): MsNode {
  return { id, kind: "multi", k, keys, sorted, tapscript: true };
}

/** Compact Taproot: k-of-n / AND / OR of keys become BIP-342 `multi_a`. Single keys stay `pk`/`pkh`. */
export function forceMultiA(node: MsNode): MsNode {
  switch (node.kind) {
    case "pk":
    case "pkh":
      return node;
    case "multi":
      return { ...node, tapscript: true, sorted: false };
    case "thresh": {
      if (node.children.every(keyOnly)) {
        return asMultiA(
          node.id,
          node.k,
          node.children.map((c) => keyName(c)!),
        );
      }
      return { ...node, children: node.children.map(forceMultiA) };
    }
    case "and_v":
    case "and_b": {
      const keys = collectAndKeys(node);
      if (keys && keys.length >= 2) return asMultiA(node.id, keys.length, keys);
      return { ...node, left: forceMultiA(node.left), right: forceMultiA(node.right) };
    }
    case "or_i":
    case "or_d":
    case "or_c":
    case "or_b": {
      const keys = collectOrKeys(node);
      if (keys && keys.length >= 2) return asMultiA(node.id, 1, keys);
      return { ...node, left: forceMultiA(node.left), right: forceMultiA(node.right) };
    }
    case "andor":
      return { ...node, x: forceMultiA(node.x), y: forceMultiA(node.y), z: forceMultiA(node.z) };
    case "wrap":
      return { ...node, child: forceMultiA(node.child) };
    default:
      return node;
  }
}

export function taprootTree(node: MsNode, keys: TaprootKeys = "pkh"): MsNode {
  return keys === "multi_a" ? forceMultiA(node) : forcePkh(node);
}

export function forcePkh(node: MsNode): MsNode {
  switch (node.kind) {
    case "pk":
      return { ...node, kind: "pkh" };
    case "multi":
      return {
        id: node.id,
        kind: "thresh",
        k: node.k,
        children: node.keys.map((key, i) => {
          const pk: MsNode = { id: `${node.id}_${i}`, kind: "pkh", key };
          return i === 0 ? pk : { id: `${node.id}_a${i}`, kind: "wrap", wrap: "a", child: pk };
        }),
      };
    case "and_v":
    case "and_b":
    case "or_i":
    case "or_d":
    case "or_c":
    case "or_b":
      return { ...node, left: forcePkh(node.left), right: forcePkh(node.right) };
    case "andor":
      return { ...node, x: forcePkh(node.x), y: forcePkh(node.y), z: forcePkh(node.z) };
    case "thresh":
      return { ...node, children: node.children.map(forcePkh) };
    case "wrap":
      return { ...node, child: forcePkh(node.child) };
    default:
      return node;
  }
}

export function compileMiniscript(node: MsNode, compact = true): string {
  const raw = compileNode(node);
  return compact ? raw.replace(/\s+/g, "") : raw;
}

function compileNode(node: MsNode): string {
  switch (node.kind) {
    case "hole":
      return "/*?*/";
    case "pk":
      return `pk(${node.key})`;
    case "pkh":
      return `pkh(${node.key})`;
    case "multi": {
      const keys = node.sorted ? [...node.keys].sort((a, b) => a.localeCompare(b)) : node.keys;
      const name = node.tapscript ? (node.sorted ? "sortedmulti_a" : "multi_a") : "multi";
      return `${name}(${node.k},${keys.join(",")})`;
    }
    case "thresh":
      return `thresh(${node.k},${node.children.map(compileNode).join(",")})`;
    case "older":
      return `older(${node.n})`;
    case "after":
      return `after(${node.n})`;
    case "and_v":
    case "and_b":
    case "or_i":
    case "or_d":
    case "or_c":
    case "or_b":
      return `${node.kind}(${compileNode(node.left)},${compileNode(node.right)})`;
    case "andor":
      return `andor(${compileNode(node.x)},${compileNode(node.y)},${compileNode(node.z)})`;
    case "wrap":
      return `${node.wrap}:${compileNode(node.child)}`;
    case "unknown":
      return node.raw || `${node.name}()`;
  }
}

export function expandAliasKeys(node: MsNode, keys: KeyEntry[], reuse = true): KeyEntry[] {
  const byName = new Map(keys.map((k) => [k.name, k]));
  const out = [...keys];
  for (const n of collectKeys(node)) {
    if (byName.has(n)) continue;
    const m = n.match(/^([A-Za-z_][A-Za-z_]*?)(\d+)$/);
    const src = m ? byName.get(m[1]!) : undefined;
    if (!src) continue;
    const idx = m ? Number(m[2]) : 0;
    const occ = Number.isFinite(idx) && idx > 0 ? idx : 1;
    const account = reuse ? (occ > 1 ? occ - 1 : 0) : idx;
    const child = account > 0 ? childForAccount(src, account) : undefined;
    const expected = accountPathFrom(src.derivation, account > 0 ? account : 0);
    let clone: KeyEntry;
    if (child?.xpub) {
      clone = {
        ...src,
        id: `${src.id}_${n}`,
        name: n,
        xpub: child.xpub,
        derivation: child.path.replace(/^m\//, "") || expected,
        fingerprint: child.fingerprint || src.fingerprint,
        children: [],
      };
    } else if (!reuse) {
      clone = {
        ...src,
        id: `${src.id}_${n}`,
        name: n,
        xpub: "",
        derivation: expected,
        children: [],
      };
    } else {
      const childPath = reuseBranchPath(src.childPath, occ);
      clone = {
        ...src,
        id: `${src.id}_${n}`,
        name: n,
        childPath,
        multipath: childPath.match(/^<[^>]+>/)?.[0] || src.multipath,
        children: [],
      };
    }
    out.push(clone);
    byName.set(n, clone);
  }
  return out;
}

export function substituteKeys(ms: string, keys: KeyEntry[]): string {
  const lookup = [...keys].sort((a, b) => b.name.length - a.name.length);
  const names = lookup.map((k) => k.name).filter(Boolean);
  if (!names.length) return ms;
  const re = new RegExp(`(?<![A-Za-z0-9_])(${names.map(escapeRe).join("|")})(?![A-Za-z0-9_])`, "g");
  return ms.replace(re, (tok) => {
    const k = lookup.find((e) => e.name === tok);
    if (!k?.xpub.trim()) return tok;
    return formatKeyExpr(k);
  });
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripRangeTail(s: string): string {
  return s.replace(/\/(?:<[^>]+>|\d+)\/\*$/, "");
}

export function formatKeyExpr(k: KeyEntry): string {
  const raw = stripRangeTail(k.xpub.trim());
  if (!raw) return k.name;
  const tail = (k.childPath || `${k.multipath || "<0;1>"}/*`).replace(/^\//, "");
  if (raw.startsWith("[")) return `${raw}/${tail}`;
  const path = (k.derivation || "48'/0'/0'/2'").replace(/^m\//, "");
  const fp = (k.fingerprint || "00000000").replace(/^#/, "").slice(0, 8);
  return `[${fp}/${path}]${raw}/${tail}`;
}

/**
 * A lone pk() or pkh() is native SegWit (`wpkh`) or Taproot key-path (`tr(KEY)`).
 * Every other SegWit policy stays `wsh()`. Taproot script trees use `tr(NUMS, TREE)`.
 * An imported wsh(pk(…)) is a different address and is not rewritten.
 */
export { TAPROOT_NUMS_HEX as TAPROOT_NUMS };

/** Taproot script trees are binary: each `{left,right}` pair has exactly two branches. */
export function nestTapScriptTree(leaves: string[]): string {
  const parts = leaves.map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? "";
  const last = parts[parts.length - 1]!;
  return `{${nestTapScriptTree(parts.slice(0, -1))},${last}}`;
}

export function wrapDescriptor(
  inner: string,
  kind: "segwit" | "taproot" = "segwit",
  leaves?: string[],
  internalKey?: string,
): string {
  const bare = inner.match(/^(?:pkh|pk)\(([^()]+)\)$/);
  if (bare) return kind === "taproot" ? `tr(${bare[1]})` : `wpkh(${bare[1]})`;
  if (kind !== "taproot") return `wsh(${inner})`;
  const nums = (internalKey || TAPROOT_NUMS_HEX).trim();
  const parts = (leaves && leaves.length ? leaves : [inner]).filter(Boolean);
  if (parts.length === 1) return `tr(${nums},${parts[0]})`;
  return `tr(${nums},${nestTapScriptTree(parts)})`;
}

export function compileDescriptor(
  node: MsNode,
  keys: KeyEntry[],
  reuse = true,
  outputKind: "segwit" | "taproot" = "segwit",
  taprootKeys: TaprootKeys = "pkh",
): { ok: boolean; miniscript: string; descriptor: string; error?: string } {
  if (hasHoles(node)) {
    return {
      ok: false,
      miniscript: compileMiniscript(node),
      descriptor: "",
      error: "Es fehlen noch Bausteine (leere Slots).",
    };
  }
  const base = reuse ? aliasReuseKeys(node) : node;
  const tree = outputKind === "taproot" ? taprootTree(base, taprootKeys) : base;
  const miniscript = compileMiniscript(tree);
  const expanded = expandAliasKeys(tree, keys, reuse);
  const inner = rewriteSortedMultiForCore(substituteKeys(miniscript, expanded), tree);
  const leaves = outputKind === "taproot"
    ? splitDisjuncts(tree).map((n) => rewriteSortedMultiForCore(substituteKeys(compileMiniscript(n), expandAliasKeys(n, keys, reuse)), n))
    : undefined;
  const internalKey = outputKind === "taproot" ? taprootNumsDescriptorKeyFor(expanded) : undefined;
  const descriptor = descsumCreate(wrapDescriptor(inner, outputKind, leaves, internalKey));
  return { ok: true, miniscript, descriptor };
}

let cachedNode: MsNode | null = null;
let cachedKeys: KeyEntry[] | undefined;
let cachedReuse: boolean | undefined;
let cachedKind: "segwit" | "taproot" | undefined;
let cachedTap: TaprootKeys | undefined;
let cachedOut: ReturnType<typeof compileDescriptor> | null = null;

/** Same root/keys refs (Zustand) skip a second compile in Interpreter / Export / Node. */
export function compileDescriptorCached(
  node: MsNode | null,
  keys: KeyEntry[],
  reuse = true,
  outputKind: "segwit" | "taproot" = "segwit",
  taprootKeys: TaprootKeys = "pkh",
): ReturnType<typeof compileDescriptor> | null {
  if (!node) {
    cachedNode = null;
    cachedOut = null;
    return null;
  }
  if (
    node === cachedNode &&
    keys === cachedKeys &&
    reuse === cachedReuse &&
    outputKind === cachedKind &&
    taprootKeys === cachedTap
  ) {
    return cachedOut;
  }
  cachedNode = node;
  cachedKeys = keys;
  cachedReuse = reuse;
  cachedKind = outputKind;
  cachedTap = taprootKeys;
  cachedOut = compileDescriptor(node, keys, reuse, outputKind, taprootKeys);
  return cachedOut;
}

/**
 * Bitcoin Core: `sortedmulti()` is a descriptor function, valid only as the entire
 * `wsh(sortedmulti(...))` / `sh(sortedmulti(...))` script. Nested miniscript must use `multi()`.
 */
export function rewriteSortedMultiForCore(text: string, root?: MsNode): string {
  const raw = text.trim();
  const wrap = raw.match(/^(wsh|sh)\((.*)\)\s*$/is);
  const inner = wrap ? wrap[2]! : raw;
  const onlyTop =
    (root?.kind === "multi" && Boolean(root.sorted)) ||
    (/^sortedmulti\(/i.test(inner) && (inner.match(/sortedmulti\(/gi) ?? []).length === 1);
  let next = inner.replace(/\bsortedmulti\(/gi, "multi(");
  if (onlyTop) next = next.replace(/^multi\(/, "sortedmulti(");
  return wrap ? `${wrap[1]!.toLowerCase()}(${next})` : next;
}

/** BIP-129 record, Nunchuk order: descriptor (path inside), then "No path restrictions", then the first receive address. */
export function compileBsms(descriptor: string, firstAddress?: string): string {
  const lines = ["BSMS 1.0", descriptor.trim(), "No path restrictions"];
  const addr = firstAddress?.trim();
  if (addr) lines.push(addr);
  return lines.join("\n");
}

/** Receive branch Nunchuk derives the BSMS address from (`EXTERNAL_ALL`, index 0). */
function bsmsReceiveDescriptor(descriptor: string): string {
  const body = stripChecksum(descriptor);
  if (/\/<\d+;\d+>\//.test(body)) return rewriteDescriptorChildPath(descriptor, "0/*");
  if (body.includes("/**")) return descsumCreate(body.replace(/\/\*\*/g, "/0/*"));
  return descriptor;
}

export function bsmsRecord(descriptor: string): string {
  let first = "";
  try {
    first = deriveAddressesLocal(bsmsReceiveDescriptor(descriptor), 0, 0)[0] ?? "";
  } catch {
    first = "";
  }
  return compileBsms(descriptor, first);
}

export function descriptorOrderVariants(
  stages: Stage[],
  keys: KeyEntry[],
  reuse = true,
  limit = 120,
  nesting: Nesting = "late",
): { stages: Stage[]; descriptor: string; checksum: string; orders: string[]; childPath: string }[] {
  const variants = stageKeyOrderVariants(stages, limit);
  const seen = new Set<string>();
  const out: { stages: Stage[]; descriptor: string; checksum: string; orders: string[]; childPath: string }[] = [];
  for (const next of variants) {
    const { root } = compileStages(next, reuse, nesting);
    const compiled = compileDescriptor(root, keys, reuse);
    if (!compiled.ok) continue;
    for (const tail of CHILD_PATH_FORMS) {
      const descriptor = rewriteDescriptorChildPath(compiled.descriptor, tail);
      const hash = descriptor.lastIndexOf("#");
      const checksum = hash >= 0 ? descriptor.slice(hash + 1) : "";
      if (!checksum || seen.has(checksum)) continue;
      seen.add(checksum);
      out.push({
        stages: next,
        descriptor,
        checksum,
        childPath: tail,
        orders: next.map((s) => s.keys.join(" · ")),
      });
    }
  }
  return out;
}
