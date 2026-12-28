/**
 * Zero-dependency XLSX formula cell detector (fail-closed).
 *
 * Parses OOXML ZIP archives in pure TypeScript using DataView +
 * DecompressionStream("deflate-raw"), locates the first worksheet via
 * `xl/workbook.xml` + `xl/_rels/workbook.xml.rels`, and extracts `<f>`
 * (including namespace-prefixed tags like `<x:c>` / `<x:f>`) formula
 * definitions keyed by 0-based `"rowIndex:colIndex"`.
 *
 * Fail-closed contract: any ZIP corruption, unsupported compression method,
 * decompression failure, missing workbook/relationships/worksheet, or invalid
 * XML throws an Error rather than silently returning an empty Map.
 */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10))
    );
}

/**
 * Converts an A1-style Excel cell reference (e.g. "C2", "AA10") into 0-based
 * `{ rowIndex, colIndex }`, or null if invalid.
 */
function parseCellRef(ref: string): { rowIndex: number; colIndex: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return null;

  const colLetters = match[1].toUpperCase();
  const rowNum = parseInt(match[2], 10);
  if (!Number.isFinite(rowNum) || rowNum < 1) return null;

  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return { rowIndex: rowNum - 1, colIndex: col - 1 };
}

function normalizeFormula(raw: string): string {
  const trimmed = decodeXmlEntities(raw).trim();
  if (!trimmed) return "=FORMULA";
  return trimmed.startsWith("=") ? trimmed : `=${trimmed}`;
}

/**
 * Pure parser for OOXML worksheet XML (`xl/worksheets/*.xml`).
 *
 * Supports optional XML namespace prefixes on tags (e.g. `<x:c>`, `<x:f>`,
 * `<ss:c>`, `<ns0:f>`). Scans `<c r="C2" ...>...<f ...>SUM(A1:A2)</f>...</c>`
 * elements and returns a map keyed by 0-based `"rowIndex:colIndex"` -> `"=<formula>"`.
 */
export function parseSheetXmlFormulas(xml: string): Map<string, string> {
  const formulas = new Map<string, string>();
  if (!xml) return formulas;

  const hasFormulaTag = /<(?:[a-zA-Z_][\w.-]*:)?f\b/.test(xml);
  if (!hasFormulaTag) return formulas;

  const sharedBySi = new Map<string, string>();
  const cellRegex =
    /<((?:[a-zA-Z_][\w.-]*:)?)c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1c>)/g;
  const refAttrRegex =
    /(?:^|\s)(?:[a-zA-Z_][\w.-]*:)?r\s*=\s*["']([A-Za-z]+\d+)["']/;
  const formulaRegex =
    /<((?:[a-zA-Z_][\w.-]*:)?)f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1f>)/;
  const siAttrRegex =
    /(?:^|\s)(?:[a-zA-Z_][\w.-]*:)?si\s*=\s*["']([^"']+)["']/;

  let cellMatch: RegExpExecArray | null;
  while ((cellMatch = cellRegex.exec(xml)) !== null) {
    const attrs = cellMatch[2];
    const body = cellMatch[3];
    if (!body) continue;

    const fMatch = formulaRegex.exec(body);
    if (!fMatch) continue;

    const refMatch = refAttrRegex.exec(attrs);
    if (!refMatch) continue;

    const coords = parseCellRef(refMatch[1]);
    if (!coords) continue;

    const fAttrs = fMatch[2] ?? "";
    const fBody = fMatch[3];
    const siMatch = siAttrRegex.exec(fAttrs);
    const si = siMatch?.[1];

    let formulaStr: string;
    if (fBody !== undefined && fBody.trim().length > 0) {
      formulaStr = normalizeFormula(fBody);
      if (si !== undefined) {
        sharedBySi.set(si, formulaStr);
      }
    } else if (si !== undefined && sharedBySi.has(si)) {
      formulaStr = sharedBySi.get(si)!;
    } else {
      formulaStr = "=FORMULA";
    }

    formulas.set(`${coords.rowIndex}:${coords.colIndex}`, formulaStr);
  }

  return formulas;
}

interface ZipEntry {
  name: string;
  normalizedName: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function normalizeZipPath(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/^\/+/, "").split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

function resolveZipTargetPath(baseDir: string, target: string): string {
  const cleaned = target.trim().replace(/\\/g, "/");
  if (!cleaned) {
    throw new Error("Invalid XLSX file: empty relationship Target path");
  }
  if (cleaned.startsWith("/")) {
    return normalizeZipPath(cleaned);
  }
  const base = baseDir.replace(/\/+$/, "");
  return normalizeZipPath(base ? `${base}/${cleaned}` : cleaned);
}

function findZipEntries(bytes: Uint8Array, view: DataView): ZipEntry[] {
  const minEocdOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;

  for (let offset = bytes.byteLength - 22; offset >= minEocdOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error(
      "Invalid XLSX file: ZIP end-of-central-directory record not found"
    );
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  if (centralDirOffset >= bytes.byteLength) {
    throw new Error(
      "Invalid XLSX file: ZIP central directory offset out of bounds"
    );
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipEntry[] = [];

  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > bytes.byteLength) {
      throw new Error(
        "Invalid XLSX file: truncated ZIP central directory header"
      );
    }
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error(
        "Invalid XLSX file: invalid ZIP central directory signature"
      );
    }

    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.byteLength) {
      throw new Error("Invalid XLSX file: truncated ZIP entry filename");
    }

    const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    entries.push({
      name,
      normalizedName: normalizeZipPath(name).toLowerCase(),
      compressionMethod,
      compressedSize,
      localHeaderOffset,
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  if (entries.length === 0) {
    throw new Error("Invalid XLSX file: ZIP archive contains no entries");
  }

  return entries;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);

  let writeErr: unknown = null;
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch((err) => {
      writeErr = err;
    });

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        totalLen += value.byteLength;
      }
    }
  } catch (err) {
    throw new Error(
      `Invalid XLSX file: failed to decompress ZIP entry (${
        err instanceof Error ? err.message : String(err)
      })`
    );
  }

  await writePromise;
  if (writeErr) {
    throw new Error(
      `Invalid XLSX file: decompression stream failed (${
        writeErr instanceof Error ? writeErr.message : String(writeErr)
      })`
    );
  }

  const output = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function readZipEntryText(
  bytes: Uint8Array,
  view: DataView,
  entries: ZipEntry[],
  entryPath: string
): Promise<string> {
  const targetKey = normalizeZipPath(entryPath).toLowerCase();
  const entry = entries.find((e) => e.normalizedName === targetKey);
  if (!entry) {
    throw new Error(
      `Invalid XLSX file: required archive entry "${entryPath}" not found`
    );
  }

  const lhOffset = entry.localHeaderOffset;
  if (
    lhOffset + 30 > bytes.byteLength ||
    view.getUint32(lhOffset, true) !== LOCAL_HEADER_SIGNATURE
  ) {
    throw new Error(
      `Invalid XLSX file: corrupt local file header for "${entry.name}"`
    );
  }

  const localNameLen = view.getUint16(lhOffset + 26, true);
  const localExtraLen = view.getUint16(lhOffset + 28, true);
  const dataStart = lhOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataStart > bytes.byteLength || dataEnd > bytes.byteLength) {
    throw new Error(
      `Invalid XLSX file: entry "${entry.name}" data extends beyond archive bounds`
    );
  }

  const compressed = bytes.subarray(dataStart, dataEnd);
  let rawBytes: Uint8Array;

  if (entry.compressionMethod === 0) {
    rawBytes = compressed;
  } else if (entry.compressionMethod === 8) {
    rawBytes = await inflateRaw(compressed);
  } else {
    throw new Error(
      `Invalid XLSX file: unsupported ZIP compression method (${entry.compressionMethod}) for "${entry.name}"`
    );
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  } catch (err) {
    throw new Error(
      `Invalid XLSX file: entry "${entry.name}" is not valid UTF-8 XML (${
        err instanceof Error ? err.message : String(err)
      })`
    );
  }
}

/**
 * Extracts the relationship ID (`r:id` or `<prefix>:id`) of the first `<sheet>`
 * element declared in `xl/workbook.xml`.
 */
function extractFirstSheetRelId(workbookXml: string): string {
  const sheetTagRegex = /<(?:[a-zA-Z_][\w.-]*:)?sheet\b([^>]*?)(?:\/>|>)/;
  const match = sheetTagRegex.exec(workbookXml);
  if (!match) {
    throw new Error(
      "Invalid XLSX file: no <sheet> element found in xl/workbook.xml"
    );
  }
  const attrs = match[1];
  const prefixedIdMatch =
    /(?:^|\s)[a-zA-Z_][\w.-]*:id\s*=\s*["']([^"']+)["']/.exec(attrs);
  const bareIdMatch = /(?:^|\s)id\s*=\s*["']([^"']+)["']/.exec(attrs);
  const relId = prefixedIdMatch?.[1] ?? bareIdMatch?.[1];

  if (!relId) {
    throw new Error(
      "Invalid XLSX file: first <sheet> in xl/workbook.xml is missing r:id attribute"
    );
  }
  return decodeXmlEntities(relId.trim());
}

/**
 * Resolves a relationship `Id` to its `Target` path inside `xl/_rels/workbook.xml.rels`.
 */
function resolveRelationshipTarget(relsXml: string, relId: string): string {
  const relRegex = /<(?:[a-zA-Z_][\w.-]*:)?Relationship\b([^>]*?)(?:\/>|>)/g;
  const idAttrRegex =
    /(?:^|\s)(?:[a-zA-Z_][\w.-]*:)?Id\s*=\s*["']([^"']+)["']/;
  const targetAttrRegex =
    /(?:^|\s)(?:[a-zA-Z_][\w.-]*:)?Target\s*=\s*["']([^"']+)["']/;

  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = relMatch[1];
    const idMatch = idAttrRegex.exec(attrs);
    if (!idMatch) continue;
    if (decodeXmlEntities(idMatch[1].trim()) !== relId) continue;

    const targetMatch = targetAttrRegex.exec(attrs);
    if (!targetMatch) {
      throw new Error(
        `Invalid XLSX file: relationship "${relId}" in xl/_rels/workbook.xml.rels is missing Target`
      );
    }
    return decodeXmlEntities(targetMatch[1].trim());
  }

  throw new Error(
    `Invalid XLSX file: relationship "${relId}" not found in xl/_rels/workbook.xml.rels`
  );
}

/**
 * Extracts all `<f>` formula cells from the first worksheet XML inside an
 * `.xlsx` ArrayBuffer (resolved via `xl/workbook.xml` + `xl/_rels/workbook.xml.rels`).
 * Returns a Map keyed by 0-based `"rowIndex:colIndex"` -> formula string starting with `"="`.
 *
 * Fails closed: throws an Error on any corrupt ZIP, missing workbook/rels/sheet,
 * unsupported compression method, or invalid XML.
 */
export async function extractXlsxFormulaMap(
  buffer: ArrayBuffer
): Promise<Map<string, string>> {
  if (!buffer || buffer.byteLength < 22) {
    throw new Error(
      "Invalid XLSX file: buffer is empty or too small to be a valid ZIP archive"
    );
  }

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const entries = findZipEntries(bytes, view);

  const workbookXml = await readZipEntryText(
    bytes,
    view,
    entries,
    "xl/workbook.xml"
  );
  const firstSheetRelId = extractFirstSheetRelId(workbookXml);

  const relsXml = await readZipEntryText(
    bytes,
    view,
    entries,
    "xl/_rels/workbook.xml.rels"
  );
  const rawTarget = resolveRelationshipTarget(relsXml, firstSheetRelId);
  const sheetPath = resolveZipTargetPath("xl", rawTarget);

  const sheetXml = await readZipEntryText(bytes, view, entries, sheetPath);
  if (!/<(?:[a-zA-Z_][\w.-]*:)?(?:worksheet|sheetData|c)\b/.test(sheetXml)) {
    throw new Error(
      `Invalid XLSX file: worksheet "${sheetPath}" does not contain valid OOXML worksheet markup`
    );
  }

  return parseSheetXmlFormulas(sheetXml);
}
