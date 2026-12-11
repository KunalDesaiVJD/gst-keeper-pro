# New clients wait for the Firm Admin's approval

Asked by Kunal on 11 Dec 2026: any user may add a client to GST Keeper, but
every new client first comes to the Firm Admin (the "CA Kunal Desai" login,
`admin@vjdesai.com`, level `firm_admin`) for approval, and the Firm Admin is
told about every client and every user being added.

Migration `20261211100000_client_approval.sql`; tests `supabase/tests/client_approval/run.sh`.

## What happens

| Who adds the client | Saved as | Who can see it and its rows |
|---|---|---|
| The Firm Admin | `approved` at once | everyone (as before) |
| A GST Manager or employee | `pending` | the Firm Admin and the person who added it |
| A request naming no user (`x-gst-actor` missing) | `pending` | the Firm Admin only |
| SQL editor / migration (no API request) | as written (default `approved`) | everyone |

- **Approve** (Dashboard or Clients page, card "Clients waiting for your
  approval"): the client becomes `approved` and the whole team, the scheduled
  syncs and every report see it.
- **Reject** needs a reason. The client stays hidden; the person who added it
  sees it on Clients marked Rejected with the reason. The Firm Admin may
  approve it later or delete it.
- Every request, approval and rejection is kept in `client_approval_log`
  (open to read, written only by the triggers and `client_approval_decide`;
  no foreign key, so it outlives a deleted client).
- The Firm Admin's Dashboard alerts (`admin_alerts`) carry a line for every new
  client ("waiting for your approval" when pending; cleared when decided) and
  for every new staff user (`new_user`, from the `profiles` insert).

## How the database holds it

- `clients.approval_status` (`pending` / `approved` / `rejected`) and
  `approval_requested_by(_name)`, `approval_decided_by(_name)`,
  `approval_decided_at`, `approval_note`. Existing clients are `approved`.
- BEFORE INSERT trigger `a_clients_approval_on_insert` decides the status from
  `x-gst-actor`, whatever the insert says. BEFORE UPDATE trigger
  `a_clients_approval_guard` refuses any change to the approval columns except
  through `client_approval_decide(p_token, p_client_id, p_decision, p_note)`,
  which checks the session token belongs to the Firm Admin
  (`client_approver_level`, one line to widen).
- `gst_actor_hidden_clients()` lists the clients this request may not reach
  (empty for the Firm Admin, and whenever nothing is pending, so the cost is one
  indexed look per statement). The RESTRICTIVE policy `staff_client_scope_guard`
  on every table with `client_id` (and `clients.id`) now reads it alongside
  client allotment, and so does `gst_client_in_scope`. A new table with
  `client_id` gets the guard by re-running **section 5** of this migration
  (it supersedes section 4 of `20261125140000`).

## Limits

- Service-role code (Edge Functions such as `queue-gst-reminders`, the office
  agent on the service key) bypasses RLS and still sees a pending client.
- An employee limited to allotted clients still cannot add a client (as before):
  their new client is outside their list.
- Who added the client comes from the `x-gst-actor` header the app sends, the
  same trust as the change log and client allotment.
