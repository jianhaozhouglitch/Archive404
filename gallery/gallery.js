import * as THREE from 'three';
import {
  CHAPTERS,
  CHAPTER_MAP,
  loadState,
  saveState,
  resetState,
  markChapterRestored,
  markRelicPlaced,
  getRestoredCount,
  isAllRestored,
  getPlacedCount,
  isAllRelicsPlaced,
  unlockAllForPreview
} from '../shared/archiveState.js';
import { buildGalleryEnvironment, drawPlaque } from './architecture.js';
import { createPaintSwirlSystem } from './shaders.js';
import { GalleryAudio } from './audio.js';
import { bindButtonClicks } from '../shared/sfx.js';
import { setupWebXR } from './xr.js';
import { createLookControls } from '../shared/lookControls.js';

const el = id => document.getElementById(id);
const clamp = THREE.MathUtils.clamp;

export async function startGallery() {
  const params = new URLSearchParams(window.location.search);
  const fromChapter = params.get('from');
  const justRestored = params.get('justRestored');

  let state = loadState();
  if (justRestored && justRestored in state.restored && !state.restored[justRestored]) {
    state = markChapterRestored(justRestored);
  }

  const canvas = el('view');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;

  const scene = new THREE.Scene();
  const playerRig = new THREE.Group();
  scene.add(playerRig);

  const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.05, 120);
  camera.rotation.order = 'YXZ';
  camera.position.set(0, 1.62, 0);
  playerRig.add(camera);

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
  }
  resize();
  window.addEventListener('resize', resize);

  // 构建极简纯白画廊 & 暖木美术馆环境
  el('statusLine').textContent = '正在加载四幅记忆油画与美术馆空间…';
  const textureLoader = new THREE.TextureLoader();
  const env = await buildGalleryEnvironment(scene, textureLoader);
  const paintSwirl = createPaintSwirlSystem(scene);
  const audio = new GalleryAudio();
  audio.setMuted(Boolean(state.muted), false);
  bindButtonClicks(audio);

  // 初始化各画作修复视觉态
  for (const p of env.paintings) {
    const isRestored = Boolean(state.restored[p.chapter.id]);
    // 如果是刚刚完成该关返回，先从 0 渐变到 1，让玩家亲眼看到噪点化开清澈
    p.restoreVisual = isRestored && p.chapter.id !== justRestored ? 1 : 0;
    p.shaderMat.uniforms.uRestore.value = p.restoreVisual;
    drawPlaque(p.plaqueData.ctx, p.chapter, isRestored, 0);
    p.plaqueData.tex.needsUpdate = true;
  }

  // 初始化已放置的信物与尾声视觉态
  let warmth = isAllRestored(state) && !justRestored ? 1 : 0;
  let pedestalRise = isAllRestored(state) && !justRestored ? 1 : 0;
  let portraitReveal = state.epilogueCompleted ? 1 : 0;
  let inscriptionFade = state.epilogueCompleted ? 1 : 0;

  for (const slot of env.slots) {
    const placed = Boolean(state.placedRelics[slot.id]);
    slot.model.visible = placed;
    if (placed) {
      slot.slotLight.intensity = 1.6;
      slot.beamMesh.visible = true;
      slot.beamIntensity = isAllRelicsPlaced(state) ? 1 : 0.36;
    }
  }
  env.pedestalRoot.position.y = THREE.MathUtils.lerp(-1.25, 0, pedestalRise);
  env.portraitMat.uniforms.uReveal.value = portraitReveal;
  env.portraitFrameMat.opacity = portraitReveal;
  env.inscriptionMat.opacity = inscriptionFade;
  env.portraitSpot.intensity = portraitReveal * 5.2;

  if (warmth > 0.5) {
    document.body.classList.add('warm');
  }

  // 根据入口或返回章节定位出生点与视线朝向
  function placePlayerForEntry() {
    let rigPos = [0.6, 0, 1.15];
    let lookTarget = [-5.64, 1.92, 0];

    if (fromChapter === 'bedroom') {
      rigPos = [-2.55, 0, 0];
      lookTarget = [-5.64, 1.96, 0];
    } else if (fromChapter === 'golconda') {
      rigPos = [0, 0, 2.55];
      lookTarget = [0, 1.96, 5.64];
    } else if (fromChapter === 'nighthawks') {
      rigPos = [2.55, 0, 0];
      lookTarget = [5.64, 1.96, 0];
    } else if (isAllRestored(state)) {
      // 集齐信物直接回到尾声，面向中央木质展台与正前方第四面主墙
      rigPos = [0, 0, 3.65];
      lookTarget = [0, 1.75, -5.64];
    }

    playerRig.position.set(...rigPos);
    const dx = lookTarget[0] - rigPos[0];
    const dy = lookTarget[1] - 1.62;
    const dz = lookTarget[2] - rigPos[2];
    camera.rotation.y = Math.atan2(-dx, -dz);
    camera.rotation.x = clamp(Math.atan2(dy, Math.hypot(dx, dz)), -1.1, 1.1);
  }
  placePlayerForEntry();

  // ================= 状态变量 =================
  let mode = 'cover'; // cover | play | pause | modal | portal | epilogueEnd
  let toastTimer = 0;
  let activeFocus = null;
  let portalState = null;
  let revealAnimating = false;
  let epilogueNarrLines = [];
  let epilogueNarrDone = null;
  let epilogueAwakenAnnounced = isAllRestored(state) && !justRestored;
  let pedestalSoundPlayed = isAllRestored(state) && !justRestored;
  let lastFocusKey = null;
  let xrProximityLock = 0;

  const keys = new Set();
  const raycaster = new THREE.Raycaster();
  const eyeWorld = new THREE.Vector3();
  const dirWorld = new THREE.Vector3();
  const tmpVec = new THREE.Vector3();
  const projVec = new THREE.Vector3();

  // ================= UI 刷新 =================
  function showToast(msg, seconds = 3.2) {
    el('toast').textContent = msg;
    el('toast').hidden = false;
    toastTimer = seconds;
  }

  function updateAudioButtonLabels() {
    const label = audio.muted ? '音效：关' : '音效：开';
    el('muteBtn').textContent = label;
    el('pauseMuteBtn').textContent = label;
  }

  function refreshHUD() {
    const count = getRestoredCount(state);
    const allRestored = isAllRestored(state);
    const placedCount = getPlacedCount(state);
    const allPlaced = isAllRelicsPlaced(state);

    // 阶段标签与任务提示
    if (allPlaced && state.epilogueCompleted) {
      el('phaseTag').textContent = '暖木美术馆 · 记忆修复完毕';
      el('missionText').textContent = '《致爱，于遗忘的尽头》已显影。可自由漫游欣赏四幅画作。';
    } else if (allPlaced) {
      el('phaseTag').textContent = '尾声 · 真相显影中';
      el('missionText').textContent = '抬头望向正前方第四面主墙，三束暖光正在汇聚。';
    } else if (allRestored) {
      el('phaseTag').textContent = '尾声 · 温暖木质美术馆';
      el('missionText').textContent = `走近中央升起的木质展台，将收集到的三件记忆信物依次放入凹槽（${placedCount}/3）。`;
    } else {
      el('phaseTag').textContent = `冷白画廊 · 已修复 ${count}/3 幅记忆`;
      const nextCh = CHAPTERS.find(c => !state.restored[c.id]);
      el('missionText').textContent = nextCh
        ? `走近《${nextCh.title}》等画作前，按 E 伸出手掌贴合噪点入画修复。`
        : '继续探索记忆画廊。';
    }

    // 信物胶囊栏
    const pillsEl = el('relicPills');
    pillsEl.innerHTML = '';
    for (const ch of CHAPTERS) {
      const span = document.createElement('span');
      const collected = Boolean(state.restored[ch.id]);
      const placed = Boolean(state.placedRelics[ch.relicId]);
      span.className = 'relic-pill' + (placed ? ' placed' : collected ? ' collected' : '');
      span.textContent = placed
        ? `✓ ${ch.relicName}（已归位）`
        : collected
        ? `◆ 信物：${ch.relicName}`
        : `○ ${ch.roman} · ${ch.title}`;
      pillsEl.appendChild(span);
    }

    // 暂停页摘要
    el('pauseSummary').innerHTML =
      `已修复画作：<strong>${count} / 3</strong>　·　` +
      `展台归位信物：<strong>${placedCount} / 3</strong><br>` +
      CHAPTERS.map(c => `${c.roman}. 《${c.title}》— ${state.restored[c.id] ? '已恢复清晰' : '噪点侵蚀中'}`).join('　|　');
  }

  function refreshCoverCopy() {
    const count = getRestoredCount(state);
    if (fromChapter && CHAPTER_MAP[fromChapter]) {
      const ch = CHAPTER_MAP[fromChapter];
      el('coverLead').textContent = justRestored
        ? `你已从《${ch.title}》弹回第404号档案馆，记忆信物「${ch.relicName}」已成功提取。点击下方按钮回到展厅见证画作恢复。`
        : `已从《${ch.title}》返回第404号档案馆。点击下方按钮继续在记忆画廊中漫游。`;
      el('enterBtn').textContent = '回到记忆画廊';
      el('statusLine').textContent = `当前修复进度：${count} / 3`;
    } else if (count > 0) {
      el('enterBtn').textContent = isAllRestored(state) ? '步入暖木美术馆' : '继续修复记忆';
      el('statusLine').textContent = `已检测到存档进度：${count} / 3 幅画作已修复`;
      el('resetCoverBtn').hidden = false;
    } else {
      el('enterBtn').textContent = '进入记忆画廊';
      el('statusLine').textContent = '心电监护信号稳定 · 纯白画廊已就绪';
    }
    el('enterBtn').disabled = false;
  }

  refreshHUD();
  refreshCoverCopy();
  updateAudioButtonLabels();

  // ================= 碰撞与漫游 =================
  function canStand(x, z) {
    if (x < -4.85 || x > 4.85 || z < -4.85 || z > 4.85) return false;
    if (pedestalRise > 0.15) {
      if (x > -1.08 && x < 1.08 && z > -0.58 && z < 0.58) return false;
    }
    return true;
  }

  function movePlayer(dx, dz) {
    const startX = playerRig.position.x;
    const startZ = playerRig.position.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.06));
    for (let i = 0; i < steps; i++) {
      const nx = playerRig.position.x + dx / steps;
      const nz = playerRig.position.z + dz / steps;
      if (canStand(nx, playerRig.position.z)) playerRig.position.x = nx;
      if (canStand(playerRig.position.x, nz)) playerRig.position.z = nz;
    }
    const moved = Math.hypot(playerRig.position.x - startX, playerRig.position.z - startZ);
    if (moved > 0.0001) {
      audio.accumulateStep(moved, warmth > 0.5 ? 'wood' : 'stone');
    }
  }

  function walkDesktop(dt) {
    // 方向键左右可平滑转头，方便单手键盘浏览
    const turn = Number(keys.has('ArrowLeft')) - Number(keys.has('ArrowRight'));
    if (turn) {
      camera.rotation.y += turn * 1.65 * dt;
    }

    const forward = Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown'));
    const strafe = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
    if (!forward && !strafe) return;
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? 3.5 : 2.15;
    const scale = (speed * dt) / Math.hypot(forward, strafe);
    const yaw = camera.rotation.y;
    const dx = (Math.cos(yaw) * strafe - Math.sin(yaw) * forward) * scale;
    const dz = (-Math.sin(yaw) * strafe - Math.cos(yaw) * forward) * scale;
    movePlayer(dx, dz);
  }

  // ================= 尾声叙事字幕 =================
  function startNarrative(lines, onDone) {
    epilogueNarrLines = [...lines];
    epilogueNarrDone = onDone || null;
    advanceNarrative();
  }

  function advanceNarrative(playSound = true) {
    if (!epilogueNarrLines.length) {
      el('narrativeBox').hidden = true;
      const done = epilogueNarrDone;
      epilogueNarrDone = null;
      done?.();
      return;
    }
    if (playSound) audio.playDialogueAdvance();
    const [speaker, text] = epilogueNarrLines.shift();
    el('narrSpeaker').textContent = speaker;
    el('narrText').textContent = text;
    el('narrativeBox').hidden = false;
  }

  // ================= 入画穿越仪式 =================
  function beginPortalToChapter(paintingObj, touchUv = new THREE.Vector2(0.5, 0.5)) {
    const ch = paintingObj.chapter;

    // 第二画作《戈尔康达》外接场景未部署时，打开优雅的扇区接口/模拟归档面板
    if (!ch.url) {
      paintingObj.shaderMat.uniforms.uTouchCenter.value.copy(touchUv);
      paintingObj.touchVisual = 0.42;
      audio.playMirrorTouch();
      openGolcondaModal();
      return;
    }

    mode = 'portal';
    keys.clear();
    lookControls.reset();
    el('hud').hidden = true;

    paintingObj.shaderMat.uniforms.uTouchCenter.value.copy(touchUv);
    audio.playPortalTransition();
    paintSwirl.activate(paintingObj.centerWorld, paintingObj.normal, ch.swirlColors);

    // 配置全屏油彩转场样式
    const wash = el('portalWash');
    const c0 = ch.swirlColors[0];
    const c1 = ch.swirlColors[1];
    wash.style.background = `radial-gradient(circle at 50% 50%, ${c0}cc 0%, ${c1}f4 68%, #0d1419 100%)`;
    wash.classList.remove('active');

    el('portalStage').textContent = ch.stageLabel;
    el('portalName').textContent = `《${ch.title}》`;
    el('portalSub').textContent = state.restored[ch.id]
      ? '记忆画作正重新敞开，正在重返此段往事…'
      : '手掌贴合噪点化开，油画色彩向四周涌来…';
    el('portalTitle').classList.remove('active');

    // 重新触发掌印动画
    const palm = el('palmRing');
    palm.style.animation = 'none';
    palm.offsetHeight; // force reflow
    palm.style.animation = '';

    el('portalOverlay').hidden = false;

    const targetPos = paintingObj.centerWorld.clone().addScaledVector(paintingObj.normal, 0.72);
    portalState = {
      painting: paintingObj,
      chapter: ch,
      elapsed: 0,
      duration: 2.05,
      startRig: playerRig.position.clone(),
      targetRig: new THREE.Vector3(targetPos.x, 0, targetPos.z),
      startYaw: camera.rotation.y,
      startPitch: camera.rotation.x,
      targetYaw: Math.atan2(-(paintingObj.centerWorld.x - targetPos.x), -(paintingObj.centerWorld.z - targetPos.z))
    };
  }

  function openGolcondaModal() {
    mode = 'modal';
    keys.clear();
    lookControls.reset();
    el('hud').hidden = true;
    el('golcondaModal').hidden = false;
    const simBtn = el('simulateGolcondaBtn');
    if (state.restored.golconda) {
      simBtn.textContent = '已修复 · 重新聆听八音盒回响';
    } else {
      simBtn.textContent = '模拟修复并回收「卡带式八音盒机芯」';
    }
    simBtn.focus();
  }

  // ================= 信物放置与尾声真相显影 =================
  function placeRelicInSlot(slot) {
    if (state.placedRelics[slot.id]) return;
    state = markRelicPlaced(slot.id);
    slot.model.visible = true;
    slot.slotLight.intensity = 1.65;
    slot.beamMesh.visible = true;
    slot.beamIntensity = 0.42;

    const placedNow = getPlacedCount(state);
    audio.playRelicChime(placedNow - 1, slot.id);
    refreshHUD();

    const slotNames = { key: '黄铜旧钥匙', musicbox: '卡带式八音盒机芯', ring: '素圈银戒指' };
    showToast(`已将「${slotNames[slot.id]}」放入中央展台凹槽（${placedNow}/3）`, 3.0);

    if (isAllRelicsPlaced(state)) {
      triggerEpilogueReveal();
    }
  }

  function triggerEpilogueReveal() {
    revealAnimating = true;
    audio.playRevealFlourish();
    showToast('三件记忆信物化作三束暖光，汇聚投射向正前方第四面主墙…', 4.5);

    // 显影达到高潮后流淌尾声真相字幕
    setTimeout(() => {
      if (mode !== 'play') return;
      startNarrative(
        [
          ['第404号档案馆 · 真相显影', '三束暖光在原本空白的主墙上汇聚，老画家亲手绘制的妻子肖像缓缓浮现——阳光草地下的温柔侧影，题字写着：「致爱，于遗忘的尽头」。'],
          ['第404号档案馆 · 记忆闭环', '前三幅画——《阿尔勒的卧室》《戈尔康达》《夜游者》，正是老画家年轻时与妻子在美术馆约会看展时，曾并肩欣赏过的作品。'],
          ['第404号档案馆 · 记忆闭环', '即便疾病抹去了他的姓名、时间与绝大部分记忆，在他潜意识最深处构筑精神家园的蓝本，仍全部源于他们共同的艺术回忆与爱意。'],
          ['系统提示', '修复流程完毕，神经连接断开。']
        ],
        () => {
          state.epilogueCompleted = true;
          saveState(state);
          refreshHUD();
          audio.playDisconnect();
          mode = 'epilogueEnd';
          keys.clear();
          lookControls.reset();
          el('hud').hidden = true;
          el('epilogueEndModal').hidden = false;
          el('stayWarmBtn').focus();
        }
      );
    }, 3400);
  }

  // ================= 瞄准与交互判定（桌面 + WebXR 统一） =================
  function evaluateFocus(customRay = null) {
    activeFocus = null;
    const hint = el('interactHint');
    const cross = el('crosshair');
    const guide = el('guideMarker');

    if (mode !== 'play' || !el('narrativeBox').hidden) {
      hint.hidden = true;
      guide.hidden = true;
      cross.classList.remove('active');
      return;
    }

    if (customRay) {
      eyeWorld.copy(customRay.origin);
      dirWorld.copy(customRay.direction).normalize();
    } else {
      camera.getWorldPosition(eyeWorld);
      camera.getWorldDirection(dirWorld);
    }
    raycaster.set(eyeWorld, dirWorld);

    // 1. 检测三幅画作（贴近 3.3m 内且视线落于画布）
    const paintingMeshes = env.paintings.map(p => p.canvasMesh);
    const hits = raycaster.intersectObjects(paintingMeshes, false);
    for (const p of env.paintings) p.hoverTarget = 0;

    if (hits.length > 0 && hits[0].distance <= 3.35) {
      const hit = hits[0];
      const paintingObj = env.paintings.find(p => p.canvasMesh === hit.object);
      if (paintingObj) {
        paintingObj.hoverTarget = 1;
        const ch = paintingObj.chapter;
        const restored = Boolean(state.restored[ch.id]);
        const label = ch.url
          ? (restored ? `伸出手掌贴合画作 · 重访《${ch.title}》` : `伸出手掌贴合噪点 · 进入《${ch.title}》`)
          : (restored ? `检视《${ch.title}》· 已归档` : `伸出手掌贴合画作 · 检视《${ch.title}》扇区`);
        activeFocus = {
          type: 'painting',
          painting: paintingObj,
          uv: hit.uv ? hit.uv.clone() : new THREE.Vector2(0.5, 0.5),
          label
        };
      }
    }

    // 2. 若尾声展台已升起且尚有未放信物，检测中央木质展台与三个凹槽
    if (!activeFocus && pedestalRise > 0.75 && isAllRestored(state) && !isAllRelicsPlaced(state)) {
      let bestSlot = null;
      let bestMiss = Infinity;
      for (const slot of env.slots) {
        if (state.placedRelics[slot.id]) continue;
        slot.group.getWorldPosition(tmpVec);
        tmpVec.y += 0.05;
        const toSlot = tmpVec.clone().sub(eyeWorld);
        const dist = toSlot.length();
        const along = toSlot.dot(dirWorld);
        if (along <= 0 || dist > 2.85) continue;
        const miss = Math.sqrt(Math.max(0, dist * dist - along * along));
        if (miss < 0.38 && miss < bestMiss) {
          bestMiss = miss;
          bestSlot = slot;
        }
      }
      // 兜底：只要走到展台 2.4m 内且低头看着展台中央，自动选下一个待放信物
      if (!bestSlot) {
        tmpVec.set(0, 1.04, 0);
        const toPed = tmpVec.clone().sub(eyeWorld);
        const dist = toPed.length();
        const along = toPed.dot(dirWorld);
        if (along > 0 && dist < 2.55) {
          const miss = Math.sqrt(Math.max(0, dist * dist - along * along));
          if (miss < 0.68) {
            bestSlot = env.slots.find(s => !state.placedRelics[s.id]) || null;
          }
        }
      }
      if (bestSlot) {
        activeFocus = {
          type: 'slot',
          slot: bestSlot,
          label: bestSlot.label
        };
      }
    }

    // 更新准星、聚焦轻音与交互提示
    const focusKey = activeFocus
      ? (activeFocus.type === 'painting' ? `p:${activeFocus.painting.chapter.id}` : `s:${activeFocus.slot.id}`)
      : null;
    if (focusKey && focusKey !== lastFocusKey) {
      audio.playFocusLock();
    }
    lastFocusKey = focusKey;

    cross.classList.toggle('active', Boolean(activeFocus));
    hint.hidden = !activeFocus;
    if (activeFocus) {
      el('interactLabel').textContent = activeFocus.label;
      guide.hidden = true;
    } else {
      // 极克制的菱形方向指引（指向下一个待修复画作或中央展台）
      let guideTarget = null;
      if (isAllRestored(state) && !isAllRelicsPlaced(state) && pedestalRise > 0.4) {
        guideTarget = new THREE.Vector3(0, 1.12, 0);
      } else if (!isAllRestored(state)) {
        const nextPainting = env.paintings.find(p => !state.restored[p.chapter.id]);
        if (nextPainting) guideTarget = nextPainting.centerWorld;
      }
      if (guideTarget) {
        projVec.copy(guideTarget).project(camera);
        const inView = projVec.z < 1 && Math.abs(projVec.x) < 0.94 && Math.abs(projVec.y) < 0.9;
        guide.hidden = !inView;
        if (inView) {
          guide.style.left = `${(projVec.x + 1) * 50}%`;
          guide.style.top = `${(1 - projVec.y) * 50}%`;
        }
      } else {
        guide.hidden = true;
      }
    }
  }

  function triggerInteract(customRay = null) {
    if (mode !== 'play') return;
    if (!el('narrativeBox').hidden) {
      advanceNarrative();
      return;
    }
    evaluateFocus(customRay);
    if (!activeFocus) return;

    if (activeFocus.type === 'painting') {
      beginPortalToChapter(activeFocus.painting, activeFocus.uv);
    } else if (activeFocus.type === 'slot') {
      placeRelicInSlot(activeFocus.slot);
    }
  }

  // ================= WebXR 挂载 =================
  const xr = setupWebXR({
    renderer,
    playerRig,
    onInteractRay: ray => triggerInteract(ray),
    onMoveDelta: (dx, dz) => movePlayer(dx, dz),
    onSessionChange: presenting => {
      if (presenting) {
        camera.position.set(0, 0, 0);
        camera.rotation.set(0, 0, 0);
        enterPlayMode(true);
      } else {
        camera.position.set(0, 1.62, 0);
      }
    },
    onProximityCheck: handPos => {
      if (mode !== 'play' || xrProximityLock > 0) return;
      for (const p of env.paintings) {
        const dist = handPos.distanceTo(p.centerWorld);
        if (dist < 0.48) {
          xrProximityLock = 2.5;
          beginPortalToChapter(p, new THREE.Vector2(0.5, 0.5));
          return;
        }
      }
    }
  });

  xr.detectSupport().then(supported => {
    if (supported) {
      el('vrBtn').hidden = false;
      el('hudVrBtn').hidden = false;
      el('pauseVrBtn').hidden = false;
      el('xrNote').textContent = '已检测到 WebXR VR 设备，可直接点击「进入 VR 头显模式」。';
    } else {
      el('xrNote').textContent = '桌面第一人称浏览模式（已内置 WebXR 接口，连接 VR 头显浏览器即可一键切换沉浸模式）。';
    }
  });

  // ================= 游玩 / 暂停 / 按钮事件 =================
  function enterPlayMode(fromXR = false) {
    const wasPaused = mode === 'pause';
    audio.unlock();
    if (wasPaused) audio.playPause(false);
    mode = 'play';
    el('cover').hidden = true;
    el('pauseModal').hidden = true;
    el('golcondaModal').hidden = true;
    el('epilogueEndModal').hidden = true;
    el('hud').hidden = false;
    canvas.focus();

    if (justRestored && CHAPTER_MAP[justRestored]) {
      const ch = CHAPTER_MAP[justRestored];
      audio.playPaintingRestored();
      showToast(`记忆信物「${ch.relicName}」已回收 · 《${ch.title}》噪点正在褪去…`, 4.2);
      if (isAllRestored(state) && !epilogueAwakenAnnounced) {
        epilogueAwakenAnnounced = true;
        setTimeout(() => {
          showToast('全部三幅画作已修复！冷白画廊正转为暖木美术馆，中央木质展台正在升起…', 5.2);
        }, 2600);
      }
    } else if (!state.visitedGallery) {
      state.visitedGallery = true;
      saveState(state);
      showToast('按住鼠标左键拖动可环顾四周，WASD 移动，走近画作按 E 或轻点左键入画。', 5.0);
    }
  }

  function pauseGame() {
    if (mode !== 'play') return;
    audio.playPause(true);
    mode = 'pause';
    keys.clear();
    lookControls.reset();
    el('hud').hidden = true;
    el('pauseModal').hidden = false;
    refreshHUD();
    el('resumeBtn').focus();
  }

  function toggleMute() {
    audio.toggleMute();
    state.muted = audio.muted;
    updateAudioButtonLabels();
  }

  el('enterBtn').onclick = () => enterPlayMode(false);
  el('resumeBtn').onclick = () => enterPlayMode(false);
  el('muteBtn').onclick = toggleMute;
  el('pauseMuteBtn').onclick = toggleMute;
  el('vrBtn').onclick = () => xr.toggleVR();
  el('hudVrBtn').onclick = () => xr.toggleVR();
  el('pauseVrBtn').onclick = () => xr.toggleVR();
  el('narrativeBox').onclick = () => advanceNarrative();

  el('simulateGolcondaBtn').onclick = () => {
    audio.unlock();
    audio.playMusicBoxWaltz();
    const already = Boolean(state.restored.golconda);
    if (!already) {
      state = markChapterRestored('golconda');
      const gp = env.paintings.find(p => p.chapter.id === 'golconda');
      if (gp) {
        drawPlaque(gp.plaqueData.ctx, gp.chapter, true, warmth);
        gp.plaqueData.tex.needsUpdate = true;
      }
      refreshHUD();
    }
    enterPlayMode(false);
    showToast(
      already
        ? '八音盒略微走音的圆舞曲在耳畔轻声回响…'
        : '《戈尔康达》记忆已同步修复！获得信物「卡带式八音盒机芯」。',
      4.4
    );
    if (!already && isAllRestored(state) && !epilogueAwakenAnnounced) {
      epilogueAwakenAnnounced = true;
      setTimeout(() => {
        showToast('三件记忆信物已集齐！画廊正转变为暖木美术馆，中央展台缓缓升起…', 5.4);
      }, 2400);
    }
  };

  el('closeGolcondaBtn').onclick = () => enterPlayMode(false);

  // 演示快捷工具
  el('jumpBedroomBtn').onclick = () => location.assign('./room/index.html');
  el('jumpGolcondaBtn')?.addEventListener('click', () => location.assign('./golconda/index.html'));
  el('jumpCafeBtn').onclick = () => location.assign('./cafe/index.html');
  el('previewEpilogueBtn').onclick = () => {
    unlockAllForPreview();
    location.assign('./index.html');
  };
  el('resetProgressBtn').onclick = () => {
    resetState();
    location.assign('./index.html');
  };
  el('resetCoverBtn').onclick = () => {
    resetState();
    location.assign('./index.html');
  };
  el('stayWarmBtn').onclick = () => enterPlayMode(false);
  el('restartAllBtn').onclick = () => {
    resetState();
    location.assign('./index.html');
  };

  // ================= 鼠标与键盘事件（防旋转高可靠控制器） =================
  const lookControls = createLookControls({
    canvas,
    camera,
    pitchLimit: 1.42,
    canLook: () => mode === 'play' && !xr.isPresenting(),
    onUserActivity: () => audio.unlock(),
    onClickInteract: () => triggerInteract(),
    onLockStateChange: isLocked => {
      const btn = el('lockModeBtn');
      if (btn) btn.textContent = isLocked ? '视角：锁定 (L)' : '视角：拖拽 (L)';
    },
    onFallbackNotice: msg => showToast(msg, 4.2)
  });

  el('lockModeBtn')?.addEventListener('click', () => {
    if (mode === 'play') lookControls.toggleLock();
  });

  document.addEventListener('keydown', event => {
    if (event.code === 'F2' && !event.repeat) {
      event.preventDefault();
      el('stats').hidden = !el('stats').hidden;
      return;
    }
    if (event.code === 'KeyM' && !event.repeat && mode !== 'cover') {
      toggleMute();
      return;
    }
    if (mode !== 'play') return;
    audio.unlock();
    keys.add(event.code);
    if (event.code.startsWith('Arrow')) event.preventDefault();
    if (event.repeat) return;
    if (event.code === 'KeyL') {
      audio.playUiClick();
      lookControls.toggleLock();
      return;
    }
    if (event.code === 'Escape') pauseGame();
    if (event.code === 'KeyE') triggerInteract();
  });

  document.addEventListener('keyup', event => keys.delete(event.code));
  window.addEventListener('blur', () => { keys.clear(); lookControls.reset(); });

  // ================= 主渲染循环 =================
  let prevTime = 0;
  let fpsElapsed = 0;
  let fpsFrames = 0;

  renderer.setAnimationLoop(nowMs => {
    const rawDt = (nowMs - (prevTime || nowMs)) / 1000;
    const dt = clamp(rawDt, 0, 0.085);
    prevTime = nowMs;
    const timeSec = nowMs * 0.001;

    if (xrProximityLock > 0) xrProximityLock -= dt;

    // 1. 更新三幅画作着色器动画（噪点、修复溶解、悬停微光）
    for (const p of env.paintings) {
      const restored = Boolean(state.restored[p.chapter.id]);
      const targetRestore = restored ? 1 : 0;
      p.restoreVisual = THREE.MathUtils.damp(p.restoreVisual, targetRestore, 1.15, dt);
      p.hoverVisual = THREE.MathUtils.damp(p.hoverVisual, p.hoverTarget || 0, 6.0, dt);

      if (mode !== 'portal') {
        p.touchVisual = THREE.MathUtils.damp(p.touchVisual, 0, 3.2, dt);
      }

      p.shaderMat.uniforms.uTime.value = timeSec;
      p.shaderMat.uniforms.uRestore.value = p.restoreVisual;
      p.shaderMat.uniforms.uHover.value = p.hoverVisual;
      p.shaderMat.uniforms.uTouch.value = p.touchVisual;
    }

    // 2. 尾声：冷白画廊 → 温暖米黄木质美术馆 + 中央展台升起
    const targetWarmth = isAllRestored(state) ? 1 : 0;
    warmth = THREE.MathUtils.damp(warmth, targetWarmth, 0.52, dt);
    env.applyWarmth(warmth, timeSec, state);

    if (warmth > 0.45 && !document.body.classList.contains('warm')) {
      document.body.classList.add('warm');
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) metaTheme.setAttribute('content', '#f2e4cc');
    } else if (warmth < 0.2 && document.body.classList.contains('warm')) {
      document.body.classList.remove('warm');
    }

    const targetPedestal = isAllRestored(state) ? 1 : 0;
    if (targetPedestal === 1 && !pedestalSoundPlayed && mode === 'play') {
      pedestalSoundPlayed = true;
      audio.playPedestalRise();
    }
    pedestalRise = THREE.MathUtils.damp(pedestalRise, targetPedestal, 0.72, dt);
    env.pedestalRoot.position.y = THREE.MathUtils.lerp(-1.25, 0, pedestalRise);

    // 3. 展台凹槽脉冲与信物悬浮旋转 + 三束暖光
    const allPlaced = isAllRelicsPlaced(state);
    for (let i = 0; i < env.slots.length; i++) {
      const slot = env.slots[i];
      const placed = Boolean(state.placedRelics[slot.id]);
      slot.ringMat.opacity = placed
        ? 0.92
        : (0.28 + 0.35 * Math.sin(timeSec * 3.2 + i * 1.1)) * pedestalRise;

      if (placed) {
        slot.model.rotation.y = timeSec * 0.65 + i * 1.2;
        slot.model.position.y = 0.042 + Math.sin(timeSec * 2.2 + i) * 0.008;
        const targetBeam = allPlaced ? 1.0 : 0.35;
        slot.beamIntensity = THREE.MathUtils.damp(slot.beamIntensity, targetBeam, 1.35, dt);
        slot.beamMat.uniforms.uIntensity.value = slot.beamIntensity;
        slot.beamMat.uniforms.uTime.value = timeSec;
      }
    }

    // 4. 第四面主墙妻子肖像画与题字显影
    if (allPlaced || revealAnimating || state.epilogueCompleted) {
      portraitReveal = THREE.MathUtils.damp(portraitReveal, 1, 0.55, dt);
      env.portraitMat.uniforms.uReveal.value = portraitReveal;
      env.portraitMat.uniforms.uTime.value = timeSec;
      env.portraitFrameMat.opacity = clamp((portraitReveal - 0.15) / 0.85, 0, 1);
      env.portraitSpot.intensity = portraitReveal * 5.2;

      if (portraitReveal > 0.62) {
        inscriptionFade = THREE.MathUtils.damp(inscriptionFade, 1, 0.95, dt);
        env.inscriptionMat.opacity = inscriptionFade;
      }
    }

    // 5. 音频状态推进与靠近未修复画作时的 CRT 雪花静电沙沙声
    let staticProx = 0;
    if (mode === 'play') {
      camera.getWorldPosition(eyeWorld);
      for (const p of env.paintings) {
        const corruption = 1 - p.restoreVisual;
        if (corruption <= 0.05) continue;
        const dist = eyeWorld.distanceTo(p.centerWorld);
        if (dist < 3.6) {
          staticProx = Math.max(staticProx, (1 - dist / 3.6) * corruption);
        }
      }
    }
    audio.setStaticProximity(staticProx);
    audio.setProgress(getRestoredCount(state), warmth);
    audio.update(dt);

    // 6. 玩家控制 / 入画穿越动画
    if (mode === 'play') {
      const xrRay = xr.update(dt, renderer.xr.getCamera(camera));
      if (!xr.isPresenting() && el('narrativeBox').hidden) {
        walkDesktop(dt);
      }
      camera.updateMatrixWorld();
      evaluateFocus(xrRay);
    } else if (mode === 'portal' && portalState) {
      portalState.elapsed += dt;
      const p = clamp(portalState.elapsed / portalState.duration, 0, 1);
      const eased = p * p * (3 - 2 * p);

      portalState.painting.touchVisual = clamp(p * 1.45, 0, 1);
      portalState.painting.shaderMat.uniforms.uTouch.value = portalState.painting.touchVisual;

      playerRig.position.lerpVectors(portalState.startRig, portalState.targetRig, eased * 0.65);
      // 最短角度插值转向画作中心
      let dyaw = portalState.targetYaw - portalState.startYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      camera.rotation.y = portalState.startYaw + dyaw * Math.min(1, eased * 1.6);
      camera.rotation.x = THREE.MathUtils.lerp(portalState.startPitch, 0.04, Math.min(1, eased * 1.5));

      camera.getWorldPosition(eyeWorld);
      paintSwirl.update(p, eyeWorld);

      if (p > 0.34) el('portalWash').classList.add('active');
      if (p > 0.45) el('portalTitle').classList.add('active');

      if (p >= 1) {
        const dest = portalState.chapter.url;
        portalState = null;
        renderer.setAnimationLoop(null);
        location.assign(dest);
        return;
      }
    }

    // 7. 底部 Toast 自动消失
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) el('toast').hidden = true;
    }

    renderer.render(scene, camera);

    // 8. F2 帧率监控
    fpsElapsed += rawDt;
    fpsFrames++;
    if (fpsElapsed >= 0.8) {
      if (!el('stats').hidden) {
        const fps = Math.round(fpsFrames / fpsElapsed);
        el('stats').textContent =
          `FPS ${fps} · Warmth ${(warmth * 100).toFixed(0)}%\n` +
          `Pos ${playerRig.position.x.toFixed(2)}, ${playerRig.position.z.toFixed(2)}`;
      }
      fpsElapsed = 0;
      fpsFrames = 0;
    }
  });

  return { scene, renderer, camera, playerRig };
}
