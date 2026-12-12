// kyc-session — creates a Didit verification session for the signed-in user
// and returns the hosted verification URL to open.
// Secrets: DIDIT_API_KEY, DIDIT_WORKFLOW_ID, DIDIT_CALLBACK_URL (optional).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const DIDIT_API_KEY = Deno.env.get("DIDIT_API_KEY") || "";
const DIDIT_WORKFLOW_ID = Deno.env.get("DIDIT_WORKFLOW_ID") || "";
const DIDIT_CALLBACK_URL = Deno.env.get("DIDIT_CALLBACK_URL") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!DIDIT_API_KEY || !DIDIT_WORKFLOW_ID) {
    return json({ error: "Identity verification is not configured yet" }, 503);
  }

  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return json({ error: "Missing auth" }, 401);
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return json({ error: "Invalid session" }, 401);

  const res = await fetch("https://verification.didit.me/v3/session/", {
    method: "POST",
    headers: {
      "X-Api-Key": DIDIT_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      workflow_id: DIDIT_WORKFLOW_ID,
      vendor_data: user.id,
      callback: DIDIT_CALLBACK_URL || undefined,
      metadata: { user_id: user.id },
    }),
  });

  if (!res.ok) {
    console.error("Didit session failed", res.status, await res.text());
    return json({ error: "Could not start verification" }, 502);
  }

  const session = await res.json();
  const url = session?.url || session?.verification_url || session?.session_url;
  if (!url) {
    console.error("Didit returned no URL", session);
    return json({ error: "Could not start verification" }, 502);
  }
  return json({ url, sessionId: session.session_id });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
