import { Link } from "@tanstack/react-router";
import { t } from "@/app/i18n";
import { AccountScreen } from "@/components/account/AccountScreen";
import { AdminScreen } from "@/components/admin/AdminScreen";
import { Mark } from "@/components/brand/Mark";
import { AccountMenu } from "@/components/chrome/ChromeHeader";

/** The whole of a light Hub: the administration and the account, without a desktop or a vault. */
export function LightHub({ account }: { account: boolean }) {
  return (
    <div data-ui="light-hub" className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <header
        data-ui="topbar"
        className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-surface px-3"
      >
        <Link
          to="/"
          aria-label={t("Inicio")}
          className="flex h-11 items-center gap-0.5 rounded-md pr-1 select-none hover:opacity-80"
        >
          <Mark />
          <span className="font-semibold tracking-tight">{t("Grafito")}</span>
          <span className="ml-2 text-sm text-muted">{t("Hub")}</span>
        </Link>
        <AccountMenu />
      </header>
      <main className="min-h-0 flex-1">
        {account ? <AccountScreen /> : <AdminScreen start="federacion" />}
      </main>
    </div>
  );
}
