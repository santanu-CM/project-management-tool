import { EventName, EVENT_STREAM, type InviteCreatedV1 } from "@codersmind/event-contract";

type RedisStreamClient = {
  xAdd: (
    key: string,
    id: string,
    message: Record<string, string>,
  ) => Promise<string>;
};

export type InviteCreatedInput = {
  inviteId: string;
  orgId: string;
  orgName: string;
  email: string;
  inviteeName?: string;
  role: string;
  inviteToken: string;
  expiresAt: Date;
  invitedByUserId: string;
  occurredAt: Date;
};

export type OrgEventPublisher = {
  inviteCreated: (input: InviteCreatedInput) => Promise<void>;
};

export const noopOrgEventPublisher: OrgEventPublisher = {
  async inviteCreated(): Promise<void> {
    // Used in unit tests. Production uses Redis streams.
  },
};

export function buildInviteCreatedEvent(input: InviteCreatedInput): InviteCreatedV1 {
  return {
    name: EventName.inviteCreated,
    version: 1,
    occurredAt: input.occurredAt.toISOString(),
    payload: {
      inviteId: input.inviteId,
      orgId: input.orgId,
      orgName: input.orgName,
      email: input.email,
      inviteeName: input.inviteeName,
      role: input.role,
      inviteToken: input.inviteToken,
      expiresAt: input.expiresAt.toISOString(),
      invitedByUserId: input.invitedByUserId,
    },
  };
}

export function createRedisOrgEventPublisher(
  redis: RedisStreamClient,
  streamKey: string = EVENT_STREAM,
): OrgEventPublisher {
  return {
    async inviteCreated(input: InviteCreatedInput): Promise<void> {
      await redis.xAdd(streamKey, "*", {
        data: JSON.stringify(buildInviteCreatedEvent(input)),
      });
    },
  };
}
