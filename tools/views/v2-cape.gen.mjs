// Generates tools/views/v2-cape.json (run: node tools/views/v2-cape.gen.mjs).
import { writeFileSync } from 'node:fs';
const PRE = "['KeyW','KeyA','KeyS','KeyD','ShiftLeft','KeyF','Space'].forEach(c=>window.dispatchEvent(new KeyboardEvent('keyup',{code:c})));ctx.debug.caller.preview(null);const cam=ctx.systems.camera;cam.__o=cam.__o||cam.update;cam.update=cam.__o;ctx.state.player.velocity.set(0,0,0);ctx.state.player.stamina=100;const S=ctx.world.sunDir;const SY=()=>Math.atan2(-S.x,-S.z);";
const camJs = (a, d, h, look, fov, hold) => `cam.update=(dt,t)=>{${hold ? 'if(++NF<20)ctx.state.player.yaw=H;' : ''}cam.__o.call(cam,dt,t);const p=ctx.state.player.position;const y=H+${a};const c=ctx.camera;const cx=p.x+Math.sin(y)*${d},cz=p.z+Math.cos(y)*${d};c.position.set(cx,Math.max(p.y+${h},ctx.world.heightAt(cx,cz)+0.3),cz);c.lookAt(p.x,p.y+${look},p.z);c.fov=${fov};c.updateProjectionMatrix();};`;
const key = (c) => `window.dispatchEvent(new KeyboardEvent('keydown',{code:'${c}'}));`;
const base = { x: 420, z: 220, time: 0.66, yaw: 0, pitch: 0.1 };
// `sun` is the facing relative to the sun (radians) or, as a string, a JS expression for the facing.
const v = (name, sun, extra, cam, settle = 1, o = {}) => ({ name, ...base, ...o, js: `${PRE}${PRE2}let NF=0;const H=${typeof sun === 'string' ? sun : `SY()+${sun}`};ctx.state.player.yaw=H;${extra}${camJs(...cam)}`, settle });
// Debug views of the cape mesh (cloth.js ctx.debug.cape.view).
const dv = (m) => `ctx.debug.cape?.view(${JSON.stringify(m)});`;
// Release a debug view an earlier view left on.
const PRE2 = 'ctx.debug.cape?.view(null);ctx.debug.cape?.shade?.set(0,0,0,0);ctx.debug.gust&&ctx.debug.gust(null);window.__capeSeqStop&&window.__capeSeqStop();document.getElementById("cape-ov")?.remove();';
// Consecutive-frame montage: n frames of the canvas centre, gapMs apart, starting after delayMs,
// shown as an overlay strip (2 rows) that the capture includes.
const seq = (n, gapMs, delayMs) => `setTimeout(()=>{const src=ctx.renderer.domElement;const W=src.width,H=src.height;const cw=Math.round(W*0.24),ch=Math.round(H*0.62);const cols=Math.ceil(${n}/2);const out=document.createElement('canvas');out.width=cw*cols;out.height=ch*2;const g=out.getContext('2d');let k=0,last=-1e9;const raf=window.requestAnimationFrame.bind(window);const orig=window.requestAnimationFrame;window.__capeSeqStop=()=>{window.requestAnimationFrame=orig;};window.requestAnimationFrame=(cb)=>raf((t)=>{cb(t);if(k<${n}&&t-last>=${gapMs}){last=t;g.drawImage(src,(W-cw)/2,H*0.2,cw,ch,(k%cols)*cw,Math.floor(k/cols)*ch,cw,ch);g.fillStyle='#fff';g.font='20px monospace';g.fillText('f'+k+' '+Math.round(t)+'ms',(k%cols)*cw+8,Math.floor(k/cols)*ch+24);k++;if(k===${n}){window.requestAnimationFrame=orig;const im=document.createElement('div');im.id='cape-ov';im.style.cssText='position:fixed;left:0;top:0;width:100vw;height:100vh;background:#111;z-index:99999;display:flex;align-items:center;justify-content:center';out.style.cssText='max-width:100vw;max-height:100vh';im.appendChild(out);document.body.appendChild(im);}}});},${delayMs});`;
// Real consecutive frames: the page clock is replaced by one that advances exactly 1/60 s per
// animation frame, so the game steps a fixed 1/60 s whatever the headless frame rate, and n
// frames in a row are drawn into a strip (2 rows) that the capture includes.
const seqFixed = (n, delayMs) => `setTimeout(()=>{const src=ctx.renderer.domElement;const W=src.width,H=src.height;const cw=Math.round(W*0.2),ch=Math.round(H*0.6);const cols=Math.ceil(${n}/2);const out=document.createElement('canvas');out.width=cw*cols;out.height=ch*2;const g=out.getContext('2d');let k=0;const pn=performance.now.bind(performance);let fake=pn();performance.now=()=>fake;const raf=window.requestAnimationFrame.bind(window);const orig=window.requestAnimationFrame;window.__capeSeqStop=()=>{window.requestAnimationFrame=orig;performance.now=pn;};window.requestAnimationFrame=(cb)=>raf(()=>{fake+=1000/60;cb(fake);if(k<${n}){g.drawImage(src,(W-cw)/2,H*0.2,cw,ch,(k%cols)*cw,Math.floor(k/cols)*ch,cw,ch);g.fillStyle='#fff';g.font='18px monospace';g.fillText('f'+k+' +'+(k*1000/60).toFixed(0)+' ms',(k%cols)*cw+8,Math.floor(k/cols)*ch+22);k++;if(k===${n}){window.__capeSeqStop();const im=document.createElement('div');im.id='cape-ov';im.style.cssText='position:fixed;left:0;top:0;width:100vw;height:100vh;background:#111;z-index:99999;display:flex;align-items:center;justify-content:center';out.style.cssText='max-width:100vw;max-height:100vh';im.appendChild(out);document.body.appendChild(im);}}});},${delayMs});`;
// Facing from the weather wind (wind.dir is the way the air moves; the Caller faces -z at yaw 0).
const WIND = 'Math.atan2(ctx.world.wind.dir.x,ctx.world.wind.dir.y)';
// Live smoothness probe: the section 3 metric on the real game loop, printed in an overlay.
const probe = (sec, delayMs) => `setTimeout(()=>{const P=ctx.debug.cape.probe(${sec});const iv=setInterval(()=>{if(!P.result)return;clearInterval(iv);const r=P.result;const d=document.createElement('div');d.id='cape-ov';d.style.cssText='position:fixed;left:20px;top:80px;z-index:99999;background:rgba(0,0,0,.75);color:#fff;font:22px monospace;padding:14px;white-space:pre';d.textContent='cape probe '+${sec}+' s\\nmean accel '+r.mean.toFixed(2)+' m/s2\\nmax accel  '+r.max.toFixed(0)+' m/s2\\nframes '+r.frames+'  dt '+(r.dtMin*1000).toFixed(1)+'..'+(r.dtMax*1000).toFixed(1)+' ms\\nband '+ctx.debug.cape.stats.band+'  sim '+ctx.debug.cape.stats.step.toFixed(2)+' ms  mesh '+ctx.debug.cape.stats.write.toFixed(2)+' ms';document.body.appendChild(d);},100);},${delayMs});`;
const views = [
  v('cape-idle-back', 3.49, '', [0.0, 3.6, 1.3, 0.95, 40, 1], 2),
  v('cape-idle-front', 0.5, '', [Math.PI, 3.6, 1.3, 0.95, 40, 1], 2),
  v('cape-idle-side', 1.9, '', [Math.PI / 2, 3.6, 1.2, 0.95, 40, 1], 2),
  v('cape-idle-back-shade', 0.3, '', [0.25, 3.6, 1.3, 0.95, 40, 1], 2),
  v('cape-shoulders-close', 3.3, '', [0.5, 1.25, 1.75, 1.42, 40, 1], 2),
  v('cape-shoulder-front-close', 0.6, '', [Math.PI - 0.6, 1.2, 1.6, 1.4, 40, 1], 2),
  v('cape-hem-close', 3.3, '', [0.35, 1.5, 0.45, 0.4, 40, 1], 2),
  v('cape-hem-under', 2.4, '', [1.2, 1.3, 0.25, 0.55, 45, 1], 2),
  // The hem on Low (no MSAA: the smooth curve alone, no threads).
  v('cape-hem-close-low', 3.3, "ctx.settings.set('quality','low');", [0.35, 1.5, 0.45, 0.4, 40, 1], 2),
  v('cape-hem-under-low', 2.4, "ctx.settings.set('quality','low');", [1.2, 1.3, 0.25, 0.55, 45, 1], 2),
  v('cape-walk-back', 1.2, key('KeyW'), [0.3, 4, 1.5, 1.0, 45, 0], 1.2),
  // Side view of a run: the preview gait at sprint speed with its air (a held key turns the
  // Caller away from the camera, which made the old view a back view).
  v('cape-run-side', 1.2, 'ctx.debug.caller.preview({"mode":"foot","speed":7.65});', [Math.PI / 2, 4, 1.15, 0.95, 45, 1], 1.5),
  v('cape-run-back', 1.2, key('KeyW') + key('ShiftLeft'), [0.25, 4, 1.6, 1.0, 45, 0], 1.3),
  v('cape-turn', 1.2, key('KeyW') + key('ShiftLeft') + "setTimeout(()=>{window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW'}));" + key('KeyS') + '},2600);', [0.6, 4.5, 1.7, 1.0, 50, 0], 0.4),
  v('cape-ride-still', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":0,"saddle":true});', [0.5, 3, 1.4, 0.75, 45, 1], 2),
  v('cape-ride-62-side', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":62,"saddle":true});', [Math.PI / 2, 3.4, 1.2, 0.8, 45, 1], 2),
  v('cape-ride-62-back', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":62,"saddle":true});', [0.45, 3.2, 1.6, 0.8, 45, 1], 2.4),
  v('cape-ride-30-side', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":30,"saddle":true});', [Math.PI / 2, 3.4, 1.2, 0.8, 45, 1], 2),
  v('cape-far-30m', 3.3, '', [0.3, 30, 4, 1.0, 50, 1], 1),
  // Mesh debug: wireframe and normal colours (faceting, the side edge), lining only, hidden.
  v('cape-wire-back', 3.49, dv('wire'), [0.0, 2.6, 1.3, 1.0, 40, 1], 2),
  v('cape-wire-side', 1.9, dv('wire'), [Math.PI / 2, 2.6, 1.2, 1.0, 40, 1], 2),
  v('cape-normals-back', 3.49, dv('normals'), [0.2, 2.6, 1.3, 1.0, 40, 1], 2),
  v('cape-normals-run', 1.2, key('KeyW') + key('ShiftLeft') + dv('normals'), [0.25, 3.4, 1.6, 1.0, 45, 0], 1.3),
  // Shading terms switched off one at a time (ctx.debug.cape.shade: the rider's self-shadow, the
  // sun shadow on the translucency, the sun shadow on the direct light, the fold term), to find
  // what draws a band.
  ...[['self', '1,0,0,0'], ['trans', '0,1,0,0'], ['sun', '0,0,1,0'], ['fold', '0,0,0,1']].map(([k, m]) => v('cape-dbg-' + k, 3.49, 'ctx.debug.cape.shade.set(' + m + ');', [0.0, 3.6, 1.3, 0.95, 40, 1], 2)),
  // The same switches against the sun (back lit) and in a sharp turn.
  ...[['self', '1,0,0,0'], ['trans', '0,1,0,0'], ['sun', '0,0,1,0'], ['fold', '0,0,0,1'], ['none', '0,0,0,0']].map(([k, m]) => v('cape-dbgbl-' + k, 0.0, 'ctx.debug.cape.shade.set(' + m + ');', [0.0, 3.2, 1.2, 1.0, 40, 1], 2, { time: 0.72 })),
  ...[['self', '1,0,0,0'], ['sun', '0,0,1,0'], ['none', '0,0,0,0']].map(([k, m]) => v('cape-dbgturn-' + k, 1.2, 'ctx.debug.cape.shade.set(' + m + ');' + key('KeyW') + key('ShiftLeft') + "let TT=0;const TI=setInterval(()=>{TT++;const k=TT%2?'KeyA':'KeyD';window.dispatchEvent(new KeyboardEvent('keyup',{code:TT%2?'KeyD':'KeyA'}));window.dispatchEvent(new KeyboardEvent('keydown',{code:k}));if(TT>8){clearInterval(TI);window.dispatchEvent(new KeyboardEvent('keyup',{code:k}));}},400);", [0.6, 4.5, 1.7, 1.0, 50, 0], 2.2)),
  v('cape-lining-only', 3.49, dv('lining'), [0.0, 2.6, 1.3, 1.0, 40, 1], 2),
  v('cape-hidden', 3.49, dv('hidden'), [0.0, 2.6, 1.3, 1.0, 40, 1], 2),
  // Light: against the sun (translucency, lining), noon, night.
  v('cape-backlit', 0.0, '', [0.0, 3.2, 1.2, 1.0, 40, 1], 2, { time: 0.72 }),
  v('cape-noon', 3.3, '', [0.3, 3.4, 1.4, 1.0, 40, 1], 2, { time: 0.5 }),
  v('cape-night', 3.3, '', [0.3, 3.4, 1.4, 1.0, 40, 1], 2, { time: 0.02 }),
  // Motion events.
  // Close-ups of the mount leap (arms thrown forward): the back and the yoke over the shoulders.
  v('cape-mount-close', 0.9, 'ctx.debug.caller.preview({"mode":"mount","speed":20,"saddle":true});', [0.75, 1.8, 1.9, 1.35, 40, 1], 1.2),
  v('cape-mount-close2', 0.9, 'ctx.debug.caller.preview({"mode":"mount","speed":20,"saddle":true});', [1.2, 1.6, 1.8, 1.4, 40, 1], 1.8),
  v('cape-mount', 0.9, 'ctx.debug.caller.preview({"mode":"mount","speed":20,"saddle":true});', [0.9, 3.2, 1.4, 0.8, 45, 1], 1.2),
  v('cape-stomp', 1.2, key('KeyF'), [0.5, 3.6, 1.3, 0.9, 45, 1], 0.3),
  v('cape-ride-62-gust', 0.9, 'ctx.debug.gust&&ctx.debug.gust(0.9);ctx.debug.caller.preview({"mode":"ride","speed":62,"saddle":true});', [0.6, 3.2, 1.5, 0.8, 45, 1], 2),
  // Full storm (30 s into the storm, past its 12 s ramp): side on, then facing into the wind,
  // across it and with it at the back.
  v('cape-storm-side', 1.6, 'ctx.debug.stormAt&&ctx.debug.stormAt(30);', [Math.PI / 2, 3.6, 1.2, 0.95, 45, 1], 2),
  v('cape-storm-head', WIND, 'ctx.debug.stormAt&&ctx.debug.stormAt(30);', [Math.PI / 2, 3.6, 1.2, 0.95, 45, 1], 2),
  v('cape-storm-cross', WIND + '+Math.PI/2', 'ctx.debug.stormAt&&ctx.debug.stormAt(30);', [0.3, 3.6, 1.3, 0.95, 45, 1], 2),
  v('cape-storm-tail', WIND + '+Math.PI', 'ctx.debug.stormAt&&ctx.debug.stormAt(30);', [Math.PI / 2 + 0.3, 3.6, 1.2, 0.95, 45, 1], 2),
  // Presets.
  v('cape-low', 3.3, "ctx.settings.set('quality','low');", [0.3, 3.4, 1.4, 1.0, 40, 1], 2),
  v('cape-medium', 3.3, "ctx.settings.set('quality','medium');", [0.3, 3.4, 1.4, 1.0, 40, 1], 2),
  // Twelve consecutive 1/60 s frames (pops between neighbours show here).
  v('cape-seq-run', 1.2, key('KeyW') + key('ShiftLeft') + seqFixed(12, 1500), [0.25, 3.4, 1.4, 1.0, 45, 0], 3),
  v('cape-seq-ride', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":62,"saddle":true});' + seqFixed(12, 1500), [0.5, 3.2, 1.5, 0.8, 45, 1], 3),
  v('cape-seq-turn', 1.2, key('KeyW') + key('ShiftLeft') + "setTimeout(()=>{window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW'}));" + key('KeyS') + '},1400);' + seqFixed(12, 1300), [0.6, 4.2, 1.6, 1.0, 50, 0], 3),
  // Live probes of the real game loop (smoothness metric of section 3, in-page).
  v('cape-probe-run', 1.2, key('KeyW') + key('ShiftLeft') + probe(2, 600), [0.25, 4, 1.6, 1.0, 45, 0], 10),
  v('cape-probe-ride62', 0.9, 'ctx.debug.caller.preview({"mode":"ride","speed":62,"saddle":true});' + probe(2, 600), [0.45, 3.2, 1.6, 0.8, 45, 1], 10),
  v('cape-probe-turn', 1.2, key('KeyW') + key('ShiftLeft') + "let TT=0;const TI=setInterval(()=>{TT++;const k=TT%2?'KeyA':'KeyD';window.dispatchEvent(new KeyboardEvent('keyup',{code:TT%2?'KeyD':'KeyA'}));window.dispatchEvent(new KeyboardEvent('keydown',{code:k}));if(TT>8){clearInterval(TI);window.dispatchEvent(new KeyboardEvent('keyup',{code:k}));}},400);" + probe(2, 600), [0.6, 4.5, 1.7, 1.0, 50, 0], 10),
  // The live probe on Low and Medium (sprint).
  ...['low', 'medium'].map((q) => v('cape-probe-run-' + q, 1.2, "ctx.settings.set('quality','" + q + "');" + key('KeyW') + key('ShiftLeft') + probe(2, 1600), [0.25, 4, 1.6, 1.0, 45, 0], 11)),
];
writeFileSync(new URL('./v2-cape.json', import.meta.url), JSON.stringify(views, null, 2) + '\n');
console.log(views.length, 'views');
