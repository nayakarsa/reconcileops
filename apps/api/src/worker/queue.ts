import { randomUUID } from "node:crypto";
import type { Environment } from "@reconcileops/domain";

export type BackgroundJobType = "WEBHOOK_DELIVERY" | "INCREMENTAL_RECONCILIATION";

export type BackgroundJobStatus =
  | "QUEUED"
  | "RUNNING"
  | "COMPLETED"
  | "RETRYING"
  | "DEAD_LETTER";

export interface BackgroundJobRecord {
  id: string;
  environment: Environment;
  type: BackgroundJobType;
  status: BackgroundJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError?: string;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type JobExecutionOutcome =
  | { outcome: "COMPLETED" }
  | { outcome: "RETRY"; error: string }
  | { outcome: "DEAD_LETTER"; error: string };

export type JobHandler = (job: BackgroundJobRecord) => Promise<JobExecutionOutcome>;

export interface BackgroundJobQueueOptions {
  baseDelayMs?: number;
  maxJitterMs?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

export class BackgroundJobQueue {
  private readonly jobs: BackgroundJobRecord[] = [];
  private readonly handlers = new Map<BackgroundJobType, JobHandler>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly baseDelayMs: number;
  private readonly maxJitterMs: number;
  private stopped = false;

  constructor(options: BackgroundJobQueueOptions = {}) {
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.maxJitterMs = options.maxJitterMs ?? 100;
  }

  registerHandler(type: BackgroundJobType, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  computeBackoffMs(attempt: number): number {
    const exp = this.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
    const jitter = Math.floor(Math.random() * (this.maxJitterMs + 1));
    return Math.round(exp + jitter);
  }

  enqueue(input: {
    environment: Environment;
    type: BackgroundJobType;
    payload: Record<string, unknown>;
    maxAttempts?: number;
    initialDelayMs?: number;
  }): BackgroundJobRecord {
    const ts = nowIso();
    const delayMs = input.initialDelayMs ?? 0;
    const job: BackgroundJobRecord = {
      id: `job-${randomUUID().slice(0, 8)}`,
      environment: input.environment,
      type: input.type,
      status: "QUEUED",
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 8,
      nextRunAt: new Date(Date.now() + delayMs).toISOString(),
      payload: input.payload,
      createdAt: ts,
      updatedAt: ts,
    };

    this.jobs.unshift(job);
    this.scheduleJob(job, delayMs);
    return job;
  }

  /**
   * Records a job whose first attempt already ran synchronously/immediately
   * (e.g. manual webhook test/redrive) and schedules async retry if retryable.
   */
  recordImmediateAttempt(input: {
    environment: Environment;
    type: BackgroundJobType;
    payload: Record<string, unknown>;
    attemptNumber: number;
    maxAttempts?: number;
    outcome: "COMPLETED" | "RETRY" | "DEAD_LETTER";
    error?: string;
  }): BackgroundJobRecord {
    const ts = nowIso();
    const maxAttempts = input.maxAttempts ?? 8;
    const shouldRetry = input.outcome === "RETRY" && input.attemptNumber < maxAttempts;
    const delayMs = shouldRetry ? this.computeBackoffMs(input.attemptNumber) : 0;

    const status: BackgroundJobStatus =
      input.outcome === "COMPLETED"
        ? "COMPLETED"
        : shouldRetry
          ? "RETRYING"
          : "DEAD_LETTER";

    const job: BackgroundJobRecord = {
      id: `job-${randomUUID().slice(0, 8)}`,
      environment: input.environment,
      type: input.type,
      status,
      attempts: input.attemptNumber,
      maxAttempts,
      nextRunAt: new Date(Date.now() + delayMs).toISOString(),
      ...(input.error ? { lastError: input.error } : {}),
      payload: input.payload,
      createdAt: ts,
      updatedAt: ts,
    };

    this.jobs.unshift(job);
    if (shouldRetry) {
      this.scheduleJob(job, delayMs);
    }
    return job;
  }

  private scheduleJob(job: BackgroundJobRecord, delayMs: number): void {
    if (this.stopped) {
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.executeJob(job);
    }, Math.max(0, delayMs));
    timer.unref();
    this.timers.add(timer);
  }

  private async executeJob(job: BackgroundJobRecord): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (job.status === "COMPLETED" || job.status === "DEAD_LETTER" || job.status === "RUNNING") {
      return;
    }

    const handler = this.handlers.get(job.type);
    if (!handler) {
      job.status = "DEAD_LETTER";
      job.lastError = `No handler registered for job type: ${job.type}`;
      job.updatedAt = nowIso();
      return;
    }

    job.status = "RUNNING";
    job.attempts += 1;
    job.updatedAt = nowIso();

    try {
      const result = await handler(job);
      if (result.outcome === "COMPLETED") {
        job.status = "COMPLETED";
        job.lastError = undefined;
        job.updatedAt = nowIso();
        return;
      }

      if (result.outcome === "RETRY" && job.attempts < job.maxAttempts) {
        const delayMs = this.computeBackoffMs(job.attempts);
        job.status = "RETRYING";
        job.lastError = result.error;
        job.nextRunAt = new Date(Date.now() + delayMs).toISOString();
        job.updatedAt = nowIso();
        this.scheduleJob(job, delayMs);
        return;
      }

      job.status = "DEAD_LETTER";
      job.lastError = result.error;
      job.updatedAt = nowIso();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (job.attempts < job.maxAttempts) {
        const delayMs = this.computeBackoffMs(job.attempts);
        job.status = "RETRYING";
        job.lastError = message;
        job.nextRunAt = new Date(Date.now() + delayMs).toISOString();
        job.updatedAt = nowIso();
        this.scheduleJob(job, delayMs);
      } else {
        job.status = "DEAD_LETTER";
        job.lastError = message;
        job.updatedAt = nowIso();
      }
    }
  }

  listJobs(environment: Environment): {
    jobs: BackgroundJobRecord[];
    stats: {
      queued: number;
      running: number;
      completed: number;
      retrying: number;
      deadLetter: number;
    };
  } {
    const filtered = this.jobs.filter((j) => j.environment === environment);
    return {
      jobs: filtered,
      stats: {
        queued: filtered.filter((j) => j.status === "QUEUED").length,
        running: filtered.filter((j) => j.status === "RUNNING").length,
        completed: filtered.filter((j) => j.status === "COMPLETED").length,
        retrying: filtered.filter((j) => j.status === "RETRYING").length,
        deadLetter: filtered.filter((j) => j.status === "DEAD_LETTER").length,
      },
    };
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}
