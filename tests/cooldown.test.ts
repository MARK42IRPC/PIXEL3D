import { describe, expect, it } from 'vitest';
import { ActionCooldown } from '../src/core/cooldown';

describe('action cooldown', () => {
  it('blocks a second click inside the window and allows it after', () => {
    const cooldown = new ActionCooldown(140);
    expect(cooldown.tryConsume('place', 1000)).toBe(true);
    expect(cooldown.tryConsume('place', 1050)).toBe(false);
    expect(cooldown.tryConsume('place', 1139)).toBe(false);
    expect(cooldown.tryConsume('place', 1140)).toBe(true);
  });

  it('keeps place and destroy independent', () => {
    const cooldown = new ActionCooldown(140);
    expect(cooldown.tryConsume('place', 1000)).toBe(true);
    expect(cooldown.tryConsume('destroy', 1000)).toBe(true);
    expect(cooldown.tryConsume('place', 1010)).toBe(false);
    expect(cooldown.tryConsume('destroy', 1010)).toBe(false);
  });

  it('clamps the duration and supports zero delay', () => {
    const cooldown = new ActionCooldown();
    cooldown.setDuration(5000);
    expect(cooldown.duration).toBe(1000);
    cooldown.setDuration(-10);
    expect(cooldown.duration).toBe(0);
    expect(cooldown.tryConsume('place', 10)).toBe(true);
    expect(cooldown.tryConsume('place', 10)).toBe(true);
  });
});
