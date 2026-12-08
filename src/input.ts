export class Input {
  forward = false;
  back = false;
  left = false;
  right = false;
  handbrake = false;
  private onPress = new Map<string, () => void>();

  constructor() {
    const set = (e: KeyboardEvent, down: boolean) => {
      switch (e.code) {
        case 'KeyW': case 'ArrowUp': this.forward = down; break;
        case 'KeyS': case 'ArrowDown': this.back = down; break;
        case 'KeyA': case 'ArrowLeft': this.left = down; break;
        case 'KeyD': case 'ArrowRight': this.right = down; break;
        case 'Space': this.handbrake = down; break;
        default: return;
      }
      e.preventDefault();
    };
    addEventListener('keydown', (e) => {
      set(e, true);
      if (!e.repeat) this.onPress.get(e.code)?.();
    });
    addEventListener('keyup', (e) => set(e, false));
    addEventListener('blur', () => { this.forward = this.back = this.left = this.right = this.handbrake = false; });
  }

  /** Registra uma ação disparada uma vez ao apertar a tecla. */
  on(code: string, fn: () => void) {
    this.onPress.set(code, fn);
  }
}
