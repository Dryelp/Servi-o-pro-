// POST /api/assinatura — cria (ou reaproveita) a assinatura Pro no Asaas.
//
// Autenticada pelo token Supabase do usuário logado. Devolve, quando a API
// permite, o Pix (QR + copia e cola) para pagar DENTRO do app; o link
// externo do Asaas (cartão/boleto) vai junto só como alternativa.
//
// Variáveis de ambiente: ver api/_asaas.js.
import {
  PRECO_PRO, asaasFetch, usuarioDoToken, lerPerfil, atualizarPerfil, json,
} from './_asaas.js';
import { ipDoPedido, permitir } from './_seguranca.js';

function hojeISO() {
  return new Date().toISOString().slice(0, 10);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { erro: 'Método não permitido' });
  if (!permitir(`assinatura-ip:${ipDoPedido(req)}`, 20, 60_000)) {
    return json(res, 429, { erro: 'Muitas tentativas, aguarde um minuto' });
  }
  if (!process.env.ASAAS_API_KEY) {
    return json(res, 503, { erro: 'Pagamento automático ainda não configurado' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const user = await usuarioDoToken(token);
    if (!user?.id) return json(res, 401, { erro: 'Sessão inválida, entre novamente' });
    if (!permitir(`assinatura-user:${user.id}`, 6, 60_000)) {
      return json(res, 429, { erro: 'Muitas tentativas, aguarde um minuto' });
    }

    const perfil = await lerPerfil(`id=eq.${user.id}`);
    if (!perfil) return json(res, 404, { erro: 'Perfil não encontrado' });

    // CPF/CNPJ: o Asaas exige para criar a cobrança. Vem do checkout
    // quando o perfil ainda não tem; fica salvo no perfil.
    let corpo = req.body || {};
    if (typeof corpo === 'string') { try { corpo = JSON.parse(corpo); } catch { corpo = {}; } }
    const docInformado = String(corpo.cpfCnpj || '').replace(/\D/g, '');
    const cpfCnpj = [11, 14].includes(docInformado.length)
      ? docInformado
      : (perfil.cnpj || '').replace(/\D/g, '');
    if (![11, 14].includes(cpfCnpj.length)) {
      return json(res, 422, { erro: 'Informe seu CPF ou CNPJ para assinar' });
    }

    // Escolha de cookies do cliente: vai na referência da assinatura
    // (id|pixel1 ou id|pixel0) pro webhook saber se pode avisar a Meta.
    const refAssinatura = user.id + (corpo.pixelConsent === true ? '|pixel1' : '|pixel0');

    // 1) Cliente no Asaas: reaproveita o salvo, senão busca por referência
    //    externa (id do usuário) e só então cria.
    let customerId = perfil.asaas_customer_id || null;
    if (!customerId) {
      const busca = await asaasFetch(`/customers?externalReference=${encodeURIComponent(user.id)}`);
      customerId = busca.data?.[0]?.id || null;
    }
    if (customerId) {
      // Cliente já existe sem documento: completa antes de cobrar.
      await asaasFetch(`/customers/${customerId}`, {
        method: 'PUT',
        body: JSON.stringify({ cpfCnpj }),
      }).catch(() => null);
    }
    if (!customerId) {
      const criado = await asaasFetch('/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: perfil.nome || user.email,
          email: user.email,
          mobilePhone: (perfil.wpp || '').replace(/\D/g, '') || undefined,
          cpfCnpj,
          externalReference: user.id,
          notificationDisabled: false,
        }),
      });
      customerId = criado.id;
    }

    // 2) Assinatura mensal. billingType UNDEFINED deixa o cliente escolher
    //    Pix, cartão ou boleto na página do Asaas; a primeira cobrança
    //    também gera Pix para pagar dentro do app (passo 3).
    let assinaturaId = perfil.asaas_subscription_id || null;
    let assinatura = null;
    if (assinaturaId) {
      assinatura = await asaasFetch(`/subscriptions/${assinaturaId}`).catch(() => null);
      if (!assinatura || assinatura.status === 'DELETED' || assinatura.status === 'INACTIVE') {
        assinatura = null;
        assinaturaId = null;
      }
    }
    if (!assinatura) {
      assinatura = await asaasFetch('/subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          customer: customerId,
          billingType: 'UNDEFINED',
          value: PRECO_PRO,
          nextDueDate: hojeISO(),
          cycle: 'MONTHLY',
          description: 'AutônomoPro Pro — assinatura mensal',
          externalReference: refAssinatura,
        }),
      });
      assinaturaId = assinatura.id;
    }

    // Assinatura reaproveitada: atualiza a escolha de cookies nela.
    await asaasFetch(`/subscriptions/${assinaturaId}`, {
      method: 'PUT',
      body: JSON.stringify({ externalReference: refAssinatura }),
    }).catch(() => null);

    await atualizarPerfil(user.id, {
      cnpj: cpfCnpj,
      asaas_customer_id: customerId,
      asaas_subscription_id: assinaturaId,
    });

    // 3) Primeira cobrança pendente: link externo + Pix dentro do app.
    const cobrancas = await asaasFetch(
      `/subscriptions/${assinaturaId}/payments?status=PENDING&limit=1`
    ).catch(() => ({ data: [] }));
    const cobranca = cobrancas.data?.[0] || null;

    let pix = null;
    if (cobranca?.id) {
      const qr = await asaasFetch(`/payments/${cobranca.id}/pixQrCode`).catch(() => null);
      if (qr?.payload) {
        pix = { copiaECola: qr.payload, qrBase64: qr.encodedImage || null };
      }
    }

    return json(res, 200, {
      assinaturaId,
      valor: PRECO_PRO,
      invoiceUrl: cobranca?.invoiceUrl || null,
      pix,
    });
  } catch (e) {
    console.error('api/assinatura:', e.message);
    return json(res, 502, { erro: 'Não foi possível gerar a cobrança agora' });
  }
}
