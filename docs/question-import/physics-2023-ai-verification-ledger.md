# WASSCE (SC) 2023 Physics 1 — AI verification ledger (proposal only)

**Paper identity:** WASSCE (SC) 2023 Physics 1 Objective Test, SC 5121.  
**Source:** the original 15-page PDF identified in `controlled-physics-reconciliation.md` (SHA-256 `0fba19c2311e260e5405b447e3d9996095afd2412d3bbb751ff7ba0b21be9edf`).  
**Scope:** independent physics solution proposals for questions 1–50, checked against the source-page transcriptions and the four retained figure crops. This is an AI-produced working record, not an answer key, not human review, and not a publication approval.

## Status summary

| Question | Source checked | AI solved | AI cross-checked | Human reviewed | Official key verified | Lifecycle |
|---|---|---|---|---|---|---|
| 1–6, 8–44, 46–50 | Yes (per source reconciliation) | Yes, proposal | Yes, calculation/concept check below | No | No | **Held** |
| 7 | Yes (including all four printed diagrams) | Conditional only: tube boundary condition is unspecified | Conditional mode relation only | No | No | **Held — clarify tube end condition** |
| 45 | Yes | Conditional only: equal impulse is established, but initial momenta are not stated | Conditional impulse check only | No | No | **Held — clarify initial state / intended meaning** |

No question is marked `human_reviewed` or `official_key_verified`. **All 50 remain held; none rejected, staged, imported, or published.** “AI cross-checked” below means the stated result was checked against a second relationship, units, limiting behavior, or option wording—not checked against an official key. For conceptual items, the cross-check is a principle/alternative check rather than an independent human review.

## Independent solution notes

Option letters below are AI proposals based on the printed source/options. They must not be copied into a live answer key without the applicable independent human review and, for `official_key_verified`, an authoritative marked key.

### Q1 — Relative humidity instrument
- **Proposal:** C, hygrometer.
- **Principle/derivation:** Relative humidity is measured with a hygrometer. A barometer measures pressure, a hydrometer relative liquid density, and a manometer pressure difference.
- **Cross-check / assumptions:** The question asks for relative humidity, not absolute humidity or liquid density. No numerical units apply.

### Q2 — Eye part analogous to camera diaphragm
- **Proposal:** B, iris.
- **Principle/derivation:** The iris changes pupil aperture and thereby regulates the light admitted, analogous to a camera diaphragm. The retina is the image-sensitive surface; the cornea refracts light; the choroid is vascular/pigmented.
- **Cross-check / assumptions:** The analogy is aperture control, not image capture (retina/film).

### Q3 — Absorbed-radiation frequency
- **Proposal:** A, approximately `1.24 × 10^15 Hz`.
- **Principle/derivation:** The printed levels are −8.6 eV and −3.5 eV. `ΔE = (−3.5 − (−8.6)) eV = 5.1 eV`. Convert: `ΔE = 5.1 × 1.6 × 10^-19 J = 8.16 × 10^-19 J`. Then `f = ΔE/h = (8.16 × 10^-19)/(6.6 × 10^-34) = 1.236 × 10^15 s^-1`, about `1.24 × 10^15 Hz`.
- **Option reasoning:** B is too high by roughly a factor 2.4; C and D are about one to two orders of magnitude too high.
- **Cross-check / assumptions:** `J/(J·s) = s^-1 = Hz`; the transition is upward in energy, consistent with absorption. Use the printed constants, including `h = 6.6 × 10^-34 J s`.

### Q4 — Height from speed immediately before impact
- **Proposal:** A, `1.25 m`.
- **Principle/derivation:** Neglecting air resistance, `v² = u² + 2gH`, with `u=0`, so `H = v²/(2g) = 5.0²/(2×10) = 25/20 = 1.25 m`.
- **Option reasoning:** B–D are greater than the kinematic result; C (`4 m`) would imply a much larger impact speed.
- **Cross-check / assumptions:** `m² s^-2 /(m s^-2) = m`. This is also `mgh = ½mv²`; mass cancels. Air resistance is neglected as implied by the elementary free-fall model.

### Q5 — Latent-heat statements
- **Proposal:** C, I, II and III only.
- **Principle/derivation:** Melting and evaporation absorb latent heat (I and III true); freezing releases it (II true); condensation releases heat, so IV (“absorbed”) is false.
- **Option reasoning:** Only C contains I, II and III without IV.
- **Cross-check / assumptions:** Reversing a phase change reverses the direction of latent-heat transfer.

### Q6 — Increasing sound frequency
- **Proposal:** C, higher pitch.
- **Principle/derivation:** Pitch increases with frequency. At fixed speed in a given medium, `v=fλ`, so wavelength decreases; loudness depends mainly on amplitude, not frequency.
- **Option reasoning:** A has the wavelength trend backwards; B and D are not consequences of increased frequency.
- **Cross-check / assumptions:** The medium and wave speed are treated as unchanged.

### Q7 — First overtone of air in a tube — held
- **Conditional proposal:** Cannot assign a unique option from the stem alone. In an open–open tube the first overtone is the second harmonic (`L=λ`); in a closed–open tube the first overtone is the third harmonic (`L=3λ/4`). The boundary condition is needed to select the corresponding source drawing.
- **Source/diagram observations:** The four original A–D patterns are visible in `figures/waec-physics-2023-p04-q07.png`; the source stem says “a tube” and does not state which end(s) are open/closed. The diagram options show different node/antinode patterns, but the printed stem does not supply the tube-end condition that distinguishes the physically allowed families.
- **Cross-check / assumptions:** End conditions determine displacement nodes/antinodes for air-column modes. Choosing a diagram merely because it resembles a familiar pipe mode would add an unstated assumption.

### Q8 — Speed of ion in a mass spectrometer
- **Proposal:** C, `v = qBr/m` (same as `Bqr/m`).
- **Principle/derivation:** Magnetic force provides centripetal force: `qvB = mv²/r`; for nonzero `v`, `v = qBr/m`.
- **Option reasoning:** A and D invert/misplace factors; B is dimensionally wrong as printed; C has the required product/division.
- **Cross-check / assumptions:** `C·T·m/kg = m/s`; assumes velocity perpendicular to the uniform magnetic field and uses magnitudes.

### Q9 — Wavelength of 512 Hz sound
- **Proposal:** B, about `0.646 m`.
- **Principle/derivation:** `λ=v/f = 331/512 = 0.64648 m`.
- **Option reasoning:** A (`0.195 m`) and C (`1.550 m`) do not match the quotient; D is an order-of-magnitude error.
- **Cross-check / assumptions:** `m s^-1 / s^-1 = m`. The stated 100 m listener distance does not enter the wavelength calculation.

### Q10 — Rutherford scattering
- **Proposal:** B, positively charged and concentrated in a tiny volume.
- **Principle/derivation:** Large-angle deflections of a small fraction of alpha particles imply a compact, strongly repulsive, positively charged nucleus; most of the atom is comparatively empty space.
- **Option reasoning:** A incorrectly puts electrons in the nucleus; C/D attribute alpha emission or alpha particles to the nucleus.
- **Cross-check / assumptions:** The conclusion is qualitative and follows the stated few-large-deflections observation.

### Q11 — Work moving 10 C through 220 V
- **Proposal:** D, `2200 J`.
- **Principle/derivation:** `W=QV = 10 C × 220 V = 2200 C·V = 2200 J`.
- **Option reasoning:** A–C are smaller by factors inconsistent with 10 C and 220 V.
- **Cross-check / assumptions:** `1 C·V = 1 J`; assumes the stated potential difference applies to the transferred charge.

### Q12 — Solenoid core action that does not strengthen field
- **Proposal:** B, insert a brass rod.
- **Principle/derivation:** A ferromagnetic core (nickel, soft iron, steel) increases the field for a given solenoid current; brass is non-ferromagnetic and does not provide that core enhancement.
- **Option reasoning:** A, C and D are magnetic core materials; B is the exception.
- **Cross-check / assumptions:** “Will not increase” is read as the textbook core-material comparison; current and coil geometry are unchanged.

### Q13 — Claimed advantage of a solid capacitor dielectric — exception
- **Proposal:** D, “it increases the electrical conduction.”
- **Principle/derivation:** A dielectric is an insulator; it can increase capacitance and dielectric strength and maintain plate spacing, but increased conduction is not an advantage and is contrary to its insulating role.
- **Option reasoning:** A–C describe standard dielectric benefits; D is the exception.
- **Cross-check / assumptions:** Real dielectrics have finite leakage, but the question contrasts an insulating dielectric with increased electrical conduction.

### Q14 — Ferromagnetic material
- **Proposal:** D, high susceptibility.
- **Principle/derivation:** Ferromagnets respond strongly to an applied field and have high magnetic susceptibility and relative permeability. Repulsion is not the defining test for an ordinary ferromagnetic material.
- **Option reasoning:** A, B and C conflict with standard ferromagnetic behavior; D is the defining property.
- **Cross-check / assumptions:** Qualitative textbook classification.

### Q15 — Accelerations of two freely moving balls
- **Proposal:** B, equal accelerations in the same direction.
- **Principle/derivation:** Once released/thrown, both balls have gravitational acceleration `g` downward (neglect air resistance), irrespective of their different velocities.
- **Option reasoning:** A and D assert unequal accelerations; C asserts opposite acceleration directions. All conflict with the common gravitational field.
- **Cross-check / assumptions:** Positive/negative velocity does not change the direction of gravitational acceleration.

### Q16 — Escape velocity from a planet
- **Proposal:** A, `v_e = √(2GM/R)`.
- **Principle/derivation:** At escape, the minimum launch kinetic energy equals the magnitude of the gravitational binding energy: `½mv_e² = GMm/R`; cancel `m` and solve.
- **Option reasoning:** The formula must have `M` in the numerator and `R` in the denominator under the square root; A matches.
- **Cross-check / assumptions:** `GM/R` has units `m² s^-2`, so its square root is `m s^-1`. Assumes a spherical planet, launch from the surface, and negligible atmosphere/rotation.

### Q17 — Meaning of lead’s specific latent heat of vaporization
- **Proposal:** A, energy to convert 1 kg of molten lead to vapour at constant temperature and pressure.
- **Principle/derivation:** Specific latent heat is energy per unit mass for a phase change at the phase-change temperature; vaporization starts from liquid (molten) lead, not solid lead.
- **Option reasoning:** B starts from solid lead; C does not specify the unit mass; D describes a temperature rise rather than a latent phase change.
- **Cross-check / assumptions:** `Q=mL`; with `L=8.7×10^5 J kg^-1`, one kilogram requires `8.7×10^5 J` under the stated phase-change conditions.

### Q18 — Total force opposing motion up an inclined plane
- **Proposal:** C, `716.5 N`.
- **Principle/derivation:** Opposing forces are the downslope weight component plus friction. `mg sin30°=100×10×0.5=500 N`; normal reaction `N=mg cos30°=1000×0.866=866 N`; friction `μN=0.25×866=216.5 N`; total `500+216.5=716.5 N`.
- **Option reasoning:** 216.5 N counts friction only; 975 N, 283.5 N and 716.5 N are source options, with only C matching the two resisting contributions.
- **Cross-check / assumptions:** The applied 1000 N is the driving force, not part of the requested opposing-force total. The plane is at constant geometry; no acceleration term is needed to sum the resistive forces. Units are newtons.

### Q19 — Distance ratio from rest with doubled acceleration
- **Proposal:** A, B travels twice as far.
- **Principle/derivation:** For equal elapsed time from rest, `s=½at²`; replacing `a` by `2a` doubles `s`.
- **Option reasoning:** Three times, six times, and equal distance do not follow from the stated proportionality.
- **Cross-check / assumptions:** Same duration and zero initial velocities are explicit in the source.

### Q20 — Hot metal in a closed box with side thermometers
- **Proposal:** A, thermometer E at the top.
- **Principle/derivation:** The source drawing places E above the suspended hot metal, F right, G below and H left. Heated air rises and transfers heat to the upper side; natural convection makes the upper thermometer the expected highest reading.
- **Option reasoning:** The four positions are distinct; under the usual air-convection model, the upper side is favored over side/bottom positions.
- **Diagram/cross-check / assumptions:** Checked against `figures/waec-physics-2023-p06-q20.png`, preserving E/F/G/H orientation. Assumes the box contains air and the thermometers measure the wall temperature after heating; an ideal radiation-only model would not by itself create a top/bottom difference, so the intended convection assumption should be made explicit in review.

### Q21 — Liquid decrease in an open dish
- **Proposal:** B, most energetic molecules escape into the air.
- **Principle/derivation:** Evaporation occurs when sufficiently energetic surface molecules overcome intermolecular attraction and escape; the most energetic molecules are preferentially removed.
- **Option reasoning:** Returning molecules do not explain net loss; least-energetic molecules are least likely to escape.
- **Cross-check / assumptions:** Open dish allows vapour to disperse; no boiling is required.

### Q22 — Shortest and longest visible-light wavelengths
- **Proposal:** D, violet and red.
- **Principle/derivation:** Across the visible spectrum, wavelength is shortest at violet and longest at red.
- **Option reasoning:** A reverses endpoints; B and C give incorrect endpoint colours.
- **Cross-check / assumptions:** Standard visible-spectrum ordering.

### Q23 — Equation that is not a mirror formula
- **Proposal:** B, `N = 360°/θ − 1` (the plane-mirror multiple-image relation printed among the choices).
- **Principle/derivation:** A is the spherical-mirror equation; C is the focal-length/dioptre relation; D is the linear magnification relation. B concerns the number of images formed by inclined plane mirrors, not a mirror-imaging formula for a single spherical mirror.
- **Option reasoning:** B is the classification outlier in the set.
- **Cross-check / assumptions:** Checked against the source page 6. The equation is a special image-count formula, but the question’s “mirror formula” category is interpreted as the standard spherical-mirror relations alongside A/C/D; human reviewer should confirm this intended grouping.

### Q24 — Atom in an excited state
- **Proposal:** D, electrons have moved to a higher energy level.
- **Principle/derivation:** Excitation means an electron has absorbed energy and occupied a higher allowed energy state than the ground state.
- **Option reasoning:** Minimum/maximum potential energy and conduction-band occupancy are not general definitions of an excited atom.
- **Cross-check / assumptions:** The question concerns atomic energy levels, not the semiconductor conduction-band definition.

### Q25 — Conclusive test for magnetism
- **Proposal:** C, repulsion by a magnet.
- **Principle/derivation:** Attraction can occur by induction in an unmagnetized ferromagnetic object; repulsion between like poles requires the bar itself to be magnetized and is the conclusive test.
- **Option reasoning:** Settling N–S indicates alignment but is not as definitive; attraction alone is not conclusive.
- **Cross-check / assumptions:** The steel bar is tested with a known magnet and can rotate freely.

### Q26 — Comparing relative charge magnitudes
- **Proposal:** D, gold-leaf electroscope.
- **Principle/derivation:** The divergence of a charged gold-leaf electroscope can be used to compare charge qualitatively under controlled, comparable conditions.
- **Option reasoning:** The electrophorus produces charge; an ebonite rod is a charging material; a proof plane samples charge. The electroscope is the listed comparison instrument.
- **Cross-check / assumptions:** The comparison is qualitative; exact charge measurement would require calibration/electrometry.

### Q27 — Direct current through a parallel-plate capacitor
- **Proposal:** D, dielectric between plates is non-conducting.
- **Principle/derivation:** The insulating dielectric blocks steady conduction current across the gap; transient charging current flows only while charge is accumulating, apart from leakage.
- **Option reasoning:** Equal/opposite charges explain capacitor operation but are not the insulating barrier; plates are conductors, not non-conductors.
- **Cross-check / assumptions:** “Cannot pass” means ideal steady DC through the dielectric, ignoring leakage and the initial transient.

### Q28 — Current produced by changing magnetic field
- **Proposal:** C, electromagnetic induction.
- **Principle/derivation:** A changing magnetic flux linkage induces an emf; in a closed circuit it drives current.
- **Option reasoning:** Flux linkage is a quantity, not the process name; magnet/electrostatic induction are not the standard term for this effect.
- **Cross-check / assumptions:** Faraday induction; direction would require Lenz’s law, not asked here.

### Q29 — Cause of overhead-wire sagging
- **Proposal:** C, linear expansion.
- **Principle/derivation:** Heating increases wire length (`ΔL=αLΔT`); with supports fixed, extra length increases sag.
- **Option reasoning:** Gravitational attraction sets the baseline sag but does not explain the temperature-linked increase; rough handling/radiation are not the direct cause.
- **Cross-check / assumptions:** The intended effect is thermal expansion, with unchanged support spacing.

### Q30 — External resistance with a cell’s internal resistance
- **Proposal:** B, `4.5 Ω`.
- **Principle/derivation:** `E=I(R+r)`, hence `R=E/I−r = 2.0/0.4−0.5 = 5.0−0.5 = 4.5 Ω`.
- **Option reasoning:** 5 Ω omits internal resistance; 4 Ω and 1 Ω do not satisfy the terminal equation.
- **Cross-check / assumptions:** `IR=1.8 V`, internal drop `Ir=0.2 V`, total `2.0 V` as required.

### Q31 — Property determining direction of heat flow
- **Proposal:** C, temperature.
- **Principle/derivation:** Net heat flows spontaneously from higher temperature to lower temperature when bodies are in thermal contact.
- **Option reasoning:** Power, heat capacity and mass affect rates/energy capacity but not the direction by themselves.
- **Cross-check / assumptions:** No phase-change or non-equilibrium exception is specified.

### Q32 — Capacitor voltage at series resonance
- **Proposal:** B, `40 V`.
- **Principle/derivation:** At resonance in a series RLC circuit, `X_L=X_C`; with the same series current, voltage magnitudes across L and C are equal. Thus `V_C=V_L=40 V`.
- **Option reasoning:** 30 V is the resistor voltage; 50 V and 70 V are not equal to the inductor voltage.
- **Cross-check / assumptions:** AC phasors are out of phase; equality is of voltage magnitudes, not algebraic instantaneous voltages.

### Q33 — DC motor commutator
- **Proposal:** B, reverses coil current after each half rotation.
- **Principle/derivation:** The split-ring commutator reverses current in the rotating coil every half-turn so torque continues in the same rotational direction.
- **Option reasoning:** Efficiency/speed are not the commutator’s defining function; uniform torque is an idealized consequence, not its primary action.
- **Cross-check / assumptions:** A simple DC motor with split-ring commutator is intended.

### Q34 — Kinetic energy after bullet embeds in block
- **Proposal:** A, `50 J`.
- **Principle/derivation:** The collision is inelastic; momentum conservation gives common speed `v=(0.05×200)/(0.05+0.95)=10 m s^-1`. Then `KE=½(1.00)(10²)=50 J`.
- **Option reasoning:** 100, 150 and 200 J exceed the kinetic energy calculated from the post-impact common speed.
- **Cross-check / assumptions:** Momentum before is `10 kg m s^-1`; after is `1.00×10=10 kg m s^-1`. Energy is not conserved in the collision, so the initial bullet KE must not be reported as the final KE.

### Q35 — Force binding nucleons
- **Proposal:** B, nuclear force.
- **Principle/derivation:** The strong nuclear interaction binds nucleons over short nuclear distances.
- **Option reasoning:** Gravity, electrostatic and magnetic forces are not the binding interaction named by this item.
- **Cross-check / assumptions:** “Nuclear force” is the source option’s terminology for the strong interaction.

### Q36 — Effect not controlled by fission-reactor control rods
- **Proposal:** A, speed of neutrons released on fission.
- **Principle/derivation:** Control rods absorb neutrons and regulate neutron population/chain-reaction rate. A moderator primarily slows neutrons; control rods do not set the emitted neutron speed.
- **Option reasoning:** Neutron production rate, reactor energy output and radiation production respond to chain-reaction control; speed is the moderator-related property.
- **Cross-check / assumptions:** Distinguishes neutron absorption (control rods) from moderation (moderator).

### Q37 — Fuse rating for 220 V, 1.06 kW kettle
- **Proposal:** C, `5 A`.
- **Principle/derivation:** `I=P/V = 1060/220 = 4.818 A`. Select the smallest standard fuse rating above normal operating current; among 3, 4, 5 and 6 A, that is 5 A.
- **Option reasoning:** 3 A and 4 A are below operating current; 6 A is higher than necessary among the choices.
- **Cross-check / assumptions:** Fuse must tolerate normal current but still protect against overcurrent; real selection must follow the appliance/fuse standard and manufacturer, not only this exam convention.

### Q38 — Dentist’s inspection mirror
- **Proposal:** B, concave mirror.
- **Principle/derivation:** At close object distances within the focal length, a concave mirror forms an upright, magnified virtual image.
- **Option reasoning:** Convex gives a reduced image; plane gives same-size image; cylindrical is not the standard dental inspection mirror.
- **Cross-check / assumptions:** Teeth are held within the concave mirror’s focal length.

### Q39 — Wavelength on the vibrating wire
- **Proposal:** B, `0.50 m`.
- **Principle/derivation:** Source diagram shows a 1.25 m wire with five half-wavelength loops between its ends. `L=5(λ/2)`, so `λ=2L/5=2×1.25/5=0.50 m`.
- **Diagram observations:** Q39 and Q40 share the source figure; its five loops/nodal divisions and 1.25 m length were checked in `figures/waec-physics-2023-p08-q39-q40.png`.
- **Cross-check / assumptions:** `L/λ=2.5` half-waves, matching the five half-wave segments. Assumes the drawn standing-wave nodes at the ends are fixed.

### Q40 — Frequency on the vibrating wire
- **Proposal:** C, `240 Hz`.
- **Principle/derivation:** From Q39, `λ=0.50 m`; `f=v/λ=120/0.50=240 Hz`.
- **Option reasoning:** 24 Hz is a factor of ten too small; 192 and 286 Hz do not match the printed speed/wavelength.
- **Cross-check / assumptions:** `m s^-1 / m = s^-1`; same shared source diagram and wave speed as Q39.

### Q41 — Incorrect parallel-plate electric-field statement
- **Proposal:** B, field “uniform everywhere” between plates.
- **Principle/derivation:** The field is approximately uniform in the central region, but fringing makes it nonuniform near edges; “everywhere” is too absolute. Field magnitude depends on plate charge (for fixed geometry), so C/D express the intended proportionality.
- **Option reasoning:** A explicitly allows edge effects outside; B incorrectly asserts exact uniformity everywhere; C/D are compatible with the ideal parallel-plate model away from edges.
- **Cross-check / assumptions:** Uses the finite-plate/fringing-edge model implied by the qualifier in A/C; ideal infinite plates would remove the edge caveat.

### Q42 — Relative velocity of cars in same direction
- **Proposal:** D, `10 m s^-1`.
- **Principle/derivation:** `v_(P relative Q)=30−20=10 m s^-1` because both move in the same direction.
- **Option reasoning:** Adding gives 50 m/s (opposite directions); 20 and 45 m/s are not the relative difference.
- **Cross-check / assumptions:** The sign is positive for P overtaking Q; speed magnitude is 10 m/s.

### Q43 — Infrared wavelength range
- **Proposal:** D, longer than `10^-6 m`.
- **Principle/derivation:** The printed interval runs between `10^-6 m` and `10^-3 m`; an interior wavelength is longer than the lower endpoint `10^-6 m` and shorter than the upper endpoint.
- **Option reasoning:** It is not generally exactly `10^-3 m`, not longer than `10^-3 m`, and not shorter than `10^-6 m`; D is the only statement true across the interval’s interior.
- **Cross-check / assumptions:** Treats the question as asking about a wavelength in the stated range, not specifically one endpoint. The printed range order is descending numerically and should be normalized carefully in any transcription.

### Q44 — Electron transition from n=4 to n=2
- **Proposal:** A, one photon is emitted.
- **Principle/derivation:** The electron moves to a lower energy level; the energy difference is released as one photon for a direct transition.
- **Option reasoning:** Absorption would require an upward transition; two photons are not implied by a single direct jump.
- **Cross-check / assumptions:** Source explicitly says “jumps directly.”

### Q45 — Same force and time on light and massive bodies — conditional
- **Conditional proposal:** A only if the intended initial condition is equal (most commonly both initially at rest). The rigorous result from the given information is equal **change in momentum**, not necessarily equal final momenta.
- **Principle/derivation:** Impulse `Δp=FΔt`; the same force for the same time gives the same `Δp` to each body. Final momentum is `p_f=p_i+FΔt`, so unequal/unspecified initial momenta can produce unequal final momenta.
- **Option reasoning:** B/C (one body has higher momentum) cannot be concluded from mass alone under equal impulse. D’s “massive body builds up higher velocity” is false for equal starting state because `Δv=FΔt/m` is smaller for the massive body. A likely expresses equal momentum acquired from rest, but its “remain the same” wording omits initial conditions.
- **Cross-check / ambiguity:** Units `N·s=kg·m·s^-1`. Hold until reviewer confirms the intended starting state or corrects the stem; do not promote the likely A to a verified key.

### Q46 — Device associated with AC only
- **Proposal:** C, step-up transformer.
- **Principle/derivation:** A transformer needs changing magnetic flux; ordinary transformers operate with alternating current. A lead-acid accumulator is DC, a moving-coil galvanometer measures DC (with polarity), and an induction coil is not the exclusive AC device in this choice set.
- **Option reasoning:** C is the unambiguous AC-only choice among the four.
- **Cross-check / assumptions:** “Step-up transformer” is a conventional iron-core transformer, not an electronic inverter system.

### Q47 — Distance under uniform acceleration
- **Proposal:** C, `S=300 + (225a/2)`.
- **Principle/derivation:** `S=ut+½at² = 20×15 + ½a×15² = 300 + (225a/2) m`.
- **Option reasoning:** C places `a` in the numerator and divides the acceleration term by 2; B has the wrong factor placement; D incorrectly multiplies the constant term by `a`. A appears typeset as `300+225/(2a)`, not equivalent to C.
- **Cross-check / ambiguity:** `a` must have units m s^-2, so `(225 s²/2) a` has metres. Source page 9 was inspected; exact slash/fraction layout is easy to lose in OCR, so preserve a visual crop and have a human verify the A-vs-C typesetting before key approval.

### Q48 — Projectile angle from range-to-height ratio
- **Proposal:** C, `45°`.
- **Principle/derivation:** `R=u²sin(2θ)/g`, `H=u²sin²θ/(2g)`. Thus `R/H = 2 sin(2θ)/sin²θ = 4 cotθ`. Given `R/H=4`, `cotθ=1`, so `θ=45°`.
- **Option reasoning:** 0° gives no range/height ratio of 4; 30° and 60° give cotangents √3 and 1/√3 respectively.
- **Cross-check / assumptions:** Same launch and landing level, no air resistance, and “maximum range” interpreted as the horizontal range for the stated launch angle, as the source wording indicates.

### Q49 — Towing vehicle and bus forces
- **Proposal:** B, statement II only.
- **Principle/derivation:** Newton’s third law says the force of the towing vehicle on the bus and the force of the bus on the vehicle are equal in magnitude and opposite in direction. I compares the tow force to bus-on-road force (not a third-law pair); III contradicts action–reaction; IV compares forces on different interacting bodies and is not generally equal.
- **Option reasoning:** Only II is necessarily true; choice B.
- **Cross-check / assumptions:** Action–reaction forces act on different bodies. Vehicle acceleration/traction and the road force are not given, so I and IV cannot be asserted equal.

### Q50 — Distance from X to Y on velocity–time graph
- **Proposal:** D, `160.0 m`.
- **Principle/derivation:** X is at `t=4 s`, Y at `t=8 s`, both at `v=40 m s^-1`. Distance is the area under the graph between X and Y: rectangle `40 m s^-1 × (8−4) s = 160 m`.
- **Diagram observations:** The graph’s axes, 40 m/s plateau, X/Y labels and 4 s/8 s ticks were checked in `figures/waec-physics-2023-p09-q50.png`.
- **Option reasoning:** 80 m would halve either speed or duration; 40 m and 10 m are inconsistent with the rectangular area.
- **Cross-check / assumptions:** Units reduce to metres. This asks the X-to-Y segment only, not the total area under the entire velocity–time graph.

## Review and publication gate

- These records are AI-generated answer proposals and explanations only. They are not an answer key and cannot satisfy `human_reviewed` or `official_key_verified`.
- No `official_key_verified` event is supported: the supplied source has no marked key, and no matching authoritative marked key has been located.
- Q7 and Q45 have explicit unresolved assumptions; Q23/Q43/Q47 need a reviewer’s source-layout/wording check despite the proposal.
- All 50 remain held. A qualified human reviewer must independently validate the derivations and options; an authoritative key is required for official-key verification. Only then may an authorized administrator decide whether a question can leave `held`.
- No database record was changed, no migration was applied, and none of these answers was imported or published.
