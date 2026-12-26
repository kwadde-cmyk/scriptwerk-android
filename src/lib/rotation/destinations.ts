/** One fresh target receive address per sweep bundle (`#0`, `#1`, …). Never a source-wallet address. */
export function assignTargetDestinations(
  bundleCount: number,
  targetReceives: readonly string[],
  sourceAddresses: readonly string[] = [],
): string[] {
  const blocked = new Set(sourceAddresses.map((a) => a.trim()).filter(Boolean));
  const pool: string[] = [];
  for (const raw of targetReceives) {
    const address = raw.trim();
    if (!address || blocked.has(address) || pool.includes(address)) continue;
    pool.push(address);
  }
  const n = Math.max(0, Math.floor(bundleCount));
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(pool[i] ?? "");
  return out;
}

export function destinationIsForeign(dest: string, sourceAddresses: readonly string[]): boolean {
  const address = dest.trim();
  if (!address) return false;
  return !sourceAddresses.some((a) => a.trim() === address);
}

export function changeGoesToSource(outputs: readonly string[], sourceAddresses: readonly string[]): boolean {
  const source = new Set(sourceAddresses.map((a) => a.trim()).filter(Boolean));
  return outputs.some((a) => source.has(a.trim()));
}
