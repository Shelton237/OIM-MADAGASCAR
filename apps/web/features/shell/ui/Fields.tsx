import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

interface FieldShellProps {
  label: string;
  help?: string;
  error?: string | null;
}

/** Text input with label, help text and an error linked through aria-describedby (WCAG 3.3.1, 1.3.1). */
export function TextField({ label, help, error, id, ...input }: FieldShellProps & InputHTMLAttributes<HTMLInputElement>) {
  const generated = useId();
  const inputId = id ?? generated;
  const helpId = `${inputId}-help`;
  const errorId = `${inputId}-error`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        className="ui-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...input}
      />
      {help ? (
        <span id={helpId} className="ui-help">
          {help}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} className="ui-error">
          <span aria-hidden="true">!</span>
          <span>{error}</span>
        </span>
      ) : null}
    </div>
  );
}

export function SelectField({
  label,
  help,
  error,
  id,
  children,
  ...select
}: FieldShellProps & SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  const generated = useId();
  const selectId = id ?? generated;
  const errorId = `${selectId}-error`;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={selectId}>
        {label}
      </label>
      <select
        id={selectId}
        className="ui-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        {...select}
      >
        {children}
      </select>
      {help ? <span className="ui-help">{help}</span> : null}
      {error ? (
        <span id={errorId} className="ui-error">
          <span aria-hidden="true">!</span>
          <span>{error}</span>
        </span>
      ) : null}
    </div>
  );
}

export function CheckField({ label, ...input }: { label: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <label className="ui-check">
      <input type="checkbox" {...input} />
      <span>{label}</span>
    </label>
  );
}

/** Form-level error, announced to assistive technology. */
export function FormError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="ui-error ui-form-error">
      <span aria-hidden="true">!</span>
      <span>{children}</span>
    </p>
  );
}
