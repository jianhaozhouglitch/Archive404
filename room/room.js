import * as T from 'three';
import {SparkRenderer,SplatMesh} from '@sparkjsdev/spark';
import {scanRows,entrance,firstLook} from './alignment.js';
import {key,cabinet,vase,bouquet} from './props.js';
import {markChapterRestored} from '../shared/archiveState.js';
import {createLookControls} from '../shared/lookControls.js';
import {ArchiveSFX,bindButtonClicks} from '../shared/sfx.js';
import {NATURAL_VERTICAL_FOV,createCrispSparkOptions,installQualityController} from '../shared/splatQuality.js';

const $=id=>document.getElementById(id);
const aims={
  key:['在红床毯上找一把黄铜钥匙。','捡起钥匙'],
  lock:['用钥匙打开蓝门旁木柜的抽屉。','用钥匙开锁'],
  flowers:['从拉开的抽屉里取出花束。','拿起花束'],
  vase:['把花束插进窗边桌上的蓝花瓶。','将花插入瓶中']
};
// Floor-space footprints of the scanned beds, table and chairs. Coordinates
// refer to the fitted floor frame, not the Blender world origin.
const obstacles=[
  [-3.57,-1.59,3.02,4.22],[.56,2.87,3.01,4.31],
  [-3.54,-2.63,5.31,6.18],[-3.40,-2.95,4.65,5.02],
  [-1.76,-1.27,5.85,6.28],[1.93,2.37,5.82,6.32],
  [-.40,.40,3.06,3.55]
];
function insideObstacle(x,z,b){
  const ax=T.MathUtils.clamp(x,b[0],b[1]),az=T.MathUtils.clamp(z,b[2],b[3]);
  return (x-ax)**2+(z-az)**2<.139**2;
}
export async function start(){
  const canvas=$('view'),renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(NATURAL_VERTICAL_FOV,1,.05,90);
  scene.background=new T.Color(0x586574);scene.add(camera);camera.rotation.order='YXZ';
  camera.position.fromArray(entrance);camera.lookAt(...firstLook);
  const spark=new SparkRenderer(createCrispSparkOptions(renderer,'indoor'));scene.add(spark);
  const quality=installQualityController({spark,camera,renderer,onNotice:msg=>caption(msg,2.6)});
  window.addEventListener('resize',quality.resize);
  $('opening').textContent='正在读取房间扫描，准备窗边的光线…';
  const scan=new SplatMesh({url:'./assets/bedroom.spz?v=4',lod:true,nonLod:true});
  scan.matrixAutoUpdate=false;scan.matrix.set(...scanRows.flat());scene.add(scan);
  await scan.initialized;
  if(!scan.numSplats)throw Error('没有读到高斯点。');
  scene.add(new T.HemisphereLight(0xfff0ce,0x949eaf,2.1));
  const sun=new T.DirectionalLight(0xffedc4,2.1);sun.position.set(-3.5,4,5.2);scene.add(sun);
  const brassKey=key(),chest=cabinet(),bottle=vase(),flowers=bouquet();
  brassKey.position.set(-2.10,.700,3.78);
  chest.root.position.set(0,.038,3.335);bottle.position.set(-3.04,.758,5.55);
  flowers.position.set(-.226,.597,.084);flowers.rotation.set(-1.13,0,-Math.PI/2+.06);
  chest.drawer.add(flowers);scene.add(brassKey,chest.root,bottle);
  const entries={
    key:[brassKey,[0,.01,0],.19],lock:[chest.drawer,[0,.65,.242],.25],
    flowers:[flowers,[0,.27,0],.19],vase:[bottle,[0,.16,0],.19]
  };
  const sfx=new ArchiveSFX('room');
  bindButtonClicks(sfx);
  const updateSfxBtn=()=>{const b=$('sfxBtn');if(b)b.textContent=sfx.muted?'音效：关':'音效：开';};
  updateSfxBtn();
  $('sfxBtn')?.addEventListener('click',()=>{sfx.toggleMute();updateSfxBtn();});
  let stage='key',mode='menu',drawerTime=0,captionTime=0,finishTime=0,active=false,wasActive=false,shatterPlayed=false;
  const down=new Set(),spot=new T.Vector3(),direction=new T.Vector3(),delta=new T.Vector3(),projected=new T.Vector3();
  function change(next){stage=next;active=false;wasActive=false;$('use').hidden=true;$('guide').hidden=true;if(aims[next])$('mission').textContent=aims[next][0];}
  function caption(msg,seconds=2.4){$('caption').textContent=msg;captionTime=seconds;}
  function pocket(item){$('pocket').textContent=item?'随身 · '+item:'';$('pocket').hidden=!item;}
  function inspect(){
    active=false;$('use').hidden=true;$('guide').hidden=true;
    if(mode!=='play'||!entries[stage]){wasActive=false;return;}
    const [obj,offset,radius]=entries[stage];spot.fromArray(offset);obj.localToWorld(spot);
    camera.getWorldDirection(direction);delta.copy(spot).sub(camera.position);
    const d=delta.length(),along=delta.dot(direction);if(along<=0){wasActive=false;return;}
    active=d<=1.82 && delta.lengthSq()-along*along<(radius+d*.035)**2;
    if(active && !wasActive)sfx.playFocusLock();
    wasActive=active;
    if(active){$('use').hidden=false;$('use').lastElementChild.textContent=aims[stage][1];}
    else if(d<4){projected.copy(spot).project(camera);if(Math.abs(projected.x)<.98&&Math.abs(projected.y)<.94){$('guide').hidden=false;$('guide').style.left=(50+50*projected.x)+'%';$('guide').style.top=(50-50*projected.y)+'%';}}
  }
  function interact(){
    inspect();if(!active)return;
    switch(stage){
      case 'key':sfx.playBrassKeyPickup();brassKey.visible=false;pocket('黄铜钥匙');change('lock');break;
      case 'lock':sfx.playDrawerUnlockAndSlide();pocket('');change('opening');$('mission').textContent='抽屉正缓缓拉开。';drawerTime=0;break;
      case 'flowers':
        sfx.playBouquetPickup();
        camera.add(flowers);flowers.position.set(.235,-.31,-.40);flowers.rotation.set(-.24,-.38,-.45);
        pocket('一束向日葵');change('vase');break;
      case 'vase':
        sfx.playFlowersInVase();
        bottle.add(flowers);flowers.position.set(0,.126,0);flowers.rotation.set(0,1.93,-.03);
        pocket('记忆信物 · 黄铜旧钥匙');change('finished');$('mission').textContent='窗边的花已归位，记忆碎片稳定。';caption('记忆信物「黄铜旧钥匙」已归档，准备弹回主展厅…',3.2);
        markChapterRestored('bedroom');
        down.clear();finishTime=0;shatterPlayed=false;break;
    }
  }
  function stand(x,z){
    if(x< -3.29||x>3.29||z<3.30||z>6.06||obstacles.some(b=>insideObstacle(x,z,b)))return false;
    return !insideObstacle(x,z,[-.343,.343,3.45,3.55+chest.drawer.position.z]);
  }
  function walk(dt){
    const turn=Number(down.has('ArrowLeft'))-Number(down.has('ArrowRight'));
    if(turn)camera.rotation.y+=turn*1.65*dt;
    const f=Number(down.has('KeyW')||down.has('ArrowUp'))-Number(down.has('KeyS')||down.has('ArrowDown')),s=Number(down.has('KeyD'))-Number(down.has('KeyA'));
    if(!f&&!s)return;
    const speed=(down.has('ShiftLeft')||down.has('ShiftRight'))?2.8:1.55;
    const t=speed*dt/Math.hypot(f,s),a=camera.rotation.y;
    const dx=(s*Math.cos(a)-f*Math.sin(a))*t,dz=(-s*Math.sin(a)-f*Math.cos(a))*t;
    const n=Math.max(1,Math.ceil(t/.045)),p=camera.position;
    const sx=p.x,sz=p.z;
    for(let i=0;i<n;i++){if(stand(p.x+dx/n,p.z))p.x+=dx/n;if(stand(p.x,p.z+dz/n))p.z+=dz/n;}
    sfx.accumulateStep(Math.hypot(p.x-sx,p.z-sz),'wood');
  }
  const lookControls=createLookControls({
    canvas,camera,pitchLimit:1.48,
    canLook:()=>mode==='play'&&stage!=='finished',
    onUserActivity:()=>sfx.unlock(),
    onClickInteract:()=>interact(),
    onFallbackNotice:msg=>caption(msg,3.6)
  });
  function pause(){if(mode!=='play'||stage==='finished')return;sfx.playPause(true);mode='pause';down.clear();lookControls.reset();$('pause').hidden=false;$('hud').hidden=true;$('resume').focus();}
  function play(){const wasPaused=mode==='pause';sfx.unlock();if(wasPaused)sfx.playPause(false);mode='play';$('cover').hidden=true;$('pause').hidden=true;$('hud').hidden=false;canvas.focus();}
  $('enter').onclick=play;$('resume').onclick=play;
  $('backGallery')?.addEventListener('click',()=>{renderer.setAnimationLoop(null);lookControls.reset();location.assign('../index.html?from=bedroom');});
  document.addEventListener('keydown',e=>{if(e.code==='F2'&&!e.repeat){e.preventDefault();$('stats').hidden=!$('stats').hidden;}if(e.code==='KeyM'&&!e.repeat&&mode!=='menu'){sfx.toggleMute();updateSfxBtn();return;}if(mode!=='play')return;sfx.unlock();down.add(e.code);if(e.code.startsWith('Arrow'))e.preventDefault();if(e.repeat)return;if(e.code==='KeyL'){sfx.playUiClick();lookControls.toggleLock();return;}if(e.code==='KeyE')interact();if(e.code==='Escape')pause();});
  document.addEventListener('keyup',e=>down.delete(e.code));window.addEventListener('blur',()=>{down.clear();lookControls.reset();});document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  let prev=0,frames=0,elapsed=0,slow=0;
  change('key');$('opening').textContent='正在显现房间…';
  renderer.setAnimationLoop(time=>{
    const raw=(time-(prev||time))/1000,dt=Math.min(.09,raw);prev=time;
    if(mode==='play'){
      if(stage!=='finished')walk(dt);
      if(stage==='opening'){
        drawerTime=Math.min(1,drawerTime+dt*1.35);
        const shift=.34*(.5-.5*Math.cos(drawerTime*Math.PI));
        const p=camera.position;
        if(insideObstacle(p.x,p.z,[-.343,.343,3.45,3.55+shift]))p.z=3.55+shift+.142;
        chest.drawer.position.z=shift;
        if(drawerTime>=1)change('flowers');
      }
      if(captionTime>0&&(captionTime-=dt)<=0)$('caption').textContent='';
      if(stage==='finished'){
        finishTime+=dt;
        if(finishTime>1.7){$('transition').hidden=false;if(!shatterPlayed){shatterPlayed=true;sfx.playRoomShatterReturn();}}
        if(finishTime>3.4){mode='leaving';renderer.setAnimationLoop(null);lookControls.reset();location.assign('../index.html?from=bedroom&justRestored=bedroom');return;}
      }
    }
    camera.updateMatrixWorld();inspect();renderer.render(scene,camera);
    if(mode==='menu' && $('enter').disabled && spark.activeSplats>0 && spark.orderingTexture){
      $('opening').textContent='午后的光，落在一间安静的卧室里。';
      $('enter').disabled=false;
    }
    frames++;elapsed+=raw;if(elapsed>1){const fps=frames/elapsed;
      if(mode==='play'&&fps<15)slow++;else slow=0;
      if(slow>=3){quality.gentleFpsGuard(fps);slow=0;}
      if(!$('stats').hidden)$('stats').textContent='FPS '+Math.round(fps)+' · '+scan.numSplats.toLocaleString()+' splats · F3 切换抗畸变档位';
      frames=0;elapsed=0;
    }
  });
  return {camera,scene};
}
