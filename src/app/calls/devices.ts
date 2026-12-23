import { useChoices } from "@/app/calls/choices";
import { switchDevice } from "@/app/calls/session";
import { t } from "@/app/i18n";
import type { ContextItem } from "@/components/ui/ContextMenu";

export const KINDS = [
  { kind: "audioinput", label: "Micrófono", choice: "micId" },
  { kind: "videoinput", label: "Cámara", choice: "cameraId" },
  { kind: "audiooutput", label: "Altavoz", choice: "speakerId" },
] as const;

/** The devices of a kind, to choose one from a menu. */
export async function deviceItems(kinds: readonly MediaDeviceKind[]): Promise<ContextItem[]> {
  const found = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const choices = useChoices.getState();
  return KINDS.filter(({ kind }) => kinds.includes(kind)).flatMap(({ kind, label, choice }) => {
    const all = found.filter((item) => item.kind === kind && item.deviceId);
    const chosen = all.find((item) => item.deviceId === choices[choice]) ?? all[0];
    return all.map((item, index) => ({
      label: `${t(label)}: ${item.label || index + 1}`,
      checked: item === chosen,
      onClick: () => void switchDevice(kind, item.deviceId),
    }));
  });
}
