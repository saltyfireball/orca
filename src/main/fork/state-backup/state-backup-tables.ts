// BAD-2358 (FORK.md "Backup of Orca's own state"): what a backup keeps of the chat and item databases.
// A list of what is kept: a table or column that is not here is emptied in the copy, never copied.
// state-backup-contents.test.ts fails when the app's schema has one that is not decided here.

/** Kept columns by table; `null` leaves the table's rows out. */
export type KeptTables = Readonly<Record<string, string | null>>

export const KEPT_CHAT_TABLES: KeptTables = {
  // The record's lease names a process and its spawn token: LEASE_RELEASED_SQL takes them out.
  agent_session_records: 'session_id record_json',
  agent_session_tabs: 'tab_id session_id position',
  // Only the keys in KEPT_CHAT_META.
  agent_session_store_meta: 'key value',
  agent_session_background: 'session_id',
  agent_session_past_conversations: 'session_id provider native_id',
  agent_session_attachment_claims: 'upload_id session_id claimed_at',
  journal_chat_state:
    'session_id workspace_id epoch last_sequence retained_sequence highest_fence context_boundary last_activity_at derived_turn_item_id history_origin_json accepted_handover_sequence queue_revision submissions_revision queue_latest_stop_json queue_manual_stop_json queue_resumed_sequence queue_reopened_sequence queue_clear_sequence queue_clear_operation_id queue_clear_lifted queue_failure_boundary queue_held_sequence queue_restart_released_sequence queue_mail_held_sequence queue_lost_held_json',
  journal_items:
    'session_id epoch item_id ordinal revision sequence sequence_index owner_fence execution_owner launch_account_json hidden root subagent_row subagent_group_key turn_marker wire_version wire_bytes turn_item_id queue_command_turn queue_failed_outcome queue_failed_at queue_failure_witnessed_through queue_failure_report_turn_item_id kind message_role turn_id provider_turn_id codex_thread_id codex_turn_id legacy_provider_item_key opener_item_id context_clear goal_transition producer_agent_id producer_parent_ref producer_attempt prompt signed_out lifecycle_state live_work context_window unverified_end turn_completed_at command_entry assistant_prose turn_scope_kind payload_json wire_json detail_json outline_source_json original_stop_note_json placement_json output_blob wire_blob item_owner_json',
  journal_queue_clear_members: 'session_id epoch message_id',
  journal_settlements: 'session_id epoch settlement_id',
  journal_input_end_observations: 'session_id epoch source_item_key observation_json',
  journal_item_subagent_names:
    'session_id epoch subagent_id item_id sequence sequence_index ordinal hidden',
  journal_item_tombstones: 'session_id epoch item_id revision',
  journal_removed_turns: 'session_id epoch turn_id',
  journal_item_aliases: 'session_id epoch provider_item_id item_id echo_declared echo_json',
  journal_submission_attempts:
    'session_id epoch message_id attempt_sequence attempt_index current item_id ordinal submitted_at accepted_sequence submitted_sequence request_failure steer_turn_item_id stopped_history covers_stopped_history fingerprint dispatch_state codex_thread_id codex_turn_id queued dispatch_fence signed_out recovered candidate admitted_personal echo_observed admission_body_json admission_family_id handover_fence facts_json outline_json payload_json',
  journal_send_receipts: 'session_id epoch message_id cursor_sequence payload_json',
  journal_provider_activity: 'session_id epoch fence last_activity_at',
  journal_events: 'session_id epoch sequence saved_at changes_json',
  journal_queue_cards:
    'session_id epoch message_id revision state position command_turn_item_id payload_json item_owner_json',
  journal_text_tail:
    'session_id epoch item_id seq text saved_chars folded_chars saved_hash skeleton turn_item_id',
  journal_delivered_prompts: 'session_id epoch item_id sequence sequence_index ordinal owner_fence',
  journal_prompt_backfill: 'session_id done epoch sequence sequence_index ordinal rowid',
  // Work in flight, and what ties this computer to a process, a device or a connected app.
  agent_session_operations: null,
  agent_session_retired_claim_keys: null,
  agent_session_command_receipts: null,
  agent_session_attachment_sweeps: null,
  journal_edit_leases: null,
  journal_connector_replies: null,
  journal_retire_pending: null,
  // Points at Git objects in the workspaces, which a backup does not hold.
  journal_rewind_checkpoints: null,
  // Made again from the rows above, or watched again.
  journal_maintenance: null,
  journal_outline_cache: null,
  pr_chat_actions: null,
  pr_check_events: null,
  pr_event_deliveries: null,
  pr_pending_heads: null,
  pr_pending_actions: null,
  pr_check_contexts: null
}

/** Deleted and forgotten chats must not come back; the rest says how the tab rows are read. */
export const KEPT_CHAT_META = [
  'chat.deleted:*',
  'journal.forgotten-chat:*',
  'session_tabs_recorded',
  'background_sessions',
  'background_sessions_rows',
  'background_sessions_backfilled',
  'journal.legacy-revisions-kept.v1'
] as const

/** A chat comes back with no owner, as one whose agent has ended. */
export const LEASE_RELEASED_SQL = `UPDATE agent_session_records SET record_json = json_set(
  record_json, '$.lease.claimStatus', 'released', '$.lease.ownerProcess', NULL,
  '$.lease.reservedSpawnToken', NULL, '$.lease.handoffStage', NULL,
  '$.lease.handoffOperationId', NULL, '$.lease.deathEvidence', NULL)
  WHERE json_valid(record_json) AND json_type(record_json, '$.lease') = 'object'`

export const KEPT_ITEM_TABLES: KeptTables = {
  items:
    'uid number owner_bot_id chat_id source made_by title description done_means status question_event close_note version last_event_id last_activity_at created_at updated_at closed_at others_last_event_id snoozed_until wait_event assignee_kind reassign_event acts_for_accounts',
  item_events: 'id item_uid kind actor data mail action created_at',
  item_links: 'item_uid kind ref added_event',
  bot_pr_watches: 'bot_id pr_subject item_uid paused_reason updated_at data',
  active_item_links: 'kind ref item_uid',
  active_file_links_meta: 'id generation',
  schema_meta: 'key value',
  // Posts still owed to a connected Slack account.
  item_slack_intents: null,
  // Made from the rows above only when the table is missing, so emptying one would lose it.
  open_chat_items: 'owner_bot_id chat_id last_activity_at number uid',
  item_waiting_asks: 'item_uid ask at rules'
}
