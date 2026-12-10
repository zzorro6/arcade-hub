// sumsub-webhook — verifies Sumsub's HMAC signature and updates kyc_status on
// the profile via rpc_service_set_kyc_status (service-role only).
// Secrets: SUMSUB_WEBHOOK_SECRET, SUPABASE_SERVICE_ROLE_KEY.
// Configure this function's public URL in the Sumsub dashboard webhook settings.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const WEBHOOK_SECRET = Deno.env.get("SUMSUB_WEBHOOK_SECRET")!;

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await req.text();
  const digest = req.headers.get("x-payload-digest") || "";
  if (!digest) return new Response("Missing signature", { status: 401 });

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const expected = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected !== digest) return new Response("Bad signature", { status: 401 });

  let payload: any;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad payload", { status: 400 });
  }

  if (payload.type !== "applicantReviewed") return new Response("ok", { status: 200 });

  const userId = payload.externalUserId;
  const answer = payload.reviewResult?.reviewAnswer;
  const status = answer === "GREEN" ? "approved" : answer === "RED" ? "rejected" : null;
  if (!userId || !status) return new Response("ok", { status: 200 });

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
