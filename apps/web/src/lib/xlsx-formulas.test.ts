import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import {
  extractXlsxFormulaMap,
  parseSheetXmlFormulas,
} from "./xlsx-formulas";

/**
 * Minimal ZIP archive builder (supports method 0 stored and method 8 deflate-raw)
 * for deterministic XLSX unit tests.
 */
function buildZipBuffer(
  files: Array<{ name: string; content: string; deflate?: boolean }>
): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const rawBytes = encoder.encode(file.content);
    const useDeflate = Boolean(file.deflate);
    const payload = useDeflate
      ? new Uint8Array(deflateRawSync(rawBytes))
      : rawBytes;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhView = new DataView(lh.buffer);
    lhView.setUint32(0, 0x04034b50, true);
    lhView.setUint16(4, 20, true);
    lhView.setUint16(6, 0, true);
    lhView.setUint16(8, method, true);
    lhView.setUint32(18, payload.byteLength, true);
    lhView.setUint32(22, rawBytes.byteLength, true);
    lhView.setUint16(26, nameBytes.length, true);
    lhView.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central directory header (46 bytes + name)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint16(4, 20, true);
    cdView.setUint16(6, 20, true);
    cdView.setUint16(8, 0, true);
    cdView.setUint16(10, method, true);
    cdView.setUint32(20, payload.byteLength, true);
    cdView.setUint32(24, rawBytes.byteLength, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint16(30, 0, true);
    cdView.setUint16(32, 0, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lh, payload);
    centralParts.push(cd);
    offset += lh.byteLength + payload.byteLength;
  }

  const centralDirOffset = offset;
  const centralDirSize = centralParts.reduce((sum, p) => sum + p.byteLength, 0);

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralDirSize, true);
  eocdView.setUint32(16, centralDirOffset, true);

  const totalSize = offset + centralDirSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out.buffer;
}

test("parseSheetXmlFormulas detects namespace-prefixed tags like <x:c> and <x:f>", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <x:sheetData>
    <x:row r="2">
      <x:c r="B2"><x:f>SUM(A1:A2)</x:f><x:v>100</x:v></x:c>
      <ss:c r="C2"><ss:f si="0">HYPERLINK("http://evil.example")</ss:f></ss:c>
      <ns0:c r="D2"><ns0:f si="0"/></ns0:c>
    </x:row>
  </x:sheetData>
</x:worksheet>`;

  const map = parseSheetXmlFormulas(xml);
  assert.equal(map.get("1:1"), "=SUM(A1:A2)");
  assert.equal(map.get("1:2"), '=HYPERLINK("http://evil.example")');
  assert.equal(map.get("1:3"), '=HYPERLINK("http://evil.example")');
  assert.equal(map.size, 3);
});

test("extractXlsxFormulaMap resolves first sheet via workbook.xml + workbook.xml.rels to customSheet.xml", async () => {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <x:sheets>
    <x:sheet name="Primary" sheetId="1" r:id="rIdCustom"/>
    <x:sheet name="Secondary" sheetId="2" r:id="rId2"/>
  </x:sheets>
</x:workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdCustom" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/customSheet.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>
</Relationships>`;

  const customSheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <x:sheetData>
    <x:row r="2">
      <x:c r="B2"><x:f>SUM(A1:A2)</x:f></x:c>
    </x:row>
  </x:sheetData>
</x:worksheet>`;

  const decoySheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet><sheetData><row r="1"><c r="A1"><v>clean</v></c></row></sheetData></worksheet>`;

  const zipBuf = buildZipBuffer([
    { name: "xl/workbook.xml", content: workbookXml, deflate: true },
    { name: "xl/_rels/workbook.xml.rels", content: relsXml, deflate: true },
    {
      name: "xl/worksheets/customSheet.xml",
      content: customSheetXml,
      deflate: true,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: decoySheet1Xml,
      deflate: false,
    },
  ]);

  const map = await extractXlsxFormulaMap(zipBuf);
  assert.equal(map.get("1:1"), "=SUM(A1:A2)");
  assert.equal(map.size, 1);
});

test("extractXlsxFormulaMap handles leading-slash rels Target (/xl/worksheets/...)", async () => {
  const workbookXml = `<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml = `<Relationships><Relationship Id="rId1" Target="/xl/worksheets/absSheet.xml"/></Relationships>`;
  const sheetXml = `<worksheet><sheetData><row r="1"><c r="A1"><f>1+1</f></c></row></sheetData></worksheet>`;

  const zipBuf = buildZipBuffer([
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: relsXml },
    { name: "xl/worksheets/absSheet.xml", content: sheetXml },
  ]);

  const map = await extractXlsxFormulaMap(zipBuf);
  assert.equal(map.get("0:0"), "=1+1");
});

test("extractXlsxFormulaMap fails closed (throws Error) on corrupt or invalid ZIP buffers", async () => {
  const garbage = new TextEncoder().encode("not a valid zip file at all").buffer;
  await assert.rejects(() => extractXlsxFormulaMap(garbage), /Invalid XLSX file/i);

  const tiny = new Uint8Array(8).buffer;
  await assert.rejects(() => extractXlsxFormulaMap(tiny), /Invalid XLSX file/i);

  // Valid ZIP but missing xl/workbook.xml
  const missingWorkbook = buildZipBuffer([
    { name: "xl/worksheets/sheet1.xml", content: "<worksheet><sheetData/></worksheet>" },
  ]);
  await assert.rejects(
    () => extractXlsxFormulaMap(missingWorkbook),
    /xl\/workbook\.xml/i
  );
});
