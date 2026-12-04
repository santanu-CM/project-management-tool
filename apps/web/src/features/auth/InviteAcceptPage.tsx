import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { browserTimeZone } from "../../lib/timezone";
import { acceptInvite } from "./api";
import { AuthLayout, FormAlert, PrimaryButton, TextField } from "./AuthLayout";
import { apiErrorMessage, fieldMessage } from "./formErrors";
import { inviteAcceptSchema, type InviteAcceptValues } from "./schemas";

export function InviteAcceptPage() {
  const { t } = useTranslation("auth");
  const { t: tc } = useTranslation("common");
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const form = useForm<InviteAcceptValues>({
    resolver: zodResolver(inviteAcceptSchema),
    defaultValues: { name: "", password: "", confirmPassword: "" },
  });
  const mutation = useMutation({
    mutationFn: (values: InviteAcceptValues) =>
      // New accounts start in the device's time zone instead of UTC.
      acceptInvite({
        token,
        name: values.name,
        password: values.password,
        timezone: browserTimeZone(),
      }),
  });

  return (
    <AuthLayout title={t("inviteTitle")} intro={t("inviteIntro")}>
      {!token ? <FormAlert tone="danger">{t("inviteMissingToken")}</FormAlert> : null}
      {mutation.isError ? <FormAlert tone="danger">{apiErrorMessage(tc, mutation.error)}</FormAlert> : null}
      {mutation.isSuccess ? <FormAlert tone="success">{t("inviteSuccess")}</FormAlert> : null}
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        <TextField
          id="name"
          label={t("nameLabel")}
          autoComplete="name"
          error={fieldMessage(t, form.formState.errors.name?.message)}
          {...form.register("name")}
        />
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
          {t("inviteSubmit")}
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
