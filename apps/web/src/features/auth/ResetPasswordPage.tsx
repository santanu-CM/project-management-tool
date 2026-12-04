import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { confirmPasswordReset } from "./api";
import { AuthLayout, FormAlert, PrimaryButton, TextField } from "./AuthLayout";
import { apiErrorMessage, fieldMessage } from "./formErrors";
import { resetPasswordSchema, type ResetPasswordValues } from "./schemas";

export function ResetPasswordPage() {
  const { t } = useTranslation("auth");
  const { t: tc } = useTranslation("common");
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });
  const mutation = useMutation({
    mutationFn: (values: ResetPasswordValues) =>
      confirmPasswordReset({ token, password: values.password }),
  });

  return (
    <AuthLayout title={t("resetTitle")}>
      {!token ? <FormAlert tone="danger">{t("resetMissingToken")}</FormAlert> : null}
      {mutation.isError ? <FormAlert tone="danger">{apiErrorMessage(tc, mutation.error)}</FormAlert> : null}
      {mutation.isSuccess ? <FormAlert tone="success">{t("resetSuccess")}</FormAlert> : null}
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <TextField
          id="password"
          label={t("newPasswordLabel")}
          type="password"
          autoComplete="new-password"
          error={fieldMessage(t, form.formState.errors.password?.message)}
          {...form.register("password")}
        />
        <TextField
          id="confirmPassword"
          label={t("confirmPasswordLabel")}
          type="password"
          autoComplete="new-password"
          error={fieldMessage(t, form.formState.errors.confirmPassword?.message)}
          {...form.register("confirmPassword")}
        />
        <PrimaryButton disabled={mutation.isPending || !token || mutation.isSuccess}>
          {t("resetSubmit")}
        </PrimaryButton>
      </form>
      <p className="mt-4 text-body">
        <Link to="/login" className="text-brand-500 hover:text-brand-600">
          {t("backToSignIn")}
        </Link>
      </p>
    </AuthLayout>
  );
}
