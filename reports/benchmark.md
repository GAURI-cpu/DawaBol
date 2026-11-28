# Pharmi accuracy benchmark

2026-11-28 · sample 5000 (seed 20241128) of 241950 medicines in stock (db.json) · 182.8 s · estimated time for --all: about 146 min

Each item is said in up to six ways and run through the same pipeline as the app (parser → salt check → match → decide). **Correct**: the right medicine (or a pack-size twin) is added. **Asked**: a question is asked and the right medicine is an option. **Not found**: nothing usable. **Wrong**: a different medicine is added without asking (the worst case).

## Overall and by variant

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| **Overall** | 18544 | 71.1% | 12.8% | 83.8% | 14.4% | 1.8% |
| Overall without salt | 16181 | 81.4% | 13.4% | 94.9% | 3.1% | 2.1% |
| normal | 5000 | 84.2% | 12.2% | 96.4% | 2.2% | 1.4% |
| numwords | 3346 | 87.4% | 10.8% | 98.1% | 1.3% | 0.6% |
| deva | 5000 | 77.6% | 14.6% | 92.2% | 5% | 2.8% |
| mishear | 2308 | 75.3% | 17.2% | 92.5% | 3.7% | 3.8% |
| company | 527 | 81.4% | 14.2% | 95.6% | 1.9% | 2.5% |
| salt | 2363 | 0% | 8.2% | 8.2% | 91.8% | 0% |

Variants: normal "Dolo 650 do patta" · numwords "Dolo chhe sau pachaas ek patta" · deva "डोलो 650 दो पत्ता" · mishear (z→j, ph→f, double→single, v↔w, final vowel dropped) · company "Dolo 650 Micro Labs ka ek patta" · salt "paracetamol 650 ek patta".

For **salt** the app shows the 5 cheapest in-stock brands of that salt, so most items cannot be among them; see "salt: not in the 5 brands shown" below.

## Before → after the matching fixes

Same sample (sample 5000 (seed 20241128)). Earlier report: 2026-11-28.

| | Correct | Asked | Not found | Wrong |
|---|---|---|---|---|
| **Overall** | 49.6% → 71.1% | 14.9% → 12.8% | 24.5% → 14.4% | 10.9% → 1.8% |
| Overall without salt | 56.9% → 81.4% | 15.9% → 13.4% | 14.7% → 3.1% | 12.5% → 2.1% |
| normal | 62.5% → 84.2% | 13.9% → 12.2% | 12% → 2.2% | 11.6% → 1.4% |
| numwords | 45.2% → 87.4% | 21.8% → 10.8% | 18.7% → 1.3% | 14.3% → 0.6% |
| deva | 58.4% → 77.6% | 14% → 14.6% | 15.9% → 5% | 11.7% → 2.8% |
| mishear | 56.5% → 75.3% | 14.9% → 17.2% | 13.7% → 3.7% | 14.9% → 3.8% |
| company | 66.2% → 81.4% | 19% → 14.2% | 8.2% → 1.9% | 6.6% → 2.5% |
| salt | 0% → 0% | 8.2% → 8.2% | 91.8% → 91.8% | 0% → 0% |
| WRONG cases | | | | 2021 → 333 |

## Why variants failed (not found + wrong)

- **salt**: salt: not in the 5 brands shown (2147), best score below 0.62 (17), salt: resolved to another ingredient/strength (3), no candidates (1), salt has no brands at this strength (1), parser found no medicine (1)
- **deva**: asked, right medicine not among options (189), other medicine (131), best score below 0.62 (54), extra bill line (10), salt has no brands at this strength (2), salt: not in the 5 brands shown (2), parser found no medicine (2), routed as query:stock (1)
- **normal**: asked, right medicine not among options (97), other medicine (59), extra bill line (13), salt has no brands at this strength (3), salt: not in the 5 brands shown (3), parser found no medicine (3), best score below 0.62 (2), routed as query:stock (1)
- **numwords**: asked, right medicine not among options (38), other medicine (19), salt has no brands at this strength (2), salt: not in the 5 brands shown (2), parser found no medicine (1)
- **company**: asked, right medicine not among options (10), other medicine (9), extra bill line (4)
- **mishear**: other medicine (82), asked, right medicine not among options (79), extra bill line (6), best score below 0.62 (3), salt has no brands at this strength (2), salt: not in the 5 brands shown (1)

## The 30 worst WRONG cases (of 333)

Different salt first, then the most confident.

| Variant | Spoken | Expected | Got | Same salt? |
|---|---|---|---|---|
| deva | अटकुरिउम 25 दो पत्ता | Atacurium 25mg/ml Injection | Atcurium 25mg Injection | **no** |
| deva | डेप्रिड एम 2 दो पत्ता | Deprid M 2mg/12.5mg Tablet | Deppride M 2mg/500mg Tablet | **no** |
| deva | सीग्नकोर्ट 6 दो पत्ता | Cygnacort 6 Tablet | Signcort 6mg Oral Suspension | **no** |
| mishear (drop final vowel) | jim 250 do patta | Jime 250mg Tablet | Zim 250mg Tablet | **no** |
| mishear (z->j + drop final vowel) | jax 500 do patta | Zaxi 500mg Tablet | Zax 500mg Injection | **no** |
| mishear (drop final vowel) | repar 750 do patta | Repare 750 mg/250 mg Capsule | Re Pair 750mg/50mg/250mg Tablet | **no** |
| mishear (drop final vowel) | exim 200 do patta | Exime 200mg Capsule | Exim 200mg Tablet | **no** |
| mishear (double->single) | metop 25 do patta | Meetop 25 Tablet SR | Mettop 25mg Tablet XL | **no** |
| mishear (double->single + drop final vowel) | leon 500 do | Leeone 500mg Injection | Leon 500 Tablet | **no** |
| mishear (double->single) | acebok 100 do patta | Acebook 100mg/325mg Tablet | Acebo 100mg Capsule | **no** |
| deva | एस सेफ़ 125 दो पत्ता | S Cef 125mg Tablet DT | Ecef 125mg Dry Syrup | **no** |
| mishear (double->single) | jome d 10 do patta | Jomee D 10mg/20mg Capsule | Zomed 10mg Tablet | **no** |
| mishear (drop final vowel) | fixbas s 500 do | Fixbase S 500mg/250mg Injection | Fixbase 500mg Injection | **no** |
| mishear (z->j + drop final vowel) | atolif ej 10 do patta | Atolife EZ 10mg/10mg Tablet | Atolife 10 Tablet | **no** |
| mishear (v<->w) | fixitrix cw 200 do patta | Fixitrix CV 200mg/125mg Tablet | Fixitrix 200mg Tablet DT | **no** |
| mishear (drop final vowel) | amic sp 100 do patta | Amice SP 100mg/325mg/10mg Tablet | Amix 100mg Injection | **no** |
| mishear (v<->w) | glimicraft mw 2 do patta | Glimicraft MV 2mg/500mg/0.2mg Tablet | Glimicraft 2mg Tablet | **no** |
| normal | Clingen Plus do | Clingen Plus Suppository | Clingen 3 Vaginal Suppository | **no** |
| deva | क्लिन्गेन प्लुस दो पत्ता | Clingen Plus Suppository | Clingen 3 Vaginal Suppository | **no** |
| company | Clingen Plus Aristo ka ek patta | Clingen Plus Suppository | Clingen 3 Vaginal Suppository | **no** |
| normal | Isibrex Plus 1 do | Isibrex Plus 1% Eye Drop | Isibrex 0.5% Eye Drop | **no** |
| numwords | Isibrex Plus ek ek | Isibrex Plus 1% Eye Drop | Isibrex 0.5% Eye Drop | **no** |
| deva | इसिब्रेक्स प्लुस 1 दो पत्ता | Isibrex Plus 1% Eye Drop | Isibrex 0.5% Eye Drop | **no** |
| normal | Celonz Plus 0.5 do patta | Celonz Plus 0.5mg/10mg Tablet | Celonz 0.5mg Tablet | **no** |
| deva | सेलोन्ज़ प्लुस 0.5 दो पत्ता | Celonz Plus 0.5mg/10mg Tablet | Celonz 0.5mg Tablet | **no** |
| mishear (z->j) | celonj plus 0.5 do patta | Celonz Plus 0.5mg/10mg Tablet | Celonz 0.5mg Tablet | **no** |
| normal | Dextrom Plus do bottle | Dextrom Plus Syrup | Dextrom Syrup | **no** |
| deva | डेक्स्ट्रोम प्लुस दो पत्ता | Dextrom Plus Syrup | Dextrom Syrup | **no** |
| deva | डी कोफ़्फ़ दो पत्ता | D Koff Syrup | Dicof Syrup | **no** |
| normal | Betacerin Plus 50 do patta | Betacerin Plus 50mg/750mg/250mg Tablet | Betacerin 50mg Capsule | **no** |

## The 30 most common NOTFOUND patterns

| Count | Pattern (variant · reason · brand shape) | Examples |
|---:|---|---|
| 1819 | salt · salt: not in the 5 brands shown · plain brand | "ondansetron 2 ek patta" -> Vomic 2mg Drop; "cefixime 100 ek patta" -> Grewia 100mg Tablet; "cefpodoxime proxetil 200 ek patta" -> Cefpoma 200mg Tablet |
| 144 | salt · salt: not in the 5 brands shown · multi-word brand | "bisoprolol 2.5 ek patta" -> StayHappi Bisoprolol 2.5mg Tablet; "fenofibrate 160 ek patta" -> TG Fit 160mg Tablet; "cefadroxil 125 ek patta" -> Neoxil KID 125mg Tablet |
| 79 | salt · salt: not in the 5 brands shown · no strength | "diclofenac 75 ek patta" -> Fliclo Injection; "ondansetron 2 ek patta" -> Helicoset Injection; "cefadroxil 250 ek patta" -> Oysodrox Syrup |
| 48 | deva · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "ग्लिमिडक-पीएम1 फ़ोर्टे दो पत्ता" -> Glimidac-PM1 Forte Tablet SR; "डी सिक्क पी 100 दो पत्ता" -> D Sick P 100mg/325mg Tablet; "प्रेगबिड डी दो पत्ता" -> Pregabid D 75/20 Capsule DR |
| 37 | deva · asked, right medicine not among options · multi-word brand, no strength | "नूट्रोमेर प्लुस दो पत्ता" -> Nootromer Plus Tablet; "सेट्रिश डी दो पत्ता" -> Cetrish D Suspension; "टीप्लिन सी दो पत्ता" -> Typlin C Tablet |
| 35 | salt · salt: not in the 5 brands shown · very short brand | "glimepiride 2 ek patta" -> SG 2mg Tablet; "nicorandil 10 ek patta" -> PCA 10mg Tablet; "imipramine 25 ek patta" -> Imee 25 Tablet |
| 34 | salt · salt: not in the 5 brands shown · punctuation in brand | "metoprolol succinate 47.5 ek patta" -> Aclomet-XL 50 Tablet; "esomeprazole 20 ek patta" -> Inte-Zol 20 Capsule DR; "ondansetron 8 ek patta" -> Ondem-MD 8 Tablet |
| 30 | normal · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "Pregabid D do patta" -> Pregabid D 75/20 Capsule DR; "Normaline Plus 25 do patta" -> Normaline Plus 25mg/10mg Tablet; "T- DS do bottle" -> T-98 DS Suspension |
| 24 | normal · asked, right medicine not among options · multi-word brand, no strength | "Nootromer Plus do patta" -> Nootromer Plus Tablet; "Cetrish D do bottle" -> Cetrish D Suspension; "Ascoril Plus do patta" -> Ascoril Plus Tablet |
| 23 | deva · best score below 0.62 · multi-word brand, no strength | "एचपी किट दो पत्ता" -> HP Kit; "एमवाई ज़ोले एफ दो पत्ता" -> My Zole F Cream; "टीबीआर डी दो पत्ता" -> Tbr D Capsule |
| 22 | deva · asked, right medicine not among options · multi-word brand | "ज़नोसिन एफ 200 दो पत्ता" -> Zanocin F 200 mg/200 mg Tablet; "एल जी सेफ़ 200 दो पत्ता" -> L G Cef 200mg Tablet; "नोकोल्ड प्लुस 125 दो पत्ता" -> Nocold Plus 125 mg/60 mg/1 mg Syrup |
| 22 | deva · asked, right medicine not among options · punctuation in brand, no strength | "एले-एम दो पत्ता" -> Ele-M Tablet; "ट्र्फ़ी-एक्सएल दो पत्ता" -> Trfy-XL Cream; "कोल्ड्नील-प्लुस दो पत्ता" -> Coldnyl-Plus Tablet |
| 21 | numwords · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "Normaline Plus pachchees ek patta" -> Normaline Plus 25mg/10mg Tablet; "Nimip-P ek sau ek patta" -> Nimip-P 100mg/500mg Tablet; "Klonac Plus ek sau ek patta" -> Klonac Plus 100mg/325mg Tablet |
| 20 | deva · asked, right medicine not among options · no strength | "नीपर दो पत्ता" -> Neepar Suspension; "सेट्रिला दो पत्ता" -> Cetrila Syrup; "मगसिप दो पत्ता" -> Magasip Syrup |
| 19 | mishear · asked, right medicine not among options · multi-word brand, no strength | "pemef forte do bottle" -> Peemef Forte Syrup; "acetr p do bottle" -> Acetra P Syrup; "corectal plus do bottle" -> Correctal Plus Syrup |
| 18 | mishear · asked, right medicine not among options · plain brand | "jypan 40 do" -> Zypan 40mg Injection; "amce 250 do" -> Amcee 250mg Injection; "toccef 200 do patta" -> Tooccef 200mg Tablet |
| 16 | mishear · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "normalin plus 25 do patta" -> Normaline Plus 25mg/10mg Tablet; "delfin plus 50 do patta" -> Delfina Plus 50mg/500mg Tablet; "mowin plus 100 do patta" -> Movin Plus 100mg/325mg Tablet |
| 14 | salt · best score below 0.62 · plain brand | "progesterone (natural micronized) 100 ek patta" -> Nafiprone 100mg Soft Gelatin Capsule; "progesterone (natural micronized) 100 ek patta" -> Softy 100mg Capsule; "progesterone (natural micronized) 200 ek patta" -> Freegest 200mg Soft Gelatin Capsule |
| 14 | mishear · asked, right medicine not among options · no strength | "nepar do bottle" -> Neepar Suspension; "veev do" -> Weeva Lotion; "cetril do bottle" -> Cetrila Syrup |
| 13 | salt · salt: not in the 5 brands shown · punctuation in brand, no strength | "acebrophylline 100 ek patta" -> AB-Resp Tablet; "cetirizine 10 ek patta" -> Incid-L Tablet; "rabeprazole 20 ek patta" -> Rabvid-IV Injection |
| 13 | normal · asked, right medicine not among options · no strength | "Neepar do bottle" -> Neepar Suspension; "Cetrila do bottle" -> Cetrila Syrup; "Kutica do tube" -> Kutica Cream |
| 12 | salt · salt: not in the 5 brands shown · multi-word brand, no strength | "budesonide 0.5 ek patta" -> Budebest Nebuliser Suspension; "paracetamol 500 ek patta" -> Xykaa Rapid Tablet; "paracetamol 1000 ek patta" -> Galpara IV Infusion |
| 11 | deva · asked, right medicine not among options · plain brand | "डेफ़्ललेक 6 दो पत्ता" -> Deflalec 6mg Tablet; "ज़ीपन 40 दो पत्ता" -> Zypan 40mg Injection; "ज़िथ्रो 500 दो पत्ता" -> Zithro 500mg Tablet |
| 11 | normal · asked, right medicine not among options · punctuation in brand, no strength | "Coldnyl-Plus do patta" -> Coldnyl-Plus Tablet; "Cimcobal-Plus do" -> Cimcobal-Plus Injection; "IT-Lab do tube" -> IT-Lab Gel |
| 11 | deva · asked, right medicine not among options · very short brand | "एसजी 2 दो पत्ता" -> SG 2mg Tablet; "वीएच 3 दो पत्ता" -> VH 3 Vaginal Soft Gelatin Capsule; "टीआरज़ेड 5 दो पत्ता" -> Trz 5mg Tablet |
| 10 | deva · best score below 0.62 · punctuation in brand, no strength | "रव्लगे-एलएसआर दो पत्ता" -> Ravlage-LSR Capsule; "रेबल-एलएस दो पत्ता" -> Rebal-LS Capsule; "एच-ओने दो पत्ता" -> H-One Cream |
| 8 | numwords · asked, right medicine not among options · plain brand | "Zypan chaalis ek" -> Zypan 40mg Injection; "Loxet saath ek patta" -> Loxet 60mg Tablet; "Zithro paanch sau ek patta" -> Zithro 500mg Tablet |
| 8 | deva · asked, right medicine not among options · punctuation in brand | "एन-सनिगेस्ट 200 दो पत्ता" -> N-Sanigest 200 Soft Gelatin Capsule; "कुटिल-एक 300 दो पत्ता" -> Qutil-EC 300 Tablet; "डी-वेनिज़ेप 100 दो पत्ता" -> D-Venizep 100 Tablet ER |
| 7 | deva · best score below 0.62 · digits in brand, punctuation in brand, multi-word brand, no strength | "आरबीज़ेड एलएस 75 दो पत्ता" -> Rbz LS 75mg/20mg Capsule; "एलएक्सएम पी 8 दो पत्ता" -> Lxm P 8mg/325mg Tablet; "विन बीपी सीटी दो पत्ता" -> Win BP CT 20/12.5 Tablet |
| 7 | normal · asked, right medicine not among options · multi-word brand | "Nocold Plus 125 do bottle" -> Nocold Plus 125 mg/60 mg/1 mg Syrup; "Dom One 5 do bottle" -> Dom One 5mg Suspension; "Cefnorm Plus 50 do bottle" -> Cefnorm Plus 50mg Dry Syrup |

## By form

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| tablet | 11810 | 71.6% | 11.3% | 82.9% | 15.2% | 1.9% |
| injection | 2610 | 70% | 12.5% | 82.5% | 16% | 1.5% |
| capsule | 1586 | 73.2% | 12.6% | 85.8% | 12.8% | 1.4% |
| syrup | 1565 | 65.4% | 19.4% | 84.9% | 13.1% | 2% |
| cream | 311 | 71.1% | 20.6% | 91.6% | 6.8% | 1.6% |
| drops | 259 | 83.8% | 10% | 93.8% | 3.5% | 2.7% |
| other | 110 | 74.5% | 15.5% | 90% | 6.4% | 3.6% |
| gel | 99 | 74.7% | 21.2% | 96% | 4% | 0% |
| lotion | 75 | 38.7% | 58.7% | 97.3% | 1.3% | 1.3% |
| solution | 37 | 70.3% | 24.3% | 94.6% | 2.7% | 2.7% |
| powder | 31 | 64.5% | 22.6% | 87.1% | 12.9% | 0% |
| inhaler | 26 | 76.9% | 19.2% | 96.2% | 3.8% | 0% |
| spray | 25 | 96% | 4% | 100% | 0% | 0% |

## Top 20 companies

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| Sun Pharmaceutical Industries Ltd | 258 | 75.6% | 15.1% | 90.7% | 9.3% | 0% |
| Intas Pharmaceuticals Ltd | 198 | 74.7% | 12.6% | 87.4% | 11.1% | 1.5% |
| Alkem Laboratories Ltd | 163 | 68.1% | 22.1% | 90.2% | 9.2% | 0.6% |
| Torrent Pharmaceuticals Ltd | 160 | 75% | 11.3% | 86.3% | 11.9% | 1.9% |
| Cipla Ltd | 159 | 69.8% | 15.7% | 85.5% | 14.5% | 0% |
| Abbott | 147 | 65.3% | 12.9% | 78.2% | 15% | 6.8% |
| Lupin Ltd | 139 | 68.3% | 20.1% | 88.5% | 8.6% | 2.9% |
| Zydus Cadila | 129 | 62% | 27.9% | 89.9% | 9.3% | 0.8% |
| Mankind Pharma Ltd | 127 | 65.4% | 13.4% | 78.7% | 15.7% | 5.5% |
| Leeford Healthcare Ltd | 101 | 69.3% | 18.8% | 88.1% | 11.9% | 0% |
| Micro Labs Ltd | 97 | 76.3% | 13.4% | 89.7% | 10.3% | 0% |
| Macleods Pharmaceuticals Pvt Ltd | 93 | 64.5% | 21.5% | 86% | 11.8% | 2.2% |
| Emcure Pharmaceuticals Ltd | 80 | 80% | 10% | 90% | 10% | 0% |
| Glenmark Pharmaceuticals Ltd | 75 | 57.3% | 22.7% | 80% | 16% | 4% |
| Cadila Pharmaceuticals Ltd | 62 | 79% | 8.1% | 87.1% | 12.9% | 0% |
| Aristo Pharmaceuticals Pvt Ltd | 52 | 73.1% | 11.5% | 84.6% | 9.6% | 5.8% |
| East West Pharma | 46 | 71.7% | 15.2% | 87% | 13% | 0% |
| Dr Reddy's Laboratories Ltd | 39 | 76.9% | 5.1% | 82.1% | 7.7% | 10.3% |
| Alembic Pharmaceuticals Ltd | 33 | 90.9% | 3% | 93.9% | 6.1% | 0% |
| Elder Pharmaceuticals Ltd | 26 | 65.4% | 26.9% | 92.3% | 7.7% | 0% |
