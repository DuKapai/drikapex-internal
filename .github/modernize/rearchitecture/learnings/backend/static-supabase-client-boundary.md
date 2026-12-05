# Static Supabase Client Boundary

For static Next.js exports, keep Supabase access in a validated browser client and let existing RLS policies remain authoritative.

## What Happened
The Drikapex workspace was a vanilla HTML prototype without local schema, migrations, credentials, or RLS policy files. A Next.js 16 static export was added while leaving its existing database untouched. The client accepts only public publishable/anon keys, rejects obvious placeholders and service-role keys, uses aggregate reads, and translates backend errors into safe messages. Privileged user/role writes remain out of browser code until a protected Edge Function contract exists.

## Takeaway
When a static client must preserve an existing Supabase database but its column definitions and policies are unavailable, limit queries to schema-agnostic aggregate reads; document exact table assumptions, verify RLS in the live project, and do not invent columns or add a service-role key.

## History
- 2026-11-02 (drikapex-internal/direct-workspace-implementation): initial
