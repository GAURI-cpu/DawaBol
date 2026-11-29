/*
 * services/pdf.js — reading a PDF bill with the vendored pdf.js. Loaded only when a PDF is chosen.
 *
 *   const { lines, scanned } = await readPdf(file, p => ...)
 *     lines:   text with positions (parser/invoice.js linesFromPdfItems) when the PDF has text
 *     scanned: [canvas, …] page images when it has (almost) no text — those go through OCR instead
 */

import * as P from '../parser/index.js';

const BASE = '/vendor/pdfjs';
let lib = null;

async function pdfjs() {
  if (!lib) {
    lib = await import(BASE + '/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = BASE + '/pdf.worker.min.mjs';
  }
  return lib;
}

export async function readPdf(file, progress) {
  const report = progress || (() => {});
  const p = await pdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await p.getDocument({ data, wasmUrl: BASE + '/wasm/', isEvalSupported: false, disableFontFace: true }).promise;
  const pages = Math.min(doc.numPages, 10);
  const lines = [];
  let chars = 0;
  for (let n = 1; n <= pages; n++) {
    const page = await doc.getPage(n);
    const text = await page.getTextContent();
    chars += text.items.reduce((a, it) => a + (it.str || '').trim().length, 0);
    lines.push(...P.linesFromPdfItems(text.items));
    report(n / pages * 0.5);
  }
  if (chars >= 40) return { lines, scanned: [] };
  // A scanned PDF: draw each page (up to 4) as a picture for OCR.
  const scanned = [];
  for (let n = 1; n <= Math.min(pages, 4); n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    scanned.push(canvas);
  }
  return { lines: [], scanned };
}
