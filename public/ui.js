/*
 * ui.js — screen behaviour only: tabs, UI language (round button + menu), speech language, toasts.
 * No voice or billing logic here (that lives in app.js).
 *
 * Exposes window.PharmiUI = { t(key, vars), showToast(text, type), setView(name), getLang(), setLang(lang), getSpeechLang() }.
 * Fires events app.js can listen to:
 *   document 'pharmi:view'  { detail: { view } }   when a tab is opened
 *   document 'pharmi:lang'  { detail: { lang } }   when the UI language changes
 */
(function () {
  'use strict';

  /* ---------------- Text in three languages ---------------- */
  // Every visible label. Elements use data-i18n="key" (text), data-i18n-placeholder (placeholder)
  // and data-i18n-aria (aria-label). app.js can use t() for its own messages; {name} is filled in.
  const STRINGS = {
    en: {
      speechLang: 'Speech',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Today',
      youSaid: 'You said', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Hold the mic and say your order', trySaying: 'Try saying:',
      shopChip: 'Add shop details',
      total: 'Total', confirm: 'Confirm bill', cancel: 'Cancel',
      savedTitle: 'Bill saved', billNo: 'Bill no.', whatsapp: 'Share on WhatsApp', newBill: 'New bill',
      typeLabel: 'Type your order', typePlaceholder: 'Or type: Dolo 650 do patta', add: 'Add',
      holdToSpeak: 'Hold to speak', listening: 'Listening…',
      micUnsupported: 'Voice works in Chrome or Edge on localhost or https. You can still type orders.',
      stockSearchLabel: 'Search medicines', stockSearch: 'Search name or salt',
      stockEmpty: 'No medicines found', stockHint: 'Type at least 2 letters to search',
      inStock: 'in stock', outOfStock: 'Out of stock', lowStock: 'Low stock',
      todayTitle: "Today's sales", todayTotal: 'Total sales', todayCount: 'Bills', todayEmpty: 'No bills yet today',
      reset: 'Reset demo data', resetConfirm: 'Reset stock and delete all bills?', resetDone: 'Demo data reset',
      choose: 'Which {name}?', notFound: 'Could not find ‘{name}’', howMany: 'How many {name}?',
      added: 'Added {name}', removed: 'Removed {name}', billEmpty: 'The bill is empty',
      saved: 'Bill {no} saved', cancelled: 'Bill cancelled', notEnough: 'Not enough stock', error: 'Something went wrong',
      pack: 'pack', tab: 'tab', rxNeeded: 'Prescription needed',
      // Step 4 (app.js) replies and labels
      summary: '{n} items, total {total}. Confirm?', summaryOne: '1 item, total {total}. Confirm?',
      askQty: '{name} — how many?', askQtyStrip: '{name} — how many strips?', askQtyTab: '{name} — how many tablets?',
      chooseStrength: '{name} {list}?', or: ' or ',
      notFoundPick: 'Could not find ‘{name}’. One of these?', skip: 'Skip',
      learned: 'Remembered: {spoken} → {name}',
      noSpeech: 'Could not hear clearly, please say it again',
      micDenied: 'The microphone is blocked. Allow mic access from the icon in the address bar, then try again.',
      micError: 'Voice error: {code}', 
      removedLast: 'Removed the last item', savedSay: 'Bill saved. Total {total}',
      tapAgainReset: 'Tap again to reset', tablet: 'tablet',
      decrease: 'Less {name}', increase: 'More {name}', removeItem: 'Remove {name}',
      batch: 'Batch', exp: 'Exp', networkError: 'Cannot reach the server',
      // Step 4.5 — salt intelligence
      saltChoose: '{salt} — which brand?',
      saltSay: '{salt}: {n} brands. Cheapest is {name}, {price}. Which one?',
      cheapestTag: 'Cheapest',
      cheaperChip: 'Same salt, {saves} cheaper: {name}',
      cheaperChipUnit: 'Same salt, {saves} cheaper per tablet: {name}',
      switchBtn: 'Switch', swapped: 'Switched to {name}, saves {saves}',
      noCheaper: 'No cheaper medicine with the same salt',
      doseWarning: 'Caution: {salt} is in {n} medicines ({names})',
      // Step 4.6 — customers, repeat orders, shop questions
      customerLabel: 'Customer', customerPlaceholder: 'Name (optional)', clearCustomer: 'Remove customer name',
      customerSet: 'Bill for {name}',
      repeatSay: "{name}'s last bill: {list}. Total {total}. Confirm?",
      repeatOut: 'Not enough stock: {names}.', noLastBill: 'No earlier bill found for {name}',
      unitStrip1: 'strip', unitStripN: 'strips', unitTab1: 'tablet', unitTabN: 'tablets',
      stockLeft: '{name}: {n} {unit} left', stockMany: 'Stock: {list}', onlyLeft: 'Only {n} {unit} left',
      salesSay: "Today's sales {total}, {n} bills",
      lowTitle: 'Low stock', lowSay: 'Low stock: {list}', lowNone: 'Nothing is running low',
      expiryTitle: 'Expiring soon', expirySay: 'Expiring soon: {list}', expiryNone: 'Nothing expires in the next 90 days',
      close: 'Close',
      // Step 4.7 — stock in, new medicines, edits, CSV
      stockInTitle: 'Stock in', confirmStock: 'Confirm stock', stockInAsk: '{n} items to add to stock. Confirm?',
      stockInDone: 'Stock added. {list}.', stockNowItem: '{name} now {n} {unit}', stockInSaved: 'Purchase #{no} saved',
      stockInCancelled: 'Stock entry cancelled',
      newItemTitle: 'New medicine', addItem: 'Add medicine', addNewMedicine: 'Add new medicine',
      newItemAsk: 'New medicine: {name}, {price}, {stock}. Confirm?', newItemMissing: 'Please fill in the name and MRP',
      newItemDone: 'New medicine added: {name}', itemExists: 'This medicine is already there: {name}. Add stock to it instead?',
      addStockToExisting: 'Add stock to it',
      fieldBrand: 'Name', fieldStrength: 'Strength', fieldForm: 'Form', fieldPack: 'Pack', fieldPackSize: 'Units per pack',
      fieldPrice: 'MRP (₹)', fieldStock: 'Stock (packs)', fieldBatch: 'Batch', fieldExpiry: 'Expiry (YYYY-MM)',
      fieldRx: 'Prescription', rxUnknown: 'Not set', rxYes: 'Needed', rxNo: 'Not needed',
      edit: 'Edit', save: 'Save', savedItem: 'Saved',
      uploadCsv: 'Upload purchase list (CSV)', csvTitle: 'Purchase list',
      csvSummary: '{n} rows · {ok} matched · {unsure} need a choice', csvChoose: '— choose —',
      csvPickFor: 'Medicine for {name}', csvAddAll: 'Add all', csvDone: 'Stock added for {n} medicines',
      csvNothing: 'Nothing selected to add', csvTooBig: 'The file is bigger than 2 MB',
      purchasesToday: 'Stock in today', purchasesNone: 'No stock added today',
      // Step 4.8 — GST bill, discount, payment, doctor, dosage, printing, settings
      subtotal: 'Subtotal', discount: 'Discount', discountType: 'Discount type', taxable: 'Taxable value', roundOff: 'Round off',
      discountSet: 'Discount {text}', discountBad: 'Discount must be 0–30% or not more than the bill',
      payment: 'Payment', pay_cash: 'Cash', pay_upi: 'UPI', pay_card: 'Card', pay_udhaar: 'Udhaar (credit)',
      askCustomer: 'Whose account should this go on?', askDoctor: 'This has an Rx medicine. Doctor\'s name?',
      udhaarWritten: 'Written on {name}\'s account.', askWhose: 'Whose udhaar? Say the name.',
      udhaarSay: '{name} owes {total}', udhaarNone: 'Nothing pending for {name}',
      doctorLabel: 'Doctor', doctorPlaceholder: 'Dr. name (optional)', clearDoctor: 'Remove doctor name',
      shopNote: 'Add your shop details in Settings.', openSettings: 'Settings',
      doseMorning: 'Morning', doseAfternoon: 'Afternoon', doseNight: 'Night', doseFood: 'Food', doseDays: '{n} days',
      doseDaysLabel: 'Days', doseNote: 'Note', food_before: 'before food', food_after: 'after food', food_empty: 'empty stomach',
      addDose: '+ Dose', editDose: 'Dose', removeDose: 'Remove dose', asAdvised: 'As advised by your doctor',
      taxInvoice: 'Tax invoice', date: 'Date', phone: 'Phone', dlNo: 'D.L. No.', item: 'Item', qty: 'Qty', amount: 'Amount',
      thankYou: 'Thank you! Get well soon.', payUpi: 'Pay with UPI', upiQr: 'UPI payment QR code',
      printBill: 'Print bill', printNeedsSave: 'Please confirm the bill first, then print.', printing: 'Printing…',
      settingsTitle: 'Shop settings', setShopName: 'Shop name', setAddress: 'Address', setPhone: 'Phone',
      setDl: 'Drug licence no.', setGstin: 'GSTIN (15 characters)', setUpi: 'UPI ID', setDefaultGst: 'Default GST %',
      setPaper: 'Paper', saveSettings: 'Save settings', settingsSaved: 'Settings saved',
      fieldGst: 'GST %', gstDefault: 'Shop default ({n}%)', gstNote: 'Check GST rates with your accountant.',
      // UI cleanup — two steps (Bill -> Checkout), caption, language menu
      next: 'Next →', saveBill: 'Save bill', backToBill: '‹ Bill', checkoutTitle: 'Checkout',
      taxDetails: 'Tax details', viewInvoice: 'View invoice', removeBtn: 'Remove',
      sastaPill: '₹ sasta', cheaperLine: '{name} — {saves} cheaper', cheaperLineUnit: '{name} — {saves}/tablet cheaper',
      doseWarnShort: 'Same salt twice: {salt}', language: 'Language', typeToggle: 'Type instead', payBtnUdhaar: 'Udhaar',
      speechLangLabel: 'Speech language', speechAuto: 'Automatic (follows language)',
      shopNoteBody: 'Your shop name, address and GSTIN are printed on every bill.',
      // Final polish
      loadingMeds: 'Loading medicines…',
      serverDown: 'Server not reachable. Is Pharmi running? (docker compose up)', retry: 'Retry',
      micBlocked: 'Microphone blocked. Click the lock icon in the address bar → Allow microphone, then reload.',
      typeInstead: 'You can type instead', saveFailed: "Couldn't save. Try again.",
      demoShop: 'Load demo shop details', demoShopDone: 'Demo details filled in. Check them, then Save settings.',
      demoNote: 'Demo data',
      companyAsk: 'Show {name} medicines?', companyStock: '{name}: {n} medicines in stock',
      companyNone: 'No {name} medicines in stock', companyBrandNone: 'No {company} brand of {salt}; showing all brands',
      // Voice privacy
      voiceReplies: 'Voice replies', mode_normal: 'Normal', mode_discreet: 'Discreet', mode_silent: 'Silent',
      modeHint_normal: 'Every reply is spoken.',
      modeHint_discreet: 'Expiry, udhaar, stock, sales and customer names only on screen.',
      modeHint_silent: 'Nothing is spoken; a beep for actions and warnings.',
      modeToast_normal: 'Normal mode: replies are spoken', modeToast_discreet: 'Discreet mode: sensitive info only on screen',
      modeToast_silent: 'Silent mode: nothing is spoken', modeSpoken_normal: 'Normal mode. Replies will be spoken.',
      voiceBtn: 'Voice replies: {mode}', beepOnActions: 'Beep on actions', listenNote: 'Pharmi listens only after you tap the mic, and stops by itself after a short silence.',
      // Parchi check
      checkParchi: 'Check parchi', checkTitle: 'Parchi check', makeBill: 'Make bill',
      checkHint: 'Read the medicines on the parchi. Say "done" when finished.',
      checkStartSay: 'Read the medicines on the parchi. Say done when finished.',
      checkAddedSay: '{n} added. Next one, or say done.', checkNextSay: 'Next one, or say done.',
      checkSummary: '{n} medicines · {ok} available · {soon} expiring soon · {out} not in stock',
      sayAvail: '{n} available.', sayExpSoon: '{name}: this batch expires in {days} days, give it first.',
      sayOut: '{name} is out of stock.', sayNotFound: '{name} was not found.', sayAlt: 'Same salt in stock: {alt}.',
      checkRemoved: '{name} removed from the check', checkBilled: '{n} added to the bill.', checkOrdered: '{n} on the to-order list.',
      statusLow: 'Low: {n} left', statusOut: 'Not in stock', statusExpired: 'Only expired stock', statusChoose: 'Which one?',
      statusNotFound: 'Not found', daysLeft: '{n} days', giveBatch: 'Give batch {batch}', giveNext: 'Give this',
      expiredBatches: 'Expired, do not give', sameSaltInStock: 'Same salt in stock:', sameSalt: 'Same salt',
      sameSaltChosen: 'Will give {name} instead (your choice)',
      batchSay: 'Batch {batch}, {exp} expiry. Give that first.', batchSayNoCode: '{exp} expiry batch first.',
      batchNone: '{name}: nothing in stock', batchExpiredOnly: '{name}: only expired stock, do not give it',
      batchUnknown: '{name}: batch and expiry not recorded',
      toOrderTitle: 'To order', toOrderNone: 'Nothing to order', clearList: 'Clear',
      // Voice sheet
      tabSheet: 'Sheet', sheetTitleLabel: 'Sheet title', supplierLabel: 'Supplier', purchaseTitle: 'Purchase {date}',
      colMedicine: 'Medicine', colCompany: 'Company', colBatch: 'Batch', colExpiry: 'Expiry', colQty: 'Qty', colUnit: 'Unit',
      colMrp: 'MRP', colRate: 'Rate', colAmount: 'Amount', newItemTag: 'New item',
      downloadExcel: 'Download Excel', csv: 'CSV', shareWhatsappShort: 'WhatsApp', addToStock: 'Add to stock', newSheet: 'New sheet',
      addedToStockTag: 'Added to stock', sheetEmptyTitle: 'Hold the mic and say one item at a time',
      sheetEmptyExample: 'e.g. Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120',
      sheetNext: 'Next item?', sheetNotUnderstood: 'Say the medicine name with quantity, batch and expiry.',
      sheetNewConfirm: 'Start a new sheet? Say "haan" or tap Yes.', sheetNewDone: 'New sheet', yes: 'Yes',
      sheetEmptyErr: 'The sheet is empty', sheetDownloaded: 'Excel file downloaded', sheetAlready: 'This sheet is already in stock',
      sheetRemoved: 'Last row removed', sheetNoRow: 'There is no such row', sheetEdited: 'Row {n} changed.',
      sheetItems: '{n} items', sheetFixRow: 'Row {n} needs a medicine and a quantity', sheetStockDone: 'Added to stock: {n} items',
      badExpiry: 'Expiry like "Mar 2028" or "3/28"',
      // "Kitna hua?" counter and tap-to-talk mic
      tabCounter: 'Total', counterHint: 'Tap the mic and say the items: "Dolo do, Pan-D ek"',
      counterNextBtn: 'Next customer →', billDo: 'Make bill', counterNothing: 'Nothing to save',
      counterExpired: 'Expired stock, cannot sell: {names}. Remove or replace it.',
      saleSaved: 'Saved {total}', itemsSkipped: '{n} item skipped', undo: 'Undo', saleUndone: 'Sale of {total} undone, stock back',
      saleQuick: 'Quick', saleBill: 'Bill', todaySplit: '{quick} quick sales · {bills} bills', addOne: 'Add one {name}',
      tapToSpeak: 'Tap to speak', listeningTap: 'Listening… tap to stop',
      mainScreenLabel: 'Main screen', mainCounter: 'Kitna hua? (calculator)', mainCounterHint: 'Sales save themselves as quick sales.',
      mainBill: 'Bill', mainBillHint: 'Every sale is a customer bill.', autoSaveLabel: 'Auto-save after', roundLabel: 'Round total',
      roundNone: 'No rounding', micModeLabel: 'Mic', micTap: 'Tap on / off', micTapHint: 'Tap to start, tap again to stop; it also stops by itself.',
      micHold: 'Hold to talk', micHoldHint: 'Listens only while you hold the mic.', micSilenceLabel: 'Stop after silence', micLimitLabel: 'Listen at most',
      // Voice commands
      notUnderstood: 'Sorry, I did not understand. Say \'help\'.',
      helpTitle: 'Voice commands',
      helpHint: 'Say any of these, or tap one.',
      helpSay: 'Try: kitna hua, bill banao, UPI se, print karo, agla customer.',
      helpGroup_sale: 'Sale',
      helpGroup_people: 'Customer and payment',
      helpGroup_share: 'Print and share',
      helpGroup_stock: 'Stock and reports',
      helpGroup_screens: 'Screens',
      helpGroup_voice: 'Voice',
      helpGroup_camera: 'Camera',
      helpGroup_help: 'Help',
      cmd_total: 'Say the total',
      cmd_bill: 'Open the bill',
      cmd_save: 'Save',
      cmd_next: 'Next customer',
      cmd_undo: 'Undo',
      cmd_newBill: 'New bill (asks first)',
      cmd_print: 'Print',
      cmd_whatsapp: 'Send on WhatsApp',
      cmd_expiryShare: 'Expiry report on WhatsApp',
      cmd_expiry: 'Expiry alerts',
      cmd_today: 'Today\'s summary',
      cmd_check: 'Parchi check',
      cmd_camera: 'Camera (not in this version yet)',
      cmd_reset: 'Reset demo data (asks first)',
      cmd_tab: 'Open',
      cmd_mode: 'Voice',
      cmd_help: 'This list',
      cmd_customer: 'Customer',
      cmd_doctor: 'Doctor',
      cmd_payment: 'Payment',
      cmd_discount: 'Discount',
      cmd_stockQuery: 'Stock of a medicine',
      cmd_stockIn: 'Stock in',
      confirmAsk: 'Sure? Say "haan".',
      confirmCancelled: 'Cancelled, nothing changed',
      cameraMissing: 'Camera scanning isn\'t in this version yet',
      totalSay: 'Total {total}',
      cmdBillOpen: 'Bill opened',
      cmdSaving: 'Saving…',
      alreadySaved: 'Already saved',
      nothingToUndo: 'Nothing to undo',
      whatsappPreparing: 'WhatsApp…',
      whatsappReady: 'WhatsApp ready',
      pressButton: 'Press the button',
      sendWhatsapp: 'Send on WhatsApp',
      todaySay: 'Today: {total} from {n} sales ({quick} quick)',
      alertsTitle: 'Alerts',
      alertsSay: '{expired} expired, {soon} expiring within 90 days, {low} running low.',
      alertsExpired: 'Expired',
      alertsSoon: 'Expiring within 90 days',
      alertsLow: 'Running low',
      alertsNone: 'No expiry alerts',
      expiryReportTitle: 'Expiry report'
    },
    hinglish: {
      speechLang: 'Awaaz',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Aaj',
      youSaid: 'Aapne kaha', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Mic dabakar order boliye', trySaying: 'Aise boliye:',
      shopChip: 'Dukaan ki details jodein',
      total: 'Kul', confirm: 'Bill confirm karein', cancel: 'Radd karein',
      savedTitle: 'Bill save ho gaya', billNo: 'Bill no.', whatsapp: 'WhatsApp par bhejein', newBill: 'Naya bill',
      typeLabel: 'Order type karein', typePlaceholder: 'Ya type karein: Dolo 650 do patta', add: 'Jodein',
      holdToSpeak: 'Bolne ke liye dabayein', listening: 'Sun raha hoon…',
      micUnsupported: 'Awaaz Chrome ya Edge mein localhost ya https par chalti hai. Aap order type kar sakte hain.',
      stockSearchLabel: 'Dawai khojein', stockSearch: 'Naam ya salt khojein',
      stockEmpty: 'Koi dawai nahi mili', stockHint: 'Khojne ke liye kam se kam 2 akshar likhein',
      inStock: 'stock mein', outOfStock: 'Stock khatam', lowStock: 'Stock kam',
      todayTitle: 'Aaj ki bikri', todayTotal: 'Kul bikri', todayCount: 'Bill', todayEmpty: 'Aaj abhi koi bill nahi',
      reset: 'Demo data reset karein', resetConfirm: 'Stock reset karke saare bill hata dein?', resetDone: 'Demo data reset ho gaya',
      choose: 'Kaun sa {name}?', notFound: '‘{name}’ nahi mila', howMany: '{name} kitne?',
      added: '{name} jod diya', removed: '{name} hata diya', billEmpty: 'Bill khaali hai',
      saved: 'Bill {no} save ho gaya', cancelled: 'Bill radd ho gaya', notEnough: 'Stock kam hai', error: 'Kuch gadbad ho gayi',
      pack: 'patta', tab: 'goli', rxNeeded: 'Parchi zaroori',
      summary: '{n} item, kul {total}. Confirm karein?', summaryOne: '1 item, kul {total}. Confirm karein?',
      askQty: '{name} — kitne?', askQtyStrip: '{name} — kitne patte?', askQtyTab: '{name} — kitni goli?',
      chooseStrength: '{name} {list}?', or: ' ya ',
      notFoundPick: '‘{name}’ nahi mila. Inme se koi?', skip: 'Chhodein',
      learned: 'Yaad rakh liya: {spoken} → {name}',
      noSpeech: 'Awaaz saaf nahi aayi, dobara boliye',
      micDenied: 'Mic band hai. Address bar ke icon se mic ki permission dein, phir dobara try karein.',
      micError: 'Awaaz mein dikkat: {code}', 
      removedLast: 'Last item hata diya', savedSay: 'Bill save ho gaya. Total {total}',
      tapAgainReset: 'Reset ke liye phir dabayein', tablet: 'goli',
      decrease: '{name} kam karein', increase: '{name} badhayein', removeItem: '{name} hatayein',
      batch: 'Batch', exp: 'Exp', networkError: 'Server se connect nahi ho pa raha',
      saltChoose: '{salt} — kaunsa brand?',
      saltSay: '{salt} ke {n} brand hain. Sabse sasta {name}, {price}. Kaunsa dena hai?',
      cheapestTag: 'Sabse sasta',
      cheaperChip: 'Same salt, {saves} sasta: {name}',
      cheaperChipUnit: 'Same salt, {saves}/goli sasta: {name}',
      switchBtn: 'Badlein', swapped: 'Badal diya: {name}, {saves} bachat',
      noCheaper: 'Isi salt ki koi sasti dawai nahi hai',
      doseWarning: 'Dhyan dein: {salt} {n} dawaiyon mein hai ({names})',
      customerLabel: 'Customer', customerPlaceholder: 'Naam (zaroori nahi)', clearCustomer: 'Customer ka naam hatayein',
      customerSet: '{name} ka bill',
      repeatSay: '{name} ka pichla bill: {list}. Kul {total}. Confirm karein?',
      repeatOut: '{names} ka stock kam hai.', noLastBill: '{name} ka koi pichla bill nahi mila',
      unitStrip1: 'patta', unitStripN: 'patte', unitTab1: 'goli', unitTabN: 'goli',
      stockLeft: '{name}: {n} {unit} bache hain', stockMany: 'Stock: {list}', onlyLeft: 'Sirf {n} {unit} bache hain',
      salesSay: 'Aaj ki sale {total}, {n} bill',
      lowTitle: 'Kam stock', lowSay: 'Kam stock: {list}', lowNone: 'Koi dawai kam nahi hai',
      expiryTitle: 'Jaldi expire', expirySay: 'Jaldi expire: {list}', expiryNone: 'Koi dawai jaldi expire nahi ho rahi',
      close: 'Band karein',
      stockInTitle: 'Stock aaya', confirmStock: 'Stock confirm karein', stockInAsk: '{n} item ka stock. Confirm karein?',
      stockInDone: 'Stock add ho gaya. {list}.', stockNowItem: '{name} ab {n} {unit}', stockInSaved: 'Purchase #{no} save ho gaya',
      stockInCancelled: 'Stock entry radd',
      newItemTitle: 'Naya item', addItem: 'Item add karein', addNewMedicine: 'Naya item jodein',
      newItemAsk: 'Naya item: {name}, {price}, {stock}. Confirm karein?', newItemMissing: 'Naam aur MRP bhariye',
      newItemDone: 'Naya item add ho gaya: {name}', itemExists: 'Yeh item pehle se hai: {name}. Iska stock add karein?',
      addStockToExisting: 'Iska stock add karein',
      fieldBrand: 'Naam', fieldStrength: 'Strength', fieldForm: 'Form', fieldPack: 'Pack', fieldPackSize: 'Ek pack mein',
      fieldPrice: 'MRP (₹)', fieldStock: 'Stock (pack)', fieldBatch: 'Batch', fieldExpiry: 'Expiry (YYYY-MM)',
      fieldRx: 'Parchi', rxUnknown: 'Pata nahi', rxYes: 'Zaroori', rxNo: 'Zaroori nahi',
      edit: 'Edit', save: 'Save karein', savedItem: 'Save ho gaya',
      uploadCsv: 'Purchase list upload (CSV)', csvTitle: 'Purchase list',
      csvSummary: '{n} line · {ok} mil gaye · {unsure} chunna hai', csvChoose: '— chunein —',
      csvPickFor: '{name} ke liye dawai', csvAddAll: 'Sab add karein', csvDone: 'Stock add ho gaya: {n} item',
      csvNothing: 'Kuch chuna nahi', csvTooBig: 'File 2 MB se badi hai',
      purchasesToday: 'Stock aaya aaj', purchasesNone: 'Aaj koi stock nahi aaya',
      subtotal: 'Subtotal', discount: 'Chhoot', discountType: 'Chhoot ka tareeka', taxable: 'Taxable', roundOff: 'Round off',
      discountSet: '{text} chhoot', discountBad: 'Chhoot 0–30% ya bill se kam honi chahiye',
      payment: 'Payment', pay_cash: 'Cash', pay_upi: 'UPI', pay_card: 'Card', pay_udhaar: 'Udhaar',
      askCustomer: 'Kis ke khate mein?', askDoctor: 'Rx dawai hai. Doctor ka naam?',
      udhaarWritten: '{name} ke khate mein likh diya.', askWhose: 'Kiska udhaar? Naam boliye.',
      udhaarSay: '{name} ka {total} baaki hai', udhaarNone: '{name} ka kuch baaki nahi hai',
      doctorLabel: 'Doctor', doctorPlaceholder: 'Dr. naam (zaroori nahi)', clearDoctor: 'Doctor ka naam hatayein',
      shopNote: 'Settings mein dukaan ki details bhariye.', openSettings: 'Settings',
      doseMorning: 'Subah', doseAfternoon: 'Dopahar', doseNight: 'Raat', doseFood: 'Khana', doseDays: '{n} din',
      doseDaysLabel: 'Din', doseNote: 'Note', food_before: 'khane se pehle', food_after: 'khane ke baad', food_empty: 'khali pet',
      addDose: '+ Dose', editDose: 'Dose', removeDose: 'Dose hatayein', asAdvised: 'Doctor ki salah ke anusaar',
      taxInvoice: 'Tax invoice', date: 'Tareekh', phone: 'Phone', dlNo: 'D.L. No.', item: 'Dawai', qty: 'Matra', amount: 'Rakam',
      thankYou: 'Dhanyavaad! Jaldi theek ho jaiye.', payUpi: 'UPI se pay karein', upiQr: 'UPI payment QR code',
      printBill: 'Bill print karein', printNeedsSave: 'Pehle bill confirm karein, phir print.', printing: 'Print ho raha hai…',
      settingsTitle: 'Dukaan ki settings', setShopName: 'Dukaan ka naam', setAddress: 'Pata', setPhone: 'Phone',
      setDl: 'Drug licence no.', setGstin: 'GSTIN (15 akshar)', setUpi: 'UPI ID', setDefaultGst: 'Default GST %',
      setPaper: 'Kagaz', saveSettings: 'Settings save karein', settingsSaved: 'Settings save ho gayi',
      fieldGst: 'GST %', gstDefault: 'Dukaan ka default ({n}%)', gstNote: 'GST rate apne accountant se check karein.',
      next: 'Aage →', saveBill: 'Bill save karein', backToBill: '‹ Bill', checkoutTitle: 'Checkout',
      taxDetails: 'Tax details', viewInvoice: 'Invoice dekhein', removeBtn: 'Hatayein',
      sastaPill: '₹ sasta', cheaperLine: '{name} — {saves} sasta', cheaperLineUnit: '{name} — {saves}/goli sasta',
      doseWarnShort: 'Ek hi salt do baar: {salt}', language: 'Bhasha', typeToggle: 'Type karein', payBtnUdhaar: 'Udhaar',
      speechLangLabel: 'Bolne ki bhasha', speechAuto: 'Automatic (bhasha ke hisaab se)',
      shopNoteBody: 'Dukaan ka naam, pata aur GSTIN har bill par chhapte hain.',
      loadingMeds: 'Dawaiyan load ho rahi hain…',
      serverDown: 'Server se connect nahi ho pa raha. Kya Pharmi chal raha hai? (docker compose up)', retry: 'Dobara try karein',
      micBlocked: 'Mic band hai. Address bar mein taale (lock) ke icon par click karein → Microphone Allow karein, phir page reload karein.',
      typeInstead: 'Aap type bhi kar sakte hain', saveFailed: 'Save nahi hua. Dobara try karein.',
      demoShop: 'Demo dukaan ki details bharein', demoShopDone: 'Demo details bhar di. Check karke Settings save karein.',
      demoNote: 'Demo data',
      companyAsk: '{name} ki dawai dikhaun?', companyStock: '{name} ki {n} dawaiyan stock mein hain',
      companyNone: '{name} ki koi dawai stock mein nahi hai', companyBrandNone: '{salt} ka {company} brand nahi mila, sab brand dikha raha hoon',
      voiceReplies: 'Awaaz mein jawab', mode_normal: 'Normal', mode_discreet: 'Dheere (private)', mode_silent: 'Chup',
      modeHint_normal: 'Har jawab bola jayega.',
      modeHint_discreet: 'Expiry, udhaar, stock, sale aur customer ke naam sirf screen par.',
      modeHint_silent: 'Kuch nahi bolega; kaam aur warning par beep.',
      modeToast_normal: 'Normal mode: jawab bole jayenge', modeToast_discreet: 'Private mode: zaroori baatein sirf screen par',
      modeToast_silent: 'Chup mode: kuch nahi bolega', modeSpoken_normal: 'Normal mode. Ab jawab bolunga.',
      voiceBtn: 'Awaaz: {mode}', beepOnActions: 'Kaam par beep', listenNote: 'Pharmi sirf mic tap karne ke baad sunta hai, aur thodi chuppi ke baad khud ruk jata hai.',
      checkParchi: 'Parchi check', checkTitle: 'Parchi check', makeBill: 'Bill banao',
      checkHint: 'Parchi ki dawaiyan boliye. Ho jaye to "bas" boliye.',
      checkStartSay: 'Parchi ki dawaiyan boliye. Ho jaye to bas boliye.',
      checkAddedSay: '{n} jod di. Agli boliye, ya bas.', checkNextSay: 'Agli boliye, ya bas.',
      checkSummary: '{n} dawai · {ok} hain · {soon} jaldi expire · {out} nahi hain',
      sayAvail: '{n} dawai hain.', sayExpSoon: '{name} ka batch {days} din mein expire hoga, wahi pehle dijiye.',
      sayOut: '{name} khatam hai.', sayNotFound: '{name} nahi mila.', sayAlt: 'Same salt mein {alt} hai.',
      checkRemoved: '{name} hata diya', checkBilled: '{n} dawai bill mein jod di.', checkOrdered: '{n} order list mein.',
      statusLow: 'Kam: {n} bache', statusOut: 'Stock nahi', statusExpired: 'Sirf expired stock', statusChoose: 'Kaunsa?',
      statusNotFound: 'Nahi mila', daysLeft: '{n} din', giveBatch: 'Batch {batch} dijiye', giveNext: 'Yeh dijiye',
      expiredBatches: 'Expired, mat dijiye', sameSaltInStock: 'Same salt stock mein:', sameSalt: 'Same salt',
      sameSaltChosen: 'Iski jagah {name} denge (aapki marzi)',
      batchSay: 'Batch {batch}, {exp} expiry, pehle wahi dijiye.', batchSayNoCode: '{exp} expiry wala pehle dijiye.',
      batchNone: '{name} stock mein nahi hai', batchExpiredOnly: '{name} ka sirf expired stock hai, mat dijiye',
      batchUnknown: '{name} ka batch aur expiry likha nahi hai',
      toOrderTitle: 'Mangwana hai', toOrderNone: 'Kuch mangwana nahi', clearList: 'Saaf karein',
      tabSheet: 'Sheet', sheetTitleLabel: 'Sheet ka naam', supplierLabel: 'Supplier', purchaseTitle: 'Purchase {date}',
      colMedicine: 'Dawai', colCompany: 'Company', colBatch: 'Batch', colExpiry: 'Expiry', colQty: 'Matra', colUnit: 'Unit',
      colMrp: 'MRP', colRate: 'Rate', colAmount: 'Rakam', newItemTag: 'Naya item',
      downloadExcel: 'Excel download', csv: 'CSV', shareWhatsappShort: 'WhatsApp', addToStock: 'Stock mein daalein', newSheet: 'Nayi sheet',
      addedToStockTag: 'Stock mein daal diya', sheetEmptyTitle: 'Mic dabakar ek-ek item boliye',
      sheetEmptyExample: 'jaise: Telma 40, Glenmark, batch T234, expiry March 2028, bees patte, MRP 180, rate 120',
      sheetNext: 'Agla item boliye.', sheetNotUnderstood: 'Dawai ka naam, matra, batch aur expiry boliye.',
      sheetNewConfirm: 'Nayi sheet shuru karein? "Haan" boliye ya Haan dabaiye.', sheetNewDone: 'Nayi sheet', yes: 'Haan',
      sheetEmptyErr: 'Sheet khaali hai', sheetDownloaded: 'Excel file download ho gayi', sheetAlready: 'Yeh sheet stock mein daal chuke hain',
      sheetRemoved: 'Pichli row hata di', sheetNoRow: 'Aisi koi row nahi hai', sheetEdited: 'Row {n} badal di.',
      sheetItems: '{n} item', sheetFixRow: 'Row {n} mein dawai aur matra chahiye', sheetStockDone: 'Stock mein daal diya: {n} item',
      badExpiry: 'Expiry aise likhein: "Mar 2028" ya "3/28"',
      tabCounter: 'Kitna hua?', counterHint: 'Mic tap karke items boliye: "Dolo do, Pan-D ek"',
      counterNextBtn: 'Agla customer →', billDo: 'Bill do', counterNothing: 'Save karne ko kuch nahi',
      counterExpired: 'Expired stock, nahi bech sakte: {names}. Hatayein ya badlein.',
      saleSaved: 'Save ho gaya {total}', itemsSkipped: '{n} item chhoda', undo: 'Wapas', saleUndone: '{total} ki sale wapas, stock wapas',
      saleQuick: 'Quick', saleBill: 'Bill', todaySplit: '{quick} quick sale · {bills} bill', addOne: '{name} ek jodein',
      tapToSpeak: 'Bolne ke liye tap karein', listeningTap: 'Sun raha hoon… rokne ke liye tap karein',
      mainScreenLabel: 'Pehli screen', mainCounter: 'Kitna hua? (calculator)', mainCounterHint: 'Sale apne aap quick sale ban kar save hoti hai.',
      mainBill: 'Bill', mainBillHint: 'Har sale customer ka bill.', autoSaveLabel: 'Apne aap save', roundLabel: 'Total round karein',
      roundNone: 'Round nahi', micModeLabel: 'Mic', micTap: 'Tap se chalu / band', micTapHint: 'Tap se chalu, phir tap se band; khud bhi ruk jata hai.',
      micHold: 'Dabaye rakhein', micHoldHint: 'Sirf mic dabaye rakhne tak sunta hai.', micSilenceLabel: 'Chuppi ke baad band', micLimitLabel: 'Zyada se zyada sunna',
      // Voice commands
      notUnderstood: 'Samajh nahi aaya. \'Madad\' boliye.',
      helpTitle: 'Voice commands',
      helpHint: 'Inme se kuch bhi boliye, ya tap karein.',
      helpSay: 'Boliye: kitna hua, bill banao, UPI se, print karo, agla customer.',
      helpGroup_sale: 'Sale',
      helpGroup_people: 'Customer aur payment',
      helpGroup_share: 'Print aur share',
      helpGroup_stock: 'Stock aur report',
      helpGroup_screens: 'Screen',
      helpGroup_voice: 'Awaaz',
      helpGroup_camera: 'Camera',
      helpGroup_help: 'Madad',
      cmd_total: 'Total batao',
      cmd_bill: 'Bill kholo',
      cmd_save: 'Save',
      cmd_next: 'Agla customer',
      cmd_undo: 'Wapas',
      cmd_newBill: 'Naya bill (pehle poochhega)',
      cmd_print: 'Print',
      cmd_whatsapp: 'WhatsApp par bhejo',
      cmd_expiryShare: 'Expiry report WhatsApp par',
      cmd_expiry: 'Expiry alert',
      cmd_today: 'Aaj ka hisaab',
      cmd_check: 'Parchi check',
      cmd_camera: 'Camera (abhi is version mein nahi)',
      cmd_reset: 'Demo data reset (pehle poochhega)',
      cmd_tab: 'Kholo',
      cmd_mode: 'Awaaz',
      cmd_help: 'Yeh list',
      cmd_customer: 'Customer',
      cmd_doctor: 'Doctor',
      cmd_payment: 'Payment',
      cmd_discount: 'Chhoot',
      cmd_stockQuery: 'Dawai ka stock',
      cmd_stockIn: 'Stock aaya',
      confirmAsk: 'Pakka? Haan bolo.',
      confirmCancelled: 'Radd, kuch nahi badla',
      cameraMissing: 'Camera scan abhi is version mein nahi hai',
      totalSay: 'Total {total}',
      cmdBillOpen: 'Bill khul gaya',
      cmdSaving: 'Save ho raha hai…',
      alreadySaved: 'Pehle hi save hai',
      nothingToUndo: 'Wapas karne ko kuch nahi',
      whatsappPreparing: 'WhatsApp…',
      whatsappReady: 'WhatsApp taiyaar',
      pressButton: 'Button dabaiye',
      sendWhatsapp: 'WhatsApp par bhejein',
      todaySay: 'Aaj: {total}, {n} sale ({quick} quick)',
      alertsTitle: 'Alert',
      alertsSay: '{expired} expired, {soon} 90 din mein expire, {low} kam stock.',
      alertsExpired: 'Expired',
      alertsSoon: '90 din mein expire',
      alertsLow: 'Kam stock',
      alertsNone: 'Koi expiry alert nahi',
      expiryReportTitle: 'Expiry report'
    },
    hi: {
      speechLang: 'आवाज़',
      tabBill: 'बिल', tabStock: 'स्टॉक', tabToday: 'आज',
      youSaid: 'आपने कहा', heardEmpty: '…',
      billTitle: 'बिल', emptyBill: 'माइक दबाकर ऑर्डर बोलिए', trySaying: 'ऐसे बोलिए:',
      shopChip: 'दुकान की जानकारी जोड़ें',
      total: 'कुल', confirm: 'बिल कन्फर्म करें', cancel: 'रद्द करें',
      savedTitle: 'बिल सेव हो गया', billNo: 'बिल नं.', whatsapp: 'WhatsApp पर भेजें', newBill: 'नया बिल',
      typeLabel: 'ऑर्डर टाइप करें', typePlaceholder: 'या टाइप करें: Dolo 650 do patta', add: 'जोड़ें',
      holdToSpeak: 'बोलने के लिए दबाकर रखें', listening: 'सुन रहा हूँ…',
      micUnsupported: 'आवाज़ Chrome या Edge में localhost या https पर चलती है। आप ऑर्डर टाइप कर सकते हैं।',
      stockSearchLabel: 'दवाई खोजें', stockSearch: 'नाम या सॉल्ट खोजें',
      stockEmpty: 'कोई दवाई नहीं मिली', stockHint: 'खोजने के लिए कम से कम 2 अक्षर लिखें',
      inStock: 'स्टॉक में', outOfStock: 'स्टॉक खत्म', lowStock: 'स्टॉक कम',
      todayTitle: 'आज की बिक्री', todayTotal: 'कुल बिक्री', todayCount: 'बिल', todayEmpty: 'आज अभी कोई बिल नहीं',
      reset: 'डेमो डेटा रीसेट करें', resetConfirm: 'स्टॉक रीसेट करके सारे बिल हटा दें?', resetDone: 'डेमो डेटा रीसेट हो गया',
      choose: 'कौन सा {name}?', notFound: '‘{name}’ नहीं मिला', howMany: '{name} कितने?',
      added: '{name} जोड़ दिया', removed: '{name} हटा दिया', billEmpty: 'बिल खाली है',
      saved: 'बिल {no} सेव हो गया', cancelled: 'बिल रद्द हो गया', notEnough: 'स्टॉक कम है', error: 'कुछ गड़बड़ हो गई',
      pack: 'पत्ता', tab: 'गोली', rxNeeded: 'पर्ची ज़रूरी',
      summary: '{n} आइटम, कुल {total}। कन्फर्म करें?', summaryOne: '1 आइटम, कुल {total}। कन्फर्म करें?',
      askQty: '{name} — कितने?', askQtyStrip: '{name} — कितने पत्ते?', askQtyTab: '{name} — कितनी गोली?',
      chooseStrength: '{name} {list}?', or: ' या ',
      notFoundPick: '‘{name}’ नहीं मिला। इनमें से कोई?', skip: 'छोड़ें',
      learned: 'याद रख लिया: {spoken} → {name}',
      noSpeech: 'आवाज़ साफ़ नहीं आई, दोबारा बोलिए',
      micDenied: 'माइक बंद है। एड्रेस बार के आइकन से माइक की अनुमति दें, फिर दोबारा कोशिश करें।',
      micError: 'आवाज़ में दिक्कत: {code}', 
      removedLast: 'आखिरी आइटम हटा दिया', savedSay: 'बिल सेव हो गया। कुल {total}',
      tapAgainReset: 'रीसेट के लिए फिर दबाएँ', tablet: 'गोली',
      decrease: '{name} कम करें', increase: '{name} बढ़ाएँ', removeItem: '{name} हटाएँ',
      batch: 'बैच', exp: 'एक्सपायरी', networkError: 'सर्वर से कनेक्ट नहीं हो पा रहा',
      saltChoose: '{salt} — कौन सा ब्रांड?',
      saltSay: '{salt} के {n} ब्रांड हैं। सबसे सस्ता {name}, {price}। कौन सा देना है?',
      cheapestTag: 'सबसे सस्ता',
      cheaperChip: 'वही सॉल्ट, {saves} सस्ता: {name}',
      cheaperChipUnit: 'वही सॉल्ट, {saves}/गोली सस्ता: {name}',
      switchBtn: 'बदलें', swapped: 'बदल दिया: {name}, {saves} बचत',
      noCheaper: 'इसी सॉल्ट की कोई सस्ती दवाई नहीं है',
      doseWarning: 'ध्यान दें: {salt} {n} दवाइयों में है ({names})',
      customerLabel: 'ग्राहक', customerPlaceholder: 'नाम (ज़रूरी नहीं)', clearCustomer: 'ग्राहक का नाम हटाएँ',
      customerSet: '{name} का बिल',
      repeatSay: '{name} का पिछला बिल: {list}। कुल {total}। कन्फर्म करें?',
      repeatOut: '{names} का स्टॉक कम है।', noLastBill: '{name} का कोई पिछला बिल नहीं मिला',
      unitStrip1: 'पत्ता', unitStripN: 'पत्ते', unitTab1: 'गोली', unitTabN: 'गोली',
      stockLeft: '{name}: {n} {unit} बचे हैं', stockMany: 'स्टॉक: {list}', onlyLeft: 'सिर्फ़ {n} {unit} बचे हैं',
      salesSay: 'आज की बिक्री {total}, {n} बिल',
      lowTitle: 'कम स्टॉक', lowSay: 'कम स्टॉक: {list}', lowNone: 'कोई दवाई कम नहीं है',
      expiryTitle: 'जल्दी एक्सपायर', expirySay: 'जल्दी एक्सपायर: {list}', expiryNone: 'कोई दवाई जल्दी एक्सपायर नहीं हो रही',
      close: 'बंद करें',
      stockInTitle: 'स्टॉक आया', confirmStock: 'स्टॉक कन्फर्म करें', stockInAsk: '{n} आइटम का स्टॉक। कन्फर्म करें?',
      stockInDone: 'स्टॉक जुड़ गया। {list}।', stockNowItem: '{name} अब {n} {unit}', stockInSaved: 'खरीद #{no} सेव हो गई',
      stockInCancelled: 'स्टॉक एंट्री रद्द',
      newItemTitle: 'नया आइटम', addItem: 'आइटम जोड़ें', addNewMedicine: 'नया आइटम जोड़ें',
      newItemAsk: 'नया आइटम: {name}, {price}, {stock}। कन्फर्म करें?', newItemMissing: 'नाम और MRP भरिए',
      newItemDone: 'नया आइटम जुड़ गया: {name}', itemExists: 'यह आइटम पहले से है: {name}। इसका स्टॉक जोड़ें?',
      addStockToExisting: 'इसका स्टॉक जोड़ें',
      fieldBrand: 'नाम', fieldStrength: 'स्ट्रेंथ', fieldForm: 'प्रकार', fieldPack: 'पैक', fieldPackSize: 'एक पैक में',
      fieldPrice: 'MRP (₹)', fieldStock: 'स्टॉक (पैक)', fieldBatch: 'बैच', fieldExpiry: 'एक्सपायरी (YYYY-MM)',
      fieldRx: 'पर्ची', rxUnknown: 'पता नहीं', rxYes: 'ज़रूरी', rxNo: 'ज़रूरी नहीं',
      edit: 'बदलें', save: 'सेव करें', savedItem: 'सेव हो गया',
      uploadCsv: 'खरीद सूची अपलोड (CSV)', csvTitle: 'खरीद सूची',
      csvSummary: '{n} लाइन · {ok} मिल गए · {unsure} चुनना है', csvChoose: '— चुनें —',
      csvPickFor: '{name} के लिए दवाई', csvAddAll: 'सब जोड़ें', csvDone: '{n} आइटम का स्टॉक जुड़ गया',
      csvNothing: 'कुछ चुना नहीं', csvTooBig: 'फ़ाइल 2 MB से बड़ी है',
      purchasesToday: 'आज आया स्टॉक', purchasesNone: 'आज कोई स्टॉक नहीं आया',
      subtotal: 'उप-योग', discount: 'छूट', discountType: 'छूट का तरीका', taxable: 'कर योग्य राशि', roundOff: 'राउंड ऑफ',
      discountSet: '{text} छूट', discountBad: 'छूट 0–30% या बिल से कम होनी चाहिए',
      payment: 'भुगतान', pay_cash: 'नकद', pay_upi: 'UPI', pay_card: 'कार्ड', pay_udhaar: 'उधार',
      askCustomer: 'किसके खाते में?', askDoctor: 'Rx दवाई है। डॉक्टर का नाम?',
      udhaarWritten: '{name} के खाते में लिख दिया।', askWhose: 'किसका उधार? नाम बोलिए।',
      udhaarSay: '{name} का {total} बाकी है', udhaarNone: '{name} का कुछ बाकी नहीं है',
      doctorLabel: 'डॉक्टर', doctorPlaceholder: 'डॉ. नाम (ज़रूरी नहीं)', clearDoctor: 'डॉक्टर का नाम हटाएँ',
      shopNote: 'सेटिंग्स में दुकान की जानकारी भरिए।', openSettings: 'सेटिंग्स',
      doseMorning: 'सुबह', doseAfternoon: 'दोपहर', doseNight: 'रात', doseFood: 'खाना', doseDays: '{n} दिन',
      doseDaysLabel: 'दिन', doseNote: 'नोट', food_before: 'खाने से पहले', food_after: 'खाने के बाद', food_empty: 'खाली पेट',
      addDose: '+ खुराक', editDose: 'खुराक', removeDose: 'खुराक हटाएँ', asAdvised: 'डॉक्टर की सलाह के अनुसार',
      taxInvoice: 'टैक्स इनवॉइस', date: 'तारीख', phone: 'फ़ोन', dlNo: 'डी.एल. नं.', item: 'दवाई', qty: 'मात्रा', amount: 'राशि',
      thankYou: 'धन्यवाद! जल्दी ठीक हो जाइए।', payUpi: 'UPI से भुगतान करें', upiQr: 'UPI भुगतान QR कोड',
      printBill: 'बिल प्रिंट करें', printNeedsSave: 'पहले बिल कन्फर्म करें, फिर प्रिंट।', printing: 'प्रिंट हो रहा है…',
      settingsTitle: 'दुकान की सेटिंग्स', setShopName: 'दुकान का नाम', setAddress: 'पता', setPhone: 'फ़ोन',
      setDl: 'ड्रग लाइसेंस नं.', setGstin: 'GSTIN (15 अक्षर)', setUpi: 'UPI ID', setDefaultGst: 'डिफ़ॉल्ट GST %',
      setPaper: 'कागज़', saveSettings: 'सेटिंग्स सेव करें', settingsSaved: 'सेटिंग्स सेव हो गईं',
      fieldGst: 'GST %', gstDefault: 'दुकान का डिफ़ॉल्ट ({n}%)', gstNote: 'GST दरें अपने अकाउंटेंट से जाँच लें।',
      next: 'आगे →', saveBill: 'बिल सेव करें', backToBill: '‹ बिल', checkoutTitle: 'चेकआउट',
      taxDetails: 'टैक्स विवरण', viewInvoice: 'इनवॉइस देखें', removeBtn: 'हटाएँ',
      sastaPill: '₹ सस्ता', cheaperLine: '{name} — {saves} सस्ता', cheaperLineUnit: '{name} — {saves}/गोली सस्ता',
      doseWarnShort: 'एक ही सॉल्ट दो बार: {salt}', language: 'भाषा', typeToggle: 'टाइप करें', payBtnUdhaar: 'उधार',
      speechLangLabel: 'बोलने की भाषा', speechAuto: 'अपने-आप (भाषा के अनुसार)',
      shopNoteBody: 'दुकान का नाम, पता और GSTIN हर बिल पर छपते हैं।',
      loadingMeds: 'दवाइयाँ लोड हो रही हैं…',
      serverDown: 'सर्वर से कनेक्ट नहीं हो पा रहा। क्या फार्मी चल रहा है? (docker compose up)', retry: 'फिर कोशिश करें',
      micBlocked: 'माइक बंद है। एड्रेस बार में ताले (lock) के आइकन पर क्लिक करें → Microphone Allow करें, फिर पेज रीलोड करें।',
      typeInstead: 'आप टाइप भी कर सकते हैं', saveFailed: 'सेव नहीं हुआ। फिर कोशिश करें।',
      demoShop: 'डेमो दुकान की जानकारी भरें', demoShopDone: 'डेमो जानकारी भर दी। जाँचकर सेटिंग्स सेव करें।',
      demoNote: 'डेमो डेटा',
      companyAsk: '{name} की दवाई दिखाऊँ?', companyStock: '{name} की {n} दवाइयाँ स्टॉक में हैं',
      companyNone: '{name} की कोई दवाई स्टॉक में नहीं है', companyBrandNone: '{salt} का {company} ब्रांड नहीं मिला, सारे ब्रांड दिखा रहा हूँ',
      voiceReplies: 'आवाज़ में जवाब', mode_normal: 'सामान्य', mode_discreet: 'धीरे (निजी)', mode_silent: 'चुप',
      modeHint_normal: 'हर जवाब बोला जाएगा।',
      modeHint_discreet: 'एक्सपायरी, उधार, स्टॉक, बिक्री और ग्राहक के नाम सिर्फ़ स्क्रीन पर।',
      modeHint_silent: 'कुछ नहीं बोलेगा; काम और चेतावनी पर बीप।',
      modeToast_normal: 'सामान्य मोड: जवाब बोले जाएँगे', modeToast_discreet: 'निजी मोड: ज़रूरी बातें सिर्फ़ स्क्रीन पर',
      modeToast_silent: 'चुप मोड: कुछ नहीं बोलेगा', modeSpoken_normal: 'सामान्य मोड। अब जवाब बोलूँगा।',
      voiceBtn: 'आवाज़: {mode}', beepOnActions: 'काम पर बीप', listenNote: 'फार्मी सिर्फ़ माइक टैप करने के बाद सुनता है, और थोड़ी चुप्पी के बाद खुद रुक जाता है।',
      checkParchi: 'पर्ची चेक', checkTitle: 'पर्ची चेक', makeBill: 'बिल बनाएँ',
      checkHint: 'पर्ची की दवाइयाँ बोलिए। हो जाए तो "बस" बोलिए।',
      checkStartSay: 'पर्ची की दवाइयाँ बोलिए। हो जाए तो बस बोलिए।',
      checkAddedSay: '{n} जोड़ दीं। अगली बोलिए, या बस।', checkNextSay: 'अगली बोलिए, या बस।',
      checkSummary: '{n} दवाइयाँ · {ok} हैं · {soon} जल्दी एक्सपायर · {out} नहीं हैं',
      sayAvail: '{n} दवाइयाँ हैं।', sayExpSoon: '{name} का बैच {days} दिन में एक्सपायर होगा, वही पहले दीजिए।',
      sayOut: '{name} खत्म है।', sayNotFound: '{name} नहीं मिला।', sayAlt: 'सेम सॉल्ट में {alt} है।',
      checkRemoved: '{name} हटा दिया', checkBilled: '{n} दवाइयाँ बिल में जोड़ दीं।', checkOrdered: '{n} ऑर्डर सूची में।',
      statusLow: 'कम: {n} बचे', statusOut: 'स्टॉक नहीं', statusExpired: 'सिर्फ़ एक्सपायर्ड स्टॉक', statusChoose: 'कौन सा?',
      statusNotFound: 'नहीं मिला', daysLeft: '{n} दिन', giveBatch: 'बैच {batch} दीजिए', giveNext: 'यह दीजिए',
      expiredBatches: 'एक्सपायर्ड, मत दीजिए', sameSaltInStock: 'सेम सॉल्ट स्टॉक में:', sameSalt: 'सेम सॉल्ट',
      sameSaltChosen: 'इसकी जगह {name} देंगे (आपकी मर्ज़ी)',
      batchSay: 'बैच {batch}, {exp} एक्सपायरी, पहले वही दीजिए।', batchSayNoCode: '{exp} एक्सपायरी वाला पहले दीजिए।',
      batchNone: '{name} स्टॉक में नहीं है', batchExpiredOnly: '{name} का सिर्फ़ एक्सपायर्ड स्टॉक है, मत दीजिए',
      batchUnknown: '{name} का बैच और एक्सपायरी लिखी नहीं है',
      toOrderTitle: 'मँगवाना है', toOrderNone: 'कुछ मँगवाना नहीं', clearList: 'साफ़ करें',
      tabSheet: 'शीट', sheetTitleLabel: 'शीट का नाम', supplierLabel: 'सप्लायर', purchaseTitle: 'खरीद {date}',
      colMedicine: 'दवाई', colCompany: 'कंपनी', colBatch: 'बैच', colExpiry: 'एक्सपायरी', colQty: 'मात्रा', colUnit: 'इकाई',
      colMrp: 'MRP', colRate: 'रेट', colAmount: 'राशि', newItemTag: 'नया आइटम',
      downloadExcel: 'Excel डाउनलोड', csv: 'CSV', shareWhatsappShort: 'WhatsApp', addToStock: 'स्टॉक में डालें', newSheet: 'नई शीट',
      addedToStockTag: 'स्टॉक में डाल दिया', sheetEmptyTitle: 'माइक दबाकर एक-एक आइटम बोलिए',
      sheetEmptyExample: 'जैसे: Telma 40, Glenmark, बैच T234, एक्सपायरी मार्च 2028, बीस पत्ते, MRP 180, रेट 120',
      sheetNext: 'अगला आइटम बोलिए।', sheetNotUnderstood: 'दवाई का नाम, मात्रा, बैच और एक्सपायरी बोलिए।',
      sheetNewConfirm: 'नई शीट शुरू करें? "हाँ" बोलिए या हाँ दबाइए।', sheetNewDone: 'नई शीट', yes: 'हाँ',
      sheetEmptyErr: 'शीट खाली है', sheetDownloaded: 'Excel फ़ाइल डाउनलोड हो गई', sheetAlready: 'यह शीट स्टॉक में डाल चुके हैं',
      sheetRemoved: 'पिछली पंक्ति हटा दी', sheetNoRow: 'ऐसी कोई पंक्ति नहीं है', sheetEdited: 'पंक्ति {n} बदल दी।',
      sheetItems: '{n} आइटम', sheetFixRow: 'पंक्ति {n} में दवाई और मात्रा चाहिए', sheetStockDone: 'स्टॉक में डाल दिया: {n} आइटम',
      badExpiry: 'एक्सपायरी ऐसे लिखें: "Mar 2028" या "3/28"',
      tabCounter: 'कितना हुआ?', counterHint: 'माइक टैप करके आइटम बोलिए: "Dolo दो, Pan-D एक"',
      counterNextBtn: 'अगला ग्राहक →', billDo: 'बिल दो', counterNothing: 'सेव करने को कुछ नहीं',
      counterExpired: 'एक्सपायर्ड स्टॉक, नहीं बेच सकते: {names}। हटाएँ या बदलें।',
      saleSaved: 'सेव हो गया {total}', itemsSkipped: '{n} आइटम छोड़ा', undo: 'वापस', saleUndone: '{total} की बिक्री वापस, स्टॉक वापस',
      saleQuick: 'तुरंत', saleBill: 'बिल', todaySplit: '{quick} तुरंत बिक्री · {bills} बिल', addOne: '{name} एक जोड़ें',
      tapToSpeak: 'बोलने के लिए टैप करें', listeningTap: 'सुन रहा हूँ… रोकने के लिए टैप करें',
      mainScreenLabel: 'मुख्य स्क्रीन', mainCounter: 'कितना हुआ? (कैलकुलेटर)', mainCounterHint: 'बिक्री अपने-आप तुरंत बिक्री बनकर सेव होती है।',
      mainBill: 'बिल', mainBillHint: 'हर बिक्री ग्राहक का बिल।', autoSaveLabel: 'अपने-आप सेव', roundLabel: 'कुल राउंड करें',
      roundNone: 'राउंड नहीं', micModeLabel: 'माइक', micTap: 'टैप से चालू / बंद', micTapHint: 'टैप से चालू, फिर टैप से बंद; खुद भी रुक जाता है।',
      micHold: 'दबाए रखें', micHoldHint: 'सिर्फ़ माइक दबाए रखने तक सुनता है।', micSilenceLabel: 'चुप्पी के बाद बंद', micLimitLabel: 'ज़्यादा से ज़्यादा सुनना',
      // Voice commands
      notUnderstood: 'समझ नहीं आया। \'मदद\' बोलिए।',
      helpTitle: 'आवाज़ के कमांड',
      helpHint: 'इनमें से कुछ भी बोलिए, या टैप कीजिए।',
      helpSay: 'बोलिए: कितना हुआ, बिल बनाओ, UPI से, प्रिंट करो, अगला ग्राहक।',
      helpGroup_sale: 'बिक्री',
      helpGroup_people: 'ग्राहक और भुगतान',
      helpGroup_share: 'प्रिंट और शेयर',
      helpGroup_stock: 'स्टॉक और रिपोर्ट',
      helpGroup_screens: 'स्क्रीन',
      helpGroup_voice: 'आवाज़',
      helpGroup_camera: 'कैमरा',
      helpGroup_help: 'मदद',
      cmd_total: 'कुल बताओ',
      cmd_bill: 'बिल खोलो',
      cmd_save: 'सेव',
      cmd_next: 'अगला ग्राहक',
      cmd_undo: 'वापस',
      cmd_newBill: 'नया बिल (पहले पूछेगा)',
      cmd_print: 'प्रिंट',
      cmd_whatsapp: 'WhatsApp पर भेजो',
      cmd_expiryShare: 'एक्सपायरी रिपोर्ट WhatsApp पर',
      cmd_expiry: 'एक्सपायरी अलर्ट',
      cmd_today: 'आज का हिसाब',
      cmd_check: 'पर्ची चेक',
      cmd_camera: 'कैमरा (अभी इस संस्करण में नहीं)',
      cmd_reset: 'डेमो डेटा रीसेट (पहले पूछेगा)',
      cmd_tab: 'खोलो',
      cmd_mode: 'आवाज़',
      cmd_help: 'यह सूची',
      cmd_customer: 'ग्राहक',
      cmd_doctor: 'डॉक्टर',
      cmd_payment: 'भुगतान',
      cmd_discount: 'छूट',
      cmd_stockQuery: 'दवाई का स्टॉक',
      cmd_stockIn: 'स्टॉक आया',
      confirmAsk: 'पक्का? हाँ बोलिए।',
      confirmCancelled: 'रद्द, कुछ नहीं बदला',
      cameraMissing: 'कैमरा स्कैन अभी इस संस्करण में नहीं है',
      totalSay: 'कुल {total}',
      cmdBillOpen: 'बिल खुल गया',
      cmdSaving: 'सेव हो रहा है…',
      alreadySaved: 'पहले ही सेव है',
      nothingToUndo: 'वापस करने को कुछ नहीं',
      whatsappPreparing: 'WhatsApp…',
      whatsappReady: 'WhatsApp तैयार',
      pressButton: 'बटन दबाइए',
      sendWhatsapp: 'WhatsApp पर भेजें',
      todaySay: 'आज: {total}, {n} बिक्री ({quick} तुरंत)',
      alertsTitle: 'अलर्ट',
      alertsSay: '{expired} एक्सपायर्ड, {soon} 90 दिन में एक्सपायर, {low} कम स्टॉक।',
      alertsExpired: 'एक्सपायर्ड',
      alertsSoon: '90 दिन में एक्सपायर',
      alertsLow: 'कम स्टॉक',
      alertsNone: 'कोई एक्सपायरी अलर्ट नहीं',
      expiryReportTitle: 'एक्सपायरी रिपोर्ट'
    }
  };

  const LANGS = ['en', 'hinglish', 'hi'];
  const HTML_LANG = { en: 'en', hinglish: 'hi-Latn', hi: 'hi' };
  const VIEWS = ['bill', 'stock', 'today', 'sheet'];
  // The round language button shows a short name; speech follows the UI language
  // (हिंदी -> hi-IN, English and Hinglish -> en-IN) unless Settings picks one.
  const SHORT = { en: 'EN', hinglish: 'Hi', hi: 'हि' };
  const SPEECH = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN' };

  let lang = 'en';
  let toastTimer = null;

  /* ---------------- Saved settings (localStorage may be blocked) ---------------- */

  // Read a saved setting, or null if storage is not available.
  function load(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  // Save a setting; quietly do nothing if storage is not available.
  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode etc. */ }
  }

  /* ---------------- Language ---------------- */

  // Look up a label in the current language (falls back to English, then the key itself).
  // vars fills {placeholders}: t('saved', { no: 1001 }) -> "Bill 1001 saved".
  function t(key, vars) {
    let s = (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.en[key] || key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
    return s;
  }

  // Put every translated label on the page. Uses textContent / attributes only.
  function applyLang() {
    document.documentElement.lang = HTML_LANG[lang];
    document.querySelectorAll('[data-i18n]').forEach(el => {
      // The caption keeps live speech once app.js has written into it.
      if (el.id === 'heard' && el.dataset.filled === '1') return;
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach(el => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
    document.querySelectorAll('#lang-switch [data-lang]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
    });
    const langBtn = document.getElementById('lang-btn');
    if (langBtn) langBtn.textContent = SHORT[lang];
  }

  // The speech-recognition language: the Settings override if one is picked, else from the UI language.
  function getSpeechLang() {
    const sel = document.getElementById('speech-lang');
    const v = sel ? sel.value : load('pharmi_speechLang');
    return v === 'hi-IN' || v === 'en-IN' ? v : SPEECH[lang];
  }

  // Open / close the small language menu under the round button.
  function setLangMenu(open) {
    const menu = document.getElementById('lang-switch');
    const btn = document.getElementById('lang-btn');
    if (!menu || !btn) return;
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) {
      const current = menu.querySelector('[aria-pressed="true"]') || menu.querySelector('button');
      if (current) current.focus();
    }
  }

  // Switch the UI language, remember it, and tell app.js.
  function setLang(next) {
    if (!LANGS.includes(next)) return;
    lang = next;
    store('pharmi_lang', lang);
    applyLang();
    document.dispatchEvent(new CustomEvent('pharmi:lang', { detail: { lang } }));
  }

  /* ---------------- Views (tabs) ---------------- */

  // Show one view ("bill", "stock" or "today"), hide the others, and mark its tab.
  function setView(name) {
    if (!VIEWS.includes(name)) return;
    VIEWS.forEach(v => {
      const view = document.getElementById('view-' + v);
      const tab = document.getElementById('tab-' + v);
      if (view) view.hidden = v !== name;
      if (tab) {
        if (v === name) tab.setAttribute('aria-current', 'page');
        else tab.removeAttribute('aria-current');
      }
    });
    // The page never scrolls (app shell): start the new tab at the top of the main area instead.
    const main = document.getElementById('main');
    if (main) main.scrollTop = 0;
    // The shell knows the open tab (the mic is shown on the Bill and Sheet tabs).
    const shell = document.getElementById('app-shell');
    if (shell && shell.dataset) shell.dataset.view = name;
    document.dispatchEvent(new CustomEvent('pharmi:view', { detail: { view: name } }));
  }

  /* ---------------- Toast ---------------- */

  // Show a short message at the bottom. type: "info" (default), "ok", "warn" or "error".
  // Errors stay a little longer. Plain text only.
  function showToast(text, type) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.className = 'toast' + (type && type !== 'info' ? ' toast-' + type : '');
    el.textContent = String(text == null ? '' : text);
    el.hidden = false;
    clearTimeout(toastTimer);
    // Errors and private (Discreet / Silent) messages stay longer: they are not spoken.
    toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' || type === 'private' ? 6500 : 3500);
  }

  /* ---------------- Start-up ---------------- */

  // One-time move of settings saved under the old app name (Pharmi) to the "pharmi_" keys.
  // An existing new key wins; the old keys are removed either way. Storage may be blocked: ignore.
  function migrateOldKeys() {
    try {
      [['dawabol.lang', 'pharmi_lang'], ['dawabol.speechLang', 'pharmi_speechLang']].forEach(([oldKey, newKey]) => {
        const value = localStorage.getItem(oldKey);
        if (value === null) return;
        if (localStorage.getItem(newKey) === null) localStorage.setItem(newKey, value);
        localStorage.removeItem(oldKey);
      });
      localStorage.removeItem('dawabol.shopChipDismissed');   // no longer used
      sessionStorage.removeItem('dawabol.saltNames');         // a cache; reloaded under the new key
    } catch (e) { /* private mode etc. */ }
  }

  // Wire up the buttons and apply saved settings.
  function init() {
    migrateOldKeys();
    const saved = load('pharmi_lang');
    lang = LANGS.includes(saved) ? saved : 'en';
    applyLang();

    document.querySelectorAll('#lang-switch [data-lang]').forEach(btn => {
      btn.addEventListener('click', () => {
        setLang(btn.dataset.lang);
        setLangMenu(false);
        const langBtn = document.getElementById('lang-btn');
        if (langBtn) langBtn.focus();
      });
    });
    const langBtn = document.getElementById('lang-btn');
    const langMenu = document.getElementById('lang-switch');
    if (langBtn && langMenu) {
      langBtn.addEventListener('click', () => setLangMenu(langMenu.hidden));
      // Close on a tap outside, or on Escape.
      document.addEventListener('pointerdown', e => {
        if (!langMenu.hidden && !langMenu.contains(e.target) && !langBtn.contains(e.target)) setLangMenu(false);
      });
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !langMenu.hidden) { setLangMenu(false); langBtn.focus(); }
      });
    }

    document.querySelectorAll('.bottom-nav [data-view]').forEach(btn => {
      btn.addEventListener('click', () => setView(btn.dataset.view));
    });

    // Speech language override (Settings). Empty = follow the UI language. Kept on this device.
    const speech = document.getElementById('speech-lang');
    if (speech) {
      const savedSpeech = load('pharmi_speechLang');
      speech.value = savedSpeech && [...speech.options].some(o => o.value === savedSpeech) ? savedSpeech : '';
      speech.addEventListener('change', () => store('pharmi_speechLang', speech.value));
    }

    // Tap the toast to dismiss it.
    const toast = document.getElementById('toast');
    if (toast) toast.addEventListener('click', () => { toast.hidden = true; });

    // The typing form must not reload the page, even before app.js handles it.
    const form = document.getElementById('type-form');
    if (form) form.addEventListener('submit', e => e.preventDefault());
  }

  window.PharmiUI = { t, showToast, setView, getLang: () => lang, setLang, getSpeechLang };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
