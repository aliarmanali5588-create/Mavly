# Device signup security

The device security migration adds a private registry, atomic signup
reservations, an `auth.users` creation gate, and an after-insert account-link
trigger. Existing accounts can continue signing in; the two-account limit is
applied when a new Auth user is created.

## Required deployment setup

1. Apply `migrations/009_device_security.sql` after
   `003_admin_allowlist.sql`, then apply `migrations/010_ip_intelligence.sql`.
   Do not run migration 010 by itself: it extends tables created by 009.
2. Configure the server with a stable `HMAC_SECRET`, the Supabase project URL
   and anon key, a valid server-only `SUPABASE_SERVICE_ROLE_KEY`, and an
   `IPINFO_TOKEN` for IPinfo's Privacy Detection API.
3. In Supabase Dashboard, open **Authentication → Hooks → Before User Created**,
   select an HTTP hook, and set its URL to
   `https://<mavly-host>/api/security/auth/before-user-created`.
4. Generate the hook secret in Supabase and set that exact `v1,whsec_...` value
   as the server-only `SUPABASE_AUTH_HOOK_SECRET`.
5. Enable Supabase Cron (`pg_cron`) and schedule
   `select public.prune_mavly_device_security_data();` hourly. This scrubs
   signup IP HMACs after 24 hours and removes IP observations after 30 days.
6. Test that the hook is enabled before reopening signup. The database trigger
   rejects all new Auth user inserts that do not have a valid claimed
   reservation, so missing hook configuration fails closed for registration
   while existing-user login remains available.

Do not expose either server secret with a `VITE_` prefix. The HTTP hook verifies
Supabase's signed webhook headers and short-lived timestamp before it can claim
a reservation.

## IP intelligence and temporary challenges

The server calls IPinfo's `/privacy` endpoint for signup reservations and
stores only the provider categories (`vpn`, `proxy`/relay, `tor`, and
datacenter/hosting), a short-lived HMAC of the IP, and an audit event. It does
not persist the raw IP or send the IPinfo token to the browser. Enable the
Privacy Detection API for the token; ordinary geolocation-only responses are
treated as unavailable. IP intelligence is a risk input, not a device
identifier or an automatic ban signal. A VPN alone adds risk but does not
block signup. A combined risk score of 35 or higher requires a short-lived
SHA-256 proof-of-work challenge; PostgreSQL requires the recorded provider
assessment and any required challenge to have passed before an `auth.users`
insert can commit.

When IPinfo is unavailable or unconfigured, new account creation is temporarily
held and the reservation is released. The login flow still proceeds for
returning users; the Supabase creation hook/trigger blocks only unverified new
account creation. IP changes are associated with the existing signed device
token or browser-signal device record, never by IP alone, and only hashed
observations are retained for 30 days.

## Admin review and exceptions

Authenticated Mavly admins can read the registry through
the **Device Security** page in the admin console
(`/adminsh/dashboard/security`) or `GET /api/admin/security/devices`; it returns
device summaries, linked accounts, signup attempts, and security events.
Shared-device exceptions can be granted in that page or through
`POST /api/admin/security/devices/:deviceId/exception` with `maxAccounts` and a
required support reason. These operations are protected by the existing Mavly
admin allowlist and written to the security event ledger.

High-risk users remain subject to the existing account suspension workflow;
device risk events are evidence for admin review and do not automatically
suspend users.

## Device identity limits

The registry stores HMACs of device tokens, browser signals, email addresses,
and network addresses, not raw values. Browser and incognito contexts do not
expose a hardware identifier. Matching across browsers therefore uses
probabilistic browser signals and cannot guarantee physical-device identity;
IP addresses are short-window risk/rate-limit inputs, never permanent device
identities. IP reputation is only as complete as the provider's data and cannot
guarantee detection of every VPN or residential proxy. Admin support
exceptions are available for shared devices.
