// Listado de los fichajes propios, con filtros. Los datos llegan de fichaje_mi_mes,
// que sólo devuelve lo de quien ha iniciado sesión; el servidor comprueba los cambios.
(function () {
  const $ = (id) => document.getElementById(`fw-${id}`);
  const MAX_MONTHS = 24;

  let rows = [];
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

  function monthsBetween(from, to) {
    const months = [];
    let year = Number(from.slice(0, 4));
    let month = Number(from.slice(5, 7));
    while (`${year}-${pad(month)}` <= to.slice(0, 7) && months.length <= MAX_MONTHS) {
      months.push(`${year}-${pad(month)}-01`);
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    return months;
  }

  // Un turno importado que además está fichado cuenta una sola vez: manda el fichado.
  function withoutDuplicates(list) {
    const key = (row) => `${row.fecha} ${row.hora_inicio}`;
    const clocked = new Set(list.filter((row) => row.origen === "fichaje").map(key));
    return list.filter((row) => row.origen === "fichaje" || !clocked.has(key(row)));
  }

  async function load() {
    const from = $("from").value;
    const to = $("to").value;
    if (!from || !to || from > to) {
      setMessage("Indica un intervalo de fechas válido.", true);
      return;
    }
    const months = monthsBetween(from, to);
    if (months.length > MAX_MONTHS) {
      setMessage(`El intervalo no puede pasar de ${MAX_MONTHS} meses.`, true);
      return;
    }
    const current = ++token;
    setMessage("Cargando…");
    try {
      const supabase = await client();
      const results = await Promise.all(
        months.map((p_mes) => supabase.rpc("fichaje_mi_mes", { p_mes })),
      );
      if (current !== token) return;
      const failed = results.find((result) => result.error);
      if (failed) throw failed.error;
      rows = withoutDuplicates(
        results.flatMap(({ data }) => data.filas.map((row) => ({ ...row, cerrado: data.cerrado }))),
      ).filter((row) => row.fecha >= from && row.fecha <= to);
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

  function filtered() {
    const place = $("place").value;
    const role = $("role").value;
    const type = $("type").value;
    const startFrom = $("start-from").value;
    const endTo = $("end-to").value;
    return rows.filter(
      (row) =>
        (!place || row.centro === place) &&
        (!role || row.puesto === role) &&
        (!type || row.tipo_jornada === type) &&
        (!startFrom || hhmm(row.hora_inicio) >= startFrom) &&
        (!endTo || (row.hora_fin && hhmm(row.hora_fin) <= endTo)),
    );
  }

  // Las previsiones se ven, pero no suman.
  function totals(list) {
    const done = list.filter((row) => row.estado !== "prevision");
    return {
      days: new Set(done.map((row) => row.fecha)).size,
      minutes: done.reduce((sum, row) => sum + minutesOf(row), 0),
    };
  }

  // Con el mes cerrado sólo corrige administración o coordinación.
  const canManage = (row) => row.origen === "fichaje" && (!row.cerrado || isAdmin);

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
    const sum = totals(list);
    $("total-days").textContent = sum.days;
    $("total-rows").textContent = list.length;
    $("total-hours").textContent = formatHours(sum.minutes);
    $("list").replaceChildren(
      list.length ? detailTable(list) : el("p", "muted-text", "No hay registros con esos filtros."),
    );
  }

  function openEditor(row) {
    editing = row;
    $("edit-title").textContent = `${formatDate(row.fecha)} · ${row.centro}`;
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

  ["from", "to"].forEach((id) => $(id).addEventListener("change", load));
  ["place", "role", "type", "start-from", "end-to"].forEach((id) =>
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
      const { data: admin } = await supabase.rpc("is_coordinacion_admin", {
        p_user_id: session.user.id,
      });
      isAdmin = Boolean(admin);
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
