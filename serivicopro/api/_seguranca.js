// Rate limit simples em memória para rotas sensíveis (somente servidor).
// Limita abuso por IP/usuário dentro da mesma instância serverless.
// Não substitui rate limit distribuído (ex.: Supabase Auth no login),
// mas corta rajadas óbvias contra checkout e webhook.
const janelas = new Map();

export function ipDoPedido(req) {
  const bruto = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '';
  return String(bruto).split(',')[0].trim() || 'sem-ip';
}

// Retorna true se pode seguir; false se estourou o limite na janela.
export function permitir(chave, limite, janelaMs, agora = Date.now()) {
  const atual = janelas.get(chave);
  if (!atual || agora >= atual.reset) {
    janelas.set(chave, { conta: 1, reset: agora + janelaMs });
    return true;
  }
  atual.conta += 1;
  return atual.conta <= limite;
}

export function limparJanelas() {
  janelas.clear();
}
