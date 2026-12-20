// =====================================================
// SOM DA TRANSMISSÃO
// O que cada navegador/sistema consegue mandar de som junto com a tela:
//   Chrome/Edge no Windows -> tela, janela ou aba (marcando o áudio na janela do Chrome)
//   Chrome/Edge no Linux   -> só aba. Contorno: o "Monitor" da saída de som
//                             (PulseAudio/PipeWire), que aparece como um microfone
//   Chrome/Edge no Mac     -> só aba
//   Firefox e Safari       -> nada (não capturam som de tela)
// =====================================================

const ua = navigator.userAgent;
export const sistema = /Windows/.test(ua) ? 'windows' : /Mac OS X/.test(ua) ? 'mac' : /Linux/.test(ua) && !/Android/.test(ua) ? 'linux' : 'outro';
export const navegadorCaptaSom = /Chrome|Chromium|Edg\//.test(ua) && !/Firefox|FxiOS/.test(ua);

// Som de tela/jogo/música: sem os filtros feitos pra voz de microfone
// (eles cortam música, abafam explosões e deixam o volume subindo e descendo)
const SEM_FILTROS = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

export function opcoesDeSom() {
  const suportado = navigator.mediaDevices.getSupportedConstraints?.() ?? {};
  return {
    ...SEM_FILTROS,
    // Não captura o som que ESTE site toca (as telas dos outros). Sem isso, quem
    // transmite a tela inteira com som manda de volta o som dos outros (eco).
    ...(suportado.restrictOwnAudio ? { restrictOwnAudio: true } : {}),
  };
}

// -----------------------------------------------------
// Linux: pega o som do computador pelo "Monitor" da saída de som.
// O Chrome trata como microfone, então pede essa permissão.
// Devolve a trilha de som ou null (com o motivo).
// -----------------------------------------------------
export async function somDoComputadorLinux() {
  let teste;
  try {
    // Precisa de permissão antes: sem ela, os nomes dos aparelhos vêm vazios
    teste = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    return { trilha: null, motivo: 'permissao' };
  }
  teste.getTracks().forEach((t) => t.stop());

  const aparelhos = await navigator.mediaDevices.enumerateDevices();
  const monitor = aparelhos.find((a) => a.kind === 'audioinput' && /monitor/i.test(a.label));
  if (!monitor) return { trilha: null, motivo: 'sem-monitor' };

  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: monitor.deviceId }, channelCount: 2, ...SEM_FILTROS },
    });
    return { trilha: s.getAudioTracks()[0], motivo: null, nome: monitor.label };
  } catch {
    return { trilha: null, motivo: 'falhou' };
  }
}

// Texto explicando por que o som não foi junto (e o que fazer)
export function explicarSemSom() {
  if (!navegadorCaptaSom) return 'Este navegador não manda som de tela. Para transmitir com som, use o Chrome ou o Edge.';
  if (sistema === 'windows')
    return 'O som não foi junto. Na janela do Chrome, marque "Compartilhar áudio do sistema" (ou "da guia") antes de clicar em Compartilhar.';
  if (sistema === 'mac') return 'O som não foi junto. No Mac, o Chrome só manda som de uma ABA: escolha a aba "Guia do Chrome" e marque "Compartilhar áudio da guia".';
  return 'O som não foi junto. Escolha uma ABA do Chrome e marque "Compartilhar áudio da guia".';
}

// -----------------------------------------------------
// Qualidade: por padrão o WebRTC manda som em MONO e ~32 kbps (feito pra voz).
// Pra música e jogo: estéreo e até 128 kbps. Cada lado mexe na descrição que
// RECEBE do outro (o que eu envio segue o que o outro diz aceitar).
// -----------------------------------------------------
export function somEstereo(sdp) {
  const linhas = sdp.split('\r\n');
  const opus = new Set();
  for (const l of linhas) {
    const m = l.match(/^a=rtpmap:(\d+) opus\/48000/i);
    if (m) opus.add(m[1]);
  }
  return linhas
    .map((l) => {
      const m = l.match(/^a=fmtp:(\d+) (.*)$/);
      if (!m || !opus.has(m[1])) return l;
      const params = m[2].split(';').filter((p) => p && !/^(stereo|sprop-stereo|maxaveragebitrate)=/.test(p));
      params.push('stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=128000');
      return `a=fmtp:${m[1]} ${params.join(';')}`;
    })
    .join('\r\n');
}
