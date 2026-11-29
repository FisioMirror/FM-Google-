import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';
import { getCleanSupabaseUrl, getCleanSupabaseKey } from './_supabaseConfig.js';
import { enforceRateLimit } from './_rateLimit.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  if (!(await enforceRateLimit(req, res, 'send-verification-email'))) {
    return;
  }

  try {
    const { email } = req.body || {};
    const cleanEmail = (typeof email === 'string' ? email : '').trim().toLowerCase();

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return res.status(400).json({ success: false, error: 'Correo electrónico inválido o no proporcionado' });
    }

    const supabaseUrl = getCleanSupabaseUrl();
    const supabaseKey = getCleanSupabaseKey();
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: profile } = await supabase
      .from('profiles')
      .select('id, full_name, email, is_active, email_verified_at')
      .eq('email', cleanEmail)
      .maybeSingle();

    if (profile && (profile.is_active || profile.email_verified_at)) {
      return res.status(200).json({
        success: true,
        alreadyVerified: true,
        message: 'Esta cuenta ya se encuentra verificada.',
      });
    }

    let origin = 'https://fisiomirror.app';
    try {
      const refHeader = req.headers.origin || req.headers.referer;
      if (refHeader) origin = new URL(refHeader).origin;
    } catch {
      // Fallback to default origin
    }
    const verifyLink = `${origin}/verificacion-correo?email=${encodeURIComponent(cleanEmail)}`;

    const safeName = escapeHtml(profile?.full_name || 'Estimado/a usuario');
    const safeEmail = escapeHtml(cleanEmail);

    const htmlContent = `
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verifica tu correo — FisioMirror</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 32px 16px; color: #1e293b;">
  <table align="center" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 580px; background-color: #ffffff; border-radius: 24px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05); border: 1px solid #e2e8f0;">
    <tr>
      <td style="padding: 32px; background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%); text-align: center;">
        <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 800; letter-spacing: -0.5px;">FisioMirror</h1>
        <p style="margin: 6px 0 0 0; color: #ccfbf1; font-size: 13px; font-weight: 500;">Plataforma de Tele-Rehabilitación Clínica</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 36px 32px;">
        <div style="display: inline-block; padding: 5px 12px; background-color: #f0fdfa; border: 1px solid #ccfbf1; border-radius: 8px; color: #0f766e; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 18px;">
          Verificación de Correo
        </div>
        <h2 style="margin: 0 0 14px 0; color: #0f172a; font-size: 19px; font-weight: 700;">
          Hola, ${safeName}
        </h2>
        <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.6; color: #475569;">
          Haz clic en el siguiente botón para confirmar tu dirección de correo electrónico (<strong>${safeEmail}</strong>) y completar la activación de tu cuenta en FisioMirror.
        </p>
        <div style="text-align: center; margin: 28px 0 20px 0;">
          <a href="${verifyLink}" target="_blank" style="display: inline-block; background-color: #0d9488; color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 700; padding: 14px 32px; border-radius: 14px; box-shadow: 0 4px 12px rgba(13, 148, 136, 0.25);">
            Verificar Mi Correo
          </a>
        </div>
        <div style="margin: 24px 0; padding: 14px 16px; background-color: #f0fdfa; border-radius: 12px; border-left: 4px solid #0d9488; font-size: 12px; line-height: 1.5; color: #134e4a;">
          <strong>Nota:</strong> Si no encuentras este mensaje en tu bandeja principal, revisa la carpeta de <em>Spam</em> o <em>Correo no deseado</em>.
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding: 20px 32px; background-color: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #94a3b8;">
        FisioMirror &bull; Sistema de Notificaciones Clínicas &bull; Mensaje automático
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    // 1. Intentar envío por Resend
    const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
    const resendFrom = (process.env.RESEND_FROM || 'FisioMirror <notificaciones@fisiomirror.me>').trim();

    if (resendApiKey) {
      try {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: resendFrom,
            to: [cleanEmail],
            subject: 'FisioMirror — Verifica tu dirección de correo electrónico',
            html: htmlContent,
          }),
        });
        const resendData = await resendRes.json();
        if (resendRes.ok && resendData.id) {
          return res.status(200).json({
            success: true,
            method: 'resend_verified',
            message: `Correo de verificación reenviado a ${cleanEmail}`,
          });
        }
      } catch (err) {
        console.warn('[send-verification-email] Resend failed, trying SMTP:', err?.message || err);
      }
    }

    // 2. Respaldo por SMTP directo
    const smtpHost = (process.env.SMTP_HOST || '').trim();
    const smtpPort = parseInt(process.env.SMTP_PORT || '465', 10);
    const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;
    const smtpUser = (process.env.SMTP_USER || '').trim();
    const rawPass = (process.env.SMTP_PASS || '').trim();
    const smtpPass = rawPass.replace(/\s+/g, '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const smtpFrom = (process.env.SMTP_FROM || `FisioMirror <${smtpUser || 'notificaciones@fisiomirror.me'}>`).trim();

    if (smtpHost && smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpSecure,
          auth: { user: smtpUser, pass: smtpPass },
          tls: { rejectUnauthorized: false },
          connectionTimeout: 10000,
        });

        await transporter.sendMail({
          from: smtpFrom,
          to: cleanEmail,
          subject: 'FisioMirror — Verifica tu dirección de correo electrónico',
          html: htmlContent,
        });

        return res.status(200).json({
          success: true,
          method: 'direct_smtp',
          message: `Correo de verificación reenviado a ${cleanEmail}`,
        });
      } catch (smtpErr) {
        console.warn('[send-verification-email] SMTP failed:', smtpErr?.message || smtpErr);
      }
    }

    // 3. Fallback con Supabase Auth resend
    try {
      await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: { emailRedirectTo: verifyLink },
      });
      return res.status(200).json({
        success: true,
        method: 'supabase_fallback',
        message: `Instrucciones de verificación enviadas a ${cleanEmail}`,
      });
    } catch (sbErr) {
      console.warn('[send-verification-email] Supabase resend notice:', sbErr?.message || sbErr);
    }

    return res.status(503).json({
      success: false,
      error: 'No hay servicio de correo configurado en este momento. Intenta de nuevo más tarde.',
    });
  } catch (error) {
    console.error('[send-verification-email] Error:', error?.message || error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Error interno al reenviar el correo de verificación',
    });
  }
}
