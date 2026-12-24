/* ===== 爱车保养 · 界面与交互 ===== */
(function () {
  'use strict';

  var S = window.CC.store;
  var VERSION = window.CC.version; // 取自 store.js 的 CC.version，当前 1.2.0
  var hosted = !!window.XJ;

  /* ---------- 小工具 ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtMoney(n) {
    n = +n || 0;
    return n % 1 === 0 ? String(n) : n.toFixed(2);
  }
  function fmtDate(d) { // 2026-12-21 -> 12-21
    return d ? d.slice(5).replace('-', '/') : '—';
  }
  // 油价（元/升）= 实付金额 ÷ 加油量；只填其一返回 0（显示层按 0 = 不显示）
  function fmtUnitPrice(volume, paid) {
    return (volume > 0 && paid > 0) ? Math.round(paid / volume * 100) / 100 : 0;
  }
  // 周期文案（推荐清单展示用）：公里/月先到为准，0 值维度不显示；满 1 万公里按「X 万公里」
  function cycleText(km, months) {
    var parts = [];
    if (km > 0) parts.push(km >= 10000 ? (Math.round(km / 1000) / 10) + ' 万公里' : km + ' km');
    if (months > 0) parts.push(months + ' 个月');
    return parts.join(' / ') || '只记不提醒';
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------- 确认弹窗 ---------- */
  var modalCb = null;
  function confirmDo(title, msg, danger, cb) {
    $('modalTitle').textContent = title;
    $('modalMsg').textContent = msg;
    $('modalOk').className = danger ? 'danger' : 'primary';
    modalCb = cb;
    $('modalMask').classList.add('show');
  }
  function closeModal() {
    $('modalMask').classList.remove('show');
    modalCb = null;
  }

  /* ---------- 底部弹层 ---------- */
  function openSheet(html) {
    $('sheetBody').innerHTML = html;
    $('sheetMask').classList.add('show');
    var body = $('sheetBody');
    body.scrollTop = 0;
  }
  function closeSheet() { $('sheetMask').classList.remove('show'); }

  /* ---------- 照片压缩：长边 1280（独立模式 800）JPEG q0.7 ---------- */
  function compressPhoto(file, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var edge = S.photoEdge();
        var scale = Math.min(1, edge / Math.max(img.width, img.height));
        var w = Math.max(1, Math.round(img.width * scale));
        var h = Math.max(1, Math.round(img.height * scale));
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        cb(cv.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = function () { toast('图片读取失败'); };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('图片读取失败'); };
    reader.readAsDataURL(file);
  }

  S.onQuota = function () { toast('本机存储空间不足，部分数据/照片未能保存'); };

  /* ---------- 全局状态 ---------- */
  var state = {
    tab: 'vehicles',
    svcFilter: '',   // 保养列表车辆筛选
    fuelFilter: '',  // 加油列表车辆筛选
    editing: null    // 当前编辑的记录 id / 场景标记
  };

  var YEAR = new Date().getFullYear();

  /* ---------- 顶部栏 ---------- */
  function renderHeader() {
    var sub;
    var n = S.data.vehicles.length;
    var due = S.dueVehicles();
    if (!n) sub = '添加一辆车，开始记录';
    else if (due > 0) sub = n + ' 辆车 · ' + due + ' 辆待保养';
    else sub = n + ' 辆车 · 保养都正常';
    $('hdrSub').textContent = sub;
    $('btnHome').style.display = hosted ? '' : 'none';
  }

  /* ---------- 车辆视图 ---------- */
  function dueChipText(it) {
    var detail, byKm = false; // byKm = 文案展示的是里程维度（决定追加哪个预测日期）
    if (it.over) {
      if (it.kmLeft !== null && it.kmLeft < 0) detail = '超 ' + Math.abs(it.kmLeft) + 'km';
      else if (it.daysLeft !== null) detail = '已过 ' + Math.abs(it.daysLeft) + ' 天';
      else detail = '已到期';
    } else if (it.soon) {
      if (it.kmLeft !== null && it.kmLeft <= 500) { detail = '剩 ' + Math.max(0, it.kmLeft) + 'km'; byKm = true; }
      else detail = '剩 ' + it.daysLeft + ' 天';
    } else {
      if (it.kmLeft !== null && (it.daysLeft === null || it.kmLeft / (it.daysLeft || 1) > 8)) { detail = '剩 ' + it.kmLeft + 'km'; byKm = true; }
      else if (it.daysLeft !== null) detail = '剩 ' + it.daysLeft + ' 天';
      else detail = '';
    }
    // 原文案后追加预测到期日期：里程维度用估算 estDate、时间维度用月周期 dueDate；已过期不追加
    var pred = it.over ? '' : (byKm ? (it.estDate || it.dueDate) : (it.dueDate || it.estDate));
    if (detail && pred) detail += '（约 ' + fmtDate(pred) + '）';
    return detail ? it.name + ' · ' + detail : it.name;
  }
  function dueChipClass(it) { return it.over ? 'over' : (it.soon ? 'warn' : ''); }

  function renderVehicles() {
    var wrap = $('vehWrap');
    if (!S.data.vehicles.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🚗</div>还没有车辆<br>点右下角「+ 新车」开始记录</div>';
      return;
    }
    var html = S.data.vehicles.map(function (v) {
      var icon = v.type === 'moto' ? '🏍' : (v.type === 'ev' ? '⚡' : '🚗');
      var items = S.dueItems(v).slice(0, 2);
      var chips = items.map(function (it) {
        return '<span class="due-chip ' + dueChipClass(it) + '">' + esc(dueChipText(it)) + '</span>';
      }).join('');
      if (!chips) chips = '<span class="due-chip">周期未设置</span>';
      return '<div class="veh-card" data-id="' + v.id + '">' +
        '<div class="veh-top">' +
        '<span class="veh-icon">' + icon + '</span>' +
        '<div class="veh-main"><b>' + esc(v.name) + '</b><span>' +
        (v.plate ? esc(v.plate) + ' · ' : '') + (S.TYPE_LABEL[v.type] || '汽车') +
        (v.boughtDate ? ' · ' + v.boughtDate.slice(0, 7).replace('-', '/') + ' 上路' : '') + '</span></div>' +
        '<div class="veh-odo"><b>' + v.odo.toLocaleString() + '</b><span>当前里程 km</span></div>' +
        '</div>' +
        '<div class="veh-due">' + chips + '</div>' +
        '<div class="veh-acts">' +
        '<button data-act="svc">+ 保养</button>' +
        '<button data-act="fuel">+ 加油</button>' +
        '<button data-act="cycle">周期</button>' +
        '<button data-act="edit">编辑</button>' +
        '<button data-act="del" class="danger">删除</button>' +
        '</div></div>';
    }).join('');
    wrap.innerHTML = html;
  }

  $('vehWrap').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    var card = e.target.closest('.veh-card');
    if (!card) return;
    var vid = card.getAttribute('data-id');
    if (btn) {
      var act = btn.getAttribute('data-act');
      if (act === 'svc') openServiceForm(null, vid);
      else if (act === 'fuel') openFuelForm(null, vid);
      else if (act === 'cycle') openCycleForm(vid);
      else if (act === 'edit') openVehicleForm(vid);
      else if (act === 'del') {
        var v = S.vehicle(vid);
        confirmDo('删除车辆', '删除「' + v.name + '」及其全部保养/加油记录？', true, function () {
          S.removeVehicle(vid);
          if (state.svcFilter === vid) state.svcFilter = '';
          if (state.fuelFilter === vid) state.fuelFilter = '';
          toast('已删除');
          refresh();
        });
      }
      return;
    }
    openCycleForm(vid); // 点卡片空白处 → 周期设置
  });

  /* ---------- 车辆表单 ---------- */
  function openVehicleForm(id) {
    var v = id ? S.vehicle(id) : null;
    var typeSeg = [['car', '汽车'], ['moto', '摩托车'], ['ev', '电动车']];
    openSheet(
      '<div class="f-title">' + (v ? '编辑车辆' : '添加车辆') + '</div>' +
      '<div class="f-sub">汽车 / 摩托车 / 电动车都可记录</div>' +
      '<div class="f-field"><label>名称 *</label><input class="f-input" id="vfName" value="' + esc(v ? v.name : '') + '" placeholder="如：小白 / 猛鸷190"></div>' +
      '<div class="f-field"><label>类型</label><div class="f-seg" id="vfType">' +
      typeSeg.map(function (t) {
        return '<button data-t="' + t[0] + '" class="' + ((v ? v.type : 'car') === t[0] ? 'on' : '') + '">' + t[1] + '</button>';
      }).join('') + '</div></div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label>车牌（选填）</label><input class="f-input" id="vfPlate" value="' + esc(v ? v.plate : '') + '" placeholder="如 鲁A·12345"></div>' +
      '<div class="f-field"><label>上路日期</label><input class="f-input" id="vfBought" type="date" value="' + esc(v ? v.boughtDate : '') + '"></div>' +
      '</div>' +
      '<div class="f-field"><label>当前里程 / 表显 (km)</label><input class="f-input" id="vfOdo" type="number" min="0" value="' + (v ? v.odo : '') + '" placeholder="如 12345"></div>' +
      '<div class="f-hint">' + (v ? '改类型会重置内置保养周期（自定义周期保留）。' : '新车将按类型预设保养周期，可随时在卡片上调整。') + '</div>' +
      '<button class="btn primary block f-submit" id="vfSave">保存</button>'
    );
    var curType = v ? v.type : 'car';
    $('vfType').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-t]');
      if (!b) return;
      curType = b.getAttribute('data-t');
      Array.prototype.forEach.call($('vfType').children, function (x) { x.classList.remove('on'); });
      b.classList.add('on');
    });
    $('vfName').focus();
    $('vfSave').addEventListener('click', function () {
      var name = $('vfName').value.trim();
      if (!name) { toast('请填写名称'); return; }
      var patch = {
        name: name,
        type: curType,
        plate: $('vfPlate').value.trim(),
        boughtDate: $('vfBought').value,
        odo: Math.max(0, Math.round(+$('vfOdo').value || 0))
      };
      if (v) {
        if (patch.type !== v.type && !S.DEFAULT_CYCLES[patch.type]) patch.type = v.type;
        S.updateVehicle(v.id, patch);
        toast('已保存');
      } else {
        S.addVehicle(patch);
        toast('已添加，可在卡片上调整保养周期');
      }
      closeSheet();
      refresh();
    });
  }

  /* ---------- 周期设置 ---------- */
  function openCycleForm(vid) {
    var v = S.vehicle(vid);
    if (!v) return;
    var recs = S.DEFAULT_CYCLES[v.type] || [];
    var rows = Object.keys(v.cycles).map(function (name) {
      var c = v.cycles[name];
      return cycleRowHtml(name, c.km, c.months, c.note);
    }).join('');
    openSheet(
      '<div class="f-title">保养周期 · ' + esc(v.name) + '</div>' +
      '<div class="f-sub">按里程或按时间先到为准；两栏都填 0 = 只记不提醒</div>' +
      '<div class="cycle-head"><div class="c1">项目</div><div class="c2">间隔 km</div><div class="c3">间隔月</div><div class="c4"></div></div>' +
      '<div id="cyRows">' + rows + '</div>' +
      '<div class="cycle-btns">' +
      '<button class="btn sm" id="cyAdd">＋ 添加项目</button>' +
      (recs.length ? '<button class="btn sm" id="cyRec">＋ 推荐清单</button>' : '') +
      '</div>' +
      '<div class="f-hint">填项目名可自动带出推荐周期（可修改）；清空全部项目 = 不做保养提醒。</div>' +
      '<button class="btn primary block f-submit" id="cySave">保存周期</button>'
    );
    $('cyAdd').addEventListener('click', function () {
      var div = document.createElement('div');
      div.innerHTML = cycleRowHtml('', '', '', '');
      $('cyRows').appendChild(div.firstChild);
    });
    var recBtn = $('cyRec');
    if (recBtn) recBtn.addEventListener('click', function () { openRecommendSheet(vid); });
    $('cyRows').addEventListener('click', function (e) {
      var del = e.target.closest('.ci-del');
      if (del) del.closest('.cycle-item').remove();
    });
    // 名称匹配内置推荐：周期两栏为空时自动填推荐值（用户可改），下方小字显示备注
    $('cyRows').addEventListener('input', function (e) {
      var input = e.target.closest('.ci-name');
      if (!input) return;
      var item = input.closest('.cycle-item');
      var rec = S.recommendCycle(v.type, input.value.trim());
      var noteEl = item.querySelector('.ci-note');
      if (!rec) { noteEl.hidden = true; return; }
      var kmEl = item.querySelector('.ci-km'), moEl = item.querySelector('.ci-mo');
      if (kmEl.value === '' && moEl.value === '') {
        kmEl.value = rec.km || '';
        moEl.value = rec.months || '';
      }
      if (rec.note) { noteEl.textContent = rec.note; noteEl.hidden = false; }
      else noteEl.hidden = true;
    });
    $('cySave').addEventListener('click', function () {
      var cycles = {};
      Array.prototype.forEach.call($('cyRows').querySelectorAll('.cycle-row'), function (row) {
        var name = row.querySelector('.ci-name').value.trim().slice(0, 30);
        if (!name || cycles[name]) return;
        var c = {
          km: Math.max(0, Math.round(+row.querySelector('.ci-km').value || 0)),
          months: Math.max(0, Math.round(+row.querySelector('.ci-mo').value || 0))
        };
        var noteEl = row.parentNode.querySelector('.ci-note');
        if (noteEl && !noteEl.hidden && noteEl.textContent) c.note = noteEl.textContent.slice(0, 60);
        cycles[name] = c;
      });
      S.updateVehicle(vid, { cycles: cycles });
      toast('周期已保存');
      closeSheet();
      refresh();
    });
  }
  function cycleRowHtml(name, km, months, note) {
    return '<div class="cycle-item">' +
      '<div class="cycle-row">' +
      '<input class="f-input ci-name" value="' + esc(name) + '" placeholder="如 机油机滤">' +
      '<input class="f-input ci-km" type="number" min="0" value="' + (km || '') + '" placeholder="5000">' +
      '<input class="f-input ci-mo" type="number" min="0" value="' + (months || '') + '" placeholder="6">' +
      '<button class="ci-del">✕</button>' +
      '</div>' +
      '<div class="ci-note"' + (note ? '>' : ' hidden>') + (note ? esc(note) : '') + '</div>' +
      '</div>';
  }

  /* ---------- 从推荐清单批量添加 ----------
   * 按车辆类型列出内置推荐项：默认勾选「尚未添加」的项；
   * 已存在的灰显标「已添加」不可再选；添加所选合并进该车周期。
   */
  function openRecommendSheet(vid) {
    var v = S.vehicle(vid);
    if (!v) return;
    var list = S.DEFAULT_CYCLES[v.type] || [];
    if (!list.length) { toast('该类型暂无推荐清单'); return; }
    var html = list.map(function (row, i) {
      var has = !!v.cycles[row[0]];
      var note = row[3] || '';
      return '<label class="rec-item' + (has ? ' added' : '') + '">' +
        '<input type="checkbox" class="rec-check" data-i="' + i + '"' + (has ? ' disabled' : ' checked') + '>' +
        '<span class="rec-main"><b>' + esc(row[0]) + '</b>' +
        '<span class="rec-cycle">' + cycleText(row[1], row[2]) + '</span>' +
        (note ? '<span class="rec-note">' + esc(note) + '</span>' : '') +
        '</span>' +
        (has ? '<span class="rec-tag">已添加</span>' : '') +
        '</label>';
    }).join('');
    openSheet(
      '<div class="f-title">推荐清单 · ' + esc(v.name) + '</div>' +
      '<div class="f-sub">按' + (S.TYPE_LABEL[v.type] || '车辆') + '常见周期预选，可取消勾选；已添加项目不会重复加</div>' +
      '<div id="recList">' + html + '</div>' +
      '<button class="btn primary block f-submit" id="recAdd">添加所选</button>'
    );
    $('recAdd').addEventListener('click', function () {
      var cycles = {};
      Object.keys(v.cycles).forEach(function (k) { cycles[k] = v.cycles[k]; }); // 已有周期原样保留
      var n = 0;
      Array.prototype.forEach.call($('recList').querySelectorAll('.rec-check'), function (cb) {
        if (!cb.checked || cb.disabled) return;
        var row = list[+cb.getAttribute('data-i')];
        if (!row || cycles[row[0]]) return;
        var c = { km: row[1], months: row[2] };
        if (row[3]) c.note = row[3];
        cycles[row[0]] = c;
        n++;
      });
      if (!n) { toast('未选择要添加的项目'); return; }
      S.updateVehicle(vid, { cycles: cycles });
      toast('已添加 ' + n + ' 项');
      refresh();
      openCycleForm(vid); // 回到周期页可直接看到新项目
    });
  }

  /* ---------- 保养视图 ---------- */
  function filterChipsHtml(cur, withAll) {
    var out = withAll ? ['<button data-v="" class="' + (cur === '' ? 'on' : '') + '">全部</button>'] : [];
    S.data.vehicles.forEach(function (v) {
      out.push('<button data-v="' + v.id + '" class="' + (cur === v.id ? 'on' : '') + '">' + esc(v.name) + '</button>');
    });
    return out.join('');
  }

  function renderService() {
    var wrap = $('svcWrap');
    if (!S.data.vehicles.length && !S.data.service.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">🔧</div>先在「车辆」页添加车辆<br>再记录保养</div>';
      return;
    }
    var recs = S.serviceOf(state.svcFilter);
    var yearSum = 0, yearCnt = 0;
    recs.forEach(function (r) {
      if (r.date.slice(0, 4) === String(YEAR)) { yearSum += r.cost; yearCnt++; }
    });
    // 每辆车合并计算年度花费（不受筛选影响）
    var allYear = 0;
    S.data.service.forEach(function (r) {
      if (r.date.slice(0, 4) === String(YEAR)) allYear += r.cost;
    });
    var html =
      '<div class="filter-chips" id="svcChips">' + filterChipsHtml(state.svcFilter, true) + '</div>' +
      '<div class="sum-line">' +
      '<div class="sum-box"><b>¥' + fmtMoney(allYear) + '</b><span>今年保养总花费</span></div>' +
      '<div class="sum-box"><b>' + yearCnt + '</b><span>' + (state.svcFilter ? '该车今年' : '今年') + '次数</span></div>' +
      '<div class="sum-box"><b>' + S.data.service.length + '</b><span>累计记录</span></div>' +
      '</div>';
    if (!recs.length) {
      html += '<div class="empty-tip"><div class="empty-art">📝</div>还没有保养记录<br>点右下角「+ 记保养」</div>';
    } else {
      html += recs.map(function (r) {
        var items = r.items.map(function (it) { return esc(it.name) + ' ¥' + fmtMoney(it.cost); }).join(' · ');
        var photos = (r.photos || []).map(function (p) { return '<img src="' + p + '" alt="">'; }).join('');
        return '<div class="rec-card" data-id="' + r.id + '">' +
          '<div class="rec-head"><span class="rec-date">' + esc(r.date) + '</span>' +
          '<span class="rec-veh">' + esc(S.vehicleName(r.vehicleId)) + '</span>' +
          '<b class="rec-cost">¥' + fmtMoney(r.cost) + '</b></div>' +
          (items ? '<div class="rec-items">' + items + '</div>' : '') +
          (photos || r.note || r.odo ?
            '<div class="rec-foot"><span>' + (r.odo ? r.odo.toLocaleString() + ' km' : '') + '</span><span class="grow">' + esc(r.note || '') + '</span>' +
            (photos ? '<span class="photo-strip">' + photos + '</span>' : '') + '</div>' : '') +
          '</div>';
      }).join('');
    }
    wrap.innerHTML = html;
  }

  $('svcWrap').addEventListener('click', function (e) {
    var chip = e.target.closest('#svcChips button');
    if (chip) {
      state.svcFilter = chip.getAttribute('data-v');
      renderService();
      return;
    }
    var card = e.target.closest('.rec-card');
    if (card) openServiceDetail(card.getAttribute('data-id'));
  });

  function openServiceDetail(id) {
    var r = null;
    for (var i = 0; i < S.data.service.length; i++) if (S.data.service[i].id === id) { r = S.data.service[i]; break; }
    if (!r) return;
    var items = r.items.map(function (it) {
      return '<div class="d-info-row"><div class="ir-label">' + esc(it.name) + '</div><div class="ir-val">¥' + fmtMoney(it.cost) + '</div></div>';
    }).join('');
    var photos = (r.photos || []).map(function (p) { return '<img src="' + p + '" data-photo="1" alt="">'; }).join('');
    openSheet(
      '<div class="f-title">保养详情</div>' +
      '<div class="f-sub">' + esc(S.vehicleName(r.vehicleId)) + ' · ' + esc(r.date) + (r.odo ? ' · ' + r.odo.toLocaleString() + ' km' : '') + '</div>' +
      '<div class="d-sec-title">项目与费用</div>' +
      (items || '<div class="f-hint">未记录具体项目</div>') +
      '<div class="d-info-row"><div class="ir-label">总费用</div><div class="ir-val" style="color:var(--accent);font-weight:700">¥' + fmtMoney(r.cost) + '</div></div>' +
      (r.note ? '<div class="d-info-row"><div class="ir-label">备注</div><div class="ir-val">' + esc(r.note) + '</div></div>' : '') +
      (photos ? '<div class="d-sec-title">单据照片（点击放大）</div><div class="d-photos">' + photos + '</div>' : '') +
      '<div class="d-acts">' +
      '<button class="btn" id="sdEdit">编辑</button>' +
      '<button class="btn danger" id="sdDel">删除</button>' +
      '</div>'
    );
    $('sheetBody').querySelectorAll('[data-photo]').forEach(function (img) {
      img.addEventListener('click', function () { showPhoto(img.src); });
    });
    $('sdEdit').addEventListener('click', function () { closeSheet(); openServiceForm(id); });
    $('sdDel').addEventListener('click', function () {
      confirmDo('删除记录', '删除这条保养记录？', true, function () {
        S.removeService(id);
        toast('已删除');
        closeSheet();
        refresh();
      });
    });
  }

  /* ---------- 保养表单 ---------- */
  function svcDraft(v) { return v || { items: [], photos: [] }; }
  var svcCur = null;

  function openServiceForm(id, presetVid) {
    var r = null, editing = false;
    for (var i = 0; i < S.data.service.length; i++) if (S.data.service[i].id === id) { r = S.data.service[i]; editing = true; break; }
    var d = svcDraft({
      vehicleId: r ? r.vehicleId : (presetVid || (state.svcFilter || (S.data.vehicles[0] || {}).id || '')),
      date: r ? r.date : S.todayStr(),
      odo: r ? r.odo : (function () { var v = S.vehicle(presetVid || state.svcFilter); return v ? v.odo : ''; })(),
      items: r ? r.items.slice() : [],
      cost: r ? r.cost : null,
      note: r ? r.note : '',
      photos: r ? r.photos.slice() : []
    });
    svcCur = d;
    var vehOpts = S.data.vehicles.map(function (v) {
      return '<option value="' + v.id + '"' + (v.id === d.vehicleId ? ' selected' : '') + '>' + esc(v.name) + '</option>';
    }).join('');
    openSheet(
      '<div class="f-title">' + (editing ? '编辑保养' : '记一笔保养') + '</div>' +
      '<div class="f-sub">项目金额自动汇总，可拍照保存单据</div>' +
      '<div class="f-field"><label>车辆</label><select class="f-select" id="sfVeh">' + vehOpts + '</select></div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label>日期</label><input class="f-input" id="sfDate" type="date" value="' + d.date + '"></div>' +
      '<div class="f-field"><label>里程 (km)</label><input class="f-input" id="sfOdo" type="number" min="0" value="' + (d.odo || '') + '" placeholder="当前表显"></div>' +
      '</div>' +
      '<div class="f-field"><label>保养项目（点选快速添加）</label><div class="item-chips" id="sfChips"></div>' +
      '<div class="custom-item-row">' +
      '<input class="f-input" id="sfCName" placeholder="自定义项目名">' +
      '<input class="f-input short" id="sfCCost" type="number" min="0" placeholder="¥">' +
      '<button class="btn sm" id="sfCAdd">添加</button></div></div>' +
      '<div id="sfItems"></div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label>总费用 (元)</label><input class="f-input" id="sfCost" type="number" min="0" step="0.01" placeholder="自动按项目汇总"></div>' +
      '</div>' +
      '<div class="f-field"><label>单据照片（最多 ' + S.photoMax() + ' 张，已压缩存储）</label>' +
      '<div class="f-photos" id="sfPhotos"></div></div>' +
      '<div class="f-field"><label>备注（店家 / 地点等）</label><textarea class="f-textarea" id="sfNote" maxlength="300">' + esc(d.note) + '</textarea></div>' +
      '<button class="btn primary block f-submit" id="sfSave">保存</button>'
    );
    renderSvcChips();
    renderSvcItems();
    renderSvcPhotos();

    $('sfVeh').addEventListener('change', function () {
      d.vehicleId = this.value;
      renderSvcChips();
    });
    $('sfCAdd').addEventListener('click', function () {
      var name = $('sfCName').value.trim();
      if (!name) { toast('先填项目名'); return; }
      var cost = Math.max(0, +$('sfCCost').value || 0);
      d.items.push({ name: name, cost: cost });
      $('sfCName').value = ''; $('sfCCost').value = '';
      renderSvcChips(); renderSvcItems();
    });
    $('sfCost').addEventListener('input', function () { d.costEdited = true; });
    $('sfSave').addEventListener('click', function () {
      var vid = $('sfVeh').value;
      var date = $('sfDate').value || S.todayStr();
      if (!vid) { toast('请先在「车辆」页添加车辆'); return; }
      var cost = d.costEdited ? Math.max(0, +$('sfCost').value || 0) : sumItems(d.items);
      var patch = {
        vehicleId: vid, date: date,
        odo: Math.max(0, Math.round(+$('sfOdo').value || 0)),
        items: d.items, cost: cost,
        note: $('sfNote').value.trim(), photos: d.photos
      };
      if (editing) { patch.id = r.id; S.updateService(r.id, patch); toast('已保存'); }
      else { S.addService(patch); toast('已记录'); }
      closeSheet();
      refresh();
    });
  }
  function sumItems(items) {
    var s = 0;
    items.forEach(function (it) { s += it.cost || 0; });
    return Math.round(s * 100) / 100;
  }
  function renderSvcChips() {
    var v = S.vehicle(svcCur.vehicleId);
    var names = v ? Object.keys(v.cycles) : [];
    $('sfChips').innerHTML = names.length ? names.map(function (n) {
      var on = svcCur.items.some(function (it) { return it.name === n; });
      return '<button data-n="' + esc(n) + '" class="' + (on ? 'on' : '') + '">' + esc(n) + '</button>';
    }).join('') : '<span style="font-size:12px;color:var(--muted)">该车暂无周期项目，可直接在下方自定义添加</span>';
  }
  // 项目 chips / 明细行 / 照片区都在动态 sheet 里，事件统一委托到静态容器
  var sheetBody = $('sheetBody');
  sheetBody.addEventListener('click', function (e) {
    var chip = e.target.closest('#sfChips button[data-n]');
    if (chip) {
      var n = chip.getAttribute('data-n');
      var idx = -1;
      svcCur.items.forEach(function (it, i) { if (it.name === n) idx = i; });
      if (idx >= 0) svcCur.items.splice(idx, 1);
      else svcCur.items.push({ name: n, cost: 0 });
      renderSvcChips(); renderSvcItems();
      return;
    }
    var del = e.target.closest('#sfItems [data-del]');
    if (del) {
      svcCur.items.splice(+del.getAttribute('data-del'), 1);
      renderSvcItems();
      return;
    }
    var pdel = e.target.closest('.f-photo-del');
    if (pdel) {
      svcCur.photos.splice(+pdel.getAttribute('data-i'), 1);
      renderSvcPhotos();
      return;
    }
    if (e.target.closest('#sfAddPhoto')) $('svcPhotoInput').click();
  });
  sheetBody.addEventListener('input', function (e) {
    var t = e.target;
    if (!t.closest('#sfItems')) return;
    var i = +t.getAttribute('data-i');
    if (isNaN(i) || !svcCur || !svcCur.items[i]) return;
    if (t.getAttribute('data-f') === 'name') svcCur.items[i].name = t.value.trim().slice(0, 30);
    if (t.getAttribute('data-f') === 'cost') {
      svcCur.items[i].cost = Math.max(0, +t.value || 0);
      if (!svcCur.costEdited) $('sfCost').value = sumItems(svcCur.items) || '';
    }
  });

  function renderSvcItems() {
    $('sfItems').innerHTML = svcCur.items.map(function (it, i) {
      return '<div class="cycle-row">' +
        '<input class="f-input" style="flex:1.4" value="' + esc(it.name) + '" data-f="name" data-i="' + i + '" maxlength="30">' +
        '<input class="f-input" style="flex:1" type="number" min="0" step="0.01" value="' + (it.cost || '') + '" data-f="cost" data-i="' + i + '" placeholder="¥">' +
        '<button class="ci-del" data-del="' + i + '">✕</button></div>';
    }).join('');
    if (!svcCur.costEdited) $('sfCost').value = sumItems(svcCur.items) || '';
  }

  function renderSvcPhotos() {
    var max = S.photoMax();
    var html = svcCur.photos.map(function (p, i) {
      return '<div class="f-photo-slot"><img src="' + p + '"><button class="f-photo-del" data-i="' + i + '">✕</button></div>';
    }).join('');
    if (svcCur.photos.length < max) {
      html += '<div class="f-photo-slot" id="sfAddPhoto"><span class="slot-add">📷</span></div>';
    }
    $('sfPhotos').innerHTML = html;
  }

  /* 照片文件选择（保养表单；输入框为页面静态隐藏元素） */
  $('svcPhotoInput').addEventListener('change', function () {
    var file = this.files[0];
    this.value = '';
    if (!file || !svcCur) return;
    if (svcCur.photos.length >= S.photoMax()) { toast('最多 ' + S.photoMax() + ' 张'); return; }
    compressPhoto(file, function (dataURL) {
      svcCur.photos.push(dataURL);
      renderSvcPhotos();
    });
  });

  /* ---------- 加油视图 ---------- */
  function consumptionMap(filterVid) {
    var map = {};
    if (filterVid) { map = S.consumption(filterVid); }
    else {
      S.data.vehicles.forEach(function (v) {
        var m = S.consumption(v.id);
        Object.keys(m).forEach(function (k) { map[k] = m[k]; });
      });
    }
    return map;
  }

  function renderFuel() {
    var wrap = $('fuelWrap');
    if (!S.data.vehicles.length && !S.data.fuel.length) {
      wrap.innerHTML = '<div class="empty-tip"><div class="empty-art">⛽</div>先在「车辆」页添加车辆<br>再记录加油 / 充电</div>';
      return;
    }
    var recs = S.fuelOf(state.fuelFilter);
    var allYear = 0;
    S.data.fuel.forEach(function (r) { if (r.date.slice(0, 4) === String(YEAR)) allYear += r.total; });
    var yearCnt = 0;
    recs.forEach(function (r) { if (r.date.slice(0, 4) === String(YEAR)) yearCnt++; });
    var cmap = consumptionMap(state.fuelFilter);
    var html =
      '<div class="filter-chips" id="fuelChips">' + filterChipsHtml(state.fuelFilter, true) + '</div>' +
      '<div class="sum-line">' +
      '<div class="sum-box"><b>¥' + fmtMoney(allYear) + '</b><span>今年油/电总花费</span></div>' +
      '<div class="sum-box"><b>' + yearCnt + '</b><span>' + (state.fuelFilter ? '该车今年' : '今年') + '次数</span></div>' +
      '<div class="sum-box"><b>' + S.data.fuel.length + '</b><span>累计记录</span></div>' +
      '</div>' +
      lineChartHtml(state.fuelFilter, cmap);
    if (!recs.length) {
      html += '<div class="empty-tip"><div class="empty-art">🧾</div>还没有加油记录<br>点右下角「+ 记加油」</div>';
    } else {
      html += recs.map(function (r) {
        var c = cmap[r.id];
        var v = S.vehicle(r.vehicleId);
        var isEv = v && v.type === 'ev';
        var unit = isEv ? '度' : '升';
        var up = fmtUnitPrice(r.volume, r.paid); // 旧数据 volume/paid 缺失 → 0，按 — 显示
        return '<div class="rec-card" data-id="' + r.id + '">' +
          '<div class="rec-head"><span class="rec-date">' + esc(r.date) + '</span>' +
          '<span class="rec-veh">' + esc(S.vehicleName(r.vehicleId)) + '</span>' +
          '<b class="rec-cost">' + (r.paid > 0 ? '¥' + fmtMoney(r.paid) : '—') + '</b></div>' +
          '<div class="rec-items">' + (r.volume > 0 ? r.volume + ' ' + unit : '—') +
          (up > 0 ? ' × ' + up + ' 元/' + unit : '') +
          ' · ' + r.odo.toLocaleString() + ' km</div>' +
          '<div class="rec-foot"><span>' + (r.full ? '加满/充满' : '未加满') + '</span><span class="grow"></span>' +
          (c && c.cons > 0 ? '<span class="rec-cons">' + c.cons + ' ' + (isEv ? 'kWh' : 'L') + '/100km · ¥' + c.costKm + '/km</span>' : '') +
          '</div></div>';
      }).join('');
    }
    wrap.innerHTML = html;
  }

  /* ---------- 油耗 / 单价 SVG 折线图（纯手写 SVG，无图表库） ----------
   * X 轴 = 加油序号（底部标日期），油耗线按左侧刻度归一化（橙）、
   * 单价线按右侧刻度归一化（蓝），各画 polyline + 数据点圆点，
   * 最新值在末端标注；有效记录不足 2 条时显示提示。
   */
  function lineChartHtml(filterVid, cmap) {
    if (!filterVid) return '';
    var v = S.vehicle(filterVid);
    if (!v) return '';
    var isEv = v.type === 'ev';
    var fullWord = isEv ? '充满' : '加满';
    var recs = S.fuelOf(filterVid).filter(function (r) {
      return cmap[r.id] && cmap[r.id].cons > 0;
    }).slice(0, 10);
    if (recs.length < 2) {
      return '<div class="trend-card"><div class="trend-title">' + (isEv ? '充电' : '加油') + '油耗 / 单价走势</div>' +
        '<div class="chart-empty">' + (recs.length
          ? '已有 1 次有效记录：再「' + fullWord + '」一次即可生成折线图'
          : '暂无数据：相邻两次「' + fullWord + '」之间才能算出' + (isEv ? '电耗' : '油耗')) + '</div></div>';
    }
    recs = recs.reverse(); // 旧 → 新，最新一次在最右
    var n = recs.length;
    var consArr = recs.map(function (r) { return cmap[r.id].cons; });
    // 单价口径与列表一致：paid/volume 自动算；旧数据无 paid/volume 时回退手填价补点
    var priceArr = recs.map(function (r) { return fmtUnitPrice(r.volume, r.paid) || r.price || 0; });
    var hasPrice = priceArr.some(function (x) { return x > 0; });

    // ---- 布局：viewBox 320x168，随容器宽自适应 ----
    var W = 320, H = 168;
    var x0 = 34, x1 = 288, yTop = 16, yBot = 124, yDate = 142;
    function xPos(i) { return x0 + (x1 - x0) * i / (n - 1); }
    function rangeOf(arr) {
      var min = Math.min.apply(null, arr), max = Math.max.apply(null, arr);
      return max === min ? [min - 1, max + 1] : [min, max];
    }
    function ticksOf(min, max) {
      var out = [];
      for (var k = 0; k < 4; k++) out.push(max - (max - min) * k / 3);
      return out;
    }
    function yPos(val, min, max) { // Y 轴归一化到绘图区
      if (max === min) return (yTop + yBot) / 2;
      return yBot - (val - min) / (max - min) * (yBot - yTop);
    }
    var consR = rangeOf(consArr), consTicks = ticksOf(consR[0], consR[1]);
    var priceR = rangeOf(priceArr), priceTicks = hasPrice ? ticksOf(priceR[0], priceR[1]) : null;
    function polyPoints(arr, min, max) {
      var pts = [];
      for (var i = 0; i < n; i++) pts.push(xPos(i).toFixed(1) + ',' + yPos(arr[i], min, max).toFixed(1));
      return pts.join(' ');
    }
    function dots(arr, min, max, color) {
      var out = '';
      for (var i = 0; i < n; i++) {
        out += '<circle cx="' + xPos(i).toFixed(1) + '" cy="' + yPos(arr[i], min, max).toFixed(1) +
          '" r="2.6" fill="' + color + '" stroke="var(--surface)" stroke-width="1"/>';
      }
      return out;
    }
    // X 轴日期标注：点多时隔一个标一个，末位（最新）必标
    var dateIdx = {};
    var i;
    for (i = 0; i < n; i++) if (n <= 6 || i % 2 === 0) dateIdx[i] = 1;
    if (n > 6 && n % 2 === 0) { delete dateIdx[n - 2]; dateIdx[n - 1] = 1; }

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="油耗与单价折线图">';
    // 水平网格 + 左（油耗）右（单价）刻度
    for (i = 0; i < 4; i++) {
      var gy = yTop + (yBot - yTop) * i / 3;
      if (i === 1 || i === 2) svg += '<line x1="' + x0 + '" y1="' + gy + '" x2="' + x1 + '" y2="' + gy + '" stroke="var(--line)" stroke-dasharray="3 3"/>';
      svg += '<text x="' + (x0 - 5) + '" y="' + (gy + 3) + '" text-anchor="end" font-size="9" fill="var(--accent)" opacity=".9">' + consTicks[i].toFixed(1) + '</text>';
      if (hasPrice) svg += '<text x="' + (x1 + 5) + '" y="' + (gy + 3) + '" text-anchor="start" font-size="9" fill="var(--primary)" opacity=".9">' + priceTicks[i].toFixed(2) + '</text>';
    }
    // 轴线与日期
    svg += '<line x1="' + x0 + '" y1="' + yTop + '" x2="' + x0 + '" y2="' + yBot + '" stroke="var(--line)"/>';
    svg += '<line x1="' + x0 + '" y1="' + yBot + '" x2="' + x1 + '" y2="' + yBot + '" stroke="var(--muted)" stroke-width="1"/>';
    for (i in dateIdx) {
      svg += '<text x="' + xPos(+i).toFixed(1) + '" y="' + yDate + '" text-anchor="middle" font-size="9" fill="var(--muted)">' + fmtDate(recs[i].date) + '</text>';
    }
    // 单价线（蓝，先画让油耗线在上层）
    if (hasPrice) {
      svg += '<polyline points="' + polyPoints(priceArr, priceR[0], priceR[1]) +
        '" fill="none" stroke="var(--primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
        dots(priceArr, priceR[0], priceR[1], 'var(--primary)');
    }
    // 油耗线（橙）
    svg += '<polyline points="' + polyPoints(consArr, consR[0], consR[1]) +
      '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      dots(consArr, consR[0], consR[1], 'var(--accent)');
    // 最新值标注（两标注过近时上下错开）
    var lblConsY = yPos(consArr[n - 1], consR[0], consR[1]) - 8;
    var lblPriceY = null;
    if (hasPrice) {
      lblPriceY = yPos(priceArr[n - 1], priceR[0], priceR[1]) - 8;
      if (Math.abs(lblConsY - lblPriceY) < 13) lblPriceY = Math.max(yPos(priceArr[n - 1], priceR[0], priceR[1]) + 16, yTop + 10);
    }
    svg += '<text x="' + (x1 - 5) + '" y="' + lblConsY.toFixed(1) + '" text-anchor="end" font-size="10" font-weight="700" fill="var(--accent)">' + consArr[n - 1].toFixed(1) + '</text>';
    if (hasPrice) svg += '<text x="' + (x1 - 5) + '" y="' + lblPriceY.toFixed(1) + '" text-anchor="end" font-size="10" font-weight="700" fill="var(--primary)">' + priceArr[n - 1].toFixed(2) + '</text>';
    svg += '</svg>';

    return '<div class="trend-card"><div class="trend-title">近 ' + n + ' 次' + (isEv ? '充电' : '加油') + '油耗 / 单价走势（满箱/满电法）</div>' +
      '<div class="chart-box">' + svg + '</div>' +
      '<div class="chart-legend">' +
      '<span class="cl-item cl-cons">' + (isEv ? '电耗 kWh/100km' : '油耗 L/100km') + '</span>' +
      '<span class="cl-item cl-price' + (hasPrice ? '' : ' cl-off') + '">' + (isEv ? '电价 元/度' : '油价 元/升') + (hasPrice ? '' : ' · 暂无') + '</span>' +
      '</div></div>';
  }

  $('fuelWrap').addEventListener('click', function (e) {
    var chip = e.target.closest('#fuelChips button');
    if (chip) {
      state.fuelFilter = chip.getAttribute('data-v');
      renderFuel();
      return;
    }
    var card = e.target.closest('.rec-card');
    if (card) openFuelDetail(card.getAttribute('data-id'));
  });

  function openFuelDetail(id) {
    var r = null;
    for (var i = 0; i < S.data.fuel.length; i++) if (S.data.fuel[i].id === id) { r = S.data.fuel[i]; break; }
    if (!r) return;
    var v = S.vehicle(r.vehicleId);
    var cmap = S.consumption(r.vehicleId);
    var c = cmap[r.id];
    var isEv = v && v.type === 'ev';
    var unit = isEv ? '度(kWh)' : '升(L)';
    var up = fmtUnitPrice(r.volume, r.paid);
    openSheet(
      '<div class="f-title">' + (isEv ? '充电详情' : '加油详情') + '</div>' +
      '<div class="f-sub">' + esc(S.vehicleName(r.vehicleId)) + ' · ' + esc(r.date) + '</div>' +
      '<div class="d-info-row"><div class="ir-label">表显里程</div><div class="ir-val">' + r.odo.toLocaleString() + ' km</div></div>' +
      '<div class="d-info-row"><div class="ir-label">' + (isEv ? '充电量' : '加油量') + '</div><div class="ir-val">' + (r.volume > 0 ? r.volume + ' ' + unit : '—') + '</div></div>' +
      '<div class="d-info-row"><div class="ir-label">' + (isEv ? '电价' : '油价') + '</div><div class="ir-val">' + (up > 0 ? '¥' + up + '/' + (isEv ? '度' : '升') : '—') + '</div></div>' +
      '<div class="d-info-row"><div class="ir-label">实付金额</div><div class="ir-val" style="color:var(--accent);font-weight:700">' + (r.paid > 0 ? '¥' + fmtMoney(r.paid) : '—') + '</div></div>' +
      '<div class="d-info-row"><div class="ir-label">是否加满</div><div class="ir-val">' + (r.full ? '是' : '否') + '</div></div>' +
      (c && c.cons > 0 ? '<div class="d-info-row"><div class="ir-label">本次消耗</div><div class="ir-val">' + c.cons + ' ' + (isEv ? 'kWh' : 'L') + '/100km · ¥' + c.costKm + '/km</div></div>' : '') +
      '<div class="d-acts">' +
      '<button class="btn" id="fdEdit">编辑</button>' +
      '<button class="btn danger" id="fdDel">删除</button>' +
      '</div>'
    );
    $('fdEdit').addEventListener('click', function () { closeSheet(); openFuelForm(id); });
    $('fdDel').addEventListener('click', function () {
      confirmDo('删除记录', '删除这条' + (v && v.type === 'ev' ? '充电' : '加油') + '记录？', true, function () {
        S.removeFuel(id);
        toast('已删除');
        closeSheet();
        refresh();
      });
    });
  }

  /* ---------- 加油表单 ---------- */
  function openFuelForm(id, presetVid) {
    var r = null, editing = false;
    for (var i = 0; i < S.data.fuel.length; i++) if (S.data.fuel[i].id === id) { r = S.data.fuel[i]; editing = true; break; }
    var vid = r ? r.vehicleId : (presetVid || state.fuelFilter || (S.data.vehicles[0] || {}).id || '');
    var v0 = S.vehicle(vid);
    var isEv0 = v0 && v0.type === 'ev';
    // 编辑旧记录（无 volume/paid）时用 liters/total 预填，保存即迁移到新字段
    var d = {
      vehicleId: vid,
      date: r ? r.date : S.todayStr(),
      odo: r ? r.odo : (v0 ? v0.odo : ''),
      volume: r ? (r.volume || r.liters || '') : '',
      paid: r ? (r.paid || r.total || '') : '',
      full: r ? r.full : true
    };
    var vehOpts = S.data.vehicles.map(function (v) {
      return '<option value="' + v.id + '"' + (v.id === d.vehicleId ? ' selected' : '') + '>' + esc(v.name) + '</option>';
    }).join('');
    openSheet(
      '<div class="f-title">' + (editing ? '编辑记录' : '记一笔加油 / 充电') + '</div>' +
      '<div class="f-sub">单价 = 实付金额 ÷ 加油量，自动算出，无需手填</div>' +
      '<div class="f-field"><label>车辆</label><select class="f-select" id="ffVeh">' + vehOpts + '</select></div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label>日期</label><input class="f-input" id="ffDate" type="date" value="' + d.date + '"></div>' +
      '<div class="f-field"><label>表显里程 (km)</label><input class="f-input" id="ffOdo" type="number" min="0" value="' + (d.odo || '') + '"></div>' +
      '</div>' +
      '<div class="f-row">' +
      '<div class="f-field"><label><span id="ffVolLabel">' + (isEv0 ? '充电量 (度)' : '加油量 (升)') + '</span></label><input class="f-input" id="ffVolume" type="number" min="0" step="0.01" value="' + (d.volume || '') + '" placeholder="如 45.6"></div>' +
      '<div class="f-field"><label>实付金额 (元)</label><input class="f-input" id="ffPaid" type="number" min="0" step="0.01" value="' + (d.paid || '') + '" placeholder="如 300"></div>' +
      '</div>' +
      '<div class="f-price-auto" id="ffPriceAuto"></div>' +
      '<div class="f-switch-row"><span class="fs-label" id="ffFullLabel">' + (isEv0 ? '已充满' : '已加满') + '</span><div class="f-switch' + (d.full ? ' on' : '') + '" id="ffFull"></div></div>' +
      '<div class="f-hint">「加满」用于计算油耗：相邻两次加满之间的加油量 ÷ 里程差 × 100。</div>' +
      '<button class="btn primary block f-submit" id="ffSave">保存</button>'
    );
    function curIsEv() {
      var v = S.vehicle($('ffVeh').value);
      return !!(v && v.type === 'ev');
    }
    function recalcUnit() {
      var vol = +$('ffVolume').value || 0, pd = +$('ffPaid').value || 0;
      if (vol > 0 && pd > 0) {
        $('ffPriceAuto').textContent = '单价 ≈ ' + fmtUnitPrice(vol, pd) + ' 元/' + (curIsEv() ? '度' : '升');
      } else {
        $('ffPriceAuto').textContent = '单价：加油量与实付金额都填写后自动算出';
      }
    }
    $('ffVolume').addEventListener('input', recalcUnit);
    $('ffPaid').addEventListener('input', recalcUnit);
    $('ffFull').addEventListener('click', function () {
      d.full = !d.full;
      this.classList.toggle('on', d.full);
    });
    $('ffVeh').addEventListener('change', function () {
      var ev = curIsEv();
      $('ffVolLabel').textContent = ev ? '充电量 (度)' : '加油量 (升)';
      $('ffFullLabel').textContent = ev ? '已充满' : '已加满';
      recalcUnit();
    });
    $('ffSave').addEventListener('click', function () {
      var vId = $('ffVeh').value;
      if (!vId) { toast('请先在「车辆」页添加车辆'); return; }
      var volume = Math.max(0, Math.round((+$('ffVolume').value || 0) * 100) / 100);
      var paid = Math.max(0, Math.round((+$('ffPaid').value || 0) * 100) / 100);
      if (!volume && !paid) { toast('请填写加油量或实付金额'); return; }
      var patch = {
        vehicleId: vId, date: $('ffDate').value || S.todayStr(),
        odo: Math.max(0, Math.round(+$('ffOdo').value || 0)),
        volume: volume, paid: paid,
        // liters/total/price 与新字段同步写：满箱法油耗、年花费统计与旧版本数据兼容
        liters: volume, total: paid, price: fmtUnitPrice(volume, paid),
        full: d.full
      };
      if (editing) { S.updateFuel(r.id, patch); toast('已保存'); }
      else { S.addFuel(patch); toast('已记录'); }
      closeSheet();
      refresh();
    });
    recalcUnit();
  }

  /* ---------- 照片放大 ---------- */
  function showPhoto(src) { $('photoBig').src = src; $('photoMask').classList.add('show'); }
  $('photoMask').addEventListener('click', function () { this.classList.remove('show'); });

  /* ---------- 我的 ---------- */
  function syncStatusText() {
    if (hosted) {
      var server = window.XJ.getServer();
      return server ? ('数据由「小家庭」统一管理 · ' + server) : '数据由「小家庭」统一管理（配置服务器后自动同步）';
    }
    return '独立运行 · 数据仅保存在本设备浏览器';
  }
  function renderMe() {
    $('meWrap').innerHTML =
      '<div class="me-card">' +
      '<div class="mc-head">数据同步</div>' +
      '<div class="me-item"><span class="mi-icon">🔄</span><div class="mi-main">同步状态<div class="mi-sub">' + esc(syncStatusText()) + '</div></div></div>' +
      '<div class="me-item"><span class="mi-icon">☁️</span><div class="mi-main">多端共享<div class="mi-sub">' + (hosted ? '数据统一保存在小家庭的数据服务，手机与电脑自动同步' : '在「小家庭」中添加本模块后，数据可在手机与电脑间同步') + '</div></div></div>' +
      (hosted ? '<div class="me-item" id="opHome"><span class="mi-icon">🏠</span><div class="mi-main">返回小家庭<div class="mi-sub">回到小家庭主屏幕</div></div><span class="mi-arrow">›</span></div>' : '') +
      '</div>' +
      '<div class="me-card">' +
      '<div class="mc-head">数据管理</div>' +
      '<div class="me-item" id="opExport"><span class="mi-icon">📤</span><div class="mi-main">导出备份<div class="mi-sub">JSON 全量备份（含照片）</div></div><span class="mi-arrow">›</span></div>' +
      '<div class="me-item" id="opImport"><span class="mi-icon">📥</span><div class="mi-main">导入恢复<div class="mi-sub">从备份 JSON 文件恢复</div></div><span class="mi-arrow">›</span></div>' +
      '<div class="me-item danger" id="opClear"><span class="mi-icon">🗑</span><div class="mi-main">清空数据<div class="mi-sub">删除全部车辆与记录，谨慎操作</div></div><span class="mi-arrow">›</span></div>' +
      '</div>' +
      '<div class="me-card"><div class="me-about">爱车保养 v' + VERSION + '<br>小家庭 · 车辆保养与加油记录模块<br>照片已压缩存储，云端同步仅推结构化数据</div></div>';
    var el;
    if ((el = $('opHome'))) el.addEventListener('click', function () { location.href = '../../index.html'; });
    $('opExport').addEventListener('click', exportBackup);
    $('opImport').addEventListener('click', function () { $('importInput').click(); });
    $('opClear').addEventListener('click', function () {
      confirmDo('清空数据', '将删除全部车辆、保养与加油记录，且同步到其他设备。确定？', true, function () {
        S.clearAll();
        toast('已清空');
        refresh();
      });
    });
  }

  function exportBackup() {
    var name = 'car-care_' + S.todayStr().replace(/-/g, '') + '_v' + VERSION + '.json';
    var json = S.exportJSON();
    if (window.AndroidBridge && window.AndroidBridge.saveBackup) {
      try {
        window.AndroidBridge.saveBackup(json, name);
        toast('已保存到 bak 目录：' + name);
        return;
      } catch (e) { /* 回退浏览器下载 */ }
    }
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('已下载备份文件');
  }
  $('importInput').addEventListener('change', function () {
    var file = this.files[0];
    this.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        S.importJSON(reader.result);
        toast('导入成功');
        refresh();
      } catch (e) {
        toast('导入失败：' + (e && e.message ? e.message : '文件格式不正确'));
      }
    };
    reader.readAsText(file);
  });

  /* ---------- 标签页切换 ---------- */
  var TABS = ['vehicles', 'service', 'fuel', 'me'];
  var FAB_TEXT = { vehicles: '＋ 新车', service: '＋ 记保养', fuel: '＋ 记加油', me: '' };
  function switchTab(tab) {
    state.tab = tab;
    TABS.forEach(function (t) {
      var view = $('view-' + t);
      var btn = $('tab-' + t);
      if (!view || !btn) return;
      view.classList.toggle('active', t === tab);
      btn.classList.toggle('on', t === tab);
    });
    var fab = $('fab'); // 浮动按钮随标签页变文案；「我的」页无新增操作，隐藏
    fab.textContent = FAB_TEXT[tab];
    fab.style.display = tab === 'me' ? 'none' : '';
    refresh();
  }
  TABS.forEach(function (t) {
    var btn = $('tab-' + t);
    if (btn) btn.addEventListener('click', function () { switchTab(t); });
  });

  /* ---------- 浮动按钮 ---------- */
  $('fab').addEventListener('click', function () {
    if (state.tab === 'vehicles') openVehicleForm(null);
    else if (state.tab === 'service') openServiceForm(null);
    else if (state.tab === 'fuel') openFuelForm(null);
  });

  /* ---------- 弹层关闭 ---------- */
  $('sheetMask').addEventListener('click', function (e) {
    if (e.target === this || e.target.closest('[data-close]')) closeSheet();
  });
  $('modalCancel').addEventListener('click', closeModal);
  $('modalOk').addEventListener('click', function () {
    var cb = modalCb;
    closeModal();
    if (cb) cb();
  });
  $('btnHome').addEventListener('click', function () { location.href = '../../index.html'; });

  /* ---------- 总刷新 ---------- */
  function refresh() {
    renderHeader();
    if (state.tab === 'vehicles') renderVehicles();
    else if (state.tab === 'service') renderService();
    else if (state.tab === 'fuel') renderFuel();
    else renderMe();
  }
  S.onChange = refresh;

  /* ---------- 启动 ---------- */
  function boot() {
    $('dataVer').textContent = 'v' + VERSION;
    if (window.XJSync) window.XJSync.init();
    // 只有一辆车时默认选中该车：加油页统计与折线图按车渲染，直接可见
    if (S.data.vehicles.length === 1) state.fuelFilter = S.data.vehicles[0].id;
    switchTab('vehicles');
  }
  boot();
})();
