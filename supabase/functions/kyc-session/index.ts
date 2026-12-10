// kyc-session — creates/looks up a Sumsub applicant for the signed-in user and
// returns a WebSDK access token so the app can launch identity verification.
// Secrets: SUMSUB_APP_TOKEN, SUMSUB_SECRET_KEY, SUMSUB_LEVEL_NAME.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUMSUB_APP_TOKEN = Deno.env.get("SUMSUB_APP_TOKEN") || "";
const SUMSUB_SECRET_KEY = Deno.env.get("SUMSUB_SECRET_KEY") || "";
const SUMSUB_LEVEL_NAME = Deno.env.get("SUMSUB_LEVEL_NAME") || "basic-kyc-level";
const SUMSUB_BASE = "https://api.sumsub.com";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function sumsub(path: string, method: string, body?: unknown) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const payload = ts + method + path + (body ? JSON.stringify(body) : "");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SUMSUB_SECRET_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const res = await fetch(SUMSUB_BASE + path, {
    method,
    headers: {
      "X-App-Token": SUMSUB_APP_TOKEN,
      "X-App-Access-Ts": ts,
      "X-App-Access-Sig": hex,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUMSUB_APP_TOKEN || !SUMSUB_SECRET_KEY) {
    return json({ error: "Identity verification is not configured yet" }, 503);
  }

  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return json({ error: "Missing auth" }, 401);
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return json({ error: "Invalid session" }, 401);

  // Ensure an applicant exists for this user.
  const create = await sumsub(
    `/resources/applicants?levelName=${encodeURIComponent(SUMSUB_LEVEL_NAME)}`,
    "POST",
    { externalUserId: user.id },
  );
  let applicant: any = null;
  if (create.ok) {
    applicant = await create.json();
  } else {
    const createText = await create.text();
    // Applicant may already exist; fetch by externalUserId.
    const existing = await sumsub(
      `/resources/applicants/-;externalUserId=${encodeURIComponent(user.id)}/one`,
      "GET",
    );
    if (!existing.ok) {
      console.error("Sumsub applicant create/lookup failed", create.status, createText);
      return json({ error: "Could not start verification" }, 502);
    }
    applicant = await existing.json();
  }
  if (!applicant?.id) return json({ error: "Could not start verification" }, 502);

  const tok = await sumsub(
    `/resources/accessTokens?userId=${encodeURIComponent(user.id)}&ttlInSecs=1200`,
    "POST",
  );
  if (!tok.ok) {
    console.error("Sumsub token failed", tok.status, await tok.text());
    return json({ error: "Could not start verification" }, 502);
  }
  const access = await tok.json();
  return json({ token: access.token, applicantId: applicant.id });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
