import type { IngestionDataset } from "@/lib/api";
import { DATASET_CONFIGS } from "./datasets";
import type { ParsedPreviewRow } from "./types";

export function formatExcelDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function escapeCsvCell(
  value: string | number | boolean | Date | null | undefined
): string {
  if (value === null || value === undefined) return "";
  const str = value instanceof Date ? formatExcelDate(value) : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function rowsToCsv(
  rows: (string | number | boolean | Date | null)[][]
): string {
  return rows
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(","))
    .join("\n");
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function analyzeBankCsvPreview(csvText: string): {
  headers: string[];
  colCount: number;
  rows: ParsedPreviewRow[];
  readyCount: number;
  duplicateCount: number;
  rejectedCount: number;
  readyTotalIdr: string;
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= 1) {
    const headers = lines.length === 1 ? parseCsvLine(lines[0]) : [];
    return {
      headers,
      colCount: headers.length,
      rows: [],
      readyCount: 0,
      duplicateCount: 0,
      rejectedCount: 0,
      readyTotalIdr: "0",
    };
  }

  const headers = parseCsvLine(lines[0]);
  const seenRefs = new Set<string>();
  const rows: ParsedPreviewRow[] = [];
  let readyCount = 0;
  let duplicateCount = 0;
  let rejectedCount = 0;
  let readyTotal = 0n;

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const refNo = cols[0] ?? "";
    const date = cols[1] ?? "";
    const amountRaw = cols[2] ?? "";
    const ccy = (cols[3] ?? "").toUpperCase();
    const narration = cols[4] ?? "";
    const payer = cols[5] ?? "—";

    const reasons: string[] = [];
    const shortTags: string[] = [];

    const hasFormula =
      /^[=+\-@]/.test(narration) ||
      /^[=+\-@]/.test(refNo) ||
      /^[=+\-@]/.test(payer) ||
      /^=/.test(amountRaw) ||
      /^[=+\-@]/.test(date) ||
      /^[=+\-@]/.test(ccy);
    if (hasFormula) {
      reasons.push("contains spreadsheet formula prefix");
      shortTags.push("Formula");
    }

    const cleanAmt = amountRaw.replace(/,/g, "");
    const hasDecimal = /\./.test(cleanAmt);
    const isNeg = cleanAmt.startsWith("-");
    let amountBigInt: bigint | null = null;
    if (hasDecimal) {
      reasons.push("kredit has a decimal part");
      shortTags.push("decimal");
    } else if (isNeg || !/^\d+$/.test(cleanAmt)) {
      reasons.push("kredit must be a positive whole rupiah integer");
      shortTags.push("Invalid amount");
    } else {
      amountBigInt = BigInt(cleanAmt);
    }

    if (ccy !== "IDR") {
      reasons.push(`currency ${ccy || "missing"} is not IDR`);
      shortTags.push("Non-IDR");
    }

    let status: "ready" | "duplicate" | "rejected" = "ready";
    let badgeLabel = "Ready";

    if (reasons.length > 0) {
      status = "rejected";
      badgeLabel = shortTags.join(" + ");
      rejectedCount++;
    } else if (refNo && seenRefs.has(refNo)) {
      status = "duplicate";
      badgeLabel = "Duplicate · skipped";
      duplicateCount++;
    } else {
      seenRefs.add(refNo);
      readyCount++;
      if (amountBigInt !== null) readyTotal += amountBigInt;
    }

    rows.push({
      rowNum: i,
      refNo,
      date,
      amountRaw,
      amountBigInt,
      ccy,
      narration,
      payer,
      cells: cols,
      status,
      reasons,
      badgeLabel,
    });
  }

  return {
    headers,
    colCount: headers.length,
    rows,
    readyCount,
    duplicateCount,
    rejectedCount,
    readyTotalIdr: readyTotal.toString(),
  };
}

export function analyzeGenericDatasetPreview(
  csvText: string,
  dataset: IngestionDataset
): {
  headers: string[];
  colCount: number;
  rows: ParsedPreviewRow[];
  readyCount: number;
  duplicateCount: number;
  rejectedCount: number;
  readyTotalIdr: string;
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= 1) {
    const headers = lines.length === 1 ? parseCsvLine(lines[0]) : [];
    return {
      headers,
      colCount: headers.length,
      rows: [],
      readyCount: 0,
      duplicateCount: 0,
      rejectedCount: 0,
      readyTotalIdr: "0",
    };
  }

  const config = DATASET_CONFIGS[dataset];
  const headers = parseCsvLine(lines[0]);
  const lowerHeaders = headers.map((h) => h.trim().toLowerCase());
  const seenKeys = new Set<string>();
  const rows: ParsedPreviewRow[] = [];
  let readyCount = 0;
  let duplicateCount = 0;
  let rejectedCount = 0;
  let readyTotal = 0n;

  const currencyIdx = lowerHeaders.indexOf("currency");
  const primaryAmountIdx = lowerHeaders.findIndex((h) =>
    config.amountColumns.includes(h)
  );

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const reasons: string[] = [];
    const shortTags: string[] = [];

    if (cols.some((c) => /^[=+\-@]/.test(c.trim()))) {
      reasons.push("contains spreadsheet formula prefix (=, +, -, @)");
      shortTags.push("Formula");
    }

    if (currencyIdx >= 0) {
      const ccy = (cols[currencyIdx] ?? "").trim().toUpperCase();
      if (ccy && ccy !== "IDR") {
        reasons.push(`currency ${ccy} is not IDR`);
        shortTags.push("Non-IDR");
      }
    }

    let primaryAmtBigInt: bigint | null = null;
    for (const amtCol of config.amountColumns) {
      const idx = lowerHeaders.indexOf(amtCol);
      if (idx === -1) continue;
      const raw = (cols[idx] ?? "").trim();
      const clean = raw.replace(/,/g, "");
      if (/\./.test(clean)) {
        reasons.push(`${amtCol} has a decimal part`);
        shortTags.push("decimal");
      } else if (!/^\d+$/.test(clean) || BigInt(clean) <= 0n) {
        reasons.push(`${amtCol} must be a positive whole rupiah integer`);
        shortTags.push("Invalid amount");
      } else if (idx === primaryAmountIdx) {
        primaryAmtBigInt = BigInt(clean);
      }
    }

    for (const qtyCol of config.intQtyColumns) {
      const idx = lowerHeaders.indexOf(qtyCol);
      if (idx === -1) continue;
      const raw = (cols[idx] ?? "").trim();
      if (raw === "" && qtyCol === "returned_qty") continue;
      const parsed = Number(raw);
      const minAllowed =
        qtyCol === "accepted_qty" || qtyCol === "returned_qty" ? 0 : 1;
      if (!Number.isInteger(parsed) || parsed < minAllowed) {
        reasons.push(`${qtyCol} must be an integer >= ${minAllowed}`);
        shortTags.push("Invalid qty");
      }
    }

    const keyParts = config.keyColumns
      .map((k) => {
        const idx = lowerHeaders.indexOf(k);
        return idx >= 0 ? (cols[idx] ?? "").trim() : "";
      })
      .filter(Boolean);
    const compositeKey = keyParts.join(":");

    let status: "ready" | "duplicate" | "rejected" = "ready";
    let badgeLabel = "Ready";

    if (reasons.length > 0) {
      status = "rejected";
      badgeLabel = Array.from(new Set(shortTags)).join(" + ");
      rejectedCount++;
    } else if (compositeKey && seenKeys.has(compositeKey)) {
      status = "duplicate";
      badgeLabel = "Duplicate · skipped";
      duplicateCount++;
    } else {
      if (compositeKey) seenKeys.add(compositeKey);
      readyCount++;
      if (primaryAmtBigInt !== null) readyTotal += primaryAmtBigInt;
    }

    rows.push({
      rowNum: i,
      refNo: compositeKey,
      date: "",
      amountRaw: primaryAmountIdx >= 0 ? (cols[primaryAmountIdx] ?? "") : "",
      amountBigInt: primaryAmtBigInt,
      ccy: currencyIdx >= 0 ? (cols[currencyIdx] ?? "") : "IDR",
      narration: "",
      payer: "",
      cells: cols,
      status,
      reasons,
      badgeLabel,
    });
  }

  return {
    headers,
    colCount: headers.length,
    rows,
    readyCount,
    duplicateCount,
    rejectedCount,
    readyTotalIdr: readyTotal.toString(),
  };
}

export function formatAmountDisplay(raw: string, big: bigint | null): string {
  if (big !== null) {
    return big.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  return raw;
}
