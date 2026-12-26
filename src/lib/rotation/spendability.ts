import { baseKeyName, type KeyEntry } from "../miniscript/keys.ts";
import { needMet, stageNeeds, type PathNeed } from "../miniscript/recovery-select.ts";
import { describeStageSlots, type Stage } from "../miniscript/stages.ts";
import { keyCanSign, type SelectedRotationKey } from "./types.ts";

export type PathSpend = {
  index: number;
  quorum: string;
  delay: number;
  lock: "older" | "after";
  immediate: boolean;
  met: boolean;
};

export type SpendabilityReport = {
  available: string[];
  lost: string[];
  paths: PathSpend[];
  blocked: boolean;
  timelockOnly: boolean;
  immediateCount: number;
  laterCount: number;
};

export function availableSignerNames(
  keys: readonly Pick<KeyEntry, "name">[],
  selected: readonly SelectedRotationKey[],
): string[] {
  const lost = new Set(selected.filter((s) => !keyCanSign(s.reason)).map((s) => baseKeyName(s.name)));
  const names = new Set<string>();
  for (const key of keys) {
    const name = baseKeyName(key.name);
    if (!name || lost.has(name)) continue;
    names.add(name);
  }
  for (const row of selected) {
    if (keyCanSign(row.reason)) names.add(baseKeyName(row.name));
  }
  return [...names];
}

export function lostSignerNames(selected: readonly SelectedRotationKey[]): string[] {
  return selected.filter((s) => !keyCanSign(s.reason)).map((s) => baseKeyName(s.name));
}

function pathImmediate(slot: { delay: number; lock?: string } | undefined): boolean {
  if (!slot) return false;
  return slot.lock !== "after" && slot.delay <= 0;
}

export function rotationSpendability(opts: {
  stages: Stage[];
  reuse: boolean;
  keys: KeyEntry[];
  selected: SelectedRotationKey[];
}): SpendabilityReport {
  const available = availableSignerNames(opts.keys, opts.selected);
  const present = new Set(available);
  const needs: PathNeed[] = stageNeeds(opts.stages, opts.reuse, opts.keys);
  const slots = describeStageSlots(opts.stages, opts.reuse);
  const paths: PathSpend[] = needs.map((need, index) => {
    const slot = slots[index];
    const immediate = pathImmediate(slot);
    return {
      index,
      quorum: need.quorum,
      delay: slot?.delay ?? 0,
      lock: slot?.lock === "after" ? "after" : "older",
      immediate,
      met: needMet(need, present),
    };
  });
  const usable = paths.filter((p) => p.met);
  const immediateCount = usable.filter((p) => p.immediate).length;
  const laterCount = usable.filter((p) => !p.immediate).length;
  return {
    available,
    lost: lostSignerNames(opts.selected),
    paths,
    blocked: usable.length === 0,
    timelockOnly: usable.length > 0 && immediateCount === 0,
    immediateCount,
    laterCount,
  };
}
