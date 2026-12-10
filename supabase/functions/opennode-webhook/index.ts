// opennode-webhook — verifies OpenNode's HMAC signature and credits the
// player's cash balance through rpc_credit_deposit (idempotent by charge id).
// Secrets: OPENNODE_API_KEY, SUPABASE_SERVICE_ROLE_KEY.
// Configure this function's public URL as callback_url on every charge.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const OPENNODE_API_KEY = Deno.env.get("OPENNODE_API_KEY")!;

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await req.text();
  let payload: any;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad payload", { status: 400 });
  }

  // OpenNode signs webhooks as HMAC-SHA256(charge id, api key), hex encoded.
  const chargeId = payload?.id;
  const givenHash = payload?.hashed_order;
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

  if (payload.status !== "paid") return new Response("ok", { status: 200 });

  const [userId] = String(payload.order_id || "").split(":");
  const amountUsd = Number(payload.fiat_value ?? payload.price ?? 0);
  if (!userId || !(amountUsd > 0)) return new Response("Missing user or amount", { status: 400 });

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
