import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { requestPasswordReset } from "./api";
import { AuthLayout, FormAlert, PrimaryButton, TextField } from "./AuthLayout";
import { apiErrorMessage, fieldMessage } from "./formErrors";
import { forgotPasswordSchema, type ForgotPasswordValues } from "./schemas";

export function ForgotPasswordPage() {
  const { t } = useTranslation("auth");
  const { t: tc } = useTranslation("common");
  const form = useForm<ForgotPasswordValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });
  const mutation = useMutation({
    mutationFn: (values: ForgotPasswordValues) => requestPasswordReset(values.email),
  });

  return (
    <AuthLayout title={t("forgotTitle")} intro={t("forgotIntro")}>
      {mutation.isError ? <FormAlert tone="danger">{apiErrorMessage(tc, mutation.error)}</FormAlert> : null}
      {mutation.isSuccess ? <FormAlert tone="success">{t("forgotSuccess")}</FormAlert> : null}
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <TextField
          id="email"
          label={t("emailLabel")}
          type="email"
          autoComplete="email"
          error={fieldMessage(t, form.formState.errors.email?.message)}
          {...form.register("email")}
        />
        <PrimaryButton disabled={mutation.isPending}>{t("forgotSubmit")}</PrimaryButton>
      </form>
      <p className="mt-4 text-body">
        <Link to="/login" className="text-brand-500 hover:text-brand-600">
          {t("backToSignIn")}
        </Link>
      </p>
    </AuthLayout>
  );
}
