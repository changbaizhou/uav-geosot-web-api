import express from "express";
import cors from "cors";
import { nanoid } from "nanoid";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8088);
const MAX_GRID_CELLS = 9000;
const MAX_HEIGHT_LAYERS = 12;
const MAX_FEATURES = 50;
const MAX_RING_POINTS = 300;
const MAX_LINE_POINTS = 500;
const RESULT_TTL_MS = 30 * 60 * 1000;
const RESULT_CLEANUP_MS = 5 * 60 * 1000;
const EARTH_RADIUS = 6378137;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "http://127.0.0.1:8088,http://localhost:8088")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const isProduction = process.env.NODE_ENV === "production";

app.disable("x-powered-by");
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" },
  strictTransportSecurity: isProduction ? undefined : false,
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-eval'", "'wasm-unsafe-eval'"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": ["'self'", "data:", "blob:", "https://*.tile.openstreetmap.org", "https://tile.openstreetmap.org", "https://server.arcgisonline.com"],
      "connect-src": ["'self'", "https://*.tile.openstreetmap.org", "https://tile.openstreetmap.org", "https://server.arcgisonline.com"],
      "worker-src": ["'self'", "blob:"],
      "font-src": ["'self'", "data:"],
      "object-src": ["'none'"],
      "upgrade-insecure-requests": isProduction ? [] : null
    }
  }
}));
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(httpError(403, "Origin is not allowed."));
  }
}));
app.use("/api", rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));
const heavyApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many planning requests. Please wait and try again.",
    status: 429
  }
});
app.use(express.json({ limit: "2mb" }));
app.use("/cesium", express.static(path.join(__dirname, "node_modules/cesium/Build/Cesium"), {
  immutable: true,
  maxAge: "1d"
}));
app.use(express.static("public", {
  extensions: ["html"],
  maxAge: isProduction ? "10m" : 0,
  etag: isProduction,
  setHeaders(res) {
    if (!isProduction) res.setHeader("Cache-Control", "no-store");
  }
}));

const results = new Map();

function rememberResult(route) {
  results.set(route.id, {
    route,
    expiresAt: Date.now() + RESULT_TTL_MS
  });
}

function getStoredResult(id) {
  const entry = results.get(id);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    results.delete(id);
    return null;
  }
  return entry.route;
}

function cleanupExpiredResults() {
  const now = Date.now();
  for (const [id, entry] of results.entries()) {
    if (entry.expiresAt <= now) results.delete(id);
  }
}

setInterval(cleanupExpiredResults, RESULT_CLEANUP_MS).unref();

const LEVELS = {
  15: { label: "L15", angle: 1 / 60, note: "1′, approx. 1.6-1.9 km near 32N" },
  16: { label: "L16", angle: 32 / 3600, note: "32″, approx. 0.84-0.99 km near 32N" },
  17: { label: "L17", angle: 16 / 3600, note: "16″, approx. 420-493 m near 32N" },
  18: { label: "L18", angle: 8 / 3600, note: "8″, approx. 210-246 m near 32N" },
  19: { label: "L19", angle: 4 / 3600, note: "4″, approx. 105-123 m near 32N" },
  20: { label: "L20", angle: 2 / 3600, note: "2″, approx. 52-62 m near 32N" },
  21: { label: "L21", angle: 1 / 3600, note: "1″, approx. 26-31 m near 32N" },
  22: { label: "L22", angle: 0.5 / 3600, note: "0.5″, approx. 13-15 m near 32N" }
};

function assertLevel(level) {
  const value = Number(level);
  if (!LEVELS[value]) {
    const supported = Object.keys(LEVELS).join(", ");
    throw httpError(400, `Unsupported GeoSOT level. Supported levels: ${supported}`);
  }
  return value;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function bboxOfPolygon(polygon) {
  const coords = polygon?.geometry?.coordinates?.[0] || polygon?.coordinates?.[0] || polygon;
  if (!Array.isArray(coords) || coords.length < 4) {
    throw httpError(400, "A valid polygon is required.");
  }
  validateCoordinateList(coords, MAX_RING_POINTS, "polygon");

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  for (const [lon, lat] of coords) {
    west = Math.min(west, lon);
    south = Math.min(south, lat);
    east = Math.max(east, lon);
    north = Math.max(north, lat);
  }

  return { west, south, east, north };
}

function normalizePolygon(polygon) {
  if (polygon?.type === "Feature") return polygon.geometry;
  if (polygon?.type === "Polygon") return polygon;
  if (Array.isArray(polygon)) return { type: "Polygon", coordinates: [polygon] };
  throw httpError(400, "Polygon must be a GeoJSON Feature, Polygon, or coordinate ring.");
}

function validateCoordinate(coord, label) {
  if (!Array.isArray(coord) || coord.length < 2) {
    throw httpError(400, `${label} must be a [lon, lat] coordinate.`);
  }
  const [lon, lat] = coord.map(Number);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    throw httpError(400, `${label} contains an invalid coordinate.`);
  }
}

function validateCoordinateList(coords, maxPoints, label) {
  if (!Array.isArray(coords) || coords.length > maxPoints) {
    throw httpError(413, `${label} has too many vertices. Max: ${maxPoints}.`);
  }
  coords.forEach((coord, index) => validateCoordinate(coord, `${label}[${index}]`));
}

function validateFeatures(features = []) {
  if (!Array.isArray(features)) throw httpError(400, "Features must be an array.");
  if (features.length > MAX_FEATURES) throw httpError(413, `Too many features. Max: ${MAX_FEATURES}.`);

  for (const [index, feature] of features.entries()) {
    const geometry = feature?.geometry || feature;
    if (!geometry?.type) throw httpError(400, `Feature ${index + 1} has no geometry.`);
    if (geometry.type === "LineString") {
      validateCoordinateList(geometry.coordinates, MAX_LINE_POINTS, `feature ${index + 1}`);
      continue;
    }
    if (geometry.type === "Polygon") {
      validateCoordinateList(geometry.coordinates?.[0], MAX_RING_POINTS, `feature ${index + 1}`);
      continue;
    }
    throw httpError(400, `Feature ${index + 1} type is not supported.`);
  }
}

function pointInRing(point, ring) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygon(point, polygon) {
  const geom = normalizePolygon(polygon);
  const [outer, ...holes] = geom.coordinates;
  if (!pointInRing(point, outer)) return false;
  return !holes.some((hole) => pointInRing(point, hole));
}

function toMeters(point, originLat) {
  const [lon, lat] = point;
  const x = (lon * Math.PI / 180) * EARTH_RADIUS * Math.cos(originLat * Math.PI / 180);
  const y = (lat * Math.PI / 180) * EARTH_RADIUS;
  return [x, y];
}

function distanceMeters(a, b) {
  const lat = (a[1] + b[1]) / 2;
  const [ax, ay] = toMeters(a, lat);
  const [bx, by] = toMeters(b, lat);
  return Math.hypot(ax - bx, ay - by);
}

function distancePointToSegmentMeters(point, a, b) {
  const lat = point[1];
  const [px, py] = toMeters(point, lat);
  const [ax, ay] = toMeters(a, lat);
  const [bx, by] = toMeters(b, lat);
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (!lengthSq) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pointNearLine(point, geometry, bufferMeters) {
  const coords = geometry?.coordinates || [];
  if (!Array.isArray(coords) || coords.length < 2) return false;
  for (let i = 0; i < coords.length - 1; i += 1) {
    if (distancePointToSegmentMeters(point, coords[i], coords[i + 1]) <= bufferMeters) return true;
  }
  return false;
}

function alignDown(value, step, origin = 0) {
  return origin + Math.floor((value - origin) / step) * step;
}

function alignUp(value, step, origin = 0) {
  return origin + Math.ceil((value - origin) / step) * step;
}

function estimateCellEdgeMeters(step, box) {
  const lat = (box.south + box.north) / 2;
  const lonEdge = distanceMeters([box.west, lat], [box.west + step, lat]);
  const latEdge = distanceMeters([box.west, lat], [box.west, lat + step]);
  return Math.max(1, Math.min(lonEdge, latEdge));
}

function buildHeightLayers(height = {}, verticalStep) {
  const min = Math.max(0, Number(height.min ?? 0));
  const requestedMax = Number(height.max ?? min + verticalStep);
  const max = requestedMax > min ? requestedMax : min + verticalStep;
  const layerCount = Math.max(1, Math.min(MAX_HEIGHT_LAYERS, Math.ceil((max - min) / verticalStep)));
  const layers = [];

  for (let layer = 0; layer < layerCount; layer += 1) {
    const heightMin = min + layer * verticalStep;
    const heightMax = layer === layerCount - 1 ? max : Math.min(max, min + (layer + 1) * verticalStep);
    layers.push({
      layer,
      heightMin: Number(heightMin.toFixed(2)),
      heightMax: Number(heightMax.toFixed(2)),
      centerHeight: Number(((heightMin + heightMax) / 2).toFixed(2))
    });
  }

  return layers;
}

function buildCell(level, row, col, layerInfo, lon0, lat0, step) {
  const lon1 = lon0 + step;
  const lat1 = lat0 + step;
  const center = [lon0 + step / 2, lat0 + step / 2];
  const levelText = `L${level}`;
  const geosotId = `${levelText}-${col.toString(36).toUpperCase()}-${row.toString(36).toUpperCase()}-Z${layerInfo.layer}`;
  return {
    id: geosotId,
    level,
    row,
    col,
    layer: layerInfo.layer,
    center,
    centerHeight: layerInfo.centerHeight,
    heightMin: layerInfo.heightMin,
    heightMax: layerInfo.heightMax,
    weight: 1,
    risk: 0,
    status: "flyable",
    source: "normal",
    geometry: {
      type: "Polygon",
      coordinates: [[
        [lon0, lat0],
        [lon1, lat0],
        [lon1, lat1],
        [lon0, lat1],
        [lon0, lat0]
      ]]
    }
  };
}

function generateCells({ polygon, level, height }) {
  const targetLevel = assertLevel(level);
  const gridStep = LEVELS[targetLevel].angle;
  const geom = normalizePolygon(polygon);
  const box = bboxOfPolygon(geom);

  // GeoSOT is globally aligned. The prototype uses degree-minute-second aligned
  // grid origins so user-defined areas can be regenerated consistently.
  const west = alignDown(box.west, gridStep, -180);
  const east = alignUp(box.east, gridStep, -180);
  const south = alignDown(box.south, gridStep, -90);
  const north = alignUp(box.north, gridStep, -90);
  const cols = Math.ceil((east - west) / gridStep);
  const rows = Math.ceil((north - south) / gridStep);
  const verticalStep = estimateCellEdgeMeters(gridStep, { west, south, east, north });
  const heightLayers = buildHeightLayers(height, verticalStep);

  if (rows * cols * heightLayers.length > MAX_GRID_CELLS) {
    throw httpError(
      413,
      `The selected area produces ${rows * cols * heightLayers.length} candidate 3D cells. Reduce area, height band, or choose a coarser level. Max: ${MAX_GRID_CELLS}.`
    );
  }

  const cells = [];
  for (let row = 0; row < rows; row += 1) {
    const lat0 = south + row * gridStep;
    for (let col = 0; col < cols; col += 1) {
      const lon0 = west + col * gridStep;
      const center = [lon0 + gridStep / 2, lat0 + gridStep / 2];
      if (!pointInPolygon(center, geom)) continue;
      for (const layerInfo of heightLayers) {
        cells.push(buildCell(targetLevel, row, col, layerInfo, lon0, lat0, gridStep));
      }
    }
  }

  return {
    cells,
    bbox: { west, south, east, north },
    rows,
    cols,
    level: targetLevel,
    verticalStep: Number(verticalStep.toFixed(2)),
    heightLayers
  };
}

function applyFeatureWeights(cells, features = [], rules = {}) {
  const roadWeight = Number(rules.roadWeight ?? 3);
  const waterWeight = Number(rules.waterWeight ?? 5);
  const defaultWeight = Number(rules.defaultWeight ?? 1);
  const roadBufferMeters = Number(rules.roadBufferMeters ?? 20);

  for (const cell of cells) {
    cell.weight = defaultWeight;
    cell.risk = 0;
    cell.status = "flyable";
    cell.source = "normal";
  }

  for (const feature of features) {
    const type = feature?.properties?.kind || feature?.kind || feature?.type;
    const geometry = feature?.geometry || feature;
    for (const cell of cells) {
      if (type === "road" && geometry.type === "LineString" && pointNearLine(cell.center, geometry, roadBufferMeters)) {
        if (cell.status !== "no_fly" && roadWeight >= cell.weight) {
          cell.weight = roadWeight;
          cell.risk = Math.max(cell.risk, roadWeight - 1);
          cell.source = "road";
        }
      }

      if (type === "water" && geometry.type === "Polygon" && pointInPolygon(cell.center, geometry)) {
        if (cell.status !== "no_fly" && waterWeight >= cell.weight) {
          cell.weight = waterWeight;
          cell.risk = Math.max(cell.risk, waterWeight - 1);
          cell.source = "water";
        }
      }

      if (type === "restricted" && geometry.type === "Polygon" && pointInPolygon(cell.center, geometry)) {
        cell.status = "no_fly";
        cell.weight = Infinity;
        cell.risk = 99;
        cell.source = "restricted";
      }
    }
  }

  return cells;
}

function cellKey(row, col, layer) {
  return `${row},${col},${layer}`;
}

function cellPoint3D(cell) {
  return [cell.center[0], cell.center[1], cell.centerHeight];
}

function cellPointAtHeight(cell, height) {
  return [cell.center[0], cell.center[1], Number.isFinite(height) ? height : cell.centerHeight];
}

function distance3DMeters(a, b) {
  const horizontal = distanceMeters([a[0], a[1]], [b[0], b[1]]);
  const vertical = Number(a[2] ?? 0) - Number(b[2] ?? 0);
  return Math.hypot(horizontal, vertical);
}

function nearestCell(cells, point, targetHeight) {
  let best = null;
  let bestDistance = Infinity;
  for (const cell of cells) {
    if (cell.status === "no_fly") continue;
    const d = distance3DMeters([cell.center[0], cell.center[1], cell.centerHeight], [point[0], point[1], targetHeight]);
    if (d < bestDistance) {
      best = cell;
      bestDistance = d;
    }
  }
  return best;
}

function reconstructPath(cameFrom, currentId, cellById) {
  const path = [cellById.get(currentId)];
  let cursor = currentId;
  while (cameFrom.has(cursor)) {
    cursor = cameFrom.get(cursor);
    path.push(cellById.get(cursor));
  }
  return path.reverse();
}

function uniqueCells(cells) {
  const seen = new Set();
  const output = [];
  for (const cell of cells) {
    if (!cell || seen.has(cell.id)) continue;
    seen.add(cell.id);
    output.push(cell);
  }
  return output;
}

function collectLineCells(fromCell, toCell, cellByGrid, maxWeight = Infinity) {
  // Sample the grid line densely enough to build a "supercover" corridor.
  // The search itself remains six-neighbor; this function is only used after
  // search to check whether a smoothed flight segment is fully contained in
  // flyable cells and to return the cells that should be highlighted as the
  // occupied route surface.
  const steps = Math.max(
    Math.abs(toCell.row - fromCell.row),
    Math.abs(toCell.col - fromCell.col),
    Math.abs(toCell.layer - fromCell.layer)
  ) * 6 || 1;
  const cells = [fromCell];

  let previousKey = cellKey(fromCell.row, fromCell.col, fromCell.layer);
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const row = Math.round(fromCell.row + (toCell.row - fromCell.row) * t);
    const col = Math.round(fromCell.col + (toCell.col - fromCell.col) * t);
    const layer = Math.round(fromCell.layer + (toCell.layer - fromCell.layer) * t);
    const sampledKey = cellKey(row, col, layer);
    if (sampledKey === previousKey) continue;
    previousKey = sampledKey;
    const sampled = cellByGrid.get(sampledKey);
    if (!sampled || sampled.status === "no_fly" || Number(sampled.weight || 1) > maxWeight) return null;
    cells.push(sampled);
  }

  cells.push(toCell);
  return uniqueCells(cells);
}

function smoothPathByCorridor(rawPath, cellByGrid) {
  if (rawPath.length <= 2) {
    return { waypoints: rawPath, corridorCells: rawPath };
  }

  const waypoints = [rawPath[0]];
  const corridorCells = [rawPath[0]];
  let anchor = 0;

  while (anchor < rawPath.length - 1) {
    let next = rawPath.length - 1;
    let segmentCells = null;
    for (; next > anchor + 1; next -= 1) {
      const rawSlice = rawPath.slice(anchor, next + 1);
      const maxWeight = Math.max(...rawSlice.map((cell) => Number(cell.weight || 1)));
      segmentCells = collectLineCells(rawPath[anchor], rawPath[next], cellByGrid, maxWeight);
      if (segmentCells) break;
    }

    if (!segmentCells) {
      segmentCells = [rawPath[anchor], rawPath[anchor + 1]];
      next = anchor + 1;
    }

    corridorCells.push(...segmentCells.slice(1));
    waypoints.push(rawPath[next]);
    anchor = next;
  }

  return {
    waypoints: uniqueCells(waypoints),
    corridorCells: uniqueCells(corridorCells)
  };
}

function verticalColumnCells(cell, cellByGrid) {
  const cells = [];
  const fromLayer = Math.min(0, cell.layer);
  const toLayer = Math.max(0, cell.layer);
  for (let layer = fromLayer; layer <= toLayer; layer += 1) {
    const item = cellByGrid.get(cellKey(cell.row, cell.col, layer));
    if (item && item.status !== "no_fly") cells.push(item);
  }
  return cells.length ? cells : [cell];
}

function planRoute(cells, start, end, options = {}) {
  const startedAt = performance.now();
  const speed = Number(options.speed ?? 12);
  const algorithm = options.algorithm || "astar";
  const minHeight = Math.min(...cells.map((cell) => cell.heightMin));
  const maxHeight = Math.max(...cells.map((cell) => cell.heightMax));
  const targetHeight = Number(options.targetHeight ?? (minHeight + maxHeight) / 2);
  const cellById = new Map(cells.map((cell) => [cell.id, cell]));
  const cellByGrid = new Map(cells.map((cell) => [cellKey(cell.row, cell.col, cell.layer), cell]));
  const startCell = nearestCell(cells, start, targetHeight);
  const endCell = nearestCell(cells, end, targetHeight);

  if (!startCell || !endCell) {
    throw httpError(422, "Start or end point is outside flyable cells.");
  }

  const open = new Map([[startCell.id, 0]]);
  const cameFrom = new Map();
  const gScore = new Map([[startCell.id, 0]]);
  const searched = new Set();
  const directions = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1]
  ];

  const heuristic = (cell) => algorithm === "dijkstra" ? 0 : distance3DMeters(cellPoint3D(cell), cellPoint3D(endCell));

  while (open.size) {
    let currentId = null;
    let currentPriority = Infinity;
    for (const [id, priority] of open) {
      if (priority < currentPriority) {
        currentId = id;
        currentPriority = priority;
      }
    }

    const current = cellById.get(currentId);
    if (currentId === endCell.id) {
      const rawPath = reconstructPath(cameFrom, currentId, cellById);
      const smoothed = smoothPathByCorridor(rawPath, cellByGrid);
      const route = buildRouteResult(rawPath, smoothed, searched, speed, startedAt, { startCell, endCell, algorithm, start, end, targetHeight, cellByGrid });
      rememberResult(route);
      return route;
    }

    open.delete(currentId);
    searched.add(currentId);

    for (const [dr, dc, dz] of directions) {
      const neighbor = cellByGrid.get(cellKey(current.row + dr, current.col + dc, current.layer + dz));
      if (!neighbor || neighbor.status === "no_fly") continue;

      const stepDistance = distance3DMeters(cellPoint3D(current), cellPoint3D(neighbor));
      const tentative = (gScore.get(currentId) ?? Infinity) + stepDistance * Math.max(1, neighbor.weight);
      if (tentative < (gScore.get(neighbor.id) ?? Infinity)) {
        cameFrom.set(neighbor.id, currentId);
        gScore.set(neighbor.id, tentative);
        open.set(neighbor.id, tentative + heuristic(neighbor));
      }
    }
  }

  throw httpError(422, "No route found under current constraints.");
}

function dedupeCoordinates(coords) {
  const output = [];
  for (const coord of coords) {
    const last = output[output.length - 1];
    if (last && last[0] === coord[0] && last[1] === coord[1] && last[2] === coord[2]) continue;
    output.push(coord);
  }
  return output;
}

function lineLengthMeters(line) {
  let lengthMeters = 0;
  for (let i = 0; i < line.length - 1; i += 1) {
    lengthMeters += distance3DMeters(line[i], line[i + 1]);
  }
  return lengthMeters;
}

function buildRouteSegments(start, end, cruiseLine, targetHeight) {
  const cruiseHeight = Number.isFinite(targetHeight) ? targetHeight : cruiseLine[0]?.[2] ?? 0;
  const takeoff = dedupeCoordinates([
    [start[0], start[1], 0],
    [start[0], start[1], cruiseHeight],
    cruiseLine[0]
  ].filter(Boolean));
  const landing = dedupeCoordinates([
    cruiseLine[cruiseLine.length - 1],
    [end[0], end[1], cruiseHeight],
    [end[0], end[1], 0]
  ].filter(Boolean));
  return {
    takeoff,
    cruise: cruiseLine,
    landing,
    full: dedupeCoordinates([...takeoff, ...cruiseLine.slice(1), ...landing.slice(1)])
  };
}

function makeLineFeature(id, coordinates, properties = {}) {
  return {
    type: "Feature",
    properties: { id, ...properties },
    geometry: { type: "LineString", coordinates }
  };
}

function buildRouteResult(pathCells, smoothed, searched, speed, startedAt, meta) {
  const routeId = nanoid(10);
  const smoothedCells = smoothed.waypoints;
  const corridorCells = smoothed.corridorCells;
  const takeoffCells = verticalColumnCells(meta.startCell, meta.cellByGrid);
  const landingCells = verticalColumnCells(meta.endCell, meta.cellByGrid);
  const occupancyCells = uniqueCells([...takeoffCells, ...corridorCells, ...landingCells]);
  const cruiseLine = smoothedCells.map((cell) => cellPointAtHeight(cell, meta.targetHeight));
  const segments = buildRouteSegments(meta.start, meta.end, cruiseLine, meta.targetHeight);
  const lengthMeters = lineLengthMeters(segments.full);

  const riskScore = occupancyCells.reduce((sum, cell) => sum + Number(cell.risk || 0), 0);
  const algorithmMs = performance.now() - startedAt;

  return {
    id: routeId,
    algorithm: meta.algorithm,
    startCell: meta.startCell.id,
    endCell: meta.endCell.id,
    metrics: {
      lengthMeters: Number(lengthMeters.toFixed(2)),
      flightTimeSec: Number((lengthMeters / Math.max(0.1, speed)).toFixed(2)),
      searchedCells: searched.size,
      rawPathCells: pathCells.length,
      corridorCells: corridorCells.length,
      takeoffCells: takeoffCells.length,
      landingCells: landingCells.length,
      smoothedWaypoints: smoothedCells.length,
      riskScore: Number(riskScore.toFixed(2)),
      algorithmMs: Number(algorithmMs.toFixed(2))
    },
    routeLine: {
      type: "Feature",
      properties: {
        id: routeId,
        smoothing: "corridor line-of-sight",
        neighborhood: "3D six-neighbor",
        phases: "takeoff-cruise-landing"
      },
      geometry: { type: "LineString", coordinates: segments.full }
    },
    routeSegments: {
      takeoff: makeLineFeature(`${routeId}-takeoff`, segments.takeoff, { phase: "takeoff" }),
      cruise: makeLineFeature(`${routeId}-cruise`, segments.cruise, { phase: "cruise" }),
      landing: makeLineFeature(`${routeId}-landing`, segments.landing, { phase: "landing" })
    },
    rawRouteLine: {
      type: "Feature",
      properties: { id: `${routeId}-raw` },
      geometry: { type: "LineString", coordinates: pathCells.map((cell) => cellPointAtHeight(cell, meta.targetHeight)) }
    },
    routeCells: {
      type: "FeatureCollection",
      features: occupancyCells.map((cell, index) => ({
        type: "Feature",
        properties: {
          id: cell.id,
          sequence: index + 1,
          level: cell.level,
          row: cell.row,
          col: cell.col,
          layer: cell.layer,
          centerHeight: cell.centerHeight,
          heightMin: cell.heightMin,
          heightMax: cell.heightMax,
          weight: cell.weight,
          risk: cell.risk,
          status: cell.status,
          source: cell.source
        },
        geometry: cell.geometry
      }))
    }
  };
}

function cellsToFeatureCollection(cells) {
  return {
    type: "FeatureCollection",
    features: cells.map((cell) => ({
      type: "Feature",
      properties: {
        id: cell.id,
        level: cell.level,
        row: cell.row,
        col: cell.col,
        layer: cell.layer,
        center: cell.center,
        centerHeight: cell.centerHeight,
        heightMin: cell.heightMin,
        heightMax: cell.heightMax,
        weight: Number.isFinite(cell.weight) ? cell.weight : 9999,
        risk: cell.risk,
        status: cell.status,
        source: cell.source
      },
      geometry: cell.geometry
    }))
  };
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "uav-geosot-web-api" });
});

app.get("/api/levels", (req, res) => {
  res.json(LEVELS);
});

app.post("/api/geosot/generate", heavyApiLimiter, (req, res, next) => {
  try {
    const { polygon, level = 19, height = {}, features = [], rules = {} } = req.body;
    validateFeatures(features);
    const generated = generateCells({ polygon, level, height });
    const cells = applyFeatureWeights(generated.cells, features, rules);
    res.json({
      ...generated,
      cellCount: cells.length,
      grid: cellsToFeatureCollection(cells)
    });
  } catch (err) {
    next(err);
  }
});

app.post("/api/route/plan", heavyApiLimiter, (req, res, next) => {
  try {
    const { polygon, features = [], level = 19, height = {}, rules = {}, start, end, options = {} } = req.body;
    validateFeatures(features);
    if (!Array.isArray(start) || !Array.isArray(end)) {
      throw httpError(400, "Start and end must be [lon, lat] coordinate arrays.");
    }
    validateCoordinate(start, "start");
    validateCoordinate(end, "end");

    const generated = generateCells({ polygon, level, height });
    const cells = applyFeatureWeights(generated.cells, features, rules);
    const route = planRoute(cells, start, end, options);
    res.json({
      ...route,
      cellCount: cells.length,
      weightedGrid: cellsToFeatureCollection(cells)
    });
  } catch (err) {
    next(err);
  }
});

app.get("/api/results/:id", (req, res, next) => {
  const route = getStoredResult(req.params.id);
  if (!route) return next(httpError(404, "Result not found."));
  res.json(route);
});

app.use((err, req, res, _next) => {
  const status = err.status || 500;
  res.status(status).json({
    error: err.message || "Internal server error",
    status
  });
});

app.listen(PORT, () => {
  console.log(`UAV GeoSOT Web API running at http://127.0.0.1:${PORT}`);
});
