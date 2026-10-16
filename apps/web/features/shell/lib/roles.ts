import type { Role } from "@mdp/shared";

/** Translation key (under `adm.role`) for each platform role. */
export const ROLE_LABEL_KEY: Record<Role, "analyst" | "reviewer" | "regionalReviewer" | "manager" | "admin"> = {
  country_analyst: "analyst",
  hq_reviewer: "reviewer",
  regional_reviewer: "regionalReviewer",
  project_manager: "manager",
  administrator: "admin",
};
