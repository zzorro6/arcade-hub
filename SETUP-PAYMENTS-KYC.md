# Payments & KYC setup

Interim launch stack: **crypto-only deposits via OpenNode** (Bitcoin / Lightning)
and **KYC via Sumsub**. Card processing is intentionally deferred until after
legal review.

## Architecture

- `supabase/functions/create-btc-checkout` — authenticated; creates an OpenNode
  charge and returns `hostedUrl` for the player.
- `supabase/functions/opennode-webhook` — verifies the OpenNode HMAC signature
  (`hashed_order = HMAC-SHA256(charge_id, OPENNODE_API_KEY)`) and credits the
  balance through `rpc_credit_deposit` (idempotent by charge id).
- `supabase/functions/kyc-session` — authenticated; creates/looks up a Sumsub
  applicant (externalUserId = user id) and returns a WebSDK access token.
- `supabase/functions/sumsub-webhook` — verifies `x-payload-digest`
  (HMAC-SHA256 of raw body with `SUMSUB_WEBHOOK_SECRET`) and sets
  `profiles.kyc_status` via `rpc_service_set_kyc_status` (service-role only).
- No identity documents or personal KYC data are stored in our database — only
  the resulting status on `profiles.kyc_status`.

## Database

Run the updated `money-hardening.sql` — it adds `rpc_service_set_kyc_status`.

## Deploy the functions

```
supabase login
supabase link --project-ref wokarixqtacrqkupudom
supabase functions deploy create-btc-checkout opennode-webhook kyc-session sumsub-webhook
```

The webhook functions must be reachable **without** a JWT. If the project
enforces JWT on functions, deploy those two with `--no-verify-jwt`.

## Secrets

```
supabase secrets set \
  OPENNODE_API_KEY=... \
  OPENNODE_WEBHOOK_URL=https://wokarixqtacrqkupudom.functions.supabase.co/opennode-webhook \
  CHECKOUT_SUCCESS_URL=https://<your-site>/ \
  SUMSUB_APP_TOKEN=... \
  SUMSUB_SECRET_KEY=... \
  SUMSUB_LEVEL_NAME=basic-kyc-level \
  SUMSUB_WEBHOOK_SECRET=...
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are provided
automatically by the functions runtime.

## Provider configuration

### OpenNode
1. Create an API key with `charges` permission on opennode.com.
2. Set `OPENNODE_API_KEY` and `OPENNODE_WEBHOOK_URL` secrets.
3. In the OpenNode dashboard, set the webhook URL to the deployed
   `opennode-webhook` URL.
4. Test a small real deposit end-to-end before launch: checkout → webhook →
   balance credit → row in `deposits`/`account_transactions`.

### Sumsub
1. Create a level (e.g. `basic-kyc-level`) with ID + selfie + age rules.
2. Get the app token and secret key from Developers → App Tokens.
3. In the dashboard webhook settings, add the `sumsub-webhook` URL and set the
   webhook signing secret (`SUMSUB_WEBHOOK_SECRET`).
4. Configure restricted geographies on the level per counsel's allowed
   jurisdictions — identity verification alone is not geofencing.

## What works without any keys

- Deposits and the Verify Identity button degrade gracefully: the functions
  return 503 ("not configured") and the UI shows an error instead of breaking.
- Withdrawals remain locked until `kyc_status` is `approved`/`verified`, set
  either by the Sumsub webhook or manually via `rpc_admin_set_kyc`.

## Legal notes for the packet

- Deposits are BTC/Lightning only; no card processor is integrated.
- KYC documents are processed and stored by Sumsub, not Arcade Hub.
- Sumsub performs ID + selfie + age verification; age minimum and allowed
  jurisdictions must be configured on the level to match counsel's ruling.
- OpenNode settles to a Lightning wallet; fiat conversion is handled on their
  side if auto-settle is enabled (currently `auto_settle: false`).
