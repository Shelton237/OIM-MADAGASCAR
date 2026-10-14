import { json, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam, requireAdminAction } from "../_lib";

export const dynamic = "force-dynamic";
import { listTemplates, getProvider, providerView, isAiEnabled, mailConfigured, pdfServiceUrl } from "@mdp/integrations";


/**
 * Settings the reports screen needs. With projectId: active templates, the provider and model (R-RP-6, no credentials)
 * and whether AI is enabled for the project. Without: administrator view of the same data.
 */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam.optional() }));
  if (q.projectId) await requireProject(args.db, user, q.projectId, "project:read");
  else requireAdminAction(user, "settings:manage");
  const provider = providerView(await getProvider(args.db, user.countryId));
  return json({
    templates: await listTemplates(args.db, user.countryId, { activeOnly: Boolean(q.projectId) }),
    ai: {
      provider: provider.configured ? { endpoint: provider.endpoint, model: provider.model, credentialsSet: provider.credentialsSet } : null,
      ...(q.projectId ? { enabledForProject: await isAiEnabled(args.db, q.projectId) } : {}),
    },
    // What this platform can do with reports: PDF copies (PDF_CONVERTER_URL) and e-mail distribution (SMTP_HOST).
    capabilities: { pdf: Boolean(pdfServiceUrl()), mail: mailConfigured() },
  });
});
