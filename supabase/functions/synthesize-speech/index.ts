import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  let text = "";
  let lang = "es";
  let gender: "male" | "female" = "male";

  try {
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      text = body.text || "";
      lang = body.lang || "es";
      gender = body.gender === "female" ? "female" : "male";
    } else {
      const url = new URL(req.url);
      text = url.searchParams.get("text") || "";
      lang = url.searchParams.get("lang") || "es";
      gender = url.searchParams.get("gender") === "female" ? "female" : "male";
    }

    if (!text || !text.trim()) {
      return new Response(
        JSON.stringify({ success: false, error: "Texto requerido" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let cleanText = text
      .replace(/#+\s*/g, "")
      .replace(/[*_~`]/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, "")
      .trim();

    if (cleanText.length > 400) {
      cleanText = cleanText.substring(0, 397) + "...";
    }

    const toBase64 = (ab: ArrayBuffer) => {
      const bytes = new Uint8Array(ab);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    };

    const elevenLabsKey = Deno.env.get("ELEVENLABS_API_KEY");
    const ericVoiceId = Deno.env.get("ELEVENLABS_ERIC_VOICE_ID") || "cjVigY5qzO86Huf0OWal";
    const elevenFemaleVoiceId = Deno.env.get("ELEVENLABS_FEMALE_VOICE_ID") || "";
    const fishKey = Deno.env.get("FISH_AUDIO_API_KEY");
    const fishVoiceId =
      gender === "female"
        ? Deno.env.get("FISH_AUDIO_FEMALE_VOICE_ID") || ""
        : Deno.env.get("FISH_AUDIO_MALE_VOICE_ID") || "";

    const tryElevenLabs = async (targetVoiceId: string, label: string) => {
      if (!elevenLabsKey || !targetVoiceId) return null;
      try {
        const elRes = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(targetVoiceId)}?output_format=mp3_44100_128`,
          {
            method: "POST",
            headers: {
              "xi-api-key": elevenLabsKey,
              "Content-Type": "application/json",
              Accept: "audio/mpeg",
            },
            body: JSON.stringify({
              text: cleanText,
              model_id: "eleven_multilingual_v2",
              voice_settings: {
                stability: 0.52,
                similarity_boost: 0.78,
                style: 0.25,
                use_speaker_boost: true,
              },
            }),
          }
        );
        if (elRes.ok) {
          const ab = await elRes.arrayBuffer();
          if (ab.byteLength > 100) {
            return {
              success: true,
              provider: label,
              mimeType: "audio/mpeg",
              audioBase64: `data:audio/mpeg;base64,${toBase64(ab)}`,
            };
          }
        }
      } catch (e) {
        console.warn("ElevenLabs edge error:", e);
      }
      return null;
    };

    const tryFishAudio = async (label: string) => {
      if (!fishKey) return null;
      try {
        const fishBody: Record<string, string> = { text: cleanText, format: "mp3" };
        if (fishVoiceId) fishBody.reference_id = fishVoiceId;
        const fishRes = await fetch("https://api.fish.audio/v1/tts", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fishKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(fishBody),
        });
        if (fishRes.ok) {
          const ab = await fishRes.arrayBuffer();
          if (ab.byteLength > 100) {
            return {
              success: true,
              provider: label,
              mimeType: "audio/mpeg",
              audioBase64: `data:audio/mpeg;base64,${toBase64(ab)}`,
            };
          }
        }
      } catch (e) {
        console.warn("Fish Audio edge error:", e);
      }
      return null;
    };

    if (gender === "male") {
      const elPayload = await tryElevenLabs(ericVoiceId, "ElevenLabs (Eric)");
      if (elPayload) {
        return new Response(JSON.stringify(elPayload), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const fishPayload = await tryFishAudio("Fish Audio (Respaldo)");
      if (fishPayload) {
        return new Response(JSON.stringify(fishPayload), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    } else {
      const fishPayload = await tryFishAudio("Fish Audio (Dra. Physi)");
      if (fishPayload) {
        return new Response(JSON.stringify(fishPayload), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (elevenFemaleVoiceId) {
        const elPayload = await tryElevenLabs(elevenFemaleVoiceId, "ElevenLabs (Dra. Physi)");
        if (elPayload) {
          return new Response(JSON.stringify(elPayload), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    }

    // 3. Neural Audio Stream
    try {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(cleanText)}&tl=${encodeURIComponent(lang)}&client=tw-ob`;
      const res = await fetch(ttsUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      if (res.ok) {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > 100) {
          const b64 = btoa(String.fromCharCode(...new Uint8Array(ab)));
          return new Response(
            JSON.stringify({
              success: true,
              provider: "Neural Humanized Voice",
              mimeType: "audio/mpeg",
              audioBase64: `data:audio/mpeg;base64,${b64}`,
            }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }
    } catch (e) {
      console.warn("Neural edge error:", e);
    }

    return new Response(
      JSON.stringify({ success: false, fallback: "local_speech_synthesis" }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ success: false, error: err?.message || "Error al sintetizar voz" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
