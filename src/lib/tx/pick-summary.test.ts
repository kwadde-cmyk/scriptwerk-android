import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { changeOutputSats, pickSpendSummary } from "./pick-summary.ts";

describe("UTXO picker spend summary", () => {
  it("reports idle and missing amount", () => {
    assert.equal(pickSpendSummary({ inputSats: 0, paySats: 100_000, feeSats: 400, feeFromChange: false }).status, "idle");
    assert.equal(pickSpendSummary({ inputSats: 200_000, paySats: 0, feeSats: 400, feeFromChange: false }).status, "noAmount");
  });

  it("takes the fee from the amount by default and sends leftover as change", () => {
    const hit = pickSpendSummary({ inputSats: 250_000, paySats: 100_000, feeSats: 400, feeFromChange: false });
    assert.equal(hit.status, "change");
    assert.equal(hit.changeSats, 150_000);
  });

  it("subtracts the fee from leftover when fee-from-change is on", () => {
    const hit = pickSpendSummary({ inputSats: 250_000, paySats: 100_000, feeSats: 400, feeFromChange: true });
    assert.equal(hit.status, "change");
    assert.equal(hit.changeSats, 149_600);
  });

  it("flags a short selection without changing the amounts", () => {
    const amountFee = pickSpendSummary({ inputSats: 90_000, paySats: 100_000, feeSats: 400, feeFromChange: false });
    assert.equal(amountFee.status, "insufficient");
    assert.equal(amountFee.shortfallSats, 10_000);
    const changeFee = pickSpendSummary({ inputSats: 100_200, paySats: 100_000, feeSats: 400, feeFromChange: true });
    assert.equal(changeFee.status, "insufficient");
    assert.equal(changeFee.shortfallSats, 200);
  });

  it("treats leftover below 546 sat as dust for the fee", () => {
    const hit = pickSpendSummary({ inputSats: 100_200, paySats: 100_000, feeSats: 400, feeFromChange: false });
    assert.equal(hit.status, "dust");
    assert.equal(hit.changeSats, 200);
  });

  it("treats an exact cover as no change output", () => {
    const hit = pickSpendSummary({ inputSats: 100_000, paySats: 100_000, feeSats: 400, feeFromChange: false });
    assert.equal(hit.status, "exact");
    assert.equal(hit.changeSats, 0);
  });

  it("warns when the amount cannot spare the fee above dust", () => {
    const hit = pickSpendSummary({ inputSats: 10_000, paySats: 800, feeSats: 400, feeFromChange: false });
    assert.equal(hit.status, "amountDust");
  });
});

describe("change output amount", () => {
  it("returns leftover after payments and fee when that leftover is a change output", () => {
    assert.equal(changeOutputSats({ inputSats: 250_000, paySats: 100_000, feeSats: 400, feeFromChange: false }), 150_000);
    assert.equal(changeOutputSats({ inputSats: 250_000, paySats: 100_000, feeSats: 400, feeFromChange: true }), 149_600);
  });

  it("returns no change output when leftover is dust, exact, or short", () => {
    assert.equal(changeOutputSats({ inputSats: 100_200, paySats: 100_000, feeSats: 400, feeFromChange: false }), 0);
    assert.equal(changeOutputSats({ inputSats: 100_000, paySats: 100_000, feeSats: 400, feeFromChange: false }), 0);
    assert.equal(changeOutputSats({ inputSats: 90_000, paySats: 100_000, feeSats: 400, feeFromChange: false }), 0);
  });
});
