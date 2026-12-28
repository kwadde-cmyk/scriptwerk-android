import { useId, useState } from "react";
import { compiledForStudio } from "@/lib/miniscript/policy-mode";
import { clampUtxoCount, formatAmount, mergeUtxoResults, UTXO_SCAN_CAP, type UtxoScanResult } from "@/lib/hw/address-check";
import { AmountInline } from "@/components/amount";
import { scanDescriptorUtxos } from "@/lib/bitcoind/rpc";
import { useBitcoind } from "@/store/bitcoind";
import { useStudio } from "@/store/studio";
import { useWalletLock } from "@/store/wallet-lock";
import { checksumOf } from "@/lib/miniscript/checksum";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { CopyButton } from "@/components/copy-button";
import { useT } from "@/lib/use-t";
import { localizeMessage } from "@/lib/i18n";
import { toast } from "sonner";

export function UtxoScanPanel({
  enabled,
  hint,
}: {
  enabled: boolean;
  hint: string;
}) {
  const { t, locale } = useT();
  const fieldId = useId();
  const compiled = useStudio(compiledForStudio);
  const [count, setCount] = useState(20);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UtxoScanResult | null>(null);
  const [scanned, setScanned] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (!enabled || !compiled?.ok) return;
    const n = clampUtxoCount(count);
    setCount(n);
    setBusy(true);
    setError(null);
    setResult(null);
    setScanned(0);
    const node = useBitcoind.getState();
    const live = node.status === "ready" && !node.demo && Boolean(node.url.trim());
    const cfg = live
      ? { url: node.url, username: node.username, password: node.password }
      : { url: "", username: "", password: "" };
    try {
      let merged: UtxoScanResult = { height: 0, total: 0, unspents: [], used: [] };
      for (const chain of [
        { receive: true, change: false },
        { receive: false, change: true },
      ]) {
        let from = 0;
        while (from < UTXO_SCAN_CAP) {
          const next = await scanDescriptorUtxos(cfg, compiled.descriptor, {
            count: n,
            receive: chain.receive,
            change: chain.change,
            electrum: node.electrum,
            from,
          });
          merged = mergeUtxoResults(merged, next);
          merged.used = [...(merged.used ?? []), ...(next.used ?? [])];
          from += n;
          merged.scanned = Math.min(Math.max(merged.scanned ?? 0, from), UTXO_SCAN_CAP);
          setScanned(merged.scanned);
          setResult({ ...merged });
          if (!next.more) break;
        }
      }
      const checksum = checksumOf(compiled.descriptor);
      useBitcoind.getState().setLastUtxo({
        height: merged.height,
        checksum,
        coins: merged.unspents.map((u) => ({ height: u.height, amount: u.amount })),
      });
      useWalletLock.getState().observeUtxoScan(checksum, merged);
      if (merged.unspents.length) {
        toast.success(`${t("hw.utxo.found", { n: merged.unspents.length })} · ${formatAmount(merged.total, "btc", "en-US").label}`);
      } else {
        toast.success(t("hw.utxo.empty", { n: merged.scanned ?? n }));
      }
    } catch (e) {
      const msg = localizeMessage(locale, e instanceof Error ? e.message : "hw.utxo.bad");
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-2">
      <p className="text-xs text-fg">{t("hw.utxo.title")}</p>
      <p className="text-2xs text-pretty text-fg-muted">{hint}</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={fieldId}>{t("hw.utxo.count")}</Label>
          <Input
            id={fieldId}
            type="number"
            min={1}
            max={1000}
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className="w-24 font-mono text-xs"
          />
        </div>
        <Button size="sm" disabled={!enabled || busy || !compiled?.ok} onClick={() => void run()}>
          {t("hw.utxo.run")}
        </Button>
      </div>
      {busy ? (
        <p className="text-2xs text-fg-muted">
          {t("hw.utxo.working")}
          {scanned ? ` · ${t("hw.utxo.scanned", { n: scanned })}` : ""}
        </p>
      ) : null}
      {error ? <p className="text-2xs text-danger">{error}</p> : null}
      {result && !busy ? (
        <p className="text-xs text-fg">
          {result.unspents.length
            ? <>{t("hw.utxo.found", { n: result.unspents.length })} <AmountInline btc={result.total} /> · {t("hw.utxo.scanned", { n: result.scanned ?? scanned })}</>
            : t("hw.utxo.empty", { n: result.scanned ?? count })}
          {result.coreMatch === true ? ` · ${t("hw.utxo.coreMatch")}` : ""}
          {result.coreMatch === false ? ` · ${t("hw.utxo.coreSkip")}` : ""}
        </p>
      ) : null}
      {result?.unspents.length ? (
        <ScrollArea className="max-h-48">
          <table className="w-full text-left font-mono text-2xs">
            <thead className="text-fg-subtle">
              <tr>
                <th className="pr-2 font-normal"><span className="sr-only">{t("wallet.unit")}</span></th>
                <th className="pr-2 font-normal">{t("hw.utxo.colTxid")}</th>
                <th className="pr-2 font-normal">{t("hw.utxo.colVout")}</th>
                <th className="font-normal">{t("hw.utxo.colHeight")}</th>
              </tr>
            </thead>
            <tbody>
              {result.unspents.map((u) => (
                <tr key={`${u.txid}:${u.vout}`}>
                  <td className="py-0.5 pr-2 align-top"><AmountInline btc={u.amount} /></td>
                  <td className="max-w-[10rem] py-0.5 pr-2 align-top">
                    <span className="inline-flex max-w-full items-start gap-0.5">
                      <span className="min-w-0 break-all">
                        {u.txid.length > 16 ? `${u.txid.slice(0, 8)}…${u.txid.slice(-8)}` : u.txid}
                      </span>
                      <CopyButton value={u.txid} />
                    </span>
                  </td>
                  <td className="py-0.5 pr-2 align-top">{u.vout}</td>
                  <td className="py-0.5 align-top">{u.height || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      ) : null}
    </div>
  );
}
