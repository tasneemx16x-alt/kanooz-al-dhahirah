(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  // إزاحات ذكية للشارات فقط في العرض البعيد (بينما تبقى نقطة التثبيت الجغرافية على الإحداثي الدقيق 100%)
  const CLUSTER_OFFSETS_PX = {
    alkhattanCave: { dx: -74, dy: -26 },
    ibri: { dx: -78, dy: 26 },
    alsulaifFort: { dx: -6, dy: 62 },
    bat: { dx: 26, dy: 42 },
    jabalAlSarah: { dx: 74, dy: -32 },
    wadi: { dx: 76, dy: 24 },
  };

  // أبرز القمم الجبلية لإظهار ارتفاعاتها الحقيقية عند التكبير
  const FEATURED_PEAK_LABELS = new Set([
    "Jabal Misht - جبل مشط",
    "Al Jabal al Abyad",
    "جبل حاجر",
    "جبل صقر",
    "جبل سدادب",
    "جبل سد",
    "جبل حمة",
    "جبل الخطيم",
    "جبل فج رايبة",
    "جبل سخبري",
  ]);

  const PEAK_ARABIC_NAMES = {
    "Jabal Misht - جبل مشط": "جبل مشط",
    "Al Jabal al Abyad": "الجبل الأبيض",
    "Jabal Rawdah": "جبل روضة",
    "Jabal Sumarrah": "جبل سمرة",
  };

  const state = {
    data: null,
    proj: null,
    govBox: null,
    overviewWidth: 1280,
    viewBox: { x: 0, y: 0, w: 1280, h: 960 },
    currentFocus: "all",
    activeLandmarkId: null,
    activeWilayatId: null,
    isDragging: false,
    dragStart: null,
    animFrame: null,
    markerEls: {},
    anchorEls: {},
    leaderEls: {},
    projectedLandmarks: [],
  };

  const dom = {};

  function svgEl(tag, attrs = {}, parent = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) {
        node.setAttribute(k, String(v));
      }
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function lonToMercX(lon) {
    return (lon * Math.PI) / 180;
  }

  function latToMercY(lat) {
    const rad = (lat * Math.PI) / 180;
    return Math.log(Math.tan(Math.PI / 4 + rad / 2));
  }

  function mercXToLon(mx) {
    return (mx * 180) / Math.PI;
  }

  function mercYToLat(my) {
    return ((2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180) / Math.PI;
  }

  function project(lon, lat) {
    const p = state.proj;
    const x = ((lonToMercX(lon) - p.mxMin) / (p.mxMax - p.mxMin)) * p.svgW;
    const y = ((p.myMax - latToMercY(lat)) / (p.myMax - p.myMin)) * p.svgH;
    return { x, y };
  }

  function unproject(x, y) {
    const p = state.proj;
    const mx = p.mxMin + (x / p.svgW) * (p.mxMax - p.mxMin);
    const my = p.myMax - (y / p.svgH) * (p.myMax - p.myMin);
    return {
      lon: mercXToLon(mx),
      lat: mercYToLat(my),
    };
  }

  function ringToPath(ring) {
    return (
      ring
        .map((pt, i) => {
          const { x, y } = project(pt[0], pt[1]);
          return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
        })
        .join(" ") + " Z"
    );
  }

  function lineToPath(coords) {
    return coords
      .map((pt, i) => {
        const { x, y } = project(pt[0], pt[1]);
        return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  }

  function getStageAspect() {
    if (!dom.paper) return 1280 / 960;
    const r = dom.paper.getBoundingClientRect();
    if (r.width > 40 && r.height > 40) {
      return r.width / r.height;
    }
    return 1280 / 960;
  }

  function computeBoxFromCoords(ring) {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const pt of ring) {
      const { x, y } = project(pt[0], pt[1]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
  }

  function clampViewBox(vb) {
    const aspect = getStageAspect();
    const minW = 90;
    const maxW = Math.max(state.overviewWidth * 1.15, 1650);
    let w = Math.max(minW, Math.min(maxW, vb.w));
    let h = w / aspect;

    // الحد من الخروج الزائد عن نطاق المحافظة
    const gb = state.govBox;
    const cx = vb.x + w / 2;
    const cy = vb.y + h / 2;
    const clampedCx = Math.max(gb.minX - w * 0.25, Math.min(gb.maxX + w * 0.25, cx));
    const clampedCy = Math.max(gb.minY - h * 0.25, Math.min(gb.maxY + h * 0.25, cy));

    return {
      x: clampedCx - w / 2,
      y: clampedCy - h / 2,
      w,
      h,
    };
  }

  function getZoomRatio() {
    return state.overviewWidth / Math.max(1, state.viewBox.w);
  }

  function applyViewBox() {
    const vb = state.viewBox;
    dom.svg.setAttribute(
      "viewBox",
      `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`
    );

    const rect = dom.paper.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const pxPerUnit = rect.width / vb.w;
    const invScale = 1 / Math.max(0.28, pxPerUnit);
    const zoom = getZoomRatio();

    dom.paper.classList.toggle("is-zoomed", zoom >= 2.0);

    // ثبات حجم تسميات الولايات
    dom.layerWilayatLabels.querySelectorAll(".wilayat-label-node").forEach((g) => {
      const gx = g.getAttribute("data-x");
      const gy = g.getAttribute("data-y");
      g.setAttribute("transform", `translate(${gx}, ${gy}) scale(${invScale.toFixed(4)})`);
    });

    // ثبات حجم القمم وإظهار أسمائها عند التكبير
    dom.layerPeaks.querySelectorAll(".peak-node").forEach((g) => {
      const gx = g.getAttribute("data-x");
      const gy = g.getAttribute("data-y");
      g.setAttribute("transform", `translate(${gx}, ${gy}) scale(${invScale.toFixed(4)})`);
      const lbl = g.querySelector(".peak-name-label");
      if (lbl) {
        lbl.style.display = zoom >= 1.65 ? "block" : "none";
      }
    });

    // تحديث نقاط التثبيت الدقيقة (SVG)
    for (const lm of state.projectedLandmarks) {
      const ag = state.anchorEls[lm.id];
      if (ag) {
        ag.setAttribute(
          "transform",
          `translate(${lm.sx.toFixed(2)}, ${lm.sy.toFixed(2)}) scale(${invScale.toFixed(4)})`
        );
      }
    }


    // توزيع صور المعالم حول الخريطة: 5 يسار و4 يمين
    const overlay = dom.paper.parentElement.querySelector(".map-markers-overlay");

    if (overlay) {
      const overlayRect = overlay.getBoundingClientRect();

    const markerLayout = {
  // الجهة اليسرى
qumaira: { side: "left", slot: 0.22 },
safa:    { side: "left", slot: 0.39 },
  baitAlMarah: { side: "left", slot: 0.55 },
  ibri: { side: "left", slot: 0.72 },

  // الجهة اليمنى
  jabalAlSarah: { side: "right", slot: 0.16 },
  bat:           { side: "right", slot: 0.31 },
  wadi: { side: "right", slot: 0.48 },
  alkhattanCave: { side: "right", slot: 0.67 },
  alsulaifFort: { side: "right", slot: 0.85 },
};

      const sideInset = 140;
const markerOffsetsX = {
  qumaira: 35
};
      const mapTopOffset = rect.top - overlayRect.top;

      for (const lm of state.projectedLandmarks) {
        const layout = markerLayout[lm.id];
        if (!layout) continue;

        const markerPxX =
          layout.side === "left"
            ? sideInset
            : overlayRect.width - sideInset;

        const markerPxY =
          mapTopOffset + layout.slot * rect.height;

        const btn = state.markerEls[lm.id];

        if (btn) {
         const offsetX = markerOffsetsX[lm.id] || 0;
btn.style.left = `${(markerPxX + offsetX).toFixed(1)}px`;
          btn.style.top = `${markerPxY.toFixed(1)}px`;
          btn.style.opacity = "1";
          btn.style.pointerEvents = "auto";
        }

        // ربط الصورة بنقطة المعلم الجغرافية الأصلية
        const leader = state.leaderEls[lm.id];

        if (leader) {
          const markerMapX =
  overlayRect.left + markerPxX + (markerOffsetsX[lm.id] || 0) - rect.left;

          const markerMapY =
            overlayRect.top + markerPxY - rect.top;

          const endSvgX = vb.x + (markerMapX / rect.width) * vb.w;
          const endSvgY = vb.y + (markerMapY / rect.height) * vb.h;

          leader.setAttribute("x1", lm.sx.toFixed(2));
          leader.setAttribute("y1", lm.sy.toFixed(2));
          leader.setAttribute("x2", endSvgX.toFixed(2));
          leader.setAttribute("y2", endSvgY.toFixed(2));
          leader.style.display = "block";
        }
      }
    }

    updateScaleBar();
  }

  function animateToViewBox(targetVb, durationMs = 420) {
    if (state.animFrame) {
      cancelAnimationFrame(state.animFrame);
      state.animFrame = null;
    }

    const startVb = { ...state.viewBox };
    const endVb = clampViewBox(targetVb);
    const startTime = performance.now();

    function step(now) {
      const t = Math.min(1, (now - startTime) / durationMs);
      const ease = 1 - Math.pow(1 - t, 3);

      state.viewBox = {
        x: startVb.x + (endVb.x - startVb.x) * ease,
        y: startVb.y + (endVb.y - startVb.y) * ease,
        w: startVb.w + (endVb.w - startVb.w) * ease,
        h: startVb.h + (endVb.h - startVb.h) * ease,
      };

      applyViewBox();

      if (t < 1) {
        state.animFrame = requestAnimationFrame(step);
      } else {
        state.animFrame = null;
      }
    }

    state.animFrame = requestAnimationFrame(step);
  }

  function computeFitViewBox(minX, maxX, minY, maxY, padFactor = 1.14) {
    const aspect = getStageAspect();
    const boxW = (maxX - minX) * padFactor;
    const boxH = (maxY - minY) * padFactor;

    let vbW, vbH;

    if (boxW / boxH > aspect) {
      vbW = boxW;
      vbH = vbW / aspect;
    } else {
      vbH = boxH;
      vbW = vbH * aspect;
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    return {
      x: cx - vbW / 2,
      y: cy - vbH / 2,
      w: vbW,
      h: vbH
    };
  }

  function focusRegion(regionId, animate = true) {
    state.currentFocus = regionId;

    document.querySelectorAll(".map-focus-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.focus === regionId);
    });

    let targetVb;

    if (regionId === "all") {
      const gb = state.govBox;
      targetVb = computeFitViewBox(
        gb.minX, gb.maxX, gb.minY, gb.maxY, 1.02
      );
      state.overviewWidth = targetVb.w;

    } else if (regionId === "cluster") {
      // نطاق معالم وسط وشرق عبري
      const pTL = project(56.44, 23.36);
      const pBR = project(57.16, 23.16);

      targetVb = computeFitViewBox(
        pTL.x, pBR.x, pTL.y, pBR.y, 1.24
      );

    } else {
      const feat = state.data.wilayats.features.find(
        (f) => f.properties.id === regionId
      );

      if (!feat) return;

      const box = computeBoxFromCoords(feat.geometry.coordinates[0]);
      const pad = regionId === "ibri" ? 0.85 : 1.16;

      targetVb = computeFitViewBox(
        box.minX, box.maxX, box.minY, box.maxY, pad
      );
    }

    if (animate) {
      animateToViewBox(targetVb);
    } else {
      state.viewBox = clampViewBox(targetVb);
      applyViewBox();
    }
  }

  function zoomAt(factor, clientX = null, clientY = null) {
    const rect = dom.paper.getBoundingClientRect();

    const relX =
      clientX !== null && rect.width > 0
        ? (clientX - rect.left) / rect.width
        : 0.5;

    const relY =
      clientY !== null && rect.height > 0
        ? (clientY - rect.top) / rect.height
        : 0.5;

    const svgX = state.viewBox.x + relX * state.viewBox.w;
    const svgY = state.viewBox.y + relY * state.viewBox.h;

    const newW = state.viewBox.w / factor;
    const aspect = getStageAspect();
    const newH = newW / aspect;

    state.viewBox = clampViewBox({
      x: svgX - relX * newW,
      y: svgY - relY * newH,
      w: newW,
      h: newH,
    });

    applyViewBox();
  }


  function updateScaleBar() {
    if (!dom.scaleLine || !dom.scaleLabel) return;
    const rect = dom.paper.getBoundingClientRect();
    if (rect.width < 40) return;

    const midY = state.viewBox.y + state.viewBox.h / 2;
    const pLeft = unproject(state.viewBox.x, midY);
    const pRight = unproject(state.viewBox.x + state.viewBox.w, midY);

    const kmPerDegLon = 111.32 * Math.cos((pLeft.lat * Math.PI) / 180);
    const totalKmVisible = Math.max(1, Math.abs(pRight.lon - pLeft.lon) * kmPerDegLon);

    const targetKm = totalKmVisible * 0.16;
    const steps = [1, 2, 5, 10, 20, 25, 40, 50, 75, 100];
    let chosenKm = steps[0];
    for (const s of steps) {
      if (s <= targetKm * 1.25) chosenKm = s;
    }

    const barPx = Math.max(32, Math.min(110, (chosenKm / totalKmVisible) * rect.width));
    dom.scaleLine.style.width = `${Math.round(barPx)}px`;
    dom.scaleLabel.textContent = `${chosenKm} كم`;
  }

  function renderMapLayers() {
    const govCoords = state.data.governorate.features[0].geometry.coordinates[0];
    const govPathD = ringToPath(govCoords);
    state.govBox = computeBoxFromCoords(govCoords);

    // قناع حدود المحافظة
    dom.clipPath.setAttribute("d", govPathD);

    // 1. خطوط الكنتور الحقيقية من DEM
    dom.layerContours.innerHTML = "";
    for (const c of state.data.contours || []) {
      const isMajor = c.ele === 500 || c.ele === 1000 || c.ele === 1500 || c.ele === 2000;
      svgEl(
        "path",
        {
          class: isMajor ? "contour-line contour-major" : "contour-line",
          d: c.d,
        },
        dom.layerContours
      );
    }

    // 2. الأودية الحقيقية من OpenStreetMap داخل المحافظة
    dom.layerWadis.innerHTML = "";
    for (const feat of state.data.topography.features) {
      if (feat.properties.feature_kind !== "wadi") continue;
      const d = lineToPath(feat.geometry.coordinates);
      const isWadiDamm = feat.properties.name_ar === "Wadi Damm";
      svgEl("path", { class: "wadi-bed", d }, dom.layerWadis);
      svgEl(
        "path",
        {
          class: isWadiDamm ? "wadi-stream-line wadi-featured" : "wadi-stream-line",
          d,
        },
        dom.layerWadis
      );
    }

    // تسميات جغرافية لطيفة للمعالم الطبيعية الكبرى (غير متداخلة)
const geoNotes = [
  { lon: 55.66, lat: 23.02, text: "الربع الخالي", color: "#8A5B1F" },
  { lon: 56.90, lat: 23.36, text: "جبال الحجر الغربي", color: "#8A5B1F" },
];

for (const n of geoNotes) {
  const pt = project(n.lon, n.lat);
  const lbl = svgEl(
    "text",
    {
      class: "geo-feature-label",
      x: pt.x.toFixed(1),
      y: pt.y.toFixed(1),
      "text-anchor": "middle",
      fill: n.color,
    },
    dom.layerWadis
  );
  lbl.textContent = n.text;
}
    // 3. القمم الجبلية الحقيقية
    dom.layerPeaks.innerHTML = "";
    for (const feat of state.data.topography.features) {
      if (feat.properties.feature_kind !== "peak") continue;
      const [lon, lat] = feat.geometry.coordinates;
      const { x, y } = project(lon, lat);
      const rawName = feat.properties.name_ar || "";
      const ele = feat.properties.elevation_m;
      const isFeatured = FEATURED_PEAK_LABELS.has(rawName) && ele;

      if (!ele && !isFeatured) continue;

      const pg = svgEl(
        "g",
        {
          class: "peak-node",
          "data-x": x.toFixed(2),
          "data-y": y.toFixed(2),
          transform: `translate(${x.toFixed(2)}, ${y.toFixed(2)})`,
        },
        dom.layerPeaks
      );
      svgEl("polygon", { class: "peak-dot", points: "0,-4.5 4,3 -4,3" }, pg);

      if (isFeatured) {
        const displayName = PEAK_ARABIC_NAMES[rawName] || rawName;
        const lbl = svgEl(
          "text",
          {
            class: "peak-name-label",
            x: 0,
            y: 12,
            "text-anchor": "middle",
            style: "display:none;",
          },
          pg
        );
        lbl.textContent = `${displayName} (${ele}م)`;
      }
    }

    // 4. الولايات الثلاث (عبري، ينقل، ضنك) وحدودها الإدارية الدقيقة
    dom.layerWilayats.innerHTML = "";
    dom.layerWilayatLabels.innerHTML = "";

    for (const feat of state.data.wilayats.features) {
      const props = feat.properties;
      const pathD = ringToPath(feat.geometry.coordinates[0]);

      const shape = svgEl(
        "path",
        {
          class: "wilayat-region",
          d: pathD,
          "data-wilayat": props.id,
          "aria-label": props.name_ar,
        },
        dom.layerWilayats
      );

      shape.addEventListener("click", () => {
        if (state.isDragging) return;
        state.activeWilayatId = props.id;
        dom.layerWilayats.querySelectorAll(".wilayat-region").forEach((el) => {
          el.classList.toggle("is-active", el.getAttribute("data-wilayat") === props.id);
        });
        focusRegion(props.id, true);
      });

      const lp = project(props.label_point[0], props.label_point[1]);
      const lg = svgEl(
        "g",
        {
          class: "wilayat-label-node",
          "data-x": lp.x.toFixed(2),
          "data-y": lp.y.toFixed(2),
          transform: `translate(${lp.x.toFixed(2)}, ${lp.y.toFixed(2)})`,
        },
        dom.layerWilayatLabels
      );
     
      const txt = svgEl(
        "text",
        {
          class: "wilayat-map-name",
          x: 0,
          y: 0,
        },
        lg
      );

      txt.textContent = props.name_ar;

    }

    // 5. الحدود الخارجية الرسمية لمحافظة الظاهرة
    dom.layerGovBorder.innerHTML = "";
    svgEl("path", { class: "gov-border-shadow", d: govPathD }, dom.layerGovBorder);
    svgEl("path", { class: "gov-border-outer", d: govPathD }, dom.layerGovBorder);
    

    // 6. نقاط التثبيت الدقيقة للمعالم التسعة وربطها بأزرار .map-marker الموجودة
    dom.layerPinLeaders.innerHTML = "";
    dom.layerPinAnchors.innerHTML = "";
    state.projectedLandmarks = [];

    for (const feat of state.data.landmarks.features) {
      const p = feat.properties;
      const { x, y } = project(p.lon, p.lat);
      state.projectedLandmarks.push({ id: p.id, sx: x, sy: y, lat: p.lat, lon: p.lon });

      const btn = document.getElementById("marker-" + p.id);
      if (btn) {
        btn.title = `${p.name_ar} (${p.lat.toFixed(5)}° N, ${p.lon.toFixed(5)}° E)`;
        state.markerEls[p.id] = btn;
      }

      const leader = svgEl(
        "line",
        {
          class: "pin-leader-line",
          x1: x.toFixed(2),
          y1: y.toFixed(2),
          x2: x.toFixed(2),
          y2: y.toFixed(2),
          style: "display:none;",
        },
        dom.layerPinLeaders
      );
      state.leaderEls[p.id] = leader;

      const ag = svgEl(
        "g",
        {
          class: "pin-anchor-group",
          transform: `translate(${x.toFixed(2)}, ${y.toFixed(2)})`,
        },
        dom.layerPinAnchors
      );
      svgEl("circle", { class: "pin-anchor-halo", cx: 0, cy: 0, r: 9 }, ag);
      const dot = svgEl(
        "circle",
        {
          class: "pin-anchor-dot",
          id: `anchor-${p.id}`,
          cx: 0,
          cy: 0,
          r: 4.4,
          "aria-label": p.name_ar,
        },
        ag
      );
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        if (typeof window.selectLandmark === "function") {
          window.selectLandmark(p.id);
        }
      });
      state.anchorEls[p.id] = ag;
    }
  }

  function bindInteractions() {
    // التكبير بعجلة الفأرة
    dom.svg.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
        zoomAt(factor, e.clientX, e.clientY);
      },
      { passive: false }
    );

    let moved = false;
    dom.svg.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".pin-anchor-dot")) return;
      if (state.animFrame) {
        cancelAnimationFrame(state.animFrame);
        state.animFrame = null;
      }
      moved = false;
      state.isDragging = true;
      state.dragStart = {
        x: e.clientX,
        y: e.clientY,
        vbX: state.viewBox.x,
        vbY: state.viewBox.y,
      };
      dom.svg.classList.add("is-dragging");
      dom.paper.classList.add("is-interacting");
      try {
        dom.svg.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    dom.svg.addEventListener("pointermove", (e) => {
      if (!state.isDragging || !state.dragStart) return;
      const dxPx = e.clientX - state.dragStart.x;
      const dyPx = e.clientY - state.dragStart.y;
      if (Math.hypot(dxPx, dyPx) > 4) moved = true;

      const rect = dom.paper.getBoundingClientRect();
      if (rect.width < 1) return;
      const dxSvg = (dxPx / rect.width) * state.viewBox.w;
      const dySvg = (dyPx / rect.height) * state.viewBox.h;

      state.viewBox = clampViewBox({
        x: state.dragStart.vbX - dxSvg,
        y: state.dragStart.vbY - dySvg,
        w: state.viewBox.w,
        h: state.viewBox.h,
      });
      applyViewBox();
    });

    const stopDrag = (e) => {
      if (!state.isDragging) return;
      setTimeout(() => {
        state.isDragging = false;
      }, moved ? 40 : 0);
      state.dragStart = null;
      dom.svg.classList.remove("is-dragging");
      dom.paper.classList.remove("is-interacting");
      try {
        if (e && dom.svg.hasPointerCapture(e.pointerId)) {
          dom.svg.releasePointerCapture(e.pointerId);
        }
      } catch (_) {}
    };

    dom.svg.addEventListener("pointerup", stopDrag);
    dom.svg.addEventListener("pointercancel", stopDrag);

    // أزرار التحكم بالتركيز والتكبير
    document.querySelectorAll(".map-focus-btn").forEach((btn) => {
      btn.addEventListener("click", () => focusRegion(btn.dataset.focus, true));
    });

    const zoomInBtn = document.getElementById("map-zoom-in");
    const zoomOutBtn = document.getElementById("map-zoom-out");
    const zoomResetBtn = document.getElementById("map-zoom-reset");
    if (zoomInBtn) zoomInBtn.addEventListener("click", () => zoomAt(1.38));
    if (zoomOutBtn) zoomOutBtn.addEventListener("click", () => zoomAt(1 / 1.38));
    if (zoomResetBtn) zoomResetBtn.addEventListener("click", () => focusRegion("all", true));

    // إعادة حساب التموضع فور إظهار شاشة الخريطة أو تغير حجم النافذة
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        const aspect = getStageAspect();
        const cx = state.viewBox.x + state.viewBox.w / 2;
        const cy = state.viewBox.y + state.viewBox.h / 2;
        if (state.currentFocus === "all" && getZoomRatio() < 1.08) {
          focusRegion("all", false);
        } else {
          const newH = state.viewBox.w / aspect;
          state.viewBox = clampViewBox({
            x: cx - state.viewBox.w / 2,
            y: cy - newH / 2,
            w: state.viewBox.w,
            h: newH,
          });
          applyViewBox();
        }
      });
      ro.observe(dom.paper);
    }

    const mapScreen = document.getElementById("map");
    if (mapScreen && typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver(() => {
        if (mapScreen.classList.contains("active")) {
          requestAnimationFrame(() => {
            focusRegion(state.currentFocus || "all", false);
          });
        }
      });
      mo.observe(mapScreen, { attributes: true, attributeFilter: ["class"] });
    }

    window.addEventListener("resize", () => applyViewBox());
  }

  function hookProjectSelectLandmark() {
    if (typeof window.selectLandmark === "function" && !window.selectLandmark.__dhahirahHooked) {
      const origSelect = window.selectLandmark;
      const wrapped = function (id) {
        const res = origSelect.apply(this, arguments);
        state.activeLandmarkId = id;
        document.querySelectorAll(".pin-anchor-dot").forEach((dot) => {
          dot.classList.toggle("is-active", dot.id === "anchor-" + id);
        });
        return res;
      };
      wrapped.__dhahirahHooked = true;
      window.selectLandmark = wrapped;
    }
  }

  function initDhahirahMap() {
    if (!window.DHAHIRAH_MAP_DATA) {
      console.error("DHAHIRAH_MAP_DATA is missing. Ensure data/dhahirah-bundle.js is loaded.");
      return;
    }

    dom.paper = document.querySelector("#map .map-paper");
    dom.svg = document.getElementById("dhahirah-svg");
    if (!dom.paper || !dom.svg) return;

    dom.clipPath = document.getElementById("dhahirah-gov-clip-path");
    dom.layerContours = document.getElementById("layer-contours");
    dom.layerWadis = document.getElementById("layer-wadis");
    dom.layerPeaks = document.getElementById("layer-peaks");
    dom.layerWilayats = document.getElementById("layer-wilayats");
    dom.layerGovBorder = document.getElementById("layer-gov-border");
    dom.layerWilayatLabels = document.getElementById("layer-wilayat-labels");
    dom.layerPinLeaders = document.getElementById("layer-pin-leaders");
    dom.layerPinAnchors = document.getElementById("layer-pin-anchors");
    dom.scaleLine = document.getElementById("map-scale-line");
    dom.scaleLabel = document.getElementById("map-scale-label");

    state.data = window.DHAHIRAH_MAP_DATA;
    state.proj = state.data.proj;

    renderMapLayers();
    bindInteractions();
    hookProjectSelectLandmark();
    focusRegion("all", false);

    // واجهة برمجية للتكامل والفحص
    window.DhahirahTouristMap = {
      project,
      unproject,
      focusRegion,
      zoomAt,
      refresh: () => applyViewBox(),
      getProjectedLandmarks: () => state.projectedLandmarks.slice(),
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDhahirahMap);
  } else {
    initDhahirahMap();
  }
})();
