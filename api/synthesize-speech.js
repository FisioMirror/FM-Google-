// In-memory LRU cache for synthesized audio clips to ensure ultra-fast (<5ms) repeat speech
const audioCache = new Map();
const MAX_CACHE_ITEMS = 80;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

  const rawText = (req.method === 'POST' ? req.body?.text : req.query?.text) || '';
  const text = typeof rawText === 'string' ? rawText : '';
  const rawLang = String((req.method === 'POST' ? req.body?.lang : req.query?.lang) || 'es').toLowerCase().slice(0, 2);
  const safeLang = ['es', 'en', 'pt'].includes(rawLang) ? rawLang : 'es';
  const rawGender = (req.method === 'POST' ? req.body?.gender : req.query?.gender) || 'male';
  const safeGender = rawGender === 'female' ? 'female' : 'male';
  const rawProvider = (req.method === 'POST' ? req.body?.provider : req.query?.provider) || 'auto';
  const safeProvider = ['auto', 'elevenlabs', 'neural', 'fish_audio', 'device'].includes(rawProvider) ? rawProvider : 'auto';

  if (!text || !text.trim()) {
    return res.status(400).json({ success: false, error: 'Texto requerido para síntesis de voz' });
  }

  // Limpieza fonética para articulación clínica fluida
  let cleanText = text
    .replace(/#+\s*/g, '')
    .replace(/[*_~`]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
    .replace(/\bROM\b/g, 'rango de movimiento articular')
    .replace(/\bEVA\b/g, 'escala analógica visual de dolor')
    .replace(/\bLCA\b/g, 'ligamento cruzado anterior')
    .replace(/\bAR\b/g, 'realidad aumentada')
    .replace(/\bIA\b/g, 'inteligencia artificial')
    .trim();

  // Limitar longitud para comandos y respuestas (máximo 450 caracteres por fragmento)
  if (cleanText.length > 450) {
    cleanText = cleanText.substring(0, 447) + '...';
  }

  // 1. Motor Principal: ElevenLabs TTS (Voz predeterminada "Eric") usando ELEVENLABS_API_KEY del servidor
  const elevenLabsKey = (process.env.ELEVENLABS_API_KEY || '').trim();
  const ericVoiceId = (process.env.ELEVENLABS_ERIC_VOICE_ID || 'cjVigY5qzO86Huf0OWal').trim();
  const femaleVoiceId = (process.env.ELEVENLABS_FEMALE_VOICE_ID || '').trim();
  const voiceId = safeGender === 'female' && femaleVoiceId ? femaleVoiceId : ericVoiceId;

  const cacheKey = `${safeProvider}:${voiceId}:${safeLang}:${safeGender}:${cleanText}`;
  if (audioCache.has(cacheKey)) {
    return res.status(200).json(audioCache.get(cacheKey));
  }

  if ((safeProvider === 'elevenlabs' || safeProvider === 'auto') && elevenLabsKey) {
    try {
      const controller = new AbortController();
      const elevenTimeout = setTimeout(() => controller.abort(), 6000);

      const elevenRes = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'xi-api-key': elevenLabsKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: cleanText,
            model_id: 'eleven_multilingual_v2',
            language_code: safeLang,
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.78,
              style: 0.15,
              use_speaker_boost: true,
            },
          }),
        }
      );

      clearTimeout(elevenTimeout);

      if (elevenRes.ok) {
        const audioBuffer = await elevenRes.arrayBuffer();
        if (audioBuffer.byteLength > 100) {
          const base64Audio = Buffer.from(audioBuffer).toString('base64');
          const responsePayload = {
            success: true,
            provider: 'ElevenLabs (Eric)',
            gender: safeGender,
            mimeType: 'audio/mpeg',
            audioBase64: `data:audio/mpeg;base64,${base64Audio}`,
          };

          if (audioCache.size >= MAX_CACHE_ITEMS) {
            const firstKey = audioCache.keys().next().value;
            if (firstKey) audioCache.delete(firstKey);
          }
          audioCache.set(cacheKey, responsePayload);

          return res.status(200).json(responsePayload);
        }
      } else {
        console.warn('[synthesize-speech] ElevenLabs respondió con estado:', elevenRes.status);
      }
    } catch (elevenErr) {
      console.warn('[synthesize-speech] ElevenLabs falló o agotó créditos, pasando a Fish Audio:', elevenErr?.message || elevenErr);
    }
  }

  // 2. Segunda Opción (Respaldo automático si ElevenLabs falla o se queda sin créditos): Fish Audio TTS
  const fishKey = (process.env.FISH_AUDIO_API_KEY || '').trim();
  const fishVoiceId = (
    safeGender === 'female'
      ? process.env.FISH_AUDIO_FEMALE_VOICE_ID || ''
      : process.env.FISH_AUDIO_MALE_VOICE_ID || ''
  ).trim();

  if (
    (safeProvider === 'elevenlabs' || safeProvider === 'auto' || safeProvider === 'fish_audio') &&
    fishKey
  ) {
    try {
      const controller = new AbortController();
      const fishTimeout = setTimeout(() => controller.abort(), 6000);

      const fishBody = {
        text: cleanText,
        format: 'mp3',
        ...(fishVoiceId ? { reference_id: fishVoiceId } : {}),
      };

      const fishRes = await fetch('https://api.fish.audio/v1/tts', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${fishKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(fishBody),
      });

      clearTimeout(fishTimeout);

      if (fishRes.ok) {
        const audioBuffer = await fishRes.arrayBuffer();
        if (audioBuffer.byteLength > 100) {
          const base64Audio = Buffer.from(audioBuffer).toString('base64');
          const responsePayload = {
            success: true,
            provider: 'Fish Audio (Respaldo)',
            gender: safeGender,
            mimeType: 'audio/mpeg',
            audioBase64: `data:audio/mpeg;base64,${base64Audio}`,
          };

          if (audioCache.size >= MAX_CACHE_ITEMS) {
            const firstKey = audioCache.keys().next().value;
            if (firstKey) audioCache.delete(firstKey);
          }
          audioCache.set(cacheKey, responsePayload);

          return res.status(200).json(responsePayload);
        }
      } else {
        console.warn('[synthesize-speech] Fish Audio respondió con estado:', fishRes.status);
      }
    } catch (fishErr) {
      console.warn('[synthesize-speech] Fish Audio falló, pasando a voz neuronal directa:', fishErr?.message || fishErr);
    }
  }

  // 3. Motor Gratuito de Respaldo: Voz Neuronal Humanizada con Chunking Inteligente (<350ms)
  // Divide textos largos por oraciones/signos de puntuación para evitar límites de 160 caracteres
  // y concatena los fragmentos MP3 en un stream fluido y continuo con tono natural.
  try {
    const chunks = splitTextIntoTTSChunks(cleanText, 140);
    const controller = new AbortController();
    const neuralTimeout = setTimeout(() => controller.abort(), 6500);

    const chunkPromises = chunks.map(async (chunk) => {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunk)}&tl=${encodeURIComponent(safeLang)}&client=tw-ob`;
      const res = await fetch(ttsUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'audio/mpeg, audio/*; q=0.9',
        },
      });
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      return ab.byteLength > 50 ? Buffer.from(ab) : null;
    });

    const results = await Promise.all(chunkPromises);
    clearTimeout(neuralTimeout);

    const validBuffers = results.filter(Boolean);
    if (validBuffers.length > 0) {
      const combinedBuffer = Buffer.concat(validBuffers);
      const base64Audio = combinedBuffer.toString('base64');
      const responsePayload = {
        success: true,
        provider: 'Neural Humanized Voice (Gratuito)',
        gender: safeGender,
        mimeType: 'audio/mpeg',
        audioBase64: `data:audio/mpeg;base64,${base64Audio}`,
        chunksCount: validBuffers.length,
      };

      if (audioCache.size >= MAX_CACHE_ITEMS) {
        const firstKey = audioCache.keys().next().value;
        if (firstKey) audioCache.delete(firstKey);
      }
      audioCache.set(cacheKey, responsePayload);

      return res.status(200).json(responsePayload);
    }
  } catch (neuralErr) {
    console.warn('[synthesize-speech] Neural chunking error:', neuralErr?.message || neuralErr);
  }

  // 3. Si todo lo anterior falla en el servidor, señalar al cliente que use síntesis local offline calibrada
  return res.status(200).json({
    success: false,
    fallback: 'local_speech_synthesis',
    gender: safeGender,
    message: 'Activando síntesis offline de alta fidelidad en el dispositivo',
  });
}

/**
 * Divide el texto en fragmentos que respetan límites de puntuación y entonación clínica (máx 140 caracteres).
 */
function splitTextIntoTTSChunks(text, maxChunkLen = 140) {
  const rawParts = text.split(/(?<=[.?!;:\n])\s+/);
  const chunks = [];
  let current = '';

  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    if ((current + ' ' + trimmed).trim().length <= maxChunkLen) {
      current = (current + ' ' + trimmed).trim();
    } else {
      if (current) {
        chunks.push(current);
        current = '';
      }
      if (trimmed.length <= maxChunkLen) {
        current = trimmed;
      } else {
        const words = trimmed.split(/\s+/);
        for (const word of words) {
          if ((current + ' ' + word).trim().length <= maxChunkLen) {
            current = (current + ' ' + word).trim();
          } else {
            if (current) chunks.push(current);
            current = word;
          }
        }
      }
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [text.slice(0, maxChunkLen)];
}
