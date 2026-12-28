import { useMemo, useState } from "react";
import {
  applyLibraryKeyToSlot,
  findLibraryKey,
  isRiskyStatus,
  parseLibraryKeyDraft,
  type GlobalKey,
  type KeyStatus,
} from "@/lib/key-library";
import { isLibraryKeyUnused, walletSlotsForLibraryKey } from "@/lib/key-slots";
import { planLockedTapAssign } from "@/lib/wallet-lock";
import { useWalletLock } from "@/store/wallet-lock";
import { emptyKey, formatFingerprint, keyIsFilled, type KeyEntry } from "@/lib/miniscript/keys";
import { useKeyLibrary } from "@/store/key-library";
import { useStudio } from "@/store/studio";
import { useRotation } from "@/store/rotation";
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
import { Textarea } from "@/components/ui/textarea";
import { FilePick } from "@/components/qr-io";
import { Tip } from "@/components/ui/tooltip";
import { KeyDragHandle, useKeyDrag } from "@/components/key-dnd";
import { useT } from "@/lib/use-t";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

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
  const { t, locale } = useT();
  const library = useKeyLibrary((s) => s.keys);
  const exportLibraryText = useKeyLibrary((s) => s.exportLibraryText);
  const importLibraryText = useKeyLibrary((s) => s.importLibraryText);
  const addKey = useKeyLibrary((s) => s.addKey);
  const patchKey = useKeyLibrary((s) => s.patchKey);
  const deleteKey = useKeyLibrary((s) => s.deleteKey);
  const placeLibraryKey = useStudio((s) => s.placeLibraryKey);
  const locked = useWalletLock((s) => s.locked);
  const openStartForLocked = useRotation((s) => s.openStartForLocked);
  const [editId, setEditId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [addError, setAddError] = useState<string | null>(null);
  const editing = library.find((k) => k.id === editId) ?? null;
  const dateLocale = locale === "en" ? "en-GB" : "de-DE";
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
      {unassignDrag ? (
        <p className="mt-2 rounded-md border border-primary/40 bg-elevated px-2.5 py-2 text-xs text-fg">
          {t("lib.dropUnassign")}
        </p>
      ) : null}
      <p className="mt-1 text-2xs text-pretty text-fg-muted">{t("lib.blurb")}</p>
      <p className="mt-0.5 text-2xs text-fg-subtle">{t("lib.privacy")}</p>
      {sorted.length === 0 ? (
        <p className="mt-2 text-xs text-fg-muted">{t("lib.empty")}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1.5">
          {sorted.map((k) => {
            const slots = walletSlotsForLibraryKey(walletKeys, k);
            const unused = isLibraryKeyUnused(walletKeys, k);
            const label = k.label.trim() || t("keys.unnamed");
            return (
              <li
                key={k.id}
                className="flex w-full items-stretch gap-0.5 rounded-md border border-border bg-surface"
              >
                <KeyDragHandle
                  payload={{ kind: "library", id: k.id, label }}
                  label={t("lib.drag")}
                />
                <button
                  type="button"
                  onClick={() => pick(k)}
                  className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-1.5 text-left"
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
                    {unused ? (
                      <Badge variant="default">{t("lib.unused")}</Badge>
                    ) : (
                      <Badge variant="ok">{t("lib.usedIn", { slots: slots.join(", ") })}</Badge>
                    )}
                    {k.status !== "active" ? (
                      <Badge variant={statusVariant(k.status)}>{t(statusKey(k.status))}</Badge>
                    ) : null}
                  </span>
                  <span className="font-mono text-2xs text-fg-muted">
                    {formatFingerprint(k.fingerprint) || "—"}
                    {k.derivation ? ` · ${k.derivation}` : ""}
                  </span>
                </button>
                <Tip label={t("lib.edit")}>
                  <button
                    type="button"
                    aria-label={t("lib.edit")}
                    className="shrink-0 px-2 text-fg-muted hover:text-fg"
                    onClick={() => setEditId(k.id)}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </Tip>
                <Tip label={t("lib.delete")}>
                  <button
                    type="button"
                    aria-label={t("lib.delete")}
                    className="shrink-0 px-2 text-fg-muted hover:text-danger"
                    onClick={() => {
                      if (!window.confirm(t("lib.deleteConfirm"))) return;
                      deleteKey(k.id);
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </Tip>
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={addOpen} onOpenChange={(open) => (open ? setAddOpen(true) : closeAdd())}>
        <DialogContent className="w-[min(480px,calc(100vw-1.5rem))]">
          <DialogHeader>
            <DialogTitle>{t("lib.addTitle")}</DialogTitle>
            <DialogDescription>{t("lib.addBlurb")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>{t("keys.name")}</Label>
              <Input
                value={draft.label}
                onChange={(e) => setDraft((cur) => ({ ...cur, label: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("lib.addPaste")}</Label>
              <Textarea
                value={draft.paste}
                placeholder={t("lib.addPasteHint")}
                className="min-h-20"
                onChange={(e) => applyPaste(e.target.value)}
              />
              <FilePick onRead={applyPaste} />
            </div>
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
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditId(null)}>
        <DialogContent className="w-[min(480px,calc(100vw-1.5rem))]">
          <DialogHeader>
            <DialogTitle>{t("lib.edit")}</DialogTitle>
            <DialogDescription>{t("lib.editBlurb")}</DialogDescription>
          </DialogHeader>
          {editing ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>{t("keys.name")}</Label>
                <Input
                  value={editing.label}
                  onChange={(e) => patchKey(editing.id, { label: e.target.value, note: e.target.value })}
                />
              </div>
              <p className="font-mono text-2xs text-fg-muted">
                {formatFingerprint(editing.fingerprint) || "—"} · {editing.derivation || "—"}
              </p>
              <p className="break-all font-mono text-2xs text-fg-muted">{editing.xpub}</p>
              <div className="space-y-1">
                <Label>{t("lib.status")}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {(["active", "rotated", "compromised", "lost"] as KeyStatus[]).map((status) => (
                    <button
                      key={status}
                      type="button"
                      aria-pressed={editing.status === status}
                      onClick={() => patchKey(editing.id, { status })}
                      className={
                        editing.status === status
                          ? "h-8 rounded-full bg-primary px-3 text-xs text-primary-foreground"
                          : "h-8 rounded-full border border-border px-3 text-xs text-fg-muted hover:bg-muted hover:text-fg"
                      }
                    >
                      {t(statusKey(status))}
                    </button>
                  ))}
                </div>
              </div>
              {editing.rotationHistory.length ? (
                <ul className="space-y-1">
                  {editing.rotationHistory.map((h, i) => (
                    <li key={`${h.at}-${i}`} className="text-2xs text-fg-muted">
                      {new Date(h.at).toLocaleString(dateLocale)} · {t(`lib.reason.${h.reason}`)} ·{" "}
                      {t(statusKey(h.status))}
                      {h.sourceWallet ? ` · ${h.sourceWallet}` : ""}
                      {h.targetWallet ? ` → ${h.targetWallet}` : ""}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-2xs text-fg-muted">{t("lib.noHistory")}</p>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function KeyStatusBadge({ entry }: { entry: KeyEntry }) {
  const { t } = useT();
  const library = useKeyLibrary((s) => s.keys);
  const hit = libraryMatch(entry, library);
  if (!hit || hit.status === "active") return null;
  return <Badge variant={statusVariant(hit.status)}>{t(statusKey(hit.status))}</Badge>;
}
