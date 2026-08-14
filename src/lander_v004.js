/**
 * lander_v004.js
 * Two descent phases:
 *   1) cruise at fastSpeed until one tower-height above the pad, then blend down
 *      to approachSpeed so the handover is smooth
 *   2) lighthouseTopY down to the pad, speed decreasing LINEARLY WITH HEIGHT (a steady,
 *      even deceleration you can see happening) from whatever speed phase 1 handed off,
 *      down to a real Apollo touchdown rate of ~3 ft/s (0.9144 m/s).
 *
 * Vapor streams from underneath the whole way down at a light background rate, then
 * ramps up once altitude above the pad drops below half the lighthouse's height.
 * Vapor life/colour matches the ORIGINAL Saturn V smoke tuning (short life), not the
 * new 20s hold used for the launch plume.
 *
 * Solid: mesh is added to the shared colliders array so the player cannot walk
 * through it once it has landed. Rests with a small clearance above the ground
 * plane to avoid coplanar z-fighting with the grass mesh.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;

export class Lander {
  constructor(cfg, scene, landerScene, colliders, Puffs, puffTexture) {
    this.c = cfg.lander;
    this.scene = scene;
    this.colliders = colliders;
    this.mesh = landerScene;
    this.mesh.visible = false;
    this.mesh.rotation.y = this.c.yawDeg * DEG;
    this.mesh.position.set(this.c.pad.x, this.c.startY, this.c.pad.z);
    scene.add(this.mesh);
    this._inColliders = false;

    const v = this.c.vapor;
    this.vapor = new Puffs(scene, v.max, puffTexture(true), false, v.opacity, false);
    this.vapor.cA.set(v.warm);
    this.vapor.cB.set(v.cool);

    this.state = "idle";      // idle | armed | descending | landed
    this.y = this.c.startY;
    this.vel = 0;
    this.vaporAcc = 0;
  }

  arm()  { if (this.state === "idle") { this.state = "armed"; return true; } return false; }
  fire() {
    if (this.state === "armed") {
      this.state = "descending";
      this.mesh.visible = true;
      this.y = this.c.startY;
      this.vel = -this.c.fastSpeed;
      return true;
    }
    return false;
  }
  reset() {
    this.state = "idle"; this.y = this.c.startY; this.vel = 0;
    this.mesh.visible = false;
    this.mesh.position.set(this.c.pad.x, this.c.startY, this.c.pad.z);
    this.vapor.reset();
    this.removeFromColliders();
  }

  get active() { return this.state === "descending"; }

  addToColliders() {
    if (this._inColliders) return;
    this.mesh.updateMatrixWorld(true);
    this.mesh.traverse(o => { if (o.isMesh) this.colliders.push(o); });
    this._inColliders = true;
  }
  removeFromColliders() {
    if (!this._inColliders) return;
    const mine = new Set();
    this.mesh.traverse(o => { if (o.isMesh) mine.add(o); });
    for (let i = this.colliders.length - 1; i >= 0; i--)
      if (mine.has(this.colliders[i])) this.colliders.splice(i, 1);
    this._inColliders = false;
  }

  update(dt, camera) {
    if (this.state !== "descending") { if (this.vapor.live) this.stepVapor(dt, camera); return; }

    const c = this.c;
    const groundY = c.pad.groundY;
    const aboveGround = this.y - groundY;               // altitude above the pad
    const aboveLighthouse = this.y - (groundY + c.lighthouseTopY);

    if (aboveLighthouse > c.lighthouseTopY) {
      // phase 1: cruise. Well above the tower, come down quickly.
      this.vel = -c.fastSpeed;
    } else if (aboveLighthouse > 0) {
      // phase 1b: blend cruise speed down to approach speed over one tower height,
      // so entering the deceleration phase is smooth rather than a step change
      const t = aboveLighthouse / c.lighthouseTopY;
      this.vel = -(c.approachSpeed + (c.fastSpeed - c.approachSpeed) * t);
    } else {
      // phase 2: speed falls off LINEARLY with remaining height, so it visibly and
      // evenly slows rather than snapping to a target — a steady deceleration
      const span = Math.max(0.001, c.lighthouseTopY);
      const t = Math.max(0, Math.min(1, aboveGround / span));
      const speed = c.touchSpeed + (c.approachSpeed - c.touchSpeed) * t;
      this.vel = -speed;
    }

    this.y += this.vel * dt;

    if (this.y <= groundY + c.restClearance) {
      this.y = groundY + c.restClearance;
      this.state = "landed";
      this.mesh.position.y = this.y;
      this.addToColliders();
    } else {
      this.mesh.position.y = this.y;
    }

    this.emitVapor(dt, aboveGround);
    this.stepVapor(dt, camera);
  }

  emitVapor(dt, aboveGround) {
    const v = this.c.vapor, c = this.c;
    // vapour only near the surface: nothing at altitude, light once inside
    // startHeight, heavy below boostHeightFrac of the lighthouse height
    if (aboveGround > v.startHeight) return;
    const boosted = aboveGround < c.lighthouseTopY * v.boostHeightFrac;
    const rate = boosted ? v.boostRate : v.quietRate;
    const half = this.c.footSpan * 0.24;

    this.vaporAcc += rate * dt;
    while (this.vaporAcc >= 1) {
      this.vaporAcc -= 1;
      const a = Math.random() * Math.PI * 2, r = Math.random() * half;
      this.vapor.spawn(
        this.c.pad.x + Math.cos(a) * r, this.mesh.position.y + 0.2, this.c.pad.z + Math.sin(a) * r,
        Math.cos(a) * v.spread, -v.down * (0.4 + Math.random() * 0.6), Math.sin(a) * v.spread,
        v.life[0] + Math.random() * (v.life[1] - v.life[0]), v.size[0], v.size[1]);
    }
  }

  stepVapor(dt, camera) {
    const v = this.c.vapor, floor = this.c.pad.groundY + 0.25;
    this.vapor.update(dt, camera, (P, i, k) => {
      if (P.pos[k+1] <= floor && P.vel[k+1] < 0) {
        P.vel[k+1] = Math.abs(P.vel[k+1]) * 0.3;
        P.vel[k] *= 1.4; P.vel[k+2] *= 1.4;
      }
      P.vel[k+1] += v.buoyancy * dt;
      P.vel[k] *= 1 - 0.6 * dt; P.vel[k+2] *= 1 - 0.6 * dt;
    });
  }
}
