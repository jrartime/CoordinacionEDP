// Calendario de horas por día y función, compartido por Facturación
// (Preparación de facturas) y el Informe individual de Registros.
//
// entries: [{ fecha: "YYYY-MM-DD", label: "Función", horas: número }]
// Devuelve el HTML (meses de lunes a domingo, horas por función en cada día y
// total por función al final) y las filas planas para el PDF.
(function () {
  const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  const pad = (n) => String(n).padStart(2, "0");
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const defaultFmt = (value) => (Number(value) || 0).toLocaleString("es-ES", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  function aggregate(entries) {
    const perDay = new Map();
    const totals = new Map();
    entries.forEach((entry) => {
      const horas = Number(entry.horas) || 0;
      const day = String(entry.fecha).slice(0, 10);
      const label = entry.label || "Sin función";
      if (!perDay.has(day)) perDay.set(day, new Map());
      const dayMap = perDay.get(day);
      dayMap.set(label, (dayMap.get(label) || 0) + horas);
      totals.set(label, (totals.get(label) || 0) + horas);
    });
    const labels = Array.from(totals.keys()).sort((a, b) => a.localeCompare(b, "es"));
    return { perDay, totals, labels };
  }

  function listMonths(from, to) {
    const [fy, fm] = from.split("-").map(Number);
    const [ty, tm] = to.split("-").map(Number);
    const months = [];
    let y = fy;
    let m = fm;
    while (y < ty || (y === ty && m <= tm)) {
      months.push({ y, m });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return months;
  }

  function renderHtml({ from, to, entries, fmt = defaultFmt, totalTitle = "Total de horas por función" }) {
    if (!from || !to) return "";
    const { perDay, totals, labels } = aggregate(entries);
    const cellStyle = "vertical-align:top;min-width:92px;height:64px;padding:3px 5px;font-size:0.72rem;";
    const monthHtml = listMonths(from, to).map(({ y, m }) => {
      const daysInMonth = new Date(y, m, 0).getDate();
      const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7;
      const cells = [];
      for (let i = 0; i < offset; i += 1) cells.push(`<td style="${cellStyle}"></td>`);
      for (let d = 1; d <= daysInMonth; d += 1) {
        const iso = `${y}-${pad(m)}-${pad(d)}`;
        const inRange = iso >= from && iso <= to;
        const dayMap = perDay.get(iso);
        const lines = dayMap ? labels.filter((l) => dayMap.has(l)).map((l) =>
          `<div title="${esc(l)}">${labels.length > 1 ? `${esc(l)}: ` : ""}<strong>${fmt(dayMap.get(l))}</strong></div>`).join("") : "";
        cells.push(`<td style="${cellStyle}${inRange ? "" : "opacity:.35;"}"><div class="muted-text">${d}</div>${lines}</td>`);
      }
      while (cells.length % 7) cells.push(`<td style="${cellStyle}"></td>`);
      const rows = [];
      for (let i = 0; i < cells.length; i += 7) rows.push(`<tr>${cells.slice(i, i + 7).join("")}</tr>`);
      return `
        <h4>${MONTHS[m - 1]} ${y}</h4>
        <div class="table-scroll">
          <table class="facturacion-table">
            <thead><tr><th>Lun</th><th>Mar</th><th>Mié</th><th>Jue</th><th>Vie</th><th>Sáb</th><th>Dom</th></tr></thead>
            <tbody>${rows.join("")}</tbody>
          </table>
        </div>`;
    }).join("");
    const grand = labels.reduce((sum, l) => sum + totals.get(l), 0);
    return `
      ${monthHtml}
      <h4>${esc(totalTitle)}</h4>
      <div class="table-scroll">
        <table class="facturacion-table">
          <thead><tr><th>Función</th><th>Horas</th></tr></thead>
          <tbody>
            ${labels.map((l) => `<tr><td>${esc(l)}</td><td class="numeric">${fmt(totals.get(l))}</td></tr>`).join("")}
            ${labels.length > 1 ? `<tr><td><strong>Total</strong></td><td class="numeric"><strong>${fmt(grand)}</strong></td></tr>` : ""}
          </tbody>
        </table>
      </div>`;
  }

  // Dibuja el calendario en un jsPDF a partir de la posición y. Devuelve la y final.
  function drawPdf(doc, { from, to, entries, fmt = defaultFmt, margin = 12, y, pageHeight = 297, bottomMargin = 16 }) {
    const { perDay, totals, labels } = aggregate(entries);
    const pageWidth = doc.internal.pageSize.getWidth();
    const colW = (pageWidth - margin * 2) / 7;
    const lineH = 3.4;
    const ensure = (needed) => {
      if (y + needed <= pageHeight - bottomMargin) return;
      doc.addPage();
      y = margin;
    };
    listMonths(from, to).forEach(({ y: yy, m }) => {
      const daysInMonth = new Date(yy, m, 0).getDate();
      const offset = (new Date(yy, m - 1, 1).getDay() + 6) % 7;
      ensure(24);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text(`${MONTHS[m - 1]} ${yy}`, margin, y + 4);
      y += 7;
      doc.setFontSize(7.5);
      ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].forEach((name, i) => {
        doc.setFillColor(235, 238, 242);
        doc.rect(margin + i * colW, y, colW, 5, "FD");
        doc.text(name, margin + i * colW + colW / 2, y + 3.5, { align: "center" });
      });
      y += 5;
      const weeks = Math.ceil((offset + daysInMonth) / 7);
      for (let w = 0; w < weeks; w += 1) {
        const dayLines = [];
        for (let c = 0; c < 7; c += 1) {
          const d = w * 7 + c - offset + 1;
          const iso = `${yy}-${pad(m)}-${pad(d)}`;
          const dayMap = d >= 1 && d <= daysInMonth ? perDay.get(iso) : null;
          dayLines.push(dayMap ? labels.filter((l) => dayMap.has(l)).map((l) => (labels.length > 1 ? `${l}: ` : "") + fmt(dayMap.get(l))) : []);
        }
        const rowH = Math.max(9, 5 + Math.max(...dayLines.map((l) => l.length)) * lineH);
        ensure(rowH);
        for (let c = 0; c < 7; c += 1) {
          const d = w * 7 + c - offset + 1;
          const valid = d >= 1 && d <= daysInMonth;
          const iso = `${yy}-${pad(m)}-${pad(d)}`;
          const inRange = valid && iso >= from && iso <= to;
          doc.setDrawColor(150);
          doc.rect(margin + c * colW, y, colW, rowH);
          if (!valid) continue;
          doc.setFont("helvetica", "normal");
          doc.setFontSize(7);
          doc.setTextColor(inRange ? 90 : 190);
          doc.text(String(d), margin + c * colW + 1, y + 3);
          doc.setTextColor(0);
          doc.setFont("helvetica", "bold");
          dayLines[c].forEach((text, i) => doc.text(text, margin + c * colW + 1, y + 6.5 + i * lineH, { maxWidth: colW - 2 }));
        }
        y += rowH;
      }
      doc.setFont("helvetica", "normal");
      y += 5;
    });
    ensure(14 + labels.length * 6);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("Total de horas por función", margin, y + 4);
    y += 8;
    doc.setFontSize(8.5);
    const totalRows = labels.map((l) => [l, fmt(totals.get(l))]);
    if (labels.length > 1) totalRows.push(["Total", fmt(labels.reduce((s, l) => s + totals.get(l), 0))]);
    totalRows.forEach(([label, value], i) => {
      const last = labels.length > 1 && i === totalRows.length - 1;
      doc.setFont("helvetica", last ? "bold" : "normal");
      doc.rect(margin, y, 100, 6);
      doc.rect(margin + 100, y, 30, 6);
      doc.text(label, margin + 1.5, y + 4.2, { maxWidth: 97 });
      doc.text(value, margin + 128.5, y + 4.2, { align: "right" });
      y += 6;
    });
    return y;
  }

  window.CoordinacionCalendarioHoras = { renderHtml, drawPdf, aggregate };
})();
