/**
 * magnet_v005.js
 * Throw / sink / drag / hook / reel state machine for the fishing magnet.
 *
 * Real physics: ballistic flight only. Sinking, reeling and tension are scripted
 * curves because the real versions are slow and unfun. The catch itself is a
 * proximity trigger, not simulated magnetism.
 *
 * States: stowed -> aiming -> flight -> sinking -> dragging -> reeling -> holding
 *
 * The hooked item is snapshotted at contact. Node objects are mutated in place when
 * they respawn, so holding a node reference across a long reel could silently swap
 * your catch for a freshly rolled one.
 *
 * Once a node is hooked it cannot be lost. Tension still builds with mass and drives
 * reel speed and rumble, but with tension.canSnap false it never breaks the line.
 *
 * The magnet is always on screen. In stowed, aiming and holding it is anchored in
 * camera space so you carry it; only once cast does it live in world space.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const DOWN = new THREE.Vector3(0, -1, 0);

export class Magnet {
  constructor(cfg, field, catchSet, scene, blockers, seabed) {
    this.c = cfg;
    this.t = cfg.throw;
    this.m = cfg.magnet;
    this.tn = cfg.tension;
    this.field = field;
    this.set = catchSet;
    this.scene = scene;
    this.blockers = blockers;
    this.seabed = seabed;

    this.state = "stowed";
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.hand = new THREE.Vector3();
    this.charge = 0;
    this.tension = 0;
    this.hooked = null;
    this.hookedItem = null;
    this.held = null;
    this.depth = 0;
    this.message = "";
    this.lastEvent = null;

    this.ray = new THREE.Raycaster();
    this.ray.far = 40;
    this.tmp = new THREE.Vector3();

    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(this.m.radius, this.m.radius, this.m.radius * 0.5, 16),
      new THREE.MeshStandardMaterial({ color: 0xBFC6CC, metalness: 1.0, roughness: 0.28 }));
    const eye = new THREE.Mesh(
      new THREE.TorusGeometry(this.m.radius * 0.42, this.m.radius * 0.13, 8, 14),
      new THREE.MeshStandardMaterial({ color: 0x9AA2A8, metalness: 1.0, roughness: 0.35 }));
    eye.position.y = this.m.radius * 0.55;
    eye.rotation.x = Math.PI / 2;
    g.add(body); g.add(eye);
    g.visible = false;
    this.mesh = g;
    scene.add(g);

    this.carried = null;

    const pts = new Array(this.m.ropeSegments + 1).fill(0).map(() => new THREE.Vector3());
    this.ropeGeom = new THREE.BufferGeometry().setFromPoints(pts);
    this.rope = new THREE.Line(this.ropeGeom,
      new THREE.LineBasicMaterial({ color: 0xE8DFC8 }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    scene.add(this.rope);
  }

  get busy() { return this.state !== "stowed" && this.state !== "holding"; }
  get inWater() { return this.pos.y < this.c.waterY; }

  handPoint(player, input, camera) {
    if (camera) {
      const r = this.c.hold.rope;
      return this.hand.set(r.x, r.y, r.z).applyMatrix4(camera.matrixWorld);
    }
    const yaw = (player.bodyYaw + (input ? input.lookOffset : 0)) * DEG;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    return this.hand.set(
      player.x + fx * this.t.handForward,
      player.y + this.t.handHeight,
      player.z + fz * this.t.handForward);
  }

  /** Camera-space rest position for the magnet while it is in hand. */
  holdOffset() {
    const h = this.c.hold;
    if (this.state === "holding") return this.tmp.set(h.holding.x, h.holding.y, h.holding.z);
    const c = this.charge;
    return this.tmp.set(
      h.stowed.x + h.aimPull.x * c,
      h.stowed.y + h.aimPull.y * c,
      h.stowed.z + h.aimPull.z * c);
  }

  surfaceAt(x, z, meshes, from = 45) {
    this.tmp.set(x, from, z);
    this.ray.set(this.tmp, DOWN);
    this.ray.far = 90;
    const h = this.ray.intersectObjects(meshes, false);
    return h.length ? h[0].point.y : null;
  }

  /** Predicted landing distance for the current charge, used by the reticle. */
  previewRange() {
    const sp = this.t.minSpeed + (this.t.maxSpeed - this.t.minSpeed) * this.charge;
    const a = this.t.elevationDeg * DEG;
    const vy = sp * Math.sin(a), vx = sp * Math.cos(a);
    const h = this.t.handHeight + 1.0 - this.c.waterY;
    const tF = (vy + Math.sqrt(vy * vy + 2 * this.t.gravity * h)) / this.t.gravity;
    return vx * tF;
  }

  update(dt, now, player, input, canFish, camera) {
    this.handPoint(player, input, camera);
    this.lastEvent = null;

    switch (this.state) {
      case "stowed":  this.updateStowed(dt, input, canFish); break;
      case "aiming":  this.updateAiming(dt, player, input); break;
      case "flight":  this.updateFlight(dt, now); break;
      case "sinking": this.updateSinking(dt, now); break;
      case "dragging":this.updateDragging(dt, now, input); break;
      case "reeling": this.updateReeling(dt, now, input); break;
      case "holding": this.updateHolding(input, player); break;
    }

    const inHand = this.state === "stowed" || this.state === "aiming" || this.state === "holding";
    if (inHand && camera) {
      this.pos.copy(this.holdOffset()).applyMatrix4(camera.matrixWorld);
      this.mesh.quaternion.copy(camera.quaternion);
    }
    // only carry the magnet where it can be used: stowed and out of the fishing
    // zone it should not be in shot at all
    this.mesh.visible = this.state === "stowed" ? !!canFish : true;
    this.mesh.position.copy(this.pos);
    this.rope.visible = !inHand;
    if (!inHand) this.updateRope();
    if (this.carried) {
      this.carried.position.copy(this.pos);
      this.carried.position.y -= this.m.radius + this.carried.userData.size * 0.4;
      this.carried.rotation.y += dt * 0.6;
    }
  }

  updateStowed(dt, input, canFish) {
    this.charge = 0;
    this.tension = 0;
    this.message = canFish ? "Hold ZR to cast" : "";
    if (canFish && input && input.held("charge")) this.state = "aiming";
  }

  updateAiming(dt, player, input) {
    if (!input) return;
    this.charge = Math.min(1, this.charge + dt / this.t.chargeSeconds);
    this.message = "Release to cast  -  " + Math.round(this.previewRange() * 10) / 10 + " m";
    if (!input.held("charge")) this.launch(player, input);
  }

  launch(player, input) {
    const sp = this.t.minSpeed + (this.t.maxSpeed - this.t.minSpeed) * this.charge;
    const yaw = (player.bodyYaw + (input ? input.lookOffset : 0)) * DEG;
    const a = this.t.elevationDeg * DEG;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    this.vel.set(fx * sp * Math.cos(a), sp * Math.sin(a), fz * sp * Math.cos(a));
    this.state = "flight";
    this.charge = 0;
  }

  updateFlight(dt, now) {
    const prevY = this.pos.y;
    this.vel.y -= this.t.gravity * dt;
    this.pos.addScaledVector(this.vel, dt);
    this.message = "";

    // clanked off the island or the dock
    const solid = this.surfaceAt(this.pos.x, this.pos.z, this.blockers, this.pos.y + 1.0);
    if (solid !== null && this.pos.y <= solid + this.m.radius && solid > this.c.waterY) {
      this.pos.y = solid + this.m.radius;
      this.lastEvent = "clank";
      this.state = "reeling";
      return;
    }
    if (prevY > this.c.waterY && this.pos.y <= this.c.waterY) {
      this.pos.y = this.c.waterY;
      this.lastEvent = "splash";
      this.state = "sinking";
      this.bed = this.surfaceAt(this.pos.x, this.pos.z, this.seabed);
    }
  }

  updateSinking(dt, now) {
    this.pos.y -= this.m.sinkSpeed * dt;
    this.depth = this.c.waterY - this.pos.y;
    this.message = this.depth.toFixed(1) + " m";
    if (this.bed === null || this.bed === undefined) {
      this.bed = this.surfaceAt(this.pos.x, this.pos.z, this.seabed);
    }
    if (this.bed !== null && this.pos.y <= this.bed + this.m.radius) {
      this.pos.y = this.bed + this.m.radius;
      this.lastEvent = "bottom";
      this.state = "dragging";
    }
    this.checkSnap(now);
  }

  updateDragging(dt, now, input) {
    const bed = this.surfaceAt(this.pos.x, this.pos.z, this.seabed);
    // must refresh this.bed too: checkSnap compares against it, and a stale value
    // from the landing point silently disables snapping as the bottom rises
    if (bed !== null) { this.bed = bed; this.pos.y = bed + this.m.radius; }
    this.depth = this.c.waterY - this.pos.y;

    const pulling = input && (input.held("reel") || input.held("slowReel"));
    if (pulling) {
      const sp = this.m.dragSpeed * (input.held("slowReel") ? this.m.slowReelFactor : 1);
      this.tmp.copy(this.hand).sub(this.pos);
      this.tmp.y = 0;
      const d = this.tmp.length();
      if (d > 0.001) this.pos.addScaledVector(this.tmp.normalize(), Math.min(sp * dt, d));
      if (d < this.m.landedDistance + 0.6) this.state = "reeling";
    }
    const hint = this.field.hintDistance(this.pos, this.m.hintRadius);
    this.message = this.depth.toFixed(1) + " m" + (hint < this.m.hintRadius ? "   *" : "");
    this.checkSnap(now);
  }

  checkSnap(now) {
    if (this.hooked) return;
    if (this.bed !== null && this.bed !== undefined &&
        this.pos.y - this.bed > this.m.nearBottom) return;
    const n = this.field.nearest(this.pos, this.m.snapRadius, true);
    if (!n) return;
    this.hooked = n;
    this.hookedItem = n.item;      // snapshot: n.item is re-rolled on respawn
    this.field.take(n, now);
    this.lastEvent = "contact";
    this.carried = this.set.mesh(n.item.id);
    this.carried.userData.size = n.item.size;
    this.scene.add(this.carried);
  }

  updateReeling(dt, now, input) {
    const pulling = input && (input.held("reel") || input.held("slowReel"));
    const mass = this.hookedItem ? this.hookedItem.mass : 0;
    const load = Math.min(1, mass / this.tn.maxMassKg);

    if (pulling) {
      const sp = this.m.reelSpeed * (input.held("slowReel") ? this.m.slowReelFactor : 1)
               * (1 - load * 0.55);
      this.tmp.copy(this.hand).sub(this.pos);
      const d = this.tmp.length();
      if (d > 0.001) this.pos.addScaledVector(this.tmp.normalize(), Math.min(sp * dt, d));
      const rise = this.tn.riseAtMaxMass * load * (input.held("slowReel") ? 0.35 : 1);
      this.tension = Math.min(1.2, this.tension + rise * dt);
      if (d <= this.m.landedDistance) return this.landed();
    } else {
      this.tension = Math.max(0, this.tension - this.tn.fall * dt);
    }

    // tension shapes reel speed and rumble only; a catch is never lost once hooked
    if (this.tn.canSnap && this.tension >= this.tn.snapAt) return this.snapLine();
    this.tension = Math.min(this.tension, this.tn.ceiling);
    this.depth = Math.max(0, this.c.waterY - this.pos.y);
    this.message = this.hookedItem
      ? (this.hookedItem.mass >= 6 ? "Something heavy" : "Light on the line")
      : (this.state === "reeling" ? "Nothing" : "");
  }

  landed() {
    if (this.hookedItem) {
      this.held = this.hookedItem;
      this.state = "holding";
      this.message = this.held.name;
    } else {
      this.state = "stowed";
      this.message = "";
      this.clearCarried();
    }
    this.hooked = null;
    this.hookedItem = null;
    this.tension = 0;
  }

  snapLine() {
    this.lastEvent = "snap";
    this.message = "Line snapped";
    this.hooked = null;
    this.hookedItem = null;
    this.tension = 0;
    this.clearCarried();
    this.state = "stowed";
  }

  updateHolding(input, player) {
    this.message = this.held ? this.held.name + "  -  B to release" : "";
    if (input && input.pressed("cancel")) this.lastEvent = "release";
  }

  /** Called by the host once it has placed the item, to finish the release. */
  releaseDone() {
    this.held = null;
    this.state = "stowed";
    this.message = "";
    this.clearCarried();
  }

  clearCarried() {
    if (this.carried) { this.scene.remove(this.carried); this.carried = null; }
  }

  /** Catenary-ish sag between hand and magnet. */
  updateRope() {
    const n = this.m.ropeSegments;
    const p = this.ropeGeom.attributes.position;
    const slack = this.state === "reeling" ? 0.08 : 0.28;
    const span = this.hand.distanceTo(this.pos);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = this.hand.x + (this.pos.x - this.hand.x) * t;
      const z = this.hand.z + (this.pos.z - this.hand.z) * t;
      let y = this.hand.y + (this.pos.y - this.hand.y) * t;
      y -= Math.sin(t * Math.PI) * slack * span * 0.25;
      p.setXYZ(i, x, y, z);
    }
    p.needsUpdate = true;
    this.ropeGeom.computeBoundingSphere();
  }
}
