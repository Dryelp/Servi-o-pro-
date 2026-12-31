// Utilidades compartilhadas da integração Asaas (somente servidor).
// Nenhuma chave fica no código: tudo vem de variáveis de ambiente da Vercel.
//   ASAAS_API_KEY            chave da API do Asaas (sandbox ou produção)
//   ASAAS_ENV                "sandbox" (padrão) ou "production"
//   ASAAS_WEBHOOK_TOKEN      token configurado no webhook do Asaas
//   SUPABASE_URL             URL do projeto Supabase
//   SUPABASE_ANON_KEY        chave anon (validar o token do usuário)
//   SUPABASE_SERVICE_ROLE_KEY chave service_role (atualizar plano; nunca no app)

export const PRECO_PRO = 49.9;

export function asaasBase() {
  return process.env.ASAAS_ENV === 'production'
    ? 'https://api.asaas.com/v3'
    : 'https://api-sandbox.asaas.com/v3';
}

export async function asaasFetch(path, options = {}) {
  const res = await fetch(asaasBase() + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      access_token: process.env.ASAAS_API_KEY || '',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.errors?.[0]?.description || `Asaas respondeu ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

function supaHeaders(serviceRole) {
  const key = serviceRole
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_ANON_KEY;
  return {
    apikey: key || '',
    Authorization: `Bearer ${key || ''}`,
    'Content-Type': 'application/json',
  };
}

// Valida o token do usuário logado no app e devolve o usuário do Supabase.
export async function usuarioDoToken(token) {
  if (!token) return null;
  const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: process.env.SUPABASE_ANON_KEY || '', Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return res.json();
}

export async function lerPerfil(filtro) {
  const res = await fetch(
    `${process.env.SUPABASE_URL}/rest/v1/profiles?${filtro}&select=id,nome,wpp,cnpj,plano,plano_expira,asaas_customer_id,assinatura_id`,
    { headers: supaHeaders(true) }
  );
  if (!res.ok) throw new Error(`Supabase respondeu ${res.status} ao ler perfil`);
  const rows = await res.json();
  return rows[0] || null;
}

// Atualiza colunas de plano com service_role (o trigger do banco só deixa
// o servidor mexer nessas colunas; anon/authenticated são barrados).
export async function atualizarPerfil(id, campos) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/profiles?id=eq.${id}`, {
    method: 'PATCH',
    headers: { ...supaHeaders(true), Prefer: 'return=minimal' },
    body: JSON.stringify(campos),
  });
  if (!res.ok) throw new Error(`Supabase respondeu ${res.status} ao atualizar perfil`);
}

export function json(res, status, obj) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(obj));
}
