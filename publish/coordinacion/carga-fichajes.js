// Carga única de fichajes (Control fichajes → «Cargar datos»), como asistente:
// archivo → instalaciones → personal → puestos → revisar. El navegador sólo lee el archivo;
// quién, dónde, repetidos y choques los decide coordinacion.fichajes_cargar(), primero en
// simulación y, al confirmar, grabando. Usa las utilidades de app.js.
window.CargaFichajes = (() => {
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
  const PASOS = ["Archivo", "Instalaciones", "Personal", "Puestos", "Revisar"];

  let dialog = null;
  let archivo = null;
  let fuente = "easyges";
  let ocupadoLectura = false;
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
      p_filas: carga.filas.map(({ omite, decision, ...fila }) => ({ ...fila, accion: omite.size ? "omitir" : decision ?? null })),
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
      aviso(`No se pudo revisar el archivo: ${error.message}`, "error");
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
    if (fila.omite.size) return "<small>Marcada «No cargar» en un paso anterior.</small>";
    const tiene = (codigo) => res.problemas.includes(codigo);
    const decidible = DECIDIBLES.some(tiene);
    const acciones = [["", decidible ? "Qué hacer…" : "Cargar"]];
    if (decidible) acciones.push(["cargar", "Cargar"]);
    if (tiene("cambio") || tiene("choque")) acciones.push(["sustituir", "Sustituir lo que hay"]);
    acciones.push(["omitir", "Omitir"]);
    return `<select data-campo="decision" data-n="${res.n}">${acciones
      .map(([valor, texto]) => `<option value="${valor}"${(fila.decision ?? "") === valor ? " selected" : ""}>${texto}</option>`)
      .join("")}</select>`;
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

  // ---- Pasos de confirmación -------------------------------------------------

  const CAMPOS = {
    instalacion: { id: "instalacion_id", texto: "centro", lista: "instalaciones", nombre: "instalacion", problemas: ["instalacion"] },
    persona: { id: "personal_id", texto: "persona", lista: "personas", nombre: "etiqueta", problemas: ["persona", "nombre"] },
    puesto: { id: "puesto_id", texto: "puesto", lista: "puestos", nombre: "puesto", problemas: ["puesto"] },
  };

  const resultadoDe = (fila) => carga.resultado.filas[fila.n - 1] ?? { problemas: [] };
  const sinResolver = (fila, campo) => CAMPOS[campo].problemas.some((p) => resultadoDe(fila).problemas.includes(p));

  // Cada grupo es una línea que confirmar: un mismo texto del archivo, o, si el archivo no lo trae
  // y no se ha podido deducir, los turnos de una persona.
  function grupos(campo, sueltas = false) {
    const def = CAMPOS[campo];
    const mapa = new Map();
    carga.filas.forEach((fila) => {
      if ([...fila.omite].some((otro) => otro !== campo)) return;
      let clave;
      if (campo === "persona") {
        clave = [fila.persona, fila.email, fila.dni].map((v) => v ?? "").join("|");
      } else if (sueltas) {
        if (fila[def.texto] || !(fila[def.id] || fila.omite.has(campo) || sinResolver(fila, campo))) return;
        clave = resultadoDe(fila).persona || fila.persona || "Sin nombre";
      } else {
        clave = fila[def.texto];
        if (!clave) return;
      }
      if (!mapa.has(clave)) mapa.set(clave, []);
      mapa.get(clave).push(fila);
    });
    return [...mapa.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], "es"))
      .map(([clave, filas]) => {
        const omitido = filas.every((f) => f.omite.has(campo));
        const pendiente = !omitido && filas.some((f) => sinResolver(f, campo));
        const ids = new Set(filas.map((f) => (campo === "persona" ? resultadoDe(f).personal_id : resultadoDe(f)[def.id])).filter(Boolean));
        return { clave, filas, omitido, pendiente, id: ids.size === 1 ? [...ids][0] : null, varios: ids.size > 1 };
      });
  }

  const pendientesDelPaso = () => {
    if (carga.paso === 2) return grupos("instalacion").filter((g) => g.pendiente).length;
    if (carga.paso === 3) return grupos("persona").filter((g) => g.pendiente).length;
    if (carga.paso === 4) {
      return [...grupos("puesto"), ...grupos("puesto", true), ...grupos("instalacion", true)].filter((g) => g.pendiente).length;
    }
    return 0;
  };

  function selector(campo, grupo, indice, sueltas) {
    const def = CAMPOS[campo];
    const datos = `data-grupo="${campo}" data-indice="${indice}"${sueltas ? ' data-sueltas="1"' : ""}`;
    const vacio = grupo.varios && !grupo.pendiente ? "Según el día (deducido)" : "— Elige —";
    const elegido = grupo.pendiente ? null : grupo.id;
    return `<select ${datos}><option value="">${vacio}</option><option value="skip"${grupo.omitido ? " selected" : ""}>No cargar</option>${catalogos[def.lista]
      .map((item) => `<option value="${item.id}"${!grupo.omitido && item.id === elegido ? " selected" : ""}>${esc(item[def.nombre])}</option>`)
      .join("")}</select>`;
  }

  function tablaGrupos(campo, titulo, sueltas = false) {
    const lista = grupos(campo, sueltas);
    if (!lista.length) return "";
    const cuerpo = lista
      .map(
        (g, i) => `<tr class="${g.pendiente ? "is-pending" : ""}">
          <td>${esc(g.clave)}</td><td class="num">${g.filas.length}</td><td>${selector(campo, g, i, sueltas)}</td></tr>`
      )
      .join("");
    return `<div class="table-wrapper programming-carga-table"><table>
      <thead><tr><th>${titulo}</th><th>Turnos</th><th>${campo === "puesto" ? "Puesto" : "Instalación"}</th></tr></thead>
      <tbody>${cuerpo}</tbody></table></div>`;
  }

  function pasoInstalaciones() {
    const tabla = tablaGrupos("instalacion", "Centro en el archivo");
    return `<p class="inline-note">Confirma a qué instalación corresponde cada centro del archivo. Lo que elijas se recuerda para las siguientes cargas.</p>
      ${tabla || '<p class="empty-state">El archivo no trae centros: la instalación se deduce por persona y día.</p>'}`;
  }

  function pasoPersonal() {
    const cuerpo = grupos("persona")
      .map((g, i) => {
        const [nombre, email, dni] = g.clave.split("|");
        const actual = catalogos.personas.find((p) => p.id === g.id);
        const duda = !g.omitido && g.filas.find((f) => resultadoDe(f).problemas.includes("nombre"));
        return `<tr class="${g.pendiente ? "is-pending" : ""}">
          <td>${esc(nombre || "Sin nombre")}<small>${esc(dni || email)}</small></td>
          <td class="num">${g.filas.length}</td>
          <td><input type="text" list="carga-fichajes-personas" data-grupo="persona" data-indice="${i}" placeholder="Buscar persona…" value="${esc(actual?.etiqueta)}"${g.omitido ? " disabled" : ""} />${
            duda
              ? `<small><strong>El DNI es de otra persona.</strong></small><button type="button" class="secondary-button" data-accion="confirmar" data-indice="${i}">Es ${esc(resultadoDe(duda).persona)}</button>`
              : ""
          }</td>
          <td><label class="programming-carga-skip"><input type="checkbox" data-omitir="${i}"${g.omitido ? " checked" : ""} /> No cargar</label></td></tr>`;
      })
      .join("");
    return `<p class="inline-note">Confirma quién es cada persona del archivo.</p>
      <div class="table-wrapper programming-carga-table"><table>
        <thead><tr><th>En el archivo</th><th>Turnos</th><th>Personal</th><th></th></tr></thead><tbody>${cuerpo}</tbody></table></div>
      <datalist id="carga-fichajes-personas">${catalogos.personas.map((p) => `<option value="${esc(p.etiqueta)}"></option>`).join("")}</datalist>`;
  }

  function pasoPuestos() {
    const porNombre = tablaGrupos("puesto", "Puesto en el archivo");
    const puestos = tablaGrupos("puesto", "Turnos sin puesto en el archivo", true);
    const instalaciones = tablaGrupos("instalacion", "Turnos sin instalación en el archivo", true);
    return `<p class="inline-note">Confirma el puesto. Lo que el archivo no trae se deduce de la programación; aquí sólo se pide lo que no se ha podido deducir.</p>
      ${porNombre + puestos + instalaciones || '<p class="empty-state">No hay nada que confirmar: los puestos se han deducido.</p>'}`;
  }

  function pasoRevisar() {
    const res = carga.resultado;
    const cuenta = (estado) => (estado === "ausentes" ? res.ausentes.length : filasDeEstado(estado).length);
    return `<p class="inline-note">${carga.filas.length} filas leídas. Todavía no se ha grabado nada.</p>
      <div class="carga-fichajes-filtros">${ESTADOS.map(
        ([estado, texto]) =>
          `<button type="button" class="${carga.filtro === estado ? "" : "secondary-button"}" data-filtro="${estado}">${texto} (${cuenta(estado)})</button>`
      ).join("")}</div>
      ${accionesEnLote()}
      ${carga.filtro === "ausentes" ? tablaAusentes() : tablaFilas()}`;
  }

  // ---- Ventana ---------------------------------------------------------------

  const $ = (selector) => dialog.querySelector(selector);

  function aviso(message = "", tone = "default") {
    const el = $("#cf-status");
    el.textContent = message;
    el.dataset.tone = tone;
  }

  function pasoArchivo() {
    return `<div class="facturacion-dropzone programming-carga-dropzone${archivo ? " has-file" : ""}" tabindex="0" role="button" aria-label="Adjuntar el archivo de fichajes">
        <strong>CSV de fichajes</strong>
        <span class="facturacion-dropzone-file">${archivo ? esc(archivo.name) : "Arrastra aquí el archivo o haz clic"}</span>
        <input type="file" id="cf-file" class="hidden" accept=".csv,text/csv" />
      </div>
      <div class="form-grid compact-form-grid programming-carga-period">
        <label>Origen
          <select id="cf-fuente">
            <option value="easyges"${fuente === "easyges" ? " selected" : ""}>Easyges</option>
            <option value="parte"${fuente === "parte" ? " selected" : ""}>Parte leído de imagen</option>
          </select>
        </label>
      </div>
      <p class="inline-note">El export del portal se reconoce solo. Un CSV con el id de cada registro actualiza esos registros en su propia vista previa.</p>`;
  }

  function pintar() {
    if (!dialog) return;
    const paso = carga?.paso ?? 1;
    const body = $("#cf-body");
    const scroll = body.dataset.paso === String(paso) ? body.scrollTop : 0;
    body.dataset.paso = paso;
    $("#cf-steps").innerHTML = PASOS.map(
      (texto, i) => `<li class="${i + 1 === paso ? "is-current" : i + 1 < paso ? "is-done" : ""}"><span>${i + 1}</span> ${texto}</li>`
    ).join("");
    const ocupado = ocupadoLectura || Boolean(carga?.ocupado);

    if (paso === 1) body.innerHTML = pasoArchivo();
    else if (!carga.resultado) body.innerHTML = `<p class="empty-state">${ocupado ? "Revisando el archivo…" : "No se pudo revisar el archivo."}</p>`;
    else body.innerHTML = [pasoInstalaciones, pasoPersonal, pasoPuestos, pasoRevisar][paso - 2]();
    body.scrollTop = scroll;

    const nuevas = carga?.resultado ? filasDeEstado("nueva").length : 0;
    $("#cf-back").classList.toggle("hidden", paso === 1);
    $("#cf-back").disabled = ocupado;
    $("#cf-next").classList.toggle("hidden", paso === 5);
    $("#cf-next").disabled = ocupado || (paso > 1 && (!carga.resultado || pendientesDelPaso() > 0));
    $("#cf-load").classList.toggle("hidden", paso !== 5);
    $("#cf-load").disabled = ocupado || !carga?.resultado || (!nuevas && !carga.borrar.size);
    // El decorador de iconos toma el texto de aria-label: hay que cambiar los dos.
    const rotulo = `Cargar ${nuevas} registro${nuevas === 1 ? "" : "s"}`;
    $("#cf-load").setAttribute("aria-label", rotulo);
    $("#cf-load").textContent = rotulo;
    if (ocupado) {
      body.querySelectorAll("select, input, button").forEach((el) => {
        el.disabled = true;
      });
    }
    if (carga?.resultado && paso > 1 && paso < 5) {
      const pendientes = pendientesDelPaso();
      aviso(ocupado ? "Revisando…" : pendientes ? `Quedan ${pendientes} por confirmar.` : "Todo confirmado.");
    } else if (!ocupado) {
      aviso("");
    } else {
      aviso("Revisando…");
    }
  }

  // ---- Decisiones ------------------------------------------------------------

  function elegir(campo, grupo, valor) {
    const def = CAMPOS[campo];
    // Si unos turnos del grupo ya se deducen solos y otros no, sólo se rellenan los que faltan.
    const faltan = grupo.filas.filter((f) => sinResolver(f, campo));
    const destino = grupo.varios && faltan.length && valor && valor !== "skip" ? faltan : grupo.filas;
    destino.forEach((fila) => {
      if (valor === "skip") {
        fila.omite.add(campo);
        return;
      }
      fila.omite.delete(campo);
      if (valor) fila[def.id] = Number(valor);
      else delete fila[def.id];
    });
    void revisar();
  }

  const grupoDe = (el) => grupos(el.dataset.grupo, Boolean(el.dataset.sueltas))[Number(el.dataset.indice)];

  async function grabar() {
    const res = carga.resultado;
    const nuevas = filasDeEstado("nueva");
    const sustituye = nuevas.filter((fila) => carga.filas[fila.n - 1].decision === "sustituir").length;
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
      carga = null;
      dialog.close();
      await fetchControlFilterOptions();
      await fetchControlRecords();
      setStatus(
        `Carga hecha: ${hecho.insertadas} registros nuevos, ${hecho.sustituidas} sustituidos, ${hecho.borradas} borrados y ${hecho.previsiones_sustituidas} previsiones reemplazadas.`,
        "success"
      );
    } catch (error) {
      actual.ocupado = false;
      pintar();
      aviso(`No se ha cargado nada: ${error.message}`, "error");
    }
  }

  async function leer() {
    if (!archivo) {
      aviso("Arrastra o selecciona un archivo CSV.", "error");
      return;
    }
    ocupadoLectura = true;
    pintar();
    try {
      if (!(await ensurePrivateSession({ silent: true }))) throw new Error("Necesitas iniciar sesión para cargar datos.");
      const leido = await prepareControlImportFromCsv(archivo);
      if (!leido) {
        ocupadoLectura = false;
        dialog.close();
        return;
      }
      if (!leido.filas.length) throw new Error("No se han encontrado registros validos en el CSV.");
      await cargarCatalogos();
      carga = {
        fuente: leido.fuente === "portal" ? "portal" : fuente,
        filas: leido.filas.map((fila, indice) => ({ ...fila, n: indice + 1, omite: new Set() })),
        resultado: null,
        borrar: new Set(),
        paso: 2,
        filtro: "pendiente",
        limite: PASO,
        ocupado: false,
        vuelta: 0,
      };
      ocupadoLectura = false;
      await revisar();
    } catch (error) {
      ocupadoLectura = false;
      pintar();
      aviso(error.message, "error");
    }
  }

  function irA(paso) {
    carga.paso = paso;
    if (paso === 5) {
      carga.filtro = filasDeEstado("pendiente").length ? "pendiente" : "nueva";
      carga.limite = PASO;
    }
    pintar();
  }

  function alPulsar(event) {
    const zona = event.target.closest(".programming-carga-dropzone");
    if (zona) {
      if (event.target.id !== "cf-file") $("#cf-file").click();
      return;
    }
    const boton = event.target.closest("button");
    if (!boton || !carga?.resultado) return;
    const { filtro, accion, lote, problema, indice } = boton.dataset;
    if (filtro) {
      carga.filtro = filtro;
      carga.limite = PASO;
      pintar();
    } else if (lote) {
      filasDeEstado("pendiente")
        .filter((fila) => fila.problemas.includes(problema))
        .forEach((fila) => {
          carga.filas[fila.n - 1].decision = lote;
        });
      void revisar();
    } else if (accion === "confirmar") {
      grupos("persona")[Number(indice)].filas.forEach((fila) => {
        fila.confirma_nombre = true;
      });
      void revisar();
    } else if (accion === "mas") {
      carga.limite += PASO;
      pintar();
    } else if (accion === "marcar" || accion === "desmarcar") {
      carga.borrar = new Set(accion === "marcar" ? carga.resultado.ausentes.map((a) => a.id) : []);
      pintar();
    }
  }

  function alCambiar(event) {
    const el = event.target;
    if (el.id === "cf-file") {
      elegirArchivo(el.files?.[0]);
    } else if (el.id === "cf-fuente") {
      fuente = el.value;
    } else if (!carga) {
      return;
    } else if (el.dataset.borrar) {
      const id = Number(el.dataset.borrar);
      if (el.checked) carga.borrar.add(id);
      else carga.borrar.delete(id);
      pintar();
    } else if (el.dataset.omitir !== undefined) {
      elegir("persona", grupos("persona")[Number(el.dataset.omitir)], el.checked ? "skip" : "");
    } else if (el.dataset.grupo === "persona") {
      const persona = catalogos.personas.find((p) => p.etiqueta === el.value);
      if (persona || !el.value) elegir("persona", grupoDe(el), persona?.id ?? "");
    } else if (el.dataset.grupo) {
      elegir(el.dataset.grupo, grupoDe(el), el.value);
    } else if (el.dataset.campo === "decision") {
      carga.filas[Number(el.dataset.n) - 1].decision = el.value || null;
      void revisar();
    }
  }

  // ---- Entrada ---------------------------------------------------------------

  function elegirArchivo(file) {
    if (!file) return;
    archivo = file;
    pintar();
  }

  function cerrar() {
    if (carga?.ocupado || ocupadoLectura) return;
    if (carga && !window.confirm("Hay una carga en curso. ¿Descartarla?")) return;
    carga = null;
    dialog.close();
  }

  function construir() {
    if (dialog) return;
    dialog = document.createElement("dialog");
    dialog.id = "carga-fichajes-dialog";
    dialog.className = "facturacion-dialog programming-carga-dialog carga-fichajes-dialog";
    dialog.innerHTML = `
      <div class="facturacion-dialog-header">
        <h3>Cargar datos de fichajes</h3>
        <button type="button" data-cerrar aria-label="Cerrar">×</button>
      </div>
      <ol class="programming-carga-steps" id="cf-steps"></ol>
      <div id="cf-body" class="programming-carga-body"></div>
      <p id="cf-status" class="panel-status-message" role="status" aria-live="polite"></p>
      <div class="detail-actions programming-carga-footer">
        <button type="button" class="secondary-button" data-cerrar data-icon="close" data-icon-mode="icon-text">Cancelar</button>
        <span class="programming-carga-spacer"></span>
        <button type="button" class="secondary-button" id="cf-back" data-icon="previous" data-icon-mode="icon-text">Atrás</button>
        <button type="button" id="cf-next" data-icon="next" data-icon-mode="icon-text">Continuar</button>
        <button type="button" id="cf-load" class="hidden">Cargar</button>
      </div>`;
    document.body.appendChild(dialog);
    dialog.querySelectorAll("[data-cerrar]").forEach((b) => b.addEventListener("click", cerrar));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      cerrar();
    });
    $("#cf-back").addEventListener("click", () => {
      if (carga.paso > 2) irA(carga.paso - 1);
      else if (window.confirm("Se descartan las confirmaciones de este archivo. ¿Volver?")) {
        carga = null;
        pintar();
      }
    });
    $("#cf-next").addEventListener("click", () => {
      if (!carga) void leer();
      else irA(carga.paso + 1);
    });
    $("#cf-load").addEventListener("click", () => void grabar());
    const body = $("#cf-body");
    body.addEventListener("click", alPulsar);
    body.addEventListener("change", alCambiar);
    body.addEventListener("keydown", (event) => {
      if (event.target.closest(".programming-carga-dropzone") && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        $("#cf-file").click();
      }
    });
    ["dragenter", "dragover", "dragleave", "drop"].forEach((nombre) =>
      dialog.addEventListener(nombre, (event) => {
        event.preventDefault();
        const zona = event.target.closest?.(".programming-carga-dropzone");
        zona?.classList.toggle("is-dragover", nombre === "dragenter" || nombre === "dragover");
        if (nombre === "drop" && zona) elegirArchivo(event.dataTransfer?.files?.[0]);
      })
    );
  }

  function nueva() {
    construir();
    archivo = null;
    carga = null;
    ocupadoLectura = false;
    pintar();
    if (!dialog.open) dialog.showModal();
  }

  return { esPortal, leerPortal, nueva };
})();
