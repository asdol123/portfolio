/**
 * ALZADO ROJO · AR ARQ SpA
 * Endpoint Serverless Vercel: Correos Transaccionales (Resend API)
 * Archivo: api/email-notify.js
 * 
 * Reglas de diseno:
 * - Cero emojis en asuntos, cuerpo y registros.
 * - Estetica darkroom arquitectonica (blanco, negro, acento rojo carmesi #C82333).
 * - Fallback resiliente si no hay RESEND_API_KEY sin error 500.
 * - Cabeceras CORS universales para ejecucion remota y local.
 */

const RESEND_API_URL = 'https://api.resend.com/emails';
const OFFICIAL_FROM = (process.env.RESEND_FROM_EMAIL || 'ALZADO ROJO <contacto@ar-arq.cl>').trim();
const OFFICIAL_REPLY_TO = 'ALZADO ROJO <contacto@ar-arq.cl>';
const FALLBACK_FROM = 'ALZADO ROJO <onboarding@resend.dev>';
const WORKSHOP_EMAIL = 'adolchilemods@gmail.com';
const WORKSHOP_PHONE = '+56 9 6203 2766';
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB max total decoded size

/**
 * Valida y normaliza un arreglo opcional de adjuntos Base64 para Resend API
 * @param {unknown} rawAttachments
 * @returns {{ ok: boolean, attachments?: Array<{ filename: string, content: string }>, error?: string }}
 */
function normalizeAttachments(rawAttachments) {
  if (rawAttachments === undefined || rawAttachments === null) {
    return { ok: true, attachments: [] };
  }
  if (!Array.isArray(rawAttachments)) {
    return {
      ok: false,
      error: 'El campo "attachments" debe ser un arreglo de objetos { filename, content }.'
    };
  }
  if (rawAttachments.length === 0) {
    return { ok: true, attachments: [] };
  }

  const normalized = [];
  let totalBytes = 0;

  for (let i = 0; i < rawAttachments.length; i++) {
    const item = rawAttachments[i];
    if (!item || typeof item !== 'object') {
      return {
        ok: false,
        error: `El adjunto en la posicion ${i} debe ser un objeto con "filename" y "content".`
      };
    }

    const rawFilename = String(item.filename || '').trim().replace(/[\\/:*?"<>|\r\n]+/g, '_');
    if (!rawFilename) {
      return {
        ok: false,
        error: `El adjunto en la posicion ${i} requiere un "filename" valido.`
      };
    }

    let rawContent = typeof item.content === 'string' ? item.content.trim() : '';
    // Permitir prefijo data URI opcional si el cliente lo incluye, extrayendo el bloque Base64 puro
    const dataUriMatch = rawContent.match(/^data:[^;]+;base64,(.+)$/i);
    if (dataUriMatch) {
      rawContent = dataUriMatch[1];
    }
    const cleanBase64 = rawContent.replace(/\s+/g, '');

    if (!cleanBase64 || cleanBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
      return {
        ok: false,
        error: `El adjunto "${rawFilename}" no contiene una cadena Base64 valida.`
      };
    }

    const decodedBytes = Buffer.from(cleanBase64, 'base64').length;
    if (decodedBytes === 0) {
      return {
        ok: false,
        error: `El adjunto "${rawFilename}" esta vacio.`
      };
    }

    totalBytes += decodedBytes;
    if (totalBytes > MAX_ATTACHMENT_BYTES) {
      return {
        ok: false,
        error: 'El tamano total de los archivos adjuntos excede el maximo permitido de 4 MB.'
      };
    }

    normalized.push({
      filename: rawFilename,
      content: cleanBase64
    });
  }

  return { ok: true, attachments: normalized };
}

/**
 * Resuelve la URL oficial de seguimiento segun courier y numero de seguimiento
 * @param {string} courier
 * @param {string} trackingNumber
 * @param {string} [customUrl]
 * @returns {string}
 */
function resolveTrackingUrl(courier, trackingNumber, customUrl) {
  if (customUrl && typeof customUrl === 'string' && customUrl.trim()) {
    return customUrl.trim();
  }
  const cleanTracking = String(trackingNumber || '').trim();
  const cleanCourier = String(courier || 'Blue Express').trim().toLowerCase();

  if (!cleanTracking) {
    return 'https://www.bluex.cl/seguimiento/';
  }

  if (cleanCourier.includes('chilexpress')) {
    return `https://www.chilexpress.cl/seguimiento?tracking=${encodeURIComponent(cleanTracking)}`;
  }
  if (cleanCourier.includes('starken')) {
    return `https://www.starken.cl/seguimiento?codigo=${encodeURIComponent(cleanTracking)}`;
  }
  if (cleanCourier.includes('correos')) {
    return `https://www.correos.cl/seguimiento-en-linea?envio=${encodeURIComponent(cleanTracking)}`;
  }

  // Por defecto: Blue Express Chile
  return `https://www.bluex.cl/seguimiento/?tracking=${encodeURIComponent(cleanTracking)}`;
}

/**
 * Sanitiza cadenas de texto para insercion segura en plantillas HTML
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formatea valores numericos a pesos chilenos
 * @param {number|string} val
 * @returns {string}
 */
function formatCLP(val) {
  const num = Math.round(Number(val) || 0);
  return '$' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' CLP';
}

/**
 * Valida que una URL sea HTTP/HTTPS segura antes de insertarla en un enlace HTML
 * @param {string} url
 * @returns {string}
 */
function sanitizeHttpUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

/**
 * Construye la cadena limpia de Region / Comuna a partir de los campos recibidos
 * @param {object} data
 * @returns {string}
 */
function formatRegionComuna(data) {
  const comuna = String(data.comuna || data.commune || '').trim();
  const region = String(data.region || '').trim();
  const city = String(data.city || '').trim();

  if (comuna && region) return `${comuna}, ${region}`;
  if (comuna) return comuna;
  if (region) return region;
  if (city) return city;
  return 'Santiago';
}

/**
 * Normaliza los metadatos tributarios de la orden para impresion en plantilla
 * @param {object} data
 * @returns {object}
 */
function resolveTaxDisplay(data) {
  const rawDocType = String(data.docType || 'boleta').toLowerCase().trim();
  const isFactura = rawDocType === 'factura';
  const docLabel = isFactura ? 'Factura Electronica (DTE 33)' : 'Boleta Electronica (DTE 39)';
  const rut = String(data.rut || '').trim();
  const razonSocial = String(data.razonSocial || data.razon_social || '').trim();
  const giro = String(data.giro || '').trim();
  const dteFolio = String(data.dteFolio || '').trim();
  const dtePdfUrl = sanitizeHttpUrl(data.dtePdfUrl || '');
  const buttonLabel = isFactura
    ? 'DESCARGAR FACTURA ELECTRÓNICA SII (PDF)'
    : 'DESCARGAR BOLETA ELECTRÓNICA SII (PDF)';

  let summary = docLabel;
  if (rut) summary += ` · RUT ${rut}`;
  if (dteFolio) summary += ` · Folio SII #${dteFolio}`;

  return {
    isFactura,
    docLabel,
    rut,
    razonSocial,
    giro,
    dteFolio,
    dtePdfUrl,
    buttonLabel,
    summary
  };
}

/**
 * Genera el bloque HTML de documento tributario SII (Boleta o Factura) cuando existe folio o PDF
 * @param {object} tax
 * @returns {string}
 */
function buildDteActionBlock(tax) {
  if (!tax.dtePdfUrl && !tax.dteFolio) return '';

  const folioText = tax.dteFolio
    ? `Folio SII registrado: <strong>#${escapeHtml(tax.dteFolio)}</strong>`
    : 'Documento tributario emitido ante el Servicio de Impuestos Internos (SII).';

  const buttonHtml = tax.dtePdfUrl
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;">
                        <tr>
                          <td align="center" style="background-color:#C82333;">
                            <a href="${escapeHtml(tax.dtePdfUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block; padding:12px 22px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size:12px; font-weight:800; letter-spacing:0.08em; text-transform:uppercase; color:#ffffff; text-decoration:none;">
                              ${escapeHtml(tax.buttonLabel)}
                            </a>
                          </td>
                        </tr>
                      </table>`
    : '';

  return `
          <!-- Bloque Documento Tributario Electronico SII -->
          <tr>
            <td style="padding:0 32px 24px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1a1a1a; border:1px solid #2e2e2e; border-left:3px solid #C82333; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#C82333; margin-bottom:4px;">
                      Documento Tributario SII · AR ARQ SpA
                    </div>
                    <div style="font-size:13px; color:#dddddd; line-height:1.5;">
                      ${escapeHtml(tax.docLabel)} · ${folioText}
                    </div>
                    ${buttonHtml}
                  </td>
                </tr>
              </table>
            </td>
          </tr>`;
}

/**
 * Genera la plantilla HTML arquitectonica darkroom para notificacion de pedido recibido
 * @param {object} data
 * @returns {string}
 */
function buildOrderReceivedTemplate(data) {
  const orderId = escapeHtml(data.orderId || 'AR-TALLER');
  const customerName = escapeHtml(data.customerName || 'Cliente');
  const productName = escapeHtml(data.productName || 'Relieve Arquitectonico 3D');
  const size = escapeHtml(data.size || 'Estandar');
  const amountFormatted = escapeHtml(formatCLP(data.amount));
  const address = escapeHtml(data.address || 'Retiro en taller o por coordinar');
  const regionComuna = escapeHtml(formatRegionComuna(data));
  const phone = escapeHtml(data.phone || 'No especificado');
  const tax = resolveTaxDisplay(data);
  const dteBlockHtml = buildDteActionBlock(tax);

  const rawTracking = String(data.trackingNumber || '').trim();
  const trackingHtmlRow = rawTracking
    ? `<tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Seguimiento ${escapeHtml(data.courier || 'Blue Express')}:</td>
                  <td style="padding:8px 0; color:#ffffff; font-family:'SF Mono', Monaco, monospace; border-bottom:1px solid #1f1f1f;">
                    <a href="${escapeHtml(resolveTrackingUrl(data.courier, rawTracking, data.trackingUrl))}" target="_blank" rel="noopener noreferrer" style="color:#ffffff; text-decoration:underline;">${escapeHtml(rawTracking)}</a>
                  </td>
                </tr>`
    : '';

  const facturaExtraRows = tax.isFactura
    ? `${tax.razonSocial ? `<tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Razon Social:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${escapeHtml(tax.razonSocial)}</td>
                </tr>` : ''}${tax.giro ? `<tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Giro Comercial:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${escapeHtml(tax.giro)}</td>
                </tr>` : ''}`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Recibimos tu pedido · ALZADO ROJO</title>
</head>
<body style="margin:0; padding:0; background-color:#0d0d0d; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#e0e0e0; line-height:1.6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0d0d0d; padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:640px; background-color:#141414; border:1px solid #262626; border-top:4px solid #C82333;">
          <!-- Cabecera de Marca -->
          <tr>
            <td style="padding:28px 32px 20px 32px; border-bottom:1px solid #222222;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="font-size:18px; font-weight:800; letter-spacing:0.18em; text-transform:uppercase; color:#ffffff;">
                      ALZADO <span style="color:#C82333;">ROJO</span>
                    </div>
                    <div style="font-size:11px; font-weight:600; letter-spacing:0.2em; text-transform:uppercase; color:#888888; margin-top:4px;">
                      Taller de Maqueteria Digital y Relieves 3D · Santiago, Chile
                    </div>
                  </td>
                  <td align="right" style="vertical-align:top;">
                    <div style="font-family:'SF Mono', Monaco, monospace; font-size:12px; font-weight:700; color:#C82333; background-color:#201012; border:1px solid #4a151b; padding:4px 8px; display:inline-block;">
                      FOLIO #${orderId}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Titulo Principal -->
          <tr>
            <td style="padding:32px 32px 16px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.15em; text-transform:uppercase; color:#C82333; margin-bottom:8px;">
                Confirmacion Oficial de Orden
              </div>
              <h1 style="margin:0; font-size:22px; font-weight:700; letter-spacing:-0.01em; color:#ffffff; line-height:1.3;">
                Recibimos tu encargo formalmente
              </h1>
              <p style="margin:16px 0 0 0; font-size:14px; color:#cccccc; line-height:1.6;">
                Estimado/a <strong>${customerName}</strong>, tu orden ha sido ingresada satisfactoriamente a la agenda de manufactura de nuestro taller. A continuacion encuentras el desglose del encargo registrado.
              </p>
            </td>
          </tr>

          <!-- Cuadro Informativo del Proceso de Taller -->
          <tr>
            <td style="padding:0 32px 24px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1a1a1a; border-left:3px solid #C82333; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#ffffff; margin-bottom:6px;">
                      Proceso de Fabricacion Digital
                    </div>
                    <div style="font-size:13px; color:#bbbbbb; line-height:1.6;">
                      Cada pieza se elabora mediante manufactura aditiva de alta resolucion en biopolimero PLA mate biobasado, seguido del ensamble artesanal en marco tipo shadowbox y control dimensional riguroso. El tiempo estimado de produccion es de <strong>3 a 5 dias habiles</strong> antes del despacho oficial.
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Tabla de Resumen de Orden -->
          <tr>
            <td style="padding:0 32px 28px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#888888; margin-bottom:12px; border-bottom:1px solid #262626; padding-bottom:6px;">
                Especificaciones del Encargo
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;">
                <tr>
                  <td style="padding:8px 0; color:#888888; width:38%; border-bottom:1px solid #1f1f1f;">Pieza / Modelo:</td>
                  <td style="padding:8px 0; color:#ffffff; font-weight:600; border-bottom:1px solid #1f1f1f;">${productName}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Formato / Dimensiones:</td>
                  <td style="padding:8px 0; color:#ffffff; font-family:'SF Mono', Monaco, monospace; border-bottom:1px solid #1f1f1f;">${size}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Valor Total de la Orden:</td>
                  <td style="padding:8px 0; color:#ffffff; font-weight:700; font-family:'SF Mono', Monaco, monospace; border-bottom:1px solid #1f1f1f;">${amountFormatted}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Direccion de Entrega:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${address}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Region / Comuna:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${regionComuna}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Documento Tributario:</td>
                  <td style="padding:8px 0; color:#ffffff; border-bottom:1px solid #1f1f1f;">${escapeHtml(tax.summary)}</td>
                </tr>
                ${facturaExtraRows}
                ${trackingHtmlRow}
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Telefono de Contacto:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${phone}</td>
                </tr>
              </table>
            </td>
          </tr>
          ${dteBlockHtml}

          <!-- Contacto Directo Taller -->
          <tr>
            <td style="padding:0 32px 32px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#181818; border:1px solid #282828; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#ffffff; margin-bottom:4px;">
                      Contacto Directo con el Arquitecto de Taller
                    </div>
                    <div style="font-size:12px; color:#aaaaaa; line-height:1.6;">
                      Adolfo Risopatron · Telefono / WhatsApp: <a href="https://wa.me/56962032766" style="color:#ffffff; text-decoration:underline;">+56 9 6203 2766</a><br>
                      Correo de taller: <a href="mailto:contacto@ar-arq.cl" style="color:#ffffff; text-decoration:underline;">contacto@ar-arq.cl</a>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Pie de Pagina -->
          <tr>
            <td style="padding:20px 32px; background-color:#0f0f0f; border-top:1px solid #222222; text-align:center;">
              <div style="font-size:11px; color:#666666; letter-spacing:0.04em;">
                ALZADO ROJO · AR ARQ SpA · Santiago, Chile · Todos los derechos reservados.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Genera la plantilla HTML arquitectonica darkroom para notificacion de pedido despachado
 * @param {object} data
 * @returns {string}
 */
function buildOrderShippedTemplate(data) {
  const orderId = escapeHtml(data.orderId || 'AR-TALLER');
  const customerName = escapeHtml(data.customerName || 'Cliente');
  const rawTracking = String(data.trackingNumber || '').trim();
  const trackingNumber = escapeHtml(rawTracking || 'BX-PENDIENTE');
  const courier = escapeHtml(data.courier || 'Blue Express');
  const trackingUrl = escapeHtml(resolveTrackingUrl(data.courier, rawTracking, data.trackingUrl));
  const estimatedDays = escapeHtml(data.estimatedDays || '2 a 4 dias habiles');
  const address = escapeHtml(data.address || 'Direccion registrada');
  const regionComuna = escapeHtml(formatRegionComuna(data));
  const tax = resolveTaxDisplay(data);
  const dteBlockHtml = buildDteActionBlock(tax);

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Tu pedido va en camino · ALZADO ROJO</title>
</head>
<body style="margin:0; padding:0; background-color:#0d0d0d; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#e0e0e0; line-height:1.6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0d0d0d; padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:640px; background-color:#141414; border:1px solid #262626; border-top:4px solid #C82333;">
          <!-- Cabecera de Marca -->
          <tr>
            <td style="padding:28px 32px 20px 32px; border-bottom:1px solid #222222;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="font-size:18px; font-weight:800; letter-spacing:0.18em; text-transform:uppercase; color:#ffffff;">
                      ALZADO <span style="color:#C82333;">ROJO</span>
                    </div>
                    <div style="font-size:11px; font-weight:600; letter-spacing:0.2em; text-transform:uppercase; color:#888888; margin-top:4px;">
                      Despacho Oficial de Taller · Blue Express Chile
                    </div>
                  </td>
                  <td align="right" style="vertical-align:top;">
                    <div style="font-family:'SF Mono', Monaco, monospace; font-size:12px; font-weight:700; color:#C82333; background-color:#201012; border:1px solid #4a151b; padding:4px 8px; display:inline-block;">
                      FOLIO #${orderId}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Titulo Principal -->
          <tr>
            <td style="padding:32px 32px 16px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.15em; text-transform:uppercase; color:#C82333; margin-bottom:8px;">
                Despacho en Transito
              </div>
              <h1 style="margin:0; font-size:22px; font-weight:700; letter-spacing:-0.01em; color:#ffffff; line-height:1.3;">
                Tu pedido va en camino
              </h1>
              <p style="margin:16px 0 0 0; font-size:14px; color:#cccccc; line-height:1.6;">
                Estimado/a <strong>${customerName}</strong>, tu pieza ha completado satisfactoriamente los procesos de manufactura, enmarcado y control de calidad. El paquete ya fue retirado por <strong>${courier}</strong> y se encuentra en ruta a tu destino.
              </p>
            </td>
          </tr>

          <!-- Bloque de Seguimiento Blue Express -->
          <tr>
            <td style="padding:0 32px 24px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1c1c1c; border:1px solid #333333; padding:22px 24px;">
                <tr>
                  <td>
                    <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#888888; margin-bottom:4px;">
                      Operador Logistico
                    </div>
                    <div style="font-size:16px; font-weight:700; color:#ffffff; margin-bottom:12px;">
                      ${courier}
                    </div>

                    <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#888888; margin-bottom:4px;">
                      Numero de Seguimiento Oficial
                    </div>
                    <div style="font-family:'SF Mono', Monaco, monospace; font-size:20px; font-weight:800; color:#ffffff; letter-spacing:0.05em; margin-bottom:14px;">
                      ${trackingNumber}
                    </div>

                    <div style="font-size:13px; color:#bbbbbb; margin-bottom:18px;">
                      Plazo estimado de entrega: <strong>${estimatedDays}</strong><br>
                      Destino: ${address}, ${regionComuna}
                    </div>

                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td align="center" style="background-color:#C82333;">
                          <a href="${trackingUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block; padding:12px 24px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size:12px; font-weight:800; letter-spacing:0.08em; text-transform:uppercase; color:#ffffff; text-decoration:none;">
                            Rastrear Envio en Blue Express
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          ${dteBlockHtml}

          <!-- Recomendaciones de Cuidado del Relieve 3D -->
          <tr>
            <td style="padding:0 32px 28px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#888888; margin-bottom:12px; border-bottom:1px solid #262626; padding-bottom:6px;">
                Recomendaciones de Conservacion y Cuidado
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px; color:#bbbbbb; line-height:1.6;">
                <tr>
                  <td style="padding:8px 0; vertical-align:top; width:24px; color:#C82333; font-weight:700;">1.</td>
                  <td style="padding:8px 0;"><strong>Temperatura y Exposicion:</strong> Evitar la exposicion solar directa continua y no situar la pieza cerca de fuentes termicas sobre 50°C para preservar la rigidez estructural del biopolimero mate.</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; vertical-align:top; width:24px; color:#C82333; font-weight:700;">2.</td>
                  <td style="padding:8px 0;"><strong>Limpieza en Seco:</strong> Realizar mantenimiento unicamente con brocha de cerdas suaves o paño de microfibra limpio. No emplear liquidos, solventes ni alcoholes sobre el relieve 3D.</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; vertical-align:top; width:24px; color:#C82333; font-weight:700;">3.</td>
                  <td style="padding:8px 0;"><strong>Montaje Seguro:</strong> Utilizar fijacion mural nivelada acorde al peso del marco shadowbox para garantizar una exhibicion vertical segura.</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Contacto Directo Taller -->
          <tr>
            <td style="padding:0 32px 32px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#181818; border:1px solid #282828; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#ffffff; margin-bottom:4px;">
                      Atencion de Encomiendas y Soporte
                    </div>
                    <div style="font-size:12px; color:#aaaaaa; line-height:1.6;">
                      Adolfo Risopatron · Telefono / WhatsApp: <a href="https://wa.me/56962032766" style="color:#ffffff; text-decoration:underline;">+56 9 6203 2766</a><br>
                      Correo corporativo: <a href="mailto:contacto@ar-arq.cl" style="color:#ffffff; text-decoration:underline;">contacto@ar-arq.cl</a>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Pie de Pagina -->
          <tr>
            <td style="padding:20px 32px; background-color:#0f0f0f; border-top:1px solid #222222; text-align:center;">
              <div style="font-size:11px; color:#666666; letter-spacing:0.04em;">
                ALZADO ROJO · AR ARQ SpA · Santiago, Chile · Todos los derechos reservados.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Genera la plantilla HTML arquitectonica darkroom para envio de Boleta Electronica SII y estado de despacho
 * @param {object} data
 * @returns {string}
 */
function buildBoletaEnvioTemplate(data) {
  const orderId = escapeHtml(data.orderId || 'AR-TALLER');
  const customerName = escapeHtml(data.customerName || 'Cliente');
  const productName = escapeHtml(data.productName || 'Maqueta Arquitectonica 3D');
  const size = data.size ? escapeHtml(data.size) : '';
  const amountFormatted = escapeHtml(formatCLP(data.amount));
  const address = data.address ? escapeHtml(data.address) : '';
  const regionComuna = escapeHtml(formatRegionComuna(data));
  const courier = escapeHtml(data.courier || 'Blue Express');
  const tax = resolveTaxDisplay(data);
  const folioDisplay = escapeHtml(tax.dteFolio || 'S/N');
  const dteBlockHtml = buildDteActionBlock(tax);

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Boleta Electronica Folio ${folioDisplay} y estado de envio · ALZADO ROJO</title>
</head>
<body style="margin:0; padding:0; background-color:#0d0d0d; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#e0e0e0; line-height:1.6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0d0d0d; padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:640px; background-color:#141414; border:1px solid #262626; border-top:4px solid #C82333;">
          <!-- Cabecera de Marca -->
          <tr>
            <td style="padding:28px 32px 20px 32px; border-bottom:1px solid #222222;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="font-size:18px; font-weight:800; letter-spacing:0.18em; text-transform:uppercase; color:#ffffff;">
                      ALZADO <span style="color:#C82333;">ROJO</span>
                    </div>
                    <div style="font-size:11px; font-weight:600; letter-spacing:0.2em; text-transform:uppercase; color:#888888; margin-top:4px;">
                      Documento Tributario SII y Estado de Orden · Santiago, Chile
                    </div>
                  </td>
                  <td align="right" style="vertical-align:top;">
                    <div style="font-family:'SF Mono', Monaco, monospace; font-size:12px; font-weight:700; color:#C82333; background-color:#201012; border:1px solid #4a151b; padding:4px 8px; display:inline-block;">
                      ORDEN #${orderId}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Titulo Principal -->
          <tr>
            <td style="padding:32px 32px 16px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.15em; text-transform:uppercase; color:#C82333; margin-bottom:8px;">
                Boleta Electronica SII &amp; Estado de Fabricacion
              </div>
              <h1 style="margin:0; font-size:22px; font-weight:700; letter-spacing:-0.01em; color:#ffffff; line-height:1.3;">
                Boleta Electronica Folio ${folioDisplay} y avance de tu pedido
              </h1>
              <p style="margin:16px 0 0 0; font-size:14px; color:#cccccc; line-height:1.6;">
                Estimado/a <strong>${customerName}</strong>, te adjuntamos en este correo tu <strong>Boleta Electronica SII Folio ${folioDisplay}</strong> por un total de <strong>${amountFormatted}</strong>, correspondiente a tu orden <strong>${orderId}</strong>.
              </p>
            </td>
          </tr>

          <!-- Estado de Fabricacion y Proximo Despacho Blue Express -->
          <tr>
            <td style="padding:0 32px 24px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#1a1a1a; border-left:3px solid #C82333; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#ffffff; margin-bottom:6px;">
                      Estado Actual: En Etapa de Fabricacion y Preparacion
                    </div>
                    <div style="font-size:13px; color:#bbbbbb; line-height:1.6;">
                      Tu maqueta <strong>${productName}</strong> se encuentra actualmente en etapa de fabricacion y preparacion en nuestro taller. Sera despachada por <strong>${courier} en los proximos dias</strong>; apenas sea retirada por el courier recibiras un nuevo correo con tu numero de seguimiento oficial.
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Tabla de Resumen -->
          <tr>
            <td style="padding:0 32px 28px 32px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.12em; text-transform:uppercase; color:#888888; margin-bottom:12px; border-bottom:1px solid #262626; padding-bottom:6px;">
                Resumen del Documento y Encargo
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:13px;">
                <tr>
                  <td style="padding:8px 0; color:#888888; width:38%; border-bottom:1px solid #1f1f1f;">Orden de Taller:</td>
                  <td style="padding:8px 0; color:#ffffff; font-family:'SF Mono', Monaco, monospace; font-weight:700; border-bottom:1px solid #1f1f1f;">${orderId}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Pieza / Maqueta:</td>
                  <td style="padding:8px 0; color:#ffffff; font-weight:600; border-bottom:1px solid #1f1f1f;">${productName}</td>
                </tr>
                ${size ? `<tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Formato / Dimensiones:</td>
                  <td style="padding:8px 0; color:#ffffff; font-family:'SF Mono', Monaco, monospace; border-bottom:1px solid #1f1f1f;">${size}</td>
                </tr>` : ''}
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Documento Tributario:</td>
                  <td style="padding:8px 0; color:#ffffff; border-bottom:1px solid #1f1f1f;">Boleta Electronica SII · Folio #${folioDisplay} (PDF adjunto)</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Monto Total:</td>
                  <td style="padding:8px 0; color:#ffffff; font-weight:700; font-family:'SF Mono', Monaco, monospace; border-bottom:1px solid #1f1f1f;">${amountFormatted}</td>
                </tr>
                <tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Operador de Despacho:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${courier} (Despacho en los proximos dias)</td>
                </tr>
                ${address ? `<tr>
                  <td style="padding:8px 0; color:#888888; border-bottom:1px solid #1f1f1f;">Direccion de Entrega:</td>
                  <td style="padding:8px 0; color:#dddddd; border-bottom:1px solid #1f1f1f;">${address}, ${regionComuna}</td>
                </tr>` : ''}
              </table>
            </td>
          </tr>
          ${dteBlockHtml}

          <!-- Contacto Directo Taller -->
          <tr>
            <td style="padding:0 32px 32px 32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#181818; border:1px solid #282828; padding:18px 20px;">
                <tr>
                  <td>
                    <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#ffffff; margin-bottom:4px;">
                      Contacto Directo con el Arquitecto de Taller
                    </div>
                    <div style="font-size:12px; color:#aaaaaa; line-height:1.6;">
                      Adolfo Risopatron · Telefono / WhatsApp: <a href="https://wa.me/56962032766" style="color:#ffffff; text-decoration:underline;">+56 9 6203 2766</a><br>
                      Correo de taller: <a href="mailto:contacto@ar-arq.cl" style="color:#ffffff; text-decoration:underline;">contacto@ar-arq.cl</a>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Pie de Pagina -->
          <tr>
            <td style="padding:20px 32px; background-color:#0f0f0f; border-top:1px solid #222222; text-align:center;">
              <div style="font-size:11px; color:#666666; letter-spacing:0.04em;">
                ALZADO ROJO · AR ARQ SpA · Santiago, Chile · Todos los derechos reservados.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Logica reutilizable de envio de correo transaccional (consumible por handler HTTP y modulos internos)
 * @param {object} payload
 * @returns {Promise<{ statusCode: number, body: object }>}
 */
async function sendOrderEmail(payload) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const type = String(safePayload.type || '').trim();
  if (type !== 'order_received' && type !== 'order_shipped' && type !== 'boleta_envio') {
    return {
      statusCode: 400,
      body: {
        ok: false,
        error: 'El campo "type" es obligatorio y debe ser "order_received", "order_shipped" o "boleta_envio".'
      }
    };
  }

  const attachmentsCheck = normalizeAttachments(safePayload.attachments);
  if (!attachmentsCheck.ok) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        error: attachmentsCheck.error
      }
    };
  }
  const attachments = attachmentsCheck.attachments || [];

  const customerEmail = String(safePayload.customerEmail || '').trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!customerEmail || !emailRegex.test(customerEmail)) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        error: 'Se requiere un correo electronico de cliente valido.'
      }
    };
  }

  const orderId = String(safePayload.orderId || `AR-${Date.now()}`).trim();
  const customerName = String(safePayload.customerName || 'Cliente').trim();
  const regionComuna = formatRegionComuna(safePayload);
  const tax = resolveTaxDisplay(safePayload);

  let subject = '';
  let htmlContent = '';
  let plainTextSummary = '';

  if (type === 'order_received') {
    subject = `Recibimos tu pedido ${orderId} · ALZADO ROJO`;
    htmlContent = buildOrderReceivedTemplate(safePayload);
    const dteNote = tax.dtePdfUrl ? ` Documento SII: ${tax.dtePdfUrl}.` : (tax.dteFolio ? ` Folio SII: #${tax.dteFolio}.` : '');
    const trackNote = safePayload.trackingNumber ? ` Tracking ${safePayload.courier || 'Blue Express'}: ${safePayload.trackingNumber}.` : '';
    plainTextSummary = `Hola ${customerName}, recibimos tu orden ${orderId} en taller ALZADO ROJO. Pieza: ${safePayload.productName || 'Relieve 3D'} (${safePayload.size || 'Estandar'}). Entrega: ${regionComuna}. Documento: ${tax.summary}.${dteNote}${trackNote} Fabricacion en PLA mate y marco shadowbox (3 a 5 dias habiles). Contacto: ${WORKSHOP_PHONE}`;
  } else if (type === 'boleta_envio') {
    const folioLabel = tax.dteFolio || 'S/N';
    const productName = String(safePayload.productName || 'Maqueta Arquitectonica 3D').trim();
    const amountFormatted = formatCLP(safePayload.amount);
    const courierName = String(safePayload.courier || 'Blue Express').trim();

    subject = `Boleta Electrónica Folio ${folioLabel} y estado de envío · Orden ${orderId} · ALZADO ROJO`;
    htmlContent = buildBoletaEnvioTemplate(safePayload);
    plainTextSummary = `Hola ${customerName}, adjuntamos tu Boleta Electronica SII Folio ${folioLabel} por ${amountFormatted} correspondiente a tu orden ${orderId}. Tu maqueta ${productName} esta en etapa de fabricacion y preparacion, y sera despachada por ${courierName} en los proximos dias (momento en que recibiras tu codigo de seguimiento). Contacto taller: ${WORKSHOP_PHONE}`;
  } else {
    const rawTracking = String(safePayload.trackingNumber || '').trim();
    const courierName = String(safePayload.courier || 'Blue Express').trim();
    const trackingUrl = resolveTrackingUrl(courierName, rawTracking, safePayload.trackingUrl);
    const shippedData = Object.assign({}, safePayload, { trackingUrl });

    subject = `Tu pedido ${orderId} va en camino · ALZADO ROJO`;
    htmlContent = buildOrderShippedTemplate(shippedData);
    plainTextSummary = `Hola ${customerName}, tu orden ${orderId} ha sido despachada por ${courierName} hacia ${regionComuna}. Numero de seguimiento: ${rawTracking || 'BX-PENDIENTE'}. Rastreo: ${trackingUrl}. Contacto taller: ${WORKSHOP_PHONE}`;
  }

  const mailtoFallback = `mailto:${encodeURIComponent(customerEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainTextSummary)}`;
  const apiKey = (process.env.RESEND_API_KEY || '').trim();

  // Modo simulado transparente si no hay API key configurada
  if (!apiKey) {
    console.log(`[ALZADO ROJO Email] Simulacion de correo (${type}) a ${customerEmail} para orden ${orderId}`);
    return {
      statusCode: 200,
      body: {
        ok: true,
        simulated: true,
        type,
        orderId,
        recipient: customerEmail,
        subject,
        mailtoFallback,
        previewHtml: htmlContent,
        message: `Correo simulado correctamente (${type}). Se genero enlace de respaldo mailto.`
      }
    };
  }

  // Envio real con Resend API
  try {
    const resendPayload = {
      from: OFFICIAL_FROM,
      to: [customerEmail],
      reply_to: OFFICIAL_REPLY_TO,
      bcc: [WORKSHOP_EMAIL],
      subject: subject,
      html: htmlContent
    };
    if (attachments.length > 0) {
      resendPayload.attachments = attachments;
    }

    let resendResponse = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(resendPayload)
    });

    // Si falla por dominio no verificado en Resend (error comun con correos personalizados), reintentar con fallback
    let lastErrorData = null;
    if (!resendResponse.ok) {
      lastErrorData = await resendResponse.json().catch(() => ({}));
      console.warn('[ALZADO ROJO Email] Advertencia en envio primario con Resend:', lastErrorData);

      if (OFFICIAL_FROM !== FALLBACK_FROM) {
        resendPayload.from = FALLBACK_FROM;
        resendResponse = await fetch(RESEND_API_URL, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(resendPayload)
        });
        if (!resendResponse.ok) {
          lastErrorData = await resendResponse.json().catch(() => ({}));
        }
      }
    }

    if (resendResponse.ok) {
      const resendData = await resendResponse.json();
      return {
        statusCode: 200,
        body: {
          ok: true,
          simulated: false,
          id: resendData.id,
          type,
          orderId,
          recipient: customerEmail,
          message: `Correo transaccional enviado exitosamente a ${customerEmail}.`
        }
      };
    } else {
      const errData = lastErrorData || {};
      console.warn('[ALZADO ROJO Email] Resend retorno estado no satisfactorio:', errData);
      return {
        statusCode: 200,
        body: {
          ok: true,
          simulated: true,
          type,
          orderId,
          recipient: customerEmail,
          subject,
          mailtoFallback,
          error: errData.message || 'Resend retorno estado no satisfactorio',
          message: `Envio no completado por Resend. Enlace mailto generado como respaldo.`
        }
      };
    }
  } catch (errResend) {
    console.warn('[ALZADO ROJO Email] Error de red al comunicar con Resend:', errResend);
    return {
      statusCode: 200,
      body: {
        ok: true,
        simulated: true,
        type,
        orderId,
        recipient: customerEmail,
        subject,
        mailtoFallback,
        error: errResend.message,
        message: 'Fallo de comunicacion con Resend. Se provee enlace de respaldo mailto.'
      }
    };
  }
}

/**
 * Handler principal del endpoint serverless
 */
async function handler(req, res) {
  // Cabeceras CORS universales y seguras
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      error: 'Metodo no permitido. Se requiere POST.'
    });
  }

  try {
    let payload = req.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (errParse) {
        return res.status(400).json({
          ok: false,
          error: 'Cuerpo de solicitud JSON invalido.'
        });
      }
    }
    payload = payload || {};

    const result = await sendOrderEmail(payload);
    return res.status(result.statusCode).json(result.body);

  } catch (error) {
    console.error('[ALZADO ROJO Email] Error critico en endpoint email-notify:', error);
    return res.status(500).json({
      ok: false,
      error: 'Error interno en el procesador de correos: ' + error.message
    });
  }
}

module.exports = handler;
module.exports.sendOrderEmail = sendOrderEmail;
module.exports.buildOrderReceivedTemplate = buildOrderReceivedTemplate;
module.exports.buildOrderShippedTemplate = buildOrderShippedTemplate;
module.exports.buildBoletaEnvioTemplate = buildBoletaEnvioTemplate;
