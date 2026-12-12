// create-btc-checkout — creates an OpenNode Lightning charge and returns the
// hosted checkout URL. Deploy to the wokarixqtacrqkupudom project.
// Secrets: OPENNODE_API_KEY, OPENNODE_WEBHOOK_URL (public URL of opennode-webhook),
// CHECKOUT_SUCCESS_URL (where players land after paying).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const OPENNODE_API_KEY = Deno.env.get("OPENNODE_API_KEY") || Deno.env.get("OPENNODE_INVOICE_API_KEY")!;
const OPENNODE_WEBHOOK_URL = Deno.env.get("OPENNODE_WEBHOOK_URL") || `${SUPABASE_URL}/functions/v1/opennode-webhook`;
const CHECKOUT_SUCCESS_URL = Deno.env.get("CHECKOUT_SUCCESS_URL") || "";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return json({ error: "Missing auth" }, 401);

  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return json({ error: "Invalid session" }, 401);

  const { amountCash } = await req.json().catch(() => ({}));
  const amount = Number(amountCash);
  if (!amount || amount < 1 || amount > 1000 || !isFinite(amount)) {
    return json({ error: "Amount must be between $1 and $1,000" }, 400);
  }

  const orderId = `${user.id}:${Date.now()}`;
  const res = await fetch("https://api.opennode.com/v1/charges", {
    method: "POST",
    headers: {
      Authorization: OPENNODE_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount,
      currency: "USD",
      order_id: orderId,
      metadata: { user_id: user.id },
      callback_url: OPENNODE_WEBHOOK_URL,
      success_url: CHECKOUT_SUCCESS_URL,
      auto_settle: false,
      ttl: 30,
      description: "Arcade Hub deposit",
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("OpenNode charge failed", res.status, text);
    return json({ error: "Checkout provider error" }, 502);
  }

  const charge = await res.json();
  const url = charge?.data?.hosted_checkout_url;
  if (!url) return json({ error: "Checkout provider returned no URL" }, 502);
  return json({ hostedUrl: url, orderId });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
