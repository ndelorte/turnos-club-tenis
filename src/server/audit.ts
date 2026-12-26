import type { DbLike } from "./db";

export async function audit(
  tx: DbLike,
  userId: string,
  action: string,
  entity: string,
  entityId: string,
  data?: unknown,
) {
  await tx.auditLog.create({
    data: {
      userId,
      action,
      entity,
      entityId,
      data: data === undefined ? null : JSON.stringify(data),
    },
  });
}
