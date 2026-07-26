import { useEffect, useRef, useState, useMemo } from "react";
import * as THREE from "three";
import { useNavigate } from "react-router-dom";

import messierData from "../data/catalog.json";
import caldwellData from "../data/caldwell.json";
import ngcData from "../data/ngc.json";
import starsData from "../data/stars.json";
import namedStarsData from "../data/namedStars.json";
import constellationLinesData from "../data/constellationLines.json";
import constellationBoundsData from "../data/constellationBounds.json";

import "./SkyMap.css";

/* =========================================================
   ТИПЫ
========================================================= */

type Catalog = "messier" | "caldwell" | "ngc";

type SkyObject = {
  id: string;
  catalog: Catalog;
  designation: string;
  name: string;
  type: string;
  constellation: string;
  ra: string;
  dec: string;
  magnitude: number | null;
  angularSize: string | null;
};

type ViewMode = "outside" | "inside";

type StarRec = { ra: number; dec: number; mag: number; bv: number | null };

type NamedStar = {
  designation: string;
  name: string | null;
  constellation: string;
  ra: number;
  dec: number;
  mag: number;
  spectral: string;
};

type ConstellationDef = {
  id: string;
  name: string;
  lines: [[number, number], [number, number]][];
};

type ConstellationBoundaryDef = {
  id: string;
  name: string;
  rings: [number, number][][];
};

/* =========================================================
   ПАРСИНГ RA/DEC (общий для всех трёх каталогов)
========================================================= */

function raToDegrees(ra: string | null | undefined): number | null {
  if (!ra) return null;
  const m = ra.match(/(\d+(?:\.\d+)?)h\s*(\d+(?:\.\d+)?)m\s*(\d+(?:\.\d+)?)s/i);
  if (!m) return null;
  const h = parseFloat(m[1]);
  const mi = parseFloat(m[2]);
  const s = parseFloat(m[3]);
  return (h + mi / 60 + s / 3600) * 15;
}

function decToDegrees(dec: string | null | undefined): number | null {
  if (!dec) return null;
  const m = dec.match(
    /([+-]?\d+(?:\.\d+)?)[°]\s*(\d+(?:\.\d+)?)['′]\s*(\d+(?:\.\d+)?)["″]/
  );
  if (!m) return null;
  const sign = m[1].trim().startsWith("-") ? -1 : 1;
  const d = Math.abs(parseFloat(m[1]));
  const mi = parseFloat(m[2]);
  const s = parseFloat(m[3]);
  return sign * (d + mi / 60 + s / 3600);
}

/* =========================================================
   СБОРКА ЕДИНОГО СПИСКА ОБЪЕКТОВ ИЗ ТРЁХ КАТАЛОГОВ
========================================================= */

function buildObjectList(): SkyObject[] {
  const out: SkyObject[] = [];

  (messierData as any[]).forEach((o) => {
    out.push({
      id: `messier-${o.messier}`,
      catalog: "messier",
      designation: o.messier,
      name: o.name,
      type: o.type,
      constellation: o.constellation,
      ra: o.ra,
      dec: o.dec,
      magnitude: o.magnitude,
      angularSize: o.angular_size,
    });
  });

  (caldwellData as any[]).forEach((o) => {
    out.push({
      id: `caldwell-${o.caldwell}`,
      catalog: "caldwell",
      designation: o.caldwell,
      name: o.name,
      type: o.type,
      constellation: o.constellation,
      ra: o.ra,
      dec: o.dec,
      magnitude: o.magnitude,
      angularSize: o.angular_size,
    });
  });

  (ngcData as any[]).forEach((o) => {
    out.push({
      id: `ngc-${o.ngc}`,
      catalog: "ngc",
      designation: o.ngc,
      name: o.name,
      type: o.type,
      constellation: o.constellation,
      ra: o.ra,
      dec: o.dec,
      magnitude: o.magnitude,
      angularSize: o.angular_size,
    });
  });

  return out;
}

const CATALOG_COLORS: Record<Catalog, string> = {
  messier: "#5fb5ff",
  caldwell: "#c98bff",
  ngc: "#5cf0c2",
};

const CATALOG_LABELS: Record<Catalog, string> = {
  messier: "Мессье",
  caldwell: "Caldwell",
  ngc: "NGC / IC",
};

const SPHERE_RADIUS = 500;
const STAR_RADIUS = SPHERE_RADIUS; // одна и та же "небесная сфера" для звёзд и маркеров каталогов —
// иначе при приближении камеры в режиме "снаружи" разные радиусы дают
// заметный параллакс, и звёзды с маркерами "расходятся"
const OUTSIDE_DISTANCE = 1350;
const OUTSIDE_FOV = 50;
const INSIDE_FOV = 78;

/* =========================================================
   ГЕОМЕТРИЯ: RA/DEC -> ТОЧКА НА СФЕРЕ
========================================================= */

function raDecToVector3(raDeg: number, decDeg: number, radius: number) {
  const raRad = THREE.MathUtils.degToRad(raDeg);
  const decRad = THREE.MathUtils.degToRad(decDeg);
  const x = radius * Math.cos(decRad) * Math.cos(raRad);
  const y = radius * Math.sin(decRad);
  const z = radius * Math.cos(decRad) * Math.sin(raRad);
  return new THREE.Vector3(x, y, z);
}

/* =========================================================
   ЗВЁЗДНЫЙ ФОН — ЗАПЕЧЁН В ОДНУ ТЕКСТУРУ ЗАРАНЕЕ
   (не тысячи живых точек на GPU, а одна готовая картинка
   на сфере — дёшево для слабого железа)
========================================================= */

function bvToCss(bv: number | null): string {
  if (bv === null || bv === undefined) return "#ffffff";
  if (bv < 0.0) return "#aecbff";
  if (bv < 0.3) return "#f8f7ff";
  if (bv < 0.6) return "#fff4ea";
  if (bv < 1.0) return "#ffe4b3";
  return "#ffb38a";
}

/* =========================================================
   ТЕКСТУРА МАРКЕРА (свой стиль: кольцо + ядро + мягкое свечение)
========================================================= */

function makeMarkerTexture(color: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  const glow = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2
  );
  glow.addColorStop(0, color);
  glow.addColorStop(0.22, color + "cc");
  glow.addColorStop(0.5, color + "33");
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.16, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.05, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeHighlightTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.38, 0, Math.PI * 2);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/* =========================================================
   ФОРМАТИРОВАНИЕ КООРДИНАТ (как в планетариях: h m s / ° ′ ″)
========================================================= */

function degToHMS(raDeg: number): string {
  const totalHours = ((raDeg % 360) + 360) % 360 / 15;
  const h = Math.floor(totalHours);
  const mFloat = (totalHours - h) * 60;
  const m = Math.floor(mFloat);
  const s = (mFloat - m) * 60;
  return `${h}ч ${m}м ${s.toFixed(1)}с`;
}

function degToDMS(decDeg: number): string {
  const sign = decDeg < 0 ? "-" : "+";
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const mFloat = (abs - d) * 60;
  const m = Math.floor(mFloat);
  const s = (mFloat - m) * 60;
  return `${sign}${d}° ${m}′ ${s.toFixed(0)}″`;
}

/* =========================================================
   ТЕКСТУРА МАРКЕРА ЗВЕЗДЫ (компактная точка с блеском,
   отличается от маркеров DSO стилистически)
========================================================= */

function makeStarMarkerTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const glow = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  glow.addColorStop(0, "#ffffff");
  glow.addColorStop(0.35, "rgba(255,244,210,0.9)");
  glow.addColorStop(1, "rgba(255,244,210,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/* =========================================================
   ТЕКСТУРА ПОДПИСИ (для сетки координат и названий созвездий)
========================================================= */

function makeLabelTexture(text: string, color = "rgba(140,180,255,0.85)"): { tex: THREE.CanvasTexture; aspect: number } {
  const fontSize = 40;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = `${fontSize}px sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 16;
  const h = fontSize + 16;
  canvas.width = w;
  canvas.height = h;
  ctx.font = `${fontSize}px sans-serif`;
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, w / 2, h / 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return { tex, aspect: w / h };
}

/* =========================================================
   ЭКВАТОРИАЛЬНАЯ СЕТКА КООРДИНАТ (шаг 10°)
========================================================= */

const GRID_RADIUS = 497;
const GRID_STEP = 10;

function buildEquatorialGrid(): THREE.Group {
  const group = new THREE.Group();
  group.name = "equatorialGrid";

  const material = new THREE.LineBasicMaterial({
    color: 0x5fa8ff,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });

  // меридианы (линии постоянного RA), от полюса до полюса
  for (let ra = 0; ra < 360; ra += GRID_STEP) {
    const pts: THREE.Vector3[] = [];
    for (let dec = -90; dec <= 90; dec += 4) {
      pts.push(raDecToVector3(ra, dec, GRID_RADIUS));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    group.add(new THREE.Line(geo, material));
  }

  // параллели (линии постоянного склонения), включая небесный экватор
  for (let dec = -80; dec <= 80; dec += GRID_STEP) {
    const pts: THREE.Vector3[] = [];
    for (let ra = 0; ra <= 360; ra += 4) {
      pts.push(raDecToVector3(ra, dec, GRID_RADIUS));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const isEquator = dec === 0;
    const mat = isEquator
      ? new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55, depthWrite: false })
      : material;
    group.add(new THREE.Line(geo, mat));
  }

  // подписи склонения вдоль меридиана RA=0
  for (let dec = -80; dec <= 80; dec += GRID_STEP) {
    if (dec === 0) continue;
    const { tex, aspect } = makeLabelTexture(`${dec > 0 ? "+" : ""}${dec}°`);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true });
    const sprite = new THREE.Sprite(mat);
    const h = 9;
    sprite.scale.set(h * aspect, h, 1);
    sprite.position.copy(raDecToVector3(0.5, dec, GRID_RADIUS + 3));
    group.add(sprite);
  }

  // подписи прямого восхождения вдоль небесного экватора
  for (let ra = 0; ra < 360; ra += GRID_STEP) {
    const { tex, aspect } = makeLabelTexture(`${Math.round(ra / 15)}ч`);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true });
    const sprite = new THREE.Sprite(mat);
    const h = 9;
    sprite.scale.set(h * aspect, h, 1);
    sprite.position.copy(raDecToVector3(ra, 3, GRID_RADIUS + 3));
    group.add(sprite);
  }

  return group;
}

/* =========================================================
   АСТЕРИЗМЫ СОЗВЕЗДИЙ (официальные фигуры IAU — стартовый
   набор наиболее известных созвездий; формат легко
   расширяется добавлением новых записей в constellationLines.json)
========================================================= */

function buildConstellationLines(defs: ConstellationDef[]): THREE.Group {
  const group = new THREE.Group();
  group.name = "constellations";

  const lineMat = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });

  defs.forEach((c) => {
    const pts: THREE.Vector3[] = [];
    c.lines.forEach(([[ra1, dec1], [ra2, dec2]]) => {
      const va = raDecToVector3(ra1, dec1, GRID_RADIUS);
      const vb = raDecToVector3(ra2, dec2, GRID_RADIUS);
      pts.push(va, vb);
    });
    if (pts.length === 0) return;
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const segments = new THREE.LineSegments(geo, lineMat);
    group.add(segments);
  });

  return group;
}

// названия созвездий вынесены в отдельную группу с отдельным переключателем
// в консоли управления и своим (тёплым, отличным от линий) цветом — чтобы
// подпись включалась только "по желанию" и не сливалась со звёздами
function buildConstellationNames(defs: ConstellationDef[]): THREE.Group {
  const group = new THREE.Group();
  group.name = "constellation-names";

  defs.forEach((c) => {
    const centroid = new THREE.Vector3();
    let n = 0;
    c.lines.forEach(([[ra1, dec1], [ra2, dec2]]) => {
      centroid.add(raDecToVector3(ra1, dec1, GRID_RADIUS));
      centroid.add(raDecToVector3(ra2, dec2, GRID_RADIUS));
      n += 2;
    });
    if (n === 0) return;
    centroid.multiplyScalar(1 / n);
    // немного приподнимаем над сферой линий/звёзд — надпись всегда поверх,
    // аккуратно, без наложения на сами звёзды
    centroid.setLength(GRID_RADIUS + 10);
    const { tex, aspect } = makeLabelTexture(c.name, "rgba(255,209,122,0.9)");
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true });
    const sprite = new THREE.Sprite(mat);
    const h = 13;
    sprite.scale.set(h * aspect, h, 1);
    sprite.position.copy(centroid);
    group.add(sprite);
  });

  return group;
}

// границы созвездий (официальные, IAU/Delporte) — тонкие пунктирные
// многоугольники, отдельный переключатель, включаются "по желанию"
function buildConstellationBounds(defs: ConstellationBoundaryDef[]): THREE.Group {
  const group = new THREE.Group();
  group.name = "constellation-bounds";

  const mat = new THREE.LineDashedMaterial({
    color: 0xffcc66,
    transparent: true,
    opacity: 0.4,
    dashSize: 3,
    gapSize: 2,
    depthWrite: false,
  });

  defs.forEach((c) => {
    c.rings.forEach((ring) => {
      if (ring.length < 2) return;
      const pts = ring.map(([ra, dec]) => raDecToVector3(ra, dec, GRID_RADIUS - 1));
      pts.push(pts[0].clone());
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      group.add(line);
    });
  });

  return group;
}

/* =========================================================
   ПЛАВНАЯ АНИМАЦИЯ
========================================================= */

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/* =========================================================
   КОМПОНЕНТ
========================================================= */

function SkyMap() {
  const navigate = useNavigate();
  const mountRef = useRef<HTMLDivElement>(null);

  const objects = useMemo(() => buildObjectList(), []);

  const [mode, setMode] = useState<ViewMode>("outside");
  const [visibleCatalogs, setVisibleCatalogs] = useState<
    Record<Catalog, boolean>
  >({
    messier: true,
    caldwell: true,
    ngc: true,
  });
  const [selected, setSelected] = useState<SkyObject | null>(null);
  const [selectedStar, setSelectedStar] = useState<NamedStar | null>(null);
  const [jumpTarget, setJumpTarget] = useState("");
  const [showGrid, setShowGrid] = useState(false);
  // Звёзды, линии созвездий и их границы объединены в один слой:
  // раньше это были три независимых чекбокса, из-за чего части одной и той же
  // картины неба включались/выключались порознь и выглядели разрозненно.
  const [showStarsAndConstellations, setShowStarsAndConstellations] = useState(true);
  const [showConstellationNames, setShowConstellationNames] = useState(true);
  const [legendCollapsed, setLegendCollapsed] = useState(false);

  // мутируемое состояние сцены, не вызывающее ре-рендер React
  const sceneState = useRef<{
    renderer?: THREE.WebGLRenderer;
    scene?: THREE.Scene;
    camera?: THREE.PerspectiveCamera;
    worldGroup?: THREE.Group;
    groups: Record<Catalog, THREE.Group>;
    pointBuckets: { catalog: Catalog; points: THREE.Points; objs: SkyObject[] }[];
    starBucket?: { points: THREE.Points; stars: NamedStar[] };
    gridGroup?: THREE.Group;
    constellationGroup?: THREE.Group;
    constellationNamesGroup?: THREE.Group;
    boundariesGroup?: THREE.Group;
    namedStarsGroup?: THREE.Group;
    idToPosition: Map<string, THREE.Vector3>;
    highlight?: THREE.Sprite;
    starHighlight?: THREE.Sprite;
    azimuth: number;
    elevation: number;
    dragging: boolean;
    lastX: number;
    lastY: number;
    moved: boolean;
    outsideDistance: number;
    mode: ViewMode;
    animStart: number | null;
    animFrom: { azimuth: number; elevation: number; distance: number; fov: number };
    animTo: { azimuth: number; elevation: number; distance: number; fov: number };
    animDuration: number;
    frameId?: number;
  }>({
    groups: { messier: new THREE.Group(), caldwell: new THREE.Group(), ngc: new THREE.Group() },
    pointBuckets: [],
    idToPosition: new Map(),
    azimuth: 0,
    elevation: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    moved: false,
    outsideDistance: OUTSIDE_DISTANCE,
    mode: "outside",
    animStart: null,
    animFrom: { azimuth: 0, elevation: 0, distance: OUTSIDE_DISTANCE, fov: OUTSIDE_FOV },
    animTo: { azimuth: 0, elevation: 0, distance: OUTSIDE_DISTANCE, fov: OUTSIDE_FOV },
    animDuration: 900,
  });

  /* ---------- ИНИЦИАЛИЗАЦИЯ СЦЕНЫ (один раз) ---------- */

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const st = sceneState.current;

    const scene = new THREE.Scene();
    st.scene = scene;

    const camera = new THREE.PerspectiveCamera(
      OUTSIDE_FOV,
      mount.clientWidth / mount.clientHeight,
      0.1,
      5000
    );
    camera.position.set(0, 0, OUTSIDE_DISTANCE);
    st.camera = camera;

    // antialias выключен и pixelRatio ограничен — для слабого железа это
    // основная экономия GPU-времени на каждый кадр
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);
    st.renderer = renderer;

    const worldGroup = new THREE.Group();
    scene.add(worldGroup);
    st.worldGroup = worldGroup;

    // --- непрозрачная "подложка": сплошная тёмная сфера чуть меньшего
    //     радиуса, чем звёзды. Она нужна только для того, чтобы дальняя
    //     полусфера физически перекрывалась ближней (depth-test) — раньше
    //     звёзды/маркеры "просвечивали" насквозь без неё. ---
    const backdropGeo = new THREE.SphereGeometry(STAR_RADIUS - 6, 32, 16);
    const backdropMat = new THREE.MeshBasicMaterial({
      color: 0x02030a,
      side: THREE.DoubleSide,
      depthWrite: true,
      depthTest: true,
    });
    const starMesh = new THREE.Mesh(backdropGeo, backdropMat);
    worldGroup.add(starMesh);

    // --- звёздный фон: НАСТОЯЩИЕ точки-спрайты (как у объектов каталогов
    //     и именных звёзд), а не запечённая равнопрямоугольная текстура.
    //     Текстура на сфере искажает звёзды у полюсов (кружок в текстуре
    //     физически "растягивается" в иглу возле полюса из-за проекции) —
    //     точки же всегда развёрнуты к камере и выглядят одинаково круглыми
    //     в любой точке неба, включая полюса. Разбито на группы по яркости
    //     и цвету (B-V), чтобы не терять и то и другое при малом числе draw call'ов. ---
    const bgStars = starsData as StarRec[];
    const starGroupsByColor = new Map<string, { mag: number; pos: THREE.Vector3 }[]>();
    bgStars.forEach((s) => {
      const key = bvToCss(s.bv);
      if (!starGroupsByColor.has(key)) starGroupsByColor.set(key, []);
      starGroupsByColor.get(key)!.push({
        mag: s.mag,
        pos: raDecToVector3(s.ra, s.dec, STAR_RADIUS),
      });
    });
    const bgStarTex = makeStarMarkerTexture();
    const bgSizeTiers: { max: number; size: number }[] = [
      { max: 1.5, size: 6.5 },
      { max: 3.0, size: 5 },
      { max: 4.5, size: 3.6 },
      { max: 100, size: 2.4 },
    ];
    starGroupsByColor.forEach((list, colorKey) => {
      bgSizeTiers.forEach((tier, idx) => {
        const prevMax = idx === 0 ? -100 : bgSizeTiers[idx - 1].max;
        const bucket = list.filter((s) => s.mag > prevMax && s.mag <= tier.max);
        if (bucket.length === 0) return;
        const geo = new THREE.BufferGeometry();
        const pos = new Float32Array(bucket.length * 3);
        bucket.forEach((s, i) => {
          pos[i * 3] = s.pos.x;
          pos[i * 3 + 1] = s.pos.y;
          pos[i * 3 + 2] = s.pos.z;
        });
        geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        const mat = new THREE.PointsMaterial({
          map: bgStarTex,
          color: colorKey,
          size: tier.size,
          transparent: true,
          depthWrite: false,
          depthTest: true,
          sizeAttenuation: true,
        });
        worldGroup.add(new THREE.Points(geo, mat));
      });
    });

    // --- группы маркеров по каталогам ---
    (Object.keys(st.groups) as Catalog[]).forEach((cat) => {
      worldGroup.add(st.groups[cat]);
    });

    const markerTextures: Record<Catalog, THREE.CanvasTexture> = {
      messier: makeMarkerTexture(CATALOG_COLORS.messier),
      caldwell: makeMarkerTexture(CATALOG_COLORS.caldwell),
      ngc: makeMarkerTexture(CATALOG_COLORS.ngc),
    };

    // валидные объекты (с корректными RA/Dec) + запоминаем позицию каждого
    // объекта один раз — используется для подсветки и перехода "по запросу"
    const validObjects = objects.filter((o) => {
      const raDeg = raToDegrees(o.ra);
      const decDeg = decToDegrees(o.dec);
      if (raDeg === null || decDeg === null) return false;
      st.idToPosition.set(o.id, raDecToVector3(raDeg, decDeg, SPHERE_RADIUS));
      return true;
    });

    // маркеры каждого каталога объединены всего в 2 яруса по яркости —
    // это 3 каталога × максимум 2 = до 6 draw call'ов вместо 224 отдельных
    // спрайтов, при этом деление на "ярче/тусклее" сохраняется
    const brightnessTiers: { max: number; size: number }[] = [
      { max: 6, size: 15 },
      { max: 100, size: 9 },
    ];

    (Object.keys(st.groups) as Catalog[]).forEach((cat) => {
      const catObjects = validObjects.filter((o) => o.catalog === cat);

      brightnessTiers.forEach((tier, idx) => {
        const prevMax = idx === 0 ? -100 : brightnessTiers[idx - 1].max;
        const bucket = catObjects.filter((o) => {
          const m = o.magnitude ?? 8;
          return m > prevMax && m <= tier.max;
        });
        if (bucket.length === 0) return;

        const geo = new THREE.BufferGeometry();
        const pos = new Float32Array(bucket.length * 3);
        bucket.forEach((o, i) => {
          const v = st.idToPosition.get(o.id)!;
          pos[i * 3] = v.x;
          pos[i * 3 + 1] = v.y;
          pos[i * 3 + 2] = v.z;
        });
        geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));

        const mat = new THREE.PointsMaterial({
          map: markerTextures[cat],
          size: tier.size,
          transparent: true,
          depthWrite: false,
          sizeAttenuation: true,
        });
        const points = new THREE.Points(geo, mat);
        st.groups[cat].add(points);
        st.pointBuckets.push({ catalog: cat, points, objs: bucket });
      });
    });

    // --- маркер подсветки выбранного объекта ---
    const highlightTex = makeHighlightTexture();
    const highlightMat = new THREE.SpriteMaterial({
      map: highlightTex,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      opacity: 0,
    });
    const highlightSprite = new THREE.Sprite(highlightMat);
    highlightSprite.scale.set(26, 26, 1);
    worldGroup.add(highlightSprite);
    st.highlight = highlightSprite;

    // --- отдельная подсветка для выбранной звезды (другой цвет) ---
    const starHighlightMat = new THREE.SpriteMaterial({
      map: highlightTex,
      color: 0xffe9a8,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      opacity: 0,
    });
    const starHighlightSprite = new THREE.Sprite(starHighlightMat);
    starHighlightSprite.scale.set(20, 20, 1);
    worldGroup.add(starHighlightSprite);
    st.starHighlight = starHighlightSprite;

    // --- именные звёзды (кликабельные, с обозначением Байера) ---
    const namedStars = namedStarsData as NamedStar[];
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(namedStars.length * 3);
    namedStars.forEach((s, i) => {
      const v = raDecToVector3(s.ra, s.dec, SPHERE_RADIUS);
      starPos[i * 3] = v.x;
      starPos[i * 3 + 1] = v.y;
      starPos[i * 3 + 2] = v.z;
    });
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const starMarkerTex = makeStarMarkerTexture();
    const starPointsMat = new THREE.PointsMaterial({
      map: starMarkerTex,
      size: 10,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      sizeAttenuation: true,
    });
    const starPoints = new THREE.Points(starGeo, starPointsMat);
    const namedStarsGroup = new THREE.Group();
    namedStarsGroup.add(starPoints);
    namedStarsGroup.visible = true;
    worldGroup.add(namedStarsGroup);
    st.namedStarsGroup = namedStarsGroup;
    st.starBucket = { points: starPoints, stars: namedStars };

    // --- экваториальная сетка (шаг 10°), по умолчанию скрыта ---
    const gridGroup = buildEquatorialGrid();
    gridGroup.visible = false;
    worldGroup.add(gridGroup);
    st.gridGroup = gridGroup;

    // --- астеризмы созвездий (линии, названия, официальные границы IAU) ---
    const constellationDefs = constellationLinesData as ConstellationDef[];
    const constellationGroup = buildConstellationLines(constellationDefs);
    constellationGroup.visible = true;
    worldGroup.add(constellationGroup);
    st.constellationGroup = constellationGroup;

    const constellationNamesGroup = buildConstellationNames(constellationDefs);
    constellationNamesGroup.visible = true;
    worldGroup.add(constellationNamesGroup);
    st.constellationNamesGroup = constellationNamesGroup;

    const boundariesGroup = buildConstellationBounds(
      constellationBoundsData as ConstellationBoundaryDef[]
    );
    boundariesGroup.visible = true;
    worldGroup.add(boundariesGroup);
    st.boundariesGroup = boundariesGroup;

    /* ---------- УПРАВЛЕНИЕ ---------- */

    const raycaster = new THREE.Raycaster();
    raycaster.params.Points = { threshold: 9 };
    const pointerNDC = new THREE.Vector2();

    // --- поддержка мультитач pinch-to-zoom (двумя пальцами), как в
    //     Stellarium: одно касание вращает сферу, два — приближают/отдаляют ---
    const activePointers = new Map<number, { x: number; y: number }>();
    let pinchStartDist: number | null = null;
    let pinchStartDistance = st.outsideDistance;
    let pinchStartFov = INSIDE_FOV;

    function pointerDistance() {
      const pts = Array.from(activePointers.values());
      if (pts.length < 2) return null;
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      return Math.hypot(dx, dy);
    }

    function onPointerDown(e: PointerEvent) {
      (e.target as HTMLElement)?.setPointerCapture?.(e.pointerId);
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointers.size >= 2) {
        // переход в режим pinch — прекращаем однопальцевое вращение
        st.dragging = false;
        pinchStartDist = pointerDistance();
        pinchStartDistance = st.outsideDistance;
        pinchStartFov = st.camera?.fov ?? INSIDE_FOV;
        return;
      }

      st.dragging = true;
      st.moved = false;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
    }

    function onPointerMove(e: PointerEvent) {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (activePointers.size >= 2) {
        const dist = pointerDistance();
        if (dist !== null && pinchStartDist !== null && pinchStartDist > 0) {
          const ratio = dist / pinchStartDist;
          if (st.mode === "outside") {
            st.outsideDistance = THREE.MathUtils.clamp(
              pinchStartDistance / ratio,
              650,
              2400
            );
          } else if (st.camera) {
            st.camera.fov = THREE.MathUtils.clamp(
              pinchStartFov / ratio,
              35,
              100
            );
            st.camera.updateProjectionMatrix();
          }
        }
        return;
      }

      if (!st.dragging) return;
      const dx = e.clientX - st.lastX;
      const dy = e.clientY - st.lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) st.moved = true;
      st.lastX = e.clientX;
      st.lastY = e.clientY;

      const sensitivity = 0.005;
      if (st.mode === "outside") {
        st.azimuth += dx * sensitivity;
        st.elevation = THREE.MathUtils.clamp(
          st.elevation + dy * sensitivity,
          -1.4,
          1.4
        );
      } else {
        st.azimuth -= dx * sensitivity;
        st.elevation = THREE.MathUtils.clamp(
          st.elevation + dy * sensitivity,
          -1.4,
          1.4
        );
      }
    }

    function onPointerUp(e: PointerEvent) {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStartDist = null;
      if (activePointers.size >= 1) {
        // ещё остался один палец на экране — не triggerим клик-выбор объекта,
        // просто возобновляем вращение этим пальцем
        const remaining = Array.from(activePointers.entries())[0];
        st.lastX = remaining[1].x;
        st.lastY = remaining[1].y;
        st.dragging = true;
        st.moved = true;
        return;
      }
      st.dragging = false;
      if (!st.moved && st.camera && st.scene) {
        pointerNDC.x = (e.clientX / mount!.clientWidth) * 2 - 1;
        pointerNDC.y = -(e.clientY / mount!.clientHeight) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, st.camera);

        const candidates = st.pointBuckets.filter(
          (b) => st.groups[b.catalog].visible
        );
        const pickables: THREE.Points[] = candidates.map((b) => b.points);
        const starVisible = !!st.namedStarsGroup?.visible;
        if (starVisible && st.starBucket) pickables.push(st.starBucket.points);

        const hits = raycaster.intersectObjects(pickables, false);
        if (hits.length > 0 && hits[0].index !== undefined) {
          const hitObject = hits[0].object;
          if (starVisible && st.starBucket && hitObject === st.starBucket.points) {
            const star = st.starBucket.stars[hits[0].index!];
            if (star) selectStar(star);
          } else {
            const bucket = candidates.find((b) => b.points === hitObject);
            const obj = bucket?.objs[hits[0].index!];
            if (obj) selectObject(obj);
          }
        }
      }
    }

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      if (st.mode === "outside") {
        st.outsideDistance = THREE.MathUtils.clamp(
          st.outsideDistance + e.deltaY * 0.6,
          650,
          2400
        );
      } else if (st.camera) {
        st.camera.fov = THREE.MathUtils.clamp(
          st.camera.fov + e.deltaY * 0.03,
          35,
          100
        );
        st.camera.updateProjectionMatrix();
      }
    }

    function selectObject(obj: SkyObject) {
      setSelectedStar(null);
      if (st.starHighlight) (st.starHighlight.material as THREE.SpriteMaterial).opacity = 0;
      setSelected(obj);
      const pos = st.idToPosition.get(obj.id);
      if (pos && st.highlight) {
        st.highlight.position.copy(pos);
        (st.highlight.material as THREE.SpriteMaterial).opacity = 1;
      }
    }

    function selectStar(star: NamedStar) {
      setSelected(null);
      if (st.highlight) (st.highlight.material as THREE.SpriteMaterial).opacity = 0;
      setSelectedStar(star);
      const pos = raDecToVector3(star.ra, star.dec, SPHERE_RADIUS);
      if (st.starHighlight) {
        st.starHighlight.position.copy(pos);
        (st.starHighlight.material as THREE.SpriteMaterial).opacity = 1;
      }
    }

    mount.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    mount.addEventListener("wheel", onWheel, { passive: false });

    function onResize() {
      if (!mount || !st.camera || !st.renderer) return;
      st.camera.aspect = mount.clientWidth / mount.clientHeight;
      st.camera.updateProjectionMatrix();
      st.renderer.setSize(mount.clientWidth, mount.clientHeight);
    }
    window.addEventListener("resize", onResize);

    /* ---------- ЦИКЛ РЕНДЕРА ---------- */

    function animate(t: number) {
      const st2 = sceneState.current;

      if (st2.animStart !== null) {
        const elapsed = t - st2.animStart;
        const p = Math.min(1, elapsed / st2.animDuration);
        const e = easeInOutCubic(p);
        st2.azimuth =
          st2.animFrom.azimuth + (st2.animTo.azimuth - st2.animFrom.azimuth) * e;
        st2.elevation =
          st2.animFrom.elevation +
          (st2.animTo.elevation - st2.animFrom.elevation) * e;
        st2.outsideDistance =
          st2.animFrom.distance + (st2.animTo.distance - st2.animFrom.distance) * e;
        if (st2.camera) {
          st2.camera.fov = st2.animFrom.fov + (st2.animTo.fov - st2.animFrom.fov) * e;
          st2.camera.updateProjectionMatrix();
        }
        if (p >= 1) st2.animStart = null;
      }

      if (st2.worldGroup && st2.camera) {
        if (st2.mode === "outside") {
          st2.worldGroup.rotation.set(0, 0, 0);
          st2.worldGroup.rotation.y = st2.azimuth;
          st2.worldGroup.rotation.x = st2.elevation;
          st2.camera.position.set(0, 0, st2.outsideDistance);
          st2.camera.lookAt(0, 0, 0);
        } else {
          st2.worldGroup.rotation.set(0, 0, 0);
          st2.camera.position.set(0, 0, 0.001);
          st2.camera.rotation.order = "YXZ";
          st2.camera.rotation.y = st2.azimuth;
          st2.camera.rotation.x = st2.elevation;
        }
      }

      if (st2.highlight) {
        const mat = st2.highlight.material as THREE.SpriteMaterial;
        if (mat.opacity > 0) {
          const pulse = 26 + Math.sin(t * 0.006) * 4;
          st2.highlight.scale.set(pulse, pulse, 1);
        }
      }

      if (st2.renderer && st2.scene && st2.camera) {
        st2.renderer.render(st2.scene, st2.camera);
      }
      st2.frameId = requestAnimationFrame(animate);
    }
    st.frameId = requestAnimationFrame(animate);

    return () => {
      if (st.frameId) cancelAnimationFrame(st.frameId);
      mount.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      mount.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
      scene.traverse((obj) => {
        const anyObj = obj as unknown as {
          geometry?: THREE.BufferGeometry;
          material?: THREE.Material | THREE.Material[];
        };
        anyObj.geometry?.dispose();
        const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
        mats.forEach((m) => {
          if (!m) return;
          const withMap = m as THREE.Material & { map?: THREE.Texture | null };
          withMap.map?.dispose();
          m.dispose();
        });
      });
      if (mount.contains(renderer.domElement)) {
        mount.removeChild(renderer.domElement);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- ПЕРЕКЛЮЧЕНИЕ ВИДИМОСТИ КАТАЛОГОВ ---------- */

  useEffect(() => {
    const st = sceneState.current;
    (Object.keys(st.groups) as Catalog[]).forEach((cat) => {
      st.groups[cat].visible = visibleCatalogs[cat];
    });
  }, [visibleCatalogs]);

  useEffect(() => {
    const st = sceneState.current;
    if (st.gridGroup) st.gridGroup.visible = showGrid;
  }, [showGrid]);

  useEffect(() => {
    const st = sceneState.current;
    // Единый слой: звёзды + линии созвездий + границы созвездий переключаются вместе.
    if (st.namedStarsGroup) st.namedStarsGroup.visible = showStarsAndConstellations;
    if (st.constellationGroup) st.constellationGroup.visible = showStarsAndConstellations;
    if (st.boundariesGroup) st.boundariesGroup.visible = showStarsAndConstellations;
  }, [showStarsAndConstellations]);

  useEffect(() => {
    const st = sceneState.current;
    if (st.constellationNamesGroup) st.constellationNamesGroup.visible = showConstellationNames;
  }, [showConstellationNames]);

  /* ---------- ПЕРЕКЛЮЧЕНИЕ РЕЖИМА (снаружи / изнутри) ---------- */

  function switchMode(next: ViewMode) {
    if (next === mode) return;
    const st = sceneState.current;

    st.animFrom = {
      azimuth: st.azimuth,
      elevation: st.elevation,
      distance: st.outsideDistance,
      fov: st.camera?.fov ?? OUTSIDE_FOV,
    };
    st.animTo = {
      azimuth: st.azimuth,
      elevation: st.elevation,
      distance: next === "outside" ? OUTSIDE_DISTANCE : st.outsideDistance,
      fov: next === "outside" ? OUTSIDE_FOV : INSIDE_FOV,
    };
    st.mode = next;
    st.animStart = performance.now();
    setMode(next);
  }

  /* ---------- ПЕРЕХОД К ОБЪЕКТУ ПО ЗАПРОСУ ---------- */

  function jumpToObject(obj: SkyObject) {
    const st = sceneState.current;
    const raDeg = raToDegrees(obj.ra);
    const decDeg = decToDegrees(obj.dec);
    if (raDeg === null || decDeg === null) return;

    // азимут/высота, при которых объект оказывается по центру экрана
    const targetAzimuth =
      st.mode === "outside" ? -THREE.MathUtils.degToRad(raDeg) : THREE.MathUtils.degToRad(raDeg);
    const targetElevation =
      st.mode === "outside"
        ? -THREE.MathUtils.degToRad(decDeg)
        : THREE.MathUtils.degToRad(decDeg);

    st.animFrom = {
      azimuth: st.azimuth,
      elevation: st.elevation,
      distance: st.outsideDistance,
      fov: st.camera?.fov ?? OUTSIDE_FOV,
    };
    st.animTo = {
      azimuth: targetAzimuth,
      elevation: targetElevation,
      distance: st.mode === "outside" ? Math.min(st.outsideDistance, 900) : st.outsideDistance,
      fov: st.camera?.fov ?? (st.mode === "outside" ? OUTSIDE_FOV : INSIDE_FOV),
    };
    st.animStart = performance.now();

    setSelected(obj);
    setSelectedStar(null);
    if (st.starHighlight) (st.starHighlight.material as THREE.SpriteMaterial).opacity = 0;
    const pos = st.idToPosition.get(obj.id);
    if (pos && st.highlight) {
      st.highlight.position.copy(pos);
      (st.highlight.material as THREE.SpriteMaterial).opacity = 1;
    }
  }

  function toggleCatalog(cat: Catalog) {
    setVisibleCatalogs((prev) => ({ ...prev, [cat]: !prev[cat] }));
  }

  const searchMatches = useMemo(() => {
    if (jumpTarget.trim().length < 2) return [];
    const q = jumpTarget.trim().toLowerCase();
    return objects
      .filter(
        (o) =>
          o.name.toLowerCase().includes(q) ||
          o.designation.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [jumpTarget, objects]);

  return (
    <div className="skymap-page">
      <div className="skymap-canvas" ref={mountRef} />

      <div className="skymap-topbar">
        <button className="skymap-back" onClick={() => navigate("/")}>
          ← Главная
        </button>

        <div className="skymap-mode-switch">
          <button
            className={mode === "outside" ? "selected" : ""}
            onClick={() => switchMode("outside")}
          >
            🌐 Снаружи
          </button>
          <button
            className={mode === "inside" ? "selected" : ""}
            onClick={() => switchMode("inside")}
          >
            🔭 Изнутри
          </button>
        </div>
      </div>

      <div className={`skymap-legend${legendCollapsed ? " collapsed" : ""}`}>
        <button
          type="button"
          className="skymap-legend-toggle"
          onClick={() => setLegendCollapsed((v) => !v)}
        >
          <span>⚙ Слои</span>
          <span className="skymap-legend-chevron">{legendCollapsed ? "▸" : "▾"}</span>
        </button>

        {!legendCollapsed && (
          <div className="skymap-legend-body">
            {(Object.keys(CATALOG_LABELS) as Catalog[]).map((cat) => (
              <label key={cat} className="skymap-legend-item">
                <input
                  type="checkbox"
                  checked={visibleCatalogs[cat]}
              onChange={() => toggleCatalog(cat)}
            />
            <span
              className="skymap-legend-dot"
              style={{ background: CATALOG_COLORS[cat] }}
            />
            {CATALOG_LABELS[cat]}
          </label>
        ))}

        <div className="skymap-legend-sep" />

        <label className="skymap-legend-item">
          <input
            type="checkbox"
            checked={showStarsAndConstellations}
            onChange={() => setShowStarsAndConstellations((v) => !v)}
          />
          <span className="skymap-legend-dot" style={{ background: "#fff4d1" }} />
          Звёзды и созвездия (линии, границы)
        </label>

        <label className="skymap-legend-item">
          <input
            type="checkbox"
            checked={showConstellationNames}
            onChange={() => setShowConstellationNames((v) => !v)}
          />
          <span className="skymap-legend-dot" style={{ background: "#ffd17a" }} />
          Названия созвездий
        </label>

        <label className="skymap-legend-item">
          <input
            type="checkbox"
            checked={showGrid}
            onChange={() => setShowGrid((v) => !v)}
          />
          <span className="skymap-legend-dot" style={{ background: "#5fa8ff" }} />
          Экв. сетка (10°)
        </label>
          </div>
        )}
      </div>

      <div className="skymap-search">
        <input
          type="text"
          placeholder="Показать объект: M31, Крабовидная..."
          value={jumpTarget}
          onChange={(e) => setJumpTarget(e.target.value)}
        />
        {searchMatches.length > 0 && (
          <div className="skymap-search-results">
            {searchMatches.map((o) => (
              <button
                key={o.id}
                onClick={() => {
                  jumpToObject(o);
                  setJumpTarget("");
                }}
              >
                <span
                  className="skymap-legend-dot"
                  style={{ background: CATALOG_COLORS[o.catalog] }}
                />
                {o.designation} — {o.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {selected && (
        <div className="skymap-info-panel">
          <button className="skymap-info-close" onClick={() => setSelected(null)}>
            ✕
          </button>
          <div className="skymap-info-badge" style={{ background: CATALOG_COLORS[selected.catalog] }}>
            {CATALOG_LABELS[selected.catalog]}
          </div>
          <h2>{selected.designation}</h2>
          <div className="skymap-info-name">{selected.name}</div>
          <div className="skymap-info-row">
            <span>Тип</span>
            <span>{selected.type}</span>
          </div>
          <div className="skymap-info-row">
            <span>Созвездие</span>
            <span>{selected.constellation}</span>
          </div>
          <div className="skymap-info-row">
            <span>RA / Dec</span>
            <span>
              {selected.ra} / {selected.dec}
            </span>
          </div>
          <div className="skymap-info-row">
            <span>Величина</span>
            <span>{selected.magnitude ?? "—"}</span>
          </div>
          <div className="skymap-info-row">
            <span>Размер</span>
            <span>{selected.angularSize ?? "—"}</span>
          </div>
        </div>
      )}

      {selectedStar && (
        <div className="skymap-star-panel">
          <button className="skymap-info-close" onClick={() => setSelectedStar(null)}>
            ✕
          </button>
          <div className="skymap-star-designation">
            {selectedStar.designation}
            <span className="skymap-star-con"> {selectedStar.constellation}</span>
          </div>
          {selectedStar.name && (
            <h2 className="skymap-star-name">{selectedStar.name}</h2>
          )}
          <div className="skymap-star-grid">
            <div className="skymap-star-cell">
              <span>Прямое восхождение</span>
              <strong>{degToHMS(selectedStar.ra)}</strong>
            </div>
            <div className="skymap-star-cell">
              <span>Склонение</span>
              <strong>{degToDMS(selectedStar.dec)}</strong>
            </div>
            <div className="skymap-star-cell">
              <span>Видимая величина</span>
              <strong>{selectedStar.mag.toFixed(2)}ᵐ</strong>
            </div>
            <div className="skymap-star-cell">
              <span>Спектральный класс</span>
              <strong>{selectedStar.spectral}</strong>
            </div>
          </div>
        </div>
      )}

      <div className="skymap-hint">
        Перетаскивай мышью, чтобы оглядеться · колесо мыши — приближение
      </div>
    </div>
  );
}

export default SkyMap;
