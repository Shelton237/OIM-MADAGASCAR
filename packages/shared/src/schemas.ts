import { z } from "zod";
import { PROJECT_ROLES, ROLES, USER_STATUSES } from "./roles";
import { authPolicySchema } from "./password";

export const uuidSchema = z.uuid();
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());
export const roleSchema = z.enum(ROLES);
export const projectRoleSchema = z.enum(PROJECT_ROLES);
export const userStatusSchema = z.enum(USER_STATUSES);
export const localeSchema = z.enum(["fr", "en"]);

export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
});

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(1).max(256),
});

export const createUserInputSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1).max(200),
  countryId: uuidSchema.optional(),
  locale: localeSchema.default("fr"),
  /** When omitted the server generates a one-time password, returned once in the response. */
  password: z.string().min(1).max(256).optional(),
  mustChangePassword: z.boolean().default(true),
});

export const updateUserInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: emailSchema,
    locale: localeSchema,
    countryId: uuidSchema,
    status: userStatusSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export const listUsersQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: userStatusSchema.optional(),
  projectId: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const grantMembershipInputSchema = z
  .object({
    role: roleSchema,
    /** Required for project roles, must be omitted for the administrator role. */
    projectId: uuidSchema.nullable().optional(),
  })
  .refine((v) => (v.role === "administrator") === (v.projectId == null), {
    message: "projectId is required for project roles and forbidden for administrator",
    path: ["projectId"],
  });

export const resetPasswordInputSchema = z.object({
  /** Optional explicit password; otherwise generated and returned once. */
  password: z.string().min(1).max(256).optional(),
  mustChangePassword: z.boolean().default(true),
});

export const auditQuerySchema = z.object({
  projectId: uuidSchema.optional(),
  actorId: uuidSchema.optional(),
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(100).optional(),
  action: z.string().max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  format: z.enum(["json", "csv"]).default("json"),
});

export const updateAuthPolicyInputSchema = authPolicySchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field is required" });

export const createProjectInputSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]*$/),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  countryId: uuidSchema.optional(),
});

export type LoginInput = z.infer<typeof loginInputSchema>;
export type CreateUserInput = z.infer<typeof createUserInputSchema>;
export type UpdateUserInput = z.infer<typeof updateUserInputSchema>;
export type GrantMembershipInput = z.infer<typeof grantMembershipInputSchema>;
export type CreateProjectInput = z.infer<typeof createProjectInputSchema>;
