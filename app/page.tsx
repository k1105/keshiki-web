"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CaptureDebugger from "@/components/CaptureDebugger";
import CloseButton from "@/components/CloseButton";
import ColorWheel from "@/components/ColorWheel";
import FiringPanel from "@/components/FiringPanel";
import type { FiringProgress } from "@/lib/firing-run";
import GlazePicker, { glazeComboLabel } from "@/components/GlazePicker";
import ProfileSketcher from "@/components/ProfileSketcher";
import VesselCanvas from "@/components/VesselCanvas";
import { findClosestColor, type GlazeColor } from "@/lib/colors";
import { captureZoom, defaultCaptureAngle, type CaptureAngle } from "@/lib/depth";
import {
  findGlazeRecipes,
  loadGlazeIndex,
  representativeGlazeColor,
  type GlazeConditions,
  type GlazeIndex,
} from "@/lib/glaze-index";
import { NO_WORKERS } from "@/lib/endpoint-health";
import { findFirableRecipe } from "@/lib/recipe-check";
import { firingCapabilities } from "@/lib/firing-capabilities";
import { STRINGS, type Lang } from "@/lib/i18n";
import {
  buildTextSearchInput,
  mockTextSearch,
  textSearch,
  type TextSearchOutput,
} from "@/lib/text_search";
import {
  MODEL_SHAPES,
  type CustomVessel,
  type ModelShapeKey,
  type ShapeKey,
  type VesselShape,
} from "@/lib/vessels";

// 釉薬プレビューの色の濃さと光沢
const GLAZE_TONE = 60;
const DEFAULT_GLOSS = 70;

// 焼成前のプレビューは器を小さめに置き、焼き上がりで大きく見せる
const PREVIEW_ZOOM = 0.64;
// FIRE を押してから、構図に着いた知らせ (VesselCanvas onPosed、約 0.9 秒) を待つ上限
const POSE_TIMEOUT_MS = 2500;
const ROTATE_SPEED = 1.6;

// 焼成温度の既定 (レシピは DB から選ばれるので、API に送る以外では使わない)
const DEFAULT_TEMP = 1230;

// 素地・焼成雰囲気は選ばない (2026-11-12)。釉薬の索引は条件で絞り込まずに引く
const NO_CONDITIONS: GlazeConditions = {};
// 感覚でつくる: 自由探索で受け取る候補の数 (器のビューの右に縦に並べる)
const MOOD_CANDIDATES = 4;
// 感覚でつくる: 入力が止まってから自由探索を投げるまでの待ち時間
const MOOD_DEBOUNCE_MS = 1000;
// 感覚でつくる: 候補サムネイルの器の大きさ
const CAND_ZOOM = 0.72;
// 釉薬から選ぶ: 焼成できるかの確認がこれより長引いたときだけ「確認中」を出す (毎回は出さない)
const GLAZE_CHECK_HINT_MS = 2500;
// かたちの一覧: マスの中の器の大きさと色 (素焼きの色)
const THUMB_ZOOM = 0.72;
// かたちの一覧の器が回りはじめる向き (度)。正面から回転方向に 225° 進んだところから始める
const THUMB_START_YAW = 225;
const THUMB_HEX = "#ecdcc4";

type CellKey =
  "vase" | "haniwa" | "plate" | "handbag" | "teapot" | "flower" | "mug" | "cat" | "surprise";

// 形の 9 マス。shape の無いマスは 3D モデル未対応のため選択できない。
// 埴輪・バッグ・花・猫は Tripo で生成した GLB (lib/vessels.ts MODEL_SHAPES)。GLB が無い間は選べない。
// surprise は一筆描き (Wheel) の入口
const modelCell = (key: ModelShapeKey) => ({
  key,
  shape: MODEL_SHAPES[key].ready ? key : undefined,
});
const FORM_CELLS: { key: CellKey; shape?: ShapeKey | ModelShapeKey }[] = [
  { key: "vase", shape: "vase" },
  modelCell("haniwa"),
  { key: "plate", shape: "plate" },
  modelCell("handbag"),
  { key: "teapot", shape: "teapot" },
  modelCell("flower"),
  { key: "mug", shape: "mug" },
  modelCell("cat"),
  { key: "surprise" },
];

type Mode = "visual" | "style" | "mood";
const MODES: Mode[] = ["visual", "style", "mood"];
type View = "title" | "main";

// ロゴは文字 (Bodoni URW Medium)
const LOGO_TEXT = "Glazescape Project";
// タイトル画面: 文字が現れる順番 (0 が最初)。7 は文字数 18 と互いに素なので、全文字がばらばらの順に 1 回ずつ並ぶ
const TITLE_CHARS = LOGO_TEXT.split("");
const TITLE_ORDER = TITLE_CHARS.map((_, i) => (i * 7 + 3) % TITLE_CHARS.length);
const TITLE_START_S = 0.3;
const TITLE_STAGGER_S = 0.09;

function RotateIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg className={`rotate-icon is-${dir}`} viewBox="0 0 40 30" aria-hidden="true">
      <path d="M33 9C21 5 4 8 4 16c0 7 17 10 32 6" />
      <path d="M25 3l9 6-10 4" />
    </svg>
  );
}

export default function Home() {
  // 言語は日本語で固定 (En は選べない、docs/1115_web.pdf)
  const [lang] = useState<Lang>("ja");
  const t = STRINGS[lang];
  const [view, setView] = useState<View>("title");
  const [about, setAbout] = useState(false);

  const [step, setStep] = useState(1);

  // Step 1: かたちだけを選ぶ (素地・焼成雰囲気は選ばず、選ばれたレシピのものを結果に表示する)。
  // かたちは中央のパネル (9 マス) で選ぶ。マスを押しただけでは選択 (ハイライト) で、
  // NEXT を押してはじめて決定になり Step 2 に進む (選ぶまで NEXT は押せない)。
  // 一筆描きはモーダルで描く
  const [shapeChosen, setShapeChosen] = useState(false);
  const [sketchOpen, setSketchOpen] = useState(false);

  const [shape, setShape] = useState<VesselShape>("vase");
  const [selectedCell, setSelectedCell] = useState<CellKey>("vase");
  const [customVessel, setCustomVessel] = useState<CustomVessel | null>(null);
  const [glaze, setGlaze] = useState<GlazeColor | null>(() => findClosestColor("#2f6d5f"));

  // Step 2: 3 方式のどれを開いているか。最初から「見た目」が開いている。
  // 釉薬から選ぶ / 感覚でつくる は順番に選ぶ項目ではなく、同じ釉薬を別の選び方で決めるための入口
  const [mode, setMode] = useState<Mode | null>("visual");
  // 外観を選ぶ は色だけで選ぶ (表面・透明度・質感の選択肢は外した、2026-11-12)
  // 釉薬から選ぶ: 気になる釉薬 (glazePicks) はモーダルで自由に選び、
  // それを含む実在の組み合わせの候補から 1 つ確定したものが glazeCombo。
  // 焼成に使うのは常に glazeCombo (= データベースに実在する組み合わせ)
  const [glazePicks, setGlazePicks] = useState<string[]>([]);
  const [glazeCombo, setGlazeCombo] = useState<string[] | null>(null);
  const [glazeModal, setGlazeModal] = useState(false);
  const [glazeIndex, setGlazeIndex] = useState<GlazeIndex | null>(null);
  // 確定した組み合わせで焼く実在レシピが API 側の索引にあるかの確認 (lib/recipe-check.ts)。
  // ok になるまで FIRE は押せない。unknown は確かめられなかった (通信失敗・時間切れ) で、再確認を促す。
  // null は確認の対象外 (組み合わせが未確定、または疑似応答)
  const [glazeCheck, setGlazeCheck] = useState<
    | { status: "checking" }
    | { status: "ok"; recipeId: string; temp: number | null }
    | { status: "none" }
    | { status: "unknown" }
    | { status: "unavailable" } // 生成サーバーに worker が 1 台もいない
    | null
  >(null);
  // 組み合わせを決め直すたびに進めて、確認をやり直す (同じ組み合わせを選び直したときも確かめ直す)
  const [glazeCheckKey, setGlazeCheckKey] = useState(0);
  // 感覚でつくる: 文を書くと、入力が止まってから自動で自由探索 (text_search) に投げ、
  // 返ってきた実在レシピの候補 (moodResult) が揃ってはじめて焼成に進める。文を変えたら確定は無効になる。
  // 候補は近い順に並び、最初は 1 件目が選ばれている (moodIndex)
  const [mood, setMood] = useState("");
  const [moodResult, setMoodResult] = useState<TextSearchOutput | null>(null);
  const [moodIndex, setMoodIndex] = useState(0);
  const [moodStatus, setMoodStatus] = useState<"idle" | "loading" | "error" | "unavailable">("idle");
  const [moodError, setMoodError] = useState<string | null>(null);
  const moodAbort = useRef<AbortController | null>(null);
  // かな漢字変換の途中 (未確定の文) では探索を投げない
  const [moodComposing, setMoodComposing] = useState(false);

  // 焼成: FIRE を押すたびに fireKey を進めて Step 3 で生成を走らせる
  const [fireKey, setFireKey] = useState(0);
  // 焼成の進捗 (温度・途中の絵・粒・GLB)。焼き上がった器は progress.glb を VesselCanvas で表示する
  const [firingProgress, setFiringProgress] = useState<FiringProgress | null>(null);
  const [firing, setFiring] = useState(false);
  const [rotateDir, setRotateDir] = useState(1);

  // 深度画像を撮る角度。既定は形ごと (lib/depth.ts defaultCaptureAngle)。
  // ?debug=capture で開くデバッガーで変えた値 (null でなければ) がそれを上書きする
  const [captureOverride, setCaptureOverride] = useState<CaptureAngle | null>(null);
  const captureAngle = captureOverride ?? defaultCaptureAngle(shape);
  const [captureDebug, setCaptureDebug] = useState(false);
  useEffect(() => {
    setCaptureDebug(new URLSearchParams(window.location.search).get("debug") === "capture");
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // 釉薬から選ぶを開いたら索引を読み、実在する組み合わせを候補に出せるようにする
  useEffect(() => {
    if (mode !== "style" || glazeIndex) return;
    let cancelled = false;
    loadGlazeIndex()
      .then((idx) => {
        if (!cancelled) setGlazeIndex(idx);
      })
      .catch((e) => console.error("glaze index load failed", e));
    return () => {
      cancelled = true;
    };
  }, [mode, glazeIndex]);

  // 釉薬から選んでいるとき、確定した組み合わせの実データの代表色 (DB のマンセル値由来)。
  // 無ければ色相環で選んだ色のまま
  const styleHex = useMemo(
    () =>
      glazeIndex && glazeCombo
        ? representativeGlazeColor(glazeIndex, NO_CONDITIONS, glazeCombo)
        : null,
    [glazeIndex, glazeCombo]
  );

  // 釉薬の組み合わせを確定したら、焼成に使う実在レシピが API 側の索引にあるかを先に確かめる。
  // 無い ID は同じ組み合わせの別のレシピに替える。あると確かめられるまで FIRE は押せない
  // (1 件も無い・確かめられなかった場合も押せない。焼成を待ったあとで失敗させない)
  useEffect(() => {
    if (mode !== "style" || !glazeIndex || !glazeCombo || firingCapabilities().mock) {
      setGlazeCheck(null);
      return;
    }
    const recipes = findGlazeRecipes(glazeIndex, NO_CONDITIONS, glazeCombo);
    if (recipes.length === 0) {
      setGlazeCheck({ status: "none" });
      return;
    }
    const controller = new AbortController();
    setGlazeCheck({ status: "checking" });
    findFirableRecipe(
      recipes.map((r) => r.imageId),
      controller.signal
    ).then((found) => {
      if (controller.signal.aborted) return;
      if (found.status !== "ok") {
        setGlazeCheck(found);
        return;
      }
      // 焼成温度 (索引にあれば) は温度カウンターの目標に使う
      const temp = recipes.find((r) => r.imageId === found.recipeId)?.temp ?? 0;
      setGlazeCheck({ status: "ok", recipeId: found.recipeId, temp: temp > 0 ? temp : null });
    });
    return () => controller.abort();
  }, [mode, glazeIndex, glazeCombo, glazeCheckKey]);

  // 「確認中」は確認が長引いたときだけ出す (すぐ終わる確認で毎回ちらつかせない)
  const glazeChecking = glazeCheck?.status === "checking";
  const [glazeCheckSlow, setGlazeCheckSlow] = useState(false);
  useEffect(() => {
    if (!glazeChecking) {
      setGlazeCheckSlow(false);
      return;
    }
    const timer = setTimeout(() => setGlazeCheckSlow(true), GLAZE_CHECK_HINT_MS);
    return () => clearTimeout(timer);
  }, [glazeChecking]);

  // 一筆書きのパネルは Esc でも閉じる
  useEffect(() => {
    if (!sketchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSketchOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sketchOpen]);

  const pickCell = (cell: (typeof FORM_CELLS)[number]) => {
    if (cell.key === "surprise") {
      setSketchOpen(true);
      return;
    }
    if (!cell.shape) return;
    setSelectedCell(cell.key);
    setShape(cell.shape);
    setShapeChosen(true);
  };

  const pickCustomShape = (v: CustomVessel) => {
    setCustomVessel(v);
    setShape("custom");
    setSelectedCell("surprise");
    setShapeChosen(true);
    setSketchOpen(false);
    // 一筆書きは OK が決定を兼ねる。9 マスには戻らず、そのまま Step 2 へ進む
    setStep(2);
  };

  const toggleGlazePick = (code: string) => {
    setGlazePicks((codes) =>
      codes.includes(code) ? codes.filter((c) => c !== code) : [...codes, code]
    );
  };

  const openGlazeModal = () => {
    setMode("style");
    setGlazeModal(true);
  };

  const confirmGlazeCombo = (codes: string[]) => {
    setGlazeCombo(codes);
    setGlazeCheckKey((k) => k + 1);
    setGlazeModal(false);
  };

  const editMood = (text: string) => {
    setMood(text);
    // 文が変わったら前の確定は捨てる
    if (moodResult || moodStatus !== "idle") {
      moodAbort.current?.abort();
      setMoodResult(null);
      setMoodStatus("idle");
      setMoodError(null);
    }
  };

  const searchMood = useCallback(async (text: string) => {
    moodAbort.current?.abort();
    const controller = new AbortController();
    moodAbort.current = controller;
    setMoodStatus("loading");
    setMoodError(null);
    setMoodResult(null);
    setMoodIndex(0);
    const input = buildTextSearchInput(text, { topK: MOOD_CANDIDATES });
    const caps = firingCapabilities();
    try {
      const out = caps.mock
        ? await mockTextSearch(input, caps.mockSpeed)
        : await textSearch(input, controller.signal);
      if (controller.signal.aborted) return;
      if (out.results.length === 0) throw { error: "empty" };
      setMoodResult(out);
      setMoodStatus("idle");
    } catch (e) {
      if (controller.signal.aborted) return;
      // 生成サーバーに worker が 1 台もいない (lib/endpoint-health.ts)。「見つからなかった」とは別に知らせる
      if (typeof e === "object" && e && (e as { error?: string }).error === NO_WORKERS) {
        setMoodStatus("unavailable");
        return;
      }
      const msg =
        typeof e === "object" && e && "message" in e ? (e as { message?: string }).message : undefined;
      setMoodError(msg ?? null);
      setMoodStatus("error");
    }
  }, []);
  // 入力が止まったら探索する (CONFIRM ボタンは無い)。打ち直すたびに待ち直し、前の探索は editMood が取り消す
  useEffect(() => {
    const text = mood.trim();
    if (!text || moodComposing) return;
    const timer = setTimeout(() => searchMood(text), MOOD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [mood, moodComposing, searchMood]);
  // 画面を離れるときは進行中の探索を取り消す
  useEffect(() => () => moodAbort.current?.abort(), []);
  const moodPick = moodResult?.results[moodIndex] ?? moodResult?.results[0] ?? null;

  // Step 2 の 3 つの選び方 (タブ)。Glaze は開くと同時に釉薬を選ぶモーダルを出す
  const activeMode: Mode = mode ?? "visual";
  const openMode = (m: Mode) => {
    if (m === "style") openGlazeModal();
    else setMode(m);
  };

  // FIRE: まず器を深度画像と同じ構図 (向き・俯角・大きさ) に回し、着いてから焼成を始める。
  // 生成途中の絵と焼き上がりの絵は、その構図のままの器に重なる位置に出る
  const [posing, setPosing] = useState(false);
  const startFiring = () => setPosing(true);
  const beginFiring = useCallback(() => {
    setPosing(false);
    setFiringProgress(null);
    setFiring(true);
    setFireKey((k) => k + 1);
    setStep(3);
  }, []);
  const canPose = view === "main" && !about && step === 2;
  useEffect(() => {
    if (!posing) return;
    // 回している間に Step 2 を離れたら取りやめる
    if (!canPose) {
      setPosing(false);
      return;
    }
    // 構図に着いた知らせが来ないとき (タブが裏にある等) の保険
    const timer = setTimeout(beginFiring, POSE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [posing, canPose, beginFiring]);

  // 釉薬から選ぶ: API 側の索引にあると確かめたレシピがあるときだけ焼ける (疑似応答は確認しないので通す)
  const canFire =
    mode === "visual" ||
    (mode === "style" &&
      glazeCombo !== null &&
      (glazeCheck?.status === "ok" || firingCapabilities().mock)) ||
    (mode === "mood" && moodPick !== null);

  // Step 2 では選択中の釉薬の単色（DB 上の色）を即座に器に載せる (Step 1 はかたちの一覧だけで、器は出さない)。
  // テストピース画像はテクスチャとして使わない。
  // 焼成後 (Step 3 以降) は手続き生成の器の代わりに焼き上がった GLB を表示する
  const preview =
    mode === "style" && styleHex
      ? {
          texturePath: null,
          hex: styleHex,
          dissolveKey: `style:${styleHex}`,
          gloss: DEFAULT_GLOSS,
          tone: GLAZE_TONE,
        }
      : mode === "mood" && moodPick
        ? {
            texturePath: null,
            hex: moodPick.color,
            dissolveKey: `mood:${moodPick.recipe_id}`,
            gloss: DEFAULT_GLOSS,
            tone: GLAZE_TONE,
          }
        : {
          texturePath: null,
          hex: glaze?.hex ?? null,
          dissolveKey: `glaze:${glaze?.id ?? "none"}`,
          gloss: DEFAULT_GLOSS,
          tone: GLAZE_TONE,
        };

  const inFlow = view === "main" && !about;
  const firingNow = step === 3 && firing;
  // 焼成が失敗 (または API 未設定) で終わった。FiringPanel が中央にモーダルを出すので、
  // 焼き上がりの画面 (器のビュー・回転ボタン) は出さない
  const firingFailed =
    step === 3 &&
    !firing &&
    (firingProgress?.stage === "failed" || firingProgress?.stage === "config");
  const showResult = step === 3 && !firing && !firingFailed;
  // 焼き上がった器の GLB (焼成中・未生成は null)
  const firedGlb = step >= 3 && !firing ? (firingProgress?.glb ?? null) : null;
  // 焼き上がった器の絵 (背景つきのまま)。3D を作らないときはこれが焼き上がりの表示になる
  const firedImage = step >= 3 && !firing ? (firingProgress?.firedImage ?? null) : null;
  // 焼成中に届く途中経過の粒。届くまではローポリのまま (焼成開始で急にリッチにしない)
  const firingPoints = firingNow ? (firingProgress?.points ?? null) : null;
  // 焼成中に届く生成途中の絵 (または焼き上がりの絵)。粒が届いたら粒を優先する
  const firingFrame =
    firingNow && firingPoints === null
      ? (firingProgress?.preview?.image ?? firingProgress?.image ?? null)
      : null;
  const inKiln = firingNow && firingPoints === null;
  // 焼成の直前から焼成中は、器を深度画像と同じ構図で止める
  const pose =
    posing || firingNow
      ? { yaw: captureAngle.yaw, pitch: captureAngle.pitch, zoom: captureZoom(captureAngle) }
      : null;
  const lowPoly = step < 3 || inKiln;
  // 器の 3D プレビューを出す画面。Step 1 でかたちの一覧を出している間は出さない
  const showViewer = inFlow && step >= 2 && !firingFailed;

  const backdropState = view === "title" ? "is-title" : inFlow && firingNow ? "is-firing" : "";

  return (
    <>
      <div className={`backdrop ${backdropState}`} aria-hidden="true">
        <div className="backdrop-firing" />
      </div>

      <div className={`stage ${inFlow && firingNow ? "is-firing" : ""}`}>
        {/* 共通クローム: ロゴと右ナビ。タイトル (中央にロゴだけ) と焼成演出中は隠す。
            ロゴを押すとタイトル画面に戻る */}
        {view === "main" && !(inFlow && firingNow) && (
          <button
            type="button"
            className="logo"
            onClick={() => {
              setAbout(false);
              setView("title");
              setStep(1);
            }}
          >
            {LOGO_TEXT}
          </button>
        )}

        {view === "main" && !firingNow && (
          <nav className="rnav">
            <button
              type="button"
              className={`rnav-item is-about ${about ? "active" : ""}`}
              onClick={() => setAbout((a) => !a)}
            >
              {t.about}
            </button>
            {/* Create: かたちを選ぶ画面 (Select Form) に飛ぶ */}
            <button
              type="button"
              className="rnav-item is-create"
              onClick={() => {
                setAbout(false);
                setStep(1);
              }}
            >
              {t.create}
            </button>
            {/* En は選べない (表示だけ) */}
            <div className="rnav-item is-lang">
              <span className="active">Jp</span>
              <span> / </span>
              <span>En</span>
            </div>
            {/* ARCHIVE / SHARE は未実装のため非活性 */}
            <span className="rnav-item is-archive is-disabled" aria-disabled="true">
              {t.archive}
            </span>
            <span className="rnav-item is-share is-disabled" aria-disabled="true">
              {t.share}
            </span>
          </nav>
        )}

        {view === "title" && (
          <button
            type="button"
            className="title-screen"
            aria-label={t.start}
            onClick={() => setView("main")}
          >
            {TITLE_CHARS.map((ch, i) => (
              <span
                key={i}
                style={{ animationDelay: `${TITLE_START_S + TITLE_ORDER[i] * TITLE_STAGGER_S}s` }}
              >
                {ch}
              </span>
            ))}
          </button>
        )}

        {view === "main" && about && (
          <div className="about">
            <h1>
              {t.aboutHeading.map((line) => (
                <span key={line}>{line}</span>
              ))}
            </h1>
            {t.aboutBody.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        )}

        {/* 制作フロー。ABOUT / タイトル表示中も状態を保つため、隠すだけでアンマウントしない */}
        <div className="flow" hidden={!inFlow}>
          {/* Step 1: かたちだけを選ぶ */}
          {step === 1 && (
            <>
              <h2 className="section-title">1. {t.selectForm}</h2>

              {sketchOpen ? (
                // 一筆書き: 9 マスと同じ位置のパネルに描き、OK で custom の形になる
                <div className="panel sketch-panel" role="dialog" aria-label={t.shapes.wheel}>
                  <CloseButton label={t.glazeClose} onClick={() => setSketchOpen(false)} />
                  <ProfileSketcher
                    onShapeDrawn={pickCustomShape}
                    hint={t.drawHint}
                    tooShortText={t.drawTooShort}
                    clearLabel={t.clear}
                    okLabel={t.ok}
                  />
                </div>
              ) : (
                // かたちの 9 マス。押したマスが選択中になり、Next で決定する
                <div className="panel shape-grid">
                  {FORM_CELLS.map((cell) => {
                    const selectable = cell.key === "surprise" || !!cell.shape;
                    const selected = shapeChosen && selectedCell === cell.key;
                    const cellLabel =
                      cell.key === "surprise" && selected ? t.shapes.wheel : t.shapes[cell.key];
                    return (
                      <button
                        key={cell.key}
                        type="button"
                        className={`shape-cell ${selected ? "selected" : ""}`}
                        disabled={!selectable}
                        aria-label={cellLabel}
                        aria-pressed={selected}
                        onClick={() => pickCell(cell)}
                      >
                        {/* Step 2 と同じローポリの器が水平に回る。? (一筆書きの入口) は回さない */}
                        <VesselCanvas
                          shape={cell.shape ?? "vase"}
                          glyph={cell.key === "surprise" ? "question" : undefined}
                          texturePath={null}
                          hex={THUMB_HEX}
                          zoom={THUMB_ZOOM}
                          lowPoly
                          shadow={false}
                          autoRotate={cell.key !== "surprise"}
                          startYaw={cell.key === "surprise" ? 0 : THUMB_START_YAW}
                          autoRotateSpeed={ROTATE_SPEED}
                        />
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="nav">
                <button
                  type="button"
                  className="btn"
                  disabled={!shapeChosen}
                  onClick={() => {
                    setSketchOpen(false);
                    setStep(2);
                  }}
                >
                  {t.next}
                </button>
              </div>
            </>
          )}

          {/* Step 2: 釉薬のつくり方。Color / Glaze / Inspiration のタブで選び方を切り替える。
              3 つは順番の項目ではなく、同じ釉薬を別の入口から決めるための切り替え */}
          {step === 2 && (
            <>
              <h2 className="section-title">2. {t.selectLook}</h2>

              <div className="lookbox">
                <div className="tabs" role="tablist">
                  {MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={m === activeMode}
                      className={`tab ${m === activeMode ? "active" : ""}`}
                      onClick={() => openMode(m)}
                    >
                      {t.tabs[m]}
                    </button>
                  ))}
                </div>

                {activeMode === "visual" && (
                  <div className="tab-panel is-center" role="tabpanel">
                    {/* 色は色相環だけで選ぶ */}
                    <ColorWheel selected={glaze} onSelect={setGlaze} labels={t.wheelFilters} />
                  </div>
                )}

                {activeMode === "style" && (
                  <div className="tab-panel is-pad" role="tabpanel">
                    {glazeCombo ? (
                      <div className="glaze-combo">
                        {styleHex && (
                          <span className="glaze-combo-swatch" style={{ background: styleHex }} />
                        )}
                        {glazeComboLabel(glazeCombo, lang)}
                      </div>
                    ) : (
                      <div className="glaze-combo is-none">{t.glazeNone}</div>
                    )}
                    <button type="button" className="btn is-small" onClick={openGlazeModal}>
                      {glazeCombo ? t.glazeChange : t.glazeOpen}
                    </button>
                    {glazeChecking && glazeCheckSlow && (
                      <div className="sub-hint">{t.glazeChecking}</div>
                    )}
                    {glazeCheck?.status === "none" && (
                      <div className="sub-hint is-warn">{t.glazeUnavailable}</div>
                    )}
                    {/* 確かめられなかったときは知らせるだけ (選び直すと確かめ直す) */}
                    {(glazeCheck?.status === "unknown" || glazeCheck?.status === "unavailable") && (
                      <div className="sub-hint is-warn">
                        {glazeCheck.status === "unavailable" ? t.serverUnavailable : t.glazeCheckFailed}
                      </div>
                    )}
                  </div>
                )}

                {activeMode === "mood" && (
                  <div className="tab-panel" role="tabpanel">
                    <div className="words-wrap">
                      <textarea
                        className="words"
                        aria-label={t.moodPlaceholder}
                        value={mood}
                        onChange={(e) => editMood(e.target.value)}
                        onCompositionStart={() => setMoodComposing(true)}
                        onCompositionEnd={() => setMoodComposing(false)}
                      />
                      {mood.length === 0 && !moodComposing && (
                        <div className="words-placeholder" aria-hidden="true">
                          <span>{t.moodPlaceholder}</span>
                          <span className="is-example">{t.moodExample}</span>
                        </div>
                      )}
                    </div>
                    <div className="words-status" role="status">
                      {moodStatus === "loading" && <div className="sub-hint">{t.moodSearching}</div>}
                      {moodStatus === "unavailable" && (
                        <div className="sub-hint is-warn">{t.serverUnavailable}</div>
                      )}
                      {moodStatus === "error" && (
                        <div className="sub-hint is-warn">
                          {t.moodFailed}
                          {moodError ? ` (${moodError})` : ""}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 感覚でつくる: 近い順の候補。候補の色を載せた器を見て選ぶ (最初は 1 件目) */}
              {activeMode === "mood" && moodResult && moodPick && (
                <div className="cands" role="radiogroup" aria-label={t.moodCandidates}>
                  {moodResult.results.slice(0, MOOD_CANDIDATES).map((r, k) => {
                    const names =
                      r.glaze_types.length > 0
                        ? r.glaze_types
                            .map((g) => (lang === "en" ? g.en : g.ja))
                            .join(lang === "en" ? ", " : "、")
                        : "";
                    const label = `${names} ${r.temp}°C`.trim();
                    return (
                      <button
                        key={r.recipe_id}
                        type="button"
                        role="radio"
                        aria-checked={r === moodPick}
                        aria-label={label}
                        title={label}
                        className={`cand ${r === moodPick ? "active" : ""}`}
                        onClick={() => setMoodIndex(k)}
                      >
                        <VesselCanvas
                          shape={shape}
                          custom={customVessel}
                          texturePath={null}
                          hex={r.color}
                          gloss={DEFAULT_GLOSS}
                          tone={GLAZE_TONE}
                          zoom={CAND_ZOOM}
                          lowPoly
                          still
                          stillYaw={captureAngle.yaw}
                        />
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="nav">
                <button type="button" className="btn" onClick={() => setStep(1)}>
                  {t.back}
                </button>
                <button
                  type="button"
                  className="btn is-fire"
                  disabled={!canFire || posing}
                  onClick={startFiring}
                >
                  {t.fire}
                </button>
              </div>
            </>
          )}

          {/* Step 3: 焼成。進行中は焼成演出、焼き上がるとレシピを表示する */}
          <FiringPanel
            active={step === 3}
            fireKey={fireKey}
            ui={{
              mode: mode ?? "visual",
              glaze,
              glazeCodes: glazeCombo ?? [],
              glazeRecipeId: glazeCheck?.status === "ok" ? glazeCheck.recipeId : null,
              mood,
              moodRecipeId: moodPick?.recipe_id ?? null,
              recipeTemp:
                mode === "style"
                  ? glazeCheck?.status === "ok"
                    ? glazeCheck.temp
                    : null
                  : mode === "mood"
                    ? (moodPick?.temp ?? null)
                    : null,
              temp: DEFAULT_TEMP,
            }}
            shape={shape}
            custom={customVessel}
            captureAngle={captureAngle}
            t={t}
            onGeneratingChange={setFiring}
            onProgress={setFiringProgress}
            onBack={() => setStep(2)}
          />

          {/* 焼き上がり: Save は Archive への保存 (未実装のため非活性)、Try Another は Select Form (Step 1) に戻る */}
          {showResult && (
            <div className="nav">
              <button type="button" className="btn" disabled>
                {t.save}
              </button>
              <button type="button" className="btn" onClick={() => setStep(1)}>
                {t.tryAnother}
              </button>
            </div>
          )}

          {/* 回転ボタンは 3D の器を回すもの。焼き上がりが絵のときは出さない */}
          {showResult && !firedImage && (
            <>
              <button
                type="button"
                className="rotate is-left"
                aria-label={t.rotateLeft}
                onClick={() => setRotateDir(-1)}
              >
                <RotateIcon dir="left" />
              </button>
              <button
                type="button"
                className="rotate is-right"
                aria-label={t.rotateRight}
                onClick={() => setRotateDir(1)}
              >
                <RotateIcon dir="right" />
              </button>
            </>
          )}

          {step === 2 && glazeModal && (
            <GlazePicker
              lang={lang}
              t={t}
              index={glazeIndex}
              conditions={NO_CONDITIONS}
              picks={glazePicks}
              onTogglePick={toggleGlazePick}
              onClearPicks={() => setGlazePicks([])}
              combo={glazeCombo}
              onConfirm={confirmGlazeCombo}
              onClose={() => setGlazeModal(false)}
            />
          )}

          {showViewer && (
            <div
              className={`panel viewer ${inKiln ? "is-firing" : step === 2 ? "is-framed" : ""} ${
                firingFrame ? "is-hidden" : ""
              } ${firedImage && firingProgress?.preview ? "is-swap" : ""}`}
            >
              {firedImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="fired-image" src={firedImage} alt="" />
              ) : (
                <VesselCanvas
                  shape={shape}
                  custom={customVessel}
                  texturePath={preview.texturePath}
                  hex={preview.hex}
                  dissolveKey={preview.dissolveKey}
                  gloss={preview.gloss}
                  tone={preview.tone}
                  zoom={lowPoly ? PREVIEW_ZOOM : 1}
                  lowPoly={lowPoly}
                  glb={firedGlb}
                  points={firingPoints}
                  pose={pose}
                  onPosed={posing ? beginFiring : undefined}
                  autoRotateSpeed={ROTATE_SPEED * rotateDir}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* 粒子: 画面全体のいちばん上に重ねる */}
      <div className={`grain ${inFlow && firingNow ? "is-firing" : ""}`} aria-hidden="true" />

      {captureDebug && (
        <CaptureDebugger
          shape={shape}
          custom={customVessel}
          angle={captureAngle}
          onChange={setCaptureOverride}
          onClose={() => setCaptureDebug(false)}
        />
      )}
    </>
  );
}
