import { useState } from "react";
import { t } from "@/app/i18n";
import { personalDataLink } from "@/server/personal-data.functions";

/** Everything Grafito keeps about the person, in one .zip. */
export function PersonalData() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await personalDataLink();
      if (!result.ok) return setError(t(result.error));
      const link = window.document.createElement("a");
      link.href = result.url;
      link.click();
    } catch {
      setError(t("No se pudo preparar la descarga."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-ui="personal-data" className="mt-8 max-w-lg border-t border-line pt-6">
      <button
        type="button"
        disabled={busy}
        onClick={() => void download()}
        className="h-11 rounded-md border border-line px-4 text-sm font-medium disabled:opacity-60"
      >
        {t("Descargar todos mis datos")}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
