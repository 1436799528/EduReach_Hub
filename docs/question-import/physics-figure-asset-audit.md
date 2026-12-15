# WAEC Physics 2023 figure asset audit

**Audit date:** 2026-12-08  
**Scope:** four documentary crops under `docs/question-import/figures/` for the supplied WAEC Physics Objective 2023 PDF. This is a source-fidelity/readability audit, not a question approval or simulator test. None of these assets is attached to an application question or published. No question, key, or production record was changed.

## Mapping, fidelity and readability

| Source question(s) | Source page | Asset / native pixels | Mapping and visual-fidelity finding | Readability / responsive finding |
|---|---:|---|---|---|
| Q7 | PDF p.4 | `waec-physics-2023-p04-q07.png` — 290 × 165 | Includes the Q7 stem and all four A–D tube-mode diagrams. The labels/order and line patterns match the page render. A dark pen-like mark is visible near option B in the source; it is retained, not interpreted as an authoritative answer. | All four options are discernible at the crop's native size, but fine line detail is weak at thumbnail scale. A 1160 × 660 image in `.arena-physics-pages/q7-detail.png` is the same crop at 4× dimensions; it is visibly enlarged/interpolated and contains no additional source detail. A trial re-crop of that enlarged file made the prompt/diagrams larger but blurrier. **Do not replace the native crop with the upscaled version**: the larger pixel dimensions do not add information. Keep source-page zoom available for review. |
| Q20 | PDF p.6 | `waec-physics-2023-p06-q20.png` — 300 × 315 | Includes the box/central heated metal, E/F/G/H thermometer placement, stem and A–D choices. Relative directions (E top, F right, G bottom, H left) are preserved. | Diagram letters and choices are legible at native size; small body text is borderline on a narrow display without zoom. No browser/device rendering was performed. |
| Q39 and Q40 | PDF p.8 | `waec-physics-2023-p08-q39-q40.png` — 300 × 425 | One shared asset includes the wire-vibration context, 1.25 m span, five loops/nodal divisions and both question prompts/options. It must remain associated with **both** Q39 and Q40; duplicating it as two divergent crops risks losing shared setup. | Axis/context labels and choices are visible at native size but dense. Narrow layouts require an uncropped, zoomable image or original-page view. No CBT-side rendering exists to certify. |
| Q50 | PDF p.9 | `waec-physics-2023-p09-q50.png` — 350 × 360 | Includes the full velocity–time graph, 40 m/s plateau, X/Y, 4 s and 8 s ticks, prompt and options. These labels are part of the assessed information and are retained. | Graph marks and labels are discernible at native size; at thumbnail scale the axis units/ticks are small. No responsive browser rendering was performed. |

The four documentary PNGs were checked against their retained source-page renders. They are source crops, not redrawn diagrams, and have not been rescaled in place. Their prior recorded SHA-256 values remain:

- Q7: `bd23f4c3bec5a03cf8a650ca0028e6f13ea3e86a12b818be6d152c3bd2592b80`
- Q20: `14955d6f127f1db7b08b02f3c7ec1d4a8cb95fb47748d8aa19216c7c0c0ff9c1`
- Q39/Q40: `fcbe8b2add24184c98f4117f43ea4e9990679805510b1e607472f0297d776738`
- Q50: `326d4eec80cc1a1b2344f4da0dc041d9b8d63b32d77fe8ccfa8aad5adf380f91`

## Responsive display and publication boundary

These PNGs live in documentation only. The CBT question payload/render path has no image field and these crops are not attached to question records, so student-facing responsive display is **not implemented and cannot be certified** from this repository state. The admin source-page preview has `img { width: 100%; height: auto; }`, which preserves the page image's aspect ratio, but that does not demonstrate how a separate question figure would wrap, zoom, or remain legible on small screens.

Do not publish Q7, Q20, Q39, Q40 or Q50 using text-only approximations. Before any import/publication, add a supported, access-controlled figure attachment/render contract, preserve Q39/Q40's shared figure link, and test the original-resolution view at desktop and narrow mobile widths. Keep the answer key independently verified; the Q7 pen-like mark is not answer-key evidence.

## Decision

- Existing source mappings and figure contents are visually coherent; no figure was replaced or edited.
- Q39/Q40 intentionally share the same page-8 crop.
- Q7 can be framed larger by using a 4× upscaled copy, but **not improved without information loss**: it adds pixels, not source detail, and degrades edge sharpness. Retain the native-resolution crop and source-page zoom.
- Responsive student display remains untested/unavailable because the simulator does not currently serve these assets.
- All five diagram-dependent questions remain held from import/publication pending independent answer verification and deployed figure support. No Physics questions were published.
