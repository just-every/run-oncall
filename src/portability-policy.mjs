// Imported private replay/relay custody belongs to its source installation.
// Refuse rows before publication, including aliases Base would otherwise skip.
export function rejectPrivateAgentCustody({manifest}) {
  if(manifest.tables.some(table=>['agent_door_owner_sponsors','oc_page_consent','agent_door_replay_aliases','agent_door_relay','agent_door_effect_head','agent_door_receiver_qualifications','oc_outbox_native_origin','oc_effect_import_origins'].includes(table.name)&&table.count>0))
    throw Error('INSTALLATION_PRIVATE_AGENT_CUSTODY')
  return true
}

// One archive policy for `rer export`/`rer import` (scripts/installer/local.mjs) and for the
// restore fence the Worker's person erasure commits (src/move-in/erasure.ts).
export const portabilityPolicy = {
  product: 'just-every/oncall',
  validateStaged: rejectPrivateAgentCustody,
  includeTables: ['oc_teams','oc_erased_report_cases','oc_schedule_records','oc_business_services','oc_erasure_fences','oc_native_prefixes','oc_key_allowances','oc_api_clients','oc_api_endpoints','oc_api_operations','oc_api_outbox','oc_audit_clock', 'oc_admin_audit', 'oc_import_lifecycle', 'oc_members', 'oc_services', 'oc_policies', 'oc_events', 'oc_alerts', 'oc_incidents', 'oc_audit', 'oc_triage', 'oc_changes', 'oc_change_sources', 'oc_intake_sources', 'oc_intake_receipts', 'oc_email_addresses', 'oc_email_rules', 'oc_email_samples', 'oc_email_receipts', 'oc_email_quarantine'],
  replaceableTables: ['oc_audit_clock', 'workspace_control', 'paging_control', 'handoff_state'],
  // Portable restore holds deadline and notification work before publishing the
  // archived rows. Their installation-local due entries must never be carried,
  // nor the readers' change log and stored copy (oc_read_*), which describe this
  // installation's own rows.
  excludeTables: ['oc_dry_runs','agent_door_owner_sponsors','oc_page_consent','oc_receiver_stages','oc_receiver_results','oc_notification_additions','oc_notification_receipts','oc_outbox_native_origin','oc_effect_import_origins','agent_door_effect_head','agent_door_receiver_qualifications','oc_intake_drills', 'rer_first_run', 'oc_pending_incident_deadlines', 'oc_on_call_due', 'oc_paging_schedules', 'oc_page_deliveries', 'oc_page_writer', 'oc_read_changes', 'oc_read_snapshot', 'oa_local_passkeys', 'oa_local_passkey_challenges', 'agent_door_relay','agent_door_replay_aliases','oc_agent_team_receipts','oc_agent_erasure_receipts','oc_agent_schedule_receipts','oc_agent_deadlines','oc_agent_operations','oc_agent_outbox','oc_move_in_consent','rer_command_receipts','oc_incumbent_credentials','oc_key_rate_usage','oc_key_rate_notified','oc_api_credentials','oc_endpoint_credentials','oc_email_erased_samples', 'oc_email_credentials', 'oc_audit_identities', 'oc_intake_credentials', 'oc_change_credentials', 'credentials', 'sessions', 'sources', 'login_attempts', 'oc_login_budget', 'oc_page_budget', 'oc_session_cookie_cutover', 'operator_members', 'rer_erasure_blobs', 'rer_erasure_guard', 'rer_erasure_scope'],
  requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER'],
}
