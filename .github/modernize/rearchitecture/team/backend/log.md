## [direct-workspace-implementation] Hybrid Drikapex workspace slice
- The target started as standalone HTML/CSS/JavaScript with duplicated placeholder Supabase clients; no local SQL schema, migration, `.env`, or RLS setup was present.
- Kept the original HTML prototype files intact and introduced the active Next.js App Router application with static export; the app only requests aggregate counts and performs no guessed-schema writes.
- Public Supabase configuration is validated in one module, service-role keys and obvious placeholders fail closed, and backend error text is never shown raw.
- First npm install was run from the parent directory and failed to locate `package.json`; corrected by setting the target directory. Latest Vitest 5 required Node 22, so selected patched Vitest 4.1.12 compatible with installed Node 20.19.6.
- Reusable pattern: keep static-hosted client access limited to public keys and RLS-scoped reads; gate privileged account/role operations on a confirmed Edge Function contract.
- Learnings consumed: (none)
