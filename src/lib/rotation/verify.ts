import { checksumOf } from "../miniscript/checksum.ts";

export type NodeCheckLike = {
  issolvable: boolean;
  checksum: string;
  exportChecksum?: string;
  checksumNote?: "match" | "receive" | "differ";
  addresses: string[];
  source?: "demo" | "core";
};

export function step5Checked(session: { nodeVerified: boolean; usbVerified: boolean }): boolean {
  return Boolean(session.nodeVerified || session.usbVerified);
}

export function step5ContinueKey(session: {
  nodeVerified: boolean;
  usbVerified: boolean;
}): "rot.nextContinue" | "rot.nextUnchecked" {
  return step5Checked(session) ? "rot.nextContinue" : "rot.nextUnchecked";
}

export function nodeCheckConfirmsTarget(opts: {
  lastCheck: NodeCheckLike | null | undefined;
  descriptor: string;
  targetAddress: string;
}): boolean {
  const { lastCheck, descriptor, targetAddress } = opts;
  if (!lastCheck?.issolvable || !descriptor.trim() || !targetAddress.trim()) return false;
  const exportCs = checksumOf(descriptor);
  const checksumOk =
    lastCheck.checksum === exportCs ||
    lastCheck.exportChecksum === exportCs ||
    lastCheck.checksumNote === "match" ||
    lastCheck.checksumNote === "receive";
  if (!checksumOk) return false;
  if (lastCheck.addresses.length) return lastCheck.addresses[0] === targetAddress;
  return lastCheck.source === "demo";
}
