"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { REPORT_LOCALES, type ReportLocale } from "@mdp/shared";
import { ApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { fetchProjects } from "../api";
import { adminErrorMessage } from "../errors";
import {
  AI_PROTOCOLS,
  effectiveEndpoint,
  fetchAiProvider,
  fetchProjectAi,
  originOf,
  saveAiProvider,
  saveProjectAi,
  TEST_ERRORS,
  testAiProvider,
  type AiProtocol,
  type AiProviderBody,
  type AiProviderTest,
  type AiProviderView,
} from "./ai-api";

const CONTEXT_MAX = 2000;
/** One text per deliverable language for the context, one for the optional style examples. */
type ContextFieldKey = `context.${ReportLocale}` | `examples.${ReportLocale}`;
const CONTEXT_FIELDS: ContextFieldKey[] = [...REPORT_LOCALES.map((l): ContextFieldKey => `context.${l}`), ...REPORT_LOCALES.map((l): ContextFieldKey => `examples.${l}`)];
const NUMBERS = {
  timeoutSeconds: [5, 300],
  maxOutputTokens: [256, 16000],
} as const;

interface ProviderForm {
  protocol: AiProtocol;
  endpoint: string;
  model: string;
  apiVersion: string;
  apiKey: string;
  removeKey: boolean;
  timeoutSeconds: string;
  maxOutputTokens: string;
  temperature: string;
}

function initialForm(view: AiProviderView): ProviderForm {
  if (!view.configured) {
    return { protocol: "openai_chat", endpoint: "", model: "", apiVersion: "", apiKey: "", removeKey: false, timeoutSeconds: "60", maxOutputTokens: "2000", temperature: "0.2" };
  }
  return {
    protocol: view.protocol,
    endpoint: view.endpoint,
    model: view.model,
    apiVersion: view.apiVersion ?? "",
    apiKey: "",
    removeKey: false,
    timeoutSeconds: String(view.timeoutSeconds),
    maxOutputTokens: String(view.maxOutputTokens),
    temperature: String(view.temperature),
  };
}

const sameForm = (a: ProviderForm, b: ProviderForm) => (Object.keys(a) as (keyof ProviderForm)[]).every((k) => a[k] === b[k]);

/** Connection settings of the AI provider of the country (R-RP-6). The key is write-only and bound to the endpoint origin. */
function ProviderCard() {
  const t = useTranslations("adm.ai");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [form, setForm] = useState<ProviderForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiProviderTest | null>(null);

  const current = useQuery({ queryKey: ["admin", "ai-provider"], queryFn: ({ signal }) => fetchAiProvider(signal) });
  useEffect(() => {
    if (current.data && form === null) setForm(initialForm(current.data));
  }, [current.data, form]);

  const save = useMutation({
    mutationFn: (body: AiProviderBody) => saveAiProvider(body),
    onSuccess: async (view) => {
      setError(null);
      setResult(null);
      notify(te("savedLogged"));
      queryClient.setQueryData(["admin", "ai-provider"], view);
      setForm(initialForm(view));
    },
    onError: (e) => setError(e instanceof ApiError && e.code === "credentials_required" ? t("apiKeyRequired") : adminErrorMessage(te, e)),
  });
  const test = useMutation({
    mutationFn: testAiProvider,
    onSuccess: (r) => setResult(r),
    onError: (e) => setResult({ ok: false, latencyMs: 0, model: null, error: "other", message: adminErrorMessage(te, e) }),
  });

  if (current.isPending || (current.data && form === null)) {
    return current.isError ? <ErrorState message={adminErrorMessage(te, current.error)} onRetry={() => current.refetch()} /> : <LoadingState rows={4} />;
  }
  if (current.isError || !form) return <ErrorState message={adminErrorMessage(te, current.error)} onRetry={() => current.refetch()} />;

  const view = current.data;
  const p = form.protocol;
  const set = (patch: Partial<ProviderForm>) => setForm({ ...form, ...patch });
  const dirty = !sameForm(form, initialForm(view));

  const endpoint = effectiveEndpoint(p, form.endpoint);
  const endpointInvalid = endpoint !== "" && !/^https?:\/\/\S+$/i.test(endpoint);
  const endpointMissing = endpoint === "";
  const storedOrigin = view.configured ? originOf(view.endpoint) : null;
  const originChanged = view.configured && view.credentialsSet && storedOrigin !== originOf(endpoint);
  const keyRequired = originChanged && !form.removeKey && form.apiKey.trim() === "";
  const outOfRange = (key: keyof typeof NUMBERS) => {
    const n = Number(form[key]);
    return !Number.isInteger(n) || n < NUMBERS[key][0] || n > NUMBERS[key][1];
  };
  const temperature = Number(form.temperature.replace(",", "."));
  const temperatureInvalid = form.temperature.trim() === "" || !Number.isFinite(temperature) || temperature < 0 || temperature > 1;
  const invalid = endpointInvalid || endpointMissing || !form.model.trim() || keyRequired || outOfRange("timeoutSeconds") || outOfRange("maxOutputTokens") || temperatureInvalid;

  function submit() {
    const f = form as ProviderForm;
    const body: AiProviderBody = {
      protocol: f.protocol,
      model: f.model.trim(),
      timeoutSeconds: Number(f.timeoutSeconds),
      maxOutputTokens: Number(f.maxOutputTokens),
      temperature,
    };
    if (f.endpoint.trim()) body.endpoint = f.endpoint.trim();
    if (f.protocol === "azure_openai") body.apiVersion = f.apiVersion.trim() || null;
    if (f.apiKey.trim()) body.apiKey = f.apiKey.trim();
    else if (f.removeKey) body.apiKey = null;
    save.mutate(body);
  }

  const keyStatus = !view.configured || !view.credentialsSet ? t("apiKeyNone") : view.credentialsHint ? t("apiKeySaved", { last4: view.credentialsHint }) : t("apiKeySavedNoHint");
  const testMessage = (r: AiProviderTest) =>
    r.ok
      ? t("test.ok", { model: r.model ?? "-", latency: r.latencyMs })
      : (TEST_ERRORS as readonly string[]).includes(r.error ?? "")
        ? t(`test.errors.${r.error as (typeof TEST_ERRORS)[number]}`)
        : t("test.errors.other");

  return (
    <form
      className="ui-card"
      aria-labelledby="ai-provider-title"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) submit();
      }}
    >
      <h3 id="ai-provider-title">{t("provider.title")}</h3>
      {!view.configured ? <p className="small">{t("provider.notConfigured")}</p> : null}
      {error ? <FormError>{error}</FormError> : null}
      <SelectField label={t("protocol")} help={t(`protocols.${p}.help`)} value={p} onChange={(e) => set({ protocol: e.target.value as AiProtocol })}>
        {AI_PROTOCOLS.map((k) => (
          <option key={k} value={k}>
            {t(`protocols.${k}.label`)}
          </option>
        ))}
      </SelectField>
      <TextField
        label={t("endpoint")}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={form.endpoint}
        placeholder={t(`protocols.${p}.endpointPlaceholder`)}
        help={t(`protocols.${p}.endpointHelp`)}
        error={endpointInvalid ? t("urlInvalid") : null}
        required={p !== "anthropic"}
        onChange={(e) => set({ endpoint: e.target.value })}
      />
      <TextField
        label={t(`protocols.${p}.modelLabel`)}
        autoComplete="off"
        spellCheck={false}
        value={form.model}
        placeholder={t(`protocols.${p}.modelPlaceholder`)}
        help={t(`protocols.${p}.modelHelp`)}
        required
        onChange={(e) => set({ model: e.target.value })}
      />
      {p === "azure_openai" ? (
        <TextField
          label={t("apiVersion")}
          autoComplete="off"
          spellCheck={false}
          value={form.apiVersion}
          placeholder={t("apiVersionPlaceholder")}
          help={t("apiVersionHelp")}
          onChange={(e) => set({ apiVersion: e.target.value })}
        />
      ) : null}
      <TextField
        label={t("apiKey")}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        value={form.apiKey}
        placeholder={keyStatus}
        help={originChanged ? t("apiKeyOriginHelp") : t("apiKeyHelp")}
        error={keyRequired ? t("apiKeyRequired") : null}
        required={keyRequired}
        disabled={form.removeKey}
        onChange={(e) => set({ apiKey: e.target.value })}
      />
      <p className="tiny">{keyStatus}</p>
      {view.configured && view.credentialsSet ? (
        <CheckField label={t("removeKey")} checked={form.removeKey} onChange={(e) => set({ removeKey: e.target.checked, apiKey: "" })} />
      ) : null}
      <TextField
        label={t("timeout")}
        type="number"
        min={NUMBERS.timeoutSeconds[0]}
        max={NUMBERS.timeoutSeconds[1]}
        value={form.timeoutSeconds}
        error={outOfRange("timeoutSeconds") ? t("range", { min: NUMBERS.timeoutSeconds[0], max: NUMBERS.timeoutSeconds[1] }) : null}
        onChange={(e) => set({ timeoutSeconds: e.target.value })}
      />
      <TextField
        label={t("maxOutputTokens")}
        type="number"
        min={NUMBERS.maxOutputTokens[0]}
        max={NUMBERS.maxOutputTokens[1]}
        value={form.maxOutputTokens}
        help={t("maxOutputTokensHelp")}
        error={outOfRange("maxOutputTokens") ? t("range", { min: NUMBERS.maxOutputTokens[0], max: NUMBERS.maxOutputTokens[1] }) : null}
        onChange={(e) => set({ maxOutputTokens: e.target.value })}
      />
      <TextField
        label={t("temperature")}
        inputMode="decimal"
        value={form.temperature}
        help={t("temperatureHelp")}
        error={temperatureInvalid ? t("range", { min: 0, max: 1 }) : null}
        onChange={(e) => set({ temperature: e.target.value })}
      />
      <div className="rep-toolbar">
        <Button type="submit" variant="primary" disabled={!dirty || invalid || save.isPending} aria-busy={save.isPending}>
          {tc("save")}
        </Button>
        <Button
          onClick={() => {
            setResult(null);
            test.mutate();
          }}
          disabled={!view.configured || dirty || test.isPending}
          aria-busy={test.isPending}
          aria-describedby={view.configured && dirty ? "ai-test-why" : undefined}
        >
          {test.isPending ? t("testing") : t("testButton")}
        </Button>
      </div>
      {view.configured && dirty ? (
        <p id="ai-test-why" className="tiny">
          {t("testNeedsSave")}
        </p>
      ) : null}
      <div role="status" aria-live="polite">
        {result ? (
          <>
            <StatusTag tone={result.ok ? "success" : "danger"}>{testMessage(result)}</StatusTag>
            {!result.ok && result.message ? <p className="tiny">{t("test.detail", { message: result.message })}</p> : null}
          </>
        ) : null}
      </div>
    </form>
  );
}

/** Per-project switch (R-RP-5) and drafting context appended to the system prompt. */
function ProjectCard() {
  const t = useTranslations("adm.ai.project");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [projectId, setProjectId] = useState("");
  const [enabled, setEnabled] = useState<boolean | null>(null);
  // Edited texts by field ("context.fr", "examples.mg"...); absent = unchanged (ADR-0030: three deliverable languages).
  const [texts, setTexts] = useState<Partial<Record<ContextFieldKey, string>>>({});

  const projects = useQuery({ queryKey: ["projects"], queryFn: ({ signal }) => fetchProjects(signal) });
  useEffect(() => {
    const first = projects.data?.items[0];
    if (!projectId && first) setProjectId(first.id);
  }, [projects.data, projectId]);

  const settings = useQuery({
    queryKey: ["admin", "project-ai", projectId],
    queryFn: ({ signal }) => fetchProjectAi(projectId, signal),
    enabled: Boolean(projectId),
  });
  const reset = () => {
    setEnabled(null);
    setTexts({});
  };
  const save = useMutation({
    mutationFn: (body: Parameters<typeof saveProjectAi>[1]) => saveProjectAi(projectId, body),
    onSuccess: async (data) => {
      notify(te("savedLogged"));
      queryClient.setQueryData(["admin", "project-ai", projectId], data);
      reset();
      await queryClient.invalidateQueries({ queryKey: ["reports", "ai", projectId] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (projects.isPending) return <LoadingState rows={3} />;
  if (projects.isError) return <ErrorState message={adminErrorMessage(te, projects.error)} onRetry={() => projects.refetch()} />;

  const data = settings.data;
  const valueEnabled = enabled ?? data?.enabled ?? false;
  const stored = (key: ContextFieldKey): string => {
    const [group, locale] = key.split(".") as ["context" | "examples", ReportLocale];
    return (group === "context" ? data?.context?.[locale] : data?.context?.examples?.[locale]) ?? "";
  };
  const value = (key: ContextFieldKey): string => texts[key] ?? stored(key);
  const contextChanged = CONTEXT_FIELDS.some((key) => texts[key] !== undefined && texts[key] !== stored(key));
  const enabledChanged = enabled !== null && enabled !== (data?.enabled ?? false);
  const tooLong = CONTEXT_FIELDS.some((key) => value(key).length > CONTEXT_MAX);
  const setText = (key: ContextFieldKey) => (v: string) => setTexts((prev) => ({ ...prev, [key]: v }));

  function submit() {
    const body: Parameters<typeof saveProjectAi>[1] = {};
    if (enabledChanged) body.enabled = valueEnabled;
    if (contextChanged) {
      const text = (key: ContextFieldKey) => value(key).trim() || null;
      const examples = { fr: text("examples.fr"), en: text("examples.en"), mg: text("examples.mg") };
      body.context = { fr: text("context.fr"), en: text("context.en"), mg: text("context.mg"), examples: examples.fr || examples.en || examples.mg ? examples : null };
    }
    save.mutate(body);
  }

  return (
    <form
      className="ui-card"
      aria-labelledby="ai-project-title"
      onSubmit={(e) => {
        e.preventDefault();
        if (!tooLong && (enabledChanged || contextChanged)) submit();
      }}
    >
      <h3 id="ai-project-title">{t("title")}</h3>
      {projects.data.items.length === 0 ? (
        <p className="small">{t("noProjects")}</p>
      ) : (
        <>
          <SelectField
            label={t("select")}
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              reset();
            }}
          >
            {projects.data.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
          {settings.isPending ? (
            <LoadingState rows={3} />
          ) : settings.isError ? (
            <ErrorState message={adminErrorMessage(te, settings.error)} onRetry={() => settings.refetch()} />
          ) : (
            <>
              <CheckField label={t("enabled")} checked={valueEnabled} aria-describedby="ai-project-enabled-help" onChange={(e) => setEnabled(e.target.checked)} />
              <p id="ai-project-enabled-help" className="tiny">
                {t("enabledHelp")}
              </p>
              <p className="small">{t("contextHelp")}</p>
              {REPORT_LOCALES.map((l) => (
                <ContextField key={l} id={`ai-context-${l}`} label={t(`context.${l}`)} value={value(`context.${l}`)} onChange={setText(`context.${l}`)} />
              ))}
              <details>
                <summary>{t("examplesTitle")}</summary>
                <p className="small">{t("examplesHelp")}</p>
                {REPORT_LOCALES.map((l) => (
                  <ContextField
                    key={l}
                    id={`ai-examples-${l}`}
                    label={t(`examples.${l}`)}
                    value={value(`examples.${l}`)}
                    placeholder={t("examplesPlaceholder")}
                    onChange={setText(`examples.${l}`)}
                  />
                ))}
              </details>
              <Banner tone="info">{t("privacy")}</Banner>
              <Button type="submit" variant="primary" disabled={tooLong || !(enabledChanged || contextChanged) || save.isPending} aria-busy={save.isPending}>
                {tc("save")}
              </Button>
            </>
          )}
        </>
      )}
    </form>
  );
}

function ContextField({ id, label, value, placeholder, onChange }: { id: string; label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  const t = useTranslations("adm.ai.project");
  const over = value.length > CONTEXT_MAX;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="ui-input val-textarea"
        rows={4}
        value={value}
        placeholder={placeholder ?? t("contextPlaceholder")}
        aria-invalid={over || undefined}
        aria-describedby={`${id}-count`}
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={`${id}-count`} className={over ? "ui-error" : "ui-help"}>
        {t("chars", { count: value.length, max: CONTEXT_MAX })}
      </span>
    </div>
  );
}

/** "Intelligence artificielle (rédaction assistée)": provider of the country and per-project settings (06-administration). */
export function AiSettings() {
  const t = useTranslations("adm.ai");
  return (
    <section className="adm-stack" aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title">{t("title")}</h2>
      <p className="small">{t("intro")}</p>
      <ProviderCard />
      <ProjectCard />
    </section>
  );
}
