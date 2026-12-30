import { HeartPulse } from "lucide-react";

export function Empty({ text }: { text: string }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line p-10 text-center">
      <HeartPulse aria-hidden="true" className="size-9 text-faint" />
      <p className="max-w-md text-sm text-muted">{text}</p>
    </div>
  );
}
