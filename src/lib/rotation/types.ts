import type { PolicySnapshot } from "../policy-library.ts";

export type KeyReason = "routine" | "compromised" | "lost";
export type RotationScope = "keys-only" | "keys-and-edits";
export type RotationStep = 1 | 2 | 3 | 4 | 5 | 6;
export type RotationStatus = "active" | "paused";
export type LoadedWallet = "source" | "target";

export type SelectedRotationKey = {
  name: string;
  reason: KeyReason;
};

export type RotationSession = {
  version: 1;
  status: RotationStatus;
  step: RotationStep;
  scope: RotationScope;
  selected: SelectedRotationKey[];
  sourceSnapshot: PolicySnapshot;
  sourceSavedId: string | null;
  sourceChecksum: string;
  targetSnapshot: PolicySnapshot | null;
  targetName: string;
  targetSavedId: string | null;
  savedTarget: boolean;
  exported: boolean;
  recoverySheet: boolean;
  nodeVerified: boolean;
  usbVerified: boolean;
  verifyOverride: boolean;
  targetAddresses: string[];
  txids: string[];
  loaded: LoadedWallet;
  uiNonce: number;
};

export function isKeyReason(v: unknown): v is KeyReason {
  return v === "routine" || v === "compromised" || v === "lost";
}

export function isRotationScope(v: unknown): v is RotationScope {
  return v === "keys-only" || v === "keys-and-edits";
}

export function isRotationStep(v: unknown): v is RotationStep {
  return v === 1 || v === 2 || v === 3 || v === 4 || v === 5 || v === 6;
}

export function keyCanSign(reason: KeyReason): boolean {
  return reason === "routine" || reason === "compromised";
}
