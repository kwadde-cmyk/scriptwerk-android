import { uid } from "../utils.ts";
import type { MsNode, WrapCode } from "./ast.ts";
import { hole } from "./ast.ts";
import { descsumCheck } from "./checksum.ts";

const WRAP_SET = new Set<WrapCode>(["v", "a", "c", "d", "j", "n", "t", "u", "l", "s"]);
const FRAGMENTS = new Set([
  "pk",
  "pkh",
  "multi",
  "sortedmulti",
  "multi_a",
  "sortedmulti_a",
  "thresh",
  "older",
  "after",
  "and_v",
  "and_b",
  "andor",
  "or_i",
  "or_d",
  "or_c",
  "or_b",
]);

export interface ParseResult {
  node: MsNode;
  rest?: string;
  wrapper: "none" | "wsh" | "sh_wsh" | "wpkh" | "tr";
  checksum?: string;
  rawInner: string;
}

export function parseAny(input: string): ParseResult {
  const trimmed = stripScriptComments(input.trim());
  if (!trimmed) throw new Error("Leere Eingabe.");

  const bsms = extractFromBsms(trimmed);
  const src = (bsms ?? trimmed).replace(/\s+/g, "");

  const hash = src.lastIndexOf("#");
  let body = src;
  let checksum: string | undefined;
  if (hash > 0 && /^[a-z0-9]{8}$/i.test(src.slice(hash + 1))) {
    checksum = src.slice(hash + 1);
    body = src.slice(0, hash);
  }

  if (checksum && !descsumCheck(`${body}#${checksum}`)) {
    throw new Error("import.err.checksum");
  }

  let wrapper: ParseResult["wrapper"] = "none";
  let inner = body;
  if (/^wpkh\(/i.test(inner) && inner.endsWith(")")) {
    const key = inner.slice(inner.indexOf("(") + 1, -1);
    if (!key) throw new Error("wpkh braucht einen Key.");
    return {
      node: { id: uid(), kind: "pk", key },
      wrapper: "wpkh",
      checksum,
      rawInner: `pk(${key})`,
    };
  }
  if (inner.startsWith("wsh(") && inner.endsWith(")")) {
    wrapper = "wsh";
    inner = inner.slice(4, -1);
  } else if (inner.startsWith("sh(wsh(") && inner.endsWith("))")) {
    wrapper = "sh_wsh";
    inner = inner.slice(7, -2);
  } else if (/^tr\(/i.test(inner) && inner.endsWith(")")) {
    const rawInner = inner.slice(3, -1);
    return {
      node: parseTrNode(rawInner),
      wrapper: "tr",
      checksum,
      rawInner,
    };
  } else if (inner.startsWith("musig(")) {
    throw new Error("import.err.taproot");
  }

  const node = parseExpression(inner, 0).node;
  return { node, wrapper, checksum, rawInner: inner };
}

function stripScriptComments(s: string): string {
  return s
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n")
    .trim();
}

function extractFromBsms(s: string): string | null {
  const t = s.trim();
  if (!t.toUpperCase().startsWith("BSMS")) return null;
  const parts = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const desc = parts.find((l) => /^(wsh|sh|tr|wpkh)\(/i.test(l));
  if (desc) return desc;
  const compact = t.replace(/\s+/g, "");
  const idx = compact.search(/wsh\(|sh\(|tr\(|wpkh\(/i);
  if (idx >= 0) return compact.slice(idx);
  throw new Error("BSMS ohne Descriptor-Zeile.");
}

interface Cursor {
  s: string;
  i: number;
}

function parseExpression(s: string, start: number): { node: MsNode; i: number } {
  const c: Cursor = { s, i: start };
  skip(c);
  const wrappers: WrapCode[] = [];
  while (true) {
    skip(c);
    const ident = peekIdent(c);
    if (ident && WRAP_SET.has(ident as WrapCode) && c.s[c.i + ident.length] === ":") {
      wrappers.push(ident as WrapCode);
      c.i += ident.length + 1;
      continue;
    }
    break;
  }

  skip(c);
  const name = readIdent(c);
  if (!name) throw new Error(`Unerwartetes Zeichen an Position ${c.i}.`);

  if (c.s[c.i] !== "(") {
    throw new Error(`Erwartet '(' nach ${name}.`);
  }
  const args = readArgs(c);
  let node: MsNode;
  if (name === "tr" || name === "musig") {
    throw new Error("import.err.taproot");
  }
  if (!FRAGMENTS.has(name)) {
    node = { id: uid(), kind: "unknown", name, raw: `${name}(${args.join(",")})` };
  } else {
    node = buildFromArgs(name, args);
  }
  for (let w = wrappers.length - 1; w >= 0; w--) {
    node = { id: uid(), kind: "wrap", wrap: wrappers[w]!, child: node };
  }
  return { node, i: c.i };
}

function buildFromArgs(name: string, args: string[]): MsNode {
  switch (name) {
    case "pk":
    case "pkh":
      if (args.length !== 1) throw new Error(`${name} braucht genau einen Key.`);
      return { id: uid(), kind: name, key: args[0]! };
    case "older":
    case "after": {
      if (args.length !== 1) throw new Error(`${name} braucht eine Zahl.`);
      const n = Number(args[0]);
      if (!Number.isFinite(n) || n < 1) throw new Error(`${name}(${args[0]}) ist ungültig.`);
      return { id: uid(), kind: name, n: Math.floor(n) };
    }
    case "multi":
    case "sortedmulti":
    case "multi_a":
    case "sortedmulti_a": {
      if (args.length < 2) throw new Error("multi braucht k und mindestens einen Key.");
      const k = Number(args[0]);
      const keys = args.slice(1);
      if (!Number.isInteger(k) || k < 1 || k > keys.length) {
        throw new Error(`multi: k=${args[0]} passt nicht zu ${keys.length} Keys.`);
      }
      return {
        id: uid(),
        kind: "multi",
        k,
        keys,
        sorted: name === "sortedmulti" || name === "sortedmulti_a",
        tapscript: name === "multi_a" || name === "sortedmulti_a",
      };
    }
    case "thresh": {
      if (args.length < 2) throw new Error("thresh braucht k und Zweige.");
      const k = Number(args[0]);
      const children = args.slice(1).map((a) => parseExpression(a, 0).node);
      if (!Number.isInteger(k) || k < 1 || k > children.length) {
        throw new Error(`thresh: k=${args[0]} passt nicht.`);
      }
      return { id: uid(), kind: "thresh", k, children };
    }
    case "and_v":
    case "and_b":
    case "or_i":
    case "or_d":
    case "or_c":
    case "or_b": {
      if (args.length !== 2) throw new Error(`${name} braucht genau zwei Argumente.`);
      return {
        id: uid(),
        kind: name,
        left: parseExpression(args[0]!, 0).node,
        right: parseExpression(args[1]!, 0).node,
      };
    }
    case "andor": {
      if (args.length !== 3) throw new Error("andor braucht drei Argumente (X, Y, Z).");
      return {
        id: uid(),
        kind: "andor",
        x: parseExpression(args[0]!, 0).node,
        y: parseExpression(args[1]!, 0).node,
        z: parseExpression(args[2]!, 0).node,
      };
    }
    default:
      return hole();
  }
}

function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "(" && depthBracket === 0) depthParen++;
    else if (ch === ")" && depthBracket === 0) depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{" && depthBracket === 0) depthBrace++;
    else if (ch === "}" && depthBracket === 0) depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === sep && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      const piece = s.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function flattenTapTree(expr: string): string[] {
  const s = expr.trim();
  if (s.startsWith("{") && s.endsWith("}")) {
    return splitTopLevel(s.slice(1, -1), ",").flatMap(flattenTapTree);
  }
  return s ? [s] : [];
}

function combineOrI(nodes: MsNode[]): MsNode {
  if (!nodes.length) throw new Error("tr() braucht einen Script-Baum.");
  return nodes.reduce((left, right) => ({ id: uid(), kind: "or_i" as const, left, right }));
}

/** Key-path `tr(KEY)` becomes pk(KEY). Script trees become the leaves joined with or_i. */
function parseTrNode(rawInner: string): MsNode {
  const args = splitTopLevel(rawInner, ",");
  if (args.length === 1) {
    const key = args[0]!;
    if (!key) throw new Error("tr braucht einen Key.");
    return { id: uid(), kind: "pk", key };
  }
  if (args.length < 2) throw new Error("tr() braucht einen Script-Baum.");
  const leaves = flattenTapTree(args.slice(1).join(","));
  if (!leaves.length) throw new Error("tr() braucht einen Script-Baum.");
  return combineOrI(leaves.map((leaf) => parseExpression(leaf, 0).node));
}

function skip(c: Cursor) {
  while (c.i < c.s.length && /\s/.test(c.s[c.i]!)) c.i++;
}

function peekIdent(c: Cursor): string | null {
  const m = c.s.slice(c.i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
  return m ? m[0] : null;
}

function readIdent(c: Cursor): string {
  const m = peekIdent(c);
  if (!m) return "";
  c.i += m.length;
  return m;
}

function readArgs(c: Cursor): string[] {
  if (c.s[c.i] !== "(") throw new Error("Erwartet '('.");
  c.i++;
  const args: string[] = [];
  let depth = 1;
  let start = c.i;
  let inBrackets = 0;
  while (c.i < c.s.length) {
    const ch = c.s[c.i]!;
    if (ch === "[") inBrackets++;
    if (ch === "]") inBrackets = Math.max(0, inBrackets - 1);
    if (ch === "(" && inBrackets === 0) depth++;
    else if (ch === ")" && inBrackets === 0) {
      depth--;
      if (depth === 0) {
        const piece = c.s.slice(start, c.i).trim();
        if (piece) args.push(piece);
        c.i++;
        return args;
      }
    } else if (ch === "," && depth === 1 && inBrackets === 0) {
      args.push(c.s.slice(start, c.i).trim());
      start = c.i + 1;
    }
    c.i++;
  }
  throw new Error("Klammern nicht geschlossen.");
}
