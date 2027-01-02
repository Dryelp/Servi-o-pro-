// GET /api/keepalive — sinal de vida diário para o Supabase não pausar
// o projeto gratuito por inatividade (cliente pagando + app fora do ar
// é o risco que isto evita). Chamado pelo Vercel Cron (ver vercel.json).
//
// Proteção: exige o segredo de cron. A Vercel envia automaticamente
// "Authorization: Bearer <CRON_SECRET>" quando a variável CRON_SECRET
// existe no projeto. Sem ela configurada, a rota responde 503 e não
// faz nada — criar CRON_SECRET na Vercel é o passo manual único.
//
// A consulta é só leitura, mínima (1 linha, só o id) e o resultado NÃO
// é devolvido: a resposta é apenas { ok: true }. Nenhum dado é alterado.
// Variáveis: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
import { timingSafeEqual } from 'node:crypto';
import { json } from './_asaas.js';

function segredoConfere(recebido, esperado) {
  const a = Buffer.from(recebido || '');
  const b = Buffer.from(esperado || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido' });

  const segredo = (process.env.CRON_SECRET || '').trim();
  if (!segredo) return json(res, 503, { erro: 'Keepalive ainda não configurado' });

  const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!segredoConfere(auth, segredo)) return json(res, 401, { erro: 'Não autorizado' });

  const base = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!base || !key) return json(res, 503, { erro: 'Keepalive ainda não configurado' });

  try {
    const headers = { apikey: key };
    // Chaves novas (sb_secret_) vão só no apikey; JWT legado vai nos dois.
    if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
    const r = await fetch(`${base}/rest/v1/profiles?select=id&limit=1`, { headers });
    if (!r.ok) {
      console.error(`api/keepalive: Supabase respondeu ${r.status}`);
      return json(res, 502, { erro: 'Supabase não respondeu ao keepalive' });
    }
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error('api/keepalive:', e.message);
    return json(res, 502, { erro: 'Supabase não respondeu ao keepalive' });
  }
}
