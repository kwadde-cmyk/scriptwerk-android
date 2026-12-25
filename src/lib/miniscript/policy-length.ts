import { toLedgerTemplate } from "./bip388.ts";

/** Ledger Nano S wallet-policy template cap (Bitcoin app). */
export const LEDGER_NANO_S_TEMPLATE_LIMIT = 192;
/** Ledger Nano S Plus / Nano X wallet-policy template cap. */
export const LEDGER_NANO_SP_TEMPLATE_LIMIT = 512;

export type LedgerTemplateFit = "ok" | "over-nano-s" | "over-nano-sp";

export interface PolicyByteLengths {
  /** UTF-8 bytes of the BIP-388 template Ledger registers, after `toLedgerTemplate`. */
  templateBytes: number | null;
  template: string | null;
  descriptorBytes: number;
  bsmsBytes: number | null;
  fit: LedgerTemplateFit | null;
}

/** UTF-8 byte length. Ledger counts template bytes, not Unicode code points. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** BIP-388 template as sent to Ledger (checksum stripped, SegWit `sortedmulti` rewrite). */
export function ledgerPolicyTemplate(template: string): string {
  return toLedgerTemplate(template);
}

export function ledgerTemplateByteLength(template: string): number {
  const prepared = ledgerPolicyTemplate(template);
  return prepared ? utf8ByteLength(prepared) : 0;
}

export function ledgerTemplateFit(bytes: number): LedgerTemplateFit {
  if (bytes > LEDGER_NANO_SP_TEMPLATE_LIMIT) return "over-nano-sp";
  if (bytes > LEDGER_NANO_S_TEMPLATE_LIMIT) return "over-nano-s";
  return "ok";
}

export function policyByteLengths(opts: {
  descriptor?: string;
  bsms?: string;
  template?: string | null;
}): PolicyByteLengths {
  const descriptor = opts.descriptor ?? "";
  const rawTemplate = opts.template?.trim() ? opts.template : "";
  const template = rawTemplate ? ledgerPolicyTemplate(rawTemplate) : "";
  const templateBytes = template ? utf8ByteLength(template) : null;
  return {
    templateBytes,
    template: template || null,
    descriptorBytes: descriptor ? utf8ByteLength(descriptor) : 0,
    bsmsBytes: opts.bsms ? utf8ByteLength(opts.bsms) : null,
    fit: templateBytes == null ? null : ledgerTemplateFit(templateBytes),
  };
}
