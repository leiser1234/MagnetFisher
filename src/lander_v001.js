/**
 * lander_v001.js
 * Apollo lunar module descent onto the -X end of the island, opposite the kart.
 *
 * Triggered by the same L / confirm buttons as the rocket, but only once the rocket
 * has flown. Comes down from altitude, decelerates on approach so it settles rather
 * than slams, with a modest light-grey descent plume. Reuses the launch Puffs system.
 */

import * as THREE from "three";

export class Lander {
  constructor(cfg, scene, landerScene, Puffs, puffTexture) {
    this.c = cfg.lander;
    this.scene = scene;
    this.mesh = landerScene;
    this.mesh.visible = false;
    this.mesh.position.set(this.c.pad.x, this.c.startY, this.c.pad.z);
    scene.add(this.mesh);

    this.smoke = new Puffs(scene, this.c.smoke.max, puffTexture(true), false, this.c.smoke.opacity, true);
    this.smoke.cA.set(this.c.smoke.warm);
    this.smoke.cB.set(this.c.smoke.cool);

    this.state = "idle";      // idle | armed | descending | landed
    this.y = this.c.startY;
    this.vel = 0;
    this.acc = 0;
    this.smokeAcc = 0;
  }

  arm()  { if (this.state === "idle") { this.state = "armed"; return true; } return false; }
  fire() {
    if (this.state === "armed") {
      this.state = "descending";
      this.mesh.visible = true;
      this.y = this.c.startY;
      this.vel = -this.c.decelStart;
      return true;
    }
    return false;
  }
  reset() {
    this.state = "idle"; this.y = this.c.startY; this.vel = 0;
    this.mesh.visible = false;
    this.mesh.position.set(this.c.pad.x, this.c.startY, this.c.pad.z);
    this.smoke.reset();
  }

  get active() { return this.state === "descending"; }

  update(dt, camera) {
    if (this.state !== "descending") { if (this.smoke.live) this.stepSmoke(dt, camera); return; }

    const groundY = this.c.pad.groundY;
    const h = this.y - groundY;               // height above the pad

    // target speed: fast up high, easing to touchSpeed near the ground
    const t = Math.min(1, h / this.c.decelStart);
    const targetDown = this.c.touchSpeed + (this.c.decelStart - this.c.touchSpeed) * t;
    // move current speed toward the target (soft deceleration)
    const desired = -targetDown;
    this.vel += (desired - this.vel) * Math.min(1, 3.0 * dt);
    this.y += this.vel * dt;

    if (this.y <= groundY) {
      this.y = groundY;
      this.state = "landed";
    }
    this.mesh.position.y = this.y;

    // descent plume only while reasonably close to the surface
    if (h < this.c.descentStart) this.emit(dt);
    this.stepSmoke(dt, camera);
  }

  emit(dt) {
    const s = this.c.smoke, p = this.c.pad;
    const half = this.c.footSpan * 0.28;
    this.smokeAcc += s.rate * dt;
    while (this.smokeAcc >= 1) {
      this.smokeAcc -= 1;
      const a = Math.random() * Math.PI * 2, r = Math.random() * half;
      this.smoke.spawn(
        p.x + Math.cos(a) * r, this.c.pad.groundY + 0.3, p.z + Math.sin(a) * r,
        Math.cos(a) * s.spread, -s.down * Math.random() * 0.4, Math.sin(a) * s.spread,
        s.life[0] + Math.random() * (s.life[1] - s.life[0]),
        s.size[0], s.size[1]);
    }
  }

  stepSmoke(dt, camera) {
    const s = this.c.smoke, floor = this.c.pad.groundY + 0.3;
    this.smoke.update(dt, camera, (P, i, k) => {
      if (P.pos[k+1] <= floor && P.vel[k+1] < 0) {
        P.vel[k+1] = Math.abs(P.vel[k+1]) * 0.3;
        P.vel[k]   *= 1.4; P.vel[k+2] *= 1.4;
      }
      P.vel[k+1] += s.buoyancy * dt;
      P.vel[k]   *= 1 - 0.6 * dt;
      P.vel[k+2] *= 1 - 0.6 * dt;
    });
  }
}
