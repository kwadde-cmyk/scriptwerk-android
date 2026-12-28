/** Durable per-descriptor usage so a wallet stays locked after restart, switch, or offline. */

export const WALLET_USAGE_KEY = "scriptwerk-wallet-usage-v1";

export type WalletUsageRecord = {
  used: boolean;
  hasUtxos: boolean;
  hadActivity: boolean;
  observedAt: number;
};

export type WalletUsageMap = Record<string, WalletUsageRecord>;

export type UsageObservation = {
  hasUtxos: boolean;
  hasHistory: boolean;
  observedAt?: number;
};

function normChecksum(checksum: string | null | undefined): string {
  return (checksum ?? "").trim().toLowerCase();
}

export function emptyUsage(): WalletUsageRecord {
  return { used: false, hasUtxos: false, hadActivity: false, observedAt: 0 };
}

export function decodeUsageMap(raw: string | null | undefined): WalletUsageMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: WalletUsageMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const checksum = normChecksum(key);
      if (!checksum || !value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      const hasUtxos = Boolean(row.hasUtxos);
      const hadActivity = Boolean(row.hadActivity) || hasUtxos;
      const used = Boolean(row.used) || hasUtxos || hadActivity;
      out[checksum] = {
        used,
        hasUtxos,
        hadActivity,
        observedAt: Number(row.observedAt) || 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function encodeUsageMap(map: WalletUsageMap): string {
  return JSON.stringify(map);
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function readUsageMap(): WalletUsageMap {
  const store = storage();
  if (!store) return {};
  return decodeUsageMap(store.getItem(WALLET_USAGE_KEY));
}

export function writeUsageMap(map: WalletUsageMap): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(WALLET_USAGE_KEY, encodeUsageMap(map));
  } catch {
    /* quota */
  }
}

export function usageFor(checksum: string | null | undefined, map = readUsageMap()): WalletUsageRecord {
  const key = normChecksum(checksum);
  if (!key) return emptyUsage();
  return map[key] ?? emptyUsage();
}

export function walletIsUsed(checksum: string | null | undefined, map = readUsageMap()): boolean {
  return usageFor(checksum, map).used;
}

/** Merge a scan observation. `used` stays true forever once set. */
export function mergeUsage(prev: WalletUsageRecord | undefined, obs: UsageObservation): WalletUsageRecord {
  const hasUtxos = Boolean(obs.hasUtxos);
  const hadActivity = Boolean(prev?.hadActivity) || Boolean(obs.hasHistory) || hasUtxos;
  const used = Boolean(prev?.used) || hasUtxos || hadActivity;
  return {
    used,
    hasUtxos,
    hadActivity,
    observedAt: obs.observedAt ?? Date.now(),
  };
}

export function observeWalletUsage(
  checksum: string | null | undefined,
  obs: UsageObservation,
  map = readUsageMap(),
): WalletUsageMap {
  const key = normChecksum(checksum);
  if (!key) return map;
  const next = { ...map, [key]: mergeUsage(map[key], obs) };
  writeUsageMap(next);
  return next;
}

export function observationFromWatch(snap: {
  checksum?: string;
  unspents?: readonly unknown[];
  total?: number;
  addresses?: readonly { used?: boolean; coins?: number; amount?: number }[];
} | null | undefined): UsageObservation | null {
  if (!snap) return null;
  const hasUtxos = (snap.unspents?.length ?? 0) > 0 || (Number(snap.total) || 0) > 0;
  const hasHistory =
    hasUtxos ||
    Boolean(snap.addresses?.some((a) => a.used || (a.coins ?? 0) > 0 || (Number(a.amount) || 0) > 0));
  return { hasUtxos, hasHistory };
}

export function observationFromUtxoScan(scan: {
  unspents?: readonly unknown[];
  total?: number;
  used?: readonly (readonly boolean[])[];
} | null | undefined): UsageObservation | null {
  if (!scan) return null;
  const hasUtxos = (scan.unspents?.length ?? 0) > 0 || (Number(scan.total) || 0) > 0;
  const hasHistory = hasUtxos || Boolean(scan.used?.some((row) => row.some(Boolean)));
  return { hasUtxos, hasHistory };
}
