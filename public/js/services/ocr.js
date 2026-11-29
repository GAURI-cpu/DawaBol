/*
 * services/ocr.js — reading a photo of a bill, offline, with the vendored Tesseract.js (English, LSTM).
 * Loaded only when Stock › Bill scan reads a photo (about 7 MB, cached by the browser afterwards).
 *
 *   const lines = await ocrCanvas(canvas, p => bar.value = p)   → [{ text, words: [{ text, bbox, confidence }] }]
 *   preprocess(source) → a canvas ready for OCR: upright size ~2000 px wide, greyscale, contrast stretched
 */
const BASE = '/vendor/tesseract';
const abs = p => new URL(p, window.location.href).href;
let ready = null;
let onProgress = () => {};

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('could not load ' + src));
    document.head.appendChild(s);
  });
}

// One worker for the whole visit: the model loads once.
async function worker() {
  if (!ready) {
    ready = (async () => {
      await loadScript(BASE + '/tesseract.min.js');
      const w = await window.Tesseract.createWorker('eng', 1, {
        workerPath: abs(BASE + '/worker.min.js'),
        corePath: abs(BASE + '/core'),
        langPath: abs(BASE + '/lang'),
        gzip: true,
        logger: m => { if (m && typeof m.progress === 'number') onProgress(m.progress, m.status); }
      });
      // A bill is one block of table text; keep the spacing between words.
      await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      return w;
    })().catch(err => { ready = null; throw err; });
  }
  return ready;
}

export async function ocrCanvas(canvas, progress) {
  onProgress = progress || (() => {});
  const w = await worker();
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: true });
  const lines = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => lines.push({ text: l.text, words: l.words || [] }))));
  if (!lines.length && data.text) data.text.split('\n').forEach(text => lines.push({ text, words: [] }));
  return lines;
}

// Prepare a photo for OCR: about 2000 px wide, greyscale, the darkest 1 % black and the lightest 1 % white.
export function preprocess(source) {
  const w0 = source.videoWidth || source.naturalWidth || source.width, h0 = source.videoHeight || source.naturalHeight || source.height;
  const scale = Math.min(2.5, Math.max(1, 2000 / w0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * scale);
  canvas.height = Math.round(h0 * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
    d[i] = y; hist[y]++;
  }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (; lo < 255 && (acc += hist[lo]) < total * 0.01; lo++);
  acc = 0;
  for (; hi > 0 && (acc += hist[hi]) < total * 0.01; hi--);
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return canvas;
}
