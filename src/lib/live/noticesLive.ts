// Notices & Litigation, live (docs/LIVE_UPDATES.md): which tables stand behind
// which of the module's queries. NoticesShell, the phone's NoticesPhoneNav and
// the phone's record pages call useNoticesLive once; only the queries on screen
// are read again. A portal sync writes one client after another for many
// minutes, so the heavy reads (command centre, cases, calendar) wait longest.
import type { QueryKey } from '@tanstack/react-query';
import type { LiveTable } from './tables';
import { useLiveQueries } from './useLive';

const keys = (...names: string[]): QueryKey[] => names.map((n) => [n]);

/** What the view notice_facts reads. */
const FACTS = ['gst_notices', 'clients', 'gst_holidays', 'notice_settings', 'notice_form_rules', 'notice_type_settings'] as const satisfies readonly LiveTable[];
/** What notice_cases reads: the facts, the case folders and the links between cases. */
const CASES = [...FACTS, 'gst_case_folder_items', 'gst_portal_applications', 'notice_case_links', 'ai_documents'] as const satisfies readonly LiveTable[];

const RECORD_TABLES: readonly LiveTable[] = [
  ...CASES,
  'notice_issues', 'notice_drafts', 'notice_doc_requests', 'notice_payments', 'notice_events', 'notice_extractions', 'notice_reply_options', 'notice_officers',
  'reply_annexures', 'reply_templates', 'litigation_matters', 'matter_documents', 'matter_events', 'matter_deadlines', 'matter_hearings', 'matter_payments', 'matter_stage_history',
  'gst_drc03_filings', 'gst_refund_applications', 'gst_filed_returns',
  'notice_case_link_blocks', 'notice_case_link_overrides', 'notice_case_link_reviews', 'notice_case_advice',
  'notice_appeal_drafts', 'notice_appeal_ai_runs', 'notice_tribunal_appeals', 'litigation_rules', 'gst_limitation_years',
  'ai_assist_runs', 'case_document_labels', 'client_sync_log', 'sync_run_items', 'client_portal_secrets',
];
const RECORD_KEYS = keys(
  'notice-workspace', 'notice-reading', 'notice-open', 'notice-case', 'notice-case-items', 'notice-case-key-dates', 'notice-case-overview', 'notice-case-chain',
  'notice-case-candidates', 'notice-link-suggestions', 'notice-case-advice', 'notice-case-appeals', 'notice-appeal-drafts', 'notice-appeal-runs',
  'notice-case-unread-papers', 'notice-order-check', 'notice-partb-annexure', 'notice-reply-options', 'notice-annexures', 'notice-annexure-stamps',
  'notice-full-draft-runs', 'ai-assist-runs', 'ai-case-docs', 'case-doc-labels', 'case-folder', 'notice-drafts-lite', 'portal-applications',
  'refund-folder', 'refund-readings', 'notice-reg19-basis', 'client-doc-requests', 'client-profile', 'client-name', 'matter-workspace', 'matter-client-notices',
);

const LIST_TABLES: readonly LiveTable[] = [
  ...CASES,
  'matter_deadlines', 'matter_hearings', 'litigation_matters', 'notice_doc_requests', 'notice_drafts', 'notice_issues', 'notice_events', 'notice_extractions',
  'sync_runs', 'sync_run_items', 'client_sync_log', 'email_outbox', 'notice_case_link_blocks', 'notice_case_link_overrides', 'notice_case_link_reviews',
  'notice_case_advice', 'litigation_rules', 'gst_limitation_years', 'notice_tribunal_appeals', 'gst_refund_applications', 'gst_drc03_filings', 'profiles',
];
const LIST_KEYS = keys(
  'notices-command-centre', 'notices-nav-counts', 'notice-list', 'notice-list-sum', 'notice-list-all', 'notice-list-phone', 'notice-facts',
  'notice-cases', 'notice-cases-excluded', 'notice-case-counts', 'notice-home-who', 'notice-home-review', 'notice-report-rows', 'notice-report-clients',
  'notice-case-advice-map', 'notice-chain-links', 'notice-case-dispute-years', 'notice-dispute-years', 'notice-case-link-checks', 'notice-case-review',
  'notice-stale-demands', 'notice-plan-top', 'notices-client-settings', 'notices-client-tracks', 'notice-filter-options', 'master-filter-options',
  'notice-types-unclassified', 'notice-form-choices', 'add-notice-clients',
);

const CALENDAR_KEYS = keys('notice-calendar', 'notice-case-dates', 'notice-hearings');

const LEDGER_TABLES: readonly LiveTable[] = [...CASES, 'gst_refund_applications', 'gst_drc03_filings', 'notice_payments', 'matter_payments'];
const LEDGER_KEYS = keys('refund-ledger', 'drc03-ledger');

const MATTER_TABLES: readonly LiveTable[] = [
  ...FACTS, 'litigation_matters', 'matter_deadlines', 'matter_hearings', 'matter_payments', 'matter_documents', 'matter_stage_history', 'profiles', 'user_roles',
];
const MATTER_KEYS = keys('matter-list', 'matter-suggestions', 'litigation-mis-extras', 'matter-create-notices', 'matter-create-open', 'matter-clients');

const SYNC_TABLES: readonly LiveTable[] = ['sync_runs', 'sync_run_items', 'client_sync_log', 'clients', 'portal_jobs', 'client_portal_secrets'];
const SYNC_KEYS = keys('client-sync-health', 'client-sync-runs', 'client-open-counts', 'client-fail-runs', 'sync-log-items', 'sync-log-messages');

const AUTOPILOT_TABLES: readonly LiveTable[] = ['portal_jobs', 'autopilot_settings', 'sync_runs'];
const AUTOPILOT_KEYS = keys('autopilot-status', 'autopilot-queue', 'autopilot-badge');
const AUTOPILOT_SLOW_TABLES: readonly LiveTable[] = [...AUTOPILOT_TABLES, 'portal_emails', 'clients', 'client_portal_secrets', 'gst_taxpayer_profile', 'sync_run_items'];
const AUTOPILOT_SLOW_KEYS = keys('autopilot-emails', 'autopilot-metrics', 'autopilot-registration', 'autopilot-logins', 'autopilot-clients');

const FACTORY_TABLES: readonly LiveTable[] = [
  ...FACTS, 'gst_case_folder_items', 'notice_extractions', 'notice_issues', 'notice_doc_requests', 'notice_reply_options', 'notice_drafts', 'reply_annexures', 'reply_templates',
  'ai_documents', 'ai_learning_pairs', 'ai_assist_runs', 'ai_settings', 'gst_law_authorities', 'engagement_letters', 'engagement_letter_templates', 'firm_profile',
];
const FACTORY_KEYS = keys(
  'reply-factory-status', 'reply-factory', 'ai-learning', 'ai-learning-clients', 'ai-learning-client-responses', 'ai-learning-pairs', 'ai-documents',
  'law-library', 'engagement-letters', 'engagement-letter-templates', 'engagement-letter-audit', 'annexure-version',
);

const SETTINGS_TABLES: readonly LiveTable[] = [
  'notice_settings', 'notice_alert_rules', 'notice_type_settings', 'notice_form_rules', 'litigation_rules', 'gst_limitation_years', 'gst_holidays', 'notice_officers', 'gst_notices',
];
const SETTINGS_KEYS = keys('notice-types', 'notice-hidden-forms', 'notice-law-rules', 'gst-holidays', 'notice-officers', 'notice-short-forms', 'client-email-settings');

/**
 * Keeps every query of the module that is on screen current. `clientId`: the
 * client of a record page, so another client's sync does not read it again.
 */
export function useNoticesLive(clientId?: string | null): void {
  useLiveQueries(RECORD_TABLES, RECORD_KEYS, { clientId, minGapMs: 10_000 });
  // Evidence is built again from the returns: slow, and only the client's own data changes it.
  useLiveQueries(
    ['gst_filed_returns', 'gst_taxpayer_profile', 'gst_cash_ledger_entries', 'gst_credit_ledger_transactions', 'gst_liability_ledger_entries', 'notice_issues'],
    keys('notice-evidence'), { clientId, minGapMs: 45_000 },
  );
  useLiveQueries(LIST_TABLES, LIST_KEYS, { minGapMs: 45_000 });
  useLiveQueries(LIST_TABLES, CALENDAR_KEYS, { minGapMs: 60_000 });
  useLiveQueries(LEDGER_TABLES, LEDGER_KEYS, { minGapMs: 30_000 });
  useLiveQueries(MATTER_TABLES, MATTER_KEYS, { minGapMs: 15_000 });
  useLiveQueries(SYNC_TABLES, SYNC_KEYS, { minGapMs: 15_000 });
  useLiveQueries(AUTOPILOT_TABLES, AUTOPILOT_KEYS, { minGapMs: 5_000 });
  useLiveQueries(AUTOPILOT_SLOW_TABLES, AUTOPILOT_SLOW_KEYS, { minGapMs: 30_000 });
  useLiveQueries(FACTORY_TABLES, FACTORY_KEYS, { minGapMs: 30_000 });
  useLiveQueries(SETTINGS_TABLES, SETTINGS_KEYS, { minGapMs: 3_000 });
}
