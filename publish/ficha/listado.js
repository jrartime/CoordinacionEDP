// Listado de fichajes: registros de cada persona con filtros, y corrección por
// administración y coordinación (el servidor comprueba el permiso en fichaje_*).
(function () {
  const $ = (id) => document.getElementById(`fw-${id}`);
  const COLUMNS =
    "id,fecha,hora_inicio,hora_fin,personal,dni,centro,puesto,tipo_jornada,observacion,origen,estado,editado,motivo_edicion,fichado_en,contrato_id";

  let rows = [];
  let manageable = new Set();
  let isAdmin = false;
  let token = 0;
  let editing = null;

  const client = () => window.SupabaseApp.getClient();
  const pad = (n) => String(n).padStart(2, "0");
  const hhmm = (value) => String(value ?? "").slice(0, 5);
  const toMinutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  // Un turno que cruza la medianoche termina al día siguiente.
  const minutesOf = (row) =>
    row.hora_inicio && row.hora_fin
      ? (toMinutes(row.hora_fin) - toMinutes(row.hora_inicio) + 1440) % 1440
      : 0;
  const formatHours = (minutes) => `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
  const formatDate = (iso) => iso.split("-").reverse().join("/");

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setMessage(message = "", isError = false) {
    $("message").textContent = message;
    $("message").classList.toggle("error", isError);
  }

  function setDefaultDates() {
    const now = new Date();
    const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    $("from").value = `${month}-01`;
    $("to").value = `${month}-${pad(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`;
  }

  async function loadPermissions(supabase) {
    const session = await window.SupabaseApp.ensureSession({ silent: true });
    if (!session) return;
    const [admin, contracts] = await Promise.all([
      supabase.rpc("is_coordinacion_admin", { p_user_id: session.user.id }),
      supabase.rpc("coordinacion_manageable_contrato_ids"),
    ]);
    isAdmin = Boolean(admin.data);
    manageable = new Set(
      (contracts.data ?? []).map((item) => (typeof item === "object" ? Object.values(item)[0] : item)),
    );
  }

  async function load() {
    const from = $("from").value;
    const to = $("to").value;
    if (!from || !to || from > to) {
      setMessage("Indica un intervalo de fechas válido.", true);
      return;
    }
    const current = ++token;
    setMessage("Cargando…");
    try {
      const supabase = await client();
      await loadPermissions(supabase);
      const found = [];
      for (let start = 0; ; start += 1000) {
        let query = supabase
          .from("registros_horarios")
          .select(COLUMNS)
          .gte("fecha", from)
          .lte("fecha", to)
          .eq("eliminado", false);
        if ($("origin").value) query = query.eq("origen", $("origin").value);
        const { data, error } = await query
          .order("fecha")
          .order("hora_inicio")
          .order("id")
          .range(start, start + 999);
        if (error) throw error;
        if (current !== token) return;
        found.push(...data);
        if (data.length < 1000) break;
      }
      rows = found;
      fillOptions($("place"), rows.map((row) => row.centro), "Todas");
      fillOptions($("role"), rows.map((row) => row.puesto), "Todos");
      setMessage();
      render();
    } catch (error) {
      if (current === token) setMessage(error.message || "No se pudieron cargar los fichajes.", true);
    }
  }

  function fillOptions(select, values, all) {
    const selected = select.value;
    const unique = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
    select.replaceChildren(new Option(all, ""), ...unique.map((value) => new Option(value, value)));
    if (unique.includes(selected)) select.value = selected;
  }

  const normalize = (text) =>
    String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

  function filtered() {
    const person = normalize($("person").value.trim());
    const place = $("place").value;
    const role = $("role").value;
    const state = $("state").value;
    const startFrom = $("start-from").value;
    const endTo = $("end-to").value;
    const min = $("hours-min").value === "" ? null : Number($("hours-min").value) * 60;
    const max = $("hours-max").value === "" ? null : Number($("hours-max").value) * 60;
    return rows.filter((row) => {
      const minutes = minutesOf(row);
      return (
        (!person || normalize(`${row.personal} ${row.dni}`).includes(person)) &&
        (!place || row.centro === place) &&
        (!role || row.puesto === role) &&
        (!state || (state === "editado" ? row.editado : row.estado === state)) &&
        (!startFrom || hhmm(row.hora_inicio) >= startFrom) &&
        (!endTo || (row.hora_fin && hhmm(row.hora_fin) <= endTo)) &&
        (min === null || minutes >= min) &&
        (max === null || minutes <= max)
      );
    });
  }

  // Las previsiones se ven, pero no suman.
  function totals(list) {
    const done = list.filter((row) => row.estado !== "prevision");
    return {
      days: new Set(done.map((row) => row.fecha)).size,
      minutes: done.reduce((sum, row) => sum + minutesOf(row), 0),
    };
  }

  const canManage = (row) =>
    row.origen === "fichaje" && (isAdmin || manageable.has(row.contrato_id));

  function detailTable(list) {
    const table = el("table");
    const head = table.createTHead().insertRow();
    ["Fecha", "Entrada", "Salida", "Horas", "Instalación", "Puesto", "Jornada", "Estado", "Comentario", ""]
      .forEach((title) => head.append(el("th", "", title)));
    const body = table.createTBody();
    list.forEach((row) => {
      const tr = body.insertRow();
      const state = row.origen !== "fichaje" ? "Importado" : row.estado === "prevision" ? "Previsión" : "Fichado";
      const stateCell = el("td", "", row.editado ? `${state} · editado` : state);
      if (row.motivo_edicion) stateCell.title = `Motivo: ${row.motivo_edicion}`;
      if (row.fichado_en) {
        stateCell.append(el("div", "muted-text", new Date(row.fichado_en).toLocaleString("es-ES")));
      }
      [formatDate(row.fecha), hhmm(row.hora_inicio), hhmm(row.hora_fin), formatHours(minutesOf(row)),
        row.centro, row.puesto, row.tipo_jornada]
        .forEach((value) => tr.append(el("td", "", value ?? "")));
      tr.append(stateCell, el("td", "", row.observacion ?? ""));
      const actions = el("td");
      if (canManage(row)) {
        const button = el("button", "secondary-button", "Corregir");
        button.type = "button";
        button.addEventListener("click", () => openEditor(row));
        actions.append(button);
      }
      tr.append(actions);
    });
    const wrapper = el("div", "table-wrapper records-table-wrapper");
    wrapper.append(table);
    return wrapper;
  }

  function render() {
    const list = filtered();
    const all = totals(list);
    const people = new Map();
    list.forEach((row) => {
      const key = row.dni || row.personal;
      if (!people.has(key)) people.set(key, []);
      people.get(key).push(row);
    });
    $("total-people").textContent = people.size;
    $("total-rows").textContent = list.length;
    $("total-hours").textContent = formatHours(all.minutes);

    const open = new Set(
      [...$("list").querySelectorAll("details[open]")].map((node) => node.dataset.key),
    );
    const groups = [...people].sort((a, b) =>
      String(a[1][0].personal).localeCompare(String(b[1][0].personal), "es"),
    );
    $("list").replaceChildren(
      ...groups.map(([key, items]) => {
        const sum = totals(items);
        const group = el("details", "fw-person");
        group.dataset.key = key;
        const summary = el("summary");
        summary.append(
          el("strong", "", items[0].personal),
          el("span", "", `${sum.days} ${sum.days === 1 ? "día" : "días"} · ${formatHours(sum.minutes)} h · ${items.length} ${items.length === 1 ? "registro" : "registros"}`),
        );
        group.append(summary);
        // La tabla se construye al abrir: un mes entero son miles de filas.
        const fill = () => {
          if (group.open && group.childElementCount === 1) group.append(detailTable(items));
        };
        group.addEventListener("toggle", fill);
        if (open.has(key) || groups.length === 1) {
          group.open = true;
          fill();
        }
        return group;
      }),
    );
    if (!list.length) $("list").append(el("p", "muted-text", "No hay registros con esos filtros."));
  }

  function openEditor(row) {
    editing = row;
    $("edit-title").textContent = `${row.personal} · ${formatDate(row.fecha)}`;
    $("edit-start").value = hhmm(row.hora_inicio);
    $("edit-end").value = hhmm(row.hora_fin);
    $("edit-type").value = row.tipo_jornada || "Normal";
    $("edit-comment").value = row.observacion ?? "";
    $("edit-reason").value = "";
    $("edit-status").textContent = "";
    $("editor").showModal();
  }

  async function submit(name, args) {
    const buttons = [$("edit-save"), $("edit-delete")];
    buttons.forEach((button) => (button.disabled = true));
    $("edit-status").textContent = "";
    try {
      const supabase = await client();
      const { error } = await supabase.rpc(name, args);
      if (error) throw error;
      $("editor").close();
      await load();
    } catch (error) {
      $("edit-status").textContent = error.message || "No se pudo guardar.";
    } finally {
      buttons.forEach((button) => (button.disabled = false));
    }
  }

  $("edit-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void submit("fichaje_guardar", {
      p_id: editing.id,
      p_fecha: editing.fecha,
      p_hora_inicio: $("edit-start").value,
      p_hora_fin: $("edit-end").value,
      p_tipo_jornada: $("edit-type").value,
      p_observacion: $("edit-comment").value.trim() || null,
      p_motivo: $("edit-reason").value.trim() || null,
    });
  });
  $("edit-delete").addEventListener("click", () => {
    const motivo = $("edit-reason").value.trim();
    if (!motivo) {
      $("edit-status").textContent = "Escribe el motivo antes de borrar.";
      return;
    }
    if (window.confirm("¿Borrar este fichaje?")) {
      void submit("fichaje_borrar", { p_id: editing.id, p_motivo: motivo });
    }
  });
  $("edit-close").addEventListener("click", () => $("editor").close());

  ["from", "to", "origin"].forEach((id) => $(id).addEventListener("change", load));
  ["person", "place", "role", "state", "start-from", "end-to", "hours-min", "hours-max"].forEach((id) =>
    $(id).addEventListener("input", render),
  );
  $("reload").addEventListener("click", load);

  async function init() {
    const status = document.getElementById("status");
    try {
      const supabase = await client();
      const session = await window.SupabaseApp.ensureSession({ silent: true });
      if (!session) {
        window.location.replace("./?volver=listado");
        return;
      }
      document.getElementById("logout-button").addEventListener("click", async () => {
        await supabase.auth.signOut();
        window.SupabaseApp.setSession(null);
        window.location.replace("./");
      });
      const { data: allowed, error } = await supabase.rpc("can_access_coordinacion_pestana", {
        p_pestana: "control",
      });
      if (error) throw error;
      if (!allowed) {
        status.textContent = "No tienes acceso al listado de fichajes.";
        return;
      }
      status.textContent = "";
      document.getElementById("listado").hidden = false;
      setDefaultDates();
      await load();
    } catch (error) {
      status.textContent = error.message || "No se pudo abrir el listado.";
      status.classList.add("error");
    }
  }

  void init();
})();
