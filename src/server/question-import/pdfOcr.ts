import path from 'node:path';
import { createRequire } from 'node:module';

export const MAX_OCR_PDF_PAGES = 300;
const MIN_TEXT_CHARS = 20;
const MIN_TEXT_WORDS = 4;
const MIN_UNIQUE_WORD_RATIO = 0.35;
const OCR_RENDER_SCALE = 2;
const OCR_LOW_CONFIDENCE = 82;
const QUESTION_MARKER = /^\s*(?:Q(?:UESTION)?\s*)?\d{1,3}\s*[.)]/im;

type PdfTextItem = {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
};

type TextBlockLine = {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
};

type OcrWord = TextBlockLine & { rowKey: string };

export type SourceRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
  coordinateSpace: 'normalized_page';
  confidence: number | null;
  origin: 'ocr' | 'administrator';
};

export type QuestionSourceRegion = { questionNumber: string; region: SourceRegion };

type PdfPageResult = {
  page: number;
  text: string;
  questionRegions: QuestionSourceRegion[];
  confidence: number | null;
  ocrUsed: boolean;
  hasTextLayer: boolean;
  hasRasterImages: boolean;
  warnings: string[];
};

type PdfExtractionResult = {
  pages: PdfPageResult[];
  pageCount: number;
  warnings: string[];
};

const require = createRequire(path.resolve(process.cwd(), 'package.json'));

export function hasUsablePdfTextLayer(value: string): boolean {
  const words = value.toLowerCase().match(/[a-z0-9]+(?:['’][a-z0-9]+)?/g) || [];
  const alphanumericCount = value.replace(/[^a-z0-9]/gi, '').length;
  if (alphanumericCount < MIN_TEXT_CHARS || words.length < MIN_TEXT_WORDS) return false;
  const uniqueRatio = new Set(words).size / words.length;
  return uniqueRatio >= MIN_UNIQUE_WORD_RATIO;
}

/**
 * Rebuild a page's text in reading order. Text streams from two-column PDFs
 * often interleave lines by vertical position; this groups by the visible
 * center gutter and reads the left column top-to-bottom before the right.
 */
export function orderPdfTextItems(items: PdfTextItem[], pageWidth: number, pageHeight: number): string {
  const placed = items
    .filter((item) => typeof item.str === 'string' && item.str.trim() && item.transform?.length === 6)
    .map((item) => {
      const x = Number(item.transform![4]);
      const y = pageHeight - Number(item.transform![5]);
      return {
        text: String(item.str).trim(),
        x,
        y,
        width: Math.max(0, Number(item.width) || 0),
      };
    });
  if (!placed.length) return '';

  const body = placed.filter((item) => item.y >= pageHeight * 0.1 && item.y <= pageHeight * 0.9);
  const split = findTextGutter(
    body.map((item) => ({ x0: item.x, x1: item.x + item.width })),
    pageWidth,
  );
  const toLines = (source: typeof placed) => {
    const sorted = [...source].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: Array<{ y: number; values: typeof placed }> = [];
    for (const item of sorted) {
      let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 3);
      if (!line) {
        line = { y: item.y, values: [] };
        lines.push(line);
      }
      line.values.push(item);
    }
    return lines
      .sort((a, b) => a.y - b.y)
      .map((line) =>
        line.values
          .sort((a, b) => a.x - b.x)
          .map((item) => item.text)
          .join(' ')
          .trim(),
      )
      .filter(Boolean);
  };
  if (split === null) return toLines(placed).join('\n');

  const left: typeof placed = [];
  const right: typeof placed = [];
  const spanning: typeof placed = [];
  for (const item of placed) {
    if (item.x < split && item.x + item.width > split) spanning.push(item);
    else if (item.x + item.width / 2 < split) left.push(item);
    else right.push(item);
  }
  const leftLines = toLines(left);
  const rightLines = toLines(right);
  const spanLines = toLines(spanning);
  const topSpan = spanning.filter((item) => item.y < pageHeight * 0.16);
  const bottomSpan = spanning.filter((item) => item.y > pageHeight * 0.84);
  const middleSpan = spanning.filter((item) => item.y >= pageHeight * 0.16 && item.y <= pageHeight * 0.84);
  return (
    [...toLines(topSpan), ...leftLines, ...toLines(middleSpan), ...rightLines, ...toLines(bottomSpan)].join('\n') ||
    spanLines.join('\n')
  );
}

/** Rebuild Tesseract line blocks in visual reading order, respecting columns. */
export function orderOcrLines(lines: TextBlockLine[], pageWidth: number, pageHeight: number): string {
  const valid = lines.filter((line) => line.text.trim() && line.bbox.x1 > line.bbox.x0 && line.bbox.y1 > line.bbox.y0);
  if (!valid.length) return '';
  const split = findTextGutter(
    valid.map((line) => ({ x0: line.bbox.x0, x1: line.bbox.x1 })),
    pageWidth,
  );
  const sortedLines = (source: TextBlockLine[]) =>
    [...source].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0).map((line) => line.text.trim());
  if (split === null) return sortedLines(valid).join('\n');

  const top = valid.filter((line) => line.bbox.y1 < pageHeight * 0.08);
  const bottom = valid.filter((line) => line.bbox.y0 > pageHeight * 0.94);
  const body = valid.filter((line) => !top.includes(line) && !bottom.includes(line));
  const left = body.filter((line) => line.bbox.x1 <= split);
  const right = body.filter((line) => line.bbox.x0 >= split);
  const spans = body.filter((line) => !left.includes(line) && !right.includes(line));
  if (left.length < 3 || right.length < 3) return sortedLines(valid).join('\n');
  return [
    ...sortedLines(top),
    ...sortedLines(left),
    ...sortedLines(spans),
    ...sortedLines(right),
    ...sortedLines(bottom),
  ].join('\n');
}

/**
 * Tesseract's page-level text is unreliable for WAEC's side-by-side columns:
 * it often merges matching baselines from both columns into a single line.
 * TSV retains word rectangles, so split each TSV row at the actual central gap
 * and read the complete left column before the right column.
 */
export function orderOcrTsv(tsv: string, pageWidth: number, pageHeight: number): string {
  const words: OcrWord[] = [];
  for (const row of tsv.split(/\r?\n/).slice(1)) {
    const fields = row.split('\t');
    if (fields.length < 12 || fields[0] !== '5') continue;
    const text = fields.slice(11).join('\t').trim();
    const [block, paragraph, line] = fields.slice(2, 5).map(Number);
    const [x0, y0, width, height, confidence] = fields.slice(6, 11).map(Number);
    if (
      !text ||
      ![block, paragraph, line, x0, y0, width, height].every(Number.isFinite) ||
      width <= 0 ||
      height <= 0 ||
      x0 > pageWidth * 1.05 ||
      y0 > pageHeight * 1.05
    )
      continue;
    words.push({
      text,
      confidence: Number.isFinite(confidence) ? confidence : 0,
      bbox: { x0, y0, x1: x0 + width, y1: y0 + height },
      rowKey: `${block}:${paragraph}:${line}`,
    });
  }
  if (!words.length) return '';

  const rows = new Map<string, OcrWord[]>();
  for (const word of words) {
    const row = rows.get(word.rowKey) || [];
    row.push(word);
    rows.set(word.rowKey, row);
  }
  const orderedRows = [...rows.values()].map((row) => row.sort((a, b) => a.bbox.x0 - b.bbox.x0));
  const rowY = (row: OcrWord[]) => row.reduce((sum, word) => sum + (word.bbox.y0 + word.bbox.y1) / 2, 0) / row.length;
  // Use the first actual numbered-item marker as the layout transition. This
  // keeps the full-width instructions/example above the objective questions
  // intact, while allowing same-baseline questions in separate columns to be
  // split even when OCR emits them under one Tesseract line id.
  const questionRows = orderedRows.filter((row) => row.some((word) => /^(?:\d{1,3})[.,)]$/.test(word.text)));
  const firstQuestionY = questionRows.length ? Math.min(...questionRows.map(rowY)) : pageHeight * 0.35;
  const questionWords = words.filter((word) => word.bbox.y0 >= firstQuestionY - 4 && word.bbox.y1 <= pageHeight * 0.92);
  const gutter = findTextGutter(
    (questionWords.length ? questionWords : words).map(({ bbox }) => ({ x0: bbox.x0, x1: bbox.x1 })),
    pageWidth,
  );
  const textFor = (row: OcrWord[]) =>
    row
      .map((word) => word.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  const isPageFurniture = (text: string) =>
    /^(?:[&@{}]*\s*)?(?:FROM\s+)?WWW\.MYSCHOOLBROD\.COM\.NG\b|^(?:[&@{}]*\s*)?MYSCHOOLBROD\b|^FOR ENQUIRIES\b|^INFO@MYSCHOOLBROD\.COM\.NG\b|^\d{1,2}\s*\/\s*15$/i.test(
      text.trim(),
    );
  const prelude = orderedRows
    .filter((row) => rowY(row) < firstQuestionY)
    .sort((a, b) => rowY(a) - rowY(b))
    .map(textFor)
    .filter((text) => !isPageFurniture(text));
  const left: Array<{ y: number; text: string }> = [];
  const right: Array<{ y: number; text: string }> = [];
  const spanning: Array<{ y: number; text: string }> = [];
  for (const row of orderedRows.filter((candidate) => rowY(candidate) >= firstQuestionY)) {
    if (gutter === null) {
      const sorted = [...row].sort((a, b) => a.bbox.x0 - b.bbox.x0);
      spanning.push({ y: rowY(row), text: textFor(sorted) });
      continue;
    }
    const leftWords = row.filter((word) => (word.bbox.x0 + word.bbox.x1) / 2 < gutter - pageWidth * 0.015);
    const rightWords = row.filter((word) => (word.bbox.x0 + word.bbox.x1) / 2 > gutter + pageWidth * 0.015);
    const centerWords = row.filter((word) => !leftWords.includes(word) && !rightWords.includes(word));
    if (leftWords.length) {
      const text = textFor(leftWords);
      if (text && !isPageFurniture(text)) left.push({ y: rowY(row), text });
    }
    if (rightWords.length) {
      const text = textFor(rightWords);
      if (text && !isPageFurniture(text)) right.push({ y: rowY(row), text });
    }
    if (centerWords.length) {
      const centerText = textFor(centerWords);
      if (centerText && !/^[|¦_~.\-–—]+$/.test(centerText) && !isPageFurniture(centerText))
        spanning.push({ y: rowY(row), text: centerText });
    }
  }
  const sortRows = (items: Array<{ y: number; text: string }>) =>
    items
      .sort((a, b) => a.y - b.y)
      .map((item) => item.text)
      .filter(Boolean);
  return [...prelude, ...sortRows(left), ...sortRows(spanning), ...sortRows(right)].join('\n');
}

function findTextGutter(items: Array<{ x0: number; x1: number }>, pageWidth: number): number | null {
  const usable = items.filter((item) => item.x1 - item.x0 < pageWidth * 0.56);
  let best: { gap: number; split: number; left: number; right: number } | null = null;
  for (let split = pageWidth * 0.34; split <= pageWidth * 0.66; split += pageWidth * 0.01) {
    const left = usable.filter((item) => (item.x0 + item.x1) / 2 < split).length;
    const right = usable.length - left;
    if (left < 3 || right < 3) continue;
    const nearestLeft = Math.max(...usable.filter((item) => (item.x0 + item.x1) / 2 < split).map((item) => item.x1));
    const nearestRight = Math.min(...usable.filter((item) => (item.x0 + item.x1) / 2 >= split).map((item) => item.x0));
    const gap = nearestRight - nearestLeft;
    if (gap > pageWidth * 0.015 && (!best || gap > best.gap)) best = { gap, split, left, right };
  }
  return best?.split ?? null;
}

/**
 * Recover question-region hints only from actual Tesseract word rectangles.
 * Regions are column-bounded vertical bands between detected numbered markers;
 * no rectangle is emitted when a numbered marker could not be located.
 */
export function questionRegionsFromTsv(
  tsv: string,
  width: number,
  height: number,
  offset: { x?: number; y?: number; pageWidth?: number; pageHeight?: number; singleColumn?: boolean } = {},
): QuestionSourceRegion[] {
  const pageWidth = offset.pageWidth ?? width;
  const pageHeight = offset.pageHeight ?? height;
  const offsetX = offset.x ?? 0;
  const offsetY = offset.y ?? 0;
  type WordBox = { text: string; x0: number; y0: number; x1: number; y1: number; confidence: number };
  const lines = new Map<string, WordBox[]>();
  for (const row of tsv.split(/\r?\n/).slice(1)) {
    const fields = row.split('\t');
    if (fields.length < 12 || fields[0] !== '5') continue;
    const text = fields.slice(11).join('\t').trim();
    const [x, y, w, h, confidence] = fields.slice(6, 11).map(Number);
    if (!text || ![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    const key = `${fields[2]}:${fields[3]}:${fields[4]}`;
    const words = lines.get(key) || [];
    words.push({ text, x0: x + offsetX, y0: y + offsetY, x1: x + w + offsetX, y1: y + h + offsetY, confidence });
    lines.set(key, words);
  }
  const ordered = [...lines.values()]
    .map((words) => words.sort((a, b) => a.x0 - b.x0))
    .sort((a, b) => a[0].y0 - b[0].y0);
  const markerLines = ordered.flatMap((words) => {
    const text = words
      .map((word) => word.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const marker = /^(?:Q(?:UESTION)?\s*)?(\d{1,3})\s*[.)](?:\s|$)/i.exec(text);
    if (!marker) return [];
    return [
      {
        number: String(Number(marker[1])),
        words,
        y0: Math.min(...words.map((word) => word.y0)),
        y1: Math.max(...words.map((word) => word.y1)),
        x0: Math.min(...words.map((word) => word.x0)),
        x1: Math.max(...words.map((word) => word.x1)),
      },
    ];
  });
  if (!markerLines.length) return [];

  const allBoxes = ordered.flat().filter((word) => word.y0 >= offsetY && word.y1 <= offsetY + height);
  const gutter = offset.singleColumn
    ? null
    : findTextGutter(
        allBoxes.map((word) => ({ x0: word.x0, x1: word.x1 })),
        pageWidth,
      );
  const columnFor = (marker: (typeof markerLines)[number]) =>
    gutter !== null && (marker.x0 + marker.x1) / 2 >= gutter ? 'right' : 'left';
  const result: QuestionSourceRegion[] = [];
  for (const marker of markerLines) {
    const column = columnFor(marker);
    const next = markerLines.find((candidate) => columnFor(candidate) === column && candidate.y0 > marker.y0);
    const y0 = Math.max(0, marker.y0);
    const wordsInBand = allBoxes.filter(
      (word) =>
        (gutter === null ||
          (column === 'left' ? (word.x0 + word.x1) / 2 < gutter : (word.x0 + word.x1) / 2 >= gutter)) &&
        word.y0 >= y0 &&
        word.y0 < (next?.y0 ?? pageHeight),
    );
    if (!wordsInBand.length) continue;
    const x0 = Math.max(0, Math.min(...wordsInBand.map((word) => word.x0)));
    const x1 = Math.min(pageWidth, Math.max(...wordsInBand.map((word) => word.x1)));
    const y1 = Math.min(pageHeight, Math.max(marker.y1, ...wordsInBand.map((word) => word.y1)));
    if (!(x1 > x0 && y1 > y0)) continue;
    const region = {
      x: Number((x0 / pageWidth).toFixed(5)),
      y: Number((y0 / pageHeight).toFixed(5)),
      width: Number(((x1 - x0) / pageWidth).toFixed(5)),
      height: Number(((y1 - y0) / pageHeight).toFixed(5)),
      coordinateSpace: 'normalized_page' as const,
      confidence:
        Number.isFinite(marker.words[0].confidence) && marker.words[0].confidence >= 0
          ? marker.words[0].confidence
          : null,
      origin: 'ocr' as const,
    };
    result.push({ questionNumber: marker.number, region });
  }
  return result;
}

async function createOcrWorker() {
  const tesseract = await import('tesseract.js');
  const canvasPackage = require('@napi-rs/canvas') as {
    DOMMatrix?: unknown;
    ImageData?: unknown;
    Path2D?: unknown;
    createCanvas: (
      width: number,
      height: number,
    ) => {
      width: number;
      height: number;
      getContext: (kind: '2d') => {
        drawImage: (...args: number[]) => void;
        getImageData: (...args: number[]) => { data: Uint8ClampedArray };
      };
      toBuffer: (type: string) => Buffer;
    };
  };
  if (canvasPackage.DOMMatrix) (globalThis as { DOMMatrix?: unknown }).DOMMatrix = canvasPackage.DOMMatrix;
  if (canvasPackage.ImageData) (globalThis as { ImageData?: unknown }).ImageData = canvasPackage.ImageData;
  if (canvasPackage.Path2D) (globalThis as { Path2D?: unknown }).Path2D = canvasPackage.Path2D;

  const lang = require('@tesseract.js-data/eng') as { langPath: string; gzip: boolean };
  const corePath = path.join(path.dirname(require.resolve('tesseract.js-core')), 'tesseract-core-simd-lstm.wasm.js');
  const worker = await tesseract.createWorker('eng', tesseract.OEM.LSTM_ONLY, {
    langPath: lang.langPath,
    gzip: lang.gzip,
    corePath,
    cacheMethod: 'none',
    logger: () => undefined,
    errorHandler: () => undefined,
  });
  await worker.setParameters({
    tessedit_pageseg_mode: tesseract.PSM.AUTO,
    preserve_interword_spaces: '1',
  });
  return { worker, canvasPackage, tesseract };
}

/** Render one page of the retained PDF for the authenticated admin review UI.
 * The browser receives a bounded PNG rather than the PDF.js runtime; the stored
 * PDF bytes are never altered. */
export async function renderPdfPagePreview(buffer: Buffer, pageNumber: number): Promise<Buffer> {
  const canvasPackage = require('@napi-rs/canvas') as {
    DOMMatrix?: unknown;
    ImageData?: unknown;
    Path2D?: unknown;
    createCanvas: (
      width: number,
      height: number,
    ) => {
      width: number;
      height: number;
      getContext: (kind: '2d') => CanvasRenderingContext2D;
      toBuffer: (type: string) => Buffer;
    };
  };
  if (canvasPackage.DOMMatrix) (globalThis as { DOMMatrix?: unknown }).DOMMatrix = canvasPackage.DOMMatrix;
  if (canvasPackage.ImageData) (globalThis as { ImageData?: unknown }).ImageData = canvasPackage.ImageData;
  if (canvasPackage.Path2D) (globalThis as { Path2D?: unknown }).Path2D = canvasPackage.Path2D;

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true, stopAtErrors: false });
  try {
    const document = await task.promise;
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > document.numPages) {
      throw new Error('The requested page is outside the original PDF.');
    }
    const page = await document.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 920 / baseViewport.width, 1400 / baseViewport.height);
    const viewport = page.getViewport({ scale });
    const canvas = canvasPackage.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport }).promise;
    return canvas.toBuffer('image/png');
  } finally {
    await task.destroy();
  }
}

/** Crop a manually reviewed normalized diagram region without resampling it. */
export async function renderPdfRegionPreview(
  buffer: Buffer,
  pageNumber: number,
  region: { x: number; y: number; width: number; height: number; coordinateSpace: 'normalized_page' },
): Promise<Buffer> {
  if (
    region.coordinateSpace !== 'normalized_page' ||
    ![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
    region.x < 0 ||
    region.y < 0 ||
    region.width <= 0 ||
    region.height <= 0 ||
    region.x + region.width > 1.001 ||
    region.y + region.height > 1.001
  )
    throw new Error('Invalid reviewed figure region.');
  const canvasPackage = require('@napi-rs/canvas') as {
    loadImage: (input: Buffer) => Promise<{ width: number; height: number }>;
    createCanvas: (
      width: number,
      height: number,
    ) => {
      getContext: (kind: '2d') => CanvasRenderingContext2D;
      toBuffer: (type: string) => Buffer;
    };
  };
  const page = await renderPdfPagePreview(buffer, pageNumber);
  const image = await canvasPackage.loadImage(page);
  const left = Math.max(0, Math.floor(region.x * image.width));
  const top = Math.max(0, Math.floor(region.y * image.height));
  const right = Math.min(image.width, Math.ceil((region.x + region.width) * image.width));
  const bottom = Math.min(image.height, Math.ceil((region.y + region.height) * image.height));
  const width = right - left;
  const height = bottom - top;
  if (width < 2 || height < 2 || width * height > 4_000_000)
    throw new Error('Reviewed figure crop is outside safe bounds.');
  const canvas = canvasPackage.createCanvas(width, height);
  canvas.getContext('2d').drawImage(image as CanvasImageSource, left, top, width, height, 0, 0, width, height);
  return canvas.toBuffer('image/png');
}

/**
 * Read a PDF page-by-page. Pages with a sparse/repetitive text layer are OCRed;
 * native text remains the preferred source. The original bytes are never
 * modified. OCR output is explicitly marked as unverified for human review.
 */
function tsvPhraseTop(tsv: string, phrase: RegExp): number | null {
  const rows = new Map<string, { y: number; text: string[] }>();
  for (const row of tsv.split(/\r?\n/).slice(1)) {
    const fields = row.split('\t');
    if (fields.length < 12 || fields[0] !== '5') continue;
    const key = `${fields[2]}:${fields[3]}:${fields[4]}`;
    const current = rows.get(key) || { y: Number(fields[7]), text: [] };
    current.y = Math.min(current.y, Number(fields[7]));
    current.text.push(fields.slice(11).join('\t'));
    rows.set(key, current);
  }
  for (const row of rows.values()) {
    if (phrase.test(row.text.join(' ').replace(/\s+/g, ' ').trim())) return row.y;
  }
  return null;
}

export async function extractPdfPageText(buffer: Buffer): Promise<PdfExtractionResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  let task: ReturnType<typeof pdfjs.getDocument> | null = null;
  let ocrRuntime: Awaited<ReturnType<typeof createOcrWorker>> | null = null;
  const pages: PdfPageResult[] = [];
  const warnings: string[] = [];
  let objectiveSectionStarted = false;
  try {
    task = pdfjs.getDocument({ data: bytes, useSystemFonts: true, stopAtErrors: false });
    const document = await task.promise;
    if (document.numPages > MAX_OCR_PDF_PAGES) {
      throw new Error(
        `This PDF has ${document.numPages} pages; the page limit is ${MAX_OCR_PDF_PAGES}. Split the file before importing.`,
      );
    }
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const [content, operators] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
      const view = page.view as number[];
      const width = view[2] - view[0];
      const height = view[3] - view[1];
      const text = orderPdfTextItems(content.items as PdfTextItem[], width, height);
      const hasTextLayer = hasUsablePdfTextLayer(text);
      const imageOps = new Set<number>([
        pdfjs.OPS.paintImageXObject,
        pdfjs.OPS.paintInlineImageXObject,
        pdfjs.OPS.paintImageMaskXObject,
        pdfjs.OPS.paintImageMaskXObjectGroup,
      ]);
      const hasRasterImages = operators.fnArray.some((op: number) => imageOps.has(op));
      const pageWarnings: string[] = [];
      const pageContainsQuestions = QUESTION_MARKER.test(text);
      let pageText = text;
      let confidence: number | null = hasTextLayer ? 100 : null;
      let ocrUsed = false;
      let questionRegions: QuestionSourceRegion[] = [];
      if (!hasTextLayer || (hasRasterImages && !pageContainsQuestions)) {
        if (!ocrRuntime) ocrRuntime = await createOcrWorker();
        const viewport = page.getViewport({ scale: OCR_RENDER_SCALE });
        const canvas = ocrRuntime.canvasPackage.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const canvasContext = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext, viewport }).promise;
        const result = await ocrRuntime.worker.recognize(
          canvas.toBuffer('image/png'),
          { rotateAuto: true },
          { tsv: true },
        );
        const ocrData = result.data as unknown as { confidence?: number; text?: string; tsv?: string };
        questionRegions = questionRegionsFromTsv(ocrData.tsv || '', canvas.width, canvas.height);
        const fullPageText = orderOcrTsv(ocrData.tsv || '', canvas.width, canvas.height) || ocrData.text || '';
        const questionStart = /now\s+answer\s+(?:the\s+)?following\s+questions\s*\.?/i.exec(
          ocrData.text || fullPageText,
        );
        const startsObjectiveSection = Boolean(questionStart);
        if (startsObjectiveSection) objectiveSectionStarted = true;
        const pageQuestionMarkerCount = (fullPageText.match(/^\s*\d{1,3}\s*[.,)]\s+\S/gm) || []).length;
        const useColumnCrops = Boolean(
          ocrRuntime && objectiveSectionStarted && (startsObjectiveSection || pageQuestionMarkerCount >= 2),
        );
        if (useColumnCrops) {
          const anchorY = startsObjectiveSection
            ? tsvPhraseTop(ocrData.tsv || '', /now\s+answer\s+(?:the\s+)?following\s+questions/i)
            : null;
          const cropTop = Math.max(0, Math.min(canvas.height - 1, anchorY === null ? 0 : Math.ceil(anchorY + 32)));
          const cropHeight = canvas.height - cropTop;
          const splitX = Math.floor(canvas.width / 2);
          const overlap = 6;
          const recognizeColumn = async (x: number, cropWidth: number) => {
            const columnCanvas = ocrRuntime!.canvasPackage.createCanvas(cropWidth, cropHeight);
            const context = columnCanvas.getContext('2d') as unknown as CanvasRenderingContext2D;
            context.drawImage(
              canvas as unknown as CanvasImageSource,
              x,
              cropTop,
              cropWidth,
              cropHeight,
              0,
              0,
              cropWidth,
              cropHeight,
            );
            await ocrRuntime!.worker.setParameters({ tessedit_pageseg_mode: ocrRuntime!.tesseract.PSM.SINGLE_COLUMN });
            const columnResult = await ocrRuntime!.worker.recognize(
              columnCanvas.toBuffer('image/png'),
              { rotateAuto: false },
              { tsv: true },
            );
            const data = columnResult.data as unknown as { confidence?: number; text?: string; tsv?: string };
            columnCanvas.width = 0;
            columnCanvas.height = 0;
            const regions = questionRegionsFromTsv(data.tsv || '', cropWidth, cropHeight, {
              x,
              y: cropTop,
              pageWidth: canvas.width,
              pageHeight: canvas.height,
              singleColumn: true,
            });
            return {
              text: orderOcrTsv(data.tsv || '', cropWidth, cropHeight) || data.text || '',
              confidence: Number.isFinite(data.confidence) ? data.confidence! : null,
              regions,
            };
          };
          const leftColumn = await recognizeColumn(0, Math.min(canvas.width, splitX + overlap));
          const rightColumn = await recognizeColumn(
            Math.max(0, splitX - overlap),
            canvas.width - Math.max(0, splitX - overlap),
          );
          const regionByNumber = new Map<string, QuestionSourceRegion>();
          for (const region of [...leftColumn.regions, ...rightColumn.regions]) {
            const previous = regionByNumber.get(region.questionNumber);
            if (!previous || (region.region.confidence ?? -1) > (previous.region.confidence ?? -1))
              regionByNumber.set(region.questionNumber, region);
          }
          questionRegions = [...regionByNumber.values()].sort(
            (a, b) => Number(a.questionNumber) - Number(b.questionNumber),
          );
          await ocrRuntime.worker.setParameters({ tessedit_pageseg_mode: ocrRuntime.tesseract.PSM.AUTO });
          const prelude = startsObjectiveSection
            ? (ocrData.text || fullPageText).slice(0, questionStart!.index + questionStart![0].length)
            : '';
          pageText = [prelude, leftColumn.text, rightColumn.text].filter(Boolean).join('\n');
          const confidences = [leftColumn.confidence, rightColumn.confidence].filter(
            (value): value is number => value !== null,
          );
          confidence = confidences.length
            ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
            : null;
          pageWarnings.push(
            `Two-column OCR was applied to source page ${pageNumber}; compare line breaks and choices with the original.`,
          );
        } else {
          pageText = fullPageText;
          confidence = Number.isFinite(ocrData.confidence) ? ocrData.confidence! : null;
        }
        ocrUsed = true;
        pageWarnings.push(
          `OCR was used on source page ${pageNumber}; compare wording, symbols and options with the original.`,
        );
        if (hasTextLayer && pageContainsQuestions) {
          pageText = `${text}\n${pageText}`;
          pageWarnings.push(
            `Native text and OCR overlap on source page ${pageNumber}; verify and de-duplicate repeated text.`,
          );
        }
        if (confidence !== null && confidence < OCR_LOW_CONFIDENCE) {
          pageWarnings.push(`Low OCR confidence (${confidence.toFixed(1)}%) on source page ${pageNumber}.`);
        }
        if (pageText.replace(/[^a-z0-9]/gi, '').length < MIN_TEXT_CHARS) {
          pageWarnings.push(
            `OCR found little readable text on source page ${pageNumber}; account for this page during reconciliation.`,
          );
        }
        canvas.width = 0;
        canvas.height = 0;
      }
      if (hasRasterImages) {
        pageWarnings.push(
          `Source page ${pageNumber} contains raster imagery; diagrams must be checked against the original paper.`,
        );
      }
      pages.push({
        page: pageNumber,
        text: pageText,
        questionRegions,
        confidence,
        ocrUsed,
        hasTextLayer,
        hasRasterImages,
        warnings: pageWarnings,
      });
      warnings.push(...pageWarnings);
      page.cleanup();
    }
    await document.cleanup();
  } catch (error) {
    if (error instanceof Error && error.message.includes('page limit')) throw error;
    throw new Error('PDF page reading or OCR failed. Verify the original file and retry.', { cause: error });
  } finally {
    await ocrRuntime?.worker.terminate();
    await task?.destroy();
  }
  return { pages, pageCount: pages.length, warnings: [...new Set(warnings)] };
}

export function extractionConfidenceBand(confidence: number | null): 'native_text' | 'high' | 'review' | 'low' {
  if (confidence === null) return 'low';
  if (confidence >= 92) return 'high';
  if (confidence >= OCR_LOW_CONFIDENCE) return 'review';
  return 'low';
}
