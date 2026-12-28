import { useEffect, useRef } from "react";
import { Lock, LockOpen } from "lucide-react";
import { compiledForStudio } from "@/lib/miniscript/policy-mode";
import { checksumOf } from "@/lib/miniscript/checksum";
import { useStudio } from "@/store/studio";
import { useBitcoind } from "@/store/bitcoind";
import { useWalletLock } from "@/store/wallet-lock";
import { useExportDialog, requestExportOpen } from "@/store/export-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { useT } from "@/lib/use-t";
import { cn } from "@/lib/utils";

export function WalletLockSync() {
  const compiled = useStudio(compiledForStudio);
  const lastWatch = useBitcoind((s) => s.lastWatch);
  const lastUtxo = useBitcoind((s) => s.lastUtxo);
  const checksum = compiled?.ok ? checksumOf(compiled.descriptor) : "";

  useEffect(() => {
    useWalletLock.getState().hydrate();
  }, []);

  useEffect(() => {
    useWalletLock.getState().syncChecksum(checksum);
  }, [checksum]);

  useEffect(() => {
    if (lastWatch) useWalletLock.getState().observeWatch(lastWatch);
  }, [lastWatch]);

  useEffect(() => {
    if (!lastUtxo || !checksum) return;
    const utxoSum = (lastUtxo.checksum ?? "").trim().toLowerCase();
    if (utxoSum && utxoSum !== checksum.trim().toLowerCase()) return;
    useWalletLock.getState().observeUtxoScan(checksum, {
      unspents: lastUtxo.coins,
      total: lastUtxo.coins.reduce((s, c) => s + (Number(c.amount) || 0), 0),
    });
  }, [lastUtxo, checksum]);

  return null;
}

export function WalletLockButton() {
  const { t } = useT();
  const locked = useWalletLock((s) => s.locked);
  const used = useWalletLock((s) => s.used);
  const clickLock = useWalletLock((s) => s.clickLock);
  const label = locked
    ? used
      ? t("lock.lockedUsed")
      : t("lock.lockedManual")
    : t("lock.unlocked");
  const Icon = locked ? Lock : LockOpen;
  return (
    <Tip label={label}>
      <button
        type="button"
        data-wallet-lock={locked ? "locked" : "open"}
        aria-label={label}
        aria-pressed={locked}
        onClick={() => clickLock()}
        className={cn(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-md border",
          locked
            ? "border-warn/70 bg-warn/15 text-warn hover:bg-warn/25"
            : "border-border text-fg-muted hover:bg-muted hover:text-fg",
        )}
      >
        <Icon className="size-4" />
      </button>
    </Tip>
  );
}

export function WalletLockBanner({ className }: { className?: string }) {
  const { t } = useT();
  const locked = useWalletLock((s) => s.locked);
  const used = useWalletLock((s) => s.used);
  if (!locked) return null;
  return (
    <p className={cn("rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-2xs text-pretty text-warn", className)}>
      {used ? t("lock.bannerUsed") : t("lock.bannerManual")}
    </p>
  );
}

export function WalletUnlockDialog() {
  const { t } = useT();
  const step = useWalletLock((s) => s.unlockStep);
  const openBackup = useWalletLock((s) => s.openBackup);
  const backupClosed = useWalletLock((s) => s.backupClosed);
  const confirmUnlock = useWalletLock((s) => s.confirmUnlock);
  const cancelUnlock = useWalletLock((s) => s.cancelUnlock);
  const exportOpen = useExportDialog((s) => s.open);
  const sawExport = useRef(false);

  useEffect(() => {
    if (step !== "backup") {
      sawExport.current = false;
      return;
    }
    if (exportOpen) {
      sawExport.current = true;
      return;
    }
    if (sawExport.current) backupClosed();
  }, [step, exportOpen, backupClosed]);

  const open = step === "warn" || step === "confirm";

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) cancelUnlock();
      }}
    >
      <DialogContent className="w-[min(480px,calc(100vw-1.5rem))]">
        <DialogHeader>
          <DialogTitle>{t("lock.warnTitle")}</DialogTitle>
          <DialogDescription>{t("lock.warnBody")}</DialogDescription>
        </DialogHeader>
        {step === "warn" ? (
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              onClick={() => {
                openBackup();
                requestExportOpen();
              }}
            >
              {t("lock.openBackup")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => cancelUnlock()}>
              {t("ops.cancel")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-pretty text-fg-muted">{t("lock.afterBackup")}</p>
            <Button type="button" onClick={() => confirmUnlock()}>
              {t("lock.unlockNow")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                openBackup();
                requestExportOpen();
              }}
            >
              {t("lock.openBackup")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => cancelUnlock()}>
              {t("ops.cancel")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
