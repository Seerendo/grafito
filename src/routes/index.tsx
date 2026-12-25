import { createFileRoute } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";
import { useLightHub } from "@/app/light-hub";
import { AccessGate } from "@/components/access/AccessGate";
import { LightHub } from "@/components/admin/federation/LightHub";
import { VaultApp } from "@/components/vault/VaultApp";

export const Route = createFileRoute("/")({
  component: Home,
  // What the old full pages (/mail, /account, /admin) ask the desktop to open.
  validateSearch: parseLaunch,
});

function Home() {
  const light = useLightHub();
  const { open } = Route.useSearch();
  return (
    <AccessGate>{light ? <LightHub account={open === "account"} /> : <VaultApp />}</AccessGate>
  );
}
