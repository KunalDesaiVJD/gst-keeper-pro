/**
 * Every column of `clients` the app may read: all but `client_password`, the
 * login hash the public key cannot read (migration 20261206140000, column
 * grants). `select('*')` on clients or profiles is refused by the database;
 * name the columns, or use this list where a whole client row is wanted.
 * A column added to clients belongs here too.
 */
export const CLIENT_COLUMNS = [
  'id', 'gstin', 'name', 'registration_type', 'registration_date', 'mobile', 'email', 'selected_returns',
  'assigned_accountant', 'created_by', 'created_at', 'updated_at', 'client_user_id', 'cancellation_date',
  'gst_user_id', 'gst_password', 'is_first_login', 'regular_sub_type', 'builder_itc_type', 'commercial_area',
  'residential_area', 'target_date_group1', 'target_date_group2', 'registration_cancellation_date',
  'inactive_at_hand', 'gstr1_import_mode', 'liberal_2b_reconciliation', 'notices_sync_excluded', 'ai_consent_at',
  'ai_consent_note', 'ai_opt_out', 'notices_handled', 'portal_login_issue', 'portal_login_issue_message',
  'portal_login_issue_at', 'gst_password_changed_at', 'einvoice_applicable', 'einvoice_exemption', 'ai_learning',
  'ai_learning_by_name', 'ai_learning_at', 'notices_tracks_off', 'liberal_changed_at', 'liberal_changed_by',
  'liberal_changed_by_name', 'returns_filing', 'annual_return_assigned', 'inactive_from',
  'approval_status', 'approval_requested_by', 'approval_requested_by_name', 'approval_decided_by',
  'approval_decided_by_name', 'approval_decided_at', 'approval_note',
].join(',');
