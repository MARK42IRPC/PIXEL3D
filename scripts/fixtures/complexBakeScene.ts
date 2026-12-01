import { emptyProject, type ProjectData } from '../../src/core/serialize';

/** Colored lights, partial occluders, a narrow window, metal and diffuse transmission.
 * Open front/top allows inspection; the canopy forces some indirect-only paths. */
export function complexBakeScene(): ProjectData {
  const p = emptyProject('RGB Transport Lab');
  const defs = [
    { baseColor: '#bcbcbc', roughness: 0.9, metallic: 0, subsurface: 0 },
    { baseColor: '#a73a28', roughness: 0.8, metallic: 0, subsurface: 0 },
    { baseColor: '#328765', roughness: 0.65, metallic: 0, subsurface: 0 },
    { baseColor: '#dcb882', roughness: 0.22, metallic: 0.9, subsurface: 0 },
    { baseColor: '#7e9ac2', roughness: 0.75, metallic: 0.65, subsurface: 0 },
    { baseColor: '#d6e4c8', roughness: 0.6, metallic: 0, subsurface: 0.75 },
    { baseColor: '#ff492c', emissive: '#ff2310', emissiveIntensity: 5 },
    { baseColor: '#42ff78', emissive: '#20ff60', emissiveIntensity: 3 },
    { baseColor: '#4b62ff', emissive: '#204bff', emissiveIntensity: 7 },
  ];
  defs.forEach((def, i) => Object.assign(p.materials[i], { emissive: '#000000', emissiveIntensity: 0, subsurface: 0, metallic: 0, roughness: 0.7 }, def));
  // Six-by-six floor, colored rear walls, a ceiling canopy.
  for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) p.world.set(x, 0, z, 1);
  for (let x = 0; x < 6; x++) for (let y = 1; y < 4; y++) p.world.set(x, y, 5, x < 3 ? 2 : 3);
  for (let z = 2; z < 5; z++) for (let y = 1; y < 4; y++) p.world.set(0, y, z, 1);
  for (let x = 1; x < 5; x++) for (let z = 3; z < 5; z++) p.world.set(x, 4, z, 1);
  // A staggered baffle and narrow window: direct shadows + colored reflected light.
  p.world.set(2, 1, 2, 1); p.world.set(2, 2, 2, 1); p.world.set(3, 2, 2, 1);
  p.world.set(4, 1, 3, 6); p.world.set(4, 2, 3, 6);
  p.world.set(1, 1, 1, 4); p.world.set(4, 1, 1, 5);
  p.world.set(1, 2, 4, 7); p.world.set(4, 3, 4, 8); p.world.set(3, 3, 0, 9);
  // Placement variation exercises face/voxel identity and every packed channel.
  p.materials[4].randomization.metallic = 0.2; p.materials[4].randomization.roughness = 0.15;
  p.materials[5].randomization.subsurface = 0.2;
  return p;
}
