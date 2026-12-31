// GET /api/admin — painel do dono (somente Andryel).
// GET /api/admin?cliente=<id> — detalhe de um cliente (somente dono).
// Segurança: valida token e e-mail do dono ANTES de ler qualquer dado.
// service_role só no servidor. Sem WhatsApp/CNPJ/endereço.
import { usuarioDoToken, json } from './_asaas.js';
const EMAIL_DONO = 'andryelp09@gmail.com';
const base = () => (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
function headers() {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const h = { apikey: key, 'Content-Type': 'application/json' };
  if (key && !key.startsWith('sb_')) h.Authorization = `Bearer ${key}`;
  return h;
}
async function ler(caminho) {
  const r = await fetch(`${base()}/rest/v1/${caminho}`, { headers: headers() });
  if (!r.ok) throw new Error(`Supabase ${r.status} em ${caminho.split('?')[0]}`);
  return r.json();
}
async function emailsAuth() {
  try {
    const r = await fetch(`${base()}/auth/v1/admin/users?per_page=1000`, { headers: headers() });
    if (!r.ok) return new Map();
    const j = await r.json();
    return new Map((j.users || []).map(u => [u.id, { email: u.email || null, criado: u.created_at || null }]));
  } catch { return new Map(); }
}
const diasISO = d => { const x = new Date(); x.setDate(x.getDate() - d); return x.toISOString().slice(0, 10); };
export function statusPlano(p, hoje = new Date()) {
  const expira = (p.plano_expira || '').slice(0, 10);
  if (p.plano === 'pro') return expira >= hoje.toISOString().slice(0, 10) ? 'pro' : 'vencido';
  return 'free';
}
export function agregar(perfis, ativos30d, hoje = new Date()) {
  let pagantes = 0, free = 0, vencidos = 0, novos7 = 0, novos30 = 0;
  for (const p of perfis) {
    const s = statusPlano(p, hoje);
    if (s === 'pro') pagantes++; else if (s === 'vencido') vencidos++; else free++;
    const c = (p.created_at || '').slice(0, 10);
    if (c >= diasISO(7)) novos7++;
    if (c >= diasISO(30)) novos30++;
  }
  return { totalCadastros: perfis.length, ativos30d, pagantesPro: pagantes, free, vencidosPendentes: vencidos, novos7d: novos7, novos30d: novos30, cancelamentos: null, churn: null };
}
export function saudeFinanceira(servicos, clientesCount, hoje = new Date()) {
  const mes = hoje.toISOString().slice(0, 7), hojeISO = hoje.toISOString().slice(0, 10);
  let feitos = 0, recebidoMes = 0, recebidoTotal = 0, aReceber = 0, atrasado = 0;
  for (const s of servicos || []) {
    const val = Number(s.val) || 0, dt = (s.dt || '').slice(0, 10);
    if (s.sts_srv === 'Realizado') feitos++;
    if (s.sts_pag === 'Pago') { recebidoTotal += val; if (dt.startsWith(mes)) recebidoMes += val; }
    if (s.sts_pag === 'Pendente') { aReceber += val; if (dt && dt < hojeISO) atrasado += val; }
  }
  return { servicosFeitos: feitos, servicosTotal: (servicos || []).length, recebidoMes, recebidoTotal, aReceber, atrasado, clientes: clientesCount };
}
async function dono(req, res) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { json(res, 401, { erro: 'Sessão inválida, entre novamente' }); return null; }
  const user = await usuarioDoToken(token);
  if (!user?.id) { json(res, 401, { erro: 'Sessão inválida, entre novamente' }); return null; }
  if ((user.email || '').toLowerCase() !== EMAIL_DONO) { json(res, 403, { erro: 'Acesso restrito ao dono' }); return null; }
  return user;
}
export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido' });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return json(res, 503, { erro: 'Painel ainda não configurado' });
  try {
    if (!await dono(req, res)) return;
    const url = new URL(req.url || '/', 'http://x');
    const clienteId = url.searchParams.get('cliente');
    const emails = await emailsAuth();
    if (clienteId) {
      if (!/^[0-9a-f-]{36}$/i.test(clienteId)) return json(res, 400, { erro: 'Cliente inválido' });
      const perfis = await ler(`profiles?select=id,nome,plano,plano_expira,created_at&id=eq.${clienteId}&limit=1`);
      if (!perfis.length) return json(res, 404, { erro: 'Cliente não encontrado' });
      const p = perfis[0], auth = emails.get(p.id) || {};
      let saude = null;
      try {
        const [srvs, clis] = await Promise.all([
          ler(`servicos?select=dt,val,sts_srv,sts_pag&user_id=eq.${clienteId}&limit=5000`),
          ler(`clientes?select=id&user_id=eq.${clienteId}&limit=5000`),
        ]);
        saude = saudeFinanceira(srvs, clis.length);
      } catch { saude = null; }
      return json(res, 200, { cliente: { id: p.id, nome: p.nome || null, email: auth.email || null, adesao: p.created_at || auth.criado || null, plano: p.plano || 'free', status: statusPlano(p), vencimento: p.plano_expira || null, saude } });
    }
    const perfis = await ler('profiles?select=id,nome,plano,plano_expira,created_at&order=created_at.desc&limit=1000');
    let ativos30d = null;
    try {
      const rec = await ler(`servicos?select=user_id&dt=gte.${diasISO(30)}&limit=5000`);
      ativos30d = new Set(rec.map(s => s.user_id)).size;
    } catch { ativos30d = null; }
    const clientes = perfis.map(p => ({ id: p.id, nome: p.nome || null, email: emails.get(p.id)?.email || null, plano: p.plano || 'free', status: statusPlano(p), adesao: p.created_at || null, vencimento: p.plano_expira || null }));
    return json(res, 200, { geradoEm: new Date().toISOString(), ...agregar(perfis, ativos30d), clientes });
  } catch (e) {
    console.error('api/admin:', e.message);
    return json(res, 502, { erro: 'Não foi possível carregar os números' });
  }
}
