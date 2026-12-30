/** Live UTXO-picker totals. Mirrors Send-tab fee placement; does not build a transaction. */

export const PICK_DUST_SATS = 546;

export type PickSpendStatus = "idle" | "noAmount" | "insufficient" | "amountDust" | "dust" | "change" | "exact";

export type PickSpendSummary = {
  status: PickSpendStatus;
  inputSats: number;
  paySats: number;
  feeSats: number;
  changeSats: number;
  shortfallSats: number;
};

function sats(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

/**
 * Default Send path takes the fee from the entered amount, so leftover is
 * selected minus that amount. "Fee from change" subtracts the fee from leftover.
 * Leftover 1–545 sat is dust and joins the fee. Leftover ≥ 546 sat is one change output.
 */
export function pickSpendSummary(opts: {
  inputSats: number;
  paySats: number;
  feeSats: number;
  feeFromChange: boolean;
}): PickSpendSummary {
  const inputSats = sats(opts.inputSats);
  const paySats = sats(opts.paySats);
  const feeSats = sats(opts.feeSats);
  const base = { inputSats, paySats, feeSats, changeSats: 0, shortfallSats: 0 };

  if (inputSats <= 0) return { ...base, status: "idle" };
  if (paySats <= 0) return { ...base, status: "noAmount" };

  if (opts.feeFromChange) {
    const leftover = inputSats - paySats - feeSats;
    if (leftover < 0) return { ...base, status: "insufficient", shortfallSats: -leftover };
    if (leftover === 0) return { ...base, status: "exact" };
    if (leftover < PICK_DUST_SATS) return { ...base, status: "dust", changeSats: leftover };
    return { ...base, status: "change", changeSats: leftover };
  }

  if (paySats - feeSats < PICK_DUST_SATS) {
    return { ...base, status: "amountDust", shortfallSats: Math.max(0, PICK_DUST_SATS - (paySats - feeSats)) };
  }
  const leftover = inputSats - paySats;
  if (leftover < 0) return { ...base, status: "insufficient", shortfallSats: -leftover };
  if (leftover === 0) return { ...base, status: "exact" };
  if (leftover < PICK_DUST_SATS) return { ...base, status: "dust", changeSats: leftover };
  return { ...base, status: "change", changeSats: leftover };
}

/** Change output the builder would create. Dust leftover and exact cover return 0. */
export function changeOutputSats(opts: {
  inputSats: number;
  paySats: number;
  feeSats: number;
  feeFromChange: boolean;
}): number {
  const hit = pickSpendSummary(opts);
  return hit.status === "change" ? hit.changeSats : 0;
}
