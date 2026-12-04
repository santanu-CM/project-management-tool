export function seedPassword(): string {
  const value = process.env.SEED_PASSWORD;
  if (!value) throw new Error("Set SEED_PASSWORD in apps/api/.env");
  return value;
}
