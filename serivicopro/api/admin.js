// GET /api/admin — agregados do painel do dono (somente Andryel).
//
// Segurança: valida o token Supabase no servidor e confere o e-mail do
// dono ANTES de ler qualquer dado. A leitura usa service_role somente
// aqui no servidor (variável de ambiente da Vercel); nenhuma chave
// secreta vai para o navegador. Sem token -> 401; logado mas não é o
// dono -> 403, sem devolver dado nenhum.
//
// Só agregados + lista mínima (nome, plano, vencimento, cadastro).
// Nada de WhatsApp, CNPJ, endereço ou dados dos clientes dos usuários.
import { PRECO_PRO, usuarioDoToken, json } from './_asaas.js';

const EMAIL_DONO = 'andryelp09@gmail.com';

function supaBase() {
  return (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
}

function headersServidor() {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key && !key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function lerTabela(caminho) {
  const res = await fetch(`${supaBase()}/rest/v1/${caminho}`, {
    headers: headersServidor(),
  });
  if (!res.ok) throw new Error(`Supabase respondeu ${res.status} ao ler ${caminho.split('?')[0]}`);
  return res.json();
}

function diasAtrasISO(dias) {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return d.toISOString().slice(0, 10);
}

export function agregar(perfis, usuariosAtivos30d, hoje = new Date()) {
  const hojeISO = hoje.toISOString().slice(0, 10);
  const limite7 = diasAtrasISO(7);
  const limite30 = diasAtrasISO(30);

  let pagantes = 0, free = 0, vencidos = 0, novos7 = 0, novos30 = 0;
  for (const p of perfis) {
    const expira = (p.plano_expira || '').slice(0, 10);
    if (p.plano === 'pro' && expira >= hojeISO) pagantes++;
    else if (p.plano === 'pro') vencidos++;
    else free++;
    const criado = (p.created_at || '').slice(0, 10);
    if (criado >= limite7) novos7++;
    if (criado >= limite30) novos30++;
  }

  return {
    totalCadastros: perfis.length,
    // Ativo = teve serviço com data nos últimos 30 dias (dado real da
    // tabela servicos). null quando a leitura não foi possível.
    ativos30d: usuariosAtivos30d,
    pagantesPro: pagantes,
    free,
    vencidosPendentes: vencidos,
    novos7d: novos7,
    novos30d: novos30,
    // Estimativa, não é o recebido: pagantes válidos x preço do Pro.
    mrrEstimado: Math.round(pagantes * PRECO_PRO * 100) / 100,
    precoPro: PRECO_PRO,
    // O banco não guarda histórico de cancelamento; sem inventar churn.
    cancelamentos: null,
    churn: null,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { erro: 'Método não permitido' });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return json(res, 503, { erro: 'Painel ainda não configurado' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { erro: 'Sessão inválida, entre novamente' });
    const user = await usuarioDoToken(token);
    if (!user?.id) return json(res, 401, { erro: 'Sessão inválida, entre novamente' });
    if ((user.email || '').toLowerCase() !== EMAIL_DONO) {
      return json(res, 403, { erro: 'Acesso restrito ao dono' });
    }

    const perfis = await lerTabela(
      'profiles?select=nome,plano,plano_expira,created_at&order=created_at.desc&limit=1000'
    );

    let ativos30d = null;
    try {
      const recentes = await lerTabela(
        `servicos?select=user_id&dt=gte.${diasAtrasISO(30)}&limit=5000`
      );
      ativos30d = new Set(recentes.map((s) => s.user_id)).size;
    } catch {
      ativos30d = null; // painel segue sem o número, sem inventar
    }

    return json(res, 200, {
      geradoEm: new Date().toISOString(),
      ...agregar(perfis, ativos30d),
      usuarios: perfis.map((p) => ({
        nome: p.nome || '(sem nome)',
        plano: p.plano || 'free',
        planoExpira: (p.plano_expira || '').slice(0, 10) || null,
        cadastro: (p.created_at || '').slice(0, 10) || null,
      })),
    });
  } catch (e) {
    console.error('api/admin:', e.message);
    return json(res, 502, { erro: 'Não foi possível carregar os números' });
  }
}
