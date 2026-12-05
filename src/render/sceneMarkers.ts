import * as THREE from 'three';
import { getExportOrigin, markerCenter, resolveMarkerQuaternion, type MarkerCell, type MarkerTool, type SceneMarkers } from '../core/markers';

const AXIS_COLORS = ['#ff5368', '#64e580', '#529fff'];
const FACE_LABELS = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];
const LABEL_ROTATIONS: [number, number, number][] = [
  [0, Math.PI / 2, 0], [0, -Math.PI / 2, 0],
  [-Math.PI / 2, 0, 0], [Math.PI / 2, 0, 0], [0, 0, 0], [0, Math.PI, 0],
];
const LABEL_DISTANCE_SQUARED = 36;

/** Editor-only helpers, shared by the raster viewport and the raytraced editing layer. */
export class SceneMarkerView {
  readonly group = new THREE.Group();
  private readonly markers = new THREE.Group();
  private readonly axes = new THREE.Group();
  private readonly labels: { group: THREE.Group; center: THREE.Vector3 }[] = [];
  private readonly edgeGeometry = boxOutline();
  private readonly axisGeometry = new THREE.BoxGeometry(0.58, 0.034, 0.034);
  private readonly haloGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly labelGeometry = new THREE.PlaneGeometry(0.66, 0.66);
  private readonly edgeMaterial = new THREE.LineBasicMaterial({ color: '#a0a7ad', transparent: true, opacity: 0.87, toneMapped: false });
  private readonly previewEdge = new THREE.LineBasicMaterial({ color: '#d6dee4', transparent: true, opacity: 0.48, toneMapped: false });
  private readonly axisMaterials = AXIS_COLORS.map((color) => new THREE.MeshBasicMaterial({ color, toneMapped: false }));
  private readonly halos = AXIS_COLORS.map(axisHalo);
  private readonly faceMaterials = FACE_LABELS.map((label, i) => labelMaterial(label, AXIS_COLORS[i >> 1]));
  private readonly aim = new THREE.Group();
  private readonly emptyAim = this.createMarker('empty', true);
  private readonly originAim = this.createMarker('origin', true);
  private readonly arrows = AXIS_COLORS.map((color, i) => {
    const direction = new THREE.Vector3().setComponent(i, 1);
    return new THREE.ArrowHelper(direction, new THREE.Vector3(), 3.2, new THREE.Color(color), 0.55, 0.32);
  });

  constructor() {
    this.group.name = 'Scene marker guides';
    this.axes.name = 'Scene origin axes';
    this.aim.name = 'Marker placement guide';
    this.aim.visible = false;
    this.aim.add(this.emptyAim.group, this.originAim.group);
    this.axes.add(...this.arrows);
    this.group.add(this.markers, this.axes, this.aim);
    this.group.traverse((object) => object.layers.enable(1));
  }

  setMarkers(data: SceneMarkers): void {
    this.markers.clear();
    this.labels.length = 0;
    this.axes.position.set(...getExportOrigin(data));
    for (const marker of data.empties) this.add('empty', marker.name, marker.cell, marker.forward, marker.rotation);
    if (data.origin) this.add('origin', 'Export origin marker', data.origin);
  }

  update(cameraPosition: THREE.Vector3): void {
    for (const { group, center } of this.labels) {
      group.visible = center.distanceToSquared(cameraPosition) <= LABEL_DISTANCE_SQUARED;
    }
  }

  setPreview(kind: MarkerTool | null, cell: MarkerCell | null, forward: MarkerCell): void {
    this.aim.visible = !!kind && !!cell;
    if (!kind || !cell) return;
    this.originAim.group.visible = kind === 'origin';
    this.emptyAim.group.visible = kind === 'empty';
    this.aim.position.set(...markerCenter(cell));
    if (kind === 'empty') this.emptyAim.local.quaternion.set(...resolveMarkerQuaternion(forward));
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const arrow of this.arrows) arrow.dispose();
    for (const geometry of [this.edgeGeometry, this.axisGeometry, this.haloGeometry, this.labelGeometry]) geometry.dispose();
    for (const material of this.faceMaterials) material.map?.dispose();
    for (const material of [this.edgeMaterial, this.previewEdge, ...this.axisMaterials, ...this.halos, ...this.faceMaterials]) material.dispose();
  }

  private add(kind: MarkerTool, name: string, cell: MarkerCell, forward?: MarkerCell, rotation?: MarkerCell): void {
    const { group, local } = this.createMarker(kind);
    group.name = name;
    group.position.set(...markerCenter(cell));
    if (forward) local.quaternion.set(...resolveMarkerQuaternion(forward, rotation));
    group.traverse((object) => object.layers.enable(1));
    this.markers.add(group);
  }

  private createMarker(kind: MarkerTool, preview = false): { group: THREE.Group; local: THREE.Group } {
    const group = new THREE.Group();
    const local = new THREE.Group();
    local.name = 'Marker local orientation';
    group.add(new THREE.LineSegments(this.edgeGeometry, preview ? this.previewEdge : this.edgeMaterial), local);
    const cross = new THREE.Group();
    cross.name = 'Marker cross';
    cross.scale.setScalar(preview ? 0.77 : 1);
    for (let i = 0; i < 3; i++) {
      const axis = new THREE.Group();
      if (i === 1) axis.rotation.z = Math.PI / 2;
      if (i === 2) axis.rotation.y = -Math.PI / 2;
      const color = kind === 'origin' ? 0 : i;
      axis.add(new THREE.Mesh(this.axisGeometry, this.axisMaterials[color]));
      if (!preview) {
        const halo = new THREE.Mesh(this.haloGeometry, this.halos[color]);
        halo.frustumCulled = false;
        halo.renderOrder = 2;
        axis.add(halo);
      }
      cross.add(axis);
    }
    local.add(cross);
    if (kind === 'empty' && !preview) {
      const labels = new THREE.Group();
      labels.name = 'Nearby face labels';
      labels.visible = false;
      this.faceMaterials.forEach((material, i) => {
        const mesh = new THREE.Mesh(this.labelGeometry, material);
        mesh.rotation.set(...LABEL_ROTATIONS[i]);
        // These are logical local faces; their centers and normals rotate with the axes.
        mesh.position.setComponent(i >> 1, i % 2 === 0 ? 0.465 : -0.465);
        labels.add(mesh);
      });
      this.labels.push({ group: labels, center: group.position });
      local.add(labels);
    }
    return { group, local };
  }
}

function boxOutline(): THREE.EdgesGeometry {
  const box = new THREE.BoxGeometry(0.92, 0.92, 0.92);
  const edges = new THREE.EdgesGeometry(box);
  box.dispose();
  return edges;
}

function labelMaterial(label: string, color: string): THREE.MeshBasicMaterial {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.MeshBasicMaterial({ color, visible: false });
  context.font = 'bold 60px monospace';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.strokeStyle = '#10161b';
  context.lineWidth = 9;
  context.strokeText(label, 64, 67);
  context.fillStyle = color;
  context.fillText(label, 64, 67);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.2, toneMapped: false });
}

function axisHalo(color: string): THREE.ShaderMaterial {
  // A soft additive capsule blooms around each short axis without blurring the viewport.
  return new THREE.ShaderMaterial({
    uniforms: { glowColor: { value: new THREE.Color(color) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: `
      varying vec2 glowOffset;
      void main() {
        vec4 center = modelViewMatrix * vec4(0., 0., 0., 1.);
        vec3 along = (modelViewMatrix * vec4(1., 0., 0., 0.)).xyz;
        vec2 screenAxis = length(along.xy) > .001 ? normalize(along.xy) : vec2(1., 0.);
        vec2 screenNormal = vec2(-screenAxis.y, screenAxis.x);
        glowOffset = vec2(position.x * .85, position.y * .29);
        center.xyz += along * glowOffset.x + vec3(screenNormal * glowOffset.y, 0.);
        gl_Position = projectionMatrix * center;
      }`,
    fragmentShader: `
      uniform vec3 glowColor;
      varying vec2 glowOffset;
      void main() {
        vec2 dist = vec2(max(abs(glowOffset.x) - .265, 0.), glowOffset.y);
        float halo = (1. - smoothstep(.005, .135, length(dist))) * .34;
        gl_FragColor = vec4(glowColor, halo);
        #include <colorspace_fragment>
      }`,
  });
}
