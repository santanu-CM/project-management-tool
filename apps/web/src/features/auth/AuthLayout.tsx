import type { InputHTMLAttributes, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import logo from "../../assets/logo.svg";

export function AuthLayout({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("common");

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-6 py-12">
      <div className="w-full max-w-md">
        <img src={logo} alt={t("appName")} className="mb-8 h-10 w-auto" />
        <h1 className="text-heading font-semibold text-neutral-900">{title}</h1>
        {intro ? <p className="mt-2 text-body text-neutral-700">{intro}</p> : null}
        <div className="mt-8 border border-neutral-200 bg-white p-8">{children}</div>
      </div>
    </div>
  );
}

export function FieldError({ message }: { message?: string }) {
  if (!message) {
    return null;
  }
  return <p className="mt-1 text-caption text-danger">{message}</p>;
}

export function FormAlert({
  tone,
  children,
}: {
  tone: "danger" | "success";
  children: ReactNode;
}) {
  const styles =
    tone === "danger" ? "bg-danger-bg text-danger" : "bg-success-bg text-success";
  return <div role="alert" className={`mb-4 px-3 py-2 text-caption ${styles}`}>{children}</div>;
}

export function TextField({
  id,
  label,
  type = "text",
  autoComplete,
  error,
  ...inputProps
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-label font-medium text-neutral-700">
        {label}
      </label>
      <input
        id={id}
        type={type}
        autoComplete={autoComplete}
        className="field w-full px-3 py-2"
        {...inputProps}
      />
      <FieldError message={error} />
    </div>
  );
}

export function PrimaryButton({
  children,
  disabled,
}: {
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="submit"
      disabled={disabled}
      className="btn-primary w-full px-4 py-2.5 text-body"
    >
      {children}
    </button>
  );
}
