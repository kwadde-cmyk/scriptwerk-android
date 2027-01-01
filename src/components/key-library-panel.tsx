import { useEffect, useMemo, useState } from "react";
import {
  applyLibraryKeyToSlot,
  findLibraryKey,
  isRiskyStatus,
  libraryKeyAsEntry,
  parseLibraryKeyDraft,
  type GlobalKey,
  type KeyStatus,
} from "@/lib/key-library";
import { isLibraryKeyUnused, walletSlotsForLibraryKey } from "@/lib/key-slots";
import { planLockedTapAssign } from "@/lib/wallet-lock";
import { useWalletLock } from "@/store/wallet-lock";
import { applyKeyMaterial, emptyKey, formatFingerprint, keyIsFilled, type KeyEntry } from "@/lib/miniscript/keys";
import { reuseAliasHints } from "@/lib/miniscript/stages";
import { useKeyLibrary } from "@/store/key-library";
import { useStudio } from "@/store/studio";
import { useRotation } from "@/store/rotation";
import { useHardware } from "@/store/hardware";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilePick } from "@/components/qr-io";
import { Tip } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useT } from "@/lib/use-t";
import { Download, Plus } from "lucide-react";
import { toast } from "sonner";
import { KeyTile } from "@/components/key-tile";
import { KeyImportDialog } from "@/components/key-import-dialog";
import { KeyImportPane } from "@/components/key-import-pane";
import { useHwFillLibrary } from "@/components/hardware-usb";
import { useKeyDrag } from "@/components/key-dnd";

function statusKey(status: KeyStatus): string {
  if (status === "rotated") return "lib.status.rotated";
  if (status === "compromised") return "lib.status.compromised";
  if (status === "lost") return "lib.status.lost";
  return "lib.status.active";
}

function statusVariant(status: KeyStatus): "ok" | "default" | "warn" | "danger" {
  if (status === "active") return "ok";
  if (status === "rotated") return "default";
  if (status === "compromised") return "danger";
  return "warn";
}

function download(filename: string, body: string) {
  const blob = new Blob([body], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function libraryMatch(entry: KeyEntry, library: GlobalKey[]): GlobalKey | undefined {
  if (!keyIsFilled(entry)) return undefined;
  return findLibraryKey(library, entry);
}

const emptyDraft = {
  label: "",
  fingerprint: "",
  derivation: "48'/0'/0'/2'",
  xpub: "",
  paste: "",
};

export function KeyLibraryWarning({ keys }: { keys: KeyEntry[] }) {
  const { t } = useT();
  const library = useKeyLibrary((s) => s.keys);
  const session = useRotation((s) => s.session);
  const sweeping = session?.status === "active" && session.step === 6 && session.loaded === "source";
  const risky = keys
    .map((k) => ({ slot: k, lib: libraryMatch(k, library) }))
    .filter((row) => row.lib && isRiskyStatus(row.lib.status));
  if (!risky.length || sweeping) return null;
  return (
    <div className="mx-4 mb-2 rounded-md border border-danger/50 bg-danger/10 px-3 py-2">
      <p className="text-xs text-danger">{t("lib.warnReuse")}</p>
      <ul className="mt-1 space-y-0.5">
        {risky.map(({ slot, lib }) => (
          <li key={slot.id} className="text-2xs text-fg-muted">
            {slot.note.trim() || slot.name} · {t(statusKey(lib!.status))}
            {lib!.statusChangedAt
              ? ` · ${new Date(lib!.statusChangedAt).toLocaleDateString()}`
              : ""}
            {lib!.statusReason ? ` · ${t(`lib.reason.${lib!.statusReason}`)}` : ""}
            {lib!.walletName ? ` · ${lib!.walletName}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function KeyLibraryPanel({
  selectedSlotId,
  walletKeys,
}: {
  selectedSlotId: string | null;
  walletKeys: KeyEntry[];
}) {
  const { t } = useT();
  const library = useKeyLibrary((s) => s.keys);
  const exportLibraryText = useKeyLibrary((s) => s.exportLibraryText);
  const importLibraryText = useKeyLibrary((s) => s.importLibraryText);
  const addKey = useKeyLibrary((s) => s.addKey);
  const deleteKey = useKeyLibrary((s) => s.deleteKey);
  const placeLibraryKey = useStudio((s) => s.placeLibraryKey);
  const locked = useWalletLock((s) => s.locked);
  const openStartForLocked = useRotation((s) => s.openStartForLocked);
  const stages = useStudio((s) => s.stages);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const aliases = useMemo(() => reuseAliasHints(stages, reuseKeys), [stages, reuseKeys]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [addError, setAddError] = useState<string | null>(null);
  const libraryOrigin = useHardware((s) => s.libraryOrigin);
  const takeLibraryOrigin = useHardware((s) => s.takeLibraryOrigin);
  const setPendingLibrary = useHardware((s) => s.setPendingLibrary);
  const { dragging, dropLibrary } = useKeyDrag();
  const unassignDrag = dragging?.kind === "slot" && Boolean(dragging.filled);

  const sorted = useMemo(
    () =>
      [...library].sort((a, b) => {
        const rank = (s: KeyStatus) => (s === "active" ? 0 : s === "rotated" ? 1 : 2);
        const d = rank(a.status) - rank(b.status);
        if (d) return d;
        return (a.label || a.fingerprint).localeCompare(b.label || b.fingerprint);
      }),
    [library],
  );

  function pick(global: GlobalKey) {
    const selected = selectedSlotId ? walletKeys.find((k) => k.id === selectedSlotId) : null;
    const slot =
      selected ??
      walletKeys.find((k) => !k.xpub.trim()) ??
      null;
    const tap = planLockedTapAssign({ locked, slotName: slot?.name ?? null });
    if (tap.action === "rotate") {
      openStartForLocked(tap.slotName, tap.notice);
      return;
    }
    const placed = applyLibraryKeyToSlot(slot ?? emptyKey("A"), global);
    const name = placeLibraryKey(placed, slot?.id ?? null);
    if (isRiskyStatus(global.status)) {
      toast.warning(t("lib.warnPicked", { name: global.label || global.fingerprint, status: t(statusKey(global.status)) }));
    } else {
      toast.success(t("lib.picked", { name: global.label || global.fingerprint, slot: name }));
    }
  }

  function closeAdd() {
    setAddOpen(false);
    setDraft(emptyDraft);
    setAddError(null);
    setPendingLibrary(false);
  }

  function applyPaste(text: string) {
    const parsed = parseLibraryKeyDraft({ paste: text });
    setDraft((cur) => ({
      ...cur,
      paste: text,
      fingerprint: parsed.ok ? parsed.entry.fingerprint || cur.fingerprint : cur.fingerprint,
      derivation: parsed.ok ? parsed.entry.derivation || cur.derivation : cur.derivation,
      xpub: parsed.ok ? parsed.entry.xpub || cur.xpub : cur.xpub,
      label: parsed.ok ? parsed.entry.note || cur.label : cur.label,
    }));
    setAddError(null);
  }

  const fetchHw = useHwFillLibrary((origin) => applyPaste(origin));

  useEffect(() => {
    if (!addOpen || !libraryOrigin) return;
    applyPaste(libraryOrigin);
    takeLibraryOrigin();
  }, [addOpen, libraryOrigin, takeLibraryOrigin]);

  function submitAdd() {
    const result = addKey(draft);
    if (!result.ok) {
      setAddError(t(result.error));
      return;
    }
    const name = result.key.label || result.key.fingerprint;
    if (result.created) toast.success(t("lib.added", { name }));
    else toast.success(t("lib.addExists", { name }));
    closeAdd();
  }

  const preview = draft.paste.trim() ? applyKeyMaterial(emptyKey("A"), draft.paste) : null;

  return (
    <div
      data-library-drop="true"
      className={`mt-3 rounded-md border pt-3 ${
        unassignDrag
          ? dropLibrary
            ? "border-primary bg-primary/10 ring-2 ring-primary"
            : "border-dashed border-primary/70 bg-primary/5"
          : "border-transparent"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("lib.title")}</p>
        <span className="text-2xs text-fg-muted">{t("lib.count", { n: library.length })}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tip label={t("lib.exportHint")}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                download("scriptwerk-keys.json", exportLibraryText());
                toast.success(t("lib.exported"));
              }}
            >
              <Download className="size-3.5" />
              {t("lib.export")}
            </Button>
          </Tip>
          <FilePick
            label={t("lib.import")}
            accept=".json,application/json"
            onRead={(text) => {
              const result = importLibraryText(text);
              if (!result.ok) {
                toast.error(t(result.error));
                return;
              }
              toast.success(t("lib.imported", { n: String(result.n) }));
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="size-3.5" />
            {t("lib.add")}
          </Button>
        </div>
      </div>
      <LibraryDropHint />
      <p className="mt-1 text-2xs text-pretty text-fg-muted">{t("lib.blurb")}</p>
      <p className="mt-0.5 text-2xs text-fg-subtle">{t("lib.privacy")}</p>
      {sorted.length === 0 ? (
        <p className="mt-2 text-xs text-fg-muted">{t("lib.empty")}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1.5">
          {sorted.map((k) => {
            const slots = walletSlotsForLibraryKey(walletKeys, k);
            const unused = isLibraryKeyUnused(walletKeys, k);
            const slotName = slots[0] ?? "";
            const entry = libraryKeyAsEntry(k, slotName || "K");
            const slotAliases = slotName ? (aliases.get(slotName) ?? []) : [];
            const childPresent = entry.children.filter((c) => c.xpub.trim()).length;
            const childTotal = reuseKeys
              ? entry.children.length
              : Math.max(childPresent, slotAliases.filter((a) => a.account != null).length);
            return (
              <li key={k.id}>
                <KeyTile
                  entry={entry}
                  expanded={expandedId === k.id}
                  aliases={slotAliases}
                  reuseOff={!reuseKeys}
                  needsAction={false}
                  used={!unused}
                  usedLabel={t("lib.usedIn", { slots: slots.join(", ") })}
                  idleLabel={t("lib.unused")}
                  role={slotName ? undefined : t("lib.role")}
                  childPresent={childPresent}
                  childTotal={childTotal}
                  dragPayload={{ kind: "library", id: k.id, label: k.label.trim() || t("keys.unnamed") }}
                  dragLabel={t("lib.drag")}
                  extraBadges={
                    k.status !== "active" ? (
                      <Badge variant={statusVariant(k.status)}>{t(statusKey(k.status))}</Badge>
                    ) : null
                  }
                  deleteLabel={t("lib.delete")}
                  footer={
                    expandedId === k.id ? (
                      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => pick(k)}>
                        {t("lib.place")}
                      </Button>
                    ) : null
                  }
                  onDelete={() => {
                    if (!window.confirm(t("lib.deleteConfirm"))) return;
                    deleteKey(k.id);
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
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={addOpen} onOpenChange={(open) => (open ? setAddOpen(true) : closeAdd())}>
        <DialogContent className="grid max-h-[min(720px,calc(100dvh-2rem))] w-[min(520px,calc(100vw-1rem))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle>{t("lib.addTitle")}</DialogTitle>
            <DialogDescription>{t("lib.addBlurb")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-full min-h-0">
            <div className="space-y-3 pr-3">
              <div className="space-y-1">
                <Label>{t("keys.name")}</Label>
                <Input
                  value={draft.label}
                  onChange={(e) => setDraft((cur) => ({ ...cur, label: e.target.value }))}
                />
              </div>
              <KeyImportPane
                draft={draft.paste}
                setDraft={applyPaste}
                placeholder={t("lib.addPasteHint")}
                onApply={submitAdd}
                onQr={applyPaste}
                error={addError}
                applyLabel={t("lib.addSubmit")}
                canApply={Boolean(draft.paste.trim() || draft.xpub.trim()) && preview?.ok !== false}
              >
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => void fetchHw("ledger")}>
                    {t("hw.fromLedger")}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => void fetchHw("bitbox")}>
                    {t("hw.fromBitbox")}
                  </Button>
                </div>
                {preview?.ok ? (
                  <p className="font-mono text-2xs text-fg-muted">
                    {formatFingerprint(preview.key.fingerprint) || "—"} · {preview.key.derivation || "—"} · {t("keys.draftHint")}
                  </p>
                ) : null}
              </KeyImportPane>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label>{t("keys.fp")}</Label>
                  <Input
                    value={draft.fingerprint}
                    onChange={(e) => setDraft((cur) => ({ ...cur, fingerprint: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t("keys.bip32")}</Label>
                  <Input
                    value={draft.derivation}
                    onChange={(e) => setDraft((cur) => ({ ...cur, derivation: e.target.value }))}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label>xpub</Label>
                <Input
                  value={draft.xpub}
                  className="font-mono text-xs"
                  onChange={(e) => setDraft((cur) => ({ ...cur, xpub: e.target.value }))}
                />
              </div>
              {addError ? <p className="text-xs text-danger">{addError}</p> : null}
              <div className="flex justify-end">
                <Button type="button" onClick={submitAdd}>
                  {t("lib.addSubmit")}
                </Button>
              </div>
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
      <KeyImportDialog
        entry={null}
        libraryId={detailsId}
        walletKeys={walletKeys}
        open={Boolean(detailsId)}
        onOpenChange={(open) => {
          if (!open) {
            setDetailsId(null);
            setExpandedId(null);
          }
        }}
      />
    </div>
  );
}

function LibraryDropHint() {
  const { t } = useT();
  const { dragging, dropLibrary } = useKeyDrag();
  const unassignDrag = dragging?.kind === "slot" && Boolean(dragging.filled);
  if (!unassignDrag) return null;
  return (
    <p
      className={`mt-2 rounded-md border px-2.5 py-2 text-xs text-fg ${
        dropLibrary ? "border-primary bg-primary/10" : "border-primary/40 bg-elevated"
      }`}
    >
      {t("lib.dropUnassign")}
    </p>
  );
}

export function KeyStatusBadge({ entry }: { entry: KeyEntry }) {
  const { t } = useT();
  const library = useKeyLibrary((s) => s.keys);
  const hit = libraryMatch(entry, library);
  if (!hit || hit.status === "active") return null;
  return <Badge variant={statusVariant(hit.status)}>{t(statusKey(hit.status))}</Badge>;
}
