# Pharmi accuracy benchmark

2026-11-28 · sample 5000 (seed 20241128) of 241950 medicines in stock (db.json) · 207.5 s · estimated time for --all: about 166 min

Each item is said in up to six ways and run through the same pipeline as the app (parser → salt check → match → decide). **Correct**: the right medicine (or a pack-size twin) is added. **Asked**: a question is asked and the right medicine is an option. **Not found**: nothing usable. **Wrong**: a different medicine is added without asking (the worst case).

## Overall and by variant

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| **Overall** | 18544 | 49.6% | 14.9% | 64.6% | 24.5% | 10.9% |
| normal | 5000 | 62.5% | 13.9% | 76.4% | 12% | 11.6% |
| numwords | 3346 | 45.2% | 21.8% | 66.9% | 18.7% | 14.3% |
| deva | 5000 | 58.4% | 14% | 72.4% | 15.9% | 11.7% |
| mishear | 2308 | 56.5% | 14.9% | 71.4% | 13.7% | 14.9% |
| company | 527 | 66.2% | 19% | 85.2% | 8.2% | 6.6% |
| salt | 2363 | 0% | 8.2% | 8.2% | 91.8% | 0% |

Variants: normal "Dolo 650 do patta" · numwords "Dolo chhe sau pachaas ek patta" · deva "डोलो 650 दो पत्ता" · mishear (z→j, ph→f, double→single, v↔w, final vowel dropped) · company "Dolo 650 Micro Labs ka ek patta" · salt "paracetamol 650 ek patta".

For **salt** the app shows the 5 cheapest in-stock brands of that salt, so most items cannot be among them; see "salt: not in the 5 brands shown" below.

## Why variants failed (not found + wrong)

- **normal**: asked, right medicine not among options (578), other medicine (571), best score below 0.62 (14), extra bill line (7), salt: not in the 5 brands shown (3), parser found no medicine (3), salt has no brands at this strength (2), routed as query:stock (1)
- **numwords**: asked, right medicine not among options (605), other medicine (480), best score below 0.62 (14), salt has no brands at this strength (3), salt: not in the 5 brands shown (2), parser found no medicine (1), salt: resolved to another ingredient/strength (1)
- **deva**: asked, right medicine not among options (693), other medicine (579), best score below 0.62 (96), extra bill line (5), salt has no brands at this strength (2), salt: not in the 5 brands shown (2), parser found no medicine (2), routed as query:stock (1)
- **salt**: salt: not in the 5 brands shown (2147), best score below 0.62 (17), salt: resolved to another ingredient/strength (3), no candidates (1), salt has no brands at this strength (1), parser found no medicine (1)
- **mishear**: other medicine (341), asked, right medicine not among options (302), best score below 0.62 (11), extra bill line (3), salt has no brands at this strength (2), salt: not in the 5 brands shown (1)
- **company**: asked, right medicine not among options (43), other medicine (32), extra bill line (3)

## The 30 worst WRONG cases (of 2021)

Different salt first, then the most confident.

| Variant | Spoken | Expected | Got | Same salt? |
|---|---|---|---|---|
| normal | Huminsulin N 100 do | Huminsulin N 100IU/ml Injection | Huminsulin R 100IU Cartridge | **no** |
| normal | Ebram M 10 do patta | Ebram M 10mg/10mg Tablet | Ebram 10mg Tablet | **no** |
| normal | Flo Fast T 200 do patta | Flo Fast T 200mg/600mg Tablet | Flo Fast 200mg Tablet | **no** |
| numwords | Flo Fast T do sau ek patta | Flo Fast T 200mg/600mg Tablet | Flo Fast 200mg Tablet | **no** |
| normal | Nimip-P 100 do patta | Nimip-P 100mg/500mg Tablet | Nimip 100mg Tablet MD | **no** |
| numwords | Nimip-P ek sau ek patta | Nimip-P 100mg/500mg Tablet | Nimip 100mg Tablet MD | **no** |
| mishear (drop final vowel) | cefmebi o 200 do patta | Cefmebio O 200mg/200mg Tablet | Cefmebio 200 Tablet DT | **no** |
| normal | Depten OZ 20 do patta | Depten OZ 20mg/10mg Tablet | Depten OZ 20 mg/5 mg Tablet | **no** |
| numwords | Depten OZ bees ek patta | Depten OZ 20mg/10mg Tablet | Depten OZ 20 mg/5 mg Tablet | **no** |
| deva | डेप्टेन ओज़ 20 दो पत्ता | Depten OZ 20mg/10mg Tablet | Depten OZ 20 mg/5 mg Tablet | **no** |
| mishear (z->j) | depten oj 20 do patta | Depten OZ 20mg/10mg Tablet | Depten OZ 20 mg/5 mg Tablet | **no** |
| normal | Ucocetry LA 5 do patta | Ucocetry LA 5mg/60mg Tablet | Ucocetry L 5mg Tablet | **no** |
| deva | उकोसेट्री ला 5 दो पत्ता | Ucocetry LA 5mg/60mg Tablet | Ucocetry L 5mg Tablet | **no** |
| deva | अटकुरिउम 25 दो पत्ता | Atacurium 25mg/ml Injection | Atcurium 25mg Injection | **no** |
| normal | Sunglim M 1 do patta | Sunglim M 1mg/500mg Tablet | Sunglim 1mg Tablet | **no** |
| normal | Intocef 250 do | Intocef 250mg/125mg Injection | Intocef 250mg Injection | **no** |
| deva | इन्टोसेफ़ 250 दो पत्ता | Intocef 250mg/125mg Injection | Intocef 250mg Injection | **no** |
| deva | सीग्नकोर्ट 6 दो पत्ता | Cygnacort 6 Tablet | Signcort 6mg Oral Suspension | **no** |
| normal | Ferticleft C 100 do patta | Ferticleft C 100mg/100mg Capsule | Ferticleft 100mg Capsule | **no** |
| numwords | Ferticleft C ek sau ek patta | Ferticleft C 100mg/100mg Capsule | Ferticleft 100mg Capsule | **no** |
| normal | Laviceftra S 1000 do | Laviceftra S 1000mg/500mg Injection | Laviceftra 1000mg Injection | **no** |
| mishear (drop final vowel) | jim 250 do patta | Jime 250mg Tablet | Zim 250mg Tablet | **no** |
| normal | Losris H 50 do patta | Losris H 50mg/12.5mg Tablet | Losris 50mg Tablet | **no** |
| numwords | Losris H pachaas ek patta | Losris H 50mg/12.5mg Tablet | Losris 50mg Tablet | **no** |
| normal | Medipride M 1 do patta | Medipride M 1mg/500mg Tablet | Medipride 1mg Tablet | **no** |
| normal | Afixim-OF 200 do patta | Afixim-OF 200mg/200mg Tablet | Afixim 200mg Tablet | **no** |
| numwords | Afixim-OF do sau ek patta | Afixim-OF 200mg/200mg Tablet | Afixim 200mg Tablet | **no** |
| deva | अफ़िक्सिम-ओफ़ 200 दो पत्ता | Afixim-OF 200mg/200mg Tablet | Afixim 200mg Tablet | **no** |
| normal | Oriza OF 200 do patta | Oriza OF 200mg/500mg Tablet | Oriza 200mg Tablet | **no** |
| numwords | Oriza OF do sau ek patta | Oriza OF 200mg/500mg Tablet | Oriza 200mg Tablet | **no** |

## The 30 most common NOTFOUND patterns

| Count | Pattern (variant · reason · brand shape) | Examples |
|---:|---|---|
| 1819 | salt · salt: not in the 5 brands shown · plain brand | "ondansetron 2 ek patta" -> Vomic 2mg Drop; "cefixime 100 ek patta" -> Grewia 100mg Tablet; "cefpodoxime proxetil 200 ek patta" -> Cefpoma 200mg Tablet |
| 477 | deva · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "निमुफ़िएड पी 100 दो पत्ता" -> Nimufied P 100mg/325mg Tablet; "इटोकव 20 दो पत्ता" -> Itokav 20mg/150mg Capsule SR; "लिमुस पी 100 दो पत्ता" -> Limus P 100mg/325mg Tablet |
| 458 | normal · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "Nimufied P 100 do patta" -> Nimufied P 100mg/325mg Tablet; "Itokav 20 do patta" -> Itokav 20mg/150mg Capsule SR; "Rabecas D 10 do patta" -> Rabecas D 10mg/20mg Tablet |
| 458 | numwords · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "Nimufied P ek sau ek patta" -> Nimufied P 100mg/325mg Tablet; "Krip Cef S paanch sau ek" -> Krip Cef S 500mg/500mg Injection; "Itokav bees ek patta" -> Itokav 20mg/150mg Capsule SR |
| 212 | mishear · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "itokaw 20 do patta" -> Itokav 20mg/150mg Capsule SR; "glimispic m 2 do patta" -> Glimispica M 2mg/1000mg Tablet; "clawigod lb 500 do patta" -> Clavigood LB 500mg/125mg Tablet |
| 144 | salt · salt: not in the 5 brands shown · multi-word brand | "bisoprolol 2.5 ek patta" -> StayHappi Bisoprolol 2.5mg Tablet; "fenofibrate 160 ek patta" -> TG Fit 160mg Tablet; "cefadroxil 125 ek patta" -> Neoxil KID 125mg Tablet |
| 125 | numwords · asked, right medicine not among options · plain brand | "Susten do sau ek" -> Susten 200 Injection; "Diocef do sau pachaas ek" -> Diocef 250mg Injection; "Oflobid do sau ek" -> Oflobid 200mg Infusion |
| 79 | salt · salt: not in the 5 brands shown · no strength | "diclofenac 75 ek patta" -> Fliclo Injection; "ondansetron 2 ek patta" -> Helicoset Injection; "cefadroxil 250 ek patta" -> Oysodrox Syrup |
| 66 | deva · best score below 0.62 · digits in brand, punctuation in brand, multi-word brand, no strength | "ज़ेलोफ़ेनक एमआर 100 दो पत्ता" -> Zelofenac MR 100mg/325mg/250mg Tablet; "क्लविगूड एलबी 500 दो पत्ता" -> Clavigood LB 500mg/125mg Tablet; "थुनोर गोल्ड 75 दो पत्ता" -> Thunor Gold 75mg/10mg/75mg Tablet |
| 54 | deva · asked, right medicine not among options · plain brand | "डेफ़्ललेक 6 दो पत्ता" -> Deflalec 6mg Tablet; "मेलोप 0.1 दो पत्ता" -> Melop 0.1% Eye Drop; "सेट्रोकरे 0.25 दो पत्ता" -> Cetrocare 0.25mg Injection |
| 43 | deva · asked, right medicine not among options · multi-word brand, no strength | "नूट्रोमेर प्लुस दो पत्ता" -> Nootromer Plus Tablet; "हिस्टा बीआर दो पत्ता" -> Hista BR Syrup; "टीप्लिन सी दो पत्ता" -> Typlin C Tablet |
| 42 | normal · asked, right medicine not among options · plain brand | "Melop 0.1 do" -> Melop 0.1% Eye Drop; "Cetrocare 0.25 do" -> Cetrocare 0.25mg Injection; "Zypan 40 do" -> Zypan 40mg Injection |
| 35 | mishear · asked, right medicine not among options · plain brand | "jypan 40 do" -> Zypan 40mg Injection; "amce 250 do" -> Amcee 250mg Injection; "jolax 0.25 do patta" -> Zolax 0.25 Tablet |
| 35 | salt · salt: not in the 5 brands shown · very short brand | "glimepiride 2 ek patta" -> SG 2mg Tablet; "nicorandil 10 ek patta" -> PCA 10mg Tablet; "imipramine 25 ek patta" -> Imee 25 Tablet |
| 34 | salt · salt: not in the 5 brands shown · punctuation in brand | "metoprolol succinate 47.5 ek patta" -> Aclomet-XL 50 Tablet; "esomeprazole 20 ek patta" -> Inte-Zol 20 Capsule DR; "ondansetron 8 ek patta" -> Ondem-MD 8 Tablet |
| 33 | deva · asked, right medicine not among options · multi-word brand | "एल जी सेफ़ 200 दो पत्ता" -> L G Cef 200mg Tablet; "नोकोल्ड प्लुस 125 दो पत्ता" -> Nocold Plus 125 mg/60 mg/1 mg Syrup; "क्यू रब 20 दो पत्ता" -> Q Rab 20mg Tablet |
| 29 | normal · asked, right medicine not among options · multi-word brand, no strength | "Nootromer Plus do patta" -> Nootromer Plus Tablet; "My Zole F do tube" -> My Zole F Cream; "Ascoril Plus do patta" -> Ascoril Plus Tablet |
| 29 | deva · asked, right medicine not among options · punctuation in brand, no strength | "एले-एम दो पत्ता" -> Ele-M Tablet; "ट्र्फ़ी-एक्सएल दो पत्ता" -> Trfy-XL Cream; "इट-लब दो पत्ता" -> IT-Lab Gel |
| 28 | company · asked, right medicine not among options · digits in brand, punctuation in brand, multi-word brand, no strength | "Pregabid D Intas ka ek patta" -> Pregabid D 75/20 Capsule DR; "Synalgesic 20 Pfizer ka ek patta" -> Synalgesic 20mg/500mg Tablet; "Normaline Plus 25 Mankind ka ek patta" -> Normaline Plus 25mg/10mg Tablet |
| 20 | deva · asked, right medicine not among options · no strength | "नीपर दो पत्ता" -> Neepar Suspension; "रन्टक दो पत्ता" -> Rantac Syrup Mint; "सेट्रिला दो पत्ता" -> Cetrila Syrup |
| 19 | mishear · asked, right medicine not among options · multi-word brand, no strength | "pemef forte do bottle" -> Peemef Forte Syrup; "my jole f do tube" -> My Zole F Cream; "corectal plus do bottle" -> Correctal Plus Syrup |
| 17 | numwords · asked, right medicine not among options · multi-word brand | "Nocold Plus ek sau pachchees ek bottle" -> Nocold Plus 125 mg/60 mg/1 mg Syrup; "Jubiglim M teen ek patta" -> Jubiglim M 3 Tablet PR; "StayHappi Aripiprazole das ek patta" -> StayHappi Aripiprazole 10mg Tablet |
| 14 | salt · best score below 0.62 · plain brand | "progesterone (natural micronized) 100 ek patta" -> Nafiprone 100mg Soft Gelatin Capsule; "progesterone (natural micronized) 100 ek patta" -> Softy 100mg Capsule; "progesterone (natural micronized) 200 ek patta" -> Freegest 200mg Soft Gelatin Capsule |
| 14 | normal · best score below 0.62 · digits in brand, punctuation in brand, multi-word brand, no strength | "Thunor Gold 75 do patta" -> Thunor Gold 75mg/10mg/75mg Tablet; "D Sick P 100 do patta" -> D Sick P 100mg/325mg Tablet; "Damclav CV 500 do patta" -> Damclav CV 500mg/125mg Tablet |
| 14 | numwords · best score below 0.62 · digits in brand, punctuation in brand, multi-word brand, no strength | "D Sick P ek sau ek patta" -> D Sick P 100mg/325mg Tablet; "Damclav CV paanch sau ek patta" -> Damclav CV 500mg/125mg Tablet; "DXN-SB ek hazaar ek" -> DXN-SB 1000mg/500mg Injection |
| 14 | normal · asked, right medicine not among options · multi-word brand | "Nocold Plus 125 do bottle" -> Nocold Plus 125 mg/60 mg/1 mg Syrup; "Glimpure MV 2.3 do patta" -> Glimpure MV 2.3 Tablet; "Tetan CT 6.25 do patta" -> Tetan CT 6.25 Tablet |
| 13 | salt · salt: not in the 5 brands shown · punctuation in brand, no strength | "acebrophylline 100 ek patta" -> AB-Resp Tablet; "cetirizine 10 ek patta" -> Incid-L Tablet; "rabeprazole 20 ek patta" -> Rabvid-IV Injection |
| 13 | normal · asked, right medicine not among options · no strength | "Neepar do bottle" -> Neepar Suspension; "Rantac do bottle" -> Rantac Syrup Mint; "Cetrila do bottle" -> Cetrila Syrup |
| 13 | mishear · asked, right medicine not among options · no strength | "veev do" -> Weeva Lotion; "cetril do bottle" -> Cetrila Syrup; "silenc do bottle" -> Silence Expectorant |
| 12 | salt · salt: not in the 5 brands shown · multi-word brand, no strength | "budesonide 0.5 ek patta" -> Budebest Nebuliser Suspension; "paracetamol 500 ek patta" -> Xykaa Rapid Tablet; "paracetamol 1000 ek patta" -> Galpara IV Infusion |

## By form

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| tablet | 11810 | 48.5% | 13% | 61.6% | 26.5% | 11.9% |
| injection | 2610 | 44.4% | 17.2% | 61.6% | 25.9% | 12.5% |
| capsule | 1586 | 50.2% | 13.3% | 63.5% | 24.7% | 11.9% |
| syrup | 1565 | 59.3% | 20% | 79.3% | 16.8% | 3.9% |
| cream | 311 | 50.5% | 33.4% | 83.9% | 12.2% | 3.9% |
| drops | 259 | 76.4% | 10.8% | 87.3% | 8.5% | 4.2% |
| other | 110 | 65.5% | 14.5% | 80% | 11.8% | 8.2% |
| gel | 99 | 62.6% | 28.3% | 90.9% | 4% | 5.1% |
| lotion | 75 | 37.3% | 52% | 89.3% | 8% | 2.7% |
| solution | 37 | 51.4% | 45.9% | 97.3% | 0% | 2.7% |
| powder | 31 | 51.6% | 32.3% | 83.9% | 16.1% | 0% |
| inhaler | 26 | 92.3% | 7.7% | 100% | 0% | 0% |
| spray | 25 | 72% | 20% | 92% | 4% | 4% |

## Top 20 companies

| | Variants | Correct | Asked | Correct + asked | Not found | Wrong |
|---|---:|---:|---:|---:|---:|---:|
| Sun Pharmaceutical Industries Ltd | 258 | 61.6% | 20.9% | 82.6% | 14.3% | 3.1% |
| Intas Pharmaceuticals Ltd | 198 | 65.7% | 11.6% | 77.3% | 17.2% | 5.6% |
| Alkem Laboratories Ltd | 163 | 54.6% | 23.9% | 78.5% | 17.2% | 4.3% |
| Torrent Pharmaceuticals Ltd | 160 | 56.9% | 16.9% | 73.8% | 19.4% | 6.9% |
| Cipla Ltd | 159 | 57.9% | 23.3% | 81.1% | 16.4% | 2.5% |
| Abbott | 147 | 49.7% | 19% | 68.7% | 18.4% | 12.9% |
| Lupin Ltd | 139 | 52.5% | 23.7% | 76.3% | 14.4% | 9.4% |
| Zydus Cadila | 129 | 48.1% | 31.8% | 79.8% | 12.4% | 7.8% |
| Mankind Pharma Ltd | 127 | 42.5% | 18.9% | 61.4% | 30.7% | 7.9% |
| Leeford Healthcare Ltd | 101 | 44.6% | 34.7% | 79.2% | 16.8% | 4% |
| Micro Labs Ltd | 97 | 51.5% | 22.7% | 74.2% | 12.4% | 13.4% |
| Macleods Pharmaceuticals Pvt Ltd | 93 | 48.4% | 21.5% | 69.9% | 20.4% | 9.7% |
| Emcure Pharmaceuticals Ltd | 80 | 58.8% | 17.5% | 76.3% | 23.8% | 0% |
| Glenmark Pharmaceuticals Ltd | 75 | 38.7% | 26.7% | 65.3% | 26.7% | 8% |
| Cadila Pharmaceuticals Ltd | 62 | 74.2% | 8.1% | 82.3% | 14.5% | 3.2% |
| Aristo Pharmaceuticals Pvt Ltd | 52 | 50% | 15.4% | 65.4% | 19.2% | 15.4% |
| East West Pharma | 46 | 45.7% | 15.2% | 60.9% | 34.8% | 4.3% |
| Dr Reddy's Laboratories Ltd | 39 | 64.1% | 17.9% | 82.1% | 7.7% | 10.3% |
| Alembic Pharmaceuticals Ltd | 33 | 69.7% | 3% | 72.7% | 27.3% | 0% |
| Elder Pharmaceuticals Ltd | 26 | 61.5% | 7.7% | 69.2% | 30.8% | 0% |
