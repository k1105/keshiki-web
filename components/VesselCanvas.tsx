"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, ContactShadows } from "@react-three/drei";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { pointsToBuffers, type Points3D } from "@/lib/generate_3d";
import type { PointsStage } from "@/lib/firing-run";
import { getVesselModel, loadVesselModel } from "@/lib/vessel-models";
import {
  isModelShape,
  resolveVesselSpec,
  type CustomVessel,
  type VesselShape,
} from "@/lib/vessels";

type GlazeProps = {
  texturePath: string | null;
  hex: string | null;
  dissolveKey: string;
  gloss: number; // 0-100
  tone: number; // 0-100
};

const FALLBACK_HEX = "#b8aa98";
const DISSOLVE_DURATION = 1.4; // 秒

// 描画領域はパネル (グリッド) より OVERSCAN 倍大きく取り、器がグリッドからはみ出しても
// 切れないようにする。カメラの画角も同じ倍率で広げ、パネル内の見え方は変えない
const OVERSCAN = 1.3;
const BASE_FOV = 32;
const CANVAS_FOV =
  (2 * Math.atan(OVERSCAN * Math.tan((BASE_FOV * Math.PI) / 360)) * 180) / Math.PI;
const CANVAS_STYLE: React.CSSProperties = {
  position: "absolute",
  left: `${-(OVERSCAN - 1) * 50}%`,
  top: `${-(OVERSCAN - 1) * 50}%`,
  width: `${OVERSCAN * 100}%`,
  height: `${OVERSCAN * 100}%`,
};

// 焼成前のローポリ表示: 回転体の分割数を極端に落とし、フラットシェーディングで面を立たせる
// 急須の蓋受け (蓋の周りの溝) の断面。lib/depth.ts の buildVesselGroup と同じ値にすること
const TEAPOT_GALLERY_POINTS = [
  new THREE.Vector2(0, 1.125),
  new THREE.Vector2(0.5, 1.125),
  new THREE.Vector2(0.5, 1.275),
];
const LOW_POLY_RADIAL = 7; // 周方向の分割数（通常 64）
const LOW_POLY_PROFILE = 8; // 断面の分割数（通常 48）
// 一筆書きの形は上の分割数だと曲線が単調に見えるので、少し細かくする
const CUSTOM_LOW_POLY_RADIAL = 12;
const CUSTOM_LOW_POLY_PROFILE = 18;

function materialParams(gloss: number, tone: number) {
  const brightness = 0.75 + (tone / 100) * 0.5;
  return {
    roughness: 1 - (gloss / 100) * 0.85,
    clearcoat: (gloss / 100) * 0.7,
    clearcoatRoughness: 0.25,
    color: new THREE.Color(brightness, brightness, brightness),
    side: THREE.DoubleSide,
  };
}

// 単色釉も map として扱い、テクスチャ間ディゾルブに一本化する
function makeColorTexture(hex: string | null): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = hex ?? FALLBACK_HEX;
  ctx.fillRect(0, 0, 2, 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 3D simplex noise (Ashima / webgl-noise, MIT)
const DISSOLVE_PARS = /* glsl */ `
#include <map_pars_fragment>
uniform sampler2D uPrevMap;
uniform float uProgress;

vec3 glzMod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 glzMod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 glzPermute(vec4 x) { return glzMod289(((x * 34.0) + 1.0) * x); }
vec4 glzTaylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float glzSnoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;

  i = glzMod289(i);
  vec4 p = glzPermute(glzPermute(glzPermute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));

  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;

  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  vec4 norm = glzTaylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;

  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

// 周方向はノイズ空間上の円に写像し、UV の継ぎ目 (u=0/1) で模様が割れないようにする
const DISSOLVE_MAP_FRAGMENT = /* glsl */ `
#ifdef USE_MAP
  vec4 glzNew = texture2D( map, vMapUv );
  vec4 glzOld = texture2D( uPrevMap, vMapUv );
  float glzTheta = vMapUv.x * 6.2831853;
  vec3 glzP = vec3( cos( glzTheta ) * 1.6, sin( glzTheta ) * 1.6, vMapUv.y * 5.0 );
  float glzN = glzSnoise( glzP ) * 0.5 + 0.5;
  glzN = ( glzN + 0.4 * ( glzSnoise( glzP * 3.7 ) * 0.5 + 0.5 ) ) / 1.4;
  float glzEdge = 0.16;
  float glzTh = mix( -glzEdge, 1.0 + glzEdge, uProgress );
  float glzMask = smoothstep( glzTh - glzEdge, glzTh + glzEdge, glzN );
  vec4 sampledDiffuseColor = mix( glzNew, glzOld, glzMask );
  float glzGlow = 1.0 - abs( glzMask * 2.0 - 1.0 );
  sampledDiffuseColor.rgb += glzGlow * 0.15;
  diffuseColor *= sampledDiffuseColor;
#endif
`;

type GlazeUniforms = {
  uPrevMap: { value: THREE.Texture | null };
  uProgress: { value: number };
};

type GlazeTransition = {
  map: THREE.Texture | null;
  uniforms: GlazeUniforms;
};

// 釉薬の変更を検知してテクスチャを読み込み、ディゾルブの進行を駆動する。
// dissolveKey が変わったときは単色同士でもディゾルブする
function useGlazeTransition(
  texturePath: string | null,
  hex: string | null,
  dissolveKey: string
): GlazeTransition {
  const uniforms = useMemo<GlazeUniforms>(
    () => ({
      uPrevMap: { value: null },
      uProgress: { value: 1 },
    }),
    []
  );
  const [map, setMap] = useState<THREE.Texture | null>(null);
  const mapRef = useRef<THREE.Texture | null>(null);
  const firstRef = useRef(true);
  const rawProgressRef = useRef(1);
  const hexRef = useRef(hex);
  hexRef.current = hex;

  // ディゾルブはテクスチャの切り替え時と dissolveKey の変化時のみ。
  // 同じ dissolveKey のまま hex が変わる場合（スライダー編集中）は
  // 下の効果でその場再描画する（リアルタイム反映）
  useEffect(() => {
    let cancelled = false;

    const apply = (tex: THREE.Texture) => {
      if (cancelled) {
        tex.dispose();
        return;
      }
      const prev = mapRef.current;
      mapRef.current = tex;
      setMap(tex);
      if (firstRef.current) {
        firstRef.current = false;
        return;
      }
      uniforms.uPrevMap.value?.dispose();
      uniforms.uPrevMap.value = prev;
      rawProgressRef.current = 0;
      uniforms.uProgress.value = 0;
    };

    if (texturePath) {
      new THREE.TextureLoader().load(texturePath, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        apply(t);
      });
    } else {
      apply(makeColorTexture(hexRef.current));
    }

    return () => {
      cancelled = true;
    };
  }, [texturePath, dissolveKey, uniforms]);

  useEffect(() => {
    if (texturePath) return;
    const tex = mapRef.current as THREE.CanvasTexture | null;
    if (!tex?.isCanvasTexture) return;
    const canvas = tex.image as HTMLCanvasElement;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = hex ?? FALLBACK_HEX;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    tex.needsUpdate = true;
  }, [hex, texturePath]);

  useEffect(
    () => () => {
      mapRef.current?.dispose();
      uniforms.uPrevMap.value?.dispose();
    },
    [uniforms]
  );

  useFrame((_, delta) => {
    if (rawProgressRef.current >= 1) return;
    const t = Math.min(1, rawProgressRef.current + delta / DISSOLVE_DURATION);
    rawProgressRef.current = t;
    uniforms.uProgress.value = t * t * (3 - 2 * t);
  });

  return { map, uniforms };
}

type MaterialProps = {
  transition: GlazeTransition;
  hex: string | null;
  gloss: number;
  tone: number;
  /** フラットシェーディング（ローポリ表示用） */
  flat: boolean;
};

function GlazeMaterial({ transition, hex, gloss, tone, flat }: MaterialProps) {
  const { map, uniforms } = transition;
  const params = { ...materialParams(gloss, tone), flatShading: flat };

  const onBeforeCompile = useMemo(
    () => (shader: THREE.WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uPrevMap = uniforms.uPrevMap;
      shader.uniforms.uProgress = uniforms.uProgress;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <map_pars_fragment>", DISSOLVE_PARS)
        .replace("#include <map_fragment>", DISSOLVE_MAP_FRAGMENT);
    },
    [uniforms]
  );

  // テクスチャ読み込み前は従来どおり単色マテリアルで表示
  if (!map) {
    const base = new THREE.Color(hex ?? FALLBACK_HEX);
    base.multiply(params.color);
    return (
      <meshPhysicalMaterial key={`plain-${flat}`} {...params} color={base} />
    );
  }

  return (
    <meshPhysicalMaterial
      key={`dissolve-${flat}`}
      map={map}
      {...params}
      onBeforeCompile={onBeforeCompile}
      customProgramCacheKey={() => "glaze-dissolve"}
    />
  );
}

function Vessel({
  shape,
  custom,
  glaze,
  zoom,
  lowPoly,
}: {
  shape: VesselShape;
  custom?: CustomVessel | null;
  glaze: GlazeProps;
  zoom: number;
  lowPoly: boolean;
}) {
  const spec = useMemo(() => resolveVesselSpec(shape, custom), [shape, custom]);

  // GLB の形 (埴輪・バッグ・花・猫): 正規化済みのジオメトリをキャッシュから取り、
  // この mesh 用に複製して使う (キャッシュ本体は dispose しない)
  const modelKey = isModelShape(shape) ? shape : null;
  const [modelGeometry, setModelGeometry] = useState<THREE.BufferGeometry | null>(() =>
    modelKey ? getVesselModel(modelKey) : null
  );
  useEffect(() => {
    if (!modelKey) {
      setModelGeometry(null);
      return;
    }
    let cancelled = false;
    loadVesselModel(modelKey)
      .then((g) => {
        if (!cancelled) setModelGeometry(g);
      })
      .catch((e) => console.error("vessel model load failed", e));
    return () => {
      cancelled = true;
    };
  }, [modelKey]);
  const modelClone = useMemo(() => modelGeometry?.clone() ?? null, [modelGeometry]);
  useEffect(() => () => modelClone?.dispose(), [modelClone]);

  const points = useMemo(() => {
    if (spec.profile.length === 0) return [];
    const v = spec.profile.map(([x, y]) => new THREE.Vector2(x, y));
    if (lowPoly) {
      // 折れ線プロファイルもスプラインに通して点数を間引く
      return new THREE.SplineCurve(v).getPoints(
        shape === "custom" ? CUSTOM_LOW_POLY_PROFILE : LOW_POLY_PROFILE
      );
    }
    return spec.smooth ? new THREE.SplineCurve(v).getPoints(48) : v;
  }, [spec, lowPoly, shape]);

  const radial = lowPoly
    ? shape === "custom"
      ? CUSTOM_LOW_POLY_RADIAL
      : LOW_POLY_RADIAL
    : 64;
  // 付属パーツ（取っ手・高台・蓋など）の分割数
  const seg = lowPoly
    ? { tube: 4, ring: 7, cyl: 7, sphW: 7, sphH: 4 }
    : { tube: 16, ring: 40, cyl: 48, sphW: 32, sphH: 16 };

  const transition = useGlazeTransition(
    glaze.texturePath,
    glaze.hex,
    glaze.dissolveKey
  );
  const mat = {
    transition,
    hex: glaze.hex,
    gloss: glaze.gloss,
    tone: glaze.tone,
    flat: lowPoly,
  };

  if (modelKey) {
    if (!modelClone) return null;
    return (
      <group
        scale={spec.scale * zoom}
        position={[0, (-spec.height * spec.scale * zoom) / 2, 0]}
      >
        <mesh geometry={modelClone}>
          <GlazeMaterial {...mat} />
        </mesh>
      </group>
    );
  }

  return (
    <group
      scale={spec.scale * zoom}
      position={[0, (-spec.height * spec.scale * zoom) / 2, 0]}
    >
      <mesh>
        <latheGeometry args={[points, radial]} />
        <GlazeMaterial {...mat} />
      </mesh>

      {shape === "mug" && (
        <mesh position={[0.78, 0.78, 0]}>
          <torusGeometry args={[0.34, 0.075, seg.tube, seg.ring]} />
          <GlazeMaterial {...mat} />
        </mesh>
      )}

      {shape === "plate" && (
        <mesh position={[0, 0.14, 0]}>
          <cylinderGeometry args={[0.5, 0.52, 0.28, seg.cyl, 1, true]} />
          <GlazeMaterial {...mat} />
        </mesh>
      )}

      {shape === "bowl" && (
        <mesh position={[0, 0.05, 0]}>
          <cylinderGeometry args={[0.32, 0.34, 0.12, seg.cyl, 1, true]} />
          <GlazeMaterial {...mat} />
        </mesh>
      )}

      {shape === "teapot" && (
        <>
          {/* 蓋受け: 口 (半径 0.5) の内側を深く下げて、蓋の周りに細い溝を作る
              (深度画像に合わせ目を出すため)。分割数は胴と同じにして口の縁とつなげる */}
          <mesh>
            <latheGeometry args={[TEAPOT_GALLERY_POINTS, radial]} />
            <GlazeMaterial {...mat} />
          </mesh>
          {/* 蓋 */}
          <mesh position={[0, 1.3, 0]} scale={[1, 0.35, 1]}>
            <sphereGeometry args={[0.45, seg.sphW, seg.sphH]} />
            <GlazeMaterial {...mat} />
          </mesh>
          {/* つまみ */}
          <mesh position={[0, 1.52, 0]}>
            <sphereGeometry args={[0.1, lowPoly ? 5 : 16, lowPoly ? 3 : 12]} />
            <GlazeMaterial {...mat} />
          </mesh>
          {/* 注ぎ口 */}
          <mesh position={[1.05, 0.85, 0]} rotation={[0, 0, -0.9]}>
            <cylinderGeometry args={[0.07, 0.15, 0.75, lowPoly ? 5 : 20]} />
            <GlazeMaterial {...mat} />
          </mesh>
          {/* 持ち手 */}
          <mesh position={[-1.05, 0.75, 0]} rotation={[0, 0, 0.2]}>
            <torusGeometry args={[0.32, 0.06, seg.tube, lowPoly ? 6 : 36]} />
            <GlazeMaterial {...mat} />
          </mesh>
        </>
      )}
    </group>
  );
}

// ? の形 (かたちの一覧で、一筆書きの入口のマスに出す)。ほかの器と同じローポリ・フラットシェーディング
const QUESTION_HEIGHT = 2.2;
const QUESTION_RADIUS = 0.2;
const QUESTION_PATH: [number, number][] = [
  [0, 0.66],
  [0, 0.98],
  [0.36, 1.3],
  [0.5, 1.62],
  [0.32, 1.96],
  [0, 2.06],
  [-0.32, 1.95],
  [-0.48, 1.64],
];
const QUESTION_DOT_Y = 0.2;

function QuestionMark({
  hex,
  gloss,
  tone,
  zoom,
}: {
  hex: string | null;
  gloss: number;
  tone: number;
  zoom: number;
}) {
  const tube = useMemo(
    () =>
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(QUESTION_PATH.map(([x, y]) => new THREE.Vector3(x, y, 0))),
        12,
        QUESTION_RADIUS,
        6
      ),
    []
  );
  const material = useMemo(() => {
    const params = materialParams(gloss, tone);
    const color = new THREE.Color(hex ?? FALLBACK_HEX).multiply(params.color);
    return new THREE.MeshPhysicalMaterial({ ...params, color, flatShading: true });
  }, [hex, gloss, tone]);
  useEffect(() => () => tube.dispose(), [tube]);
  useEffect(() => () => material.dispose(), [material]);

  const [sx, sy] = QUESTION_PATH[0];
  const [ex, ey] = QUESTION_PATH[QUESTION_PATH.length - 1];
  return (
    <group scale={zoom} position={[0, (-QUESTION_HEIGHT * zoom) / 2, 0]}>
      <mesh geometry={tube} material={material} />
      {/* 線の両端をふさぐ玉と、下の点 */}
      <mesh position={[sx, sy, 0]} material={material}>
        <sphereGeometry args={[QUESTION_RADIUS, 6, 4]} />
      </mesh>
      <mesh position={[ex, ey, 0]} material={material}>
        <sphereGeometry args={[QUESTION_RADIUS, 6, 4]} />
      </mesh>
      <mesh position={[0, QUESTION_DOT_Y, 0]} material={material}>
        <sphereGeometry args={[QUESTION_RADIUS * 1.25, 6, 4]} />
      </mesh>
    </group>
  );
}

/** GLTF のシーンが持つ GPU リソースを全部解放する (長時間稼働対策) */
function disposeObject(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture) v.dispose();
      }
      m.dispose();
    }
  });
}

/**
 * 焼き上がった器 (3D API の GLB、data URL)。
 * 読み込んだら手続き生成の器と同じ高さ・同じ底の位置になるように正規化して置く。
 * GLB は y が上で返ってくる (docs/api/serverless_api_3d.md)
 */
function GlbModel({
  url,
  height,
  bottomY,
}: {
  url: string;
  /** 表示したい高さ (手続き生成の器と揃える) */
  height: number;
  bottomY: number;
}) {
  const [scene, setScene] = useState<THREE.Group | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loaded: THREE.Group | null = null;
    new GLTFLoader()
      .loadAsync(url)
      .then((gltf) => {
        if (cancelled) {
          disposeObject(gltf.scene);
          return;
        }
        const root = gltf.scene;
        // 底を原点に、高さを 1 に正規化してから表示サイズに合わせる
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const s = 1 / Math.max(size.y, 1e-6);
        root.scale.setScalar(s);
        root.position.set(-center.x * s, -box.min.y * s, -center.z * s);
        const holder = new THREE.Group();
        holder.add(root);
        loaded = holder;
        setScene(holder);
      })
      .catch((e) => {
        console.error("GLB load failed", e);
      });
    return () => {
      cancelled = true;
      if (loaded) disposeObject(loaded);
      setScene(null);
    };
  }, [url]);

  if (!scene) return null;
  return <primitive object={scene} scale={height} position={[0, bottomY, 0]} />;
}

export type ProgressPoints = { stage: PointsStage; res?: number; points: Points3D };

// 粒の大きさ (器の高さ 2 のときの値)。粗い形は大きく、細かい・色付きは小さく
const POINT_SIZE: Record<PointsStage, number> = {
  coarse_shape: 0.11,
  fine_shape: 0.055,
  color_points: 0.045,
};

/**
 * 3D API の途中経過の粒 (docs/api/serverless_api_progress.md 3)。
 * 粗い形 → 細かい形 → 色付きの順に置き換わる。色の無い粒は釉薬の色で描く
 */
function PointCloud({
  data,
  height,
  bottomY,
  hex,
}: {
  data: ProgressPoints;
  height: number;
  bottomY: number;
  hex: string | null;
}) {
  const built = useMemo(() => {
    const c = new THREE.Color(hex ?? FALLBACK_HEX);
    const { position, color } = pointsToBuffers(data.points, 1, [c.r, c.g, c.b]);
    // 高さを器に揃え、底を bottomY に置く
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 1; i < position.length; i += 3) {
      if (position[i] < minY) minY = position[i];
      if (position[i] > maxY) maxY = position[i];
    }
    const scale = height / Math.max(maxY - minY, 1e-6);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(color, 3));
    const material = new THREE.PointsMaterial({
      size: (POINT_SIZE[data.stage] * height) / 2,
      vertexColors: true,
      sizeAttenuation: true,
    });
    return { geometry, material, scale, y: bottomY - minY * scale };
  }, [data, height, bottomY, hex]);

  useEffect(
    () => () => {
      built.geometry.dispose();
      built.material.dispose();
    },
    [built]
  );

  return (
    <points
      geometry={built.geometry}
      material={built.material}
      scale={built.scale}
      position={[0, built.y, 0]}
    />
  );
}

/**
 * 深度画像と同じ構図 (lib/depth.ts)。yaw / pitch は度、zoom は器の大きさ (枠に対する倍率)。
 * 深度画像は器を yaw だけ回して撮るが、ここでは器を回さずカメラを逆向きに回して同じ見え方にする
 */
export type VesselPose = { yaw: number; pitch: number; zoom: number };

const POSE_DURATION = 0.9; // 秒。今の向きから構図に着くまで

/**
 * pose の指定中は、カメラの向きと器の大きさを構図に合わせて動かし、着いたらそのまま止める。
 * 中身 (器と影) をまとめて拡大縮小するので、器の zoom (baseZoom) は変えずに済む。
 * pose を外すと大きさだけ元に戻す (向きは OrbitControls の自動回転が続きから回す)
 */
function PoseRig({
  pose,
  baseZoom,
  onPosed,
  children,
}: {
  pose: VesselPose | null;
  baseZoom: number;
  onPosed?: () => void;
  children: React.ReactNode;
}) {
  const group = useRef<THREE.Group>(null);
  const anim = useRef<{
    t: number;
    theta0: number;
    phi0: number;
    scale0: number;
    notified: boolean;
  } | null>(null);
  const onPosedRef = useRef(onPosed);
  onPosedRef.current = onPosed;
  const spherical = useMemo(() => new THREE.Spherical(), []);

  // OrbitControls の update (優先度 -1) の後に動くので、ここで置いた位置がそのまま描かれる
  useFrame(({ camera }, delta) => {
    const g = group.current;
    if (!g) return;
    if (!pose) {
      anim.current = null;
      if (g.scale.x !== 1) {
        const s = THREE.MathUtils.damp(g.scale.x, 1, 6, delta);
        g.scale.setScalar(Math.abs(s - 1) < 1e-3 ? 1 : s);
      }
      return;
    }

    spherical.setFromVector3(camera.position);
    let a = anim.current;
    if (!a) {
      a = anim.current = {
        t: 0,
        theta0: spherical.theta,
        phi0: spherical.phi,
        scale0: g.scale.x,
        notified: false,
      };
    }
    // 近い側へ回す (最大で半周)
    const turn = THREE.MathUtils.euclideanModulo(
      (-pose.yaw * Math.PI) / 180 - a.theta0 + Math.PI,
      Math.PI * 2
    ) - Math.PI;
    a.t = Math.min(1, a.t + delta / POSE_DURATION);
    const e = a.t * a.t * (3 - 2 * a.t);
    spherical.theta = a.theta0 + turn * e;
    spherical.phi = THREE.MathUtils.lerp(a.phi0, Math.PI / 2 - (pose.pitch * Math.PI) / 180, e);
    camera.position.setFromSpherical(spherical);
    camera.lookAt(0, 0, 0);
    g.scale.setScalar(THREE.MathUtils.lerp(a.scale0, pose.zoom / baseZoom, e));

    if (a.t >= 1 && !a.notified) {
      a.notified = true;
      onPosedRef.current?.();
    }
  });

  return <group ref={group}>{children}</group>;
}

export type VesselCanvasProps = {
  shape: VesselShape;
  custom?: CustomVessel | null;
  texturePath: string | null;
  hex: string | null;
  /** 変化したときに単色同士でもディゾルブする。未指定なら hex 変化はその場再描画 */
  dissolveKey?: string;
  gloss?: number;
  tone?: number;
  autoRotate?: boolean;
  /** 自動回転の速さ。負の値で逆回転 */
  autoRotateSpeed?: number;
  /** 器の表示倍率 */
  zoom?: number;
  /** 焼成前の粗いプレビュー。分割数を落としたローポリのモデルで表示する */
  lowPoly?: boolean;
  /** 焼き上がった器の GLB (data URL)。指定時は手続き生成の器の代わりに表示する */
  glb?: string | null;
  /** 焼成中の途中経過の粒。glb が無いときに手続き生成の器の代わりに表示する */
  points?: ProgressPoints | null;
  /** 深度画像と同じ構図。指定中は自動回転と手での回転を止め、この構図へ動かして止める */
  pose?: VesselPose | null;
  /** pose の構図に着いたとき (pose を指定するたびに 1 回) */
  onPosed?: () => void;
  /**
   * 止め絵 (感覚でつくるの候補サムネイルなど)。変化があったときだけ描き直し、
   * 回転・手での操作・床の影は付けない
   */
  still?: boolean;
  /** 止め絵の向き (度)。深度画像の撮影角度 (lib/depth.ts) と同じ向きの yaw。still のときだけ使う */
  stillYaw?: number;
  /** 回りはじめの向き (度)。stillYaw と同じ向きの yaw。still でないとき、最初のカメラ位置にだけ使う */
  startYaw?: number;
  /** 床の影を付けるか (既定 true)。かたちの一覧のように小さく数多く並べるときは false */
  shadow?: boolean;
  /** 器の代わりに出す記号。"question" は ? (かたちの一覧の一筆書きの入口) */
  glyph?: "question";
};

export default function VesselCanvas({
  shape,
  custom = null,
  texturePath,
  hex,
  dissolveKey = "",
  gloss = 70,
  tone = 60,
  autoRotate = true,
  autoRotateSpeed = 1.6,
  zoom = 1,
  lowPoly = false,
  glb = null,
  points = null,
  pose = null,
  onPosed,
  still = false,
  stillYaw = 0,
  startYaw = 0,
  shadow = true,
  glyph,
}: VesselCanvasProps) {
  // 止め絵はカメラを回せないので、最初から stillYaw の向きに置く (PoseRig と同じく器ではなくカメラを逆に回す)
  // 回る器は startYaw の向きから回りはじめる
  const theta = (-(still ? stillYaw : startYaw) * Math.PI) / 180;
  const cameraPosition: [number, number, number] = [
    4.6 * Math.sin(theta),
    0.7,
    4.6 * Math.cos(theta),
  ];
  const spec = resolveVesselSpec(shape, custom);
  const vesselHeight = spec.height * spec.scale * zoom;
  const bottomY = -vesselHeight / 2 - 0.02;
  return (
    <Canvas
      className="vessel-canvas"
      style={CANVAS_STYLE}
      dpr={[1, 2]}
      frameloop={still ? "demand" : "always"}
      camera={{ position: cameraPosition, fov: CANVAS_FOV }}
      gl={{ alpha: true, antialias: true }}
    >
      <ambientLight intensity={0.9} />
      <directionalLight position={[3, 5, 2]} intensity={2.2} />
      <directionalLight position={[-3, 2, -3]} intensity={0.6} />
      <PoseRig pose={pose} baseZoom={zoom} onPosed={onPosed}>
        {glyph === "question" ? (
          <QuestionMark hex={hex} gloss={gloss} tone={tone} zoom={zoom} />
        ) : glb ? (
          <GlbModel url={glb} height={vesselHeight} bottomY={bottomY + 0.02} />
        ) : points ? (
          <PointCloud data={points} height={vesselHeight} bottomY={bottomY + 0.02} hex={hex} />
        ) : (
          <Vessel
            shape={shape}
            custom={custom}
            glaze={{ texturePath, hex, dissolveKey, gloss, tone }}
            zoom={zoom}
            lowPoly={lowPoly}
          />
        )}
        {!still && shadow && (
          <ContactShadows
            position={[0, bottomY, 0]}
            opacity={0.35}
            scale={6}
            blur={2.4}
            far={2}
          />
        )}
      </PoseRig>
      {!still && (
        <OrbitControls
          enablePan={false}
          enableZoom={false}
          enableRotate={!pose}
          autoRotate={autoRotate && !pose}
          autoRotateSpeed={autoRotateSpeed}
          minPolarAngle={Math.PI / 4}
          maxPolarAngle={(Math.PI * 3) / 4}
        />
      )}
    </Canvas>
  );
}
