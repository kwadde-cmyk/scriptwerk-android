import { FilePick, QrScanner } from "@/components/qr-io";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/lib/use-t";
import { Upload } from "lucide-react";

export function KeyImportPane({
  draft,
  setDraft,
  placeholder,
  onApply,
  onQr,
  error,
  applyLabel,
  canApply,
  children,
}: {
  draft: string;
  setDraft: (v: string) => void;
  placeholder: string;
  onApply: () => void;
  onQr: (text: string) => void;
  error: string | null;
  applyLabel?: string;
  canApply?: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useT();
  return (
    <>
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        className="min-h-20"
      />
      <div className="flex flex-wrap items-center gap-2">
        <FilePick onRead={setDraft} />
      </div>
      <QrScanner onRead={onQr} />
      {children}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex justify-end">
        <Button type="button" onClick={onApply} disabled={canApply === false || !draft.trim()}>
          <Upload />
          {applyLabel ?? t("keys.apply")}
        </Button>
      </div>
    </>
  );
}
