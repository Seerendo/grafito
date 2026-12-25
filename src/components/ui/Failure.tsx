import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { t } from "@/app/i18n";
import { missingPartText } from "@/app/missing-part";
import { toast } from "@/app/toast";
import { isMissingPart, serverAnswers } from "@/lib/missing-part";

/**
 * What failed and the way out of it. It never reloads by itself: something half done may be open
 * next to it.
 */
export function FailurePanel({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const [asking, setAsking] = useState(false);
  const [away, setAway] = useState(false);
  const missing = isMissingPart(error);
  const reload = async () => {
    setAsking(true);
    setAway(false);
    if (await serverAnswers()) return window.location.reload();
    setAsking(false);
    setAway(true);
  };
  const button =
    "h-10 rounded-md px-4 text-sm font-medium disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2";
  return (
    <div
      role="alert"
      data-ui="failure"
      className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center"
    >
      <TriangleAlert className="size-9 shrink-0 text-danger" aria-hidden="true" />
      <h2 className="text-lg font-semibold">
        {missing ? t("No se pudo cargar esta parte") : t("Algo ha fallado")}
      </h2>
      <p className="max-w-md text-sm text-muted">
        {missing
          ? t(
              "Puede que Grafito se haya actualizado mientras lo tenías abierto, o que no haya conexión. Termina lo que tengas a medias en otras ventanas y recarga la página.",
            )
          : t(
              "Lo demás sigue abierto. Si vuelve a pasar, termina lo que tengas a medias y recarga la página.",
            )}
      </p>
      {away ? (
        <p className="max-w-md text-sm text-danger">
          {t("El servidor no responde. No se ha recargado, para no perder lo que tienes abierto.")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">
        {onRetry && !missing ? (
          <button
            type="button"
            onClick={onRetry}
            className={`${button} border border-line hover:bg-elevated`}
          >
            {t("Reintentar")}
          </button>
        ) : null}
        <button
          type="button"
          disabled={asking}
          onClick={() => void reload()}
          className={`${button} bg-accent text-accent-fg`}
        >
          {t("Recargar la página")}
        </button>
      </div>
    </div>
  );
}

type Props = {
  children: ReactNode;
  /** When it changes, what is inside is another thing: what failed before no longer counts. */
  of?: unknown;
  /** For what opens over something else: it is told in a notice, and `onFail` closes it. */
  onFail?: () => void;
};

/** Keeps a failure where it happened, so that the rest stays open with what it holds. */
export class Contained extends Component<Props, { failure: { error: unknown } | null }> {
  state: { failure: { error: unknown } | null } = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: { error } };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack);
    if (!this.props.onFail) return;
    toast(isMissingPart(error) ? missingPartText() : t("Algo ha fallado"), "danger");
    this.props.onFail();
  }

  componentDidUpdate(before: Props) {
    if (this.state.failure && before.of !== this.props.of) this.setState({ failure: null });
  }

  render() {
    const { failure } = this.state;
    if (!failure) return this.props.children;
    if (this.props.onFail) return null;
    return <FailurePanel error={failure.error} onRetry={() => this.setState({ failure: null })} />;
  }
}
