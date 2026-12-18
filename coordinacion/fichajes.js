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
    ["login-view", "choose-view", "day-view"].forEach((id) => {
      $(id).hidden = id !== view;
    });
    $("back-button").hidden = view !== "day-view";
    $("logout-button").hidden = view === "login-view";
  }

  async function rpc(name, params) {
    const { data, error } = await supabase.rpc(name, params);
    if (error) throw new Error(error.message);
    return data;
  }

  // ---- Pantalla de elección -------------------------------------------------

  async function openChoose() {
    show("choose-view");
    setStatus();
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
    syncSheet();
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
    document.querySelectorAll("[data-step]").forEach((button) => {
      button.addEventListener("click", () => stepTime(button.dataset.step));
    });

    try {
      supabase = await window.SupabaseApp.getClient();
      const session = await window.SupabaseApp.ensureSession({ silent: true });
      if (session) {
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
