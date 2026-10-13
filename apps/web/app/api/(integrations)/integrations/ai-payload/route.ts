import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../_lib";

export const dynamic = "force-dynamic";
import { getTemplate, previewPayloadFor } from "@mdp/integrations";
import { reportParametersSchema } from "@mdp/shared";

/** What would be sent to the AI provider for a template and parameters (aggregates only). Sends and logs nothing. */
export const POST = route(async (args) => {
  const { user } = await authed(args);
  const body = await parseBody(args.req, z.object({ projectId: idParam, templateId: idParam, parameters: reportParametersSchema, sections: z.array(z.string().min(1).max(100)).max(60).optional() }));
  await requireProject(args.db, user, body.projectId, "report:draft");
  await getTemplate(args.db, user.countryId, body.templateId);
  const p = await previewPayloadFor(args.db, { countryId: user.countryId, projectId: body.projectId, templateId: body.templateId, parameters: body.parameters }, body.sections);
  return json({ provider: p.provider.endpoint, model: p.provider.model, protocol: p.provider.protocol, payload: p.payload, payloadSha256: p.payloadSha256, systemPrompt: p.systemPrompt, sections: p.sections });
});
