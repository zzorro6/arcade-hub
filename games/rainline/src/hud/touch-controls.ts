export type TouchAction = 'hold' | 'tap';
export type TouchCluster = 'steer' | 'drive' | 'kick' | 'menu';

export interface TouchButton {
  readonly label: string;
  readonly code: string;
  readonly action: TouchAction;
  readonly cluster: TouchCluster;
  readonly size: 'big' | 'small';
}

export interface TouchTarget {
  hold(code: string): void;
  release(code: string): void;
  tap(code: string): void;
  steer(value: number): void;
}

const TOUCH = {
  nitroSwipePixels: 42,
} as const;

const DRIVING: readonly TouchButton[] = [
  { label: '◀', code: 'ArrowLeft', action: 'hold', cluster: 'steer', size: 'big' },
  { label: '▶', code: 'ArrowRight', action: 'hold', cluster: 'steer', size: 'big' },
  { label: 'Nitro', code: 'ShiftLeft', action: 'hold', cluster: 'drive', size: 'small' },
  { label: 'Drift', code: 'Space', action: 'hold', cluster: 'drive', size: 'small' },
  { label: 'Brake', code: 'ArrowDown', action: 'hold', cluster: 'drive', size: 'small' },
  { label: 'Gas', code: 'ArrowUp', action: 'hold', cluster: 'drive', size: 'big' },
  { label: 'Menu', code: 'Escape', action: 'tap', cluster: 'menu', size: 'small' },
  { label: 'Reset', code: 'KeyR', action: 'tap', cluster: 'menu', size: 'small' },
];

const KICKS: readonly TouchButton[] = [
  { label: 'Kick ◀', code: 'KeyZ', action: 'tap', cluster: 'kick', size: 'small' },
  { label: 'Kick ▶', code: 'KeyC', action: 'tap', cluster: 'kick', size: 'small' },
];

export const touchLayout = (kicks: boolean, menu = true): readonly TouchButton[] => {
  const driving = menu ? DRIVING : DRIVING.filter((button) => button.cluster !== 'menu' && button.cluster !== 'steer' && button.code !== 'ShiftLeft' && button.code !== 'ArrowDown');
  return kicks ? [...driving, ...KICKS] : driving;
};

export const TOUCH_CLUSTERS: readonly TouchCluster[] = ['steer', 'drive', 'kick', 'menu'];

export function createTouchControls(target: TouchTarget, kicks: boolean, menu = true): HTMLElement {
  const root = document.createElement('div');
  root.className = 'touch';
  const clusters = new Map<TouchCluster, HTMLElement>();
  for (const name of TOUCH_CLUSTERS) {
    const cluster = document.createElement('div');
    cluster.className = `touch-cluster ${name}`;
    clusters.set(name, cluster);
    root.append(cluster);
  }
  for (const spec of touchLayout(kicks, menu)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `touch-button ${spec.size}`;
    if (!menu && spec.code === 'ArrowUp') {
      button.classList.add('gas');
      button.innerHTML = '<span class="gesture-zone nitro-zone">↑ Nitro</span><span class="gesture-zone gas-zone">Gas</span><span class="gesture-zone brake-zone">↓ Brake</span>';
    } else button.textContent = !menu && spec.code === 'Space' ? 'Handbrake' : spec.label;
    button.setAttribute('aria-label', !menu && spec.code === 'ArrowUp' ? 'Gas, swipe up for nitro, swipe down to brake' : spec.label);
    const pointers = new Set<number>();
    const pointerStarts = new Map<number, number>();
    const nitroPointers = new Set<number>();
    const brakePointers = new Set<number>();
    const press = (event: PointerEvent): void => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      if (pointers.size === 0) {
        if (spec.action === 'hold') target.hold(spec.code);
        else target.tap(spec.code);
        button.classList.add('down');
      }
      pointers.add(event.pointerId);
      pointerStarts.set(event.pointerId, event.clientY);
    };
    const move = (event: PointerEvent): void => {
      if (menu || spec.code !== 'ArrowUp') return;
      const startY = pointerStarts.get(event.pointerId);
      if (startY === undefined) return;
      const swipe = startY - event.clientY;
      const wantsNitro = swipe >= TOUCH.nitroSwipePixels;
      const wantsBrake = swipe <= -TOUCH.nitroSwipePixels;
      if (wantsNitro && !nitroPointers.has(event.pointerId)) {
        nitroPointers.add(event.pointerId);
        target.hold('ShiftLeft');
      } else if (!wantsNitro && nitroPointers.delete(event.pointerId)) target.release('ShiftLeft');
      if (wantsBrake && !brakePointers.has(event.pointerId)) {
        brakePointers.add(event.pointerId);
        target.hold('ArrowDown');
      } else if (!wantsBrake && brakePointers.delete(event.pointerId)) target.release('ArrowDown');
      button.classList.toggle('nitro', nitroPointers.size > 0);
      button.classList.toggle('brake', brakePointers.size > 0);
    };
    const lift = (event: PointerEvent): void => {
      pointerStarts.delete(event.pointerId);
      if (nitroPointers.delete(event.pointerId)) target.release('ShiftLeft');
      if (brakePointers.delete(event.pointerId)) target.release('ArrowDown');
      button.classList.toggle('nitro', nitroPointers.size > 0);
      button.classList.toggle('brake', brakePointers.size > 0);
      if (!pointers.delete(event.pointerId) || pointers.size > 0) return;
      if (spec.action === 'hold') target.release(spec.code);
      button.classList.remove('down');
    };
    button.addEventListener('pointerdown', press);
    button.addEventListener('pointermove', move);
    button.addEventListener('pointerup', lift);
    button.addEventListener('pointercancel', lift);
    button.addEventListener('lostpointercapture', lift);
    button.addEventListener('contextmenu', (event) => event.preventDefault());
    clusters.get(spec.cluster)?.append(button);
  }
  if (!menu) {
    const bar = document.createElement('div');
    bar.className = 'steer-bar';
    bar.innerHTML = '<span class="steer-end">◀</span><span class="steer-track"><span class="steer-fill"></span><span class="steer-knob"></span></span><span class="steer-end">▶</span>';
    const knob = bar.querySelector('.steer-knob');
    const fill = bar.querySelector('.steer-fill');
    if (!(knob instanceof HTMLElement) || !(fill instanceof HTMLElement)) throw new Error('steer controls missing');
    let pointer: number | null = null, startX = 0, value = 0;
    const update = (clientX: number): void => {
      const travel = Math.max(48, bar.clientWidth * 0.38);
      value = Math.max(-1, Math.min(1, (clientX - startX) / travel));
      target.steer(-value);
      knob.style.transform = `translateX(${value * travel}px)`;
      fill.style.left = value < 0 ? `${50 - Math.abs(value) * 38}%` : '50%';
      fill.style.width = `${Math.abs(value) * 38}%`;
      bar.classList.toggle('active', Math.abs(value) > 0.08);
    };
    const begin = (event: PointerEvent): void => {
      event.preventDefault();
      if (pointer !== null) return;
      pointer = event.pointerId;
      startX = event.clientX;
      bar.setPointerCapture(event.pointerId);
      update(event.clientX);
      bar.classList.add('down');
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== pointer) return;
      update(event.clientX);
    };
    const end = (event: PointerEvent): void => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      value = 0;
      target.steer(0);
      knob.style.transform = 'translateX(0px)';
      fill.style.left = '50%';
      fill.style.width = '0';
      bar.classList.remove('down', 'active');
    };
    bar.addEventListener('pointerdown', begin);
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('lostpointercapture', end);
    bar.addEventListener('contextmenu', (event) => event.preventDefault());
    clusters.get('steer')?.append(bar);
  }
  return root;
}
