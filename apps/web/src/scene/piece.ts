import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Shape,
  SRGBColorSpace,
} from 'three';
import { parsePiece, type PieceId, type Pip } from '@domino/protocol';
import { createPipsAtlasTexture, getAtlasCellUv } from './assets/pipsAtlas.js';
import type { QualityLevel } from './quality.js';

export const DOMINO_WIDTH = 1;
export const DOMINO_LENGTH = 2;
export const DOMINO_HEIGHT = 0.32;

/** Visual highlight state for a domino piece mesh. */
export type PieceHighlight = 'none' | 'playable' | 'selected';

/** Wrapper around a pooled/shared domino `Group` and its child meshes. */
export interface DominoPieceInstance {
  readonly pieceId: PieceId;
  readonly group: Group;
  readonly bodyMesh: Mesh;
  readonly shadowMesh: Mesh;
  setHighlight(highlight: PieceHighlight): void;
  setQuality(level: QualityLevel): void;
  dispose(): void;
}

const HIGHLIGHT_COLOR = 0xd4af37;

interface BaseDominoGeometryData {
  position: Float32BufferAttribute;
  normal: Float32BufferAttribute;
  bodyVertexCount: number;
  halfAVertexCount: number;
  halfBVertexCount: number;
  halfARawUvs: Float32Array;
  halfBRawUvs: Float32Array;
}

function createRoundedRectShape(width: number, height: number, radius: number): Shape {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  const shape = new Shape();

  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

  return shape;
}

function buildBaseGeometryData(): BaseDominoGeometryData {
  const bevel = 0.03;
  const innerW = DOMINO_WIDTH - bevel * 2;
  const innerL = DOMINO_LENGTH - bevel * 2;
  const innerH = DOMINO_HEIGHT - bevel * 2;

  const shape = createRoundedRectShape(innerW, innerL, 0.06);
  const rawBody = new ExtrudeGeometry(shape, {
    depth: innerH,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 3,
  });
  rawBody.rotateX(-Math.PI / 2);
  rawBody.translate(0, bevel, 0);

  const body = rawBody.index ? rawBody.toNonIndexed() : rawBody;
  if (rawBody !== body) {
    rawBody.dispose();
  }

  const faceW = DOMINO_WIDTH - bevel * 2 - 0.04;
  const faceL = (DOMINO_LENGTH - bevel * 2) / 2;
  const faceY = DOMINO_HEIGHT + 0.001;

  const rawHalfA = new PlaneGeometry(faceW, faceL);
  rawHalfA.rotateX(-Math.PI / 2);
  rawHalfA.translate(0, faceY, -faceL / 2);
  const halfA = rawHalfA.toNonIndexed();
  rawHalfA.dispose();

  const rawHalfB = new PlaneGeometry(faceW, faceL);
  rawHalfB.rotateX(-Math.PI / 2);
  rawHalfB.translate(0, faceY, faceL / 2);
  const halfB = rawHalfB.toNonIndexed();
  rawHalfB.dispose();

  const bodyPos = body.getAttribute('position') as BufferAttribute;
  const bodyNorm = body.getAttribute('normal') as BufferAttribute;
  const aPos = halfA.getAttribute('position') as BufferAttribute;
  const aNorm = halfA.getAttribute('normal') as BufferAttribute;
  const aUv = halfA.getAttribute('uv') as BufferAttribute;
  const bPos = halfB.getAttribute('position') as BufferAttribute;
  const bNorm = halfB.getAttribute('normal') as BufferAttribute;
  const bUv = halfB.getAttribute('uv') as BufferAttribute;

  const totalVertices = bodyPos.count + aPos.count + bPos.count;
  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);

  positions.set(bodyPos.array as Float32Array, 0);
  positions.set(aPos.array as Float32Array, bodyPos.count * 3);
  positions.set(bPos.array as Float32Array, (bodyPos.count + aPos.count) * 3);

  normals.set(bodyNorm.array as Float32Array, 0);
  normals.set(aNorm.array as Float32Array, bodyNorm.count * 3);
  normals.set(bNorm.array as Float32Array, (bodyNorm.count + aNorm.count) * 3);

  const halfARawUvs = new Float32Array(aUv.array as Float32Array);
  const halfBRawUvs = new Float32Array(bUv.array as Float32Array);

  body.dispose();
  halfA.dispose();
  halfB.dispose();

  return {
    position: new Float32BufferAttribute(positions, 3),
    normal: new Float32BufferAttribute(normals, 3),
    bodyVertexCount: bodyPos.count,
    halfAVertexCount: aPos.count,
    halfBVertexCount: bPos.count,
    halfARawUvs,
    halfBRawUvs,
  };
}

function buildPieceGeometry(base: BaseDominoGeometryData, pipA: Pip, pipB: Pip): BufferGeometry {
  const totalVertices = base.bodyVertexCount + base.halfAVertexCount + base.halfBVertexCount;
  const uvs = new Float32Array(totalVertices * 2);

  const bodyCell = getAtlasCellUv(7);
  const bodyCenterU = (bodyCell.uMin + bodyCell.uMax) * 0.5;
  const bodyCenterV = (bodyCell.vMin + bodyCell.vMax) * 0.5;
  for (let i = 0; i < base.bodyVertexCount; i++) {
    uvs[i * 2] = bodyCenterU;
    uvs[i * 2 + 1] = bodyCenterV;
  }

  const uvA = getAtlasCellUv(pipA);
  const offsetA = base.bodyVertexCount * 2;
  for (let i = 0; i < base.halfAVertexCount; i++) {
    const rawU = base.halfARawUvs[i * 2] ?? 0;
    const rawV = base.halfARawUvs[i * 2 + 1] ?? 0;
    uvs[offsetA + i * 2] = uvA.uMin + (uvA.uMax - uvA.uMin) * rawU;
    uvs[offsetA + i * 2 + 1] = uvA.vMin + (uvA.vMax - uvA.vMin) * rawV;
  }

  const uvB = getAtlasCellUv(pipB);
  const offsetB = (base.bodyVertexCount + base.halfAVertexCount) * 2;
  for (let i = 0; i < base.halfBVertexCount; i++) {
    const rawU = base.halfBRawUvs[i * 2] ?? 0;
    const rawV = base.halfBRawUvs[i * 2 + 1] ?? 0;
    // Rotate half B by 180 deg so both halves meet along the center divider seam.
    uvs[offsetB + i * 2] = uvB.uMin + (uvB.uMax - uvB.uMin) * (1 - rawU);
    uvs[offsetB + i * 2 + 1] = uvB.vMin + (uvB.vMax - uvB.vMin) * (1 - rawV);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', base.position);
  geometry.setAttribute('normal', base.normal);
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingSphere();
  return geometry;
}

function createBlobShadowTexture(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.42)');
    grad.addColorStop(0.6, 'rgba(0, 0, 0, 0.18)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createPieceMaterial(
  atlas: CanvasTexture,
  level: QualityLevel,
  highlight: PieceHighlight,
): Material {
  const emissive = highlight === 'none' ? 0x000000 : HIGHLIGHT_COLOR;
  const emissiveIntensity =
    highlight === 'selected' ? 0.55 : highlight === 'playable' ? 0.28 : 0;

  if (level === 'low') {
    return new MeshLambertMaterial({
      map: atlas,
      emissive,
      emissiveIntensity,
    });
  }

  return new MeshStandardMaterial({
    map: atlas,
    roughness: level === 'high' ? 0.34 : 0.48,
    metalness: level === 'high' ? 0.05 : 0.0,
    emissive,
    emissiveIntensity,
  });
}

/**
 * Shared asset/geometry/material factory for creating lightweight 3D domino
 * pieces within the strict triangle and draw-call budget.
 */
export class DominoPieceFactory {
  private readonly atlas: CanvasTexture;
  private readonly baseGeometry: BaseDominoGeometryData;
  private readonly geometryCache = new Map<PieceId, BufferGeometry>();
  private readonly materialCache = new Map<string, Material>();
  private readonly shadowGeometry: PlaneGeometry;
  private readonly shadowTexture: CanvasTexture;
  private readonly shadowMaterial: MeshBasicMaterial;
  private readonly instances = new Set<PieceInstanceImpl>();

  private quality: QualityLevel;
  private disposed = false;

  constructor(initialQuality: QualityLevel = 'high') {
    this.quality = initialQuality;
    this.atlas = createPipsAtlasTexture();
    this.baseGeometry = buildBaseGeometryData();

    this.shadowGeometry = new PlaneGeometry(DOMINO_WIDTH * 1.18, DOMINO_LENGTH * 1.12);
    this.shadowGeometry.rotateX(-Math.PI / 2);
    this.shadowTexture = createBlobShadowTexture();
    this.shadowMaterial = new MeshBasicMaterial({
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
    });
  }

  /** Creates a domino piece mesh group for the given `PieceId`. */
  createPiece(pieceId: PieceId): DominoPieceInstance {
    if (this.disposed) {
      throw new Error('DominoPieceFactory has been disposed');
    }

    const geometry = this.getOrCreateGeometry(pieceId);
    const material = this.getOrCreateMaterial(this.quality, 'none');

    const bodyMesh = new Mesh(geometry, material);
    bodyMesh.name = `domino-body-${pieceId}`;

    const shadowMesh = new Mesh(this.shadowGeometry, this.shadowMaterial);
    shadowMesh.name = `domino-shadow-${pieceId}`;
    shadowMesh.position.set(0, 0.004, 0);

    const group = new Group();
    group.name = `domino-${pieceId}`;
    group.add(shadowMesh);
    group.add(bodyMesh);

    const instance = new PieceInstanceImpl(this, pieceId, group, bodyMesh, shadowMesh);
    instance.setQuality(this.quality);
    this.instances.add(instance);
    return instance;
  }

  /** Updates the quality level across all active piece instances. */
  setQuality(level: QualityLevel): void {
    if (this.disposed || this.quality === level) {
      return;
    }
    this.quality = level;
    for (const instance of this.instances) {
      instance.setQuality(level);
    }
  }

  /** Releases all shared geometries, materials, and procedural textures. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (const instance of this.instances) {
      instance.group.removeFromParent();
    }
    this.instances.clear();

    for (const geometry of this.geometryCache.values()) {
      geometry.dispose();
    }
    this.geometryCache.clear();

    for (const material of this.materialCache.values()) {
      material.dispose();
    }
    this.materialCache.clear();

    this.shadowGeometry.dispose();
    this.shadowMaterial.dispose();
    this.shadowTexture.dispose();
    this.atlas.dispose();
  }

  /** @internal */
  getOrCreateMaterial(level: QualityLevel, highlight: PieceHighlight): Material {
    const key = `${level}:${highlight}`;
    let material = this.materialCache.get(key);
    if (!material) {
      material = createPieceMaterial(this.atlas, level, highlight);
      this.materialCache.set(key, material);
    }
    return material;
  }

  /** @internal */
  releaseInstance(instance: PieceInstanceImpl): void {
    this.instances.delete(instance);
  }

  private getOrCreateGeometry(pieceId: PieceId): BufferGeometry {
    let geometry = this.geometryCache.get(pieceId);
    if (!geometry) {
      const [pipA, pipB] = parsePiece(pieceId);
      geometry = buildPieceGeometry(this.baseGeometry, pipA, pipB);
      this.geometryCache.set(pieceId, geometry);
    }
    return geometry;
  }
}

class PieceInstanceImpl implements DominoPieceInstance {
  private highlight: PieceHighlight = 'none';
  private quality: QualityLevel = 'high';

  constructor(
    private readonly factory: DominoPieceFactory,
    readonly pieceId: PieceId,
    readonly group: Group,
    readonly bodyMesh: Mesh,
    readonly shadowMesh: Mesh,
  ) {}

  setHighlight(highlight: PieceHighlight): void {
    if (this.highlight === highlight) {
      return;
    }
    this.highlight = highlight;
    this.bodyMesh.material = this.factory.getOrCreateMaterial(this.quality, this.highlight);
  }

  setQuality(level: QualityLevel): void {
    this.quality = level;
    this.bodyMesh.material = this.factory.getOrCreateMaterial(this.quality, this.highlight);
    const castShadows = level !== 'low';
    this.bodyMesh.castShadow = castShadows;
    this.bodyMesh.receiveShadow = castShadows;
    this.shadowMesh.visible = level === 'low';
  }

  dispose(): void {
    this.group.removeFromParent();
    this.factory.releaseInstance(this);
  }
}
