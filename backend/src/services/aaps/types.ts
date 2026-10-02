export type BuildStatus = 'queued' | 'building' | 'done' | 'error' | 'canceled';
export type BuildStage = 'queued' | 'fetch' | 'compile' | 'sign' | 'done';
export type LogLevel = 'info' | 'ok' | 'error';
export interface LogLine { at: string; text: string; level: LogLevel }

export interface BuildRow {
  id: string; account_id: string; subscription_id: string; key_id: string | null; key_name: string; version: string; variant: 'full' | 'client'; android: string;
  status: BuildStatus; stage: BuildStage; queue_seq: number; not_before: Date; attempts: number; counts_to_limit: boolean; cancel_requested: boolean;
  consent_version: string; consent_at: Date; notify: boolean; source_commit: string | null;
  created_at: Date; started_at: Date | null; finished_at: Date | null; signing_at: Date | null;
  file_name: string | null; file_size_bytes: number | null; file_sha256: string | null; file_expires_at: Date | null; file_deleted_at: Date | null;
  error_code: string | null; error_message: string | null; error_ref: string | null; logs: LogLine[];
}

export interface AapsKeyDto { id: string; name: string; origin: 'generated' | 'uploaded'; createdAt: string; usedInBuilds: number; fingerprint: string; inUse: boolean }
export interface AapsFileDto { buildId: string; version: string; variant: 'full' | 'client'; sizeMb: number; createdAt: string; expiresAt: string }
export interface AapsBuildDto {
  id: string; subscriptionId: string; version: string; variant: 'full' | 'client'; keyId: string | null; keyName: string; status: BuildStatus; stage: BuildStage; progress: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
  queue: { position: number; running: number; waiting: number; etaStartAt: string } | null; etaFinishAt: string | null; waitedMin: number | null;
  source: { repo: string; tag: string; commit: string; url: string } | null;
  file: { fileName: string; sizeMb: number; sha256: string; expiresAt: string } | null;
  error: { code: string; message: string; ref: string; countsToLimit: boolean } | null;
  logs: LogLine[];
}
export interface AapsDownloadDto { url: string; expiresAt: string; qrPng: string | null }

export const ACTIVE = `('queued','building')`;
export const FINISHED = `('done','error','canceled')`;
