/**
 * Fichaje desde el móvil. Página aparte de la app de coordinación porque entra todo el
 * personal con su cuenta del portal: solo usa las funciones fichaje_* (ver
 * supabase/tables/fichajes.sql), que devuelven únicamente lo de quien ha iniciado sesión.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const todayIso = () =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
  const toDate = (iso) => new Date(`${iso}T12:00:00Z`);
  const addDays = (iso, days) => {
    const date = toDate(iso);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const hhmm = (value) => String(value ?? "").slice(0, 5);
  const dayTitle = (iso) =>
    new Intl.DateTimeFormat("es-ES", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(toDate(iso));

  let supabase = null;
  let currentDay = todayIso();
  let dayData = null;
  let editing = null;
  let loadToken = 0;

  function setStatus(message = "", isError = false) {
    $("status").textContent = message;
    $("status").classList.toggle("error", isError);
  }

  function show(view) {
    ["login-view", "choose-view", "day-view", "month-view"].forEach((id) => {
      $(id).hidden = id !== view;
    });
    $("back-button").hidden = view !== "day-view" && view !== "month-view";
    $("logout-button").hidden = view === "login-view";
    $("add-button").hidden = view === "login-view";
  }

  async function rpc(name, params) {
    const { data, error } = await supabase.rpc(name, params);
    if (error) throw new Error(error.message);
    return data;
  }

  // ---- Pantalla de elección -------------------------------------------------

  async function openChoose() {
    // Quien venía del listado sin sesión vuelve a él al entrar.
    if (new URLSearchParams(window.location.search).get("volver") === "listado") {
      window.location.replace("./listado.html");
      return;
    }
    show("choose-view");
    setStatus();
    void showListLink();
    const button = $("choose-schedule");
    const hint = $("choose-schedule-hint");
    button.disabled = true;
    hint.textContent = "Comprobando…";

    try {
      const today = todayIso();
      const months = [today];
      // Los días 1 y 2 aún se puede fichar el mes anterior.
      if (Number(today.slice(8)) < 3) months.push(addDays(`${today.slice(0, 7)}-01`, -1));
      const results = await Promise.all(months.map((p_mes) => rpc("fichaje_mi_mes", { p_mes })));
      const hasSchedule = results.some(
        (month) => month.dias_con_horario.length || month.filas.length,
      );
      button.disabled = !hasSchedule;
      hint.textContent = hasSchedule ? "Fichar mis actividades y turnos" : "Sin horario este mes";
    } catch (error) {
      hint.textContent = "No disponible";
      setStatus(error.message, true);
    }
  }

  // El listado de todos lee lo mismo que Control personal: mismo permiso.
  async function showListLink() {
    try {
      $("choose-list").hidden = !(await rpc("can_access_coordinacion_pestana", { p_pestana: "control" }));
    } catch (_error) {
      $("choose-list").hidden = true;
    }
  }

  // ---- Pantalla del día -----------------------------------------------------

  // Cada turno previsto, con su fichaje si lo tiene; detrás, los fichajes sin turno.
  function buildShifts(data) {
    const byId = new Map(data.fichajes.map((row) => [row.id, row]));
    const used = new Set();
    const shifts = data.horario.map((slot) => {
      const entry = byId.get(slot.fichaje_id) ?? null;
      if (entry) used.add(entry.id);
      return { slot, entry };
    });
    data.fichajes
      .filter((row) => !used.has(row.id))
      .forEach((entry) => shifts.push({ slot: null, entry }));
    const start = (shift) => (shift.entry ?? shift.slot).hora_inicio;
    return shifts.sort((a, b) => start(a).localeCompare(start(b)));
  }

  function textElement(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  }

  function renderDay() {
    const list = $("day-list");
    list.replaceChildren();
    $("closed-note").hidden = !dayData.cerrado;

    const shifts = buildShifts(dayData);
    if (!shifts.length) {
      list.append(textElement("li", "hint", "No tienes horario ni fichajes este día."));
      return;
    }

    shifts.forEach((shift) => {
      const row = shift.entry ?? shift.slot;
      const button = document.createElement("button");
      button.type = "button";
      let badge = currentDay > todayIso() ? "Sin prever" : "Sin fichar";
      if (shift.entry) {
        const forecast = shift.entry.estado === "prevision";
        button.className = forecast ? "forecast" : "done";
        badge = forecast ? "Previsión" : "Fichado";
        if (shift.entry.editado) badge += " · editado";
      }

      const top = textElement("span", "shift-top", "");
      top.append(
        textElement("span", "shift-hours", `${hhmm(row.hora_inicio)} – ${hhmm(row.hora_fin)}`),
        textElement("span", "badge", badge),
      );
      const place = [row.puesto, row.instalacion ?? row.centro].filter(Boolean).join(" · ");
      button.append(top, textElement("span", "shift-place", place));
      button.disabled = dayData.cerrado && !shift.entry;
      button.addEventListener("click", () => openSheet(shift));

      const item = document.createElement("li");
      item.append(button);
      list.append(item);
    });
  }

  async function loadDay(iso) {
    currentDay = iso;
    const token = ++loadToken;
    show("day-view");
    $("day-title").textContent = dayTitle(iso);
    $("today-button").hidden = iso === todayIso();
    $("day-list").replaceChildren();
    $("closed-note").hidden = true;
    setStatus("Cargando…");
    try {
      const data = await rpc("fichaje_mi_dia", { p_fecha: iso });
      if (token !== loadToken) return;
      dayData = data;
      setStatus();
      renderDay();
    } catch (error) {
      if (token === loadToken) setStatus(error.message, true);
    }
  }

  // ---- Panel de fichaje -----------------------------------------------------

  function formChanged() {
    const { entry } = editing;
    return (
      $("start-time").value !== hhmm(entry.hora_inicio) ||
      $("end-time").value !== hhmm(entry.hora_fin) ||
      $("day-type").value !== entry.tipo_jornada ||
      $("comment").value.trim() !== (entry.observacion ?? "")
    );
  }

  const isPastEntry = () => editing.entry?.estado === "fichaje" && currentDay < todayIso();

  function syncSheet() {
    const { entry } = editing;
    const future = currentDay > todayIso();
    const confirming = entry?.estado === "prevision" && !future;
    let label = future ? "Guardar previsión" : "Fichar";
    if (entry) label = confirming ? "Confirmar fichaje" : "Guardar cambios";
    $("save-button").textContent = label;
    $("save-button").disabled = Boolean(entry) && !confirming && !formChanged();
    $("reason-field").hidden = !(isPastEntry() && !dayData.cerrado);
  }

  function openSheet(shift) {
    editing = shift;
    const row = shift.entry ?? shift.slot;
    $("sheet-title").textContent = [row.puesto, row.instalacion ?? row.centro]
      .filter(Boolean)
      .join(" · ");
    $("sheet-subtitle").textContent = dayTitle(currentDay);
    $("start-time").value = hhmm(row.hora_inicio);
    $("end-time").value = hhmm(row.hora_fin);
    $("day-type").value = row.tipo_jornada ?? "Normal";
    $("comment").value = shift.entry?.observacion ?? "";
    $("reason").value = "";
    $("sheet-status").textContent = "";

    const closed = dayData.cerrado;
    $("sheet-form")
      .querySelectorAll("input, select, textarea, [data-step]")
      .forEach((element) => {
        element.disabled = closed;
      });
    $("save-button").hidden = closed;
    $("delete-button").hidden = closed || !shift.entry;
    $("delete-button").disabled = false;
    syncSheet();
    $("sheet").showModal();
  }

  function stepTime(spec) {
    const [id, minutes] = spec.split(":");
    const input = $(id);
    const [hours, mins] = (input.value || "00:00").split(":").map(Number);
    const total = (hours * 60 + mins + Number(minutes) + 1440) % 1440;
    input.value = [Math.floor(total / 60), total % 60]
      .map((part) => String(part).padStart(2, "0"))
      .join(":");
    if ($("sheet").open) syncSheet();
  }

  async function runSheetAction(action) {
    const buttons = [$("save-button"), $("delete-button")];
    buttons.forEach((button) => (button.disabled = true));
    $("sheet-status").textContent = "";
    try {
      await action();
      $("sheet").close();
      await loadDay(currentDay);
    } catch (error) {
      $("sheet-status").textContent = error.message;
      $("delete-button").disabled = false;
      syncSheet();
    }
  }

  function save(event) {
    event.preventDefault();
    const { slot, entry } = editing;
    const params = {
      p_fecha: currentDay,
      p_hora_inicio: $("start-time").value,
      p_hora_fin: $("end-time").value,
      p_tipo_jornada: $("day-type").value,
      p_observacion: $("comment").value.trim() || null,
    };
    if (entry) {
      params.p_id = entry.id;
      params.p_motivo = $("reason").value.trim() || null;
    } else {
      params[slot.origen === "registro" ? "p_registro_id" : "p_actividad_id"] = slot.id;
    }
    runSheetAction(() => rpc("fichaje_guardar", params));
  }

  function remove() {
    const reason = $("reason").value.trim();
    if (isPastEntry() && !reason) {
      $("sheet-status").textContent = "Escribe el motivo antes de borrar.";
      $("reason").focus();
      return;
    }
    if (!window.confirm("¿Borrar este fichaje?")) return;
    runSheetAction(() => rpc("fichaje_borrar", { p_id: editing.entry.id, p_motivo: reason || null }));
  }

  // ---- Alta manual ----------------------------------------------------------

  let options = { instalaciones: [], puestos: [] };
  let optionsToken = 0;

  const normalize = (text) =>
    String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const placeKey = (row) => `${row.contrato_id}:${row.instalacion_id}`;

  // Primer día en el que todavía se puede fichar (los meses se cierran el día 3).
  function firstOpenDay() {
    const today = todayIso();
    const first = `${today.slice(0, 7)}-01`;
    return Number(today.slice(8)) < 3 ? `${addDays(first, -1).slice(0, 7)}-01` : first;
  }

  function setManualStatus(message = "", tone = "error") {
    $("manual-status").textContent = message;
    $("manual-status").className = `status ${tone}`;
  }

  function fillSelect(select, rows, value, label, selected) {
    const items = rows.map((row) => new Option(label(row), value(row)));
    if (rows.length !== 1) items.unshift(new Option(rows.length ? "Elige…" : "Sin opciones", ""));
    select.replaceChildren(...items);
    if (rows.some((row) => String(value(row)) === selected)) select.value = selected;
  }

  function renderPlaces(selected = $("manual-place").value) {
    const all = options.instalaciones;
    const query = normalize($("manual-search").value.trim());
    const rows = all.filter((row) => normalize(`${row.instalacion} ${row.contrato}`).includes(query));
    // Si la instalación está en varios contratos, hay que distinguirlos.
    const repeated = (row) =>
      all.filter((other) => other.instalacion_id === row.instalacion_id).length > 1;
    fillSelect(
      $("manual-place"),
      rows,
      placeKey,
      (row) => (repeated(row) ? `${row.instalacion} · ${row.contrato}` : row.instalacion),
      selected,
    );
  }

  // Las instalaciones y puestos dependen de la fecha elegida.
  async function loadOptions() {
    const date = $("manual-date").value;
    const token = ++optionsToken;
    if (!date) return;
    const place = $("manual-place").value;
    const role = $("manual-role").value;
    $("manual-create").disabled = $("manual-create-more").disabled = true;
    try {
      const data = await rpc("fichaje_mis_opciones", { p_fecha: date });
      if (token !== optionsToken) return;
      options = data;
      $("manual-search").value = "";
      $("manual-search").hidden = data.instalaciones.length <= 8;
      renderPlaces(place);
      fillSelect($("manual-role"), data.puestos, (row) => row.puesto_id, (row) => row.puesto, role);
      const missing = !data.instalaciones.length || !data.puestos.length;
      setManualStatus(
        missing ? "Ese día no tienes instalación o puesto asignado. Avisa a tu coordinación." : "",
      );
      $("manual-create").disabled = $("manual-create-more").disabled = missing;
    } catch (error) {
      if (token === optionsToken) setManualStatus(error.message);
    }
  }

  function openManual() {
    $("manual-form").reset();
    options = { instalaciones: [], puestos: [] };
    renderPlaces("");
    $("manual-role").replaceChildren();
    $("manual-date").min = firstOpenDay();
    $("manual-date").value = todayIso();
    setManualStatus();
    $("manual").showModal();
    loadOptions();
  }

  async function createManual(event) {
    event.preventDefault();
    const addAnother = event.submitter?.value === "more";
    const [contractId, placeId] = $("manual-place").value.split(":").map(Number);
    const date = $("manual-date").value;
    const buttons = [$("manual-create"), $("manual-create-more")];
    buttons.forEach((button) => (button.disabled = true));
    setManualStatus();
    try {
      await rpc("fichaje_guardar", {
        p_fecha: date,
        p_hora_inicio: $("manual-start").value,
        p_hora_fin: $("manual-end").value,
        p_tipo_jornada: $("manual-type").value,
        p_observacion: $("manual-comment").value.trim() || null,
        p_contrato_id: contractId,
        p_instalacion_id: placeId,
        p_puesto_id: Number($("manual-role").value),
      });
    } catch (error) {
      setManualStatus(error.message);
      buttons.forEach((button) => (button.disabled = false));
      return;
    }
    buttons.forEach((button) => (button.disabled = false));
    if (addAnother) {
      // Se repite todo menos la fecha.
      $("manual-date").value = "";
      setManualStatus(`Creado el ${dayTitle(date)}. Elige la siguiente fecha.`, "ok");
      $("manual").scrollTop = 0;
      return;
    }
    $("manual").close();
    await loadDay(date);
  }

  // Al cerrar tras «añadir otro», la pantalla de debajo se pone al día.
  function refreshView() {
    if (!$("day-view").hidden) loadDay(currentDay);
    else if (!$("month-view").hidden) loadMonth(currentMonth);
    else if (!$("choose-view").hidden) openChoose();
  }

  // ---- Mi mes ---------------------------------------------------------------

  const TYPE_COLORS = {
    Normal: "#dcfce7",
    Vacaciones: "#dbeafe",
    Festivo: "#fee2e2",
    Otro: "#f3e8ff",
    "Sin tipo": "#f3f4f6",
  };
  let currentMonth = todayIso().slice(0, 7);
  let monthData = null;
  let monthToken = 0;
  let userLabel = "";

  const monthTitle = (month) =>
    new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(toDate(`${month}-01`))
      .replace(/^./, (letter) => letter.toUpperCase());

  const addMonths = (month, count) => {
    const date = toDate(`${month}-01`);
    date.setUTCMonth(date.getUTCMonth() + count);
    return date.toISOString().slice(0, 7);
  };

  function minutesOf(row) {
    if (!row.hora_inicio || !row.hora_fin) return 0;
    const toMinutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
    // Un turno que cruza la medianoche termina al día siguiente.
    return (toMinutes(row.hora_fin) - toMinutes(row.hora_inicio) + 1440) % 1440;
  }

  const formatHours = (minutes) =>
    `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, "0")}` : ""}`;

  // Mientras conviven los dos sistemas, el mismo turno puede venir importado y fichado.
  function monthRows(rows) {
    const own = new Set(
      rows.filter((row) => row.origen === "fichaje").map((row) => `${row.fecha} ${row.hora_inicio}`),
    );
    return rows.filter(
      (row) => row.origen === "fichaje" || !own.has(`${row.fecha} ${row.hora_inicio}`),
    );
  }

  // Las previsiones se listan, pero no suman.
  function summarize(rows) {
    const done = rows.filter((row) => row.estado !== "prevision");
    const days = new Map();
    const types = new Map();
    done.forEach((row) => {
      const type = row.tipo_jornada || "Sin tipo";
      const minutes = minutesOf(row);
      const day = days.get(row.fecha) ?? { minutes: 0, types: new Set() };
      day.minutes += minutes;
      day.types.add(type);
      days.set(row.fecha, day);
      const total = types.get(type) ?? { minutes: 0, days: new Set() };
      total.minutes += minutes;
      total.days.add(row.fecha);
      types.set(type, total);
    });
    return {
      days,
      types,
      minutes: done.reduce((sum, row) => sum + minutesOf(row), 0),
      forecasts: rows.length - done.length,
    };
  }

  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

  function renderMonth() {
    const rows = monthRows(monthData.filas);
    const summary = summarize(rows);
    const box = $("month-summary");
    const list = $("month-list");

    const totals = textElement("div", "totals", "");
    [
      [String(summary.days.size), "días"],
      [formatHours(summary.minutes), "horas"],
    ].forEach(([value, label]) => {
      const total = textElement("div", "total", "");
      total.append(textElement("strong", "", value), textElement("span", "", label));
      totals.append(total);
    });
    box.replaceChildren(totals);
    summary.types.forEach((total, type) => {
      const line = textElement("p", "", "");
      line.append(
        textElement("span", "", type),
        textElement("span", "", `${plural(total.days.size, "día", "días")} · ${formatHours(total.minutes)}`),
      );
      box.append(line);
    });
    if (summary.forecasts) {
      box.append(textElement("p", "hint",
        `${plural(summary.forecasts, "previsión", "previsiones")} sin confirmar: no suman.`));
    }

    $("calendar-button").hidden = !rows.length;
    list.replaceChildren();
    if (!rows.length) {
      list.append(textElement("li", "hint", "No hay fichajes este mes."));
      return;
    }
    rows.forEach((row) => {
      const forecast = row.estado === "prevision";
      const button = document.createElement("button");
      button.type = "button";
      button.className = forecast ? "forecast" : "done";
      let badge = forecast ? "Previsión" : row.tipo_jornada || "Sin tipo";
      if (row.editado) badge += " · editado";
      const top = textElement("span", "shift-top", "");
      top.append(
        textElement("span", "shift-hours", `${hhmm(row.hora_inicio)} – ${hhmm(row.hora_fin)}`),
        textElement("span", "badge", badge),
      );
      button.append(
        textElement("span", "shift-place", dayTitle(row.fecha)),
        top,
        textElement("span", "shift-place", [row.puesto, row.centro].filter(Boolean).join(" · ")),
      );
      button.addEventListener("click", () => loadDay(row.fecha));
      const item = document.createElement("li");
      item.append(button);
      list.append(item);
    });
  }

  async function loadMonth(month) {
    currentMonth = month;
    const token = ++monthToken;
    show("month-view");
    $("month-title").textContent = monthTitle(month);
    $("month-summary").replaceChildren();
    $("month-list").replaceChildren();
    $("calendar-button").hidden = true;
    setStatus("Cargando…");
    try {
      const data = await rpc("fichaje_mi_mes", { p_mes: `${month}-01` });
      if (token !== monthToken) return;
      monthData = data;
      setStatus();
      renderMonth();
    } catch (error) {
      if (token === monthToken) setStatus(error.message, true);
    }
  }

  function drawCalendar() {
    const summary = summarize(monthRows(monthData.filas));
    const first = toDate(`${currentMonth}-01`);
    const offset = (first.getUTCDay() + 6) % 7; // semana de lunes a domingo
    const length = Number(addDays(`${addMonths(currentMonth, 1)}-01`, -1).slice(8));
    const weeks = Math.ceil((offset + length) / 7);
    const cell = 150;
    const margin = 30;
    const top = 170;
    const canvas = document.createElement("canvas");
    canvas.width = cell * 7 + margin * 2;
    canvas.height = top + weeks * cell + 110;
    const context = canvas.getContext("2d");
    const write = (text, x, y, size, { bold = false, color = "#101828", align = "left" } = {}) => {
      context.font = `${bold ? "700 " : ""}${size}px system-ui, sans-serif`;
      context.fillStyle = color;
      context.textAlign = align;
      context.fillText(text, x, y);
    };

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    write(monthTitle(currentMonth), margin, 60, 40, { bold: true });
    write(userLabel, margin, 100, 24, { color: "#4a5565" });
    ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].forEach((name, index) => {
      write(name, margin + index * cell + cell / 2, top - 14, 22, { align: "center", color: "#6a7282" });
    });

    for (let number = 1; number <= length; number += 1) {
      const position = offset + number - 1;
      const x = margin + (position % 7) * cell;
      const y = top + Math.floor(position / 7) * cell;
      const day = summary.days.get(`${currentMonth}-${String(number).padStart(2, "0")}`);
      const types = day ? [...day.types] : [];
      if (day) {
        context.fillStyle = TYPE_COLORS[types[0]] ?? TYPE_COLORS["Sin tipo"];
        context.fillRect(x, y, cell, cell);
      }
      context.strokeStyle = "#d1d5dc";
      context.strokeRect(x, y, cell, cell);
      write(String(number), x + 10, y + 30, 22, { color: "#4a5565" });
      if (day) {
        write(formatHours(day.minutes), x + cell / 2, y + 88, 32, { bold: true, align: "center" });
        const label = types.length > 1 ? "Varios" : types[0] === "Normal" ? "" : types[0];
        if (label) write(label, x + cell / 2, y + 126, 20, { align: "center", color: "#4a5565" });
      }
    }

    const foot = top + weeks * cell;
    write(
      `${plural(summary.days.size, "día", "días")} · ${formatHours(summary.minutes)}`,
      margin, foot + 46, 30, { bold: true },
    );
    write(
      [...summary.types]
        .map(([type, total]) => `${type}: ${formatHours(total.minutes)}`)
        .join("   "),
      margin, foot + 84, 22, { color: "#4a5565" },
    );
    return canvas;
  }

  function openCalendar() {
    $("calendar-image").src = drawCalendar().toDataURL("image/png");
    $("calendar").showModal();
  }

  function downloadCalendar() {
    const link = document.createElement("a");
    link.href = $("calendar-image").src;
    link.download = `fichajes-${currentMonth}.png`;
    link.click();
  }

  // ---- Arranque y sesión ----------------------------------------------------

  async function login(event) {
    event.preventDefault();
    setStatus("Validando acceso…");
    const { data, error } = await supabase.auth.signInWithPassword({
      email: $("login-email").value.trim(),
      password: $("login-password").value,
    });
    if (error) {
      setStatus("Correo o contraseña incorrectos.", true);
      return;
    }
    window.SupabaseApp.setSession(data.session);
    userLabel = data.session.user?.email ?? "";
    $("login-password").value = "";
    await openChoose();
  }

  async function init() {
    $("login-view").addEventListener("submit", login);
    $("logout-button").addEventListener("click", async () => {
      await supabase.auth.signOut();
      window.SupabaseApp.setSession(null);
      setStatus();
      show("login-view");
    });
    $("back-button").addEventListener("click", openChoose);
    $("choose-schedule").addEventListener("click", () => loadDay(todayIso()));
    $("prev-day").addEventListener("click", () => loadDay(addDays(currentDay, -1)));
    $("next-day").addEventListener("click", () => loadDay(addDays(currentDay, 1)));
    $("today-button").addEventListener("click", () => loadDay(todayIso()));
    $("sheet-form").addEventListener("submit", save);
    $("sheet-form").addEventListener("input", syncSheet);
    $("delete-button").addEventListener("click", remove);
    $("close-button").addEventListener("click", () => $("sheet").close());
    $("choose-manual").addEventListener("click", openManual);
    $("choose-month").addEventListener("click", () => loadMonth(todayIso().slice(0, 7)));
    $("prev-month").addEventListener("click", () => loadMonth(addMonths(currentMonth, -1)));
    $("next-month").addEventListener("click", () => loadMonth(addMonths(currentMonth, 1)));
    $("calendar-button").addEventListener("click", openCalendar);
    $("calendar-download").addEventListener("click", downloadCalendar);
    $("add-button").addEventListener("click", openManual);
    $("manual-form").addEventListener("submit", createManual);
    $("manual-date").addEventListener("change", loadOptions);
    $("manual-search").addEventListener("input", () => renderPlaces());
    $("manual-close").addEventListener("click", () => {
      $("manual").close();
      refreshView();
    });
    $("manual").addEventListener("cancel", refreshView);
    document.querySelectorAll("[data-step]").forEach((button) => {
      button.addEventListener("click", () => stepTime(button.dataset.step));
    });

    try {
      supabase = await window.SupabaseApp.getClient();
      const session = await window.SupabaseApp.ensureSession({ silent: true });
      if (session) {
        userLabel = session.user?.email ?? "";
        await openChoose();
      } else {
        setStatus();
        show("login-view");
      }
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  init();
})();
