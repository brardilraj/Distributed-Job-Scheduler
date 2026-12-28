import type { Db } from "@job-scheduler/shared/db";
import type { DiagnosisService } from "./agent/service";

/** What the routes need. Tests pass their own database and a mocked model. */
export interface Deps {
  db: Db;
  diagnosis: DiagnosisService;
  staleTimeoutMs: number;
}
