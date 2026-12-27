import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { SECTION, useSender } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import { projectChat, projectChatLink, projectChatOptions } from "@/server/links.functions";
import type { ChatOption } from "@/server/projects/chat-link";
import { Labeled } from "../parts";
import { Alert } from "./Bits";

const OTHER = "other";

/** The conversation where a project is talked about: one that exists. */
export function ProjectChat({
  projectId,
  locked,
  onChange,
}: {
  projectId: string;
  locked: boolean;
  onChange: () => void;
}) {
  const [link, setLink] = useState<{ linked: boolean; chat: ChatOption | null } | null>(null);
  const [options, setOptions] = useState<ChatOption[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const data = { projectId };
    const [now, all] = await Promise.all([
      projectChat({ data }).catch(() => null),
      projectChatOptions({ data }).catch(() => null),
    ]);
    if (now?.ok) setLink({ linked: now.linked, chat: now.chat });
    if (all?.ok) setOptions(all.options);
    setError(!now?.ok ? failed(now).error : all?.ok ? "" : failed(all).error);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  const { send } = useSender(load);
  const chosen = link?.chat?.id ?? (link?.linked ? OTHER : "");
  const listed =
    link?.chat && !options.some((one) => one.id === link.chat!.id)
      ? [link.chat, ...options]
      : options;
  return (
    <section data-ui="project-chat" className={SECTION}>
      <h2 className="text-base font-semibold">{t("Chat del proyecto")}</h2>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "Un grupo o un canal que ya existe. Quien está en él lo abre desde el proyecto, y una regla puede avisar ahí. Estar en el chat no da acceso al proyecto, ni al revés.",
        )}
      </p>
      <Alert text={error} />
      {!link ? null : locked ? (
        <p className="text-sm">
          {link.chat?.name ?? t(link.linked ? "Una en la que no estás" : "Ninguna")}
        </p>
      ) : (
        <Labeled label={t("Conversación")}>
          <Select
            value={chosen}
            onChange={(value) => {
              if (value === OTHER || value === chosen) return;
              void send("chat", () =>
                projectChatLink({ data: { projectId, conversationId: value || null } }),
              ).then(onChange);
            }}
          >
            <option value="">{t("Ninguna")}</option>
            {chosen === OTHER ? <option value={OTHER}>{t("Una en la que no estás")}</option> : null}
            {listed.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </Select>
        </Labeled>
      )}
    </section>
  );
}
