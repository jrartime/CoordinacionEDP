// Guía breve de cada pantalla: un botón «?» en la cabecera (y en el panel de marcar a mano)
// abre en un panel lo que se puede hacer en la pantalla que se está viendo.
(function () {
  "use strict";

  const GUIAS = {
    inicio: ["Qué hace cada botón", [
      ["Mi horario", "Tus turnos previstos, para fichar cada uno. Se activa si tienes horario este mes."],
      ["Marcar a mano", "Para anotar unas horas que no salen en tu horario."],
      ["Mi mes", "Lo que llevas fichado: resumen, listado y calendario."],
      ["Mi listado", "Todos tus fichajes con filtros. Sólo aparece en pantallas grandes."],
      ["Pasar lista", "Asistencia del alumnado de Concilia. Sólo aparece si tienes centro asignado."],
    ]],
    horario: ["Mi horario", [
      ["Cambiar de día", "Usa ‹ y ›. «Ir a hoy» te devuelve al día actual."],
      ["Fichar", "Toca el turno, ajusta la entrada y la salida (±15 minutos) y pulsa «Fichar»."],
      ["Días futuros", "Se guardan como previsión. Cuando llegue el día, ábrela y pulsa «Confirmar fichaje»."],
      ["Colores", "Verde: fichado. Naranja: previsión. Gris: sin fichar."],
      ["Comentario", "Es obligatorio si el tipo de jornada es «Otro»."],
      ["Correcciones", "Para cambiar o borrar un día pasado hay que escribir el motivo."],
      ["Mes cerrado", "El mes anterior sólo se puede fichar los días 1 y 2. Después, sólo consulta."],
    ]],
    manual: ["Marcar a mano", [
      ["Datos", "Elige fecha, instalación, puesto, tipo de jornada y horas."],
      ["Instalación o puesto", "Salen los que tienes asignados en esa fecha. Si falta alguno, avisa a tu coordinación."],
      ["Fechas futuras", "Se guardan como previsión y se confirman cuando llegue el día."],
      ["Varios días iguales", "«Crear y añadir otro registro» repite todo menos la fecha."],
    ]],
    mes: ["Mi mes", [
      ["Resumen", "Días y horas del mes, también por tipo de jornada. Las previsiones no suman."],
      ["Listado", "Toca un registro para ir a ese día."],
      ["Calendario", "«Ver calendario» crea una imagen del mes que puedes descargar."],
    ]],
    listado: ["Mis fichajes", [
      ["Filtros", "Elige fechas, instalación, puesto, horas o jornada. Los totales siguen a los filtros."],
      ["Previsiones", "Se ven en la tabla, pero no suman."],
      ["Corregir", "Para cambiar o borrar un fichaje. Los meses cerrados los corrige coordinación."],
      ["Actualizar", "Vuelve a cargar los datos."],
    ]],
    lista: ["Pasar lista", [
      ["Centro y día", "Elige el centro arriba y cambia de día con ‹ y ›."],
      ["Asistencia", "Marca la casilla de quien ha venido. Se guarda al momento."],
      ["Qué días", "Se marca en la semana en curso, hasta hoy. Otros días sólo se consultan."],
      ["Avisos", "Bajo cada nombre: alergias, NEE, si se va solo, comedor y permisos."],
      ["Datos", "Muestra alergias, observaciones y quién puede recoger. Compruébalo antes de entregar a un menor."],
      ["Protección de datos", "Son datos de menores: no hagas capturas ni los compartas."],
    ]],
    alumnado: ["Alumnado", [
      ["Buscar", "Escribe parte del nombre y toca a la persona para abrir su ficha."],
      ["Modificar", "Cambia lo necesario y pulsa «Guardar cambios». Sólo se guarda lo que toques."],
      ["Altas y bajas", "Las altas y los cambios de centro, semana u horario se hacen en la web de coordinación."],
      ["Protección de datos", "Son datos de menores: consulta sólo lo que necesites."],
    ]],
  };

  const visible = (id) => {
    const node = document.getElementById(id);
    return Boolean(node) && !node.hidden;
  };

  // La pantalla que se está viendo, por lo que haya visible.
  function pantalla() {
    if (document.getElementById("lista-view")) return visible("alumnado-view") ? "alumnado" : "lista";
    if (document.getElementById("listado")) return "listado";
    if (visible("day-view")) return "horario";
    if (visible("month-view")) return "mes";
    return "inicio";
  }

  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  };

  const dialog = el("dialog");
  dialog.className = "guia";
  const title = el("h2");
  const list = el("dl");
  const close = el("button", "Entendido");
  close.type = "button";
  close.className = "primary wide";
  close.addEventListener("click", () => dialog.close());
  dialog.append(title, list, close);
  document.body.append(dialog);

  function open(clave) {
    const [heading, items] = GUIAS[clave];
    title.textContent = heading;
    list.replaceChildren(...items.flatMap(([term, text]) => [el("dt", term), el("dd", text)]));
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function helpButton(className, clave) {
    const button = el("button", "?");
    button.type = "button";
    button.className = className;
    button.setAttribute("aria-label", "Ayuda de esta pantalla");
    button.addEventListener("click", () => open(clave()));
    return button;
  }

  // Sin sesión no hay nada que explicar.
  const header = helpButton("help-button", pantalla);
  document.querySelector(".bar").append(header);
  const login = document.getElementById("login-view");
  if (login) {
    const sync = () => { header.hidden = !login.hidden; };
    new MutationObserver(sync).observe(login, { attributes: true, attributeFilter: ["hidden"] });
    sync();
  }

  const manualTitle = document.querySelector("#manual h2");
  manualTitle?.append(helpButton("help-button inline", () => "manual"));
})();
