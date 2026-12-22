// 🧾 SERVIDOR DE FACTURACIÓN SRI (función de Vercel). Aquí —y solo aquí— se usa la firma electrónica.
// Variables de entorno en Vercel (Settings → Environment Variables), NUNCA en GitHub:
//   SRI_P12_BASE64   → archivo .p12 convertido a texto (la app lo convierte en ⚙️ Configurar)
//   SRI_P12_CLAVE    → contraseña de la firma
//   SRI_CLAVE_APP    → clave inventada de 12+ caracteres; se escribe una vez en cada equipo que factura
import { createRequire } from "node:module";
import { timingSafeEqual, createHash } from "node:crypto";
import { xmlFactura, errorEmisor, errorComprador, fechaEcuador } from "../src/sriCalculo.js";
const require = createRequire(import.meta.url);
const { signInvoiceXml } = require("ec-sri-invoice-signer");
const forge = require("node-forge");

export const config = { maxDuration: 60 };

const HOST = { 1: "https://celcer.sri.gob.ec", 2: "https://cel.sri.gob.ec" };
const hash = (s) => createHash("sha256").update(String(s)).digest();
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const desescapar = (s) => String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x?[0-9a-f]+;/gi, (m) => { const h = /^&#x/i.test(m); return String.fromCodePoint(parseInt(m.slice(h ? 3 : 2, -1), h ? 16 : 10)); }).replace(/&amp;/g, "&");
const campo = (xml, n) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${n}>`)); return m ? desescapar(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "")).trim() : ""; };

// <mensajes><mensaje><identificador/><mensaje/>...</mensaje></mensajes> (la etiqueta "mensaje" se repite adentro)
const mensajesDe = (xml) => xml.split(/<(?:\w+:)?identificador>/).slice(1).map((t) => {
  const id = t.split("<")[0].trim();
  return { id, mensaje: campo(t, "mensaje"), detalle: campo(t, "informacionAdicional"), tipo: campo(t, "tipo") };
});

const soap = async (ambiente, servicio, ns, cuerpo, ms) => {
  const r = await fetch(`${HOST[ambiente]}/comprobantes-electronicos-ws/${servicio}`, {
    method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "" }, signal: AbortSignal.timeout(ms),
    body: `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="${ns}"><soapenv:Header/><soapenv:Body>${cuerpo}</soapenv:Body></soapenv:Envelope>`,
  });
  const txt = await r.text();
  if (!r.ok || /<(?:\w+:)?Fault[\s>]/.test(txt)) throw new Error("El SRI respondió con error " + r.status + " " + campo(txt, "faultstring"));
  return txt;
};

const autorizacion = async (ambiente, clave) => {
  const t = await soap(ambiente, "AutorizacionComprobantesOffline", "http://ec.gob.sri.ws.autorizacion", `<ec:autorizacionComprobante><claveAccesoComprobante>${clave}</claveAccesoComprobante></ec:autorizacionComprobante>`, 10000);
  const m = t.match(/<(?:\w+:)?autorizacion>([\s\S]*?)<\/(?:\w+:)?autorizacion>/);
  if (!m) return { estado: "EN PROCESO", mensajes: [] };
  const sinXml = m[1].replace(/<(?:\w+:)?comprobante>[\s\S]*?<\/(?:\w+:)?comprobante>/, "");
  return { estado: campo(sinXml, "estado").toUpperCase() || "EN PROCESO", numeroAutorizacion: campo(sinXml, "numeroAutorizacion"), fechaAutorizacion: campo(sinXml, "fechaAutorizacion"), mensajes: mensajesDe(sinXml) };
};
const finales = ["AUTORIZADO", "NO AUTORIZADO", "RECHAZADA"];

const esperarAutorizacion = async (ambiente, clave) => {
  let u = { estado: "EN PROCESO", mensajes: [] };
  for (const ms of [1000, 2000, 3000, 4000]) {
    await espera(ms);
    try { u = await autorizacion(ambiente, clave); } catch { /* se vuelve a intentar */ }
    if (finales.includes(u.estado)) return u;
  }
  return u;
};

const p12 = () => {
  const b64 = String(process.env.SRI_P12_BASE64 || "").replace(/^data:[^,]*,/, "").replace(/["'\s]+/g, "");
  if (!b64) throw new Error("Falta la variable SRI_P12_BASE64 en Vercel (o falta el Redeploy).");
  const buf = Buffer.from(b64, "base64");
  if (/[^A-Za-z0-9+/=]/.test(b64) || buf[0] !== 0x30 || buf.length < 500) throw new Error(`SRI_P12_BASE64 no contiene una firma: tiene ${b64.length} caracteres y no parece el texto del archivo .p12. Vuelve a copiarlo con el botón verde y pégalo.`);
  return buf;
};
// La librería que firma no entiende ñ/tildes: se le entrega la misma firma, en memoria, con otra contraseña
const reempacar = (p) => {
  const o = forge.pki.oids;
  const llaves = [o.pkcs8ShroudedKeyBag, o.keyBag].flatMap((t) => p.getBags({ bagType: t })[t] || []).map((b) => b.key).filter(Boolean);
  const certs = (p.getBags({ bagType: o.certBag })[o.certBag] || []).map((b) => b.cert).filter(Boolean);
  const firma = (x) => x.extensions.some((e) => e.name === "keyUsage" && (e.digitalSignature || e.nonRepudiation));
  const pares = llaves.map((k) => ({ k, x: certs.find((x) => x.publicKey.n.equals(k.n)) })).filter((y) => y.x);
  const par = pares.find((y) => firma(y.x)) || pares[0];
  if (!par) throw new Error("La firma no contiene llave privada.");
  const clave = "interna", asn = forge.pkcs12.toPkcs12Asn1(par.k, [par.x], clave, { algorithm: "3des" });
  return { buf: Buffer.from(forge.asn1.toDer(asn).getBytes(), "binary"), clave };
};
// Abre la firma. Si falla, dice exactamente qué está mal. Tolera espacios que se peguen por error en la contraseña.
const abrirFirma = () => {
  const buf = p12(), cruda = String(process.env.SRI_P12_CLAVE || "");
  if (!cruda) throw new Error("Falta la variable SRI_P12_CLAVE en Vercel (o falta el Redeploy).");
  let asn;
  try { asn = forge.asn1.fromDer(buf.toString("binary")); }
  catch { throw new Error(`El archivo de la firma está incompleto en Vercel (llegaron ${buf.length} bytes). Vuelve a copiarlo con el botón verde y pégalo en SRI_P12_BASE64.`); }
  let ultimo = "";
  for (const clave of new Set([cruda, cruda.trim()])) {
    try { return { p: forge.pkcs12.pkcs12FromAsn1(asn, clave), buf, clave }; } catch (e) { ultimo = e.message; }
    if (/[^\x20-\x7e]/.test(clave)) { // contraseñas con ñ o tildes en firmas con cifrado moderno (AES)
      const original = forge.pkcs5.pbkdf2;
      try {
        forge.pkcs5.pbkdf2 = (k, ...resto) => original(forge.util.encodeUtf8(k), ...resto);
        const p = forge.pkcs12.pkcs12FromAsn1(asn, clave);
        return { p, ...reempacar(p) };
      } catch (e) { ultimo = e.message; } finally { forge.pkcs5.pbkdf2 = original; }
    }
  }
  if (/MAC could not be verified|Invalid password/i.test(ultimo)) throw new Error(`El archivo llegó completo (${buf.length} bytes), pero la contraseña de SRI_P12_CLAVE no es la de ese archivo. La guardada en Vercel tiene ${cruda.length} caracteres: cuenta si coincide con la tuya.`);
  throw new Error(`No se pudo leer la firma (${buf.length} bytes). Detalle técnico: ${ultimo}`);
};
const datosFirma = () => {
  const { p, buf, clave } = abrirFirma();
  const certs = (p.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  const cert = certs.find((x) => !x.extensions.some((e) => e.name === "basicConstraints" && e.cA)) || certs[0];
  if (!cert) throw new Error("El archivo .p12 no contiene un certificado.");
  const utf = (t) => { try { return forge.util.decodeUtf8(t); } catch { return t; } };
  return { buf, clave, titular: utf(cert.subject.getField("CN")?.value || ""), emisor: cert.issuer.getField("O")?.value || cert.issuer.getField("CN")?.value || "", vence: cert.validity.notAfter.toISOString(), vencida: cert.validity.notAfter < new Date() };
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
  const claveApp = process.env.SRI_CLAVE_APP || "";
  if (claveApp.length < 12) return res.status(500).json({ error: "Falta SRI_CLAVE_APP en Vercel (mínimo 12 caracteres)." });
  let dada = "";
  try { dada = decodeURIComponent(req.headers["x-sri-clave"] || ""); } catch {}
  if (!timingSafeEqual(hash(dada), hash(claveApp.trim()))) { await espera(1500); return res.status(401).json({ error: "Clave de facturación incorrecta." }); }

  const { accion, solicitud: s, reintento } = req.body || {};
  try {
    if (accion === "firma") { const { titular, emisor, vence, vencida } = datosFirma(); return res.json({ firma: { titular, emisor, vence, vencida } }); }
    if (accion !== "emitir") return res.status(400).json({ error: "Acción no reconocida" });

    const mal = errorEmisor(s?.emisor) || errorComprador(s?.comprador, s?.calculo?.total)
      || (!/^\d{9}$/.test(s?.secuencial || "") || !/^\d{8}$/.test(s?.codigoNumerico || "") || !/^\d{2}\/\d{2}\/\d{4}$/.test(s?.fecha || "") ? "Numeración o fecha inválida." : "")
      || (!s.calculo?.detalles?.length || !s.pagos?.length ? "La factura no tiene detalle o forma de pago." : "");
    if (mal) return res.status(400).json({ error: mal });
    const amb = String(s.emisor.ambiente);
    const { xml, clave } = xmlFactura(s);

    // Reintento: primero se pregunta si el SRI ya la tenía (evita duplicar)
    if (reintento) {
      const a = await autorizacion(amb, clave);
      if (a.estado === "AUTORIZADO") return res.json({ ...a, clave });
    }
    const f = datosFirma();
    if (f.vencida) return res.status(400).json({ error: "La firma electrónica está vencida. Hay que renovarla." });
    const firmado = signInvoiceXml(xml, f.buf, { pkcs12Password: f.clave });

    let r;
    try {
      r = await soap(amb, "RecepcionComprobantesOffline", "http://ec.gob.sri.ws.recepcion", `<ec:validarComprobante><xml>${Buffer.from(firmado, "utf8").toString("base64")}</xml></ec:validarComprobante>`, 20000);
    } catch (e) {
      console.error("SRI recepción:", e.message);
      return res.json({ estado: "SIN RESPUESTA", clave, xml: firmado, mensajes: [{ id: "", mensaje: "El SRI no respondió. Reintenta en unos minutos.", detalle: e.message }] });
    }
    const estado = campo(r, "estado").toUpperCase(), mensajes = mensajesDe(r);
    const yaEsta = mensajes.some((m) => ["43", "70"].includes(m.id)); // clave ya registrada / en procesamiento
    if (estado !== "RECIBIDA" && !yaEsta) return res.json({ estado: "DEVUELTA", clave, mensajes, fechaServidor: fechaEcuador() });
    const a = await esperarAutorizacion(amb, clave);
    return res.json({ ...a, clave, xml: firmado });
  } catch (e) {
    console.error("SRI:", e.message);
    return res.status(500).json({ error: e.message });
  }
}
