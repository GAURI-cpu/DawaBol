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
      billTitle: 'Bill', emptyBill: 'Hold the mic and say your order', emptyExample: 'e.g. Dolo 650 do patta, Pan-D ek strip',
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
      micError: 'Voice error: {code}', notUnderstood: 'Sorry, I did not understand. Say a medicine name.',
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
      trySample: 'Try a sample order', loadingMeds: 'Loading medicines…',
      serverDown: 'Server not reachable. Is Pharmi running? (docker compose up)', retry: 'Retry',
      micBlocked: 'Microphone blocked. Click the lock icon in the address bar → Allow microphone, then reload.',
      typeInstead: 'You can type instead', saveFailed: "Couldn't save. Try again.",
      demoShop: 'Load demo shop details', demoShopDone: 'Demo details filled in. Check them, then Save settings.',
      demoNote: 'Demo data'
    },
    hinglish: {
      speechLang: 'Awaaz',
      tabBill: 'Bill', tabStock: 'Stock', tabToday: 'Aaj',
      youSaid: 'Aapne kaha', heardEmpty: '…',
      billTitle: 'Bill', emptyBill: 'Mic dabakar order boliye', emptyExample: 'jaise: Dolo 650 do patta, Pan-D ek strip',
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
      micError: 'Awaaz mein dikkat: {code}', notUnderstood: 'Samajh nahi aaya. Dawai ka naam boliye.',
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
      trySample: 'Sample order try karein', loadingMeds: 'Dawaiyan load ho rahi hain…',
      serverDown: 'Server se connect nahi ho pa raha. Kya Pharmi chal raha hai? (docker compose up)', retry: 'Dobara try karein',
      micBlocked: 'Mic band hai. Address bar mein taale (lock) ke icon par click karein → Microphone Allow karein, phir page reload karein.',
      typeInstead: 'Aap type bhi kar sakte hain', saveFailed: 'Save nahi hua. Dobara try karein.',
      demoShop: 'Demo dukaan ki details bharein', demoShopDone: 'Demo details bhar di. Check karke Settings save karein.',
      demoNote: 'Demo data'
    },
    hi: {
      speechLang: 'आवाज़',
      tabBill: 'बिल', tabStock: 'स्टॉक', tabToday: 'आज',
      youSaid: 'आपने कहा', heardEmpty: '…',
      billTitle: 'बिल', emptyBill: 'माइक दबाकर ऑर्डर बोलिए', emptyExample: 'जैसे: Dolo 650 दो पत्ता, Pan-D एक स्ट्रिप',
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
      micError: 'आवाज़ में दिक्कत: {code}', notUnderstood: 'समझ नहीं आया। दवाई का नाम बोलिए।',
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
      trySample: 'नमूना ऑर्डर आज़माएँ', loadingMeds: 'दवाइयाँ लोड हो रही हैं…',
      serverDown: 'सर्वर से कनेक्ट नहीं हो पा रहा। क्या फार्मी चल रहा है? (docker compose up)', retry: 'फिर कोशिश करें',
      micBlocked: 'माइक बंद है। एड्रेस बार में ताले (lock) के आइकन पर क्लिक करें → Microphone Allow करें, फिर पेज रीलोड करें।',
      typeInstead: 'आप टाइप भी कर सकते हैं', saveFailed: 'सेव नहीं हुआ। फिर कोशिश करें।',
      demoShop: 'डेमो दुकान की जानकारी भरें', demoShopDone: 'डेमो जानकारी भर दी। जाँचकर सेटिंग्स सेव करें।',
      demoNote: 'डेमो डेटा'
    }
  };

  const LANGS = ['en', 'hinglish', 'hi'];
  const HTML_LANG = { en: 'en', hinglish: 'hi-Latn', hi: 'hi' };
  const VIEWS = ['bill', 'stock', 'today'];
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
    // The shell knows the open tab (the mic is shown on the Bill tab only).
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
    toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 6000 : 3500);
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
