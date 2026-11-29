# Pharmi — the chemist speaks, the bill is done.

*Submitted in Round 1 of Scaler × Wispr Flow Build for Bharat as **DawaBol**; renamed to Pharmi.*

At a busy Indian chemist counter, billing means typing medicine names, strengths and quantities into slow software while customers wait. Pharmi lets the chemist say the whole order in one sentence — in Hindi, Hinglish or English — and turns it into a correct GST bill from the shop's own stock. It asks when it is unsure instead of guessing, and the chemist confirms every bill.

## Four tabs, one mic

| Tab | What is there |
|---|---|
| **Counter** | "Kitna hua?" — the big total while you calculate (sales save themselves as quick sales) · Bill → Checkout (payment, customer, doctor, discount, GST) · parchi check · one-tap top sellers |
| **Stock** | Search the ~2.4 lakh medicines · edit an item (stock, MRP, batch, expiry, Rx, GST) · voice stock-in · new medicine · CSV purchase list · **Scan purchase bill** (photo or PDF → review → stock batches) · **Voice sheet** (speak purchase rows, download Excel) · what came in today |
| **Alerts** 🔔 | Expired · expiring in 30 days · 31–90 days · sold out · low stock · returns per supplier · to-order list · MRP changes. The bell badge counts what needs action today. |
| **Today** | Sales summary · today's sales with Undo / "Bill do" · download the day's sales (CSV) · **Settings** at the bottom (shop details, voice and mic, export / import data) |

The mic sits in the same place on every tab and behaves the same way: **tap to start, tap to stop**; it also stops after 10 s of silence (or 60 s at most) and never restarts by itself. Any command works from any tab and switches tabs when needed — "expiry batao" opens Alerts, "stock aaya …" opens Stock. The **?** button lists every command; tap one to run it.

## A day with Pharmi

1. **Morning.** Open Pharmi. The splash says *"Good morning, Shivam Pharma! Today: 2 expired, 3 expiring this month."* The first time only, three skippable cards ask for your language, test the mic with "Dolo 650", and take your shop name.
2. **First customer.** Tap the mic: *"Dolo 650 do patta, Pan-D ek strip."* The total appears in big numbers and is read out (*"do sau painsath"*). Next customer? Just speak again — the sale saves itself (Undo for 10 s).
3. **A customer wants a bill.** *"Bill banao"* → Checkout. *"UPI se"*, *"Sharma ji ke liye"*, *"10 percent discount"*, *"haan"*. Print or WhatsApp it.
4. **A prescription.** *"Parchi check: Dolo 650, Ascoril … bas."* Pharmi shows what is in stock, which batch to give first (first-expiring, never an expired one), and same-salt medicines for what is missing. *"Bill bana do"* bills it; the rest goes on the to-order list.
5. **The supplier arrives.** *"Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028"* → the Stock tab shows the card; *"haan"*. Or open Stock › Voice sheet and read the whole invoice row by row, then download Excel and add it all to stock once.
5b. **A distributor's bill.** Stock › *Bill scan karein* (or *"purchase bill scan karo"*): take a photo (it counts 3-2-1), or upload a photo or the PDF. Pharmi reads it on this computer, matches every product, and shows a review — hard-to-read cells in amber, rows total against the bill total. Fix a cell by tapping it or saying *"teesri row expiry March 2028"*, *"row 5 hatao"*, then save: every row becomes a stock batch (with free strips, MRP, rate, GST, supplier and invoice), new medicines are created, and the same invoice is never added twice.
6. **Afternoon.** The bell shows 3. Alerts lists the expired batches grouped by supplier, ready to return, and what to reorder.
7. **Closing.** *"Aaj ka hisaab."* Today shows the total; download the day's sales as CSV for the accountant. The database backs itself up every day.

## Voice commands

Every command is matched by sound, so small recognition errors still work. Commands that delete something ask first ("Pakka? Haan bolo").

| Say | What happens | Also |
|---|---|---|
| **Sale** | | |
| kitna hua | Say the total | total kitna, total batao |
| bill banao | Open the bill (Checkout) | bill bana do, bill do |
| save karo / haan | Save the sale (or confirm a stock-in card) | ho gaya, theek hai |
| agla customer | Save and start the next sale | agla, next |
| undo | Undo the last quick sale (10 s) or the last line | galat, wapas karo |
| naya bill | New bill (asks first) | sab hatao, cancel |
| **Customer and payment** | | |
| Sharma ji ke liye | Customer on the bill | customer Sharma |
| Dr Mehta ki parchi | Doctor | doctor Mehta |
| UPI se | Payment: cash / UPI / card / udhaar | khate mein likh do |
| 10 percent discount | Discount (0–30 % or a flat amount) | 20 rupaye kam |
| Sharma ji wala pichla bill | Repeat a customer's last order | |
| **Print and share** | | |
| print karo | Print the bill (A5 or 80 mm) | print nikalo |
| whatsapp bhejo | Send the bill on WhatsApp | share karo |
| expiry report whatsapp karo | Expiry report on WhatsApp | expiry report bhejo |
| **Stock and reports** | | |
| expiry batao | Open Alerts and say the counts | kya expire ho raha hai |
| aaj ka hisaab | Today's summary | aaj ki sale |
| parchi check … bas | Check a prescription against stock | parchi dekho |
| Dolo 650 kitna bacha hai | Stock of one medicine | |
| Stock aaya: Telma 40 bees patte | Stock in (batch, expiry, MRP can be said too) | maal aaya |
| naya item Sugar Free Gold, MRP 185 | A medicine that is not in the list yet | |
| purchase bill scan karo | Scan a distributor's bill (photo or PDF) | bill ki photo lo, bill scan karo |
| teesri row expiry March 2028 / row 5 hatao | Fix the scanned bill before saving | row 4 free 2, pehli row gst 12 |
| **Screens** | | |
| stock kholo / alerts kholo / aaj kholo | Open a tab | stock tab, alert kholo |
| sheet kholo / settings kholo | Stock › Voice sheet / Today › Settings | |
| reset | Reset demo data (asks first) | |
| **Voice** | | |
| chup raho / dheere bolo / bolna shuru karo | Silent / Discreet / Normal replies | silent, discreet, normal |
| dark mode / light mode / auto theme | The look of the app | night mode, day mode |
| madad | This list | help, kya kya bol sakte hain |

## Run it

With Docker (recommended):

```sh
docker compose up --build        # or: docker-compose up --build
```

Without Docker (Node 20.19 or newer; there are no dependencies, so no `npm install`):

```sh
npm start                        # = node server.js
```

Then open **http://localhost:3000** in **Chrome or Edge** and allow the microphone. Voice input needs `localhost` or `https`; in other browsers type the order instead (keyboard button next to the mic).

`.env` is optional: `PORT`, and `GEMINI_API_KEY` reserved for experimental AI parsing — the app works fully without it. Data lives in `DB_DIR` (default `./data`; Docker: the `pharmi-data` volume).

## How it is built

```
 Browser (public/, native ES modules, no build step, no libraries)
 ┌───────────────────────────────────────────────────────────────────────┐
 │ main.js ─ splash / first run ─ 4 tabs (ui/shell.js)                    │
 │   voice/mic.js ──▶ voice/commands.js  ◀── typing, "?" help, examples   │
 │        │          (one router: command · question answer · order ·     │
 │        │           parchi check · sheet row)                           │
 │        ▼                                                               │
 │   parser/*  (Hindi / Hinglish / English → medicines, qty, dose, ...)   │
 │   screens/{counter,stock,alerts,today,settings,splash}                 │
 │   ui/components (Button, Chip, Card, ListRow, Badge, Sheet, Toast,     │
 │     EmptyState, NumberPad, SegmentedControl, SearchField, Table)       │
 │   state/store.js (one app state) · services/api.js (timeout, retry)    │
 └───────────────────────────────┬───────────────────────────────────────┘
                                 │ JSON over HTTP
 Server (server.js → src/, Node built-ins only)
 ┌───────────────────────────────▼───────────────────────────────────────┐
 │ http/router.js (errors as { error, code }, request log) · static.js    │
 │ routes/  stock match salt sales bills purchases sheets alerts          │
 │          settings catalogue export                                     │
 │ services/ matching (phonetic index) · salt · company · batches (FEFO)  │
 │          pricing (GST) · bills · items · alerts · sheets · xlsx · csv  │
 │          availability (parchi) · transfer (export / import)            │
 │          parser.js = the browser's parser, shared                      │
 │ db/store.js  db.json: atomic + debounced writes, schema version and    │
 │              migrations, daily gzipped backups (last 7)                │
 └───────────────────────────────────────────────────────────────────────┘
```

```
server.js                  start-up only
src/config.js              paths and limits from the environment
src/http/                  router, static files (gzip), body reading, validation
src/routes/                one file per API area
src/services/              the logic (matching, salt, batches, GST, bills, alerts, export …)
src/db/store.js            the database file
public/index.html          the single page
public/css/                tokens.css (all design tokens) · base · components · screens
public/js/                 main.js · state/ · services/ · voice/ · parser/ · ui/ · screens/ · i18n/
public/vendor/             QR code (UPI bills), pdf.js and Tesseract.js (Bill scan) — loaded only when used; licences in public/vendor/README.md
data/                      catalogue.json.gz (adapted dataset) · stock.demo.json (tests)
tests/                     npm test runs every *.test.js
tools/                     benchmark · ui-check (headless Chrome) · catalogue / stock / icon builders
```

## Tests and checks

```sh
npm test                    # every tests/*.test.js: parser, salt, server API, store migrations, i18n, voice, mic, counter
npm run benchmark           # accuracy on 2000 random medicines said 6 ways (normal, Hindi numbers, Devanagari, misheard, company, salt)
node tools/ui-check.js      # headless Chrome: first run, a sale, every tab at 360×740, 390×844 and 1280×800
```

`ui-check` checks no page scroll (only the main area scrolls), nothing behind the mic dock, 44 px touch targets, visible keyboard focus, AA text contrast and no console errors, and saves a screenshot per tab and size. `i18n.test.js` fails if any label is missing in English, Hinglish or Hindi.

## Your data

- Everything stays on your computer in `db.json` (written safely: a temp file, then renamed).
- **Daily backup**: `backups/db-YYYY-MM-DD.json.gz` next to `db.json`; the last 7 are kept.
- **Settings › Export all data** downloads one JSON file (bills, purchases, settings, the to-order list, and the stock items you changed). **Import data** puts it back (the current data is backed up first).
- Older `db.json` files are upgraded automatically (schema version + migrations).

## Privacy

- Pharmi listens **only after you tap the mic**, and stops by itself after a short silence, when the app goes to the background, or when a dialog opens. It never listens continuously.
- Speech recognition is the browser's (Chrome / Edge). Bills and stock never leave your computer.
- Scanned purchase bills are read on your computer (pdf.js, Tesseract.js); the photo is not uploaded anywhere. Only if you set `GEMINI_API_KEY` and tap *Read again with AI* is the bill's text sent to Google.
- **Discreet** mode keeps expiry, udhaar, stock counts, sales and customer names on screen only; **Silent** speaks nothing (a beep confirms actions).

## Data and licence

The medicine catalogue is adapted from the Kaggle **"A-Z Medicine Dataset of India"** by Shudhanshu Singh and collaborator — <https://www.kaggle.com/datasets/shudhanshusingh/az-medicine-dataset-of-india> — licensed **CC BY-SA 4.0** (<https://creativecommons.org/licenses/by-sa/4.0/>). Changes: discontinued items and duplicates removed, names split into brand / strength / form, salts parsed, compressed (see `tools/`). The adapted file is shared under CC BY-SA 4.0. Prices are from the dataset (about 2022) and may be outdated — use your own MRPs (Stock › Edit, or stock-in).

## Safety and limits

- Pharmi never decides medicines or doses; the chemist confirms every bill. Dosage slips record only what the chemist or doctor says. Double-dose and expiry warnings are information, not medical advice.
- Voice needs Chrome or Edge and works best in a quiet moment; typing always works.
- One shop, one computer: there are no user accounts and no sync between devices.
- Bill scan reads English print; handwritten or very blurred bills need the review to be filled by hand. Parchi (prescription) photos are not read yet — "photo lo" says so.
- GST rates come from the shop's settings; check them with your accountant.

## Roadmap

- Camera: read a parchi (prescription) photo
- Phone orders and bulk orders with substitutes
- Offline mode (installable app with local storage)
- More Indian languages
- National Drug Registry integration
- Android app
