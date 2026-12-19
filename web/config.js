// =====================================================
// Endereço do servidor de sinalização
// - No seu PC (npm start): deixe vazio -> usa o mesmo endereço do site
// - No GitHub Pages: aponta pro servidor no Render
// =====================================================
// - ?simular-queda no endereço: finge que o servidor está fora do ar (só nesta aba,
//   pra ver as mensagens de "servidor fora do ar" sem derrubar nada de verdade)
const simularQueda = new URLSearchParams(location.search).has('simular-queda');
window.TELA_AO_VIVO = {
  servidor: simularQueda
    ? 'https://servidor-fora-do-ar.invalid' // ".invalid" nunca existe: toda conexão falha
    : location.hostname.endsWith('github.io') ? 'https://tela-ao-vivo-27wj.onrender.com' : '',
};
