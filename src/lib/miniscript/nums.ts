import { BIP32, networks } from "@bitcoinerlab/descriptors";

/** BIP-341 NUMS x-only key. Script-path-only Taproot trees use this as the internal key. */
export const TAPROOT_NUMS_HEX = "50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";

/** Compressed encoding of the BIP-341 NUMS point. Ledger labels matching xpubs as dummy/unspendable. */
export const TAPROOT_NUMS_COMPRESSED = `02${TAPROOT_NUMS_HEX}`;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const NUMS_PUBKEY = hexToBytes(TAPROOT_NUMS_COMPRESSED);
const ZERO_CHAINCODE = new Uint8Array(32);

const XPUB_RE = /(?:xpub|tpub|ypub|zpub|vpub|Ypub|Zpub|Vpub)[1-9A-HJ-NP-Za-km-z]+/;

let cachedMain: string | null = null;
let cachedTest: string | null = null;

function numsNode(testnet: boolean) {
  const network = testnet ? networks.testnet : networks.bitcoin;
  return BIP32.fromPublicKey(NUMS_PUBKEY, ZERO_CHAINCODE, network);
}

/** BIP-388 dummy xpub: NUMS pubkey + 32 zero chain-code bytes. Ledger checks the pubkey, not the chain code. */
export function numsXpub(testnet = false): string {
  if (testnet) {
    cachedTest ??= numsNode(true).neutered().toBase58();
    return cachedTest ?? numsNode(true).neutered().toBase58();
  }
  cachedMain ??= numsNode(false).neutered().toBase58();
  return cachedMain ?? numsNode(false).neutered().toBase58();
}

export function keysAreTestnet(keys: { xpub?: string }[]): boolean {
  return keys.some((k) => /^(tpub|upub|vpub)/i.test((k.xpub || "").trim()));
}

export function isNumsHex(value: string): boolean {
  const hex = value.trim().toLowerCase().replace(/^0x/, "");
  return hex === TAPROOT_NUMS_HEX || hex === TAPROOT_NUMS_COMPRESSED;
}

export function isNumsXpub(value: string): boolean {
  const id = value.match(XPUB_RE)?.[0] ?? "";
  if (!id) return false;
  try {
    const node = BIP32.fromBase58(id);
    return bytesToHex(node.publicKey) === TAPROOT_NUMS_COMPRESSED;
  } catch {
    return false;
  }
}

export function isNumsKey(value: string): boolean {
  return isNumsHex(value) || isNumsXpub(value);
}

/** Descriptor KEY for the unspendable internal key: derived per receive/change index. */
export function taprootNumsDescriptorKey(testnet = false): string {
  return `${numsXpub(testnet)}/<0;1>/*`;
}

export function taprootNumsDescriptorKeyFor(keys: { xpub?: string }[]): string {
  return taprootNumsDescriptorKey(keysAreTestnet(keys));
}
