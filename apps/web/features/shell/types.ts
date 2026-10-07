import type { AuthUser } from "@mdp/shared";

/** Signed-in user as handed to the client by the server layouts. Contains no secret. */
export interface ClientUser extends AuthUser {
  email: string;
  name: string;
  locale: string;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
}
