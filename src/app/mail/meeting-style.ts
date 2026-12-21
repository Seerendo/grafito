/** How a meeting looks by this account's answer (Agenda and invitation cards). */

export type Answer = "ACCEPTED" | "TENTATIVE" | "DECLINED";

export const ANSWER_LABEL: Record<string, string> = {
  ACCEPTED: "Aceptada",
  TENTATIVE: "Quizás",
  DECLINED: "Rechazada",
  "NEEDS-ACTION": "Sin responder",
};

/** Colors of a guest's answer in lists (dots and badges). */
export const ANSWER_TONE: Record<string, string> = {
  ACCEPTED: "#16a34a",
  TENTATIVE: "#d97706",
  DECLINED: "#dc2626",
  "NEEDS-ACTION": "#6b7280",
};
