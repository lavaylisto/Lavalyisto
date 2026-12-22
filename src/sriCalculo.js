// 🧾 Cálculo y XML de la factura electrónica (SRI Ecuador, esquema off-line, factura versión 1.1.0).
// Lo usan la pantalla (para mostrar los valores) y el servidor api/sri.js (para armar el XML), así siempre coinciden.

export const FORMAS_PAGO = {
  "01": "Sin utilización del sistema financiero (efectivo)",
  "16": "Tarjeta de débito",
  "19": "Tarjeta de crédito",
  "20": "Otros con utilización del sistema financiero (transferencia)",
};
export const TARIFAS = { 15: "4", 5: "5", 0: "0" }; // tarifa → código de porcentaje del SRI
export const LIMITE_CONSUMIDOR_FINAL = 50;
export const LEYENDA_RIMPE = {
  general: "",
  emprendedor: "CONTRIBUYENTE RÉGIMEN RIMPE",
  popular: "CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE",
};

const c = (n) => Math.round((Number(n) || 0) * 100 + 1e-7); // a centavos
const d2 = (cent) => (cent / 100).toFixed(2);
const soloDig = (s) => String(s || "").replace(/\D/g, "");

// El SRI no acepta emojis ni saltos de línea en los textos
export const limpiarTexto = (s, max = 300) =>
  String(s ?? "").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[\r\n\t]+/g, " ")
    .replace(/[^\u0020-\u007E\u00A1-\u024F]/g, "").replace(/\s+/g, " ").trim().slice(0, max).trim();

export const fechaEcuador = (fecha = new Date()) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(fecha);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g("day")}/${g("month")}/${g("year")}`;
};

export const cedulaValida = (v) => {
  if (!/^\d{10}$/.test(v)) return false;
  const prov = Number(v.slice(0, 2));
  if (!((prov >= 1 && prov <= 24) || prov === 30) || Number(v[2]) > 5) return false;
  let s = 0;
  for (let i = 0; i < 9; i++) { let n = Number(v[i]) * (i % 2 === 0 ? 2 : 1); if (n > 9) n -= 9; s += n; }
  return (10 - (s % 10)) % 10 === Number(v[9]);
};
export const rucValido = (v) => {
  if (!/^\d{13}$/.test(v) || v.endsWith("000") || v === "9999999999999") return false;
  const prov = Number(v.slice(0, 2));
  if (!((prov >= 1 && prov <= 24) || prov === 30)) return false;
  // Persona natural: los 10 primeros son su cédula. Sociedades: el propio SRI valida el dígito.
  return Number(v[2]) <= 5 ? cedulaValida(v.slice(0, 10)) : true;
};

// "" si está bien; si no, el motivo en español
export const errorComprador = (comp, total) => {
  const tipo = comp?.tipo, id = String(comp?.id || "").trim();
  if (tipo === "07") return c(total) > LIMITE_CONSUMIDOR_FINAL * 100 ? `Las ventas de más de $${LIMITE_CONSUMIDOR_FINAL} necesitan los datos del cliente (no se puede consumidor final).` : "";
  if (!limpiarTexto(comp?.nombre)) return "Falta el nombre o razón social del cliente.";
  if (tipo === "05") return cedulaValida(id) ? "" : "La cédula no es válida (revisa los 10 dígitos).";
  if (tipo === "04") return rucValido(id) ? "" : "El RUC no es válido (revisa los 13 dígitos).";
  if (tipo === "06" || tipo === "08") return /^[A-Za-z0-9-]{3,20}$/.test(id) ? "" : "El pasaporte no es válido.";
  return "Elige el tipo de identificación.";
};

export const errorEmisor = (e) => {
  if (!e) return "Falta configurar los datos del negocio.";
  if (!["1", "2"].includes(String(e.ambiente))) return "Falta elegir el ambiente (pruebas o producción).";
  if (!rucValido(String(e.ruc || ""))) return "El RUC del negocio no es válido.";
  if (!limpiarTexto(e.razonSocial)) return "Falta la razón social (como consta en el RUC).";
  if (!limpiarTexto(e.dirMatriz)) return "Falta la dirección matriz.";
  if (!/^\d{3}$/.test(e.estab || "") || !/^\d{3}$/.test(e.ptoEmi || "")) return "Establecimiento y punto de emisión deben tener 3 dígitos (ej. 001).";
  if (!(e.regimen in LEYENDA_RIMPE)) return "Falta elegir el régimen tributario.";
  if (!(String(e.tarifa) in TARIFAS)) return "Falta elegir la tarifa de IVA.";
  if (e.regimen === "popular" && Number(e.tarifa) !== 0) return "Negocio Popular factura con IVA 0%.";
  if (e.rucProveedor && !rucValido(e.rucProveedor)) return "El RUC del proveedor del sistema no es válido.";
  return "";
};

const repartir = (total, pesos) => { // reparte centavos sin perder ninguno
  const suma = pesos.reduce((a, p) => a + p, 0) || 1;
  const crudo = pesos.map((p) => (total * p) / suma);
  const out = crudo.map(Math.floor);
  let falta = total - out.reduce((a, x) => a + x, 0);
  crudo.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (falta > 0) { out[i]++; falta--; } });
  return out;
};

const precioDe = (it) => { const p = it.precio ?? parseFloat(it.pC); return Number(p) || 0; };

// Los precios YA incluyen IVA: el total de la factura es exactamente lo que pagó el cliente.
export const calcularFactura = (venta, tarifa) => {
  const t = Number(tarifa) || 0;
  const lineas = (venta?.items || []).map((it) => ({ desc: limpiarTexto(it.label || it.lC) || "Servicio de lavandería", cant: Number(it.piezas) || 1, precio: precioDe(it), producto: !!it.esProducto }));
  const positivas = lineas.filter((l) => l.precio > 0 && l.cant > 0);
  const total = c(venta?.total);
  if (total <= 0) return { error: "La orden tiene total $0: no hay nada que facturar." };
  const brutos = positivas.map((l) => c(l.cant * l.precio));
  const bruto = brutos.reduce((a, x) => a + x, 0);
  if (!positivas.length || total - bruto > 2) return { error: `Los servicios de la orden suman $${d2(bruto)} pero el total es $${d2(total)}. Corrige la orden antes de facturar.` };

  let base = Math.round(total / (1 + t / 100));
  const ivaDe = (b) => Math.round((b * t) / 100 + 1e-7);
  const exacta = [base, base - 1, base + 1].find((b) => b + ivaDe(b) === total);
  if (exacta != null) base = exacta;
  const iva = total - base;

  const hayDesc = bruto > total;
  const netos = repartir(base, brutos);
  const ivas = repartir(iva, netos.map((n) => n || 0));
  const detalles = positivas.map((l, i) => {
    const neto = netos[i];
    const sinDesc = hayDesc ? Math.max(neto, Math.round(brutos[i] / (1 + t / 100))) : neto;
    return { codigo: l.producto ? "PROD" : "SERV", descripcion: l.desc, cantidad: l.cant, precioUnitario: (sinDesc / 100 / l.cant).toFixed(6), descuento: d2(sinDesc - neto), subtotal: d2(neto), iva: d2(ivas[i]) };
  });
  return {
    detalles, tarifa: t, base: d2(base), iva: d2(iva), total: d2(total),
    descuento: d2(detalles.reduce((a, x) => a + c(x.descuento), 0)),
  };
};

// Formas de pago según lo que se cobró en caja
export const pagosDeVenta = (venta, codTarjeta = "19") => {
  const total = c(venta?.total), g = {};
  (venta?.abonos || []).forEach((a) => {
    const m = String(a.metodo || "").toLowerCase();
    const cod = m.includes("transf") || m.includes("dep") ? "20" : m.includes("tarj") ? codTarjeta : "01";
    g[cod] = (g[cod] || 0) + c(a.monto);
  });
  const filas = Object.entries(g).filter(([, m]) => m > 0);
  const suma = filas.reduce((a, [, m]) => a + m, 0);
  if (!filas.length) return [{ formaPago: "01", total: d2(total) }];
  if (suma === total) return filas.map(([formaPago, m]) => ({ formaPago, total: d2(m) }));
  return [{ formaPago: filas.sort((a, b) => b[1] - a[1])[0][0], total: d2(total) }];
};

// Clave de acceso de 49 dígitos (módulo 11)
export const claveAcceso = ({ fecha, ruc, ambiente, estab, ptoEmi, secuencial, codigoNumerico }) => {
  const b = soloDig(fecha) + "01" + ruc + ambiente + estab + ptoEmi + secuencial + codigoNumerico + "1";
  if (!/^\d{48}$/.test(b)) throw new Error("Datos incompletos para la clave de acceso");
  let f = 2, s = 0;
  for (let i = 47; i >= 0; i--) { s += Number(b[i]) * f; f = f === 7 ? 2 : f + 1; }
  const r = 11 - (s % 11);
  return b + (r === 11 ? 0 : r === 10 ? 1 : r);
};

const x = (s, max) => limpiarTexto(s, max).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tag = (n, v, max) => (v === "" || v == null ? "" : `<${n}>${x(v, max)}</${n}>`);

// solicitud = { emisor, comprador, calculo, pagos, fecha, secuencial, codigoNumerico, folio }
export const xmlFactura = (s) => {
  const e = s.emisor, k = s.calculo, cp = s.comprador, cf = cp.tipo === "07";
  const clave = claveAcceso({ fecha: s.fecha, ruc: e.ruc, ambiente: e.ambiente, estab: e.estab, ptoEmi: e.ptoEmi, secuencial: s.secuencial, codigoNumerico: s.codigoNumerico });
  const cod = TARIFAS[k.tarifa];
  const adicionales = [["Orden", s.folio], ["Email", cf ? "" : cp.email], ["Teléfono", cf ? "" : cp.tel], ["RUC Proveedor", e.rucProveedor]].filter(([, v]) => limpiarTexto(v));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<factura id="comprobante" version="1.1.0"><infoTributaria>` +
    tag("ambiente", e.ambiente) + tag("tipoEmision", "1") + tag("razonSocial", e.razonSocial) + tag("nombreComercial", e.nombreComercial) + tag("ruc", e.ruc) +
    tag("claveAcceso", clave) + tag("codDoc", "01") + tag("estab", e.estab) + tag("ptoEmi", e.ptoEmi) + tag("secuencial", s.secuencial) + tag("dirMatriz", e.dirMatriz) +
    tag("contribuyenteRimpe", LEYENDA_RIMPE[e.regimen]) + `</infoTributaria><infoFactura>` +
    tag("fechaEmision", s.fecha) + tag("dirEstablecimiento", e.dirEstablecimiento || e.dirMatriz) + tag("obligadoContabilidad", e.obligadoContabilidad ? "SI" : "NO") +
    tag("tipoIdentificacionComprador", cp.tipo) + tag("razonSocialComprador", cf ? "CONSUMIDOR FINAL" : cp.nombre) + tag("identificacionComprador", cf ? "9999999999999" : String(cp.id).trim(), 20) +
    tag("direccionComprador", cf ? "" : cp.direccion) + tag("totalSinImpuestos", k.base) + tag("totalDescuento", k.descuento) +
    `<totalConImpuestos><totalImpuesto>${tag("codigo", "2")}${tag("codigoPorcentaje", cod)}${tag("baseImponible", k.base)}${tag("valor", k.iva)}</totalImpuesto></totalConImpuestos>` +
    tag("propina", "0.00") + tag("importeTotal", k.total) + tag("moneda", "DOLAR") +
    `<pagos>${s.pagos.map((p) => `<pago>${tag("formaPago", p.formaPago)}${tag("total", p.total)}</pago>`).join("")}</pagos></infoFactura><detalles>` +
    k.detalles.map((d) => `<detalle>${tag("codigoPrincipal", d.codigo, 25)}${tag("descripcion", d.descripcion)}${tag("cantidad", Number(d.cantidad).toFixed(6))}${tag("precioUnitario", d.precioUnitario)}${tag("descuento", d.descuento)}${tag("precioTotalSinImpuesto", d.subtotal)}<impuestos><impuesto>${tag("codigo", "2")}${tag("codigoPorcentaje", cod)}${tag("tarifa", Number(k.tarifa).toFixed(2))}${tag("baseImponible", d.subtotal)}${tag("valor", d.iva)}</impuesto></impuestos></detalle>`).join("") +
    `</detalles>` + (adicionales.length ? `<infoAdicional>${adicionales.map(([n, v]) => `<campoAdicional nombre="${n}">${x(v)}</campoAdicional>`).join("")}</infoAdicional>` : "") + `</factura>`;
  return { xml, clave };
};
