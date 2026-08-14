/**
 * camera_v003.js
 * A throwable camera buoy. Cast it like the magnet; it floats where it lands and
 * stays put. Switching to camera view puts you at the buoy looking down into the
 * water, so you can see what is worth fishing for before you commit a cast.
 *
 * The buoy never moves once floating. Only the view direction is yours.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const DOWN = new THREE.Vector3(0, -1, 0);

export class CameraBuoy {
  constructor(cfg, scene, colliders) {
    this.c = cfg;
    this.t = cfg.throw;
    this.v = cfg.buoy;
    this.scene = scene;
    this.colliders = colliders;

    this.state = "stowed";        // stowed | aiming | flight | floating
    this.viewing = false;
    this.charge = 0;
    this.bob = 0;
    this.message = "";
    this.lastEvent = null;

    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.hand = new THREE.Vector3();
    this.tmp = new THREE.Vector3();
    this.ray = new THREE.Raycaster();

    const g = new THREE.Group();
    const float = new THREE.Mesh(
      new THREE.SphereGeometry(this.v.radius, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xE8A33D, metalness: 0.1, roughness: 0.6 }));
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(this.v.radius * 0.45, this.v.radius * 0.55, this.v.radius * 0.7, 14),
      new THREE.MeshStandardMaterial({ color: 0x20282C, metalness: 0.9, roughness: 0.2 }));
    lens.position.y = -this.v.radius * 0.75;
    g.add(float); g.add(lens);
    g.visible = false;
    this.mesh = g;
    scene.add(g);

    const pts = new Array(this.v.ropeSegments + 1).fill(0).map(() => new THREE.Vector3());
    this.ropeGeom = new THREE.BufferGeometry().setFromPoints(pts);
    this.rope = new THREE.Line(this.ropeGeom, new THREE.LineBasicMaterial({ color: 0xD8C89A }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    scene.add(this.rope);
  }

  get deployed() { return this.state === "flight" || this.state === "floating"; }
  get floating() { return this.state === "floating"; }

  handPoint(player) {
    return this.hand.set(player.x, player.y + this.t.handHeight, player.z);
  }

  previewRange() {
    const sp = this.t.minSpeed + (this.t.maxSpeed - this.t.minSpeed) * this.charge;
    const a = this.t.elevationDeg * DEG;
    const vy = sp * Math.sin(a), vx = sp * Math.cos(a);
    const h = this.t.handHeight + 1.0 - this.c.waterY;
    return vx * (vy + Math.sqrt(vy * vy + 2 * this.t.gravity * h)) / this.t.gravity;
  }

  update(dt, now, player, input, camera, enabled) {
    this.lastEvent = null;
    this.handPoint(player);

    switch (this.state) {
      case "stowed":
        this.charge = 0;
        this.message = enabled ? "Hold ZR to cast the camera" : "";
        if (enabled && input && input.held("charge")) this.state = "aiming";
        break;

      case "aiming":
        this.charge = Math.min(1, this.charge + dt / this.t.chargeSeconds);
        this.message = "Release  -  " + this.previewRange().toFixed(1) + " m";
        if (input && !input.held("charge")) this.launch(player, input, camera);
        break;

      case "flight": {
        const prevY = this.pos.y;
        this.vel.y -= this.t.gravity * dt;
        this.pos.addScaledVector(this.vel, dt);
        if (prevY > this.c.waterY && this.pos.y <= this.c.waterY) {
          this.pos.y = this.c.waterY;
          this.vel.set(0, 0, 0);
          this.state = "floating";
          this.lastEvent = "splash";
        }
        break;
      }

      case "floating":
        this.bob += dt;
        this.pos.y = this.c.waterY + Math.sin(this.bob * 1.6) * this.v.bobHeight;
        this.message = this.viewing ? "R to leave camera view" : "R to look through the camera";
        if (input && input.pressed("cancel")) this.recall();
        break;
    }

    const out = this.deployed;
    this.mesh.visible = out;
    this.mesh.position.copy(this.pos);
    this.rope.visible = out && !this.viewing;
    if (this.rope.visible) this.updateRope();
  }

  launch(player, input, camera) {
    const sp = this.t.minSpeed + (this.t.maxSpeed - this.t.minSpeed) * this.charge;
    const yaw = (player.bodyYaw + (input ? input.lookOffset : 0)) * DEG;
    const a = this.t.elevationDeg * DEG;
    this.pos.copy(this.hand);
    this.vel.set(-Math.sin(yaw) * sp * Math.cos(a), sp * Math.sin(a), -Math.cos(yaw) * sp * Math.cos(a));
    this.state = "flight";
    this.charge = 0;
  }

  recall() {
    this.state = "stowed";
    this.viewing = false;
    this.message = "";
    this.lastEvent = "recall";
  }

  /** Camera sits at the buoy looking down; only the angles are player controlled. */
  applyView(camera, input) {
    const p = this.v.view;
    // eye sits just below the waterline so the floating buoy is above and behind
    // the view, not blocking the look down into the water
    camera.position.set(this.pos.x, this.c.waterY + p.height, this.pos.z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = (input ? input.lookOffset : 0) * DEG;
    const pitch = Math.max(p.pitchMin, Math.min(p.pitchMax, (input ? input.pitch : 0) - 75));
    camera.rotation.x = pitch * DEG;
    camera.rotation.z = 0;
  }

  updateRope() {
    const n = this.v.ropeSegments;
    const a = this.ropeGeom.attributes.position;
    const span = this.hand.distanceTo(this.pos);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      a.setXYZ(i,
        this.hand.x + (this.pos.x - this.hand.x) * t,
        this.hand.y + (this.pos.y - this.hand.y) * t - Math.sin(t * Math.PI) * 0.07 * span,
        this.hand.z + (this.pos.z - this.hand.z) * t);
    }
    a.needsUpdate = true;
    this.ropeGeom.computeBoundingSphere();
  }
}

/**
 * Spawns real meshes for seabed nodes near a point, so the camera has something to
 * show. Nodes are invisible markers the rest of the time; this pools meshes in and
 * out as the view moves, rather than rendering all 79 at once.
 */
export class SeabedReveal {
  constructor(catchSet, scene, radius) {
    this.set = catchSet;
    this.scene = scene;
    this.radius = radius;
    this.shown = new Map();
  }

  update(centre, nodes, active) {
    if (!active) return this.clear();
    const r2 = this.radius * this.radius;
    for (const n of nodes) {
      const near = !n.taken &&
        (n.x - centre.x) ** 2 + (n.z - centre.z) ** 2 < r2;
      const has = this.shown.has(n);
      if (near && !has) {
        const m = this.set.mesh(n.item.id);
        if (n.yaw === undefined) n.yaw = Math.random() * Math.PI * 2;
        const rot = n.item.dropRotation;
        m.rotation.set(rot ? rot.x * DEG : 0, n.yaw, rot ? rot.z * DEG : 0, "YXZ");
        m.position.set(n.x, n.y + n.item.size * 0.25, n.z);
        this.scene.add(m);
        this.shown.set(n, m);
      } else if (!near && has) {
        this.scene.remove(this.shown.get(n));
        this.shown.delete(n);
      }
    }
  }

  clear() {
    for (const m of this.shown.values()) this.scene.remove(m);
    this.shown.clear();
  }

  get count() { return this.shown.size; }
}
