import { useCallback, useMemo, useState } from "react";
import { bsmsRecord } from "@/lib/miniscript/compile";
import { compiledForStudio, policyIsFrozen } from "@/lib/miniscript/policy-mode";
import { formatKeyList } from "@/lib/miniscript/keys";
import { isKeyLibraryExport, usedKeysForWallet } from "@/lib/key-library";
import { useKeyLibrary } from "@/store/key-library";
import { compileBip388, formatBitboxJson, formatLedgerJson, formatScriptwerkJson, parseScriptwerkBundle, type Bip388CompileResult } from "@/lib/miniscript/bip388";
import { buildBip329Export, labelConflicts, parseBip329, serializeBip329, storedFromRecords } from "@/lib/bip329";
import { useStudio } from "@/store/studio";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { QrPreview, QrScanner, FilePick } from "@/components/qr-io";
import { LabelConflictDialog } from "@/components/label-conflict";
import { PolicyLibraryButton } from "@/components/policy-library";
import { RecoverySheetButton } from "@/components/recovery-sheet";
import { HardwareButton } from "@/components/hardware-usb";
import { NodeButton } from "@/components/node-rpc";
import { ScriptHighlight } from "@/components/script-view";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tip } from "@/components/ui/tooltip";
import { useHardware } from "@/store/hardware";
import { useT } from "@/lib/use-t";
import { Download, FolderOpen, QrCode, Redo2, RotateCcw, Undo2, Usb } from "lucide-react";
import { toast } from "sonner";
import { exportBase } from "@/lib/export-name";
import { requestExportOpen, useExportDialog } from "@/store/export-dialog";

export function ImportExportBar() {
  const { t } = useT();
  const importText = useStudio((s) => s.importText);
  const importError = useStudio((s) => s.importError);
  const reset = useStudio((s) => s.reset);
  const undo = useStudio((s) => s.undo);
  const redo = useStudio((s) => s.redo);
  const canUndo = useStudio((s) => s.past.length > 0);
  const canRedo = useStudio((s) => s.future.length > 0);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [pendingImport, setPendingImport] = useState<{ text: string; names: string[]; okKey: string } | null>(null);

  function labelsIn(text: string) {
    const bundle = parseScriptwerkBundle(text);
    if (bundle?.labels && Object.keys(bundle.labels).length) return bundle.labels;
    return storedFromRecords(parseBip329(text).records);
  }

  function runImport(text: string, labelsMode?: "overwrite" | "keep", okKey = "import.fileOk") {
    const incoming = labelsIn(text);
    const conflicts = labelConflicts(useStudio.getState().labels, incoming);
    if (conflicts.length && !labelsMode) {
      setPendingImport({
        text,
        okKey,
        names: conflicts.map((c) => c.current || c.incoming).filter(Boolean).slice(0, 8),
      });
      return;
    }
    if (isKeyLibraryExport(text)) {
      const result = useKeyLibrary.getState().importLibraryText(text);
      if (!result.ok) {
        toast.error(t(result.error));
        return;
      }
      setOpen(false);
      setPendingImport(null);
      toast.success(t("lib.imported", { n: String(result.n) }));
      return;
    }
    importText(text, labelsMode);
    const err = useStudio.getState().importError;
    if (!err) {
      setOpen(false);
      setPendingImport(null);
      toast.success(t(okKey));
    }
  }

  const onQrRead = useCallback(
    (text: string) => {
      const bundle = parseScriptwerkBundle(text);
      const labels =
        bundle?.labels && Object.keys(bundle.labels).length
          ? bundle.labels
          : storedFromRecords(parseBip329(text).records);
      const conflicts = labelConflicts(useStudio.getState().labels, labels);
      if (conflicts.length) {
        setPendingImport({
          text,
          okKey: "import.qrOk",
          names: conflicts.map((c) => c.current || c.incoming).filter(Boolean).slice(0, 8),
        });
        return;
      }
      if (isKeyLibraryExport(text)) {
        const result = useKeyLibrary.getState().importLibraryText(text);
        if (!result.ok) {
          toast.error(t(result.error));
          return;
        }
        setOpen(false);
        toast.success(t("lib.imported", { n: String(result.n) }));
        return;
      }
      importText(text);
      const err = useStudio.getState().importError;
      if (!err) {
        setOpen(false);
        toast.success(t("import.qrOk"));
      }
    },
    [importText, t],
  );

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      <HardwareButton />
      <NodeButton />
      <PolicyLibraryButton />
      <RecoverySheetButton />
      <Dialog open={open} onOpenChange={setOpen}>
        <Tip label={t("header.import")}>
        <DialogTrigger asChild>
          <Button variant="outline" size="icon" className="size-9" aria-label={t("header.import")}>
            <FolderOpen />
          </Button>
        </DialogTrigger>
        </Tip>
        <DialogContent className="w-[min(640px,calc(100vw-1.5rem))]">
          <DialogHeader>
            <DialogTitle>{t("import.title")}</DialogTitle>
            <DialogDescription>{t("import.blurb")}</DialogDescription>
          </DialogHeader>
          <Tabs defaultValue="qr">
            <TabsList className="flex h-auto w-full flex-wrap">
              <TabsTrigger value="qr" className="flex-1">
                QR
              </TabsTrigger>
              <TabsTrigger value="policy" className="flex-1">
                {t("import.policy")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="qr" className="space-y-3">
              <QrScanner onRead={onQrRead} />
              <FilePick
                onRead={(text) => {
                  setDraft(text);
                  runImport(text);
                }}
              />
              {importError ? <p className="text-xs text-danger">{importError}</p> : null}
            </TabsContent>
            <TabsContent value="policy" className="space-y-3">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={"wsh(…)  ·  BIP-388 JSON (Ledger / BitBox)"}
                className="min-h-40"
              />
              <FilePick onRead={setDraft} />
              {importError ? <p className="text-xs text-danger">{importError}</p> : null}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  {t("ops.cancel")}
                </Button>
                <Button
                  onClick={() => runImport(draft, undefined, "import.loaded")}
                >
                  {t("import.read")}
                </Button>
              </div>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      <Tip label={t("header.export")}>
        <Button
          variant="outline"
          size="icon"
          className="size-9"
          aria-label={t("header.export")}
          onClick={() => requestExportOpen()}
        >
          <QrCode />
        </Button>
      </Tip>

      <LabelConflictDialog
        names={pendingImport?.names ?? null}
        onClose={() => setPendingImport(null)}
        onKeep={() => pendingImport && runImport(pendingImport.text, "keep", pendingImport.okKey)}
        onOverwrite={() => pendingImport && runImport(pendingImport.text, "overwrite", pendingImport.okKey)}
      />

      <Tip label={t("header.undo")}>
      <Button variant="ghost" size="icon" className="size-9" onClick={undo} disabled={!canUndo} aria-label={t("header.undo")}>
        <Undo2 />
      </Button>
      </Tip>
      <Tip label={t("header.redo")}>
      <Button variant="ghost" size="icon" className="size-9" onClick={redo} disabled={!canRedo} aria-label={t("header.redo")}>
        <Redo2 />
      </Button>
      </Tip>
      <Tip label={t("header.reset")}>
      <Button variant="ghost" size="icon" className="size-9" onClick={reset} aria-label={t("header.reset")}>
        <RotateCcw />
      </Button>
      </Tip>
    </div>
  );
}

export function ExportDialogHost() {
  const { t } = useT();
  const exportOpen = useExportDialog((s) => s.open);
  const setExportOpen = useExportDialog((s) => s.setOpen);
  const root = useStudio((s) => s.root);
  const keys = useStudio((s) => s.keys);
  const stages = useStudio((s) => s.stages);
  const reuseKeys = useStudio((s) => s.reuseKeys);
  const network = useStudio((s) => s.network);
  const walletName = useStudio((s) => s.policyName);
  const setWalletName = useStudio((s) => s.setPolicyName);
  const labels = useStudio((s) => s.labels);
  const compiled = useStudio(compiledForStudio);
  const policyMode = useStudio((s) => s.policyMode);
  const originalDescriptor = useStudio((s) => s.originalDescriptor);
  const liftWarning = useStudio((s) => s.liftWarning);
  const outputKind = useStudio((s) => s.outputKind);
  const taprootKeys = useStudio((s) => s.taprootKeys);
  const frozen = policyIsFrozen(policyMode);
  const miniscript = compiled?.miniscript ?? "";
  const descriptor = compiled?.ok ? compiled.descriptor : "";
  const exportKeys = useMemo(() => usedKeysForWallet(keys, stages, root), [keys, stages, root]);
  const bsms = useMemo(() => (descriptor ? bsmsRecord(descriptor) : ""), [descriptor]);
  const bip = useMemo(
    () => (exportOpen && root ? compileBip388(root, exportKeys, walletName, reuseKeys, outputKind, taprootKeys) : null),
    [exportOpen, root, exportKeys, walletName, reuseKeys, outputKind, taprootKeys],
  );

  function download(filename: string, body: string) {
    const blob = new Blob([body], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportFiles() {
    if (!compiled?.ok) {
      toast.error(compiled?.error ?? t("export.none"));
      return;
    }
    const base = exportBase(walletName);
    download(`${base}.keys.txt`, formatKeyList(exportKeys));
    download(`${base}.miniscript.txt`, `${compiled.miniscript}\n`);
    download(`${base}.descriptor.txt`, `${compiled.descriptor}\n`);
    download(`${base}.bsms`, `${bsmsRecord(compiled.descriptor)}\n`);
    download(
      base === "scriptwerk" ? "wallet.json" : `${base}-wallet.json`,
      formatScriptwerkJson({
        name: walletName,
        miniscript: compiled.miniscript,
        descriptor: compiled.descriptor,
        keys: exportKeys,
        reuseKeys,
        network,
        policyMode,
        originalDescriptor,
        liftWarning,
        outputKind,
        labels,
      }),
    );
    const labelBody = serializeBip329(
      buildBip329Export({
        labels,
        origin: compiled.descriptor || undefined,
      }),
    );
    if (labelBody) download(`${base}-labels.jsonl`, labelBody);
    toast.success(t("export.ok"));
  }

  return (
    <Dialog open={exportOpen} onOpenChange={setExportOpen}>
      <DialogContent className="grid max-h-[min(720px,calc(100dvh-2rem))] w-[min(640px,calc(100vw-1.5rem))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("export.title")}</DialogTitle>
          <DialogDescription>{t("export.blurb")}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="h-full min-h-0">
          <div className="pr-3">
            {compiled && !compiled.ok ? (
              <p className="text-sm text-danger">{compiled.error}</p>
            ) : (
              <Tabs defaultValue="descriptor">
                <TabsList className="flex h-auto w-full flex-wrap">
                  <TabsTrigger value="descriptor" className="px-2.5 text-xs">
                    Descriptor
                  </TabsTrigger>
                  <TabsTrigger value="miniscript" className="px-2.5 text-xs">
                    Miniscript
                  </TabsTrigger>
                  {!frozen ? (
                    <>
                      <TabsTrigger value="ledger" className="px-2.5 text-xs">
                        {t("export.ledger")}
                      </TabsTrigger>
                      <TabsTrigger value="bitbox" className="px-2.5 text-xs">
                        {t("export.bitbox")}
                      </TabsTrigger>
                    </>
                  ) : null}
                  <TabsTrigger value="bsms" className="px-2.5 text-xs">
                    BSMS
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="descriptor" className="space-y-3">
                  <QrPreview value={descriptor} label="Descriptor" />
                  <CopyText value={descriptor} />
                </TabsContent>
                <TabsContent value="miniscript" className="space-y-3">
                  <QrPreview value={miniscript} label="Miniscript" />
                  <CopyText value={miniscript} />
                </TabsContent>
                <TabsContent value="ledger" className="space-y-3">
                  <DeviceExport
                    kind="ledger"
                    result={bip}
                    name={walletName}
                    onName={setWalletName}
                    onUsb={() => {
                      setExportOpen(false);
                      useHardware.getState().setOpen(true);
                    }}
                  />
                </TabsContent>
                <TabsContent value="bitbox" className="space-y-3">
                  <DeviceExport
                    kind="bitbox"
                    result={bip}
                    name={walletName}
                    onName={setWalletName}
                    onUsb={() => {
                      setExportOpen(false);
                      useHardware.getState().setOpen(true);
                    }}
                  />
                </TabsContent>
                <TabsContent value="bsms" className="space-y-3">
                  <QrPreview value={bsms} label="BSMS" />
                  <CopyText value={bsms} />
                </TabsContent>
              </Tabs>
            )}
            <div className="mt-3 flex justify-end">
              <Button variant="outline" size="sm" onClick={exportFiles}>
                <Download /> {t("export.files")}
              </Button>
            </div>
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

function DeviceExport({
  kind,
  result,
  name,
  onName,
  onUsb,
}: {
  kind: "ledger" | "bitbox";
  result: Bip388CompileResult | null;
  name: string;
  onName: (v: string) => void;
  onUsb: () => void;
}) {
  const { t } = useT();
  if (!result) return null;
  if (!result.ok) {
    return <p className="text-sm text-danger">{result.error}</p>;
  }
  const json = kind === "ledger" ? formatLedgerJson(result.policy) : formatBitboxJson(result.policy);

  return (
    <div className="space-y-3">
      <p className="text-xs text-pretty text-fg-muted">
        {t(kind === "ledger" ? "export.ledgerBlurb" : "export.bitboxBlurb")}
      </p>
      <div className="space-y-1">
        <Label htmlFor={`wallet-name-${kind}`}>{t("export.policyName")}</Label>
        <Input
          id={`wallet-name-${kind}`}
          value={name}
          maxLength={64}
          onChange={(e) => onName(e.target.value)}
        />
      </div>
      {result.warnings.map((w) => (
        <p key={w} className="text-xs text-warn">
          {formatWarning(w, t)}
        </p>
      ))}
      <p className="text-2xs text-fg-subtle">{t("export.register")}</p>
      <Button variant="secondary" size="sm" onClick={onUsb}>
        <Usb /> {t("export.openUsb")}
      </Button>
      <div className="space-y-1">
        <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">
          {t("export.template")}
        </p>
        <ScriptHighlight
          value={result.policy.template}
          className="max-h-24"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(json);
            toast.success(t("read.copied"));
          }}
        >
          {t("export.copyJson")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(result.policy.template);
            toast.success(t("read.copied"));
          }}
        >
          {t("export.copyTemplate")}
        </Button>
      </div>
    </div>
  );
}

function formatWarning(w: string, t: (key: string, vars?: Record<string, string | number>) => string) {
  if (w.startsWith("missingXpub:")) return t("export.needXpub", { names: w.slice("missingXpub:".length) });
  if (w.startsWith("missingFp:")) return t("export.needFp", { names: w.slice("missingFp:".length) });
  return w;
}

function CopyText({ value }: { value: string }) {
  const { t } = useT();
  if (!value) return null;
  return (
    <div className="space-y-2">
      <ScriptHighlight
        value={value}
        className="max-h-40"
      />
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          toast.success(t("read.copied"));
        }}
      >
        {t("export.copy")}
      </Button>
    </div>
  );
}
