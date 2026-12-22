import { useState, useEffect, useMemo } from "react";
import { db, authReady } from "./firebase";
import { doc, getDoc, setDoc, onSnapshot, runTransaction } from "firebase/firestore";
import { calcularFactura, pagosDeVenta, claveAcceso, errorComprador, errorEmisor, fechaEcuador, limpiarTexto, FORMAS_PAGO, LEYENDA_RIMPE, LIMITE_CONSUMIDOR_FINAL } from "./sriCalculo";

// 🧾 FACTURACIÓN ELECTRÓNICA SRI — emitir desde la orden, reintentar, imprimir el RIDE y configurar.
// Firestore: configSRI/emisor (datos del negocio), configSRI/sec_* (último número usado), facturasSRI/{folio} (cada factura).
// La firma electrónica NO pasa por aquí: vive en Vercel y la usa api/sri.js.

const inp = { boxSizing: "border-box", width: "100%", padding: "9px 11px", borderRadius: 8, border: "1.5px solid #d0dce8", fontSize: 14, background: "#f8fbfd", color: "#1a3c5e" };
const lbl = { display: "block", fontSize: 12, color: "#667", margin: "10px 0 4px", fontWeight: 600 };
const btn = (bg, col = "#fff") => ({ padding: "11px 14px", background: bg, color: col, border: "none", borderRadius: 9, fontSize: 14, fontWeight: 700, cursor: "pointer" });
const caja = (bg, col) => ({ background: bg, color: col, borderRadius: 9, padding: "10px 12px", fontSize: 13, marginTop: 10, lineHeight: 1.45 });
const fondo = { position: "fixed", inset: 0, background: "rgba(10,25,45,.55)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 12 };
const hoja = { background: "#fff", borderRadius: 16, width: "100%", maxWidth: 440, maxHeight: "92vh", overflowY: "auto", padding: 18 };
const fila = { display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13, padding: "3px 0" };

const K_CLAVE = "ll_sri_clave";
const leerClave = () => { try { return localStorage.getItem(K_CLAVE) || ""; } catch { return ""; } };
const guardarClave = (v) => { try { v ? localStorage.setItem(K_CLAVE, v) : localStorage.removeItem(K_CLAVE); } catch {} };

const EMISOR_INI = { ambiente: "1", ruc: "", razonSocial: "", nombreComercial: "Lava & Listo", dirMatriz: "", dirEstablecimiento: "", estab: "001", ptoEmi: "002", regimen: "popular", tarifa: "0", obligadoContabilidad: false, rucProveedor: "" };
const esPrueba = (amb) => String(amb) === "1";
const idFactura = (folio, amb) => String(folio) + (esPrueba(amb) ? "_PRUEBA" : "");
const refSec = (e) => doc(db, "configSRI", `sec_${e.ambiente}_${e.estab}_${e.ptoEmi}`);
const numeroDe = (s) => `${s.emisor.estab}-${s.emisor.ptoEmi}-${s.secuencial}`;

const llamar = async (cuerpo, clave = leerClave()) => {
  const r = await fetch("/api/sri", { method: "POST", headers: { "Content-Type": "application/json", "x-sri-clave": encodeURIComponent(clave) }, body: JSON.stringify(cuerpo) });
  let j = null;
  try { j = await r.json(); } catch {}
  if (!r.ok || !j) { const e = new Error(j?.error || "El servidor de facturación no respondió (" + r.status + ")."); e.status = r.status; throw e; }
  return j;
};

export function useEmisorSRI() {
  const [e, setE] = useState(undefined); // undefined = cargando, null = sin configurar
  useEffect(() => {
    if (!db) { setE(null); return; }
    let un = () => {}, fin = false;
    authReady.then(() => { if (!fin) un = onSnapshot(doc(db, "configSRI", "emisor"), (s) => setE(s.exists() ? { ...EMISOR_INI, ...s.data() } : null), () => setE(null)); });
    return () => { fin = true; un(); };
  }, []);
  return e;
}

// ───────────────────────────── RIDE (representación impresa) ─────────────────────────────
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const htmlRide = (f) => {
  const s = f.solicitud, e = s.emisor, k = s.calculo, cp = s.comprador, cf = cp.tipo === "07";
  const par = (a, b) => (b ? `<div><b>${a}:</b> ${esc(b)}</div>` : "");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Factura ${numeroDe(s)}</title><style>
  body{font:12px Arial,sans-serif;color:#111;max-width:760px;margin:18px auto;padding:0 12px}.d{display:flex;gap:12px;flex-wrap:wrap}.c{flex:1 1 300px;border:1px solid #888;border-radius:8px;padding:12px;line-height:1.6}
  h1{font-size:18px;margin:0 0 6px}h2{font-size:15px;margin:0}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #888;padding:5px 6px;text-align:left}.n{text-align:right;white-space:nowrap}.k{word-break:break-all;font-family:monospace}
  .p{background:#c62828;color:#fff;text-align:center;font-weight:bold;padding:8px;margin-bottom:10px}.t{width:300px;margin-left:auto}@media print{body{margin:0}}</style></head><body>
  ${esPrueba(e.ambiente) ? '<div class="p">AMBIENTE DE PRUEBAS - SIN VALIDEZ TRIBUTARIA</div>' : ""}
  <div class="d"><div class="c"><h1>${esc(e.nombreComercial || e.razonSocial)}</h1><div>${esc(e.razonSocial)}</div>${par("Dir. matriz", e.dirMatriz)}${par("Dir. sucursal", e.dirEstablecimiento || e.dirMatriz)}<div><b>Obligado a llevar contabilidad:</b> ${e.obligadoContabilidad ? "SI" : "NO"}</div><div><b>${esc(LEYENDA_RIMPE[e.regimen])}</b></div></div>
  <div class="c"><div><b>R.U.C.:</b> ${esc(e.ruc)}</div><h2>FACTURA</h2><div><b>No.</b> ${numeroDe(s)}</div><div><b>Número de autorización:</b></div><div class="k">${esc(f.numeroAutorizacion || f.clave)}</div>${par("Fecha y hora de autorización", f.fechaAutorizacion ? new Date(f.fechaAutorizacion).toLocaleString("es-EC", { timeZone: "America/Guayaquil" }) : "")}
  <div><b>Ambiente:</b> ${esPrueba(e.ambiente) ? "PRUEBAS" : "PRODUCCIÓN"}</div><div><b>Emisión:</b> NORMAL</div><div><b>Clave de acceso:</b></div><div class="k">${esc(f.clave)}</div></div></div>
  <div class="c" style="margin-top:12px">${par("Razón social / Nombres", cf ? "CONSUMIDOR FINAL" : cp.nombre)}${par("Identificación", cf ? "9999999999999" : cp.id)}${par("Fecha de emisión", s.fecha)}${cf ? "" : par("Dirección", cp.direccion)}</div>
  <table><tr><th>Cód.</th><th>Descripción</th><th class="n">Cant.</th><th class="n">P. unitario</th><th class="n">Descuento</th><th class="n">Total</th></tr>
  ${k.detalles.map((d) => `<tr><td>${d.codigo}</td><td>${esc(d.descripcion)}</td><td class="n">${d.cantidad}</td><td class="n">${Number(d.precioUnitario).toFixed(4)}</td><td class="n">${d.descuento}</td><td class="n">${d.subtotal}</td></tr>`).join("")}</table>
  <div class="d"><table style="flex:1 1 300px;width:auto;height:fit-content"><tr><th>Forma de pago</th><th class="n">Valor</th></tr>${s.pagos.map((p) => `<tr><td>${p.formaPago} - ${esc(FORMAS_PAGO[p.formaPago])}</td><td class="n">${p.total}</td></tr>`).join("")}<tr><td colspan="2">Orden: ${esc(s.folio)}${!cf && cp.email ? " · " + esc(cp.email) : ""}${e.rucProveedor ? " · RUC Proveedor: " + esc(e.rucProveedor) : ""}</td></tr></table>
  <table class="t"><tr><td>SUBTOTAL ${k.tarifa}%</td><td class="n">${k.base}</td></tr><tr><td>TOTAL DESCUENTO</td><td class="n">${k.descuento}</td></tr>${k.tarifa > 0 ? `<tr><td>IVA ${k.tarifa}%</td><td class="n">${k.iva}</td></tr>` : ""}<tr><th>VALOR TOTAL</th><th class="n">$${k.total}</th></tr></table></div></body></html>`;
};
const imprimirRide = (f) => {
  const w = window.open("", "_blank");
  if (!w) { alert("El navegador bloqueó la ventana. Permite ventanas emergentes para imprimir."); return; }
  w.document.write(htmlRide(f)); w.document.close(); setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);
};
const bajarXml = (f) => {
  const u = URL.createObjectURL(new Blob([f.xml], { type: "application/xml" })), a = document.createElement("a");
  a.href = u; a.download = f.clave + ".xml"; a.click(); setTimeout(() => URL.revokeObjectURL(u), 2000);
};

const Mensajes = ({ lista }) => (lista || []).map((m, i) => <div key={i} style={{ marginTop: 4 }}>• {m.id ? `[${m.id}] ` : ""}{m.mensaje}{m.detalle ? ` — ${m.detalle}` : ""}</div>);

// ───────────────────────────── Emitir la factura de una orden ─────────────────────────────
export function FacturarModal({ venta, cliente, emisor, sesion, telWa, guardarVenta, guardarCliente, onClose }) {
  const [previa, setPrevia] = useState(undefined); // factura ya guardada de esta orden
  const [errCarga, setErrCarga] = useState("");
  const docCli = String(cliente?.rfc || cliente?.cedula || "").trim();
  const [cp, setCp] = useState({ tipo: /^\d{13}$/.test(docCli) ? "04" : /^\d{10}$/.test(docCli) ? "05" : docCli ? "06" : (Number(venta.total) || 0) > LIMITE_CONSUMIDOR_FINAL ? "05" : "07", id: docCli, nombre: venta.clienteNombre || cliente?.nombre || "", email: cliente?.email || "", direccion: venta.clienteDireccion || cliente?.direccion || "", tel: venta.clienteTel || cliente?.tel || "" });
  const hayTarjeta = (venta.abonos || []).some((a) => /tarj/i.test(a.metodo || ""));
  const [codTarjeta, setCodTarjeta] = useState("19");
  const [clave, setClave] = useState(leerClave());
  const [pedirClave, setPedirClave] = useState(!leerClave());
  const [ocupado, setOcupado] = useState(false);
  const [err, setErr] = useState("");
  const set = (k) => (ev) => { setCp({ ...cp, [k]: ev.target.value }); setErr(""); };

  const amb = emisor.ambiente, ref = doc(db, "facturasSRI", idFactura(venta.folio, amb));
  useEffect(() => { authReady.then(() => getDoc(ref)).then((d) => setPrevia(d.exists() ? d.data() : null)).catch((e) => setErrCarga(e.message)); }, []);

  const calculo = useMemo(() => calcularFactura(venta, emisor.tarifa), [venta, emisor.tarifa]);
  const pagos = useMemo(() => pagosDeVenta(venta, codTarjeta), [venta, codTarjeta]);
  const autorizada = previa?.estado === "AUTORIZADO";
  // Sin respuesta clara del SRI: NO se puede cambiar nada, solo reenviar la misma (así nunca se duplica)
  const enTramite = previa && !autorizada && !["DEVUELTA", "NO AUTORIZADO", "RECHAZADA"].includes(previa.estado);

  const enviar = async () => {
    setErr("");
    if (pedirClave && !clave.trim()) { setErr("Escribe la clave de facturación de este equipo."); return; }
    if (!enTramite) {
      const m = calculo.error || errorComprador(cp, calculo.total);
      if (m) { setErr(m); return; }
      if (!esPrueba(amb) && !window.confirm(`Se emitirá una factura REAL por $${calculo.total} a ${cp.tipo === "07" ? "CONSUMIDOR FINAL" : cp.nombre}.\n\n¿Continuar?`)) return;
    }
    setOcupado(true);
    try {
      await authReady;
      // 1) Se comprueba la clave y la firma antes de gastar un número de factura
      await llamar({ accion: "firma" }, clave.trim());
      guardarClave(clave.trim()); setPedirClave(false);
      // 2) Se reserva el número de factura en la nube (transacción: dos equipos nunca reciben el mismo)
      const f = await runTransaction(db, async (tx) => {
        const rs = refSec(emisor), a = await tx.get(ref), sec = await tx.get(rs);
        const act = a.exists() ? a.data() : null;
        if (act && !["DEVUELTA", "NO AUTORIZADO", "RECHAZADA"].includes(act.estado)) return { ...act, reintento: true };
        if (!sec.exists()) throw new Error("Falta el número inicial. Entra a ⚙️ Configurar y guarda los datos del negocio.");
        const reusa = act && !act.numeroUsado && act.solicitud.emisor.estab === emisor.estab && act.solicitud.emisor.ptoEmi === emisor.ptoEmi && act.solicitud.emisor.ruc === emisor.ruc;
        const n = reusa ? Number(act.solicitud.secuencial) : Number(sec.data().ultimo) + 1;
        if (!(n >= 1 && n <= 999999999)) throw new Error("La numeración configurada no es válida.");
        const limpio = Object.fromEntries(Object.keys(EMISOR_INI).map((k) => [k, emisor[k] ?? EMISOR_INI[k]]));
        const comprador = cp.tipo === "07" ? { tipo: "07" } : { ...cp, id: cp.id.trim(), nombre: limpiarTexto(cp.nombre) };
        const sol = { folio: venta.folio, emisor: limpio, comprador, calculo, pagos, fecha: fechaEcuador(), secuencial: String(n).padStart(9, "0"), codigoNumerico: reusa ? act.solicitud.codigoNumerico : String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8, "0") };
        const nuevo = { folio: venta.folio, ambiente: amb, estado: "ENVIANDO", solicitud: sol, clave: claveAcceso({ ...limpio, ...sol }), total: calculo.total, creada: new Date().toISOString(), por: sesion?.nombre || null, mensajes: [] };
        tx.set(ref, nuevo);
        if (!reusa) tx.set(rs, { ultimo: n, actualizado: new Date().toISOString() });
        return nuevo;
      });
      setPrevia({ ...f });
      // 3) Se firma y envía
      const { reintento, ...base } = f;
      const r = await llamar({ accion: "emitir", solicitud: f.solicitud, reintento: !!reintento }, clave.trim());
      const fin = { ...base, estado: r.estado, mensajes: r.mensajes || [], numeroAutorizacion: r.numeroAutorizacion || "", fechaAutorizacion: r.fechaAutorizacion || "", numeroUsado: (r.mensajes || []).some((m) => m.id === "45"), actualizada: new Date().toISOString(), ...(r.xml ? { xml: r.xml } : {}) };
      setPrevia(fin);
      await setDoc(ref, fin, { merge: true });
      const res = { numero: numeroDe(f.solicitud), clave: f.clave, estado: r.estado, fecha: f.solicitud.fecha };
      if (esPrueba(f.ambiente)) guardarVenta({ facturaSRIPrueba: res });
      else guardarVenta({ facturaSRI: res, ...(r.estado === "AUTORIZADO" ? { facturadoSRI: true, facturadoSRIEn: new Date().toISOString(), facturadoSRIPor: sesion?.nombre || null } : {}) });
      const c0 = f.solicitud.comprador;
      if (r.estado === "AUTORIZADO" && guardarCliente && cliente && ["04", "05"].includes(c0.tipo)) {
        const cambio = { ...(c0.tipo === "04" ? { rfc: c0.id } : { cedula: c0.id }), ...(c0.email ? { email: c0.email } : {}), ...(c0.direccion ? { direccion: c0.direccion } : {}) };
        if (Object.entries(cambio).some(([k, v]) => cliente[k] !== v)) guardarCliente(cambio);
      }
    } catch (e) {
      if (e.status === 401) { guardarClave(""); setPedirClave(true); }
      setErr(/permission|insufficient/i.test(e.message) ? "Firebase no permite guardar facturas: hay que agregar configSRI y facturasSRI a las reglas de Firestore." : e.message);
    } finally { setOcupado(false); }
  };

  const enviarWa = () => {
    const s = previa.solicitud, t = telWa ? telWa(venta.clienteTel || s.comprador.tel) : null;
    if (!t) { alert("Este cliente no tiene teléfono registrado."); return; }
    const msg = `Hola ${venta.clienteNombre || ""}, esta es tu factura electrónica de ${s.emisor.nombreComercial || s.emisor.razonSocial}.\n\nFactura: ${numeroDe(s)}\nFecha: ${s.fecha}\nTotal: $${s.calculo.total}\nClave de acceso:\n${previa.clave}\n\nPuedes consultarla en www.sri.gob.ec con la clave de acceso.`;
    window.open(`https://api.whatsapp.com/send/?phone=${t}&text=${encodeURIComponent(msg)}`, "_blank");
  };

  return (
    <div style={fondo}><div style={hoja}>
      <div style={{ ...fila, alignItems: "center" }}><b style={{ fontSize: 17, color: "#1a3c5e" }}>🧾 Factura electrónica</b><button onClick={onClose} disabled={ocupado} style={btn("#e8f0f7", "#1a3c5e")}>✕</button></div>
      <div style={{ fontSize: 12, color: "#778" }}>{venta.folio} · {venta.clienteNombre}</div>
      {esPrueba(amb) && <div style={caja("#fff3e0", "#b34700")}><b>Ambiente de PRUEBAS.</b> Esta factura no tiene validez tributaria.</div>}
      {errCarga && <div style={caja("#ffebee", "#c62828")}>No se pudo revisar si la orden ya tiene factura: {errCarga}</div>}
      {previa === undefined && !errCarga && <div style={caja("#f0f4f8", "#556")}>Revisando…</div>}

      {autorizada && <>
        <div style={caja("#e8f5e9", "#1b5e20")}><b>✅ Autorizada por el SRI</b><div>Factura {numeroDe(previa.solicitud)} · ${previa.solicitud.calculo.total}</div><div style={{ wordBreak: "break-all", fontSize: 11 }}>{previa.clave}</div></div>
        <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          <button style={btn("#1a3c5e")} onClick={() => imprimirRide(previa)}>🖨️ Imprimir o guardar PDF</button>
          <button style={btn("#2e7d32")} onClick={enviarWa}>💬 Enviar datos por WhatsApp</button>
          {previa.xml && <button style={btn("#e8f0f7", "#1a3c5e")} onClick={() => bajarXml(previa)}>⬇️ Descargar XML</button>}
        </div>
      </>}

      {previa && !autorizada && <div style={caja(enTramite ? "#e3f2fd" : "#ffebee", enTramite ? "#0d47a1" : "#b71c1c")}>
        <b>{enTramite ? "⏳ Enviada, falta la respuesta del SRI" : "❌ El SRI la rechazó: " + previa.estado}</b>
        <Mensajes lista={previa.mensajes} />
        <div style={{ marginTop: 6 }}>{enTramite ? "Toca consultar: se usa el mismo número, no se duplica." : "Corrige el dato y vuelve a emitir."}</div>
      </div>}

      {previa !== undefined && !autorizada && !enTramite && <>
        <label style={lbl}>¿A nombre de quién?</label>
        <select style={inp} value={cp.tipo} onChange={set("tipo")}><option value="07">Consumidor final</option><option value="05">Cédula</option><option value="04">RUC</option><option value="06">Pasaporte</option></select>
        {cp.tipo !== "07" && <>
          <label style={lbl}>Número de identificación</label><input style={inp} inputMode={cp.tipo === "06" ? "text" : "numeric"} value={cp.id} onChange={set("id")} />
          <label style={lbl}>Nombre o razón social</label><input style={inp} value={cp.nombre} onChange={set("nombre")} />
          <label style={lbl}>Correo (opcional)</label><input style={inp} type="email" value={cp.email} onChange={set("email")} />
          <label style={lbl}>Dirección (opcional)</label><input style={inp} value={cp.direccion} onChange={set("direccion")} />
        </>}
        {hayTarjeta && <><label style={lbl}>Tipo de tarjeta</label><select style={inp} value={codTarjeta} onChange={(e) => setCodTarjeta(e.target.value)}><option value="19">Crédito</option><option value="16">Débito</option></select></>}
        {calculo.error ? <div style={caja("#ffebee", "#c62828")}>{calculo.error}</div> : <div style={caja("#f0f6fb", "#1a3c5e")}>
          {calculo.detalles.map((d, i) => <div key={i} style={fila}><span>{d.descripcion}{d.cantidad !== 1 ? ` x${d.cantidad}` : ""}</span><span>${d.subtotal}</span></div>)}
          <div style={{ ...fila, borderTop: "1px solid #c7d8e6", marginTop: 4, paddingTop: 6 }}><span>{calculo.tarifa > 0 ? "Subtotal sin IVA" : "Subtotal IVA 0%"}</span><span>${calculo.base}</span></div>
          {calculo.tarifa > 0 && <div style={fila}><span>IVA {calculo.tarifa}%</span><span>${calculo.iva}</span></div>}
          <div style={{ ...fila, fontWeight: 800, fontSize: 16 }}><span>Total</span><span>${calculo.total}</span></div>
          {pagos.map((p) => <div key={p.formaPago} style={{ ...fila, fontSize: 11, color: "#667" }}><span>{FORMAS_PAGO[p.formaPago]}</span><span>${p.total}</span></div>)}
        </div>}
      </>}

      {previa !== undefined && !autorizada && <>
        {pedirClave && <><label style={lbl}>Clave de facturación (solo una vez en este equipo)</label><input style={inp} type="password" autoComplete="off" value={clave} onChange={(e) => setClave(e.target.value)} /></>}
        {err && <div style={caja("#ffebee", "#c62828")}>{err}</div>}
        <button style={{ ...btn(ocupado ? "#90a4ae" : "#1565c0"), width: "100%", marginTop: 14 }} disabled={ocupado || (!enTramite && !!calculo.error)} onClick={enviar}>{ocupado ? "Enviando al SRI…" : enTramite ? "🔄 Consultar / reenviar" : esPrueba(amb) ? "Emitir factura de prueba" : "Emitir factura"}</button>
      </>}
    </div></div>
  );
}

// ───────────────────────────── Configuración (solo administradora) ─────────────────────────────
export function ConfigSRI({ emisor, ventas, onClose }) {
  // El SRI mide los ingresos del año: sobre $20.000 se deja de ser Negocio Popular desde el año siguiente
  const anio = new Date().getFullYear();
  const vendido = (ventas || []).filter((v) => !v.anulada && new Date(v.fecha).getFullYear() === anio).reduce((a, v) => a + (Number(v.total) || 0), 0);
  const [e, setE] = useState({ ...EMISOR_INI, ...(emisor || {}) });
  const [ultimo, setUltimo] = useState("");
  const [clave, setClave] = useState(leerClave());
  const [msg, setMsg] = useState(null);
  const [b64, setB64] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const set = (k) => (ev) => { setE({ ...e, [k]: ev.target.type === "checkbox" ? ev.target.checked : ev.target.value }); setMsg(null); };
  useEffect(() => {
    if (!/^\d{3}$/.test(e.estab) || !/^\d{3}$/.test(e.ptoEmi)) return;
    let vivo = true;
    authReady.then(() => getDoc(refSec(e))).then((d) => vivo && setUltimo(d.exists() ? String(d.data().ultimo) : esPrueba(e.ambiente) ? "0" : "")).catch(() => {});
    return () => { vivo = false; };
  }, [e.ambiente, e.estab, e.ptoEmi]);

  const guardar = async () => {
    const lim = { ...e, ruc: e.ruc.trim(), rucProveedor: (e.rucProveedor || "").trim() };
    const m = errorEmisor(lim) || (!/^\d{1,9}$/.test(ultimo) ? "Escribe el último número de factura emitido en ese punto de emisión (0 si es nuevo)." : "");
    if (m) { setMsg({ ok: false, t: m }); return; }
    if (!esPrueba(e.ambiente) && emisor?.ambiente !== "2" && !window.confirm("Vas a pasar a PRODUCCIÓN: desde ahora las facturas serán REALES y se declaran al SRI.\n\n¿Ya probaste en ambiente de pruebas y tu contadora revisó régimen e IVA?")) return;
    setOcupado(true);
    try {
      await runTransaction(db, async (tx) => {
        const r = refSec(lim), d = await tx.get(r), prev = d.exists() ? Number(d.data().ultimo) : null;
        if (prev != null && Number(ultimo) < prev) throw new Error(`Ya se emitió hasta el número ${prev}: no se puede retroceder.`);
        tx.set(r, { ultimo: Number(ultimo), actualizado: new Date().toISOString() });
        tx.set(doc(db, "configSRI", "emisor"), { ...lim, _updatedAt: new Date().toISOString() });
      });
      setMsg({ ok: true, t: "Datos guardados." });
    } catch (x) { setMsg({ ok: false, t: /permission|insufficient/i.test(x.message) ? "Firebase no permite guardar: agrega configSRI y facturasSRI a las reglas de Firestore." : x.message }); }
    setOcupado(false);
  };
  const probar = async () => {
    setOcupado(true); setMsg(null);
    try {
      const { firma } = await llamar({ accion: "firma" }, clave.trim());
      guardarClave(clave.trim());
      setMsg({ ok: !firma.vencida, t: `Firma de ${firma.titular} (${firma.emisor}). ${firma.vencida ? "VENCIÓ" : "Vence"} el ${new Date(firma.vence).toLocaleDateString("es-EC")}.` });
    } catch (x) { setMsg({ ok: false, t: x.message }); }
    setOcupado(false);
  };
  const convertir = (ev) => {
    const a = ev.target.files?.[0]; if (!a) return;
    const r = new FileReader();
    r.onload = () => setB64(String(r.result).split(",")[1] || "");
    r.readAsDataURL(a);
  };
  const copiar = async () => { try { await navigator.clipboard.writeText(b64); setB64(""); setMsg({ ok: true, t: "Copiado. Pégalo en Vercel como SRI_P12_BASE64." }); } catch { setMsg({ ok: false, t: "No se pudo copiar en este navegador." }); } };
  const T = (k, t, p = {}) => <><label style={lbl}>{t}</label><input style={inp} value={e[k] || ""} onChange={set(k)} {...p} /></>;

  return (
    <div style={fondo}><div style={hoja}>
      <div style={{ ...fila, alignItems: "center" }}><b style={{ fontSize: 17, color: "#1a3c5e" }}>⚙️ Configurar facturación SRI</b><button onClick={onClose} style={btn("#e8f0f7", "#1a3c5e")}>✕</button></div>
      <label style={lbl}>Ambiente</label><select style={inp} value={e.ambiente} onChange={set("ambiente")}><option value="1">Pruebas (sin validez)</option><option value="2">Producción (facturas reales)</option></select>
      {T("ruc", "RUC", { inputMode: "numeric", maxLength: 13 })}
      {T("razonSocial", "Razón social (igual que en el RUC)")}
      {T("nombreComercial", "Nombre comercial")}
      {T("dirMatriz", "Dirección matriz (igual que en el RUC)")}
      {T("dirEstablecimiento", "Dirección del local (si es distinta)")}
      <div style={{ display: "flex", gap: 8 }}><div style={{ flex: 1 }}>{T("estab", "Establecimiento", { maxLength: 3 })}</div><div style={{ flex: 1 }}>{T("ptoEmi", "Punto de emisión", { maxLength: 3 })}</div></div>
      <div style={{ fontSize: 11, color: "#667", marginTop: 4 }}>Usa un punto de emisión distinto al que usas en el facturador actual, para que los números no choquen.</div>
      <label style={lbl}>Último número emitido en ese punto</label><input style={inp} inputMode="numeric" placeholder="0 si es nuevo" value={ultimo} onChange={(x) => setUltimo(x.target.value.trim())} />
      <label style={lbl}>Régimen</label><select style={inp} value={e.regimen} onChange={(ev) => { const r = ev.target.value; setE({ ...e, regimen: r, tarifa: r === "popular" ? "0" : "15" }); setMsg(null); }}><option value="" disabled>Elige…</option><option value="general">General</option><option value="emprendedor">RIMPE Emprendedor</option><option value="popular">RIMPE Negocio Popular</option></select>
      {e.regimen === "popular" && <div style={vendido > 20000 ? caja("#ffebee", "#c62828") : caja("#f0f6fb", "#1a3c5e")}>Ventas {anio} en el sistema: <b>${vendido.toFixed(2)}</b> de $20.000. {vendido > 20000 ? "Superaste el límite: desde el próximo año pasarías a Emprendedor. Consúltalo con tu contadora." : "Si pasas ese límite, desde el año siguiente pasas a Emprendedor y tus facturas llevan IVA."}</div>}
      {e.regimen === "emprendedor" && e.tarifa === "0" && <div style={caja("#fff3e0", "#b34700")}>Un Emprendedor normalmente sí desglosa IVA. Confirma el 0% con tu contadora.</div>}
      <label style={lbl}>IVA de tus servicios</label><select style={inp} disabled={e.regimen === "popular"} value={e.tarifa} onChange={set("tarifa")}><option value="" disabled>Elige…</option><option value="15">15%</option><option value="5">5%</option><option value="0">0%</option></select>
      {Number(e.tarifa) > 0 && <div style={{ fontSize: 11, color: "#667", marginTop: 4 }}>El IVA se desglosa del precio que ya cobras; el cliente paga lo mismo.</div>}
      <label style={{ ...lbl, display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={!!e.obligadoContabilidad} onChange={set("obligadoContabilidad")} />Obligada a llevar contabilidad</label>
      {T("rucProveedor", "RUC del proveedor del sistema (solo si es de terceros)", { inputMode: "numeric", maxLength: 13 })}
      <button style={{ ...btn("#1a3c5e"), width: "100%", marginTop: 14 }} disabled={ocupado} onClick={guardar}>Guardar datos</button>

      <div style={{ borderTop: "1px solid #dde6ee", marginTop: 18, paddingTop: 6 }}>
        <b style={{ fontSize: 14, color: "#1a3c5e" }}>Firma electrónica</b>
        <label style={lbl}>1. Elige tu archivo .p12 (no se sube: solo se convierte en este equipo)</label><input type="file" accept=".p12,.pfx" onChange={convertir} />
        {b64 && <button style={{ ...btn("#2e7d32"), width: "100%", marginTop: 8 }} onClick={copiar}>📋 Copiar para Vercel</button>}
        <label style={lbl}>2. Clave de facturación (la misma de SRI_CLAVE_APP en Vercel)</label><input style={inp} type="password" autoComplete="off" value={clave} onChange={(x) => setClave(x.target.value)} />
        <button style={{ ...btn("#1565c0"), width: "100%", marginTop: 8 }} disabled={ocupado || !clave.trim()} onClick={probar}>Probar firma</button>
      </div>
      {msg && <div style={caja(msg.ok ? "#e8f5e9" : "#ffebee", msg.ok ? "#1b5e20" : "#c62828")}>{msg.t}</div>}
    </div></div>
  );
}
