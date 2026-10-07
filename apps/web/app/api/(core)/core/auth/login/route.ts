import { getServerEnv, loginInputSchema } from "@mdp/shared";
import { clientIp, json, parseBody, route, sessionCookie } from "@mdp/db/http";
import { login, sessionUserView } from "@mdp/db";

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, requestId }) => {
  const input = await parseBody(req, loginInputSchema);
  const env = getServerEnv();
  const result = await login(
    db,
    input,
    { rateLimitMax: env.LOGIN_RATE_LIMIT_MAX, rateLimitWindowSeconds: env.LOGIN_RATE_LIMIT_WINDOW_SECONDS },
    { ip: clientIp(req), userAgent: req.headers.get("user-agent"), requestId },
  );
  return json(
    {
      user: sessionUserView(result.user),
      mustChangePassword: result.mustChangePassword,
      mfaRequired: result.mfaRequired,
      expiresAt: result.expiresAt,
    },
    { headers: { "set-cookie": sessionCookie(result.token, result.expiresAt) } },
  );
});
