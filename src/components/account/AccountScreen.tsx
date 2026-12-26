import {
  Bot,
  Braces,
  Inbox,
  KeyRound,
  Mail,
  Palette,
  SlidersHorizontal,
  UserRound,
} from "lucide-react";
import { useEffect, useState } from "react";
import { setAccountProfile } from "@/app/account-profile";
import { useWindowView } from "@/app/window-context";
import { useLightHub } from "@/app/light-hub";
import { useMailAvailable } from "@/app/mail/available";
import { usePermissions } from "@/app/permissions";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { SettingsNav, type SettingsItem } from "@/components/chrome/SettingsNav";
import { OptionGrid } from "@/components/ui/OptionGrid";
import { PERMISSION } from "@/domain/permissions";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { accountState } from "@/server/session.functions";
import { AgentKeys } from "./AgentKeys";
import { ApiTokens } from "./ApiTokens";
import { AppearanceForm } from "./AppearanceForm";
import { PasswordForm } from "./PasswordForm";
import { PreferencesForm } from "./PreferencesForm";
import { MailAccounts } from "@/components/mail/MailAccounts";
import { MailForm } from "./MailForm";
import { PersonalData } from "./PersonalData";
import { ProfileForm } from "./ProfileForm";
import { SecondFactor } from "./SecondFactor";
import { SharedOutside, Travels } from "./Travels";
import { t } from "@/app/i18n";

/**
 * The account, in its window. Its sections use the administration layout: collapsible desktop navigation and mobile
 * cards with back navigation.
 */

type Section =
  "profile" | "email" | "mailboxes" | "preferences" | "appearance" | "password" | "api" | "agents";

type Profile = Awaited<ReturnType<typeof accountState>>;

const SECTIONS: SettingsItem<Section>[] = [
  { id: "profile", label: "Datos de la cuenta", icon: UserRound },
  { id: "email", label: "Correo", icon: Mail },
  { id: "mailboxes", label: "Cuentas de correo", icon: Inbox },
  { id: "preferences", label: "Preferencias de usuario", icon: SlidersHorizontal },
  { id: "appearance", label: "Apariencia", icon: Palette },
  { id: "password", label: "Contraseña", icon: KeyRound },
  { id: "api", label: "API", icon: Braces },
  { id: "agents", label: "Asistentes (MCP)", icon: Bot },
];

export function AccountScreen() {
  const { user, isPending } = useCurrentUserState();
  const can = usePermissions();
  const mail = useMailAvailable();
  const light = useLightHub();
  // The section lives in the window, so a reload or a link (/account?section=…) opens it.
  const [place, setPlace] = useWindowView("account");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const section = SECTIONS.some((item) => item.id === place?.section)
    ? (place!.section as Section)
    : null;
  const setSection = (next: Section | null) => setPlace({ kind: "account", section: next });

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void accountState()
      .then((next) => {
        if (cancelled) return;
        setProfile(next);
        setAccountProfile({
          userId: user.id,
          displayName: next.displayName,
          contactEmail: next.contactEmail,
          loginName: next.loginName,
          isAdmin: next.isAdmin,
          canAdmin: next.canAdmin,
        });
      })
      .catch(() => {
        if (!cancelled) setError(t("No se pudo leer la cuenta."));
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  if (isPending || (user && !profile && !error)) {
    return (
      <WindowScreen>
        <p className="grid flex-1 place-items-center text-sm text-muted">{t("Cargando…")}</p>
      </WindowScreen>
    );
  }
  if (!user) return <RedirectToSignIn />;
  if (error || !profile) {
    return (
      <WindowScreen>
        <p className="grid flex-1 place-items-center text-sm text-danger">{t(error)}</p>
      </WindowScreen>
    );
  }

  const items = SECTIONS.filter(
    (item) =>
      (item.id !== "api" || (can(PERMISSION.apiUse) && !light)) &&
      (item.id !== "mailboxes" || mail) &&
      (item.id !== "agents" || profile.agents) &&
      // Their password is at their instance, and their address is not known here.
      !(profile.guest && (item.id === "password" || item.id === "email")),
  );
  const current = items.find((item) => item.id === section) ?? null;

  return (
    <WindowScreen>
      <div data-ui="panes" className="flex min-h-0 flex-1">
        <SettingsNav
          title={t("Cuenta")}
          allLabel={t("Todas")}
          items={items}
          active={current?.id ?? null}
          onSelect={setSection}
          footer={profile.loginName}
        />
        {/* The floating panel clips its edges (overflow hidden); the content scrolls inside it. */}
        <div data-ui="workspace" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div data-ui="account-content" className="min-h-0 flex-1 overflow-y-auto">
            <div className="grafito-in w-full px-4 py-6 @2xl:px-8">
              {current ? (
                <button
                  type="button"
                  onClick={() => setSection(null)}
                  className="mb-3 text-sm text-accent @3xl:hidden"
                >
                  {t("Atrás")}
                </button>
              ) : null}
              <h1 className="font-serif text-3xl tracking-tight">
                {current ? t(current.label) : t("Cuenta")}
              </h1>
              <div className="mt-6">
                {!current ? <OptionGrid items={items} onPick={setSection} /> : null}
                {current?.id === "profile" ? (
                  <>
                    {profile.guest ? (
                      <p className="text-sm">{profile.displayName}</p>
                    ) : (
                      <ProfileForm
                        userId={user.id}
                        initial={{ name: profile.displayName }}
                        identity={{
                          loginName: profile.loginName,
                          isAdmin: profile.isAdmin,
                          canAdmin: profile.canAdmin,
                        }}
                      />
                    )}
                    {light ? <SharedOutside /> : null}
                    <Travels />
                    <PersonalData />
                  </>
                ) : null}
                {current?.id === "email" ? <MailForm /> : null}
                {current?.id === "mailboxes" ? <MailAccounts /> : null}
                {current?.id === "preferences" ? <PreferencesForm /> : null}
                {current?.id === "appearance" ? <AppearanceForm /> : null}
                {current?.id === "password" ? (
                  <>
                    <PasswordForm />
                    {profile.localPassword ? <SecondFactor /> : null}
                  </>
                ) : null}
                {current?.id === "api" ? <ApiTokens /> : null}
                {current?.id === "agents" ? <AgentKeys /> : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </WindowScreen>
  );
}
