import type { KeyEntry } from "../miniscript/keys.ts";
import type { MaxOlder, Nesting, Stage } from "../miniscript/stages.ts";
import type { PolicyMode } from "../miniscript/policy-mode.ts";
import type { PolicySnapshot } from "../policy-library.ts";
import type { MsNode } from "../miniscript/ast.ts";

export function snapshotFromStudio(s: {
  keys: KeyEntry[];
  root: MsNode | null;
  stages: Stage[];
  reuseKeys: boolean;
  nesting: Nesting;
  mode: "easy" | "expert";
  outputKind?: "segwit" | "taproot";
  taprootKeys?: "pkh" | "multi_a";
  maxOlder: MaxOlder;
  policyName: string;
  policyMode: PolicyMode;
  originalDescriptor: string;
  liftWarning: string;
}): PolicySnapshot {
  return {
    keys: s.keys,
    root: s.root,
    stages: s.stages,
    network: "mainnet",
    reuseKeys: s.reuseKeys,
    nesting: s.nesting,
    mode: s.mode,
    outputKind: s.outputKind,
    taprootKeys: s.taprootKeys,
    maxOlder: s.maxOlder,
    policyName: s.policyName,
    policyMode: s.policyMode,
    originalDescriptor: s.originalDescriptor,
    liftWarning: s.liftWarning,
  };
}
