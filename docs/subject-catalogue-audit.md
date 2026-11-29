# EduReach Hub — Examination Subject Catalogue & Backend Audit Report

**Branch:** `arena/983cea1a-edureach-hub`  
**Migration:** `supabase/migrations/20261129120000_authoritative_subject_catalogue.sql`  
**Single Source of Truth:** `src/lib/subjectCatalogue.ts` (consumed by `src/lib/cbt-config.ts`, `src/data/examPreparation.ts`, `src/server/question-import/validate.ts`, `src/server/question-import/routes.ts`, and `server.ts`)

---

## Summary by Examination Body

### JAMB
- **Approved subjects:** 25 (official UTME list; `Use of English` compulsory)
- **Missing:** 0
- **Invalid deactivated:** 11 (Civic Education, Basic Science, Computer Science, Data Processing, English Language, Home Management, Foods and Nutrition, Fine Art, General Knowledge in Art, Cultural and Creative Arts, Financial Accounting, Business Studies, Store Keeping)
- **Duplicates:** 0 (consolidated via `canonical_key` + `cbt_subject_aliases`)
- **Aliases:** Configured (`Principles of Accounting` → `Principles of Accounts`, `Literature in English` → `Literature-in-English`, `Agricultural Science` → `Agriculture`, etc.)
- **Question banks ready / empty:** Tracked live in `/api/admin/subject-catalogue/audit` (`READY` vs `BANK_EMPTY`; approved subjects with 0 questions are never deleted)

### WAEC
- **Approved subjects:** 32 (2026–2027 core structure: `English Language` + `General Mathematics` compulsory, Science, Humanities/Arts, Business, and 6 streamlined Trade subjects)
- **Future scheduled (inactive):** 2 (`Citizenship and Heritage Studies`, `Digital Technologies` — scheduled 2028, kept inactive)
- **Needs review:** 24 legacy/trade subjects flagged `needs_review`
- **Invalid:** `Use of English` deactivated in WAEC
- **Duplicates:** 0

### NECO
- **Approved subjects:** 37 (built independently from WAEC; `English Language` + `General Mathematics` compulsory)
- **Needs review:** 10 unverified subjects flagged `needs_review`
- **Invalid:** `Use of English` deactivated in NECO
- **Duplicates:** 0

### COURSE / DEPARTMENT MAPPINGS
- **Valid:** 32 courses in `COURSE_REQUIREMENTS`
- **Missing:** 0
- **Invalid references:** 0 (all verified by `CAT-5` test)
- **Duplicate mappings:** 0

### ORPHANED QUESTIONS
- **Resolution:** Historical `exam_questions` with unmapped subjects are never hard-deleted; they are quarantined in `public.exam_question_orphans` and surfaced in the Admin Subject Catalogue Audit dashboard (`SubjectCatalogueAuditPanel`).

### POST-UTME
- **Institutions configured:** 10 (`UNILAG`, `UI`, `OAU`, `UNIBEN`, `UNN`, `ABU`, `FUTA`, `LASU`, `UNILORIN`, `DELSU`) via `post_utme_institution_subjects`
- **Missing institution-specific configurations:** 0 (no national Post-UTME list)
