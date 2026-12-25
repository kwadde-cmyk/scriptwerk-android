import { toLedgerTemplate } from "./bip388.ts";
import {
  LEDGER_NANO_S_TEMPLATE_LIMIT,
  LEDGER_NANO_SP_TEMPLATE_LIMIT,
  utf8ByteLength,
} from "./policy-length.ts";

export { LEDGER_NANO_S_TEMPLATE_LIMIT, LEDGER_NANO_SP_TEMPLATE_LIMIT };
export const LEDGER_NANO_S_PARSED_LIMIT = 320;
export const LEDGER_NANO_SP_PARSED_LIMIT = 896;
export const LEDGER_NANO_S_PARSE_DEPTH = 10;
export const LEDGER_NANO_SP_PARSE_DEPTH = 16;
export const LEDGER_NANO_S_TAPTREE_DEPTH = 4;
export const LEDGER_NANO_SP_TAPTREE_DEPTH = 9;
export const LEDGER_MAX_THRESH_NESTING = 4;

/**
 * Parsed AST sizes from Ledger app-bitcoin `nanos` (`wallet.h` + `wallet.c`),
 * measured with the Nano S ABI (`-fshort-enums`, 4-byte alignment).
 * Header comments list packed 2/4-byte nodes; the compiled `unsigned int`
 * miniscript flags make `policy_node_t` 8 bytes, so `pk`/`pkh` are 12+12=24
 * bytes. `pk()` / `pkh()` stay `TOKEN_PK` / `TOKEN_PKH` — they are not rewritten
 * into a `c:` wrapper node. `parse_descriptor_template` 4-byte-aligns every allocation.
 */
const SIZE = {
  constant: 8,
  withScript: 12,
  withScript2: 12,
  withScript3: 16,
  withKey: 12,
  placeholder: 12,
  uint32: 12,
  multisig: 16,
  scriptlist: 4,
  thresh: 16,
  tr: 12,
  tree: 6,
} as const;

const WRAPPERS = new Set(["a", "s", "c", "t", "d", "v", "j", "n", "l", "u"]);
const BINARY = new Set(["and_v", "and_b", "and_n", "or_b", "or_c", "or_d", "or_i"]);

export type LedgerLimitHit =
  | "template-s"
  | "template-sp"
  | "parsed-s"
  | "parsed-sp"
  | "depth-s"
  | "depth-sp"
  | "taptree-s"
  | "taptree-sp"
  | "thresh";

export interface LedgerPolicyAnalysis {
  template: string;
  taproot: boolean;
  templateBytes: number;
  parsedBytes: number | null;
  parseDepth: number | null;
  tapTreeDepth: number | null;
  threshNesting: number | null;
  parseOk: boolean;
  hits: LedgerLimitHit[];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

class OutBuf {
  offset = 0;
  alloc(size: number, align = true) {
    if (align) this.offset = align4(this.offset);
    this.offset += size;
  }
}

class TemplateParser {
  i = 0;
  maxDepth = 0;
  maxTap = 0;
  maxThresh = 0;
  readonly buf = new OutBuf();
  s: string;
  constructor(s: string) {
    this.s = s;
  }

  peek(): string {
    return this.s[this.i] ?? "";
  }
  eat(ch: string) {
    if (this.s[this.i] !== ch) throw new Error("parse");
    this.i++;
  }
  ident(): string {
    const m = this.s.slice(this.i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (!m) return "";
    this.i += m[0].length;
    return m[0];
  }
  digits() {
    const m = this.s.slice(this.i).match(/^\d+/);
    if (!m) throw new Error("parse");
    this.i += m[0].length;
  }

  parsePlaceholder() {
    this.eat("@");
    this.digits();
    this.eat("/");
    if (this.peek() === "*") {
      this.eat("*");
      this.eat("*");
    } else {
      this.eat("<");
      this.digits();
      this.eat(";");
      this.digits();
      this.eat(">");
      this.eat("/");
      this.eat("*");
    }
    this.buf.alloc(SIZE.placeholder, true);
  }

  parseTree(depth: number) {
    this.maxTap = Math.max(this.maxTap, depth);
    this.buf.alloc(SIZE.tree, true);
    if (this.peek() !== "{") {
      this.buf.alloc(0, true);
      this.parseScript(depth + 1, 0);
    } else {
      this.eat("{");
      this.buf.alloc(0, true);
      this.parseTree(depth + 1);
      this.eat(",");
      this.buf.alloc(0, true);
      this.parseTree(depth + 1);
      this.eat("}");
    }
  }

  parseScript(depth: number, thresh: number) {
    this.maxDepth = Math.max(this.maxDepth, depth);
    let nWrap = 0;
    while (WRAPPERS.has(this.s[this.i] ?? "") && this.s[this.i + 1] === ":") {
      nWrap++;
      this.i += 2;
    }
    if (nWrap) {
      this.maxDepth = Math.max(this.maxDepth, depth + nWrap);
      for (let w = 0; w < nWrap; w++) this.buf.alloc(SIZE.withScript, true);
      depth += nWrap;
    }
    if (this.peek() === "0" || this.peek() === "1") {
      this.i++;
      this.buf.alloc(SIZE.constant, true);
      return;
    }
    const tok = this.ident();
    this.eat("(");
    if (tok === "sh" || tok === "wsh") {
      this.buf.alloc(SIZE.withScript, true);
      this.buf.alloc(0, true);
      this.parseScript(depth + 1, thresh);
    } else if (tok === "wpkh") {
      this.buf.alloc(SIZE.withKey, true);
      this.parsePlaceholder();
    } else if (tok === "tr") {
      this.buf.alloc(SIZE.tr, true);
      this.parsePlaceholder();
      if (this.peek() === ",") {
        this.eat(",");
        this.buf.alloc(0, true);
        this.parseTree(depth + 1);
      }
    } else if (tok === "pk" || tok === "pkh" || tok === "pk_k" || tok === "pk_h") {
      this.buf.alloc(SIZE.withKey, true);
      this.parsePlaceholder();
    } else if (tok === "older" || tok === "after") {
      this.buf.alloc(SIZE.uint32, true);
      this.digits();
    } else if (BINARY.has(tok)) {
      this.buf.alloc(SIZE.withScript2, true);
      this.buf.alloc(0, true);
      this.parseScript(depth + 1, thresh);
      this.eat(",");
      this.buf.alloc(0, true);
      this.parseScript(depth + 1, thresh);
    } else if (tok === "andor") {
      this.buf.alloc(SIZE.withScript3, true);
      for (let k = 0; k < 3; k++) {
        this.buf.alloc(0, true);
        this.parseScript(depth + 1, thresh);
        if (k < 2) this.eat(",");
      }
    } else if (tok === "thresh") {
      const next = thresh + 1;
      this.maxThresh = Math.max(this.maxThresh, next);
      this.buf.alloc(SIZE.thresh, true);
      this.digits();
      this.eat(",");
      this.buf.alloc(SIZE.scriptlist, true);
      this.buf.alloc(0, true);
      this.parseScript(depth + 1, next);
      while (this.peek() === ",") {
        this.eat(",");
        this.buf.alloc(SIZE.scriptlist, true);
        this.buf.alloc(0, true);
        this.parseScript(depth + 1, next);
      }
    } else if (tok === "multi" || tok === "sortedmulti" || tok === "multi_a" || tok === "sortedmulti_a") {
      this.buf.alloc(SIZE.multisig, true);
      this.digits();
      while (this.peek() === ",") {
        this.eat(",");
        this.parsePlaceholder();
      }
    } else {
      throw new Error("parse");
    }
    this.eat(")");
  }
}

export function analyzeLedgerPolicy(template: string): LedgerPolicyAnalysis {
  const prepared = toLedgerTemplate(template);
  const taproot = /^tr\(/i.test(prepared);
  const templateBytes = prepared ? utf8ByteLength(prepared) : 0;
  const hits: LedgerLimitHit[] = [];
  if (templateBytes > LEDGER_NANO_SP_TEMPLATE_LIMIT) hits.push("template-sp");
  else if (templateBytes > LEDGER_NANO_S_TEMPLATE_LIMIT) hits.push("template-s");

  let parsedBytes: number | null = null;
  let parseDepth: number | null = null;
  let tapTreeDepth: number | null = null;
  let threshNesting: number | null = null;
  let parseOk = false;
  if (prepared) {
    try {
      const parser = new TemplateParser(prepared.replace(/\s+/g, ""));
      parser.parseScript(0, 0);
      if (parser.i !== parser.s.length) throw new Error("parse");
      parsedBytes = parser.buf.offset;
      parseDepth = parser.maxDepth;
      tapTreeDepth = parser.maxTap;
      threshNesting = parser.maxThresh;
      parseOk = true;
    } catch {
      parseOk = false;
    }
  }

  if (parsedBytes != null) {
    if (parsedBytes > LEDGER_NANO_SP_PARSED_LIMIT) hits.push("parsed-sp");
    else if (parsedBytes > LEDGER_NANO_S_PARSED_LIMIT) hits.push("parsed-s");
  }
  if (parseDepth != null) {
    if (parseDepth > LEDGER_NANO_SP_PARSE_DEPTH) hits.push("depth-sp");
    else if (parseDepth > LEDGER_NANO_S_PARSE_DEPTH) hits.push("depth-s");
  }
  if (tapTreeDepth != null && taproot) {
    if (tapTreeDepth > LEDGER_NANO_SP_TAPTREE_DEPTH) hits.push("taptree-sp");
    else if (tapTreeDepth > LEDGER_NANO_S_TAPTREE_DEPTH) hits.push("taptree-s");
  }
  if ((threshNesting ?? 0) > LEDGER_MAX_THRESH_NESTING) hits.push("thresh");

  return {
    template: prepared,
    taproot,
    templateBytes,
    parsedBytes,
    parseDepth,
    tapTreeDepth,
    threshNesting,
    parseOk,
    hits,
  };
}

/** i18n key for a Ledger 0x6a80 after register. Never uses the SegWit sortedmulti hint on tr(). */
export function ledgerIncorrectDataKey(template: string): string {
  const a = analyzeLedgerPolicy(template);
  if (a.hits.includes("template-sp")) return "hw.err.6a80.templateSp";
  if (a.hits.includes("parsed-sp")) return "hw.err.6a80.parsedSp";
  if (a.hits.includes("depth-sp") || a.hits.includes("taptree-sp")) return "hw.err.6a80.depthSp";
  if (a.hits.includes("template-s")) return "hw.err.6a80.templateS";
  if (a.hits.includes("parsed-s")) return "hw.err.6a80.parsedS";
  if (a.hits.includes("depth-s")) return "hw.err.6a80.depthS";
  if (a.hits.includes("taptree-s")) return "hw.err.6a80.taptreeS";
  if (a.hits.includes("thresh")) return "hw.err.6a80.thresh";
  return a.taproot ? "hw.err.6a80.taproot" : "hw.err.6a80.segwit";
}

export function ledgerPolicyOverNanoSPlus(template: string): boolean {
  const a = analyzeLedgerPolicy(template);
  return a.hits.some((h) => h.endsWith("-sp") || h === "thresh");
}
