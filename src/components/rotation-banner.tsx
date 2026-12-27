import { useEffect, useMemo } from "react";
import { duplicateXpubSlots, replacedKeyNames } from "@/lib/rotation/clone";
import { keyNeedsAction } from "@/lib/miniscript/keys";
import { reuseAliasHints } from "@/lib/miniscript/stages";
import { compiledForStudio } from "@/lib/miniscript/policy-mode";
import { peekChecksum, savePolicy } from "@/lib/policy-library";
import { nodeCheckConfirmsTarget, step5Checked, step5ContinueKey } from "@/lib/rotation/verify";
import { requestExportOpen } from "@/store/export-dialog";
import { useStudio } from "@/store/studio";
import { useRotation } from "@/store/rotation";
import { useBitcoind } from "@/store/bitcoind";
import { useHardware } from "@/store/hardware";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PolicyLibraryButton } from "@/components/policy-library";
import { RecoverySheetButton } from "@/components/recovery-sheet";
import { HardwareButton } from "@/components/hardware-usb";
import { NodeCheckCard } from "@/components/node-rpc";
import { useT } from "@/lib/use-t";
import { toast } from "sonner";

export function RotationBanner() {
  const { t } = useT();
  const session = useRotation((s) => s.session);
  const goNext = useRotation((s) => s.goNext);
  const pause = useRotation((s) => s.pause);
  const resume = useRotation((s) => s.resume);
  const cancel = useRotation((s) => s.cancel);
  const syncTargetFromStudio = useRotation((s) => s.syncTargetFromStudio);
  const markSavedTarget = useRotation((s) => s.markSavedTarget);
  const markExported = useRotation((s) => s.markExported);
  const markRecoverySheet = useRotation((s) => s.markRecoverySheet);
  const markNodeVerified = useRotation((s) => s.markNodeVerified);
  const markUsbVerified = useRotation((s) => s.markUsbVerified);
  const refreshTargetAddresses = useRotation((s) => s.refreshTargetAddresses);
  const keys = useStudio((s) => s.keys);
  const stages = useStudio((s) => s.stages);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const policyName = useStudio((s) => s.policyName);
  const sessionStatus = session?.status;
  const sessionLoaded = session?.loaded;
  const sessionStep = session?.step;
  const compiled = useStudio(compiledForStudio);
  const lastCheck = useBitcoind((s) => s.lastCheck);
  const hwMatch = useHardware((s) => s.lastHmac);

  useEffect(() => {
    if (sessionStatus !== "active") return;
    if (sessionLoaded === "target") syncTargetFromStudio();
  }, [sessionStatus, sessionLoaded, sessionStep, keys, stages, policyName, syncTargetFromStudio]);

  useEffect(() => {
    if (!session || session.step !== 5 || session.loaded !== "target") return;
    refreshTargetAddresses();
    if (
      compiled?.ok &&
      nodeCheckConfirmsTarget({
        lastCheck,
        descriptor: compiled.descriptor,
        targetAddress: session.targetAddresses[0] ?? "",
      })
    ) {
      markNodeVerified();
    }
  }, [session, lastCheck, compiled, refreshTargetAddresses, markNodeVerified]);

  useEffect(() => {
    if (!session || session.step !== 5) return;
    if (hwMatch) markUsbVerified();
  }, [session, hwMatch, markUsbVerified]);

  const replaced = useMemo(() => {
    if (!session) return [];
    return replacedKeyNames(session.sourceSnapshot, keys, session.selected.map((s) => s.name));
  }, [session, keys]);

  if (!session) return null;

  const sourceName = session.sourceSnapshot.policyName;
  const paused = session.status === "paused";
  const loadedLabel = session.loaded === "target" ? t("rot.walletTarget") : t("rot.walletSource");
  const aliases = reuseAliasHints(stages, reuseKeys);
  const missingKids = session.selected
    .map((s) => keys.find((k) => k.name === s.name))
    .filter((k): k is NonNullable<typeof k> => Boolean(k))
    .filter((k) => keyNeedsAction(k, aliases.get(k.name) ?? [], reuseKeys) === "child");
  const dups = duplicateXpubSlots(keys, reuseKeys);
  const stagesChanged =
    session.targetSnapshot &&
    JSON.stringify(session.sourceSnapshot.stages.map(stageSig)) !==
      JSON.stringify((session.step >= 2 ? stages : session.targetSnapshot.stages).map(stageSig));

  function saveTarget() {
    const studio = useStudio.getState();
    const name = studio.policyName.trim();
    if (!name) {
      toast.error(t("library.needName"));
      return;
    }
    if (name.toLowerCase() === sourceName.trim().toLowerCase()) {
      toast.error(t("rot.err.sameName"));
      return;
    }
    const checksum = compiled?.ok ? peekChecksum(compiled.descriptor) : "";
    const saved = savePolicy({
      name,
      checksum,
      network: studio.network,
      snapshot: {
        keys: studio.keys,
        root: studio.root,
        stages: studio.stages,
        network: studio.network,
        reuseKeys: studio.reuseKeys,
        nesting: studio.nesting,
        mode: studio.mode,
        maxOlder: studio.maxOlder,
        policyName: name,
        policyMode: studio.policyMode,
        originalDescriptor: studio.originalDescriptor,
        liftWarning: studio.liftWarning,
        outputKind: studio.outputKind,
        taprootKeys: studio.taprootKeys,
      },
    });
    studio.markSaved(saved.id);
    markSavedTarget(saved.id);
    toast.success(t("rot.savedTarget", { name }));
  }

  const showNext = !paused && session.step < 6;
  const hasStepBody =
    paused ||
    session.step === 2 ||
    session.step === 3 ||
    session.step === 4 ||
    session.step === 5 ||
    session.step === 6;

  return (
    <div
      data-rotation-frame=""
      className="flex max-h-[min(28rem,52dvh)] min-h-0 w-full shrink flex-col overflow-hidden border-b border-border bg-surface lg:max-h-[min(32rem,58dvh)]"
    >
      <div className="shrink-0 px-3 pt-2 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("rot.title")}</p>
          <Badge variant={paused ? "warn" : "accent"}>{paused ? t("rot.paused") : t("rot.stepN", { n: session.step })}</Badge>
          <Badge>{loadedLabel}</Badge>
          <span className="text-2xs text-fg-muted">
            {session.sourceSnapshot.policyName || t("library.untitled")} → {session.targetName || "—"}
          </span>
          <div className="ml-auto flex flex-wrap gap-1.5">
            {paused ? (
              <Button type="button" size="sm" onClick={() => resume()}>
                {t("rot.resume")}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" onClick={() => pause()}>
                {t("rot.pause")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                if (window.confirm(t("rot.cancelConfirm"))) cancel();
              }}
            >
              {t("rot.cancel")}
            </Button>
          </div>
        </div>
      </div>
      {hasStepBody ? (
        <div
          data-rotation-scroll=""
          className="sw-scroll min-h-0 flex-[1_1_auto] overflow-y-auto overscroll-contain px-3 pb-2"
        >
          {paused ? <p className="text-xs text-fg-muted">{t("rot.pausedHint")}</p> : null}
          {!paused && session.step === 2 ? (
            <div className="space-y-1">
              <p className="text-xs text-fg">
                {t("rot.replaceProgress", { n: replaced.length, m: session.selected.length })}
              </p>
              <p className="text-2xs text-pretty text-fg-muted">{t("rot.replaceHint")}</p>
              {missingKids.length ? <p className="text-xs text-danger">{t("rot.needChild")}</p> : null}
              {dups.length ? <p className="text-xs text-danger">{t("rot.dupXpub", { names: dups.join(", ") })}</p> : null}
            </div>
          ) : null}
          {!paused && session.step === 3 ? (
            <p className="text-xs text-fg-muted">
              {t("rot.editHint")}
              {stagesChanged ? ` · ${t("rot.stagesChanged")}` : ` · ${t("rot.stagesSame")}`}
            </p>
          ) : null}
          {!paused && session.step === 4 ? (
            <div className="space-y-2">
              <p className="text-xs text-fg-muted">{t("rot.backupHint")}</p>
              <ul className="space-y-1 text-xs">
                <li>{session.savedTarget ? t("rot.checkSaved") : t("rot.checkSave")}</li>
                <li>{session.exported ? t("rot.checkExported") : t("rot.checkExport")}</li>
                <li>{session.recoverySheet ? t("rot.checkSheetDone") : t("rot.checkSheet")}</li>
              </ul>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="sm" onClick={saveTarget}>
                  {t("rot.saveNew")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    requestExportOpen();
                    markExported();
                  }}
                >
                  {t("header.export")}
                </Button>
                <span onClick={() => markRecoverySheet()}>
                  <RecoverySheetButton />
                </span>
                <PolicyLibraryButton />
              </div>
              <p className="text-2xs text-fg-muted">{t("rot.oldSafe", { name: session.sourceSnapshot.policyName || t("library.untitled") })}</p>
            </div>
          ) : null}
          {!paused && session.step === 5 ? (
            <div className="space-y-2">
              <p className="text-xs text-fg-muted">{t("rot.verifyHint")}</p>
              <p className="text-2xs text-fg-muted">
                {session.targetAddresses[0] ? `${t("rot.freshAddr")} #0 ${session.targetAddresses[0]}` : t("rot.needCompile")}
              </p>
              <NodeCheckCard />
              <div className="flex flex-wrap items-center gap-1.5">
                <HardwareButton />
                <span className="text-2xs text-fg-muted">{t("rot.usbOptional")}</span>
              </div>
              {session.nodeVerified ? <p className="text-xs text-ok">{t("rot.nodeMatch")}</p> : null}
              {session.usbVerified ? <p className="text-xs text-ok">{t("rot.usbMatch")}</p> : null}
              <p className="text-xs">
                {step5Checked(session)
                  ? t("rot.verified")
                  : session.verifyOverride
                    ? t("rot.overrideOn")
                    : t("rot.verifyNeed")}
              </p>
            </div>
          ) : null}
          {!paused && session.step === 6 ? (
            <div className="space-y-1">
              <p className="text-xs text-pretty text-fg">{t("rot.sweepHint")}</p>
              <p className="text-2xs text-fg-muted">
                {t("rot.sweepDest", { n: session.targetAddresses.length })}
                {session.txids.length ? ` · ${t("rot.txidN", { n: session.txids.length })}` : ""}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
      {showNext ? (
        <div data-rotation-footer="" className="flex shrink-0 justify-end border-t border-border bg-surface px-3 py-2">
          <Button
            type="button"
            size="sm"
            variant={session.step === 5 && !step5Checked(session) ? "outline" : "default"}
            className={
              session.step === 5 && !step5Checked(session)
                ? "border-warn/60 bg-warn/10 text-warn hover:bg-warn/20 hover:text-warn"
                : undefined
            }
            onClick={() => {
              const result = goNext();
              if (!result.ok) toast.error(t(result.error));
            }}
          >
            {t(session.step === 5 ? step5ContinueKey(session) : "rot.next")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function stageSig(s: { delay: number; k: number; keys: string[]; lock?: string; required?: string[] }) {
  return [s.delay, s.lock === "after" ? "after" : "older", s.k, [...s.keys], [...(s.required ?? [])]];
}
