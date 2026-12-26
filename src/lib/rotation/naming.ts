/** Unique library name so `savePolicy` (matches by name) never overwrites the source wallet. */
export function uniqueWalletName(oldName: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const base = stripVersionSuffix(oldName.trim() || "Wallet");
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} (v${n})`.slice(0, 80);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (v${Date.now()})`.slice(0, 80);
}

export function stripVersionSuffix(name: string): string {
  return name.replace(/\s+\(v\d+\)\s*$/i, "").trim() || name.trim() || "Wallet";
}

export function namesCollide(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase() && Boolean(a.trim());
}
