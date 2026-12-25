import {
  LEDGER_NANO_S_PARSE_DEPTH,
  LEDGER_NANO_S_PARSED_LIMIT,
  LEDGER_NANO_S_TAPTREE_DEPTH,
  LEDGER_NANO_S_TEMPLATE_LIMIT,
  LEDGER_NANO_SP_TEMPLATE_LIMIT,
  analyzeLedgerPolicy,
} from "@/lib/miniscript/ledger-policy";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/use-t";

export function PolicyByteMeter({
  template,
  frozen,
}: {
  template?: string | null;
  frozen?: boolean;
}) {
  const { t } = useT();
  if (!template?.trim()) {
    return (
      <p className="text-2xs text-pretty text-fg-muted">
        {frozen ? t("length.frozen") : t("length.unavailable")}
      </p>
    );
  }

  const analysis = analyzeLedgerPolicy(template);
  const overS =
    analysis.hits.includes("template-s") ||
    analysis.hits.includes("template-sp") ||
    analysis.hits.includes("parsed-s") ||
    analysis.hits.includes("parsed-sp") ||
    analysis.hits.includes("depth-s") ||
    analysis.hits.includes("depth-sp") ||
    analysis.hits.includes("taptree-s") ||
    analysis.hits.includes("taptree-sp") ||
    analysis.hits.includes("thresh");
  const overSp =
    analysis.hits.includes("template-sp") ||
    analysis.hits.includes("parsed-sp") ||
    analysis.hits.includes("depth-sp") ||
    analysis.hits.includes("taptree-sp") ||
    analysis.hits.includes("thresh");
  const fill = Math.min(100, Math.round((analysis.templateBytes / LEDGER_NANO_S_TEMPLATE_LIMIT) * 100));

  let status = t("length.ok");
  if (analysis.hits.includes("template-sp")) status = t("length.overSp");
  else if (analysis.hits.includes("parsed-sp")) status = t("length.parsedOverSp");
  else if (analysis.hits.includes("template-s")) status = t("length.overS");
  else if (analysis.hits.includes("parsed-s")) status = t("length.parsedOverS");
  else if (analysis.hits.includes("depth-s") || analysis.hits.includes("depth-sp")) status = t("length.depthOver");
  else if (analysis.hits.includes("taptree-s") || analysis.hits.includes("taptree-sp")) status = t("length.taptreeOver");
  else if (analysis.hits.includes("thresh")) status = t("length.threshOver");

  return (
    <div className="space-y-1.5 rounded-lg border border-border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-2xs font-medium tracking-[0.14em] text-fg-subtle uppercase">{t("length.template")}</p>
        <Badge variant={overSp ? "danger" : overS ? "warn" : "ok"}>{t("length.bytes", { n: analysis.templateBytes })}</Badge>
        <span className={`font-mono text-2xs ${overS ? "text-warn" : "text-fg-muted"}`}>
          {t("length.nanoS", { n: analysis.templateBytes, limit: LEDGER_NANO_S_TEMPLATE_LIMIT })}
        </span>
        <span className="font-mono text-2xs text-fg-subtle">{t("length.nanoSp", { limit: LEDGER_NANO_SP_TEMPLATE_LIMIT })}</span>
      </div>
      <div
        className="h-1 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={t("length.template")}
        aria-valuemin={0}
        aria-valuemax={LEDGER_NANO_S_TEMPLATE_LIMIT}
        aria-valuenow={Math.min(analysis.templateBytes, LEDGER_NANO_S_TEMPLATE_LIMIT)}
      >
        <div
          className={`h-full ${overSp ? "bg-danger" : overS ? "bg-warn" : "bg-ok"}`}
          style={{ width: `${overS ? 100 : fill}%` }}
        />
      </div>
      {analysis.parsedBytes != null ? (
        <p className="font-mono text-2xs text-fg-muted">
          {t("length.parsed", { n: analysis.parsedBytes, limit: LEDGER_NANO_S_PARSED_LIMIT })}
          {analysis.parseDepth != null
            ? `  ·  ${t("length.depth", { n: analysis.parseDepth, limit: LEDGER_NANO_S_PARSE_DEPTH })}`
            : ""}
          {analysis.taproot && analysis.tapTreeDepth
            ? `  ·  ${t("length.taptree", { n: analysis.tapTreeDepth, limit: LEDGER_NANO_S_TAPTREE_DEPTH })}`
            : ""}
        </p>
      ) : null}
      <p className={`text-2xs text-pretty ${overSp ? "text-danger" : overS ? "text-warn" : "text-fg-muted"}`}>{status}</p>
      <p className="text-2xs text-pretty text-fg-subtle">{t("length.hint")}</p>
    </div>
  );
}
