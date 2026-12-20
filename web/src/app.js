// =====================================================
// Tela ao Vivo - app do navegador (versão P2P)
// Fluxo: acordar servidor -> início (criar/entrar) -> sala
// =====================================================
import { Sinalizacao } from './conexao.js?v=__VERSAO__';
import { MalhaP2P, QUALIDADES, CAPTURA_AUTOMATICA, CAMERA, codecsDisponiveis } from './p2p.js?v=__VERSAO__';
import { prepararFeedback, mostrarBotoesFeedback } from './feedback.js?v=__VERSAO__';
import { prepararConta, mostrarConta, temConta, contaAtual, sessaoAtual, loginDisponivel } from './conta.js?v=__VERSAO__';
import { prepararSeletorQualidade } from './seletor-qualidade.js?v=__VERSAO__';
import { opcoesDeSom, somDoComputadorLinux, explicarSemSom, sistema, navegadorCaptaSom } from './som.js?v=__VERSAO__';

// =====================================================
// Versões misturadas?
// O navegador pode reaproveitar um HTML antigo (cache de até 10 min no GitHub
// Pages) e mesmo assim baixar o JS novo. HTML velho + JS novo = elementos que
// não existem = site travado. Se a versão do HTML for diferente da deste JS,
// recarrega UMA vez pedindo o HTML de novo (o ?atualizar= fura o cache).
// =====================================================
(() => {
  const versaoJs = new URL(import.meta.url).searchParams.get('v');
  const versaoHtml = document.querySelector('meta[name="versao"]')?.content;
  const url = new URL(location.href);
  if (!versaoJs || versaoJs.includes('VERSAO')) return; // rodando no PC (sem número de versão)
  if (versaoJs === versaoHtml) {
    // Tudo certo: tira o ?atualizar= do endereço, se tiver
    if (url.searchParams.has('atualizar')) {
      url.searchParams.delete('atualizar');
      history.replaceState(null, '', url);
    }
    return;
  }
  if (url.searchParams.get('atualizar') === versaoJs) return; // já tentou: segue (melhor que ficar em loop)
  url.searchParams.set('atualizar', versaoJs);
  location.replace(url);
  throw new Error('Atualizando o site pra versão nova...'); // para aqui; a página vai recarregar
})();

// =====================================================
// Endereço do servidor (vem do config.js)
// =====================================================
const BASE = String(window.TELA_AO_VIVO?.servidor ?? '').replace(/\/+$/, '');
const api = (caminho) => `${BASE}${caminho}`;
const URL_WS = BASE
  ? `${BASE.replace(/^http/, 'ws')}/ws`
  : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

// =====================================================
// Elementos da página
// =====================================================
const $ = (id) => document.getElementById(id);
const el = {
  telaInicio: $('tela-inicio'),
  telaSala: $('tela-sala'),
  statusServidor: $('status-servidor'),
  progresso: $('progresso'),
  progressoBarra: $('progresso-barra'),
  campoNome: $('campo-nome'),
  campoCodigo: $('campo-codigo'),
  campoSenhaCriar: $('campo-senha-criar'),
  checkSenha: $('check-senha'),
  selectLimite: $('select-limite'),
  esperaVaga: $('espera-vaga'),
  textoEspera: $('texto-espera'),
  botaoCancelarEspera: $('botao-cancelar-espera'),
  campoSenhaEntrar: $('campo-senha-entrar'),
  botaoCriar: $('botao-criar'),
  formEntrar: $('form-entrar'),
  erroInicio: $('erro-inicio'),

  textoCodigo: $('texto-codigo'),
  iconeSenha: $('icone-senha'),
  seloTrancada: $('selo-trancada'),
  botaoCopiar: $('botao-copiar'),
  botaoTrancar: $('botao-trancar'),
  botaoSair: $('botao-sair'),
  selectQualidade: $('select-qualidade'),
  infoQualidade: $('info-qualidade'),
  avisoUltra: $('aviso-ultra'),
  selectCodec: $('select-codec'),
  checkAudio: $('check-audio'),
  botaoTransmitir: $('botao-transmitir'),
  botaoCamera: $('botao-camera'),
  infoEspectadores: $('info-espectadores'),
  aviso: $('aviso-sala'),
  grade: $('grade-telas'),
  vazio: $('vazio'),
  contadorPessoas: $('contador-pessoas'),
  listaPessoas: $('lista-pessoas'),
  listaChat: $('lista-chat'),
  naoLidas: $('nao-lidas'),
  formChat: $('form-chat'),
  campoChat: $('campo-chat'),
};

// =====================================================
// Estado do app
// =====================================================
const estado = {
  servidorPronto: false,
  sinal: null,
  malha: null,
  codigo: null,
  meuId: null,
  bilhete: null, // comprovante pra voltar pra sala (F5, queda, servidor reiniciado)
  donoId: null,
  trancada: false,
  pessoas: new Map(), // id -> { nome, transmitindo }
  telas: new Map(), // id -> { tile, video, ... } (telas dos outros)
  streams: new Map(), // id -> MediaStream recebido daquela pessoa
  cameras: new Map(), // id -> { tile, video } (câmeras dos outros)
  camerasRecebidas: new Map(), // id -> MediaStream da câmera daquela pessoa
  idsCamera: new Map(), // id -> Set com ids de stream que já foram câmera (nunca viram "tela")
  minhaCamera: null, // tile da minha câmera (prévia)
  mudos: new Set(), // ids com o som desligado por mim
  somLiberadoEm: 0,
  mudosPeloNavegador: new Set(), // ids mudos porque o navegador bloqueou o som automático
  volumes: new Map(), // id -> volume (0 a 1)
  destaque: null, // id da tela em destaque (grande)
  minhaTela: null, // { tile, status }
  espectadores: [], // ids de quem vê a MINHA tela
  voltando: new Map(), // id -> timer (pessoas que podem voltar depois de o servidor reiniciar)
  limite: 8, // máximo de pessoas da sala (o dono escolheu)
  ultraConfirmado: false, // já disse "sim" pro Ultra nesta página
  qualidadeAnterior: 'automatica', // pra voltar se cancelar o Ultra
  timerEspera: null, // sala cheia: tentando entrar de tempos em tempos
  saidasRecentes: new Map(), // nome -> timer (quem saiu há pouco: se voltar logo, o chat nem fica sabendo)
  naoLidas: 0,
  chatVisivel: true,
  mudandoTransmissao: false,
  timerPing: null,
};

// =====================================================
// Utilidades
// =====================================================
function guardar(chave, valor) {
  try { localStorage.setItem(chave, valor); } catch { /* navegador bloqueou */ }
}
function ler(chave) {
  try { return localStorage.getItem(chave); } catch { return null; }
}

// ---------- Sessão da aba (pra voltar depois do F5) ----------
// sessionStorage: some quando a aba fecha, mas sobrevive ao F5
const CHAVE_SESSAO = 'tela-ao-vivo-sessao';
function salvarSessao() {
  try { sessionStorage.setItem(CHAVE_SESSAO, JSON.stringify({ codigo: estado.codigo, bilhete: estado.bilhete })); } catch { /* ok */ }
}
function lerSessao() {
  try { return JSON.parse(sessionStorage.getItem(CHAVE_SESSAO) || 'null'); } catch { return null; }
}
function apagarSessao() {
  try { sessionStorage.removeItem(CHAVE_SESSAO); } catch { /* ok */ }
}

// Motivo de ter voltado pra tela inicial (ex: "Você foi removido da sala")
const CHAVE_AVISO = 'tela-ao-vivo-aviso';
function lerAvisoGuardado() {
  try {
    const texto = sessionStorage.getItem(CHAVE_AVISO);
    sessionStorage.removeItem(CHAVE_AVISO);
    return texto;
  } catch {
    return null;
  }
}

function normalizarCodigo(texto) {
  return String(texto ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function criar(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined) elemento.textContent = texto; // textContent = seguro contra HTML malicioso
  return elemento;
}

const nomeDe = (id) => estado.pessoas.get(id)?.nome ?? 'Alguém';

// Cada pessoa ganha uma cor fixa (calculada a partir do id)
function corDe(id) {
  let soma = 0;
  for (const c of String(id)) soma = (soma * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${soma}, 70%, 65%)`;
}

let timerAviso = null;
function mostrarAviso(texto, fixo = false) {
  el.aviso.textContent = texto;
  el.aviso.hidden = false;
  clearTimeout(timerAviso);
  if (!fixo) timerAviso = setTimeout(() => (el.aviso.hidden = true), 8000);
}

function esconderAviso() {
  el.aviso.hidden = true;
}

function mostrarErroInicio(texto) {
  el.erroInicio.textContent = texto;
}

function setCarregando(sim) {
  const bloqueado = sim || !estado.servidorPronto;
  el.botaoCriar.disabled = bloqueado;
  el.formEntrar.querySelector('button').disabled = bloqueado;
}

// -----------------------------------------------------
// Erros de conexão: em vez de mensagem técnica ("Failed to fetch",
// "NetworkError...", "Load failed", "Unexpected token <"), diz de quem é o problema
// -----------------------------------------------------
class ErroServidorFora extends Error {}

// Lê a resposta do servidor. Página de erro do Render (502/503, em HTML) = servidor fora
async function lerResposta(resposta, padrao) {
  if (resposta.status >= 500) throw new ErroServidorFora('servidor fora');
  const dados = await resposta.json().catch(() => {
    throw new ErroServidorFora('servidor fora');
  });
  if (!resposta.ok) throw new Error(dados.erro || padrao);
  return dados;
}

function falhaDeConexao(erro) {
  if (erro instanceof ErroServidorFora) return true;
  // fetch sem rede: Chrome "Failed to fetch", Firefox "NetworkError...", Safari "Load failed"
  if (erro?.name === 'TypeError' && /fetch|network|load failed/i.test(erro.message)) return true;
  if (erro?.name === 'TimeoutError' || erro?.name === 'AbortError') return true;
  // WebSocket (conexao.js)
  return /conectar ao servidor|Sem conexão com o servidor|Conexão perdida/.test(erro?.message ?? '');
}

async function mostrarErro(erro) {
  if (!falhaDeConexao(erro)) return mostrarErroInicio(erro.message);
  const comInternet = await internetFunciona();
  mostrarErroInicio(
    comInternet
      ? 'Não deu pra entrar: o servidor do Tela ao Vivo está fora do ar agora (não é a sua internet). Os botões voltam quando ele voltar.'
      : 'Não deu pra entrar: você está sem internet.'
  );
  // Trava os botões e volta a esperar o servidor (com os avisos e as novas tentativas)
  estado.servidorPronto = false;
  setCarregando(false);
  iniciar();
}

// Botão de "clique duas vezes pra confirmar" (sem janela de confirmação do navegador)
function confirmarComSegundoClique(botao, textoConfirmar, acao) {
  const textoOriginal = botao.textContent;
  let timer = null;
  botao.addEventListener('click', () => {
    if (botao.dataset.confirmando) {
      clearTimeout(timer);
      delete botao.dataset.confirmando;
      botao.textContent = textoOriginal;
      acao();
      return;
    }
    botao.dataset.confirmando = '1';
    botao.textContent = textoConfirmar;
    timer = setTimeout(() => {
      delete botao.dataset.confirmando;
      botao.textContent = textoOriginal;
    }, 3000);
  });
}

// =====================================================
// ACORDAR O SERVIDOR
// No plano grátis do Render, ele desliga depois de 15 min parado
// e leva até ~1 minuto pra voltar. O site já abre na hora e espera.
// =====================================================
async function acordarServidor() {
  const inicio = Date.now();
  el.statusServidor.className = 'status-servidor';
  el.statusServidor.textContent = 'Conectando ao servidor...';

  // ---------- Barra de progresso (aparece se demorar) ----------
  const ESPERADO_MS = 60_000;
  let timerBarra = null;
  const avisoLento = setTimeout(() => {
    el.statusServidor.textContent = 'Acordando o servidor... Isso só acontece quando ninguém usou o site por um tempo.';
    el.progresso.hidden = false;
    timerBarra = setInterval(() => {
      const passou = Date.now() - inicio;
      // Vai até 95% em ~1 min e fica esperando ali
      el.progressoBarra.style.width = `${Math.min(95, (passou / ESPERADO_MS) * 95)}%`;
    }, 300);
  }, 2500);

  const terminar = () => {
    clearTimeout(avisoLento);
    clearInterval(timerBarra);
    el.progressoBarra.style.width = '100%';
    setTimeout(() => (el.progresso.hidden = true), 400);
  };

  while (Date.now() - inicio < 120_000 && navigator.onLine) {
    try {
      const resposta = await fetch(api('/saude'), { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
      if (resposta.ok) {
        // O servidor diz se o feedback está ligado (tem o webhook do Discord)
        const saude = await resposta.json().catch(() => ({}));
        mostrarBotoesFeedback(saude.feedback === true);
        mostrarConta(saude); // "Entrar com Discord" (só se o login estiver disponível)
        terminar();
        estado.servidorPronto = true;
        el.statusServidor.className = 'status-servidor ok';
        el.statusServidor.textContent = 'Servidor online';
        // O aviso "Não deu pra entrar: servidor fora / sem internet" já não vale mais
        if (el.erroInicio.textContent.startsWith('Não deu pra entrar')) mostrarErroInicio('');
        setCarregando(false);
        return true;
      }
    } catch {
      // ainda acordando -> tenta de novo
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  terminar();
  await mostrarServidorFora();
  return false;
}

// -----------------------------------------------------
// Servidor não respondeu: de quem é o problema?
// Se o próprio site (GitHub Pages) responde, a internet da pessoa está boa
// e quem está fora é o servidor. Continua tentando sozinho a cada 30s.
// -----------------------------------------------------
async function internetFunciona() {
  if (!navigator.onLine) return false;
  try {
    const r = await fetch(`./config.js?checar=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function mostrarServidorFora() {
  const comInternet = await internetFunciona();
  el.statusServidor.className = 'status-servidor erro';
  el.statusServidor.textContent = comInternet
    ? 'O servidor do Tela ao Vivo está fora do ar agora. Não é a sua internet. Tentando de novo sozinho a cada 30 segundos. '
    : 'Você está sem internet. Confira o Wi-Fi ou o cabo: o site tenta de novo sozinho quando ela voltar. ';
  const tentar = criar('button', 'botao pequeno', 'Tentar agora');
  tentar.addEventListener('click', () => {
    clearTimeout(estado.timerNovaTentativa);
    iniciar();
  });
  el.statusServidor.append(tentar);
  // Tenta de novo sozinho (sem internet: quando ela voltar, ver o 'online' lá embaixo)
  clearTimeout(estado.timerNovaTentativa);
  estado.timerNovaTentativa = setTimeout(iniciar, comInternet ? 30_000 : 10_000);
}

// =====================================================
// TELA DE INÍCIO
// =====================================================

// ---------- Feedback (os botões só aparecem se o servidor tiver o webhook) ----------
prepararFeedback({
  api,
  nomeAtual: () => el.campoNome.value.trim(),
  onde: () => (el.telaSala.hidden ? 'inicio' : 'sala'),
});

// ---------- Conta opcional (login com Discord) ----------
prepararConta({
  api,
  // Logado: o nome é o da conta (o servidor usa ele de qualquer jeito, por causa do ✔)
  aoMudarNome: (nome) => {
    el.campoNome.value = nome;
  },
  aoMudarConta: aplicarConta,
  mostrarErro: (texto) => {
    el.erroInicio.textContent = texto;
    el.erroInicio.classList.add('destaque');
  },
});

// ---------- Qualidade: botão + painel (a <select> escondida continua sendo a "fonte da verdade") ----------
prepararSeletorQualidade(el.selectQualidade);

// -----------------------------------------------------
// Benefícios da conta na tela
//   - nome travado (é o da conta; muda em "Minha conta")
//   - "Usar a minha sala fixa" no Criar sala
//   - Ultra (4K) só com conta
// -----------------------------------------------------
function aplicarConta(conta) {
  el.campoNome.readOnly = !!conta;
  el.campoNome.title = conta ? 'É o nome da sua conta. Pra mudar, use "Minha conta".' : '';
  if ($('linha-fixa')) $('linha-fixa').hidden = !conta?.salaFixa;
  if ($('codigo-fixa')) $('codigo-fixa').textContent = conta?.salaFixa ?? '';
  aplicarUltraSoComConta();
}

function aplicarUltraSoComConta() {
  // Na sala, vale o que o SERVIDOR sabe: entrou com o ✔? (logar depois, em outra aba, não muda
  // quem você é na sala: o servidor continuaria te tratando como convidado)
  const naSala = !!estado.meuId; // (sair da sala recarrega a página, então meuId só existe dentro dela)
  // Sem login no servidor: ninguém tem conta, então ninguém é limitado (o servidor também não limita)
  const liberado = !loginDisponivel() || (temConta() && (!naSala || !!estado.pessoas.get(estado.meuId)?.verificado));
  const ultra = el.selectQualidade.querySelector('option[value="ultra"]');
  ultra.disabled = !liberado;
  ultra.textContent = liberado ? 'Ultra (4K, até 120 fps)' : 'Ultra (4K, até 120 fps) · só com conta';
  if (!liberado && el.selectQualidade.value === 'ultra') {
    el.selectQualidade.value = 'automatica';
    aplicarQualidadeEscolhida();
  }
}

// ---------- Preenche nome salvo e código do link (?sala=ABC123) ----------
el.campoNome.value = ler('nome') ?? '';
const codigoDoLink = normalizarCodigo(new URLSearchParams(location.search).get('sala'));
if (codigoDoLink) el.campoCodigo.value = codigoDoLink;
(el.campoNome.value ? el.campoCodigo : el.campoNome).focus();
const avisoGuardado = lerAvisoGuardado();
if (avisoGuardado) {
  el.erroInicio.textContent = avisoGuardado;
  el.erroInicio.classList.add('destaque');
}

async function iniciar() {
  if (estado.acordando) return; // já está tentando: não abre uma segunda tentativa junto
  estado.acordando = true;
  try {
    await iniciarAgora();
  } finally {
    estado.acordando = false;
  }
}

async function iniciarAgora() {
  const pronto = await acordarServidor();
  if (!pronto) return;

  // ---------- Apertou F5 dentro de uma sala? Volta sozinho ----------
  const sessao = lerSessao();
  if (sessao?.bilhete && (!codigoDoLink || codigoDoLink === sessao.codigo)) {
    el.statusServidor.textContent = `Voltando pra sala ${sessao.codigo}...`;
    const voltou = await conectarNaSala((sinal) => sinal.pedir('voltar', { bilhete: sessao.bilhete, recarregou: true, sessao: sessaoAtual() }));
    if (!voltou) {
      apagarSessao();
      // Caiu o servidor bem nessa hora? Volta a esperar por ele (aqui dentro o iniciar() está ocupado)
      if (!estado.servidorPronto) setTimeout(iniciar, 0);
      else el.statusServidor.textContent = 'Servidor online';
    }
  }
}
iniciar();

// ---------- Criar sala ----------
el.botaoCriar.addEventListener('click', criarSala);

async function criarSala() {
  if (!validarNome()) return;
  setCarregando(true);
  mostrarErroInicio('');
  try {
    const senha = el.checkSenha.checked ? el.campoSenhaCriar.value : '';
    if (el.checkSenha.checked && !senha) {
      el.campoSenhaCriar.focus();
      throw new Error('Digite a senha da sala, ou desmarque "Proteger com senha".');
    }
    const limite = Number(el.selectLimite.value);
    guardar('limite', String(limite));
    // Benefício: abrir a sala fixa (vai a sessão junto, pro servidor saber de quem é)
    const fixa = !!$('linha-fixa') && !$('linha-fixa').hidden && $('check-fixa').checked;
    const resposta = await fetch(api('/api/salas'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(fixa ? { Authorization: `Bearer ${sessaoAtual()}` } : {}) },
      body: JSON.stringify({ senha, limite, fixa }),
    });
    const dados = await lerResposta(resposta, 'Erro ao criar a sala');
    // A chave de dono só vai pra quem criou: entrando com ela, vira o dono
    await conectarNaSala((sinal) =>
      sinal.pedir('entrar', {
        codigo: dados.codigo,
        nome: el.campoNome.value.trim(),
        chaveDono: dados.chaveDono,
        sessao: sessaoAtual(), // com conta: o servidor dá os benefícios (✔, foto, 4K...)
      })
    );
  } catch (erro) {
    mostrarErro(erro);
  } finally {
    setCarregando(false);
  }
}

// ---------- Enter no campo do nome: entra (se tem código) ou cria a sala ----------
el.campoNome.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !estado.servidorPronto) return;
  e.preventDefault();
  if (normalizarCodigo(el.campoCodigo.value).length === 6) el.formEntrar.requestSubmit();
  else criarSala();
});

// ---------- Entrar com código ----------
el.formEntrar.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!validarNome()) return;
  const codigo = normalizarCodigo(el.campoCodigo.value);
  if (codigo.length !== 6) {
    mostrarErroInicio('O código tem 6 caracteres.');
    el.campoCodigo.focus();
    return;
  }
  pararEspera();
  tentarEntrar(codigo);
});

async function consultarSala(codigo) {
  const resposta = await fetch(api(`/api/salas/${codigo}`), { cache: 'no-store' });
  return lerResposta(resposta, 'Erro ao procurar a sala');
}

// -----------------------------------------------------
// Tenta entrar: confere a sala antes (cheia? senha? trancada?)
// -----------------------------------------------------
async function tentarEntrar(codigo) {
  // Campo de senha ainda escondido? Pergunta como está a sala antes
  if (el.campoSenhaEntrar.hidden) {
    setCarregando(true);
    try {
      const info = await consultarSala(codigo);
      if (!info.existe && info.fixaFechada) throw new Error('Essa é a sala fixa de alguém, e o dono ainda não abriu ela agora.');
      if (!info.existe) throw new Error('Sala não encontrada. Confira o código.');
      if (info.trancada) throw new Error('A sala está trancada pelo dono.');
      if (info.cheia) return esperarVaga(codigo, info);
      if (info.temSenha) {
        pararEspera();
        el.campoSenhaEntrar.hidden = false;
        el.campoSenhaEntrar.focus();
        mostrarErroInicio('Esta sala tem senha. Digite e aperte Enter.');
        return;
      }
    } catch (erro) {
      pararEspera();
      mostrarErro(erro);
      return;
    } finally {
      setCarregando(false);
    }
  }

  pararEspera();
  const senha = el.campoSenhaEntrar.value;
  const entrou = await conectarNaSala((sinal) => sinal.pedir('entrar', { codigo, nome: el.campoNome.value.trim(), senha, sessao: sessaoAtual() }));
  // Alguém pegou a vaga antes? Volta a esperar
  if (!entrou && el.erroInicio.textContent.includes('cheia')) esperarVaga(codigo);
}

// -----------------------------------------------------
// Sala cheia: fica conferindo e entra sozinho quando abrir uma vaga
// -----------------------------------------------------
function esperarVaga(codigo, info) {
  mostrarErroInicio('');
  const lotacao = info ? ` (${info.pessoas}/${info.limite})` : '';
  el.textoEspera.textContent = `A sala ${codigo} está cheia${lotacao}. Você entra sozinho quando abrir uma vaga...`;
  el.esperaVaga.hidden = false;
  document.title = 'Esperando vaga · Tela ao Vivo';

  clearTimeout(estado.timerEspera);
  estado.timerEspera = setTimeout(async () => {
    try {
      const atual = await consultarSala(codigo);
      if (!atual.existe) {
        pararEspera();
        return mostrarErroInicio('A sala foi fechada.');
      }
      if (atual.cheia) return esperarVaga(codigo, atual); // continua esperando
      tentarEntrar(codigo); // abriu vaga!
    } catch {
      esperarVaga(codigo, info); // falha de rede: tenta de novo
    }
  }, 4000);
}

function pararEspera() {
  clearTimeout(estado.timerEspera);
  estado.timerEspera = null;
  el.esperaVaga.hidden = true;
  if (document.title.startsWith('Esperando')) document.title = 'Tela ao Vivo';
}

el.botaoCancelarEspera.addEventListener('click', pararEspera);

// ---------- Senha ao criar: só aparece se marcar a caixinha ----------
el.checkSenha.addEventListener('change', () => {
  el.campoSenhaCriar.hidden = !el.checkSenha.checked;
  if (el.checkSenha.checked) el.campoSenhaCriar.focus();
  else el.campoSenhaCriar.value = '';
});
el.campoSenhaCriar.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && estado.servidorPronto) criarSala();
});

// ---------- Limite: lembra a última escolha ----------
const limiteSalvo = ler('limite');
if (limiteSalvo && [...el.selectLimite.options].some((o) => o.value === limiteSalvo)) el.selectLimite.value = limiteSalvo;

el.campoCodigo.addEventListener('input', () => {
  el.campoCodigo.value = normalizarCodigo(el.campoCodigo.value);
  pararEspera(); // mudou o código: para de esperar a sala antiga
  // Trocou o código -> esconde a senha de novo (pode ser outra sala)
  el.campoSenhaEntrar.hidden = true;
  el.campoSenhaEntrar.value = '';
});

function validarNome() {
  const nome = el.campoNome.value.trim();
  if (!nome) {
    mostrarErroInicio('Digite seu nome primeiro.');
    el.campoNome.focus();
    return false;
  }
  guardar('nome', nome);
  return true;
}

// =====================================================
// CONECTAR NA SALA (entrar, criar ou voltar depois do F5)
// "pedido" recebe a conexão e faz o pedido certo ao servidor
// =====================================================
async function conectarNaSala(pedido) {
  setCarregando(true);
  mostrarErroInicio('');
  const sinal = new Sinalizacao(URL_WS);

  try {
    await sinal.aberto;
    const info = await pedido(sinal);
    estado.sinal = sinal;
    registrarEventos(sinal);
    aplicarEstado(info);
    montarSala(info);
    return true;
  } catch (erro) {
    sinal.fechar();
    mostrarErro(erro);
    return false;
  } finally {
    setCarregando(false);
  }
}

function montarSala(info) {
  el.telaInicio.hidden = true;
  el.telaSala.hidden = false;
  el.textoCodigo.textContent = info.codigo;
  el.iconeSenha.hidden = !info.temSenha;
  history.replaceState(null, '', `${location.pathname}?sala=${info.codigo}`);
  atualizarTitulo();
  prepararControles();
  for (const m of info.chat) adicionarMensagem(m, false);
  observarChat();

  // Fiscal do 4K (camada 3): confere o vídeo que CHEGA de quem não tem conta
  clearInterval(estado.timerFiscal);
  estado.timerFiscal = setInterval(fiscalizarQualidade, 4000);

  // Mantém o servidor acordado enquanto a sala está aberta
  clearInterval(estado.timerPing);
  estado.timerPing = setInterval(() => estado.sinal.pedir('ping').catch(() => {}), 4 * 60_000);
}

// -----------------------------------------------------
// Servidor fora do ar com a pessoa dentro da sala
// -----------------------------------------------------
async function atualizarAvisoQueda() {
  if (!estado.caiuEm) return clearInterval(estado.timerQueda);
  const segundos = Math.round((Date.now() - estado.caiuEm) / 1000);
  if (segundos < 20) return;
  if (!(await internetFunciona())) {
    mostrarAviso('Você está sem internet. As telas param até ela voltar; quando voltar, você volta pra sala sozinho.', true);
    return;
  }
  const tempo = segundos < 90 ? `${segundos} segundos` : `${Math.round(segundos / 60)} minutos`;
  mostrarAviso(
    `O servidor do Tela ao Vivo está fora do ar há ${tempo} (não é a sua internet). ` +
      'As telas que já estão abertas continuam funcionando; chat e gente nova entrando voltam quando ele voltar.',
    true
  );
}

// Internet da pessoa caiu ou voltou (o navegador avisa na hora)
window.addEventListener('offline', () => {
  if (!el.telaSala.hidden) mostrarAviso('Você está sem internet. As telas param até ela voltar; quando voltar, você volta pra sala sozinho.', true);
});
window.addEventListener('online', () => {
  if (!el.telaSala.hidden) {
    if (!estado.caiuEm) esconderAviso();
    return;
  }
  // Tela inicial esperando a internet: tenta de novo na hora
  if (!estado.servidorPronto) {
    clearTimeout(estado.timerNovaTentativa);
    iniciar();
  }
});

// -----------------------------------------------------
// Fiscal do "4K só com conta".
// Quem transmite controla o próprio navegador (pode burlar o site), mas quem
// ASSISTE está com o site normal e mede o vídeo que chega. Acima de 1080p ou
// 40 fps vindo de alguém sem conta, 2 medições seguidas -> avisa o servidor.
// -----------------------------------------------------
const suspeitas = new Map(); // id -> medições seguidas acima do limite

async function fiscalizarQualidade() {
  if (!estado.malha) return;
  const recebido = await estado.malha.medirRecebido().catch(() => new Map());
  for (const [id, { altura, fps }] of recebido) {
    const pessoa = estado.pessoas.get(id);
    const passou = pessoa?.transmitindo && !pessoa.verificado && (altura > 1100 || fps > 40);
    const vezes = passou ? (suspeitas.get(id) ?? 0) + 1 : 0;
    suspeitas.set(id, vezes);
    if (vezes >= 2) {
      suspeitas.set(id, 0);
      estado.sinal?.pedir('denunciar', { id }).catch(() => {});
    }
  }
}

// -----------------------------------------------------
// Aplica o estado que o servidor mandou (ao entrar ou voltar)
// -----------------------------------------------------
function aplicarEstado(info) {
  estado.codigo = info.codigo;
  estado.meuId = info.meuId;
  estado.bilhete = info.bilhete;
  salvarSessao();
  if (info.meuNome) el.campoNome.value = info.meuNome;

  if (!estado.malha) {
    estado.malha = new MalhaP2P(estado.sinal, info.meuId, info.iceServers);
    registrarEventosMalha(estado.malha);
  }

  // ---------- Quem não está na lista ----------
  const presentes = new Set(info.participantes.map((p) => p.id));
  for (const id of [...estado.pessoas.keys()]) {
    if (presentes.has(id) || id === estado.meuId) continue;
    if (info.recriada) {
      // O servidor reiniciou e cada um está voltando aos poucos:
      // espera 35s antes de considerar que a pessoa saiu (a conexão de vídeo continua)
      if (!estado.voltando.has(id)) estado.voltando.set(id, setTimeout(() => removerPessoa(id), 35_000));
    } else {
      removerPessoa(id);
    }
  }

  // ---------- Quem está na sala agora ----------
  for (const p of info.participantes) {
    estado.pessoas.set(p.id, {
      nome: p.nome,
      transmitindo: p.transmitindo,
      camera: p.camera,
      ausente: p.ausente,
      verificado: p.verificado, // ✔ entrou com a conta do Discord
      foto: p.foto,
    });
    if (p.id === estado.meuId) continue;
    estado.malha.par(p.id); // conexão direta com essa pessoa
    p.transmitindo ? garantirTile(p.id) : removerTile(p.id);
  }

  estado.donoId = info.donoId;
  estado.limite = info.limites?.maxPessoas ?? estado.limite;
  aplicarUltraSoComConta(); // entrou com ou sem ✔: libera ou bloqueia o Ultra
  aplicarTrancada(info.trancada);
  renderizarPessoas();
}

// ---------- Avisos que o servidor manda ----------
function registrarEventos(sinal) {
  sinal.on('participanteEntrou', (p) => {
    const estavaVoltando = estado.voltando.has(p.id);
    if (estavaVoltando) {
      clearTimeout(estado.voltando.get(p.id));
      estado.voltando.delete(p.id);
    }
    // Saiu há menos de 1 minuto e voltou (F5, celular com a tela apagada...)? Não avisa nada no chat
    const saidaRecente = estado.saidasRecentes.get(p.nome);
    if (saidaRecente) {
      clearTimeout(saidaRecente);
      estado.saidasRecentes.delete(p.nome);
    }
    estado.pessoas.set(p.id, {
      nome: p.nome,
      transmitindo: p.transmitindo,
      camera: p.camera,
      ausente: p.ausente,
      verificado: p.verificado, // ✔ entrou com a conta do Discord
      foto: p.foto,
    });
    estado.malha.par(p.id);
    if (p.transmitindo) garantirTile(p.id);
    renderizarPessoas();
    if (!estavaVoltando && !saidaRecente) adicionarMensagemSistema(`${p.nome} entrou`);
  });

  sinal.on('participanteSaiu', ({ id, motivo }) => {
    const nome = estado.pessoas.get(id)?.nome;
    removerPessoa(id);
    // Removido pelo dono: o servidor já manda o aviso certo ("foi removido(a)")
    if (!nome || motivo === 'removido') return;
    // Espera 1 minuto antes de escrever "saiu": se a pessoa voltar antes, o chat nem fica sabendo
    clearTimeout(estado.saidasRecentes.get(nome));
    estado.saidasRecentes.set(
      nome,
      setTimeout(() => {
        estado.saidasRecentes.delete(nome);
        adicionarMensagemSistema(`${nome} saiu`);
      }, 60_000)
    );
  });

  // A conexão de alguém caiu (ex: celular com a tela apagada): mostra "(voltando...)" em vez de sumir
  sinal.on('ausente', ({ id, ausente }) => {
    const pessoa = estado.pessoas.get(id);
    if (!pessoa) return;
    pessoa.ausente = ausente;
    renderizarPessoas();
  });

  sinal.on('transmissao', ({ participanteId, ativo }) => {
    const pessoa = estado.pessoas.get(participanteId);
    if (pessoa) pessoa.transmitindo = ativo;
    if (participanteId !== estado.meuId) ativo ? garantirTile(participanteId) : removerTile(participanteId);
    renderizarPessoas();
  });

  // Câmera de alguém ligou/desligou (stream = id do vídeo da câmera)
  sinal.on('camera', ({ participanteId, stream }) => {
    const pessoa = estado.pessoas.get(participanteId);
    if (pessoa) pessoa.camera = stream;
    if (participanteId === estado.meuId) return void renderizarPessoas(); // 📷 ao lado do meu nome
    if (stream) lembrarIdCamera(participanteId, stream);
    // O vídeo chegou antes do aviso e foi parar como "tela"? Corrige
    if (stream && estado.streams.get(participanteId)?.id === stream) {
      estado.camerasRecebidas.set(participanteId, estado.streams.get(participanteId));
      estado.streams.delete(participanteId);
    }
    if (!stream) removerCamera(participanteId);
    else if (estado.camerasRecebidas.get(participanteId)?.id === stream) garantirCamera(participanteId);
    renderizarPessoas();
  });

  // Fiscal do 4K: passou do limite sem conta
  sinal.on('limiteSemConta', () => {
    if (!estado.malha?.transmitindo) return;
    estado.malha.mudarNivel('fluido');
    mostrarAviso('4K/120 fps é só pra quem tem conta. A sua transmissão foi pra Fluido (1080p, 30 fps).');
  });
  sinal.on('transmissaoEncerrada', ({ motivo }) => {
    if (estado.malha?.transmitindo) pararTransmissao();
    mostrarAviso(`${motivo} Entre com o Discord pra usar o 4K.`, true);
  });

  sinal.on('chat', (m) => adicionarMensagem(m, true));
  sinal.on('aviso', ({ texto }) => adicionarMensagemSistema(texto));

  // ---------- Dono e sala trancada ----------
  sinal.on('dono', ({ id }) => {
    estado.donoId = id;
    renderizarPessoas();
    if (id === estado.meuId) mostrarAviso('Agora você é o dono da sala: pode trancar a sala e remover pessoas.');
    else adicionarMensagemSistema(`${nomeDe(id)} agora é o dono da sala`);
  });
  sinal.on('sala', ({ trancada }) => {
    aplicarTrancada(trancada);
    adicionarMensagemSistema(trancada ? 'A sala foi trancada: ninguém novo entra' : 'A sala foi destrancada');
  });
  sinal.on('bilhete', ({ bilhete }) => {
    estado.bilhete = bilhete;
    salvarSessao();
  });

  // ---------- Removido pelo dono ----------
  sinal.on('expulso', () => voltarAoInicio('Você foi removido da sala pelo dono.'));

  // ---------- Conexão com o SERVIDOR (o vídeo P2P continua funcionando) ----------
  sinal.on('reiniciando', () => {
    mostrarAviso('O servidor está sendo atualizado. Você volta pra sala sozinho em alguns segundos (as telas continuam).', true);
  });

  sinal.on('desconectado', () => {
    if (!el.aviso.hidden && el.aviso.textContent.includes('atualizado')) return; // reinício avisado
    estado.caiuEm ??= Date.now();
    mostrarAviso('Conexão com o servidor caiu. Reconectando... (as telas continuam funcionando)', true);
    // Passou de 20s: explica melhor, e vai atualizando quanto tempo faz
    clearInterval(estado.timerQueda);
    estado.timerQueda = setInterval(atualizarAvisoQueda, 10_000);
  });

  sinal.on('reconectado', async () => {
    clearInterval(estado.timerQueda);
    const ficouFora = estado.caiuEm ? Date.now() - estado.caiuEm : 0;
    estado.caiuEm = null;
    try {
      const info = await sinal.pedir('voltar', {
        bilhete: estado.bilhete,
        recarregou: false,
        transmitindo: estado.malha?.transmitindo ?? false,
        sessao: sessaoAtual(),
      });
      if (info.reentrou) {
        // Voltou como alguém "novo": refaz as conexões de vídeo com todo mundo
        estado.malha.fechar();
        estado.malha.meuId = info.meuId;
        for (const id of [...estado.telas.keys()]) removerTile(id);
        for (const id of [...estado.cameras.keys()]) removerCamera(id);
        estado.pessoas.clear();
      }
      aplicarEstado(info);
      if (info.reentrou && estado.malha.transmitindo) {
        await sinal.pedir('transmissao', { ativo: true }).catch(() => pararTransmissao());
      }
      // A câmera continua ligada: avisa de novo (se o servidor reiniciou, ele não sabe mais).
      // Repetir o aviso não faz mal: o servidor ignora se nada mudou.
      if (estado.malha.cameraLigada) {
        await sinal.pedir('camera', { ativo: true, stream: estado.malha.camera.id }).catch(() => desligarCamera());
      }
      mostrarAviso(
        info.recriada ? 'O servidor foi atualizado e a sala foi restaurada!'
          : ficouFora > 20_000 ? 'O servidor voltou. Tudo funcionando de novo ✔'
          : 'Reconectado ao servidor!'
      );
    } catch (erro) {
      voltarAoInicio(`Não foi possível voltar pra sala: ${erro.message}`);
    }
  });

  sinal.on('encerrado', ({ codigo, motivo }) => {
    if (codigo === 4002) return voltarAoInicio('Você foi removido da sala pelo dono.');
    voltarAoInicio(`${motivo || 'A conexão com a sala foi encerrada'}.`);
  });
}

// -----------------------------------------------------
// Fim da sala do meu lado (removido, sala encerrada...):
// fecha tudo e volta pra tela inicial mostrando o motivo
// -----------------------------------------------------
function voltarAoInicio(texto) {
  apagarSessao();
  try { sessionStorage.setItem(CHAVE_AVISO, texto); } catch { /* ok */ }
  if (estado.malha?.transmitindo) estado.malha.pararTransmissao();
  estado.malha?.desligarCamera();
  estado.malha?.fechar();
  estado.sinal?.fechar();
  location.href = location.pathname; // tela inicial, sem o ?sala=
}

// ---------- Avisos da malha P2P ----------
function registrarEventosMalha(malha) {
  malha.on('midiaRemota', ({ id, stream }) => {
    // É a câmera dessa pessoa? (o servidor avisa o id do stream da câmera)
    const camera = estado.pessoas.get(id)?.camera;
    if (camera) lembrarIdCamera(id, camera);
    if (estado.idsCamera.get(id)?.has(stream.id)) {
      estado.camerasRecebidas.set(id, stream);
      if (camera === stream.id) garantirCamera(id); // só mostra se ainda está ligada
      return;
    }
    estado.streams.set(id, stream);
    const tela = estado.telas.get(id);
    if (tela && tela.video.srcObject !== stream) {
      tela.video.srcObject = stream;
      tela.tocar();
    }
  });

  malha.on('estadoConexao', ({ id, estado: conexao }) => {
    const tela = estado.telas.get(id);
    if (!tela) return;
    const textos = {
      new: 'Conectando...',
      connecting: 'Conectando...',
      disconnected: 'Conexão instável...',
      failed: 'Não foi possível conectar',
    };
    tela.conectando.textContent = textos[conexao] ?? '';
    tela.conectando.hidden = conexao === 'connected' || tela.oculto;
  });

  malha.on('falhaConexao', ({ id }) => {
    mostrarAviso(
      `Não deu pra conectar com ${nomeDe(id)}. A rede de um de vocês está bloqueando a conexão direta ` +
        '(comum em 4G e redes de faculdade/empresa). Tentar outra rede (ex: Wi-Fi de casa) costuma resolver.',
      true
    );
  });

  // A cada 2s: qualidade em uso + o que está saindo de verdade
  malha.on('envio', (dados) => {
    el.infoQualidade.textContent = textoQualidade(dados);
    el.infoQualidade.hidden = false;
    if (!estado.minhaTela) return;
    const { captura } = dados;
    estado.minhaTela.tecnico.textContent = dados.enviando
      ? `Enviando ${dados.largura}×${dados.altura} · ${Math.round(dados.fps)} fps` +
        (dados.limitado !== 'none' ? ` · limitado por ${dados.limitado === 'cpu' ? 'CPU' : 'internet'}` : '')
      : `Capturando ${captura.largura ?? '?'}×${captura.altura ?? '?'} · até ${Math.round(captura.fps ?? 0)} fps`;
  });

  // Automática mudou de degrau
  malha.on('nivel', (dados) => {
    el.infoQualidade.textContent = textoQualidade(dados);
  });

  // Qualidade manual pesada demais pro PC/internet
  malha.on('limite', ({ nivel, motivo }) => {
    const quem = motivo === 'cpu' ? 'O seu PC' : 'A sua internet';
    mostrarAviso(
      `${quem} não está dando conta da qualidade ${QUALIDADES[nivel]?.nome ?? nivel}: a imagem pode travar pra quem assiste. ` +
        'Pare a transmissão e escolha "Automática" ou uma qualidade menor.'
    );
  });

  malha.on('espectadores', (ids) => {
    estado.espectadores = ids;
    atualizarInfoEspectadores();
  });
}

// -----------------------------------------------------
// Texto da qualidade de quem transmite
// Na Automática cada pessoa tem o seu degrau: mostra o de quase todos e
// avisa quem está recebendo menos por causa da internet dela
//   ex.: "🔄 Automática · agora: Equilibrado · Ana em Mínima (internet dela)"
// -----------------------------------------------------
function textoQualidade({ nivel, automatico, niveis = [] }) {
  const nomeNivel = (n) => QUALIDADES[n]?.nome ?? n;
  if (!automatico) return `Qualidade: ${nomeNivel(nivel)}`;
  if (!niveis.length) return `🔄 Automática · agora: ${nomeNivel(nivel)}`;

  // O degrau mais alto é o "principal" (o que o PC aguenta);
  // quem está abaixo dele é porque a internet DAQUELA pessoa não deu conta
  const ordem = ['minima', 'economia', 'equilibrado', 'fluido'];
  const principal = niveis.map((p) => p.nivel).sort((a, b) => ordem.indexOf(b) - ordem.indexOf(a))[0];
  const abaixo = niveis.filter((p) => p.nivel !== principal);
  let texto = `🔄 Automática · agora: ${nomeNivel(principal)}`;
  if (abaixo.length === 1) texto += ` · ${nomeDe(abaixo[0].id)} em ${nomeNivel(abaixo[0].nivel)} (internet lenta)`;
  else if (abaixo.length > 1) texto += ` · ${abaixo.length} pessoas em qualidade menor (internet lenta)`;
  return texto;
}

function removerPessoa(id) {
  clearTimeout(estado.voltando.get(id));
  estado.voltando.delete(id);
  estado.pessoas.delete(id);
  estado.streams.delete(id);
  estado.camerasRecebidas.delete(id);
  estado.idsCamera.delete(id);
  removerCamera(id);
  estado.malha?.removerPar(id);
  removerTile(id);
  renderizarPessoas();
}

// =====================================================
// CONTROLES DE TRANSMISSÃO
// =====================================================
let controlesProntos = false;
function prepararControles() {
  if (controlesProntos) return;
  controlesProntos = true;

  // ---------- Codecs que este navegador consegue enviar (em "Avançado") ----------
  const nomes = { VP8: 'VP8 (compatível)', H264: 'H264 (pode usar a GPU)' };
  el.selectCodec.replaceChildren();
  for (const codec of codecsDisponiveis()) {
    const opcao = criar('option', null, nomes[codec] ?? codec);
    opcao.value = codec;
    el.selectCodec.append(opcao);
  }
  const codecSalvo = ler('codec');
  if (codecSalvo && [...el.selectCodec.options].some((o) => o.value === codecSalvo)) el.selectCodec.value = codecSalvo;

  // Chave nova: quem tinha salvo uma qualidade antes passa a começar na Automática
  const qualidadeSalva = ler('qualidade-v2');
  if (qualidadeSalva && [...el.selectQualidade.options].some((o) => o.value === qualidadeSalva)) {
    el.selectQualidade.value = qualidadeSalva;
  }
  el.avisoUltra.hidden = el.selectQualidade.value !== 'ultra';
  estado.qualidadeAnterior = el.selectQualidade.value === 'ultra' ? 'automatica' : el.selectQualidade.value;

  el.selectCodec.addEventListener('change', () => guardar('codec', el.selectCodec.value));

  // "Compartilhar áudio": vem marcado e lembra a escolha (antes vinha desmarcado e
  // ninguém percebia: a tela ia sem som e o site não avisava nada)
  el.checkAudio.checked = ler('audio') !== 'nao';
  el.checkAudio.addEventListener('change', () => guardar('audio', el.checkAudio.checked ? 'sim' : 'nao'));
  if (!navegadorCaptaSom) el.checkAudio.parentElement.title = 'Este navegador não manda som de tela. Use o Chrome ou o Edge.';
  el.selectQualidade.addEventListener('change', () => {
    // Escolheu o Ultra (4K/120)? Pergunta ANTES se tem certeza
    if (el.selectQualidade.value === 'ultra' && !estado.ultraConfirmado) return perguntarUltra('escolha');
    aplicarQualidadeEscolhida();
  });

  // ---------- Dá pra transmitir daqui? ----------
  // Celular (Android/iPhone) não tem compartilhamento de tela no navegador.
  // Em vez de mostrar controles que não funcionam, a sala entra no modo "só assistir":
  // os controles somem e fica só uma nota pequena (pessoas e chat sobem na tela).
  if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
    el.botaoTransmitir.disabled = true;
    el.telaSala.classList.add('so-assistir');
    const nota = $('nota-so-assistir');
    nota.textContent = !window.isSecureContext
      ? '🔒 Esta página não está em HTTPS: dá pra assistir e conversar, mas não transmitir.'
      : '📱 Neste aparelho dá pra assistir, conversar e ligar a câmera. Pra transmitir a tela, entre pelo computador.';
    nota.hidden = false;
  }
}

// =====================================================
// CÂMERA (pra todo mundo, inclusive no celular)
// Separada da tela: dá pra transmitir a tela e a câmera ao mesmo tempo.
// =====================================================
if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) el.botaoCamera.hidden = true;

el.botaoCamera.addEventListener('click', () => {
  if (estado.mudandoCamera) return;
  estado.malha.cameraLigada ? desligarCamera() : ligarCamera();
});

async function ligarCamera() {
  estado.mudandoCamera = true;
  el.botaoCamera.disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: CAMERA.largura },
        height: { ideal: CAMERA.altura },
        frameRate: { max: CAMERA.fps },
        facingMode: 'user', // no celular, a câmera da frente
      },
      audio: false, // a voz fica com o Discord/chamada de vocês
    });
  } catch (erro) {
    const textos = {
      NotAllowedError: 'Você não deu permissão pra câmera. Libere no cadeado ao lado do endereço do site.',
      NotFoundError: 'Nenhuma câmera encontrada neste aparelho.',
      NotReadableError: 'A câmera está sendo usada por outro programa (Discord, Zoom...). Feche ele e tente de novo.',
    };
    mostrarAviso(textos[erro.name] ?? `Não foi possível ligar a câmera: ${erro.message}`);
    el.botaoCamera.disabled = false;
    estado.mudandoCamera = false;
    return;
  }

  try {
    // Avisa a sala qual stream é a câmera ANTES de mandar o vídeo
    // (o id é sempre o mesmo: ver streamCamera no p2p.js)
    const trilha = stream.getVideoTracks()[0];
    await estado.sinal.pedir('camera', { ativo: true, stream: estado.malha.streamCamera.id });
    estado.malha.ligarCamera(trilha);
    trilha.addEventListener('ended', () => desligarCamera()); // câmera desconectada
    estado.minhaCamera = criarTileCamera(estado.meuId, stream, true);
    el.botaoCamera.textContent = '📷 Desligar câmera';
    el.botaoCamera.classList.add('perigo');
    atualizarVazio();
  } catch (erro) {
    stream.getTracks().forEach((t) => t.stop());
    mostrarAviso(`Não foi possível ligar a câmera: ${erro.message}`);
  } finally {
    el.botaoCamera.disabled = false;
    estado.mudandoCamera = false;
  }
}

async function desligarCamera() {
  if (!estado.malha?.cameraLigada) return;
  estado.malha.desligarCamera();
  estado.minhaCamera?.tile.remove();
  estado.minhaCamera = null;
  el.botaoCamera.textContent = '📷 Ligar câmera';
  el.botaoCamera.classList.remove('perigo');
  atualizarVazio();
  await estado.sinal.pedir('camera', { ativo: false }).catch(() => {});
}

// Tile de câmera: mais simples que o da tela (sem qualidade, volume nem ocultar)
function criarTileCamera(id, stream, minha = false) {
  const tile = criar('div', minha ? 'tile camera minha' : 'tile camera');
  const video = criar('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true; // câmera não tem som
  video.srcObject = stream;
  // A minha prévia fica espelhada, como num espelho (é o que todo app de câmera faz)
  if (minha) video.classList.add('espelhado');

  const barra = criar('div', 'tile-barra');
  const nome = criar('span', 'nome-tile', minha ? '📷 Sua câmera (prévia)' : `📷 ${nomeDe(id)}`);
  nome.style.setProperty('--cor', corDe(id));
  const botaoCheia = criar('button', 'botao pequeno', '⛶');
  botaoCheia.title = 'Tela cheia';
  botaoCheia.addEventListener('click', () =>
    document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : tile.requestFullscreen?.().catch(() => {})
  );
  const acoes = criar('div', 'acoes');
  acoes.append(botaoCheia);
  barra.append(nome, acoes);
  tile.append(video, barra);
  el.grade.append(tile);
  video.play().catch(() => {});
  return { tile, video };
}

function lembrarIdCamera(id, streamId) {
  if (!estado.idsCamera.has(id)) estado.idsCamera.set(id, new Set());
  estado.idsCamera.get(id).add(streamId);
}

function garantirCamera(id) {
  const stream = estado.camerasRecebidas.get(id);
  if (!stream) return;
  const existente = estado.cameras.get(id);
  if (existente) {
    if (existente.video.srcObject !== stream) existente.video.srcObject = stream;
    return;
  }
  estado.cameras.set(id, criarTileCamera(id, stream));
  atualizarVazio();
}

function removerCamera(id) {
  const camera = estado.cameras.get(id);
  if (!camera) return;
  camera.tile.remove();
  estado.cameras.delete(id);
  atualizarVazio();
}

el.botaoTransmitir.addEventListener('click', () => {
  if (estado.mudandoTransmissao) return;
  if (estado.malha.transmitindo) return pararTransmissao();
  // Ultra que veio salvo de outra vez (ainda não confirmado agora): pergunta antes de transmitir
  if (el.selectQualidade.value === 'ultra' && !estado.ultraConfirmado) return perguntarUltra('transmitir');
  comecarTransmissao();
});

// Guarda a qualidade escolhida e mostra/esconde o aviso amarelo do Ultra
function aplicarQualidadeEscolhida() {
  const valor = el.selectQualidade.value;
  guardar('qualidade-v2', valor);
  el.avisoUltra.hidden = valor !== 'ultra';
  if (valor !== 'ultra') estado.qualidadeAnterior = valor;
}

// -----------------------------------------------------
// Janela "tem certeza?" do Ultra (4K/120)
// modo 'escolha':    abriu ao escolher o Ultra na lista
// modo 'transmitir': abriu ao clicar em Transmitir com o Ultra salvo de outra vez
// O clique no botão da janela conta como gesto do usuário, então o navegador
// deixa abrir a escolha de tela logo em seguida.
// -----------------------------------------------------
const dialogoUltra = $('dialogo-ultra');
const botaoConfirmarUltra = dialogoUltra.querySelector('button[value="confirmar"]');
let modoUltra = 'escolha';

function perguntarUltra(modo) {
  modoUltra = modo;
  if (!dialogoUltra.showModal) {
    // navegador muito antigo, sem <dialog>: aceita direto
    estado.ultraConfirmado = true;
    aplicarQualidadeEscolhida();
    return modo === 'transmitir' ? comecarTransmissao() : undefined;
  }
  botaoConfirmarUltra.textContent = modo === 'transmitir' ? 'Sim, transmitir em Ultra' : 'Sim, usar Ultra';
  $('titulo-ultra').textContent =
    modo === 'transmitir' ? 'Transmitir em Ultra (4K, 120 fps)?' : 'Usar a qualidade Ultra (4K, 120 fps)?';
  dialogoUltra.returnValue = '';
  dialogoUltra.showModal();
}

dialogoUltra.addEventListener('close', () => {
  const resposta = dialogoUltra.returnValue;

  if (resposta === 'confirmar') {
    estado.ultraConfirmado = true; // não pergunta de novo enquanto a página estiver aberta
    el.selectQualidade.value = 'ultra';
    aplicarQualidadeEscolhida();
    if (modoUltra === 'transmitir') comecarTransmissao();
    return;
  }

  if (resposta === 'automatica') {
    el.selectQualidade.value = 'automatica';
    aplicarQualidadeEscolhida();
    if (modoUltra === 'transmitir') comecarTransmissao();
    return;
  }

  // Cancelar (ou Esc): volta pra qualidade que estava antes
  el.selectQualidade.value = estado.qualidadeAnterior || 'automatica';
  aplicarQualidadeEscolhida();
});

// ---------- Começar ----------
async function comecarTransmissao() {
  const qualidade = el.selectQualidade.value;
  // Automática: captura em 1080p/30 e o encoder ajusta pra baixo quando precisar
  const q = QUALIDADES[qualidade === 'automatica' ? CAPTURA_AUTOMATICA : qualidade] ?? QUALIDADES.equilibrado;
  const comAudio = el.checkAudio.checked;
  estado.mudandoTransmissao = true;

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: q.largura }, height: { max: q.altura }, frameRate: { max: q.fps } },
      audio: comAudio ? opcoesDeSom() : false,
      selfBrowserSurface: 'exclude', // não deixa escolher a própria aba (efeito espelho infinito)
      surfaceSwitching: 'include',
      systemAudio: comAudio ? 'include' : 'exclude',
    });
  } catch (erro) {
    estado.mudandoTransmissao = false;
    if (erro.name !== 'NotAllowedError') mostrarAviso(`Não foi possível capturar a tela: ${erro.message}`);
    return; // NotAllowedError = a pessoa cancelou a janela
  }

  el.botaoTransmitir.disabled = true;
  // Pediu som e não veio (tela inteira/janela no Linux, caixinha desmarcada no Windows...)
  if (comAudio && stream.getAudioTracks().length === 0) await completarSom(stream);
  try {
    // Pede ao servidor (ele confere o limite de telas da sala)
    await estado.sinal.pedir('transmissao', { ativo: true });
    estado.malha.transmitir(stream, { qualidade, codec: el.selectCodec.value });

    // Clicou em "Parar compartilhamento" na barra do navegador
    const trilha = stream.getVideoTracks()[0];
    trilha.addEventListener('ended', () => pararTransmissao());

    estado.minhaTela = criarTileMeu(stream);
    atualizarBotaoTransmitir(true);
    estado.malha.atualizarEspectadores();

    // Parou o compartilhamento ENQUANTO o servidor respondia: o 'ended' já tinha
    // disparado antes de existir o listener, então ninguém ficou sabendo.
    // Desfaz agora (senão o botão fica "Parar" e todo mundo vê uma tela morta)
    if (trilha.readyState === 'ended') {
      estado.mudandoTransmissao = false;
      await pararTransmissao();
    }
  } catch (erro) {
    stream.getTracks().forEach((t) => t.stop());
    estado.malha.pararTransmissao();
    mostrarAviso(`Não foi possível transmitir: ${erro.message}`);
  } finally {
    el.botaoTransmitir.disabled = false;
    estado.mudandoTransmissao = false;
  }
}

// -----------------------------------------------------
// O som não veio junto com a tela: no Linux, tenta o som do computador
// pelo "Monitor"; nos outros, explica o que fazer (o aviso fica até fechar)
// -----------------------------------------------------
async function completarSom(stream) {
  if (sistema === 'linux' && navegadorCaptaSom) {
    mostrarAviso('O Chrome no Linux não manda o som da tela inteira. Pegando o som do computador... (o Chrome vai pedir o "microfone": é por onde o som do computador chega)', true);
    const { trilha, motivo } = await somDoComputadorLinux();
    if (trilha) {
      stream.addTrack(trilha);
      mostrarAviso('Som do computador indo junto ✔ Se for assistir alguém com som ao mesmo tempo, deixe a tela dessa pessoa no 🔇 (senão o som dela volta pra ela).');
      return;
    }
    const porque = {
      permissao: 'Sem a permissão do "microfone", não dá pra pegar o som do computador.',
      'sem-monitor': 'Não achei o "Monitor" da saída de som (PulseAudio/PipeWire).',
      falhou: 'Não consegui abrir o som do computador.',
    }[motivo];
    mostrarAviso(`${porque} Outra opção: transmita uma ABA do Chrome marcando "Compartilhar áudio da guia".`, true);
    return;
  }
  mostrarAviso(explicarSemSom(), true);
}

// ---------- Parar ----------
async function pararTransmissao() {
  if (!estado.malha?.transmitindo) return;
  estado.mudandoTransmissao = true;
  estado.malha.pararTransmissao();
  if (estado.destaque === estado.meuId) definirDestaque(null);
  estado.minhaTela?.tile.remove();
  estado.minhaTela = null;
  estado.espectadores = [];
  atualizarBotaoTransmitir(false);
  await estado.sinal.pedir('transmissao', { ativo: false }).catch(() => {});
  estado.mudandoTransmissao = false;
}

function atualizarBotaoTransmitir(transmitindo) {
  el.botaoTransmitir.textContent = transmitindo ? 'Parar transmissão' : 'Transmitir minha tela';
  el.botaoTransmitir.classList.toggle('perigo', transmitindo);
  el.botaoTransmitir.classList.toggle('principal', !transmitindo);
  el.selectQualidade.disabled = transmitindo;
  el.selectCodec.disabled = transmitindo;
  el.checkAudio.disabled = transmitindo;
  if (!transmitindo) {
    el.infoEspectadores.textContent = '';
    el.infoQualidade.hidden = true;
  }
  const eu = estado.pessoas.get(estado.meuId);
  if (eu) eu.transmitindo = transmitindo;
  renderizarPessoas();
  atualizarVazio();
}

// Quem está vendo a MINHA tela (com os nomes)
function atualizarInfoEspectadores() {
  if (!estado.malha?.transmitindo) return;
  const nomes = estado.espectadores.map(nomeDe);
  const texto =
    nomes.length === 0
      ? 'Ninguém assistindo: sem envio, sem gasto'
      : `👁 ${nomes.length} assistindo: ${nomes.join(', ')}`;
  el.infoEspectadores.textContent = texto;
  if (estado.minhaTela) estado.minhaTela.status.textContent = texto;
}

// =====================================================
// TELAS (cartões)
// =====================================================

// ---------- Tela em destaque (grande), as outras ficam menores ao lado ----------
function definirDestaque(id) {
  estado.destaque = estado.destaque === id ? null : id;
  el.grade.classList.toggle('com-destaque', !!estado.destaque);
  for (const [tid, tela] of estado.telas) atualizarBotaoDestaque(tela, tid === estado.destaque);
  if (estado.minhaTela) atualizarBotaoDestaque(estado.minhaTela, estado.destaque === estado.meuId);
}

function atualizarBotaoDestaque(tela, emDestaque) {
  tela.tile.classList.toggle('destaque', emDestaque);
  tela.botaoDestaque.textContent = emDestaque ? '📌 Soltar' : '📌';
  tela.botaoDestaque.title = emDestaque ? 'Voltar ao tamanho normal' : 'Deixar esta tela grande';
  if (emDestaque) el.grade.prepend(tela.tile);
}

function criarBotaoDestaque(id) {
  const botao = criar('button', 'botao pequeno', '📌');
  botao.title = 'Deixar esta tela grande';
  botao.addEventListener('click', () => definirDestaque(id));
  return botao;
}

// ---------- Tela de outra pessoa ----------
function garantirTile(id) {
  if (estado.telas.has(id)) return;

  const tile = criar('div', 'tile');
  const video = criar('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = estado.mudos.has(id);
  video.volume = estado.volumes.get(id) ?? 1;
  const stream = estado.streams.get(id);
  if (stream) video.srcObject = stream;

  // ---------- Camadas por cima do vídeo ----------
  const conectando = criar('div', 'tile-pausado', 'Conectando...');
  const pausado = criar('div', 'tile-pausado clicavel', 'Tela oculta (você não está recebendo o vídeo). Clique para ver.');
  pausado.hidden = true;

  // ---------- Barra com nome e botões ----------
  const barra = criar('div', 'tile-barra');
  const nome = criar('span', 'nome-tile', nomeDe(id));
  nome.style.setProperty('--cor', corDe(id));
  const acoes = criar('div', 'acoes');

  // Som: botão liga/desliga + volume
  const botaoSom = criar('button', 'botao pequeno', video.muted ? '🔇' : '🔊');
  botaoSom.title = 'Ligar/desligar o som desta tela';
  const volume = criar('input', 'volume');
  volume.type = 'range';
  volume.min = '0';
  volume.max = '1';
  volume.step = '0.05';
  volume.value = String(video.volume);
  volume.title = 'Volume desta tela';
  const aplicarSom = () => {
    const mudo = estado.mudos.has(id);
    video.muted = mudo;
    botaoSom.textContent = mudo || video.volume === 0 ? '🔇' : '🔊';
  };
  botaoSom.addEventListener('click', () => {
    // Esse mesmo clique acabou de liberar o som bloqueado: não desliga de novo
    if (Date.now() - estado.somLiberadoEm < 1000) return;
    estado.mudos.has(id) ? estado.mudos.delete(id) : estado.mudos.add(id);
    aplicarSom();
  });
  volume.addEventListener('input', () => {
    video.volume = Number(volume.value);
    estado.volumes.set(id, video.volume);
    if (video.volume > 0) estado.mudos.delete(id);
    aplicarSom();
  });

  const botaoOcultar = criar('button', 'botao pequeno', 'Ocultar');
  const botaoDestaque = criarBotaoDestaque(id);
  const tela = { tile, video, conectando, botaoDestaque, oculto: false };

  // Se o navegador bloquear vídeo com som automático, começa mudo (senão nem aparece)
  tela.tocar = () => {
    video.play().catch(() => {
      estado.mudos.add(id);
      estado.mudosPeloNavegador.add(id); // não foi a pessoa que escolheu: liga no 1º clique
      aplicarSom();
      video.play().catch(() => {});
      if (video.srcObject?.getAudioTracks().length) {
        mostrarAviso('O navegador começou as telas sem som. Clique em qualquer lugar da página para ouvir.', true);
      }
    });
  };
  tela.aplicarSom = aplicarSom;

  const alternarOculto = () => {
    tela.oculto = !tela.oculto;
    estado.malha.ocultar(id, tela.oculto); // quem transmite para de mandar o vídeo pra mim
    pausado.hidden = !tela.oculto;
    if (tela.oculto) conectando.hidden = true;
    botaoOcultar.textContent = tela.oculto ? 'Mostrar' : 'Ocultar';
  };
  botaoOcultar.addEventListener('click', alternarOculto);
  pausado.addEventListener('click', alternarOculto);

  const botaoCheia = criar('button', 'botao pequeno', '⛶');
  botaoCheia.title = 'Tela cheia';
  // Tela cheia no TILE (não no <video>): no <video> o Chrome mostra os controles
  // nativos (⏸ e um tempo que não faz sentido ao vivo). No tile, a nossa barra
  // (volume, ocultar) continua lá. iPhone não deixa div em tela cheia: usa o vídeo.
  const alternarTelaCheia = () => {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    if (tile.requestFullscreen) tile.requestFullscreen().catch(() => video.webkitEnterFullscreen?.());
    else video.webkitEnterFullscreen?.();
  };
  botaoCheia.addEventListener('click', alternarTelaCheia);
  video.addEventListener('dblclick', alternarTelaCheia);

  // Some o "Conectando..." quando o primeiro quadro chega
  video.addEventListener('loadeddata', () => (conectando.hidden = true));

  acoes.append(botaoSom, volume, botaoOcultar, botaoDestaque, botaoCheia);
  barra.append(nome, acoes);
  tile.append(video, conectando, pausado, barra);
  el.grade.append(tile);
  estado.telas.set(id, tela);
  if (stream) tela.tocar();
  atualizarVazio();
}

// Primeiro clique/tecla na página: liga o som que o NAVEGADOR tinha bloqueado
function liberarSomBloqueado() {
  if (!estado.mudosPeloNavegador.size) return;
  for (const id of estado.mudosPeloNavegador) {
    estado.mudos.delete(id);
    const tela = estado.telas.get(id);
    if (tela) {
      tela.aplicarSom();
      tela.video.play().catch(() => {});
    }
  }
  estado.mudosPeloNavegador.clear();
  estado.somLiberadoEm = Date.now();
  if (el.aviso.textContent.includes('sem som. Clique')) esconderAviso();
}
document.addEventListener('pointerdown', liberarSomBloqueado, true);
document.addEventListener('keydown', liberarSomBloqueado, true);

function removerTile(id) {
  const tela = estado.telas.get(id);
  if (!tela) return;
  tela.tile.remove();
  estado.telas.delete(id);
  if (estado.destaque === id) definirDestaque(null);
  atualizarVazio();
}

// ---------- Prévia da MINHA tela ----------
function criarTileMeu(stream) {
  const tile = criar('div', 'tile minha');
  const video = criar('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  video.srcObject = new MediaStream(stream.getVideoTracks());

  const barra = criar('div', 'tile-barra');
  const titulo = criar('strong', null, 'Sua tela (prévia)');
  const status = criar('span', 'info', '');
  const acoes = criar('div', 'acoes');
  const botaoDestaque = criarBotaoDestaque(estado.meuId);
  acoes.append(status, botaoDestaque);
  barra.append(titulo, acoes);
  // Ex: "Enviando 1920×1080 · 15 fps" (o que sai de verdade, não só o que foi pedido)
  const tecnico = criar('div', 'tecnico', 'Medindo...');
  tile.append(video, tecnico, barra);
  el.grade.prepend(tile);
  return { tile, status, botaoDestaque, tecnico };
}

function atualizarVazio() {
  el.vazio.hidden = el.grade.querySelector('.tile') !== null;
}

// =====================================================
// PESSOAS (com cor, dono 👑 e botão de remover pro dono)
// =====================================================
function renderizarPessoas() {
  const souDono = estado.donoId === estado.meuId;
  el.botaoTrancar.hidden = !souDono;
  el.listaPessoas.replaceChildren();

  for (const [id, pessoa] of estado.pessoas) {
    const item = criar('li');
    const esquerda = criar('span', 'nome-pessoa', pessoa.nome);
    esquerda.style.setProperty('--cor', corDe(id));
    // Com conta: foto do Discord no lugar da bolinha de cor, e o ✔
    if (pessoa.foto) {
      const foto = criar('img', 'foto-pessoa');
      foto.src = pessoa.foto;
      foto.alt = '';
      foto.referrerPolicy = 'no-referrer';
      esquerda.classList.add('com-foto');
      esquerda.prepend(foto);
    }
    if (pessoa.verificado) {
      const selo = criar('span', 'verificado', ' ✔');
      selo.title = 'Entrou com a conta do Discord: é a pessoa mesmo';
      esquerda.append(selo);
    }
    if (id === estado.donoId) esquerda.append(criar('span', 'coroa', ' 👑'));
    if (id === estado.meuId) esquerda.append(criar('span', 'voce', ' (você)'));
    if (estado.voltando.has(id) || pessoa.ausente) esquerda.append(criar('span', 'voce', ' (voltando...)'));
    item.append(esquerda);

    const direita = criar('span', 'direita');
    if (pessoa.camera) direita.append(criar('span', 'icone-camera', '📷'));
    if (pessoa.transmitindo) direita.append(criar('span', 'etiqueta', 'AO VIVO'));
    if (souDono && id !== estado.meuId) {
      const remover = criar('button', 'botao mini', 'Remover');
      remover.title = `Remover ${pessoa.nome} da sala`;
      confirmarComSegundoClique(remover, 'Confirmar?', () => {
        estado.sinal.pedir('expulsar', { id }).catch((erro) => mostrarAviso(erro.message));
      });
      direita.append(remover);
    }
    item.append(direita);
    el.listaPessoas.append(item);
  }
  el.contadorPessoas.textContent = `${estado.pessoas.size}/${estado.limite}`;
  atualizarInfoEspectadores();
}

// ---------- Trancar sala (só o dono) ----------
function aplicarTrancada(trancada) {
  estado.trancada = !!trancada;
  el.seloTrancada.hidden = !estado.trancada;
  el.botaoTrancar.textContent = estado.trancada ? '🔓 Destrancar' : '🔒 Trancar sala';
}

el.botaoTrancar.addEventListener('click', () => {
  estado.sinal.pedir('trancar', { trancada: !estado.trancada }).catch((erro) => mostrarAviso(erro.message));
});

// =====================================================
// CHAT (com contador de mensagens não lidas)
// =====================================================
el.formChat.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = el.campoChat.value.trim();
  if (!texto) return;
  el.campoChat.value = '';
  try {
    await estado.sinal.pedir('chat', { texto });
  } catch (erro) {
    el.campoChat.value = texto;
    mostrarAviso(erro.message);
  }
});

function adicionarMensagem(m, nova) {
  const item = criar('li');
  const hora = new Date(m.hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const autor = criar('span', 'autor', m.nome);
  autor.style.color = corDe(m.participanteId);
  item.append(autor, document.createTextNode(m.texto), criar('span', 'hora', hora));
  rolarChat(item);
  if (nova && m.participanteId !== estado.meuId) contarNaoLida();
}

function adicionarMensagemSistema(texto) {
  rolarChat(criar('li', 'hora', texto));
}

function rolarChat(item) {
  const estavaNoFim = el.listaChat.scrollHeight - el.listaChat.scrollTop - el.listaChat.clientHeight < 40;
  el.listaChat.append(item);
  if (estavaNoFim) el.listaChat.scrollTop = el.listaChat.scrollHeight;
}

// ---------- Não lidas: aba em segundo plano ou chat fora da tela ----------
function contarNaoLida() {
  if (!document.hidden && estado.chatVisivel) return;
  estado.naoLidas++;
  el.naoLidas.textContent = estado.naoLidas;
  el.naoLidas.hidden = false;
  atualizarTitulo();
}

function zerarNaoLidas() {
  if (!estado.naoLidas) return;
  estado.naoLidas = 0;
  el.naoLidas.hidden = true;
  atualizarTitulo();
}

function atualizarTitulo() {
  const base = estado.codigo ? `Sala ${estado.codigo} · Tela ao Vivo` : 'Tela ao Vivo';
  document.title = estado.naoLidas ? `(${estado.naoLidas}) ${base}` : base;
}

function observarChat() {
  if (!('IntersectionObserver' in window)) return;
  new IntersectionObserver(([entrada]) => {
    estado.chatVisivel = entrada.isIntersecting;
    if (estado.chatVisivel && !document.hidden) zerarNaoLidas();
  }).observe(el.formChat);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && estado.chatVisivel) zerarNaoLidas();
});
el.campoChat.addEventListener('focus', zerarNaoLidas);

// =====================================================
// TOPO: copiar link e sair
// =====================================================
el.botaoCopiar.addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}?sala=${estado.codigo}`;
  try {
    await navigator.clipboard.writeText(link);
    el.botaoCopiar.textContent = 'Copiado!';
    setTimeout(() => (el.botaoCopiar.textContent = 'Copiar link'), 2000);
  } catch {
    mostrarAviso(`Link da sala: ${link}`, true);
  }
});

// Sair pede um segundo clique (evita sair sem querer no meio da live)
confirmarComSegundoClique(el.botaoSair, 'Clique de novo pra sair', async () => {
  esconderAviso();
  apagarSessao();
  if (estado.malha?.transmitindo) await pararTransmissao();
  await estado.sinal?.pedir('sair').catch(() => {});
  clearInterval(estado.timerPing);
  estado.malha?.fechar();
  estado.sinal?.fechar();
  location.href = location.pathname; // volta pro início (sem o ?sala=)
});

// Fechou a aba (ou F5): avisa o servidor na hora.
// No F5, a sessão da aba continua e a pessoa volta sozinha com o bilhete.
window.addEventListener('pagehide', () => {
  if (estado.sinal?.conectado) estado.sinal.ws.send(JSON.stringify({ id: 0, metodo: 'sair', dados: {} }));
});
