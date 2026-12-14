/**
 * ALZADO ROJO · AR ARQ SpA
 * Endpoint Serverless Vercel + Modulo Interno: Integracion Oficial Blue Express / Shipit
 * Archivo: api/bluexpress.js
 *
 * Proveedores soportados para generacion de ordenes de transporte:
 * - Blue Express API oficial (BLUEXPRESS_API_KEY + BLUEXPRESS_CLIENT_ACCOUNT)
 * - Shipit Chile con carrier 'bluexpress' (SHIPIT_EMAIL + SHIPIT_TOKEN)
 *
 * Reglas de diseno y seguridad:
 * - Cero emojis en logs, respuestas y codigos de error.
 * - Tarifas vigentes oficiales: Pickup $4.490 CLP, Santiago RM $4.990 CLP, Regiones $7.990 CLP.
 * - GET abierto para consulta de zonas/tarifas y tracking.
 * - POST protegido / interno para creacion de envios.
 * - Si no hay llaves configuradas, retorna { ok: false, skipped: true, reason: 'SHIPPING_API_NOT_CONFIGURED' }.
 */

const OFFICIAL_ORIGIN = {
  sender: 'ALZADO ROJO · AR ARQ SpA',
  rut: '78516116-5',
  address: (process.env.EMISOR_DIRECCION || 'Santiago Centro').trim(),
  commune: (process.env.EMISOR_COMUNA || 'Santiago').trim(),
  region: 'Region Metropolitana',
  phone: '+56 9 6203 2766',
  email: 'contacto@ar-arq.cl'
};

const SHIPPING_TARIFFS = {
  blue_pickup: {
    id: 'blue_pickup',
    label: 'Retiro en Punto Blue Express (Pikup / Sucursal)',
    zone: 'Punto Blue Express (Pikup / Sucursal Nacional)',
    shippingCost: 4490,
    estimatedDays: '2 a 3 dias habiles post-manufactura'
  },
  santiago: {
    id: 'santiago',
    label: 'Despacho a Domicilio · Santiago (RM)',
    zone: 'Santiago Urbano (Region Metropolitana)',
    shippingCost: 4990,
    estimatedDays: '24 a 48 hrs habiles post-manufactura'
  },
  regiones: {
    id: 'regiones',
    label: 'Despacho a Domicilio · Regiones (Blue Express)',
    zone: 'Regiones de Chile (Blue Express Nacional)',
    shippingCost: 7990,
    estimatedDays: '2 a 4 dias habiles post-manufactura'
  }
};

const SANTIAGO_RM_KEYWORDS = [
  'santiago', 'metropolitana', 'rm', 'providencia', 'las condes', 'vitacura', 'lo barnechea',
  'nunoa', 'la reina', 'penalolen', 'macul', 'san joaquin', 'la florida', 'san miguel',
  'la cisterna', 'san ramon', 'la granja', 'el bosque', 'lo espejo', 'pedro aguirre cerda',
  'cerrillos', 'maipu', 'estacion central', 'pudahuel', 'lo prado', 'quinta normal',
  'cerro navia', 'renca', 'independencia', 'recoleta', 'conchali', 'huechuraba', 'quilicura',
  'puente alto', 'san bernardo', 'chicureo', 'colina', 'lampa', 'padre hurtado', 'buin',
  'paine', 'talagante', 'penaflor', 'melipilla', 'pirque', 'san jose de maipo',
  'alhue', 'calera de tango', 'curacavi', 'el monte', 'isla de maipo', 'la pintana',
  'maria pinto', 'san pedro', 'tiltil'
];

const BLUEXPRESS_DEFAULT_API_URL = 'https://api.bluex.cl/api/v1/shipments';
const SHIPIT_DEFAULT_API_URL = 'https://api.shipit.cl/v/shipments';

/**
 * Normaliza cadenas de texto para busquedas geograficas insensibles a tildes y mayusculas
 * @param {string} text
 * @returns {string}
 */
function normalizeGeo(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Sanitiza texto eliminando caracteres de control
 * @param {string} val
 * @param {number} maxLen
 * @returns {string}
 */
function sanitizeText(val, maxLen) {
  if (val === null || val === undefined) return '';
  const cleaned = String(val)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return maxLen && maxLen > 0 ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * Calcula cotizacion de envio vigente segun modalidad (shippingId), region o comuna
 * Tarifas vigentes: Pickup 4490, Santiago RM 4990, Regiones 7990
 * @param {string|object} input
 * @returns {{ shippingId: string, zone: string, shippingCost: number, estimatedDays: string }}
 */
function calculateBlueQuote(input) {
  let shippingId = '';
  let locationStr = '';

  if (typeof input === 'string') {
    locationStr = input;
  } else if (input && typeof input === 'object') {
    shippingId = normalizeGeo(input.shippingId || '');
    locationStr = [
      input.region || '',
      input.comuna || input.commune || '',
      input.city || '',
      input.address || ''
    ].filter(Boolean).join(' ');
  }

  const norm = normalizeGeo(locationStr);

  // 1. Modalidad explicita Pickup / Punto Blue Express
  if (
    shippingId === 'blue_pickup' ||
    shippingId === 'pickup' ||
    norm.includes('pikup') ||
    norm.includes('pickup') ||
    norm.includes('punto blue')
  ) {
    return {
      shippingId: SHIPPING_TARIFFS.blue_pickup.id,
      zone: SHIPPING_TARIFFS.blue_pickup.zone,
      shippingCost: SHIPPING_TARIFFS.blue_pickup.shippingCost,
      estimatedDays: SHIPPING_TARIFFS.blue_pickup.estimatedDays
    };
  }

  // 2. Modalidad explicita Santiago RM o coincidencia con comunas/region RM
  if (shippingId === 'santiago') {
    return {
      shippingId: SHIPPING_TARIFFS.santiago.id,
      zone: SHIPPING_TARIFFS.santiago.zone,
      shippingCost: SHIPPING_TARIFFS.santiago.shippingCost,
      estimatedDays: SHIPPING_TARIFFS.santiago.estimatedDays
    };
  }

  if (shippingId === 'regiones') {
    return {
      shippingId: SHIPPING_TARIFFS.regiones.id,
      zone: SHIPPING_TARIFFS.regiones.zone,
      shippingCost: SHIPPING_TARIFFS.regiones.shippingCost,
      estimatedDays: SHIPPING_TARIFFS.regiones.estimatedDays
    };
  }

  for (const kw of SANTIAGO_RM_KEYWORDS) {
    if (norm.includes(kw)) {
      return {
        shippingId: SHIPPING_TARIFFS.santiago.id,
        zone: SHIPPING_TARIFFS.santiago.zone,
        shippingCost: SHIPPING_TARIFFS.santiago.shippingCost,
        estimatedDays: SHIPPING_TARIFFS.santiago.estimatedDays
      };
    }
  }

  // 3. Regiones de Chile por defecto cuando no es RM ni Pickup
  return {
    shippingId: SHIPPING_TARIFFS.regiones.id,
    zone: SHIPPING_TARIFFS.regiones.zone,
    shippingCost: SHIPPING_TARIFFS.regiones.shippingCost,
    estimatedDays: SHIPPING_TARIFFS.regiones.estimatedDays
  };
}

/**
 * Crea orden de transporte en Blue Express API o Shipit (carrier bluexpress)
 * @param {object} order
 * @returns {Promise<object>}
 */
async function createBlueExpressShipment(order) {
  try {
    const safeOrder = order && typeof order === 'object' ? order : {};
    const orderId = sanitizeText(safeOrder.orderId || safeOrder.folio || `AR-${Date.now()}`, 45);
    const customerName = sanitizeText(safeOrder.customerName || 'Cliente ALZADO ROJO', 100);
    const customerEmail = sanitizeText(safeOrder.customerEmail || OFFICIAL_ORIGIN.email, 120);
    const phone = sanitizeText(safeOrder.phone || OFFICIAL_ORIGIN.phone, 30);
    const address = sanitizeText(safeOrder.address || 'Por coordinar', 180);
    const comuna = sanitizeText(safeOrder.comuna || safeOrder.commune || safeOrder.city || 'Santiago', 60);
    const region = sanitizeText(safeOrder.region || 'Region Metropolitana', 80);
    const productName = sanitizeText(safeOrder.productName || 'Relieve Arquitectonico 3D', 120);
    const quantity = Math.max(1, Math.round(Number(safeOrder.quantity) || 1));
    const amount = Math.round(Number(safeOrder.amount || safeOrder.total || 24990));

    const quote = calculateBlueQuote({
      shippingId: safeOrder.shippingId,
      region,
      comuna,
      city: safeOrder.city,
      address
    });

    const bxApiKey = (process.env.BLUEXPRESS_API_KEY || '').trim();
    const bxClientAccount = (process.env.BLUEXPRESS_CLIENT_ACCOUNT || '').trim();
    const shipitEmail = (process.env.SHIPIT_EMAIL || '').trim();
    const shipitToken = (process.env.SHIPIT_TOKEN || '').trim();

    const hasBlueExpress = Boolean(bxApiKey && bxClientAccount);
    const hasShipit = Boolean(shipitEmail && shipitToken);

    if (!hasBlueExpress && !hasShipit) {
      return {
        ok: false,
        skipped: true,
        reason: 'SHIPPING_API_NOT_CONFIGURED',
        courier: 'Blue Express',
        shippingId: quote.shippingId,
        zone: quote.zone,
        shippingCost: quote.shippingCost,
        estimatedDays: quote.estimatedDays
      };
    }

    const isPickup = quote.shippingId === 'blue_pickup';

    // ---------------------------------------------------------
    // Proveedor 1: API Directa Blue Express Chile
    // ---------------------------------------------------------
    if (hasBlueExpress) {
      const bxEndpoint = (process.env.BLUEXPRESS_API_URL || BLUEXPRESS_DEFAULT_API_URL).trim();
      const bxPayload = {
        clientAccount: bxClientAccount,
        reference: orderId,
        serviceType: isPickup ? 'PICKUP' : 'DOMICILIO',
        origin: {
          name: OFFICIAL_ORIGIN.sender,
          rut: OFFICIAL_ORIGIN.rut,
          address: OFFICIAL_ORIGIN.address,
          commune: OFFICIAL_ORIGIN.commune,
          region: OFFICIAL_ORIGIN.region,
          phone: OFFICIAL_ORIGIN.phone,
          email: OFFICIAL_ORIGIN.email
        },
        destination: {
          name: customerName,
          email: customerEmail,
          phone: phone,
          address: address,
          commune: comuna,
          region: region
        },
        package: {
          description: productName,
          pieces: quantity,
          weightKg: Number((1.5 * quantity).toFixed(2)),
          widthCm: 35,
          lengthCm: 35,
          heightCm: 8 * quantity,
          declaredValue: amount
        }
      };

      const bxRes = await fetch(bxEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'apikey': bxApiKey,
          'x-client-account': bxClientAccount
        },
        body: JSON.stringify(bxPayload),
        signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(7000) : undefined
      });

      const rawText = await bxRes.text();
      let bxData = {};
      try {
        bxData = JSON.parse(rawText);
      } catch (eParse) {
        bxData = { raw: rawText };
      }

      if (!bxRes.ok) {
        const msg = bxData.message || bxData.error || `Blue Express respondio HTTP ${bxRes.status}`;
        console.warn('[ALZADO ROJO BlueExpress] Error en API Blue Express:', msg);
        return {
          ok: false,
          provider: 'bluexpress',
          courier: 'Blue Express',
          error: msg
        };
      }

      const trackingNumber = String(bxData.trackingNumber || bxData.tracking_number || bxData.orderNumber || bxData.ot || '').trim() || null;
      const trackingUrl = bxData.trackingUrl || bxData.tracking_url
        || (trackingNumber ? `https://www.bluex.cl/seguimiento/?tracking=${encodeURIComponent(trackingNumber)}` : null);

      return {
        ok: true,
        provider: 'bluexpress',
        courier: 'Blue Express',
        orderId: orderId,
        shipmentId: bxData.id || bxData.shipmentId || null,
        trackingNumber: trackingNumber,
        trackingUrl: trackingUrl,
        labelUrl: bxData.labelUrl || bxData.label_url || null,
        shippingId: quote.shippingId,
        zone: quote.zone,
        shippingCost: quote.shippingCost,
        currency: 'CLP',
        estimatedDays: quote.estimatedDays
      };
    }

    // ---------------------------------------------------------
    // Proveedor 2: Shipit Chile v4 (carrier: bluexpress)
    // ---------------------------------------------------------
    const shipitEndpoint = (process.env.SHIPIT_API_URL || SHIPIT_DEFAULT_API_URL).trim();
    const shipitPayload = {
      shipment: {
        kind: 0,
        platform: 2,
        reference: orderId,
        items: quantity,
        sizes: {
          width: 35,
          height: 8 * quantity,
          length: 35,
          weight: Number((1.5 * quantity).toFixed(2))
        },
        courier: {
          client: 'bluexpress',
          selected: true,
          payable: false
        },
        destiny: {
          street: address,
          number: '',
          complement: region,
          commune_name: comuna,
          full_name: customerName,
          email: customerEmail,
          phone: phone,
          kind: isPickup ? 'blue_express_pickup' : 'home_delivery'
        },
        insurance: {
          ticket_amount: amount,
          ticket_number: orderId,
          detail: productName
        }
      }
    };

    const shipitRes = await fetch(shipitEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/vnd.shipit.v4',
        'X-Shipit-Email': shipitEmail,
        'X-Shipit-Access-Token': shipitToken
      },
      body: JSON.stringify(shipitPayload),
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(7000) : undefined
    });

    const shipitRaw = await shipitRes.text();
    let shipitData = {};
    try {
      shipitData = JSON.parse(shipitRaw);
    } catch (eParse) {
      shipitData = { raw: shipitRaw };
    }

    if (!shipitRes.ok) {
      const msg = shipitData.message || shipitData.error || `Shipit respondio HTTP ${shipitRes.status}`;
      console.warn('[ALZADO ROJO BlueExpress] Error en API Shipit:', msg);
      return {
        ok: false,
        provider: 'shipit',
        courier: 'Blue Express',
        error: msg
      };
    }

    const trackingNumber = String(shipitData.tracking_number || shipitData.trackingNumber || '').trim() || null;
    const trackingUrl = shipitData.courier_url || shipitData.tracking_url
      || (trackingNumber ? `https://www.bluex.cl/seguimiento/?tracking=${encodeURIComponent(trackingNumber)}` : null);

    return {
      ok: true,
      provider: 'shipit',
      courier: 'Blue Express',
      orderId: orderId,
      shipmentId: shipitData.id || null,
      trackingNumber: trackingNumber,
      trackingUrl: trackingUrl,
      labelUrl: shipitData.label_url || null,
      shippingId: quote.shippingId,
      zone: quote.zone,
      shippingCost: quote.shippingCost,
      currency: 'CLP',
      estimatedDays: quote.estimatedDays
    };
  } catch (err) {
    console.warn('[ALZADO ROJO BlueExpress] Excepcion no bloqueante al generar envio:', err.message);
    return {
      ok: false,
      courier: 'Blue Express',
      error: err.message
    };
  }
}

/**
 * Verifica autorizacion para operaciones POST protegidas/internas
 * @param {object} req
 * @returns {boolean}
 */
function isInternalAuthorized(req) {
  const secret = (
    process.env.INTERNAL_API_SECRET ||
    process.env.SHIPPING_INTERNAL_SECRET ||
    process.env.BLUEXPRESS_INTERNAL_SECRET ||
    ''
  ).trim();

  if (secret) {
    const headerSecret = String(req.headers['x-internal-secret'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerSecret = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    return headerSecret === secret || bearerSecret === secret;
  }

  // Si hay llaves de envio activas en produccion pero no hay secreto configurado, exigir configuracion de secreto
  const hasShippingKeys = Boolean(
    (process.env.BLUEXPRESS_API_KEY && process.env.BLUEXPRESS_CLIENT_ACCOUNT) ||
    (process.env.SHIPIT_EMAIL && process.env.SHIPIT_TOKEN)
  );
  if (hasShippingKeys && process.env.VERCEL_ENV === 'production') {
    return false;
  }

  return true;
}

/**
 * Handler principal del endpoint serverless
 */
async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Internal-Secret');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    let payload = {};
    if (req.method === 'POST') {
      let raw = req.body;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw);
        } catch (e) {
          return res.status(400).json({ ok: false, error: 'JSON malformado en cuerpo de solicitud.' });
        }
      }
      payload = raw || {};
    } else if (req.method === 'GET') {
      payload = req.query || {};
    } else {
      return res.status(405).json({
        ok: false,
        error: 'Metodo no permitido. Se requiere GET o POST.'
      });
    }

    const action = String(payload.action || (req.query && req.query.action) || (req.method === 'POST' ? 'create-shipment' : 'quote'))
      .trim()
      .toLowerCase();

    // ----------------------------------------------------
    // GET / quote / zones / tariffs (Consulta publica de zonas y tarifas vigentes)
    // ----------------------------------------------------
    if (req.method === 'GET' && (action === 'quote' || action === 'tariffs' || action === 'zones')) {
      const shippingId = sanitizeText(payload.shippingId || '', 30);
      const region = sanitizeText(payload.region || '', 80);
      const comuna = sanitizeText(payload.comuna || payload.commune || payload.city || '', 80);
      const address = sanitizeText(payload.address || '', 120);

      const quote = calculateBlueQuote({ shippingId, region, comuna, address });

      return res.status(200).json({
        ok: true,
        action: action,
        courier: 'Blue Express',
        query: [comuna, region, address].filter(Boolean).join(', ') || shippingId || 'Santiago',
        shippingId: quote.shippingId,
        zone: quote.zone,
        shippingCost: quote.shippingCost,
        currency: 'CLP',
        estimatedDays: quote.estimatedDays,
        tariffs: {
          blue_pickup: SHIPPING_TARIFFS.blue_pickup.shippingCost,
          santiago: SHIPPING_TARIFFS.santiago.shippingCost,
          regiones: SHIPPING_TARIFFS.regiones.shippingCost
        },
        zones: Object.values(SHIPPING_TARIFFS)
      });
    }

    // ----------------------------------------------------
    // tracking (Consulta publica de URL oficial de seguimiento)
    // ----------------------------------------------------
    if (action === 'tracking' || action === 'track') {
      const trackingNumber = sanitizeText(payload.trackingNumber || (req.query && req.query.trackingNumber) || '', 60);
      if (!trackingNumber) {
        return res.status(400).json({
          ok: false,
          error: 'Se requiere el parametro trackingNumber.'
        });
      }

      const trackingUrl = `https://www.bluex.cl/seguimiento/?tracking=${encodeURIComponent(trackingNumber)}`;
      return res.status(200).json({
        ok: true,
        action: 'tracking',
        courier: 'Blue Express',
        trackingNumber: trackingNumber,
        trackingUrl: trackingUrl
      });
    }

    // ----------------------------------------------------
    // POST protegido / interno: create-shipment
    // ----------------------------------------------------
    if (req.method !== 'POST') {
      return res.status(405).json({
        ok: false,
        error: 'Se requiere metodo POST para crear ordenes de despacho.'
      });
    }

    if (!isInternalAuthorized(req)) {
      return res.status(401).json({
        ok: false,
        error: 'No autorizado para crear ordenes de transporte.'
      });
    }

    if (action !== 'create-shipment' && action !== 'create') {
      return res.status(400).json({
        ok: false,
        error: `Accion no reconocida: "${action}". Acciones soportadas: quote, tariffs, zones, create-shipment, tracking.`
      });
    }

    const shipmentResult = await createBlueExpressShipment(payload);
    return res.status(200).json(shipmentResult);
  } catch (error) {
    console.error('[ALZADO ROJO BlueExpress] Error critico en endpoint bluexpress:', error);
    return res.status(500).json({
      ok: false,
      error: 'Error interno en integracion Blue Express: ' + error.message
    });
  }
}

module.exports = handler;
module.exports.createBlueExpressShipment = createBlueExpressShipment;
module.exports.calculateBlueQuote = calculateBlueQuote;
module.exports.SHIPPING_TARIFFS = SHIPPING_TARIFFS;
