import { initials } from "@/app/account-profile";

/** Always the same color for the same person. */
function hue(id: string): number {
  let value = 0;
  for (let index = 0; index < id.length; index += 1)
    value = (value * 31 + id.charCodeAt(index)) >>> 0;
  return value % 360;
}

/** A person as a square with their initials. What is beside it says the name. */
export function Avatar({
  id,
  name,
  className = "size-9 text-xs",
}: {
  id: string;
  name: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-md font-semibold text-white select-none ${className}`}
      style={{ backgroundColor: `hsl(${hue(id)} 42% 36%)` }}
    >
      {initials(name)}
    </span>
  );
}
