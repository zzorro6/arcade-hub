# Payments & KYC setup

Interim launch stack: **crypto-only deposits via OpenNode** (Bitcoin / Lightning)
and **KYC via Didit** (hosted verification link + signed webhook). Card
processing is intentionally deferred until after legal review.

## Architecture

- `supabase/functions/create-btc-checkout` — authenticated; creates an OpenNode
  charge and returns `hostedUrl` for the player.
- `supabase/functions/opennode-webhook` — verifies the OpenNode HMAC signature
  (`hashed_order = HMAC-SHA256(charge_id, OPENNODE_API_KEY)`), handles JSON and
  form-encoded payloads, and credits the balance through `rpc_credit_deposit`
  (idempotent by charge id).
- `supabase/functions/kyc-session` — authenticated; creates a Didit
  verification session (vendor_data = user id) and returns the hosted URL.
- `supabase/functions/didit-webhook` — verifies the `X-Signature` HMAC header
  (HMAC-SHA256 of raw body with `DIDIT_WEBHOOK_SECRET`) and sets
  `profiles.kyc_status` via `rpc_service_set_kyc_status` (service-role only).
- No identity documents or personal KYC data are stored in our database — only
  the resulting status on `profiles.kyc_status`.

## Database

Run the updated `money-hardening.sql` — it adds `rpc_service_set_kyc_status`.

## Deploy the functions

```
supabase functions deploy create-btc-checkout opennode-webhook kyc-session didit-webhook \
  --project-ref wokarixqtacrqkupudom --workdir <arcade-hub> --no-verify-jwt
```

## Secrets

```
supabase secrets set \
  OPENNODE_API_KEY=... \
  OPENNODE_WEBHOOK_URL=https://wokarixqtacrqkupudom.functions.supabase.co/opennode-webhook \
  CHECKOUT_SUCCESS_URL=https://<your-site>/ \
  DIDIT_API_KEY=... \
  DIDIT_WORKFLOW_ID=... \
  DIDIT_CALLBACK_URL=https://<your-site>/ \
  DIDIT_WEBHOOK_SECRET=...
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are provided
automatically by the functions runtime.

## Provider configuration

### OpenNode
1. Create an API key with `charges` permission on opennode.com.
2. Set `OPENNODE_API_KEY` and `OPENNODE_WEBHOOK_URL` secrets.
3. Test a small real deposit end-to-end before launch: checkout → webhook →
   balance credit → row in `account_transactions`.

### Didit
1. Sign up at didit.me (works with Gmail).
2. Create a workflow (KYC: ID + selfie + age) and copy the workflow ID.
3. Get the API key from the console.
4. Set the webhook URL to the deployed `didit-webhook` URL and copy/generate
   the webhook signing secret.
5. Configure allowed/blocked geographies on the workflow per counsel's ruling —
   identity verification alone is not geofencing.

## What works without any keys

- Deposits and Verify Identity degrade gracefully: the functions return
  "not configured" errors and the UI shows a message instead of breaking.
- Withdrawals remain locked until `kyc_status` is `approved`/`verified`, set
  either by the Didit webhook or manually via `rpc_admin_set_kyc`.

## Legal notes for the packet

- Deposits are BTC/Lightning only; no card processor is integrated.
- KYC documents are processed and stored by Didit, not Arcade Hub.
- Didit performs ID + selfie + age verification; the age minimum and allowed
  jurisdictions must be configured on the workflow to match counsel's ruling.
- OpenNode settles to a Lightning wallet; fiat conversion is handled on their
  side if auto-settle is enabled (currently `auto_settle: false`).
- Withdrawals are paid manually by the operator after admin review; Lightning
  auto-payouts exist in an older function but are intentionally disabled.
