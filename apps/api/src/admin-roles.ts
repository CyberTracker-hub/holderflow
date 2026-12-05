import type { AdminRole } from "@holderflow/config";
import type { FastifyRequest } from "fastify";
import type { ApiDeps } from "./deps";
import { HttpError, requireSession } from "./http";

const RANK: Record<AdminRole, number> = { VIEWER: 1, OPERATOR: 2, OWNER: 3 };

/** Role from the environment allowlist or the AdministrativeRole table (the higher of the two). */
export async function getAdminRole(deps: ApiDeps, wallet: string): Promise<AdminRole | null> {
  const fromEnv = deps.adminWallets.get(wallet) ?? null;
  const row = await deps.ctx.db.administrativeRole.findUnique({ where: { wallet } });
  const fromDb = row && !row.revokedAt ? (row.role as AdminRole) : null;
  if (fromEnv && fromDb) return RANK[fromEnv] >= RANK[fromDb] ? fromEnv : fromDb;
  return fromEnv ?? fromDb;
}

export async function requireAdmin(deps: ApiDeps, request: FastifyRequest, minimum: AdminRole): Promise<{ wallet: string; role: AdminRole }> {
  const session = requireSession(deps, request, "admin");
  const role = await getAdminRole(deps, session.sub);
  if (!role || RANK[role] < RANK[minimum]) throw new HttpError(403, "FORBIDDEN", `This action requires the ${minimum} role.`);
  return { wallet: session.sub, role };
}
