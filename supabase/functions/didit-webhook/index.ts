// didit-webhook — verifies Didit's HMAC signature and updates kyc_status on
// the profile via rpc_service_set_kyc_status (service-role only).
// Secrets: DIDIT_WEBHOOK_SECRET, SUPABASE_SERVICE_ROLE_KEY.
// Configure this function's public URL in the Didit console webhook settings.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const WEBHOOK_SECRET = Deno.env.get("DIDIT_WEBHOOK_SECRET")!;

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await req.text();
  const signature = req.headers.get("x-signature") || req.headers.get("X-Signature") || "";
  if (!signature) return new Response("Missing signature", { status: 401 });

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const expected = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.toLowerCase() !== signature.toLowerCase()) {
    return new Response("Bad signature", { status: 401 });
  }

  let payload: any;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad payload", { status: 400 });
  }

  const userId = payload.vendor_data || payload.metadata?.user_id;
  const rawStatus = String(payload.status || payload.decision?.status || "").toLowerCase();

  const status =
    ["approved", "verified", "green", "passed"].includes(rawStatus) ? "approved" :
    ["declined", "rejected", "red", "failed", "fraud"].includes(rawStatus) ? "rejected" :
    ["in review", "in_review", "pending", "manual_review", "kyc"].includes(rawStatus) ? "pending" :
    null;

  if (!UUID_RE.test(userId || "") || !status) return new Response("ok", { status: 200 });

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { error } = await admin.rpc("rpc_service_set_kyc_status", {
    p_user_id: userId,
    p_status: status,
  });
  if (error) {
    console.error("kyc update failed", error);
    return new Response("Update failed", { status: 500 });
  }
  return new Response("ok", { status: 200 });
});
