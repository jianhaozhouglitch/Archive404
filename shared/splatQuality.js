/**
 * 《第404号档案馆》3D Gaussian Splatting 抗畸变高保真渲染配置模块
 *
 * 解决 Spark 实时渲染层面的四大变形/扭曲问题：
 * 1. 关闭周边视野注视点降采样 (coneFoveate = 1.0)，彻底消除转头时屏幕两侧墙面与家具的鼓包/果冻蠕动；
 * 2. 大幅提升高密度室内场景 LoD 预算 (lodSplatCount = 1,350,000+)，消除近距离家具与画框合并成糊块的现象；
 * 3. 收紧透视投影边缘截断与像素上限 (maxPixelRadius, clipXY, maxStdDev, minAlpha)，防止贴近物体时单个椭球被一阶雅可比近似拉成半屏扭曲色斑；
 * 4. 矫正超广角透视拉伸：将原本 66°~69°（16:9 水平高达 98°~101°）的鱼眼超广角收敛至自然建筑视角 55°（水平约 84°），显著消除画面四角拉扯变形。
 * 5. 支持按 F3 键在「高保真抗畸变（默认）」「极致净边」「流畅优先」三档间实时切换。
 */

export const NATURAL_VERTICAL_FOV = 55;

export function computeNaturalFov(aspect) {
  // 在宽屏 (16:9 / 21:9) 保持垂直 55°，避免水平视场角突破 90° 引发边缘高斯椭球弯曲；
  // 在窄竖屏适当补偿垂直 FOV 以免视野过窄。
  if (aspect < 1.1) {
    return Math.min(68, Math.round(55 * (1.15 / Math.max(0.6, aspect))));
  }
  return NATURAL_VERTICAL_FOV;
}

const PRESETS = {
  high: {
    name: '高保真抗畸变',
    pixelBudget: 2450000,
    lodSplatCount: 1400000,
    lodSplatScale: 0.9,
    maxStdDev: 2.35,
    maxPixelRadius: 132,
    clipXY: 1.24,
    blurAmount: 0.22,
    minAlpha: 0.006
  },
  crisp: {
    name: '极致净边锐化',
    pixelBudget: 2750000,
    lodSplatCount: 1650000,
    lodSplatScale: 0.84,
    maxStdDev: 2.05,
    maxPixelRadius: 96,
    clipXY: 1.18,
    blurAmount: 0.16,
    minAlpha: 0.024
  },
  smooth: {
    name: '流畅优先',
    pixelBudget: 1650000,
    lodSplatCount: 820000,
    lodSplatScale: 0.95,
    maxStdDev: 2.45,
    maxPixelRadius: 148,
    clipXY: 1.28,
    blurAmount: 0.26,
    minAlpha: 0.014
  }
};

const PRESET_ORDER = ['high', 'crisp', 'smooth'];

export function createCrispSparkOptions(renderer, sceneType = 'indoor') {
  const p = PRESETS.high;
  return {
    renderer,
    lodSplatCount: sceneType === 'golconda' ? 1100000 : p.lodSplatCount,
    lodSplatScale: p.lodSplatScale,
    coneFoveate: 1.0,
    behindFoveate: 0.55,
    coneFov0: 110,
    coneFov: 145,
    maxStdDev: p.maxStdDev,
    maxPixelRadius: p.maxPixelRadius,
    clipXY: p.clipXY,
    blurAmount: p.blurAmount,
    preBlurAmount: 0.0,
    minAlpha: p.minAlpha,
    falloff: 1.0
  };
}

export function installQualityController({ spark, camera, renderer, onNotice }) {
  let presetIndex = 0;
  let pixelBudget = PRESETS.high.pixelBudget;

  function applyResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const aspect = w / Math.max(1, h);
    camera.aspect = aspect;
    camera.fov = computeNaturalFov(aspect);
    camera.updateProjectionMatrix();
    const dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(pixelBudget / Math.max(1, w * h)));
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
  }

  function applyPreset(key, notify = false) {
    const p = PRESETS[key] || PRESETS.high;
    pixelBudget = p.pixelBudget;
    spark.lodSplatCount = p.lodSplatCount;
    spark.lodSplatScale = p.lodSplatScale;
    spark.coneFoveate = 1.0;
    spark.behindFoveate = 0.55;
    spark.maxStdDev = p.maxStdDev;
    spark.maxPixelRadius = p.maxPixelRadius;
    spark.clipXY = p.clipXY;
    spark.blurAmount = p.blurAmount;
    spark.minAlpha = p.minAlpha;
    spark.dirty = true;
    applyResize();
    if (notify && onNotice) {
      onNotice(`高斯渲染画质：${p.name} (F3 切换)`);
    }
  }

  function cyclePreset() {
    presetIndex = (presetIndex + 1) % PRESET_ORDER.length;
    applyPreset(PRESET_ORDER[presetIndex], true);
  }

  // 温和帧率保护：仅在连续极低帧率 (<15 FPS) 时小幅让步，绝不降成低模果冻块
  function gentleFpsGuard(fps) {
    if (fps < 15) {
      spark.lodSplatCount = Math.max(780000, Math.round(spark.lodSplatCount * 0.88));
      pixelBudget = Math.max(1150000, Math.round(pixelBudget * 0.88));
      applyResize();
      return true;
    }
    return false;
  }

  window.addEventListener('keydown', e => {
    if (e.code === 'F3' && !e.repeat) {
      e.preventDefault();
      cyclePreset();
    }
  });

  applyPreset('high', false);

  return {
    resize: applyResize,
    applyPreset,
    cyclePreset,
    gentleFpsGuard,
    getPixelBudget: () => pixelBudget
  };
}
