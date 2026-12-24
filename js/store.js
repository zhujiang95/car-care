/* ===== 爱车保养 · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步：car.vehicles / car.service / car.fuel 三分区；
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   vehicle = { id, name, type:'car'|'moto'|'ev', plate, boughtDate, odo,
 *               cycles: { 项目名: {km, months, note?} }（0 = 该维度不提醒，note 为可选备注） }
 *   service = { id, vehicleId, date, odo, items:[{name,cost}], cost, note, photos:[dataURL] }
 *   fuel    = { id, vehicleId, date, odo, liters, price, total, full,
 *               volume, paid }
 *             volume=加油量(升) paid=实付金额(元)，油价=paid/volume 自动算；
 *             旧数据无这两个字段时 norm 补 0（油价按 0 处理即不显示），
 *             liters/total 保留并与 volume/paid 同步写，供满箱法油耗与年花费统计复用
 * 备份导出：AndroidBridge.saveBackup(json, fileName)，文件名 日期_版本号.json
 */
window.CC = window.CC || {};
window.CC.version = '1.2.0';

(function () {
  'use strict';

  var SECTION = { vehicles: 'car.vehicles', service: 'car.service', fuel: 'car.fuel' };
  var DATA_KEY = { vehicles: 'cc_vehicles_v1', service: 'cc_service_v1', fuel: 'cc_fuel_v1' };
  var META_KEY = { vehicles: 'cc_meta_vehicles_v1', service: 'cc_meta_service_v1', fuel: 'cc_meta_fuel_v1' };

  // 内置保养周期（km / 月，0 = 该维度不提醒；第 4 项为可选备注 note）
  var DEFAULT_CYCLES = {
    // 汽车（第三代哈弗H6，官方手册为主）
    car: [
      ['机油机滤', 10000, 12, '4S 常建议 5000km 或半年'],
      ['空气滤芯', 20000, 0], ['空调滤芯', 20000, 0],
      ['刹车油', 40000, 24], ['冷却液', 40000, 24], ['火花塞', 40000, 0],
      ['自动变速箱油', 80000, 48], ['发电机皮带', 100000, 0],
      ['四驱分动器油', 80000, 0, '官方：首 4 万后每 8.5 万'],
      ['轮胎', 80000, 60], ['电瓶', 0, 48], ['刹车片', 30000, 0]
    ],
    // 摩托车（飞戈150 Pro 踏板车）
    moto: [
      ['机油机滤', 3000, 6, '首保 1000km'],
      ['空气滤芯', 10000, 0, '每 6000km 清理'],
      ['传动皮带/普利珠', 20000, 0, '2 万检查，3 万左右视磨损更换'],
      ['刹车油', 0, 24], ['冷却液', 0, 24],
      ['刹车片', 20000, 0], ['轮胎', 30000, 60, '看胎纹']
    ],
    // 电动车
    ev: [
      ['空调滤芯', 10000, 12], ['刹车油', 40000, 24], ['电池检查', 0, 12]
    ]
  };

  var TYPE_LABEL = { car: '汽车', moto: '摩托车', ev: '电动车' };

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }

  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId() {
    return 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }

  /* ---------- 日期工具 ---------- */
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }
  function addMonths(dateStr, m) {
    var parts = dateStr.split('-');
    var d = new Date(+parts[0], +parts[1] - 1, +parts[2]);
    var day = d.getDate();
    d.setMonth(d.getMonth() + m);
    if (d.getDate() < day) d.setDate(0); // 月末溢出回退到当月最后一天
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function diffDays(fromStr, toStr) { // to - from，负数表示已过
    var a = fromStr.split('-'), b = toStr.split('-');
    var da = new Date(+a[0], +a[1] - 1, +a[2]);
    var db = new Date(+b[0], +b[1] - 1, +b[2]);
    return Math.round((db - da) / 86400000);
  }

  /* ---------- 数据规范化（防御云端/备份脏数据） ---------- */
  function normCycles(c) {
    var out = {};
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      Object.keys(c).forEach(function (k) {
        var it = c[k];
        if (!it || typeof it !== 'object') return;
        var name = String(k).trim();
        if (!name) return;
        // 注意：不能用 var c 命名，会函数级提升遮蔽外层参数 c（曾致车辆保存崩溃）
        var cell = { km: Math.max(0, Math.round(+it.km || 0)), months: Math.max(0, Math.round(+it.months || 0)) };
        var note = String(it.note || '').trim(); // 旧数据无 note 字段时自然跳过
        if (note) cell.note = note.slice(0, 60);
        out[name] = cell;
      });
    }
    return out;
  }
  function normVehicle(v) {
    v = v || {};
    var type = DEFAULT_CYCLES[v.type] ? v.type : 'car';
    var out = {
      id: v.id || '',
      name: String(v.name || '').trim() || '未命名',
      type: type,
      plate: String(v.plate || '').trim(),
      boughtDate: /^\d{4}-\d{2}-\d{2}$/.test(v.boughtDate) ? v.boughtDate : '',
      odo: Math.max(0, Math.round(+v.odo || 0)),
      cycles: normCycles(v.cycles)
    };
    if (!Object.keys(out.cycles).length) out.cycles = defaultCycles(type);
    return out;
  }
  function defaultCycles(type) {
    var out = {};
    (DEFAULT_CYCLES[type] || []).forEach(function (row) {
      var c = { km: row[1], months: row[2] };
      if (row[3]) c.note = row[3];
      out[row[0]] = c;
    });
    return out;
  }
  function normItems(items) {
    if (!Array.isArray(items)) return [];
    var out = [];
    items.forEach(function (it) {
      if (!it) return;
      var name = String(it.name || '').trim().slice(0, 30);
      if (!name) return;
      out.push({ name: name, cost: Math.max(0, Math.round((+it.cost || 0) * 100) / 100) });
    });
    return out;
  }
  function normPhotos(photos, max) {
    if (!Array.isArray(photos)) return [];
    return photos.filter(function (x) { return typeof x === 'string' && x.indexOf('data:image/') === 0; }).slice(0, max);
  }
  function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function normService(r) {
    r = r || {};
    return {
      id: r.id || '',
      vehicleId: String(r.vehicleId || ''),
      date: isDate(r.date) ? r.date : todayStr(),
      odo: Math.max(0, Math.round(+r.odo || 0)),
      items: normItems(r.items),
      cost: Math.max(0, Math.round((+r.cost || 0) * 100) / 100),
      note: String(r.note || '').slice(0, 300),
      photos: normPhotos(r.photos, photoMax())
    };
  }
  function normFuel(r) {
    r = r || {};
    var num = function (x) { return Math.max(0, Math.round((+x || 0) * 100) / 100); };
    return {
      id: r.id || '',
      vehicleId: String(r.vehicleId || ''),
      date: isDate(r.date) ? r.date : todayStr(),
      odo: Math.max(0, Math.round(+r.odo || 0)),
      liters: num(r.liters),
      price: num(r.price),
      total: num(r.total),
      full: !!r.full,
      volume: num(r.volume),
      paid: num(r.paid)
    };
  }

  // 独立模式 localStorage 配额有限：每记录 1 张、长边 800；宿主模式 2 张、1280
  function hosted() { return !!window.XJ; }
  function photoMax() { return hosted() ? 2 : 1; }
  function photoEdge() { return hosted() ? 1280 : 800; }

  /* ---------- 主体 ---------- */
  var store = {
    data: { vehicles: [], service: [], fuel: [] },
    meta: { vehicles: emptyMeta(), service: emptyMeta(), fuel: emptyMeta() },
    onChange: null, // 远端数据更新后的回调（app.js 指向重渲染）
    onQuota: null,
    DEFAULT_CYCLES: DEFAULT_CYCLES,
    TYPE_LABEL: TYPE_LABEL,
    todayStr: todayStr,
    addMonths: addMonths,
    diffDays: diffDays,
    photoMax: photoMax,
    photoEdge: photoEdge,
    genVer: genVer
  };
  window.CC.store = store;

  function persist(name) {
    saveJSON(DATA_KEY[name], store.data[name]);
    saveJSON(META_KEY[name], store.meta[name]);
  }

  function adopt(name, arr, ts, ver) {
    var norm = name === 'vehicles' ? normVehicle : (name === 'service' ? normService : normFuel);
    store.data[name] = (Array.isArray(arr) ? arr : []).map(norm).filter(function (r) { return r.id; });
    store.meta[name] = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persist(name);
    if (store.onChange) store.onChange();
  }

  store.load = function () {
    ['vehicles', 'service', 'fuel'].forEach(function (name) {
      var raw = loadJSON(DATA_KEY[name], []);
      store.data[name] = (Array.isArray(raw) ? raw : []).map(
        name === 'vehicles' ? normVehicle : (name === 'service' ? normService : normFuel)
      ).filter(function (r) { return r.id; });
      var m = loadJSON(META_KEY[name], null);
      store.meta[name] = (m && typeof m.ts === 'number') ? m : emptyMeta();
      if (store.meta[name].dirty === undefined) store.meta[name].dirty = false;
      // 存量数据补版本号：只生成本地版本号，不标脏，
      // 避免新设备把空数据推上服务器、清掉其他端共享的数据；
      // 有存量数据时才标记待上传（与时光日历同一策略）
      if (!store.meta[name].ver) {
        store.meta[name] = { ver: genVer(), ts: Date.now(), dirty: store.data[name].length > 0 };
        saveJSON(META_KEY[name], store.meta[name]);
      }
    });
  };

  store.save = persist;

  // 按名称查内置推荐周期（单项表单自动填值 / 推荐清单用）；无匹配返回 null
  store.recommendCycle = function (type, name) {
    var list = DEFAULT_CYCLES[type] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i][0] === name) return { km: list[i][1], months: list[i][2], note: list[i][3] || '' };
    }
    return null;
  };

  // 数据版本刷新 + 标脏；数据与 meta 一并落盘（所有写操作都经此持久化）
  store.bump = function (name) {
    store.meta[name] = { ver: genVer(), ts: Date.now(), dirty: true };
    persist(name);
    if (window.XJSync) window.XJSync.markDirty(SECTION[name]);
  };

  /* ---------- 车辆 ---------- */
  store.vehicle = function (id) {
    for (var i = 0; i < store.data.vehicles.length; i++) {
      if (store.data.vehicles[i].id === id) return store.data.vehicles[i];
    }
    return null;
  };
  store.vehicleName = function (id) {
    var v = store.vehicle(id);
    return v ? v.name : '未知车辆';
  };
  store.addVehicle = function (patch) {
    var v = normVehicle(patch);
    v.id = newId();
    store.data.vehicles.push(v);
    store.data.vehicles = store.data.vehicles.map(normVehicle);
    store.bump('vehicles');
    return v.id;
  };
  store.updateVehicle = function (id, patch) {
    var v = store.vehicle(id);
    if (!v) return;
    Object.keys(patch).forEach(function (k) {
      if (k === 'id') return;
      v[k] = patch[k];
    });
    store.data.vehicles = store.data.vehicles.map(normVehicle);
    store.bump('vehicles');
  };
  store.removeVehicle = function (id) {
    store.data.vehicles = store.data.vehicles.filter(function (v) { return v.id !== id; });
    store.data.service = store.data.service.filter(function (r) { return r.vehicleId !== id; });
    store.data.fuel = store.data.fuel.filter(function (r) { return r.vehicleId !== id; });
    store.bump('vehicles'); store.bump('service'); store.bump('fuel');
  };
  // 里程表只增不减：保养/加油记录的里程大于当前值时更新
  store.touchOdo = function (vehicleId, odo) {
    var v = store.vehicle(vehicleId);
    if (!v || !odo || odo <= v.odo) return;
    v.odo = Math.round(odo);
    store.bump('vehicles');
  };

  /* ---------- 保养记录 ---------- */
  function sortByDateDesc(arr) {
    return arr.slice().sort(function (a, b) {
      return b.date.localeCompare(a.date) || (b.odo || 0) - (a.odo || 0) || b.id.localeCompare(a.id);
    });
  }
  store.serviceOf = function (vehicleId) {
    return sortByDateDesc(store.data.service.filter(function (r) {
      return !vehicleId || r.vehicleId === vehicleId;
    }));
  };
  store.addService = function (patch) {
    var r = normService(patch);
    r.id = newId();
    store.data.service.push(r);
    store.data.service = store.data.service.map(normService);
    store.bump('service');
    store.touchOdo(r.vehicleId, r.odo);
    return r.id;
  };
  store.updateService = function (id, patch) {
    var r = null;
    for (var i = 0; i < store.data.service.length; i++) {
      if (store.data.service[i].id === id) { r = store.data.service[i]; break; }
    }
    if (!r) return;
    Object.keys(patch).forEach(function (k) { if (k !== 'id') r[k] = patch[k]; });
    store.data.service = store.data.service.map(normService);
    store.bump('service');
    store.touchOdo(r.vehicleId, r.odo);
  };
  store.removeService = function (id) {
    store.data.service = store.data.service.filter(function (r) { return r.id !== id; });
    store.bump('service');
  };

  /* ---------- 加油/充电记录 ---------- */
  store.fuelOf = function (vehicleId) {
    return sortByDateDesc(store.data.fuel.filter(function (r) {
      return !vehicleId || r.vehicleId === vehicleId;
    }));
  };
  store.addFuel = function (patch) {
    var r = normFuel(patch);
    r.id = newId();
    store.data.fuel.push(r);
    store.data.fuel = store.data.fuel.map(normFuel);
    store.bump('fuel');
    store.touchOdo(r.vehicleId, r.odo);
    return r.id;
  };
  store.updateFuel = function (id, patch) {
    var r = null;
    for (var i = 0; i < store.data.fuel.length; i++) {
      if (store.data.fuel[i].id === id) { r = store.data.fuel[i]; break; }
    }
    if (!r) return;
    Object.keys(patch).forEach(function (k) { if (k !== 'id') r[k] = patch[k]; });
    store.data.fuel = store.data.fuel.map(normFuel);
    store.bump('fuel');
    store.touchOdo(r.vehicleId, r.odo);
  };
  store.removeFuel = function (id) {
    store.data.fuel = store.data.fuel.filter(function (r) { return r.id !== id; });
    store.bump('fuel');
  };

  /* ---------- 保养到期计算 ----------
   * 每个周期项目：找该项目最近一次保养记录作基准；无记录则以上牌日期/0km 为基准。
   * over = 已过期；soon = 7 天内或 500km 内（含过期）；两者用于列表分级与主页角标。
   */
  // 日均里程估算：优先用保养+加油记录的首尾样本推算（里程差 ÷ 天数差）；
  // 样本不足时退回「当前里程 ÷ 购车至今天数」（至少按 30 天均摊）；都不可用返回 0。
  function dailyKm(v) {
    var samples = store.serviceOf(v.id).map(function (r) { return { date: r.date, odo: r.odo }; })
      .concat(store.fuelOf(v.id).map(function (r) { return { date: r.date, odo: r.odo }; }))
      .sort(function (a, b) { return a.date.localeCompare(b.date) || a.odo - b.odo; });
    if (samples.length >= 2) {
      var first = samples[0], last = samples[samples.length - 1];
      if (last.odo !== first.odo) {
        return Math.round((last.odo - first.odo) / Math.max(1, diffDays(first.date, last.date)) * 100) / 100;
      }
    }
    if (v.boughtDate) {
      return Math.round(v.odo / Math.max(30, diffDays(v.boughtDate, todayStr())) * 100) / 100;
    }
    return 0;
  }
  store.dueItems = function (v) {
    var svc = store.data.service.filter(function (r) { return r.vehicleId === v.id; });
    var today = todayStr();
    var out = [];
    Object.keys(v.cycles).forEach(function (name) {
      var c = v.cycles[name];
      if (!c || (!c.km && !c.months)) return;
      var last = null;
      svc.forEach(function (r) {
        var hit = r.items.some(function (it) { return it.name === name; });
        if (!hit) return;
        if (!last || r.date > last.date || (r.date === last.date && r.odo >= last.odo)) last = r;
      });
      var baseDate = last ? last.date : (v.boughtDate || today);
      var baseOdo = last ? last.odo : 0;
      var dueDate = c.months ? addMonths(baseDate, c.months) : '';
      var daysLeft = dueDate ? diffDays(today, dueDate) : null;
      var kmLeft = c.km ? Math.round(baseOdo + c.km - v.odo) : null;
      var over = (daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0);
      var soon = !over && ((daysLeft !== null && daysLeft <= 7) || (kmLeft !== null && kmLeft <= 500));
      // km 周期补预测到期日期：按日均里程折算剩余里程所需天数；已超期（kmLeft<=0）不预测
      var estDate = '';
      if (c.km && kmLeft > 0) {
        var kmPerDay = dailyKm(v);
        if (kmPerDay > 0) {
          var d = new Date();
          d.setDate(d.getDate() + Math.round(kmLeft / kmPerDay));
          estDate = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
        }
      }
      out.push({ name: name, dueDate: dueDate, estDate: estDate, dueOdo: c.km ? baseOdo + c.km : 0, daysLeft: daysLeft, kmLeft: kmLeft, over: over, soon: soon });
    });
    // 紧急的排前面
    out.sort(function (a, b) {
      function rank(x) { return x.over ? 0 : (x.soon ? 1 : 2); }
      return rank(a) - rank(b) || (a.daysLeft === null ? 9e9 : a.daysLeft) - (b.daysLeft === null ? 9e9 : b.daysLeft);
    });
    return out;
  };
  // 临期/过期车辆数（主页角标用）
  store.dueVehicles = function () {
    var n = 0;
    store.data.vehicles.forEach(function (v) {
      var items = store.dueItems(v);
      for (var i = 0; i < items.length; i++) {
        if (items[i].over || items[i].soon) { n++; return; }
      }
    });
    return n;
  };

  /* ---------- 满箱法油耗 ----------
   * 两次满箱之间的平均油耗与每公里成本；返回 { 记录id: {cons, costKm} } 映射。
   */
  store.consumption = function (vehicleId) {
    var recs = store.data.fuel.filter(function (r) { return r.vehicleId === vehicleId; })
      .sort(function (a, b) { return a.odo - b.odo || a.date.localeCompare(b.date); });
    var out = {};
    var startIdx = -1, liters = 0, money = 0;
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (startIdx >= 0) { liters += r.liters; money += r.total; }
      if (!r.full) continue;
      if (startIdx >= 0) {
        var dist = r.odo - recs[startIdx].odo;
        if (dist > 0) {
          out[r.id] = {
            cons: Math.round(liters / dist * 1000) / 10,          // L/100km
            costKm: Math.round(money / dist * 1000) / 1000        // 元/km
          };
        }
      }
      startIdx = i; liters = 0; money = 0;
    }
    return out;
  };

  /* ---------- 统计 ---------- */
  store.yearCost = function (kind, year) { // kind: 'service'(费用cost) | 'fuel'(金额total)
    var sum = 0;
    store.data[kind].forEach(function (r) {
      if (r.date.slice(0, 4) === String(year)) sum += (kind === 'service' ? r.cost : r.total) || 0;
    });
    return Math.round(sum * 100) / 100;
  };

  /* ---------- 导出 / 导入 ---------- */
  store.exportJSON = function () {
    return JSON.stringify({
      app: window.XJ ? window.XJ.APP : 'mini-family',
      type: 'car-care',
      version: window.CC.version,
      exportedAt: new Date().toISOString(),
      sections: {
        vehicles: store.data.vehicles,
        service: store.data.service,
        fuel: store.data.fuel
      }
    }, null, 2);
  };
  store.importJSON = function (text) {
    var obj = JSON.parse(text);
    var sec = obj && obj.sections && typeof obj.sections === 'object' ? obj.sections : obj;
    if (!sec || typeof sec !== 'object') throw new Error('格式不正确');
    var hasAny = Array.isArray(sec.vehicles) && sec.vehicles.length ||
      Array.isArray(sec.service) && sec.service.length || Array.isArray(sec.fuel) && sec.fuel.length;
    if (!hasAny) throw new Error('文件中没有爱车保养数据');
    store.data.vehicles = (sec.vehicles || []).map(normVehicle).filter(function (r) { return r.id; });
    store.data.service = (sec.service || []).map(normService).filter(function (r) { return r.id; });
    store.data.fuel = (sec.fuel || []).map(normFuel).filter(function (r) { return r.id; });
    store.bump('vehicles'); store.bump('service'); store.bump('fuel');
    return true;
  };
  store.clearAll = function () {
    store.data = { vehicles: [], service: [], fuel: [] };
    store.bump('vehicles'); store.bump('service'); store.bump('fuel');
  };

  /* ---------- 与小家庭服务器同步（seq 分区协议） ----------
   * 独立运行（无 ../../js/sync.js）时本段不生效，纯 localStorage。
   */
  if (window.XJSync) {
    ['vehicles', 'service', 'fuel'].forEach(function (name) {
      window.XJSync.register(SECTION[name], {
        read: function () { return { ver: store.meta[name].ver, ts: store.meta[name].ts, data: store.data[name] }; },
        write: function (data, ts, ver) {
          var norm = name === 'vehicles' ? normVehicle : (name === 'service' ? normService : normFuel);
          store.data[name] = (Array.isArray(data) ? data : []).map(norm).filter(function (r) { return r.id; });
          store.meta[name] = { ver: ver || genVer(), ts: ts || 0, dirty: false };
          persist(name);
          if (store.onChange) store.onChange();
        },
        isDirty: function () { return store.meta[name].dirty === true; },
        setDirty: function (v) {
          store.meta[name].dirty = !!v;
          saveJSON(META_KEY[name], store.meta[name]);
        },
        isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
        merge: function (remote) { return window.XJSync.unionById(store.data[name], remote); }
      });
    });
  }

  store.load();
})();
