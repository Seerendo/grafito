import { useEffect, useState } from "react";
import { useChoices } from "@/app/calls/choices";
import { canCapture, switchDevice } from "@/app/calls/session";
import { t } from "@/app/i18n";
import { Select } from "@/components/ui/Select";

const KINDS = [
  { kind: "audioinput", label: "Micrófono", choice: "micId" },
  { kind: "videoinput", label: "Cámara", choice: "cameraId" },
  { kind: "audiooutput", label: "Altavoz", choice: "speakerId" },
] as const;

/** Which microphone, camera and speaker. Browsers name them once they gave permission. */
export function Devices({ asked }: { asked?: unknown }) {
  const choices = useChoices();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    if (!canCapture()) return;
    let alive = true;
    const read = () =>
      void navigator.mediaDevices
        .enumerateDevices()
        .then((found) => alive && setDevices(found.filter((item) => item.deviceId)))
        .catch(() => undefined);
    read();
    navigator.mediaDevices.addEventListener("devicechange", read);
    return () => {
      alive = false;
      navigator.mediaDevices.removeEventListener("devicechange", read);
    };
  }, [asked]);
  return (
    <div data-ui="call-devices" className="grid gap-3">
      {KINDS.map(({ kind, label, choice }) => {
        const found = devices.filter((item) => item.kind === kind);
        if (!found.length) return null;
        const chosen = choices[choice];
        return (
          <label key={kind} className="grid gap-1 text-sm">
            <span className="text-muted">{t(label)}</span>
            <Select
              label={t(label)}
              value={found.some((item) => item.deviceId === chosen) ? chosen! : found[0]!.deviceId}
              onChange={(id) => void switchDevice(kind, id)}
            >
              {found.map((item, index) => (
                <option key={item.deviceId} value={item.deviceId}>
                  {item.label || `${t(label)} ${index + 1}`}
                </option>
              ))}
            </Select>
          </label>
        );
      })}
    </div>
  );
}
