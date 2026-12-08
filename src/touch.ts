/**
 * Controles na tela para celular/tablet. Cada botão "aperta" a mesma tecla do teclado
 * (dispara keydown/keyup), então o resto do jogo não precisa saber se é toque ou teclado.
 * Vários dedos ao mesmo tempo funcionam (acelerar + virar).
 */
export const isTouch = () =>
  new URLSearchParams(location.search).has('touch') || matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

/** Liga todos os elementos com data-key (controles e botões do mapa) às teclas correspondentes. */
export function bindKeyButtons(root: ParentNode = document) {
  for (const btn of root.querySelectorAll<HTMLElement>('[data-key]')) {
    const code = btn.dataset.key!;
    let held = false;
    const down = (e: PointerEvent) => {
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch { /* ponteiro já liberado */ }
      held = true;
      btn.classList.add('on');
      dispatchEvent(new KeyboardEvent('keydown', { code }));
    };
    const up = () => {
      if (!held) return;
      held = false;
      btn.classList.remove('on');
      dispatchEvent(new KeyboardEvent('keyup', { code }));
    };
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('lostpointercapture', up);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

export function setupTouch() {
  bindKeyButtons();
  if (!isTouch()) return false;
  document.body.classList.add('touch');
  // impede zoom por gesto/duplo toque e o "pull to refresh"
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());
  return true;
}
