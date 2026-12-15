# Controlled Physics PDF — OCR reconciliation

**Run date:** 2026-12-08  
**Input:** `WAEC_PHYSICS_OBJECTIVE_2023_MYSCHOOLBROD.COM.NG.pdf` (15 pages)  
**Scope:** this one supplied PDF only. The other 12 PDFs were not processed.  
**Decision:** **not suitable for import.** No question was staged, published, or written to production.

## Ground truth and current-run result

Visual review of the source establishes the numbered sequence **1–50**. Questions are on PDF pages 3–4 and 6–9; pages 5 and 10 interrupt the exam with advertising. Page 11 is a malpractice disclaimer, pages 12–14 are promotions, and page 15 is a download/closing page. Pages 1–2 are the cover and instructions/answer sheet.

Repeated `MYSCHOOLBROD` footer branding/watermark appears throughout the source. The OCR page-furniture filter suppresses recognizable footer tokens, but the watermark and neighboring raster artwork still contribute stray symbols and number-like detections; page 1 and pages 11–15 are non-question matter despite their OCR text.

The unchanged Tesseract-based extraction was rerun over all 15 pages after the page-classification and page-level marker-reconciliation corrections. It returned:

| Measure | Result | Interpretation |
|---|---:|---|
| Visually known source questions | 50 | Ground truth for this supplied paper only. |
| Candidate question numbers identified / matched to source pages | 34 / 50 (68%) | Source numbers 1–3, 11–19, 23–31, 34–40, 42, 44–48. This is ID matching, not exact-text accuracy. |
| Candidates certified for exact wording and all option associations | 0 / 34 | A complete stem-plus-every-option audit was not completed; number matching does not establish exact-content accuracy. All remain human-correction candidates. |
| Structurally complete candidates | 20 | Has a number, stem length ≥8, source page, and nonblank A–D fields. Not evidence that wording or option text is correct. |
| Structurally incomplete candidates | 14 | Fails at least one of those structural checks. |
| Candidates with at least one blank A–D field | 22 / 34 | Blank-field test; it does not include options that are present but misrecognized. |
| OCR marker count / extracted records | 42 / 34 | 8 marker-to-record discrepancies in the heuristic; marker count is not a verified question count. |
| Duplicate candidates | 0 | Exact normalized-stem duplicate heuristic. |
| Pages needing marker reconciliation | 3, 4, 7, 9 | Marker-like lines exceed extracted candidates; OCR marker counts can include false positives. |
| Visually confirmed omitted source numbers | **16** | 4–10, 20–22, 32–33, 41, 43, 49–50. The extractor's `missingQuestionNumbers` only reports the first 14 because its inferred range ends at candidate 48. |
| Diagram/visual candidates flagged | 3 | Requires human visual review; does not prove the diagram was attached or interpreted correctly. |
| Confidence on question pages | 77–82.5% | OCR confidence is not a correctness score. |

**Unexplained omissions after visual reconciliation: none.** All 16 absent question numbers are accounted for by the source-page review below; the parser's current numeric-range metric alone omits the trailing 49–50 gap. It must not be reported as a complete reconciliation. No missing text, option, or answer was guessed.

## Page-by-page source reconciliation and root causes

| PDF page | Source content / true question numbers | Tesseract markers → candidates | Findings and root cause |
|---:|---|---:|---|
| 1 | Cover | 0 → 0 | Correctly no question candidate; front matter is not a missing range. Raster artwork/watermark is not question text. |
| 2 | Instructions and answer sheet | 0 → 0 | Correctly no question candidate. Example/answer-sheet content must not be segmented as exam questions. |
| 3 | Q1–3 left column; Q4–5 right column | 5 → 3 (Q1–3) | Both engines show why two-column coordinates matter. Paddle column crops expose Q4 and Q5 on the right, but Tesseract's retained result loses those candidates despite five marker-like detections. Q1/Q2 choices are substantially incomplete (2/4 and 1/4); Q3 has four nonblank choices but its energy values, exponents, and frequency units are fragile. Example/instruction text above the objective section is a false-positive risk; the objective-start anchor filtered it in this run. |
| 4 | Q6–10 left; Q11–15 right | 7 → 5 (Q11–15) | All five left-column questions Q6–10 are absent from candidates. Paddle crops recover their layout and most markers, but text/diagram recognition remains noisy. Q7 depends on an oscillation diagram; Q8 has charge/mass/field notation; Q9 contains a long-distance/wavelength calculation; Q10 has a Rutherford-scattering stem. Right-column Q11/Q13/Q15 options are incomplete (1/4, 1/4, 2/4). Tesseract's column split/recognition and parser marker-to-record transition are the main loss points. |
| 5 | Advertisement; no exam question | 0 → 0 | Visually verified ad, not an omitted exam page. Earlier position-only diagnostics called this an unresolved question-page gap because it lies between question-bearing pages. The new content-first classifier reports `advertisement`; an unclassified interstitial page is now left `unreadable` for review rather than presumed question content. |
| 6 | Q16–19 left; Q20–23 right | 5 → 5 (Q16–19, Q23) | Q20–22 are absent although the Paddle right-column crop displays their numbered stems and choices. Q20 depends on a diagram of a heated metal in a box; that visual cannot be reconstructed from OCR text. Q16 and Q23 have 0/4 readable option fields due to formulas/fraction layouts; Q17 has 3/4 and Q18 1/4. Q19 has four nonblank fields, but symbols/letter association still need checking. Equations, superscripts, subscripts, and diagram layout are the main root causes. |
| 7 | Q24–29 left; Q30–35 right | 11 → 10 (Q24–31, Q34–35) | Q32–33 are absent. Paddle reads the Q33 number as `3.` in one crop, demonstrating OCR-number truncation; Q32's RLC notation is vulnerable to option-number/value confusion. Q30 has 0/4 fields; Q28/Q29/Q35 each 1/4; Q24/Q34 each 2/4. Q25–27 and Q31 have four nonblank fields but remain unverified. Superscripts, electrical units, close-packed options, and marker misrecognition break association. |
| 8 | Q36–40 left; Q41–44 right | 7 → 7 (Q36–40, Q42, Q44) | Q41 and Q43 are absent. Q41 has long multi-line choices and an edge-effects qualifier; Q43 includes powers-of-ten wavelength bounds that are especially susceptible to OCR symbol/exponent loss. Q36/Q37/Q39/Q44 each have only 2/4 option fields; Q38/Q40/Q42 have four nonblank fields. Q39–40 share preceding wire-vibration context and a diagram; their source reference must stay attached to both questions. |
| 9 | Q45–48 left; Q49–50 right | 7 → 4 (Q45–48) | Q49's shared four-statement towing-force context and Q50's velocity–time graph question are both wholly absent. Paddle's right crop drops/corrupts the marker at different crop offsets (`49` is read with an attached glyph or lost; `50` is sometimes read as `40`); OCR-number errors and right-column edge/crop sensitivity explain the loss. Q50 also requires the graph image. Q45 has 2/4 fields, Q46 0/4, Q47 1/4. Q49's shared statements must remain associated with its concluding prompt and options; Q50's graph must be visually attached, not synthesized from OCR. |
| 10 | Advertisement; no exam question | 0 → 0 | Visually verified ad, not a missing continuation. Content-based diagnostic classifies it as advertising; no source number or candidate is expected. |
| 11 | Malpractice disclaimer | 0 → 0 | Non-question end matter. This page's text describes a disclaimer, not an advertisement; heuristic classification should be interpreted with page imagery. |
| 12–14 | Social-media / website promotions | 0 → 0 | Non-question promotional matter. OCR watermark/repeated branding can create front-matter false positives but no candidate was emitted here. |
| 15 | Download/closing page | 0 → 0 | Non-question closing matter. Treat as end matter even if generic page diagnostics label promotional text as advertising. |

### Candidate option-field completeness by identified source number

The count below is the number of **nonblank** A–D fields in the current extracted record; it is not a semantic correctness judgment. All 22 records below contain at least one blank field:

- Page 3: Q1 2/4, Q2 1/4.
- Page 4: Q11 1/4, Q13 1/4, Q15 2/4.
- Page 6: Q16 0/4, Q17 3/4, Q18 1/4, Q23 0/4.
- Page 7: Q24 2/4, Q28 1/4, Q29 1/4, Q30 0/4, Q34 2/4, Q35 1/4.
- Page 8: Q36 2/4, Q37 2/4, Q39 2/4, Q44 2/4.
- Page 9: Q45 2/4, Q46 0/4, Q47 1/4.

Nonblank options can still have OCR substitutions, swapped labels, or continuation text assigned to the wrong question. In particular, option letters beside equations/diagrams are not trustworthy merely because four fields are populated.

## OCR alternatives on this same source

| Engine / configuration | Recognition and layout findings | Numbering / option association | Math, diagrams, reliability, and cost |
|---|---|---|---|
| Tesseract 7, grayscale crops, PSM 6 vs PSM 11 | Compared left/right crops on pages 3, 4, and 6. On the sampled page-3 left crop, the grayscale PSM 6/11 outputs were effectively the same (reported confidence 79); thresholded variants scored 76 and did not fix the important losses. No evidence that changing PSM alone improves this paper. | Output still drops/truncates question and option markers; the two modes did not rescue the missing source questions. | Poor on superscripts, formula layout, and image-dependent items. The full 15-page extraction completed reliably in this environment in about 49 seconds, but emitted Tesseract clipping diagnostics. No cloud/API charge; runtime/model-storage costs were not separately measured. |
| PaddleOCR browser engine with bundled PP-OCRv4 model, same source crops | Tested full pages 3–4 and separate columns on pages 3, 4, 6–9. Column crops materially improve reading order and separation: e.g. page 4 left Q6–10 and right Q11–15; full pages interleave columns. English text still contains frequent substitutions because the tested PP-OCRv4 model/dictionary is not an English-specialized model. | Often reveals a marker/stem hidden by Tesseract (Q4–5, Q6–10, Q20–22), but also misreads numbers (`33`→`3`, `50`→`40`) and produces layout-derived false splits. Does not establish reliable end-to-end option association. | Formula and diagram recovery remains weak; graphs and diagrams require retained visual regions, not OCR prose. Inference completed on tested crops, but model/runtime packaging and production reliability/cost were not measured. This trial is evidence for column-aware layout, not a proven accuracy improvement or production engine choice. |

**Alternative-selection outcome:** do not replace Tesseract with the tested Paddle configuration. Tesseract remains the operative baseline, while Paddle's column-crop behavior supports coordinate-aware reconstruction. Neither alternative was scored against a character-level/option-level labeled transcription, so no OCR accuracy improvement is claimed. Neither character count nor engine confidence is used as ground truth.

## Changes in this pass and what remains unresolved

- Page classification now gives explicit advertising text priority over “page lies between question pages”; otherwise unexplained interstitial pages remain reviewable as unreadable instead of being assumed question content. A regression test covers an ad between question pages and a malpractice disclaimer.
- Marker reconciliation now flags any page where OCR marker-like lines outnumber extracted candidates, not just pages with zero candidates. This surfaces pages 3, 4, 7, and 9 in admin diagnostics, while remaining explicitly heuristic.
- Administrators can open the original PDF at a candidate or diagnostic source page, inspect page-level confidence/marker/candidate counts and warnings, and edit extracted text/options. The opened original is a full page; current extraction does not localize a cropped question bounding region. Original extraction and source provenance remain preserved; no text or options are fabricated.
- Coordinate-based two-column handling, page/source attribution, continuation/shared-context preservation, visual references, confidence, and provenance remain in place.
- The controlled run did **not** improve candidate recall versus the previous Tesseract baseline: 34 records, 20 structurally complete, 14 incomplete, 22 with blank options, 8 marker-to-record discrepancies, zero heuristic duplicates, and 16 visually verified source-number omissions. The main limitation is still recognition/reconstruction, not merely failure to invoke an OCR engine.
- Pages 3–9 must continue to require administrator review against retained source images/regions. OCR confidence does not certify content. The migration `20261208120000_question_import_ocr_provenance.sql` remains unapplied; no database writes or publication occurred.
- Do not process the remaining 12 PDFs until the controlled paper passes question-number, text, option-association, continuation, and visual-attachment checks.

## Source recheck — page 3 (2026-12-08)

**Scope:** Reopened the retained page-3 image from the identified 15-page source (SHA-256 `0fba19c2311e260e5405b447e3d9996095afd2412d3bbb751ff7ba0b21be9edf`). This is a visual comparison only. No import item was created, edited, verified, or published; the local OCR JSON remains untouched.

### Q3 — OCR correction supported by the source, not persisted

The original local extraction is retained unchanged in `.arena-physics-pages/local-controlled-extraction.json`. It contains the following visibly erroneous OCR snippets: `Anclectron`, `—8.6 e¥`, and `3.5 eV`. The source page reads:

> An electron moves from an energy level of −8.6 eV to another level of −3.5 eV. Determine the frequency of the absorbed radiation.

The source also visibly shows four options: A, 1.24 × 10^15 Hz; B, 2.93 × 10^15 Hz; C, 3.59 × 10^16 Hz; D, 5.39 × 10^16 Hz. The source supports those wording/symbol corrections. They were **not saved as an application correction**, so there is no persisted correction-history entry and Q3 remains unapproved.

### Q4 — omitted question transcribed from page 3; answer unverified

The original page visibly contains:

> A ball of mass 0.8 kg is dropped from a height, H. Just before hitting the ground, its velocity is 5.0 m s⁻¹. Determine H. [g = 10 m s⁻²]
>
> A. 1.25 m; B. 1.60 m; C. 4.00 m; D. 6.25 m.

The page-2 image is the examination instruction/answer-sheet page; it does not supply a marked answer key. A calculation gives A, but that is **not** an authoritative answer-key verification. Q4's answer remains unverified, and the question was not staged or approved.

### Current skip/hold register

The following source numbers are confirmed absent from the 34 OCR candidates and remain held out of import. Reasons below are the observed source/layout risks recorded in the page-by-page reconciliation above; none has been reconstructed or guessed here.

| PDF page | Question numbers held | Reason |
|---:|---|---|
| 3 | 4–5 | Omitted from OCR. Q4 wording/options have now been visually transcribed, but no answer key is supplied and no app item/history exists. Q5 has not been transcribed in this review. |
| 4 | 6–10 | Whole left column omitted; Q7 is diagram-dependent and Q8–9 contain symbol/calculation risks. Manual source reconciliation required. |
| 6 | 20–22 | Right column omitted; Q20 depends on a diagram and the remaining items include equation/layout-sensitive content. |
| 7 | 32–33 | Omitted; numbering is misread/truncated and RLC notation/options are vulnerable to association errors. |
| 8 | 41, 43 | Omitted; long choices and powers-of-ten notation require exact visual transcription. |
| 9 | 49–50 | Omitted; Q49 has shared context and Q50 requires its graph to remain attached. |

These are **not certified permanently invalid**; they are not import-ready until their source text/options (and any required visual) are independently recorded and checked. The other 34 OCR candidates also remain unapproved: this pass did not complete their exact wording/option audit or verify answers against an authoritative key. Thus this review yields **0 imported, 0 application-corrected, 0 answer-key-verified questions**. The two page-3 observations above are source comparisons only.

## Complete source reconciliation follow-up — 2026-12-08

This section supersedes the earlier *hold register* status where it said omitted items had not yet been transcribed. I reopened the page images rendered from the unchanged original PDF (SHA-256 above), compared each of the 34 OCR candidate numbers and their option text against the source, and transcribed the 16 missing numbers below. The original extraction JSON was not edited. No item was staged or imported.

### Manual transcriptions of the 16 omitted questions

Transcriptions below preserve the source wording and options. Superscripts, subscripts, fractions, and units are represented typographically; for uncertain OCR, the printed source page is authoritative. No correct choices are marked.

#### PDF page 3

**Q4.** A ball of mass 0.8 kg is dropped from a height, H. Just before hitting the ground, its velocity is 5.0 m s⁻¹. Determine H. `[g = 10 m s⁻²]`

A. 1.25 m B. 1.60 m C. 4.00 m D. 6.25 m

**Q5.** Which of the following statements about latent heat are correct?

I. When ice melts, latent heat is absorbed.  
II. When water freezes, latent heat is given off.  
III. When water evaporates, latent heat is absorbed.  
IV. When water vapour condenses, latent heat is absorbed.

A. I and IV only B. II and III only C. I, II and III only D. II, III and IV only

#### PDF page 4

**Q6.** Increasing the frequency of a sound wave produces a sound with

A. longer wavelength B. reduced loudness C. higher pitch D. more overtones.

**Q7.** Which of the following diagrams correctly illustrates the mode of oscillation of air in a tube for the first overtone?

A–D are the four original tube-mode diagrams printed with the question. They were inspected in the page image and remain unaltered in the original PDF; they are not redrawn or detached into individual assets. [Source page render](../../.arena-physics-pages/page-04.jpg).

**Q8.** In a mass spectrometer, an ion of charge, q, and mass, m, moving in a path of radius, r, in a field of flux density, B, has a speed of

A. `mr/qB` B. `mq/qr` C. `Bqr/m` D. `mq/Br`

The compact fraction notation follows the printed options; the source symbols are legible in the page-4 image.

**Q9.** A sound of frequency 512 Hz reaches a listener 100 m away. If the sound travels in air at s.t.p., what is its wavelength? `[speed of sound in air = 331 m s⁻¹]`

A. 0.195 m B. 0.646 m C. 1.550 m D. 5.120 m

**Q10.** In the Rutherford scattering experiment, a beam of alpha particles was fired at a thin gold film and few of the particles were deflected considerably. This shows that the nucleus of an atom

A. contains protons and electrons distributed in a tiny volume.  
B. is positively charged and is concentrated in a tiny volume.  
C. is distributed in a tiny volume and emits alpha particles.  
D. is concentrated in a tiny volume and contains alpha particles.

#### PDF page 6

**Q20.** [Diagram: a hot metal is suspended at the centre of a closed uniform box. Thermometers E, F, G and H contact the four sides; E is above, F to the right, G below and H to the left in the source drawing.] The diagram above illustrates a hot metal suspended at the centre of a closed uniform box. Thermometers E, F, G and H are placed in contact with four sides of the box. Which of the thermometers would register the highest temperature?

A. E B. F C. G D. H

The original diagram remains in the source PDF, page 6; it was checked visually and not reconstructed. [Source page render](../../.arena-physics-pages/page-06.jpg).

**Q21.** A liquid is left in an open dish. After several days, there is less liquid in the dish. Which of the following statements explains this observation? The

A. most energetic molecules leave the surface and return.  
B. most energetic molecules leave the surface and escape into the air.  
C. least energetic molecules leave the surface and return.  
D. least energetic molecules leave the surface and escape into air.

**Q22.** The colours of the visible light region of the electromagnetic spectrum that have the shortest and longest wavelengths respectively are

A. red and blue B. yellow and blue C. indigo and violet D. violet and red.

#### PDF page 7

**Q32.** In an RLC series circuit at resonance, the voltages across the resistor and the inductor are 30 V and 40 V respectively. Determine the voltage across the capacitor.

A. 30 V B. 40 V C. 50 V D. 70 V

**Q33.** The purpose of commutators in a direct current motor is to

A. increase the efficiency of the motor.  
B. reverse the direction of the current after every half rotation.  
C. enable a uniform couple to act on the coil.  
D. increase the number of rotations per second.

#### PDF page 8

**Q41.** Which of the following statements about the properties of the electric field produced by charged parallel plates is not correct?

A. The electric field in the region outside the parallel plate is zero, except for the edge effects.  
B. The electric field is uniform everywhere in the space between the parallel plates.  
C. The magnitude of the electric field strength at any point between the plates, except near the edges, depends on the magnitude of the charge on each plate.  
D. The magnitude of the electric field strength at any point between the plates is directly proportional to the magnitude of the charge on each plate.

**Q43.** The range of wavelengths of the infrared waves in an electromagnetic spectrum is 10⁻³ m to 10⁻⁶ m. The wavelength of the radiation is

A. equal to 10⁻³ m B. longer than 10⁻³ m C. shorter than 10⁻⁶ m D. longer than 10⁻⁶ m.

#### PDF page 9

**Q49.** The following statements are observations made about a towing vehicle and a bus that is being towed.

I. The force exerted on the bus by the towing vehicle is of the same magnitude as the force that the bus exerts on the road.  
II. The force exerted on the bus by the towing vehicle is of the same magnitude as the force exerted on the towing vehicle by the bus.  
III. The towing vehicle exerts a force on the bus greater than the force exerted by the bus on the towing vehicle.  
IV. The towing vehicle exerts a force on the bus that is the same as the force the road exerts on the towing vehicle.

Which of the following statements is/are correct?

A. I only B. II only C. I, II and III only D. II, III and IV only

**Q50.** The source diagram is a velocity–time graph with vertical axis `v / m s⁻¹`, horizontal axis `t / s`, a rising segment from the origin to 40 m s⁻¹ at 4 s (point X), a horizontal segment to 8 s (point Y), then a falling segment to the time axis. The graph above illustrates a velocity-time graph. Determine the distance between X and Y.

A. 10.0 m B. 40.0 m C. 80.0 m D. 160.0 m

The graph remains in the original PDF, page 9; it was checked visually and not redrawn. [Source page render](../../.arena-physics-pages/page-09.jpg).

### 34 existing OCR candidates — one-by-one source audit

For each candidate below, the printed stem and A–D option association were checked against its source page. “OCR corrections” are documented readings from the source; they are not edits to the immutable local OCR JSON or application records. The page images remain the available visual references.

| Q | PDF page | Text and options checked against source | Source-supported OCR correction / review note | Diagram/graph | Answer-key verification | Disposition |
|---:|---:|---|---|---|---|---|
| 1 | 3 | Yes | `humidit isa` → “humidity is a”; restore A–D associations and C “hygrometer.” | N/A | No key | Held |
| 2 | 3 | Yes | Source options are Choroid, Iris, Cornea, Retina; OCR had `Bo lnis`, `Comea` and merged labels. | N/A | No key | Held |
| 3 | 3 | Yes | “An electron”; −8.6 eV; −3.5 eV; constants and four option values checked against print. | N/A | No key | Held |
| 11 | 4 | Yes | Source begins “A charge of 10 C”; options end in J, not OCR digits/marks. | N/A | No key | Held |
| 12 | 4 | Yes | Restore “the strength of the magnetic field of the solenoid? Inserting a”; OCR merged this with “Albi”. Retain the wording as printed; do not add “wire”. | N/A | No key | Held |
| 13 | 4 | Yes | `arc` → “are”; `2 vacuum` → “a vacuum”; “electrical conduction.” | N/A | No key | Held |
| 14 | 4 | Yes | Stem ends “is correct?”; options checked; no additional trailing OCR token retained. | N/A | No key | Held |
| 15 | 4 | Yes | Re-separate B, C and D; source confirms equal accelerations with same direction (B), equal accelerations with opposite directions (C), and P less than Q with same direction (D). | N/A | No key | Held |
| 16 | 6 | Yes | Restore M, R and G in stem and formula options. | N/A | No key | Held |
| 17 | 6 | Yes | `lea` → “lead”; source value is 8.7 × 10⁵ J kg⁻¹; restore full option text. | N/A | No key | Held |
| 18 | 6 | Yes | Restore 30°, 1000 N, coefficient 0.25, g = 10 m s⁻² and the four N-valued options. | N/A | No key | Held |
| 19 | 6 | Yes | Restore “Two objects, A and B, accelerate from rest at uniform rates. B accelerates twice as much as A. Compared to A, B travels”; options checked. | N/A | No key | Held |
| 23 | 6 | Yes | Rechecked four printed equations, including fractions and symbols; see source page 6. | N/A | No key | Held |
| 24 | 7 | Yes | `Anatom...` OCR noise normalized to “An atom in an excited state”; choices checked. | N/A | No key | Held |
| 25 | 7 | Yes | “conclusive test” and N–S/E–W option wording checked. | N/A | No key | Held |
| 26 | 7 | Yes | “Gold leaf electroscope” restored from OCR `clectroscope`; all choices checked. | N/A | No key | Held |
| 27 | 7 | Yes | Stem and four capacitor options checked; no missing visual. | N/A | No key | Held |
| 28 | 7 | Yes | Four printed alternatives checked, including the source's “magnet induction.” | N/A | No key | Held |
| 29 | 7 | Yes | “overhead electrical wires”; four options checked. | N/A | No key | Held |
| 30 | 7 | Yes | Restore emf 2 V, internal resistance 0.5 Ω, current 0.4 A and resistor P; options 5.0, 4.5, 4.0, 1.0 Ω. | N/A | No key | Held |
| 31 | 7 | Yes | Restore the question stem and option letters; source options are power, heat capacity, temperature, mass. | N/A | No key | Held |
| 34 | 7 | Yes | Restore 0.05 kg, 200 m s⁻¹, 0.95 kg and the four J-valued choices. | N/A | No key | Held |
| 35 | 7 | Yes | Restore “force of attraction between the nucleons in the nucleus of an atom”; options checked. | N/A | No key | Held |
| 36 | 8 | Yes | Stem and A–D choices checked against the scan. | N/A | No key | Held |
| 37 | 8 | Yes | Restore kettle rating 220 V, 1.06 kW; choices 3 A, 4 A, 5 A, 6 A. | N/A | No key | Held |
| 38 | 8 | Yes | Stem and mirror options checked. | N/A | No key | Held |
| 39 | 8 | Yes | Stem/options checked together with the shared wire-vibration context. | Shared wire diagram, source-checked; retained in PDF p.8 | No key | Held |
| 40 | 8 | Yes | Stem/options checked together with the shared wire-vibration context. | Same shared diagram as Q39, source-checked; retained in PDF p.8 | No key | Held |
| 42 | 8 | Yes | Restore 30 m s⁻¹ and 20 m s⁻¹; option values/units checked. | N/A | No key | Held |
| 44 | 8 | Yes | “n = 4 to n = 2”; options and photon wording checked. | N/A | No key | Held |
| 45 | 9 | Yes | Source stem specifies same force for the same period of time; choices checked. | N/A | No key | Held |
| 46 | 9 | Yes | Restore “alternating currents only”; four device names checked. | N/A | No key | Held |
| 47 | 9 | Yes | Restore 20 m s⁻¹ and 15 s; all four printed algebraic forms checked against the scan. | N/A | No key | Held |
| 48 | 9 | Yes | Stem states ratio 4; options 0°, 30°, 45°, 60° checked. | N/A | No key | Held |

### Per-question status ledger (all 50 source questions)

`Text/options` distinguishes existing OCR candidates from the 16 manual transcriptions above. `Answer` is “not verified” for every item because the supplied PDF contains no marked answer key. “Held” means no import readiness is asserted; per the instruction, nothing is staged or published.

| Q | Page | Text/options status | Visual reference status | Answer status | Import status |
|---:|---:|---|---|---|---|
| 1 | 3 | OCR candidate source-checked | N/A | Not verified | Held |
| 2 | 3 | OCR candidate source-checked | N/A | Not verified | Held |
| 3 | 3 | OCR candidate source-checked | N/A | Not verified | Held |
| 4 | 3 | Manually transcribed; source-checked | N/A | Not verified; no marked key | Held |
| 5 | 3 | Manually transcribed; source-checked | N/A | Not verified; no marked key | Held |
| 6 | 4 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 7 | 4 | Manually transcribed; source-checked | Four source diagrams checked; only in PDF | Not verified | Held |
| 8 | 4 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 9 | 4 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 10 | 4 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 11 | 4 | OCR candidate source-checked | N/A | Not verified | Held |
| 12 | 4 | OCR candidate source-checked | N/A | Not verified | Held |
| 13 | 4 | OCR candidate source-checked | N/A | Not verified | Held |
| 14 | 4 | OCR candidate source-checked | N/A | Not verified | Held |
| 15 | 4 | OCR candidate source-checked | N/A | Not verified | Held |
| 16 | 6 | OCR candidate source-checked | N/A | Not verified | Held |
| 17 | 6 | OCR candidate source-checked | N/A | Not verified | Held |
| 18 | 6 | OCR candidate source-checked | N/A | Not verified | Held |
| 19 | 6 | OCR candidate source-checked | N/A | Not verified | Held |
| 20 | 6 | Manually transcribed; source-checked | Box/thermometer diagram checked; only in PDF | Not verified | Held |
| 21 | 6 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 22 | 6 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 23 | 6 | OCR candidate source-checked | N/A | Not verified | Held |
| 24 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 25 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 26 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 27 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 28 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 29 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 30 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 31 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 32 | 7 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 33 | 7 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 34 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 35 | 7 | OCR candidate source-checked | N/A | Not verified | Held |
| 36 | 8 | OCR candidate source-checked | N/A | Not verified | Held |
| 37 | 8 | OCR candidate source-checked | N/A | Not verified | Held |
| 38 | 8 | OCR candidate source-checked | N/A | Not verified | Held |
| 39 | 8 | OCR candidate source-checked | Shared wire diagram checked; only in PDF | Not verified | Held |
| 40 | 8 | OCR candidate source-checked | Shared wire diagram checked; only in PDF | Not verified | Held |
| 41 | 8 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 42 | 8 | OCR candidate source-checked | N/A | Not verified | Held |
| 43 | 8 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 44 | 8 | OCR candidate source-checked | N/A | Not verified | Held |
| 45 | 9 | OCR candidate source-checked | N/A | Not verified | Held |
| 46 | 9 | OCR candidate source-checked | N/A | Not verified | Held |
| 47 | 9 | OCR candidate source-checked | N/A | Not verified | Held |
| 48 | 9 | OCR candidate source-checked | N/A | Not verified | Held |
| 49 | 9 | Manually transcribed; source-checked | N/A | Not verified | Held |
| 50 | 9 | Manually transcribed; source-checked | Velocity-time graph checked; only in PDF | Not verified | Held |

### Follow-up totals and remaining limits

- Existing OCR candidates source-checked one by one: **34/34**.
- Previously omitted items manually transcribed with options: **16/16**.
- Source text and A–D options checked against page images: **50/50**.
- Diagram/graph questions visually checked: **5 questions** (Q7, Q20, Q39–40, Q50); source visuals remain in the original PDF and are not separate question assets.
- Answers verified against an authoritative marked key: **0/50**. The PDF's page 2 is an unmarked answer sheet/instruction page, not an answer key. No mathematical result was promoted to verified.
- Questions ready for import: **0**. Questions held: **50**. Questions skipped for unreadability: **0**; none of the 50 source items was judged unreadable in the supplied page renders. The visual-dependent items remain held until their source figures are attached through the intended workflow.
- No question was staged, imported, or published. No database was written and no migration was applied in this reconciliation pass.

The 34 OCR records remain unchanged. This document records manual source corrections and status only; it does not replace the original OCR extraction or create application correction-history records. Answer verification and figure attachment remain blockers for every importable item.

## Physics import-readiness audit — 2026-12-08

### Answer-key investigation

Paper identity visible on the source instruction page: **WASSCE (SC) 2023, Physics 1, Objective Test, code SC 5121**. I searched repository text and filenames for this exact paper identity and Physics answer-key material, and checked the available upload filenames. No separate key matching this paper was found. Page 2 of the supplied 15-page PDF is the instructions/answer-sheet page and contains no marked answer key. Question pages and the closing/ad pages do not provide a marked key. The other uploaded PDFs were not opened or processed; filename similarities are not evidence of a matching key.

**Result:** no answer has been verified against an authoritative answer key. All 50 remain `Awaiting authoritative answer verification`; Q4 specifically remains unverified. No calculated answer, handwritten mark, or answer from another paper was treated as authoritative.

### Prepared figure assets

These documentary PNGs were cropped from the page renders of the identified original PDF. The page renders are 745 × 1053 pixels; crops are kept at the render's native pixel scale (no resizing or aspect-ratio change). Each crop retains the full pertinent question/diagram and relevant labels/options. The source PDF and page renders remain unchanged. These are reference assets only; they are not attached to question records or served to students.

| Question | Source PDF page | Asset | Use |
|---|---:|---|---|
| Q7 | 4 | [`figures/waec-physics-2023-p04-q07.png`](figures/waec-physics-2023-p04-q07.png) | Stem and all four A–D tube-mode diagrams. |
| Q20 | 6 | [`figures/waec-physics-2023-p06-q20.png`](figures/waec-physics-2023-p06-q20.png) | Hot-metal box, E/F/G/H thermometer positions, stem and choices. |
| Q39 | 8 | [`figures/waec-physics-2023-p08-q39-q40.png`](figures/waec-physics-2023-p08-q39-q40.png) | Shared wire-vibration setup/diagram and Q39. |
| Q40 | 8 | [`figures/waec-physics-2023-p08-q39-q40.png`](figures/waec-physics-2023-p08-q39-q40.png) | Same shared setup/diagram; Q40 uses the same figure. |
| Q50 | 9 | [`figures/waec-physics-2023-p09-q50.png`](figures/waec-physics-2023-p09-q50.png) | Full velocity-time graph, axes/ticks, X/Y, prompt and choices. |

Assets were visually reopened after cropping. SHA-256:

- Q7: `bd23f4c3bec5a03cf8a650ca0028e6f13ea3e86a12b818be6d152c3bd2592b80`
- Q20: `14955d6f127f1db7b08b02f3c7ec1d4a8cb95fb47748d8aa19216c7c0c0ff9c1`
- Q39/Q40: `fcbe8b2add24184c98f4117f43ea4e9990679805510b1e607472f0297d776738`
- Q50: `326d4eec80cc1a1b2344f4da0dc041d9b8d63b32d77fe8ccfa8aad5adf380f91`

### Import implementation findings (static source review only)

- **Safe staging of unanswered items:** `question_import_items.correct_option` is nullable. The review schema allows `answer_verification_status = 'unanswered'`/`'needs_review'`; the manual-transcription route creates a blank, pending item with no answer. The import tables are service-side/RLS-protected. This is the safe place for incomplete work.
- **Approval/publication guard:** `validateItem` treats a missing answer as blocking. The item verify/approve route separately records question-text and answer verification. The pending human-review migration's trigger and `commit_question_import` require human-verified wording, separately verified answer and A–D correct option, four complete options, and an attached diagram region when a visual dependency is flagged. The imported `exam_questions` guard rejects imported rows without those states. Therefore a question with no answer key can remain in staging but cannot pass the import publication path.
- **Simulator behaviour:** the normal paper projection returns text and A–D options, not answer keys, images, source regions, or diagram regions. The CBT session payload has no image/diagram field. The question-serving SQL excludes `review_status = 'rejected'` but does not itself filter on `answer_verification_status` or require `review_status = 'approved'`. The core `exam_questions.correct_option` schema is non-null, and the import-specific guard enforces answer verification before imported rows reach that table. Thus the **import path** protects the simulator from unanswered/unverified imported questions; the simulator is not itself the authoritative answer-verification gate for arbitrary pre-existing rows.
- **Diagram representation:** the pending schema adds `source_region` and `diagram_regions` JSONB page-relative regions (normalized coordinates, origin/confidence), not image bytes or a durable image URL. The commit function copies those region references to `exam_questions`; the original PDF is stored separately in the private `past-questions` bucket and referenced via import ID/source page/question number. The admin preview route renders the retained PDF page as a private PNG; original PDF download is a separate route. The simulator query does not return or render the stored region metadata. The four PNGs above are therefore prepared external reference assets, not presently attachable/renderable by the existing student simulator contract without additional product support.
- **Correction and provenance:** the pending migrations add immutable `original_ocr_extraction`, append-only `correction_history`, `corrected_question_text`, source page/question number, answer/question verification fields, and diagram regions. The review route appends correction/verification events; `commit_question_import` copies these fields to `exam_questions`. This is the intended preservation path. These migrations are still unapplied, so this is a code/schema review—not confirmation of a deployed database schema or a persisted correction record.
- **Validation verdict:** existing safeguards support incomplete/unverified staging and refuse it at approval/commit. Do not weaken them. The current simulator has no diagram payload/rendering support, so figure-dependent questions remain blocked even though documentary crops are ready. No schema changes were made.

### Question-by-question readiness classification

No item is marked ready. Every question awaits an authoritative answer key; the five figure-dependent questions also have the additional simulator-rendering blocker. For OCR-originated items, source corrections in this reconciliation document still need to be entered through the review flow if/when a staging run is authorized; the immutable OCR JSON remains unchanged.

| Q | Classification | Additional blocker / note |
|---:|---|---|
| 1 | Awaiting authoritative answer verification | OCR correction remains in this reconciliation note only; not saved to a review record. |
| 2 | Awaiting authoritative answer verification | OCR option-label/text corrections remain documentation-only. |
| 3 | Awaiting authoritative answer verification | Source-supported wording, energy-level and constant corrections remain documentation-only. |
| 4 | Awaiting authoritative answer verification | No marked key in source; expressly unverified. |
| 5 | Awaiting authoritative answer verification | No marked key in source. |
| 6 | Awaiting authoritative answer verification | No marked key in source. |
| 7 | Awaiting authoritative answer verification | Figure prepared; simulator lacks diagram asset/render field. |
| 8 | Awaiting authoritative answer verification | No marked key in source. |
| 9 | Awaiting authoritative answer verification | No marked key in source. |
| 10 | Awaiting authoritative answer verification | No marked key in source. |
| 11 | Awaiting authoritative answer verification | OCR source corrections remain documentation-only. |
| 12 | Awaiting authoritative answer verification | OCR source corrections remain documentation-only. |
| 13 | Awaiting authoritative answer verification | OCR source corrections remain documentation-only. |
| 14 | Awaiting authoritative answer verification | OCR source corrections remain documentation-only. |
| 15 | Awaiting authoritative answer verification | OCR source corrections remain documentation-only. |
| 16 | Awaiting authoritative answer verification | OCR formula transcription needs to be entered through review before import. |
| 17 | Awaiting authoritative answer verification | OCR value/wording corrections remain documentation-only. |
| 18 | Awaiting authoritative answer verification | OCR source transcription remains documentation-only. |
| 19 | Awaiting authoritative answer verification | OCR source transcription remains documentation-only. |
| 20 | Awaiting authoritative answer verification | Figure prepared; simulator lacks diagram asset/render field. |
| 21 | Awaiting authoritative answer verification | No marked key in source. |
| 22 | Awaiting authoritative answer verification | No marked key in source. |
| 23 | Awaiting authoritative answer verification | Formula transcription remains documentation-only. |
| 24 | Awaiting authoritative answer verification | OCR source correction remains documentation-only. |
| 25 | Awaiting authoritative answer verification | No marked key in source. |
| 26 | Awaiting authoritative answer verification | OCR source correction remains documentation-only. |
| 27 | Awaiting authoritative answer verification | No marked key in source. |
| 28 | Awaiting authoritative answer verification | No marked key in source. |
| 29 | Awaiting authoritative answer verification | OCR source correction remains documentation-only. |
| 30 | Awaiting authoritative answer verification | Numeric/unit normalization remains documentation-only. |
| 31 | Awaiting authoritative answer verification | OCR option-letter correction remains documentation-only. |
| 32 | Awaiting authoritative answer verification | No marked key in source. |
| 33 | Awaiting authoritative answer verification | No marked key in source. |
| 34 | Awaiting authoritative answer verification | OCR numeric/unit corrections remain documentation-only. |
| 35 | Awaiting authoritative answer verification | OCR stem correction remains documentation-only. |
| 36 | Awaiting authoritative answer verification | No marked key in source. |
| 37 | Awaiting authoritative answer verification | No marked key in source. |
| 38 | Awaiting authoritative answer verification | No marked key in source. |
| 39 | Awaiting authoritative answer verification | Shared figure prepared; simulator lacks diagram asset/render field. |
| 40 | Awaiting authoritative answer verification | Shared figure prepared; simulator lacks diagram asset/render field. |
| 41 | Awaiting authoritative answer verification | No marked key in source. |
| 42 | Awaiting authoritative answer verification | OCR unit/option corrections remain documentation-only. |
| 43 | Awaiting authoritative answer verification | No marked key in source. |
| 44 | Awaiting authoritative answer verification | OCR option correction remains documentation-only. |
| 45 | Awaiting authoritative answer verification | OCR source correction remains documentation-only. |
| 46 | Awaiting authoritative answer verification | OCR option-label correction remains documentation-only. |
| 47 | Awaiting authoritative answer verification | Formula-option normalization remains documentation-only. |
| 48 | Awaiting authoritative answer verification | No marked key in source. |
| 49 | Awaiting authoritative answer verification | No marked key in source. |
| 50 | Awaiting authoritative answer verification | Graph prepared; simulator lacks diagram asset/render field. |

**Readiness totals:** ready 0; awaiting authoritative answer verification 50; diagram files prepared 5 question mappings (4 PNGs, with Q39/Q40 sharing one); awaiting diagram file preparation 0; additionally blocked by unsupported simulator diagram attachment/rendering 5. No questions were staged/imported/published. No database was accessed or modified, and no migrations were applied.
