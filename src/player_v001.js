/**
 * player_v001.js
 * First person walker for the magnet fishing game.
 *
 * Every walkable surface in the lighthouse model is flat, so there is no
 * raycasting here. The player sits at a fixed height per region and movement
 * is bounded by axis aligned rectangles from world_v001.json.
 *
 * Coordinates: Y-up, metres, waterline Y=0. Deck and island top are Y=1.0.
 * Yaw is degrees; 0 faces -Z, 180 faces +Z (down the dock).
 */

const DEG = Math.PI / 180;

export class Player {
  constructor(world, input) {
    this.w = world;
    this.input = input;

    this.x = world.spawn.x;
    this.z = world.spawn.z;
    this.groundY = world.walkRegions[0].y;
    this.yaw = world.spawn.yaw;
    this.pitch = 0;

    this.region = null;
    this.inFishingZone = false;
    this.zoneChanged = false;

    if (input) { input.yaw = this.yaw; input.pitch = this.pitch; }
  }

  /** Region whose inset rectangle contains (x,z), or null. */
  regionAt(x, z) {
    const r = this.w.playerRadius;
    for (const g of this.w.walkRegions) {
      if (x >= g.minX + r && x <= g.maxX - r && z >= g.minZ + r && z <= g.maxZ - r) return g;
    }
    return null;
  }

  inZone(x, z, box) {
    return x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ;
  }

  update(dt) {
    const inp = this.input;
    if (inp) { this.yaw = inp.yaw; this.pitch = inp.pitch; }

    const move   = inp ? inp.move   : 0;
    const strafe = inp ? inp.strafe : 0;

    const yr = this.yaw * DEG;
    const fx = -Math.sin(yr), fz = -Math.cos(yr);
    const rx =  Math.cos(yr), rz = -Math.sin(yr);

    const speed = this.w.walkSpeed;
    const dx = (fx * move + rx * strafe) * speed * dt;
    const dz = (fz * move + rz * strafe) * speed * dt;

    let target = this.regionAt(this.x + dx, this.z + dz);
    if (target) {
      this.x += dx; this.z += dz;
    } else {
      // slide along whichever wall we are not pressed into
      const ax = this.regionAt(this.x + dx, this.z);
      if (ax) { this.x += dx; target = ax; }
      const az = this.regionAt(this.x, this.z + dz);
      if (az) { this.z += dz; target = az; }
    }

    const here = target || this.regionAt(this.x, this.z);
    if (here) { this.region = here; this.groundY = here.y; }

    const wasIn = this.inFishingZone;
    this.inFishingZone = this.inZone(this.x, this.z, this.w.fishingZone);
    this.zoneChanged = this.inFishingZone !== wasIn;
  }

  get eyeY() { return this.groundY + this.w.eyeHeight; }

  /** Push state onto a three.js camera. */
  applyTo(camera) {
    camera.position.set(this.x, this.eyeY, this.z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = this.yaw * DEG;
    camera.rotation.x = this.pitch * DEG;
    camera.rotation.z = 0;
  }

  /** Metres from the dock tip, negative while still short of it. */
  get distancePastDockTip() {
    return this.z - this.w.fishingZone.minZ;
  }
}

export async function loadWorld(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("world load failed: " + res.status);
  return res.json();
}
