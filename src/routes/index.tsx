import { createFileRoute } from "@tanstack/react-router";
import { parseLaunch } from "@/app/desktop-launch";
import { AccessGate } from "@/components/access/AccessGate";
import { VaultApp } from "@/components/vault/VaultApp";

export const Route = createFileRoute("/")({
  component: Home,
  // What the old full pages (/mail, /account, /admin) ask the desktop to open.
  validateSearch: parseLaunch,
});

function Home() {
  return (
    <AccessGate>
      <VaultApp />
    </AccessGate>
  );
}
