import * as T from 'three';
import {SparkRenderer,SplatMesh} from '@sparkjsdev/spark';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {markChapterRestored} from '../shared/archiveState.js';
import {createLookControls} from '../shared/lookControls.js';
import {ArchiveSFX,bindButtonClicks} from '../shared/sfx.js';
import {NATURAL_VERTICAL_FOV,createCrispSparkOptions,installQualityController} from '../shared/splatQuality.js';

const $=id=>document.getElementById(id);
const clamp=T.MathUtils.clamp;

function makeTicket(){
  const paper=document.createElement('canvas');paper.width=512;paper.height=252;
  const g=paper.getContext('2d');g.fillStyle='#dfcba2';g.fillRect(0,0,512,252);
  g.strokeStyle='#7f4730';g.lineWidth=3;g.strokeRect(12,12,488,228);
  g.fillStyle='#59351f';g.textAlign='center';g.font='italic 78px Georgia';g.fillText('Phillies',256,120);
  g.font='23px Georgia';g.fillText('ONE CUP OF COFFEE',256,180);
  const map=new T.CanvasTexture(paper);map.colorSpace=T.SRGBColorSpace;
  const mesh=new T.Mesh(new T.BoxGeometry(.55,.27,.015),new T.MeshBasicMaterial({map,color:0xfff4d3}));
  mesh.name='coffee-ticket';return mesh;
}

export async function start(){
  const canvas=$('view'),renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(NATURAL_VERTICAL_FOV,1,.06,210);
  camera.rotation.order='YXZ';scene.background=new T.Color(0xb5c7d5);

  const spark=new SparkRenderer(createCrispSparkOptions(renderer,'golconda'));scene.add(spark);
  const quality=installQualityController({spark,camera,renderer,onNotice:msg=>{$('caption').textContent=msg;}});
  addEventListener('resize',quality.resize);
  const scan=new SplatMesh({url:'./assets/golconda.spz?v=10',lod:true,nonLod:true});scene.add(scan);
  const [fit,model,atlas,paving]=await Promise.all([
    fetch('./survey.json?v=4').then(r=>r.json()),
    new GLTFLoader().loadAsync('./assets/bowler.glb'),
    new T.TextureLoader().loadAsync('./assets/knight.webp'),
    new T.TextureLoader().loadAsync('./assets/courtyard-paving.webp'),
    scan.initialized
  ]);
  scan.matrixAutoUpdate=false;scan.matrix.set(...fit.matrix);scan.matrixWorldNeedsUpdate=true;
  // The rectified, photographed paving and the walking surface share y=0.
  paving.colorSpace=T.SRGBColorSpace;paving.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
  const ground=new T.Mesh(new T.PlaneGeometry(38,35.4),new T.MeshBasicMaterial({map:paving}));
  ground.name='courtyard-paving';ground.rotation.set(-Math.PI/2,0,Math.PI);ground.position.set(-.12,0,.26);scene.add(ground);

  const sky=new T.Mesh(new T.SphereGeometry(170,32,16),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,
    uniforms:{low:{value:new T.Color(0xd0d1cb)},high:{value:new T.Color(0x789db9)}},
    vertexShader:'varying vec3 dir;void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec3 dir;uniform vec3 low,high;void main(){gl_FragColor=vec4(mix(low,high,smoothstep(-.12,.87,normalize(dir).y)),1.);\n#include <colorspace_fragment>\n}'
  }));
  sky.renderOrder=-100;scene.add(sky);
  scene.add(new T.HemisphereLight(0xfff8eb,0xa29b90,1.9));
  const sun=new T.DirectionalLight(0xffe7c4,1.55);sun.position.set(-9,20,11);scene.add(sun);

  atlas.colorSpace=T.SRGBColorSpace;atlas.generateMipmaps=false;atlas.minFilter=T.LinearFilter;atlas.repeat.set(1/6,1/5);
  const knight=new T.Mesh(new T.PlaneGeometry(.92,2.07),new T.MeshBasicMaterial({map:atlas,alphaTest:.42,side:T.DoubleSide}));
  knight.name='stationary-guide';
  knight.position.fromArray(fit.guide);knight.position.y=1.02;scene.add(knight);

  const flyers=[],real=Math.floor(Math.random()*25);
  for(let i=0;i<25;i++){
    const figure=model.scene.clone(true),col=i%5,row=Math.floor(i/5);
    figure.name='bowler-'+i;
    figure.position.set((col-2)*5.1+Math.sin(i*11.2),4.1+((row*3+col*2)%5)*2.15+Math.sin(i*.9)*.65,(row-2)*4.7+Math.cos(i*2.6));
    figure.rotation.y=(i*2.39)%(2*Math.PI);
    figure.traverse(o=>{if(o.isMesh)o.material=o.material.clone();});
    scene.add(figure);flyers.push({figure,base:figure.position.clone(),fade:0,gone:false});
  }
  const ticket=makeTicket();scene.add(ticket);ticket.visible=false;
  const glint=new T.Mesh(new T.SphereGeometry(.039,10,8),new T.MeshBasicMaterial({color:0xffda86}));
  glint.position.set(.216,.89,.04);flyers[real].figure.add(glint);

  const sfx=new ArchiveSFX('golconda');
  bindButtonClicks(sfx);
  const updateSfxBtn=()=>{const b=$('sfxBtn');if(b)b.textContent=sfx.muted?'音效：关':'音效：开';};
  updateSfxBtn();
  $('sfxBtn')?.addEventListener('click',()=>{sfx.toggleMute();updateSfxBtn();});

  const ray=new T.Raycaster(),ndc=new T.Vector2(),keys=new Set();
  const entry=new T.Vector3().fromArray(fit.gate),threshold=new T.Vector3().fromArray(fit.threshold);
  entry.y=threshold.y=1.62;
  camera.position.copy(entry);camera.lookAt(knight.position.x,1.42,knight.position.z);

  let phase='entry',mode='menu',clock=0,entryTime=0,endTime=0,removed=0,gateSoundPlayed=false,lastFocusKey=null;
  function text(message){$('caption').textContent=message;}

  const lookControls=createLookControls({
    canvas,camera,pitchLimit:1.52,
    canLook:()=>mode==='play'&&phase!=='entry'&&phase!=='leaving',
    onUserActivity:()=>sfx.unlock(),
    onClickInteract:e=>{
      if(mode!=='play')return;
      if(lookControls.isLocked()||!e){
        pick(new T.Vector2(0,0));
      }else{
        pick(new T.Vector2((e.clientX/innerWidth)*2-1,1-(e.clientY/innerHeight)*2));
      }
    },
    onFallbackNotice:msg=>text(msg)
  });

  function setMode(next){
    const prevMode=mode;
    mode=next;keys.clear();
    $('cover').hidden=next!=='menu';
    $('pause').hidden=next!=='pause';
    $('hud').hidden=next!=='play';
    if(next==='play'){
      sfx.unlock();
      if(prevMode==='pause')sfx.playPause(false);
      if(phase==='entry'&&!gateSoundPlayed){gateSoundPlayed=true;sfx.playGolcondaGateEnter();}
      canvas.focus();
    }else{
      if(next==='pause'&&prevMode==='play')sfx.playPause(true);
      lookControls.reset();
    }
  }
  function pause(){if(mode==='play'&&phase!=='leaving')setMode('pause');}
  function intro(){
    phase='intro';
    sfx.playDialogueAdvance();
    $('mission').textContent='听贺波先生说话';
    text('贺波先生　「在这里，你可以飞。按住 E 上升，Q 下降。\n戴礼帽的人里，只有一位带着咖啡券。留意那一点金光。」');
  }
  function hunt(){
    phase='hunt';
    sfx.playGolcondaTakeoff();
    text('');
    $('mission').textContent='在人群中找到带着咖啡券的人';
    $('count').textContent='E 上升 · Q 下降 · WASD 移动 · 按住鼠标拖动环顾 · 左键点选';
  }

  function hit(point){
    ray.setFromCamera(point,camera);
    if(phase==='ticket'){return ray.intersectObject(ticket).length?'ticket':null;}
    if(phase!=='hunt')return null;
    let best=null,distance=Infinity;
    for(const f of flyers){
      if(f.gone)continue;
      const center=f.figure.position.clone();center.y+=.90;
      if(ray.ray.distanceSqToPoint(center)>1.25)continue;
      const result=ray.intersectObject(f.figure,true)[0];
      if(result&&result.distance<distance){best=f;distance=result.distance;}
    }
    return best;
  }

  function pick(point){
    if(mode!=='play')return;
    if(phase==='intro'){hunt();return;}
    const target=hit(point);if(!target)return;
    if(target==='ticket'){
      phase='leaving';keys.clear();
      sfx.playTicketCollect();
      markChapterRestored('golconda');
      text('已收下 Phillies 咖啡券 · 记忆信物已归档');
      $('use').hidden=true;
      $('mission').textContent='信物已归档，准备弹回主展厅…';
      return;
    }
    target.gone=true;target.fade=1;
    if(target===flyers[real]){
      sfx.playGolcondaTrueFind();
      phase='ticket';
      ticket.position.copy(target.figure.position);ticket.position.y+=1.18;ticket.visible=true;
      $('mission').textContent='点选咖啡券，完成本关';
      $('count').textContent='';
      text('他的身影散开，留下一张印着 Phillies 的咖啡券。');
    }else{
      sfx.playBowlerVanish();
      $('count').textContent='已消散 '+(++removed)+' 位 · E 上升 / Q 下降';
    }
  }

  $('enter').onclick=()=>setMode('play');
  $('resume').onclick=()=>setMode('play');
  $('backGallery')?.addEventListener('click',()=>{renderer.setAnimationLoop(null);lookControls.reset();location.assign('../index.html?from=golconda');});
  $('returnNow')?.addEventListener('click',()=>{renderer.setAnimationLoop(null);lookControls.reset();location.assign('../index.html?from=golconda&justRestored=golconda');});

  document.addEventListener('keydown',e=>{
    if(e.code==='KeyM'&&!e.repeat&&mode!=='menu'){sfx.toggleMute();updateSfxBtn();return;}
    if(mode!=='play')return;
    sfx.unlock();
    if(e.code==='Escape'){pause();return;}
    if(e.code==='KeyL'&&!e.repeat){sfx.playUiClick();lookControls.toggleLock();return;}
    if(e.code.startsWith('Arrow'))e.preventDefault();
    keys.add(e.code);
    if(e.code==='Enter'&&phase==='intro')hunt();
  });
  document.addEventListener('keyup',e=>keys.delete(e.code));
  addEventListener('blur',()=>{keys.clear();lookControls.reset();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});

  function fly(dt){
    const turn=+keys.has('ArrowLeft')-+keys.has('ArrowRight');
    if(turn)camera.rotation.y+=turn*1.65*dt;
    const fw=(+keys.has('KeyW')||+keys.has('ArrowUp'))-(+keys.has('KeyS')||+keys.has('ArrowDown'));
    const side=+keys.has('KeyD')-+keys.has('KeyA');
    const vertical=+keys.has('KeyE')-+keys.has('KeyQ');
    const speedVal=keys.has('ShiftLeft')||keys.has('ShiftRight')?8:4.3;
    const p=camera.position;
    const oldX=p.x,oldY=p.y,oldZ=p.z;
    if(fw||side||vertical){
      const step=speedVal*dt/Math.max(1,Math.hypot(fw,side,vertical));
      const a=camera.rotation.y;
      p.x=clamp(p.x+(side*Math.cos(a)-fw*Math.sin(a))*step,fit.west,fit.east);
      p.z=clamp(p.z+(-side*Math.sin(a)-fw*Math.cos(a))*step,fit.far,fit.near);
      p.y=clamp(p.y+vertical*step,1.62,16);
    }
    const horizDist=Math.hypot(p.x-oldX,p.z-oldZ);
    const totalSpeed=Math.hypot(p.x-oldX,p.y-oldY,p.z-oldZ)/Math.max(dt,.001);
    const altRatio=clamp((p.y-1.62)/12,0,1);
    sfx.setGolcondaFlight(altRatio,clamp(totalSpeed/8,0,1));
    // 贴近地面时触发真实庭院石板脚步声
    if(p.y<=1.78&&horizDist>0.0001){
      sfx.accumulateStep(horizDist,'pavement');
    }
  }

  let last=0,slowTime=0;
  renderer.setAnimationLoop(time=>{
    const raw=(time-(last||time))/1000,dt=Math.min(.09,raw);last=time;
    if(mode==='play'){
      clock+=dt;
      if(phase==='entry'){
        const oldX=camera.position.x,oldZ=camera.position.z;
        entryTime=Math.min(1,entryTime+dt*.62);
        camera.position.lerpVectors(entry,threshold,T.MathUtils.smoothstep(entryTime,0,1));
        camera.lookAt(knight.position.x,1.49,knight.position.z);
        sfx.accumulateStep(Math.hypot(camera.position.x-oldX,camera.position.z-oldZ),'pavement');
        if(entryTime===1)intro();
      }else if(phase==='hunt'||phase==='ticket'){
        fly(dt);
      }else if(phase==='leaving'){
        endTime+=dt;
        if(endTime>1.1)$('transition').hidden=false;
        if(endTime>3.4){
          mode='complete';
          renderer.setAnimationLoop(null);
          lookControls.reset();
          location.assign('../index.html?from=golconda&justRestored=golconda');
          return;
        }
      }
    }
    for(let i=0;i<flyers.length;i++){
      const f=flyers[i];if(!f.figure.visible)continue;
      if(f.gone&&mode==='play'&&f.fade>0){
        f.fade=Math.max(0,f.fade-dt*.85);
        f.figure.traverse(o=>{if(o.isMesh){o.material.transparent=true;o.material.depthWrite=false;o.material.opacity=f.fade;}});
        if(!f.fade)f.figure.visible=false;
      }
      f.figure.position.y=f.base.y+.21*Math.sin(clock*.48+i)+(f.gone?(1-f.fade)*.45:0);
      f.figure.position.x=f.base.x+.22*Math.sin(clock*.26+i*1.7);
    }
    if(ticket.visible)ticket.quaternion.copy(camera.quaternion);
    const angle=Math.atan2(camera.position.x-knight.position.x,camera.position.z-knight.position.z);
    knight.rotation.y=angle;
    const frame=(Math.round((angle+.36)*30/(2*Math.PI))%30+30)%30;
    atlas.offset.set((frame%6)/6,(4-Math.floor(frame/6))/5);
    scene.updateMatrixWorld();camera.updateMatrixWorld();
    const focus=mode==='play'?hit(ndc):null;
    const focusKey=focus==='ticket'?'ticket':focus?focus.figure.name:null;
    if(focusKey&&focusKey!==lastFocusKey)sfx.playFocusLock();
    lastFocusKey=focusKey;
    $('cross').classList.toggle('active',!!focus);
    const hint=phase==='intro'?'左键或回车 · 开始寻找':focus==='ticket'?'左键 · 收下咖啡券':focus?'左键 · 辨认身影':'';
    $('use').hidden=!hint;$('use').textContent=hint;
    renderer.render(scene,camera);
    if(mode==='menu'&&spark.activeSplats>0&&$('enter').disabled){
      $('enter').disabled=false;
      $('opening').textContent='红屋顶之间，戴礼帽的人悬在半空。';
    }
    if(raw>.068)slowTime+=dt;else slowTime=Math.max(0,slowTime-dt);
    if(slowTime>3.5){slowTime=0;quality.gentleFpsGuard(1/Math.max(raw,.01));}
  });
  window.dispatchEvent(new CustomEvent('archive404:ready',{detail:{scene,camera,renderer}}));
}
