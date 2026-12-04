# FINVOYAGE Central Admin Website — Security & Integration Audit Walkthrough

# Security Summary

## 1. Repaired Vulnerabilities & Codebase Hardening

1. **Removed Hardcoded Super Admin Authorization Bypasses (Client, Edge Functions, and PostgreSQL RLS)**
   - **Previous Risk**: `verifyUserAdminRole()` (`src/lib/authService.ts`), Edge Functions (`create-admin-user`, `manage-admin-mfa`, `send-fcm-broadcast`), and SQL helper `public.is_super_admin()` checked hardcoded email allowlists (`skimraiali786@gmail.com`, `finvoyage2026@gmail.com`, `skgaffarali667@gmail.com`, `admin@finvoyage.in`), allowing deactivated or removed accounts (`admin_users.is_active = false`) to retain Super Admin access.
   - **Fix Applied**:
     - `src/lib/authService.ts` (`312-386`): Removed `isDesignatedSuperAdminEmail(emailLower)` from `verifyUserAdminRole()`. Now queries `public.admin_users` **first** and immediately denies authentication if `is_active === false`, before evaluating server-set `user.app_metadata?.role === 'super_admin'`.
     - `supabase/functions/create-admin-user/index.ts` (`159-188`), `supabase/functions/manage-admin-mfa/index.ts` (`124-153`), `supabase/functions/send-fcm-broadcast/index.ts` (`174-215`): Removed `DESIGNATED_SUPER_ADMINS` authorization bypasses and rejected callers whose `admin_users.is_active === false` (`explicitlyDisabled`) even if `app_metadata` contains `super_admin`.
     - `src/lib/sqlScripts.ts` (`95-123`), `supabase/migrations/20261124_01_rbac_booking_wallet_atomic_rpcs.sql` (`95-123`), `supabase/migrations/20261124_finvoyage_booking_payment_repair.sql` (`205-233`), `supabase/migrations/20261127_06_security_and_contract_repairs.sql` (`41-67`), and `supabase/migrations/20261204_07_canonical_contract_rls_and_apk_alignment.sql` (`349-374`): Updated `public.is_super_admin()` to require `aal = 'aal2'`, explicitly block any row with `coalesce(d.is_active, true) = false`, and remove hardcoded email allowlists.

2. **Replaced Wildcard CORS (`*`) on Privileged Admin Edge Functions**
   - **Previous Risk**: `create-admin-user`, `manage-admin-mfa`, and `send-fcm-broadcast` returned `Access-Control-Allow-Origin: *`.
   - **Fix Applied**: Replaced wildcard CORS with `buildCorsHeaders(req)` + `Vary: Origin` allowing `https://update.finvoyage.in`, `https://finvoyage.in`, `http://localhost:3000`, `http://127.0.0.1:3000`, `https://*.scf.usercontent.goog`, and `ADMIN_ALLOWED_ORIGINS` env overrides (`mobile-auth-bridge` retains `*` intentionally as the public APK auth endpoint).

3. **Fixed JavaScript Template Literal Regex Corruption in Generated PostgreSQL SQL (`src/lib/sqlScripts.ts`)**
   - **Previous Risk**: 23 occurrences of single-escaped `'\D'` and `'\s+'` inside JS template strings in `buildMasterSystemMigrationSql()` dropped the backslash at runtime, emitting literal `'D'` (corrupting 10-digit `+91` mobile normalization across `record_user_heartbeat`, `adjust_fundora_wallet_atomic`, `process_fundora_withdrawal_atomic`, `submit_booking_payment_atomic`, and `wallet_transactions` RLS) and literal `'s+'` (stripping lowercase `'s'` instead of whitespace in UTR duplicate guards).
   - **Fix Applied**: Properly double-escaped all 23 occurrences to `'\\D'` and `'\\s+'` in `src/lib/sqlScripts.ts`. Verified `buildMasterSystemMigrationSql(null)` now outputs 0 corrupted patterns and 29 valid `'\D'` + 10 valid `'\s+'` patterns.

4. **Preserved Admin Suspend/Deactivate Capability in Migration 07 Column-Level Protection**
   - **Previous Risk**: `20261204_07_canonical_contract_rls_and_apk_alignment.sql` revoked `UPDATE (is_active, is_blocked, is_deactivated)` from both `anon` and `authenticated`, which would break `toggleUserBlockStatus()` (`src/lib/finvoyageService.ts:1533`) and `toggleUserDeactivation()` (`src/lib/finvoyageService.ts:1575`).
   - **Fix Applied**: `20261204_07` (`375-445`) and `src/lib/sqlScripts.ts` (`991-1045`) revoke `SELECT (password_hash)` and `UPDATE (password_hash, wallet_balance, total_earning, role, referred_by)` from `anon, authenticated`, while revoking `UPDATE (is_active, is_blocked, is_deactivated, account_status, admin_notes)` from `anon` only — keeping `authenticated` strictly guarded by the AAL2-enforced `guard_user_sensitive_columns()` `BEFORE UPDATE` trigger.

5. **Aligned Legacy Package ID & Blocked Non-HTTP APK Download URLs**
   - Updated `supabase/migrations/20261124_03_notifications_support_app_config.sql:520` and `supabase/migrations/20261124_finvoyage_booking_payment_repair.sql:12` from `in.finvoyage.app` to `com.aistudio.finvoyage.bktix`.
   - Hardened `getAndroidDownloadUrl()` (`src/lib/apkUtils.ts:216-234`) to allow only `https:` and `http:` schemes, blocking `javascript:` and `data:` XSS vectors.

## 2. Residual Risks & External Dependencies

- **Unpatched Transitive Advisory (`bun audit`)**: `ws@8.22.1` (High DoS advisory `GHSA-37g9-w4hg-h9qr`) via `@google/genai@^2.4.0` in `package.json`. `@google/genai` is unused anywhere in `src/`, `server.ts`, or `supabase/functions/`, so it is not bundled into runtime client code.
- **Undeployed Backend Artifacts**: All SQL migrations (`supabase/migrations/*.sql`) and Edge Functions (`supabase/functions/*`) were audited and repaired locally only; **none** have been executed or deployed to live Supabase (`qpotumngfypjpaazbdgz`) during this turn.
- **Live Supabase Verification Status**: `scripts/verify-supabase-connection.ts` reported `[BLOCKED]` because `VITE_SUPABASE_ANON_KEY` is absent from the offline sandbox environment.

---

## PoC Verification

All 18 automated unit and security-regression assertions in `tests/finvoyageRepairs.test.ts` pass (`npx tsx --test tests/finvoyageRepairs.test.ts`):

- **Exploit Blocked — Disabled Admin & Hardcoded Email Bypass**:
  - Test `#15` (`Security Hardening: verifyUserAdminRole and Edge Functions remove hardcoded Super Admin email bypass and wildcard CORS`) confirms `verifyUserAdminRole` evaluates `public.admin_users` before `app_metadata`, rejects `is_active === false`, and does not invoke `isDesignatedSuperAdminEmail`; confirms Edge Functions forbid wildcard CORS `*` and `DESIGNATED_SUPER_ADMINS`.
  - Test `#16` (`Security Hardening: SQL is_super_admin() rejects disabled admin_users rows without hardcoded email bypass`) verifies across all 5 SQL RBAC files that `public.is_super_admin()` rejects `coalesce(d.is_active, true) = false` and omits hardcoded email lists.
- **Exploit Blocked — Corrupted SQL Regex & Permission Breakage**:
  - Test `#17` executes `buildMasterSystemMigrationSql(null)` and asserts zero `'D'`/`'s+'` regex drops, `>= 20` `\D` phone regexes, `>= 8` `\s+` UTR regexes, `com.aistudio.finvoyage.bktix` CHECK constraint in Migration 03, and non-breaking `anon`-only `UPDATE` revocations on `is_blocked`/`is_deactivated` in Migration 07.
- **Exploit Blocked — `javascript:` / `data:` APK URL Injection**:
  - Test `#18` verifies `getAndroidDownloadUrl('javascript:alert(1)', 'app.apk') === ''` and `getAndroidDownloadUrl('data:text/html,...', 'app.apk') === ''` while preserving valid Supabase Storage `https:` download URLs.
- **Build & Typecheck**:
  - `compile_applet` (`vite build`): **Passed**
  - `lint_applet` (`tsc --noEmit`): **Passed**
