import { useState } from "react";
import { t } from "@/app/i18n";
import { Mark } from "@/components/brand/Mark";
import { AppView } from "./AppView";

/** A published application by itself: its pages to go through, filter and sort. */
export function PublicAppScreen({ token }: { token: string }) {
  const [title, setTitle] = useState("");
  return (
    <div data-ui="shell" className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <header
        data-ui="topbar"
        className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3"
      >
        <Mark />
        <h1 className="min-w-0 truncate font-medium">{title || "Grafito"}</h1>
      </header>
      <AppView
        docId=""
        title={title}
        token={token}
        canEdit={false}
        onTitle={(name) => {
          setTitle(name);
          document.title = t("{0} · Grafito", { 0: name });
        }}
      />
    </div>
  );
}
