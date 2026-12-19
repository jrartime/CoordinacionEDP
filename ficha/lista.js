// Pasar lista de Concilia desde el móvil. Qué centros y qué datos ve cada cual lo decide el
// servidor (supabase/tables/fichajes_lista.sql); aquí sólo se pinta lo que devuelve.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
  const toDate = (iso) => new Date(`${iso}T12:00:00Z`);
  const addDays = (iso, days) => {
    const date = toDate(iso);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const dayTitle = (iso) =>
    new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
      .format(toDate(iso));
  const normalize = (text) =>
    String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const TURNOS = { turno_1: "Turno 1", turno_2: "Turno 2", turno_3: "Turno 3", tarde: "Tarde", A: "Turno A", B: "Turno B" };

  let supabase = null;
  let centres = [];
  let currentDay = todayIso();
  let tab = "lista";
  let pupils = [];
  let editing = null;
  let token = 0;

  const centre = () => centres.find((c) => String(c.centro_id) === $("centro").value);

  function setStatus(message = "", isError = false) {
    $("status").textContent = message;
    $("status").classList.toggle("error", isError);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function rpc(name, params) {
    const { data, error } = await supabase.rpc(name, params);
    if (error) throw new Error(error.message);
    return data;
  }

  // ---- Lista del día ---------------------------------------------------------

  function tags(row) {
    const box = el("span", "tags");
    const add = (text, className) => box.append(el("span", `tag ${className}`, text));
    if (row.alergias) add("Alergias", "danger");
    if (row.nee) add("NEE", "danger");
    if (row.se_va_solo === true) add("Se va solo", "ok");
    if (row.se_va_solo === false) add("No se va solo", "warn");
    if (row.comedor) add("Comedor", "");
    if (row.imagenes === false) add("Sin imágenes", "warn");
    if (row.salidas === false) add("Sin salidas", "warn");
    return box;
  }

  function details(row) {
    const box = el("div", "pupil-details");
    const line = (label, value) => {
      if (value) box.append(el("p", "", `${label}: ${value}`));
    };
    line("Edad", row.edad);
    line("Grupo", row.grupo);
    line("Alergias", row.alergias);
    line("Observaciones", row.observaciones);
    line("Puede recoger", (row.autorizados ?? []).map((a) => [a.nombre, a.dni].filter(Boolean).join(" · ")).join(" / "));
    if (!box.childElementCount) box.append(el("p", "", "Sin más datos."));
    return box;
  }

  function pupilRow(tipo, row, data) {
    const item = el("li", "pupil");
    const label = el("label", "pupil-check");
    const check = el("input");
    check.type = "checkbox";
    check.checked = row.presente;
    check.disabled = !data.puede_marcar;
    check.addEventListener("change", async () => {
      check.disabled = true;
      try {
        await rpc("fichaje_lista_marcar", {
          p_tipo: tipo, p_id: row.id, p_fecha: currentDay, p_turno: row.turno ?? null, p_presente: check.checked,
        });
        row.presente = check.checked;
        setStatus();
      } catch (error) {
        check.checked = !check.checked;
        setStatus(error.message, true);
      }
      check.disabled = false;
    });
    const name = el("span", "pupil-name", row.nombre);
    name.append(tags(row));
    label.append(check, name);

    const more = el("button", "pupil-more", "Datos");
    more.type = "button";
    const panel = details(row);
    panel.hidden = true;
    more.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
    });
    if (data.completo) {
      const edit = el("button", "", "Ficha completa");
      edit.type = "button";
      edit.addEventListener("click", () => openPupil(tipo, row.id, row.nombre));
      panel.append(edit);
    }
    item.append(label, more, panel);
    return item;
  }

  async function loadDay() {
    const mine = ++token;
    $("day-title").textContent = dayTitle(currentDay);
    $("today-button").hidden = currentDay === todayIso();
    $("day-list").replaceChildren();
    $("day-note").textContent = "";
    setStatus("Cargando…");
    try {
      const data = await rpc("fichaje_lista_dia", { p_centro_id: Number($("centro").value), p_fecha: currentDay });
      if (mine !== token) return;
      setStatus();
      const list = $("day-list");
      const block = (title, tipo, rows) => {
        list.append(el("li", "pupils-title", `${title} · ${rows.length}`));
        rows.forEach((row) => list.append(pupilRow(tipo, row, data)));
      };
      if (data.vacaciones.length) block("Vacaciones", "vacaciones", data.vacaciones);
      [...new Set(data.curso.map((row) => row.turno))].forEach((turno) => {
        block(TURNOS[turno] ?? turno, "curso", data.curso.filter((row) => row.turno === turno));
      });
      if (!list.childElementCount) list.append(el("li", "hint", "No hay alumnado apuntado este día."));
      else if (!data.puede_marcar) $("day-note").textContent = "Sólo consulta: se pasa lista de esta semana, hasta hoy.";
    } catch (error) {
      if (mine === token) setStatus(error.message, true);
    }
  }

  // ---- Alumnado --------------------------------------------------------------

  function renderPupils() {
    const query = normalize($("search").value.trim());
    const rows = pupils.filter((p) => normalize(p.nombre).includes(query));
    const list = $("pupil-list");
    list.replaceChildren();
    rows.slice(0, 100).forEach((p) => {
      const button = el("button", "pupil-pick");
      button.type = "button";
      button.append(el("strong", "", p.nombre), el("span", "", p.detalle));
      button.addEventListener("click", () => openPupil(p.tipo, p.id, p.nombre));
      const item = el("li");
      item.append(button);
      list.append(item);
    });
    if (!rows.length) list.append(el("li", "hint", "Sin coincidencias."));
    else if (rows.length > 100) list.append(el("li", "hint", `Hay ${rows.length - 100} más: escribe para acotar.`));
  }

  async function loadPupils() {
    const mine = ++token;
    pupils = [];
    $("pupil-list").replaceChildren();
    setStatus("Cargando…");
    try {
      const data = await rpc("fichaje_alumnos", { p_centro_id: Number($("centro").value) });
      if (mine !== token) return;
      pupils = data;
      setStatus();
      renderPupils();
    } catch (error) {
      if (mine === token) setStatus(error.message, true);
    }
  }

  // ---- Ficha -----------------------------------------------------------------

  const autorizado = (n) => [
    [`autorizado_${n}_nombre`, `Autorizado ${n}`],
    [`autorizado_${n}_dni`, `DNI del autorizado ${n}`],
  ];
  const PERMISOS = [
    ["autoriza_se_va_solo", "Se va solo", "si-no"],
    ["autoriza_salidas_centro", "Autoriza salidas", "si-no"],
    ["autoriza_imagenes", "Autoriza imágenes", "si-no"],
  ];
  const FIELDS = {
    curso: [
      ["nombre", "Nombre"], ["apellidos", "Apellidos"], ["edad", "Edad", "number"], ["activo", "Activo", "check"],
      ["telefono_1", "Teléfono 1", "tel"], ["telefono_2", "Teléfono 2", "tel"], ["correo_electronico", "Correo", "email"],
      ["alergias", "Alergias", "textarea"], ["observaciones", "Observaciones", "textarea"],
      ...autorizado(1), ...autorizado(2), ...autorizado(3), ...PERMISOS,
    ],
    vacaciones: [
      ["nombre", "Nombre"], ["apellidos", "Apellidos"], ["edad", "Edad", "number"],
      ["fecha_nacimiento", "Fecha de nacimiento", "date"], ["documento", "Documento"],
      ["movil", "Móvil", "tel"], ["mail", "Correo", "email"], ["grupo", "Grupo"],
      ["comedor", "Comedor", "check"], ["nee", "NEE", "check"], ...PERMISOS,
    ],
  };

  const valueOf = (input) => {
    if (input.type === "checkbox") return input.checked;
    if (input.dataset.type === "si-no") return input.value === "" ? null : input.value === "true";
    return input.value.trim();
  };

  function field(name, label, type, value) {
    const wrap = el("label", type === "check" ? "pupil-inline" : "", label);
    let input;
    if (type === "textarea") {
      input = el("textarea");
      input.rows = 2;
    } else if (type === "si-no") {
      input = el("select");
      input.append(new Option("Sin indicar", ""), new Option("Sí", "true"), new Option("No", "false"));
    } else {
      input = el("input");
      input.type = type === "check" ? "checkbox" : type ?? "text";
    }
    input.name = name;
    input.dataset.type = type ?? "";
    if (type === "check") input.checked = Boolean(value);
    else input.value = value === null || value === undefined ? "" : String(value);
    wrap.append(input);
    return wrap;
  }

  async function openPupil(tipo, id, nombre) {
    setStatus("Cargando ficha…");
    try {
      const data = await rpc("fichaje_alumno", { p_tipo: tipo, p_id: id });
      setStatus();
      $("pupil-title").textContent = nombre;
      $("pupil-status").textContent = "";
      $("pupil-fields").replaceChildren(
        ...FIELDS[tipo].map(([name, label, type]) => field(name, label, type, data[name])),
      );
      const inputs = [...$("pupil-fields").querySelectorAll("[name]")];
      editing = { tipo, id, before: new Map(inputs.map((input) => [input.name, valueOf(input)])) };
      $("pupil").showModal();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  async function savePupil(event) {
    event.preventDefault();
    // Sólo viaja lo que se ha cambiado.
    const changes = {};
    $("pupil-fields").querySelectorAll("[name]").forEach((input) => {
      const value = valueOf(input);
      if (value !== editing.before.get(input.name)) changes[input.name] = value;
    });
    if (!Object.keys(changes).length) {
      $("pupil").close();
      return;
    }
    const button = event.submitter;
    button.disabled = true;
    try {
      await rpc("fichaje_alumno_guardar", { p_tipo: editing.tipo, p_id: editing.id, p_datos: changes });
      $("pupil").close();
      await refresh();
    } catch (error) {
      $("pupil-status").textContent = error.message;
    }
    button.disabled = false;
  }

  // ---- Arranque --------------------------------------------------------------

  function refresh() {
    const completo = Boolean(centre()?.completo);
    if (!completo) tab = "lista";
    $("tabs").hidden = !completo;
    $("tabs").querySelectorAll("button").forEach((button) => {
      button.classList.toggle("active", button.dataset.tab === tab);
    });
    $("lista-view").hidden = tab !== "lista";
    $("alumnado-view").hidden = tab !== "alumnado";
    return tab === "lista" ? loadDay() : loadPupils();
  }

  function goTo(iso) {
    currentDay = iso;
    void loadDay();
  }

  async function init() {
    $("centro").addEventListener("change", refresh);
    $("tabs").addEventListener("click", (event) => {
      const button = event.target.closest("[data-tab]");
      if (!button) return;
      tab = button.dataset.tab;
      void refresh();
    });
    $("prev-day").addEventListener("click", () => goTo(addDays(currentDay, -1)));
    $("next-day").addEventListener("click", () => goTo(addDays(currentDay, 1)));
    $("today-button").addEventListener("click", () => goTo(todayIso()));
    $("search").addEventListener("input", renderPupils);
    $("pupil-form").addEventListener("submit", savePupil);
    $("pupil-close").addEventListener("click", () => $("pupil").close());
    $("logout-button").addEventListener("click", async () => {
      await supabase.auth.signOut();
      window.SupabaseApp.setSession(null);
      window.location.replace("./");
    });

    try {
      supabase = await window.SupabaseApp.getClient();
      if (!(await window.SupabaseApp.ensureSession({ silent: true }))) {
        window.location.replace("./?volver=lista");
        return;
      }
      centres = await rpc("fichaje_lista_centros");
      if (!centres.length) {
        setStatus("No tienes ningún centro de Concilia asignado hoy.");
        return;
      }
      $("centro").replaceChildren(...centres.map((c) => new Option(c.instalacion, c.centro_id)));
      $("content").hidden = false;
      await refresh();
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  init();
})();
