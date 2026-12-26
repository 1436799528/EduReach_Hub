import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from './replay';

// BASE-1b: one classification per table in `public`, and the audit that proves
// the database matches it. The rule for granting a client role anything is
// narrow — a module that imports the browser Supabase client must actually read
// or write the table, or the table must be public-read by design. Everything
// else is server-only (reached by an explicitly authorized server role, such
// as service_role or a narrower definer role) or dormant (kept, but closed
// until a reviewed change opens it).
//
// See docs/features/BASE-1b.md. `tests/rls-posture.test.ts` fails if a table is
// missing from here, if the two disagree, or if any client-reachable table has
// RLS disabled.

export type Privilege = 'select' | 'insert' | 'update' | 'delete';
export type Access = 'public-read' | 'owner' | 'server-only' | 'dormant';

export interface TablePosture {
  table: string;
  access: Access;
  /** anon is the publishable key: never privileged, only ever public data. */
  anon: Privilege[];
  authenticated: Privilege[];
  /** If specified, the exact effective client column privileges for this table. */
  authenticatedColumns?: Partial<Record<Privilege, string[]>>;
  /** Minimum number of policies expected on the table. */
  policies: number;
  /** Defaults to true. False is reserved for closed, non-client tables with no client grants. */
  requiresRls?: boolean;
  /** True when the browser Supabase client reads or writes the table. */
  browser: boolean;
  why: string;
}

const SELECT: Privilege[] = ['select'];
const OWN_FULL: Privilege[] = ['select', 'insert', 'update', 'delete'];
const NONE: Privilege[] = [];

export const RLS_POSTURE: TablePosture[] = [
  // --- institution intelligence (2026-11-17) ---------------------------------
  // Public readers see only rows that are both verified and published. The
  // research pipeline writes through the service role and the admin console,
  // never through a student session.
  {
    table: 'edureach_sources',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Source registry behind every fact. Public read exposes the citation (name, URL, authority), never review notes.',
  },
  {
    table: 'institution_aliases',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Search aliases (acronyms, former names) are public once verified; duplicate candidates stay staff-visible until reconciled.',
  },
  {
    table: 'institution_profiles',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Institution identity fields; the policy requires profile_status published AND verification_status verified.',
  },
  {
    table: 'institution_leadership',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Current office holders only, verified only. Historical and disputed records stay staff-side.',
  },
  {
    table: 'institution_campuses',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Active, verified campuses. A campus count is never inferred from faculties.',
  },
  {
    table: 'institution_academic_units',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Faculties, colleges, schools and departments, verified only.',
  },
  {
    table: 'institution_programme_offerings',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Institution-specific offerings; requires published + verified + active, so an unreviewed import is never public.',
  },
  {
    table: 'institution_admission_routes',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Entry modes and screening methods per session, published and verified only.',
  },
  {
    table: 'institution_programme_requirements',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: "Subjects and O'Level requirements, published and verified only.",
  },
  {
    table: 'national_admission_policies',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'JAMB national minimums, deliberately separate from institution benchmarks so one cannot be shown as the other.',
  },
  {
    table: 'institution_admission_benchmarks',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Typed, scale-carrying thresholds; published and verified only.',
  },
  {
    table: 'institution_portal_guides',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Official portal instructions, published and verified only.',
  },
  {
    table: 'institution_portal_guide_steps',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Steps are visible only while their parent guide is published and verified.',
  },
  {
    table: 'institution_fact_evidence',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Field-level evidence and reviewer notes. Staff-only policy, no public read, anon revoked: unreviewed claims never reach a student.',
  },
  {
    table: 'student_admission_goals',
    access: 'owner',
    anon: NONE,
    authenticated: OWN_FULL,
    policies: 5,
    browser: false,
    why: 'One goal per student, owner read/insert/update/delete plus staff manage. student_id is compared with auth.uid(), never read from a request body.',
  },
  {
    table: 'student_admission_goal_attempts',
    access: 'owner',
    anon: NONE,
    authenticated: SELECT,
    policies: 2,
    browser: false,
    why: 'Links an owner-scoped CBT attempt to a goal. Students read their rows; match status and any projection are written server-side only.',
  },
  // --- public read: the browser reads these with or without a session -------
  {
    table: 'institutions',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'School finder and school detail pages read the directory without a session; row filtering lives in institutions_public_read (using true).',
  },
  {
    table: 'service_catalog',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Live service catalogue is advertised publicly; service_catalog_read_public filters to visible rows.',
  },
  {
    table: 'cbt_exams',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Exam setup lists active exams before sign-in; the policy filters on is_active.',
  },
  {
    table: 'cbt_subject_catalog',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Public subject names and group metadata only; no question text, answer keys or bank inventory counts are exposed.',
  },
  {
    table: 'news_articles',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Published news is public content; the policy hides unpublished rows.',
  },
  {
    table: 'opportunities',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Scholarships and jobs are public content; the policy filters to active rows.',
  },
  {
    table: 'site_settings',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'The footer renders brand, contact and social settings for every visitor; site_settings_public_read allows select only, and only the API writes.',
  },
  {
    table: 'site_pages',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'Policy pages must be readable without a login, so site_pages_public_read filters to status = published. Drafts are server-only.',
  },
  {
    table: 'faq_categories',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'A category can be unpublished, and the ordering is editorial. Published categories are served by the public API; no client grant exists.',
  },
  {
    table: 'faq_items',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Draft questions and a hidden category must never be readable with the publishable key. The public API filters to published rows.',
  },
  {
    table: 'service_guides',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Guide drafts must never reach students; published guides are served by the public API after a capability-checked server read. No client grant exists.',
  },
  {
    table: 'site_page_revisions',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Append-only policy history is read and written by the admin API; no client grant exists, so the revision list cannot be enumerated by a visitor.',
  },
  {
    table: 'past_question_resources',
    access: 'public-read',
    anon: SELECT,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'PQR-1: the policy is published = true and verified_at is not null, so an unverified paper is never shown as available. Publishing is server-side only.',
  },

  // --- owner-scoped: authenticated, restricted to its own rows by policy ----
  {
    table: 'profiles',
    access: 'owner',
    anon: NONE,
    authenticated: ['select', 'insert', 'update'],
    policies: 1,
    browser: true,
    why: 'Auth, dashboard and profile screens read and update the signed-in user; no delete verb is granted because no policy allows it.',
  },
  {
    table: 'service_requests',
    access: 'owner',
    anon: NONE,
    authenticated: ['select', 'insert'],
    policies: 1,
    browser: true,
    authenticatedColumns: {
      select: ['id', 'user_id', 'service_id', 'status', 'form_data', 'reference_code', 'created_at'],
      insert: ['user_id', 'service_id', 'status', 'form_data'],
    },
    why: 'Students submit and track their own requests through restricted columns; workflow updates and staff reads use the capability-checked server API.',
  },
  {
    table: 'question_reports',
    access: 'owner',
    anon: NONE,
    authenticated: ['select', 'insert'],
    policies: 2,
    browser: true,
    why: 'A student files a report and reads their own; the counter columns on exam_questions are revoked from the browser role so a report cannot be used to hide or clear a flag. Triage runs through the capability-checked server API.',
  },
  {
    table: 'reviews',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Reviews are read and written only by the API: pending and rejected opinions, and the moderator note, must never be reachable with the publishable key. The approved-only public list and the computed rating are separate API reads.',
  },
  {
    table: 'student_notifications',
    access: 'owner',
    anon: NONE,
    authenticated: OWN_FULL,
    policies: 1,
    browser: true,
    why: 'NTF-1 notifications are owner-scoped; the staff-insert policy is additionally constrained to staff roles.',
  },
  {
    table: 'student_saved_items',
    access: 'owner',
    anon: NONE,
    authenticated: OWN_FULL,
    policies: 1,
    browser: true,
    why: 'Personal saved items, owner-only policies for all four verbs.',
  },
  {
    table: 'student_cgpa_courses',
    access: 'owner',
    anon: NONE,
    authenticated: OWN_FULL,
    policies: 1,
    browser: true,
    why: 'CGPA calculator stores per-student courses; owner-only policies.',
  },
  {
    table: 'student_cgpa_terms',
    access: 'owner',
    anon: NONE,
    authenticated: OWN_FULL,
    policies: 1,
    browser: true,
    why: 'CGPA calculator stores per-student terms; owner-only policies.',
  },
  {
    table: 'student_security_events',
    access: 'owner',
    anon: NONE,
    authenticated: ['select', 'insert'],
    policies: 1,
    browser: true,
    why: 'Security modal records and lists the signed-in user events; no update/delete policy exists, so none is granted.',
  },
  {
    table: 'cbt_attempts',
    access: 'owner',
    anon: NONE,
    authenticated: SELECT,
    policies: 1,
    browser: true,
    why: 'The dashboard reads its own attempts; starting, answering and submitting go through security-definer RPCs, so no write verb is granted.',
  },

  // --- server-only: active features reached by restricted server roles -----
  {
    table: 'cbt_bank_security',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'The release boundary is read only by the server catalogue/guest reader with service_role; the migration revokes it from anon and authenticated and adds no client policy.',
  },
  {
    table: 'cbt_v2_operations',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Attempt-scoped idempotency ledger is accessed only by the restricted v2 definer role; service_role and both ordinary client roles are explicitly denied direct table access.',
  },
  {
    table: 'cbt_v2_writing_sessions',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Writing-session leases are accessed through narrow owner-checking gateways and the restricted executor only; ordinary roles cannot read or modify session rows.',
  },
  {
    table: 'student_wallets',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Financial balances. Written by handle_new_user() and wallet RPCs; there is no balance UI, so no client role may read it.',
  },
  {
    table: 'student_wallet_transactions',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Ledger rows. The owner-select policy stays in the history but is deliberately not granted until a wallet UI exists.',
  },
  {
    table: 'payment_events',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Payment idempotency ledger, written and read by the server only.',
  },
  {
    table: 'admin_audit_logs',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Audit trail. Reachable through admin_audit_log(), which is granted to service_role alone.',
  },
  {
    table: 'document_bank',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Central PDF intake and routing metadata contains private storage paths; all upload, review, signing and routing operations go through authenticated staff APIs.',
  },
  {
    table: 'question_imports',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Import jobs hold private storage paths and unreviewed answer keys. Upload, progress and retry are exposed only through the staff import API.',
  },
  {
    table: 'question_import_items',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Extracted questions before review. A publishable key must never read a candidate answer key; approval and saving run through commit_question_import().',
  },
  {
    table: 'edureach_audit_logs',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Legacy audit trail, server-only.',
  },
  {
    table: 'rate_limit_hits',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Rate limiting state; exposing it would leak traffic patterns and invite tampering.',
  },
  {
    table: 'site_analytics_events',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Analytics arrive through the API, not PostgREST.',
  },
  {
    table: 'scheduled_job_runs',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Operational telemetry written by scheduled jobs and read only by the admin console through the API (OBS-1).',
  },
  {
    table: 'news_sources',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Newsroom configuration; managed by the pipeline.',
  },
  {
    table: 'news_ingest_runs',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Pipeline run log.',
  },
  {
    table: 'news_ingest_candidates',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Unpublished ingestion candidates; drafts must never be client-readable.',
  },
  {
    table: 'edureach_deadlines',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Read through the API by the server.',
  },
  {
    table: 'edureach_exams',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Legacy exam catalogue read by the server.',
  },
  {
    table: 'exam_questions',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Answer key. exam_questions_deny_client is a belt-and-braces policy behind the missing grant.',
  },
  {
    table: 'ccmas_disciplines',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'NUC/CCMAS discipline reference data (audit P0-1). Written by the backfill migration as service_role; no UI reads it, so a deny-client policy backs the missing grant.',
  },
  {
    table: 'ccmas_programmes',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'CCMAS programme rows referenced by the catalogue backfill; server-side only until an academic-catalogue UI exists.',
  },
  {
    table: 'national_programme_catalogue',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'National programme catalogue built from CCMAS rows; no browser module reads it, so the deny-client policy is the whole posture.',
  },
  {
    table: 'daily_quizzes',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Daily quiz header seeded from the governed CBT bank. Serving it to students must be a reviewed change that grants select together with a published-status policy.',
  },
  {
    table: 'daily_quiz_questions',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 1,
    browser: false,
    why: 'Daily quiz questions, copied from answer-key-bearing exam_questions, so it inherits the same closed posture as the answer key itself.',
  },

  // --- server-only catalogue/quarantine data (no client privileges) --------
  {
    table: 'question_verification_events',
    access: 'server-only',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Append-only review evidence; the admin API uses service_role, while RLS and revoked client grants keep the ledger unavailable to browser roles.',
  },
  // These legacy subject registries are only reached through the privileged
  // server/API path (or retained for compatibility). They have no anon or
  // authenticated table grants. Preserve the current closed ACL posture rather
  // than treating their lack of RLS as an accidental client exposure.
  ...(
    [
      'cbt_subject_aliases',
      'cbt_subject_groups',
      'course_subject_requirements',
      'exam_question_orphans',
      'post_utme_institution_subjects',
    ] as const
  ).map((table) => ({
    table,
    access: 'server-only' as const,
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    requiresRls: false,
    browser: false,
    why: 'Legacy subject reference/quarantine data has RLS disabled but no client grants; all application access stays on the privileged server path.',
  })),

  // --- dormant / legacy: kept, closed, no application code path ------------
  {
    table: 'cbt_answers',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Client answer rows are written by RPC; the review of results goes through RPCs too, so no direct client access is needed.',
  },
  {
    table: 'campus_posts',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Campus Feed is not wired into the app. It had an insert-only policy with no read policy, which is not a coherent posture; closed until the feature is revived with a reviewed policy set.',
  },
  {
    table: 'campus_post_comments',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Legacy Campus Feed table, no RLS or policy ever existed.',
  },
  {
    table: 'campus_post_likes',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Legacy Campus Feed table, no RLS or policy ever existed.',
  },
  {
    table: 'resources',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Materials library has no UI. Its storage policy sub-selects this table, so reviving uploads must re-grant select together with the policy work (see 02-DATA-MODEL.md).',
  },
  {
    table: 'courses',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Course catalogue is not read by the app; the CGPA calculator keeps its own per-student courses.',
  },
  {
    table: 'past_questions',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'No UI reads the bank yet. The existing entitlement policy (uploader, staff, or approved and in the same programme) is good and stays; granting it is a reviewed change when the page becomes real.',
  },
  {
    table: 'edureach_material_notes',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Owner policies exist but no application reference; closed until used.',
  },
  {
    table: 'edureach_notifications',
    access: 'dormant',
    anon: NONE,
    authenticated: NONE,
    policies: 0,
    browser: false,
    why: 'Superseded by student_notifications and the NTF-1 owner model; the legacy staff-insert policy stays but has no table grant.',
  },
];

const PRIVILEGES: Privilege[] = ['select', 'insert', 'update', 'delete'];

export interface ActualPosture {
  table: string;
  rls: boolean;
  policies: number;
  anon: Privilege[];
  authenticated: Privilege[];
  authenticatedColumns: Partial<Record<Privilege, string[]>>;
}

const POSTURE_QUERY = `
  select
    c.relname as "table",
    c.relrowsecurity as rls,
    (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
    has_any_column_privilege('anon', c.oid, 'select')          as anon_select,
    has_any_column_privilege('anon', c.oid, 'insert')          as anon_insert,
    has_any_column_privilege('anon', c.oid, 'update')          as anon_update,
    has_table_privilege('anon', c.oid, 'delete')              as anon_delete,
    has_any_column_privilege('authenticated', c.oid, 'select') as auth_select,
    has_any_column_privilege('authenticated', c.oid, 'insert') as auth_insert,
    has_any_column_privilege('authenticated', c.oid, 'update') as auth_update,
    has_table_privilege('authenticated', c.oid, 'delete') as auth_delete,
    array(select a.attname::text from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and has_column_privilege('authenticated',c.oid,a.attname,'select') order by a.attname) as auth_select_columns,
    array(select a.attname::text from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and has_column_privilege('authenticated',c.oid,a.attname,'insert') order by a.attname) as auth_insert_columns,
    array(select a.attname::text from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and has_column_privilege('authenticated',c.oid,a.attname,'update') order by a.attname) as auth_update_columns
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
  order by c.relname`;

export async function readActualPosture(db: PGlite): Promise<ActualPosture[]> {
  const { rows } = await db.query<Record<string, boolean | number | string | string[]>>(POSTURE_QUERY);
  return rows.map((row) => {
    const collect = (prefix: 'anon' | 'auth'): Privilege[] =>
      PRIVILEGES.filter((privilege) => Boolean(row[`${prefix}_${privilege}`]));
    return {
      table: row.table as string,
      rls: row.rls as boolean,
      policies: row.policies as number,
      anon: collect('anon'),
      authenticated: collect('auth'),
      authenticatedColumns: {
        select: row.auth_select_columns as string[],
        insert: row.auth_insert_columns as string[],
        update: row.auth_update_columns as string[],
      },
    };
  });
}

export interface Finding {
  table: string;
  problem: string;
}

/** Compares the database with the classification. Empty findings = classified. */
export function comparePosture(actual: ActualPosture[]): Finding[] {
  const findings: Finding[] = [];
  const byTable = new Map(actual.map((row) => [row.table, row]));
  const classified = new Set(RLS_POSTURE.map((entry) => entry.table));

  for (const row of actual) {
    if (!classified.has(row.table)) {
      findings.push({ table: row.table, problem: 'unclassified: decide its access model in scripts/rls-posture.ts' });
    }
  }
  for (const expected of RLS_POSTURE) {
    const row = byTable.get(expected.table);
    if (!row) {
      findings.push({ table: expected.table, problem: 'classified but not created by any migration' });
      continue;
    }
    if (expected.requiresRls !== false && !row.rls) {
      findings.push({ table: expected.table, problem: 'RLS is disabled' });
    }
    if (expected.requiresRls === false && row.rls) {
      findings.push({
        table: expected.table,
        problem: 'closed legacy posture changed: RLS is enabled; update the reviewed classification',
      });
    }
    const samePrivileges = (a: Privilege[], b: Privilege[]) =>
      a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');
    if (!samePrivileges(row.anon, expected.anon)) {
      findings.push({
        table: expected.table,
        problem: `anon privileges are ${row.anon.join(',') || 'none'}, expected ${expected.anon.join(',') || 'none'}`,
      });
    }
    if (!samePrivileges(row.authenticated, expected.authenticated)) {
      findings.push({
        table: expected.table,
        problem: `authenticated privileges are ${row.authenticated.join(',') || 'none'}, expected ${expected.authenticated.join(',') || 'none'}`,
      });
    }
    if (expected.authenticatedColumns) {
      for (const [privilege, columns] of Object.entries(expected.authenticatedColumns) as Array<
        [Privilege, string[]]
      >) {
        const actualColumns = row.authenticatedColumns[privilege] ?? [];
        if ([...actualColumns].sort().join(',') !== [...columns].sort().join(',')) {
          findings.push({
            table: expected.table,
            problem: `authenticated ${privilege} columns are ${actualColumns.join(',') || 'none'}, expected ${columns.join(',') || 'none'}`,
          });
        }
      }
    }
    if (expected.policies > 0 && row.policies < expected.policies) {
      findings.push({
        table: expected.table,
        problem: `has ${row.policies} policies, expected at least ${expected.policies}`,
      });
    }
  }

  // The invariant that makes the rest meaningful: a reachable table without RLS
  // is readable by anyone holding the publishable key.
  for (const row of actual) {
    if (!row.rls && (row.anon.length > 0 || row.authenticated.length > 0)) {
      findings.push({ table: row.table, problem: 'client-reachable with RLS disabled' });
    }
  }
  // Any client access needs a policy to bound it to rows.
  for (const row of actual) {
    if ((row.anon.length > 0 || row.authenticated.length > 0) && row.policies === 0) {
      findings.push({ table: row.table, problem: 'client privileges granted but no policy exists' });
    }
  }
  return findings;
}

async function main() {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    const actual = await readActualPosture(db);
    const findings = comparePosture(actual);
    const expected = new Map(RLS_POSTURE.map((entry) => [entry.table, entry]));
    console.log('table'.padEnd(28), 'rls', 'pol', 'anon'.padEnd(22), 'authenticated'.padEnd(28), 'access');
    for (const row of actual) {
      const entry = expected.get(row.table);
      console.log(
        row.table.padEnd(28),
        row.rls ? 'on ' : 'OFF',
        String(row.policies).padStart(3),
        (row.anon.join(',') || '-').padEnd(22),
        (row.authenticated.join(',') || '-').padEnd(28),
        entry ? `${entry.access}${entry.browser ? ' (browser)' : ''}` : 'UNCLASSIFIED',
      );
    }
    console.log(`\n${actual.length} public tables, ${RLS_POSTURE.length} classified, ${findings.length} findings.`);
    for (const finding of findings) console.log(`  ✗ ${finding.table}: ${finding.problem}`);
    if (findings.length > 0) process.exitCode = 1;
    else console.log('BASE-1b audit: every public table is classified and the database matches the classification.');
  } finally {
    await db.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
