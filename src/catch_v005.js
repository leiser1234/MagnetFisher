/**
 * catch_v005.js
 * Catchable meshes, the seabed node field, and the dock drop pile.
 * Items name a model in Catches_v001.glb; anything without one falls back to a
 * primitive, which currently is only the iron ring.
 */

import * as THREE from "three";

const DOWN = new THREE.Vector3(0, -1, 0);
const DEG2 = Math.PI / 180;

function geomFor(item) {
  const s = item.size;
  switch (item.shape) {
    case "torus":    return new THREE.TorusGeometry(s * 0.42, s * 0.14, 8, 18);
    case "cylinder": return new THREE.CylinderGeometry(s * 0.22, s * 0.22, s, 12);
    case "cone":     return new THREE.ConeGeometry(s * 0.45, s, 14);
    case "bar":      return new THREE.BoxGeometry(s, s * 0.16, s * 0.22);
    case "anchor":   return new THREE.CylinderGeometry(s * 0.09, s * 0.09, s, 8);
    default:         return new THREE.BoxGeometry(s * 0.8, s * 0.55, s * 0.6);
  }
}

/** Recolour a prototype's materials once at load, not per clone. */
function tint(root, hex) {
  const col = new THREE.Color(hex);
  const seen = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    // a single-material mesh must stay single: an array material needs geometry
    // groups, and without them three.js renders nothing at all
    const wasArray = Array.isArray(o.material);
    const list = wasArray ? o.material : [o.material];
    const mapped = list.map(mat => {
      if (seen.has(mat.uuid)) return mat.userData.__tinted || mat;
      const m2 = mat.clone();
      m2.color = col.clone();
      m2.map = null;
      mat.userData.__tinted = m2;
      seen.add(mat.uuid);
      return m2;
    });
    o.material = wasArray ? mapped : mapped[0];
  });
}

export class CatchSet {
  /** modelScene is the loaded Catches GLB, kept out of the render graph and cloned from. */
  constructor(table, modelScene) {
    this.items = table.items;
    this.byId = new Map(this.items.map(i => [i.id, i]));
    this.proto = new Map();
    this.missing = [];
    for (const i of this.items) {
      let src = i.model && modelScene ? modelScene.getObjectByName(i.model) : null;
      if (src) {
        src.updateMatrixWorld(true);
      } else {
        if (i.model) this.missing.push(i.model);
        src = new THREE.Mesh(geomFor(i), new THREE.MeshStandardMaterial({
          color: new THREE.Color(i.color || "#8A8272"), metalness: 0.75, roughness: 0.55
        }));
      }
      if (i.color && i.model) tint(src, i.color);
      this.proto.set(i.id, src);
    }
    this.totalWeight = this.items.reduce((a, i) => a + i.weight, 0);
  }

  mesh(id) {
    const item = this.byId.get(id);
    const m = this.proto.get(id).clone(true);
    m.name = "catch_" + id;
    m.position.set(0, 0, 0);
    m.rotation.set(0, 0, 0);
    const s = item && item.scale ? item.scale : 1;
    m.scale.setScalar(s);
    return m;
  }

  /** Weighted roll restricted to items valid at this depth. */
  roll(depth) {
    const ok = this.items.filter(i => depth >= i.depth[0] && depth <= i.depth[1]);
    if (!ok.length) return this.items[0];
    let t = Math.random() * ok.reduce((a, i) => a + i.weight, 0);
    for (const i of ok) { t -= i.weight; if (t <= 0) return i; }
    return ok[ok.length - 1];
  }
}

export class NodeField {
  constructor(cfg, catchSet, seabed, blockers) {
    this.cfg = cfg.field;
    this.waterY = cfg.waterY;
    this.set = catchSet;
    this.seabed = seabed;
    this.blockers = blockers;
    this.ray = new THREE.Raycaster();
    this.ray.far = 90;
    this.o = new THREE.Vector3();
    this.nodes = [];
  }

  surfaceAt(x, z, meshes) {
    this.o.set(x, 45, z);
    this.ray.set(this.o, DOWN);
    const h = this.ray.intersectObjects(meshes, false);
    return h.length ? h[0].point.y : null;
  }

  /** Jittered grid, rejecting land, structures and shallows. */
  seed(dockRect) {
    const c = this.cfg;
    this.nodes.length = 0;
    for (let x = c.minX; x <= c.maxX; x += c.cellSize) {
      for (let z = c.minZ; z <= c.maxZ; z += c.cellSize) {
        const px = x + (Math.random() - 0.5) * c.cellSize * c.jitter;
        const pz = z + (Math.random() - 0.5) * c.cellSize * c.jitter;

        const solid = this.surfaceAt(px, pz, this.blockers);
        if (solid !== null && solid > this.waterY - 0.05) continue;

        const bed = this.surfaceAt(px, pz, this.seabed);
        if (bed === null) continue;
        const depth = this.waterY - bed;
        if (depth < c.minDepth) continue;
        if (this.distanceToRect(px, pz, dockRect) > c.maxCastRange) continue;

        this.nodes.push({
          x: px, z: pz, y: bed, depth,
          item: this.set.roll(depth), taken: false, respawnAt: 0
        });
      }
    }
    this.enforceGuarantees();
    return this.nodes.length;
  }

  distanceToRect(x, z, r) {
    const dx = Math.max(r.minX - x, 0, x - r.maxX);
    const dz = Math.max(r.minZ - z, 0, z - r.maxZ);
    return Math.hypot(dx, dz);
  }

  /** Closest live node within radius of a point, ferrous only. */
  nearest(p, radius, ferrousOnly = true) {
    let best = null, bd = radius;
    for (const n of this.nodes) {
      if (n.taken) continue;
      if (ferrousOnly && !n.item.ferrous) continue;
      const d = Math.hypot(p.x - n.x, p.z - n.z, p.y - n.y);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  /** Distance to the nearest live node, for the proximity hum. */
  hintDistance(p, radius) {
    let bd = radius;
    for (const n of this.nodes) {
      if (n.taken) continue;
      const d = Math.hypot(p.x - n.x, p.z - n.z, p.y - n.y);
      if (d < bd) bd = d;
    }
    return bd;
  }

  /**
   * Top the field up so every item with a guarantee has at least that many live
   * nodes. Rarest first, so a scarce item is not displaced by a commoner one.
   */
  enforceGuarantees() {
    const wanted = this.set.items
      .filter(i => (i.guarantee || 0) > 0)
      .sort((a, b) => (a.weight || 0) - (b.weight || 0));
    for (const it of wanted) {
      const live = this.nodes.filter(n => !n.taken && n.item.id === it.id).length;
      let need = it.guarantee - live;
      if (need <= 0) continue;
      const cands = this.nodes.filter(n =>
        !n.taken && n.item.id !== it.id &&
        !(n.item.guarantee > 0 && n.item.weight === 0) &&
        n.depth >= it.depth[0] && n.depth <= it.depth[1]);
      for (let i = cands.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [cands[i], cands[j]] = [cands[j], cands[i]];
      }
      for (let k = 0; k < cands.length && need > 0; k++, need--) cands[k].item = it;
    }
  }

  take(node, now) {
    node.taken = true;
    node.respawnAt = now + this.cfg.respawnSeconds * 1000;
  }

  update(now) {
    let respawned = false;
    for (const n of this.nodes) {
      if (n.taken && now >= n.respawnAt) {
        n.taken = false;
        n.item = this.set.roll(n.depth);
        respawned = true;
      }
    }
    if (respawned) this.enforceGuarantees();
  }

  /** Live count of a given item, for the HUD. */
  countOf(id) {
    return this.nodes.reduce((a, n) => a + (!n.taken && n.item.id === id ? 1 : 0), 0);
  }

  get liveCount() { return this.nodes.reduce((a, n) => a + (n.taken ? 0 : 1), 0); }
}

export class DropPile {
  constructor(cfg, catchSet, scene) {
    this.cfg = cfg.drop;
    this.waterY = cfg.waterY;
    this.set = catchSet;
    this.scene = scene;
    this.drops = [];
    this.score = 0;
  }

  /** Release an item. On the deck it settles; over water it sinks and is gone. */
  add(item, x, groundY, z, now) {
    const m = this.set.mesh(item.id);

    // lay it down in its resting pose, then sit its real underside on the ground
    const r = item.dropRotation;
    m.rotation.set(r ? r.x * DEG2 : 0, Math.random() * Math.PI * 2, r ? r.z * DEG2 : 0, "YXZ");
    m.position.set(0, 0, 0);
    m.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(m);
    const restY = groundY - box.min.y;

    m.position.set(x, restY + 0.35, z);
    this.scene.add(m);

    const overWater = groundY <= this.waterY + 0.05;
    const d = {
      mesh: m, item, restY, startY: restY + 0.35,
      born: now, overWater, fadeAt: 0
    };
    this.drops.push(d);
    if (!overWater) this.score += item.value;

    const live = this.drops.filter(x => !x.fadeAt);
    if (live.length > this.cfg.cap) live[0].fadeAt = now;
    return d;
  }

  update(now) {
    const st = this.cfg.settleSeconds * 1000;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      if (d.overWater) {
        d.mesh.position.y -= 0.035;
        d.mesh.rotation.x += 0.02;
        if (d.mesh.position.y < this.waterY - 2.5) { this.remove(i); continue; }
        continue;
      }
      const t = Math.min(1, (now - d.born) / st);
      d.mesh.position.y = d.startY + (d.restY - d.startY) * (1 - Math.pow(1 - t, 3));
      if (d.fadeAt) {
        const f = (now - d.fadeAt) / (this.cfg.fadeSeconds * 1000);
        if (f >= 1) { this.remove(i); continue; }
        d.mesh.scale.setScalar(1 - f);
      }
    }
  }

  remove(i) {
    this.scene.remove(this.drops[i].mesh);
    this.drops.splice(i, 1);
  }

  get count() { return this.drops.filter(d => !d.overWater && !d.fadeAt).length; }
}

export async function loadJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + " -> " + r.status);
  return r.json();
}
