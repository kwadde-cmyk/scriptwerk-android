import { useMemo, useState } from "react";
import {
  keyIsFilled,
  keyNeedsAction,
  normalizeKeyEntry,
  sortKeyEntries,
} from "@/lib/miniscript/keys";
import { isDerivedAlias, reuseAliasHints } from "@/lib/miniscript/stages";
import { compiledForStudio, policyIsFrozen } from "@/lib/miniscript/policy-mode";
import { useStudio } from "@/store/studio";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/use-t";
import { ScrollArea } from "@/components/ui/scroll-area";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useRotation } from "@/store/rotation";
import { KeyLibraryPanel, KeyLibraryWarning, KeyStatusBadge } from "@/components/key-library-panel";
import { KeyDragProvider, type KeyDragPayload, type KeyDropTarget } from "@/components/key-dnd";
import { applyLibraryKeyToSlot, findLibraryKey, isRiskyStatus, type KeyStatus } from "@/lib/key-library";
import { activeWalletUtxoCount, planUnassignSlotToLibrary } from "@/lib/key-slots";
import { checksumOf } from "@/lib/miniscript/checksum";
import { planLockedKeyDrop } from "@/lib/wallet-lock";
import { usageFor } from "@/lib/wallet-usage";
import { useKeyLibrary } from "@/store/key-library";
import { useBitcoind } from "@/store/bitcoind";
import { useWalletLock } from "@/store/wallet-lock";
import { WalletLockBanner } from "@/components/wallet-lock";
import { KeyImportDialog } from "@/components/key-import-dialog";
import { KeyTile, NestedKeyStack } from "@/components/key-tile";

export function KeyBoard({ fill = false }: { fill?: boolean }) {
  const { t } = useT();
  const rawKeys = useStudio((s) => s.keys);
  const keys = useMemo(() => rawKeys.map(normalizeKeyEntry), [rawKeys]);
  const stages = useStudio((s) => s.stages);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const removeUnusedKeys = useStudio((s) => s.removeUnusedKeys);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const details = keys.find((k) => k.id === detailsId) ?? null;
  const aliases = useMemo(() => reuseAliasHints(stages, reuseKeys), [stages, reuseKeys]);
  const masters = useMemo(() => new Set(stages.flatMap((s) => s.keys)), [stages]);
  const visible = useMemo(
    () => sortKeyEntries(stages.length ? keys.filter((k) => !isDerivedAlias(k.name, masters)) : keys, stages),
    [keys, stages, masters],
  );
  const unusedCount = visible.filter((k) => !masters.has(k.name)).length;
  const setStartOpen = useRotation((s) => s.setStartOpen);
  const openStartForUnassign = useRotation((s) => s.openStartForUnassign);
  const openStartForLocked = useRotation((s) => s.openStartForLocked);
  const locked = useWalletLock((s) => s.locked);
  const usage = useWalletLock((s) => s.usage);
  const shiftKeySlots = useStudio((s) => s.shiftKeySlots);
  const placeLibraryKey = useStudio((s) => s.placeLibraryKey);
  const clearKeySlot = useStudio((s) => s.clearKeySlot);
  const library = useKeyLibrary((s) => s.keys);
  const upsertFromKeys = useKeyLibrary((s) => s.upsertFromKeys);
  const lastWatch = useBitcoind((s) => s.lastWatch);
  const lastUtxo = useBitcoind((s) => s.lastUtxo);
  const studioSnap = useStudio((s) => s);
  const childPresent = visible.reduce((n, k) => n + k.children.filter((c) => c.xpub.trim()).length, 0);
  const childNeeded = reuseKeys
    ? childPresent
    : visible.reduce((n, k) => n + (aliases.get(k.name) ?? []).filter((a) => a.account != null).length, 0);

  function closeDetails() {
    setDetailsId(null);
    setExpandedId(null);
  }

  function onKeyDrop(payload: KeyDragPayload, target: KeyDropTarget) {
    const lockedPlan = planLockedKeyDrop({ locked, payload, target });
    if (lockedPlan.action === "block-reorder") {
      toast.message(t("lock.reorderBlocked"));
      return;
    }
    if (lockedPlan.action === "rotate") {
      openStartForLocked(lockedPlan.slotName, lockedPlan.notice);
      return;
    }
    if (target.kind === "library") {
      if (payload.kind !== "slot") return;
      const slot = visible.find((k) => k.name === payload.name);
      if (!slot || !keyIsFilled(slot)) return;
      const compiled = compiledForStudio(studioSnap);
      const checksum = compiled?.ok ? checksumOf(compiled.descriptor) : "";
      const utxoCount = activeWalletUtxoCount({
        lastWatch,
        lastUtxo,
        checksum,
        usageHasUtxos: usageFor(checksum, usage).hasUtxos,
      });
      const plan = planUnassignSlotToLibrary({
        keys: visible,
        library,
        slotName: slot.name,
        utxoCount,
        locked,
      });
      if (plan.action === "rotate") {
        openStartForUnassign(slot.name);
        return;
      }
      if (plan.action !== "clear") return;
      upsertFromKeys([slot]);
      clearKeySlot(slot.name);
      toast.success(t("lib.unassigned", { name: slot.note.trim() || slot.name, slot: slot.name }));
      return;
    }
    if (payload.kind === "slot") {
      shiftKeySlots(payload.name, target.name);
      return;
    }
    const global = library.find((k) => k.id === payload.id) ?? findLibraryKey(library, { id: payload.id });
    const slot = visible.find((k) => k.name === target.name);
    if (!global || !slot) return;
    placeLibraryKey(applyLibraryKeyToSlot(slot, global), slot.id);
    const name = global.label || global.fingerprint;
    if (isRiskyStatus(global.status)) {
      toast.warning(
        t("lib.warnPicked", {
          name,
          status: t(statusLabel(global.status)),
        }),
      );
    } else {
      toast.success(t("lib.picked", { name, slot: slot.name }));
    }
  }

  return (
    <KeyDragProvider onDrop={onKeyDrop}>
    <div className={fill ? "flex min-h-0 flex-1 flex-col overflow-hidden bg-bg" : "shrink-0 border-b border-border bg-bg"}>
      <div className="flex flex-wrap items-end justify-end gap-3 px-4 pt-3 pb-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setStartOpen(true)}
        >
          <RefreshCw className="size-3.5" />
          {t("rot.entry")}
        </Button>
        <NestedKeyStack present={childPresent} total={Math.max(childNeeded, childPresent)} />
        {unusedCount ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => {
              const n = removeUnusedKeys();
              if (n) toast.success(t("keys.pruned", { n: String(n) }));
            }}
          >
            {t("keys.prune")}
          </Button>
        ) : null}
      </div>
      <KeyLibraryWarning keys={visible} />
      <ScrollArea className={fill ? "min-h-0 flex-1" : "max-h-40"}>
        <div className="px-4 pb-3">
        <WalletLockBanner className="mb-2" />
        {visible.length === 0 ? (
          <p className="py-2 text-xs text-fg-muted">{t("keys.empty")}</p>
        ) : (
          <div className="flex w-full flex-col gap-1.5">
            {visible.map((k) => (
              <KeyTile
                key={k.id}
                entry={k}
                expanded={expandedId === k.id}
                aliases={aliases.get(k.name) ?? []}
                reuseOff={!reuseKeys}
                needsAction={Boolean(keyNeedsAction(k, aliases.get(k.name) ?? [], reuseKeys))}
                used={masters.has(k.name)}
                childPresent={k.children.filter((c) => c.xpub.trim()).length}
                childTotal={
                  reuseKeys
                    ? k.children.length
                    : Math.max(
                        k.children.length,
                        (aliases.get(k.name) ?? []).filter((a) => a.account != null).length,
                      )
                }
                dragPayload={{
                  kind: "slot",
                  name: k.name,
                  label: k.note.trim() || `${t("keys.unnamed")} ${k.name}`,
                  filled: keyIsFilled(k),
                }}
                dragLabel={t("keys.drag")}
                dropSlot={k.name}
                extraBadges={<KeyStatusBadge entry={k} />}
                onDelete={() => {
                  if (locked) {
                    openStartForLocked(k.name, "lock.migrateOut");
                    return;
                  }
                  const kids = k.children.filter((c) => c.xpub.trim()).length;
                  if (kids && !window.confirm(t("keys.deleteChildren", { n: String(kids) }))) return;
                  useStudio.getState().removeKey(k.id);
                  if (expandedId === k.id || detailsId === k.id) {
                    setExpandedId(null);
                    setDetailsId(null);
                  }
                }}
                onToggle={() => {
                  if (expandedId === k.id) {
                    setDetailsId(k.id);
                    return;
                  }
                  setExpandedId(k.id);
                }}
              />
            ))}
          </div>
        )}
        <KeyLibraryPanel selectedSlotId={expandedId ?? detailsId} walletKeys={visible} />
        </div>
      </ScrollArea>
      <KeyImportDialog entry={details} open={Boolean(details)} onOpenChange={(open) => !open && closeDetails()} />
    </div>
    </KeyDragProvider>
  );
}

function statusLabel(status: KeyStatus): string {
  if (status === "rotated") return "lib.status.rotated";
  if (status === "compromised") return "lib.status.compromised";
  if (status === "lost") return "lib.status.lost";
  return "lib.status.active";
}

export function KeyReuseControls() {
  const { t } = useT();
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const setReuseKeys = useStudio((s) => s.setReuseKeys);
  const frozen = useStudio((s) => policyIsFrozen(s.policyMode));
  const locked = useWalletLock((s) => s.locked);
  const blocked = frozen || locked;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <span className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("keys.section")}</span>
      <p className="whitespace-pre-line text-2xs text-pretty text-fg-muted">{t("keys.reuseHint")}</p>
      <div role="group" aria-label={t("keys.reuse")} className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={!reuseKeys}
          disabled={blocked}
          onClick={() => setReuseKeys(false)}
          className={
            !reuseKeys
              ? "h-9 rounded-full bg-primary px-3 text-xs text-primary-foreground"
              : "h-9 rounded-full border border-border px-3 text-xs text-fg-muted hover:bg-muted hover:text-fg"
          }
        >
          {t("keys.reuseOffShort")}
        </button>
        <button
          type="button"
          aria-pressed={reuseKeys}
          disabled={blocked}
          onClick={() => setReuseKeys(true)}
          className={
            reuseKeys
              ? "h-9 rounded-full bg-primary px-3 text-xs text-primary-foreground"
              : "h-9 rounded-full border border-border px-3 text-xs text-fg-muted hover:bg-muted hover:text-fg"
          }
        >
          {t("keys.reuseOnShort")}
        </button>
      </div>
    </div>
  );
}
