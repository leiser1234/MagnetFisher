/**
 * launch_v003.js
 * Saturn V launch pad, countdown and exhaust.
 *
 * Two particle systems rather than one. Emissive is a material property, so with a
 * shared material every instance would flare and cool together; and with no bloom in
 * the pipeline emissive only brightens uniformly. Instead:
 *   flame  - additive blending, which reads as incandescent because overlapping
 *            particles accumulate toward white
 *   smoke  - normal blending, lit grey, with real per-instance alpha injected
 *            through onBeforeCompile
 * Both use depthWrite:false so overlapping billboards do not clip against each other.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const rand = (a, b) => a + Math.random() * (b - a);

export function puffTexture(soft) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d");
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  if (soft) {
    g.addColorStop(0.00, "rgba(255,255,255,0.62)");
    g.addColorStop(0.35, "rgba(255,255,255,0.40)");
    g.addColorStop(0.68, "rgba(255,255,255,0.14)");
    g.addColorStop(1.00, "rgba(255,255,255,0)");
  } else {
    g.addColorStop(0.0, "rgba(255,255,255,1)");
    g.addColorStop(0.25, "rgba(255,220,150,0.85)");
    g.addColorStop(0.6, "rgba(255,120,30,0.35)");
    g.addColorStop(1.0, "rgba(0,0,0,0)");
  }
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Billboarded instanced puffs with per-instance colour and alpha. */
export class Puffs {
  constructor(scene, count, texture, additive, opacity, lit) {
    const geo = new THREE.PlaneGeometry(1, 1);
    const Mat = lit ? THREE.MeshStandardMaterial : THREE.MeshBasicMaterial;
    const mat = new Mat({
      map: texture, transparent: true, depthWrite: false, opacity,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide
    });
    if (lit) { mat.roughness = 0.95; mat.metalness = 0.0; }

    this.alphas = new Float32Array(count);
    mat.onBeforeCompile = (s) => {
      s.vertexShader = "attribute float aAlpha;\nvarying float vA;\n" +
        s.vertexShader.replace("#include <begin_vertex>",
                               "#include <begin_vertex>\n  vA = aAlpha;");
      s.fragmentShader = "varying float vA;\n" +
        s.fragmentShader.replace("#include <dithering_fragment>",
                                 "  gl_FragColor.a *= vA;\n#include <dithering_fragment>");
    };

    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.geometry.setAttribute("aAlpha",
      new THREE.InstancedBufferAttribute(this.alphas, 1));
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(count * 3), 3);
    this.mesh.count = count;
    scene.add(this.mesh);

    this.count = count;
    this.live = 0;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count);
    this.s0 = new Float32Array(count);
    this.s1 = new Float32Array(count);
    this.rot = new Float32Array(count);
    this.dummy = new THREE.Object3D();
    this.cA = new THREE.Color();
    this.cB = new THREE.Color();
    this.tmp = new THREE.Color();
    for (let i = 0; i < count; i++) this.alphas[i] = 0;
  }

  spawn(x, y, z, vx, vy, vz, life, s0, s1) {
    const i = this.live < this.count ? this.live++ : Math.floor(Math.random() * this.count);
    const k = i * 3;
    this.pos[k] = x; this.pos[k+1] = y; this.pos[k+2] = z;
    this.vel[k] = vx; this.vel[k+1] = vy; this.vel[k+2] = vz;
    this.age[i] = 0; this.life[i] = life;
    this.s0[i] = s0; this.s1[i] = s1;
    this.rot[i] = Math.random() * Math.PI * 2;
    return i;
  }

  /** step must fill velocity behaviour; colours interpolate cA -> cB over life */
  update(dt, camera, step) {
    const q = camera.quaternion;
    for (let i = 0; i < this.live; i++) {
      const k = i * 3;
      this.age[i] += dt;
      const t = this.age[i] / this.life[i];
      if (t >= 1) { this.alphas[i] = 0; continue; }

      if (step) step(this, i, k, dt, t);
      this.pos[k]   += this.vel[k]   * dt;
      this.pos[k+1] += this.vel[k+1] * dt;
      this.pos[k+2] += this.vel[k+2] * dt;

      const s = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.pow(t, 0.55);
      const d = this.dummy;
      d.position.set(this.pos[k], this.pos[k+1], this.pos[k+2]);
      d.quaternion.copy(q);
      d.rotateZ(this.rot[i] + t * 0.5);
      d.scale.set(s, s, s);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);

      this.tmp.copy(this.cA).lerp(this.cB, Math.min(1, t * 1.6));
      this.mesh.instanceColor.setXYZ(i, this.tmp.r, this.tmp.g, this.tmp.b);
      this.alphas[i] = t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
    this.mesh.geometry.getAttribute("aAlpha").needsUpdate = true;
  }

  reset() { this.live = 0; for (let i = 0; i < this.count; i++) this.alphas[i] = 0; }
}

export class LaunchPad {
  constructor(cfg, scene, rocketScene) {
    this.c = cfg;
    this.scene = scene;

    const p = cfg.pad;
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(p.size, p.depth, p.size),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(p.color), roughness: 0.9, metalness: 0.05 }));
    pad.position.set(p.x, p.topY - p.depth / 2, p.z);
    scene.add(pad);
    this.pad = pad;

    this.rocket = rocketScene;
    // exempt the rocket from scene fog: at 2.6 km it would otherwise dissolve into
    // the sky colour long before it leaves the frame
    this.rocket.traverse(o => {
      if (!o.isMesh) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) if (m) { m.fog = false; m.needsUpdate = true; }
    });
    this.rocket.position.set(p.x, p.topY, p.z);
    scene.add(this.rocket);

    this.smoke = new Puffs(scene, cfg.smoke.max, puffTexture(true), false, cfg.smoke.opacity, false);
    this.smoke.cA.set(cfg.smoke.warm); this.smoke.cB.set(cfg.smoke.cool);
    this.flame = new Puffs(scene, cfg.flame.max, puffTexture(false), true, cfg.flame.opacity, false);
    this.flame.cA.set(cfg.flame.hot); this.flame.cB.set(cfg.flame.cold);

    this.state = "idle";     // idle | armed | counting | flying | spent
    this.t = 0;
    this.alt = 0;
    this.vel = 0;
    this.roll = 0;
    this.smokeAcc = 0;
    this.flameAcc = 0;
  }

  arm()    { if (this.state === "idle") { this.state = "armed"; return true; } return false; }
  fire()   { if (this.state === "armed") { this.state = "counting"; this.t = this.c.countdown.seconds; return true; } return false; }
  abort()  { if (this.state === "armed" || this.state === "counting") { this.state = "idle"; this.t = 0; return true; } return false; }
  reset() {
    this.state = "idle"; this.t = 0; this.alt = 0; this.vel = 0; this.roll = 0;
    this.rocket.position.set(this.c.pad.x, this.c.pad.topY, this.c.pad.z);
    this.rocket.rotation.set(0, 0, 0);
    this.smoke.reset(); this.flame.reset();
  }

  get countdown() { return this.state === "counting" ? Math.max(0, this.t) : null; }
  get burning() { return this.state === "flying" && this.t < this.c.flight.burnSeconds; }

  update(dt, camera) {
    const p = this.c.pad, f = this.c.flight;

    if (this.state === "counting") {
      this.t -= dt;
      if (this.t <= 0) { this.state = "flying"; this.t = 0; }
    } else if (this.state === "flying") {
      this.t += dt;
      if (this.t < f.burnSeconds) {
        const k = Math.min(1, this.t / f.rampSeconds);
        this.vel += (f.accelStart + (f.accelEnd - f.accelStart) * k) * dt;
      }
      this.alt += this.vel * dt;
      this.roll += f.rollRate * dt * Math.min(1, this.t / 8);
      this.rocket.position.y = p.topY + this.alt;
      this.rocket.rotation.y = this.roll * DEG;
      if (this.alt > f.cutoffY) this.state = "spent";
    }

    if (this.burning || this.state === "counting" && this.t < 0.35) this.emit(dt);
    this.step(dt, camera);
  }

  emit(dt) {
    const p = this.c.pad, r = this.c.rocket, s = this.c.smoke, fl = this.c.flame;
    const baseY = p.topY + this.alt + r.engineY;

    this.smokeAcc += s.rate * dt;
    while (this.smokeAcc >= 1) {
      this.smokeAcc -= 1;
      const e = r.engines[(Math.random() * r.engines.length) | 0];
      const a = Math.random() * Math.PI * 2;
      const out = rand(s.outSpeed[0], s.outSpeed[1]);
      this.smoke.spawn(
        p.x + e[0] + Math.cos(a) * 2, baseY, p.z + e[1] + Math.sin(a) * 2,
        Math.cos(a) * out, -s.downSpeed * Math.random(), Math.sin(a) * out,
        rand(s.life[0], s.life[1]), rand(s.size[0], s.size[0] * 1.6), rand(s.size[1] * 0.6, s.size[1]));
    }

    this.flameAcc += fl.rate * dt;
    while (this.flameAcc >= 1) {
      this.flameAcc -= 1;
      const e = r.engines[(Math.random() * r.engines.length) | 0];
      this.flame.spawn(
        p.x + e[0] + rand(-1, 1), baseY, p.z + e[1] + rand(-1, 1),
        rand(-fl.spread, fl.spread), -fl.downSpeed, rand(-fl.spread, fl.spread),
        rand(fl.life[0], fl.life[1]), fl.size[0], fl.size[1]);
    }
  }

  step(dt, camera) {
    const p = this.c.pad, s = this.c.smoke;
    const floor = p.topY + 0.4;

    this.smoke.update(dt, camera, (P, i, k) => {
      // trench blast: hitting the pad turns downward momentum into outward spread
      if (P.pos[k+1] <= floor && P.vel[k+1] < 0) {
        P.vel[k+1] = Math.abs(P.vel[k+1]) * 0.25;
        P.pos[k+1] = floor;
        P.vel[k]   *= 1.5;
        P.vel[k+2] *= 1.5;
      }
      // drag on every axis. With a 20 s lifetime an undamped particle travels
      // hundreds of metres and buoyancy alone lifts it out of the sky, which is
      // what pushed the plume so far from the pad.
      const d = 1 - s.drag * dt;
      P.vel[k]   = P.vel[k] * d + s.wind[0] * dt;
      P.vel[k+2] = P.vel[k+2] * d + s.wind[2] * dt;
      P.vel[k+1] = P.vel[k+1] * d + s.buoyancy * dt;
    });

    this.flame.update(dt, camera, (P, i, k) => {
      P.vel[k+1] *= 1 - 2.2 * dt;
    });
  }
}
