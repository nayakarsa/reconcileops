import { createHash } from "node:crypto";
import { parsePositiveIdr, type ApiBatchMode } from "@reconcileops/domain";

export type CsvPreset = "GENERIC_BANK" | "BCA_MUTASI" | "MANDIRI_MUTASI" | "GENERIC_SALES_INVOICE";

export interface CsvRowError {
  rowNumber: number;
  field: string;
  reason: string;
}

export interface ParsedBankCreditRow {
  rowNumber: number;
  externalId: string;
  bookingDate: string;
  amount: string; // BigInt string IDR
  currency: string;
  reference: string;
  payerName: string;
}

export interface CsvParseResult<T> {
  status: "COMMITTED" | "PARTIALLY_COMMITTED" | "REJECTED";
  validRows: T[];
  errors: CsvRowError[];
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function hasFormulaPrefix(val: string): boolean {
  return /^[=+\-@]/.test(val.trim());
}

/**
 * Parses CSV bank mutation using preset Indonesian formats (BCA, Mandiri, Generic).
 * Rejects formula cells, non-IDR currencies, and ambiguous decimal amounts.
 */
export function parseBankCreditsCsv(
  csvText: string,
  preset: "GENERIC_BANK" | "BCA_MUTASI" | "MANDIRI_MUTASI",
  batchMode: ApiBatchMode
): CsvParseResult<ParsedBankCreditRow> {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      status: "REJECTED",
      validRows: [],
      errors: [{ rowNumber: 1, field: "file", reason: "CSV must contain a header and at least one row" }],
    };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const validRows: ParsedBankCreditRow[] = [];
  const errors: CsvRowError[] = [];
  const fingerprintCounts = new Map<string, number>();

  for (let i = 1; i < lines.length; i++) {
    const rowNumber = i + 1;
    const cols = splitCsvLine(lines[i]);
    const getCol = (names: string[]): string => {
      for (const n of names) {
        const idx = headers.indexOf(n);
        if (idx >= 0 && idx < cols.length) return cols[idx];
      }
      return "";
    };

    const rawId =
      preset === "BCA_MUTASI"
        ? getCol(["ref_no", "transaction_id", "no_ref"])
        : getCol(["transaction_id", "external_id", "ref_no"]);
    const rawDate = getCol(["booking_date", "tanggal", "date"]);
    const rawAmount = getCol(["amount", "kredit", "credit", "nominal"]);
    const rawCurrency = (getCol(["currency", "mata_uang"]) || "IDR").toUpperCase();
    const rawRef = getCol(["reference", "keterangan", "narration", "deskripsi"]);
    const rawPayer = getCol(["payer", "pengirim", "payer_name"]) || "UNKNOWN";
    const rawDirection = (getCol(["direction", "tipe", "cr_db"]) || "CREDIT").toUpperCase();

    if ([rawId, rawDate, rawAmount, rawRef].some(hasFormulaPrefix)) {
      errors.push({
        rowNumber,
        field: "row",
        reason: "Formula prefix (=, +, -, @) is prohibited in CSV cells",
      });
      continue;
    }

    if (rawCurrency !== "IDR") {
      errors.push({
        rowNumber,
        field: "currency",
        reason: `Unsupported currency "${rawCurrency}" (IDR only)`,
      });
      continue;
    }

    if (rawDirection !== "CREDIT" && rawDirection !== "CR") {
      errors.push({
        rowNumber,
        field: "direction",
        reason: `Debit / non-credit row ("${rawDirection}") is quarantined in MVP`,
      });
      continue;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      errors.push({
        rowNumber,
        field: "booking_date",
        reason: `Date must be ISO YYYY-MM-DD, got "${rawDate}"`,
      });
      continue;
    }

    let amountStr: string;
    try {
      const parsed = parsePositiveIdr(rawAmount);
      amountStr = parsed.toString();
    } catch {
      errors.push({
        rowNumber,
        field: "amount",
        reason: `Amount must be exact positive integer IDR without separators, got "${rawAmount}"`,
      });
      continue;
    }

    let resolvedExternalId = rawId.trim();
    if (!resolvedExternalId) {
      // Content-based deterministic fingerprint (never row number!) so rows in subsequent files don't collide
      const baseSig = `${preset}|${rawDate}|${amountStr}|${rawRef.trim()}|${rawPayer.trim()}`;
      const occ = (fingerprintCounts.get(baseSig) ?? 0) + 1;
      fingerprintCounts.set(baseSig, occ);
      const digest = createHash("sha256")
        .update(`${baseSig}|#${occ}`)
        .digest("hex")
        .slice(0, 12);
      resolvedExternalId = `FP-${digest}`;
    }

    validRows.push({
      rowNumber,
      externalId: resolvedExternalId,
      bookingDate: rawDate,
      amount: amountStr,
      currency: "IDR",
      reference: rawRef,
      payerName: rawPayer,
    });
  }

  if (errors.length > 0 && batchMode === "STRICT") {
    return { status: "REJECTED", validRows: [], errors };
  }

  if (errors.length > 0 && validRows.length > 0) {
    return { status: "PARTIALLY_COMMITTED", validRows, errors };
  }

  if (validRows.length === 0) {
    return { status: "REJECTED", validRows: [], errors };
  }

  return { status: "COMMITTED", validRows, errors: [] };
}
