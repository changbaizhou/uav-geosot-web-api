import * as Cesium from "/cesium/index.js";

const API = "";

const viewer = new Cesium.Viewer("map", {
  animation: false,
  timeline: false,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false,
  terrainProvider: new Cesium.EllipsoidTerrainProvider(),
  baseLayer: new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    credit: "Esri World Imagery"
  }))
});
window.__APP_LOADED__ = true;

viewer.scene.globe.depthTestAgainstTerrain = false;
viewer.scene.screenSpaceCameraController.enableCollisionDetection = false;
viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(118.79, 31.916, 2400),
  orientation: {
    heading: Cesium.Math.toRadians(0),
    pitch: Cesium.Math.toRadians(-55),
    roll: 0
  }
});

const drawEntities = new Cesium.CustomDataSource("drawn-features");
const gridEntities = new Cesium.CustomDataSource("geosot-grid");
const routeEntities = new Cesium.CustomDataSource("route-result");
const markerEntities = new Cesium.CustomDataSource("route-points");
viewer.dataSources.add(drawEntities);
viewer.dataSources.add(gridEntities);
viewer.dataSources.add(routeEntities);
viewer.dataSources.add(markerEntities);

const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
const statusEl = document.querySelector("#status");
const metricsEl = document.querySelector("#metrics");
const mapPanel = document.querySelector(".map-panel");
const appShell = document.querySelector(".app-shell");
const toggleRightPanelButton = document.querySelector("#toggleRightPanel");
const welcomeGuide = document.querySelector("#welcomeGuide");
const tourLayer = document.querySelector("#tourLayer");
const tourFocus = document.querySelector("#tourFocus");
const tourCard = document.querySelector("#tourCard");
const tourCount = document.querySelector("#tourCount");
const tourTitle = document.querySelector("#tourTitle");
const tourText = document.querySelector("#tourText");
const tourPrev = document.querySelector("#tourPrev");
const tourNext = document.querySelector("#tourNext");
const tourEnd = document.querySelector("#tourEnd");
const GUIDE_STORAGE_KEY = "uav-geosot-guide-seen";

let currentKind = "area";
let draftPoints = [];
let draftEntity = null;
let areaFeature = null;
let features = [];
let start = null;
let end = null;
let pointMode = null;
let lastWeightedGrid = null;
let lastRoute = null;
let startMarker = null;
let endMarker = null;
let drawingEnabled = false;
const GROUND_HEIGHT = 0;
let tourIndex = 0;

const colors = {
  area: Cesium.Color.fromCssColorString("#1f9f78").withAlpha(0.18),
  road: Cesium.Color.fromCssColorString("#e7a222").withAlpha(0.92),
  water: Cesium.Color.fromCssColorString("#1c88d1").withAlpha(0.28),
  restricted: Cesium.Color.fromCssColorString("#d94b55").withAlpha(0.34),
  route: Cesium.Color.fromCssColorString("#e5177e"),
  normal: Cesium.Color.fromCssColorString("#1f9f78").withAlpha(0.18)
};

function setStatus(message) {
  statusEl.textContent = message;
}

function resizeMapAfterLayoutChange() {
  const resize = viewer.resize || viewer.cesiumWidget?.resize;
  window.requestAnimationFrame(() => {
    if (typeof resize === "function") {
      resize.call(viewer.resize ? viewer : viewer.cesiumWidget);
    }
    viewer.scene.requestRender();
  });
  window.setTimeout(() => {
    if (typeof resize === "function") {
      resize.call(viewer.resize ? viewer : viewer.cesiumWidget);
    }
    viewer.scene.requestRender();
  }, 260);
}

function setRightPanelCollapsed(collapsed) {
  appShell.classList.toggle("right-collapsed", collapsed);
  toggleRightPanelButton.setAttribute("aria-expanded", String(!collapsed));
  toggleRightPanelButton.title = collapsed ? "显示右侧设置" : "隐藏右侧设置";
  toggleRightPanelButton.textContent = collapsed ? "‹" : "›";
  resizeMapAfterLayoutChange();
}

const tourSteps = [
  {
    selector: ".mode-grid",
    title: "选择绘制对象",
    text: "先选择任务区域、道路、水域或禁飞区。任务区域限定生成网格的范围，道路和水域会影响通行权重，禁飞区会作为硬约束排除。"
  },
  {
    selector: ".draw-actions",
    title: "完成当前绘制",
    text: "在地图中连续点击落点。道路至少需要2个点，面状对象至少需要3个点，完成后可点这里保存，也可以在地图中双击结束。"
  },
  {
    selector: "#rightPanel",
    title: "设置规划参数",
    text: "这里设置网格层级、飞行高度、高度带、飞行速度、算法类型以及道路和水域权重。右侧面板隐藏时会自动展开。"
  },
  {
    selector: "#generateGrid",
    title: "生成 GeoSOT 网格",
    text: "任务区域绘制完成后，点击生成网格。服务端会根据区域、层级、高度带和约束要素生成三维网格，并给道路、水域、禁飞区赋予不同状态。"
  },
  {
    selector: ".action-stack",
    title: "设置起点和终点",
    text: "点击“设置起点”或“设置终点”后，再到地图中选择位置。起终点会按照当前飞行高度写入，规划时会形成起飞、巡航和降落过程。"
  },
  {
    selector: "#planRoute",
    title: "调用 API 规划",
    text: "起点和终点设置完成后，点击调用 API。后端会进行六邻域路径搜索、路径平滑和走廊网格计算，并把结果返回前端。"
  },
  {
    selector: "#metrics",
    title: "查看结果指标",
    text: "规划完成后，这里会显示网格数量、路径长度、预计时间、搜索网格数、风险和算法耗时；地图中会显示航线和经过的空域走廊。"
  }
];

function setWelcomeVisible(visible) {
  welcomeGuide.classList.toggle("hidden", !visible);
}

function markGuideSeen() {
  window.localStorage.setItem(GUIDE_STORAGE_KEY, "1");
}

function startGuide() {
  markGuideSeen();
  setWelcomeVisible(false);
  tourIndex = 0;
  tourLayer.classList.remove("hidden");
  updateTour();
}

function endGuide() {
  markGuideSeen();
  tourLayer.classList.add("hidden");
}

function targetForStep(step) {
  return document.querySelector(step.selector);
}

function positionTourCard(rect) {
  const gap = 14;
  const cardWidth = Math.min(360, window.innerWidth - 28);
  const cardHeight = 210;
  let left = rect.right + gap;
  let top = rect.top;

  if (left + cardWidth > window.innerWidth - 14) {
    left = rect.left - cardWidth - gap;
  }
  if (left < 14) left = Math.min(14, window.innerWidth - cardWidth - 14);
  if (top + cardHeight > window.innerHeight - 14) {
    top = window.innerHeight - cardHeight - 14;
  }
  if (top < 14) top = 14;

  tourCard.style.left = `${left}px`;
  tourCard.style.top = `${top}px`;
}

function updateTour() {
  const step = tourSteps[tourIndex];
  if (!step) {
    endGuide();
    return;
  }

  if (step.selector === "#rightPanel") setRightPanelCollapsed(false);
  const target = targetForStep(step);
  if (!target) {
    tourIndex += 1;
    updateTour();
    return;
  }

  target.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  window.setTimeout(() => {
    const rect = target.getBoundingClientRect();
    const pad = 8;
    tourFocus.style.left = `${Math.max(8, rect.left - pad)}px`;
    tourFocus.style.top = `${Math.max(8, rect.top - pad)}px`;
    tourFocus.style.width = `${Math.min(window.innerWidth - 16, rect.width + pad * 2)}px`;
    tourFocus.style.height = `${Math.min(window.innerHeight - 16, rect.height + pad * 2)}px`;
    positionTourCard(rect);
  }, 180);

  tourCount.textContent = `${tourIndex + 1} / ${tourSteps.length}`;
  tourTitle.textContent = step.title;
  tourText.textContent = step.text;
  tourPrev.disabled = tourIndex === 0;
  tourNext.textContent = tourIndex === tourSteps.length - 1 ? "完成" : "下一步";
}

function maybeShowWelcomeGuide() {
  if (!window.localStorage.getItem(GUIDE_STORAGE_KEY)) {
    setWelcomeVisible(true);
  }
}

function setDrawingMode(enabled) {
  drawingEnabled = enabled;
  if (enabled) {
    pointMode = null;
    mapPanel.classList.remove("pick-start", "pick-end");
  }
  mapPanel.classList.toggle("drawing", enabled);
  viewer.scene.canvas.style.cursor = enabled ? "crosshair" : "default";
}

function setPointMode(mode) {
  if (mode) setDrawingMode(false);
  pointMode = mode;
  mapPanel.classList.toggle("pick-start", mode === "start");
  mapPanel.classList.toggle("pick-end", mode === "end");
  viewer.scene.canvas.style.cursor = mode ? "crosshair" : drawingEnabled ? "crosshair" : "default";
}

function readNumber(id) {
  const value = Number(document.getElementById(id).value);
  if (!Number.isFinite(value)) throw new Error(`参数 ${id} 不是有效数字。`);
  return value;
}

function heightRange() {
  const center = readNumber("height");
  const band = Math.max(1, readNumber("heightBand"));
  const max = center + band / 2;
  return {
    min: 0,
    max,
    center
  };
}

function readPayload() {
  if (!areaFeature) throw new Error("请先绘制任务区域。");
  const height = heightRange();
  return {
    polygon: areaFeature.geometry,
    features,
    level: readNumber("level"),
    height: {
      min: height.min,
      max: height.max
    },
    rules: {
      defaultWeight: 1,
      roadWeight: readNumber("roadWeight"),
      waterWeight: readNumber("waterWeight"),
      roadBufferMeters: 20
    },
    options: {
      targetHeight: height.center
    }
  };
}

function postJSON(url, payload) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "API 请求失败。");
    return data;
  });
}

function cartesianToLonLat(cartesian) {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  return [Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)];
}

function pickLonLat(position) {
  const scene = viewer.scene;
  let cartesian = null;
  if (scene.pickPositionSupported) {
    cartesian = scene.pickPosition(position);
  }
  if (!Cesium.defined(cartesian)) {
    cartesian = viewer.camera.pickEllipsoid(position, scene.globe.ellipsoid);
  }
  return Cesium.defined(cartesian) ? cartesianToLonLat(cartesian) : null;
}

function positionsFromCoords(coords, height = 0) {
  return coords.map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat, height));
}

function addBoxEdgePolyline(dataSource, coords, heightMin, heightMax, color, width = 1) {
  const bottom = closeRing(coords).map(([lon, lat]) => [lon, lat, heightMin]);
  const top = closeRing(coords).map(([lon, lat]) => [lon, lat, heightMax]);
  const addLine = (lineCoords) => {
    dataSource.entities.add({
      polyline: {
        positions: lineCoords.map(([lon, lat, height]) => Cesium.Cartesian3.fromDegrees(lon, lat, height)),
        width,
        material: color,
        depthFailMaterial: color,
        clampToGround: false
      }
    });
  };

  addLine(bottom);
  addLine(top);
  for (let i = 0; i < coords.length - 1; i += 1) {
    const [lon, lat] = coords[i];
    addLine([[lon, lat, heightMin], [lon, lat, heightMax]]);
  }
}

function closeRing(coords) {
  if (!coords.length) return coords;
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return coords;
  return [...coords, first];
}

function makeFeature(kind, coords) {
  if (kind === "road") {
    return {
      type: "Feature",
      properties: { kind },
      geometry: { type: "LineString", coordinates: coords }
    };
  }

  return {
    type: "Feature",
    properties: { kind },
    geometry: { type: "Polygon", coordinates: [closeRing(coords)] }
  };
}

function drawPoint(coord, label = "") {
  return drawEntities.entities.add({
    position: Cesium.Cartesian3.fromDegrees(coord[0], coord[1], GROUND_HEIGHT),
    point: {
      pixelSize: 8,
      color: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.fromCssColorString("#10202a"),
      outlineWidth: 2,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY
    },
    label: label ? {
      text: label,
      font: "13px sans-serif",
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -18),
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY
    } : undefined
  });
}

function clearDraft() {
  draftPoints = [];
  if (draftEntity) drawEntities.entities.remove(draftEntity);
  draftEntity = null;
  const draftPointEntities = drawEntities.entities.values.filter((entity) => entity.properties?.draftPoint?.getValue());
  draftPointEntities.forEach((entity) => drawEntities.entities.remove(entity));
}

function updateDraftEntity() {
  if (draftEntity) drawEntities.entities.remove(draftEntity);
  const pointEntities = drawEntities.entities.values.filter((entity) => entity.properties?.draftPoint?.getValue());
  pointEntities.forEach((entity) => drawEntities.entities.remove(entity));

  draftPoints.forEach((coord, index) => {
    const point = drawPoint(coord, String(index + 1));
    point.properties = new Cesium.PropertyBag({ draftPoint: true });
  });

  if (draftPoints.length < 2) return;

  if (currentKind === "road") {
    draftEntity = drawEntities.entities.add({
      polyline: {
        positions: positionsFromCoords(draftPoints, GROUND_HEIGHT),
        width: 5,
        material: colors.road,
        clampToGround: true
      }
    });
  } else {
    draftEntity = drawEntities.entities.add({
      polygon: {
        hierarchy: positionsFromCoords(closeRing(draftPoints), GROUND_HEIGHT),
        height: GROUND_HEIGHT,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        material: colors[currentKind],
        outline: true,
        outlineColor: Cesium.Color.WHITE
      }
    });
  }
}

function addFinishedEntity(feature) {
  const kind = feature.properties.kind;
  if (kind === "road") {
    drawEntities.entities.add({
      polyline: {
        positions: positionsFromCoords(feature.geometry.coordinates, GROUND_HEIGHT),
        width: 6,
        material: colors.road,
        clampToGround: true
      }
    });
    return;
  }

  drawEntities.entities.add({
    polygon: {
      hierarchy: positionsFromCoords(feature.geometry.coordinates[0], GROUND_HEIGHT),
      height: GROUND_HEIGHT,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      material: colors[kind],
      outline: true,
      outlineColor: Cesium.Color.WHITE
    }
  });
}

function finishDraw() {
  const minimum = currentKind === "road" ? 2 : 3;
  if (draftPoints.length < minimum) {
    setStatus(currentKind === "road" ? "道路至少需要 2 个点。" : "面状对象至少需要 3 个点。");
    return;
  }

  const feature = makeFeature(currentKind, [...draftPoints]);
  addFinishedEntity(feature);
  clearDraft();
  setDrawingMode(false);

  if (currentKind === "area") {
    if (areaFeature) {
      features = features.filter((item) => item !== areaFeature);
    }
    areaFeature = feature;
    setStatus("任务区域已完成。可以继续绘制道路、水域、禁飞区，或生成网格。");
  } else {
    features.push(feature);
    setStatus(`已保存 ${currentKind} 要素，共 ${features.length} 个。`);
  }
}

function colorByCell(feature, alpha = 0.16) {
  const { status, source } = feature.properties;
  if (status === "no_fly") return Cesium.Color.fromCssColorString("#d94b55").withAlpha(Math.max(alpha, 0.9));
  if (source === "water") return Cesium.Color.fromCssColorString("#1c88d1").withAlpha(Math.max(alpha, 0.92));
  if (source === "road") return Cesium.Color.fromCssColorString("#e7a222").withAlpha(Math.max(alpha, 0.95));
  return Cesium.Color.fromCssColorString("#1f9f78").withAlpha(alpha);
}

function lineWidthByCell(feature) {
  const { status, source } = feature.properties;
  if (status === "no_fly") return 2.4;
  if (source === "water") return 2.2;
  if (source === "road") return 2.2;
  return 0.8;
}

function addGridCell(feature, routeCell = false) {
  const props = feature.properties;
  const ring = feature.geometry.coordinates[0];
  const material = routeCell ? Cesium.Color.fromCssColorString("#e5177e").withAlpha(0.24) : colorByCell(feature);
  const outlineColor = routeCell ? Cesium.Color.WHITE : colorByCell(feature, 0.95);
  const heightMin = Number(props.heightMin ?? 0);
  const heightMax = Number(props.heightMax ?? heightRange().center);

  if (!routeCell) {
    addBoxEdgePolyline(gridEntities, ring, heightMin, heightMax, outlineColor, lineWidthByCell(feature));
    return null;
  }

  const entity = gridEntities.entities.add({
    name: props.id,
    polygon: {
      hierarchy: positionsFromCoords(ring, heightMin),
      height: heightMin,
      extrudedHeight: heightMax,
      material,
      outline: true,
      outlineColor
    },
    properties: new Cesium.PropertyBag({ cell: props })
  });
  return entity;
}

function renderGrid(featureCollection) {
  gridEntities.entities.removeAll();
  for (const feature of featureCollection.features) addGridCell(feature, false);
  lastWeightedGrid = featureCollection;
}

function gridWeightSummary(featureCollection) {
  const counts = { road: 0, water: 0, restricted: 0 };
  for (const feature of featureCollection.features || []) {
    const { source, status } = feature.properties || {};
    if (source === "road") counts.road += 1;
    if (source === "water") counts.water += 1;
    if (status === "no_fly") counts.restricted += 1;
  }
  return counts;
}

function routePositionsFromCoords(coords) {
  return coords.map(([lon, lat, height]) => (
    Cesium.Cartesian3.fromDegrees(lon, lat, Number.isFinite(height) ? height : heightRange().center)
  ));
}

function smoothPolylineCoords(coords, iterations = 2) {
  if (!Array.isArray(coords) || coords.length < 3) return coords;
  let smoothed = coords.map((coord) => [...coord]);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = [smoothed[0]];
    for (let i = 0; i < smoothed.length - 1; i += 1) {
      const a = smoothed[i];
      const b = smoothed[i + 1];
      next.push([
        a[0] * 0.75 + b[0] * 0.25,
        a[1] * 0.75 + b[1] * 0.25,
        a[2] * 0.75 + b[2] * 0.25
      ]);
      next.push([
        a[0] * 0.25 + b[0] * 0.75,
        a[1] * 0.25 + b[1] * 0.75,
        a[2] * 0.25 + b[2] * 0.75
      ]);
    }
    next.push(smoothed[smoothed.length - 1]);
    smoothed = next;
  }
  return smoothed;
}

function addRoutePolyline(coords, color, width = 4, glowPower = 0.12) {
  if (!Array.isArray(coords) || coords.length < 2) return;
  const positions = routePositionsFromCoords(coords);
  routeEntities.entities.add({
    polyline: {
      positions,
      width: width + 4,
      material: new Cesium.PolylineGlowMaterialProperty({
        glowPower,
        color: Cesium.Color.WHITE
      }),
      clampToGround: false
    }
  });
  routeEntities.entities.add({
    polyline: {
      positions,
      width,
      material: color,
      clampToGround: false
    }
  });
}

function addRouteCellSurface(feature) {
  const props = feature.properties || {};
  const ring = feature.geometry.coordinates[0];
  const heightMin = Number(props.heightMin ?? heightRange().min);
  const heightMax = Number(props.heightMax ?? heightRange().max);
  const surfaceColor = Cesium.Color.fromCssColorString("#ff2fa8").withAlpha(0.58);
  const edgeColor = Cesium.Color.WHITE.withAlpha(0.96);

  routeEntities.entities.add({
    name: props.id,
    polygon: {
      hierarchy: positionsFromCoords(ring, heightMin),
      height: heightMin,
      extrudedHeight: heightMax,
      material: surfaceColor,
      outline: true,
      outlineColor: edgeColor
    },
    properties: new Cesium.PropertyBag({ cell: props })
  });

  addBoxEdgePolyline(routeEntities, ring, heightMin, heightMax, edgeColor, 1.7);
}

function renderRoute(route) {
  routeEntities.entities.removeAll();

  for (const feature of route.routeCells.features) {
    addRouteCellSurface(feature);
  }

  if (route.routeSegments) {
    addRoutePolyline(route.routeSegments.takeoff.geometry.coordinates, Cesium.Color.fromCssColorString("#f59e0b"), 5, 0.1);
    addRoutePolyline(smoothPolylineCoords(route.routeSegments.cruise.geometry.coordinates, 1), colors.route, 5, 0.14);
    addRoutePolyline(route.routeSegments.landing.geometry.coordinates, Cesium.Color.fromCssColorString("#2f88ff"), 5, 0.1);
  } else {
    addRoutePolyline(smoothPolylineCoords(route.routeLine.geometry.coordinates, 1), colors.route, 5, 0.14);
  }

  lastRoute = route;
  flyToRoute(route);
}

function flyToRoute(route) {
  const coords = route.routeLine.geometry.coordinates;
  if (!coords.length) return;
  const west = Math.min(...coords.map((c) => c[0]));
  const east = Math.max(...coords.map((c) => c[0]));
  const south = Math.min(...coords.map((c) => c[1]));
  const north = Math.max(...coords.map((c) => c[1]));
  viewer.camera.flyTo({
    destination: Cesium.Rectangle.fromDegrees(west - 0.002, south - 0.002, east + 0.002, north + 0.002),
    orientation: {
      heading: Cesium.Math.toRadians(20),
      pitch: Cesium.Math.toRadians(-42),
      roll: 0
    },
    duration: 0.8
  });
}

function setRoutePoint(mode, coord) {
  const label = mode === "start" ? "起点" : "终点";
  const color = mode === "start" ? Cesium.Color.fromCssColorString("#e65d2f") : Cesium.Color.fromCssColorString("#2067d2");
  const height = heightRange().center;
  const markerHeight = height;

  if (mode === "start") start = coord;
  if (mode === "end") end = coord;
  if (mode === "start" && startMarker) markerEntities.entities.remove(startMarker);
  if (mode === "end" && endMarker) markerEntities.entities.remove(endMarker);

  const marker = markerEntities.entities.add({
    position: Cesium.Cartesian3.fromDegrees(coord[0], coord[1], markerHeight),
    point: {
      pixelSize: 12,
      color: Cesium.Color.WHITE,
      outlineColor: color,
      outlineWidth: 4,
      disableDepthTestDistance: Number.POSITIVE_INFINITY
    },
    label: {
      text: `${label} ${height.toFixed(0)}m`,
      font: "14px sans-serif",
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      pixelOffset: new Cesium.Cartesian2(0, -24),
      disableDepthTestDistance: Number.POSITIVE_INFINITY
    }
  });
  if (mode === "start") startMarker = marker;
  if (mode === "end") endMarker = marker;
}

function placePoint(coord) {
  const mode = pointMode;
  if (!mode) return;

  setRoutePoint(mode, coord);

  setPointMode(null);
  setStatus(mode === "start"
    ? `起点已设置。规划时先起飞至 ${heightRange().center.toFixed(0)}m，再进入巡航段。`
    : `终点已设置。规划时巡航至终点附近后降落。`);
}

function resetAllState() {
  setDrawingMode(false);
  drawEntities.entities.removeAll();
  gridEntities.entities.removeAll();
  routeEntities.entities.removeAll();
  markerEntities.entities.removeAll();
  areaFeature = null;
  features = [];
  start = null;
  end = null;
  startMarker = null;
  endMarker = null;
  lastWeightedGrid = null;
  lastRoute = null;
  setPointMode(null);
  clearDraft();
  updateMetrics();
  currentKind = "area";
  document.querySelectorAll(".mode").forEach((item) => item.classList.toggle("active", item.dataset.kind === "area"));
}

function fitToCoordinates(coords) {
  const west = Math.min(...coords.map((coord) => coord[0]));
  const east = Math.max(...coords.map((coord) => coord[0]));
  const south = Math.min(...coords.map((coord) => coord[1]));
  const north = Math.max(...coords.map((coord) => coord[1]));
  viewer.camera.flyTo({
    destination: Cesium.Rectangle.fromDegrees(west - 0.0015, south - 0.0015, east + 0.0015, north + 0.0015),
    orientation: {
      heading: Cesium.Math.toRadians(20),
      pitch: Cesium.Math.toRadians(-48),
      roll: 0
    },
    duration: 0.8
  });
}

function loadExampleTask() {
  resetAllState();
  setDrawingMode(false);

  const areaCoords = [
    [118.7799, 31.9108],
    [118.7934, 31.9115],
    [118.7931, 31.9189],
    [118.7805, 31.9183]
  ];
  const roadCoords = [
    [118.7810, 31.9122],
    [118.7840, 31.9127],
    [118.7877, 31.9136],
    [118.7920, 31.9151]
  ];
  const waterCoords = [
    [118.7861, 31.9146],
    [118.7874, 31.9149],
    [118.7879, 31.9162],
    [118.7866, 31.9167],
    [118.7858, 31.9156]
  ];
  const restrictedCoords = [
    [118.7887, 31.9149],
    [118.7902, 31.9148],
    [118.7905, 31.9162],
    [118.7890, 31.9165]
  ];
  const exampleStart = [118.7816, 31.9121];
  const exampleEnd = [118.7921, 31.9176];

  areaFeature = makeFeature("area", areaCoords);
  addFinishedEntity(areaFeature);

  const exampleFeatures = [
    makeFeature("road", roadCoords),
    makeFeature("water", waterCoords),
    makeFeature("restricted", restrictedCoords)
  ];
  for (const feature of exampleFeatures) {
    features.push(feature);
    addFinishedEntity(feature);
  }

  setRoutePoint("start", exampleStart);
  setRoutePoint("end", exampleEnd);
  fitToCoordinates([...areaCoords, ...roadCoords, ...waterCoords, ...restrictedCoords, exampleStart, exampleEnd]);
  setStatus("示例任务已加载：包含任务区域、道路、水域、禁飞区、起点和终点。可以直接点击“生成网格”，再点击“调用 API 规划”。");
}

function updateMetrics(values = {}) {
  const rows = [
    ["网格", values.cellCount ? `${values.cellCount} 格` : "-"],
    ["长度", values.metrics ? `${values.metrics.lengthMeters} m` : "-"],
    ["时间", values.metrics ? `${values.metrics.flightTimeSec} s` : "-"],
    ["搜索", values.metrics ? `${values.metrics.searchedCells} 格` : "-"],
    ["风险", values.metrics ? values.metrics.riskScore : "-"],
    ["耗时", values.metrics ? `${values.metrics.algorithmMs} ms` : "-"]
  ];
  metricsEl.innerHTML = rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("");
}

function showCellProperties(entity) {
  const props = entity?.properties?.cell?.getValue?.();
  if (!props) return false;
  setStatus(`网格属性
${props.id}
层级: L${props.level}
状态: ${props.status}
权重: ${props.weight}
风险: ${props.risk}
高度: ${props.heightMin ?? "-"}-${props.heightMax ?? "-"} m
来源: ${props.source}`);
  return true;
}

handler.setInputAction((event) => {
  const coord = pickLonLat(event.position);
  if (!coord) return;

  if (pointMode) {
    placePoint(coord);
    return;
  }

  const picked = viewer.scene.pick(event.position);
  if (!drawingEnabled) {
    if (Cesium.defined(picked) && showCellProperties(picked.id)) return;
    setStatus("请选择左侧绘制对象，或点击“设置起点/设置终点”后在地图中落点。");
    return;
  }

  draftPoints.push(coord);
  updateDraftEntity();
  setStatus(`已添加绘制点 ${draftPoints.length} 个。点击“完成绘制”或双击地图保存当前对象。`);
}, Cesium.ScreenSpaceEventType.LEFT_CLICK);

handler.setInputAction(() => {
  if (!drawingEnabled || draftPoints.length === 0) return;
  finishDraw();
}, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

document.querySelectorAll(".mode").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".mode").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentKind = button.dataset.kind;
    clearDraft();
    setPointMode(null);
    setDrawingMode(true);
    setStatus(`正在绘制${button.textContent}：在地图中连续落点，双击或点击“完成绘制”结束。`);
  });
});

document.getElementById("finishDraw").addEventListener("click", finishDraw);

document.getElementById("openGuide").addEventListener("click", startGuide);

document.getElementById("loadExample").addEventListener("click", loadExampleTask);

document.getElementById("beginGuide").addEventListener("click", startGuide);

document.getElementById("skipGuide").addEventListener("click", () => {
  markGuideSeen();
  setWelcomeVisible(false);
});

tourPrev.addEventListener("click", () => {
  tourIndex = Math.max(0, tourIndex - 1);
  updateTour();
});

tourNext.addEventListener("click", () => {
  if (tourIndex >= tourSteps.length - 1) {
    endGuide();
    return;
  }
  tourIndex += 1;
  updateTour();
});

tourEnd.addEventListener("click", endGuide);

window.addEventListener("resize", () => {
  if (!tourLayer.classList.contains("hidden")) updateTour();
});

toggleRightPanelButton.addEventListener("click", () => {
  setRightPanelCollapsed(!appShell.classList.contains("right-collapsed"));
});

document.getElementById("undoPoint").addEventListener("click", () => {
  draftPoints.pop();
  updateDraftEntity();
  setStatus(`已撤销，当前绘制点 ${draftPoints.length} 个。`);
});

document.getElementById("setStart").addEventListener("click", () => {
  clearDraft();
  setPointMode("start");
  setStatus("起点模式已开启：点击三维地图或网格，将起点设置到当前飞行高度。");
});

document.getElementById("setEnd").addEventListener("click", () => {
  clearDraft();
  setPointMode("end");
  setStatus("终点模式已开启：点击三维地图或网格，将终点设置到当前飞行高度。");
});

document.getElementById("generateGrid").addEventListener("click", async () => {
  try {
    setStatus("正在调用 /api/geosot/generate ...");
    const data = await postJSON(`${API}/api/geosot/generate`, readPayload());
    renderGrid(data.grid);
    updateMetrics({ cellCount: data.cellCount });
    const weights = gridWeightSummary(data.grid);
    setStatus(`三维网格生成完成：L${data.level}，${data.cellCount} 个单元，高度带 ${heightRange().min}-${heightRange().max}m。
权重赋值：道路 ${weights.road} 格，水域 ${weights.water} 格，禁飞 ${weights.restricted} 格。`);
  } catch (err) {
    setStatus(err.message);
  }
});

document.getElementById("planRoute").addEventListener("click", async () => {
  try {
    if (!start || !end) throw new Error("请先设置起点和终点。");
    const payload = {
      ...readPayload(),
      start,
      end,
      options: {
        speed: readNumber("speed"),
        algorithm: document.getElementById("algorithm").value,
        targetHeight: heightRange().center
      }
    };
    setStatus("正在调用 /api/route/plan ...");
    const data = await postJSON(`${API}/api/route/plan`, payload);
    renderGrid(data.weightedGrid);
    renderRoute(data);
    updateMetrics(data);
    setStatus(`规划完成：结果ID ${data.id}
${JSON.stringify(data.metrics, null, 2)}`);
  } catch (err) {
    setStatus(err.message);
  }
});

document.getElementById("clearAll").addEventListener("click", () => {
  resetAllState();
  setDrawingMode(true);
  setStatus("已清空。正在绘制任务区域，可双击或点击“完成绘制”结束。");
});

updateMetrics();
setDrawingMode(true);
setStatus("正在绘制任务区域：在地图中连续落点，双击或点击“完成绘制”结束。");
maybeShowWelcomeGuide();
