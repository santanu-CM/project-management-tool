import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { clearOrgId, readOrgId, writeOrgId } from "../../lib/sessionStorage";
import { useAuth } from "../auth/AuthContext";
import { listMyOrgs, type Organization } from "./api";

type OrgContextValue = {
  ready: boolean;
  organizations: Organization[];
  orgId: string | null;
  current: Organization | null;
  setOrgId: (orgId: string) => void;
};

const OrgContext = createContext<OrgContextValue | null>(null);

function pickOrgId(organizations: Organization[], stored: string | null): string | null {
  if (stored && organizations.some((org) => org.id === stored)) {
    return stored;
  }
  if (organizations.length === 1) {
    return organizations[0].id;
  }
  return organizations[0]?.id ?? null;
}

export function OrgProvider({ children }: { children: ReactNode }) {
  const { accessToken, user } = useAuth();
  const query = useQuery({
    queryKey: ["orgs", user?.id],
    queryFn: () => listMyOrgs(accessToken!),
    enabled: Boolean(accessToken),
  });
  const organizations = query.data ?? [];
  const [orgId, setOrgIdState] = useState<string | null>(null);

  useEffect(() => {
    if (!query.data) {
      return;
    }
    const next = pickOrgId(query.data, readOrgId());
    setOrgIdState(next);
    if (next) {
      writeOrgId(next);
    } else {
      clearOrgId();
    }
  }, [query.data]);

  const setOrgId = useCallback((next: string) => {
    writeOrgId(next);
    setOrgIdState(next);
  }, []);

  const current = useMemo(
    () => organizations.find((org) => org.id === orgId) ?? null,
    [organizations, orgId],
  );

  const value = useMemo(
    () => ({
      ready: query.isSuccess || query.isError,
      organizations,
      orgId,
      current,
      setOrgId,
    }),
    [query.isSuccess, query.isError, organizations, orgId, current, setOrgId],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgContextValue {
  const ctx = useContext(OrgContext);
  if (!ctx) {
    throw new Error("useOrg must be used within OrgProvider");
  }
  return ctx;
}
