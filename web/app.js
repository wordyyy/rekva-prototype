// РеКва, прототип основного сценария (команда 102).
// Всё хранится в localStorage, сервера нет. Логика правил описана в mvp/README.md.

(function () {
  "use strict";

  const STORAGE_KEY = "rekva_state_v1";
  const PARAMS = new URLSearchParams(location.search);
  const AB = PARAMS.get("ab");
  // режим «два экрана»: каждое окно закреплено за своей ролью и встроено без панели прототипа
  const EMBED = PARAMS.get("embed") === "1";
  const ROLE_FIXED = EMBED && ["customer", "brigade"].includes(PARAMS.get("role")) ? PARAMS.get("role") : null;
  if (EMBED) document.body.classList.add("embed");
  const showPaymentBreakdown = AB === "breakdown"; // вариант B: состав платежа строкой у кнопки
  const showPaymentList = AB === "list";           // вариант C: список согласованных правок у кнопки
  const TEMPLATES = window.REKVA_BLOCK_TEMPLATES;
  const VARIANTS = window.REKVA_VARIANTS || [];

  const STATUS = {
    planned: { label: "Не начат · окно правок", cls: "" },
    work: { label: "В работе", cls: "warn" },
    review: { label: "На приёмке", cls: "warn" },
    returned: { label: "Возвращён на доработку", cls: "bad" },
    topay: { label: "Принят · к оплате", cls: "ok" },
    paid: { label: "Оплачен", cls: "ok" }
  };

  const CHANGE_STATUS = {
    pending: { label: "Ждёт подтверждения", cls: "warn" },
    confirmed: { label: "Подтверждено", cls: "ok" },
    rejected: { label: "Отклонено", cls: "bad" },
    withdrawn: { label: "Отозвано", cls: "" },
    replaced: { label: "Заменено новой карточкой", cls: "" }
  };

  const ROOMS = ["Комната", "Кухня", "Санузел", "Коридор", "Балкон"];
  const STYLES = ["Современный минимализм", "Скандинавский", "Классический", "Лофт", "Пока не выбран — нужны варианты"];
  const PRIORITIES = ["Уложиться в бюджет", "Успеть к сроку заезда", "Качество материалов"];

  // ---------- состояние ----------

  let storedRaw = null;
  let state = load();
  let ui = freshUi();

  function freshUi() {
    return { tab: "status", newObject: false, editQuestionnaire: false, blockId: null, draftChange: null, guide: null, generating: false, test: null, open: {} };
  }

  function freshState() {
    const demo = clone(window.REKVA_DEMO);
    return { role: "customer", current: demo.id, order: [demo.id], objects: { [demo.id]: demo }, seq: 1 };
  }

  function load() {
    try {
      storedRaw = localStorage.getItem(STORAGE_KEY);
      if (storedRaw) return upgrade(JSON.parse(storedRaw));
    } catch (e) { /* повреждённое состояние — начинаем с демо */ }
    return freshState();
  }

  // состояние могла сохранить прежняя версия прототипа: дополняем поля, которых тогда не было
  function upgrade(s) {
    if (!s || !s.objects || !s.objects[s.current] || !Array.isArray(s.order)) return freshState();
    Object.keys(s.objects).forEach((id) => {
      const o = s.objects[id];
      if (o.isDemo && o.approved) {
        if (!o.sub) o.sub = clone(window.REKVA_DEMO.sub);
        if (!o.startDate) o.startDate = window.REKVA_DEMO.startDate;
      }
      if (o.approved && !o.startDate) {
        const ap = (o.log || []).find((l) => l.text.indexOf("Смета по блокам утверждена") === 0);
        if (ap) o.startDate = ap.ts.slice(0, 10);
      }
    });
    return s;
  }

  class SaveError extends Error {}

  const CONFLICT_MESSAGE = "Данные обновились на другом экране. Проверьте их и повторите действие.";

  function readStoredRaw() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      throw new SaveError("Хранилище браузера недоступно. Действие не сохранено.");
    }
  }

  function save() {
    if (readStoredRaw() !== storedRaw) throw new SaveError(CONFLICT_MESSAGE);
    const raw = JSON.stringify(state);
    try {
      localStorage.setItem(STORAGE_KEY, raw);
    } catch (e) {
      throw new SaveError(e.name === "QuotaExceededError"
        ? "В браузере не хватает места. Действие не сохранено."
        : "Хранилище браузера недоступно. Действие не сохранено.");
    }
    storedRaw = raw;
  }

  // Запись и проверка версии выполняются вместе. В split оба экрана используют один ключ.
  function withStateWrite(action, recheck = false) {
    const versionAtClick = storedRaw;
    const run = () => {
      let beforeUi = { ...ui };
      let objectId = state.current;
      try {
        const latest = readStoredRaw();
        if (latest !== storedRaw) syncFromStorage(false);
        if (!recheck && latest !== versionAtClick) { toast(CONFLICT_MESSAGE); return; }
        beforeUi = { ...ui };
        objectId = state.current;
        action();
      } catch (error) {
        if (!(error instanceof SaveError)) throw error;
        ui = beforeUi;
        syncFromStorage(false, objectId);
        toast(error.message);
      }
    };
    return navigator.locks && location.protocol !== "file:" ? navigator.locks.request(STORAGE_KEY, run) : run();
  }

  // ---------- помощники ----------

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function obj() { return state.objects[state.current]; }
  function role() { return ROLE_FIXED || state.role; }
  function other(r) { return r === "customer" ? "brigade" : "customer"; }
  function roleName(r) { return r === "customer" ? "Заказчик" : "Бригадир"; }
  function nowIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
  }
  function fmtDate(iso) {
    if (!iso) return "";
    const [d, t] = iso.split("T");
    const [y, m, dd] = d.split("-");
    return t ? `${dd}.${m}.${y} ${t.slice(0, 5)}` : `${dd}.${m}.${y}`;
  }
  function addDays(isoDate, n) {
    const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
    const dt = new Date(y, m - 1, d + n);
    const p = (x) => String(x).padStart(2, "0");
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  }
  function daysBetween(a, b) {
    const f = (x) => { const [y, m, d] = x.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d); };
    return Math.round((f(b) - f(a)) / 86400000);
  }
  function money(n) {
    const v = sumMoney([n]);
    return v.toLocaleString("ru-RU", {
      minimumFractionDigits: Number.isInteger(v) ? 0 : 2,
      maximumFractionDigits: 2
    }) + " ₽";
  }
  function sumMoney(values) {
    return values.reduce((sum, value) => sum + Math.round((Number(value) || 0) * 100), 0) / 100;
  }
  function signedMoney(n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + money(Math.abs(n)); }
  function signedDays(n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n) + " дн."; }
  function pct(a, b) { return b ? Math.round((a / b) * 100) + "%" : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function badge(map, key) { const s = map[key]; return `<span class="badge ${s.cls}">${s.label}</span>`; }
  function addLog(o, text, asRole) { o.log.push({ ts: nowIso(), role: asRole || role(), text }); }
  // действие завершилось позже клика (диалог, таймер, чтение файла): за это время второе окно могло прислать новое состояние,
  // поэтому объект, блок и карточку берём заново по номерам
  function liveObj(oid) { return state.objects[oid] || null; }
  function liveBlock(oid, bid) { const o = liveObj(oid); return o ? block(o, bid) || null : null; }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => false);
    return Promise.resolve(false);
  }
  function block(o, id) { return o.blocks.find((b) => b.id === Number(id)); }

  function toast(text) {
    const t = document.getElementById("toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 3500);
  }

  // ---------- диалоги вместо стандартных окон браузера ----------

  function openModal(html) {
    const m = document.getElementById("modal");
    m.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true">${html}</div>`;
    m.hidden = false;
    return m;
  }
  function closeModal() {
    const m = document.getElementById("modal");
    m.hidden = true; m.innerHTML = "";
  }
  function askConfirm(title, text, okLabel, calm) {
    return new Promise((resolve) => {
      const m = openModal(`<h3>${title}</h3><p>${text}</p>
        <div class="row end"><button class="ghost" data-m="no">Отмена</button><button class="primary ${calm ? "" : "danger"}" data-m="yes">${okLabel}</button></div>`);
      m.querySelector("[data-m=no]").onclick = () => { closeModal(); resolve(false); };
      m.querySelector("[data-m=yes]").onclick = () => { closeModal(); resolve(true); };
    });
  }
  function askText(title, placeholder, okLabel, emptyHint, allowEmpty) {
    return new Promise((resolve) => {
      const m = openModal(`<h3>${title}</h3>
        <textarea id="modalText" placeholder="${esc(placeholder)}"></textarea>
        <div class="row end"><button class="ghost" data-m="no">Отмена</button><button class="primary" data-m="yes">${okLabel}</button></div>`);
      const ta = m.querySelector("#modalText");
      ta.focus();
      m.querySelector("[data-m=no]").onclick = () => { closeModal(); resolve(null); };
      m.querySelector("[data-m=yes]").onclick = () => {
        const v = ta.value.trim();
        if (!v && !allowEmpty) { toast(emptyHint); ta.focus(); return; }
        closeModal(); resolve(v);
      };
    });
  }

  // ---------- расчёты ----------

  function countedChanges(o, blockId) {
    // в смету входят только подтверждённые карточки, заменённые не считаем
    return o.changes.filter((c) => c.status === "confirmed" && (blockId == null || c.blockId === blockId));
  }
  function blockChangeSum(o, b) { return sumMoney(countedChanges(o, b.id).map((c) => c.price)); }
  function blockDelay(o, b) { return countedChanges(o, b.id).reduce((s, c) => s + c.delay, 0); }
  function blockTotal(o, b) { return sumMoney([b.plan, blockChangeSum(o, b)]); }
  function changeLimitError(o, b, price, delay, old) {
    const total = blockTotal(o, b);
    const days = b.days + blockDelay(o, b);
    if (sumMoney([total, old ? -old.price : 0, price]) < 0) {
      return `Скидка больше суммы блока: сейчас по блоку ${money(total)}.`;
    }
    if (days - (old ? old.delay : 0) + delay < 0) {
      return `Срок блока нельзя сократить больше чем на ${days} дн.`;
    }
    return "";
  }
  function photosDone(b) { return b.photoList.filter((p) => b.photos[p]).length; }
  function photosMissing(b) { return b.photoList.filter((p) => !b.photos[p]); }

  function totals(o) {
    const plan = sumMoney(o.blocks.map((b) => b.plan));
    const days = o.blocks.reduce((s, b) => s + b.days, 0);
    const conf = countedChanges(o);
    const changeSum = sumMoney(conf.map((c) => c.price));
    const delay = conf.reduce((s, c) => s + c.delay, 0);
    const paid = sumMoney(o.blocks.filter((b) => b.status === "paid").map((b) => b.paidSum != null ? b.paidSum : blockTotal(o, b)));
    const closed = o.blocks.filter((b) => b.status === "topay" || b.status === "paid");
    const closedWithPhoto = closed.filter((b) => photosMissing(b).length === 0);
    // для критерия пилота считаем действующие подтверждённые правки: исправленная карточка и её замена — одна правка
    const decided = o.changes.filter((c) => c.status === "confirmed");
    const beforeStart = decided.filter((c) => c.beforeStart);
    const pending = o.changes.filter((c) => c.status === "pending");
    return { plan, days, changeSum, delay, paid, closed, closedWithPhoto, decided, beforeStart, pending, confCount: conf.length };
  }

  // прогноз окончания работ: дата старта + сроки блоков + подтверждённые сдвиги (+ сдвиг ещё не подтверждённой карточки)
  function schedule(o, extraDelay) {
    const t = totals(o);
    if (!t.days) return null;
    const start = o.startDate || nowIso().slice(0, 10);
    const finish = addDays(start, t.days + t.delay + (extraDelay || 0));
    const moveIn = o.questionnaire ? o.questionnaire.moveIn : null;
    return { start, finish, moveIn, gap: moveIn ? daysBetween(finish, moveIn) : null, started: !!o.startDate };
  }
  function gapText(sch) {
    if (sch.gap == null) return "";
    return sch.gap >= 0 ? `успеваем к заезду ${fmtDate(sch.moveIn)}, запас ${sch.gap} дн.` : `позже заезда ${fmtDate(sch.moveIn)} на ${-sch.gap} дн.`;
  }

  // подписка заказчика: оформляется после утверждения сметы, оплата имитируется
  const TARIFFS = {
    base: { name: "Ремонт", price: 1490,
      feats: ["Смета по блокам и журнал изменений", "Окно правок, приёмка блоков по фото", "Визуализация комнаты: одна замена вариантов на объект"] },
    design: { name: "Ремонт + Дизайн", price: 2490,
      feats: ["Всё из тарифа «Ремонт»", "Другие варианты отделки без ограничений", "Визуализация для карточек изменений"] }
  };
  function needsSub(o) { return o.approved && !o.sub; }
  function paywall(title) {
    return `<div class="card paywall"><h2>${title}</h2>
      <p>Смета утверждена. Чтобы вести ремонт по блокам — принимать правки, фотоотчёты и оплату блоков, — нужна подписка заказчика.</p>
      <div class="row">${role() === "customer"
        ? `<button class="primary" data-action="goto" data-tab="tariff">Оформить подписку</button>`
        : `<span class="state">Подписку оформляет заказчик: переключитесь на роль «Заказчик».</span>`}</div></div>`;
  }

  // ---------- отрисовка ----------

  const ICONS = {
    home: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 5l8 6.5V20h-5.5v-5h-5v5H4z"/></svg>',
    list: '<svg viewBox="0 0 24 24"><path d="M5 6h14M5 12h14M5 18h9"/></svg>',
    swap: '<svg viewBox="0 0 24 24"><path d="M7 8h12l-3-3M17 16H5l3 3"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13.5" r="3.2"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 4v4M12 16v4M4 12h4M16 12h4M7 7l2 2M15 15l2 2M17 7l-2 2M9 15l-2 2"/></svg>',
    book: '<svg viewBox="0 0 24 24"><path d="M6 5h11v14H6zM9 9h5M9 13h5"/></svg>',
    form: '<svg viewBox="0 0 24 24"><path d="M7 4h10v16H7zM10 8h4M10 12h4M10 16h2"/></svg>',
    arrow: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
    chart: '<svg viewBox="0 0 24 24"><path d="M5 19V5M5 19h14M9 16v-5M13 16V8M17 16v-3"/></svg>'
  };
  function ico(name) { return `<span class="ico">${ICONS[name]}</span>`; }
  // на экране только главное: пояснение открывается по нажатию на заголовок
  function isOpen(key) { return !!ui.open[key]; }
  function tgl(key, label) {
    return `<button type="button" class="tgl ${isOpen(key) ? "open" : ""}" data-action="toggle" data-key="${key}" aria-expanded="${isOpen(key)}">${label}<span class="tgl-ico">${ICONS.arrow}</span></button>`;
  }
  function reveal(key, html) { return isOpen(key) ? `<div class="reveal">${html}</div>` : ""; }
  function fact(text) { return `<span class="fact">${text}</span>`; }
  document.querySelectorAll("[data-ico]").forEach((el) => { el.innerHTML = ICONS[el.dataset.ico]; });

  let lastTab = null;
  const MORE_TABS = ["variants", "metrics", "log", "questionnaire", "tariff", "more"];

  function render() {
    const o = obj();
    document.body.dataset.role = role();
    document.querySelectorAll(".role-btn").forEach((b) => b.classList.toggle("active", b.dataset.role === role()));
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === ui.tab));
    document.querySelectorAll("#bottomNav button").forEach((b) => {
      const t = b.dataset.tab;
      b.classList.toggle("active", t === ui.tab || (t === "more" && MORE_TABS.includes(ui.tab)));
    });
    const waiting = o.changes.filter((c) => c.status === "pending" && c.by !== role()).length;
    document.getElementById("navDot").hidden = !waiting;
    document.getElementById("who").innerHTML =
      `<button class="who-plan" id="whoPlan">${o.sub ? `Тариф: ${TARIFFS[o.sub.plan].name}` : "Без подписки"}</button>
       <span class="who-role">${role() === "customer" ? "Вы — заказчик" : "Вы — бригадир"}</span>`;
    document.getElementById("whoPlan").onclick = () => { ui.tab = "tariff"; ui.newObject = false; ui.editQuestionnaire = false; render(); window.scrollTo(0, 0); };

    const sel = document.getElementById("objectSelect");
    sel.innerHTML = state.order.map((id) =>
      `<option value="${id}" ${id === state.current ? "selected" : ""}>${esc(state.objects[id].title)}</option>`).join("");

    const view = document.getElementById("view");
    const views = { status: viewStatus, estimate: viewEstimate, changes: viewChanges, blocks: viewBlocks,
      variants: viewVariants, metrics: viewMetrics, log: viewLog, questionnaire: viewQuestionnaire, tariff: viewTariff, more: viewMore };
    view.innerHTML = views[ui.tab]();
    if (ui.tab !== lastTab) {
      view.classList.remove("enter"); void view.offsetWidth; view.classList.add("enter");
      lastTab = ui.tab;
    }
    bindView();
    renderGuide();
    renderTest();
  }

  function viewStatus() {
    const o = obj();
    const t = totals(o);
    const shareBlocks = t.closed.length ? t.closedWithPhoto.length / t.closed.length : null;
    const shareBefore = t.decided.length ? t.beforeStart.length / t.decided.length : null;
    const todo = todoItems(o);
    const total = sumMoney([t.plan, t.changeSum]);
    const q = o.questionnaire;
    const cur = o.blocks.find((b) => ["work", "review", "returned", "topay"].includes(b.status)) ||
      o.blocks.find((b) => b.status === "planned");
    const allPaid = o.approved && o.blocks.length > 0 && o.blocks.every((b) => b.status === "paid");
    const headline = !o.approved ? "Смета готовится"
      : needsSub(o) ? "Смета утверждена: осталось оформить подписку"
      : allPaid ? "Ремонт завершён: все блоки оплачены"
      : (cur ? (cur.status === "planned" ? `Следующий блок: ${cur.name}` : `Сейчас: ${cur.name}`) : "Все блоки закрыты");
    const blocksShare = o.blocks.length ? Math.round((t.closed.length / o.blocks.length) * 100) : 0;
    const payShare = total ? Math.min(100, Math.round((t.paid / total) * 100)) : 0;
    const sch = schedule(o);

    const r = role();
    const curTotal = o.approved && cur ? blockTotal(o, cur) : 0;
    const pendSum = sumMoney(t.pending.filter((c) => c.by === "brigade").map((c) => c.price));
    const kpis = r === "brigade" ? `
        ${kpi("Получено", money(t.paid))}
        ${kpi("К получению за текущий блок", curTotal ? money(curTotal) : "—")}
        ${kpi("Ждёт подтверждения заказчика", signedMoney(pendSum))}
        ${kpi("Осталось по смете", money(total - t.paid))}` : `
        ${kpi("Смета по плану", money(t.plan))}
        ${kpi("Подтверждённые изменения", signedMoney(t.changeSum))}
        ${kpi("Итого по смете", money(total))}
        ${kpi("Оплачено", money(t.paid))}`;

    return `
      <section class="hero ${r === "brigade" ? "brigade" : ""}">
        <div class="hero-top">
          <div>
            <p class="eyebrow">${o.isDemo ? "Демо-объект" : "Объект"}${q ? ` · ${esc(q.flat.toLowerCase())}, ${esc(q.area)} м²` : ""}</p>
            <h1>${esc(headline)}</h1>
            ${o.approved && cur ? `<p class="hero-sub"><span class="chip">${STATUS[cur.status].label}</span></p>` : ""}
            ${sch ? `<p class="hero-date"><span>Окончание работ по смете: <b>${fmtDate(sch.finish)}</b>${sch.started ? "" : " при старте сегодня"}</span>
              ${sch.gap != null ? `<span class="chip ${sch.gap < 0 ? "bad" : ""}">${gapText(sch)}</span>` : ""}</p>`
              : (q && q.moveIn ? `<p class="hero-date"><span>Заезд: ${fmtDate(q.moveIn)}</span></p>` : "")}
          </div>
          <div class="ring" style="--p:${blocksShare}"><span>${t.closed.length}<small>/${o.blocks.length}</small></span></div>
        </div>
        <div class="bar"><i style="width:${payShare}%"></i></div>
        <p class="bar-cap"><span>${r === "brigade" ? "Получено" : "Оплачено"} ${money(t.paid)}</span><span>из ${money(total)}</span></p>
        ${r === "brigade" && curTotal ? `<p class="hero-due">К получению после закрытия блока «${esc(cur.name)}»: <b>${money(curTotal)}</b></p>` : ""}
      </section>

      ${allPaid ? finalCard(o) : ""}
      ${!o.approved ? `<div class="note">Смета ещё не утверждена: бригадир вносит цены и сроки по блокам, затем заказчик утверждает смету.</div>` : ""}
      ${pathCard(o)}

      <div class="grid kpis">${kpis}
      </div>

      <div class="card ${todo.some((x) => x.actions) ? "attention" : ""}">
        <h2>Что требует действия · ${roleName(role())}</h2>
        ${todo.length ? `<div class="todos">${todo.map((x) => `
          <div class="todo">
            <div class="todo-main"><p class="todo-title">${x.text}</p>${x.facts ? `<div class="facts">${x.facts}</div>` : ""}</div>
            ${x.actions ? `<div class="todo-actions">${x.actions}</div>` : ""}
          </div>`).join("")}</div>` : `<p>Сейчас от вас ничего не ждут.</p>`}
      </div>

      ${o.approved || t.days ? ganttCard(o) : ""}

      <div class="card">
        <h2>Ход ремонта по блокам</h2>
        <ol class="steps">${o.blocks.map((b) => `
          <li><button class="step" data-action="open-block" data-id="${b.id}">
            <span class="step-n s-${o.approved ? b.status : "planned"}">${b.status === "paid" ? ICONS.check : b.id}</span>
            <span class="step-body"><strong>${esc(b.name)}</strong></span>
            ${o.approved && !["planned", "paid"].includes(b.status) ? badge(STATUS, b.status) : ""}
            <span class="step-sum">${b.plan ? money(blockTotal(o, b)) : "—"}</span>
          </button></li>`).join("")}</ol>
      </div>

      <div class="card">
        <h2>${tgl("rules", "Соблюдаются ли правила ремонта?")}</h2>
        ${reveal("rules", `<p>Считаем по всей истории объекта. Ориентиры для ранней диагностики: не меньше 70% закрытых блоков с фотоотчётом и не меньше 50% действующих подтверждённых правок, согласованных до старта блока.</p>
          <p>С фотоотчётом закрыто ${t.closedWithPhoto.length} из ${t.closed.length} блоков. До начала блока согласовано ${t.beforeStart.length} из ${t.decided.length} подтверждённых правок. Карточки, которые ждут подтверждения, в смету не входят.</p>`)}
        <div class="grid">
          ${kpi("Блоки, закрытые с фотоотчётом", shareBlocks == null ? "—" : pct(t.closedWithPhoto.length, t.closed.length), shareBlocks, 0.7)}
          ${kpi("Правки, подтверждённые до начала блока", shareBefore == null ? "—" : pct(t.beforeStart.length, t.decided.length), shareBefore, 0.5)}
          ${kpi("Ждут подтверждения", String(t.pending.length))}
        </div>
        <div class="row actions"><button class="small" data-action="goto" data-tab="metrics">Все показатели объекта</button></div>
      </div>`;
  }

  // график ремонта: блоки подряд от даты старта, сдвиги по подтверждённым правкам, флажок заезда
  function ganttCard(o) {
    const t = totals(o);
    if (!t.days) return "";
    const start = o.startDate || nowIso().slice(0, 10);
    let cursor = 0;
    const rows = o.blocks.map((b) => {
      const d = blockDelay(o, b);
      const row = { b, from: cursor, base: b.days + Math.min(d, 0), shift: Math.max(d, 0) };
      cursor += b.days + d;
      return row;
    });
    const total = cursor;
    const moveIn = o.questionnaire ? o.questionnaire.moveIn : null;
    const moveOff = moveIn ? daysBetween(start, moveIn) : null;
    const span = Math.max(total, moveOff != null ? moveOff : 0, 1) * 1.03;
    const pos = (x) => (Math.max(0, x) / span * 100).toFixed(2) + "%";
    const late = moveOff != null && total > moveOff;
    return `<div class="card">
      <h2>${tgl("gantt", "График ремонта")}</h2>
      ${reveal("gantt", `<p>${o.startDate ? `Старт ${fmtDate(start)}` : "При старте сегодня"}, окончание ${fmtDate(addDays(start, total))}.</p>
        <p class="g-legend"><span><i class="g-key s-paid"></i>оплачен</span><span><i class="g-key s-work"></i>идёт</span><span><i class="g-key s-planned"></i>впереди</span>
          <span><i class="g-key g-shift"></i>сдвиг по правкам</span>${moveOff != null ? `<span><i class="g-key g-flagkey ${late ? "late" : ""}"></i>заезд ${fmtDate(moveIn)}</span>` : ""}</p>`)}
      <div class="gantt">
        ${rows.map((x) => `<div class="g-row">
          <span class="g-name">${x.b.id}. ${esc(x.b.name)}</span>
          <div class="g-track">
            <i class="g-bar s-${o.approved ? x.b.status : "planned"}" style="left:${pos(x.from)};width:${pos(x.base)}" title="${x.b.days} дн."></i>
            ${x.shift ? `<i class="g-shift" style="left:${pos(x.from + x.base)};width:${pos(x.shift)}" title="Сдвиг ${signedDays(x.shift)}"></i>` : ""}
            ${moveOff != null ? `<b class="g-flag ${late ? "late" : ""}" style="left:${pos(moveOff)}"></b>` : ""}
          </div>
        </div>`).join("")}
      </div>
    </div>`;
  }

  // итог ремонта: показываем, когда все блоки оплачены
  function finalCard(o) {
    const t = totals(o);
    const sch = schedule(o);
    const rejected = o.changes.filter((c) => c.status === "rejected").length;
    return `<div class="card final">
      <div class="card-head"><div><p class="eyebrow dark">Ремонт завершён</p><h2>${tgl("final", "Итог ремонта")}</h2></div><span class="badge ok">Все блоки оплачены</span></div>
      ${reveal("final", `<p>Изменения по ходу ремонта: ${signedMoney(t.changeSum)}; сверх согласованного ничего не оплачено.</p>
        ${sch ? `<p>Окончание работ ${fmtDate(sch.finish)}${sch.gap != null ? `, ${gapText(sch)}` : "."}</p>` : ""}
        <p>Правки: ${t.beforeStart.length} до начала блока, ${t.decided.length - t.beforeStart.length} во время; отклонено ${rejected}.</p>`)}
      <div class="grid">
        ${kpi("Деньги: план → итог", `${money(t.plan)} → ${money(t.plan + t.changeSum)}`)}
        ${kpi("Срок: план → итог", `${t.days} → ${t.days + t.delay} дн.`)}
        ${kpi("Правки", `${t.decided.length} подтверждено`)}
      </div>
      <div class="row actions"><button class="small" data-action="download-log">Скачать журнал</button>
        <button class="small" data-action="goto" data-tab="metrics">Все показатели объекта</button></div>
    </div>`;
  }

  function kpi(label, value, share, threshold) {
    const meter = share == null || threshold == null ? "" :
      `<div class="meter ${share >= threshold ? "ok" : "low"}"><i style="width:${Math.round(share * 100)}%"></i><b style="left:${threshold * 100}%"></b></div>`;
    return `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div>${meter}</div>`;
  }

  // путь нового объекта: анкета → фото и вариант → смета → утверждение → подписка → ремонт по блокам
  function pathCard(o) {
    if (o.isDemo || (o.approved && o.sub)) return "";
    const r = role();
    const priced = o.blocks.every((b) => b.plan > 0 && b.days > 0);
    const steps = [
      { t: "Анкета", done: !!o.questionnaire },
      { t: "Фото и вариант · по желанию", done: !!o.variant },
      { t: "Смета от бригадира", done: priced },
      { t: "Утверждение сметы", done: o.approved },
      { t: "Подписка", done: !!o.sub },
      { t: "Ремонт по блокам", done: false }
    ];
    // фото и вариант можно пропустить, поэтому текущим считаем первый обязательный незакрытый шаг
    const cur = o.approved ? 4 : (priced ? 3 : (o.variant ? 2 : 1));
    let cta = "";
    if (o.approved) {
      cta = r === "customer" ? `<button class="primary" data-action="goto" data-tab="tariff">Оформить подписку</button>`
        : `<span class="state">Подписку оформляет заказчик: переключитесь на роль «Заказчик».</span>`;
    } else if (r === "customer") {
      if (!o.variant) cta = `<button class="primary" data-action="goto" data-tab="variants">Сфотографировать комнату</button>`;
      else if (priced) cta = `<button class="primary" data-action="goto" data-tab="estimate">Открыть смету</button>`;
      else cta = `<span class="state">Ждём цены и сроки от бригадира: переключитесь на роль «Бригадир».</span>`;
      if (!priced) cta += o.invitedAt
        ? `<span class="badge ok">Бригадиру отправлена ссылка ${fmtDate(o.invitedAt)}</span>`
        : `<button class="ghost" data-action="invite">Пригласить бригадира по ссылке</button>`;
    } else {
      cta = priced ? `<span class="state">Смету утверждает заказчик: переключитесь на роль «Заказчик».</span>`
        : `<button class="primary" data-action="goto" data-tab="estimate">Внести цены и сроки</button>`;
    }
    return `<div class="card path"><h2>Путь объекта</h2>
      <ol class="path-steps">${steps.map((x, i) => `
        <li class="${x.done ? "done" : i === cur ? "cur" : ""}">
          <span class="step-n ${x.done ? "s-paid" : i === cur ? "s-work" : ""}">${x.done ? ICONS.check : i + 1}</span>
          <span class="path-text"><strong>${x.t}</strong></span>
        </li>`).join("")}</ol>
      <div class="row">${cta}</div></div>`;
  }

  function goBtn(tab, label) { return `<button class="small" data-action="goto" data-tab="${tab}">${label}</button>`; }
  function blockBtn(b, label) { return `<button class="small primary" data-action="open-block" data-id="${b.id}">${label}</button>`; }

  function todoItems(o) {
    const r = role();
    const items = [];
    if (!o.approved) {
      if (r === "brigade") items.push({ text: `Внести цены и сроки по блокам — вкладка «Смета по блокам».`, actions: goBtn("estimate", "Открыть смету") });
      else items.push({ text: `Утвердить смету, когда бригадир внесёт цены, — вкладка «Смета по блокам».`, actions: goBtn("estimate", "Открыть смету") });
      return items;
    }
    if (needsSub(o)) {
      items.push(r === "customer"
        ? { text: "Оформить подписку, чтобы начать ремонт по блокам.", actions: goBtn("tariff", "Выбрать тариф") }
        : { text: "Ждём, пока заказчик оформит подписку: после этого можно открывать окно правок по первому блоку." });
      return items;
    }
    o.changes.filter((c) => c.status === "pending" && c.by !== r).forEach((c) =>
      items.push({
        text: `Изменение №${c.id}: ${esc(c.what)}`,
        facts: fact(signedMoney(c.price)) + fact(`срок ${signedDays(c.delay)}`) + fact(esc(block(o, c.blockId).name)),
        actions: `<button class="small primary" data-action="confirm" data-id="${c.id}">Подтвердить</button>
          <button class="small" data-action="reject" data-id="${c.id}">Отклонить</button>`
      }));
    o.changes.filter((c) => c.status === "pending" && c.by === r).forEach((c) =>
      items.push({ text: `Изменение №${c.id} «${esc(c.what)}» ждёт ответа: ${roleName(other(r)).toLowerCase()} ещё не подтвердил.` }));
    const active = o.blocks.some((b) => ["work", "review", "returned"].includes(b.status));
    const nextPlanned = o.blocks.find((b) => b.status === "planned");
    if (r === "brigade" && !active && nextPlanned && !nextPlanned.window)
      items.push({ text: `Следующий блок «${esc(nextPlanned.name)}»: откройте окно правок и отправьте список закупки.`, actions: blockBtn(nextPlanned, "Открыть блок") });
    o.blocks.forEach((b) => {
      if (r === "customer" && b.status === "planned" && b.window === "open")
        items.push({ text: `Окно правок по блоку «${esc(b.name)}» открыто: предложите правки или подтвердите, что их нет.`, actions: blockBtn(b, "Открыть блок") });
      if (r === "brigade" && b.status === "planned" && b.window === "closed")
        items.push({ text: `Блок «${esc(b.name)}»: окно правок закрыто, можно начинать.`, actions: blockBtn(b, "Открыть блок") });
      if (r === "brigade" && (b.status === "work" || b.status === "returned"))
        items.push({ text: `Блок «${esc(b.name)}»: снимков ${photosDone(b)} из ${b.photoList.length}, затем отправить на приёмку.`, actions: blockBtn(b, "Открыть блок") });
      if (r === "customer" && b.status === "review")
        items.push({ text: `Принять или вернуть блок «${esc(b.name)}».`, actions: blockBtn(b, "Открыть блок") });
      if (r === "customer" && b.status === "topay")
        items.push({ text: `Оплатить принятый блок «${esc(b.name)}»: ${money(blockTotal(o, b))}.`, actions: blockBtn(b, "Открыть блок") });
    });
    return items;
  }

  function viewEstimate() {
    const o = obj();
    const t = totals(o);
    const r = role();
    const editable = !o.approved && r === "brigade";
    const rows = o.blocks.map((b) => {
      const chg = blockChangeSum(o, b);
      return `
      <div class="est-row">
        <div class="est-name">
          <span class="step-n s-${o.approved ? b.status : "planned"}">${b.id}</span>
          <div><strong>${esc(b.name)}</strong><div>${o.approved ? badge(STATUS, b.status) : `<span class="badge">Черновик</span>`}</div></div>
        </div>
        ${editable ? `
        <div class="est-edit">
          <label>Цена, ₽<input type="number" min="0" step="0.01" data-plan="${b.id}" data-block-key="${b.key}" value="${b.plan || ""}" placeholder="0"></label>
          <label>Срок, дн.<input type="number" min="0" step="1" data-days="${b.id}" data-block-key="${b.key}" value="${b.days || ""}" placeholder="0"></label>
        </div>` : `
        <dl class="est-nums">
          <div><dt>План</dt><dd>${money(b.plan)}</dd></div>
          <div><dt>Срок</dt><dd>${b.days} дн.</dd></div>
          <div><dt>Изменения</dt><dd class="${chg > 0 ? "up" : chg < 0 ? "down" : ""}">${signedMoney(chg)}</dd></div>
          <div><dt>Сдвиг</dt><dd>${signedDays(blockDelay(o, b))}</dd></div>
          <div class="tot"><dt>Итого</dt><dd>${money(blockTotal(o, b))}</dd></div>
        </dl>`}
      </div>`;
    }).join("");

    const budget = o.questionnaire ? o.questionnaire.budget : null;
    const overBudget = budget && t.plan > budget;
    const ready = o.blocks.every((b) => b.plan > 0 && b.days > 0);
    const sch = !o.approved && ready ? schedule(o) : null;
    const dateNote = sch && sch.gap != null
      ? (sch.gap < 0
        ? `<div class="note">По срокам: при старте сегодня работы закончатся ${fmtDate(sch.finish)} — это ${gapText(sch)}. Попросите бригадира пересмотреть сроки или утвердите смету с этим опозданием.</div>`
        : `<div class="note info">По срокам: при старте сегодня работы закончатся ${fmtDate(sch.finish)} — ${gapText(sch)}.</div>`)
      : "";
    const picked = !o.approved && o.variant ? VARIANTS.find((v) => v.key === o.variant) : null;
    const variantNote = picked
      ? `<div class="note info">Заказчик выбрал вариант отделки «${esc(picked.name)}»: по каталогу это ${signedMoney(picked.delta)} и ${signedDays(picked.delay)} к базовой цене блока чистовой отделки.</div>`
      : "";

    let actions = "";
    if (!o.approved && r === "brigade") {
      actions = `<div class="row"><button class="primary" data-action="save-estimate">Сохранить цены и сроки</button></div>`;
    } else if (!o.approved && r === "customer") {
      actions = `
        ${dateNote}${overBudget ? `<div class="note">Смета больше бюджета из анкеты на ${money(t.plan - budget)}. Попросите бригадира пересмотреть цены — до утверждения он может их изменить — или утвердите смету с этим превышением.</div>` : ""}
        <div class="row"><button class="primary" data-action="approve" ${ready ? "" : "disabled"}>Утвердить смету по блокам</button>
        ${ready ? "" : `<span class="state">Ждём, пока бригадир внесёт цены и сроки по всем блокам.</span>`}</div>`;
    } else {
      actions = `<p>Смета утверждена. Любое изменение цены или состава работ — через вкладку «Изменения».</p>
        ${needsSub(o) && r === "customer" ? `<div class="row actions"><button class="primary" data-action="goto" data-tab="tariff">Оформить подписку</button></div>` : ""}`;
    }

    return `
      <div class="card">
        <div class="card-head"><h2>Смета по блокам</h2>
          ${budget ? fact(`Бюджет из анкеты: ${money(budget)}`) : ""}</div>
        ${variantNote}
        <div class="est">${rows}
          <div class="est-row total">
            <div class="est-name"><strong>Всего</strong></div>
            <dl class="est-nums">
              <div><dt>План</dt><dd>${money(t.plan)}</dd></div>
              <div><dt>Срок</dt><dd>${t.days} дн.</dd></div>
              <div><dt>Изменения</dt><dd>${signedMoney(t.changeSum)}</dd></div>
              <div><dt>Сдвиг</dt><dd>${signedDays(t.delay)}</dd></div>
              <div class="tot"><dt>Итого</dt><dd>${money(t.plan + t.changeSum)}</dd></div>
            </dl>
          </div>
        </div>
        ${actions}
      </div>`;
  }

  function viewChanges() {
    const o = obj();
    if (!o.approved) {
      return `<div class="card"><h2>Изменения</h2><p>Пока смета не утверждена, бригадир меняет цены прямо в смете, а заказчик правит анкету.
        Карточки изменений появляются после утверждения сметы.</p></div>`;
    }
    if (needsSub(o)) return paywall("Изменения");
    const open = o.blocks.filter((b) => b.status !== "topay" && b.status !== "paid");
    const d = ui.draftChange || {};
    const selBlock = d.blockId ? block(o, d.blockId) : open[0];
    const form = open.length ? `
      <div class="card">
        <h2>${d.replaces ? `Исправление карточки №${d.replaces}` : "Новое изменение"}</h2>
        ${d.replaces ? `<p class="note info">Подтверждённую карточку изменить нельзя. Новая карточка заменит её после подтверждения обеими сторонами.</p>` : ""}
        <form id="changeForm" novalidate>
          <div class="field"><label class="title">Блок</label>
            <select name="blockId" ${d.replaces ? "disabled" : ""}>${open.map((b) =>
              `<option value="${b.id}" ${selBlock && b.id === selBlock.id ? "selected" : ""}>${b.id}. ${esc(b.name)} — ${STATUS[b.status].label.toLowerCase()}</option>`).join("")}</select>
          </div>
          <div id="timingHint"></div>
          <div class="field"><label class="title">Что меняется</label>
            <input type="text" name="what" value="${esc(d.what || "")}" placeholder="Например: перенести розетку у кровати на 40 см левее"></div>
          <div class="fields-2">
            <div class="field"><label class="title">Цена, ₽ (скидка — со знаком минус)</label>
              <input type="number" name="price" step="0.01" value="${d.price != null ? d.price : ""}"></div>
            <div class="field"><label class="title">Сдвиг срока, дн.</label>
              <input type="number" name="delay" step="1" value="${d.delay != null ? d.delay : 0}"></div>
          </div>
          <div class="row">
            <button class="primary" type="submit">Отправить на подтверждение: ${roleName(other(role())).toLowerCase()}</button>
            ${d.replaces ? `<button class="ghost" type="button" data-action="cancel-draft">Отмена</button>` : ""}
          </div>
        </form>
      </div>` : `<div class="card"><p>Все блоки закрыты — новые изменения не принимаются.</p></div>`;

    const order = { pending: 0, confirmed: 1, rejected: 2, withdrawn: 3, replaced: 4 };
    const list = o.changes.slice().sort((a, b) => (order[a.status] - order[b.status]) || (b.id - a.id));
    const cards = list.map((c) => changeCard(o, c)).join("") || `<p>Изменений пока нет.</p>`;

    return `${form}<div class="card"><h2>Карточки изменений</h2>${cards}</div>`;
  }

  function changeCard(o, c) {
    const b = block(o, c.blockId);
    const r = role();
    let actions = "";
    if (c.status === "pending" && c.by !== r) {
      actions = `<div class="row"><button class="primary" data-action="confirm" data-id="${c.id}">Подтвердить</button>
        <button class="ghost" data-action="reject" data-id="${c.id}">Отклонить</button></div>`;
    } else if (c.status === "pending") {
      actions = `<div class="row"><span class="state">Ждёт ответа: ${roleName(other(r)).toLowerCase()}.</span>
        <button class="small" data-action="withdraw" data-id="${c.id}">Отозвать</button></div>`;
    } else if (c.status === "confirmed") {
      const closed = b.status === "topay" || b.status === "paid";
      actions = closed ? "" : `<div class="row"><button class="small" data-action="fix" data-id="${c.id}">Исправить новой карточкой</button></div>`;
    }
    const replacedBy = o.changes.find((x) => x.replaces === c.id && x.status === "confirmed");
    const oldCard = c.replaces ? o.changes.find((x) => x.id === c.replaces && x.status === "confirmed") : null;
    const extra = c.delay - (oldCard ? oldCard.delay : 0);
    const sch = c.status === "pending" && extra !== 0 ? schedule(o, extra) : null;
    const thread = (c.comments || []).map((m) => `
      <div class="msg ${m.role === r ? "mine" : ""}"><b class="msg-who">${roleName(m.role)}:</b> ${esc(m.text)}</div>`).join("");
    const commentBox = c.status === "pending" ? `
      <div class="comment-row"><input type="text" data-comment="${c.id}" maxlength="300" placeholder="Вопрос или комментарий до решения" aria-label="Комментарий к изменению №${c.id}">
        <button class="small" data-action="comment" data-id="${c.id}">Отправить</button></div>` : "";
    return `
      <div class="change st-${c.status} ${c.status === "pending" ? "" : "locked"}">
        <div class="change-head">
          <div class="row"><strong class="change-no">${tgl("c" + c.id, "№" + c.id)}</strong> ${badge(CHANGE_STATUS, c.status)}
            ${c.status === "confirmed" || c.status === "replaced"
              ? (c.beforeStart ? `<span class="badge ok">до начала блока</span>` : `<span class="badge warn">во время блока</span>`) : ""}
          </div>
          <div class="change-price ${c.price > 0 ? "up" : c.price < 0 ? "down" : ""}">${signedMoney(c.price)}</div>
        </div>
        <div class="change-what">${esc(c.what)}</div>
        <div class="facts">${fact(`срок ${signedDays(c.delay)}`)}${fact(esc(b.name))}${c.replaces ? fact(`заменяет №${c.replaces}`) : ""}${replacedBy ? fact(`заменена №${replacedBy.id}`) : ""}</div>
        ${c.status === "rejected" && c.rejectReason ? `<div class="change-reason">Причина отказа: ${esc(c.rejectReason)}</div>` : ""}
        ${sch ? `<div class="change-date ${sch.gap != null && sch.gap < 0 ? "late" : ""}">Если подтвердить: окончание работ ${fmtDate(sch.finish)}${sch.gap != null ? ` — ${gapText(sch)}` : ""}</div>` : ""}
        ${reveal("c" + c.id, `<p>Предложил ${roleName(c.by).toLowerCase()} ${fmtDate(c.created)}.${c.decided ? ` Решение принято ${fmtDate(c.decided)}.` : " Решения пока нет."}</p>`)}
        ${thread ? `<div class="thread">${thread}</div>` : ""}${commentBox}
        ${actions}
      </div>`;
  }

  // итог закрытого блока: план против итога по деньгам и сроку, правки, время приёмки
  function blockSummary(o, b) {
    const ch = countedChanges(o, b.id);
    const before = ch.filter((c) => c.beforeStart).length;
    const delay = blockDelay(o, b);
    const hours = b.reviewAt && b.acceptedAt ? (new Date(b.acceptedAt) - new Date(b.reviewAt)) / 3600000 : null;
    const paidSum = b.paidSum != null ? b.paidSum : blockTotal(o, b);
    return `<div class="summary">
      <h3>${tgl("sum" + b.id, "Итог блока")}</h3>
      ${reveal("sum" + b.id, `<p>Изменения ${signedMoney(paidSum - b.plan)}, сдвиг срока ${signedDays(delay)} ${ch.length ? `Правок: ${before} до начала блока, ${ch.length - before} во время.` : "Правок не было."}</p>
        <p>Оплачен ${fmtDate(b.paidAt)}${hours != null ? `, приёмка заняла ${hoursText(hours)}` : ""}.</p>`)}
      <div class="grid">
        ${kpi("Деньги: план → итог", `${money(b.plan)} → ${money(paidSum)}`)}
        ${kpi("Срок: план → итог", `${b.days} → ${b.days + delay} дн.`)}
        ${kpi("Правки", String(ch.length))}
      </div>
    </div>`;
  }

  function viewBlocks() {
    const o = obj();
    if (!o.approved) return `<div class="card"><h2>Закрытие блока</h2><p>Работы начинаются после утверждения сметы.</p></div>`;
    if (needsSub(o)) return paywall("Закрытие блока");
    if (!ui.blockId || !block(o, ui.blockId)) {
      const active = o.blocks.find((b) => ["work", "review", "returned", "topay"].includes(b.status)) ||
        o.blocks.find((b) => b.status === "planned") || o.blocks[0];
      ui.blockId = active.id;
    }
    const b = block(o, ui.blockId);
    const r = role();
    const pendingHere = o.changes.filter((c) => c.blockId === b.id && c.status === "pending");
    const missing = photosMissing(b);
    const canUpload = r === "brigade" && (b.status === "work" || b.status === "returned");
    const chg = blockChangeSum(o, b);

    const checks = (TEMPLATES.find((x) => x.key === b.key) || {}).checks || [];
    const slots = b.photoList.map((p, i) => {
      const v = b.photos[p];
      const img = v
        ? `<button class="zoom" data-action="zoom" data-idx="${i}" aria-label="Открыть снимок крупно: ${esc(p)}">${v === "demo"
            ? `<div class="ph demo">${demoPhotoSvg(b.key, i)}<span class="ph-tag">демо-снимок</span></div>` : `<img src="${v}" alt="${esc(p)}">`}</button>`
        : `<div class="ph empty">${ICONS.camera}<span>нет снимка</span></div>`;
      return `<div class="photo-slot ${v ? "done" : ""}">
        ${img}
        <div class="photo-name">${v ? `<span class="tick">${ICONS.check}</span>` : ""}${esc(p)}</div>
        ${checks[i] && isOpen("ph") ? `<div class="photo-hint">Должно быть видно: ${esc(checks[i])}</div>` : ""}
        ${canUpload ? `<div class="row">
          <label class="small filebtn">${v ? "Заменить" : "Загрузить"}<input type="file" accept="image/*" data-photo="${i}" hidden></label>
          ${v ? "" : `<button class="small" data-action="demo-photo" data-idx="${i}">Демо-снимок</button>`}
        </div>` : ""}
      </div>`;
    }).join("");

    const tpl = TEMPLATES.find((x) => x.key === b.key) || {};
    const mats = tpl.materials || [];
    const win = b.window || "none";
    const bought = b.bought || {};
    const notBought = mats.filter((m) => !bought[m]);
    const showMats = mats.length && (win !== "none") && (b.status === "planned" || b.status === "work");
    const matsBox = showMats ? `
      <h3>Условный список закупки на блок (${mats.length - notBought.length} из ${mats.length} куплено)</h3>
      <ul class="mats">${mats.map((m, i) => `
        <li class="${bought[m] ? "done" : ""}"><label><input type="checkbox" data-buy="${i}" ${bought[m] ? "checked" : ""} ${r === "customer" ? "" : "disabled"}>
          <span>${esc(m)}</span></label></li>`).join("")}</ul>` : "";
    const windowBox = b.status === "planned" ? `
      <div class="window w-${win}">
        <div class="card-head"><h3>${tgl("win", "Окно правок перед блоком")}</h3>
          ${win === "open" ? `<span class="badge warn">Открыто · ждём заказчика</span>` : win === "closed" ? `<span class="badge ok">Закрыто · правок больше нет</span>` : `<span class="badge">Ещё не открыто</span>`}</div>
        ${reveal("win", `<p>Пока блок не начат, все правки по нему считаются правками до начала блока. Перед стартом бригадир открывает окно и отправляет список закупки, заказчик предлагает правки или подтверждает, что их нет.</p>`)}
      </div>` : "";

    let actions = "";
    if (b.status === "planned" && r === "brigade") {
      if (win === "none") actions = `<button class="primary" data-action="open-window">Открыть окно правок и отправить список закупки</button>`;
      else if (win === "open") actions = `<span class="state">Ждём заказчика: он предлагает правки или подтверждает, что их нет.</span>`;
      else actions = `<button class="primary" data-action="start">Начать блок</button>
        ${notBought.length ? `<span class="state">Ещё не куплено: ${notBought.length} из ${mats.length} позиций.</span>` : ""}`;
    } else if (b.status === "planned") {
      if (win === "open") actions = `<button class="primary" data-action="close-window">Правок нет, можно начинать</button>
        <button class="ghost" data-action="propose" data-id="${b.id}">Предложить правку</button>`;
      else if (win === "closed") actions = `<span class="state">Окно правок закрыто: ждём, когда бригадир начнёт блок.</span>`;
      else actions = `<span class="state">Блок ещё не начат. Окно правок откроет бригадир перед стартом; правку можно предложить уже сейчас.</span>
        <button class="ghost" data-action="propose" data-id="${b.id}">Предложить правку</button>`;
    } else if ((b.status === "work" || b.status === "returned") && r === "brigade") {
      actions = `<button class="primary" data-action="submit-review" ${missing.length ? "disabled" : ""}>Отправить на приёмку</button>
        ${missing.length ? `<span class="state">Не хватает снимков: ${missing.map(esc).join("; ")}.</span>` : ""}`;
    } else if (b.status === "work" || b.status === "returned") {
      actions = `<span class="state">Бригада выполняет блок: снимков ${photosDone(b)} из ${b.photoList.length}.</span>`;
    } else if (b.status === "review" && r === "customer") {
      actions = `<button class="primary" data-action="accept">Принять блок</button>
        <button class="ghost" data-action="return">Вернуть с замечанием</button>`;
    } else if (b.status === "review") {
      actions = `<span class="state">Блок у заказчика на приёмке.</span>`;
    } else if (b.status === "topay" && r === "customer") {
      actions = `<button class="primary big" data-action="pay">Отметить оплату: ${money(blockTotal(o, b))}</button>
        <span class="badge">Оплата имитируется</span>`;
    } else if (b.status === "topay") {
      actions = `<span class="state">Блок принят, ждёт оплаты заказчиком: ${money(blockTotal(o, b))}.</span>`;
    } else {
      actions = `<span class="state">Блок оплачен ${fmtDate(b.paidAt)}: ${money(b.paidSum != null ? b.paidSum : blockTotal(o, b))}.</span>`;
    }

    const paymentBreakdown = showPaymentBreakdown && r === "customer" && b.status === "topay"
      ? `<p class="paybox">Состав платежа: ${money(b.plan)} по смете ${signedMoney(chg)} по согласованным изменениям = <strong>${money(blockTotal(o, b))}</strong>.</p>`
      : "";
    const paymentList = showPaymentList && r === "customer" && b.status === "topay"
      ? `<div class="paybox"><p>Состав платежа:</p><ul class="paylist">
          <li><span>По смете</span><b>${money(b.plan)}</b></li>
          ${countedChanges(o, b.id).map((c) => `<li><span>№${c.id}. ${esc(c.what)}</span><b>${signedMoney(c.price)}</b></li>`).join("")}
          <li class="tot"><span>Итого к оплате</span><b>${money(blockTotal(o, b))}</b></li></ul></div>`
      : "";

    return `
      <div class="blocknav" role="group" aria-label="Блоки ремонта">${o.blocks.map((x) =>
        `<button class="bn s-${x.status} ${x.id === b.id ? "cur" : ""}" data-action="open-block" data-id="${x.id}"
          title="${esc(x.name)} — ${STATUS[x.status].label.toLowerCase()}" aria-label="Блок ${x.id}: ${esc(x.name)}">${x.status === "paid" ? ICONS.check : x.id}</button>`).join("")}</div>
      <div class="card">
        <div class="card-head"><div><p class="eyebrow dark">Блок ${b.id} из ${o.blocks.length}</p><h2>${esc(b.name)}</h2></div>${badge(STATUS, b.status)}</div>
        <div class="receipt">
          <div><span>По смете</span><b>${money(b.plan)}</b></div>
          <div><span>Подтверждённые изменения</span><b>${signedMoney(chg)}</b></div>
          <div class="tot"><span>К оплате после закрытия</span><b>${money(blockTotal(o, b))}</b></div>
        </div>
        ${pendingHere.length ? `<div class="note">По блоку есть неподтверждённые изменения (${pendingHere.map((c) => "№" + c.id).join(", ")}): в сумму к оплате они не входят.</div>` : ""}
        ${b.returnNote && b.status === "returned" ? `<div class="note">Замечание заказчика: ${esc(b.returnNote)}</div>` : ""}
        ${windowBox}${matsBox}
        ${b.status === "paid" ? blockSummary(o, b) : ""}
        <h3>${tgl("ph", `Обязательные снимки (${photosDone(b)} из ${b.photoList.length})`)}</h3>
        ${reveal("ph", `<p>Под каждым снимком написано, что на нём должно быть видно. Подсказки помогают понять, что снято; качество скрытых работ они не подтверждают: технадзор сервис не заменяет.</p>`)}
        <div class="photos">${slots}</div>
        ${paymentBreakdown}${paymentList}<div class="row actions">${actions}</div>
      </div>`;
  }

  // Условные иллюстрации демо-снимков: по одному мотиву на тип блока.
  function demoPhotoSvg(key, i) {
    const wall = "#DAD6CD", floor = "#BEB7AA", line = "rgba(0,0,0,.14)";
    const base = `<rect width="160" height="110" fill="${wall}"/><rect y="84" width="160" height="26" fill="${floor}"/>`;
    const grid = (x0, y0, w, h, cw, ch, stroke) => {
      let g = "";
      for (let x = x0; x <= x0 + w; x += cw) g += `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y0 + h}" stroke="${stroke}"/>`;
      for (let y = y0; y <= y0 + h; y += ch) g += `<line x1="${x0}" y1="${y}" x2="${x0 + w}" y2="${y}" stroke="${stroke}"/>`;
      return g;
    };
    const motifs = {
      partitions: [
        `${base}<rect x="20" y="14" width="120" height="70" fill="#C9C2B4"/>${grid(20, 14, 120, 70, 24, 14, line)}`,
        `${base}<rect x="20" y="14" width="120" height="70" fill="#C9C2B4"/>${grid(20, 14, 120, 70, 24, 14, line)}<rect x="64" y="30" width="34" height="54" fill="${wall}" stroke="#8C8577"/>`,
        `${base}<polygon points="0,84 46,60 114,60 160,84" fill="#B3AC9F"/><rect x="46" y="18" width="68" height="42" fill="#CFC9BC"/><rect x="96" y="26" width="14" height="34" fill="${wall}"/>`
      ],
      electric: [
        `${base}<path d="M30 84V40h70V22" fill="none" stroke="#8C8577" stroke-width="7"/><path d="M30 84V40h70V22" fill="none" stroke="#E08A2E" stroke-width="2.5"/><circle cx="30" cy="62" r="6" fill="#4A4F4D"/>`,
        `${base}<path d="M18 58h124" stroke="#8C8577" stroke-width="6"/><g fill="#3F8FC4" stroke="#fff" stroke-width="2"><circle cx="44" cy="58" r="10"/><circle cx="80" cy="58" r="10"/><circle cx="116" cy="58" r="10"/></g>`,
        `${base}<rect x="44" y="14" width="72" height="62" rx="3" fill="#EDEBE6" stroke="#8C8577"/><g fill="#4A4F4D">${[0, 1, 2, 3, 4, 5].map((k) => `<rect x="${52 + k * 10}" y="24" width="6" height="16"/><rect x="${52 + k * 10}" y="48" width="6" height="16"/>`).join("")}</g>`
      ],
      plumbing: [
        `${base}<path d="M20 30h80v44" fill="none" stroke="#C24B3F" stroke-width="5"/><path d="M20 44h62v30" fill="none" stroke="#3F7FC4" stroke-width="5"/>`,
        `${base}<path d="M24 56h112" stroke="#B9B2A4" stroke-width="8"/><g fill="#C9A227"><rect x="50" y="48" width="14" height="16" rx="2"/><rect x="96" y="48" width="14" height="16" rx="2"/></g><path d="M57 48V30M103 48V30" stroke="#C24B3F" stroke-width="4"/>`,
        `${base}<circle cx="80" cy="50" r="30" fill="#F4F2EC" stroke="#4A4F4D" stroke-width="4"/><path d="M80 50 98 36" stroke="#C24B3F" stroke-width="3"/><circle cx="80" cy="50" r="3" fill="#4A4F4D"/><path d="M80 80v12" stroke="#B9B2A4" stroke-width="8"/>`
      ],
      screed: [
        `<rect width="160" height="110" fill="${wall}"/><polygon points="0,110 40,46 120,46 160,110" fill="#B5AFA3"/><g stroke="#E0B23A" stroke-width="2.5"><line x1="52" y1="46" x2="26" y2="110"/><line x1="80" y1="46" x2="80" y2="110"/><line x1="108" y1="46" x2="134" y2="110"/></g>`,
        `<rect width="160" height="110" fill="${wall}"/><polygon points="0,110 40,46 120,46 160,110" fill="#A9A49B"/><polygon points="20,90 46,58 114,58 140,90" fill="rgba(255,255,255,.18)"/>`,
        `<rect width="160" height="110" fill="${wall}"/><polygon points="0,110 40,46 120,46 160,110" fill="#A9A49B"/><rect x="34" y="72" width="92" height="10" rx="2" fill="#E0B23A"/><rect x="72" y="74" width="16" height="6" rx="3" fill="#CFF0C6"/>`
      ],
      plaster: [
        `${base}<g stroke="#9AA09D" stroke-width="3"><line x1="34" y1="10" x2="34" y2="84"/><line x1="66" y1="10" x2="66" y2="84"/><line x1="98" y1="10" x2="98" y2="84"/><line x1="130" y1="10" x2="130" y2="84"/></g>`,
        `<rect width="160" height="110" fill="#E6E2DA"/><rect y="84" width="160" height="26" fill="${floor}"/><rect x="0" y="0" width="160" height="84" fill="rgba(255,255,255,.25)"/>`,
        `<rect width="160" height="110" fill="#E6E2DA"/><rect y="84" width="160" height="26" fill="${floor}"/><rect x="24" y="20" width="8" height="64" fill="#C9CED0" transform="rotate(18 28 52)"/><rect x="22" y="18" width="12" height="10" fill="#E0B23A" transform="rotate(18 28 52)"/>`
      ],
      bath_tile: [
        `<rect width="160" height="110" fill="${wall}"/><rect y="50" width="160" height="60" fill="#2F6F6A"/><path d="M0 50h160" stroke="#1F4D4A" stroke-width="3"/>`,
        `<rect width="160" height="110" fill="#DCE5E8"/>${grid(0, 0, 160, 110, 20, 22, "#fff")}<rect y="88" width="160" height="22" fill="#9AA9AE"/>`,
        `<rect width="160" height="110" fill="#DCE5E8"/>${grid(0, 0, 160, 110, 40, 36, "#fff")}<path d="M0 72h160" stroke="#fff" stroke-width="4"/><rect y="74" width="160" height="36" fill="#B7C3C7"/>`
      ],
      finish: [
        `<rect width="160" height="110" fill="#F2EEE6"/><rect y="84" width="160" height="26" fill="#D6C2A2"/><rect x="100" y="18" width="40" height="38" fill="#EAF4F8" stroke="#fff" stroke-width="4"/>`,
        `<rect width="160" height="110" fill="#F2EEE6"/><polygon points="0,110 30,50 130,50 160,110" fill="#D6C2A2"/><g stroke="rgba(0,0,0,.1)"><line x1="55" y1="50" x2="30" y2="110"/><line x1="80" y1="50" x2="80" y2="110"/><line x1="105" y1="50" x2="130" y2="110"/></g>`,
        `<rect width="160" height="110" fill="#F2EEE6"/><rect y="78" width="160" height="32" fill="#D6C2A2"/><rect y="70" width="160" height="8" fill="#FFFFFF" stroke="rgba(0,0,0,.08)"/>`
      ]
    };
    const set = motifs[key] || motifs.finish;
    return `<svg viewBox="0 0 160 110" role="img" aria-label="Условная иллюстрация снимка" preserveAspectRatio="xMidYMid slice">${set[i % set.length]}</svg>`;
  }

  // Условная иллюстрация комнаты для экрана «Варианты»: генерация по фото вынесена на отдельный экран room.html.
  let svgSeq = 0;
  function roomSvg(p) {
    const id = "rm" + (svgSeq++);
    const boards = [100, 140, 180, 220, 260, 300].map((x) =>
      `<line x1="${70 + (x - 70) * 0.82}" y1="138" x2="${x * 1.25 - 80}" y2="200" stroke="rgba(0,0,0,.07)"/>`).join("");
    return `<svg viewBox="0 0 320 200" role="img" aria-label="Условная иллюстрация комнаты" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="${id}w" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".08"/><stop offset=".65" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".14"/></linearGradient>
        <linearGradient id="${id}f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
      </defs>
      <rect width="320" height="200" fill="${p.wall}"/>
      <rect x="70" width="250" height="138" fill="url(#${id}w)"/>
      <polygon points="0,0 70,22 70,138 0,200" fill="${p.side}"/>
      <polygon points="0,0 70,22 70,138 0,200" fill="#000" opacity=".05"/>
      <polygon points="0,200 70,138 320,138 320,200" fill="${p.floor}"/>${boards}
      <polygon points="0,200 70,138 320,138 320,200" fill="url(#${id}f)"/>
      <rect x="70" y="134" width="250" height="4" fill="#fff" opacity=".65"/>
      <rect x="206" y="34" width="82" height="72" rx="2" fill="#EAF4F8" stroke="#FFFFFF" stroke-width="5"/>
      <line x1="247" y1="34" x2="247" y2="106" stroke="#FFFFFF" stroke-width="3"/>
      <line x1="206" y1="62" x2="288" y2="62" stroke="#FFFFFF" stroke-width="2"/>
      <polygon points="202,138 292,138 320,188 216,200" fill="#fff" opacity=".16"/>
      ${p.empty ? "" : `
      <rect x="192" y="25" width="110" height="3" rx="1.5" fill="${p.wood}"/>
      <path d="M196 28h13c-1 32-3 62-9 88h-9z" fill="${p.rug}" opacity=".92"/>
      <path d="M298 28h-13c1 32 3 62 9 88h9z" fill="${p.rug}" opacity=".92"/>
      <rect x="94" y="38" width="36" height="44" rx="2" fill="#fff" opacity=".92"/><rect x="98" y="42" width="28" height="36" fill="${p.accent}"/>
      <rect x="138" y="50" width="28" height="32" rx="2" fill="#fff" opacity=".92"/><rect x="142" y="54" width="20" height="24" fill="${p.sofa}" opacity=".85"/>
      <polygon points="56,197 106,156 254,156 280,197" fill="${p.rug}"/>
      <polygon points="72,192 112,161 248,161 266,192" fill="none" stroke="${p.accent}" stroke-opacity=".45" stroke-width="2"/>
      <ellipse cx="156" cy="157" rx="80" ry="6" fill="#000" opacity=".12"/>
      <rect x="92" y="100" width="128" height="36" rx="10" fill="${p.sofa}"/>
      <rect x="84" y="122" width="144" height="30" rx="10" fill="${p.sofa}"/>
      <rect x="84" y="122" width="144" height="30" rx="10" fill="#000" opacity=".07"/>
      <line x1="156" y1="125" x2="156" y2="150" stroke="#000" stroke-opacity=".08"/>
      <rect x="100" y="108" width="26" height="22" rx="6" fill="${p.accent}" transform="rotate(-8 113 119)"/>
      <rect x="186" y="108" width="26" height="22" rx="6" fill="${p.rug}" transform="rotate(7 199 119)"/>
      <rect x="96" y="150" width="6" height="8" fill="${p.wood}"/><rect x="210" y="150" width="6" height="8" fill="${p.wood}"/>
      <ellipse cx="166" cy="174" rx="30" ry="7" fill="${p.wood}"/><rect x="164" y="174" width="4" height="11" fill="${p.wood}"/>
      <circle cx="262" cy="86" r="24" fill="#fff" opacity=".10"/>
      <line x1="262" y1="158" x2="262" y2="96" stroke="${p.wood}" stroke-width="3"/>
      <polygon points="248,96 276,96 270,74 254,74" fill="${p.accent}"/>
      <ellipse cx="262" cy="160" rx="12" ry="3" fill="${p.wood}"/>
      <ellipse cx="38" cy="154" rx="6" ry="18" fill="#5E8F73"/>
      <ellipse cx="38" cy="156" rx="5" ry="17" fill="#6FA283" transform="rotate(-30 38 170)"/>
      <ellipse cx="38" cy="156" rx="5" ry="17" fill="#4F7D63" transform="rotate(28 38 170)"/>
      <path d="M28 168h20l-3 19h-14z" fill="${p.wood}"/>`}
    </svg>`;
  }

  // вариант, выбранный до утверждения сметы, уже учтён бригадиром в ценах: дальше считаем разницу с ним
  function variantBase(o) {
    const v = o.approved && o.variant ? VARIANTS.find((x) => x.key === o.variant) : null;
    return v ? { delta: v.delta, delay: v.delay } : { delta: 0, delay: 0 };
  }

  function changeVariant(o, card) {
    // В сохранённых ранее исправлениях могло отсутствовать поле variant.
    while (card) {
      if (card.variant) return card.variant;
      if (!card.replaces || card.replaces >= card.id) return null;
      card = o.changes.find((previous) => previous.id === card.replaces);
    }
    return null;
  }

  function variantState(o, v) {
    if (!o.approved) return o.variant === v.key ? "chosen" : "free";
    const c = o.changes.filter((x) => (x.status === "pending" || x.status === "confirmed") && changeVariant(o, x) === v.key)
      .sort((a, b) => b.id - a.id)[0];
    if (c && c.status === "confirmed") return "confirmed";
    if (c && c.status === "pending") return "pending";
    // вариант, выбранный до утверждения сметы, действует, пока его не заменила подтверждённая карточка
    const replacedByCard = o.changes.some((x) => x.status === "confirmed" && changeVariant(o, x));
    return !replacedByCard && o.variant === v.key ? "chosen" : "free";
  }

  const GEN_STEPS = ["Подбираем комплекты по анкете и бюджету", "Рисуем три варианта по фото комнаты", "Проверяем, что окна и стены на месте"];

  function rankedVariants(o) {
    const style = o.questionnaire ? o.questionnaire.style : "";
    const set = o.variantSet || 1;
    return VARIANTS.filter((v) => (v.set || 1) === set).map((v, i) => ({ v, i, fit: (v.styles || []).includes(style) }))
      .sort((x, y) => (y.fit - x.fit) || (x.i - y.i));
  }

  function viewVariants() {
    const o = obj();
    const r = role();
    const t = totals(o);
    const fb = o.blocks.find((x) => x.key === "finish");
    const base = fb ? fb.plan : 0;
    const budget = o.questionnaire ? o.questionnaire.budget : null;
    const empty = { wall: "#DAD7D1", side: "#C9C5BE", floor: "#B9B4AB", empty: true };
    const photo = o.roomPhoto || (o.isDemo ? "demo" : null);
    const ready = !!o.variantsReady || o.isDemo;
    const beforeLayer = photo && photo !== "demo" ? `<img src="${photo}" alt="Фото комнаты">` : roomSvg(empty);
    // уже подтверждённый вариант новая карточка заменит, поэтому его цену из сравнения с бюджетом убираем
    const curVariant = o.changes.filter((c) => c.status === "confirmed" && changeVariant(o, c)).sort((x, y) => y.id - x.id)[0];
    const curVariantPrice = curVariant ? curVariant.price : 0;
    const ref = variantBase(o);
    const rd = (v) => v.delta - ref.delta;
    const rdays = (v) => v.delay - ref.delay;

    let photoControls = "";
    if (!ready && r === "customer") {
      photoControls = `<div class="row">
        <label class="small filebtn">${photo ? "Заменить фото" : "Загрузить фото комнаты"}<input type="file" accept="image/*" id="roomPhotoInput" hidden></label>
        ${photo ? "" : `<button class="small" data-action="room-demo">Демо-фото</button>`}
        ${photo ? `<button class="primary" data-action="gen-variants" ${ui.generating ? "disabled" : ""}>Показать три варианта</button>` : ""}
      </div>`;
    } else if (!ready) {
      photoControls = `<p>Фото комнаты загружает заказчик.</p>`;
    }

    const head = `
      <div class="card">
        <div class="card-head"><div><p class="eyebrow dark">AI-визуализация</p><h2>${tgl("var", "Три варианта комнаты с ценой")}</h2></div>
          <span class="badge">Демо · имитация</span></div>
        ${reveal("var", `<p>Заказчик фотографирует пустую комнату и получает три варианта отделки. Цена каждого берётся из каталога и раскладывается по блокам сметы. Выбранный вариант уходит бригадиру карточкой изменения: он подтверждает, что вариант выполним.</p>
          <p>Три карточки ниже используют условные изображения и цены. Для генерации по фотографии есть отдельный экран.</p>`)}
        <div class="variant-src">
          <div class="variant-img small">${photo ? beforeLayer : `<div class="ph empty">${ICONS.camera}<span>нет фото</span></div>`}<span class="variant-tag">Фото комнаты</span></div>
          <div class="variant-src-text"><strong>Жилая комната${o.questionnaire ? `, ${esc(o.questionnaire.style).toLowerCase()}` : ""}</strong>
            ${photoControls}</div>
        </div>
        ${r === "customer" ? `<p><a href="room.html${esc(location.search)}">Обставить комнату по фото с ИИ</a></p>` : ""}
        ${ui.generating ? `<ul class="gen">${GEN_STEPS.map((x, i) => `<li style="--d:${i * 0.5}s">${x}</li>`).join("")}</ul>` : ""}
      </div>`;
    if (!ready) return head;

    const cards = rankedVariants(o).map(({ v, fit }, n) => {
      const st = variantState(o, v);
      const pend = o.changes.find((x) => x.status === "pending" && changeVariant(o, x) === v.key);
      const over = budget && t.plan ? (t.plan + t.changeSum - curVariantPrice + rd(v)) - budget : 0;
      let action = "";
      if (st === "confirmed") action = `<span class="badge ok">Выбран · бригадир подтвердил</span>`;
      else if (st === "pending") action = `<span class="badge warn">Карточка №${pend.id} ждёт бригадира</span>`;
      else if (st === "chosen") action = `<span class="badge ok">Выбран</span>`;
      else if (r === "customer") action = `<button class="primary" data-action="pick-variant" data-key="${v.key}">Выбрать этот вариант</button>`;
      else action = `<span class="state">Вариант выбирает заказчик.</span>`;
      return `
        <article class="variant ${st !== "free" ? "picked" : ""}">
          <div class="variant-img ba" style="--cut:28%">
            ${roomSvg(v.palette)}
            <div class="ba-before">${beforeLayer}</div>
            <span class="ba-line"></span>
            <input type="range" class="ba-range" min="0" max="100" value="28" aria-label="Сравнить комнату до и после">
            <span class="variant-tag">Вариант ${n + 1}</span>
            <span class="ba-cap">до · после</span>
          </div>
          <div class="variant-body">
            <h3>${esc(v.name)}</h3>
            ${fit || over > 0 ? `<div class="row">${fit ? `<span class="badge ok">Ближе всего к анкете</span>` : ""}
              ${over > 0 ? `<span class="badge warn">Выше бюджета на ${money(over)}</span>` : ""}</div>` : ""}
            <ul class="variant-items">${v.items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
            <div class="variant-price">
              <div><span>Блок чистовой отделки</span>
                <b>${base ? money(base + rd(v)) : (rd(v) ? signedMoney(rd(v)) + " к цене блока" : "по базовой цене блока")}</b></div>
              <div><span>К смете</span><b class="${rd(v) > 0 ? "up" : ""}">${signedMoney(rd(v))} · срок ${signedDays(rdays(v))}</b></div>
            </div>
            <div class="row">${action}</div>
          </div>
        </article>`;
    }).join("");

    const picked = VARIANTS.find((v) => ["chosen", "confirmed"].includes(variantState(o, v)));
    let regen = "";
    if (r === "customer") {
      const left = !o.sub ? "по подписке" : o.sub.plan === "design" ? "без ограничений" : ((o.regens || 0) >= 1 ? "замена использована" : "осталась 1 замена");
      regen = `<div class="card regen"><div class="row"><button class="ghost" data-action="regen" ${ui.generating ? "disabled" : ""}>Показать другие варианты</button>
        ${fact(!o.sub ? "Другие варианты — по подписке" : `Тариф «${TARIFFS[o.sub.plan].name}»: ${left}`)}
        ${picked ? `<span class="badge ok">Сейчас выбран: ${esc(picked.name)}</span>` : ""}</div></div>`;
    }
    return `${head}<div class="variants">${cards}</div>${regen}`;
  }

  function viewLog() {
    const o = obj();
    const items = o.log.slice().reverse().map((l) =>
      `<li class="tl r-${l.role}"><span class="tl-dot"></span>
        <div><p class="tl-head"><strong>${roleName(l.role)}</strong> · ${fmtDate(l.ts)}</p><p class="tl-text">${esc(l.text)}</p></div></li>`).join("");
    return `<div class="card"><div class="card-head"><h2>${tgl("log", "Журнал объекта")}</h2>
        <button class="small" data-action="download-log">Скачать журнал</button></div>
      ${reveal("log", `<p>Журнал только дополняется: записи нельзя удалить или исправить задним числом.</p>`)}
      <ul class="timeline">${items}</ul></div>`;
  }

  // выписка по объекту: один файл, который можно распечатать или переслать
  function journalHtml(o) {
    const t = totals(o);
    const sch = schedule(o);
    const blocks = o.blocks.map((b) => `<tr><td>${b.id}. ${esc(b.name)}</td><td>${o.approved ? STATUS[b.status].label : "Черновик"}</td>
      <td class="n">${money(b.plan)}</td><td class="n">${signedMoney(blockChangeSum(o, b))}</td><td class="n">${money(blockTotal(o, b))}</td>
      <td>${photosDone(b)} из ${b.photoList.length}</td><td>${b.status === "paid" ? `${money(b.paidSum != null ? b.paidSum : blockTotal(o, b))}, ${fmtDate(b.paidAt)}` : "—"}</td></tr>`).join("");
    const changes = o.changes.map((c) => `<tr><td>№${c.id}</td><td>${esc(block(o, c.blockId).name)}</td><td>${esc(c.what)}</td>
      <td class="n">${signedMoney(c.price)}</td><td>${signedDays(c.delay)}</td><td>${roleName(c.by)}</td>
      <td>${CHANGE_STATUS[c.status].label}${c.status === "confirmed" || c.status === "replaced" ? (c.beforeStart ? ", до начала блока" : ", во время блока") : ""}</td>
      <td>${fmtDate(c.created)}</td><td>${fmtDate(c.decided) || "—"}</td></tr>`).join("") || `<tr><td colspan="9">Изменений нет</td></tr>`;
    const log = o.log.map((l) => `<tr><td>${fmtDate(l.ts)}</td><td>${roleName(l.role)}</td><td>${esc(l.text)}</td></tr>`).join("");
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Журнал объекта · РеКва</title>
<style>body{font:14px/1.45 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1b2422;max-width:960px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}p{margin:4px 0;color:#555}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f3f1ec;font-size:12px}.n{text-align:right;white-space:nowrap}.sum{font-weight:700}</style></head><body>
<h1>Журнал объекта</h1><p>${esc(o.title)}</p>
<p>Сформирован ${fmtDate(nowIso())} в прототипе «РеКва». Записи вносятся после подтверждения обеими сторонами и не правятся задним числом.</p>
<p class="sum">Итого по смете: ${money(t.plan + t.changeSum)} (план ${money(t.plan)}, подтверждённые изменения ${signedMoney(t.changeSum)}). Оплачено: ${money(t.paid)}.${sch ? ` Окончание работ по смете: ${fmtDate(sch.finish)}.` : ""}</p>
<h2>Блоки</h2><table><tr><th>Блок</th><th>Статус</th><th>План</th><th>Изменения</th><th>Итого</th><th>Снимки</th><th>Оплата</th></tr>${blocks}</table>
<h2>Изменения</h2><table><tr><th>№</th><th>Блок</th><th>Что меняется</th><th>Цена</th><th>Срок</th><th>Предложил</th><th>Статус</th><th>Создано</th><th>Решение</th></tr>${changes}</table>
<h2>События</h2><table><tr><th>Когда</th><th>Кто</th><th>Что произошло</th></tr>${log}</table>
<p>Прототип: оплата имитируется, суммы демо-объекта условные.</p></body></html>`;
  }

  function downloadJournal(o) {
    const blob = new Blob([journalHtml(o)], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "rekva-zhurnal.html";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Журнал сохранён в файл rekva-zhurnal.html: его можно распечатать или переслать.");
  }

  // ---------- встроенный сценарий показа ----------

  const GUIDE = [
    { title: "Что происходит на объекте", role: "customer", tab: "status",
      text: "Смета утверждена по 7 блокам, первый блок закрыт и оплачен. В карточке «Что требует действия» — изменение от бригады: в смету оно пока не входит." },
    { title: "Изменение с ценой и сроком", role: "customer", tab: "changes",
      text: "Бригада предлагает отдельную линию под духовой шкаф: +14 000 ₽ и +1 день. В карточке видно, как сдвинется окончание работ. Нажмите «Подтвердить».",
      done: (o) => o.changes.some((c) => c.id === 2 && c.status === "confirmed") },
    { title: "Фотоотчёт бригады", role: "brigade", tab: "blocks", blockId: 2,
      text: "Блок нельзя отправить на приёмку без обязательных снимков. Добавьте три демо-снимка и нажмите «Отправить на приёмку».",
      done: (o) => ["review", "topay", "paid"].includes(block(o, 2).status) },
    { title: "Приёмка и оплата", role: "customer", tab: "blocks", blockId: 2,
      text: "Нажмите «Принять блок», затем «Отметить оплату». Сумма равна смете блока плюс подтверждённые изменения. Оплата в прототипе имитируется.",
      done: (o) => block(o, 2).status === "paid" },
    { title: "Журнал", role: "customer", tab: "log",
      text: "Вся история объекта. Запись нельзя исправить задним числом — только новой карточкой. Журнал можно скачать одним файлом." },
    { title: "Правила в цифрах", role: "customer", tab: "status",
      text: "Внизу экрана — доля блоков с фотоотчётом и доля правок, согласованных до начала блока. Это показатели из критерия успеха первых объектов." },
    { title: "Варианты отделки", role: "customer", tab: "variants",
      text: "Три варианта комнаты с ценой по блоку отделки, ползунок показывает комнату до и после. Изображения в карточках условные. Генерация по фото — по ссылке «Обставить комнату по фото с ИИ»: она работает при локальном запуске сервера." }
  ];

  function guideGo(i, reset = false) {
    withStateWrite(() => {
      if (reset) { state = freshState(); ui = freshUi(); }
      const g = GUIDE[i];
      ui.guide = i;
      state.role = g.role; ui.tab = g.tab; ui.newObject = false; ui.editQuestionnaire = false; ui.draftChange = null;
      if (g.blockId) ui.blockId = g.blockId;
      save(); render(); window.scrollTo(0, 0);
    });
  }

  function renderGuide() {
    const el = document.getElementById("guide");
    document.body.classList.toggle("guide-on", ui.guide != null);
    if (ui.guide == null) { el.hidden = true; el.innerHTML = ""; return; }
    const i = ui.guide;
    const g = GUIDE[i];
    const done = g.done ? g.done(obj()) : null;
    el.hidden = false;
    el.innerHTML = `
      <div class="guide-head"><span>Сценарий показа · шаг ${i + 1} из ${GUIDE.length}</span>
        <button class="guide-x" data-g="close" aria-label="Закрыть сценарий">×</button></div>
      <h3>${g.title}</h3><p>${g.text}</p>
      ${done == null ? "" : `<p class="guide-state ${done ? "ok" : ""}">${done ? "Готово — можно идти дальше" : "Ждёт вашего действия на экране"}</p>`}
      <div class="row end">
        ${i > 0 ? `<button class="small" data-g="prev">Назад</button>` : ""}
        ${i < GUIDE.length - 1 ? `<button class="small primary" data-g="next">Дальше</button>` : `<button class="small primary" data-g="close">Закончить</button>`}
      </div>`;
    el.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => {
      const a = b.dataset.g;
      if (a === "close") { ui.guide = null; render(); return; }
      guideGo(i + (a === "next" ? 1 : -1));
    }));
  }

  function hoursText(h) {
    if (h < 48) return `${Math.max(1, Math.round(h))} ч`;
    return `${(h / 24).toFixed(1).replace(".", ",")} дн.`;
  }

  // показатели из дерева метрик проекта, посчитанные по одному объекту
  function viewMetrics() {
    const o = obj();
    const t = totals(o);
    const paid = o.blocks.filter((b) => b.status === "paid");
    const timed = o.blocks.filter((b) => b.reviewAt && b.acceptedAt);
    const avgH = timed.length
      ? timed.reduce((sum, b) => sum + (new Date(b.acceptedAt) - new Date(b.reviewAt)) / 3600000, 0) / timed.length : null;
    const decidedAll = o.changes.filter((c) => ["confirmed", "replaced", "rejected"].includes(c.status));
    const rejected = decidedAll.filter((c) => c.status === "rejected");
    const share = (a, b) => (b ? a / b : null);
    const rows = [
      { level: "North Star", name: "Блоки, закрытые фотоотчётом и оплаченные по согласованной сумме",
        value: `${paid.length} из ${o.blocks.length}`, target: "растёт каждый месяц", state: "info",
        formula: "Блоки в статусе «оплачен», где сумма = план блока + подтверждённые изменения",
        fact: paid.length ? `оплачено ${money(t.paid)}` : "оплаченных блоков пока нет" },
      { level: "Ценность", name: "Блоки с полным фотоотчётом",
        value: t.closed.length ? pct(t.closedWithPhoto.length, t.closed.length) : "—", target: "не ниже 70%",
        share: share(t.closedWithPhoto.length, t.closed.length), threshold: 0.7,
        formula: "Блоки со всеми обязательными снимками / закрытые блоки",
        fact: `${t.closedWithPhoto.length} из ${t.closed.length} закрытых` },
      { level: "Ценность", name: "Изменения, согласованные до начала блока",
        value: t.decided.length ? pct(t.beforeStart.length, t.decided.length) : "—", target: "не ниже 50%",
        share: share(t.beforeStart.length, t.decided.length), threshold: 0.5,
        formula: "Действующие правки, согласованные до старта своего блока / все действующие подтверждённые правки",
        fact: `${t.beforeStart.length} из ${t.decided.length} подтверждённых` },
      { level: "Ценность", name: "Время от «на приёмке» до «принят»",
        value: avgH == null ? "—" : hoursText(avgH), target: "не больше 2 дней",
        state: avgH == null ? "na" : (avgH <= 48 ? "ok" : "low"), lowLabel: "дольше цели",
        formula: "Среднее время между отправкой фотоотчёта и приёмкой блока",
        fact: timed.length ? `по ${timed.length} блок. с отметками времени` : "нет блоков с отметками времени" },
      { level: "Ограничение", name: "Доля отклонённых карточек изменений",
        value: decidedAll.length ? pct(rejected.length, decidedAll.length) : "—", target: "не больше 20%",
        state: decidedAll.length ? (rejected.length / decidedAll.length <= 0.2 ? "ok" : "low") : "na", lowLabel: "выше порога",
        formula: "Отклонённые карточки / карточки с решением",
        fact: `${rejected.length} из ${decidedAll.length} с решением` }
    ];
    const stateOf = (x) => x.state || (x.share == null ? "na" : (x.share >= x.threshold ? "ok" : "low"));
    const label = { ok: "в норме", low: "ниже цели", na: "нет данных", info: "растим" };
    const cls = { ok: "ok", low: "warn", na: "", info: "ok" };
    return `
      <div class="card">
        <div class="card-head"><div><p class="eyebrow dark">Дерево метрик</p><h2>${tgl("metrics", "Показатели объекта")}</h2></div></div>
        ${reveal("metrics", `<p>Формулы и цели взяты из дерева метрик проекта. Здесь они посчитаны по одному объекту; в продукте считаются по всем объектам за месяц. Формула и расчёт открываются по нажатию на название показателя.</p>`)}
        <div class="metrics">${rows.map((x, i) => {
          const st = stateOf(x);
          return `<div class="metric">
            <div class="metric-top"><span class="eyebrow dark">${x.level}</span><span class="badge ${cls[st]}">${st === "low" && x.lowLabel ? x.lowLabel : label[st]}</span></div>
            <strong class="metric-name">${tgl("m" + i, x.name)}</strong>
            <div class="metric-val"><b>${x.value}</b><span>цель: ${x.target}</span></div>
            ${x.share != null ? `<div class="meter ${x.share >= x.threshold ? "ok" : "low"}"><i style="width:${Math.round(x.share * 100)}%"></i><b style="left:${x.threshold * 100}%"></b></div>` : ""}
            ${reveal("m" + i, `<p>${x.fact[0].toUpperCase() + x.fact.slice(1)}. ${x.formula}.</p>`)}
          </div>`;
        }).join("")}</div>
      </div>`;
  }

  // ---------- режим проверки с заказчиком ----------

  const TEST_TASKS = [
    { say: "«Посмотрите, как идёт ремонт. Сколько уже заплачено и сколько всего выходит по смете?»", pass: "Называет 120 000 ₽ оплачено и 1 139 000 ₽ по смете" },
    { say: "«Бригада предложила изменение по электрике. Сколько оно стоит и входит ли уже в смету?»", pass: "Находит карточку №2, называет +14 000 ₽, говорит, что в смету она пока не входит" },
    { say: "«Согласитесь с этим изменением»", pass: "Подтверждает карточку сам" },
    { moderator: true, say: "Шаг ведущего: от имени бригадира отправьте «Электрику» с тремя снимками на приёмку." },
    { say: "«Бригада закончила электрику. Проверьте работу и отметьте оплату. Сколько вы платите и из чего сложилась сумма?»", pass: "Принимает блок, отмечает оплату, называет 203 000 ₽: 180 000 ₽ по смете и 23 000 ₽ за изменения" },
    { say: "«Найдите, когда согласовали изменение по электрике и на какую сумму»", pass: "Находит запись в журнале" }
  ];
  const TEST_MARKS = { self: "сам", hard: "с трудом", fail: "не выполнил" };
  let testTimer = null;

  function testStart(code) {
    withStateWrite(() => {
      state = freshState();
      ui = freshUi();
      ui.test = { code, idx: 0, t0: Date.now(), results: [], open: false };
      save(); render(); window.scrollTo(0, 0);
    });
  }

  function testNext(mark) {
    const ts = ui.test;
    const task = TEST_TASKS[ts.idx];
    if (!task.moderator) ts.results.push({ n: ts.idx + 1, mark, sec: Math.round((Date.now() - ts.t0) / 1000) });
    ts.idx += 1; ts.t0 = Date.now(); ts.open = false;
    if (ts.idx >= TEST_TASKS.length) { testFinish(); return; }
    render();
  }

  function testFinish() {
    const ts = ui.test;
    clearInterval(testTimer); testTimer = null;
    ui.test = null; render();
    const line = ts.results.map((x) => `${x.n} — ${TEST_MARKS[x.mark]}, ${x.sec} с`).join("; ");
    const row = `| ${fmtDate(nowIso()).slice(0, 10)} | ${ts.code} |  | ${line} |  | — |`;
    const m = openModal(`<h3>Проверка завершена · ${esc(ts.code)}</h3>
      <table class="test-res"><tr><th>Задание</th><th>Результат</th><th>Время</th></tr>
        ${ts.results.map((x) => `<tr><td>${x.n}</td><td>${TEST_MARKS[x.mark]}</td><td>${x.sec} с${x.sec > 60 ? " · дольше минуты" : ""}</td></tr>`).join("")}</table>
      <p>Строка для таблицы результатов в плане проверки. Соответствие сегменту и замечания допишите вручную.</p>
      <textarea id="testRow" readonly>${esc(row)}</textarea>
      <div class="row end"><button class="ghost" data-m="copy">Скопировать строку</button><button class="primary" data-m="close">Закрыть</button></div>`);
    m.querySelector("[data-m=copy]").onclick = () => {
      const ta = m.querySelector("#testRow"); ta.select();
      copyText(ta.value).then((ok) => {
        if (!ok) { try { ok = document.execCommand("copy"); } catch (e) { ok = false; } }
        toast(ok ? "Строка скопирована." : "Скопировать не получилось: строка выделена, скопируйте её вручную.");
      });
    };
    m.querySelector("[data-m=close]").onclick = closeModal;
  }

  function renderTest() {
    const el = document.getElementById("testbar");
    const ts = ui.test;
    document.body.classList.toggle("test-on", !!ts);
    if (!ts) { el.hidden = true; el.innerHTML = ""; clearInterval(testTimer); testTimer = null; return; }
    const task = TEST_TASKS[ts.idx];
    const fmt = () => { const sec = Math.round((Date.now() - ts.t0) / 1000); return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`; };
    el.hidden = false;
    el.innerHTML = `
      <div class="test-head"><span>Проверка · ${esc(ts.code)} · задание ${ts.idx + 1} из ${TEST_TASKS.length}</span>
        <span class="test-time" id="testTime">${fmt()}</span>
        <button class="guide-x" data-t="stop" aria-label="Прервать проверку">×</button></div>
      ${ts.open ? `<p class="test-say">${task.say}</p>${task.pass ? `<p class="test-pass">Выполнено, если: ${task.pass}</p>` : ""}` : ""}
      <div class="row">
        ${task.moderator
          ? `<button class="small primary" data-t="brigade">Отправить блок за бригадира</button>`
          : `<button class="small primary" data-t="self">Сам</button><button class="small" data-t="hard">С трудом</button><button class="small" data-t="fail">Не выполнил</button>`}
        <button class="small" data-t="toggle">${ts.open ? "Скрыть задание" : "Показать задание"}</button>
      </div>`;
    el.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => {
      const a = b.dataset.t;
      if (a === "stop") { ui.test = null; render(); return; }
      if (a === "toggle") { ts.open = !ts.open; renderTest(); return; }
      if (a === "brigade") {
        withStateWrite(() => {
          const o = obj();
          const b2 = block(o, 2);
          if (b2.status === "work" || b2.status === "returned") {
            b2.photoList.forEach((name) => { if (!b2.photos[name]) b2.photos[name] = "demo"; });
            b2.status = "review"; b2.reviewAt = nowIso();
            addLog(o, `Фотоотчёт по блоку «${b2.name}» отправлен на приёмку`, "brigade");
            save();
          }
          testNext(null);
        });
        return;
      }
      testNext(a);
    }));
    clearInterval(testTimer);
    testTimer = setInterval(() => {
      const tEl = document.getElementById("testTime");
      if (!tEl) return;
      tEl.textContent = fmt();
      tEl.classList.toggle("over", Date.now() - ts.t0 > 60000);
    }, 1000);
  }

  function viewTariff() {
    const o = obj();
    const r = role();
    const cards = Object.keys(TARIFFS).map((key) => {
      const t = TARIFFS[key];
      let action = "";
      if (o.sub && o.sub.plan === key) action = `<span class="badge ok">Ваш тариф с ${fmtDate(o.sub.since).slice(0, 10)}</span>`;
      else if (r !== "customer") action = `<span class="state">Тариф выбирает заказчик.</span>`;
      else if (!o.approved) action = `<span class="state">Доступно после утверждения сметы.</span>`;
      else if (o.sub) action = `<button class="ghost" data-action="switch-plan" data-plan="${key}">Перейти на этот тариф</button>`;
      else action = `<button class="primary" data-action="subscribe" data-plan="${key}">Оплатить первый месяц</button>`;
      return `<article class="tariff ${o.sub && o.sub.plan === key ? "picked" : ""}">
        <h3>${t.name}</h3>
        <p class="tariff-price"><b>${money(t.price)}</b><span>в месяц</span></p>
        <ul class="variant-items">${t.feats.map((x) => `<li>${x}</li>`).join("")}</ul>
        <div class="row">${action}</div>
      </article>`;
    }).join("");
    return `
      <div class="card">
        <div class="card-head"><div><p class="eyebrow dark">Подписка</p><h2>${tgl("tariff", "Тариф заказчика")}</h2></div>
          <span class="badge">Оплата имитируется</span></div>
        ${reveal("tariff", `<p>Визуализация одной комнаты и смета по блокам — бесплатно. Подписка начинается после утверждения сметы и нужна, пока идут блоки. Платит заказчик, бригадир подключается бесплатно. Процент от сметы сервис не берёт.</p>`)}
        <div class="tariffs">${cards}</div>
      </div>`;
  }

  function viewMore() {
    const item = (tab, icon, title) => `
      <button class="more-item" data-action="goto" data-tab="${tab}">${ico(icon)}
        <span><strong>${title}</strong></span>${ico("arrow")}</button>`;
    return `<div class="card more">
      ${item("variants", "spark", "Варианты отделки")}
      ${item("metrics", "chart", "Показатели объекта")}
      ${item("log", "book", "Журнал объекта")}
      ${item("questionnaire", "form", "Анкета и черновое ТЗ")}
      ${item("tariff", "check", "Тариф и подписка")}
    </div>`;
  }

  function viewQuestionnaire() {
    const o = obj();
    const r = role();
    if (ui.newObject) {
      if (r !== "customer") return `<div class="card"><h2>Анкета предпочтений</h2><p>Анкету заполняет заказчик. Переключитесь на роль «Заказчик».</p></div>`;
      return questionnaireForm({}, "Новый объект: анкета предпочтений");
    }
    if (ui.editQuestionnaire && !o.approved && r === "customer") {
      return questionnaireForm(o.questionnaire || {}, "Изменить анкету");
    }
    const q = o.questionnaire;
    if (!q) return `<div class="card"><p>Для этого объекта анкеты нет.</p></div>`;
    const editBtn = !o.approved && r === "customer"
      ? `<button class="ghost" data-action="edit-q">Изменить анкету</button>`
      : (o.approved ? `<span class="state">Смета утверждена: решения по анкете меняются только карточкой изменения с ценой.</span>` : "");
    const chosen = VARIANTS.find((v) => ["chosen", "confirmed"].includes(variantState(o, v)));
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    return `
      <div class="card">
        <h2>Черновое ТЗ по анкете</h2>
        <dl class="spec">
          ${row("Квартира", `${esc(q.flat)}, ${esc(q.area)} м²`)}
          ${row("Помещения", q.rooms.map(esc).join(", "))}
          ${row("Стиль", esc(q.style))}
          ${chosen ? row("Вариант отделки", esc(chosen.name)) : ""}
          ${row("Главный приоритет", esc(q.priority))}
          ${row("Бюджет на работы", money(q.budget))}
          ${row("Срок заезда", fmtDate(q.moveIn))}
          ${row("Материалы", esc(q.materials) || "—")}
          ${row("Референсы", esc(q.references) || "—")}
          ${row("Блоки работ", o.blocks.map((b) => esc(b.name)).join("; "))}
        </dl>
        <div class="row">${!o.approved && r === "customer" && !o.variant
          ? `<button class="primary" data-action="goto" data-tab="variants">Дальше: фото комнаты и варианты</button>` : ""}${editBtn}</div>
        ${o.questionnaireVersions.length ? `<p>Сохранено прежних версий анкеты: ${o.questionnaireVersions.length}.</p>` : ""}
      </div>`;
  }

  function questionnaireForm(q, title) {
    const v = (k, d) => esc(q[k] != null ? q[k] : d);
    return `
      <div class="card">
        <h2>${title}</h2>
        <p>Поля со звёздочкой обязательны.</p>
        <form id="qForm" novalidate>
          <div class="field" data-f="flat"><label class="title">Квартира *</label>
            <select name="flat">${["Новостройка без отделки", "Новостройка с черновой отделкой", "Вторичное жильё"].map((x) =>
              `<option ${q.flat === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
          <div class="field" data-f="area"><label class="title">Площадь, м² *</label>
            <input type="number" name="area" min="1" step="0.1" value="${v("area", "")}"></div>
          <div class="field" data-f="rooms"><label class="title">Помещения в ремонте *</label>
            <div class="checks">${ROOMS.map((x) =>
              `<label><input type="checkbox" name="rooms" value="${x}" ${(q.rooms || []).includes(x) ? "checked" : ""}> ${x}</label>`).join("")}</div></div>
          <div class="field" data-f="style"><label class="title">Стиль *</label>
            <select name="style"><option value="">— выберите —</option>${STYLES.map((x) =>
              `<option ${q.style === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
          <div class="field" data-f="priority"><label class="title">Что для вас важнее всего *</label>
            <div class="checks">${PRIORITIES.map((x) =>
              `<label><input type="radio" name="priority" value="${x}" ${q.priority === x ? "checked" : ""}> ${x}</label>`).join("")}</div></div>
          <div class="field" data-f="budget"><label class="title">Бюджет на работы, ₽ *</label>
            <input type="text" name="budget" inputmode="numeric" value="${v("budget", "")}" placeholder="например, 1200000"></div>
          <div class="field" data-f="moveIn"><label class="title">Желаемый срок заезда *</label>
            <input type="date" name="moveIn" value="${v("moveIn", "")}"></div>
          <div class="field"><label class="title">Пожелания по материалам</label>
            <textarea name="materials">${v("materials", "")}</textarea></div>
          <div class="field"><label class="title">Референсы: ссылки или описание фото-примеров</label>
            <textarea name="references">${v("references", "")}</textarea></div>
          <div class="row"><button class="primary" type="submit">Отправить анкету</button>
            <button class="ghost" type="button" data-action="cancel-q">Отмена</button></div>
        </form>
      </div>`;
  }

  // ---------- обработчики ----------

  const WRITE_ACTIONS = new Set([
    "subscribe", "switch-plan", "comment", "invite", "room-demo", "pick-variant", "save-estimate",
    "approve", "confirm", "withdraw", "open-window", "close-window", "start", "demo-photo",
    "submit-review", "accept", "pay"
  ]);

  function bindView() {
    const view = document.getElementById("view");

    view.querySelectorAll("[data-action]").forEach((el) => el.addEventListener("click", () => {
      const { action, id } = el.dataset;
      if (!WRITE_ACTIONS.has(action)) { onAction(el); return; }
      const oid = obj().id;
      const actor = role();
      withStateWrite(() => {
        if (obj().id !== oid || role() !== actor) { toast(CONFLICT_MESSAGE); return; }
        if (action !== "confirm" && !el.isConnected) { toast(CONFLICT_MESSAGE); return; }
        if (action === "confirm" && !obj().changes.some((c) => c.id === Number(id))) { toast(CONFLICT_MESSAGE); return; }
        onAction(el);
      }, action === "confirm");
    }));

    const bs = document.getElementById("blockSelect");
    if (bs) bs.addEventListener("change", () => { ui.blockId = Number(bs.value); render(); });

    view.querySelectorAll("input[data-photo]").forEach((inp) => inp.addEventListener("change", () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const oid = obj().id;
      const bid = ui.blockId;
      const actor = role();
      const name = block(obj(), bid).photoList[Number(inp.dataset.photo)];
      readPhoto(f, (dataUrl) => withStateWrite(() => {
        const b = liveBlock(oid, bid);
        if (!b || !(b.status === "work" || b.status === "returned")) { toast("Блок уже отправлен на приёмку: снимок не добавлен."); render(); return; }
        b.photos[name] = dataUrl;
        addLog(liveObj(oid), `Добавлен снимок «${name}» по блоку «${b.name}»`, actor);
        save(); render();
      }, true));
    }));

    view.querySelectorAll("input[data-comment]").forEach((inp) => inp.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      const b = view.querySelector(`[data-action="comment"][data-id="${inp.dataset.comment}"]`);
      if (b) b.click();
    }));

    view.querySelectorAll(".ba-range").forEach((rng) => rng.addEventListener("input", () => {
      rng.parentElement.style.setProperty("--cut", rng.value + "%");
    }));

    view.querySelectorAll("input[data-buy]").forEach((cb) => cb.addEventListener("change", () => withStateWrite(() => {
      const o = obj();
      const b = block(o, ui.blockId);
      const tpl = TEMPLATES.find((x) => x.key === b.key) || {};
      const name = (tpl.materials || [])[Number(cb.dataset.buy)];
      b.bought = b.bought || {};
      b.bought[name] = cb.checked;
      addLog(o, `${cb.checked ? "Куплено" : "Снята отметка «куплено»"}: ${name} (блок «${b.name}»)`);
      save(); render();
    })));

    const rp = document.getElementById("roomPhotoInput");
    if (rp) rp.addEventListener("change", () => {
      const f = rp.files && rp.files[0];
      if (!f) return;
      const oid = obj().id;
      readPhoto(f, (dataUrl) => withStateWrite(() => {
        const o = liveObj(oid);
        if (!o) { render(); return; }
        o.roomPhoto = dataUrl;
        addLog(o, "Загружено фото комнаты для визуализации", "customer");
        save(); render();
      }, true), 640);
    });

    const cf = document.getElementById("changeForm");
    if (cf) {
      const sel = cf.querySelector("select[name=blockId]");
      const hint = () => {
        const b = block(obj(), ui.draftChange && ui.draftChange.replaces ? ui.draftChange.blockId : sel.value);
        if (!b) { document.getElementById("timingHint").innerHTML = ""; return; }
        document.getElementById("timingHint").innerHTML = b.status === "planned"
          ? `<p class="note info">Блок ещё не начат: правка попадёт в долю «до начала блока».</p>`
          : `<p class="note">Блок уже идёт: правка возможна только карточкой с ценой и будет отмечена как «во время блока».</p>`;
      };
      sel.addEventListener("change", hint);
      hint();
      cf.addEventListener("submit", (e) => {
        e.preventDefault();
        withStateWrite(() => { if (cf.isConnected) onChangeSubmit(cf); });
      });
    }

    const qf = document.getElementById("qForm");
    if (qf) qf.addEventListener("submit", (e) => {
      e.preventDefault();
      withStateWrite(() => { if (qf.isConnected) onQuestionnaireSubmit(qf); });
    });
  }

  function onAction(el) {
    const a = el.dataset.action;
    const o = obj();
    const id = Number(el.dataset.id);

    if (a === "goto") {
      ui.tab = el.dataset.tab; ui.newObject = false; ui.editQuestionnaire = false;
      render(); window.scrollTo(0, 0); return;
    }
    if (a === "open-block") {
      ui.blockId = id; ui.tab = "blocks";
      render(); window.scrollTo(0, 0); return;
    }
    if (a === "download-log") { downloadJournal(o); return; }
    if (a === "toggle") {
      const k = el.dataset.key;
      ui.open[k] = !ui.open[k];
      const fields = readViewFields();
      render(); restoreViewFields(fields); return;
    }
    if (a === "subscribe" || a === "switch-plan") {
      const plan = el.dataset.plan;
      if (role() !== "customer" || !TARIFFS[plan] || !o.approved) { toast("Подписку оформляет заказчик после утверждения сметы."); return; }
      if (a === "subscribe") {
        o.sub = { plan, since: nowIso() };
        addLog(o, `Оформлена подписка «${TARIFFS[plan].name}»: ${money(TARIFFS[plan].price)} в месяц (имитация оплаты)`);
        toast("Подписка оформлена. Можно начинать ремонт по блокам.");
        ui.tab = "status";
      } else {
        o.sub.plan = plan;
        addLog(o, `Тариф изменён на «${TARIFFS[plan].name}»: ${money(TARIFFS[plan].price)} в месяц (имитация)`);
        toast(`Тариф изменён: «${TARIFFS[plan].name}».`);
      }
    }
    if (a === "regen") {
      if (role() !== "customer") { toast("Варианты запрашивает заказчик."); return; }
      if (!o.sub) { toast("Другие варианты доступны по подписке: её оформляют после утверждения сметы."); return; }
      if (o.sub.plan === "base" && (o.regens || 0) >= 1) { toast("На тарифе «Ремонт» одна замена вариантов. Без ограничений — на тарифе «Ремонт + Дизайн»."); return; }
      if (ui.generating) return;
      ui.generating = true; render();
      setTimeout(() => {
        ui.generating = false;
        withStateWrite(() => {
          const cur = liveObj(o.id);
          if (!cur || !cur.sub || (cur.sub.plan === "base" && (cur.regens || 0) >= 1)) { render(); return; }
          cur.regens = (cur.regens || 0) + 1;
          cur.variantSet = (cur.variantSet || 1) === 1 ? 2 : 1;
          addLog(cur, `Показаны другие варианты отделки (имитация), замен: ${cur.regens}`, "customer");
          save(); render();
        }, true);
      }, 1700);
      return;
    }
    if (a === "comment") {
      const c = o.changes.find((x) => x.id === id);
      const inp = document.querySelector(`input[data-comment="${id}"]`);
      const text = inp ? inp.value.trim() : "";
      if (!text) { toast("Напишите вопрос или комментарий."); return; }
      c.comments = c.comments || [];
      c.comments.push({ role: role(), text, ts: nowIso() });
      addLog(o, `Комментарий к изменению №${c.id}: ${text}`);
    }
    if (a === "zoom") {
      const b = block(o, ui.blockId);
      const i = Number(el.dataset.idx);
      const name = b.photoList[i];
      const v = b.photos[name];
      const tpl = TEMPLATES.find((x) => x.key === b.key) || {};
      const hint = (tpl.checks || [])[i];
      const m = openModal(`<h3>${esc(name)}</h3>
        <div class="zoom-img">${v === "demo" ? demoPhotoSvg(b.key, i) : `<img src="${v}" alt="${esc(name)}">`}</div>
        ${hint ? `<p><strong>Должно быть видно:</strong> ${esc(hint)}</p>` : ""}
        ${v === "demo" ? `<p>Это условная иллюстрация: в прототипе вместо снимка можно поставить демо-снимок.</p>` : ""}
        <div class="row end"><button class="primary" data-m="close">Закрыть</button></div>`);
      m.querySelector("[data-m=close]").onclick = closeModal;
      return;
    }
    if (a === "invite") {
      const link = location.href.split("#")[0].split("?")[0] + "#invite-" + o.id;
      o.invitedAt = nowIso();
      addLog(o, "Бригадиру отправлена ссылка-приглашение (имитация)");
      save(); render();
      copyText(link).then((ok) => toast((ok ? "Ссылка-приглашение скопирована. " : "Приглашение отмечено в журнале. ")
        + "В прототипе обе роли на одном устройстве: переключитесь на «Бригадир»."));
      return;
    }
    if (a === "room-demo") {
      o.roomPhoto = "demo";
      addLog(o, "Добавлено демо-фото комнаты для визуализации");
    }
    if (a === "gen-variants") {
      if (ui.generating) return;
      ui.generating = true; render();
      setTimeout(() => {
        ui.generating = false;
        withStateWrite(() => {
          const cur = liveObj(o.id);
          if (!cur || cur.variantsReady) { render(); return; }
          cur.variantsReady = true;
          addLog(cur, "По фото комнаты показаны три варианта отделки (имитация)", "customer");
          save(); render();
        }, true);
      }, 1700);
      return;
    }
    if (a === "pick-variant") {
      const v = VARIANTS.find((x) => x.key === el.dataset.key);
      const fb = o.blocks.find((x) => x.key === "finish");
      if (!v || role() !== "customer") { toast("Вариант выбирает заказчик."); return; }
      if (!o.approved) {
        o.variant = v.key;
        addLog(o, `Выбран вариант отделки «${v.name}» по визуализации`);
        toast("Вариант выбран и добавлен в черновое ТЗ.");
      } else {
        if (needsSub(o)) {
          toast("Смета утверждена: вариант меняется карточкой изменения, для неё нужна подписка.");
          ui.tab = "tariff"; render(); window.scrollTo(0, 0); return;
        }
        if (!fb || fb.status === "topay" || fb.status === "paid") { toast("Блок отделки уже закрыт: вариант изменить нельзя."); return; }
        if (o.changes.some((c) => c.status === "pending" && changeVariant(o, c))) { toast("Карточка с вариантом уже ждёт подтверждения второй стороны."); return; }
        const prev = o.changes.filter((c) => c.status === "confirmed" && changeVariant(o, c)).sort((x, y) => y.id - x.id)[0];
        const newId = o.changes.reduce((m, c) => Math.max(m, c.id), 0) + 1;
        const ref = variantBase(o);
        const price = v.delta - ref.delta;
        const delay = v.delay - ref.delay;
        const error = changeLimitError(o, fb, price, delay, prev);
        if (error) { toast(error); return; }
        o.changes.push({ id: newId, blockId: fb.id, what: `Вариант отделки «${v.name}» по визуализации: ${v.desc.toLowerCase()}`,
          price, delay, by: "customer", status: "pending", beforeStart: false,
          replaces: prev ? prev.id : null, created: nowIso(), decided: null, variant: v.key });
        addLog(o, `Предложено изменение №${newId} по блоку «${fb.name}»: вариант отделки «${v.name}», ${signedMoney(price)}, срок ${signedDays(delay)}`);
        toast(`Карточка №${newId} отправлена бригадиру: он подтверждает, что вариант выполним.`);
      }
    }
    if (a === "save-estimate") {
      document.querySelectorAll("input[data-plan]").forEach((i) => { block(o, i.dataset.plan).plan = Math.max(0, sumMoney([i.value])); });
      document.querySelectorAll("input[data-days]").forEach((i) => { block(o, i.dataset.days).days = Math.max(0, Math.round(Number(i.value) || 0)); });
      const t = totals(o);
      addLog(o, `Внесены цены и сроки по блокам: ${money(t.plan)}, ${t.days} дн.`);
      toast(o.blocks.every((b) => b.plan > 0 && b.days > 0)
        ? "Цены и сроки сохранены. Теперь смету утверждает заказчик."
        : "Сохранено. Заполните цену и срок по всем блокам — иначе заказчик не сможет утвердить смету.");
    }
    if (a === "approve") {
      const t = totals(o);
      o.approved = true;
      o.startDate = nowIso().slice(0, 10);
      addLog(o, `Смета по блокам утверждена: ${money(t.plan)}, ${t.days} дн.`);
      toast("Смета утверждена. Дальше — только карточки изменений.");
    }
    if (a === "reject") {
      const c = o.changes.find((x) => x.id === id);
      const actor = role();
      if (c.by === actor) { toast("Свою карточку подтверждает вторая сторона."); return; }
      askText(`Отклонить изменение №${c.id}`, "Причина отказа — её увидит вторая сторона. Можно не указывать.", "Отклонить", "", true).then((note) => {
        if (note == null) return;
        withStateWrite(() => {
          const cur = liveObj(o.id);
          const card = cur ? cur.changes.find((x) => x.id === id) : null;
          if (!card || card.status !== "pending") { toast("Пока вы писали, по карточке уже принято решение."); render(); return; }
          card.status = "rejected"; card.decided = nowIso(); card.rejectReason = note;
          addLog(cur, `Изменение №${card.id} отклонено: в смету не входит${note ? `. Причина: ${note}` : ""}`, actor);
          save(); render();
        }, true);
      });
      return;
    }
    if (a === "confirm") {
      const c = o.changes.find((x) => x.id === id);
      const b = block(o, c.blockId);
      if (c.by === role()) { toast("Свою карточку подтверждает вторая сторона."); return; }
      if (c.status !== "pending") { toast("По этой карточке решение уже принято."); render(); return; }
      if (b.status === "topay" || b.status === "paid") { toast("Блок уже закрыт: изменение по нему не принимается."); return; }
      const old = c.replaces ? o.changes.find((x) => x.id === c.replaces) : null;
      if (c.replaces && (!old || old.status !== "confirmed")) { toast(`Карточка №${c.replaces} уже заменена другой: эту карточку можно только отклонить.`); return; }
      const error = changeLimitError(o, b, c.price, c.delay, old);
      if (error) { toast(error); return; }
      if (old) old.status = "replaced";
      c.status = "confirmed";
      c.decided = nowIso();
      c.beforeStart = b.status === "planned";
      addLog(o, `Изменение №${c.id} подтверждено ${c.beforeStart ? "до начала блока" : "во время блока"}: ${signedMoney(c.price)}, срок ${signedDays(c.delay)}`);
    }
    if (a === "withdraw") {
      const c = o.changes.find((x) => x.id === id);
      if (c.status !== "pending" || c.by !== role()) { toast("Отозвать можно только свою карточку, пока по ней нет решения."); render(); return; }
      c.status = "withdrawn"; c.decided = nowIso();
      addLog(o, `Изменение №${c.id} отозвано автором`);
    }
    if (a === "fix") {
      const c = o.changes.find((x) => x.id === id);
      const waitingFix = o.changes.find((x) => x.replaces === c.id && x.status === "pending");
      if (waitingFix) { toast(`Карточку уже исправляет карточка №${waitingFix.id}: она ждёт подтверждения.`); return; }
      ui.draftChange = { replaces: c.id, blockId: c.blockId, what: c.what, price: c.price, delay: c.delay };
      render(); window.scrollTo(0, 0); return;
    }
    if (a === "cancel-draft") { ui.draftChange = null; render(); return; }
    if (a === "open-window") {
      const b = block(o, ui.blockId);
      b.window = "open";
      addLog(o, `По блоку «${b.name}» открыто окно правок, отправлен список закупки`);
      toast("Окно правок открыто: заказчик увидит список закупки.");
    }
    if (a === "close-window") {
      const b = block(o, ui.blockId);
      const waiting = o.changes.filter((c) => c.blockId === b.id && c.status === "pending");
      if (waiting.length) { toast(`Сначала решите по карточкам: ${waiting.map((c) => "№" + c.id).join(", ")}.`); return; }
      b.window = "closed";
      addLog(o, `Окно правок по блоку «${b.name}» закрыто: правок больше нет`);
    }
    if (a === "propose") {
      ui.draftChange = { blockId: id }; ui.tab = "changes";
      render(); window.scrollTo(0, 0); return;
    }
    if (a === "start") {
      const b = block(o, ui.blockId);
      const waiting = o.changes.filter((c) => c.blockId === b.id && c.status === "pending");
      if (b.window !== "closed") { toast("Сначала заказчик закрывает окно правок по этому блоку."); return; }
      if (waiting.length) { toast(`По блоку есть карточки без решения: ${waiting.map((c) => "№" + c.id).join(", ")}.`); return; }
      b.status = "work";
      addLog(o, `Начат блок «${b.name}»`);
    }
    if (a === "demo-photo") {
      const b = block(o, ui.blockId);
      const name = b.photoList[Number(el.dataset.idx)];
      b.photos[name] = "demo";
      addLog(o, `Добавлен демо-снимок «${name}» по блоку «${b.name}»`);
    }
    if (a === "submit-review") {
      const b = block(o, ui.blockId);
      if (photosMissing(b).length) { toast("Не все обязательные снимки загружены."); return; }
      b.status = "review"; b.reviewAt = nowIso();
      addLog(o, `Фотоотчёт по блоку «${b.name}» отправлен на приёмку`);
    }
    if (a === "accept") {
      const b = block(o, ui.blockId);
      const waiting = o.changes.filter((c) => c.blockId === b.id && c.status === "pending");
      if (waiting.length) { toast(`Сначала подтвердите или отклоните изменения по блоку: ${waiting.map((c) => "№" + c.id).join(", ")}.`); return; }
      b.status = "topay"; b.acceptedAt = nowIso();
      addLog(o, `Блок «${b.name}» принят, к оплате ${money(blockTotal(o, b))}`);
    }
    if (a === "return") {
      const b = block(o, ui.blockId);
      askText("Вернуть блок с замечанием", "Что нужно исправить? Замечание увидит бригадир.", "Вернуть блок",
        "Чтобы вернуть блок, напишите замечание.").then((note) => {
        if (note == null) return;
        withStateWrite(() => {
          const cur = liveBlock(o.id, b.id);
          if (!cur || cur.status !== "review") { toast("Пока вы писали, блок изменился: проверьте его статус."); render(); return; }
          cur.status = "returned"; cur.returnNote = note;
          addLog(liveObj(o.id), `Блок «${cur.name}» возвращён с замечанием: ${note}`, "customer");
          save(); render();
        }, true);
      });
      return;
    }
    if (a === "pay") {
      const b = block(o, ui.blockId);
      b.status = "paid"; b.paidAt = nowIso(); b.paidSum = blockTotal(o, b);
      addLog(o, `Блок «${b.name}» оплачен: ${money(b.paidSum)} (имитация оплаты)`);
    }
    if (a === "edit-q") { ui.editQuestionnaire = true; render(); return; }
    if (a === "cancel-q") { ui.newObject = false; ui.editQuestionnaire = false; render(); return; }

    save(); render();
  }

  function onChangeSubmit(f) {
    const o = obj();
    const d = ui.draftChange || {};
    const blockId = d.replaces ? d.blockId : Number(f.blockId.value);
    const what = f.what.value.trim();
    const price = sumMoney([f.price.value]);
    const delay = Math.round(Number(f.delay.value) || 0);
    if (!what) { toast("Опишите, что меняется."); return; }
    if (f.price.value === "" || !Number.isFinite(price)) { toast("Укажите цену изменения, даже если она 0 ₽."); return; }
    if (f.price.validity.stepMismatch) { toast("Укажите цену с точностью до копейки."); return; }
    const b = block(o, blockId);
    if (!b || b.status === "topay" || b.status === "paid") {
      ui.draftChange = null; render();
      toast("Блок уже закрыт: изменение по нему не принимается."); return;
    }
    const old = d.replaces ? o.changes.find((c) => c.id === d.replaces) : null;
    if (d.replaces && (!old || old.status !== "confirmed")) {
      ui.draftChange = null; render();
      toast(`Карточка №${d.replaces} уже не действует: исправлять нечего.`); return;
    }
    const waitingFix = d.replaces ? o.changes.find((c) => c.replaces === d.replaces && c.status === "pending") : null;
    if (waitingFix) { toast(`Карточку уже исправляет карточка №${waitingFix.id}: она ждёт подтверждения.`); return; }
    const error = changeLimitError(o, b, price, delay, old);
    if (error) { toast(error); return; }
    const id = o.changes.reduce((m, c) => Math.max(m, c.id), 0) + 1;
    o.changes.push({ id, blockId, what, price, delay, variant: old ? changeVariant(o, old) : null, by: role(), status: "pending", beforeStart: false,
      replaces: d.replaces || null, created: nowIso(), decided: null });
    addLog(o, `Предложено изменение №${id}${d.replaces ? ` (исправляет №${d.replaces})` : ""} по блоку «${block(o, blockId).name}»: ${what}, ${signedMoney(price)}, срок ${signedDays(delay)}`);
    ui.draftChange = null;
    save(); render();
    toast(`Карточка №${id} отправлена: ждёт подтверждения второй стороны.`);
  }

  function onQuestionnaireSubmit(f) {
    const q = {
      flat: f.flat.value,
      area: Number(String(f.area.value).replace(",", ".")),
      rooms: Array.from(f.querySelectorAll("input[name=rooms]:checked")).map((x) => x.value),
      style: f.style.value,
      priority: (f.querySelector("input[name=priority]:checked") || {}).value || "",
      budget: Number(String(f.budget.value).replace(/\s/g, "")),
      moveIn: f.moveIn.value,
      materials: f.materials.value.trim(),
      references: f.references.value.trim()
    };
    const errors = {};
    if (!(q.area > 0)) errors.area = "Укажите площадь числом.";
    if (!q.rooms.length) errors.rooms = "Отметьте хотя бы одно помещение.";
    if (!q.style) errors.style = "Выберите стиль или вариант «Пока не выбран».";
    if (!q.priority) errors.priority = "Выберите главный приоритет.";
    if (!(q.budget > 0) || !/^\d+$/.test(String(f.budget.value).replace(/\s/g, ""))) errors.budget = "Бюджет — целое число в рублях, без букв.";
    if (!q.moveIn) errors.moveIn = "Укажите желаемый срок заезда.";

    f.querySelectorAll(".field").forEach((el) => { el.classList.remove("error"); const m = el.querySelector(".err"); if (m) m.remove(); });
    if (Object.keys(errors).length) {
      Object.entries(errors).forEach(([k, msg]) => {
        const el = f.querySelector(`.field[data-f=${k}]`);
        el.classList.add("error");
        el.insertAdjacentHTML("beforeend", `<div class="err">${msg}</div>`);
      });
      toast("Анкета не отправлена: исправьте отмеченные поля. Ответы сохранены в форме.");
      return;
    }

    if (ui.newObject) {
      state.seq = (state.seq || 1) + 1;
      const id = "obj-" + Date.now();
      const blocks = blocksFor(q, []);
      const o = { id, title: `Объект ${state.seq - 1} · ${q.flat.toLowerCase()}, ${q.area} м²`, isDemo: false, approved: false,
        questionnaire: q, questionnaireVersions: [], blocks, changes: [], log: [] };
      state.objects[id] = o; state.order.push(id); state.current = id;
      addLog(o, `Анкета заполнена, по ней составлен список из ${blocks.length} блоков`);
      ui.newObject = false;
      ui.blockId = null; ui.draftChange = null;
      ui.tab = "questionnaire";
      save(); render();
      toast("Анкета отправлена. Черновое ТЗ готово, цены по блокам вносит бригадир.");
      return;
    }

    const o = obj();
    if (o.questionnaire) o.questionnaireVersions.push({ savedAt: nowIso(), data: o.questionnaire });
    o.questionnaire = q;
    o.blocks = blocksFor(q, o.blocks); // список блоков пересобираем по новым ответам, уже внесённые цены и сроки сохраняем
    addLog(o, `Анкета изменена до утверждения сметы, прежняя версия сохранена; блоков в списке: ${o.blocks.length}`);
    ui.editQuestionnaire = false;
    save(); render();
    toast("Анкета обновлена, прежняя версия сохранена.");
  }

  function blocksFor(q, prev) {
    return TEMPLATES
      .filter((t) => !t.room || (t.room === "bath" && q.rooms.includes("Санузел"))
        || (t.room === "wet" && (q.rooms.includes("Санузел") || q.rooms.includes("Кухня"))))
      .map((t, i) => {
        const old = prev.find((b) => b.key === t.key);
        return { id: i + 1, key: t.key, name: t.name, plan: old ? old.plan : 0, days: old ? old.days : 0,
          status: "planned", photos: {}, photoList: t.photos.slice() };
      });
  }

  function readPhoto(file, cb, maxSide) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = maxSide || 360;
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        cb(c.toDataURL("image/jpeg", 0.6));
      };
      img.onerror = () => toast("Не удалось прочитать файл как изображение.");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ---------- верхняя панель ----------

  document.querySelectorAll(".role-btn").forEach((b) => b.addEventListener("click", () => withStateWrite(() => {
    state.role = b.dataset.role; ui.draftChange = null; save(); render();
  })));
  document.querySelectorAll("#tabs button, #bottomNav button").forEach((b) => b.addEventListener("click", () => {
    ui.tab = b.dataset.tab; ui.newObject = false; ui.editQuestionnaire = false; render(); window.scrollTo(0, 0);
  }));
  document.getElementById("objectSelect").addEventListener("change", (e) => {
    const id = e.target.value;
    withStateWrite(() => {
      state.current = id; ui.blockId = null; ui.draftChange = null; ui.newObject = false; ui.editQuestionnaire = false; ui.open = {}; save(); render();
    });
  });
  document.getElementById("newObjectBtn").addEventListener("click", () => {
    const openQuestionnaire = () => { ui.newObject = true; ui.tab = "questionnaire"; render(); };
    if (role() === "customer" || ROLE_FIXED) { openQuestionnaire(); return; }
    withStateWrite(() => { state.role = "customer"; save(); openQuestionnaire(); });
  });
  document.getElementById("resetBtn").addEventListener("click", () => {
    askConfirm("Сбросить демо?", "Прототип вернётся к исходному демо-объекту. Созданные объекты и снимки будут удалены из этого браузера.", "Сбросить").then((yes) => {
      if (!yes) return;
      withStateWrite(() => {
        state = freshState(); ui = freshUi();
        save(); render(); window.scrollTo(0, 0);
      });
    });
  });

  document.getElementById("guideBtn").addEventListener("click", () => {
    askConfirm("Показать сценарий?", "Сценарий идёт на демо-объекте с начала: прототип вернётся к исходному состоянию, созданные объекты будут удалены из этого браузера.", "Начать", true).then((yes) => {
      if (!yes) return;
      guideGo(0, true);
    });
  });

  // другое окно того же браузера изменило объект: перечитываем состояние и не теряем то, что человек печатает
  // поля экрана, которые человек мог заполнить и ещё не сохранить
  function fieldKey(el) {
    const form = el.closest("form");
    const base = (form ? form.id : "") + "|";
    if (el.type === "file" || el.type === "range") return null;
    if (el.type === "checkbox" || el.type === "radio") return el.name ? base + el.name + "=" + el.value : null;
    if (el.name) return base + el.name;
    if (el.dataset.comment) return base + "comment" + el.dataset.comment;
    if (el.dataset.plan) return base + "plan:" + el.dataset.blockKey;
    if (el.dataset.days) return base + "days:" + el.dataset.blockKey;
    return null;
  }
  function viewFields() { return Array.from(document.querySelectorAll("#view input, #view select, #view textarea")); }

  function readViewFields() {
    const keep = new Map();
    viewFields().forEach((el) => {
      const key = fieldKey(el);
      if (!key || el.disabled) return;
      if (el.type === "checkbox" || el.type === "radio") {
        if (el.checked !== el.defaultChecked) keep.set(key, el.checked);
      } else if (el.tagName === "SELECT") {
        const selected = Array.from(el.options).find((option) => option.defaultSelected) || el.options[0];
        if (selected && el.value !== selected.value) keep.set(key, el.value);
      } else if (el.value !== el.defaultValue) {
        keep.set(key, el.value);
      }
    });
    const active = document.activeElement && document.activeElement.closest("#view") ? document.activeElement : null;
    const focused = active && active.matches("input, select, textarea") ? fieldKey(active) : null;
    const caret = focused && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
    return { keep, focused, caret };
  }

  function restoreViewFields({ keep, focused, caret }) {
    viewFields().forEach((el) => {
      const key = fieldKey(el);
      if (!key || el.disabled) return;
      if (keep.has(key)) {
        const value = keep.get(key);
        if (el.type === "checkbox" || el.type === "radio") el.checked = value;
        else if (el.tagName !== "SELECT" || Array.from(el.options).some((option) => option.value === value)) el.value = value;
      }
      if (key === focused) {
        el.focus();
        if (caret) el.setSelectionRange(caret[0], caret[1]);
      }
    });
    const sel = document.querySelector("#changeForm select[name=blockId]");
    if (sel) sel.dispatchEvent(new Event("change"));
  }

  function syncFromStorage(notify, prevId = state.current) {
    const prevLen = state.objects[prevId]?.log.length || 0;
    const fields = readViewFields();
    state = load();
    const sameObject = state.current === prevId;
    if (!sameObject) {
      // второе окно открыло другой объект или сбросило демо: черновик и выбранный блок относились к прежнему
      ui.blockId = null; ui.draftChange = null; ui.newObject = false; ui.editQuestionnaire = false; ui.open = {};
    }
    render();
    if (sameObject) restoreViewFields(fields);
    const o = obj();
    if (notify && o && sameObject && o.log.length > prevLen) {
      const last = o.log[o.log.length - 1];
      if (last.role !== role()) toast(`${roleName(last.role)}: ${last.text}`);
    }
  }

  window.addEventListener("storage", (e) => {
    if (e.key !== STORAGE_KEY && e.key !== null) return;
    if (localStorage.getItem(STORAGE_KEY) !== storedRaw) syncFromStorage(true);
  });

  const splitBtn = document.getElementById("splitBtn");
  splitBtn.href = "split.html" + (AB ? "?ab=" + AB : "");
  const phoneBtn = document.getElementById("phoneBtn");
  phoneBtn.href = "split.html?one=customer" + (AB ? "&ab=" + AB : "");

  document.getElementById("stripToggle").addEventListener("click", (e) => {
    const open = document.querySelector(".demo-strip").classList.toggle("open");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });

  document.getElementById("testBtn").addEventListener("click", () => {
    const m = openModal(`<h3>Проверка с заказчиком</h3>
      <p>Шесть заданий из плана проверки. Таймер считает время на задание, вы отмечаете результат. Демо вернётся к исходному состоянию, созданные объекты будут удалены из этого браузера. ${showPaymentBreakdown ? "" : "План рассчитан на экран оплаты B: откройте index.html?ab=breakdown."}</p>
      <input type="text" id="testCode" value="У-1" aria-label="Код участника">
      <div class="row end"><button class="ghost" data-m="no">Отмена</button><button class="primary" data-m="yes">Начать</button></div>`);
    m.querySelector("[data-m=no]").onclick = closeModal;
    m.querySelector("[data-m=yes]").onclick = () => {
      const code = (m.querySelector("#testCode").value || "").trim() || "У-1";
      closeModal(); testStart(code);
    };
  });

  render();

  const WELCOME_KEY = "rekva_welcome_v1";
  let seen = false;
  try { seen = !!localStorage.getItem(WELCOME_KEY); } catch (e) { seen = true; }
  if (!seen && !EMBED) {
    const m = openModal(`<h3>РеКва · прототип</h3>
      <p>Сервис для заказчика, который делает ремонт с нанятой бригадой. Каждая правка получает цену и срок и подтверждается обеими сторонами до работ, а блок оплачивается после фотоотчёта.</p>
      <p>В прототипе настоящие правила: смета по блокам, карточки изменений, приёмка и журнал. Оплата и облачное хранение фото имитируются. Генерация по фото доступна через локальный сервер. Роли заказчика и бригадира переключаются вверху.</p>
      <div class="row end"><button class="ghost" data-m="self">Смотреть самому</button><button class="primary" data-m="guide">Показать сценарий</button></div>`);
    const done = () => { try { localStorage.setItem(WELCOME_KEY, "1"); } catch (e) { /* без хранилища просто покажем ещё раз */ } closeModal(); };
    m.querySelector("[data-m=self]").onclick = done;
    m.querySelector("[data-m=guide]").onclick = () => {
      done();
      guideGo(0, true);
    };
  }
})();
