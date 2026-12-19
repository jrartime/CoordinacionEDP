// Carga única de fichajes (Control fichajes → «Cargar datos»). El navegador sólo lee el archivo;
// quién, dónde, repetidos y choques los decide coordinacion.fichajes_cargar(), primero en
// simulación y, al confirmar, grabando. Usa las utilidades de app.js.
window.CargaFichajes = (() => {
  const caja = document.querySelector("#carga-fichajes");

  const PROBLEMAS = {
    persona: "No se reconoce la persona",
    nombre: "El DNI es de otra persona",
    instalacion: "Falta la instalación",
    puesto: "Falta el puesto",
    cambio: "Mismas horas con otros datos",
    choque: "Las horas se pisan con un parte cargado",
    archivo: "Se pisa con otra fila del archivo",
    duracion: "Turno de más de 12 h o menos de 15 min",
    fichaje: "Ya hay un fichaje: manda el fichaje",
  };
  const ESTADOS = [
    ["pendiente", "Por decidir"],
    ["bloqueada", "Bloqueadas"],
    ["nueva", "Se cargan"],
    ["identica", "Ya estaban"],
    ["omitida", "Omitidas"],
    ["ausentes", "Ya no vienen"],
  ];
  const DECIDIBLES = ["cambio", "choque", "archivo", "duracion"];
  const PASO = 100;

  let carga = null;
  let catalogos = null;

  const esc = (value) => escapeHtml(value ?? "");
  const hora = (value) => String(value ?? "").slice(0, 5);

  // ---- Lectura ---------------------------------------------------------------

  function esPortal(rows) {
    const cabecera = (rows[0] ?? []).map((value) => String(value).trim().toLowerCase());
    return cabecera.includes("partehorasid") && cabecera.includes("entrada");
  }

  function leerPortal(rows) {
    const cabecera = rows[0].map((value) => String(value).trim().toLowerCase());
    const filas = [];
    rows.slice(1).forEach((original) => {
      // El export a veces envuelve la línea entera entre comillas.
      const celdas = original.length === 1 ? parseCsvText(original[0], ",")[0] ?? original : original;
      const dato = (nombre) => String(celdas[cabecera.indexOf(nombre)] ?? "").trim();
      const entrada = dato("entrada");
      if (!entrada) return;
      const si = (nombre) => /^(si|sí)$/i.test(dato(nombre));
      filas.push({
        persona: dato("empleado"),
        email: dato("email"),
        centro: dato("centro"),
        puesto: dato("puesto"),
        fecha: entrada.slice(0, 10),
        hora_inicio: entrada.slice(11, 16),
        hora_fin: dato("salida").slice(11, 16) || null,
        observacion: dato("observaciones"),
        ausentismo: si("ausentismo"),
        teletrabajo: si("teletrabajo"),
        desplazamiento_fichaje: si("desplazamiento"),
        horas_extra: Number(dato("horas extra").replace(",", ".")) || null,
      });
    });
    return filas;
  }

  // ---- Base de datos ---------------------------------------------------------

  async function cargarCatalogos() {
    if (catalogos) return catalogos;
    const supabase = await getSupabaseClient();
    const todo = async (tabla, columnas, orden) => {
      const filas = [];
      for (let desde = 0; ; desde += 1000) {
        const { data, error } = await supabase.from(tabla).select(columnas).order(orden).range(desde, desde + 999);
        if (error) throw error;
        filas.push(...data);
        if (data.length < 1000) return filas;
      }
    };
    const [personas, instalaciones, puestos] = await Promise.all([
      todo("personal", "id,personal,dni", "personal"),
      todo("instalaciones", "id,instalacion,activo", "instalacion"),
      todo("puestos", "id,puesto,activo", "puesto"),
    ]);
    const etiqueta = (p) => `${String(p.personal ?? "").trim()} · ${p.dni || `ficha ${p.id}`}`;
    catalogos = {
      personas: personas.map((p) => ({ id: p.id, etiqueta: etiqueta(p) })),
      instalaciones: instalaciones.filter((i) => i.activo !== false),
      puestos: puestos.filter((p) => p.activo !== false),
    };
    return catalogos;
  }

  async function llamar(simular) {
    const supabase = await getSupabaseClient();
    const { data, error } = await supabase.rpc("fichajes_cargar", {
      p_fuente: carga.fuente,
      p_filas: carga.filas,
      p_simular: simular,
      p_borrar: [...carga.borrar],
    });
    if (error) throw error;
    return data;
  }

  async function revisar() {
    if (!carga) return;
    const actual = carga;
    const vuelta = ++actual.vuelta;
    actual.ocupado = true;
    pintar();
    try {
      const resultado = await llamar(true);
      if (carga !== actual || vuelta !== actual.vuelta) return;
      actual.resultado = resultado;
      actual.ocupado = false;
      pintar();
    } catch (error) {
      if (carga !== actual || vuelta !== actual.vuelta) return;
      actual.ocupado = false;
      actual.resultado = null;
      pintar();
      setStatus(`No se pudo revisar el archivo: ${error.message}`, "error");
    }
  }

  // ---- Pantalla --------------------------------------------------------------

  function filasDeEstado(estado) {
    return (carga.resultado?.filas ?? []).filter((fila) => fila.estado === estado);
  }

  function opciones(lista, campo, texto) {
    return `<option value="">${esc(texto)}</option>${lista
      .map((item) => `<option value="${item.id}">${esc(item[campo])}</option>`)
      .join("")}`;
  }

  function controles(res) {
    if (res.estado !== "pendiente" && res.estado !== "omitida") return "";
    const fila = carga.filas[res.n - 1];
    const tiene = (codigo) => res.problemas.includes(codigo);
    const partes = [];
    if (res.estado === "pendiente") {
      if (tiene("persona")) {
        partes.push(`<input type="text" list="carga-fichajes-personas" data-campo="persona" data-n="${res.n}" placeholder="Buscar persona…" />`);
      }
      if (tiene("nombre")) {
        partes.push(`<button type="button" class="secondary-button" data-accion="confirmar" data-n="${res.n}">Es ${esc(res.persona)}</button>`);
      }
      if (tiene("instalacion")) {
        partes.push(`<select data-campo="instalacion_id" data-n="${res.n}">${opciones(catalogos.instalaciones, "instalacion", "Instalación…")}</select>`);
      }
      if (tiene("puesto")) {
        partes.push(`<select data-campo="puesto_id" data-n="${res.n}">${opciones(catalogos.puestos, "puesto", "Puesto…")}</select>`);
      }
    }
    const decidible = DECIDIBLES.some(tiene);
    const acciones = [["", decidible ? "Qué hacer…" : "Cargar si se completa"]];
    if (decidible) acciones.push(["cargar", "Cargar"]);
    if (tiene("cambio") || tiene("choque")) acciones.push(["sustituir", "Sustituir lo que hay"]);
    acciones.push(["omitir", "Omitir"]);
    partes.push(
      `<select data-campo="accion" data-n="${res.n}">${acciones
        .map(([valor, texto]) => `<option value="${valor}"${(fila.accion ?? "") === valor ? " selected" : ""}>${texto}</option>`)
        .join("")}</select>`
    );
    return partes.join("");
  }

  function lineaExistente(e) {
    return `<small>En la base: ${esc(e.hora_inicio)}–${esc(e.hora_fin)} · ${esc(e.centro)} · ${esc(e.puesto)}${
      e.tipo_jornada ? ` · ${esc(e.tipo_jornada)}` : ""
    }${e.observacion ? ` · ${esc(e.observacion)}` : ""}${e.fichaje ? " · fichaje" : ""}</small>`;
  }

  function tablaFilas() {
    const filas = filasDeEstado(carga.filtro);
    if (!filas.length) return `<p class="empty-state">No hay filas en este apartado.</p>`;
    const cuerpo = filas
      .slice(0, carga.limite)
      .map((res) => {
        const fila = carga.filas[res.n - 1];
        return `<tr>
          <td>${esc(res.persona || fila.persona)}</td>
          <td>${esc(formatDisplayDate(fila.fecha))}<small>${esc(hora(fila.hora_inicio))}–${esc(hora(fila.hora_fin))}${res.prevision ? " · previsión" : ""}</small></td>
          <td>${esc(res.instalacion || fila.centro)}<small>${esc(res.puesto || fila.puesto)} · ${esc(res.tipo_jornada)}</small>${
            fila.observacion ? `<small>${esc(fila.observacion)}</small>` : ""
          }</td>
          <td>${res.problemas.map((p) => `<strong>${esc(PROBLEMAS[p] ?? p)}</strong>`).join("")}${res.avisos
            .map((aviso) => `<small>${esc(aviso)}</small>`)
            .join("")}${res.existentes.map(lineaExistente).join("")}<div class="carga-fichajes-decision">${controles(res)}</div></td>
        </tr>`;
      })
      .join("");
    return `<div class="table-wrapper programming-import-preview-table-wrapper"><table>
        <thead><tr><th>Persona</th><th>Día</th><th>Centro y puesto</th><th>Qué pasa y qué hacer</th></tr></thead>
        <tbody>${cuerpo}</tbody>
      </table></div>${
        filas.length > carga.limite
          ? `<button type="button" class="secondary-button" data-accion="mas">Ver más (${filas.length - carga.limite} restantes)</button>`
          : ""
      }`;
  }

  function tablaAusentes() {
    const ausentes = carga.resultado?.ausentes ?? [];
    if (!ausentes.length) return `<p class="empty-state">Todo lo que hay en la base para estas personas y fechas viene en el archivo.</p>`;
    return `<p class="inline-note">Están en la base y no vienen en el archivo. Sólo se borran los que marques.</p>
      <div class="carga-fichajes-lote">
        <button type="button" class="secondary-button" data-accion="marcar">Marcar todos</button>
        <button type="button" class="secondary-button" data-accion="desmarcar">Desmarcar</button>
      </div>
      <div class="table-wrapper programming-import-preview-table-wrapper"><table>
        <thead><tr><th>Borrar</th><th>Persona</th><th>Día</th><th>Centro y puesto</th></tr></thead>
        <tbody>${ausentes
          .map(
            (a) => `<tr>
              <td><input type="checkbox" data-borrar="${a.id}"${carga.borrar.has(a.id) ? " checked" : ""} /></td>
              <td>${esc(a.persona)}</td>
              <td>${esc(formatDisplayDate(a.fecha))}<small>${esc(a.hora_inicio)}–${esc(a.hora_fin)}</small></td>
              <td>${esc(a.centro)}<small>${esc(a.puesto)}</small></td>
            </tr>`
          )
          .join("")}</tbody>
      </table></div>`;
  }

  function accionesEnLote() {
    if (carga.filtro !== "pendiente") return "";
    const pendientes = filasDeEstado("pendiente");
    return DECIDIBLES.map((codigo) => {
      const total = pendientes.filter((fila) => fila.problemas.includes(codigo)).length;
      if (!total) return "";
      const boton = (accion, texto) =>
        `<button type="button" class="secondary-button" data-lote="${accion}" data-problema="${codigo}">${texto}</button>`;
      return `<div class="carga-fichajes-lote"><span>${esc(PROBLEMAS[codigo])} (${total}):</span>
        ${boton("cargar", "Cargar todas")}
        ${codigo === "cambio" || codigo === "choque" ? boton("sustituir", "Sustituir todas") : ""}
        ${boton("omitir", "Omitir todas")}</div>`;
    }).join("");
  }

  function pintar() {
    if (!caja) return;
    if (!carga) {
      caja.classList.add("hidden");
      caja.innerHTML = "";
      return;
    }
    caja.classList.remove("hidden");
    const res = carga.resultado;
    const nuevas = filasDeEstado("nueva").length;
    const cuenta = (estado) => (estado === "ausentes" ? res?.ausentes.length ?? 0 : filasDeEstado(estado).length);
    const origen =
      carga.fuente === "portal"
        ? "Export del portal"
        : `<select data-campo="fuente">
             <option value="easyges"${carga.fuente === "easyges" ? " selected" : ""}>Easyges</option>
             <option value="parte"${carga.fuente === "parte" ? " selected" : ""}>Parte leído de imagen</option>
           </select>`;

    caja.innerHTML = `
      <div class="programming-import-preview-header">
        <div><p class="eyebrow">Vista previa</p><h4>${esc(carga.archivo)}</h4></div>
        <label>Origen ${origen}</label>
      </div>
      <p class="inline-note">${
        carga.ocupado
          ? "Revisando el archivo…"
          : res
            ? `${carga.filas.length} filas leídas. Todavía no se ha grabado nada.`
            : "No se pudo revisar el archivo."
      }</p>
      ${
        res
          ? `<div class="carga-fichajes-filtros">${ESTADOS.map(
              ([estado, texto]) =>
                `<button type="button" class="${carga.filtro === estado ? "" : "secondary-button"}" data-filtro="${estado}">${texto} (${cuenta(estado)})</button>`
            ).join("")}</div>
            ${accionesEnLote()}
            ${carga.filtro === "ausentes" ? tablaAusentes() : tablaFilas()}
            <datalist id="carga-fichajes-personas">${catalogos.personas.map((p) => `<option value="${esc(p.etiqueta)}"></option>`).join("")}</datalist>`
          : ""
      }
      <div class="detail-actions">
        <button type="button" class="secondary-button" data-accion="limpiar">Limpiar vista previa</button>
        <button type="button" data-accion="grabar"${!res || carga.ocupado || (!nuevas && !carga.borrar.size) ? " disabled" : ""}>Cargar ${nuevas} registro${nuevas === 1 ? "" : "s"}</button>
      </div>`;
    if (carga.ocupado) {
      caja.querySelectorAll("select, input, button[data-lote]").forEach((el) => {
        el.disabled = true;
      });
    }
  }

  // ---- Decisiones ------------------------------------------------------------

  // Elegir persona, instalación o puesto vale para todas las filas que traían el mismo texto.
  function elegir(n, campo, valor) {
    const origen = carga.filas[n - 1];
    const iguales =
      campo === "personal_id"
        ? (f) => f.persona === origen.persona && f.email === origen.email && f.dni === origen.dni
        : campo === "instalacion_id"
          ? (f) => Boolean(origen.centro) && f.centro === origen.centro
          : (f) => Boolean(origen.puesto) && f.puesto === origen.puesto;
    carga.filas.forEach((fila) => {
      if (fila === origen || iguales(fila)) fila[campo] = valor;
    });
  }

  async function grabar() {
    const res = carga.resultado;
    const nuevas = filasDeEstado("nueva");
    const sustituye = nuevas.filter((fila) => carga.filas[fila.n - 1].accion === "sustituir").length;
    const sinDecidir = filasDeEstado("pendiente").length;
    const avisos = [
      `Se van a cargar ${nuevas.length} registros.`,
      sustituye ? `Sustituyen a un parte que ya hay: ${sustituye}.` : "",
      carga.borrar.size ? `Partes que no vienen en el archivo y se borran: ${carga.borrar.size}.` : "",
      res.filas.some((f) => f.prevision && f.estado === "nueva")
        ? "Las previsiones anteriores de estas personas en estas fechas se sustituyen."
        : "",
      sinDecidir ? `${sinDecidir} filas sin decidir no se cargan.` : "",
      "¿Continuar?",
    ];
    if (!window.confirm(avisos.filter(Boolean).join("\n"))) return;

    const actual = carga;
    actual.ocupado = true;
    pintar();
    try {
      const hecho = await llamar(false);
      limpiar();
      controlImportPanel?.classList.add("hidden");
      controlImportForm?.reset();
      await fetchControlFilterOptions();
      await fetchControlRecords();
      setStatus(
        `Carga hecha: ${hecho.insertadas} registros nuevos, ${hecho.sustituidas} sustituidos, ${hecho.borradas} borrados y ${hecho.previsiones_sustituidas} previsiones reemplazadas.`,
        "success"
      );
    } catch (error) {
      actual.ocupado = false;
      pintar();
      setStatus(`No se ha cargado nada: ${error.message}`, "error");
    }
  }

  caja?.addEventListener("click", (event) => {
    const boton = event.target.closest("button");
    if (!boton || !carga) return;
    const { filtro, accion, lote, problema, n } = boton.dataset;
    if (filtro) {
      carga.filtro = filtro;
      carga.limite = PASO;
      pintar();
    } else if (lote) {
      filasDeEstado("pendiente")
        .filter((fila) => fila.problemas.includes(problema))
        .forEach((fila) => {
          carga.filas[fila.n - 1].accion = lote;
        });
      void revisar();
    } else if (accion === "confirmar") {
      const origen = carga.filas[n - 1];
      carga.filas.forEach((fila) => {
        if (fila.persona === origen.persona && fila.dni === origen.dni && fila.email === origen.email) {
          fila.confirma_nombre = true;
        }
      });
      void revisar();
    } else if (accion === "mas") {
      carga.limite += PASO;
      pintar();
    } else if (accion === "marcar" || accion === "desmarcar") {
      carga.borrar = new Set(accion === "marcar" ? carga.resultado.ausentes.map((a) => a.id) : []);
      pintar();
    } else if (accion === "limpiar") {
      limpiar();
      setStatus("Importacion cancelada.", "default");
    } else if (accion === "grabar") {
      void grabar();
    }
  });

  caja?.addEventListener("change", (event) => {
    const el = event.target;
    if (!carga) return;
    if (el.dataset.borrar) {
      const id = Number(el.dataset.borrar);
      if (el.checked) carga.borrar.add(id);
      else carga.borrar.delete(id);
      pintar();
      return;
    }
    const { campo } = el.dataset;
    const n = Number(el.dataset.n);
    if (campo === "fuente") {
      carga.fuente = el.value;
    } else if (campo === "persona") {
      const persona = catalogos.personas.find((p) => p.etiqueta === el.value);
      if (!persona) return;
      elegir(n, "personal_id", persona.id);
    } else if (campo === "instalacion_id" || campo === "puesto_id") {
      if (!el.value) return;
      elegir(n, campo, Number(el.value));
    } else if (campo === "accion") {
      carga.filas[n - 1].accion = el.value || null;
    } else {
      return;
    }
    void revisar();
  });

  // ---- Entrada ---------------------------------------------------------------

  async function abrir(archivo, filas, fuente) {
    if (!filas.length) {
      setStatus("No se han encontrado registros validos en el CSV.", "error");
      return;
    }
    try {
      await cargarCatalogos();
    } catch (error) {
      setStatus(`No se pudieron leer los catálogos: ${error.message}`, "error");
      return;
    }
    carga = {
      archivo,
      fuente,
      filas: filas.map((fila, indice) => ({ ...fila, n: indice + 1 })),
      resultado: null,
      borrar: new Set(),
      filtro: "pendiente",
      limite: PASO,
      ocupado: false,
      vuelta: 0,
    };
    await revisar();
    if (carga?.resultado && !filasDeEstado("pendiente").length) {
      carga.filtro = "nueva";
      pintar();
    }
  }

  function limpiar() {
    carga = null;
    pintar();
  }

  return { esPortal, leerPortal, abrir, limpiar };
})();
