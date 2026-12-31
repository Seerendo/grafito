import { ArrowLeft } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { t } from "@/app/i18n";
import { Sure } from "@/components/ui/Sure";
import { Problem } from "./parts";
import { PLAIN } from "./text";

/**
 * A form in the place of what it was opened from. Its head and its buttons stay in sight, and only
 * what is between them moves. Back, Cancel and Escape are the same: they ask when something that
 * was written would be lost, and the focus goes back to where it was.
 */
export function FormPage({
  name,
  over,
  title,
  about,
  aside,
  dirty = false,
  onBack,
  cancel,
  error = "",
  foot,
  panes,
  onSubmit,
  children,
}: {
  /** Its `data-ui`. */
  name: string;
  over?: string;
  title: string;
  about?: string;
  /** What goes on the right of the head. */
  aside?: ReactNode;
  dirty?: boolean;
  /** Of one that took the place of something. */
  onBack?: () => void;
  /** The button next to the ones that save, if it is not the way back. */
  cancel?: ReactNode;
  /** What is wrong with all of it: next to the buttons, in sight. */
  error?: string;
  /** The buttons that save. Without them there is no foot. */
  foot?: ReactNode;
  /** The tabs inside of it (Panes.tsx), under its head. */
  panes?: ReactNode;
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const [from] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const box = useRef<HTMLFormElement>(null);
  const returns = Boolean(onBack);
  useEffect(() => {
    if (!returns) return;
    return () => {
      // Once what it was opened from is in sight again, if nobody took the focus meanwhile.
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body) return;
        if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
      });
    };
  }, [from, returns]);
  const leave = () => (dirty ? setLeaving(true) : onBack?.());
  const keys = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !onBack || event.defaultPrevented) return;
    // What is over it (a dialog, a list) has its own.
    if (!box.current?.contains(event.target as Node)) return;
    event.preventDefault();
    leave();
  };
  return (
    <form
      ref={box}
      data-ui={name}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(event);
      }}
      onKeyDown={keys}
      className="flex h-full flex-col"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-4 py-3 short:py-1">
        {onBack ? (
          <button
            type="button"
            aria-label={t("Volver")}
            title={t("Volver")}
            onClick={leave}
            className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <ArrowLeft className="size-5" aria-hidden="true" />
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          {over ? <p className="truncate font-mono text-xs text-muted">{over}</p> : null}
          <h2
            title={title}
            className="line-clamp-2 font-serif text-2xl [overflow-wrap:anywhere] short:line-clamp-1 short:text-lg"
          >
            {title}
          </h2>
          {about ? <p className="text-sm text-muted">{about}</p> : null}
        </div>
        {aside ? <div className="flex flex-wrap justify-end gap-2">{aside}</div> : null}
      </header>
      {panes}
      <div data-form-body className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {children}
      </div>
      {foot || error ? (
        <footer
          data-form-foot
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-3 short:py-1"
        >
          <div className="min-w-48 flex-1">
            <Problem>{error}</Problem>
          </div>
          {foot ? (
            <>
              {cancel ??
                (onBack ? (
                  <button type="button" onClick={leave} className={PLAIN}>
                    {t("Cancelar")}
                  </button>
                ) : null)}
              {foot}
            </>
          ) : null}
        </footer>
      ) : null}
      {leaving ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setLeaving(false)}
          onYes={async () => {
            setLeaving(false);
            onBack?.();
          }}
        />
      ) : null}
    </form>
  );
}
