export type ShapeKey =
  | "vase"
  | "mug"
  | "plate"
  | "teapot"
  | "yunomi"
  | "bowl";

export type ShapeOption = {
  key: ShapeKey | "random";
  name: string;
};

export const SHAPE_OPTIONS: ShapeOption[] = [
  { key: "vase", name: "花瓶" },
  { key: "mug", name: "マグカップ" },
  { key: "plate", name: "高台皿" },
  { key: "teapot", name: "急須" },
  { key: "yunomi", name: "湯呑" },
  { key: "bowl", name: "鉢" },
  { key: "random", name: "おまかせ" },
];

export const CONCRETE_SHAPES: ShapeKey[] = [
  "vase",
  "mug",
  "plate",
  "teapot",
  "yunomi",
  "bowl",
];

// 回転体では作れない形 (Tripo で生成した GLB、public/models/<key>.glb)。
// 生成は scripts/tripo-generate.mjs。読み込みと正規化は lib/vessel-models.ts
export type ModelShapeKey = "haniwa" | "handbag" | "flower" | "cat";

export type ModelShape = {
  url: string;
  /** 表示したい高さ (回転体のプロファイルと同じ単位)。GLB はこの高さに正規化して置く */
  height: number;
  scale: number;
  /** GLB が public/models に入っていて選べるか。生成したら true にする */
  ready: boolean;
};

export const MODEL_SHAPES: Record<ModelShapeKey, ModelShape> = {
  haniwa: { url: "/models/haniwa.glb", height: 2.3, scale: 1.0, ready: true },
  handbag: { url: "/models/handbag.glb", height: 1.9, scale: 1.0, ready: true },
  flower: { url: "/models/flower.glb", height: 1.8, scale: 1.0, ready: true },
  cat: { url: "/models/cat.glb", height: 2.0, scale: 1.0, ready: true },
};

export function isModelShape(shape: VesselShape): shape is ModelShapeKey {
  return shape in MODEL_SHAPES;
}

// 回転体の断面プロファイル（x = 半径, y = 高さ）。smooth はスプライン補間の有無。
// model がある形はプロファイルを持たず (空配列)、GLB のメッシュをそのまま使う
export type VesselSpec = {
  profile: [number, number][];
  smooth: boolean;
  height: number; // プロファイル全体の高さ（センタリング用）
  scale: number; // 形ごとの見た目サイズ調整
  model?: ModelShape;
};

// 一筆描きから生成した回転体プロファイル（正規化済み）
export type CustomVessel = {
  profile: [number, number][];
  height: number;
};

export type VesselShape = ShapeKey | ModelShapeKey | "custom";

export function resolveVesselSpec(
  shape: VesselShape,
  custom?: CustomVessel | null
): VesselSpec {
  if (isModelShape(shape)) {
    const model = MODEL_SHAPES[shape];
    return { profile: [], smooth: false, height: model.height, scale: model.scale, model };
  }
  if (shape === "custom") {
    if (custom) {
      return {
        profile: custom.profile,
        smooth: true,
        height: custom.height,
        scale: 1,
      };
    }
    return VESSEL_SPECS.vase;
  }
  return VESSEL_SPECS[shape];
}

export const VESSEL_SPECS: Record<ShapeKey, VesselSpec> = {
  vase: {
    profile: [
      [0, 0],
      [0.5, 0],
      [0.78, 0.12],
      [0.95, 0.5],
      [0.97, 0.85],
      [0.85, 1.2],
      [0.55, 1.5],
      [0.4, 1.65],
      [0.36, 1.95],
      [0.37, 2.15],
      [0.44, 2.3],
    ],
    smooth: true,
    height: 2.3,
    scale: 1.0,
  },
  mug: {
    profile: [
      [0, 0],
      [0.62, 0],
      [0.7, 0.08],
      [0.72, 0.2],
      [0.74, 1.5],
    ],
    smooth: false,
    height: 1.5,
    scale: 1.05,
  },
  plate: {
    profile: [
      [0, 0.28],
      [0.55, 0.32],
      [1.0, 0.42],
      [1.3, 0.58],
      [1.4, 0.66],
    ],
    smooth: true,
    height: 0.66,
    scale: 0.95,
  },
  teapot: {
    profile: [
      [0, 0],
      [0.55, 0.02],
      [0.85, 0.25],
      [1.0, 0.6],
      [0.95, 0.95],
      [0.7, 1.2],
      // 口。蓋 (半径 0.45) の周りに溝が見えるよう、蓋より少し広くしている
      [0.5, 1.275],
    ],
    smooth: true,
    height: 1.45,
    scale: 1.0,
  },
  yunomi: {
    profile: [
      [0, 0],
      [0.5, 0],
      [0.56, 0.06],
      [0.66, 1.22],
      [0.7, 1.3],
    ],
    smooth: false,
    height: 1.3,
    scale: 1.2,
  },
  bowl: {
    profile: [
      [0, 0.1],
      [0.32, 0.12],
      [0.55, 0.25],
      [0.92, 0.55],
      [1.12, 0.88],
      [1.16, 1.0],
    ],
    smooth: true,
    height: 1.0,
    scale: 1.1,
  },
};

export function nameToShape(name: string): ShapeKey | "random" {
  const found = SHAPE_OPTIONS.find((s) => s.name === name);
  return found ? found.key : "vase";
}

export function shapeToName(key: ShapeKey): string {
  const found = SHAPE_OPTIONS.find((s) => s.key === key);
  return found ? found.name : "花瓶";
}
