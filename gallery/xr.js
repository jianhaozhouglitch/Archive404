import * as THREE from 'three';

/**
 * WebXR VR 兼容适配器
 * - 检测当前浏览器/头显是否支持 immersive-vr
 * - 提供双控制器激光射线瞄准、扳机键交互、摇杆漫游
 * - 支持直接伸手（手柄贴近画作表面）触发“贴掌入画”
 */
export function setupWebXR({ renderer, playerRig, onInteractRay, onMoveDelta, onSessionChange, onProximityCheck }) {
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');

  const controllers = [];
  const tempMatrix = new THREE.Matrix4();
  const rayOrigin = new THREE.Vector3();
  const rayDir = new THREE.Vector3();
  const handWorld = new THREE.Vector3();

  function buildController(index) {
    const controller = renderer.xr.getController(index);
    // 极简柔和激光射线
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -4.5)
    ]);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xcfe0f2,
      transparent: true,
      opacity: 0.62
    });
    const line = new THREE.Line(lineGeo, lineMat);
    line.name = 'xr-ray';
    controller.add(line);

    // 极简手部光球指示
    const palmOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.032, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xfff3dc, transparent: true, opacity: 0.72 })
    );
    controller.add(palmOrb);

    controller.addEventListener('selectstart', () => {
      tempMatrix.identity().extractRotation(controller.matrixWorld);
      rayOrigin.setFromMatrixPosition(controller.matrixWorld);
      rayDir.set(0, 0, -1).applyMatrix4(tempMatrix).normalize();
      onInteractRay?.({ origin: rayOrigin.clone(), direction: rayDir.clone() });
    });

    playerRig.add(controller);
    controllers.push(controller);
  }

  buildController(0);
  buildController(1);

  let currentSession = null;
  let supported = false;
  let turnCooldown = 0;

  async function detectSupport() {
    if (!('xr' in navigator) || !navigator.xr) {
      supported = false;
      return false;
    }
    try {
      supported = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      supported = false;
    }
    return supported;
  }

  async function toggleVR() {
    if (!supported || !navigator.xr) return false;
    if (currentSession) {
      await currentSession.end();
      return false;
    }
    const session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking']
    });
    currentSession = session;
    session.addEventListener('end', () => {
      currentSession = null;
      onSessionChange?.(false);
    });
    await renderer.xr.setSession(session);
    onSessionChange?.(true);
    return true;
  }

  function update(dt, xrCamera) {
    if (!renderer.xr.isPresenting) return null;
    const session = renderer.xr.getSession();
    if (!session) return null;

    if (turnCooldown > 0) turnCooldown -= dt;

    let forwardInput = 0;
    let strafeInput = 0;
    let activeRay = null;

    for (const source of session.inputSources) {
      const gp = source.gamepad;
      if (gp && gp.axes && gp.axes.length >= 4) {
        const ax = gp.axes[2] || 0;
        const ay = gp.axes[3] || 0;
        if (source.handedness === 'left') {
          if (Math.abs(ax) > 0.16) strafeInput += ax;
          if (Math.abs(ay) > 0.16) forwardInput -= ay;
        } else if (source.handedness === 'right' && turnCooldown <= 0) {
          if (Math.abs(ax) > 0.65) {
            playerRig.rotation.y -= Math.sign(ax) * (Math.PI / 6);
            turnCooldown = 0.28;
          }
        }
      }
    }

    if (forwardInput !== 0 || strafeInput !== 0) {
      const headDir = new THREE.Vector3();
      xrCamera.getWorldDirection(headDir);
      headDir.y = 0;
      if (headDir.lengthSq() > 0.0001) headDir.normalize();
      const headRight = new THREE.Vector3(-headDir.z, 0, headDir.x);
      const speed = 1.95 * dt;
      const dx = (headDir.x * forwardInput + headRight.x * strafeInput) * speed;
      const dz = (headDir.z * forwardInput + headRight.z * strafeInput) * speed;
      onMoveDelta?.(dx, dz);
    }

    // 优先取右手射线做高亮瞄准，同时检查双手是否直接贴近画布
    for (let i = controllers.length - 1; i >= 0; i--) {
      const c = controllers[i];
      handWorld.setFromMatrixPosition(c.matrixWorld);
      if (handWorld.lengthSq() > 0.0001) {
        onProximityCheck?.(handWorld);
        if (!activeRay) {
          tempMatrix.identity().extractRotation(c.matrixWorld);
          rayDir.set(0, 0, -1).applyMatrix4(tempMatrix).normalize();
          activeRay = { origin: handWorld.clone(), direction: rayDir.clone() };
        }
      }
    }

    return activeRay;
  }

  return {
    detectSupport,
    toggleVR,
    update,
    isPresenting: () => renderer.xr.isPresenting,
    isSupported: () => supported
  };
}
