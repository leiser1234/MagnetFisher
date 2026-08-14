/**
 * views_v001.js
 * A cinematic view cycler on the + button. First-person is the only playable view;
 * the rest are fixed vantage points that look at the action without accepting input.
 *
 * Order: firstPerson -> lighthouseTop -> rocketTop -> wideOffset -> lander -> back.
 */

import * as THREE from "three";

export class ViewCycler {
  constructor(cfg, refs) {
    this.refs = refs;               // { launchPad, lander, lighthouseTopY, rocketPad }
    this.modes = ["firstPerson", "lighthouseTop", "rocketTop", "wideOffset", "lander"];
    this.index = 0;
    this.tmp = new THREE.Vector3();
  }

  get mode() { return this.modes[this.index]; }
  get playable() { return this.mode === "firstPerson"; }

  next() { this.index = (this.index + 1) % this.modes.length; return this.mode; }

  /** Position a fixed camera for the current mode. Returns false for first-person. */
  apply(camera, dt) {
    const r = this.refs;
    switch (this.mode) {
      case "firstPerson":
        return false;

      case "lighthouseTop": {
        // atop the lighthouse gallery, slowly turning, looking out over the water
        this.orbitAngle = (this.orbitAngle || 0) + dt * 6;
        const a = this.orbitAngle * Math.PI / 180;
        camera.position.set(Math.sin(a) * 0.2, r.lighthouseTopY + 1.5, Math.cos(a) * 0.2);
        camera.lookAt(r.rocketPad.x, 40, r.rocketPad.z);
        return true;
      }

      case "rocketTop": {
        // riding just above the rocket nose, looking down its length
        const y = r.launchPad.rocket.position.y + r.rocketHeight + 3;
        camera.position.set(r.rocketPad.x + 2, y, r.rocketPad.z + 2);
        camera.lookAt(r.rocketPad.x, r.launchPad.rocket.position.y, r.rocketPad.z);
        return true;
      }

      case "wideOffset": {
        // high and back, rocket in frame with the lighthouse island behind it
        const y = r.rocketHeight + 20;
        const bx = r.rocketPad.x - (r.lighthouse.x - r.rocketPad.x) * 0.55;
        const bz = r.rocketPad.z - (r.lighthouse.z - r.rocketPad.z) * 0.55;
        camera.position.set(bx, y, bz);
        camera.lookAt((r.rocketPad.x + r.lighthouse.x) / 2,
                      Math.max(20, r.launchPad.rocket.position.y * 0.6),
                      (r.rocketPad.z + r.lighthouse.z) / 2);
        return true;
      }

      case "lander": {
        const p = r.lander.mesh.position;
        camera.position.set(p.x + 7, p.y + 4, p.z + 7);
        camera.lookAt(p.x, p.y + 1.5, p.z);
        return true;
      }
    }
    return false;
  }
}
