import { z } from "zod/v4";
import type { Pagination } from "@job-scheduler/shared";

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const windowQuery = z.object({
  window: z.coerce.number().int().min(1).max(720).default(24),
});

export function pagination(page: number, limit: number, total: number): Pagination {
  return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) };
}
