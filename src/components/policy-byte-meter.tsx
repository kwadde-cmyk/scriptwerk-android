import {
  LEDGER_NANO_S_TEMPLATE_LIMIT,
  LEDGER_NANO_SP_TEMPLATE_LIMIT,
  policyByteLengths,
} from "@/lib/miniscript/policy-length";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/use-t";

export function PolicyByteMeter({
  descriptor,
  bsms,
  template,
  frozen,
  showBsms,
}: {
  descriptor?: string;
  bsms?: string;
  template?: string | null;
  frozen?: boolean;
  showBsms?: boolean;
}) {
  const { t } = useT();
  const lengths = policyByteLengths({ descriptor, bsms, template });
  if (!lengths.descriptorBytes && lengths.templateBytes == null && lengths.bsmsBytes == null) return null;

  const fit = lengths.fit;
  const overS = fit === "over-nano-s" || fit === "over-nano-sp";
  const overSp = fit === "over-nano-sp";
  const fill =
    lengths.templateBytes == null
      ? 0
      : Math.min(100, Math.round((lengths.templateBytes / LEDGER_NANO_S_TEMPLATE_LIMIT) * 100));

  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-surface px-3 py-2">
      {lengths.templateBytes != null ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">
              {t("length.template")}
            </p>
            <Badge variant={overSp ? "danger" : overS ? "warn" : "ok"}>
              {t("length.bytes", { n: lengths.templateBytes })}
            </Badge>
            <span className={`font-mono text-2xs ${overS ? "text-warn" : "text-fg-muted"}`}>
              {t("length.nanoS", { n: lengths.templateBytes, limit: LEDGER_NANO_S_TEMPLATE_LIMIT })}
            </span>
            <span className="font-mono text-2xs text-fg-subtle">
              {t("length.nanoSp", { limit: LEDGER_NANO_SP_TEMPLATE_LIMIT })}
            </span>
          </div>
          <div
            className="h-1 overflow-hidden rounded-full bg-muted"
            role="meter"
            aria-label={t("length.template")}
            aria-valuemin={0}
            aria-valuemax={LEDGER_NANO_S_TEMPLATE_LIMIT}
            aria-valuenow={Math.min(lengths.templateBytes, LEDGER_NANO_S_TEMPLATE_LIMIT)}
          >
            <div
              className={`h-full ${overSp ? "bg-danger" : overS ? "bg-warn" : "bg-ok"}`}
              style={{ width: `${overS ? 100 : fill}%` }}
            />
          </div>
          <p className={`text-2xs text-pretty ${overSp ? "text-danger" : overS ? "text-warn" : "text-fg-muted"}`}>
            {overSp ? t("length.overSp") : overS ? t("length.overS") : t("length.ok")}
          </p>
        </>
      ) : (
        <p className="text-2xs text-pretty text-fg-muted">
          {frozen ? t("length.frozen") : t("length.unavailable")}
        </p>
      )}
      <p className="text-2xs text-pretty text-fg-subtle">{t("length.hint")}</p>
      <p className="font-mono text-2xs text-fg-muted">
        {t("length.descriptor", { n: lengths.descriptorBytes })}
        {showBsms && lengths.bsmsBytes != null ? `  ·  ${t("length.bsms", { n: lengths.bsmsBytes })}` : ""}
      </p>
    </div>
  );
}

export function PolicyBytePeek({
  template,
  descriptor,
}: {
  template?: string | null;
  descriptor?: string;
}) {
  const { t } = useT();
  const lengths = policyByteLengths({ descriptor, template });
  if (lengths.templateBytes == null && !lengths.descriptorBytes) return null;
  const overS = lengths.fit === "over-nano-s" || lengths.fit === "over-nano-sp";
  if (lengths.templateBytes != null) {
    return (
      <span className={`font-mono text-2xs ${overS ? "text-warn" : "text-fg-muted"}`}>
        {t("length.nanoS", { n: lengths.templateBytes, limit: LEDGER_NANO_S_TEMPLATE_LIMIT })}
      </span>
    );
  }
  return (
    <span className="font-mono text-2xs text-fg-muted">{t("length.descriptor", { n: lengths.descriptorBytes })}</span>
  );
}
