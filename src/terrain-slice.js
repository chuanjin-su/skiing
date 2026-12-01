import {
  Box3, BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, Group,
  Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Scene, Spherical, SRGBColorSpace,
  Vector3, WebGLRenderer,
} from "./vendor/three.module.min.js";
import { OrbitControls } from "./vendor/OrbitControls.js";

const radians = Math.PI / 180;
const textureResolution = 2048;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const smooth = (low, high, value) => {
  const t = clamp((value - low) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
};

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function reliefImage(terrain, min, max) {
  const longest = Math.max(terrain.widthM, terrain.depthM);
  const width = Math.max(2, Math.round(textureResolution * terrain.widthM / longest));
  const height = Math.max(2, Math.round(textureResolution * terrain.depthM / longest));
  const image = new ImageData(width, height);
  const heights = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      heights[y * width + x] = terrain.heightAt(x / (width - 1), y / (height - 1));
    }
  }

  const low = [83, 130, 138];
  const snow = [239, 247, 250];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const z = heights[i];
      const dx = (heights[i + (x < width - 1 ? 1 : 0)] - heights[i - (x > 0 ? 1 : 0)]) * width / (2 * terrain.widthM);
      const dy = (heights[i + (y < height - 1 ? width : 0)] - heights[i - (y > 0 ? width : 0)]) * height / (2 * terrain.depthM);
      const slope = Math.hypot(dx, dy);
      const sun = (0.7 + 0.55 * dx + 0.46 * dy) / Math.hypot(dx, dy, 1);
      const tint = clamp(0.32 + 0.73 * smooth(0.07, 0.68, (z - min) / Math.max(max - min, 1))
        - 0.19 * smooth(0.35, 0.95, slope), 0, 1);
      const contour = (1 - smooth(0.6, 2.8, Math.abs(z - Math.round(z / 40) * 40))) * smooth(0.09, 0.3, slope);
      const shade = 0.67 + 0.37 * clamp(sun, 0, 1) - contour * 0.055;
      for (let color = 0; color < 3; color++) image.data[i * 4 + color] = mix(low[color], snow[color], tint) * shade;
      image.data[i * 4 + 3] = 255;
    }
  }
  return image;
}

function createCutMaterial() {
  const canvas = makeCanvas(128, 128);
  const context = canvas.getContext("2d");
  const rock = context.createLinearGradient(0, 0, 0, canvas.height);
  rock.addColorStop(0, "#677b80");
  rock.addColorStop(0.62, "#47575e");
  rock.addColorStop(0.86, "#37454e");
  rock.addColorStop(1, "#1f3039");
  context.fillStyle = rock;
  context.fillRect(0, 0, 128, 128);
  for (let i = 2; i < 128; i += 3) {
    context.fillStyle = i % 2 ? "#17293327" : "#abc2ca2c";
    context.fillRect(0, i, 128, 1);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return new MeshBasicMaterial({ map: texture, side: DoubleSide, vertexColors: true });
}

function cutWalls(surface, columns, rows, base, top) {
  const faces = [
    Array.from({ length: columns }, (_, x) => x),
    Array.from({ length: rows }, (_, y) => y * columns + columns - 1),
    Array.from({ length: columns }, (_, x) => rows * columns - 1 - x),
    Array.from({ length: rows }, (_, y) => (rows - 1 - y) * columns),
  ];
  const positions = [];
  const uv = [];
  const colors = [];
  const indices = [];
  const shades = [0.66, 0.90, 1, 0.78];
  const vertices = surface.getAttribute("position");

  for (const [faceIndex, face] of faces.entries()) {
    for (const [i, index] of face.entries()) {
      const height = vertices.getY(index);
      positions.push(vertices.getX(index), height, vertices.getZ(index), vertices.getX(index), base, vertices.getZ(index));
      uv.push(i / (face.length - 1), (height - base) / (top - base), i / (face.length - 1), 0);
      colors.push(...Array(6).fill(shades[faceIndex]));
      if (i > 0) {
        const end = positions.length / 3 - 1;
        indices.push(end - 3, end - 2, end - 1, end - 1, end - 2, end);
      }
    }
  }

  const walls = new BufferGeometry();
  walls.setAttribute("position", new Float32BufferAttribute(positions, 3));
  walls.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  walls.setAttribute("color", new Float32BufferAttribute(colors, 3));
  walls.setIndex(indices);
  return walls;
}

function softShadow(width, depth, y) {
  const canvas = makeCanvas(128, 128);
  const context = canvas.getContext("2d");
  const shadow = context.createRadialGradient(64, 64, 7, 64, 64, 64);
  shadow.addColorStop(0, "#041016be");
  shadow.addColorStop(0.52, "#04101685");
  shadow.addColorStop(1, "#04101600");
  context.fillStyle = shadow;
  context.fillRect(0, 0, 128, 128);
  const plane = new PlaneGeometry(width * 1.5, depth * 1.64).rotateX(-Math.PI / 2);
  const mesh = new Mesh(plane, new MeshBasicMaterial({
    map: new CanvasTexture(canvas), transparent: true, depthWrite: false,
  }));
  mesh.position.set(0.25, y - 0.1, 0.20);
  mesh.renderOrder = -1;
  return mesh;
}

function compositeHeat(image, terrain, heat) {
  const { width, height } = image;
  const density = new Float32Array(width * height);
  const sigma = Math.max(1.3, 12.5 * width / terrain.widthM);
  const radius = Math.ceil(sigma * 2.8);
  const decay = -1 / (2 * sigma * sigma);
  const horizontalWeight = new Float32Array(2 * radius + 2);
  for (const { geometry, properties } of heat) {
    const [u, v] = terrain.project(geometry.coordinates);
    const cx = u * (width - 1);
    const cy = v * (height - 1);
    const left = Math.max(0, Math.floor(cx) - radius);
    const right = Math.min(width - 1, Math.ceil(cx) + radius);
    for (let x = left; x <= right; x++) {
      horizontalWeight[x - left] = Math.exp(decay * (x - cx) ** 2);
    }
    const top = Math.max(0, Math.floor(cy) - radius);
    const bottom = Math.min(height - 1, Math.ceil(cy) + radius);
    for (let y = top; y <= bottom; y++) {
      const row = y * width;
      const verticalWeight = 0.75 * properties.weight * Math.exp(decay * (y - cy) ** 2);
      for (let x = left; x <= right; x++) {
        density[row + x] += verticalWeight * horizontalWeight[x - left];
      }
    }
  }

  const low = [255, 194, 89];
  const orange = [240, 87, 55];
  const red = [166, 29, 61];
  for (const [i, value] of density.entries()) {
    if (value < 0.022) continue;
    const t = smooth(0.04, 1.48, value);
    const opacity = 0.91 * smooth(0.025, 0.57, value);
    const a = t < 0.58 ? low : orange;
    const b = t < 0.58 ? orange : red;
    const ratio = t < 0.58 ? t / 0.58 : (t - 0.58) / 0.42;
    for (let channel = 0; channel < 3; channel++) {
      const j = i * 4 + channel;
      image.data[j] = mix(image.data[j], mix(a[channel], b[channel], ratio), opacity);
    }
  }
}

function drawLifts(context, width, height, terrain, lifts) {
  if (!lifts.length) return;
  context.beginPath();
  for (const line of lifts) {
    for (const [index, coordinates] of line.entries()) {
      const [u, v] = terrain.project(coordinates);
      const x = u * (width - 1);
      const y = v * (height - 1);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
  }
  context.lineCap = "round";
  context.lineJoin = "round";
  const lineScale = Math.max(width, height) / 784;
  context.lineWidth = 7.1 * lineScale;
  context.strokeStyle = "#f2faf3da";
  context.stroke();
  context.lineWidth = 4.1 * lineScale;
  context.strokeStyle = "#25333f";
  context.stroke();
}

function frameSteps(count) {
  const positions = [];
  for (let i = 0; i < count - 1; i += 16) positions.push(i);
  return [...positions, count - 1];
}

export class TerrainSlice {
  constructor(container) {
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0, 0);
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(42, 1, 0.1, 200);
    this.container = container;
    this.canvas = this.renderer.domElement;
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", "Terrain slice. Arrow keys orbit, W A S D pans, plus or minus zooms, and Home resets the view.");
    container.append(this.canvas);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.minPolarAngle = 9 * radians;
    this.controls.maxPolarAngle = 80 * radians;
    this.controls.minDistance = 5;
    this.controls.rotateSpeed = 0.75;
    this.controls.keys = { LEFT: "KeyA", UP: "KeyW", RIGHT: "KeyD", BOTTOM: "KeyS" };
    this.controls.listenToKeyEvents(this.canvas);
    this.defaultView = true;
    this.controls.addEventListener("change", () => {
      this.defaultView = false;
      this.render();
    });
    this.controls.addEventListener("start", () => this.canvas.classList.add("dragging"));
    this.controls.addEventListener("end", () => this.canvas.classList.remove("dragging"));
    this.canvas.addEventListener("keydown", (event) => this.handleKey(event));

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
  }

  setTerrain(terrain, bearing) {
    if (this.model) {
      this.scene.remove(this.model);
      this.scene.remove(this.shadow);
      for (const mesh of [...this.model.children, this.shadow]) {
        mesh.geometry.dispose();
        mesh.material.map?.dispose();
        mesh.material.dispose();
      }
    }

    this.terrain = terrain;
    this.bearing = bearing;
    const scale = 10 / Math.max(terrain.widthM, terrain.depthM);
    const width = terrain.widthM * scale;
    const depth = terrain.depthM * scale;
    const columns = Math.max(3, Math.round(width * 32) + 1);
    const rows = Math.max(3, Math.round(depth * 32) + 1);
    const surface = new PlaneGeometry(width, depth, columns - 1, rows - 1).rotateX(-Math.PI / 2);
    const vertices = surface.getAttribute("position");
    const heights = new Float32Array(vertices.count);
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < vertices.count; i++) {
      const height = terrain.heightAt((i % columns) / (columns - 1), Math.floor(i / columns) / (rows - 1));
      heights[i] = height;
      min = Math.min(min, height);
      max = Math.max(max, height);
    }
    const exaggeration = 1.58;
    for (const [i, height] of heights.entries()) vertices.setY(i, (height - min) * scale * exaggeration);
    const base = -0.55;
    const maxHeight = (max - min) * scale * exaggeration;

    this.relief = reliefImage(terrain, min, max);
    this.texture = new CanvasTexture(makeCanvas(this.relief.width, this.relief.height));
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.model = new Group();
    this.model.add(new Mesh(surface, new MeshBasicMaterial({ map: this.texture })));
    const material = createCutMaterial();
    this.model.add(new Mesh(cutWalls(surface, columns, rows, base, maxHeight), material));
    const underside = new PlaneGeometry(width, depth).rotateX(Math.PI / 2);
    const bottom = new Mesh(underside, new MeshBasicMaterial({ color: "#24353f" }));
    bottom.position.y = base;
    this.model.add(bottom);
    this.shadow = softShadow(width, depth, base);
    this.scene.add(this.shadow, this.model);
    this.center = new Box3().setFromObject(this.model).getCenter(new Vector3());
    this.framePoints = [0, depth].flatMap((z) => [0, width].map((x) => new Vector3(
      x - width / 2, base, z - depth / 2,
    )));
    for (const y of frameSteps(rows)) {
      for (const x of frameSteps(columns)) {
        this.framePoints.push(new Vector3().fromBufferAttribute(vertices, y * columns + x));
      }
    }
    this.reset();
  }

  setActivity(heat, lifts) {
    const { image } = this.texture;
    const context = image.getContext("2d");
    const { width, height } = image;
    let surface = this.relief;
    if (heat.length) {
      surface = new ImageData(this.relief.data.slice(), width, height);
      compositeHeat(surface, this.terrain, heat);
    }
    context.putImageData(surface, 0, 0);
    drawLifts(context, width, height, this.terrain, lifts);
    this.texture.needsUpdate = true;
    this.render();
  }

  reset() {
    if (!this.width || !this.height) {
      this.defaultView = true;
      return;
    }

    const azimuth = -this.bearing * radians + 0.13;
    const elevation = 33 * radians;
    const outward = new Vector3(
      Math.sin(azimuth) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(azimuth) * Math.cos(elevation),
    );
    const right = new Vector3().crossVectors(this.camera.up, outward).normalize();
    const up = new Vector3().crossVectors(outward, right);
    const verticalSlope = 0.76 * Math.tan(this.camera.fov * radians / 2);
    const horizontalSlope = 0.88 * this.camera.aspect * Math.tan(this.camera.fov * radians / 2);
    const offset = new Vector3();
    let rightEdge = -Infinity;
    let leftEdge = Infinity;
    let topEdge = -Infinity;
    let bottomEdge = Infinity;
    let nearest = -Infinity;

    // Each point's depth constrains the camera distance and the center of the frame.
    for (const point of this.framePoints) {
      offset.subVectors(point, this.center);
      const depth = offset.dot(outward);
      const x = offset.dot(right);
      const y = offset.dot(up);
      rightEdge = Math.max(rightEdge, x + depth * horizontalSlope);
      leftEdge = Math.min(leftEdge, x - depth * horizontalSlope);
      topEdge = Math.max(topEdge, y + depth * verticalSlope);
      bottomEdge = Math.min(bottomEdge, y - depth * verticalSlope);
      nearest = Math.max(nearest, depth);
    }
    const distance = Math.max(
      (rightEdge - leftEdge) / (2 * horizontalSlope),
      (topEdge - bottomEdge) / (2 * verticalSlope),
      nearest + this.camera.near,
    );
    const { target } = this.controls;
    target.copy(this.center)
      .addScaledVector(right, (rightEdge + leftEdge) / 2)
      .addScaledVector(up, (topEdge + bottomEdge) / 2);
    this.controls.cursor.copy(target);
    this.controls.maxDistance = Math.max(55, distance * 2);
    this.controls.maxTargetRadius = 8;
    this.camera.position.copy(target).addScaledVector(outward, distance);
    this.controls.update();
    this.defaultView = true;
    this.render();
  }

  zoomBy(factor) {
    const { target } = this.controls;
    this.camera.position.sub(target).multiplyScalar(1 / factor).add(target);
    this.controls.update();
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.container;
    if (!width || !height || (width === this.width && height === this.height)) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.model && this.defaultView) this.reset();
    else this.render();
  }

  render() {
    if (this.model) this.renderer.render(this.scene, this.camera);
  }

  rotate(dx, dy) {
    const { target } = this.controls;
    const orbit = new Spherical().setFromVector3(this.camera.position.clone().sub(target));
    orbit.theta -= dx;
    orbit.phi = clamp(orbit.phi - dy, this.controls.minPolarAngle, this.controls.maxPolarAngle);
    this.camera.position.setFromSpherical(orbit).add(target);
    this.controls.update();
  }

  handleKey(event) {
    switch (event.key) {
      case "ArrowLeft": this.rotate(-0.16, 0); break;
      case "ArrowRight": this.rotate(0.16, 0); break;
      case "ArrowUp": this.rotate(0, 0.12); break;
      case "ArrowDown": this.rotate(0, -0.12); break;
      case "+": case "=": this.zoomBy(1.2); break;
      case "-": this.zoomBy(1 / 1.2); break;
      case "Home": this.reset(); break;
      default: return;
    }
    event.preventDefault();
  }
}
