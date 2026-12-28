import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { PRIMARY } from "@/app/projects/look";
import { portalConfirm, portalPending } from "@/server/desk-portal.functions";
import { FAILED, Page, Waiting } from "./Page";

/** The link of the mail: a button, because programs that look at mail open its links. */
export function Confirm({ token }: { token: string }) {
  const [view, setView] = useState<{ queue: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    void portalPending({ data: { token } })
      .catch(() => null)
      .then((answer) => {
        if (answer?.ok) setView(answer);
        else setError(answer?.error ?? FAILED);
      });
  }, [token]);
  if (!view) return <Waiting error={error} />;
  const confirm = async () => {
    setBusy(true);
    const answer = await portalConfirm({ data: { token } }).catch(() => null);
    if (answer?.ok) return navigate({ href: answer.link, replace: true });
    setBusy(false);
    setError(answer?.error ?? FAILED);
  };
  return (
    <Page name={view.queue}>
      <h1 className="font-serif text-3xl">{t("Confirma tu solicitud")}</h1>
      <p className="[overflow-wrap:anywhere]">{view.title}</p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void confirm()}
        className={`${PRIMARY} justify-self-start`}
      >
        {t("Confirmar")}
      </button>
    </Page>
  );
}
