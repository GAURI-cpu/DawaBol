# Vendored libraries (served from /vendor, no CDN at runtime)

| Folder | Library | Version | Licence | Loaded |
|---|---|---|---|---|
| `qrcode-generator.js` | qrcode-generator (Kazuhiko Arase) | (as vendored earlier) | MIT (`qrcode-generator.LICENSE.txt`) | only when a UPI bill is shown |
| `pdfjs/` | pdf.js (`pdfjs-dist`), `pdf.min.mjs`, `pdf.worker.min.mjs`, `wasm/` image decoders | 6.5.438 | Apache-2.0 (`pdfjs/LICENSE`, `pdfjs/wasm/LICENSE_*`) | only when Stock › Bill scan opens a PDF |
| `tesseract/` | Tesseract.js (`tesseract.min.js`, `worker.min.js`) | 7.0.0 | Apache-2.0 (`tesseract/LICENSE.md`) | only when Bill scan reads a photo |
| `tesseract/core/` | tesseract.js-core, LSTM builds (relaxed SIMD, SIMD, plain; the browser picks one) | 7.0.0 | Apache-2.0 (`tesseract/core/LICENSE`) | with Tesseract.js |
| `tesseract/lang/` | English model `eng.traineddata.gz` (tessdata_best, int) | 4.0.0_best_int | Apache-2.0 / MIT (`tesseract/lang/LICENSE.txt`) | with Tesseract.js |

Files were copied unchanged from the npm packages (`npm pack`, no install scripts run).
