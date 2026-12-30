import type { IngestionDataset } from "@/lib/api";

export type CsvPreset = "BCA_MUTASI" | "MANDIRI_MUTASI" | "GENERIC_BANK";
export type BatchMode = "STRICT" | "QUARANTINE_INVALID";
export type DocKind = "VENDOR_INVOICE" | "GOODS_RECEIPT" | "CONTRACT";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export interface DatasetConfig {
  id: IngestionDataset;
  label: string;
  domain: "AR" | "AP" | "PG" | "CR";
  defaultNamespace: string;
  fileName: string;
  description: string;
  keyColumns: string[];
  amountColumns: string[];
  intQtyColumns: string[];
  sample: string;
  clean: string;
}

export interface ParsedPreviewRow {
  rowNum: number;
  refNo: string;
  date: string;
  amountRaw: string;
  amountBigInt: bigint | null;
  ccy: string;
  narration: string;
  payer: string;
  cells: string[];
  status: "ready" | "duplicate" | "rejected";
  reasons: string[];
  badgeLabel: string;
}

export interface NormalizedImportResult {
  batchId?: string;
  dataset: IngestionDataset;
  status: string;
  committedCount: number;
  skippedDuplicatesCount: number;
  errors: Array<{
    rowNumber: number;
    externalId?: string;
    field?: string;
    reason: string;
  }>;
}
