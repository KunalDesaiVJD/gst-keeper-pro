-- Day one: every level holds what it held; the writes check the duty.
BEGIN;
SELECT t_eq((SELECT count(*) FROM gst_duties), 108::bigint, 'catalogue size');
SELECT t_eq((SELECT count(*) FROM gst_level_duties WHERE level = 'firm_admin'), 108::bigint, 'firm admin holds every duty');
SELECT t_eq((SELECT count(*) FROM gst_level_duties WHERE level = 'gst_manager'), 85::bigint, 'gst manager');
SELECT t_eq((SELECT count(*) FROM gst_level_duties WHERE level = 'employee'), 10::bigint, 'employee level');
SELECT t_eq((SELECT count(*) FROM staff_positions WHERE name IN ('Deputy Firm Admin', 'Reviewer / Approver')), 2::bigint, 'seeded roles');
SELECT t_eq((SELECT count(*) FROM staff_position_permissions spp JOIN staff_positions sp ON sp.id = spp.position_id WHERE sp.name = 'Deputy Firm Admin'), 106::bigint, 'deputy duties');

-- Signed out / client / seller: nothing.
SELECT t_eq(gst_can('delete_clients'), false, 'signed out');
SELECT set_config('test.uid', '00000000-0000-4000-8000-000000000005', true), set_config('test.kind', 'staff', true);
SELECT t_eq(gst_can('manage_roles'), false, 'seller holds nothing');
SELECT set_config('test.uid', '00000000-0000-4000-8000-00000000c001', true), set_config('test.kind', 'client', true);
SELECT t_eq(gst_can('add_clients'), false, 'client holds nothing');

-- Firm Admin
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000fa', true), set_config('test.kind', 'staff', true);
SELECT t_eq(gst_can('restore_versions'), true, 'FA restore');
SELECT t_eq((SELECT count(*) FROM gst_my_duties()), 108::bigint, 'FA my duties');
SELECT t_refused($$SELECT gst_duty_set_level('firm_admin', 'manage_roles', false)$$, 'FA keeps manage_roles');
-- GST Manager: as before.
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000a1', true);
SELECT t_eq(gst_can('restore_versions'), false, 'GM no restore');
SELECT t_eq(gst_can('delete_clients'), true, 'GM delete clients');
SELECT t_eq(gst_can('some_uncatalogued_key'), true, 'GM any uncatalogued key (as before)');
SELECT t_refused($$SELECT gst_duty_set_level('gst_manager', 'restore_versions', true)$$, 'GM cannot hand on what it does not hold');
SELECT t_refused($$SELECT gst_duty_set_level('firm_admin', 'approve_any', false)$$, 'GM cannot change the FA level');
SELECT t_eq(gst_duty_set_level('employee', 'export_data', true, 'all staff export'), true, 'GM ticks a level');
SELECT t_eq((SELECT count(*) FROM gst_duty_log WHERE action = 'level_on'), 1::bigint, 'logged');
SELECT t_eq(client_approver_level('firm_admin'), true, 'FA approves clients');
SELECT t_eq(client_approver_level('gst_manager'), false, 'GM does not');
-- Employees
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000e1', true);
SELECT t_eq(gst_can('delete_clients'), true, 'employee by role key');
SELECT t_eq(gst_can('export_data'), true, 'employee by the level tick');
SELECT t_eq(gst_can('clear_data'), false, 'employee without the key');
SELECT t_eq(gst_can('mark_client_inactive'), true, 'employee level duty');
SELECT t_eq(twob__staff_may('00000000-0000-4000-8000-0000000000e1', 'clear_data'), false, 'helper: employee');
SELECT t_eq(twob__staff_may('00000000-0000-4000-8000-0000000000a1', 'clear_data'), true, 'helper: GM');
SELECT t_refused($$SELECT gst_duty_grant('00000000-0000-4000-8000-0000000000e2', 'clear_data', NULL, NULL, 'cover')$$, 'employee cannot grant');
DELETE FROM clients WHERE id = '00000000-0000-4000-8000-00000000c002';
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000e2', true);
SELECT t_refused($$DELETE FROM clients WHERE id = '00000000-0000-4000-8000-00000000c001'$$, 'employee without delete_clients');
SELECT t_refused($$UPDATE clients SET gstr1_import_mode = 'manual' WHERE id = '00000000-0000-4000-8000-00000000c001'$$, 'import mode');
SELECT t_refused($$UPDATE clients SET liberal_2b_reconciliation = true WHERE id = '00000000-0000-4000-8000-00000000c001'$$, 'liberal');
UPDATE clients SET inactive_at_hand = true WHERE id = '00000000-0000-4000-8000-00000000c001';
SELECT t_refused($$INSERT INTO staff_positions (name) VALUES ('Mine')$$, 'roles need manage_roles');

-- A grant for a while, then a team grant for one client.
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000a1', true);
SELECT gst_duty_grant('00000000-0000-4000-8000-0000000000e2', 'clear_data', NULL, now() + interval '1 day', 'covering leave');
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000e2', true);
SELECT t_eq(gst_can('clear_data'), true, 'grant holds');
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000a1', true);
SELECT gst_duty_revoke((SELECT id FROM gst_duty_grants WHERE duty = 'clear_data'), 'back');
SELECT gst_team_save(NULL, 'Team A', ARRAY['00000000-0000-4000-8000-0000000000e2'::uuid], ARRAY['00000000-0000-4000-8000-00000000c001'::uuid]);
SELECT gst_duty_grant('00000000-0000-4000-8000-0000000000e2', 'delete_clients', (SELECT id FROM gst_teams), NULL, 'team lead');
SELECT set_config('test.uid', '00000000-0000-4000-8000-0000000000e2', true);
SELECT t_eq(gst_can('clear_data'), false, 'revoked');
SELECT t_eq(gst_can('delete_clients'), false, 'team grant: no client named');
SELECT t_eq(gst_can('delete_clients', '00000000-0000-4000-8000-00000000c001'), true, 'team grant: team client');
SELECT t_eq((SELECT count(*) FROM gst_my_scoped_duties()), 1::bigint, 'scoped duties');
SELECT t_eq((SELECT count(*) FROM gst_duty_holders('restore_versions')), 1::bigint, 'holders');
-- Internal calls pass.
SELECT set_config('test.uid', '', true), set_config('test.internal', 'on', true);
SELECT t_eq(gst_can('restore_versions'), true, 'internal');
ROLLBACK;
