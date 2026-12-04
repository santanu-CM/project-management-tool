import { initials } from "./order";

/** Explicit avatar fill requested for assignee/author chips (not brand token #185ae8). */
export const AVATAR_BG = "#2664e9";

export type AvatarPerson = {
  userId: string;
  name: string;
};

export function UserAvatar({
  person,
  size = "sm",
  className,
}: {
  person: AvatarPerson;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const dim =
    size === "lg"
      ? "h-9 w-9 text-caption"
      : size === "md"
        ? "h-7 w-7 text-caption"
        : "h-6 w-6 text-[10px] leading-none";
  const label = person.name.trim() || person.userId.slice(0, 8);
  const glyph = person.name.trim()
    ? initials(person.name)
    : (person.userId.replace(/-/g, "").slice(0, 2).toUpperCase() || "?");
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-medium text-white ${dim} ${className ?? ""}`}
      style={{ backgroundColor: AVATAR_BG }}
      title={label}
    >
      {glyph}
    </span>
  );
}

/** Resolve assignee IDs against the org members map; never drop unknown IDs. */
export function resolveAvatarPeople(
  userIds: string[],
  membersById: Map<string, { userId: string; name: string }>,
): AvatarPerson[] {
  return userIds.map((userId) => {
    const member = membersById.get(userId);
    if (member) {
      return { userId: member.userId, name: member.name };
    }
    return { userId, name: "" };
  });
}
