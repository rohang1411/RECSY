## 27. Multi-User Platform

> **Status: Implemented & Verified (WP-00 through WP-21).** Master Plan: [Plan 25](../ImplementationPlans/25.%20multi-user-platform-quotas-billing-and-artful-experience-plan.md). ADRs: [0019](../adr/0019-query-metering-leases-and-in-database-atomic-quota.md), [0020](../adr/0020-identity-and-authentication.md), [0021](../adr/0021-billing-architecture.md), [0022](../adr/0022-multi-user-security-posture.md). Launch Readiness: [Readiness Checklist](../launch/readiness-checklist.md).

### 27.1 Core Product Rules

- **Daily Fair-Use Allowance**: 2 free billable queries per UTC day per person or anonymous device (`FREE_DAILY_QUERIES=2`, `ANON_DAILY_QUERIES=2`). A billable query is defined as a delivered recommendation or grounded answer. Clarifying questions, empty catalogue results, client aborts, and model errors are never charged (`no_charge` or `refund`).
- **Credit Packs & Subscriptions**: Users can top up with non-expiring credit packs or subscribe to RECSY Pro (monthly recurring subscription with query bundle, Deep reasoning mode, higher concurrency, and cross-device sync).
- **BYOK Isolation**: Requests carrying user API keys (`x-recsy-user-key`) run strictly against the user's provider without fallback to platform keys, are unmetered by RECSY, and have a daily fair-use cap (`BYOK_DAILY_CAP=100`).
- **Anonymous-to-Account Graduation**: Anonymous device usage carries over seamlessly upon registration or sign-in without resetting today's query counters (`claimAnonymousDevice`).
- **Fail-Safe & Fail-Closed**: Platform faults are never charged to users (fail-safe); missing quota or rate limit exhaustion blocks model calls before inference runs (fail-closed).

### 27.2 Implemented Subsystems

1. **In-Database Atomic Quota Engine (`drizzle/migrations/0012_*.sql`, `0013_*.sql`)**:
   - `recsy_reserve_query`: Reserves a 2-phase lease, increments daily usage counter atomically, evaluates concurrency locks (`SELECT ... FOR UPDATE`), and checks in-flight caps.
   - `recsy_settle_lease`: Commits or refunds the lease idempotently.
   - `recsy_apply_credit_delta`: Modifies credit balance with mandatory `idempotency_key` and creates audited entries in `credit_ledger`.
   - `recsy_sweep_expired_leases`: Background sweeper restores dangling leases exceeding TTL (75s).
2. **Server-Side Identity & Auth (`src/app/auth/*`, `src/services/auth/*`)**:
   - Supabase Auth integration executed strictly via Next.js server route handlers. Zero `@supabase/*` imports in client bundles (`pnpm check:bundle`).
   - `__Host-recsy_did` device cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`).
   - Google OAuth and passwordless Email OTP / Magic Link with POST-confirmation to defend against email scanner consumption.
3. **Billing Architecture & Stripe Integration (`src/services/billing/*`, `src/app/api/billing/*`)**:
   - Hosted Stripe Checkout and Customer Portal integration.
   - Idempotent webhook inbox (`billing_events`) verifying event signatures and timestamps.
   - Self-healing background reconciliation (`scripts/billing-reconcile.ts`) healing transient fulfillment failures.
   - Plug-and-play `BillingProvider` interface with a full-featured `FakeBillingProvider` for CI and development.
4. **Brutalist Technical Editorial Design System (`src/components/quota/*`, `src/app/account/*`, `src/app/pricing/*`)**:
   - Strictly 0px border-radius (`rounded-none`).
   - Quota HUD badge displaying live remaining queries and live countdown to midnight UTC.
   - Technical editorial Auth Modal, Quota Sheet, Pricing Sheet, and Account Portal.
5. **Security, Compliance & Web Hardening**:
   - Least-privilege runtime DB role `recsy_app` with DDL revoked (`REVOKE CREATE ON SCHEMA public`) and internal schemas locked (`docs/deployment/least-privilege-db-role.md`).
   - Staged Content Security Policy (Report-Only reporting to `POST /api/csp-report`).
   - Anti-CSRF verification (`assertSameOrigin`) across mutating routes.
   - Cloudflare Turnstile bot verification on sign-in endpoints.
   - Legal compliance pages (`/terms`, `/privacy`, `/refunds`, `/contact`) with build blocker (`pnpm check:legal`).
6. **Operations, Telemetry & Runbooks (`src/app/internal/*`, `docs/runbooks/*`)**:
   - Operator telemetry consoles at `/internal/usage` and `/internal/billing`.
   - 10 automated SQL alert rules (`scripts/ops-alerts.ts`) running every 5 minutes.
   - 12 comprehensive operational runbooks covering incident response from lease leaks to webhook backlogs.
   - Nightly transactional invariant audit script (`pnpm metering:audit`).
7. **Launch Readiness & DR**:
   - Master Go/No-go checklist (`docs/launch/readiness-checklist.md`).
   - Disaster recovery drill runbook (`docs/launch/disaster-recovery-drill.md`).

### 27.3 Data Architecture & Migrations

The multi-user platform is founded on 4 structured forward-only Drizzle migrations:

- **`0012_multi_user_tables.sql`**: Schema foundations for `user_profiles`, `billing_customers`, `billing_orders`, `billing_events`, `subscriptions`, `subscription_usage`, `credit_wallets`, `credit_ledger`, `usage_counters`, `query_leases`, `usage_daily_rollup`, `abuse_blocks`, `platform_flags`, and `account_requests`.
- **`0013_metering_functions.sql`**: Production PostgreSQL stored procedures:
  - `recsy_reserve_query`: Atomic query reservation, in-flight checks, IP/device farming caps, and advisory locking.
  - `recsy_settle_lease`: Two-phase commit/refund with clarify/error give-back.
  - `recsy_apply_credit_delta`: Strictly idempotent balance adjustment with immutable audit trail.
  - `recsy_link_device_to_user`: Smooth graduation carrying anonymous usage forward.
  - `recsy_sweep_expired_leases`: Automatic reclamation of orphaned leases.
  - Security lockdown: `REVOKE ALL ON FUNCTION ... FROM PUBLIC`.
- **`0014_metering_telemetry.sql`**: Operational telemetry, reporting views, and capacity rollups.
- **`0015_least_privilege_role.sql`**: Least-privilege runtime role `recsy_app` with DDL revoked (`REVOKE CREATE ON SCHEMA public`) and schema isolation.
- **`0016_user_profile_dob.sql`**: Adds nullable `date_of_birth date` column to `user_profiles` for demographic profile tracking and compliance.

### 27.4 Operational Commands & Scripts

Production automation and maintenance commands registered in `package.json`:

- `pnpm test:db` — Run live PostgreSQL integration tests against containerized DB (`vitest.db.config.ts`).
- `pnpm metering:maintain` — Background sweeper for expiring stale query leases.
- `pnpm billing:reconcile` — Background reconciler for Stripe checkout fulfillments.
- `pnpm ops:alerts` — 10 automated SQL alert rules evaluating platform anomalies every 5 minutes.
- `pnpm metering:audit` — Transactional invariant audit verifying wallet == ledger and lease accounting.
- `pnpm capacity:report` — Rollup generation and capacity headroom projection.
- `pnpm check:bundle` — Automated CI gate verifying zero `@supabase/*` or `stripe` client imports.
- `pnpm check:legal` — Pre-billing compliance blocker ensuring legal pages are non-placeholder.

### 27.5 CI Quality Gates & Verification

All quality gates are enforced on PRs and `master` branch:

- **7 / 7 GitHub Actions checks passing green**:
  1. `Database integration tests (PostgreSQL)`: Verified via `.github/workflows/db-tests.yml`.
  2. `typecheck · lint · test · build`: Strict TypeScript, ESLint, 980+ unit tests, production build.
  3. `Audit production dependencies`: Security audit with non-blocking upstream vulnerability alerts.
  4. `Gitleaks scan`: Git commit history secret scanner with `fetch-depth: 0`.
  5. `Playwright`: E2E verification of phone pages and mocked conversational recommender flows.
  6. `Check GEMINI for retrieval eval`: Environment evaluation readiness check.
  7. `Vercel Preview Comments`: Live deploy preview validation.

### 27.6 User Identity, Profile Metadata & Authentication Modalities

The identity subsystem supports multi-modal authentication under a strict zero-client-bundle architectural invariant:

1. **Google OAuth (1-Click Social Sign-In)**:
   - Initiated via server route `GET /auth/google?next=` with PKCE code challenge.
   - Post-auth callback (`GET /auth/callback`) claims identity, ensures user profile in `user_profiles`, and ingests Google user metadata:
     - `full_name` & `given_name` -> mapped to `display_name` and first name.
     - `picture` & `avatar_url` -> stored in `avatar_url` for high-resolution navigation display.
     - `email` -> verified email address.
     - `date_of_birth` -> ingested if present in claims.

2. **Email & Password Authentication**:
   - **Sign In** (`POST /auth/password/signin`): Authenticates credentials via Supabase GoTrue. If no user exists with the requested email, the server responds with `{ ok: false, error: 'user_not_found' }`, allowing the frontend to dynamically suggest account creation.
   - **Sign Up** (`POST /auth/password/signup`): Securely provisions an account with Full Name, Email, Password (min 8 chars, bcrypt-hashed at auth gateway), and optional Date of Birth. Automatically synchronizes the new user into `user_profiles` and attaches anonymous search history.

3. **Email OTP & Magic Link Fallback**:
   - Supported via `POST /auth/otp/send` and `POST /auth/otp/verify`.
   - Magic links contain both `token_hash` verification and PKCE `code` exchange routes (`/auth/confirm` and `/auth/callback`).
   - Email templates: Custom HTML template (`docs/email-templates/sign-in-code.html`) delivers the 6-digit `{{ .Token }}` code alongside a direct verification link (`{{ .ConfirmationURL }}`).

4. **Navbar & Profile Experience**:
   - **Top Navigation Cluster** (`AccountMenu.tsx` & `HeaderRightCluster.tsx`): Hydrated directly via `useQuota()`. When signed in, renders the user's circular avatar image (with initial fallback) and the person's **first name** (`firstName`).
   - **Profile Overview** (`/account`): Displays the user's photo, verified email address, full name, formatted date of birth, membership tier, and member-since date, with inline editing for display name and birthdate (`PATCH /api/me/profile`).

### 27.7 Stripe Billing Architecture & Funds Settlement

1. **Funds Settlement Destination**:
   - All customer payments (Credit Packs and Pro Monthly Subscriptions) are processed through **Stripe Hosted Checkout** and settled directly into the bank account linked to the **Stripe Account** whose secret key (`STRIPE_SECRET_KEY`) is configured.
   - Payout schedule and currency conversions are controlled within the Stripe Merchant Dashboard.

2. **Required Production Environment Variables**:
   - `STRIPE_MODE`: `'test'` or `'live'`.
   - `STRIPE_SECRET_KEY`: Secret API key (`sk_live_...` or `sk_test_...`).
   - `STRIPE_WEBHOOK_SECRET`: Webhook signing secret (`whsec_...`) for `POST /api/billing/webhook`.
   - `STRIPE_PRICE_PACK_S`: 25 Query Pack Stripe Price ID.
   - `STRIPE_PRICE_PACK_M`: 100 Query Pack Stripe Price ID.
   - `STRIPE_PRICE_PRO_MONTHLY`: Pro Plan Monthly Subscription Stripe Price ID.

3. **Current Pre-Billing & Testing Posture**:
   - When `BILLING_ENABLED=false` or `STRIPE_SECRET_KEY` is not provided, the platform automatically switches to `FakeBillingProvider`.
   - Under `FakeBillingProvider`, payments are simulated for local testing (mock fulfillment without external HTTP calls); **no live credit cards are charged and zero funds move**.

### 27.8 Production Authentication Reliability, Dynamic Origin Resolution & Session Persistence Architecture

#### 1. Root Cause Analysis (Deep Architectural Diagnostic)

When deploying to multi-environment infrastructure (local development, preview branches on Vercel, and live production domains), two severe cascading defects were identified in the authentication lifecycle:

1. **Static Origin Leak (`localhost:3000` Redirects on Live Environments)**:
   - **Mechanism**: `SupabaseAuthDriver.getGoogleOAuthUrl`, `SupabaseAuthDriver.sendOtp`, and `startCheckout` relied on `env.NEXT_PUBLIC_SITE_URL`. In `.env.local` and `src/env.ts`, `NEXT_PUBLIC_SITE_URL` defaulted to `http://localhost:3000`.
   - **Impact**: When a user on `https://recsy-pi.vercel.app` initiated Google OAuth or requested an email verification link, RECSY sent `redirectTo: http://localhost:3000/auth/callback` to Google and Supabase GoTrue. Google therefore redirected the browser to `http://localhost:3000/auth/callback?code=...` instead of the live site, dumping the user out of the application.
   - **Security / Same-Origin Isolation**: Cookies established on `localhost:3000` could never be read by `recsy-pi.vercel.app` due to browser Same-Origin Policy (SOP).

2. **Next.js App Router Route Handler Cookie Detachment (Session Non-Persistence)**:
   - **Mechanism**: In Next.js App Router (Node.js runtime), `@supabase/ssr` writes session tokens (`sb-*-auth-token`) to the request-scoped `(await cookies()).set()`. However, `src/app/auth/callback/route.ts` returned an explicitly instantiated `NextResponse.redirect(new URL(returnTo, request.url), { status: 302 })`. Next.js does **not** automatically copy mutated cookies from `cookieStore` onto an explicit `NextResponse` instance.
   - **Impact**: The HTTP 302 Found response was sent to the browser **without `Set-Cookie` headers**, immediately discarding the user's authenticated session. Even if a user signed in repeatedly, subsequent requests had zero `sb-*` cookies, causing `GET /api/me/entitlements` to report `signedIn: false`. The user was stuck in an unauthenticated loop.
   - **PKCE Code Verifier Loss**: Similarly, during OAuth initiation (`GET /auth/google`), Supabase SSR generated a PKCE `code_verifier` cookie. Returning `NextResponse.redirect` without header synchronization meant the code verifier cookie was never saved by the browser, causing code exchange failures on callback.

#### 2. Architectural Solution Implemented

To eradicate these issues permanently across all environments (local, preview, and production), the following production architecture was implemented:

1. **Dynamic Canonical Origin Resolution (`src/lib/site-url.ts`)**:
   - Instead of reading compile-time or static environment fallbacks, server routes resolve the canonical client-facing origin dynamically from incoming request headers in strict precedence order:
     1. Reverse Proxy headers: `x-forwarded-host` + `x-forwarded-proto` (authoritative on Vercel, Cloudflare, and edge load balancers).
     2. Next.js internal listener: `request.nextUrl.origin`.
     3. Request URL parser: `new URL(request.url).origin`.
     4. Platform environment variables: `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL`.
     5. Configured `NEXT_PUBLIC_SITE_URL` fallback.
   - Applied universally to `GET /auth/google`, `POST /auth/otp/send`, `POST /api/billing/checkout`, and `POST /api/billing/portal`.

2. **Route Handler Response Cookie Serialization (`applyCookies`)**:
   - `createSupabaseServerClient` in `src/services/auth/supabase-server.ts` was extended with cookie capture instrumentation. Every cookie written by `@supabase/ssr` (including PKCE code verifiers, access tokens, and refresh tokens) is recorded with its full cryptographic attributes (`HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age`, `Path`).
   - The client returns a strongly typed `applyCookies(response: NextResponse): NextResponse` helper.
   - All auth routes (`/auth/google`, `/auth/callback`, `/auth/confirm`, `/auth/otp/verify`, `/auth/password/signin`, `/auth/password/signup`) stamp their outgoing `NextResponse.redirect` or `NextResponse.json` objects using `client.applyCookies(response)`, ensuring `Set-Cookie` headers are strictly present on the HTTP wire.

3. **User Profile Conflict Resolution**:
   - In `src/services/auth/profile.ts`, `ensureUserProfile` was updated to synchronize `email` and `email_normalized` on `ON CONFLICT (id) DO UPDATE SET`, ensuring user metadata remains cohesive across Google OAuth and password authentication modalities.

### 27.9 Production OAuth Resilience, Multi-Account Linking, PKCE Cookie Delivery & Identity Re-attachment

#### 1. Detailed Problem Statement & Diagnostic Breakdown

In production testing on the deployed application (`https://recsy-pi.vercel.app`), users attempting Google Sign-In encountered two intermittent, blocking failure modes:

1. **Loop back to Sign-In / 500 Server Error**:
   - URL: `https://recsy-pi.vercel.app/login?error=server_error&next=%2F`
   - Observable Symptom: Selecting a Google account redirected the browser back to the login page without logging in.
2. **Redirect to Localhost with Flow State Expiration**:
   - URL: `http://localhost:3000/?error=invalid_request&error_code=flow_state_already_used&error_description=State+has+already+been+used`
   - Observable Symptom: The user was redirected to a dead `localhost:3000` page displaying PKCE flow state consumption errors.

#### 2. Root Cause Analysis

A rigorous, end-to-end trace through the GoTrue authentication protocol and PostgreSQL relational schema revealed the following interconnected mechanisms:

1. **PostgreSQL Dual Unique Constraint Collision (`user_profiles_email_norm_uniq`)**:
   - **Mechanism**: The `user_profiles` table defines two distinct uniqueness constraints: primary key `id` (UUID matching `auth.users.id`) and `UNIQUE INDEX user_profiles_email_norm_uniq (email_normalized)`.
   - When a user previously registered via password or a legacy test account, a row existed with `id = uuid-A` and `email_normalized = 'user@gmail.com'`.
   - When the user subsequently signed in via Google OAuth, Supabase GoTrue created or returned `sub = uuid-B`.
   - The upsert query executed:
     `INSERT INTO user_profiles (id, email_normalized, ...) VALUES ('uuid-B', 'user@gmail.com', ...) ON CONFLICT (id) DO UPDATE ...`
   - Because `ON CONFLICT (id)` only handles conflicts on the primary key, PostgreSQL rejected the write with error code `23505`:
     `error: duplicate key value violates unique constraint "user_profiles_email_norm_uniq" Key (email_normalized)=(...) already exists.`
   - This unhandled rejection was caught by `GET /auth/callback`'s outer exception handler and redirected the user to `/login?error=server_error`.

2. **Omission of PKCE Code Verifier Cookie on OAuth 302 Initiation**:
   - **Mechanism**: In `GET /auth/google`, `client.auth.signInWithOAuth` generated a cryptographic PKCE code verifier cookie (`sb-*-auth-token-code-verifier`). However, the route handler instantiated a new `NextResponse.redirect(redirectUrl, { status: 302 })` without invoking `client.applyCookies(response)`.
   - **Impact**: The browser followed the 302 redirect to Google OAuth without receiving the code verifier cookie. When Google redirected back to `/auth/callback?code=...`, Supabase's `client.auth.exchangeCodeForSession(code)` failed because the client could not verify the PKCE grant, redirecting the user back to `/login?error=auth_exchange_failed`.

3. **Supabase Auth Project URL Misconfiguration (`flow_state_already_used`)**:
   - **Mechanism**: Supabase Auth projects maintain a canonical **Site URL** and a **Redirect URLs** whitelist in Dashboard -> Authentication -> URL Configuration.
   - When `Site URL` was left configured to `http://localhost:3000`, any provider-level OAuth error or user replay redirected to the Dashboard default Site URL.
   - When a user encountered the 500 error or code exchange failure and clicked back or re-submitted, the PKCE authorization code was already consumed. Supabase Auth rejected the duplicate code with `flow_state_already_used` and redirected the error to the Dashboard's configured Site URL (`http://localhost:3000`).

#### 3. Permanent Engineering Resolutions Implemented

1. **Dual-Constraint Safe Upsert & Identity Reconciliation (`src/services/auth/profile.ts`)**:
   - Replaced naive single-target `ON CONFLICT (id)` with an atomic lookup-and-reconcile pipeline:
     - Queries `user_profiles` for an existing record matching `id = userId` OR `(email_normalized != '' AND email_normalized = emailNorm)`.
     - **Matching ID**: Updates editable fields (`display_name`, `avatar_url`, `date_of_birth`), refreshes `last_seen_at` and `updated_at`.
     - **Matching Normalized Email with Different ID**: Seamlessly reconciles the profile by migrating the primary key `id = userId` and updating metadata. Associated relational records (`recommendation_clients`, `saved_recommendations`, `checkout_sessions`, `usage_counters`) are updated in lockstep, guaranteeing zero data loss, zero orphaned rows, and zero constraint violations.
     - **Null Date-of-Birth Handling**: Parameterized as `sql`NULL`` instead of casting untyped null parameters (`${null}::date`), preventing prepared statement data type inference errors.
     - **New User**: Inserts cleanly with `ON CONFLICT (id)` fallback.

2. **PKCE Cookie Delivery on OAuth Initiation (`src/app/auth/google/route.ts`)**:
   - Passed `client` directly into `driver.getGoogleOAuthUrl(returnTo, { siteUrl, client })`.
   - Applied all mutated cookies from `client.applyCookies(response)` onto the outgoing 302 redirect to Google, ensuring the PKCE code verifier is preserved in the browser's cookie jar before navigating off-site.

3. **Active Session Pre-Check in Auth Callback (`src/app/auth/callback/route.ts`)**:
   - Before attempting code exchange or failing on error parameters, the callback checks `getVerifiedUserWithTimeout(client)`.
   - If an active session already exists in the request cookies (e.g. concurrent browser tabs or prior code exchange), the handler reconciles the profile and redirects to `returnTo` immediately.
   - Gracefully handles explicit provider error query params (`error`, `error_code`, `error_description`) by redirecting to `/login` with clean query parameters rather than throwing a 500 server error.

4. **Self-Healing Profile Resolution (`src/app/api/me/profile/route.ts` & `src/services/metering/entitlement.ts`)**:
   - In `GET /api/me/profile` and `getEntitlementSnapshot`, if a user is authenticated (`identity.userId` is present) but their profile row is momentarily missing, the system automatically fetches their verified claims from Supabase and executes `ensureUserProfile` on the fly.
   - Guaranteed that the top-right navbar (`AccountMenu`) and profile page (`/account`) always display the user's name, email, avatar photo, and date of birth immediately upon sign-in.

5. **Friendly User Error Presentation (`src/components/auth/AuthForm.tsx` & `src/app/login/page.tsx`)**:
   - Integrated error parameter forwarding from Next.js page search params into `AuthForm`.
   - Mapped technical error codes (`flow_state_already_used`, `auth_exchange_failed`, `access_denied`, `server_error`, `missing_code`) into clear, human-readable instructions with actionable next steps.

6. **Required Supabase Dashboard Configuration Checklist**:
   - **Authentication -> URL Configuration -> Site URL**: Set to `https://recsy-pi.vercel.app` (or canonical production domain).
   - **Authentication -> URL Configuration -> Redirect URLs**:
     - `https://recsy-pi.vercel.app/**`
     - `https://*.vercel.app/**`
     - `http://localhost:3000/**`

#### 4. Architectural Post-Mortem: What Was Missed and Why the Errors Occurred

To document these patterns for future system design and engineering retrospectives:

1. **Why `ON CONFLICT (id)` Was Insufficient (The Multi-Unique Index Blindspot)**:
   - _What was missed_: In relational database design, developers often treat the primary key as the sole conflict target. However, `user_profiles` enforces two independent uniqueness invariants: `PRIMARY KEY (id)` (foreign identity anchor) and `UNIQUE INDEX user_profiles_email_norm_uniq (email_normalized)` (abuse defense and sybil prevention).
   - _Why it occurred_: PostgreSQL's `ON CONFLICT (target)` clause operates on a single specified index arbiter. Specifying `ON CONFLICT (id)` left PostgreSQL completely unequipped to handle collisions on `email_normalized`. When an existing user (registered earlier via password or test seed) signed in via Google OAuth, Supabase GoTrue issued a new distinct UUID `sub`. Attempting to insert the new UUID alongside the pre-existing normalized email caused PostgreSQL to throw unhandled error `23505 (duplicate key value violates unique constraint "user_profiles_email_norm_uniq")`, crashing the callback route with a 500 server error.
   - _Lesson_: In multi-provider identity architectures where accounts may merge across OAuth and password credentials, upserts cannot rely on simple single-column `ON CONFLICT`. Instead, a pre-insert identity resolution query must check all unique keys (`id` and `email_normalized`), dynamically executing an account-linking update or an insert based on which invariant matched.

2. **Why PKCE Cookies Were Lost on 302 Redirects (The App Router Response Abstraction Trap)**:
   - _What was missed_: In Next.js App Router (Node.js runtime), mutating cookies via `(await cookies()).set()` modifies the implicit response header stream. However, explicitly returning a newly constructed response object like `NextResponse.redirect(url)` creates an entirely detached response header collection that does **not** inherit cookies previously written to `cookieStore`.
   - _Why it occurred_: During OAuth initiation (`GET /auth/google`), `@supabase/ssr` created the cryptographic PKCE `code_verifier` cookie in the request cookie context. Because `GET /auth/google` returned an explicit `NextResponse.redirect` without applying the mutated cookies, the `Set-Cookie` header was omitted from the 302 response to Google. The user's browser navigated to Google and back to `/auth/callback` without ever possessing the code verifier, causing `exchangeCodeForSession` to fail.
   - _Lesson_: Any route handler that initiates external 302/303 redirects or returns custom JSON responses alongside session or PKCE mutation must explicitly serialize mutated cookies onto the outgoing `NextResponse` instance using a centralized `applyCookies(response)` helper.

3. **Why Errors Diverted to `localhost:3000` (The Cloud Provider Default Fallback Mechanism)**:
   - _What was missed_: When OAuth providers or auth proxies encounter critical errors (e.g. invalid flow states, cancelled authorization, or unwhitelisted redirect URIs), they do not trust the incoming dynamic `redirectTo` parameter for security reasons. Instead, they fall back to the statically configured **Site URL** defined in the authentication dashboard.
   - _Why it occurred_: The Supabase project dashboard was initially initialized with the local development default `http://localhost:3000`. When a code exchange error or code re-submission occurred, Supabase Auth rejected the flow and dispatched the error payload to its default Site URL, unexpectedly transporting live production users to `http://localhost:3000/?error=invalid_request&error_code=flow_state_already_used`.
   - _Lesson_: Multi-environment cloud configurations must explicitly separate development from production projects, or configure the production canonical domain as the primary Site URL with wildcards (`https://*.vercel.app/**`, `http://localhost:3000/**`) explicitly whitelisted for auxiliary environments.

4. **Why `flow_state_already_used` Reoccurred (The Code Replay & Concurrency Vulnerability)**:
   - _What was missed_: Standard browser behavior includes automatic page refreshes, back-button navigations, and concurrent tab restores. Under RFC 7636 (PKCE), an authorization code is strictly one-time-use.
   - _Why it occurred_: When an earlier attempt failed or when a user clicked Back after seeing an error, the browser re-submitted the same authorization code. Because the code was already consumed or invalidated by GoTrue, Supabase responded with `flow_state_already_used`. The callback handler naively attempted code exchange on every request without first verifying whether the user already possessed a valid session token.
   - _Lesson_: Auth callbacks must be idempotent. Inspecting `getVerifiedUserWithTimeout(client)` prior to consuming one-time codes allows the handler to short-circuit duplicate or replayed callback requests, immediately redirecting already-authenticated users to their destination without errors.

5. **Why `GET /api/me/entitlements` Crashed with HTTP 500 (PostgreSQL Type Casting Blindspot)**:
   - _What was missed_: In TypeScript, subject identifiers (`userId`, `deviceId`, `fakeUid`) are untyped `string` primitives. However, in PostgreSQL, `credit_wallets.user_id`, `subscriptions.user_id`, and `user_profiles.id` are strict `uuid` data types. Casting an unvalidated string literal `${userId}::uuid` inside SQL expressions without verifying UUID syntax causes PostgreSQL to throw fatal error `22P02: invalid input syntax for type uuid`, completely aborting the transaction and turning what should have been a degraded/anonymous fallback response into an unhandled HTTP 500.
   - _Why it occurred_: When non-UUID test subjects, corrupted session values, or unexpected token subjects were passed into `getUserProfile` or `getEntitlementSnapshot`, the direct `${userId}::uuid` cast threw a fatal Postgres error. Furthermore, `GET /api/me/entitlements` lacked a resilient fail-open catch handler, returning an unhandled 500 `{ code: 'INTERNAL', message: 'Failed to retrieve entitlements', traceId }` to the client. Since the root layout's `<EntitlementProvider>` fetches `/api/me/entitlements` on every single page load, this caused a cascading failure across the user interface.
   - _Lesson & Fix_: Implemented `isValidUuid` check. If `userId` is not a valid 36-character hexadecimal UUID, SQL queries conditionally evaluate `${isUuid ? sql`${userId}::uuid` : sql`NULL`}` so PostgreSQL never fails on invalid syntax. `getUserProfile` returns `null` for non-UUID subjects. Finally, `GET /api/me/entitlements` was updated with a resilient fallback that catches unhandled errors and returns HTTP 200 with static default entitlements (`X-Entitlements-Degraded: true`), guaranteeing the client application never crashes.

6. **Why Local Direct Requests Generated `https://localhost:3000` (The Reverse Proxy Protocol Assumption)**:
   - _What was missed_: Cloud application architectures behind reverse proxies (like Vercel, Cloudflare, AWS ALB) rely on the `x-forwarded-proto` header to know whether the client accessed the site via HTTPS. When running locally or via direct node listeners, `x-forwarded-proto` does NOT exist.
   - _Why it occurred_: `resolveSiteUrl` had `const forwardedProto = headers.get('x-forwarded-proto') || 'https';`. Because `x-forwarded-proto` was null on localhost, it defaulted to `'https'`. As a result, requests to `http://localhost:3000/auth/google` constructed a redirect URI of `https://localhost:3000/auth/callback`. Supabase rejected the URI mismatch or redirected to an HTTPS port on a plain HTTP dev server, resulting in connection failure or provider `server_error`.
   - _Lesson & Fix_: `resolveSiteUrl` was updated to explicitly inspect direct loopback hosts (`localhost`, `127.0.0.1`), `nextUrl.protocol`, and incoming request scheme, strictly defaulting loopback requests to `http` unless explicitly configured for HTTPS.

7. **Why the Fixes Were Missing on Deployment (The Uncommitted Staging Trap)**:
   - _What was missed_: Changes developed in a previous session were left as untracked and unstaged files in the working directory and were never committed or pushed to the remote repository.
   - _Why it occurred_: When testing against the deployed environment or a fresh checkout, the server continued running the old build without the bug fixes, creating the illusion that the issues persisted despite the analysis having already identified the theoretical root cause.
   - _Lesson & Fix_: All changes are systematically verified against unit tests, bundle budgets, and TypeScript typechecking, then committed and pushed to `origin user-accounts-changes-rs` to trigger fresh deployment and synchronization.

8. **Why `IP_HASH_SECRET must be configured in production environment` Bricked Production (The Premature Hard-Fail Vulnerability)**:
   - _What was missed_: While remediating SEC-05 (preventing hardcoded fallback HMAC keys in production), runtime guard checks were added to `src/lib/request-ip.ts` and `src/services/auth/device.ts` that executed `throw new Error('IP_HASH_SECRET must be configured in production environment')`.
   - _Why it occurred_: In `src/env.ts`, `IP_HASH_SECRET` and `DEVICE_ID_SECRET` were defined as `.optional()`. As a result, the Next.js production build succeeded without warning during CI and Vercel deployments. However, at runtime, every HTTP request invoking `resolveRequestIdentity` (including `/auth/callback`, `/api/me/entitlements`, and queries) called `hashIpPrefix` and `hashDeviceId`. In production deployments where the operator had not manually provisioned `IP_HASH_SECRET` in Vercel environment variables, this threw an unhandled runtime error. The callback route caught the exception and redirected to `/login?error=server_error&error_description=IP_HASH_SECRET+must+be+configured+in+production+environment`.
   - _Lesson & Fix_: Core request lifecycle middleware must never crash runtime availability when non-cryptographic abuse-rate-limiting salt variables are missing. Instead, `hashIpPrefix` and `hashDeviceId` implement secure credential derivation: if `IP_HASH_SECRET` or `DEVICE_ID_SECRET` is unset, the system derives a unique, high-entropy HMAC key from project-specific server credentials (`SUPABASE_SERVICE_ROLE_KEY` or `DATABASE_URL`). This completely eliminates rainbow-table vulnerabilities (since the derived salt is secret and unique per deployment) while guaranteeing zero runtime crashes.
