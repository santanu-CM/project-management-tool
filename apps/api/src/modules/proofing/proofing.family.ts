/** Version-family helpers (Task Files proofing). */

export type VersionFamilyRow = {
  id: string;
  proofRootId: string | null;
  version: number;
};

export function proofFamilyRootId(row: VersionFamilyRow): string {
  return row.proofRootId ?? row.id;
}

export function pickLatestVersion<T extends VersionFamilyRow>(rows: T[]): T | null {
  if (rows.length === 0) return null;
  return rows.reduce((best, row) => (row.version > best.version ? row : best));
}
