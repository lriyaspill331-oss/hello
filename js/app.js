(function () {
  "use strict";

  // ---------- 설정 ----------
  var TOTAL_PICK = 100;
  var CLUSTERS = [
    { id: 0, name: "출근집중형", color: "#257de0" },
    { id: 3, name: "퇴근집중형", color: "#f47230" },
    { id: 1, name: "주말집중형", color: "#00b894" },
    { id: 2, name: "최다이용량", color: "#f2a600" }
  ];
  var DEFAULT_WEIGHT = 25;
  var SELECT_COLOR = "#e0101a";
  var SEOUL_CENTER = [37.5565, 126.99];

  var byId = {};
  CLUSTERS.forEach(function (c) { byId[c.id] = c; });

  var stations = (window.STATIONS || []).slice();
  var allGus = Array.from(new Set(stations.map(function (s) { return s.gu; }))).sort(koSort);
  var totalAvgAll = sum(stations, "avg");

  // 군집별로 일평균 내림차순(동률이면 누적 이용 많은 순) 정렬해 둔 목록
  var ranked = {};
  CLUSTERS.forEach(function (c) {
    ranked[c.id] = stations
      .filter(function (s) { return s.c === c.id; })
      .sort(function (a, b) { return b.avg - a.avg || b.total - a.total; });
  });

  // ---------- 상태 ----------
  var state = {
    weights: {},          // 슬라이더 값(아직 반영 전일 수 있음)
    applied: {},          // 마지막으로 재계산에 쓴 값
    selected: new Set(),  // 선발된 정거장 id
    visibleClusters: new Set(CLUSTERS.map(function (c) { return c.id; })),
    onlySelected: false,
    guFilter: "",
    sortKey: "rank",
    sortAsc: true
  };
  CLUSTERS.forEach(function (c) { state.weights[c.id] = DEFAULT_WEIGHT; });

  // ---------- 유틸 ----------
  function sum(arr, key) { return arr.reduce(function (t, s) { return t + s[key]; }, 0); }
  function koSort(a, b) { return a.localeCompare(b, "ko"); }
  function fmt(n, d) {
    return Number(n).toLocaleString("ko-KR", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function pct(x) { return (x * 100).toFixed(1) + "%"; }
  function esc(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function $(sel) { return document.querySelector(sel); }

  // 비율 → 군집별 개수 (합계 100, 최대잔여법, 군집 정거장 수 초과 시 남는 몫은 다른 군집으로)
  function allocate(weights) {
    var wsum = CLUSTERS.reduce(function (t, c) { return t + weights[c.id]; }, 0);
    var counts = {};
    CLUSTERS.forEach(function (c) { counts[c.id] = 0; });
    if (wsum <= 0) return counts;

    var remaining = TOTAL_PICK;
    var active = CLUSTERS.filter(function (c) { return weights[c.id] > 0; });

    while (remaining > 0 && active.length) {
      var w = active.reduce(function (t, c) { return t + weights[c.id]; }, 0);
      var quotas = active.map(function (c) {
        var q = remaining * weights[c.id] / w;
        return { c: c, base: Math.floor(q), frac: q - Math.floor(q) };
      });
      var left = remaining - quotas.reduce(function (t, q) { return t + q.base; }, 0);
      quotas.sort(function (a, b) { return b.frac - a.frac; });
      quotas.forEach(function (q, i) { q.add = q.base + (i < left ? 1 : 0); });

      var overflow = 0;
      quotas.forEach(function (q) {
        var cap = ranked[q.c.id].length - counts[q.c.id];
        var take = Math.min(q.add, cap);
        counts[q.c.id] += take;
        overflow += q.add - take;
      });
      remaining = overflow;
      active = active.filter(function (c) { return counts[c.id] < ranked[c.id].length; });
    }
    return counts;
  }

  // ---------- 지도 ----------
  var map = L.map("map", { preferCanvas: true, zoomControl: true }).setView(SEOUL_CENTER, 11);
  // 배경 지도: 첫 번째가 안 불러와지면(네트워크 차단, file:// 거부 등) 다음 것으로 자동 전환
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var BASEMAPS = [
    { name: "밝은 지도 (CARTO)", url: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png",
      opt: { attribution: OSM_ATTR + ' &copy; <a href="https://carto.com/attributions">CARTO</a>', subdomains: "abcd", maxZoom: 19 } },
    { name: "회색 지도 (Esri)", url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      opt: { attribution: "Tiles &copy; Esri", maxZoom: 16 } },
    { name: "일반 지도 (Esri)", url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      opt: { attribution: "Tiles &copy; Esri", maxZoom: 19 } },
    { name: "OpenStreetMap", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      opt: { attribution: OSM_ATTR, maxZoom: 19 } }
  ];
  var baseLayers = {};
  BASEMAPS.forEach(function (b) { b.layer = L.tileLayer(b.url, b.opt); baseLayers[b.name] = b.layer; });
  L.control.layers(baseLayers, null, { position: "topright", collapsed: true }).addTo(map);

  var currentBase = -1;
  function useBasemap(i) {
    if (currentBase >= 0) map.removeLayer(BASEMAPS[currentBase].layer);
    currentBase = i;
    var b = BASEMAPS[i], loaded = 0, failed = 0, decided = false;
    b.layer.off("tileload tileerror");
    b.layer.on("tileload", function () { loaded++; if (!decided && loaded >= 2) { decided = true; hideMapNotice(); guAsBasemap(false); } });
    b.layer.on("tileerror", function () {
      failed++;
      if (!decided && loaded === 0 && failed >= 4) {
        decided = true;
        if (i + 1 < BASEMAPS.length) useBasemap(i + 1);
        else if (guLayer) { map.removeLayer(b.layer); guAsBasemap(true); showMapNotice("배경 지도를 불러올 수 없어 자치구 경계만 표시합니다."); }
        else showMapNotice("배경 지도를 불러오지 못했습니다. 인터넷 연결이나 지도 서버 차단 여부를 확인하세요. 정거장 표시는 그대로 동작합니다.");
      }
    });
    b.layer.addTo(map);
    b.layer.bringToBack();
  }
  function showMapNotice(msg) {
    var el = document.getElementById("map-notice");
    el.textContent = msg; el.hidden = false;
  }
  function hideMapNotice() { document.getElementById("map-notice").hidden = true; }
  map.on("baselayerchange", function (e) {
    BASEMAPS.forEach(function (b, i) { if (b.layer === e.layer) currentBase = i; });
  });
  useBasemap(0);

  // 자치구 경계: 배경 지도 위에 얇은 선으로, 배경 지도가 없을 때는 바탕 지도 역할
  var guLayer = null;
  if (window.SEOUL_GU) {
    guLayer = L.geoJSON(window.SEOUL_GU, {
      style: { color: "#7d7d7d", weight: 1, opacity: 0.8, fillColor: "#ffffff", fillOpacity: 0 },
      onEachFeature: function (f, layer) {
        layer.bindTooltip(f.properties.name, { permanent: true, direction: "center", className: "gu-label" });
        layer.on("click", function () {
          state.guFilter = state.guFilter === f.properties.name ? "" : f.properties.name;
          var list = selectedList();
          renderTable(list); renderGuBars(list);
        });
      }
    }).addTo(map);
    map.fitBounds(guLayer.getBounds(), { padding: [10, 10] });
  }
  function guAsBasemap(on) {
    if (!guLayer) return;
    guLayer.setStyle(on
      ? { fillColor: "#fbfbf9", fillOpacity: 1, color: "#9a9a96", weight: 1.2 }
      : { fillOpacity: 0, color: "#7d7d7d", weight: 1 });
    document.getElementById("map").classList.toggle("no-tiles", on);
  }

  var baseLayer = L.layerGroup().addTo(map);
  var selLayer = L.layerGroup().addTo(map);
  var markers = {};
  var rings = {}; // 선발 정거장용 빨간 외곽선(채움 원과 흰 틈을 두고 바깥에 그림)

  stations.forEach(function (s) {
    var m = L.circleMarker([s.lat, s.lon], {});
    m.bindTooltip(esc(s.name), { direction: "top", offset: [0, -4] });
    m.bindPopup(function () { return popupHtml(s); });
    markers[s.id] = m;
    rings[s.id] = L.circleMarker([s.lat, s.lon], {
      radius: 9, fill: false, color: SELECT_COLOR, weight: 3, opacity: 1, interactive: false
    });
  });

  function styleFor(s, isSel) {
    var col = byId[s.c].color;
    return isSel
      ? { fillColor: col, fillOpacity: 1, color: "#ffffff", weight: 2, opacity: 1, stroke: true }
      : { fillColor: col, fillOpacity: 0.5, stroke: false };
  }

  function popupHtml(s) {
    var c = byId[s.c];
    var isSel = state.selected.has(s.id);
    return '<div class="popup-title">' + esc(s.name) + "</div>" +
      '<span class="popup-tag" style="background:' + c.color + '">' + c.name + "</span> " +
      (isSel ? '<span class="popup-sel">● 선발</span>' : "") +
      '<div class="popup-grid">' +
      "<span>자치구</span><span>" + esc(s.gu) + "</span>" +
      "<span>일평균 이용</span><span>" + fmt(s.avg, 1) + "건</span>" +
      "<span>누적 이용</span><span>" + fmt(s.total) + "건</span>" +
      "<span>출근 / 퇴근 / 주말</span><span>" + pct(s.am) + " / " + pct(s.pm) + " / " + pct(s.we) + "</span>" +
      "<span>거치대</span><span>" + s.racks + "대</span>" +
      "</div>";
  }

  function renderMap() {
    baseLayer.clearLayers();
    selLayer.clearLayers();
    // 미선발 먼저, 선발을 나중에 그려서 위로 오게
    stations.forEach(function (s) {
      if (!state.visibleClusters.has(s.c)) return;
      if (state.selected.has(s.id)) return;
      if (state.onlySelected) return;
      var m = markers[s.id];
      m.setStyle(styleFor(s, false)); m.setRadius(3.5);
      baseLayer.addLayer(m);
    });
    stations.forEach(function (s) {
      if (!state.visibleClusters.has(s.c)) return;
      if (!state.selected.has(s.id)) return;
      var m = markers[s.id];
      m.setStyle(styleFor(s, true)); m.setRadius(6);
      selLayer.addLayer(rings[s.id]);
      selLayer.addLayer(m);
    });
  }

  // ---------- 조정 패널 ----------
  function buildSliders() {
    var box = $("#sliders");
    box.innerHTML = "";
    CLUSTERS.forEach(function (c) {
      var row = document.createElement("div");
      row.className = "slider-row";
      row.innerHTML =
        '<div class="slider-top">' +
          '<span class="slider-name"><span class="swatch" style="background:' + c.color + '"></span>' + c.name + "</span>" +
          '<span class="slider-val"><b id="w-' + c.id + '">' + state.weights[c.id] + "%</b> → <span id=\"n-" + c.id + '">-</span>곳</span>' +
        "</div>" +
        '<input type="range" min="0" max="100" step="1" value="' + state.weights[c.id] + '" id="r-' + c.id + '" aria-label="' + c.name + ' 비율">' +
        '<div class="slider-meta">군집 내 ' + fmt(ranked[c.id].length) + "곳 중 선발</div>";
      box.appendChild(row);
      row.querySelector("input").addEventListener("input", function (e) {
        state.weights[c.id] = Number(e.target.value);
        updateSliderPreview();
      });
    });
  }

  function updateSliderPreview() {
    var wsum = CLUSTERS.reduce(function (t, c) { return t + state.weights[c.id]; }, 0);
    var counts = allocate(state.weights);
    CLUSTERS.forEach(function (c) {
      $("#w-" + c.id).textContent = state.weights[c.id] + "%";
      $("#r-" + c.id).value = state.weights[c.id];
      $("#n-" + c.id).textContent = counts[c.id];
    });
    var sumEl = $("#weight-sum");
    sumEl.textContent = wsum + "%" + (wsum !== 100 && wsum > 0 ? " (비례 환산)" : "");
    sumEl.className = wsum === 100 ? "" : "off";

    var changed = CLUSTERS.some(function (c) { return state.weights[c.id] !== state.applied[c.id]; });
    $("#pending").hidden = !changed;
    $("#btn-recalc").classList.toggle("attention", changed);
    $("#btn-recalc").disabled = wsum === 0;
    if (wsum === 0) { $("#pending").hidden = false; $("#pending").textContent = "비율을 하나 이상 0보다 크게 설정하세요."; }
    else { $("#pending").textContent = "변경 사항이 아직 반영되지 않았습니다. 재계산을 누르세요."; }
  }

  function recalc() {
    var counts = allocate(state.weights);
    state.selected = new Set();
    CLUSTERS.forEach(function (c) {
      ranked[c.id].slice(0, counts[c.id]).forEach(function (s) { state.selected.add(s.id); });
    });
    CLUSTERS.forEach(function (c) { state.applied[c.id] = state.weights[c.id]; });
    if (state.guFilter && !selectedList().some(function (s) { return s.gu === state.guFilter; })) {
      state.guFilter = "";
    }
    renderAll();
  }

  function buildLegend() {
    var box = $("#legend");
    box.innerHTML = "";
    CLUSTERS.forEach(function (c) {
      var lab = document.createElement("label");
      lab.innerHTML = '<input type="checkbox" checked data-c="' + c.id + '">' +
        '<span class="swatch" style="background:' + c.color + '"></span>' + c.name +
        '<span class="count" id="lg-' + c.id + '"></span>';
      lab.querySelector("input").addEventListener("change", function (e) {
        if (e.target.checked) state.visibleClusters.add(c.id); else state.visibleClusters.delete(c.id);
        renderMap();
      });
      box.appendChild(lab);
    });
    var sel = document.createElement("label");
    sel.style.cursor = "default";
    sel.innerHTML = '<span class="sel-swatch"></span>빨간 외곽선 = 선발 정거장';
    box.appendChild(sel);
  }

  // ---------- 요약 ----------
  function selectedList() {
    return stations.filter(function (s) { return state.selected.has(s.id); })
      .sort(function (a, b) { return b.avg - a.avg || b.total - a.total; })
      .map(function (s, i) { s.rank = i + 1; return s; });
  }

  function renderKpis(list) {
    var avgSum = sum(list, "avg");
    var gus = new Set(list.map(function (s) { return s.gu; }));
    var missing = allGus.filter(function (g) { return !gus.has(g); });
    var perCluster = CLUSTERS.map(function (c) {
      return c.name + " " + list.filter(function (s) { return s.c === c.id; }).length;
    }).join(" · ");
    var guCounts = countBy(list, "gu");
    var topGu = Object.keys(guCounts).sort(function (a, b) { return guCounts[b] - guCounts[a]; })[0];

    var kpis = [
      { label: "선발 정거장", value: fmt(list.length) + "곳", note: perCluster },
      { label: "선발 정거장 일평균 이용 합계", value: fmt(avgSum, 0) + "건", note: "전체 정거장 합계의 " + pct(avgSum / totalAvgAll) },
      { label: "정거장당 일평균 이용", value: list.length ? fmt(avgSum / list.length, 1) + "건" : "-", note: "전체 평균 " + fmt(totalAvgAll / stations.length, 1) + "건" },
      { label: "선발 정거장이 있는 자치구", value: gus.size + " / " + allGus.length, note: missing.length ? "없음: " + missing.join(", ") : "모든 자치구 포함" },
      { label: "가장 많이 선발된 자치구", value: topGu ? topGu : "-", note: topGu ? guCounts[topGu] + "곳 (" + pct(guCounts[topGu] / list.length) + ")" : "" }
    ];
    $("#kpis").innerHTML = kpis.map(function (k) {
      return '<div class="kpi"><div class="label">' + k.label + '</div><div class="value">' + esc(k.value) +
        '</div><div class="note">' + esc(k.note) + "</div></div>";
    }).join("");

    CLUSTERS.forEach(function (c) {
      $("#lg-" + c.id).textContent = "선발 " + list.filter(function (s) { return s.c === c.id; }).length +
        " / " + fmt(ranked[c.id].length);
    });
  }

  function countBy(list, key) {
    var o = {};
    list.forEach(function (s) { o[s[key]] = (o[s[key]] || 0) + 1; });
    return o;
  }

  function renderGuBars(list) {
    var rows = allGus.map(function (g) {
      var inGu = list.filter(function (s) { return s.gu === g; });
      var segs = CLUSTERS.map(function (c) {
        return { c: c, n: inGu.filter(function (s) { return s.c === c.id; }).length };
      });
      return { gu: g, n: inGu.length, segs: segs };
    }).sort(function (a, b) { return b.n - a.n || koSort(a.gu, b.gu); });

    var max = Math.max.apply(null, rows.map(function (r) { return r.n; }).concat([1]));
    $("#gu-bars").innerHTML = rows.map(function (r) {
      var segs = r.segs.filter(function (s) { return s.n > 0; }).map(function (s) {
        return '<span class="bar-seg" style="width:' + (s.n / max * 100) + "%;background:" + s.c.color +
          '" title="' + s.c.name + " " + s.n + '곳"></span>';
      }).join("");
      return '<div class="bar-row' + (state.guFilter === r.gu ? " active" : "") + '" data-gu="' + esc(r.gu) + '" title="' +
        esc(r.gu) + " " + r.n + '곳 — 눌러서 표 필터">' +
        "<span>" + esc(r.gu) + '</span><span class="bar-track">' + segs + "</span>" +
        '<span class="bar-num' + (r.n ? "" : " bar-zero") + '">' + r.n + "</span></div>";
    }).join("");

    Array.prototype.forEach.call(document.querySelectorAll(".bar-row"), function (el) {
      el.addEventListener("click", function () {
        var g = el.getAttribute("data-gu");
        state.guFilter = state.guFilter === g ? "" : g;
        renderTable(selectedList());
        renderGuBars(selectedList());
      });
    });
  }

  function renderGuFilter(list) {
    var counts = countBy(list, "gu");
    var sel = $("#gu-filter");
    var gus = Object.keys(counts).sort(koSort);
    sel.innerHTML = '<option value="">전체 (' + list.length + "곳)</option>" + gus.map(function (g) {
      return '<option value="' + esc(g) + '">' + esc(g) + " (" + counts[g] + "곳)</option>";
    }).join("");
    sel.value = state.guFilter;
  }

  function renderTable(list) {
    $("#gu-filter").value = state.guFilter;
    var rows = list.filter(function (s) { return !state.guFilter || s.gu === state.guFilter; });
    var k = state.sortKey, asc = state.sortAsc ? 1 : -1;
    rows.sort(function (a, b) {
      var x = a[k], y = b[k];
      if (typeof x === "string") return x.localeCompare(y, "ko") * asc;
      return (x - y) * asc;
    });
    $("#station-table tbody").innerHTML = rows.map(function (s) {
      var c = byId[s.c];
      return '<tr data-id="' + s.id + '">' +
        '<td class="num">' + s.rank + "</td>" +
        '<td class="name" title="' + esc(s.name) + '">' + esc(s.name) + "</td>" +
        "<td>" + esc(s.gu) + "</td>" +
        '<td><span class="chip"><span class="swatch" style="background:' + c.color + '"></span>' + c.name + "</span></td>" +
        '<td class="num">' + fmt(s.avg, 1) + "</td>" +
        '<td class="num">' + fmt(s.total) + "</td>" +
        '<td class="num">' + pct(s.am) + "</td>" +
        '<td class="num">' + pct(s.pm) + "</td>" +
        '<td class="num">' + pct(s.we) + "</td>" +
        '<td class="num">' + s.racks + "</td></tr>";
    }).join("") || '<tr><td colspan="10" style="text-align:center;color:#888">선발된 정거장이 없습니다.</td></tr>';

    Array.prototype.forEach.call(document.querySelectorAll("#station-table th"), function (th) {
      th.classList.toggle("sorted", th.getAttribute("data-key") === state.sortKey);
      th.classList.toggle("asc", th.getAttribute("data-key") === state.sortKey && state.sortAsc);
    });
  }

  var EXPORT_HEAD = ["순위", "대여소번호", "정거장", "자치구", "군집", "일평균이용건수", "누적이용건수", "출근시간비중", "퇴근시간비중", "주말비중", "거치대수", "위도", "경도"];
  function exportRows() {
    return selectedList().filter(function (s) { return !state.guFilter || s.gu === state.guFilter; })
      .map(function (s) { return [s.rank, s.id, s.name, s.gu, byId[s.c].name, s.avg, s.total, s.am, s.pm, s.we, s.racks, s.lat, s.lon]; });
  }

  // 표 복사: 탭 구분이라 엑셀·구글시트에 바로 붙여넣기 가능 (다운로드가 막힌 환경에서도 동작)
  function copyTable() {
    var text = [EXPORT_HEAD].concat(exportRows()).map(function (r) { return r.join("\t"); }).join("\n");
    var btn = $("#btn-copy");
    var done = function (ok) {
      btn.textContent = ok ? "복사됨 ✓" : "복사 실패";
      setTimeout(function () { btn.textContent = "표 복사"; }, 1600);
    };
    try {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    } catch (e) { done(false); }
  }

  function downloadCsv() {
    var lines = [EXPORT_HEAD.join(",")].concat(exportRows().map(function (r) {
      r[2] = '"' + String(r[2]).replace(/"/g, '""') + '"';
      return r.join(",");
    }));
    var blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "선발_정거장" + (state.guFilter ? "_" + state.guFilter : "") + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function renderAll() {
    var list = selectedList();
    renderMap();
    renderKpis(list);
    renderGuBars(list);
    renderGuFilter(list);
    renderTable(list);
    updateSliderPreview();
  }

  // ---------- 이벤트 ----------
  $("#btn-recalc").addEventListener("click", recalc);
  $("#btn-reset").addEventListener("click", function () {
    CLUSTERS.forEach(function (c) { state.weights[c.id] = DEFAULT_WEIGHT; });
    recalc();
  });
  $("#only-selected").addEventListener("change", function (e) {
    state.onlySelected = e.target.checked;
    renderMap();
  });
  $("#gu-filter").addEventListener("change", function (e) {
    state.guFilter = e.target.value;
    var list = selectedList();
    renderTable(list);
    renderGuBars(list);
  });
  $("#btn-csv").addEventListener("click", downloadCsv);
  $("#btn-copy").addEventListener("click", copyTable);
  Array.prototype.forEach.call(document.querySelectorAll("#station-table th"), function (th) {
    th.addEventListener("click", function () {
      var key = th.getAttribute("data-key");
      if (state.sortKey === key) state.sortAsc = !state.sortAsc;
      else { state.sortKey = key; state.sortAsc = key === "rank" || key === "name" || key === "gu"; }
      renderTable(selectedList());
    });
  });
  $("#station-table tbody").addEventListener("click", function (e) {
    var tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    var s = stations.find(function (x) { return x.id === Number(tr.getAttribute("data-id")); });
    if (!s) return;
    if (!state.visibleClusters.has(s.c)) {
      state.visibleClusters.add(s.c);
      var cb = document.querySelector('#legend input[data-c="' + s.c + '"]');
      if (cb) cb.checked = true;
      renderMap();
    }
    map.flyTo([s.lat, s.lon], 15, { duration: 0.8 });
    map.once("moveend", function () { markers[s.id].openPopup(); });
    document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  // ---------- 시작 ----------
  $("#total-count").textContent = fmt(stations.length);
  buildSliders();
  buildLegend();
  recalc();
})();
