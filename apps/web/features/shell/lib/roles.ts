import type { Role } from "@mdp/shared";

/** Translation key (under `adm.role`) for each platform role. */
export const ROLE_LABEL_KEY: Record<Role, "analyst" | "reviewer" | "manager" | "admin"> = {
  country_analyst: "analyst",
  hq_reviewer: "reviewer",
  project_manager: "manager",
  administrator: "admin",
};
