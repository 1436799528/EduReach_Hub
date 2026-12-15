import { supabase, isSupabaseConfigured } from './supabase';
import { CBT_UUID, validCbtV2Draft, validCbtV2QuestionIds, validCbtV2Revision } from './cbtProtocolValidation';
import { hubServices } from '../data/hubContent';
import { localStorageKey } from './localPreview';
import { EduReachError, isOffline } from './failures';
import { newsCategorySlug } from '../data/newsCategories';
import { userFacingError } from '../../lib/errors';
import { isArticleCurrent } from './newsFreshness';
import { apiUrl } from './apiBase';
import { hasAnalyticsConsent } from './privacyPreferences';
import {
  isAnalyticsEvent,
  sanitizeAnalyticsPath,
  sanitizeReferrer,
  validateAnalyticsMetadata,
  type AnalyticsEventName,
} from './analyticsTaxonomy';

export { userFacingError } from '../../lib/errors';

export type CbtSubmitResponse = {
  attemptId: string;
  score: number | null;
  breakdown: Array<{
    question: number;
    subject?: string;
    selected: number | null;
    /** Null when the guest key is withheld for an unattempted question. */
    correct: number | null;
    explanation?: string | null;
    isCorrect?: boolean;
  }>;
  result?: Record<string, unknown>;
};
export type ServiceSubmitPayload = { serviceSlug: string; details: Record<string, unknown>; expectedUserId?: string; submissionKey?: string; recoveryOnly?: boolean };
export type ServiceItem = {
  id: string;
  service_key: string;
  title: string;
  description: string;
  application_url: string | null;
  active: boolean;
  route?: string | null;
  category?: string | null;
  sort_order?: number | null;
};
export type NewsItem = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  body: string;
  category: string;
  /** Canonical slug (NEWS-1). Computed locally when an older payload omits it. */
  category_slug?: string;
  priority: string;
  source_url: string | null;
  /** Publication that reported the story, when the row carries provenance. */
  source_name: string | null;
  image_url: string | null;
  published_at: string | null;
  updated_at: string | null;
  author: string | null;
  last_verified_at: string | null;
  verification_status: string;
  /** Freshness window from the newsroom pipeline; absent before that migration. */
  expires_at: string | null;
  featured: boolean;
  tags: string[];
};

/** Parses the stored comma-separated tag list into clean strings. */
export function parseNewsTags(value: unknown): string[] {
  return String(value || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 12);
}
export type UpcomingItem = {
  id: string;
  kind: 'deadline' | 'exam';
  title: string;
  description: string | null;
  due_at: string | null;
  starts_at: string | null;
  location: string | null;
  priority: string | null;
};

// Fallback catalog constructed from product directory
const fallbackServicesCatalog: ServiceItem[] = hubServices.map((srv, index) => ({
  id: `srv-${srv.slug}-${index + 1}`,
  service_key: srv.slug,
  title: srv.title,
  description: srv.description,
  application_url: null,
  active: true,
}));

// Upcoming deadlines are loaded from the backend when configured
const fallbackUpcomingItems: UpcomingItem[] = [];

export async function authHeaders(): Promise<Record<string, string>> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) return { Authorization: `Bearer ${session.access_token}` };
  } catch {
    // ignore
  }
  return {};
}

async function jsonFetch<T>(input: RequestInfo | URL, init?: RequestInit, acceptConflict?: (body: unknown) => boolean): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  // A caller-supplied signal is respected as well, so unmounting a screen can
  // cancel its request rather than leave the timeout to fire later.
  const externalSignal = init?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  let response: Response;
  try {
    const requestInput = typeof input === 'string' ? apiUrl(input) : input;
    response = await fetch(requestInput, { ...init, signal: controller.signal });
  } catch (error) {
    if (externalSignal?.aborted) throw new EduReachError('Request cancelled.', 'unknown');
    if (isOffline()) throw new EduReachError('You appear to be offline.', 'offline');
    if (controller.signal.aborted) throw new EduReachError('The request timed out.', 'timeout');
    throw new EduReachError('The request could not reach EduReach.', 'server');
  } finally {
    clearTimeout(timeout);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok && !(response.status === 409 && acceptConflict?.(body))) {
    throw new EduReachError(
      userFacingError(body?.error ?? body, 'We could not complete that request. Please try again.'),
      failureKindForStatus(response.status),
      response.status,
    );
  }
  if (body === null && response.status !== 204) {
    throw new EduReachError('The server returned an invalid response. Please try again.', 'server', response.status);
  }
  return body as T;
}

/** How long a single API request may take before the student is told it is slow. */
const REQUEST_TIMEOUT_MS = 15_000;

function failureKindForStatus(status: number) {
  if (status === 401) return 'auth' as const;
  if (status === 403) return 'forbidden' as const;
  if (status === 404) return 'not-found' as const;
  if (status === 422) return 'validation' as const;
  if (status === 429) return 'rate-limited' as const;
  if (status >= 500) return 'server' as const;
  return 'validation' as const;
}




// The full active service catalogue — form services, in-app routes and
// external links, in admin-controlled order. Without a configured backend the
// code-defined four form services are shown so local QA stays honest.
export async function fetchServices(): Promise<ServiceItem[]> {
  if (!isSupabaseConfigured) return fallbackServicesCatalog;

  const { data, error } = await supabase
    .from('service_catalog')
    .select('id,service_key,title,description,application_url,route,category,sort_order,active')
    .eq('active', true)
    .order('sort_order', { ascending: true, nullsFirst: false })
    .order('title', { ascending: true });
  if (error) throw new Error(userFacingError(error));
  return (data || []) as ServiceItem[];
}

export async function fetchService(slug: string): Promise<ServiceItem> {
  const normalizedSlug = slug.trim().toLowerCase();
  const supportedSlugs = new Set(hubServices.map((service) => service.slug));

  if (!isSupabaseConfigured) {
    if (!supportedSlugs.has(normalizedSlug)) {
      throw new Error('This service is not available. Browse the services catalogue for active student services.');
    }
    const item = fallbackServicesCatalog.find((s) => s.service_key === normalizedSlug);
    if (item) return item;
    throw new Error('This service is not available. Browse the services catalogue for active student services.');
  }

  const { data, error } = await supabase
    .from('service_catalog')
    .select('id,service_key,title,description,application_url,route,category,sort_order,active')
    .eq('service_key', normalizedSlug)
    .eq('active', true)
    .maybeSingle();
  if (error) throw new Error(userFacingError(error));
  if (data) return data as ServiceItem;
  throw new Error('This service is not available. Browse the services catalogue for active student services.');
}

export async function fetchUpcoming(): Promise<UpcomingItem[]> {
  if (isSupabaseConfigured) {
    try {
      const body = await jsonFetch<{ items: UpcomingItem[] }>('/api/upcoming');
      if (body.items?.length) return body.items;
    } catch {
      // Return an empty list when no backend deadline feed is configured
    }
  }
  return fallbackUpcomingItems;
}

export async function fetchCbtExams(): Promise<CbtExamSummary[]> {
  // Without a backend there is no bank to describe. Returning invented
  // "preview" exams here used to produce cards that could never start, because
  // the questions they referenced no longer exist anywhere.
  if (!isSupabaseConfigured) return [];

  const { data, error } = await supabase
    .from('cbt_exams')
    .select('id,title,exam_body,subject,description,duration_minutes,institution_id')
    .eq('is_active', true)
    .order('created_at', { ascending: false });
  if (error) throw new Error(userFacingError(error));
  return data || [];
}




function readLocalCbtResult(attemptId: string): CbtResultPayload | null {
  try {
    const direct = localStorage.getItem(localStorageKey(`cbt-result-${attemptId}`));
    if (direct) return JSON.parse(direct) as CbtResultPayload;
    const suffix = `:cbt-result-${attemptId}`;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith('edureach-local:') && key.endsWith(suffix)) {
        const stored = localStorage.getItem(key);
        if (stored) return JSON.parse(stored) as CbtResultPayload;
      }
    }
  } catch {
    // localStorage may be disabled
  }
  return null;
}

async function fetchOwnedCbtReviewMarks(attemptId: string, userId: string): Promise<Record<string, true>> {
  try {
    const { data, error } = await supabase.from('cbt_attempts')
      .select('review_marks,question_ids')
      .eq('id', attemptId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error || !data || !Array.isArray(data.question_ids) || !data.review_marks ||
        typeof data.review_marks !== 'object' || Array.isArray(data.review_marks)) return {};
    const marks = data.review_marks as Record<string, unknown>;
    if (Object.entries(marks).some(([position, value]) => !/^[1-9][0-9]*$/.test(position) || Number(position) > data.question_ids.length || value !== true)) return {};
    return marks as Record<string, true>;
  } catch {
    // Older schemas may not have the review snapshot yet; result retrieval remains available.
    return {};
  }
}

export async function fetchCbtResult(attemptId: string): Promise<CbtResultPayload> {
  const localResult = readLocalCbtResult(attemptId);
  if (localResult && (attemptId.startsWith('guest-cbt-') || !isSupabaseConfigured)) return localResult;

  if (isSupabaseConfigured) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Please sign in to view this CBT result.');
    const reviewMarks = await fetchOwnedCbtReviewMarks(attemptId, user.id);
    const { data, error } = await supabase.rpc('get_cbt_result_review', { p_attempt_id: attemptId });

    // Do not fall back to a browser-cached answer breakdown or the older RPC:
    // neither can prove that each answer key is human-verified or include every
    // frozen-paper slot. Preserve the saved score while withholding review data.
    if (error || !data?.length) {
      const { data: savedAttempt, error: attemptError } = await supabase
        .from('cbt_attempts')
        .select('id,exam_id,status,score,correct_answers,total_questions,submitted_at,mode,duration_minutes,selected_subjects,subject_plan')
        .eq('id', attemptId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (attemptError) throw new Error(userFacingError(attemptError));
      if (!savedAttempt || savedAttempt.status !== 'submitted') throw new Error('No completed CBT result was found for this account.');
      const { data: savedExam } = await supabase
        .from('cbt_exams')
        .select('id,title,exam_body,subject,duration_minutes')
        .eq('id', savedAttempt.exam_id)
        .maybeSingle();
      return {
        attempt: {
          id: savedAttempt.id,
          exam_id: savedAttempt.exam_id,
          score: savedAttempt.score,
          correct_answers: savedAttempt.correct_answers,
          total_questions: savedAttempt.total_questions,
          submitted_at: savedAttempt.submitted_at,
          mode: savedAttempt.mode,
          duration_minutes: savedAttempt.duration_minutes,
          subjects: savedAttempt.selected_subjects || [],
          reviewMarks,
        },
        exam: savedExam || null,
        answers: [],
        questions: [],
        subjects: savedAttempt.selected_subjects || [],
        plan: savedAttempt.subject_plan || [],
        reviewUnavailable: true,
      };
    }

    const first = data[0];
    const { data: exam } = await supabase
      .from('cbt_exams')
      .select('id,title,exam_body,subject,duration_minutes')
      .eq('id', first.exam_id)
      .maybeSingle();
    const { data: savedAttempt } = await supabase
      .from('cbt_attempts')
      .select('mode,duration_minutes,selected_subjects,subject_plan')
      .eq('id', attemptId)
      .eq('user_id', user.id)
      .eq('status', 'submitted')
      .maybeSingle();
    const attempt = {
      id: first.attempt_id,
      exam_id: first.exam_id,
      score: first.score,
      correct_answers: first.correct_answers,
      total_questions: first.total_questions,
      submitted_at: first.submitted_at,
      reviewMarks,
      mode: savedAttempt?.mode,
      duration_minutes: savedAttempt?.duration_minutes,
      subjects: savedAttempt?.selected_subjects || [],
    };
    const answers: CbtResultAnswer[] = data.map((row: { question_id: string; selected_option?: string | null; is_correct?: boolean | null }) => ({
      question_id: row.question_id,
      selected_option: row.selected_option,
      is_correct: row.is_correct,
    }));
    const questions: CbtResultQuestion[] = data.map((row: {
      question_id: string; position: number; subject?: string | null; question_text?: string;
      option_a?: string; option_b?: string; option_c?: string; option_d?: string;
      shared_passage?: string | null; diagram_regions?: unknown; verified_correct_option?: string | null;
      explanation?: string | null; answer_verified?: boolean; marks?: number | null; marks_awarded?: number | null;
    }) => ({
      id: row.question_id,
      position: row.position,
      subject: row.subject,
      question_text: row.question_text,
      option_a: row.option_a,
      option_b: row.option_b,
      option_c: row.option_c,
      option_d: row.option_d,
      shared_passage: row.shared_passage,
      diagram_regions: row.diagram_regions,
      correct_option: row.verified_correct_option,
      explanation: row.explanation,
      answer_verified: row.answer_verified === true,
      marks: row.marks,
      marks_awarded: row.marks_awarded,
    }));
    return {
      attempt,
      exam: exam || null,
      answers,
      questions,
      subjects: savedAttempt?.selected_subjects || [],
      plan: savedAttempt?.subject_plan || [],
    };
  }

  try {
    const resultSuffix = `:cbt-result-${attemptId}`;
    const candidateKeys = new Set<string>([localStorageKey(`cbt-result-${attemptId}`)]);
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith('edureach-local:') && key.endsWith(resultSuffix)) candidateKeys.add(key);
    }
    for (const key of candidateKeys) {
      const stored = localStorage.getItem(key);
      if (stored) return JSON.parse(stored) as CbtResultPayload;
    }
  } catch {
    // localStorage may be disabled
  }
  throw new Error('No CBT result was found for this attempt. Complete a CBT practice session to generate a scorecard.');
}

export async function fetchCbtReviewFigure(attemptId: string, questionId: string, figureIndex: number): Promise<Blob> {
  if (!CBT_UUID.test(attemptId) || !CBT_UUID.test(questionId) || !Number.isInteger(figureIndex) || figureIndex < 0 || figureIndex > 2)
    throw new Error('This review figure is unavailable.');
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to view this result.');
  const response = await fetch(apiUrl(`/api/cbt/attempts/${encodeURIComponent(attemptId)}/questions/${encodeURIComponent(questionId)}/figure/${figureIndex}`), {
    headers: { Authorization: headers.Authorization },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(response.status === 404 ? 'The source figure is unavailable.' : 'Unable to load this review figure.');
  return response.blob();
}

export async function submitServiceRequest(payload: ServiceSubmitPayload) {
  const normalizedSlug = payload.serviceSlug.trim().toLowerCase();
  if (!isSupabaseConfigured) {
    throw new Error('Service requests are unavailable right now. Your request has not been submitted.');
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Please sign in before submitting a service request.');
  if (!payload.expectedUserId || user.id !== payload.expectedUserId) {
    throw new Error('Your account changed. Please review your details before submitting.');
  }

  if (!payload.submissionKey || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.submissionKey)) {
    throw new Error('Your request draft is unavailable in this browser. No new submission was sent.');
  }

  // No direct-insert fallback: an unmigrated database must fail closed.
  // A transport error or malformed response may follow a committed request.
  try {
    const { data, error } = await supabase.rpc('submit_service_request_idempotent', {
      p_service_key: normalizedSlug,
      p_form_data: payload.details,
      p_submission_key: payload.submissionKey,
      p_expected_user_id: payload.expectedUserId,
      p_recovery_only: payload.recoveryOnly === true,
    }).single();
    const row = data as { id?: unknown; reference_code?: unknown; status?: unknown; created_at?: unknown } | null;
    if (!error && row && typeof row.id === 'string' && row.id
      && typeof row.reference_code === 'string' && row.reference_code.trim()
      && typeof row.status === 'string' && row.status
      && typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at))) {
      return { id: row.id, reference_code: row.reference_code, status: row.status, created_at: row.created_at };
    }
  } catch {
    // The server may have accepted the request before the connection failed.
  }
  throw new Error('We could not confirm whether your request was submitted. Check My Requests and review the previous submission before retrying.');
}

const NEWS_COLUMNS_LEGACY =
  'id,slug,title,excerpt,body,category,image_url,source_url,source_name,published_at,updated_at,published,featured,tags';
// NEWS-1: the canonical slug is derived by the database. Read when present so the
// filter and the stored label can never disagree; the client computes the same
// slug locally when this column is absent (an unmigrated database or cache).
const NEWS_COLUMNS_CATEGORISED = `${NEWS_COLUMNS_LEGACY},category_slug`;
// Added by the newsroom migration. Read when present so provenance, freshness
// and expiry travel with the article; the legacy set keeps an unmigrated
// database working (same fallback the server API uses).
const NEWS_COLUMNS_GOVERNED = `${NEWS_COLUMNS_LEGACY},verification_status,expires_at,last_verified_at`;

let newsGovernedColumnsAvailable: boolean | null = null;

let newsCategoryColumnAvailable: boolean | null = null;

type NewsRow = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  body: string;
  category: string;
  category_slug?: string | null;
  image_url: string | null;
  source_name: string | null;
  source_url: string | null;
  published_at: string | null;
  updated_at: string | null;
  last_verified_at?: string | null;
  verification_status?: string | null;
  expires_at?: string | null;
  featured?: boolean | null;
  tags?: unknown;
};

async function selectNewsColumns(apply: (columns: string) => Promise<{ data: NewsRow[] | null; error: unknown }>): Promise<NewsRow[]> {
  const governedColumns = newsCategoryColumnAvailable === false
    ? NEWS_COLUMNS_GOVERNED
    : `${NEWS_COLUMNS_GOVERNED},${NEWS_COLUMNS_CATEGORISED.split(',').pop()}`;
  if (newsGovernedColumnsAvailable !== false) {
    const governed = await apply(governedColumns);
    if (!governed.error) {
      newsGovernedColumnsAvailable = true;
      newsCategoryColumnAvailable = true;
      return governed.data || [];
    }
    newsGovernedColumnsAvailable = false;
  }
  if (newsCategoryColumnAvailable !== false) {
    const categorised = await apply(NEWS_COLUMNS_CATEGORISED);
    if (!categorised.error) {
      newsCategoryColumnAvailable = true;
      return categorised.data || [];
    }
    newsCategoryColumnAvailable = false;
  }
  const legacy = await apply(NEWS_COLUMNS_LEGACY);
  if (legacy.error) throw new Error(userFacingError(legacy.error));
  return legacy.data || [];
}

function mapNewsItem(item: NewsRow): NewsItem {
  const expiresAt = item.expires_at ? String(item.expires_at) : null;
  const expires = expiresAt ? new Date(expiresAt) : null;
  const expiredByDate = Boolean(expires && Number.isFinite(expires.getTime()) && expires.getTime() < Date.now());
  return {
    id: item.id,
    slug: item.slug,
    title: item.title,
    summary: item.excerpt,
    body: item.body,
    category: item.category,
    category_slug: item.category_slug || newsCategorySlug(item.category),
    priority: 'normal',
    source_url: item.source_url,
    source_name: item.source_name ?? null,
    image_url: item.image_url ?? null,
    published_at: item.published_at,
    updated_at: item.updated_at ?? null,
    author: item.source_name || 'EduReach Editorial Desk',
    last_verified_at: item.last_verified_at || item.updated_at || null,
    verification_status: expiredByDate ? 'expired' : (item.verification_status || 'verified'),
    expires_at: expiresAt,
    featured: item.featured === true,
    tags: parseNewsTags(item.tags),
  };
}

/** True when the article is still actionable (rules in src/lib/newsFreshness.ts). */
export function isNewsItemFresh(item: Pick<NewsItem, 'expires_at' | 'verification_status'>): boolean {
  return isArticleCurrent(item);
}

export async function fetchNews(): Promise<NewsItem[]> {
  // No hardcoded news dataset: without a configured account service the page
  // shows an empty state; with one configured, Supabase is the only
  // source of what students read.
  if (!isSupabaseConfigured) return [];

  const rows = await selectNewsColumns((columns) =>
    supabase
      .from('news_articles')
      .select(columns)
      .eq('published', true)
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(30) as unknown as Promise<{ data: NewsRow[] | null; error: unknown }>);

  // Expired updates leave the feed; their pages stay reachable by direct link.
  return rows.map(mapNewsItem).filter(isNewsItemFresh);
}

export async function fetchNewsItem(slug: string): Promise<NewsItem> {
  if (!isSupabaseConfigured) {
    throw new Error('News is not configured in this environment.');
  }

  const rows = await selectNewsColumns((columns) =>
    supabase
      .from('news_articles')
      .select(columns)
      .eq('slug', slug)
      .eq('published', true)
      .limit(1) as unknown as Promise<{ data: NewsRow[] | null; error: unknown }>);
  const data = rows[0];
  if (!data) throw new Error('This news article could not be found.');
  return mapNewsItem(data);
}

export type AdminActivityBreakdown = {
  since: string;
  topPages: Array<{ path: string; views: number }>;
  /** AN-1: search volume and zero-result volume. The terms themselves are never collected. */
  searches: number;
  zeroResultSearches: number;
  serviceViews: Array<{ path: string; views: number }>;
  serviceSubmits: Array<{ path: string; count: number }>;
  cbtStarts: Array<{ exam: string; count: number }>;
  eventsTotal: number;
};

export type AdminAnalytics = {
  metrics: Record<string, number>;
  activity: AdminActivityBreakdown | null;
  audit: Array<Record<string, unknown>>;
  recentRequests: Array<Record<string, any>>;
  recentUsers: Array<Record<string, any>>;
};

export type AdminScheduledJobStatus = {
  sinceHours: number;
  jobs: Array<{
    job_name: string;
    runs: number;
    last_success_at: string | null;
    last_failure_at: string | null;
    failures: number;
    last_error: string | null;
    fresh: boolean;
  }>;
  health: { ok: boolean; missing: string[]; stale: string[]; failing: string[] };
};

export async function fetchAdminScheduledJobStatus(): Promise<AdminScheduledJobStatus> {
  return await adminApiFetch<AdminScheduledJobStatus>('/api/admin/jobs');
}

export type AdminService = {
  id: string; service_key: string; title: string; description: string | null;
  application_url: string | null; route: string | null; category: string | null;
  sort_order: number | null; active: boolean; is_form_service?: boolean;
};

export async function fetchAdminServices(): Promise<AdminService[]> {
  const body = await adminApiFetch<{ items: AdminService[] }>('/api/admin/services');
  return body.items || [];
}

export async function createAdminService(values: Record<string, unknown>): Promise<AdminService> {
  const body = await adminApiFetch<{ item: AdminService }>('/api/admin/services', { method: 'POST', body: JSON.stringify(values) });
  return body.item;
}

export async function deleteAdminService(serviceId: string): Promise<void> {
  await adminApiFetch(`/api/admin/services/${encodeURIComponent(serviceId)}`, { method: 'DELETE' });
}

// ---- Opportunities (scholarships / grants / jobs) ---------------------------

export type Opportunity = {
  id: string; title: string; organisation: string | null; category: string;
  description: string | null; link_url: string | null; deadline: string | null;
  locations: string | null; is_active?: boolean; created_at?: string; updated_at?: string;
  /**
   * OPP-1. Absent when the database predates the newsroom/eligibility
   * migrations, in which case the listing is presented as unverified - which is
   * what "we have no record of checking this" means.
   */
  last_verified_at?: string | null;
  source_name?: string | null;
  eligibility?: string | null;
  closed_at?: string | null;
  subcategory?: string | null;
  education_levels?: string[];
  disciplines?: string[];
  work_mode?: string | null;
  is_featured?: boolean;
  /** Editorial lifecycle (20261122120000). Absent on an older database. */
  slug?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
  opens_at?: string | null;
  status?: 'draft' | 'published' | 'archived' | null;
  award?: string | null;
  study_level?: string | null;
  verified_at?: string | null;
};

/**
 * The listing feed, scoped by the server's lifecycle rule.
 *
 * `active` is what a student may still apply to (open or upcoming); `archive`
 * holds listings whose deadline passed or that an editor archived. The server
 * decides with its own clock, so changing the device date does not reopen a
 * closed scholarship.
 */
export async function fetchOpportunitiesByScope(scope: 'active' | 'archive' | 'all' = 'all'): Promise<Opportunity[]> {
  if (!isSupabaseConfigured) return [];
  const body = await jsonFetch<{ items: Opportunity[] }>(`/api/opportunities?scope=${scope}`);
  return body.items || [];
}

export async function fetchOpportunity(opportunityId: string): Promise<Opportunity> {
  const body = await jsonFetch<{ item: Opportunity }>(`/api/opportunities/${encodeURIComponent(opportunityId)}`);
  return body.item;
}

export async function fetchOpportunities(): Promise<Opportunity[]> {
  if (!isSupabaseConfigured) return [];
  const body = await jsonFetch<{ items: Opportunity[] }>('/api/opportunities');
  return body.items || [];
}

export async function fetchAdminOpportunities(): Promise<Opportunity[]> {
  const body = await adminApiFetch<{ items: Opportunity[] }>('/api/admin/opportunities');
  return body.items || [];
}

export async function createAdminOpportunity(values: Record<string, unknown>): Promise<Opportunity> {
  const body = await adminApiFetch<{ item: Opportunity }>('/api/admin/opportunities', { method: 'POST', body: JSON.stringify(values) });
  return body.item;
}

export async function updateAdminOpportunity(id: string, values: Record<string, unknown>): Promise<Opportunity> {
  const body = await adminApiFetch<{ item: Opportunity }>(`/api/admin/opportunities/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(values) });
  return body.item;
}

export type QuestionReportCategory = 'wrong_answer' | 'typo' | 'image' | 'other';

/**
 * Report a problem with one question (working guide 5.3 Step I and 5.7).
 *
 * The server decides whether the question is one this student was given, and a
 * repeat of the same report is answered as `already_reported` rather than as a
 * failure — a student pressing the button twice should not see an error.
 */
export async function reportCbtQuestion(
  questionId: string,
  category: QuestionReportCategory,
  detail?: string,
): Promise<'reported' | 'already_reported'> {
  if (!CBT_UUID.test(questionId)) throw new Error('That question cannot be reported.');
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to report a question.');
  const body = await jsonFetch<{ status?: string }>(
    `/api/cbt/questions/${encodeURIComponent(questionId)}/report`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ category, detail: detail?.trim() ? detail.trim() : null }),
    },
  );
  return body?.status === 'already_reported' ? 'already_reported' : 'reported';
}

export async function deleteAdminOpportunity(id: string): Promise<void> {
  await adminApiFetch(`/api/admin/opportunities/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchAdminAnalytics(): Promise<AdminAnalytics> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<AdminAnalytics>('/api/admin/analytics', { headers });
  return body;
}

// Generic authenticated admin fetch for endpoints without a dedicated wrapper.
export async function adminApiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  return await jsonFetch<T>(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers, ...(init.headers || {}) },
  });
}

/** Answer-key regrade (working guide 5.5 Step 7). */
export type CbtRegradeVerdict = { score: number | null; correctAnswers: number; isCorrect: boolean };
export type CbtRegradeChange = { attemptId: string; userId: string; protocol: string; changed: boolean; before: CbtRegradeVerdict; after: CbtRegradeVerdict };
export type CbtRegradeResult = {
  applied: boolean; questionId: string; examId: string; correctOption: 'A' | 'B' | 'C' | 'D';
  grader: string; scanned: number; changed: number; unchanged: number; truncated: boolean;
  attempts: CbtRegradeChange[];
};
export type CbtRegradeResponse = {
  result: CbtRegradeResult;
  headline: string;
  question: { id: string; exam_id: string; subject: string | null; position: number | null; correct_option: string | null; question_text: string | null };
};

/** Preview only (capability cbt.read): writes nothing. */
export async function previewCbtQuestionRegrade(questionId: string): Promise<CbtRegradeResponse> {
  return await adminApiFetch<CbtRegradeResponse>(`/api/admin/cbt/questions/${encodeURIComponent(questionId)}/regrade`);
}

/** Apply (capability cbt.manage). Idempotent: a second call changes nothing. */
export async function regradeCbtQuestion(questionId: string, expectedCorrectOption?: 'A' | 'B' | 'C' | 'D'): Promise<CbtRegradeResponse> {
  return await adminApiFetch<CbtRegradeResponse>(`/api/admin/cbt/questions/${encodeURIComponent(questionId)}/regrade`, {
    method: 'POST',
    body: JSON.stringify(expectedCorrectOption ? { expectedCorrectOption } : {}),
  });
}

export async function bootstrapAdmin(): Promise<void> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Sign in with the configured administrator account first.');
  await jsonFetch('/api/admin/bootstrap', { method: 'POST', headers });
}

export type AdminUser = { id: string; full_name: string; school: string; faculty: string; department: string; level: string; role: string; matric_number: string | null; created_at: string; suspended?: boolean };

export async function fetchAdminUsers(search = ''): Promise<AdminUser[]> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const query = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const body = await jsonFetch<{ items: AdminUser[] }>(`/api/admin/users${query}`, { headers });
  return body.items || [];
}

export type AdminServiceRequest = { id: string; user_id: string; status: string; form_data: Record<string, unknown>; created_at: string; updated_at: string; reference_code?: string | null; admin_note?: string | null; service_catalog?: { title: string } | null };

export async function fetchAdminServiceRequests(status = 'all'): Promise<AdminServiceRequest[]> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ items: AdminServiceRequest[] }>(`/api/admin/service-requests?status=${encodeURIComponent(status)}`, { headers });
  return body.items || [];
}

export async function updateAdminServiceRequest(requestId: string, patch: string | { status?: string; admin_note?: string | null; expected_updated_at?: string }) {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = typeof patch === 'string' ? { status: patch } : patch;
  return await jsonFetch<{ item: { id: string; status: string; admin_note: string | null; updated_at: string } }>(`/api/admin/service-requests/${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

export type AdminNewsArticle = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  body: string;
  category: string;
  image_url: string | null;
  source_url: string | null;
  source_name: string | null;
  published: boolean;
  published_at: string | null;
  featured?: boolean;
  tags?: string | null;
  is_placeholder: boolean;
  placeholder_note: string | null;
  updated_at: string;
};

export type AdminNewsInput = {
  title: string;
  slug?: string;
  excerpt?: string | null;
  body: string;
  category?: string;
  image_url?: string | null;
  source_url?: string | null;
  source_name?: string | null;
  published?: boolean;
  published_at?: string | null;
  featured?: boolean;
  tags?: string | null;
  is_placeholder?: boolean;
  placeholder_note?: string | null;
  confirm_placeholder_replacement?: boolean;
};

export type AdminNewsListOptions = { page?: number; pageSize?: number; state?: 'all' | 'draft' | 'published' | 'placeholder'; search?: string };
export async function fetchAdminNews(options: AdminNewsListOptions = {}): Promise<{ items: AdminNewsArticle[]; page: number; hasMore: boolean }> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const params = new URLSearchParams({ page: String(options.page ?? 1), pageSize: String(options.pageSize ?? 200), state: options.state ?? 'all' });
  if (options.search?.trim()) params.set('search', options.search.trim());
  return jsonFetch<{ items: AdminNewsArticle[]; page: number; hasMore: boolean }>(`/api/admin/news?${params}`, { headers });
}

export async function createAdminNews(input: AdminNewsInput): Promise<AdminNewsArticle> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ item: AdminNewsArticle }>('/api/admin/news', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function updateAdminNews(id: string, input: Partial<AdminNewsInput>): Promise<AdminNewsArticle> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ item: AdminNewsArticle }>(`/api/admin/news/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
  return body.item;
}

/**
 * Restore a just-deleted article with its original id and slug. Undo used to
 * call createAdminNews, which produced a valid article with a different
 * identity; any link, audit reference or bookmark to the old row then broke.
 */
export async function restoreAdminNews(item: AdminNewsArticle): Promise<AdminNewsArticle> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ item: AdminNewsArticle }>('/api/admin/news/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ item }),
  });
  return body.item;
}

export async function deleteAdminNews(id: string): Promise<void> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  await jsonFetch(`/api/admin/news/${encodeURIComponent(id)}`, { method: 'DELETE', headers });
}

// ---------------------------------------------------------------------------
// Newsroom ingestion: review queue, manual runs and the integrity report.
// Stories from Tier 1 official sources publish automatically; everything else
// waits here for an editor. See docs/NEWSROOM_PIPELINE.md.
// ---------------------------------------------------------------------------

export type NewsroomCandidate = {
  id: string;
  source_key: string;
  source_name: string | null;
  source_tier: number | null;
  source_url: string;
  canonical_url: string;
  title: string;
  excerpt: string | null;
  body: string | null;
  image_url: string | null;
  category: string;
  source_published_at: string | null;
  relevance_score: number | null;
  quality_score: number | null;
  quality_flags?: Array<{ code: string; level: string; message: string }> | null;
  review_notes: string | null;
  status: string;
  rejection_reason: string | null;
  article_id: string | null;
  created_at: string;
};

export type NewsroomRun = {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  triggered_by: string;
  dry_run: boolean;
  sources_checked: number;
  sources_failed: number;
  candidates_found: number;
  duplicates: number;
  rejected: number;
  needs_review: number;
  published: number;
  images_repaired: number;
  expired: number;
  error: string | null;
};

export type NewsroomIngestReport = {
  runId: string | null;
  candidatesFound: number;
  duplicates: number;
  rejected: number;
  needsReview: number;
  published: number;
  imagesRepaired: number;
  expired: number;
  sourcesChecked: number;
  sourcesFailed: number;
  errors: string[];
  decisions: Array<{ title: string; status: string; reason: string; category: string }>;
};

export async function fetchNewsroomCandidates(status = 'needs_review'): Promise<{ items: NewsroomCandidate[]; pendingReview: number | null }> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ items: NewsroomCandidate[]; pending_review: number | null }>(
    `/api/admin/newsroom/candidates?status=${encodeURIComponent(status)}`,
    { headers },
  );
  return { items: body.items || [], pendingReview: body.pending_review ?? null };
}

export async function approveNewsroomCandidate(
  id: string,
  overrides: { title?: string; excerpt?: string; category?: string; image_url?: string | null } = {},
): Promise<AdminNewsArticle> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ item: AdminNewsArticle }>(
    `/api/admin/newsroom/candidates/${encodeURIComponent(id)}/approve`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(overrides) },
  );
  return body.item;
}

export async function rejectNewsroomCandidate(id: string, reason: string): Promise<void> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  await jsonFetch(`/api/admin/newsroom/candidates/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ reason }),
  });
}

export async function runNewsroomIngest(dryRun = false): Promise<NewsroomIngestReport> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ report: NewsroomIngestReport }>('/api/admin/newsroom/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ dry_run: dryRun }),
  });
  return body.report;
}

export async function fetchNewsroomRuns(): Promise<NewsroomRun[]> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const body = await jsonFetch<{ items: NewsroomRun[] }>('/api/admin/newsroom/runs', { headers });
  return body.items || [];
}

// ---------------------------------------------------------------------------
// Real-usage telemetry (AN-1). Every event and every payload field is declared
// in src/lib/analyticsTaxonomy.ts, which the server also validates against - the
// client checks first so a bad call site disappears here rather than being
// dropped silently in production. Two rules come from that file: nothing a
// student typed is ever sent (the search term is a length and a result count,
// not a string), and every value is capped.
//
// Events land in site_analytics_events through the same-origin API. Failures are
// silent - analytics must never break the student experience.
// ---------------------------------------------------------------------------

export type TelemetryEvent = AnalyticsEventName;

export function analyticsSessionId(): string {
  const key = 'edureach-analytics-session';
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const value = crypto.randomUUID();
    sessionStorage.setItem(key, value);
    return value;
  } catch {
    return `session-${Date.now().toString(36)}`;
  }
}

export function trackEvent(eventName: AnalyticsEventName, payload: { path?: string; metadata?: Record<string, unknown> } = {}) {
  try {
    if (!isAnalyticsEvent(eventName) || !hasAnalyticsConsent()) return;
    const validation = validateAnalyticsMetadata(eventName, payload.metadata || {});
    // `=== false`, not `!`: this project compiles without strictNullChecks, where
    // a negated boolean discriminant does not narrow the union.
    if (validation.ok === false) {
      if (import.meta.env?.DEV) console.warn(`[analytics] ${eventName}: ${validation.reason}`);
      return;
    }
    if (validation.dropped.length && import.meta.env?.DEV) {
      console.warn(`[analytics] ${eventName}: dropped undeclared metadata ${validation.dropped.join(', ')} (see src/lib/analyticsTaxonomy.ts)`);
    }
    void fetch(apiUrl('/api/analytics/event'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        event_name: eventName,
        path: sanitizeAnalyticsPath(payload.path ?? window.location.pathname, window.location.pathname),
        session_id: analyticsSessionId(),
        // The server keeps origin + path only; a referrer can carry a query.
        referrer: sanitizeReferrer(document.referrer || null),
        metadata: validation.value,
      }),
    }).catch(() => undefined);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Admin control-centre API wrappers (calendar, institutions, services,
// account suspension, uploads). All require an admin bearer session and hit
// the same-origin Express API, which performs the role check server-side.
// ---------------------------------------------------------------------------

export type AdminCalendarItem = {
  id: string; title: string; description: string | null;
  due_at?: string | null; starts_at?: string | null; ends_at?: string | null;
  location?: string | null; priority: string; status: string; created_at: string;
};

export async function fetchAdminCalendarItems(type: 'deadline' | 'exam'): Promise<AdminCalendarItem[]> {
  const body = await adminApiFetch<{ items: AdminCalendarItem[] }>(`/api/admin/calendar-items?type=${type}`);
  return body.items || [];
}

export async function createAdminCalendarItem(type: 'deadline' | 'exam', values: Record<string, unknown>): Promise<AdminCalendarItem> {
  const body = await adminApiFetch<{ item: AdminCalendarItem }>(`/api/admin/calendar-items?type=${type}`, { method: 'POST', body: JSON.stringify(values) });
  return body.item;
}

export async function updateAdminCalendarItem(type: 'deadline' | 'exam', id: string, values: Record<string, unknown>): Promise<AdminCalendarItem> {
  const body = await adminApiFetch<{ item: AdminCalendarItem }>(`/api/admin/calendar-items/${encodeURIComponent(id)}?type=${type}`, { method: 'PATCH', body: JSON.stringify(values) });
  return body.item;
}

export async function deleteAdminCalendarItem(type: 'deadline' | 'exam', id: string): Promise<void> {
  await adminApiFetch(`/api/admin/calendar-items/${encodeURIComponent(id)}?type=${type}`, { method: 'DELETE' });
}

export type AdminInstitution = { id: string; school_name: string; acronym: string | null; slug: string | null; state: string | null; institution_type: string | null; website_url: string | null; admission_portal_url: string | null; student_portal_url: string | null; is_verified: boolean; post_utme_available: boolean; post_utme_method: 'cbt'|'handwritten'|null; post_utme_source_url: string|null; post_utme_verified: boolean; created_at?: string; updated_at?: string };

export async function fetchAdminInstitutions(search = ''): Promise<AdminInstitution[]> {
  const query = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const body = await adminApiFetch<{ items: AdminInstitution[] }>(`/api/admin/institutions${query}`);
  return body.items || [];
}

export async function createAdminInstitution(values: Record<string, unknown>): Promise<AdminInstitution> {
  const body = await adminApiFetch<{ item: AdminInstitution }>('/api/admin/institutions', { method: 'POST', body: JSON.stringify(values) });
  return body.item;
}

export async function updateAdminInstitution(id: string, values: Record<string, unknown>): Promise<AdminInstitution> {
  const body = await adminApiFetch<{ item: AdminInstitution }>(`/api/admin/institutions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(values) });
  return body.item;
}

export async function deleteAdminInstitution(id: string): Promise<void> {
  await adminApiFetch(`/api/admin/institutions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function updateAdminService(serviceId: string, values: Record<string, unknown>): Promise<AdminService> {
  const body = await adminApiFetch<{ item: AdminService }>(`/api/admin/services/${encodeURIComponent(serviceId)}`, { method: 'PATCH', body: JSON.stringify(values) });
  return body.item;
}

export type AdminUserActivity = {
  requests: Array<{ id: string; reference_code: string | null; status: string; created_at: string; service_catalog?: { title: string } | null }>;
  attempts: Array<{ id: string; status: string; score: number | null; started_at: string; submitted_at: string | null; cbt_exams?: { title: string } | null }>;
  requestError?: string | null;
  attemptError?: string | null;
};

export async function fetchAdminUserActivity(userId: string): Promise<AdminUserActivity> {
  return await adminApiFetch<AdminUserActivity>(`/api/admin/users/${encodeURIComponent(userId)}/activity`);
}

export async function setUserSuspended(userId: string, suspended: boolean): Promise<void> {
  await adminApiFetch(`/api/admin/users/${encodeURIComponent(userId)}/${suspended ? 'ban' : 'unban'}`, { method: 'POST' });
}

/** Assign one of the four application roles. Requires `user.manage_roles`. */
export async function updateAdminUserRole(userId: string, role: string): Promise<{ id: string; role: string }> {
  const body = await adminApiFetch<{ user: { id: string; role: string } }>(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
  return body.user;
}

/** Permanently delete an auth account and its cascaded profile. Super-admin only. */
export async function deleteAdminUser(userId: string): Promise<void> {
  await adminApiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

export async function uploadAdminImage(dataUrl: string): Promise<{ url: string; path: string; bytes: number }> {
  return await adminApiFetch<{ url: string; path: string; bytes: number }>('/api/admin/uploads', {
    method: 'POST',
    body: JSON.stringify({ dataUrl }),
  });
}

export type AdminPdfDocument = {
  id: string;
  title: string;
  original_filename: string;
  file_bytes: number;
  storage_path: string;
  destination: 'inbox'|'past_questions'|'admission_guides'|'scholarships'|'news_attachments'|'school_resources'|'other';
  exam_body: 'JAMB'|'WAEC'|'NECO'|'POST-UTME'|null;
  institution_id: string | null;
  subject: string | null;
  course: string | null;
  paper_year: number | null;
  description: string | null;
  source_name: string | null;
  source_url: string | null;
  source_verified: boolean;
  news_article_id: string | null;
  opportunity_id: string | null;
  status: 'inbox'|'routed'|'rejected';
  routed_resource_id: string | null;
  created_at: string;
};

export async function uploadAdminPdf(input: { file: File; filename: string; title: string; description?: string }): Promise<AdminPdfDocument> {
  const sign = await adminApiFetch<{ bucket: string; path: string; token: string; maxBytes: number }>('/api/admin/direct-uploads/pdf/sign', {
    method: 'POST', body: JSON.stringify({ filename: input.filename }),
  });
  if (input.file.size > sign.maxBytes) throw new Error('PDF files must be 10 MB or smaller.');
  const { error: uploadError } = await supabase.storage.from(sign.bucket).uploadToSignedUrl(sign.path, sign.token, input.file);
  if (uploadError) throw new Error(userFacingError(uploadError, 'Unable to upload this PDF.'));
  const body = await adminApiFetch<{ item: AdminPdfDocument }>('/api/admin/direct-uploads/pdf/finalize', {
    method: 'POST',
    body: JSON.stringify({ path: sign.path, filename: input.filename, title: input.title, description: input.description }),
  });
  return body.item;
}

export async function fetchAdminPdfBank(): Promise<AdminPdfDocument[]> {
  const body = await adminApiFetch<{ items: AdminPdfDocument[] }>('/api/admin/pdf-bank');
  return body.items || [];
}

export async function routeAdminPdf(id: string, values: Record<string, unknown>): Promise<AdminPdfDocument> {
  const body = await adminApiFetch<{ item: AdminPdfDocument }>(`/api/admin/pdf-bank/${encodeURIComponent(id)}/route`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
  return body.item;
}

// --- Past-question imports ------------------------------------------------
// The admin console reads these through the staff API; the tables and the
// storage bucket are not reachable with the publishable key.

export type AdminQuestionImport = {
  id: string;
  exam_id: string;
  exam_body: string;
  subject: string;
  paper_year: number | null;
  source_name: string | null;
  source_url: string | null;
  source_verified: boolean;
  original_filename: string;
  mime_type: string;
  file_bytes: number;
  status: 'queued' | 'processing' | 'extracted' | 'failed' | 'completed' | 'archived';
  attempts: number;
  extraction_error: string | null;
  extraction_warnings: string[];
  extraction_diagnostics: {
    pagesInspected?: number | null;
    ocrPages?: number[];
    pageDiagnostics?: Array<{ page: number; classification: string; ocrProcessed: boolean; confidence: number | null; detectedMarkers: number; extractedQuestions: number; warnings: string[] }>;
    reconciliation?: {
      candidatesExtracted?: number;
      questionMarkersDetected?: number;
      incomplete?: number;
      structurallyComplete?: number;
      missingOptions?: number;
      unresolvedMarkers?: number;
      unresolvedPages?: number[];
      missingQuestionNumbers?: number[];
      duplicateCandidates?: number;
      [key: string]: unknown;
    } | null;
  };
  item_count: number;
  approved_count: number;
  imported_count: number;
  duplicate_count: number;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type QuestionSourceRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
  coordinateSpace: 'normalized_page';
  confidence: number | null;
  origin: 'ocr' | 'administrator';
  altText?: string;
  caption?: string | null;
};

export type AdminQuestionImportItem = {
  id: string;
  source_index: number;
  source_question_number: string | null;
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  option_e: string | null;
  correct_option: 'A' | 'B' | 'C' | 'D' | 'E' | null;
  explanation: string | null;
  passage: string | null;
  topic: string | null;
  raw_text: string | null;
  paper_instruction: string | null;
  section_heading: string | null;
  section_instruction: string | null;
  question_instruction: string | null;
  shared_passage: string | null;
  question_type: 'mcq' | 'numerical' | 'short_answer' | 'theory' | 'comprehension';
  marks: number | null;
  answer_provenance: 'OFFICIAL_KEY' | 'AI_GENERATED' | 'HUMAN_VERIFIED' | 'UNVERIFIED';
  answer_verification_status: 'verified' | 'needs_review' | 'conflicting' | 'unanswered' | 'unsupported_type';
  verification_notes: string | null;
  source_page: number | null;
  source_region: QuestionSourceRegion | null;
  diagram_regions: QuestionSourceRegion[];
  original_ocr_extraction: Record<string, unknown>;
  corrected_question_text: string | null;
  correction_history: Array<Record<string, unknown>>;
  is_manual_transcription: boolean;
  question_verification_status: 'ocr_extracted' | 'needs_correction' | 'manual_transcription_pending' | 'human_verified' | 'approved_for_publication';
  question_verified_by: string | null;
  question_verified_at: string | null;
  answer_verified_by: string | null;
  answer_verified_at: string | null;
  extraction_diagnostics: { visualReference?: boolean; extractionWarnings?: string[]; ocrConfidence?: number | null; ocrUsed?: boolean; originalOcrExtraction?: Record<string, unknown> };
  review_status: 'pending' | 'approved' | 'rejected' | 'imported';
  issues: string[];
  duplicate_of: string | null;
  question_id: string | null;
  updated_at: string;
};

export type AdminQuestionImportDetail = {
  item: AdminQuestionImport;
  items: AdminQuestionImportItem[];
  summary: { pending: number; approved: number; rejected: number; imported: number };
};


export type PublicPdfDocument = {
  id: string;
  title: string;
  description: string | null;
  source_name: string | null;
  source_url: string | null;
  destination: AdminPdfDocument['destination'];
  institution_id: string | null;
  news_article_id: string | null;
  opportunity_id: string | null;
  subject: string | null;
  course: string | null;
  paper_year: number | null;
  href: string | null;
  created_at: string;
};

export async function fetchPublicPdfDocuments(filter: {
  destination: 'admission_guides'|'scholarships'|'news_attachments'|'school_resources';
  institutionId?: string;
  opportunityId?: string;
  newsArticleId?: string;
}): Promise<PublicPdfDocument[]> {
  const params = new URLSearchParams({ destination: filter.destination });
  if (filter.institutionId) params.set('institution_id', filter.institutionId);
  if (filter.opportunityId) params.set('opportunity_id', filter.opportunityId);
  if (filter.newsArticleId) params.set('news_article_id', filter.newsArticleId);
  const body = await jsonFetch<{ items: PublicPdfDocument[] }>(`/api/public/documents?${params.toString()}`);
  return body.items || [];
}

export type PostUtmeInstitution = {
  id: string;
  school_name: string;
  acronym: string | null;
  state: string | null;
  post_utme_method: 'cbt' | 'handwritten';
  post_utme_source_url: string;
};

export async function fetchPostUtmeInstitutions(): Promise<PostUtmeInstitution[]> {
  if (!isSupabaseConfigured) return [];
  const { data, error } = await supabase
    .from('institutions')
    .select('id,school_name,acronym,state,post_utme_method,post_utme_source_url')
    .eq('post_utme_available', true)
    .eq('post_utme_verified', true)
    .not('post_utme_method', 'is', null)
    .not('post_utme_source_url', 'is', null)
    .order('school_name');
  if (error) throw new Error(userFacingError(error));
  return (data || []) as PostUtmeInstitution[];
}

// ---------------------------------------------------------------------------
// Admin CBT exam management (duration/default settings, active state, delete).
// Question management lives on the exam detail endpoints above.
// ---------------------------------------------------------------------------

export type AdminCbtExam = {
  id: string;
  title: string;
  exam_body: string;
  subject: string;
  description: string | null;
  duration_minutes: number;
  calculator_allowed: boolean;
  is_active: boolean;
  format_status: 'verified' | 'partially_verified' | 'unverified';
  official_guidance_url: string | null;
  format_notes: string | null;
  guidance_year: number | null;
  institution_id?: string | null;
  created_at?: string;
};

export async function fetchAdminCbtExams(): Promise<AdminCbtExam[]> {
  const body = await adminApiFetch<{ items: AdminCbtExam[] }>('/api/admin/cbt/exams');
  return body.items || [];
}

export async function updateAdminCbtExam(examId: string, values: Partial<Omit<AdminCbtExam, 'id' | 'created_at'>>): Promise<AdminCbtExam> {
  const body = await adminApiFetch<{ item: AdminCbtExam }>(`/api/admin/cbt/exams/${encodeURIComponent(examId)}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
  return body.item;
}

export async function deleteAdminCbtExam(examId: string): Promise<void> {
  await adminApiFetch(`/api/admin/cbt/exams/${encodeURIComponent(examId)}`, { method: 'DELETE' });
}

/* ------------------------------------------------------------------ *
 * PQR-1 - the past-question resource library.
 *
 * The library is authoritative on the server. The client never invents a
 * resource, and it distinguishes three states: a paper is available, a paper
 * exists on an official site (external), or nothing has been published yet.
 * ------------------------------------------------------------------ */

export type PastQuestionResource = {
  id: string;
  examBody: string;
  institutionId: string | null;
  subject: string | null;
  course: string | null;
  year: number | null;
  title: string;
  description: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  state: 'available' | 'external' | 'unavailable';
  access: 'view' | 'download';
  href: string | null;
  verifiedAt: string | null;
};

export type PastQuestionLibrary = {
  items: PastQuestionResource[];
  coverage: Array<{ exam_body: string; subjects: number; papers: number; institutions: number; latest_year: number | null }>;
  configured: boolean;
  state: 'available' | 'not-published' | 'not-configured';
};

export async function fetchPastQuestionResources(filter: { exam?: string; subject?: string; institution?: string } = {}): Promise<PastQuestionLibrary> {
  const params = new URLSearchParams();
  if (filter.exam) params.set('exam', filter.exam);
  if (filter.subject) params.set('subject', filter.subject);
  if (filter.institution) params.set('institution', filter.institution);
  const query = params.toString();
  // A library that cannot answer must say so; an empty list would read as
  // "no papers exist", which is a different and misleading statement.
  return await jsonFetch<PastQuestionLibrary>(`/api/past-questions/resources${query ? `?${query}` : ''}`);
}

/* ------------------------------------------------------------------ *
 * CBT-2 - configured sessions (practice and mock)
 *
 * The student configures; the server validates against the real question bank
 * and freezes the paper. These calls do not fall back to a local
 * question set when the backend is unreachable: a paper the server has not
 * authorised cannot be scored, so the UI must say the session is unavailable
 * rather than show questions it cannot grade.
 * ------------------------------------------------------------------ */

export type CbtQuestionFigure = { url: string; altText: string; caption: string | null };
export async function fetchCbtQuestionFigure(url: string): Promise<Blob> {
  if (typeof url !== 'string' || !url.startsWith('/api/cbt/attempts/')) throw new EduReachError('Invalid question figure URL.', 'server');
  const response = await fetch(url, { headers: await authHeaders(), credentials: 'same-origin' });
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.ok || contentType !== 'image/png') throw new EduReachError('Question figure could not be loaded.', 'server', response.status);
  const blob = await response.blob();
  if (blob.size <= 0 || blob.size > 8 * 1024 * 1024 || blob.type !== 'image/png') throw new EduReachError('Question figure could not be loaded.', 'server');
  return blob;
}
export type CbtQuestionPayload = {
  position: number;
  subject: string;
  id: string;
  text: string;
  options: string[];
  /** Shared passage is repeated by reference in the frozen question rows. */
  sharedPassage?: string | null;
  figures?: CbtQuestionFigure[];
};

export type CbtAttemptPayload = {
  id: string;
  examId: string;
  status: 'in_progress' | 'submitted' | 'expired' | 'cancelled';
  startedAt: string;
  expiresAt: string | null;
  mode: 'practice' | 'mock';
  durationMinutes: number | null;
  calculatorAllowed: boolean;
  programme: string | null;
  subjects: string[];
  plan: Array<{ subject: string; questions: number; first: number; last: number }>;
  totalQuestions: number;
  questionIndex: number;
  savedAnswers: Record<string, number>;
  exam: { id: string; title: string; examBody: string; subject: string };
};

export type CbtExamSummary = {
  id: string;
  title: string;
  exam_body: string;
  subject: string;
  description: string | null;
  duration_minutes: number | null;
  institution_id?: string | null;
  question_count?: number;
  subject_count?: number;
  subjects?: Array<{ subject: string; questionCount: number }>;
};

export type CbtBankSubject = { subject: string; questionCount: number };

export type CbtBankPayload = {
  exam: { id: string; title: string; examBody: string; subject: string; description: string | null; defaultDurationMinutes: number | null; calculatorAllowed: boolean; formatStatus?: 'verified' | 'partially_verified' | 'unverified'; officialGuidanceUrl?: string | null; formatNotes?: string | null; guidanceYear?: number | null };
  subjects: CbtBankSubject[];
  totalQuestions: number;
  limits: { minQuestions: number; maxQuestions: number; minMinutes: number; maxMinutes: number; maxSubjects: number } | null;
  /** Editorial state of every question in the bank, including rejected ones. */
  review?: { approved: number; needsReview: number; rejected: number; total: number };
  /** The bank's own mock paper, when it has a fixed size and subject split. */
  mock?: {
    questionCount: number | null;
    subjectQuota: Record<string, number> | null;
    durationMinutes: number | null;
  };
  /** Server-owned session rules (single source with start_cbt_attempt_configured). */
  rules?: {
    compulsorySubjects: string[];
    compulsoryMissing?: boolean;
    minSubjects: number;
    maxSubjects: number;
  };
};

export type CbtHistoryItem = {
  id: string;
  examId: string;
  examTitle: string;
  examBody: string;
  mode: 'practice' | 'mock';
  programme: string | null;
  status: 'in_progress' | 'submitted' | 'expired' | 'cancelled';
  score: number | null;
  correctAnswers: number | null;
  totalQuestions: number;
  durationMinutes: number | null;
  subjects: string[];
  startedAt: string;
  expiresAt: string | null;
  submittedAt: string | null;
  answered: number | null;
  resumable: boolean;
};

export type CbtResultQuestion = {
  id: string;
  position: number;
  subject?: string | null;
  question_text?: string;
  option_a?: string;
  option_b?: string;
  option_c?: string;
  option_d?: string;
  shared_passage?: string | null;
  diagram_regions?: unknown;
  correct_option?: string | null;
  explanation?: string | null;
  answer_verified?: boolean;
  marks?: number | null;
  marks_awarded?: number | null;
};

export type CbtResultAnswer = {
  question_id: string;
  selected_option?: string | null;
  is_correct?: boolean | null;
};

export type CbtResultPayload = {
  attempt: {
    id: string;
    exam_id?: string;
    score?: number | string | null;
    correct_answers?: number | string | null;
    total_questions?: number | string | null;
    submitted_at?: string | null;
    started_at?: string | null;
    mode?: string;
    duration_minutes?: number | null;
    subjects?: string[];
    reviewMarks?: Record<string, true>;
  };
  exam?: {
    id?: string;
    title?: string | null;
    exam_body?: string | null;
    subject?: string | null;
    duration_minutes?: number | null;
  } | null;
  answers?: CbtResultAnswer[];
  questions?: CbtResultQuestion[];
  subjects?: string[];
  plan?: Array<{ subject: string; questions: number; first?: number; last?: number }>;
  breakdown?: Array<{ question: number; subject?: string; selected: number | null; correct: number | null; explanation?: string | null; isCorrect?: boolean }>;
  /** True when the secure verified-key review RPC is unavailable; score remains server-sourced. */
  reviewUnavailable?: boolean;
  /** Guest submissions store the score alongside the attempt. */
  score?: number;
  correctAnswers?: number;
  totalQuestions?: number;
};

export type CbtSubjectCatalogEntry = {
  subject_name: string;
  subject_group: 'Science' | 'Arts' | 'Commercial' | 'Technical & Vocational';
};

export async function fetchCbtSubjectCatalog(examBody: string): Promise<CbtSubjectCatalogEntry[]> {
  if (!isSupabaseConfigured) return [];
  const key = String(examBody || '').trim().toUpperCase().replace(/_/g, '-');
  const body = key.includes('POST') ? 'POST-UTME' : key;
  const { data, error } = await supabase
    .from('cbt_subject_catalog')
    .select('subject_name, subject_group')
    .eq('exam_body', body)
    .eq('active', true)
    .order('subject_group')
    .order('subject_name');
  if (error) throw error;
  return (data || []) as CbtSubjectCatalogEntry[];
}

export type CbtStartPaper = {
  attempt: CbtAttemptPayload;
  questions: CbtQuestionPayload[];
  serverTime: string;
  protocol: CbtSessionProtocol;
};
export type CbtConfiguredStart = {
  id: string;
  startedAt: string;
  expiresAt: string;
  totalQuestions: number;
  mode: 'practice' | 'mock';
  durationMinutes: number;
  subjects: string[];
  plan: Array<{ subject: string; questions: number; first: number; last: number }>;
  resumed: boolean;
  /** The frozen paper, when the server could embed it: render without a network wait. */
  paper?: CbtStartPaper;
};

export async function fetchCbtBank(examId: string): Promise<CbtBankPayload> {
  // Anonymous callers still get public banks. A signed-in candidate supplies
  // their session so the server can check any restricted assignment in SQL.
  return jsonFetch<CbtBankPayload>(`/api/cbt/exams/${encodeURIComponent(examId)}/subjects`, { headers: await authHeaders() });
}

export async function fetchCbtExamsWithAvailability(): Promise<CbtExamSummary[]> {
  const body = await jsonFetch<{ items: CbtExamSummary[] }>('/api/cbt/exams');
  return body.items || [];
}

export async function startConfiguredCbt(payload: {
  examId: string;
  mode: 'practice' | 'mock';
  subjects: string[];
  questionCount?: number | null;
  durationMinutes?: number | null;
  programme?: string | null;
}): Promise<CbtConfiguredStart> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to start this practice session.');
  const body = await jsonFetch<{ attempt: CbtConfiguredStart; paper?: CbtStartPaper }>(`/api/cbt/exams/${encodeURIComponent(payload.examId)}/attempts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      mode: payload.mode,
      subjects: payload.subjects,
      questionCount: payload.questionCount ?? null,
      durationMinutes: payload.durationMinutes ?? null,
      programme: payload.programme ?? null,
    }),
  });
  return { ...body.attempt, paper: body.paper };
}

export type CbtSessionProtocol = { version: 1 } | { version: 2; scope: 'local-rehearsal' | 'multi-device' };
export class CbtProtocolUnavailableError extends EduReachError {
  constructor() { super('The CBT protocol is unavailable. Please retry.', 'server'); }
}
export async function fetchCbtAttemptPaper(attemptId: string): Promise<{ attempt: CbtAttemptPayload; questions: CbtQuestionPayload[]; serverTime: string; protocol: CbtSessionProtocol }> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to continue this session.');
  const body = await jsonFetch<{ attempt: CbtAttemptPayload; questions: CbtQuestionPayload[]; serverTime?: string; protocol?: unknown }>(
    `/api/cbt/attempts/${encodeURIComponent(attemptId)}/paper`,
    { headers },
  );
  const protocol = body.protocol;
  if (!protocol || typeof protocol !== 'object' || Array.isArray(protocol)) throw new CbtProtocolUnavailableError();
  const value = protocol as Record<string, unknown>;
  if (!((value.version === 1 && Object.keys(value).length === 1) ||
        (value.version === 2 && ['local-rehearsal', 'multi-device'].includes(String(value.scope)) && Object.keys(value).length === 2))) {
    throw new CbtProtocolUnavailableError();
  }
  return { ...body, protocol: value as CbtSessionProtocol, serverTime: body.serverTime || new Date().toISOString() };
}

/** Versioned transport is enabled only by the explicit server-side rollout mode. */
export type CbtV2Snapshot = { protocol: 2; revision: number; answers: Record<string, number>; reviewMarks?: Record<string, true>; status: string; questionIds: string[]; expiresAt?: string | null; serverTime?: string };
export type CbtV2Outcome = { protocol: 2; outcome: 'accepted' | 'replayed' | 'conflict' | 'expired' | 'closed' | 'session_revoked' | 'submitted' | 'already_submitted'; revision?: number; acceptedRevision?: number; answers?: Record<string, number>; status?: string; result?: Record<string, unknown> };

function validCbtV2Outcome(value: unknown, kind: 'answer' | 'finalize'): value is CbtV2Outcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (row.protocol !== 2 || typeof row.outcome !== 'string') return false;
  if (row.outcome === 'session_revoked') return row.code === 'CBT_SESSION_REVOKED';
  if (row.outcome === 'expired' || row.outcome === 'closed') return true;
  if (row.outcome === 'conflict') return validCbtV2Revision(row.revision) && validCbtV2Draft(row.answers) && row.status === 'in_progress';
  if (kind === 'answer' && (row.outcome === 'accepted' || row.outcome === 'replayed')) {
    return validCbtV2Revision(row.revision) && validCbtV2Revision(row.acceptedRevision) && validCbtV2Draft(row.answers) && typeof row.status === 'string';
  }
  if (kind === 'finalize' && ['submitted', 'replayed', 'already_submitted'].includes(row.outcome)) {
    return validCbtV2Revision(row.revision) && !!row.result && typeof row.result === 'object' && !Array.isArray(row.result);
  }
  return false;
}
async function cbtV2Headers(): Promise<Record<string, string>> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new EduReachError('Please sign in to continue this session.', 'auth', 401);
  return headers;
}
export async function fetchCbtV2State(attemptId: string): Promise<CbtV2Snapshot> {
  const data = await jsonFetch<unknown>(`/api/cbt/v2/attempts/${encodeURIComponent(attemptId)}/state`, { headers: await cbtV2Headers() });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new EduReachError('The server returned an invalid CBT state.', 'server');
  const row = data as Record<string, unknown>;
  const paper = row.questionIds;
  const reviewMarks = row.reviewMarks === undefined ? {} : row.reviewMarks;
  if (row.protocol !== 2 || !validCbtV2Revision(row.revision) || !validCbtV2Draft(row.answers) || typeof row.status !== 'string' ||
      !reviewMarks || typeof reviewMarks !== 'object' || Array.isArray(reviewMarks) ||
      Object.entries(reviewMarks).some(([position, marked]) => !/^[1-9][0-9]*$/.test(position) || !validCbtV2Revision(Number(position)) || Number(position) > (Array.isArray(paper) ? paper.length : 0) || marked !== true) ||
      !validCbtV2QuestionIds(paper) || Object.keys(row.answers).some(position => Number(position) > paper.length) ||
      (row.expiresAt !== undefined && row.expiresAt !== null && (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)))) ||
      (row.serverTime !== undefined && (typeof row.serverTime !== 'string' || !Number.isFinite(Date.parse(row.serverTime))))) {
    throw new EduReachError('The server returned an invalid CBT state.', 'server');
  }
  return row as CbtV2Snapshot;
}
export type CbtV2WritingSession = {
  protocol: 2;
  outcome: 'created' | 'taken_over' | 'resumed' | 'takeover_required' | 'revoked' | 'expired';
  sessionId?: string;
  generation?: number;
  revision: number;
  answers: Record<string, number>;
  status: 'in_progress';
};
function validCbtV2WritingSession(value: unknown): value is CbtV2WritingSession {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (row.protocol !== 2 || typeof row.outcome !== 'string' || !['created', 'taken_over', 'resumed', 'takeover_required', 'revoked', 'expired'].includes(row.outcome) ||
      !validCbtV2Revision(row.revision) || !validCbtV2Draft(row.answers) || row.status !== 'in_progress') return false;
  return !['created', 'taken_over', 'resumed', 'revoked'].includes(row.outcome) ||
    (typeof row.sessionId === 'string' && CBT_UUID.test(row.sessionId) && validCbtV2Revision(row.generation) && row.generation > 0);
}
/** Request keys must be stored before sending and reused after uncertain responses. */
export async function openCbtV2WritingSession(attemptId: string, requestKey: string, takeover: boolean): Promise<CbtV2WritingSession> {
  const data = await jsonFetch<unknown>(`/api/cbt/v2/attempts/${encodeURIComponent(attemptId)}/session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...await cbtV2Headers() },
    body: JSON.stringify({ protocol: 2, requestKey, takeover }),
  }, body => validCbtV2WritingSession(body) && ['takeover_required', 'revoked', 'expired'].includes(body.outcome));
  if (!validCbtV2WritingSession(data)) throw new EduReachError('The server returned an invalid CBT writing session.', 'server');
  return data;
}
export async function sendCbtV2ReviewMark(attemptId: string, operation: { expectedRevision: number; operationKey: string; questionId: string; marked: boolean; sessionId: string; sessionGeneration: number }): Promise<{ protocol: 2; outcome: 'accepted' | 'replayed' | 'conflict' | 'expired' | 'closed'; revision: number; status: string; reviewMarks: Record<string, true> }> {
  const data = await jsonFetch<unknown>(`/api/cbt/v2/attempts/${encodeURIComponent(attemptId)}/review`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...await cbtV2Headers() },
    body: JSON.stringify({ protocol: 2, ...operation }),
  }, body => Boolean(body && typeof body === 'object' && ['conflict', 'expired', 'closed'].includes(String((body as Record<string, unknown>).outcome))));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new EduReachError('The server returned an invalid review response.', 'server');
  const row = data as Record<string, unknown>;
  const marks = row.reviewMarks;
  if (row.protocol !== 2 || !['accepted', 'replayed', 'conflict', 'expired', 'closed'].includes(String(row.outcome)) ||
      !validCbtV2Revision(row.revision) || typeof row.status !== 'string' || !marks || typeof marks !== 'object' || Array.isArray(marks) ||
      Object.entries(marks).some(([position, value]) => !/^[1-9][0-9]*$/.test(position) || value !== true)) {
    throw new EduReachError('The server returned an invalid review response.', 'server');
  }
  return row as { protocol: 2; outcome: 'accepted' | 'replayed' | 'conflict' | 'expired' | 'closed'; revision: number; status: string; reviewMarks: Record<string, true> };
}

export async function sendCbtV2Operation(attemptId: string, kind: 'answer' | 'finalize', operation: { expectedRevision: number; operationKey: string; questionId?: string; selected?: number | null; sessionId: string; sessionGeneration: number }): Promise<CbtV2Outcome> {
  const data = await jsonFetch<unknown>(`/api/cbt/v2/attempts/${encodeURIComponent(attemptId)}/${kind}`, {
    method: kind === 'answer' ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json', ...await cbtV2Headers() },
    body: JSON.stringify({ protocol: 2, ...operation }),
  }, body => validCbtV2Outcome(body, kind) && ['conflict', 'expired', 'closed', 'session_revoked'].includes((body as CbtV2Outcome).outcome));
  if (!validCbtV2Outcome(data, kind)) throw new EduReachError('The server returned an invalid CBT response.', 'server');
  return data;
}

export type CbtDraftSaveAck = {
  saved?: boolean;
  serverTime?: string;
  /** The cleaned draft the server stored: the reconciliation base. */
  answers?: Record<number, number>;
  questionIndex?: number;
  expiresAt?: string | null;
};

/**
 * The server clock, for resynchronising the countdown offset when a page
 * resumes. Never throws: an unreachable server leaves the current offset in
 * place rather than disturbing the deadline.
 */
export async function fetchServerClock(): Promise<string | null> {
  try {
    const body = await jsonFetch<{ time?: string }>('/api/health');
    return typeof body?.time === 'string' ? body.time : null;
  } catch {
    return null;
  }
}

export async function saveConfiguredCbtDraft(attemptId: string, answers: Record<number, number>, questionIndex?: number): Promise<CbtDraftSaveAck> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new EduReachError('Please sign in to save this session.', 'auth', 401);
  const body = await jsonFetch<CbtDraftSaveAck>(`/api/cbt/attempts/${encodeURIComponent(attemptId)}/draft`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ answers, questionIndex }),
  });
  return body ?? {};
}

export async function submitConfiguredCbt(attemptId: string, answers: Record<number, number>): Promise<CbtSubmitResponse> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to submit this session.');
  const body = await jsonFetch<{
    attemptId: string;
    score: number | null;
    correctAnswers: number | null;
    totalQuestions: number;
    breakdown: Array<{ question: number; subject?: string; selected: number | null; correct: number; explanation?: string }>;
  }>(`/api/cbt/attempts/${encodeURIComponent(attemptId)}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ answers }),
  });
  try {
    // Keep the legacy response fields for the score-detail reconciliation path,
    // and also persist the result payload shape consumed by CbtResultsPage.
    // Without `attempt`, guest/local fallback results silently rendered as 0/0.
    localStorage.setItem(localStorageKey(`cbt-result-${body.attemptId}`), JSON.stringify({
      ...body,
      attempt: {
        id: body.attemptId,
        score: body.score,
        correct_answers: body.correctAnswers,
        total_questions: body.totalQuestions,
        submitted_at: new Date().toISOString(),
      },
    }));
    localStorage.setItem(localStorageKey('last-cbt-attempt'), body.attemptId);
  } catch {
    // localStorage may be disabled
  }
  return { ...body, result: { correctAnswers: body.correctAnswers, totalQuestions: body.totalQuestions } };
}

export async function abandonConfiguredCbt(attemptId: string): Promise<void> {
  const headers = await authHeaders();
  if (!headers.Authorization) return;
  await jsonFetch(`/api/cbt/attempts/${encodeURIComponent(attemptId)}/abandon`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({}),
  });
  try {
    localStorage.removeItem(localStorageKey('last-cbt-attempt'));
  } catch {
    // localStorage may be disabled
  }
}

export async function deleteCbtAttempt(attemptId: string): Promise<void> {
  const removeLocalResult = () => {
    try {
      localStorage.removeItem(localStorageKey(`cbt-result-${attemptId}`));
      if (localStorage.getItem(localStorageKey('last-cbt-attempt')) === attemptId) {
        localStorage.removeItem(localStorageKey('last-cbt-attempt'));
      }
    } catch {
      // localStorage may be disabled
    }
  };

  // Guest and local-preview scorecards are browser-owned, not server attempts.
  if (attemptId.startsWith('guest-cbt-') || attemptId.startsWith('local-cbt-') || !isSupabaseConfigured) {
    removeLocalResult();
    return;
  }

  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Please sign in to manage your CBT history.');
  await jsonFetch(`/api/cbt/attempts/${encodeURIComponent(attemptId)}`, { method: 'DELETE', headers });
  removeLocalResult();
}

export async function fetchCbtHistory(limit = 25): Promise<CbtHistoryItem[]> {
  const headers = await authHeaders();
  if (!headers.Authorization) return [];
  const body = await jsonFetch<{ items: CbtHistoryItem[] }>(`/api/cbt/attempts?limit=${limit}`, { headers });
  return body.items || [];
}

/** Which course/programme combinations the governed catalogue can produce. */
export type { JambCourse } from '../data/examPreparation';

// ---- Site content (branding, footer, contact, policy pages) ----------------
//
// The public read (`/api/site-content`) goes through the same-origin API rather
// than PostgREST so the payload is one validated object, and so the footer has
// one fallback path when the API is down (see src/lib/siteContent.ts).

export type AdminSitePage = {
  slug: string; title: string; summary: string; body: string;
  status: 'draft' | 'published'; reviewState: 'pending' | 'approved';
  revision: number; updatedAt: string | null; publishedAt: string | null;
};

export type AdminSiteRevision = {
  id: string; revision: number; title: string; summary: string; body: string;
  status: 'draft' | 'published'; reviewState: 'pending' | 'approved'; editedAt: string;
};

export async function fetchAdminSiteContent(): Promise<{ settings: Record<string, unknown>; pages: AdminSitePage[] }> {
  return await adminApiFetch<{ settings: Record<string, unknown>; pages: AdminSitePage[] }>('/api/admin/site-content');
}

export async function saveAdminSiteSettings(key: string, value: Record<string, unknown>): Promise<Record<string, unknown>> {
  const body = await adminApiFetch<{ value: Record<string, unknown> }>(
    `/api/admin/site-content/settings/${encodeURIComponent(key)}`,
    { method: 'PUT', body: JSON.stringify(value) },
  );
  return body.value;
}

export async function saveAdminSitePage(slug: string, input: Partial<AdminSitePage>): Promise<AdminSitePage> {
  const body = await adminApiFetch<{ page: AdminSitePage }>(
    `/api/admin/site-content/pages/${encodeURIComponent(slug)}`,
    { method: 'PUT', body: JSON.stringify(input) },
  );
  return body.page;
}

export async function fetchAdminSiteRevisions(slug: string): Promise<AdminSiteRevision[]> {
  const body = await adminApiFetch<{ items: AdminSiteRevision[] }>(
    `/api/admin/site-content/pages/${encodeURIComponent(slug)}/revisions`,
  );
  return body.items || [];
}

export async function restoreAdminSiteRevision(slug: string, revision: number): Promise<AdminSitePage> {
  const body = await adminApiFetch<{ page: AdminSitePage }>(
    `/api/admin/site-content/pages/${encodeURIComponent(slug)}/restore/${revision}`,
    { method: 'POST' },
  );
  return body.page;
}

// --- Restricted bank administration ---------------------------------------
// The server re-authorizes every call with the caller's own token, and the
// database re-checks bank-management authority. These helpers never decide
// access; they only shape requests.

export type AdminBank = {
  exam_id: string;
  title: string;
  exam_body: string;
  subject: string;
  is_active: boolean;
  visibility: 'public' | 'restricted' | null;
  correction_release_at: string | null;
  released: boolean;
  classified_at: string | null;
  classified_by: string | null;
  question_count: number;
  approved_question_count: number;
  attempt_count: number;
  assigned_count: number;
  revoked_count: number;
};

export type AdminBankSummary = {
  total: number;
  unclassified: number;
  public: number;
  restricted: number;
  embargoed: number;
};

export type AdminBankCandidate = {
  user_id: string;
  full_name: string | null;
  status: 'active' | 'revoked';
  assigned_at: string;
  revoked_at: string | null;
  assigned_by: string | null;
  revoked_by: string | null;
};

export type AdminBankHistoryEntry = {
  id: string;
  action: string;
  actor: string | null;
  created_at: string;
  metadata: Record<string, unknown> | null;
};

export type AdminBankCandidateLookup = { id: string; full_name: string; matric_number: string | null; school: string };

export async function fetchAdminBanks(): Promise<{ items: AdminBank[]; summary: AdminBankSummary }> {
  return adminApiFetch<{ items: AdminBank[]; summary: AdminBankSummary }>('/api/admin/cbt/banks');
}

export async function fetchAdminBankCandidates(examId: string): Promise<AdminBankCandidate[]> {
  const body = await adminApiFetch<{ items: AdminBankCandidate[] }>(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/candidates`);
  return body.items || [];
}

export async function fetchAdminBankHistory(examId: string): Promise<AdminBankHistoryEntry[]> {
  const body = await adminApiFetch<{ items: AdminBankHistoryEntry[] }>(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/history`);
  return body.items || [];
}

export async function searchAdminBankCandidates(search: string): Promise<AdminBankCandidateLookup[]> {
  const body = await adminApiFetch<{ items: AdminBankCandidateLookup[] }>(`/api/admin/cbt/bank-candidates?search=${encodeURIComponent(search.trim())}`);
  return body.items || [];
}

export async function classifyAdminBank(examId: string, visibility: 'public' | 'restricted', releaseAt: string | null): Promise<void> {
  await adminApiFetch(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/classification`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility, releaseAt }),
  });
}

export async function setAdminBankRelease(examId: string, releaseAt: string): Promise<void> {
  await adminApiFetch(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/release`, {
    method: 'PATCH',
    body: JSON.stringify({ releaseAt }),
  });
}

export async function assignAdminBankCandidate(examId: string, candidateId: string): Promise<void> {
  await adminApiFetch(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/candidates`, {
    method: 'POST',
    body: JSON.stringify({ candidateId }),
  });
}

export async function revokeAdminBankCandidate(examId: string, candidateId: string): Promise<void> {
  await adminApiFetch(`/api/admin/cbt/banks/${encodeURIComponent(examId)}/candidates/${encodeURIComponent(candidateId)}`, { method: 'DELETE' });
}

// ------------------------------------------------------- institution intelligence
//
// Three audiences share one server module, and this section mirrors that:
//
//   * a visitor reads `GET /api/institutions/:id/intelligence`, which only ever
//     contains verified AND published rows;
//   * an administrator reads the review queue and edits every record, verified
//     or not, through structured section forms — nothing is hidden from the
//     editor just because it is not fit for the public page;
//   * a signed-in student reads and writes their own admission goal.
//
// Every admin helper is authorised on the server (the client check is a
// convenience, never the gate) and every response is uncached.

export type InstitutionVerificationStatus =
  | 'unresearched'
  | 'discovered'
  | 'in_review'
  | 'verified'
  | 'disputed'
  | 'outdated'
  | 'unpublished_by_institution';

export type InstitutionPublicationStatus = 'draft' | 'in_review' | 'published' | 'archived';

/** The five settable profile sections. The rest of the ten UI sections are lists. */
export type InstitutionProfileSection = 'identity' | 'history' | 'portals' | 'images' | 'verification';

export type InstitutionReviewCheckState = 'ok' | 'review' | 'missing';

/** One restrained indicator: ✓ / ⚠ Review / ⚠ Missing, with a sentence of detail. */
export interface InstitutionReviewCheck {
  key: string;
  label: string;
  state: InstitutionReviewCheckState;
  detail: string;
}

export interface InstitutionEvidenceRow {
  id: string;
  institution_id: string;
  entity_type: string;
  entity_id: string | null;
  field_key: string;
  claimed_value: unknown;
  source_url: string | null;
  applicable_session: string | null;
  verification_status: Exclude<InstitutionVerificationStatus, 'unresearched'>;
  checked_at: string | null;
  review_note: string | null;
  created_at: string;
}

/** The same rule the evidence editor offers: four blunt outcomes, no guess. */
export const INSTITUTION_EVIDENCE_DECISIONS: Array<InstitutionEvidenceRow['verification_status']> = [
  'verified',
  'disputed',
  'outdated',
  'unpublished_by_institution',
];

export interface InstitutionCompletenessRow {
  institution_id: string;
  school_name: string;
  state: string | null;
  profile_status: string | null;
  current_offices: number;
  verified_campuses: number;
  verified_units: number;
  published_offerings: number;
  offerings_in_review: number;
  published_benchmarks: number;
  published_guides: number;
  facts_awaiting_review: number;
}

/** One row per institution in the review centre. Every count is honest, including zero. */
export interface InstitutionReviewRow {
  institution_id: string;
  school_name: string;
  acronym: string | null;
  state: string | null;
  institution_type: string | null;
  official_name: string | null;
  publication_status: InstitutionPublicationStatus | null;
  verification_status: InstitutionVerificationStatus;
  last_checked_at: string | null;
  reviewed_by: string | null;
  logo_url: string | null;
  hero_image_url: string | null;
  overview: string | null;
  official_website_url: string | null;
  directory_website_url: string | null;
  admission_portal_url: string | null;
  student_portal_url: string | null;
  postgraduate_portal_url: string | null;
  academic_units: number;
  academic_units_unverified: number;
  programme_offerings: number;
  programme_offerings_unverified: number;
  published_offerings: number;
  admission_routes: number;
  admission_routes_with_dates: number;
  programme_requirements: number;
  programme_requirements_with_subjects: number;
  source_records: number;
  evidence_rows: number;
  evidence_awaiting_review: number;
  evidence_last_checked_at: string | null;
  admission_sessions: string[];
  latest_session: string | null;
  has_official_website: boolean;
  has_logo: boolean;
  has_hero_image: boolean;
  has_portal: boolean;
  /** Present on the filtered list response. */
  checks?: InstitutionReviewCheck[];
}

export interface InstitutionReviewSummary {
  institutionsAwaitingReview: number;
  programmeRecordsAwaitingVerification: number;
  academicUnits: number;
  sourceRecords: number;
  publishedInstitutions: number;
  institutionsInCatalogue: number;
}

export interface InstitutionReviewFilterOptions {
  states: string[];
  institutionTypes: string[];
  sessions: string[];
}

export interface InstitutionReviewQueue {
  awaitingReview: InstitutionEvidenceRow[];
  offeringsInReview: Array<{ id: string; institution_id: string; programme_name: string; admission_session: string; publication_status: string; verification_status: string }>;
  benchmarksInReview: Array<{ id: string; institution_id: string; benchmark_type: string; benchmark_label: string | null; benchmark_value: number; score_scale_max: number | null; admission_session: string; verification_status: string }>;
  guidesInReview: Array<{ id: string; institution_id: string; guide_type: string; title: string; admission_session: string | null; verification_status: string }>;
  completeness: InstitutionCompletenessRow[];
  summary: InstitutionReviewSummary;
  institutions: InstitutionReviewRow[];
  filterOptions: InstitutionReviewFilterOptions;
  checkedAt: string;
}

/**
 * The review queue is one read of every unreviewed fact plus the per-institution
 * roll-up. Nothing here decides anything: each row still needs an explicit
 * decision from a staff member with `institution.update`.
 */
export async function fetchInstitutionReviewQueue(): Promise<InstitutionReviewQueue> {
  return adminApiFetch<InstitutionReviewQueue>('/api/admin/institution-intelligence/review');
}

/**
 * Record one decision on one evidence row. `status` is one of the four
 * reviewable outcomes; there is no "guess" outcome and no default. A source that
 * is replaced is kept in the evidence row's history — see the server module.
 */
export async function reviewInstitutionEvidence(
  evidenceId: string,
  status: InstitutionEvidenceRow['verification_status'],
  note: string | null,
): Promise<Pick<InstitutionEvidenceRow, 'id' | 'institution_id' | 'field_key' | 'verification_status' | 'checked_at'>> {
  const body = await adminApiFetch<{ item: Pick<InstitutionEvidenceRow, 'id' | 'institution_id' | 'field_key' | 'verification_status' | 'checked_at'> }>(
    `/api/admin/institution-intelligence/evidence/${encodeURIComponent(evidenceId)}`,
    { method: 'PATCH', body: JSON.stringify({ status, note }) },
  );
  return body.item;
}

/**
 * The evidence editor's other two verbs: replace the source, or add a note.
 * Neither deletes the previous source — the server keeps the claim row and its
 * history, so a correction never erases what was believed before.
 */
export async function updateInstitutionEvidence(
  evidenceId: string,
  patch: { status?: InstitutionEvidenceRow['verification_status']; note?: string | null; sourceUrl?: string | null },
): Promise<InstitutionEvidenceRow> {
  const body = await adminApiFetch<{ item: InstitutionEvidenceRow }>(
    `/api/admin/institution-intelligence/evidence/${encodeURIComponent(evidenceId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        ...(patch.sourceUrl !== undefined ? { source_url: patch.sourceUrl } : {}),
      }),
    },
  );
  return body.item;
}

export interface InstitutionReviewFilters {
  search?: string;
  state?: string;
  type?: string;
  verification?: string;
  publication?: string;
  session?: string;
  /** `any`, or a checklist key such as `programmes`. */
  missing?: string;
  /** `verified` (evidence recorded) or `missing` (facts still awaiting review). */
  source?: string;
}

export function institutionReviewFilterQuery(filters: InstitutionReviewFilters = {}): string {
  const params = new URLSearchParams();
  const keys: Array<[keyof InstitutionReviewFilters, string]> = [
    ['search', 'search'], ['state', 'state'], ['type', 'type'], ['verification', 'verification'],
    ['publication', 'publication'], ['session', 'session'], ['missing', 'missing'], ['source', 'source'],
  ];
  for (const [key, param] of keys) {
    const value = filters[key];
    if (typeof value === 'string' && value.trim()) params.set(param, value.trim());
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

/**
 * The filtered institution list. Filtering happens on the server so the browser
 * never receives the whole catalogue to sift through, and the response carries
 * the checklist for each row it returns.
 */
export async function fetchInstitutionReviewList(
  filters: InstitutionReviewFilters = {},
): Promise<{ institutions: InstitutionReviewRow[]; options: InstitutionReviewFilterOptions; total: number }> {
  return adminApiFetch(`/api/admin/institution-intelligence/institutions${institutionReviewFilterQuery(filters)}`);
}

export interface InstitutionAdminProfile {
  institution_id: string;
  official_name: string | null;
  ownership: string | null;
  institution_category: string | null;
  year_established: number | null;
  history_summary: string | null;
  overview: string | null;
  mission: string | null;
  vision: string | null;
  mandate: string | null;
  postal_address: string | null;
  city: string | null;
  country: string | null;
  logo_url: string | null;
  hero_image_url: string | null;
  official_website_url: string | null;
  admission_portal_url: string | null;
  student_portal_url: string | null;
  postgraduate_portal_url: string | null;
  profile_status: string | null;
  publication_status: InstitutionPublicationStatus | null;
  verification_status: InstitutionVerificationStatus | null;
  profile_verified_at: string | null;
  source_id: string | null;
  source_url: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  last_checked_at: string | null;
}

export interface InstitutionAdminUnit {
  id: string;
  parent_unit_id: string | null;
  unit_type: string;
  unit_name: string;
  slug: string;
  description: string | null;
  website_url: string | null;
  is_active: boolean;
  verification_status: string;
  source_id: string | null;
  source_url: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  last_checked_at: string | null;
}

export interface InstitutionAdminProgramme {
  id: string;
  academic_unit_id: string | null;
  programme_code: string | null;
  programme_name: string;
  degree_title: string | null;
  award_level: string | null;
  duration_years: number | null;
  admission_session: string | null;
  is_active: boolean;
  publication_status: string;
  verification_status: string;
  source_id: string | null;
  source_url: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  last_checked_at: string | null;
  updated_at?: string;
}

export interface InstitutionAdminRequirement {
  id: string;
  programme_offering_id: string;
  admission_session: string;
  entry_mode: string;
  utme_subjects: string[] | null;
  o_level_requirements: unknown;
  a_level_requirements: unknown;
  other_requirements: unknown;
  minimum_utme_score: number | null;
  minimum_utme_scale: number | null;
  first_choice_required: boolean | null;
  notes: string | null;
  publication_status: string;
  verification_status: string;
  source_url: string | null;
  review_note: string | null;
}

export interface InstitutionAdminRoute {
  id: string;
  admission_session: string;
  entry_mode: string;
  assessment_methods: string[] | null;
  first_choice_required: boolean | null;
  change_of_institution_allowed: boolean | null;
  application_url: string | null;
  opens_on: string | null;
  closes_on: string | null;
  eligibility_notes: string | null;
  publication_status: string;
  verification_status: string;
  source_url: string | null;
  review_note: string | null;
}

export interface InstitutionAdminGuide {
  id: string;
  guide_type: string;
  title: string;
  admission_session: string | null;
  portal_url: string | null;
  summary: string | null;
  safety_note: string | null;
  publication_status: string;
  verification_status: string;
  source_url: string | null;
  review_note: string | null;
}

export interface InstitutionAdminEvidence extends InstitutionEvidenceRow {
  source_id: string | null;
  checked_by: string | null;
  source_published_at: string | null;
}

export interface InstitutionSource {
  id: string;
  name: string;
  url: string | null;
  authority: string | null;
  source_type: string | null;
  created_at?: string;
}

export interface InstitutionAdminDetail {
  institution: {
    id: string;
    school_name: string;
    acronym: string | null;
    state: string | null;
    institution_type: string | null;
    website_url: string | null;
    admission_portal_url: string | null;
    student_portal_url: string | null;
    post_utme_available: boolean | null;
    is_verified: boolean | null;
  };
  profile: InstitutionAdminProfile | null;
  units: InstitutionAdminUnit[];
  offerings: InstitutionAdminProgramme[];
  requirements: InstitutionAdminRequirement[];
  admissionRoutes: InstitutionAdminRoute[];
  portalGuides: InstitutionAdminGuide[];
  evidence: InstitutionAdminEvidence[];
  sources: InstitutionSource[];
  reviewers: Record<string, string>;
  sessions: string[];
  checklist: InstitutionReviewCheck[];
  gate: { rule: string; profile: { ok: boolean; error?: string } };
}

/** Everything an editor needs for one institution, in one response. */
export async function fetchInstitutionReviewDetail(institutionId: string): Promise<InstitutionAdminDetail> {
  return adminApiFetch(`/api/admin/institution-intelligence/institutions/${encodeURIComponent(institutionId)}`);
}

/** Save one profile section. Sending one section never rewrites the other nine. */
export async function saveInstitutionProfileSection(
  institutionId: string,
  section: InstitutionProfileSection,
  values: Record<string, unknown>,
): Promise<{ profile: InstitutionAdminProfile; verification_status: string; publication_status: string; savedAt: string }> {
  return adminApiFetch(`/api/admin/institution-intelligence/institutions/${encodeURIComponent(institutionId)}/profile`, {
    method: 'PATCH',
    body: JSON.stringify({ section, values }),
  });
}

export async function createInstitutionUnit(
  institutionId: string,
  values: Record<string, unknown>,
): Promise<InstitutionAdminUnit> {
  const body = await adminApiFetch<{ unit: InstitutionAdminUnit }>(
    `/api/admin/institution-intelligence/institutions/${encodeURIComponent(institutionId)}/units`,
    { method: 'POST', body: JSON.stringify(values) },
  );
  return body.unit;
}

export async function updateInstitutionUnit(unitId: string, values: Record<string, unknown>): Promise<InstitutionAdminUnit> {
  const body = await adminApiFetch<{ unit: InstitutionAdminUnit }>(
    `/api/admin/institution-intelligence/units/${encodeURIComponent(unitId)}`,
    { method: 'PATCH', body: JSON.stringify(values) },
  );
  return body.unit;
}

export async function createInstitutionProgramme(
  institutionId: string,
  values: Record<string, unknown>,
): Promise<InstitutionAdminProgramme> {
  const body = await adminApiFetch<{ offering: InstitutionAdminProgramme }>(
    `/api/admin/institution-intelligence/institutions/${encodeURIComponent(institutionId)}/programmes`,
    { method: 'POST', body: JSON.stringify(values) },
  );
  return body.offering;
}

/** One programme, one save: fixing a code never rewrites the whole institution. */
export async function updateInstitutionProgramme(
  offeringId: string,
  values: Record<string, unknown>,
): Promise<InstitutionAdminProgramme> {
  const body = await adminApiFetch<{ offering: InstitutionAdminProgramme }>(
    `/api/admin/institution-intelligence/programmes/${encodeURIComponent(offeringId)}`,
    { method: 'PATCH', body: JSON.stringify(values) },
  );
  return body.offering;
}

export async function updateInstitutionAdmissionRoute(
  routeId: string,
  values: Record<string, unknown>,
): Promise<InstitutionAdminRoute> {
  const body = await adminApiFetch<{ route: InstitutionAdminRoute }>(
    `/api/admin/institution-intelligence/routes/${encodeURIComponent(routeId)}`,
    { method: 'PATCH', body: JSON.stringify(values) },
  );
  return body.route;
}

export async function updateInstitutionRequirement(
  requirementId: string,
  values: Record<string, unknown>,
): Promise<InstitutionAdminRequirement> {
  const body = await adminApiFetch<{ requirement: InstitutionAdminRequirement }>(
    `/api/admin/institution-intelligence/requirements/${encodeURIComponent(requirementId)}`,
    { method: 'PATCH', body: JSON.stringify(values) },
  );
  return body.requirement;
}

export interface InstitutionCacheStats {
  cache: {
    hits: number;
    staleHits: number;
    misses: number;
    loads: number;
    coalesced: number;
    revalidations: number;
    failures: number;
    invalidations: number;
    size: number;
  };
  policy: string;
  note: string;
}

/** Process-local cache counters. The CDN keeps its own hit rate. */
export async function fetchInstitutionCacheStats(): Promise<InstitutionCacheStats> {
  return adminApiFetch('/api/admin/institution-intelligence/cache');
}

/**
 * A publication-gate refusal (409) is an editorial answer, not a crash: the UI
 * says "verify the facts first" and keeps the editor's input.
 */
export function isInstitutionGateError(error: unknown): boolean {
  return error instanceof EduReachError && error.status === 409;
}

export interface StudentAdmissionGoal {
  id: string;
  institution_id: string;
  programme_offering_id: string;
  target_exam: string;
  entry_mode: string;
  admission_session: string;
  student_target_aggregate: number | null;
  target_score_note: string | null;
  status: string;
  updated_at: string;
}

export interface StudentAdmissionGoalPayload {
  goal: StudentAdmissionGoal | null;
  institution: { id: string } | null;
  offering: {
    id: string;
    institution_id: string;
    programme_name: string;
    degree_title: string | null;
    admission_session: string | null;
    publication_status: string;
    verification_status: string;
  } | null;
  requirement: {
    id: string;
    utme_subjects: string[] | null;
    o_level_requirements: unknown;
    a_level_requirements: unknown;
    minimum_utme_score: number | null;
    minimum_utme_scale: number | null;
    first_choice_required: boolean | null;
    notes: string | null;
    publication_status: string;
    verification_status: string;
  } | null;
  attempts: Array<{ attempt_id: string; match_status: string; practice_score: number | null; practice_score_scale: number | null; linked_at?: string }>;
  progress: unknown;
}

async function studentApiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Sign in to use your admission goal.');
  return jsonFetch<T>(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers, ...(init.headers || {}) },
  });
}

/** The student's own goal. Private: the server sends `private, no-store`. */
export async function fetchStudentAdmissionGoal(): Promise<StudentAdmissionGoalPayload> {
  return studentApiFetch<StudentAdmissionGoalPayload>('/api/student/admission-goal');
}

export async function saveStudentAdmissionGoal(input: {
  institutionId: string;
  programmeOfferingId: string;
  admissionSession: string;
  entryMode?: string;
  targetExam?: string;
  targetPercent?: number | null;
  note?: string | null;
}): Promise<StudentAdmissionGoal> {
  const body = await studentApiFetch<{ goal: StudentAdmissionGoal }>('/api/student/admission-goal', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  return body.goal;
}

/** Link one submitted practice attempt. Ownership is checked on the server. */
export async function linkAdmissionGoalAttempt(
  attemptId: string,
): Promise<{ attempt_id: string; match_status: string; practice_score: number | null; practice_score_scale: number | null }> {
  return studentApiFetch(`/api/student/admission-goal/attempts/${encodeURIComponent(attemptId)}`, { method: 'POST' });
}

export interface InstitutionIntelligence {
  institution: { id: string; school_name: string; acronym: string | null; state: string | null; institution_type: string | null; website_url: string | null; admission_portal_url: string | null; student_portal_url: string | null };
  aliases: Array<{ alias_name: string; alias_type: string; preferred_display: boolean }>;
  profile: Record<string, unknown> | null;
  leadership: Array<Record<string, unknown>>;
  campuses: Array<Record<string, unknown>>;
  academicUnits: Array<Record<string, unknown>>;
  offerings: Array<{ id: string; programme_name: string; degree_title: string | null; award_level: string | null; admission_session: string }>;
  admissionRoutes: Array<Record<string, unknown>>;
  programmeRequirements: Array<{ id: string; programme_offering_id: string; utme_subjects: string[] | null; minimum_utme_score: number | null; minimum_utme_scale: number | null }>;
  benchmarks: Array<Record<string, unknown> & { description: string }>;
  portalGuides: Array<Record<string, unknown> & { steps: Array<Record<string, unknown>> }>;
  nationalPolicies: Array<Record<string, unknown>>;
  caveats: string[];
}

/**
 * Public read. An empty section is the server saying "not published yet", not
 * "this institution has none" — the caveats array repeats that in the UI.
 */
export async function fetchInstitutionIntelligence(institutionId: string): Promise<InstitutionIntelligence> {
  return jsonFetch<InstitutionIntelligence>(`/api/institutions/${encodeURIComponent(institutionId)}/intelligence`);
}

// ---------------------------------------------------------------------------
// Student reviews
//
// Public reads are approved-only and paginated; the form is authenticated and
// the server decides whether the account has used the product yet. Nothing in
// this module fabricates a rating or a testimonial.
// ---------------------------------------------------------------------------

export type PublicReview = {
  id: string;
  rating: number;
  reviewText: string;
  examType: string | null;
  createdAt: string;
  displayName: string;
  profileImage: string | null;
  studentDescription: string | null;
  isFeatured: boolean;
  /** A seeded sample row. It is labelled and never counted in the average. */
  isPlaceholder: boolean;
  displayOrder: number;
};

export type ReviewSummary = {
  /** null when the count could not be read — the UI must not show a fake 0. */
  reviewCount: number | null;
  averageRating: number | null;
};

export type ReviewListPayload = {
  items: PublicReview[];
  summary: ReviewSummary;
  hasMore: boolean;
};

/** A finite number, or null — never `undefined`, `NaN` or a string. */
function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Read a review list defensively.
 *
 * The page used to trust the body: `setItems(payload.items)` and
 * `setSummary(payload.summary)`. A 200 whose body is `[]` — a proxy, a CDN
 * interstitial, or an endpoint mid-deploy — made `items` undefined and the page
 * threw "Cannot read properties of undefined (reading 'length')" inside its own
 * error boundary. A page-quality test forcing an unexpected body found it.
 * A body that does not describe reviews means "none right now", not a crash.
 */
export function normaliseReviewList(body: unknown): ReviewListPayload {
  const record = (body && typeof body === 'object' ? body : {}) as Partial<ReviewListPayload>;
  const items = Array.isArray(record.items) ? record.items : [];
  const rawSummary = record.summary && typeof record.summary === 'object' ? record.summary : undefined;
  const summary: ReviewSummary = {
    reviewCount: numberOf(rawSummary?.reviewCount),
    averageRating: numberOf(rawSummary?.averageRating),
  };
  return { items, summary, hasMore: record.hasMore === true };
}

export async function fetchReviews(page = 1): Promise<ReviewListPayload> {
  const body = await jsonFetch<unknown>(`/api/reviews?page=${Math.max(1, Math.trunc(page))}`);
  return normaliseReviewList(body);
}

export async function submitReview(input: {
  rating: number;
  reviewText: string;
  examType?: string | null;
}): Promise<{ status: string; message: string }> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Sign in to review EduReach Hub.');
  return jsonFetch<{ status: string; message: string }>('/api/reviews', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
}

export type AdminReview = PublicReview & {
  status: 'pending' | 'approved' | 'rejected' | 'hidden';
  moderationNote: string | null;
  updatedAt: string;
};

export type AdminReviewInput = {
  displayName: string;
  profileImage: string | null;
  studentDescription: string | null;
  reviewText: string;
  rating: number;
  examType: string | null;
  status: AdminReview['status'];
  isFeatured: boolean;
  isPlaceholder: boolean;
  displayOrder: number;
};

export async function fetchAdminReviews(
  status: 'pending' | 'approved' | 'rejected' | 'hidden' | 'all' = 'all',
): Promise<{ items: AdminReview[]; summary: ReviewSummary }> {
  return adminApiFetch<{ items: AdminReview[]; summary: ReviewSummary }>(`/api/admin/reviews?status=${status}`);
}

export async function createAdminReview(input: AdminReviewInput): Promise<AdminReview> {
  const body = await adminApiFetch<{ item: AdminReview }>('/api/admin/reviews', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function updateAdminReview(reviewId: string, input: AdminReviewInput): Promise<AdminReview> {
  const body = await adminApiFetch<{ item: AdminReview }>(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function deleteAdminReview(reviewId: string): Promise<void> {
  await adminApiFetch(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, { method: 'DELETE' });
}

export async function reorderAdminReviews(itemIds: string[]): Promise<void> {
  await adminApiFetch('/api/admin/reviews/reorder', { method: 'POST', body: JSON.stringify({ itemIds }) });
}

export async function moderateAdminReview(reviewId: string, status: 'approved' | 'rejected' | 'hidden', note = ''): Promise<void> {
  await adminApiFetch(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status, note }),
  });
}

// ---------------------------------------------------------------------------
// FAQ: published categories and questions, plus the admin editor
// ---------------------------------------------------------------------------

export type PublicFaqQuestion = {
  id: string;
  categoryId: string;
  question: string;
  answer: string;
  displayOrder: number;
  isPublished: boolean;
};

export type PublicFaqCategory = {
  id: string;
  slug: string;
  label: string;
  description: string;
  displayOrder: number;
  isPublished: boolean;
  questions?: PublicFaqQuestion[];
};

export type AdminFaqCategory = Omit<PublicFaqCategory, 'questions'>;
export type AdminFaqQuestion = PublicFaqQuestion;

export type FaqCategoryInput = {
  label: string;
  description: string;
  isPublished: boolean;
  displayOrder: number;
};

export type FaqQuestionInput = {
  categoryId: string;
  question: string;
  answer: string;
  isPublished: boolean;
  displayOrder: number;
};

export async function fetchFaqs(): Promise<PublicFaqCategory[]> {
  const body = await jsonFetch<{ categories: PublicFaqCategory[] }>('/api/faqs');
  return body.categories || [];
}

export async function fetchAdminFaqs(): Promise<{ categories: AdminFaqCategory[]; items: AdminFaqQuestion[] }> {
  return await adminApiFetch<{ categories: AdminFaqCategory[]; items: AdminFaqQuestion[] }>('/api/admin/faqs');
}

export async function createAdminFaqCategory(input: FaqCategoryInput): Promise<AdminFaqCategory> {
  const body = await adminApiFetch<{ item: AdminFaqCategory }>('/api/admin/faqs/categories', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function updateAdminFaqCategory(
  categoryId: string,
  input: FaqCategoryInput,
): Promise<AdminFaqCategory> {
  const body = await adminApiFetch<{ item: AdminFaqCategory }>(
    `/api/admin/faqs/categories/${encodeURIComponent(categoryId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
  return body.item;
}

export async function deleteAdminFaqCategory(categoryId: string): Promise<void> {
  await adminApiFetch(`/api/admin/faqs/categories/${encodeURIComponent(categoryId)}`, { method: 'DELETE' });
}

export async function createAdminFaqQuestion(input: FaqQuestionInput): Promise<AdminFaqQuestion> {
  const body = await adminApiFetch<{ item: AdminFaqQuestion }>('/api/admin/faqs/items', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function updateAdminFaqQuestion(
  itemId: string,
  input: FaqQuestionInput,
): Promise<AdminFaqQuestion> {
  const body = await adminApiFetch<{ item: AdminFaqQuestion }>(`/api/admin/faqs/items/${encodeURIComponent(itemId)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  return body.item;
}

export async function deleteAdminFaqQuestion(itemId: string): Promise<void> {
  await adminApiFetch(`/api/admin/faqs/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
}

export async function reorderAdminFaqQuestions(itemIds: string[]): Promise<void> {
  await adminApiFetch('/api/admin/faqs/reorder', { method: 'POST', body: JSON.stringify({ itemIds }) });
}

export async function reorderAdminFaqCategories(categoryIds: string[]): Promise<void> {
  await adminApiFetch('/api/admin/faqs/categories/reorder', {
    method: 'POST',
    body: JSON.stringify({ categoryIds }),
  });
}

// ---------------------------------------------------------------------------
// Question-bank overview (real counts from admin_question_bank_summary)
// ---------------------------------------------------------------------------

export type AdminQuestionBankSummary = {
  examBody: string;
  bankCount: number;
  questionCount: number;
  approvedCount: number;
  needsReviewCount: number;
  rejectedCount: number;
  subjectCount: number;
  subjects: string[];
  firstYear: number | null;
  lastYear: number | null;
  lastUpdated: string | null;
};

export async function fetchAdminQuestionBanks(): Promise<AdminQuestionBankSummary[]> {
  const body = await adminApiFetch<{ items: AdminQuestionBankSummary[] }>('/api/admin/question-banks');
  return body.items || [];
}
