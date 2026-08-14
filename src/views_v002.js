/**
 * views_v002.js
 * Fixed camera vantage points, all steerable with the right stick.
 *
 * Two steering styles:
 *   look  - the camera stays put and only its aim turns (a tripod)
 *   orbit - the camera swings around its subject at a constant distance
 * R3 recentres either back to the framing the view was designed with.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class ViewCycler {
  constructor(cfg, refs) {
    this.refs = refs;
    this.modes = ["firstPerson", "lighthouseTop", "rocketTop", "wideOffset", "lander"];
    this.index = 0;

    const pad = refs.rocketPad, lh = refs.lighthouse;
    // unit vector lighthouse -> rocket, and its perpendicular
    const dx = pad.x - lh.x, dz = pad.z - lh.z;
    const len = Math.hypot(dx, dz) || 1;
    this.fwd = { x: dx / len, z: dz / len };
    this.side = { x: -this.fwd.z, z: this.fwd.x };

    this.pos = new THREE.Vector3();
    this.tgt = new THREE.Vector3();
    this.off = new THREE.Vector3();
  }

  get mode() { return this.modes[this.index]; }
  get playable() { return this.mode === "firstPerson"; }
  next() { this.index = (this.index + 1) % this.modes.length; return this.mode; }

  /** Camera fixed, aim steerable. */
  lookMode(camera, input) {
    camera.position.copy(this.pos);
    this.off.subVectors(this.tgt, this.pos);
    const r = Math.hypot(this.off.x, this.off.z) || 1e-6;
    const baseYaw = Math.atan2(-this.off.x, -this.off.z);
    const basePitch = Math.atan2(this.off.y, r);
    camera.rotation.order = "YXZ";
    camera.rotation.y = baseYaw + (input ? input.lookOffset : 0) * DEG;
    camera.rotation.x = clamp(basePitch + (input ? input.pitch : 0) * DEG, -1.45, 1.45);
    camera.rotation.z = 0;
  }

  /** Camera swings around the subject at fixed range. */
  orbitMode(camera, input) {
    this.off.subVectors(this.pos, this.tgt);
    const dist = this.off.length() || 1e-6;
    const yaw = Math.atan2(this.off.x, this.off.z) + (input ? input.lookOffset : 0) * DEG;
    let el = Math.asin(clamp(this.off.y / dist, -1, 1)) + (input ? input.pitch : 0) * DEG;
    el = clamp(el, -0.2, 1.35);
    const r = Math.cos(el) * dist;
    camera.position.set(this.tgt.x + Math.sin(yaw) * r,
                        this.tgt.y + Math.sin(el) * dist,
                        this.tgt.z + Math.cos(yaw) * r);
    camera.lookAt(this.tgt);
  }

  apply(camera, dt, input) {
    const r = this.refs;
    const pad = r.rocketPad;
    const rocketY = r.launchPad.rocket.position.y;

    switch (this.mode) {
      case "firstPerson":
        return false;

      case "lighthouseTop":
        // fixed tripod on the gallery, aimed at the pad. No automatic pan.
        this.pos.set(0, r.lighthouseTopY + 1.6, 0);
        this.tgt.set(pad.x, 45, pad.z);
        this.lookMode(camera, input);
        return true;

      case "rocketTop":
        // pulled back from the nose so the whole upper stack is in frame
        this.pos.set(pad.x + 26, rocketY + r.rocketHeight + 14, pad.z + 26);
        this.tgt.set(pad.x, rocketY + r.rocketHeight * 0.72, pad.z);
        this.lookMode(camera, input);
        return true;

      case "wideOffset": {
        // behind the pad and stepped ~15 m sideways so the rocket and the island
        // sit side by side rather than one hiding the other
        const back = 95, side = 15;
        this.pos.set(pad.x + this.fwd.x * back + this.side.x * side,
                     r.rocketHeight * 0.85,
                     pad.z + this.fwd.z * back + this.side.z * side);
        this.tgt.set((pad.x + r.lighthouse.x) / 2,
                     Math.max(30, rocketY * 0.55),
                     (pad.z + r.lighthouse.z) / 2);
        this.orbitMode(camera, input);
        return true;
      }

      case "lander": {
        const p = r.lander.mesh.position;
        this.tgt.set(p.x, p.y + 1.4, p.z);
        this.pos.set(p.x + 11, p.y + 6, p.z + 11);
        this.orbitMode(camera, input);
        return true;
      }
    }
    return false;
  }
}
