# Production Planner Edge Function

## Deploy through Supabase Dashboard

1. Open the ravvee1997 Supabase project.
2. Go to **Edge Functions**.
3. Choose **Deploy a new function** (or create a function in the editor).
4. Set the function name to exactly: `production-planner`.
5. Replace the editor contents with the complete source from `index.ts` in this folder.
6. Keep JWT verification enabled.
7. Deploy the function.

The function uses the Supabase Edge Function environment secrets:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Do not paste the service-role key into the browser or commit it to GitHub. Supabase provides these values to the Edge Function runtime.

## Supported actions

All requests are POST requests with a valid owner JWT in the Authorization header.

- `{ "action": "dashboard" }`: read-only dashboard data.
- `{ "action": "readiness", "production_order_id": 123 }`: read-only readiness check.
- `{ "action": "preview", "production_order_id": 123 }`: read-only schedule preview; does not create schedule entries.
- `{ "action": "start", "schedule_entry_id": 123 }`: starts a work session using the protected SQL function.
- `{ "action": "stop", "session_id": 123, "finish_entry": true, "complete_task": false }`: ends a session. Set `complete_task: true` only when the production task itself is finished.

The function verifies the caller's Supabase JWT and requires the configured owner UID before using the service-role client. Timer RPCs remain service-role-only.
