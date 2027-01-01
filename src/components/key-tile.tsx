import { useState, type ReactNode } from "react";
import {
  accountPathFrom,
  childForAccount,
  childRoleLabel,
  keyIsFilled,
  keyRoleLabel,
  nextUnusedAccount,
  shortXpub,
  type KeyEntry,
} from "@/lib/miniscript/keys";
import { CopyButton } from "@/components/copy-button";
import { KeyDragHandle, useKeyDrag, type KeyDragPayload } from "@/components/key-dnd";
import { Tip } from "@/components/ui/tooltip";
import { useT } from "@/lib/use-t";
import { KeyRound, Trash2 } from "lucide-react";

export function NestedKeyStack({
  present,
  total,
  compact = false,
}: {
  present: number;
  total: number;
  compact?: boolean;
}) {
  const { t } = useT();
  const n = Math.min(Math.max(total, 0), 5);
  const size = compact ? "size-4" : "size-5";
  const step = compact ? 8 : 10;
  const chip = compact ? 16 : 20;
  const width = n <= 0 ? chip : (n - 1) * step + chip;
  return (
    <span
      className="relative inline-flex h-5 shrink-0 items-center"
      style={{ width }}
      title={t("keys.childMark", { have: present, need: Math.max(total, present) })}
      aria-label={t("keys.childMark", { have: present, need: Math.max(total, present) })}
    >
      {n <= 0 ? (
        <span className="relative flex size-5 items-center justify-center text-fg-subtle">
          <KeyRound className="size-3.5 opacity-40" />
        </span>
      ) : (
        Array.from({ length: n }, (_, i) => {
          const ok = i < present;
          return (
            <span
              key={i}
              className={`absolute flex items-center justify-center rounded-md border ${size} ${
                ok ? "border-border-strong bg-elevated text-fg" : "border-danger/70 bg-danger/10 text-danger"
              }`}
              style={{ left: i * step, zIndex: i + 1 }}
            >
              <KeyRound className="absolute size-3 opacity-35" aria-hidden />
              <span className="relative font-mono text-[9px] leading-none">{i + 1}</span>
            </span>
          );
        })
      )}
    </span>
  );
}

export function XpubLine({ xpub }: { xpub: string }) {
  const [open, setOpen] = useState(false);
  const { t } = useT();
  if (!xpub.trim()) return <p className="font-mono text-2xs text-fg-muted">—</p>;
  return (
    <div className="flex items-start gap-0.5">
      <button
        type="button"
        title={t("keys.xpubTap")}
        onClick={() => setOpen((v) => !v)}
        className="min-w-0 flex-1 break-all text-left font-mono text-2xs text-fg-muted hover:text-fg"
      >
        {open ? xpub : shortXpub(xpub)}
      </button>
      <CopyButton value={xpub} />
    </div>
  );
}

export function KeyTile({
  entry,
  expanded,
  aliases,
  reuseOff,
  needsAction,
  used,
  usedLabel,
  idleLabel,
  role,
  childPresent,
  childTotal,
  dragPayload,
  dragLabel,
  dropSlot,
  extraBadges,
  deleteLabel,
  tapDetails,
  footer,
  onToggle,
  onDelete,
}: {
  entry: KeyEntry;
  expanded: boolean;
  aliases: { alias: string; delay: number; account?: number; branch?: string }[];
  reuseOff: boolean;
  needsAction: boolean;
  used: boolean;
  usedLabel?: string;
  idleLabel?: string;
  role?: string;
  childPresent: number;
  childTotal: number;
  dragPayload: KeyDragPayload;
  dragLabel: string;
  dropSlot?: string;
  extraBadges?: ReactNode;
  deleteLabel?: string;
  tapDetails?: string;
  footer?: ReactNode;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const { t } = useT();
  const { dropSlot: activeDrop, dragging } = useKeyDrag();
  const filled = keyIsFilled(entry);
  const roleText = role ?? keyRoleLabel(entry.name);
  const name = entry.note.trim();
  const fp = entry.fingerprint.trim().toLowerCase();
  const dropActive = Boolean(dropSlot) && Boolean(dragging) && activeDrop === dropSlot;
  const tileClass = needsAction
    ? "border-danger/80 bg-danger/10 text-fg hover:bg-danger/15"
    : filled
      ? "border-border-strong bg-surface text-fg hover:bg-elevated"
      : "border-dashed border-border bg-transparent text-fg-muted hover:bg-muted hover:text-fg";
  const dropClass = dropActive ? "ring-2 ring-primary border-primary bg-primary/10" : "";
  const usage = used ? (usedLabel ?? t("keys.inUse")) : (idleLabel ?? t("keys.idle"));
  const removeLabel = deleteLabel ?? t("keys.delete");

  if (!expanded) {
    return (
      <div
        data-slot-drop={dropSlot}
        data-library-key={dropSlot ? undefined : entry.id}
        className={`flex min-h-10 w-full items-stretch gap-0.5 rounded-md border ${tileClass} ${dropClass}`}
      >
        <KeyDragHandle payload={dragPayload} label={dragLabel} />
        <button
          type="button"
          data-key-tile={dropSlot ?? entry.id}
          data-need-action={needsAction ? "true" : undefined}
          aria-expanded={false}
          aria-label={needsAction ? t("keys.needAction", { name: entry.name }) : undefined}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left text-xs"
        >
          <span className="min-w-0 flex-1 truncate">{name || t("keys.unnamed")}</span>
          <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-2xs ${used ? "bg-muted text-fg-subtle" : "text-fg-muted"}`}>
            {usage}
          </span>
          {extraBadges}
          <span className="shrink-0 font-mono text-2xs text-fg-muted">{fp || "—"}</span>
          <span className={`shrink-0 font-mono text-2xs ${needsAction ? "text-danger" : "text-fg-subtle"}`}>{roleText}</span>
          {childTotal > 0 ? <NestedKeyStack present={childPresent} total={childTotal} compact /> : null}
        </button>
        {fp ? <CopyButton value={fp} className="self-center" /> : null}
        <Tip label={removeLabel}>
          <button
            type="button"
            aria-label={removeLabel}
            onClick={onDelete}
            className="shrink-0 px-2 text-fg-muted hover:text-danger"
          >
            <Trash2 className="size-3.5" />
          </button>
        </Tip>
      </div>
    );
  }

  return (
    <div
      data-key-tile={dropSlot ?? entry.id}
      data-slot-drop={dropSlot}
      data-library-key={dropSlot ? undefined : entry.id}
      data-need-action={needsAction ? "true" : undefined}
      className={`relative w-full rounded-xl border p-3 text-left transition-colors duration-150 ${tileClass} ${dropClass}`}
    >
      <div className="absolute top-2.5 left-2">
        <KeyDragHandle payload={dragPayload} label={dragLabel} />
      </div>
      <button
        type="button"
        aria-expanded={true}
        aria-label={needsAction ? t("keys.needAction", { name: entry.name }) : undefined}
        onClick={onToggle}
        className="flex w-full items-baseline justify-between gap-2 pl-6 text-left"
      >
        <p className="min-w-0 truncate text-sm text-fg">{name || t("keys.unnamed")}</p>
        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-2xs ${used ? "bg-muted text-fg-subtle" : "text-fg-muted"}`}>
          {usage}
        </span>
        {extraBadges}
        <span className={`shrink-0 font-mono text-2xs ${needsAction ? "text-danger" : "text-fg-subtle"}`}>{roleText}</span>
        {childTotal > 0 ? <NestedKeyStack present={childPresent} total={childTotal} compact /> : null}
      </button>
      <div className="absolute top-2.5 right-2.5 flex items-center gap-1">
        <Tip label={removeLabel}>
          <button
            type="button"
            aria-label={removeLabel}
            onClick={onDelete}
            className="text-fg-muted hover:text-danger"
          >
            <Trash2 className="size-3.5" />
          </button>
        </Tip>
      </div>
      <p className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-2xs text-fg-muted">
        {fp || "—"}
        {fp ? <CopyButton value={fp} /> : null}
      </p>
      <ul className="mt-2 space-y-1.5">
        <li className="rounded-md border border-border/80 bg-elevated/40 px-2 py-1.5">
          <p className="font-mono text-2xs text-fg-subtle">{roleText}</p>
          <XpubLine xpub={entry.xpub} />
        </li>
        {entry.children.map((c) => (
          <li key={c.id} className="rounded-md border border-border/80 bg-elevated/40 px-2 py-1.5">
            <p className="font-mono text-2xs text-fg-subtle">{childRoleLabel(entry.name, c.path)}</p>
            <XpubLine xpub={c.xpub} />
          </li>
        ))}
        {reuseOff
          ? aliases
              .filter((a) => a.account != null && !childForAccount(entry, a.account)?.xpub.trim())
              .map((a) => (
                <li key={a.alias} className="rounded-md border border-danger/40 bg-danger/5 px-2 py-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs text-danger">{t("keys.missing")}</span>
                    <span className="font-mono text-2xs text-danger">
                      {childRoleLabel(entry.name, accountPathFrom(entry.derivation, a.account!))}
                    </span>
                  </div>
                </li>
              ))
          : aliases
              .filter((a) => a.branch)
              .map((a) => (
                <li key={a.alias} className="rounded-md border border-border/80 bg-elevated/40 px-2 py-1.5">
                  <p className="font-mono text-2xs text-fg-subtle">
                    {a.alias} · /{a.branch}
                  </p>
                </li>
              ))}
      </ul>
      {filled ? (
        <button type="button" onClick={onToggle} className="mt-2 text-2xs text-fg-subtle">
          {tapDetails ?? t("keys.tapDetails")}
        </button>
      ) : null}
      {reuseOff && aliases.some((a) => a.account != null) ? (
        <p className="mt-2 text-2xs text-fg-muted">{t("keys.nextAccount", { path: nextUnusedAccount(entry).path })}</p>
      ) : null}
      {footer}
    </div>
  );
}
