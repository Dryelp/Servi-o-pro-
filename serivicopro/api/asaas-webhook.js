// POST /api/asaas-webhook — recebe os avisos do Asaas e atualiza o plano.
//
// Segurança: o Asaas manda o token configurado no header
// "asaas-access-token"; comparamos com ASAAS_WEBHOOK_TOKEN em tempo
// constante. Sem token válido, nada muda.
//
// Regras (idempotentes: repetir o mesmo evento gera o mesmo estado):
//   PAYMENT_CONFIRMED / PAYMENT_RECEIVED -> plano "pro", validade =
//     vencimento da cobrança + 1 mês.
//   PAYMENT_OVERDUE -> mantém "pro" com a validade no vencimento; o app
//     aplica a carência (aviso) e depois o modal de pendência.
//   PAYMENT_REFUNDED / PAYMENT_CHARGEBACK_REQUESTED -> volta "free".
//   SUBSCRIPTION_DELETED / SUBSCRIPTION_INACTIVATED -> não corta na hora;
//     o Pro vale até plano_expira e o app trata o vencimento.
//
// O usuário é localizado pelo externalReference (id do Supabase gravado na
// assinatura) ou, em último caso, por asaas_subscription_id / asaas_customer_id.
import { timingSafeEqual, createHash } from 'node:crypto';
import { lerPerfil, atualizarPerfil, json } from './_asaas.js';
import { ipDoPedido, permitir } from './_seguranca.js';

function tokenValido(recebido) {
  const esperado = process.env.ASAAS_WEBHOOK_TOKEN || '';
  if (!esperado || !recebido) return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

function maisUmMes(dataISO) {
  const d = new Date(`${dataISO}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

// Evento de compra pra Meta (API de Conversões), direto do servidor.
// Só dispara se META_CAPI_TOKEN estiver configurado na Vercel. Falha aqui
// nunca derruba o webhook: o plano já foi liberado antes do envio.
// event_id = id do pagamento no Asaas, então CONFIRMED + RECEIVED do
// mesmo pagamento contam uma compra só (deduplicação da Meta).
async function enviarCompraMeta(perfil, pagamento) {
  const token = process.env.META_CAPI_TOKEN || '';
  if (!token || !pagamento.id) return;
  const sha = (v) => createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');
  const fone = (perfil.wpp || '').replace(/\D/g, '');
  const userData = { external_id: [sha(perfil.id)] };
  if (fone.length >= 10) userData.ph = [sha(fone.startsWith('55') ? fone : '55' + fone)];
  try {
    await fetch(`https://graph.facebook.com/v21.0/1852033229356385/events?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: [{
          event_name: 'Purchase',
          event_time: Math.floor(Date.now() / 1000),
          event_id: pagamento.id,
          action_source: 'website',
          event_source_url: 'https://autonomopro.vercel.app/vendas',
          user_data: userData,
          custom_data: { value: Number(pagamento.value) || 49.9, currency: 'BRL' },
        }],
      }),
    });
  } catch (e) {
    console.error('api/asaas-webhook compra Meta:', e.message);
  }
}

export async function processarEvento(evento) {
  const pagamento = evento.payment || {};
  const assinatura = evento.subscription || {};
  const refBruta = pagamento.externalReference || assinatura.externalReference || null;
  const ref = refBruta ? String(refBruta).split('|')[0] : null;
  const pixelConsent = !!refBruta && String(refBruta).endsWith('|pixel1');
  const assinaturaId = pagamento.subscription || assinatura.id || null;
  const customerId = pagamento.customer || assinatura.customer || null;

  let perfil = null;
  if (ref) perfil = await lerPerfil(`id=eq.${encodeURIComponent(ref)}`);
  if (!perfil && assinaturaId) {
    perfil = await lerPerfil(`asaas_subscription_id=eq.${encodeURIComponent(assinaturaId)}`);
  }
  if (!perfil && customerId) {
    perfil = await lerPerfil(`asaas_customer_id=eq.${encodeURIComponent(customerId)}`);
  }
  if (!perfil) return { ignorado: 'perfil não localizado' };

  const vencimento = pagamento.dueDate || null;
  switch (evento.event) {
    case 'PAYMENT_CONFIRMED':
    case 'PAYMENT_RECEIVED':
      await atualizarPerfil(perfil.id, {
        plano: 'pro',
        plano_expira: vencimento ? maisUmMes(vencimento) : maisUmMes(new Date().toISOString().slice(0, 10)),
        ...(assinaturaId ? { asaas_subscription_id: assinaturaId } : {}),
        ...(customerId ? { asaas_customer_id: customerId } : {}),
      });
      if (pixelConsent) await enviarCompraMeta(perfil, pagamento);
      return { acao: 'pro liberado' };
    case 'PAYMENT_OVERDUE':
      if (perfil.plano === 'pro' && vencimento) {
        await atualizarPerfil(perfil.id, { plano_expira: `${vencimento}T12:00:00Z` });
      }
      return { acao: 'pendência marcada (carência no app)' };
    case 'PAYMENT_REFUNDED':
    case 'PAYMENT_CHARGEBACK_REQUESTED':
      await atualizarPerfil(perfil.id, { plano: 'free', plano_expira: null });
      return { acao: 'voltou para free' };
    case 'SUBSCRIPTION_DELETED':
    case 'SUBSCRIPTION_INACTIVATED':
      // Não corta na hora: mantém plano/plano_expira. Limpa o id da
      // assinatura para não renovar nem reaproveitar assinatura morta.
      if (perfil.asaas_subscription_id) {
        await atualizarPerfil(perfil.id, { asaas_subscription_id: null });
      }
      return { acao: 'cancelada; Pro vale até o fim do período pago' };
    default:
      return { ignorado: `evento ${evento.event} sem ação` };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { erro: 'Método não permitido' });
  if (!tokenValido(req.headers['asaas-access-token'])) {
    // Só tentativas inválidas contam: evento legítimo do Asaas nunca é
    // barrado pelo limite, força bruta no token sim.
    if (!permitir(`webhook-invalido:${ipDoPedido(req)}`, 20, 60_000)) {
      return json(res, 429, { erro: 'Muitas tentativas' });
    }
    return json(res, 401, { erro: 'Token inválido' });
  }
  try {
    const evento = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const resultado = await processarEvento(evento);
    return json(res, 200, { ok: true, ...resultado });
  } catch (e) {
    console.error('api/asaas-webhook:', e.message);
    // 500 faz o Asaas reenviar o evento depois; nada foi aplicado pela metade
    // porque cada evento faz no máximo um UPDATE.
    return json(res, 500, { erro: 'Falha ao processar evento' });
  }
}
