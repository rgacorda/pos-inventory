import { createRequire } from 'module';
import { pathToFileURL } from 'url';

export type PdfTextItem = {
  str: string;
  x: number;
  y: number;
  width: number;
  /** Text height. The printed SKU is smaller than the product name. */
  height?: number;
};

export type VarianceSummaryRow = {
  sku: string;
  name: string;
  quantity: number;
  /** System stock printed next to the count. Null when it cannot be read. */
  stockAtCount: number | null;
};

const HEADER_NAMES = ['PRODUCT', 'STOCK AT COUNT', 'NEW STOCK', 'DIFFERENCE'] as const;
const COUNT = /^\d+$/;
const STOCK = /^-?\d+$/;
const PRINT_REFERENCE =
  /Print reference\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/;
const LINE_STEP = 13;
const SKU_GAP = 26;

type Header = { name: (typeof HEADER_NAMES)[number]; center: number };

function clusterLines(items: PdfTextItem[]) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfTextItem[][] = [];
  for (const item of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(line[0].y - item.y) <= 2) {
      line.push(item);
    } else {
      lines.push([item]);
    }
  }
  for (const line of lines) line.sort((a, b) => a.x - b.x);
  return lines;
}

function columnOf(item: PdfTextItem, headers: Header[]) {
  const center = item.x + item.width / 2;
  let best = headers[0];
  let distance = Infinity;
  for (const header of headers) {
    const gap = Math.abs(center - header.center);
    if (gap < distance) {
      distance = gap;
      best = header;
    }
  }
  return best.name;
}

function lineHeight(line: PdfTextItem[]) {
  const heights = line.map((item) => item.height ?? 0).filter((height) => height > 0);
  return heights.length ? Math.max(...heights) : 0;
}

function lineText(line: PdfTextItem[], headers: Header[], column: Header['name']) {
  return line
    .filter((item) => columnOf(item, headers) === column)
    .map((item) => item.str.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reads one page of the variance summary printout. New stock is the quantity
 * that was counted. The SKU is the line printed under the product name.
 * Later pages of the same print reuse the column positions from the first page.
 */
export function rowsFromPdfPage(
  items: PdfTextItem[],
  inheritedHeaders?: Header[],
): {
  rows: VarianceSummaryRow[];
  headers?: Header[];
  /** Product-column lines above the first counted row, top to bottom. */
  leading: { text: string; height: number }[];
  /** Counted row whose SKU is printed at the top of the next page. */
  dangling?: Omit<VarianceSummaryRow, 'sku'>;
} {
  const lines = clusterLines(items.filter((item) => item.str.trim()));
  const headerLine = lines.find((line) =>
    line.some((item) => item.str.trim() === 'NEW STOCK'),
  );
  const detected = headerLine
    ? HEADER_NAMES.flatMap((name) => {
        const item = headerLine.find((entry) => entry.str.trim() === name);
        if (!item) return [];
        return [{ name, center: item.x + item.width / 2 }];
      })
    : [];
  const headers = detected.length === HEADER_NAMES.length ? detected : inheritedHeaders;
  if (!headers) {
    return { rows: [], headers: inheritedHeaders, leading: [] };
  }

  const rows: VarianceSummaryRow[] = [];
  const content = headerLine ? lines.filter((line) => line !== headerLine) : lines;
  const firstCounted = content.findIndex((line) =>
    COUNT.test(lineText(line, headers, 'NEW STOCK')),
  );
  const firstCountedY = firstCounted >= 0 ? content[firstCounted][0].y : 0;
  const leading =
    firstCounted < 0
      ? []
      : content
          .slice(0, firstCounted)
          .filter((line) => {
            const gap = line[0].y - firstCountedY;
            return gap > 2 && gap <= SKU_GAP && Boolean(lineText(line, headers, 'PRODUCT'));
          })
          .map((line) => ({
            text: lineText(line, headers, 'PRODUCT'),
            height: lineHeight(line),
          }));
  let dangling: Omit<VarianceSummaryRow, 'sku'> | undefined;

  for (let index = 0; index < content.length; index += 1) {
    const line = content[index];
    const quantityText = lineText(line, headers, 'NEW STOCK');
    const name = lineText(line, headers, 'PRODUCT');
    if (!COUNT.test(quantityText) || !name || name === 'PRODUCT') continue;

    const stockText = lineText(line, headers, 'STOCK AT COUNT');
    const stockAtCount = STOCK.test(stockText) ? Number(stockText) : null;
    const nameY = line[0].y;
    const following: PdfTextItem[][] = [];
    let cursorY = nameY;
    for (const candidate of content.slice(index + 1)) {
      const gap = cursorY - candidate[0].y;
      if (gap > LINE_STEP) break;
      const candidateName = lineText(candidate, headers, 'PRODUCT');
      const candidateQuantity = lineText(candidate, headers, 'NEW STOCK');
      if (candidateName && COUNT.test(candidateQuantity)) break;
      if (candidateName) following.push(candidate);
      cursorY = candidate[0].y;
    }
    const nameHeight = lineHeight(line);
    const skuLines = nameHeight
      ? following.filter((candidate) => {
          const height = lineHeight(candidate);
          return height > 0 && height < nameHeight * 0.95;
        })
      : [];
    const skuParts = skuLines.length > 0 ? skuLines : following.slice(-1);
    const sku = skuParts
      .map((candidate) => lineText(candidate, headers, 'PRODUCT'))
      .filter(Boolean)
      .join(' ');
    const firstSku = skuParts[0];
    const wraps = following
      .filter((candidate) => !firstSku || candidate[0].y > firstSku[0].y)
      .map((candidate) => lineText(candidate, headers, 'PRODUCT'))
      .filter(Boolean);
    const fullName = wraps.length ? `${name} ${wraps.join(' ')}` : name;
    if (!sku) {
      const laterCounted = content.slice(index + 1).some((candidate) => {
        const gap = nameY - candidate[0].y;
        return gap > 2 && COUNT.test(lineText(candidate, headers, 'NEW STOCK'));
      });
      if (!laterCounted) {
        dangling = {
          name: fullName,
          quantity: Number(quantityText),
          stockAtCount,
        };
      }
      continue;
    }
    rows.push({
      sku,
      name: fullName,
      quantity: Number(quantityText),
      stockAtCount,
    });
  }
  return { rows, headers, leading, dangling };
}

export function collapseSummaryRows(rows: VarianceSummaryRow[]) {
  const bySku = new Map<string, VarianceSummaryRow>();
  const conflicts = new Set<string>();
  for (const row of rows) {
    const sku = row.sku.trim();
    if (!sku) continue;
    const current = bySku.get(sku);
    if (!current) {
      bySku.set(sku, { ...row, sku });
      continue;
    }
    if (
      current.quantity !== row.quantity ||
      current.stockAtCount !== row.stockAtCount
    ) {
      conflicts.add(sku);
    }
  }
  for (const sku of conflicts) bySku.delete(sku);
  return {
    rows: [...bySku.values()],
    conflicts: [...conflicts].sort(),
  };
}

/** The print time written on the page. */
export function printReference(text: string): Date | null {
  const found = PRINT_REFERENCE.exec(text);
  return found ? new Date(found[1]) : null;
}

export async function readVarianceSummaryPdf(
  buffer: Buffer,
): Promise<{ rows: VarianceSummaryRow[]; printedAt: Date | null }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const nodeRequire = createRequire(__filename);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    nodeRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ).href;

  const document = await pdfjs
    .getDocument({ data: new Uint8Array(buffer), verbosity: 0 })
    .promise;
  try {
    const rows: VarianceSummaryRow[] = [];
    let headers: Header[] | undefined;
    let carried: Omit<VarianceSummaryRow, 'sku'> | undefined;
    let printedAt: Date | null = null;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const items = content.items.flatMap((item) => {
        if (!('str' in item) || !item.str.trim()) return [];
        return [
          {
            str: item.str,
            x: item.transform[4],
            y: item.transform[5],
            width: item.width,
            height: item.height,
          },
        ];
      });
      printedAt ??= printReference(items.map((item) => item.str).join(''));
      const parsed = rowsFromPdfPage(items, headers);
      headers = parsed.headers ?? headers;
      if (carried && parsed.leading.length > 0) {
        const tallest = Math.max(...parsed.leading.map((line) => line.height), 0);
        const smaller = parsed.leading.filter(
          (line) => line.height > 0 && line.height < tallest * 0.95,
        );
        const parts = smaller.length > 0 ? smaller : parsed.leading;
        const sku = parts.map((line) => line.text).join(' ');
        const wrapped = parsed.leading
          .filter((line) => !parts.includes(line))
          .map((line) => line.text)
          .join(' ');
        if (sku) {
          rows.push({
            sku,
            name: wrapped ? `${carried.name} ${wrapped}` : carried.name,
            quantity: carried.quantity,
            stockAtCount: carried.stockAtCount,
          });
        }
      }
      carried = parsed.dangling;
      rows.push(...parsed.rows);
    }
    if (!printedAt) {
      // PDFs printed before the reference was added still carry the time the
      // browser made them.
      const { info } = await document.getMetadata();
      const created = (info as { CreationDate?: string }).CreationDate;
      printedAt = created ? pdfjs.PDFDateString.toDateObject(created) : null;
    }
    return { rows, printedAt };
  } finally {
    await document.destroy();
  }
}
