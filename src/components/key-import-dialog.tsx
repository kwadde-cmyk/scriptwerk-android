import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  accountPathFrom,
  applyKeyMaterial,
  childForAccount,
  childRoleLabel,
  keyIsFilled,
  keyRoleLabel,
  lockWhen,
  nextUnusedAccount,
  parseAccountIndex,
  parseChildKey,
  type KeyEntry,
} from "@/lib/miniscript/keys";
import { reuseAliasHints, slotsForAccount, type Stage, type StageSignerSlot } from "@/lib/miniscript/stages";
import { libraryKeyAsEntry, type GlobalKey, type KeyStatus } from "@/lib/key-library";
import { planLibraryMaterialEdit, walletSlotsForLibraryKey } from "@/lib/key-slots";
import { localizeMessage } from "@/lib/i18n";
import { useStudio } from "@/store/studio";
import { useKeyLibrary } from "@/store/key-library";
import { useWalletLock } from "@/store/wallet-lock";
import { useRotation } from "@/store/rotation";
import { useHwFillKey, useHwFillLibrary } from "@/components/hardware-usb";
import { KeyImportPane } from "@/components/key-import-pane";
import { XpubLine } from "@/components/key-tile";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { CopyButton, Copyable } from "@/components/copy-button";
import { Tip } from "@/components/ui/tooltip";
import { useT } from "@/lib/use-t";
import { X } from "lucide-react";
import { toast } from "sonner";

function statusKey(status: KeyStatus): string {
  if (status === "rotated") return "lib.status.rotated";
  if (status === "compromised") return "lib.status.compromised";
  if (status === "lost") return "lib.status.lost";
  return "lib.status.active";
}

export function KeyImportDialog({
  entry,
  libraryId,
  walletKeys,
  open,
  onOpenChange,
}: {
  entry: KeyEntry | null;
  libraryId?: string | null;
  walletKeys?: KeyEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useT();
  const libraryMode = Boolean(libraryId);
  const library = useKeyLibrary((s) => s.keys);
  const global = libraryId ? (library.find((k) => k.id === libraryId) ?? null) : null;
  const liveSlots = useMemo(() => walletKeys ?? [], [walletKeys]);
  const usedSlots = useMemo(
    () => (global ? walletSlotsForLibraryKey(liveSlots, global) : []),
    [global, liveSlots],
  );
  const slotName = usedSlots[0] ?? "";
  const liveEntry = libraryMode
    ? global
      ? libraryKeyAsEntry(global, slotName || "K")
      : null
    : entry;
  const importKeyText = useStudio((s) => s.importKeyText);
  const importChildText = useStudio((s) => s.importChildText);
  const updateKey = useStudio((s) => s.updateKey);
  const removeChild = useStudio((s) => s.removeChild);
  const importMasterText = useKeyLibrary((s) => s.importMasterText);
  const importLibraryChild = useKeyLibrary((s) => s.importChildText);
  const removeLibraryChild = useKeyLibrary((s) => s.removeChild);
  const patchKey = useKeyLibrary((s) => s.patchKey);
  const network = useStudio((s) => s.network);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const stages = useStudio((s) => s.stages);
  const locked = useWalletLock((s) => s.locked);
  const openStartForLocked = useRotation((s) => s.openStartForLocked);
  const [draft, setDraft] = useState("");
  const [childDraft, setChildDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const filled = liveEntry ? keyIsFilled(liveEntry) : false;
  const hwTarget = useRef<"master" | "child">("master");
  const materialPlan = planLibraryMaterialEdit({ locked, usedSlots: libraryMode ? usedSlots : [] });
  const materialLocked = libraryMode && materialPlan.action === "rotate";

  const applyHwOrigin = useCallback((origin: string) => {
    if (hwTarget.current === "child") setChildDraft(origin);
    else setDraft(origin);
    setError(null);
  }, []);
  const fetchSlotHw = useHwFillKey(liveEntry?.id ?? "", applyHwOrigin);
  const fetchLibraryHw = useHwFillLibrary(applyHwOrigin);
  const fetchHw = libraryMode ? fetchLibraryHw : fetchSlotHw;

  const needs = liveEntry && slotName ? (reuseAliasHints(stages, reuseKeys).get(slotName) ?? []) : liveEntry && !libraryMode ? (reuseAliasHints(stages, reuseKeys).get(liveEntry.name) ?? []) : [];
  const next = liveEntry ? nextUnusedAccount(liveEntry, network) : { account: 1, path: "48'/0'/1'/2'" };
  const nextNeed = liveEntry ? needs.find((n) => n.account != null && !childForAccount(liveEntry, n.account)) : undefined;

  const guardMaterial = useCallback((): boolean => {
    if (!materialLocked || materialPlan.action !== "rotate") return true;
    openStartForLocked(materialPlan.slotName, materialPlan.notice);
    setError(t("lib.editLocked"));
    return false;
  }, [materialLocked, materialPlan, openStartForLocked, t]);

  const syncSlots = useCallback(
    (nextEntry: KeyEntry) => {
      if (!libraryMode || locked) return;
      for (const name of usedSlots) {
        const slot = liveSlots.find((k) => k.name === name);
        if (!slot) continue;
        updateKey(slot.id, {
          fingerprint: nextEntry.fingerprint,
          derivation: nextEntry.derivation,
          xpub: nextEntry.xpub,
          multipath: nextEntry.multipath,
          childPath: nextEntry.childPath,
          children: nextEntry.children,
          note: nextEntry.note,
        });
      }
    },
    [libraryMode, liveSlots, locked, updateKey, usedSlots],
  );

  const onRead = useCallback(
    (text: string) => {
      if (!liveEntry) return;
      if (libraryMode) {
        if (!guardMaterial()) return;
        const err = importMasterText(liveEntry.id, text);
        if (err) {
          setError(localizeMessage(locale, err));
          return;
        }
        const updated = useKeyLibrary.getState().keys.find((k) => k.id === liveEntry.id);
        if (updated) syncSlots(libraryKeyAsEntry(updated, slotName || "K"));
        setDraft("");
        setError(null);
        toast.success(t("lib.updated", { name: liveEntry.note.trim() || liveEntry.fingerprint }));
        return;
      }
      const err = importKeyText(liveEntry.id, text);
      if (err) {
        setError(err);
        return;
      }
      setDraft("");
      setError(null);
      toast.success(t("keys.taken", { name: liveEntry.name }));
    },
    [guardMaterial, importKeyText, importMasterText, libraryMode, liveEntry, locale, slotName, syncSlots, t],
  );

  const onChild = useCallback(
    (text: string) => {
      if (!liveEntry) return;
      if (libraryMode) {
        if (!guardMaterial()) return;
        const err = importLibraryChild(liveEntry.id, text, {
          fallbackPath: next.path,
          alias: nextNeed?.alias,
        });
        if (err) {
          setError(localizeMessage(locale, err));
          return;
        }
        const updated = useKeyLibrary.getState().keys.find((k) => k.id === liveEntry.id);
        if (updated) syncSlots(libraryKeyAsEntry(updated, slotName || "K"));
        setChildDraft("");
        setError(null);
        toast.success(t("keys.childTaken"));
        return;
      }
      const err = importChildText(liveEntry.id, text, {
        fallbackPath: next.path,
        alias: nextNeed?.alias,
      });
      if (err) {
        setError(err);
        return;
      }
      setChildDraft("");
      setError(null);
      toast.success(t("keys.childTaken"));
    },
    [guardMaterial, importChildText, importLibraryChild, libraryMode, liveEntry, locale, next.path, nextNeed?.alias, slotName, syncSlots, t],
  );

  function openDetailsFrom(nextOpen: boolean) {
    if (!nextOpen) {
      setDraft("");
      setChildDraft("");
      setError(null);
    }
    onOpenChange(nextOpen);
  }

  function rename(note: string) {
    if (!liveEntry) return;
    if (libraryMode) {
      patchKey(liveEntry.id, { label: note, note });
      if (!locked) {
        for (const name of usedSlots) {
          const slot = liveSlots.find((k) => k.name === name);
          if (slot) updateKey(slot.id, { note });
        }
      }
      return;
    }
    updateKey(liveEntry.id, { note });
  }

  if (!liveEntry) return null;
  const preview = draft.trim() ? applyKeyMaterial(liveEntry, draft) : null;
  const childPreview = childDraft.trim()
    ? parseChildKey(liveEntry, childDraft, { fallbackPath: next.path, alias: nextNeed?.alias })
    : null;
  const dateLocale = locale === "en" ? "en-GB" : "de-DE";

  return (
    <Dialog open={open} onOpenChange={openDetailsFrom}>
      <DialogContent className="grid max-h-[min(720px,calc(100dvh-2rem))] w-[min(720px,calc(100vw-1rem))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-1">
            {liveEntry.note.trim() || t("keys.unnamed")}
            <span className="ml-2 inline-flex items-center font-mono text-sm font-normal text-fg-muted">
              {liveEntry.fingerprint || "—"}
              {liveEntry.fingerprint ? <CopyButton value={liveEntry.fingerprint} /> : null}
              <span className="ml-1">· {libraryMode ? (usedSlots.length ? t("lib.usedIn", { slots: usedSlots.join(", ") }) : t("lib.unused")) : keyRoleLabel(liveEntry.name)}</span>
            </span>
          </DialogTitle>
          <DialogDescription>{libraryMode ? t("lib.dialogBlurb") : t("keys.dialogBlurb")}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="master" className="flex h-full min-h-0 flex-col overflow-hidden">
          <TabsList className="w-full shrink-0">
            <TabsTrigger value="master" className="flex-1">
              {t("keys.master")}
            </TabsTrigger>
            <TabsTrigger value="children" className="flex-1">
              {t("keys.children")}
            </TabsTrigger>
            <TabsTrigger value="details" className="flex-1">
              {t("keys.details")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="master" className="min-h-0 flex-1 overflow-hidden">
            <ScrollArea className="h-full">
              <div className="space-y-3 pr-3">
                <Field label={t("keys.name")}>
                  <Input
                    value={liveEntry.note}
                    placeholder="NANO-S, Coldcard, …"
                    onChange={(e) => rename(e.target.value)}
                  />
                </Field>
                <p className="inline-flex flex-wrap items-center gap-0.5 font-mono text-2xs text-fg-muted">
                  {libraryMode ? t("lib.title") : `${t("keys.role")}: ${keyRoleLabel(liveEntry.name)}`}
                  {liveEntry.fingerprint ? (
                    <>
                      <span> · {liveEntry.fingerprint}</span>
                      <CopyButton value={liveEntry.fingerprint} />
                    </>
                  ) : null}
                </p>
                <XpubLine xpub={liveEntry.xpub} />
                {materialLocked ? (
                  <div className="rounded-md border border-warn/50 bg-warn/10 px-3 py-2">
                    <p className="text-xs text-fg">{t("lib.editLocked")}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => materialPlan.action === "rotate" && openStartForLocked(materialPlan.slotName, materialPlan.notice)}
                    >
                      {t("rot.entry")}
                    </Button>
                  </div>
                ) : null}
                {reuseKeys && needs.some((n) => n.branch) ? <ReusePlan needs={needs} /> : null}
                {!reuseKeys && needs.length ? <AccountPlan entry={liveEntry} needs={needs} /> : null}
                {materialLocked ? null : (
                  <KeyImportPane
                    draft={draft}
                    setDraft={setDraft}
                    placeholder={`[deadbeef/48'/0'/0'/2']xpub…`}
                    onApply={() => onRead(draft)}
                    onQr={setDraft}
                    error={error}
                    applyLabel={filled && draft.trim() ? t("keys.applyReplace") : t("keys.apply")}
                    canApply={Boolean(draft.trim()) && preview?.ok !== false}
                  >
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          hwTarget.current = "master";
                          void fetchHw("ledger");
                        }}
                      >
                        {t("hw.fromLedger")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          hwTarget.current = "master";
                          void fetchHw("bitbox");
                        }}
                      >
                        {t("hw.fromBitbox")}
                      </Button>
                      {filled && !libraryMode ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            updateKey(liveEntry.id, { xpub: "", fingerprint: "", children: [] });
                            setError(null);
                            toast.success(t("keys.cleared"));
                          }}
                        >
                          {t("keys.clear")}
                        </Button>
                      ) : null}
                    </div>
                    {preview?.ok ? (
                      <p className="inline-flex flex-wrap items-center gap-1 font-mono text-2xs text-fg-muted">
                        {preview.key.fingerprint ? (
                          <Copyable value={preview.key.fingerprint} textClassName="text-2xs text-fg-muted" />
                        ) : (
                          "—"
                        )}
                        <span>
                          · {preview.key.derivation || "—"} · {t("keys.draftHint")}
                        </span>
                      </p>
                    ) : null}
                  </KeyImportPane>
                )}
                {materialLocked && error ? <p className="text-xs text-danger">{error}</p> : null}
              </div>
            </ScrollArea>
          </TabsContent>
          <TabsContent value="children" className="min-h-0 flex-1 overflow-hidden">
            <ScrollArea className="h-full">
              <div className="space-y-3 pr-3">
                {filled || liveEntry.fingerprint ? (
                  <>
                    {reuseKeys ? <ReusePlan needs={needs} /> : null}
                    {!reuseKeys ? (
                      <AccountPlan
                        entry={liveEntry}
                        needs={needs}
                        onPick={materialLocked ? undefined : (path) => setChildDraft(`[${liveEntry.fingerprint}/${path}]`)}
                      />
                    ) : null}
                    <p className="font-mono text-2xs text-fg-muted">{t("keys.nextAccount", { path: next.path })}</p>
                    {materialLocked ? (
                      <p className="text-xs text-fg-muted">{t("lib.editLocked")}</p>
                    ) : (
                      <KeyImportPane
                        draft={childDraft}
                        setDraft={setChildDraft}
                        placeholder={`[${liveEntry.fingerprint || "fp"}/${next.path}]xpub   oder   0/0`}
                        onApply={() => onChild(childDraft)}
                        onQr={setChildDraft}
                        error={error}
                        applyLabel={t("keys.childApply")}
                        canApply={Boolean(childDraft.trim()) && childPreview?.ok !== false}
                      >
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              hwTarget.current = "child";
                              void fetchHw("ledger", `m/${next.path}`);
                            }}
                          >
                            {t("hw.fromLedger")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              hwTarget.current = "child";
                              void fetchHw("bitbox", `m/${next.path}`);
                            }}
                          >
                            {t("hw.fromBitbox")}
                          </Button>
                        </div>
                        {childPreview?.ok ? (
                          <p className="font-mono text-2xs text-fg-muted">
                            {childPreview.child.path}
                            {childPreview.child.note ? ` · ${childPreview.child.note}` : ""} · {t("keys.draftHint")}
                          </p>
                        ) : null}
                      </KeyImportPane>
                    )}
                    {liveEntry.children.length ? (
                      <ul className="w-full space-y-1.5">
                        {liveEntry.children.map((c) => (
                          <li
                            key={c.id}
                            className="flex w-full items-start gap-2 rounded-md border border-border bg-elevated px-2.5 py-2"
                          >
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="block font-mono text-xs text-fg">{childRoleLabel(liveEntry.name, c.path)}</span>
                              <span className="block font-mono text-2xs text-fg-muted">{c.path}</span>
                              <XpubLine xpub={c.xpub} />
                            </span>
                            {materialLocked ? null : (
                              <Tip label={t("keys.childRemove")}>
                                <button
                                  type="button"
                                  className="shrink-0 rounded-md p-1 text-fg-muted hover:bg-muted hover:text-fg"
                                  onClick={() => {
                                    if (libraryMode) {
                                      if (!guardMaterial()) return;
                                      removeLibraryChild(liveEntry.id, c.id);
                                      const updated = useKeyLibrary.getState().keys.find((k) => k.id === liveEntry.id);
                                      if (updated) syncSlots(libraryKeyAsEntry(updated, slotName || "K"));
                                      return;
                                    }
                                    removeChild(liveEntry.id, c.id);
                                  }}
                                  aria-label={t("keys.childRemove")}
                                >
                                  <X className="size-3.5" />
                                </button>
                              </Tip>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-fg-muted">{t("keys.childHelp")}</p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-fg-muted">{t("keys.childNeedParent")}</p>
                )}
              </div>
            </ScrollArea>
          </TabsContent>
          <TabsContent value="details" className="min-h-0 flex-1 overflow-hidden">
            <ScrollArea className="h-full">
              <div className="space-y-3 pr-3">
                <p className="text-2xs text-fg-muted">{t("keys.detailsTogether")}</p>
                <p className="text-2xs text-fg-muted">{t("keys.xpubTap")}</p>
                <KeySlotTree entry={liveEntry} needs={needs} stages={libraryMode && !slotName ? [] : stages} reuse={reuseKeys} />
                {libraryMode && global ? (
                  <LibraryStatusBlock
                    global={global}
                    dateLocale={dateLocale}
                    onStatus={(status) => patchKey(global.id, { status })}
                  />
                ) : null}
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function LibraryStatusBlock({
  global,
  dateLocale,
  onStatus,
}: {
  global: GlobalKey;
  dateLocale: string;
  onStatus: (status: KeyStatus) => void;
}) {
  const { t } = useT();
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label>{t("lib.status")}</Label>
        <div className="flex flex-wrap gap-1.5">
          {(["active", "rotated", "compromised", "lost"] as KeyStatus[]).map((status) => (
            <button
              key={status}
              type="button"
              aria-pressed={global.status === status}
              onClick={() => onStatus(status)}
              className={
                global.status === status
                  ? "h-8 rounded-full bg-primary px-3 text-xs text-primary-foreground"
                  : "h-8 rounded-full border border-border px-3 text-xs text-fg-muted hover:bg-muted hover:text-fg"
              }
            >
              {t(statusKey(status))}
            </button>
          ))}
        </div>
      </div>
      {global.rotationHistory.length ? (
        <ul className="space-y-1">
          {global.rotationHistory.map((h, i) => (
            <li key={`${h.at}-${i}`} className="text-2xs text-fg-muted">
              {new Date(h.at).toLocaleString(dateLocale)} · {t(`lib.reason.${h.reason}`)} · {t(statusKey(h.status))}
              {h.sourceWallet ? ` · ${h.sourceWallet}` : ""}
              {h.targetWallet ? ` → ${h.targetWallet}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-2xs text-fg-muted">{t("lib.noHistory")}</p>
      )}
    </div>
  );
}

function ReusePlan({ needs }: { needs: { alias: string; delay: number; branch?: string }[] }) {
  const { t } = useT();
  const rows = needs.filter((n) => n.branch);
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-elevated px-3 py-2">
      <p className="text-xs text-fg">{t("keys.reuseOnNeed")}</p>
      <ul className="space-y-1">
        {rows.map((n) => (
          <li key={n.alias} className="font-mono text-2xs text-fg">
            {n.alias} · /{n.branch}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AccountPlan({
  entry,
  needs,
  onPick,
}: {
  entry: KeyEntry;
  needs: { alias: string; delay: number; account?: number; branch?: string }[];
  onPick?: (path: string) => void;
}) {
  const { t } = useT();
  const extras = needs.filter((n) => n.account != null);
  if (!extras.length) return null;
  const next = nextUnusedAccount(entry);
  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-elevated px-3 py-2">
      <p className="text-xs text-fg">{t("keys.reuseNeed")}</p>
      <p className="font-mono text-2xs text-fg-muted">
        {t("keys.master")} · {entry.derivation || "48'/0'/0'/2'"}
      </p>
      <ul className="space-y-1">
        {extras.map((n) => {
          const path = n.account != null ? accountPathFrom(entry.derivation, n.account) : "";
          const has = n.account != null && Boolean(childForAccount(entry, n.account)?.xpub);
          return (
            <li key={n.alias}>
              <button
                type="button"
                disabled={!onPick}
                onClick={() => onPick?.(path)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-0.5 text-left font-mono text-2xs"
              >
                <span className="text-fg">
                  {childRoleLabel(entry.name, path)} · {path}
                </span>
                <span className={has ? "text-ok" : "text-danger"}>{has ? t("keys.present") : t("keys.missing")}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="font-mono text-2xs text-fg">{t("keys.nextAccount", { path: next.path })}</p>
    </div>
  );
}

function KeySlotTree({
  entry,
  needs,
  stages,
  reuse,
}: {
  entry: KeyEntry;
  needs: { alias: string; delay: number; account?: number; branch?: string }[];
  stages: Stage[];
  reuse: boolean;
}) {
  const { t, locale } = useT();
  const rows: {
    key: string;
    role: string;
    path: string;
    xpub: string;
    slots: StageSignerSlot[];
    missing?: boolean;
  }[] = [
    {
      key: "master",
      role: keyRoleLabel(entry.name),
      path: entry.derivation || "48'/0'/0'/2'",
      xpub: entry.xpub,
      slots: slotsForAccount(stages, entry.name, 0, reuse),
    },
    ...entry.children.map((c) => {
      const acc = parseAccountIndex(c.path);
      return {
        key: c.id,
        role: childRoleLabel(entry.name, c.path),
        path: c.path.replace(/^m\//, ""),
        xpub: c.xpub,
        slots: acc != null ? slotsForAccount(stages, entry.name, acc, reuse) : [],
      };
    }),
    ...(!reuse
      ? needs
          .filter((n) => n.account != null && !childForAccount(entry, n.account)?.xpub.trim())
          .map((n) => ({
            key: n.alias,
            role: childRoleLabel(entry.name, accountPathFrom(entry.derivation, n.account!)),
            path: accountPathFrom(entry.derivation, n.account!),
            xpub: "",
            slots: slotsForAccount(stages, entry.name, n.account!, reuse),
            missing: true,
          }))
      : needs
          .filter((n) => n.branch)
          .map((n) => ({
            key: n.alias,
            role: n.alias,
            path: n.branch!,
            xpub: entry.xpub,
            slots: slotsForAccount(stages, entry.name, 0, true).filter((s) => s.delay === n.delay),
          }))),
  ];

  function slotLine(slot: StageSignerSlot, selfRole: string): string {
    const others = slot.signers.filter((s) => s.role !== selfRole).map((s) => s.role);
    const when = slot.delay > 0 ? lockWhen(slot.lock, slot.delay, locale) : t("read.now");
    return [t("stages.n", { n: slot.index }), ...others, slot.quorum, when].join(" · ");
  }

  return (
    <div className="w-full font-mono">
      <p className="text-xs text-fg">m</p>
      <ul className="border-l border-border pl-3">
        {rows.map((r) => (
          <li key={r.key} className={`py-1.5 ${r.missing ? "text-danger" : "text-fg"}`}>
            <p className="text-xs">
              {r.role}
              <span className={`ml-2 text-2xs ${r.missing ? "text-danger" : "text-fg-muted"}`}>{r.path}</span>
            </p>
            {r.slots.length ? (
              <ul className={`mt-0.5 space-y-0.5 text-2xs ${r.missing ? "text-danger" : "text-fg-muted"}`}>
                {r.slots.map((slot) => (
                  <li key={slot.index}>{slotLine(slot, r.role)}</li>
                ))}
              </ul>
            ) : (
              <p className={`text-2xs ${r.missing ? "text-danger" : "text-fg-muted"}`}>
                {r.missing ? t("keys.missing") : "—"}
              </p>
            )}
            {r.missing ? null : <XpubLine xpub={r.xpub} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="w-full space-y-1">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
