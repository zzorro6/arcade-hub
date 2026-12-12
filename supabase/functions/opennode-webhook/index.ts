// opennode-webhook — verifies OpenNode's HMAC signature and credits the
// player's cash balance through rpc_credit_deposit (idempotent by charge id).
// Secrets: OPENNODE_API_KEY, SUPABASE_SERVICE_ROLE_KEY.
// Configure this function's public URL as callback_url on every charge.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OPENNODE_API_KEY = Deno.env.get("OPENNODE_API_KEY") || Deno.env.get("OPENNODE_WEBHOOK_SECRET") || Deno.env.get("OPENNODE_INVOICE_API_KEY")!;

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const rawBody = await req.text();
  let charge: any;
  try {
    charge = JSON.parse(rawBody);
  } catch {
    // OpenNode (including its simulator) often posts form-encoded payloads:
    // either an "event" field containing JSON or flat charge fields.
    try {
      const params = new URLSearchParams(rawBody);
      const ev = params.get("event");
      if (ev) {
        const parsed = JSON.parse(ev);
        charge = parsed.data ?? parsed;
      } else {
        charge = {};
        for (const [k, v] of params.entries()) charge[k] = v;
      }
    } catch {
      return new Response("Bad payload", { status: 400 });
    }
  }
  if (charge?.data && typeof charge.data === "object") charge = charge.data;

  // OpenNode signs webhooks as HMAC-SHA256(charge id, api key), hex encoded.
  const chargeId = charge?.id;
  const givenHash = String(charge?.hashed_order || "").toLowerCase();
  if (!chargeId || !givenHash) return new Response("Invalid payload", { status: 400 });

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(OPENNODE_API_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(chargeId));
  const expected = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected !== givenHash) return new Response("Bad signature", { status: 401 });

  if (charge.status !== "paid" && charge.status !== "confirmed") {
    return new Response("ok", { status: 200 });
  }

  const userId = charge.metadata?.user_id || String(charge.order_id || "").split(":")[0];
  const amountUsd = Number(charge.fiat_value ?? charge.price ?? 0);
  if (!UUID_RE.test(userId || "") || !(amountUsd > 0)) {
    return new Response("Missing user or amount", { status: 400 });
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { error } = await admin.rpc("rpc_credit_deposit", {
    p_user_id: userId,
    p_amount: Math.round(amountUsd * 100) / 100,
    p_provider: "opennode",
    p_external_id: chargeId,
  });
  if (error) {
    console.error("credit failed", error);
    return new Response("Credit failed", { status: 500 });
  }
  return new Response("ok", { status: 200 });
});
