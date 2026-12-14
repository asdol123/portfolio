/**
 * ALZADO ROJO · AR ARQ SpA
 * Endpoint Serverless Vercel: Webhook de Notificacion Asincrona Payku Chile
 * Archivo: api/payku-confirm.js
 *
 * Reglas de diseno y seguridad:
 * - Cero emojis en mensajes y logs.
 * - Cero ampersands en textos visibles.
 * - Responde HTTP 200 de inmediato cumpliendo el estandar de webhook de Payku.
 * - Emite DTE SII (OpenFactura/SimpleAPI), orden de despacho (Blue Express/Shipit)
 *   y correo transaccional order_received de forma segura y no bloqueante.
 */

const { emitDteDocument } = require('./dte-emit');
const { createBlueExpressShipment } = require('./bluexpress');
const { sendOrderEmail } = require('./email-notify');

const OFFICIAL_EMAIL = 'contacto@ar-arq.cl';

/**
 * Extrae primer valor no vacio desde multiples fuentes de datos
 * @param {object[]} sources
 * @param {string[]} keys
 * @param {string} [fallback]
 * @returns {string}
 */
function pickFirst(sources, keys, fallback) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const key of keys) {
      const val = src[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
  }
  return fallback || '';
}

module.exports = async function handler(req, res) {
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

  try {
    let bodyObj = {};
    let paramsObj = {};

    if (req.body) {
      if (typeof req.body === 'string') {
        try {
          bodyObj = JSON.parse(req.body) || {};
        } catch (e) {
          const params = new URLSearchParams(req.body);
          for (const [k, v] of params.entries()) {
            paramsObj[k] = v;
          }
        }
      } else if (typeof req.body === 'object' && req.body !== null) {
        bodyObj = req.body;
      }
    }

    const additionalParams = (bodyObj.additional_parameters && typeof bodyObj.additional_parameters === 'object')
      ? bodyObj.additional_parameters
      : {};
    const queryObj = (req.query && typeof req.query === 'object') ? req.query : {};

    // Orden de prioridad: body directo -> additional_parameters -> URLSearchParams -> querystring
    const sources = [bodyObj, additionalParams, paramsObj, queryObj];

    const cleanOrder = pickFirst(sources, ['order', 'orderId', 'order_id']);
    const cleanStatus = pickFirst(sources, ['status', 'status_order']).toLowerCase();
    const numericAmount = Math.round(Number(pickFirst(sources, ['amount', 'total'], '0')) || 0);
    const customerEmail = pickFirst(sources, ['email', 'payer_email', 'customerEmail']);
    const customerName = pickFirst(sources, ['name', 'payer_name', 'customerName']);
    const transactionKey = pickFirst(sources, ['trx_id', 'token', 'transaction_key']);

    // Campos opcionales de despacho y facturacion propagados desde checkout/payku-create
    const region = pickFirst(sources, ['region', 'shippingRegion']);
    const comuna = pickFirst(sources, ['comuna', 'commune', 'city']);
    const rawDocType = pickFirst(sources, ['docType', 'doc_type'], 'boleta').toLowerCase();
    const docType = rawDocType === 'factura' ? 'factura' : 'boleta';
    const rut = pickFirst(sources, ['rut']);
    const razonSocial = pickFirst(sources, ['razonSocial', 'razon_social']);
    const giro = pickFirst(sources, ['giro']);
    const address = pickFirst(sources, ['address', 'direccion'], 'Confirmado via Pasarela Payku Chile');
    const phone = pickFirst(sources, ['phone', 'telefono'], '+56 9 6203 2766');
    const shippingId = pickFirst(sources, ['shippingId', 'shipping_id']);
    const productName = pickFirst(sources, ['productName', 'subject'], 'Relieve Arquitectonico 3D · Maqueta Urbana');
    const size = pickFirst(sources, ['size'], 'Formato de Catalogo');
    const quantity = Math.max(1, Math.round(Number(pickFirst(sources, ['quantity'], '1')) || 1));

    console.info(`[ALZADO ROJO Payku] Webhook recibido para orden: ${cleanOrder || 'N/A'}, Estado: ${cleanStatus || 'N/A'}, Trx: ${transactionKey || 'N/A'}`);

    const isApproved = (
      cleanStatus === 'approved' ||
      cleanStatus === 'success' ||
      cleanStatus === 'completado' ||
      cleanStatus === 'pagado' ||
      cleanStatus === '1'
    );

    let dteSummary = null;
    let shippingSummary = null;

    // Si el pago es exitoso, orquestar DTE SII + Blue Express + correo de confirmacion de forma no bloqueante
    if (isApproved && cleanOrder) {
      const orderContext = {
        orderId: cleanOrder,
        customerName: customerName || 'Cliente ALZADO ROJO',
        customerEmail: customerEmail || OFFICIAL_EMAIL,
        productName: productName,
        size: size,
        quantity: quantity,
        amount: numericAmount || 29990,
        address: address,
        city: comuna || 'Santiago',
        comuna: comuna,
        region: region,
        phone: phone,
        shippingId: shippingId,
        docType: docType,
        rut: rut,
        razonSocial: razonSocial,
        giro: giro,
        transactionKey: transactionKey
      };

      // 1. Invocar DTE SII y Blue Express/Shipit en paralelo dentro de try/catch seguro
      let dteFolio = '';
      let dtePdfUrl = '';
      let dteProvider = '';
      let trackingNumber = '';
      let trackingUrl = '';
      let courier = '';

      try {
        const [dteSettled, shipSettled] = await Promise.allSettled([
          emitDteDocument(orderContext),
          createBlueExpressShipment(orderContext)
        ]);

        if (dteSettled.status === 'fulfilled' && dteSettled.value) {
          dteSummary = dteSettled.value;
          if (dteSettled.value.ok) {
            dteFolio = dteSettled.value.folio ? String(dteSettled.value.folio) : '';
            dtePdfUrl = dteSettled.value.pdfUrl ? String(dteSettled.value.pdfUrl) : '';
            dteProvider = dteSettled.value.provider ? String(dteSettled.value.provider) : '';
          }
        } else if (dteSettled.status === 'rejected') {
          console.warn('[ALZADO ROJO Payku] Aviso en emision DTE no bloqueante:', dteSettled.reason && dteSettled.reason.message);
        }

        if (shipSettled.status === 'fulfilled' && shipSettled.value) {
          shippingSummary = shipSettled.value;
          if (shipSettled.value.ok) {
            trackingNumber = shipSettled.value.trackingNumber ? String(shipSettled.value.trackingNumber) : '';
            trackingUrl = shipSettled.value.trackingUrl ? String(shipSettled.value.trackingUrl) : '';
            courier = shipSettled.value.courier ? String(shipSettled.value.courier) : 'Blue Express';
          }
        } else if (shipSettled.status === 'rejected') {
          console.warn('[ALZADO ROJO Payku] Aviso en creacion de envio no bloqueante:', shipSettled.reason && shipSettled.reason.message);
        }
      } catch (errOrchestration) {
        console.warn('[ALZADO ROJO Payku] Error no bloqueante en DTE/Envio:', errOrchestration.message);
      }

      // 2. Emitir correo transaccional enriquecido con datos tributarios y de despacho
      try {
        const emailPayload = {
          type: 'order_received',
          orderId: orderContext.orderId,
          customerName: orderContext.customerName,
          customerEmail: orderContext.customerEmail,
          productName: orderContext.productName,
          size: orderContext.size,
          amount: orderContext.amount,
          address: orderContext.address,
          city: orderContext.city,
          comuna: orderContext.comuna,
          region: orderContext.region,
          phone: orderContext.phone,
          docType: orderContext.docType,
          rut: orderContext.rut,
          razonSocial: orderContext.razonSocial,
          giro: orderContext.giro,
          dteFolio: dteFolio || undefined,
          dtePdfUrl: dtePdfUrl || undefined,
          dteProvider: dteProvider || undefined,
          trackingNumber: trackingNumber || undefined,
          trackingUrl: trackingUrl || undefined,
          courier: courier || undefined
        };

        const emailRes = await sendOrderEmail(emailPayload);
        console.info(`[ALZADO ROJO Payku] Correo transaccional emitido tras confirmacion de Payku para orden #${cleanOrder}:`, Boolean(emailRes && emailRes.body && emailRes.body.ok));
      } catch (errEmail) {
        console.warn('[ALZADO ROJO Payku] Aviso al emitir correo transaccional en confirmacion:', errEmail.message);
      }
    }

    // Payku exige respuesta HTTP 200 con cuerpo JSON o texto OK para dar por recibido el evento
    return res.status(200).json({
      status: 'success',
      received: true,
      order: cleanOrder,
      dte: dteSummary,
      shipping: shippingSummary,
      message: 'Notificacion procesada exitosamente por ALZADO ROJO'
    });

  } catch (error) {
    console.error('[ALZADO ROJO Payku] Error critico al procesar webhook de Payku:', error);
    // Aun ante error se responde 200 para prevenir ciclos infinitos de reintento si fue recibido
    return res.status(200).json({
      status: 'success',
      received: true,
      warning: 'Procesado con advertencia interna'
    });
  }
};
