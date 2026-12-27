import { useEffect, useMemo, useState } from "react";
import { policyIsFrozen } from "@/lib/miniscript/policy-mode";
import { rotationSpendability } from "@/lib/rotation/spendability";
import type { KeyReason, RotationScope, SelectedRotationKey } from "@/lib/rotation/types";
import { useStudio } from "@/store/studio";
import { useRotation } from "@/store/rotation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/lib/use-t";
import { toast } from "sonner";

const REASONS: KeyReason[] = ["routine", "compromised", "lost"];

export function RotationStartDialog({
  preset,
}: {
  preset?: string | null;
}) {
  const { t } = useT();
  const open = useRotation((s) => s.startOpen);
  const startPreset = useRotation((s) => s.startPreset);
  const startNotice = useRotation((s) => s.startNotice);
  const setStartOpen = useRotation((s) => s.setStartOpen);
  const activePreset = preset ?? startPreset;
  const beginDraft = useRotation((s) => s.beginDraft);
  const cloneAndReplace = useRotation((s) => s.cloneAndReplace);
  const keys = useStudio((s) => s.keys);
  const stages = useStudio((s) => s.stages);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const policyMode = useStudio((s) => s.policyMode);
  const rebuildAsStages = useStudio((s) => s.rebuildAsStages);
  const frozen = policyIsFrozen(policyMode);
  const masters = useMemo(() => {
    const used = new Set(stages.flatMap((s) => s.keys));
    return keys.filter((k) => used.has(k.name) || !stages.length);
  }, [keys, stages]);
  const [picked, setPicked] = useState<Record<string, KeyReason>>({});
  const [scope, setScope] = useState<RotationScope>("keys-only");

  const selected: SelectedRotationKey[] = Object.entries(picked).map(([name, reason]) => ({ name, reason }));
  const report = selected.length
    ? rotationSpendability({ stages, reuse: reuseKeys, keys, selected })
    : null;

  function toggle(name: string) {
    setPicked((cur) => {
      const next = { ...cur };
      if (next[name]) delete next[name];
      else next[name] = "routine";
      return next;
    });
  }

  useEffect(() => {
    if (!open) {
      setPicked({});
      return;
    }
    if (activePreset) setPicked({ [activePreset]: "routine" });
  }, [open, activePreset]);

  function start() {
    if (frozen) return;
    const begun = beginDraft(selected, scope);
    if (!begun.ok) {
      toast.error(t(begun.error));
      return;
    }
    const cloned = cloneAndReplace();
    if (!cloned.ok) {
      toast.error(t(cloned.error));
      return;
    }
    setPicked({});
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setStartOpen(v);
        if (v && activePreset) setPicked({ [activePreset]: "routine" });
        if (!v) setPicked({});
      }}
    >
      <DialogContent className="flex max-h-[min(720px,calc(100dvh-2rem))] w-[min(560px,calc(100vw-1.5rem))] flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("rot.startTitle")}</DialogTitle>
          <DialogDescription>{t("rot.startBlurb")}</DialogDescription>
        </DialogHeader>
        {frozen ? (
          <div className="sw-scroll min-h-0 flex-[1_1_auto] space-y-3 overflow-y-auto overscroll-contain rounded-lg border border-warn/40 bg-warn/10 px-3 py-3">
            <p className="text-xs text-pretty text-warn">{t("rot.frozen")}</p>
            <Button type="button" onClick={() => rebuildAsStages()}>
              {t("rot.rebuild")}
            </Button>
          </div>
        ) : (
          <>
            <div className="sw-scroll min-h-0 flex-[1_1_auto] space-y-4 overflow-y-auto overscroll-contain pr-1">
              {startNotice ? (
                <p className="rounded-md border border-warn/50 bg-warn/10 px-3 py-2 text-xs text-pretty text-warn">
                  {t(startNotice)}
                </p>
              ) : null}
              <section className="space-y-2">
                <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("rot.pickKeys")}</p>
                <ul className="space-y-1.5">
                  {masters.map((k) => {
                    const on = Boolean(picked[k.name]);
                    return (
                      <li key={k.id} className="rounded-md border border-border px-3 py-2">
                        <button
                          type="button"
                          aria-pressed={on}
                          onClick={() => toggle(k.name)}
                          className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-xs"
                        >
                          <span className="font-medium">{k.note.trim() || k.name}</span>
                          <span className="font-mono text-2xs text-fg-muted">{k.name}</span>
                        </button>
                        {on ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {REASONS.map((reason) => (
                              <Button
                                key={reason}
                                type="button"
                                size="sm"
                                variant={picked[k.name] === reason ? "default" : "outline"}
                                onClick={() => setPicked((cur) => ({ ...cur, [k.name]: reason }))}
                              >
                                {t(`rot.reason.${reason}`)}
                              </Button>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
              {report ? (
                <section className="space-y-1.5 rounded-lg border border-border bg-surface px-3 py-3">
                  <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("rot.spendTitle")}</p>
                  {report.blocked ? (
                    <p className="text-xs text-pretty text-danger">{t("rot.blocked")}</p>
                  ) : report.timelockOnly ? (
                    <p className="text-xs text-pretty text-warn">{t("rot.timelockOnly")}</p>
                  ) : (
                    <p className="text-xs text-pretty text-ok">{t("rot.spendOk", { n: report.immediateCount })}</p>
                  )}
                  {report.laterCount ? (
                    <p className="text-xs text-pretty text-fg-muted">{t("rot.laterN", { n: report.laterCount })}</p>
                  ) : null}
                  <p className="text-2xs text-fg-muted">
                    {t("rot.available")}: {report.available.join(", ") || "—"}
                  </p>
                </section>
              ) : null}
              <section className="space-y-2">
                <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("rot.scope")}</p>
                <div className="flex flex-col gap-1.5">
                  <Button
                    type="button"
                    variant={scope === "keys-only" ? "default" : "outline"}
                    className="justify-start"
                    onClick={() => setScope("keys-only")}
                  >
                    {t("rot.scopeKeys")}
                  </Button>
                  <Button
                    type="button"
                    variant={scope === "keys-and-edits" ? "default" : "outline"}
                    className="justify-start"
                    onClick={() => setScope("keys-and-edits")}
                  >
                    {t("rot.scopeEdits")}
                  </Button>
                </div>
              </section>
            </div>
            <div className="mt-4 flex shrink-0 justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setStartOpen(false)}>
                {t("ops.cancel")}
              </Button>
              <Button type="button" disabled={!selected.length || Boolean(report?.blocked)} onClick={start}>
                {t("rot.clone")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
