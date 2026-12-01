import * as THREE from 'three';

type SoundKind = 'place' | 'destroy' | 'pick' | 'ui';

/**
 * Procedural Web Audio feedback. No sample files are shipped: each event is a
 * short filtered click/thump synthesized at call time, which keeps the bundle
 * tiny and matches the blocky, mechanical feel of the editor.
 */
export class SoundKit {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private enabled = true;
  private noiseBuffer: AudioBuffer | null = null;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.context?.suspend();
    else void this.context?.resume();
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Must be called from a user gesture the first time. */
  unlock(): void {
    if (!this.enabled) return;
    if (!this.context) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.context = new Ctor();
      this.master = this.context.createGain();
      this.master.gain.value = 0.22;
      this.master.connect(this.context.destination);
      this.noiseBuffer = this.makeNoise(this.context);
    }
    if (this.context.state === 'suspended') void this.context.resume();
  }

  play(kind: SoundKind): void {
    if (!this.enabled) return;
    this.unlock();
    const context = this.context;
    const master = this.master;
    if (!context || !master) return;
    const now = context.currentTime;

    if (kind === 'place') {
      this.thump(now, 132, 62, 0.1, 0.5);
      this.click(now, 2400, 0.035, 0.16);
    } else if (kind === 'destroy') {
      this.thump(now, 96, 44, 0.13, 0.62);
      this.click(now, 900, 0.09, 0.22);
    } else if (kind === 'pick') {
      this.blip(now, 660, 1180, 0.07, 0.12);
    } else {
      this.blip(now, 380, 520, 0.045, 0.06);
    }
  }

  dispose(): void {
    void this.context?.close();
    this.context = null;
    this.master = null;
  }

  private thump(now: number, startHz: number, endHz: number, duration: number, level: number): void {
    const context = this.context!;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(startHz, now);
    oscillator.frequency.exponentialRampToValueAtTime(endHz, now + duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(level, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(filter).connect(gain).connect(this.master!);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.02);
  }

  private click(now: number, hz: number, duration: number, level: number): void {
    const context = this.context!;
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = hz;
    filter.Q.value = 1.4;
    const gain = context.createGain();
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    source.connect(filter).connect(gain).connect(this.master!);
    source.start(now);
    source.stop(now + duration + 0.02);
  }

  private blip(now: number, from: number, to: number, duration: number, level: number): void {
    const context = this.context!;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'square';
    oscillator.frequency.setValueAtTime(from, now);
    oscillator.frequency.exponentialRampToValueAtTime(to, now + duration);
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain).connect(this.master!);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.02);
  }

  private makeNoise(context: AudioContext): AudioBuffer {
    const length = Math.floor(context.sampleRate * 0.12);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x1234567;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 4294967296) * 2 - 1;
    }
    return buffer;
  }
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  life: number;
  maxLife: number;
  gravity: number;
}

const MAX_PARTICLES = 48;

/**
 * Pooled square-particle bursts. Particles are intentionally unlit and square
 * so they read as voxel debris rather than generic soft sprites.
 */
export class ParticleField {
  readonly group = new THREE.Group();
  private bursts: ParticleBurst[] = [];
  private material = new THREE.PointsMaterial({
    size: 0.16,
    vertexColors: true,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    sizeAttenuation: true,
  });

  burst(
    position: [number, number, number],
    color: THREE.Color,
    count: number,
    spread = 3.4,
    up = 3.6,
  ): void {
    const total = Math.max(1, Math.min(MAX_PARTICLES, Math.round(count)));
    const positions = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const velocities = new Float32Array(total * 3);
    let seed = 0x9e3779b9;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < total; i++) {
      positions[i * 3] = position[0] + (random() - 0.5) * 0.7;
      positions[i * 3 + 1] = position[1] + (random() - 0.5) * 0.7;
      positions[i * 3 + 2] = position[2] + (random() - 0.5) * 0.7;
      colors[i * 3] = color.r * (0.7 + random() * 0.5);
      colors[i * 3 + 1] = color.g * (0.7 + random() * 0.5);
      colors[i * 3 + 2] = color.b * (0.7 + random() * 0.5);
      velocities[i * 3] = (random() - 0.5) * spread;
      velocities[i * 3 + 1] = random() * up + 0.6;
      velocities[i * 3 + 2] = (random() - 0.5) * spread;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const points = new THREE.Points(geometry, this.material.clone());
    points.frustumCulled = false;
    this.group.add(points);
    this.bursts.push({ points, velocities, life: 0, maxLife: 0.55, gravity: -14 });
  }

  update(delta: number): void {
    for (let index = this.bursts.length - 1; index >= 0; index--) {
      const burst = this.bursts[index];
      burst.life += delta;
      if (burst.life >= burst.maxLife) {
        this.group.remove(burst.points);
        burst.points.geometry.dispose();
        (burst.points.material as THREE.Material).dispose();
        this.bursts.splice(index, 1);
        continue;
      }
      const attribute = burst.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      const data = attribute.array as Float32Array;
      for (let i = 0; i < burst.velocities.length; i += 3) {
        burst.velocities[i + 1] += burst.gravity * delta;
        data[i] += burst.velocities[i] * delta;
        data[i + 1] += burst.velocities[i + 1] * delta;
        data[i + 2] += burst.velocities[i + 2] * delta;
      }
      attribute.needsUpdate = true;
      const material = burst.points.material as THREE.PointsMaterial;
      material.opacity = Math.max(0, 1 - burst.life / burst.maxLife);
    }
  }

  clear(): void {
    for (const burst of this.bursts) {
      this.group.remove(burst.points);
      burst.points.geometry.dispose();
      (burst.points.material as THREE.Material).dispose();
    }
    this.bursts = [];
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }
}
