/**
 * True on a demonstration instance (DEMO_MODE=true, synthetic data). Read straight from the environment so the sign-in
 * page never fails on an unrelated missing variable; the value is declared and validated in @mdp/shared serverEnvSchema.
 */
export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === "true";
}
