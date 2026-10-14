"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation } from "@tanstack/react-query";
import { emailSchema } from "@mdp/shared";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { createUser, updateUser, type UserRecord } from "../api";
import { adminErrorMessage } from "../errors";
import { UnclaimedIssues, useFieldErrors } from "../field-errors";
import { ApiError } from "@/features/shell/lib/api";

/** Body fields shown next to a control; other server issues are listed under the form error. */
const USER_FIELDS = ["name", "email", "locale", "password"] as const;

export interface UserFormDialogProps {
  /** Existing user to edit; omit to create. */
  user?: UserRecord;
  onClose: () => void;
  /** Called after a successful save; for a creation, the one-time password (if generated) is passed along. */
  onSaved: (result: { user: UserRecord; generatedPassword?: string; created: boolean }) => void;
}

export function UserFormDialog({ user, onClose, onSaved }: UserFormDialogProps) {
  const t = useTranslations("adm.users.form");
  const te = useTranslations("adm.errors");
  const tf = useTranslations("adm.fieldErrors");
  const tc = useTranslations("common");
  const editing = Boolean(user);

  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [locale, setLocale] = useState<"fr" | "en">(user?.locale ?? "fr");
  const [password, setPassword] = useState("");
  const [mustChange, setMustChange] = useState(true);
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const server = useFieldErrors();

  const mutation = useMutation({
    mutationFn: async () => {
      if (user) {
        const patch: Parameters<typeof updateUser>[1] = {};
        if (name.trim() !== user.name) patch.name = name.trim();
        if (email.trim().toLowerCase() !== user.email) patch.email = email.trim();
        if (locale !== user.locale) patch.locale = locale;
        return { user: await updateUser(user.id, patch), created: false as const };
      }
      const result = await createUser({
        name: name.trim(),
        email: email.trim(),
        locale,
        mustChangePassword: mustChange,
        ...(password ? { password } : {}),
      });
      return { ...result, created: true as const };
    },
    onSuccess: (result) => onSaved(result as { user: UserRecord; generatedPassword?: string; created: boolean }),
    onError: (error) => {
      const fields = server.capture(error);
      if (error instanceof ApiError && error.code === "conflict") setErrors({ email: te("emailTaken") });
      else if (error instanceof ApiError && error.code === "weak_password") setFormError(te("weak_password"));
      else if (Object.keys(fields).length > 0) setFormError(tf("fix"));
      else setFormError(adminErrorMessage(te, error));
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    server.clear();
    const next: typeof errors = {};
    if (!name.trim()) next.name = t("errors.nameRequired");
    if (!emailSchema.safeParse(email).success) next.email = t("errors.emailInvalid");
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    if (user && name.trim() === user.name && email.trim().toLowerCase() === user.email && locale === user.locale) {
      onClose();
      return;
    }
    mutation.mutate();
  }

  return (
    <Dialog title={editing ? t("editTitle") : t("createTitle")} onClose={onClose} hideClose>
      <form onSubmit={onSubmit} noValidate>
        {formError ? <FormError>{formError}</FormError> : null}
        <UnclaimedIssues issues={server.issues} claimed={USER_FIELDS} />
        <TextField
          label={t("name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name ?? server.fieldError("name")}
          autoComplete="off"
          data-autofocus
          required
        />
        <TextField
          label={t("email")}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email ?? server.fieldError("email")}
          autoComplete="off"
          required
        />
        <SelectField label={t("locale")} value={locale} error={server.fieldError("locale")} onChange={(e) => setLocale(e.target.value as "fr" | "en")}>
          <option value="fr">Français</option>
          <option value="en">English</option>
        </SelectField>
        {editing ? null : (
          <>
            <TextField
              label={t("password")}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              help={t("passwordHelp")}
              error={server.fieldError("password")}
              autoComplete="new-password"
            />
            <CheckField label={t("mustChange")} checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
          </>
        )}
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={mutation.isPending}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={mutation.isPending} aria-busy={mutation.isPending}>
            {editing ? tc("save") : t("create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
