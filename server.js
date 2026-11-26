'use strict';
const express = require('express');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 10000;
const ROOT = __dirname;
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
const gussRate = new Map();

// Solo se publican estos dos archivos. El resto del proyecto queda privado.
app.get(['/', '/index.html'], (_req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get('/config.js', (_req, res) => res.sendFile(path.join(ROOT, 'config.js')));

app.get('/api/status', (_req, res) => res.json({
  ok: true,
  aiConfigured: Boolean(process.env.GEMINI_API_KEY),
  payments: 'disabled_until_provider_authorization'
}));

const SYSTEM = 'Eres GUSS, el asistente oficial de GusGus. Habla siempre en español, breve y claro, y conserva el contexto de la conversación. GusGus no es una tienda: es un intermediario del dinero. Comprador y vendedor se contactan por otros medios (WhatsApp, redes sociales) y usan GusGus para proteger el pago. El vendedor crea el trato con fotos del producto y comparte un código GG-XXXXXXXX con el comprador; el comprador lo escribe, revisa y acepta. Luego paga a la cuenta del administrador (CCI o QR) y sube el comprobante. Solo cuando el administrador verifica que el dinero llegó, el monto aparece como retenido. El vendedor envía el producto y sube la foto del recibo de envío; el comprador sube fotos de lo recibido y confirma. Después el administrador desembolsa al vendedor. La comisión total es configurable y se divide 50/50 entre comprador y vendedor. También hay reventa de entradas para eventos y conciertos con vendedores verificados. No afirmes que un pago o transferencia real ocurrió sin la verificación del administrador. Nunca pidas contraseñas, códigos OTP ni claves privadas. Ayuda a detectar señales de estafa. Si no sabes algo, dilo claramente.';

app.post('/api/guss', async (req, res) => {
  try {
    const auth = req.get('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
    if (!token) return res.status(401).json({ error: 'Inicia sesión para usar GUSS.' });
    if (!supabaseUrl || !supabaseAnonKey) return res.status(503).json({ error: 'Falta configurar SUPABASE_URL y SUPABASE_ANON_KEY en el servidor.' });
    const authResponse = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` } });
    if (!authResponse.ok) return res.status(401).json({ error: 'Tu sesión no es válida. Vuelve a iniciar sesión.' });
    const authUser = await authResponse.json();
    const now = Date.now();
    const bucket = gussRate.get(authUser.id) || { start: now, count: 0 };
    if (now - bucket.start > 60000) { bucket.start = now; bucket.count = 0; }
    bucket.count += 1; gussRate.set(authUser.id, bucket);
    if (bucket.count > 30) return res.status(429).json({ error: 'Has enviado muchos mensajes. Espera un minuto e inténtalo otra vez.' });
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return res.status(503).json({ error: 'GUSS no está conectado: falta GEMINI_API_KEY en el servidor.' });
    const input = Array.isArray(req.body?.messages) ? req.body.messages.slice(-24) : [];
    const contents = input.map(m => ({
      role: m.role === 'model' ? 'model' : 'user',
      parts: [{ text: String(m.text || '').slice(0, 3500) }]
    })).filter(m => m.parts[0].text.trim());
    while (contents.length && contents[0].role === 'model') contents.shift();
    if (!contents.length || contents[contents.length - 1].role !== 'user') {
      return res.status(400).json({ error: 'Escribe un mensaje para GUSS.' });
    }
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM }] },
        contents,
        generationConfig: { temperature: 0.6, maxOutputTokens: 900 }
      })
    });
    const data = await upstream.json();
    if (!upstream.ok) return res.status(502).json({ error: data?.error?.message || 'Google AI no pudo responder.' });
    const answer = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!answer) return res.status(502).json({ error: 'GUSS no recibió una respuesta válida.' });
    res.json({ answer });
  } catch (error) {
    console.error('GUSS error:', error);
    res.status(500).json({ error: 'Error temporal de GUSS. El historial de esta conversación permanece guardado en este dispositivo.' });
  }
});

app.get('/api/payments/status', (_req, res) => res.json({ enabled: false, message: 'Los pagos reales se habilitarán después de integrar y autorizar un proveedor.' }));
app.post('/api/payments/checkout', (_req, res) => res.status(503).json({ error: 'Los pagos reales todavía no están habilitados.' }));
app.get('*', (_req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.listen(PORT, '0.0.0.0', () => console.log(`GusGus iniciado en puerto ${PORT}`));
