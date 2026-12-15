# IP & Device Account Limit — Temporary Deactivation & Reactivation Guide

**Status:** `DISABLED` (Temporarily Deactivated)  
**Tracking Marker:** `IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED`  
**Migration:** `supabase/migrations/028_temporarily_disable_ip_account_limit.sql`  
**Scope:** One-account-per-IP / Two-account-per-device registration limit only.

---

## 1. Rationale

Mavly previously enforced a restriction that prevented more than 2 accounts from registering from the same device / IP address cluster (`DEVICE_ACCOUNT_LIMIT_REACHED`).

In real-world usage, this policy caused false positives:
- Legitimate users sharing a household, school, university, co-working, or corporate Wi-Fi network share a single public IP address.
- Multiple legitimate signups from the same IP network were blocked immediately with `DEVICE_ACCOUNT_LIMIT_REACHED` or `UNRESERVED_AUTH_SIGNUP`.
- Legitimate users switching browsers or using privacy plugins faced account creation failure.

To unblock legitimate user growth and allow onboarding without disruption, the IP/device registration restriction has been temporarily disabled.

---

## 2. Active Security Protections (Not Disabled)

All other security, anti-abuse, and rate-limiting protections remain **100% active**:

1. **Attempt Velocity & IP Rate Limiting:**
   - 100 signup attempts per hour per IP hash (`RATE_LIMITED` / `SIGNUP_RATE_LIMIT`).
   - 15 signup attempts per 10 minutes per device token.
2. **Disposable Email Blocking:**
   - Blocks over 35 known temporary / burner email domains (`DISPOSABLE_EMAIL_BLOCKED`).
3. **Bot & Threat Protection:**
   - High-entropy device signaling, WebGL, and canvas hashing.
   - IP intelligence scoring (VPN, Tor, Datacenter detection).
   - Proof-of-Work challenge verification (`SECURITY_CHALLENGE_REQUIRED`).
4. **Auth Flow Integrity:**
   - Server-signed HMAC webhooks for Supabase Before User Created hooks.
   - PKCE flow validation, state checking, and one-time reservation claim guards.

---

## 3. Affected Files & Components

| Component | File Path | Description |
| :--- | :--- | :--- |
| **Database Migration** | `supabase/migrations/028_temporarily_disable_ip_account_limit.sql` | Re-defines `register_or_verify_device_account`, `reserve_mavly_device_signup`, and `claim_mavly_device_signup` with device limit checks commented out. |
| **Backend Router** | `server/routes/deviceSecurityRouter.ts` | Bypasses `DEVICE_ACCOUNT_LIMIT_REACHED` status error responses in `/auth/before-user-created`, `/device/precheck`, and `/auth/signup`. |
| **Frontend Utilities** | `src/lib/deviceFingerprint.ts` | Sets `setDeviceLimitAttempt(false)` so session storage does not flag limit reached. |
| **Frontend Callback** | `src/components/auth/AuthCallbackPage.tsx` | Comments out `setDeviceLimitReached(true)` modal popup trigger. |

---

## 4. Modified Database Functions

The following PostgreSQL functions were modified in migration `028_temporarily_disable_ip_account_limit.sql`:

1. `public.register_or_verify_device_account`:
   - Commented out the `p_user_id is null` block check where `v_active_count >= v_effective_limit and not v_device.exception_granted` returned `DEVICE_ACCOUNT_LIMIT_REACHED`.
2. `public.reserve_mavly_device_signup`:
   - Commented out the check where `v_active_count + v_pending_count >= v_max_accounts and not v_exception_granted` returned `DEVICE_ACCOUNT_LIMIT_REACHED`.
   - Preserved velocity rate limits (`v_ip_attempts >= 100`, `v_device_attempts >= 15`) and disposable email domain checks.
3. `public.claim_mavly_device_signup`:
   - Commented out `or (v_active_count + v_pending_count >= v_max_accounts and not v_exception_granted)`.
   - Maintained `v_ip_attempts >= 100` (`RATE_LIMITED`) and disposable email blocks.

---

## 5. Step-by-Step Reactivation Instructions

When business requirements dictate re-enabling the one/two-account-per-IP limit, follow these exact steps:

### Step 5.1 — Database Reactivation (Forward Migration)
Create a new forward migration, for example `supabase/migrations/029_reactivate_ip_account_limit.sql` (or next sequential number):
1. Copy the definitions of `public.register_or_verify_device_account`, `public.reserve_mavly_device_signup`, and `public.claim_mavly_device_signup` from `supabase/migrations/009_device_security.sql`.
2. Apply the migration via Supabase CLI or management dashboard:
   ```bash
   npx supabase db push
   # or run the SQL script against the database
   ```

### Step 5.2 — Backend Code Reactivation
In `server/routes/deviceSecurityRouter.ts`:
1. Search for `IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED`.
2. In `/auth/before-user-created`, uncomment the original rejection block:
   ```ts
   if (!decision.allowed) {
     const status = statusForReason(decision.reason);
     const message =
       decision.reason === 'DEVICE_ACCOUNT_LIMIT_REACHED'
         ? 'DEVICE_ACCOUNT_LIMIT_REACHED'
         : reasonMessage(decision.reason);
     res.status(status).json({
       error: {
         http_code: status,
         message,
       },
     });
     return;
   }
   ```
3. In `/device/precheck` and `/auth/signup`, remove the `if (decision.reason !== 'DEVICE_ACCOUNT_LIMIT_REACHED')` guard and restore the unconditional error response for `!decision.allowed`.

### Step 5.3 — Frontend Code Reactivation
1. In `src/lib/deviceFingerprint.ts`:
   Uncomment `setDeviceLimitAttempt(errorCode === 'DEVICE_ACCOUNT_LIMIT_REACHED');`.
2. In `src/components/auth/AuthCallbackPage.tsx`:
   Uncomment the block triggering `setDeviceLimitReached(true);`.

### Step 5.4 — Verification
1. Run automated test suite:
   ```bash
   npm run test:device-security
   npm run lint
   npm run build
   ```
2. Verify via manual test:
   - Register account 1 from device.
   - Register account 2 from device.
   - Attempt to register account 3 from the same device: confirm that `DEVICE_ACCOUNT_LIMIT_REACHED` is returned and `DeviceLimitModal` displays.
