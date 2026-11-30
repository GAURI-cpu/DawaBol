# Pharmi — the chemist's voice assistant

**Aap boliye, Pharmi sambhal lega.** · Stock, expiry, prescriptions and sales — just by speaking. · आप बोलिए, फार्मी संभाल लेगा।

*Submitted in Round 1 of Scaler × Wispr Flow Build for Bharat as **DawaBol**; renamed to Pharmi.*

Pharmi is a voice-first assistant for Indian chemist shops: it tracks stock and expiry from deliveries, checks prescriptions, totals every sale with or without a bill, and answers questions in Hindi, Hinglish and English.

The chemist says it once — in Hindi, Hinglish or English — and Pharmi does the rest from the shop's own stock. It asks when it is unsure instead of guessing, and the chemist confirms every sale.

**What it does**

1. **"Kitna hua?" counter** — say the items, see the total; every sale is saved, with or without a bill.
2. **Parchi check** — read out a prescription: what is in stock, which batch to give, same-salt alternatives.
3. **Expiry alerts from deliveries** — batches and expiry dates come in with each delivery; Alerts shows what is expired, expiring and sold out.
4. **Stock-in by voice or sheet** — "Stock aaya: Telma 40 bees patte", a voice purchase sheet, or a scanned distributor bill.
5. **Voice questions** — "Dolo 650 kitna bacha hai", "aaj ka hisaab", "expiry batao".
6. **Bills when needed** — GST bill, UPI / udhaar, print or WhatsApp.

> GitHub "About": *Pharmi — the chemist's voice assistant: stock, expiry, prescriptions and sales by speaking, in Hindi, Hinglish and English.*

## Four tabs, one mic

| Tab | What is there |
|---|---|
| **Counter** | "Kitna hua?" — the big total while you calculate (sales save themselves as quick sales) · Bill → Checkout (payment, customer, doctor, discount, GST) · parchi check · one-tap top sellers |
| **Stock** | Search the ~2.4 lakh medicines · edit an item (stock, MRP, batch, expiry, Rx, GST) · voice stock-in · new medicine · CSV purchase list · **Scan purchase bill** (photo or PDF → review → stock batches) · **Voice sheet** (speak purchase rows, download Excel) · what came in today |
| **Alerts** 🔔 | Expired · expiring in 30 days · 31–90 days · sold out · low stock · returns per supplier · to-order list · MRP changes. The bell badge counts what needs action today. |
| **Today** | Sales summary · today's sales with Undo / "Bill do" · download the day's sales (CSV) · **Settings** at the bottom (shop details, voice and mic, export / import data) |

The mic sits in the same place on every tab and behaves the same way: **tap to start, tap to stop**; it also stops after 10 s of silence (or 60 s at most) and never restarts by itself. Any command works from any tab and switches tabs when needed — "expiry batao" opens Alerts, "stock aaya …" opens Stock. The **?** button lists every command; tap one to run it.

## A day with Pharmi

1. **Morning.** Open Pharmi and sign in to your shop (or tap **Try demo shop**). The splash says *"Good morning, Shivam Pharma! Today: 2 expired, 3 expiring this month."* The first time only, three skippable cards ask for your language, test the mic with "Dolo 650", and take your shop name.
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
| sign out karo | Sign out of this shop (asks first) | logout, log out karo |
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

`.env` is optional: `PORT`, `DEMO_SHOP` (default `true`), and `GEMINI_API_KEY` reserved for experimental AI parsing — the app works fully without it. Data lives in `DB_DIR` (default `./data`; Docker: the `pharmi-data` volume).

## Using with Wispr Flow (recommended)

[Wispr Flow](https://wisprflow.ai) is a dictation app that types what you say into whichever text box has the cursor. It recognises fast, mixed Hindi–English counter speech very well, so it is the most accurate way to talk to Pharmi.

1. Install Wispr Flow on the counter computer or phone and sign in to it.
2. In Pharmi, click the **Type or dictate** box under the mic (or press **/**). On a desktop it is always shown; on a phone tap the ⌨ button.
3. Hold the Wispr Flow key, say the order — for example *"Dolo 650 do patte, Pan-D ek strip"* — and release.
4. Pharmi adds it by itself about a second after the text appears (no need to press Enter). Typing by hand works as before: press Enter.

Dictated text goes through exactly the same steps as the mic: brands read by sound, the shop's own stock first, "Kaun sa?" when unsure, expiry warnings and the spoken reply.

Wispr Flow is optional. Pharmi does not need it or any API key: the built-in mic keeps working with no install.

## Shop accounts

Every shop signs in to its own data. After the splash, Pharmi asks you to sign in (once per device with **Keep me signed in**).

- **Try it in one tap:** on the sign-in screen press **Try demo shop**. The demo login is shown there too: **`demo` / `demo1234`**. The demo shop ("Demo Pharmacy") has the full medicine list with demo stock, batches and expiry dates, so alerts and the parchi check have something to show. **Settings › Reset demo shop** puts it back. Turn it off with `DEMO_SHOP=false`.
- **Your own shop:** **Create shop account** → shop name, a username (your phone number or a name, 3–40 characters) and a password (6 characters or more) or a 4–6 digit PIN. You are signed in straight away, with your own copy of the medicine list.
- **Sign out:** at the bottom of the sidebar (desktop), in **Settings › Shop account** (every screen size), or say *"sign out karo"* — it always asks first.
- **Signed out while working?** If a session ends (12 hours without *Keep me signed in*, 30 days with it), the sign-in screen opens and the sale on the counter is still there after you sign in again.
- **Already used Pharmi before accounts?** On the first start the old `db.json` is moved into a shop of its own (named from your shop details, else "My shop") and the server console prints a one-time **setup code**. On **Create shop account**, tick **Claim existing data** and type that code: the new login gets all your old stock, bills and backups.

Where the data is (in `DB_DIR`):

```
accounts.json                    shops, logins (scrypt salt + hash, never the password), sessions (sha256 of the token)
shops/<shopId>/db.json           one shop's own items (changed stock), bills, purchases, sheets, alerts lists, aliases, settings
shops/<shopId>/backups/          that shop's daily backups (last 7)
```

The medicine catalogue (`data/catalogue.json.gz`) is shared and only read. Every `/api` route except `/api/health` and `/api/auth/*` needs a signed-in shop and only ever sees that shop's data. Five wrong passwords for one username or from one address within 10 minutes lock sign-in there for 10 minutes. The catalogue and its search index are loaded once and shared by every shop; a shop keeps only its own items (what it has sold, stocked or edited, and medicines it added), so a new account is ready in well under a second and its `db.json` starts at a few KB. Older shop files that held a full copy of the list are trimmed to the shop's own items when they load. `PHARMI_MAX_OPEN_SHOPS` (default 20) limits how many shops stay in memory; the least recently used one is saved and unloaded.

> **Free hosting:** many free hosts (Render, Railway free tiers and similar) wipe the disk on every restart or redeploy. Accounts and shop data are then lost (the demo shop is created again by itself). Use a persistent disk or volume (`DB_DIR`) for real shops, and **Settings › Export all data** now and then.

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
 │ db/store.js  one shop's db.json: atomic + debounced writes, schema     │
 │              version and migrations, daily gzipped backups (last 7)    │
 │ accounts · shops: sign-in, sessions, each shop's own data folder       │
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
npm test                    # every tests/*.test.js: parser, salt, server API, accounts, store migrations, i18n, voice, mic, counter, next customer
npm run benchmark           # accuracy on 2000 random medicines said 6 ways (normal, Hindi numbers, Devanagari, misheard, company, salt)
node tools/ui-check.js      # headless Chrome: sign in ("Try demo shop"), first run, a sale, every tab at five sizes, sign out
```

`ui-check` checks no page scroll (only the main area scrolls), nothing behind the mic dock, 44 px touch targets, visible keyboard focus, AA text contrast and no console errors, and saves a screenshot per tab and size. `i18n.test.js` fails if any label is missing in English, Hinglish or Hindi.

## Your data

- Everything stays on your computer, each shop in its own `shops/<shopId>/db.json` (written safely: a temp file, then renamed). See [Shop accounts](#shop-accounts).
- **Daily backup**: `backups/db-YYYY-MM-DD.json.gz` next to the shop's `db.json`; the last 7 are kept.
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
- A misheard medicine is never added silently. A medicine goes on the bill without a question only when its spoken name matched well. A partly heard name (*"dol"*), a strength the shop does not have, or a weak sound-alike asks first (*"Dolo 650 — yahi?"*): say *"haan"* or tap the right one. A quantity with no medicine (*"do patte"*) asks *"Kaunsi dawai? (quantity: 2 patte)"* and keeps the quantity for the answer.
- Fast speech: the strength may come before or after the quantity (*"dolo do patte 650"*), items need no pauses (*"dolo do patte 650 pan d ek azee teen"*), and run-together words are re-read (*"dolodo"* → *"dolo do"*). Pharmi asks the browser for up to 5 readings of what was said and keeps the one whose medicines match best. Among similar names it prefers what the shop has received or sells most, and the common counter brands in `data/common-brands.json`.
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
