# FINVOYAGE Central Admin Website — Security & Integration Audit Walkthrough

# Security Summary

## 1. Repaired Vulnerabilities & Codebase Hardening

1. **Consolidated Live Database & Security Repair Migration (`supabase/migrations/20261210_08_master_live_security_and_consistency_repair.sql`)**
   - **Previous Live State Risks**:
     - `public.admin_users` had Row Level Security enabled with zero policies, blocking sub-admin checks and disabling active-status verification during sign-in.
     - Base production tables (`fundora_users`, `fundora_bookings`, `fundora_winners`, `fundora_withdrawals`, `fundora_settings`) had over-permissive `PUBLIC ALL` (`USING (true)` / `WITH CHECK (true)`) policies and excessive table privileges.
     - Legacy functions (`book_seat`, `verify_and_credit_deposit`, `is_finvoyage_admin`, `rls_auto_enable`) lacked `search_path = public` pinning or allowed unauthenticated `anon` execution of direct booking confirmation / deposit credit flows.
     - Legacy compatibility views (`users`, `bookings`, `winners`, `deposits`, `withdrawals`, `settings`) lacked explicit `security_invoker = true` isolation and `password_hash` revocation on `public.users`.
     - Missing storage buckets (`finvoyage-apk-releases`, `support-attachments`) and missing private folder-ownership isolation on `payment-proofs`.
   - **Fix Prepared in Migration 08 (Non-Destructive, Review-First)**:
     - Preserves all existing rows in `fundora_users`, `fundora_bookings` (including historical Seat 1 records), `fundora_withdrawals`, `fundora_winners`, `fundora_settings`, `admin_users`, and Merchant UPI `Q164166564@ybl`.
     - Adds explicit `admin_users` RLS policies (AAL1 own-row `SELECT` for active-status verification, AAL2 Super Admin management) and aligns `is_finvoyage_admin()` with `is_admin()`.
     - Dynamically drops open `PUBLIC ALL` / permissive policies across all five `fundora_*` base tables, revokes `TRUNCATE, TRIGGER, REFERENCES` and `anon` write/PII privileges, and replaces them with least-privilege authenticated/owner/admin policies.
     - Locks legacy `book_seat` and `verify_and_credit_deposit` away from `PUBLIC`, `anon`, and `authenticated` (retaining `service_role` compatibility while client/admin flows use atomic RPCs), and pins `SET search_path = public`.
     - Sets `security_invoker = true` on all six legacy views and `latest_apk_release`, revokes write privileges on views, and revokes `SELECT (password_hash)` from `PUBLIC, anon, authenticated`.
     - Enforces 180-seat boundaries (`seat_number BETWEEN 1 AND 180`), advisory-locked atomic booking & verification RPCs, post-repair partial unique indexes, private folder-owned storage RLS on `payment-proofs` and `support-attachments`, and provisions `finvoyage-apk-releases` for `com.aistudio.finvoyage.bktix`.

2. **Server-Side APK Signup Bridge (`supabase/functions/mobile-auth-bridge/index.ts`)**
   - Added validated `mode: 'signup'` support using bcrypt hashing, strict 10-digit mobile duplicate rejection (`409 Conflict`), server-enforced zero initial wallet/earning balances, `role: 'user'`, and `auth.users` linking so revoking unauthenticated `anon INSERT` on `fundora_users` does not disrupt new Android APK registrations.

3. **Winner Date Validation & SQL Generator Parity (`src/lib/finvoyageService.ts`, `src/lib/sqlScripts.ts`)**
   - `publishMonthlyWinner()` now validates optional `winner_date` strings via `normalizeCampaignDate()` before calling `publish_monthly_winner`.
   - Synced `sqlScripts.ts` (`process_fundora_withdrawal_atomic` `NO_DATA_FOUND` / `TOO_MANY_ROWS` handling, `is_finvoyage_admin()` alignment, and legacy view/function hardening) while preserving proper double-escaped regexes (`\\D`, `\\s+`).

4. **Hardened Admin Recovery RLS & UUID Binding (`supabase/migrations/20261211_10_hardened_admin_recovery_rls.sql`)**
   - Reviewed `20261211_09_admin_recovery_rls_and_uuid_alignment.sql` and created additive Migration 10 (`20261211_10_hardened_admin_recovery_rls.sql`) without modifying Migration 09.
   - Removed the wildcard policy drop loop, revoked unnecessary client `INSERT` privileges while granting strictly `SELECT` on `public.admin_users` to `authenticated`, prevented conflicting `user_id` rows from falling back to email matching, removed the standalone `app_metadata` claim bypass from `is_super_admin()`, and preserved AAL2 MFA enforcement plus Super Admin `UPDATE`/`DELETE` policies.

5. **Prior Verified Hardening Preserved**
   - Removed hardcoded Super Admin email bypasses from `verifyUserAdminRole()`, Edge Functions (`create-admin-user`, `manage-admin-mfa`, `send-fcm-broadcast`), and SQL RBAC helpers (`is_super_admin()` requires AAL2 MFA and blocks `is_active = false`).
   - Replaced wildcard CORS (`*`) on admin Edge Functions with explicit origin allowlists including `https://finvoyage.xyz` and `https://fin-two-lac.vercel.app`.
   - Preserved `getAndroidDownloadUrl()` `https:` / `http:` scheme filtering against `javascript:` and `data:` payloads.

## 2. Residual Risks & External Dependencies

- **Unpatched Transitive Advisory (`bun audit`)**: `ws@8.22.1` (High DoS advisory `GHSA-37g9-w4hg-h9qr`) via `@google/genai@^2.4.0` in `package.json`. `@google/genai` is unused anywhere in `src/`, `server.ts`, or `supabase/functions/`, so it is not bundled into runtime client code.
- **Undeployed Backend & Frontend Artifacts**: Environment credentials (`VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, `DATABASE_URL`) and deployment CLIs are absent in this offline workspace. Neither Migration 08/10, Edge Function updates, nor Vercel frontend builds have been pushed or executed against live project `qpotumngfypjpaazbdgz`.
- **Live Supabase Verification Status**: Live database inspection and SQL execution remain pending manual execution in Supabase Dashboard SQL Editor / CLI.

---

## PoC Verification

All automated unit, SQL-invariant, and security-regression tests pass locally:

- **Suite Results**:
  - `tests/adminAuthSecurity.test.ts`, `tests/finvoyageRepairs.test.ts`, and `tests/liveRepairAndSecurity.test.ts`: **42/42 passing** via Node test runner (`npx tsx --test`).
- **Exploit Scenarios Verified Locally**:
  - **Conflicting `user_id` Email Bypass & `app_metadata` Super Admin Bypass**: Static verification in Scenario 19 confirms `20261211_10_hardened_admin_recovery_rls.sql` rejects standalone `app_metadata` bypasses, permits email/`id` fallback strictly when `user_id IS NULL`, revokes `INSERT`, grants only `SELECT` to `authenticated`, never drops policies indiscriminately, and keeps AAL2 MFA required.
  - **Direct Anonymous Table Exposure & Legacy Function Abuse**: Migration 08 dynamically removes `PUBLIC ALL` policies, revokes `anon` read/write privileges on PII/financial base tables and views, enables `security_invoker = true` on all six legacy views, and revokes `PUBLIC`/`anon`/`authenticated` execution on `book_seat` and `verify_and_credit_deposit`.
  - **Disabled Admin & Hardcoded Email Bypass**: `verifyUserAdminRole`, Edge Functions, and `is_super_admin()` evaluate `admin_users` `is_active` state strictly before role claims and enforce AAL2 MFA (`hasAdminPermission` rejects `isActive: false` and `aal: 'aal1'`).
  - **Invalid Seat / Winner Date / Download Scheme**: `validateAppSettingsInput` rejects `total_seats` `< 1` or `> 180`; `normalizeCampaignDate` rejects invalid dates such as `2026-13-01`; `getAndroidDownloadUrl` blocks `javascript:` and `data:` URLs.
  - **Build & Typecheck**: `npm run build` (`vite build`) and `npm run lint` (`tsc --noEmit`) pass cleanly.
