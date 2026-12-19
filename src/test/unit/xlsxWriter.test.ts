import { expect } from 'chai';
import { inflateRawSync } from 'zlib';
import { JSDOM } from 'jsdom';
import { buildXlsx } from '../../common/xlsxWriter';

const EXPECTED_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/worksheets/sheet1.xml',
];

interface ZipEntry {
  name: string;
  data: Buffer;
  crc: number;
}

function referenceCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  expect(eocd, 'zip EOCD signature').to.be.at.least(0);
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(offset)).to.equal(0x02014b50);
    const crc = buf.readUInt32LE(offset + 16);
    const compSize = buf.readUInt32LE(offset + 20);
    const uncompSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');

    expect(buf.readUInt32LE(localOffset)).to.equal(0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const localCrc = buf.readUInt32LE(localOffset + 14);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    const method = buf.readUInt16LE(localOffset + 8);
    const data = method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed);
    expect(data.length).to.equal(uncompSize);
    expect(referenceCrc32(data), `CRC-32 of ${name}`).to.equal(crc);
    expect(localCrc).to.equal(crc);

    entries.push({ name, data, crc });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const domParser = new (new JSDOM('').window.DOMParser)();

function parseXml(xml: string): Document {
  const doc = domParser.parseFromString(xml, 'application/xml');
  const errors = doc.getElementsByTagName('parsererror');
  expect(errors.length, `XML parse error: ${errors[0]?.textContent ?? ''}`).to.equal(0);
  return doc;
}

function buildAndRead(
  columns: string[],
  rows: Record<string, unknown>[],
  opts?: { sheetName?: string },
): { entries: Map<string, Buffer>; sheetXml: string; workbookXml: string } {
  const entries = readZip(buildXlsx(columns, rows, opts));
  const map = new Map(entries.map((e) => [e.name, e.data]));
  return {
    entries: map,
    sheetXml: map.get('xl/worksheets/sheet1.xml')!.toString('utf8'),
    workbookXml: map.get('xl/workbook.xml')!.toString('utf8'),
  };
}

function cellText(sheet: Document, ref: string): string | null {
  const cells = Array.from(sheet.getElementsByTagName('c'));
  const cell = cells.find((c) => c.getAttribute('r') === ref);
  if (!cell) {
    return null;
  }
  const t = cell.getElementsByTagName('t')[0];
  if (t) {
    return t.textContent ?? '';
  }
  return cell.getElementsByTagName('v')[0]?.textContent ?? '';
}

describe('xlsxWriter', () => {
  it('computes the standard CRC-32 test vector', () => {
    expect(referenceCrc32(Buffer.from('123456789', 'utf8'))).to.equal(0xcbf43926);
  });

  it('produces a ZIP with six well-formed OOXML parts', () => {
    const { entries, sheetXml } = buildAndRead(['id'], [{ id: 1 }]);
    expect(Array.from(entries.keys()).sort()).to.deep.equal([...EXPECTED_PARTS].sort());

    for (const name of EXPECTED_PARTS) {
      const xml = entries.get(name)!.toString('utf8');
      expect(() => parseXml(xml), `${name} should parse`).not.to.throw();
    }
    expect(() => parseXml(sheetXml)).not.to.throw();
    expect(entries.get('xl/styles.xml')!.toString('utf8')).to.contain('<b/>');
    expect(sheetXml).to.contain('state="frozen"');
  });

  it('writes header and typed cells into the right cells', () => {
    const when = new Date('2024-01-02T03:04:05.000Z');
    const { sheetXml } = buildAndRead(
      ['id', 'name', 'active', 'note', 'obj', 'when', 'code', 'big'],
      [
        {
          id: 42,
          name: 'Ada',
          active: true,
          note: null,
          obj: { a: 1 },
          when,
          code: '007',
          big: 9007199254740993n,
        },
      ],
    );
    const doc = parseXml(sheetXml);

    const header = Array.from(doc.getElementsByTagName('row'))
      .find((r) => r.getAttribute('r') === '1')!
      .getElementsByTagName('c');
    expect(header.length).to.equal(8);
    expect(header[0].getAttribute('r')).to.equal('A1');
    expect(header[0].getAttribute('s')).to.equal('1');
    expect(cellText(doc, 'H1')).to.equal('big');

    const cells = Array.from(doc.getElementsByTagName('c'));
    const byRef = new Map(cells.map((c) => [c.getAttribute('r'), c]));

    expect(byRef.get('A2')!.getAttribute('t')).to.equal(null);
    expect(byRef.get('A2')!.getElementsByTagName('v')[0].textContent).to.equal('42');

    expect(byRef.get('B2')!.getAttribute('t')).to.equal('inlineStr');
    expect(cellText(doc, 'B2')).to.equal('Ada');

    expect(byRef.get('C2')!.getAttribute('t')).to.equal('b');
    expect(byRef.get('C2')!.getElementsByTagName('v')[0].textContent).to.equal('1');

    expect(byRef.has('D2')).to.equal(false);

    expect(byRef.get('E2')!.getAttribute('t')).to.equal('inlineStr');
    expect(cellText(doc, 'E2')).to.equal('{"a":1}');

    expect(byRef.get('F2')!.getAttribute('t')).to.equal('inlineStr');
    expect(cellText(doc, 'F2')).to.equal(when.toISOString());

    expect(byRef.get('G2')!.getAttribute('t')).to.equal('inlineStr');
    expect(cellText(doc, 'G2')).to.equal('007');

    expect(byRef.get('H2')!.getAttribute('t')).to.equal('inlineStr');
    expect(cellText(doc, 'H2')).to.equal('9007199254740993');

    const t = byRef.get('B2')!.getElementsByTagName('t')[0];
    expect(t.getAttribute('xml:space')).to.equal('preserve');
  });

  it('escapes XML and strips illegal XML 1.0 characters', () => {
    const { sheetXml } = buildAndRead(['head&<>"'], [{ 'head&<>"': 'a&<>"b\u0000\u0001\u000B\tok' }]);
    expect(() => parseXml(sheetXml)).not.to.throw();
    const doc = parseXml(sheetXml);
    expect(cellText(doc, 'A1')).to.equal('head&<>"');
    expect(cellText(doc, 'A2')).to.equal('a&<>"b\tok');
    expect(sheetXml).to.contain('&amp;').and.to.contain('&lt;').and.to.contain('&gt;').and.to.contain('&quot;');
    expect(sheetXml).not.to.contain('\u0000');
  });

  it('generates column letters beyond Z up to AB', () => {
    const columns = Array.from({ length: 28 }, (_, i) => `c${i}`);
    const row: Record<string, unknown> = {};
    columns.forEach((c, i) => (row[c] = i));
    const { sheetXml } = buildAndRead(columns, [row]);
    const doc = parseXml(sheetXml);
    const cells = Array.from(doc.getElementsByTagName('c'));
    const refs = cells.map((c) => c.getAttribute('r'));
    expect(refs).to.include('Z1');
    expect(refs).to.include('AA1');
    expect(refs).to.include('AB2');
    expect(cellText(doc, 'AB2')).to.equal('27');

    const cols = doc.getElementsByTagName('col');
    expect(cols.length).to.equal(28);
    expect(cols[27].getAttribute('min')).to.equal('28');
  });

  it('caps column widths at 60', () => {
    const long = 'x'.repeat(200);
    const { sheetXml } = buildAndRead(['a', 'b'], [{ a: long, b: 1 }]);
    const doc = parseXml(sheetXml);
    const cols = Array.from(doc.getElementsByTagName('col'));
    expect(Number(cols[0].getAttribute('width'))).to.equal(60);
    expect(Number(cols[1].getAttribute('width'))).to.be.below(60);
  });

  it('sanitizes the sheet name and defaults to Results', () => {
    const invalid = buildAndRead(['a'], [], { sheetName: 'Bad[]:*?/\\Name' });
    expect(parseXml(invalid.workbookXml).getElementsByTagName('sheet')[0].getAttribute('name')).to.equal('BadName');

    const long = buildAndRead(['a'], [], { sheetName: 'x'.repeat(40) });
    const longName = parseXml(long.workbookXml).getElementsByTagName('sheet')[0].getAttribute('name')!;
    expect(longName.length).to.equal(31);

    const fallback = buildAndRead(['a'], [], { sheetName: '[]:*?/\\' });
    expect(parseXml(fallback.workbookXml).getElementsByTagName('sheet')[0].getAttribute('name')).to.equal('Results');

    const defaultName = buildAndRead(['a'], []);
    expect(parseXml(defaultName.workbookXml).getElementsByTagName('sheet')[0].getAttribute('name')).to.equal('Results');
  });

  it('throws clear errors past Excel row and column limits', () => {
    expect(() => buildXlsx(['a'], new Array(1048576).fill({ a: 1 }))).to.throw(/1,048,576/);
    expect(() => buildXlsx(new Array(16385).fill('c'), [])).to.throw(/16,384/);
  });
});
