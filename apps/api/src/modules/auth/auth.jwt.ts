import { SignJWT, jwtVerify } from "jose";

export type AccessTokenPayload = {
  sub: string;
  orgId: string | null;
  isPlatformSuperAdmin: boolean;
};

export type SseTicketPayload = {
  sub: string;
  orgId: string;
};

export type JwtSigner = {
  signAccessToken: (payload: AccessTokenPayload) => Promise<string>;
  verifyAccessToken: (token: string) => Promise<AccessTokenPayload>;
  signSseTicket: (payload: SseTicketPayload) => Promise<string>;
  verifySseTicket: (token: string) => Promise<SseTicketPayload>;
};

export function createJwtSigner(
  secret: string,
  expiresIn: string,
  sseExpiresIn = "2m",
): JwtSigner {
  const key = new TextEncoder().encode(secret);

  return {
    async signAccessToken(payload: AccessTokenPayload): Promise<string> {
      return new SignJWT({
        orgId: payload.orgId,
        isPlatformSuperAdmin: payload.isPlatformSuperAdmin,
      })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(payload.sub)
        .setIssuedAt()
        .setExpirationTime(expiresIn)
        .sign(key);
    },

    async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
      const { payload } = await jwtVerify(token, key);
      const sub = payload.sub;
      if (!sub) {
        throw new Error("JWT_MISSING_SUB");
      }
      if (payload.typ === "sse") {
        throw new Error("JWT_WRONG_TYP");
      }
      return {
        sub,
        orgId: typeof payload.orgId === "string" ? payload.orgId : null,
        isPlatformSuperAdmin: payload.isPlatformSuperAdmin === true,
      };
    },

    async signSseTicket(payload: SseTicketPayload): Promise<string> {
      return new SignJWT({
        typ: "sse",
        orgId: payload.orgId,
      })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(payload.sub)
        .setIssuedAt()
        .setExpirationTime(sseExpiresIn)
        .sign(key);
    },

    async verifySseTicket(token: string): Promise<SseTicketPayload> {
      const { payload } = await jwtVerify(token, key);
      const sub = payload.sub;
      const orgId = payload.orgId;
      if (!sub || payload.typ !== "sse" || typeof orgId !== "string" || orgId === "") {
        throw new Error("JWT_SSE_INVALID");
      }
      return { sub, orgId };
    },
  };
}
