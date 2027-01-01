// POST /api/cancelar-assinatura — cancela a recorrência no Asaas.
// Autenticada pelo token Supabase; só cancela a assinatura do próprio usuário.
// Remove a assinatura no Asaas (para de gerar cobrança e apaga pendentes),
// mantém plano/plano_expira: Pro vale até o fim do período já pago.
// Limpa asaas_subscription_id: sem assinatura + Pro até a validade =
// cancelado sem renovação, e assinar de novo cria assinatura nova.
import { asaasFetch, usuarioDoToken, lerPerfil, atualizarPerfil, json } from './_asaas.js';
import { ipDoPedido, permitir } from './_seguranca.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { erro: 'Método não permitido' });
  if (!permitir(`cancelar-ip:${ipDoPedido(req)}`, 20, 60_000)) {
    return json(res, 429, { erro: 'Muitas tentativas, aguarde um minuto' });
  }
  if (!process.env.ASAAS_API_KEY) {
    return json(res, 503, { erro: 'Cancelamento automático ainda não configurado' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const user = await usuarioDoToken(token);
    if (!user?.id) return json(res, 401, { erro: 'Sessão inválida, entre novamente' });
    if (!permitir(`cancelar-user:${user.id}`, 6, 60_000)) {
      return json(res, 429, { erro: 'Muitas tentativas, aguarde um minuto' });
    }
    const perfil = await lerPerfil(`id=eq.${user.id}`);
    if (!perfil) return json(res, 404, { erro: 'Perfil não encontrado' });
    if (!perfil.asaas_subscription_id) {
      return json(res, 200, { ok: true, jaCancelada: true, planoExpira: perfil.plano_expira || null });
    }
    await asaasFetch(`/subscriptions/${encodeURIComponent(perfil.asaas_subscription_id)}`, { method: 'DELETE' });
    await atualizarPerfil(perfil.id, { asaas_subscription_id: null });
    return json(res, 200, { ok: true, planoExpira: perfil.plano_expira || null });
  } catch (e) {
    console.error('api/cancelar-assinatura:', e.message);
    return json(res, 502, { erro: 'Não consegui cancelar no Asaas agora. Tente de novo ou fale no suporte.' });
  }
}
