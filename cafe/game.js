import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { CAL, installDoorOpening } from './calibration.js';
import { loadPatron, makePot, makeCup, makeRing, makeDoor, makeDoorwayFrame } from './models.js';
import { markChapterRestored } from '../shared/archiveState.js';
import { createLookControls } from '../shared/lookControls.js';
import { ArchiveSFX, bindButtonClicks } from '../shared/sfx.js';
import { NATURAL_VERTICAL_FOV, createCrispSparkOptions, installQualityController } from '../shared/splatQuality.js';

const el = id => document.getElementById(id);
const clamp = THREE.MathUtils.clamp;
const up = new THREE.Vector3(0, 1, 0);
const canvas = el('view');
const keys = new Set();
const scanFile = './assets/01-splats-1(1).spz?v=21';
const instructions = {
  door: '沿右侧人行道绕过街角，推开酒馆侧门。',
  enter: '跨过门槛，走进酒馆。',
  greet: '走到吧台前，和里面的女士说话。',
  pot: '在吧台上找到咖啡壶。',
  cup: '把咖啡倒进她面前的白瓷杯。',
  pouring: '为她倒一杯热咖啡。',
  company: '回到杯子前，隔着吧台陪她一会儿。',
  hands: '轻轻握住她的双手。',
  ring: '收下她留在吧台上的银戒指。',
  end: '银戒指已归档。'
};

function insidePolygon(x, z, polygon) {
  let inside = false;
  for (let i=0, j=polygon.length-1; i<polygon.length; j=i++) {
    const [ax, az] = polygon[i], [bx, bz] = polygon[j];
    if ((az > z) !== (bz > z) && x < (bx-ax)*(z-az)/(bz-az)+ax) inside = !inside;
  }
  return inside;
}

function pointSegmentDistance(x, z, ax, az, bx, bz) {
  const dx=bx-ax, dz=bz-az;
  const t=clamp(((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz || 1),0,1);
  return Math.hypot(x-ax-t*dx,z-az-t*dz);
}

export async function startGame() {
  const renderer = new THREE.WebGLRenderer({canvas, antialias:true, powerPreference:'high-performance'});
  const camera = new THREE.PerspectiveCamera(NATURAL_VERTICAL_FOV,1,0.05,450);
  camera.rotation.order = 'YXZ';
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111816);
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xffead3,0x89725c,1.75));
  const keyLight = new THREE.DirectionalLight(0xffe7c3,2.0);
  keyLight.position.set(-3,7,4);
  scene.add(keyLight);
  const spark = new SparkRenderer(createCrispSparkOptions(renderer, 'indoor'));
  scene.add(spark);
  const quality = installQualityController({spark, camera, renderer});
  window.addEventListener('resize', quality.resize);
  el('status').textContent = '正在读取街角扫描并生成远近细节…';
  const scan = new SplatMesh({url:scanFile,lod:true,nonLod:true,enableLod:false});
  scan.matrixAutoUpdate = false;
  scan.matrix.fromArray(CAL.scanMatrix);
  scan.matrixWorldNeedsUpdate = true;
  scene.add(scan);
  const [, patron] = await Promise.all([scan.initialized,loadPatron()]);
  if (!scan.numSplats) throw new Error('未读取到高斯点。');
  installDoorOpening(scan,scene);
  camera.position.fromArray(CAL.spawn);
  camera.lookAt(new THREE.Vector3(...CAL.lookAt));
  const place = (object, anchor) => {
    object.position.fromArray(anchor.position);
    object.rotation.y = anchor.yaw || 0;
    scene.add(object);
    return object;
  };
  const door=place(makeDoor(CAL.door.width,CAL.door.height),CAL.door);
  scene.add(makeDoorwayFrame(CAL.door, CAL.floorY));
  const woman=place(patron,CAL.woman);
  const pot=place(makePot(),CAL.pot), cup=place(makeCup(),CAL.cup), ring=place(makeRing(),CAL.ring);
  ring.visible=false;
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(.009,.012,1,12),new THREE.MeshStandardMaterial({color:0x4e230e,roughness:.32}));
  stream.visible=false;
  scene.add(stream);
  const lamp=new THREE.PointLight(0xffbc72,0,6,1.5);
  lamp.position.copy(cup.position).add(new THREE.Vector3(.12,1.4,.25));
  scene.add(lamp);
  const hands=woman.userData.hands;
  const sfx = new ArchiveSFX('cafe');
  bindButtonClicks(sfx);
  const updateSfxBtn = () => { const b = el('sfxBtn'); if (b) b.textContent = sfx.muted ? '音效：关' : '音效：开'; };
  updateSfxBtn();
  el('sfxBtn')?.addEventListener('click', () => { sfx.toggleMute(); updateSfxBtn(); });
  let offeringHands=false, indoor=false, lastFocusId=null;
  let mode='menu', step='door', dialogue=[], dialogueDone, doorProgress=0, pourTime=0;
  let open=false, left=false, right=false, last=0, fps=0;
  const vector=new THREE.Vector3(), facing=new THREE.Vector3(), screenPoint=new THREE.Vector3();
  const eye=camera.position, playerRadius=.17;
  const doorYaw=CAL.door.yaw || 0, doorTurn=CAL.door.openAngle ?? -Math.PI*.5;
  const [hx,,hz]=CAL.door.position, width=CAL.door.width;
  const panelDepth=(x,z) => Math.sin(doorYaw)*(x-hx)+Math.cos(doorYaw)*(z-hz);
  const panelAlong=(x,z) => Math.cos(doorYaw)*(x-hx)-Math.sin(doorYaw)*(z-hz);
  function canStand(x,z) {
    // The walkable polygon already includes player clearance. Obstacle polygons describe actual edges.
    if (!CAL.walkable.some(p=>insidePolygon(x,z,p))) return false;
    for (const [dx,dz] of footprint) {
      const sx=x+dx,sz=z+dz;
      if (CAL.obstacles.some(p=>insidePolygon(sx,sz,p))) return false;
    }
    const a=door.rotation.y;
    return pointSegmentDistance(x,z,hx,hz,hx+width*Math.cos(a),hz-width*Math.sin(a))>playerRadius+.018;
  }
  const footprint=[[0,0],[playerRadius,0],[-playerRadius,0],[0,playerRadius],[0,-playerRadius]];
  function setStep(next) {
    step=next;
    el('mission').textContent=instructions[step];
  }
  function move(dx,dz) {
    const oldX=eye.x,oldZ=eye.z;
    // Slide along glass, the counter edge, or the door leaf.
    if(canStand(eye.x+dx,eye.z)) eye.x+=dx;
    if(canStand(eye.x,eye.z+dz)) eye.z+=dz;
    if(step==='enter') {
      const before=panelDepth(oldX,oldZ), after=panelDepth(eye.x,eye.z);
      if(before*after<=0 && Math.abs(before-after)>.000001) {
        const t=before/(before-after);
        const along=panelAlong(oldX+(eye.x-oldX)*t,oldZ+(eye.z-oldZ)*t);
        if (along>=-.12 && along<=width+.12) { indoor=true; sfx.setCafeIndoor(true); setStep('greet'); }
      }
    }
    sfx.accumulateStep(Math.hypot(eye.x-oldX,eye.z-oldZ), indoor ? 'wood' : 'pavement');
  }
  function walk(dt) {
    const turn=Number(keys.has('ArrowLeft'))-Number(keys.has('ArrowRight'));
    if(turn) camera.rotation.y+=turn*1.65*dt;
    const ahead=Number(keys.has('KeyW')||keys.has('ArrowUp'))-Number(keys.has('KeyS')||keys.has('ArrowDown'));
    const strafe=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
    if(!ahead&&!strafe) return;
    const speed=(keys.has('ShiftLeft')||keys.has('ShiftRight'))?3.6:2;
    const yaw=camera.rotation.y, scale=speed*dt/Math.hypot(ahead,strafe);
    const dx=(Math.cos(yaw)*strafe-Math.sin(yaw)*ahead)*scale;
    const dz=(-Math.sin(yaw)*strafe-Math.cos(yaw)*ahead)*scale;
    const increments=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.075));
    for(let i=0;i<increments;i++) move(dx/increments,dz/increments);
  }
  function nextLine() {
    if (!dialogue.length) {
      el('subtitle').hidden=true;
      const done=dialogueDone;
      dialogueDone=null;
      done?.();
      return;
    }
    sfx.playDialogueAdvance();
    const [speaker,text]=dialogue.shift();
    el('speaker').textContent=speaker;
    el('line').textContent=text;
    el('subtitle').hidden=false;
  }
  function say(lines, done) {
    dialogue=[...lines];dialogueDone=done;
    nextLine();
  }
  function finish() {
    markChapterRestored('nighthawks');
    sfx.playInkTideFade();
    mode='end';
    keys.clear();lookControls.reset();el('hud').hidden=true;el('end').hidden=false;
    (el('returnGallery') || el('restart')).focus();
  }
  function restore() {
    sfx.playWarmthRestore();
    lamp.intensity=3;
    el('warmth').style.opacity='1';
    ring.visible=true;
    setStep('ring');
    say([['档案记录','你的手轻轻覆在她的手背上。'],['档案记录','暖黄色的灯光重新亮起。她终于抬起头，对你露出微笑。']]);
  }
  function use(id) {
    switch(id) {
      case 'door':
        sfx.playCafeDoorOpen();
        open=true;setStep('enter');break;
      case 'greet':
        say([['档案记录','她低着头，像是没有听见你进来。'],['吧台旁的女士','你还记得，我喝咖啡从来不加糖吗？']],()=>setStep('pot'));break;
      case 'pot':
        sfx.playCoffeePotPickup();
        camera.add(pot);pot.position.set(.23,-.22,-.48);pot.rotation.set(0,-.55,-.12);setStep('cup');break;
      case 'cup':
        sfx.playCoffeePour();
        scene.add(pot);pot.rotation.set(0,0,0);pourTime=0;setStep('pouring');break;
      case 'company':
        offeringHands=true;
        say([['档案记录','她隔着吧台，缓缓向你伸出双手。'],['吧台旁的女士','可以再陪我一会儿吗？']],()=>setStep('hands'));break;
      case 'left':
      case 'right':
        if(id==='left') left=true; else right=true;
        if(left && right) restore(); else { sfx.playHoldOneHand(); el('mission').textContent=left?'握住她的右手。':'握住她的左手。'; }
        break;
      case 'ring':
        sfx.playSilverRingPickup();
        ring.visible=false;setStep('end');
        say([['吧台旁的女士','没关系的，忘了我也没关系。'],['档案记录','你低头看见吧台上留下的银戒指。'],['档案记录','有些爱，即使记忆消失，也仍然存在。']],finish);break;
    }
  }
  const spot=(id,object,offset,label,zone=.22,range=2.25)=>({id,object,offset:new THREE.Vector3(...offset),label,zone,range,point:new THREE.Vector3()});
  const targets={
    door:spot('door',door,[width*.72,CAL.door.height*.5,0],'推开酒馆的门',width*.55,2.9),
    greet:spot('greet',woman,[0,1.44,0],'和她说话',.5,2.6),
    pot:spot('pot',pot,[0,.13,0],'拿起咖啡壶'),
    cup:spot('cup',cup,[0,.06,0],'倒一杯热咖啡'),
    company:spot('company',woman,[0,1.44,0],'陪她一会儿',.5,2.6),
    left:spot('left',hands.left,[0,0,0],'握住她的左手',.18),
    right:spot('right',hands.right,[0,0,0],'握住她的右手',.18),
    ring:spot('ring',ring,[0,.02,0],'收起银戒指',.18)
  };
  let focus=null;
  function updateTargets(ray){
    focus=null;
    const marker=el('marker'),hint=el('hint');
    if(mode!=='play'||!el('subtitle').hidden){marker.hidden=true;hint.hidden=true;return;}
    let best=Infinity, guide=null, guideDistance=Infinity;
    if(ray) facing.copy(ray.direction).normalize();
    else camera.getWorldDirection(facing);
    const origin=ray?.origin || eye;
    for(const target of Object.values(targets)){
      if(step==='hands'? !((target.id==='left'&&!left)||(target.id==='right'&&!right)) : target.id!==step) continue;
      target.point.copy(target.offset);target.object.localToWorld(target.point);
      vector.copy(target.point).sub(origin);
      const distance=vector.length(),along=vector.dot(facing);
      if(along<=0) continue;
      const miss=Math.sqrt(Math.max(0,distance*distance-along*along));
      if(distance<target.range && miss<target.zone+distance*.035 && miss<best) {focus=target;best=miss;}
      if(distance<6 && distance<guideDistance) {guide=target;guideDistance=distance;}
    }
    if(guide && !focus){
      screenPoint.copy(guide.point).project(camera);
      marker.hidden=Math.abs(screenPoint.x)>.98||Math.abs(screenPoint.y)>.95||screenPoint.z>1;
      marker.style.left=((screenPoint.x+1)*50)+'%';marker.style.top=((1-screenPoint.y)*50)+'%';
    }else marker.hidden=true;
    hint.hidden=!focus;
    const focusId = focus ? focus.id : null;
    if (focusId && focusId !== lastFocusId) sfx.playFocusLock();
    lastFocusId = focusId;
    if(focus) hint.lastElementChild.textContent=focus.label;
  }
  function interact(ray){
    if(mode!=='play') return;
    if(!el('subtitle').hidden){nextLine();return;}
    updateTargets(ray);if(focus) use(focus.id);
  }
  const lookControls = createLookControls({
    canvas,
    camera,
    pitchLimit: 1.47,
    canLook: () => mode === 'play',
    onUserActivity: () => sfx.unlock(),
    onClickInteract: () => interact()
  });
  function pause(){
    if(mode!=='play') return;
    sfx.playPause(true);
    mode='pause';keys.clear();lookControls.reset();
    el('pause').hidden=false;el('hud').hidden=true;
    el('resume').focus();
  }
  async function play(){
    const wasPaused = mode === 'pause';
    sfx.unlock();
    if (wasPaused) sfx.playPause(false);
    scan.enableLod=true;
    mode='play';el('hud').hidden=false;el('menu').hidden=true;el('pause').hidden=true;
    canvas.focus();
  }
  el('enter').onclick=play;el('resume').onclick=play;
  el('restart').onclick=()=>location.reload();
  el('coverBack')?.addEventListener('click',()=>location.assign('../index.html?from=nighthawks'));
  el('backGallery')?.addEventListener('click',()=>{lookControls.reset();location.assign('../index.html?from=nighthawks');});
  el('returnGallery')?.addEventListener('click',()=>{lookControls.reset();location.assign('../index.html?from=nighthawks&justRestored=nighthawks');});
  el('subtitle').onclick=()=>interact();
  window.addEventListener('blur',()=>{keys.clear();lookControls.reset();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden) pause();});
  document.addEventListener('keydown',event=>{
    if(event.code==='F2' && !event.repeat){event.preventDefault();el('stats').hidden=!el('stats').hidden;}
    if(event.code==='KeyM' && !event.repeat && mode!=='menu'){sfx.toggleMute();updateSfxBtn();return;}
    if(mode!=='play') return;
    sfx.unlock();
    keys.add(event.code);
    if(event.code.startsWith('Arrow')) event.preventDefault();
    if(event.repeat) return;
    if(event.code==='KeyL'){sfx.playUiClick();lookControls.toggleLock();return;}
    if(event.code==='Escape') pause();
    if(event.code==='KeyE') interact();
  });
  document.addEventListener('keyup',event=>keys.delete(event.code));
  function pour(dt){
    pourTime+=dt;
    const tilt=Math.sin(Math.min(1,pourTime/1.65)*Math.PI)*.98;
    pot.rotation.set(0,0,-tilt);
    pot.position.copy(cup.position).add(vector.set(-.22,.18+.04*tilt,0));
    const spout=pot.localToWorld(vector.set(.095,.2,0));
    const end=screenPoint.copy(cup.position);
    end.y+=.075;
    stream.position.copy(spout).add(end).multiplyScalar(.5);
    stream.scale.y=spout.distanceTo(end);
    stream.quaternion.setFromUnitVectors(up,spout.sub(end).normalize());
    stream.visible=tilt>.4;
    if(pourTime>.8) cup.userData.liquid.visible=true;
    if(pourTime>=1.65) {
      stream.visible=false;
      pot.position.fromArray(CAL.pot.position);pot.rotation.set(0,CAL.pot.yaw||0,0);
      setStep('company');
      say([['档案记录','热咖啡的香气在空气中散开。她的肩膀轻轻动了一下。']]);
    }
  }
  let elapsed=0, frames=0, slowWindows=0;
  renderer.setAnimationLoop(time=>{
    const raw=(time-(last||time))/1000, dt=clamp(raw,0,.085);last=time;
    if(mode==='play'){
      const bow = step==='greet' || step==='pouring' || step==='company' || step==='hands';
      const lift = offeringHands && (step==='company' || step==='hands');
      woman.userData.pose(dt, Number(bow), Number(lift));
      if(el('subtitle').hidden && step!=='pouring') walk(dt);
      if(open && doorProgress<1){doorProgress=Math.min(1,doorProgress+dt*1.5);door.rotation.y=doorYaw+doorTurn*(1-Math.cos(doorProgress*Math.PI))/2;}
      if(step==='pouring') pour(dt);
    }
    camera.updateMatrixWorld();
    updateTargets();
    renderer.render(scene,camera);
    elapsed+=raw;frames++;
    if(elapsed>=1){
      fps=frames/elapsed;frames=0;elapsed=0;
      if(mode==='play' && fps<15) slowWindows++;else slowWindows=0;
      if(slowWindows>=3){
        quality.gentleFpsGuard(fps);slowWindows=0;
      }
      if(!el('stats').hidden) el('stats').textContent='FPS '+fps.toFixed(0)+' · '+scan.numSplats.toLocaleString()+' splats · F3 切换抗畸变档位\nXYZ '+eye.toArray().map(n=>n.toFixed(2)).join('  ')+'\n'+canvas.width+' × '+canvas.height;
    }
  });
  setStep('door');
  el('status').textContent='街角还亮着灯。';
  el('enter').disabled=false;
  console.info('Archive404 scene ready',{splats:scan.numSplats,spawn:CAL.spawn});
  // Spatial input adapters can submit a world-space controller or gaze ray.
  // All input paths share the same focus, range, dialogue and quest checks.
  return {scene,renderer,camera,actions:{interact,pause}};
}
