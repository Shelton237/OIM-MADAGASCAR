import type { ClientUser } from "@/features/shell/types";

export const ADMIN: ClientUser = {
  id: "11111111-1111-4111-8111-111111111111",
  countryId: "c0000000-0000-4000-8000-000000000001",
  status: "active",
  email: "admin@example.org",
  name: "Alice Admin",
  locale: "fr",
  mustChangePassword: false,
  mfaEnabled: false,
  memberships: [{ projectId: null, role: "administrator" }],
};

export const ANALYST: ClientUser = {
  ...ADMIN,
  id: "22222222-2222-4222-8222-222222222222",
  email: "analyst@example.org",
  name: "Bob Analyst",
  memberships: [{ projectId: "p0000000-0000-4000-8000-000000000001", role: "country_analyst" }],
};
