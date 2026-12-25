import type { KeyEntry } from "./keys.ts";
import type { MsNode } from "./ast.ts";
import { descsumCreate, stripChecksum } from "./checksum.ts";
import { compileDescriptor, compileDescriptorCached, type TaprootKeys } from "./compile.ts";
import { compileStages, inferNesting, liftIncompleteReason, type Nesting, type Stage } from "./stages.ts";
import type { ParseResult } from "./parser.ts";

export type PolicyMode = "stages" | "display" | "raw";

export function isPolicyMode(v: unknown): v is PolicyMode {
  return v === "stages" || v === "display" || v === "raw";
}

export function policyIsFrozen(mode?: PolicyMode | string | null): boolean {
  return mode === "raw" || mode === "display";
}

const PRIVKEY_RE =
  /\b(?:xprv|tprv|yprv|zprv|vprv|Yprv|Zprv|Vprv)[1-9A-HJ-NP-Za-km-z]+/;
const WIF_RE = /\b(?:5[HJK][1-9A-HJ-NP-Za-km-z]{48}|[KL][1-9A-HJ-NP-Za-km-z]{51})\b/;

export function rejectSecrets(text: string): string | null {
  if (PRIVKEY_RE.test(text) || WIF_RE.test(text)) return "import.err.private";
  return null;
}

export function rejectTaproot(text: string): string | null {
  const s = text.replace(/\s+/g, "");
  if (/\bmusig\(/i.test(s)) return "import.err.taproot";
  return null;
}

export function isTaprootDescriptor(src: string): boolean {
  return /^tr\(/i.test(stripChecksum(src.replace(/\s+/g, "")));
}

export function sourceFromParse(p: ParseResult): string {
  let body = p.rawInner;
  if (p.wrapper === "wpkh") {
    const key = p.rawInner.match(/^(?:pkh|pk)\((.*)\)$/)?.[1] ?? p.rawInner;
    body = `wpkh(${key})`;
  } else if (p.wrapper === "tr") body = `tr(${p.rawInner})`;
  else if (p.wrapper === "wsh") body = `wsh(${p.rawInner})`;
  else if (p.wrapper === "sh_wsh") body = `sh(wsh(${p.rawInner}))`;
  return p.checksum ? `${body}#${p.checksum}` : body;
}

export function ensureDescriptor(src: string): string {
  const compact = src.replace(/\s+/g, "");
  if (!compact) return "";
  let body = stripChecksum(compact);
  if (/^wpkh\(/i.test(body) || /^tr\(/i.test(body)) return descsumCreate(body);
  if (!/^(wsh|sh)\(/i.test(body)) body = `wsh(${body})`;
  return descsumCreate(body);
}

export function isWpkhDescriptor(src: string): boolean {
  return /^wpkh\(/i.test(stripChecksum(src.replace(/\s+/g, "")));
}

/** Key-path Taproot: tr(one key), no script tree. */
export function isTrKeyPath(src: string): boolean {
  const body = stripChecksum(src.replace(/\s+/g, ""));
  const m = body.match(/^tr\((.*)\)$/i);
  if (!m) return false;
  return !m[1]!.includes(",") && !m[1]!.includes("{");
}

export function descriptorsEquivalent(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  return ensureDescriptor(a) === ensureDescriptor(b);
}

export function miniscriptInner(desc: string): string {
  const body = stripChecksum(desc.replace(/\s+/g, ""));
  const sh = body.match(/^sh\(wsh\((.*)\)\)\s*$/i);
  if (sh) return sh[1]!;
  const wsh = body.match(/^wsh\((.*)\)\s*$/i);
  if (wsh) return wsh[1]!;
  const wpkh = body.match(/^wpkh\((.*)\)\s*$/i);
  if (wpkh) return `pk(${wpkh[1]})`;
  const tr = body.match(/^tr\((.*)\)\s*$/i);
  if (tr) {
    const inner = tr[1]!;
    const comma = topLevelComma(inner);
    return comma >= 0 ? inner.slice(comma + 1) : inner;
  }
  return body;
}

function topLevelComma(s: string): number {
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "(" && depthBracket === 0) depthParen++;
    else if (ch === ")" && depthBracket === 0) depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{" && depthBracket === 0) depthBrace++;
    else if (ch === "}" && depthBracket === 0) depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "," && depthParen === 0 && depthBrace === 0 && depthBracket === 0) return i;
  }
  return -1;
}

export function frozenCompile(original: string): ReturnType<typeof compileDescriptor> {
  const descriptor = ensureDescriptor(original);
  return { ok: true, miniscript: miniscriptInner(descriptor), descriptor };
}

let frozenCache: { src: string; out: ReturnType<typeof frozenCompile> } | null = null;

export function compiledForStudio(s: {
  policyMode?: PolicyMode | string | null;
  originalDescriptor?: string;
  root: MsNode | null;
  keys: KeyEntry[];
  reuseKeys: boolean;
  outputKind?: "segwit" | "taproot";
  taprootKeys?: TaprootKeys;
}): ReturnType<typeof compileDescriptor> | null {
  if (policyIsFrozen(s.policyMode) && s.originalDescriptor) {
    if (frozenCache?.src === s.originalDescriptor) return frozenCache.out;
    const out = frozenCompile(s.originalDescriptor);
    frozenCache = { src: s.originalDescriptor, out };
    return out;
  }
  return compileDescriptorCached(
    s.root,
    s.keys,
    s.reuseKeys,
    s.outputKind === "taproot" ? "taproot" : "segwit",
    s.taprootKeys === "multi_a" ? "multi_a" : "pkh",
  );
}

export function inferReuse(stages: Stage[]): boolean {
  const counts = new Map<string, number>();
  for (const s of stages) {
    for (const k of s.keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.values()].some((n) => n > 1);
}

export function classifyImportedPolicy(opts: {
  root: MsNode;
  stages: Stage[];
  keys: KeyEntry[];
  source: string;
  reuseKeys?: boolean;
}): {
  mode: PolicyMode;
  stages: Stage[];
  originalDescriptor: string;
  liftWarning?: string;
  reuseKeys: boolean;
  nesting: Nesting;
  taprootKeys: "pkh" | "multi_a";
} {
  const originalDescriptor = ensureDescriptor(opts.source);
  const nesting = inferNesting(opts.root);
  const incomplete = liftIncompleteReason(opts.root, opts.source);
  const preferReuse = opts.reuseKeys ?? inferReuse(opts.stages);

  if (incomplete || !opts.stages.length) {
    return {
      mode: "raw",
      stages: [],
      originalDescriptor,
      liftWarning: incomplete ?? "empty",
      reuseKeys: preferReuse,
      nesting,
      taprootKeys: /\b(?:sorted)?multi_a\(/.test(originalDescriptor) ? "multi_a" : "pkh",
    };
  }

  const outputKind = isTaprootDescriptor(opts.source) ? "taproot" : "segwit";
  const tapModes: Array<"pkh" | "multi_a"> = outputKind === "taproot" ? ["multi_a", "pkh"] : ["multi_a"];
  for (const reuse of [preferReuse, !preferReuse]) {
    for (const taprootKeys of tapModes) {
      const rebuilt = compileDescriptor(
        compileStages(opts.stages, reuse, nesting).root,
        opts.keys,
        reuse,
        outputKind,
        taprootKeys,
      );
      if (rebuilt.ok && descriptorsEquivalent(originalDescriptor, rebuilt.descriptor)) {
        return {
          mode: "stages",
          stages: opts.stages,
          originalDescriptor: "",
          reuseKeys: reuse,
          nesting,
          taprootKeys:
            outputKind === "taproot"
              ? taprootKeys
              : opts.stages.some((s) => s.hash) || /\bpkh\(/.test(originalDescriptor)
                ? "pkh"
                : "multi_a",
        };
      }
    }
  }

  return {
    mode: "display",
    stages: opts.stages,
    originalDescriptor,
    liftWarning: "recompile",
    reuseKeys: preferReuse,
    nesting,
    taprootKeys:
      outputKind === "taproot"
        ? /\b(?:sorted)?multi_a\(/.test(originalDescriptor)
          ? "multi_a"
          : "pkh"
        : opts.stages.some((s) => s.hash) || /\bpkh\(/.test(originalDescriptor)
          ? "pkh"
          : "multi_a",
  };
}

export function assertImportableText(text: string): string | null {
  return rejectSecrets(text) ?? rejectTaproot(text);
}
