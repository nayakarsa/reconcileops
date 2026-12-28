import type { ActorContext, Role } from "./types.js";

export type Permission =
  | "workspace:manage"
  | "policy:propose"
  | "policy:approve"
  | "financial:read"
  | "ingestion:write"
  | "proposal:submit"
  | "proposal:approve"
  | "audit:read"
  | "integration:manage";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMIN: [
    "workspace:manage",
    "policy:propose",
    "integration:manage",
    "audit:read",
    "financial:read",
  ],
  ANALYST: ["financial:read", "ingestion:write", "proposal:submit", "audit:read"],
  REVIEWER: ["financial:read", "policy:approve", "proposal:approve", "audit:read"],
  VIEWER: ["financial:read", "audit:read"],
  DEVELOPER: ["integration:manage"],
};

export function hasPermission(actor: ActorContext, permission: Permission): boolean {
  // Service accounts can never approve financial state
  if (actor.isServiceAccount && permission === "proposal:approve") {
    return false;
  }
  // Developers cannot read production financial records
  if (
    permission === "financial:read" &&
    actor.environment === "PRODUCTION" &&
    actor.roles.every((r) => r === "DEVELOPER")
  ) {
    return false;
  }
  return actor.roles.some((role) => ROLE_PERMISSIONS[role].includes(permission));
}

export function assertCanApprove(
  actor: ActorContext,
  proposerId: string
): void {
  if (actor.isServiceAccount) {
    throw new Error("FORBIDDEN: Service accounts cannot approve financial proposals");
  }
  if (!hasPermission(actor, "proposal:approve")) {
    throw new Error("FORBIDDEN: Reviewer role is required to approve proposals");
  }
  if (actor.userId === proposerId) {
    throw new Error("FORBIDDEN: Self-approval is prohibited (reviewer must differ from proposer)");
  }
}
