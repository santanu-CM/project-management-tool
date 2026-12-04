import { UserAvatar, type AvatarPerson } from "./UserAvatar";

const MAX_VISIBLE = 3;

/** ProofHub-style stacked initials with +N overflow. Unassigned = text, not a fake circle. */
export function AssigneeAvatars({
  people,
  unassignedLabel,
  size = "sm",
}: {
  people: AvatarPerson[];
  unassignedLabel: string;
  size?: "sm" | "md";
}) {
  if (people.length === 0) {
    return <span className="text-caption text-neutral-500">{unassignedLabel}</span>;
  }

  const visible = people.slice(0, MAX_VISIBLE);
  const overflow = people.length - visible.length;
  const title = people.map((p) => p.name.trim() || p.userId.slice(0, 8)).join(", ");

  return (
    <span className="inline-flex items-center" title={title}>
      {visible.map((person, index) => (
        <UserAvatar
          key={person.userId}
          person={person}
          size={size}
          className={index > 0 ? "-ml-1.5 border border-white" : ""}
        />
      ))}
      {overflow > 0 ? (
        <span
          className={`inline-flex ${size === "md" ? "h-7 w-7 text-caption" : "h-6 w-6 text-[10px]"} -ml-1.5 items-center justify-center rounded-full border border-white font-medium text-white`}
          style={{ backgroundColor: "#2664e9", zIndex: 0 }}
        >
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}
