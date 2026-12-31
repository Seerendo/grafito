import { ArrowLeft } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Sure } from "@/components/ui/Sure";
import { PLAIN, PRIMARY } from "./text";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

/** A part of a form, with its name on top. */
export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="min-w-0 space-y-3 rounded-xl border border-line bg-surface p-4"
    >
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** Back to where a form was opened from. With something written that is not saved, it asks. */
function Back({ dirty, onBack }: { dirty: boolean; onBack: () => void }) {
  const [leaving, setLeaving] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={t("Volver")}
        title={t("Volver")}
        onClick={() => (dirty ? setLeaving(true) : onBack())}
        className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <ArrowLeft className="size-5" aria-hidden="true" />
      </button>
      {leaving ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setLeaving(false)}
          onYes={async () => onBack()}
        />
      ) : null}
    </>
  );
}

/** The top of a form on its own page: what it is of, and what is done with it. It stays in sight. */
export function PageHead({
  over,
  title,
  about,
  dirty = false,
  onBack,
  children,
}: {
  over?: string;
  title: string;
  about?: string;
  /** Something in it is not saved. */
  dirty?: boolean;
  /** Of one that took the place of what it was opened from. */
  onBack?: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        {onBack ? <Back dirty={dirty} onBack={onBack} /> : null}
        <div className="min-w-0">
          {over ? <p className="font-mono text-xs text-muted">{over}</p> : null}
          <h2 className="font-serif text-2xl [overflow-wrap:anywhere]">{title}</h2>
          {about ? <p className="text-sm text-muted">{about}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}

export const Problem = ({ children }: { children: string }) =>
  children ? (
    <p role="alert" className="text-sm text-danger">
      {children}
    </p>
  ) : null;

/** The buttons of a form in a dialog. */
export function Actions({
  busy,
  onCancel,
  save,
  cancel,
}: {
  busy: boolean;
  onCancel: () => void;
  save: string;
  cancel: string;
}) {
  return (
    <div className="flex justify-end gap-2 pt-2">
      <button type="button" onClick={onCancel} className={PLAIN}>
        {cancel}
      </button>
      <button type="submit" disabled={busy} className={PRIMARY}>
        {save}
      </button>
    </div>
  );
}
