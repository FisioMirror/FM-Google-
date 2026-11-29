import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { checkEdgeRateLimit, buildRateLimitResponse } from "../_shared/rateLimit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") as string;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") as string;
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const rate = await checkEdgeRateLimit(supabase, req, "send-notification", 30, 60_000);
    if (!rate.allowed) {
      return buildRateLimitResponse(rate, corsHeaders);
    }

    const { fisio_id, user_id, type, title, message, link } = await req.json();

    const targetUserId = user_id || fisio_id;

    if (!targetUserId || !title) {
      return new Response(
        JSON.stringify({ error: "Falta user_id/fisio_id o title" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const { data, error } = await supabase
      .from("notifications")
      .insert({
        user_id: targetUserId,
        type: type || "sistema",
        title,
        message: message || "",
        link: link || null,
        read: false,
      })
      .select("*");

    if (error) {
      return new Response(
        JSON.stringify({ error: `Failed to insert notification: ${error.message}` }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Optional forward to Web Push sender webhook if configured
    const pushWebhookUrl = Deno.env.get("PUSH_SEND_WEBHOOK_URL");
    if (pushWebhookUrl) {
      fetch(pushWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: targetUserId,
          type: type || "sistema",
          title,
          message: message || "",
          link: link || "/",
        }),
      }).catch(() => {});
    }

    return new Response(
      JSON.stringify({ success: true, data }),
      { status: 200, headers: { ...corsHeaders, ...rate.headers, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: (err as Error).message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
