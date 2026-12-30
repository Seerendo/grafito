import { useState } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";

/** Asks before something that cannot be undone. */
export function Sure({
  title,
  text,
  action,
  onClose,
  onYes,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  onYes: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-sm text-muted">{text}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-10 rounded-md px-4 text-sm text-muted hover:text-fg"
        >
          {t("Cancelar")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onYes();
          }}
          className="h-10 rounded-md border border-danger/50 px-4 text-sm text-danger disabled:opacity-50"
        >
          {action}
        </button>
      </div>
    </Modal>
  );
}
