import { useRouteContext } from "@tanstack/react-router";

/** Whether this is a light Hub (domain/federation/light.ts): without documents nor desktop. */
export const useLightHub = (): boolean => useRouteContext({ from: "__root__" }).light;
