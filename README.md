# Pharmi — the chemist speaks, the bill is done.

*Submitted in Round 1 of Scaler × Wispr Flow Build for Bharat as DawaBol; renamed to Pharmi.*

At a busy Indian chemist counter, billing means typing medicine names, strengths and quantities into slow software while customers wait, or writing slips by hand. Pharmi lets the chemist say the whole order in one sentence, in Hindi, Hinglish or English, and turns it into a correct GST bill from the shop's stock. It asks when it is unsure instead of guessing, and the chemist confirms every bill.

## Features

- **"Kitna hua?" counter** (main screen): say the items, see a big total, hear it ("do sau sadsath"). The sale saves itself as a quick sale on "agla", on the next order or after a minute; Undo or "Bill do" for 30 minutes. The Bill screen is one tap away for customers who want a bill.
- **Fully voice-controlled**: one command table for the whole app — "kitna hua", "bill banao", "UPI se", "print karo", "WhatsApp bhejo", "expiry batao", "aaj ka hisaab", "stock kholo", "undo" and more, matched by sound so small recognition errors still work. "Naya bill" / "reset" ask "Pakka? Haan bolo" first. Say "madad" (or tap ?) to see every command.
- **Tap to talk**: tap the mic to start, tap to stop; it also stops after 10 s of silence or 60 s at most, and never restarts by itself. Space, Enter and Bluetooth remote keys work too.
- **Full orders in one sentence**, in Hindi, Hinglish or English: "Dolo 650 do patta, Pan-D ek strip".
- **Asks instead of guessing**: "Azithral 250 ya 500?", "Kitne patte?"
- **Learns the shop's pronunciation**: pick "Azithral" once after saying "Ajithral", and it remembers.
- **Say a salt, get the brands**: "Paracetamol 650" lists the brands with that salt and points out the cheapest.
- **Cheaper same-salt option** on each line, one tap (or "sasta wala") to switch.
- **Double-dose warning** when one salt is in two medicines on the same bill.
- **GST bill** with CGST/SGST, discount, and Cash / UPI (with QR) / Card / Udhaar.
- **Hindi dosage slip** in large print for elderly patients.
- **Stock by voice**: stock-in, low stock, expiry and today's sales.
- **Repeat a regular customer's order**: "Sharma ji wala pichla bill".
- **Parchi check**: read a prescription aloud ("parchi check … bas") to see what is in stock, which batch to give first (FEFO, expired batches never given), and same-salt options for what is missing; "bill bana do" bills it and puts the rest on a to-order list.
- **Voice sheet**: speak purchase rows ("Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120"), download a real Excel file or CSV, then add it all to stock once.
- **Voice privacy**: Normal / Discreet / Silent replies ("dheere bolo", "chup raho"); in Discreet, expiry, udhaar, stock counts and customer names stay on screen. Pharmi listens only while the mic is held.

## Run it

With Docker (recommended):

```sh
docker compose up --build        # or: docker-compose up --build
```

Then open **http://localhost:3000** in **Chrome or Edge** and allow the microphone.
The container is called `pharmi` (`docker logs pharmi` shows the server log); bills and stock live in the `pharmi-data` volume. Stop it with `docker compose down`.

Without Docker (Node 18 or newer, no `npm install` needed):

```sh
node server.js
```

No API keys are needed. `GEMINI_API_KEY` in `.env` is optional (see `.env.example`). It is reserved for experimental AI parsing, and the app works fully without it.

Voice input needs Chrome or Edge on `localhost` or `https`. In other browsers, or without a microphone, type the order instead (keyboard button next to the mic), or tap one of the **Try saying** examples on the empty bill.

## Try saying

| Say | What happens |
|---|---|
| Dolo 650 do patta, Pan-D ek strip | Two lines on the bill with prices and total |
| Ajithral ek patta | Asks which Azithral, then remembers that pronunciation |
| Paracetamol 650 | Lists brands with that salt and says which is cheapest |
| sasta wala | Switches the last line to the cheaper same-salt medicine |
| 10 percent discount, UPI se | Applies the discount and sets payment to UPI |
| haan | Saves the bill (asks any pending question first) |
| Sharma ji wala pichla bill | Loads Sharma ji's last order |
| Stock aaya: Telma 40 bees patte, batch T234, expiry March 2028 | Opens a stock-in card to confirm |

Questions work too: "Dolo 650 kitna bacha hai", "aaj kitni sale hui", "kya khatam ho raha hai", "kya expire ho raha hai".

## How it works

```
 Chemist speaks
      │  Web Speech API (browser, hi-IN / en-IN)
      ▼
 parser.js  ── splits the sentence into medicines, strengths, quantities, units,
      │        dose, discount, payment, customer, doctor (Hindi/Hinglish/English)
      ▼
 GET /api/match  ── phonetic + fuzzy index over ~2.4 lakh medicines
      │             (sure → add the line; unsure → ask the chemist)
      ▼
 Bill on screen  ── chemist checks, taps Next, chooses payment
      │
      ▼
 POST /api/bills ── server recomputes GST, discount and round-off, checks and
                    updates stock, saves the bill
```

## Project structure

```
server.js              Node HTTP server (built-ins only): API, matching index, GST maths, stock, static files
public/
  index.html           The single page: Bill → Checkout, Stock and Today tabs
  app.js               Voice, bill logic, questions, checkout, printing, stock and today screens
  parser.js            Turns spoken text into bill lines, sheet rows and commands (shared with the server and tests)
  voice.js             Spoken replies with Normal / Discreet / Silent modes
  mic.js               When Pharmi listens: tap on/off or hold, automatic stop
  counter.js           The "Kitna hua?" counter: auto-save rules, rounding, numbers in Hindi words
  ui.js                Tabs, language menu (English / Hinglish / हिंदी), toasts
  styles.css           "Honey chai" styles, mobile first
  icon.svg             App logo (header and favicon)
  icon-*.png, apple-touch-icon.png   Phone icons made by tools/make-icons.js
  manifest.webmanifest   "Add to Home screen" details
  vendor/              QR code generator (for UPI payment QR)
data/
  catalogue.json.gz    Compressed medicine catalogue (adapted dataset, see below)
  stock.demo.json      Small demo stock used by tests
tools/
  build-catalogue.js   Converts the Kaggle CSV into catalogue.json
  compress-catalogue.js  Gzips the catalogue for the repository and Docker image
  make-stock.js        Builds the shop stock from the catalogue
  make-icons.js        Draws the PNG app icons from the logo (no packages)
tests/                 Parser, salt and server tests (no test framework)
Dockerfile, docker-compose.yml   One-command start; bills and stock kept in a Docker volume
```

## Tests

```sh
node tests/parser.test.js
node tests/salt.test.js
node tests/server.test.js     # starts the server on a throw-away copy of the demo data
node tests/voice.test.js      # Normal / Discreet / Silent replies, with a fake speechSynthesis and AudioContext
node tests/mic.test.js        # tap / hold, silence and time-limit auto-stop, keys (fake SpeechRecognition and timers)
node tests/counter.test.js    # when the counter saves a quick sale, rounding, the total in Hindi words
```

Each prints PASS/FAIL per test and exits with code 1 if anything fails.

## Data and licence

The medicine catalogue is adapted from the Kaggle **"A-Z Medicine Dataset of India"** by Shudhanshu Singh and collaborator: <https://www.kaggle.com/datasets/shudhanshusingh/az-medicine-dataset-of-india>, licensed **CC BY-SA 4.0** (<https://creativecommons.org/licenses/by-sa/4.0/>).

Changes made: discontinued items and duplicates removed, names split into brand / strength / form, salts parsed, and the result compressed (see `tools/`). The adapted data file is shared under CC BY-SA 4.0.

Prices come from the dataset (about 2022) and may be outdated. Use the shop's own prices (edit them in the Stock tab or through stock-in).

## Safety note

- Pharmi never decides medicines or doses. The chemist confirms every bill.
- Dosage slips record only what the chemist or doctor says.
- Double-dose and other warnings are informational, not medical advice.

## Roadmap

- Phone orders
- Bulk orders with substitutes
- Offline mode
- More Indian languages
- National Drug Registry integration
- Android app
