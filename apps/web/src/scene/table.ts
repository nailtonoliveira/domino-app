import {
  AmbientLight,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  Light,
  Material,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
} from 'three';
import type { QualityLevel } from './quality.js';

/** Options for creating the procedural 3D domino table and lighting rig. */
export interface DominoTableOptions {
  width?: number;
  depth?: number;
  quality?: QualityLevel;
}

const DEFAULT_TABLE_WIDTH = 20;
const DEFAULT_TABLE_DEPTH = 14;
const FELT_TEXTURE_SIZE = 512;

const FELT_DARK_HEX = '#1B4332';
const FELT_CENTER_HEX = '#2D6A4F';
const WOOD_RIM_COLOR = 0x3f2918;

function createFeltTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = FELT_TEXTURE_SIZE;
  canvas.height = FELT_TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const half = FELT_TEXTURE_SIZE / 2;
    const radial = ctx.createRadialGradient(
      half,
      half,
      FELT_TEXTURE_SIZE * 0.08,
      half,
      half,
      FELT_TEXTURE_SIZE * 0.72,
    );
    radial.addColorStop(0, FELT_CENTER_HEX);
    radial.addColorStop(0.65, FELT_DARK_HEX);
    radial.addColorStop(1, '#122E22');

    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, FELT_TEXTURE_SIZE, FELT_TEXTURE_SIZE);

    // Deterministic subtle felt weave grain without external image assets.
    let seed = 0x51a7b3c9;
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < 4500; i++) {
      const x = Math.floor(nextRand() * FELT_TEXTURE_SIZE);
      const y = Math.floor(nextRand() * FELT_TEXTURE_SIZE);
      const bright = nextRand() > 0.5;
      ctx.fillStyle = bright ? 'rgba(255, 255, 255, 0.025)' : 'rgba(0, 0, 0, 0.035)';
      ctx.fillRect(x, y, 2, 2);
    }
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createFeltMaterial(texture: CanvasTexture, level: QualityLevel): Material {
  if (level === 'low') {
    return new MeshLambertMaterial({ map: texture });
  }
  return new MeshStandardMaterial({
    map: texture,
    roughness: level === 'high' ? 0.88 : 0.92,
    metalness: 0.0,
  });
}

function createRimMaterial(level: QualityLevel): Material {
  if (level === 'low') {
    return new MeshLambertMaterial({ color: WOOD_RIM_COLOR });
  }
  return new MeshStandardMaterial({
    color: WOOD_RIM_COLOR,
    roughness: level === 'high' ? 0.52 : 0.65,
    metalness: 0.04,
  });
}

function disposeLight(light: Light): void {
  const dir = light as DirectionalLight;
  if (dir.shadow && dir.shadow.map) {
    dir.shadow.map.dispose();
    dir.shadow.map = null;
  }
  light.removeFromParent();
}

/**
 * Procedural felt table surface, wooden rim border, and quality-tiered lighting
 * rig designed for high piece contrast and strict draw-call limits.
 */
export class DominoTable {
  readonly group = new Group();
  readonly width: number;
  readonly depth: number;

  private readonly feltTexture: CanvasTexture;
  private readonly feltGeometry: PlaneGeometry;
  private readonly feltMesh: Mesh;
  private readonly rimGeometry: BufferGeometry;
  private readonly rimMesh: Mesh;
  private readonly lights: Light[] = [];

  private feltMaterial: Material;
  private rimMaterial: Material;
  private quality: QualityLevel;
  private disposed = false;

  constructor(options: DominoTableOptions = {}) {
    this.width = options.width ?? DEFAULT_TABLE_WIDTH;
    this.depth = options.depth ?? DEFAULT_TABLE_DEPTH;
    this.quality = options.quality ?? 'high';
    this.group.name = 'domino-table';

    this.feltTexture = createFeltTexture();
    this.feltGeometry = new PlaneGeometry(this.width, this.depth);
    this.feltGeometry.rotateX(-Math.PI / 2);
    this.feltMaterial = createFeltMaterial(this.feltTexture, this.quality);
    this.feltMesh = new Mesh(this.feltGeometry, this.feltMaterial);
    this.feltMesh.name = 'table-felt';
    this.group.add(this.feltMesh);

    this.rimMaterial = createRimMaterial(this.quality);
    const rim = this.buildWoodenRim();
    this.rimGeometry = rim.geometry;
    this.rimMesh = rim.mesh;
    this.applyQuality(this.quality, true);
  }

  /** Switches table materials, shadow reception, and lighting rig to `level`. */
  setQuality(level: QualityLevel): void {
    if (this.disposed || this.quality === level) {
      return;
    }
    this.quality = level;
    this.applyQuality(level, false);
  }

  /** Disposes geometries, materials, textures, and shadow maps owned by the table. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.clearLights();
    this.feltGeometry.dispose();
    this.feltMaterial.dispose();
    this.feltTexture.dispose();

    this.rimGeometry.dispose();
    this.rimMaterial.dispose();
    this.group.clear();
  }

  private buildWoodenRim(): { geometry: BufferGeometry; mesh: Mesh } {
    const rimThickness = 0.55;
    const rimHeight = 0.42;
    const rimY = rimHeight * 0.5 - 0.14;

    const specs: Array<{ w: number; h: number; d: number; x: number; z: number }> = [
      {
        w: this.width + rimThickness * 2,
        h: rimHeight,
        d: rimThickness,
        x: 0,
        z: -(this.depth / 2 + rimThickness / 2),
      },
      {
        w: this.width + rimThickness * 2,
        h: rimHeight,
        d: rimThickness,
        x: 0,
        z: this.depth / 2 + rimThickness / 2,
      },
      {
        w: rimThickness,
        h: rimHeight,
        d: this.depth,
        x: -(this.width / 2 + rimThickness / 2),
        z: 0,
      },
      {
        w: rimThickness,
        h: rimHeight,
        d: this.depth,
        x: this.width / 2 + rimThickness / 2,
        z: 0,
      },
    ];

    const parts: BufferGeometry[] = [];
    let totalVertices = 0;
    for (const spec of specs) {
      const raw = new BoxGeometry(spec.w, spec.h, spec.d);
      raw.translate(spec.x, rimY, spec.z);
      const part = raw.index ? raw.toNonIndexed() : raw;
      if (part !== raw) {
        raw.dispose();
      }
      totalVertices += (part.getAttribute('position') as BufferAttribute).count;
      parts.push(part);
    }

    const positions = new Float32Array(totalVertices * 3);
    const normals = new Float32Array(totalVertices * 3);
    const uvs = new Float32Array(totalVertices * 2);

    let vertexOffset = 0;
    for (const part of parts) {
      const pos = part.getAttribute('position') as BufferAttribute;
      const norm = part.getAttribute('normal') as BufferAttribute;
      const uv = part.getAttribute('uv') as BufferAttribute;
      positions.set(pos.array as Float32Array, vertexOffset * 3);
      normals.set(norm.array as Float32Array, vertexOffset * 3);
      uvs.set(uv.array as Float32Array, vertexOffset * 2);
      vertexOffset += pos.count;
      part.dispose();
    }

    // Merge all 4 rim borders into 1 mesh to keep table draw calls at 2 (felt + rim).
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.computeBoundingSphere();

    const mesh = new Mesh(geometry, this.rimMaterial);
    mesh.name = 'table-rim';
    this.group.add(mesh);
    return { geometry, mesh };
  }

  private applyQuality(level: QualityLevel, initial: boolean): void {
    if (!initial) {
      const oldFeltMat = this.feltMaterial;
      const oldRimMat = this.rimMaterial;
      this.feltMaterial = createFeltMaterial(this.feltTexture, level);
      this.rimMaterial = createRimMaterial(level);
      this.feltMesh.material = this.feltMaterial;
      this.rimMesh.material = this.rimMaterial;
      oldFeltMat.dispose();
      oldRimMat.dispose();
    }

    const receiveShadows = level !== 'low';
    this.feltMesh.receiveShadow = receiveShadows;
    this.rimMesh.receiveShadow = receiveShadows;
    this.rimMesh.castShadow = false;

    this.rebuildLights(level);
  }

  private clearLights(): void {
    for (const light of this.lights) {
      disposeLight(light);
    }
    this.lights.length = 0;
  }

  private rebuildLights(level: QualityLevel): void {
    this.clearLights();

    const frustumX = this.width * 0.65;
    const frustumZ = this.depth * 0.65;

    if (level === 'low') {
      const ambient = new AmbientLight(0xffffff, 0.85);
      const key = new DirectionalLight(0xfff5e4, 0.9);
      key.position.set(5, 14, 7);
      key.castShadow = false;
      this.lights.push(ambient, key);
      this.group.add(ambient, key);
      return;
    }

    if (level === 'medium') {
      const ambient = new AmbientLight(0xffffff, 0.78);
      const key = new DirectionalLight(0xfff5e4, 1.25);
      key.position.set(6, 15, 8);
      key.castShadow = true;
      key.shadow.mapSize.set(512, 512);
      key.shadow.camera.near = 2;
      key.shadow.camera.far = 36;
      key.shadow.camera.left = -frustumX;
      key.shadow.camera.right = frustumX;
      key.shadow.camera.top = frustumZ;
      key.shadow.camera.bottom = -frustumZ;
      key.shadow.bias = -0.0005;

      this.lights.push(ambient, key);
      this.group.add(ambient, key);
      return;
    }

    // 'high': warm key light with 1024 PCFSoft shadow map + hemisphere + fill light.
    const hemi = new HemisphereLight(0xfff8ee, 0x2d6a4f, 0.85);
    const key = new DirectionalLight(0xfff2dc, 1.35);
    key.position.set(6, 16, 8);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 2;
    key.shadow.camera.far = 38;
    key.shadow.camera.left = -frustumX;
    key.shadow.camera.right = frustumX;
    key.shadow.camera.top = frustumZ;
    key.shadow.camera.bottom = -frustumZ;
    key.shadow.bias = -0.0004;
    key.shadow.radius = 2;

    const fill = new DirectionalLight(0xdbeafe, 0.35);
    fill.position.set(-7, 10, -6);
    fill.castShadow = false;

    this.lights.push(hemi, key, fill);
    this.group.add(hemi, key, fill);
  }
}
