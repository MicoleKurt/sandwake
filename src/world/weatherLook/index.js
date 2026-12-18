/**
 * The storm and wind look (docs/specs/storm-realism.md): owns the order of the new effects,
 * tier switching, the light and fog terms under the dust canopy and the state other packages
 * read. Driven from `world/weather.js` through `update`, `afterSky`, `lateUpdate` and `dispose`.
 *
 * Publishes every frame:
 * - `ctx.world.wind.gust` 0..1 at the player (the same texels the shaders read);
 * - `ctx.world.stormLook = { cover, sunCover, density, gust, visibility, frontDistance, handledBy }`;
 * - `ctx.world.sandDrift = { cover, gust }` (deposit, for the sand owner);
 * - `ctx.world.weatherLook = { owns, groundWindow }`.
 * Emits `storm:front` once when the front's nose passes the player.
 * @module world/weatherLook
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';
import { tierFor } from './tiers.js';
import { DK, DUST_ALBEDO, initDustKit, releaseDustKit, stepFlows, stepVolumeBake, volumeReady, refreshKitLight, gustAtCpu } from './dustKit.js';
import { createGroundWindow, GW_N, GW_FAR_CELL } from './groundWindow.js';
import { canopyCover, zenithCover, stormDensity, visibility, sunThrough, keyFactor, fogGustMul, stepDeposit, tailWeight, tailFog, H0 } from './stormLight.js';
import { FIELD_W } from './gustField.js';
import { evaluateLight, createLightState } from '../lightTable.js';

const LS = createLightState();
import { createHaboob } from './haboob.js';
import { createStormSky } from './stormSky.js';
import { createStormAir } from './stormAir.js';
import { createSaltation } from './saltation.js';
import { createGrains } from './grains.js';
import { createBrinkScanner } from './crests.js';
import { createCrestPlumes } from './crestPlumes.js';

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, x) => {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Item names for `ctx.debug.weatherLook(name, on)`. */
export const LOOK_ITEMS = Object.freeze(['front', 'sky', 'light', 'fog', 'air', 'sheet', 'grains', 'plumes', 'grit']);

/**
 * @param {any} ctx
 * @param {{ schedule: any, frontDistance: () => number, approachMax: () => number }} api
 */
export function createWeatherLook(ctx, api) {
  const { world, camera, events } = ctx;
  const quality = () => ctx.quality?.preset;
  let tier = tierFor(quality());
  initDustKit(ctx);
  const floatLinear = ctx.renderer?.extensions?.has?.('OES_texture_float_linear') ?? true;
  const gw = createGroundWindow((x, z) => world.heightAt(x, z), { floatLinear });
  DK.uGwNear.value = gw.near.tex;
  DK.uGwFar.value = gw.far.tex;
  const rand = mulberry32(0x5a17ee);
  const ground = new THREE.Vector3();
  const front = createHaboob(ctx, tier);
  const stormSky = createStormSky(ctx, tier);
  const air = createStormAir(ctx, tier, ground);
  const sheet = createSaltation(ctx, tier);
  const grains = createGrains(ctx, tier, rand);
  const plumes = createCrestPlumes(ctx, tier, rand);
  const scanner = createBrinkScanner(tier.brinks);
  /** @type {Record<string, boolean>} */
  const on = Object.fromEntries(LOOK_ITEMS.map((k) => [k, true]));

  const look = {
    cover: 0,
    sunCover: 0,
    density: 0,
    gust: 0.5,
    visibility: Infinity,
    frontDistance: Infinity,
    handledBy: { sky: false, light: false },
  };
  world.stormLook = look;
  world.sandDrift = { cover: 0, gust: 0.5 };
  world.wind.gust = 0.5;
  world.weatherLook = { owns: { streamers: true, drift: true, devil: false }, groundWindow: gw, items: on };

  function setTier() {
    tier = tierFor(quality());
    front.setTier(tier);
    stormSky.setTier(tier);
    air.setTier(tier);
    sheet.setTier(tier);
    grains.setTier(tier);
    plumes.setTier(tier);
    scanner.max = tier.brinks;
  }
  const offQ = events.on('quality:change', setTier);
  const offT = events.on('player:teleport', () => gw.clear());

  // Air colour: lit dust as the canopy, the near wall and the fog under the canopy all share.
  const airCol = new THREE.Color();
  const away = new THREE.Color();
  const sunSide = new THREE.Color();
  const glow = new THREE.Color();
  const keyClear = new THREE.Color();
  const underCol = new THREE.Color();
  const under = [0, 0, 0];
  const keyDir = new THREE.Vector3(0, 1, 0);
  let tSun = 1;
  let zc = 0;
  let stormAlpha = 0;
  let frontWas = Infinity;
  let sinceEnd = Infinity;
  let lastStorm = 0;
  /** Dust tail weight 0..1: rises as the storm ramps out, then decays over two minutes. */
  let tail = 0;
  /** 0..1 as the front closes the last 600 m (until it has passed). */
  let arrive = 0;
  let frameNo = 0;
  let gwIdle = true;
  let wallHaze = 0;
  let gritAcc = 0;
  let gritOn = false;
  const gn = new THREE.Vector3();
  let groundTimer = 0;
  const hidden = { drift: /** @type {THREE.Object3D|null|undefined} */ (undefined), streamers: /** @type {THREE.Object3D|null|undefined} */ (undefined) };

  const player = () => (ctx.state?.mode === 'title' ? camera.position : ctx.state?.player?.position ?? camera.position);

  return {
    look,
    items: on,
    /** Front distance (m) as the look sees it this frame. */
    get frontDistance() {
      return look.frontDistance;
    },
    /**
     * @param {number} dt
     * @param {number} t
     */
    update(dt, t) {
      const sch = api.schedule;
      const storm = sch.storm;
      const p = player();
      frameNo++;
      stepFlows(dt, world.wind, camera.position);
      stepVolumeBake(3);
      // Ground window: a tier with nothing on the ground in calm weather (Low) leaves it alone
      // until a front is on its way; it is cleared first, since a stale window lies.
      const gwWanted = tier.sheetCalm || tier.plumeSprites > 0 || storm > 0 || Number.isFinite(api.frontDistance()) || tail > 0.01;
      if (gwWanted) {
        if (gwIdle) gw.clear();
        gwIdle = false;
        gw.update(camera.position.x, camera.position.z, tier.groundCells, tier.groundNear);
        DK.uGwInfo.value.set(gw.near.ready, gw.far.ready, 0, 0);
      } else {
        gwIdle = true;
        DK.uGwInfo.value.set(0, 0, 0, 0);
      }
      DK.uGwCam.value.set(camera.position.x, camera.position.z);

      // Ground plane under the camera (air slices on every tier).
      groundTimer -= dt;
      if (groundTimer <= 0) {
        groundTimer = 0.2;
        world.normalAt(camera.position.x, camera.position.z, gn);
        const ny = Math.max(gn.y, 0.3);
        ground.set(world.heightAt(camera.position.x, camera.position.z), -gn.x / ny, -gn.z / ny);
      }

      // Gust at the player, from the same texels as the GPU.
      const gust = gustAtCpu(p.x, p.z);
      look.gust = gust;
      world.wind.gust = gust;

      // Front clock.
      const fd = api.frontDistance();
      look.frontDistance = fd;
      if (Number.isFinite(fd) && Number.isFinite(frontWas) && frontWas > 0 && fd <= 0) events.emit('storm:front');
      frontWas = fd;
      // Canopy alpha: from the approach until the envelope falls below 0.3 on the way out.
      const leaving = sch.phase === 'storm' && sch.stormTime > sch.duration * 0.5;
      const target = Number.isFinite(fd) ? (leaving ? sat(storm / 0.3) : 1) : leaving ? sat(storm / 0.3) : 0;
      // Eased over about 2.5 s, never assigned: nothing under the canopy may pop.
      stormAlpha += (target - stormAlpha) * (1 - Math.exp(-dt / 0.8));
      if (Math.abs(target - stormAlpha) < 1e-3) stormAlpha = target;
      zc = zenithCover(fd, stormAlpha);
      arrive = Number.isFinite(fd) ? smooth(600, 0, fd) * smooth(-300, 0, fd) : 0;
      look.cover = zc;

      // Storm end and the dust tail.
      if (lastStorm > 0 && storm <= 0) sinceEnd = 0;
      else if (storm > 0) sinceEnd = Infinity;
      else if (Number.isFinite(sinceEnd)) sinceEnd += dt;
      lastStorm = storm;

      const density = stormDensity(storm, gust);
      look.density = density;
      DK.uStorm.value = storm;
      DK.uDensity.value = density;
      // One continuous weight from the ramp-out through the two minutes after the end.
      tail = tailWeight(leaving, storm, sinceEnd);
      const calmAct = tier.sheetCalm ? sat((world.wind.strength - 0.45) / 0.4) : 0;
      const activity = Math.max(calmAct, storm, 0.5 * tail, 0.85 * arrive);
      DK.uActivity.value = activity;
      tSun = sunThrough(density);

      // Deposit.
      const sd = world.sandDrift;
      sd.cover = stepDeposit(sd.cover, storm, dt);
      sd.gust = gust;

      // Body for the sheet's wake.
      const pp = ctx.state?.player?.position;
      if (pp) DK.uBody.value.set(pp.x, pp.y, pp.z, 0.35);

      // --- the front: out of the horizon haze over the first seconds, solid until it has passed
      const cap = api.approachMax();
      const appear = Number.isFinite(fd) ? smooth(cap, cap * 0.8, fd) : 0;
      const wallVis = on.front && Number.isFinite(fd) && fd > -120 && fd <= cap + 1;
      const wallAlpha = smooth(0, 0.35, appear) * smooth(-115, -45, fd);
      wallHaze = 1 - appear;
      front.update(dt, {
        visible: wallVis,
        frontDistance: fd,
        alpha: wallAlpha,
        grow: 0.55 + 0.45 * appear,
        airAway: away,
        airSun: sunSide,
        player: p,
        heightAt: world.heightAt,
        volReady: volumeReady(),
        keyDir,
      });

      // --- storm sky shell: the canopy behind the wall's leaning face (it never shows above the
      // crown from outside), in every direction once inside. From far away there is only the wall.
      const su = stormSky.uniforms;
      const xe = Number.isFinite(fd) ? fd + 380 : 1e6;
      su.uCover.value.set(xe, 40 + 0.15 * Math.abs(Number.isFinite(fd) ? xe : 0), stormAlpha * (1 - smooth(250, 900, fd)), 0.9 * H0);
      su.uTSun.value = tSun;
      su.uOverhead.value = 1;
      su.uInside.value = smooth(0.15, 0.6, storm);
      su.uGustS.value = gust;
      stormSky.update({ visible: on.sky && !look.handledBy.sky && su.uCover.value.z > 0.002 });

      // --- air, sheet, grains, plumes
      // Solid dust behind the face of an arriving front (the last 150 m).
      const frontK = Number.isFinite(fd) ? smooth(160, 40, fd) * smooth(-400, -150, fd) : 0;
      const stormAir = Math.max(storm, 0.8 * frontK);
      const airBeta = on.air ? 0.07 * stormAir * (0.25 + 0.75 * gust) + 0.012 * zc * (1 - storm) : 0;
      air.update({ visible: stormAir > 0.01 || zc > 0.05, beta: airBeta, frontS: Number.isFinite(fd) ? p.x * FIELD_W.x + p.z * FIELD_W.z - fd - DK.uFieldOrig.value.x : 0, frontK });
      const drive = Math.max(storm, 0.75 * arrive);
      const sheetAlpha = (0.08 + 0.62 * drive) * smooth(0, 0.25, activity);
      sheet.update({ visible: on.sheet && gw.far.ready > 0 && !gwIdle, alpha: sheetAlpha, lift: 0.2 + 0.8 * drive });
      grains.update({ storm: on.grains ? Math.max(storm, 0.5 * arrive) : 0, activity: on.grains ? calmAct : 0 });
      if (on.plumes && tier.plumeSprites > 0 && activity > 0.05 && !gwIdle) {
        // The scan is spread out: a quarter of the frames, a full pass in under three seconds.
        if ((frameNo & 3) === 0) {
          const st = gw.far.st;
          scanner.step(
            GW_N * GW_N,
            (i) => {
              const cx = st.cellX[i];
              if (cx === 0x7fffffff) return null;
              const cz = st.cellZ[i];
              return { x: (cx + 0.5) * GW_FAR_CELL, z: (cz + 0.5) * GW_FAR_CELL, key: cx * 73856093 + cz * 19349663 };
            },
            gw.farHeight,
            FIELD_W,
            camera.position,
            400,
            130,
          );
        }
        plumes.update(dt, { visible: true, brinks: scanner.brinks, version: scanner.version, cam: camera.position, range: 120 });
      } else plumes.update(dt, { visible: false, brinks: [], version: -1, cam: camera.position, range: 120 });

      // Old ambient streamers and drift are superseded by the sheet and the plumes.
      if (hidden.drift === undefined || hidden.drift === null) hidden.drift = ctx.scene.getObjectByName('ground-drift') ?? null;
      if (hidden.streamers === undefined || hidden.streamers === null) hidden.streamers = ctx.scene.getObjectByName('crest-streamers') ?? null;
      if (hidden.drift) hidden.drift.visible = !(on.sheet && tier.sheetShells > 0);
      if (hidden.streamers) hidden.streamers.visible = !(on.plumes && tier.plumeSprites > 0);

      // Grit off the Caller's downwind side.
      const parts = ctx.systems?.particles;
      if (parts && on.grit && pp && storm > 0.05 && ctx.state.mode === 'foot') {
        if (!gritOn) {
          parts.register('grit', { count: 1, life: 0.8, size0: 0.12, size1: 0.5, speed: 0.6, up: 0.2, spread: 0.12, inherit: 1, drag: 0.4, gravity: -3, windFollow: 1, alpha: 0.4, color: DUST_ALBEDO.slice() });
          gritOn = true;
        }
        const rate = Math.min(tier.grit / 0.8, 400) * storm * (0.25 + 0.75 * gust);
        gritAcc += rate * dt;
        const U = 8 + 18 * world.wind.strength;
        const vel = { x: world.wind.dir.x * U, y: 0, z: world.wind.dir.y * U };
        const pos = { x: 0, y: 0, z: 0 };
        while (gritAcc >= 1) {
          gritAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          pos.x = pp.x + world.wind.dir.x * 0.25 - world.wind.dir.y * side * 0.2;
          pos.z = pp.z + world.wind.dir.y * 0.25 + world.wind.dir.x * side * 0.2;
          pos.y = pp.y + 0.2 + 1.3 * Math.random();
          parts.emit('grit', pos, vel);
        }
      }
    },

    /**
     * After the sky has lit the frame: the key goes out under the canopy, ambient comes from all
     * round, cast shadows fade; then the shared dust light is refreshed.
     */
    afterSky() {
      const sky = ctx.systems?.world?.sky;
      const storm = api.schedule.storm;
      // Clear-sky key (the table already dimmed it by 1 - 0.75 storm).
      keyClear.copy(world.sunColor).multiplyScalar(1 / Math.max(1 - 0.75 * storm, 0.25));
      if (sky?.sun) keyDir.subVectors(sky.sun.position, sky.sun.target.position).normalize();
      else if (world.sunDir) keyDir.copy(world.sunDir);
      const fd = look.frontDistance;
      const sc = canopyCover(keyDir.x, keyDir.y, keyDir.z, FIELD_W, fd, stormAlpha);
      look.sunCover = sc;
      DK.uSunCover.value = sc;
      if (on.light && !look.handledBy.light && (sc > 0.001 || storm > 0)) {
        const { apply } = keyFactor(look.density, sc, storm);
        // Where the canopy does not cover the sun yet, the table's storm dimming stays as it was.
        const k = sc > 0.001 ? apply : 1;
        if (sky?.sun) sky.sun.intensity *= k;
        world.sunColor?.multiplyScalar?.(k);
        if (sky?.hemi) {
          // Light inside dust comes from all round: the ambient rises as the key goes.
          sky.hemi.intensity *= 1 + 0.6 * zc * Math.min(1, storm * 1.5);
          gn.set(sky.hemi.color.r, sky.hemi.color.g, sky.hemi.color.b).multiplyScalar(0.7);
          const g = sky.hemi.groundColor;
          g.r += (gn.x - g.r) * zc;
          g.g += (gn.y - g.g) * zc;
          g.b += (gn.z - g.b) * zc;
        }
        const st = sky?.sun?.shadow?.intensity;
        if (typeof st === 'number') sky.cascades?.setStrength?.(st * (1 - sc));
      }
      refreshKitLight(ctx);
      // Storm air colour: the light table's own full-storm horizon at this hour (scaled down at
      // night exactly as the sky does), so the canopy, the near wall, the fog and the dome agree;
      // only brightness and direction change from it.
      const sd = world.sunDir ?? keyDir;
      const elev = (Math.asin(Math.max(-1, Math.min(1, sd.y))) * 180) / Math.PI;
      evaluateLight(elev, Math.max(0, Math.min(1, 0.5 - sd.x * 2.5)), 1, LS);
      const nk = LS.night > 0 ? 1 - 0.85 * LS.night : 1;
      airCol.fromArray(LS.horizon).multiplyScalar(nk);
      const day = DK.uDay.value;
      const dens = look.density;
      // Away from the sun a dense band is darker and redder than a lull (spec item 2).
      away.copy(airCol).multiplyScalar(0.9 * (1 - 0.3 * dens));
      away.g *= 1 - 0.05 * dens;
      away.b *= 1 - 0.12 * dens;
      // Seen from outside, before the storm, the canopy is the shaded underside of lit dust.
      const ins = smooth(0.15, 0.6, storm);
      for (let c = 0; c < 3; c++) {
        const sa = c === 0 ? DK.uSkyAmb.value.r : c === 1 ? DK.uSkyAmb.value.g : DK.uSkyAmb.value.b;
        const ga = c === 0 ? DK.uGroundAmb.value.r : c === 1 ? DK.uGroundAmb.value.g : DK.uGroundAmb.value.b;
        const kc = c === 0 ? keyClear.r : c === 1 ? keyClear.g : keyClear.b;
        under[c] = DUST_ALBEDO[c] * 0.75 * (0.6 * sa + 0.4 * ga + 0.12 * kc) * 0.3183;
      }
      underCol.fromArray(under);
      away.lerp(underCol, 1 - ins);
      sunSide.copy(airCol).multiplyScalar(1.05 + 1.6 * tSun * day).lerp(underCol, 1 - ins);
      glow.copy(keyClear).multiplyScalar(0.5 * tSun * 0.05 * day);
      const su = stormSky.uniforms;
      su.uAway.value.copy(away);
      su.uSunSide.value.copy(sunSide);
      su.uGlow.value.copy(glow);
      su.uSunRad.value.copy(keyClear).multiplyScalar(day * 0.15);
      su.uSunDirS.value.copy(world.sunDir ?? keyDir);
    },

    /**
     * After the sky wrote this frame's fog: colour and density under the canopy (shared fog
     * objects), and the wall's lighter share of the haze.
     * @param {{x: number, y: number, z: number, w: number}} fog shared swFogParams value
     * @param {{ fogColor: THREE.Color, sunColor: any, glow: any }} f
     */
    lateUpdate(fog, f) {
      // Colour: under the canopy, and already in the dust carried ahead of the nose.
      const c = on.fog && !look.handledBy.sky ? Math.max(zc, arrive) : 0;
      const storm = api.schedule.storm;
      if (c > 0.001) {
        f.fogColor.lerp(away, c);
        const sc = f.sunColor;
        sc.x += (sunSide.r - sc.x) * c;
        sc.y += (sunSide.g - sc.y) * c;
        sc.z += (sunSide.b - sc.z) * c;
        const gl = f.glow;
        gl.x += (glow.r - gl.x) * c;
        gl.y += (glow.g - gl.y) * c;
        gl.z += (glow.b - gl.z) * c;
        fog.x *= fogGustMul(look.gust, zc * Math.min(1, storm * 2));
      }
      // Dust tail: a thinning warm haze from the ramp-out until two minutes after the end. The
      // weight is continuous through the end of the storm, so the haze never clears and returns.
      const tf = tailFog(tail);
      fog.x = fog.x * tf + (tf - 1) * 1.2e-3 * (1 - storm);
      // Dust carried ahead of the nose over the last few hundred metres.
      fog.x += 2.5e-3 * arrive * (1 - storm);
      look.visibility = visibility(fog.x);
      // The wall takes the scene's own fog (it recedes into the same haze as the land), and far
      // more of it while it first rises out of the horizon.
      const fs = front.fogShare.value;
      fs.x = fog.x * (1 + 7 * wallHaze);
      fs.y = fog.y;
      fs.z = fog.z;
      fs.w = fog.w;
    },
    /** Forget the storm that last ended (no dust tail): `debug.calm()` starts from clear air. */
    reset() {
      sinceEnd = Infinity;
      lastStorm = 0;
      tail = 0;
      stormAlpha = 0;
    },
    /** Toggle one item for A/B captures. */
    toggle(name, value) {
      if (name in on) on[name] = !!value;
    },
    dispose() {
      offQ();
      offT();
      front.dispose();
      stormSky.dispose();
      air.dispose();
      sheet.dispose();
      grains.dispose();
      plumes.dispose();
      gw.dispose();
      releaseDustKit();
      if (hidden.drift) hidden.drift.visible = true;
      if (hidden.streamers) hidden.streamers.visible = true;
    },
  };
}
