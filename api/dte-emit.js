/**
 * ALZADO ROJO · AR ARQ SpA
 * Endpoint Serverless Vercel + Modulo Interno: Emision DTE SII (Boleta 39 / Factura 33)
 * Archivo: api/dte-emit.js
 *
 * Proveedores soportados:
 * - Haulmer OpenFactura API v2 (OPENFACTURA_API_KEY + OPENFACTURA_ENV='sandbox'|'prod')
 * - SimpleAPI Chile (SIMPLEAPI_KEY)
 *
 * Reglas de diseno y seguridad:
 * - Cero emojis en mensajes y logs.
 * - Si no hay credenciales configuradas, retorna { ok: false, skipped: true, reason: 'DTE_API_NOT_CONFIGURED' }
 *   sin lanzar errores ni interrumpir el flujo de checkout/webhook.
 * - Validacion estricta de RUT chileno (Modulo 11) y limites de longitud del esquema XML SII.
 */

const EMISOR = {
  rut: '78516116-5',
  razonSocial: 'AR ARQ SpA',
  giro: (process.env.EMISOR_GIRO || 'Servicios de arquitectura, diseno e impresion 3D').trim(),
  acteco: Number(process.env.EMISOR_ACTECO || 711002) || 711002,
  direccion: (process.env.EMISOR_DIRECCION || 'Santiago Centro').trim(),
  comuna: (process.env.EMISOR_COMUNA || 'Santiago').trim(),
  cdgSIISucur: (process.env.EMISOR_SUCURSAL || '').trim()
};

const OPENFACTURA_SANDBOX_URL = 'https://dev-api.haulmer.com/v2/dte/document';
const OPENFACTURA_PROD_URL = 'https://api.haulmer.com/v2/dte/document';
const SIMPLEAPI_DEFAULT_URL = 'https://servicios.simpleapi.cl/api/v1/dte/generar';

/**
 * Sanitiza texto eliminando caracteres de control y aplicando limite de longitud SII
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
 * Normaliza un RUT chileno al formato SII sin puntos y con guion (ej. 78516116-5)
 * @param {string} rut
 * @returns {string}
 */
function cleanRut(rut) {
  if (!rut) return '';
  const raw = String(rut)
    .toUpperCase()
    .replace(/[^0-9K]/g, '');
  if (raw.length < 2) return '';
  const body = raw.slice(0, -1);
  const dv = raw.slice(-1);
  return `${body}-${dv}`;
}

/**
 * Valida un RUT chileno con digito verificador Modulo 11
 * @param {string} rut
 * @returns {boolean}
 */
function isValidChileanRut(rut) {
  const normalized = cleanRut(rut);
  if (!/^\d{7,8}-[0-9K]$/.test(normalized)) return false;

  const [bodyStr, dv] = normalized.split('-');
  let sum = 0;
  let multiplier = 2;

  for (let i = bodyStr.length - 1; i >= 0; i--) {
    sum += Number(bodyStr[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }

  const remainder = 11 - (sum % 11);
  let expectedDv = String(remainder);
  if (remainder === 11) expectedDv = '0';
  if (remainder === 10) expectedDv = 'K';

  return dv === expectedDv;
}

/**
 * Retorna la fecha actual en zona horaria de Chile (YYYY-MM-DD)
 * @returns {string}
 */
function getTodayChileYYYYMMDD() {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return formatter.format(new Date());
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Construye el payload oficial para Haulmer OpenFactura API v2 (/v2/dte/document)
 * @param {object} order
 * @returns {{ ok: boolean, error?: string, tipoDte?: number, docType?: string, payload?: object }}
 */
function buildOpenFacturaPayload(order) {
  const rawDocType = String(order.docType || 'boleta').toLowerCase().trim();
  const docType = rawDocType === 'factura' ? 'factura' : 'boleta';
  const tipoDte = docType === 'factura' ? 33 : 39;

  const mntTotal = Math.round(Number(order.amount || order.total || 0));
  if (!mntTotal || mntTotal <= 0) {
    return { ok: false, error: 'El monto total debe ser mayor a cero para emitir DTE.' };
  }

  // En Chile los precios B2C son IVA incluido (19%). Se asegura cuadratura exacta: Neto + IVA === Total
  const mntNeto = Math.round(mntTotal / 1.19);
  const iva = mntTotal - mntNeto;

  const fechaEmis = getTodayChileYYYYMMDD();
  const orderRef = sanitizeText(order.orderId || order.folio || `AR-${Date.now()}`, 25);
  const qty = Math.max(1, Math.round(Number(order.quantity) || 1));
  const baseProduct = sanitizeText(order.productName || 'Relieve Arquitectonico 3D', 60);
  const sizeLabel = sanitizeText(order.size || '', 20);
  const itemName = sanitizeText(
    `${baseProduct}${sizeLabel ? ` (${sizeLabel})` : ''}${qty > 1 ? ` x${qty}` : ''}`,
    80
  );

  const normalizedInputRut = cleanRut(order.rut || '');
  const hasValidRut = isValidChileanRut(normalizedInputRut);

  if (tipoDte === 33 && !hasValidRut) {
    return {
      ok: false,
      error: 'Se requiere un RUT chileno valido para emitir Factura Electronica (DTE 33).'
    };
  }

  const receptorRut = hasValidRut ? normalizedInputRut : '66666666-6';
  const customerName = sanitizeText(order.customerName || 'Cliente ALZADO ROJO', 100);
  const razonSocial = sanitizeText(order.razonSocial || customerName, 100) || customerName;
  const giroRecep = sanitizeText(order.giro || 'Servicios y Comercio', 40) || 'Servicios y Comercio';
  const dirRecep = sanitizeText(order.address || 'Santiago', 70) || 'Santiago';
  const cmnaRecep = sanitizeText(order.comuna || order.commune || order.city || 'Santiago', 20) || 'Santiago';

  let encabezado;
  let detalle;

  if (tipoDte === 33) {
    // Factura Electronica (DTE 33): montos de Detalle en valores NETOS
    const emisorObj = {
      RUTEmisor: EMISOR.rut,
      RznSoc: EMISOR.razonSocial,
      GiroEmis: sanitizeText(EMISOR.giro, 80),
      Acteco: EMISOR.acteco,
      DirOrigen: sanitizeText(EMISOR.direccion, 60),
      CmnaOrigen: sanitizeText(EMISOR.comuna, 20)
    };
    if (EMISOR.cdgSIISucur) emisorObj.CdgSIISucur = EMISOR.cdgSIISucur;

    encabezado = {
      IdDoc: {
        TipoDTE: 33,
        FchEmis: fechaEmis,
        FmaPago: 1
      },
      Emisor: emisorObj,
      Receptor: {
        RUTRecep: receptorRut,
        RznSocRecep: razonSocial,
        GiroRecep: giroRecep,
        DirRecep: dirRecep,
        CmnaRecep: cmnaRecep
      },
      Totales: {
        MntNeto: mntNeto,
        TasaIVA: 19,
        IVA: iva,
        MntTotal: mntTotal
      }
    };

    detalle = [
      {
        NroLinDet: 1,
        NmbItem: itemName,
        DscItem: sanitizeText(`Orden ${orderRef}`, 200),
        QtyItem: 1,
        PrcItem: mntNeto,
        MontoItem: mntNeto
      }
    ];
  } else {
    // Boleta Electronica (DTE 39): montos de Detalle en valores BRUTOS (IVA incluido)
    const emisorObj = {
      RUTEmisor: EMISOR.rut,
      RznSocEmisor: EMISOR.razonSocial,
      GiroEmisor: sanitizeText(EMISOR.giro, 80),
      DirOrigen: sanitizeText(EMISOR.direccion, 60),
      CmnaOrigen: sanitizeText(EMISOR.comuna, 20)
    };
    if (EMISOR.cdgSIISucur) emisorObj.CdgSIISucur = EMISOR.cdgSIISucur;

    encabezado = {
      IdDoc: {
        TipoDTE: 39,
        FchEmis: fechaEmis,
        IndServicio: 3
      },
      Emisor: emisorObj,
      Receptor: {
        RUTRecep: receptorRut,
        RznSocRecep: customerName,
        DirRecep: dirRecep,
        CmnaRecep: cmnaRecep
      },
      Totales: {
        MntNeto: mntNeto,
        IVA: iva,
        MntTotal: mntTotal
      }
    };

    detalle = [
      {
        NroLinDet: 1,
        NmbItem: itemName,
        DscItem: sanitizeText(`Orden ${orderRef}`, 200),
        QtyItem: 1,
        PrcItem: mntTotal,
        MontoItem: mntTotal
      }
    ];
  }

  return {
    ok: true,
    docType,
    tipoDte,
    payload: {
      response: ['XML', 'PDF', 'TIMBRE', 'LOGO', 'FOLIO', 'RESOLUCION'],
      dte: {
        Encabezado: encabezado,
        Detalle: detalle
      }
    }
  };
}

/**
 * Emite documento tributario electronico (Boleta 39 o Factura 33) usando OpenFactura o SimpleAPI
 * @param {object} order
 * @returns {Promise<object>}
 */
async function emitDteDocument(order) {
  try {
    const safeOrder = order && typeof order === 'object' ? order : {};
    const openFacturaKey = (process.env.OPENFACTURA_API_KEY || '').trim();
    const simpleApiKey = (process.env.SIMPLEAPI_KEY || '').trim();

    if (!openFacturaKey && !simpleApiKey) {
      return {
        ok: false,
        skipped: true,
        reason: 'DTE_API_NOT_CONFIGURED'
      };
    }

    const built = buildOpenFacturaPayload(safeOrder);
    if (!built.ok) {
      return {
        ok: false,
        error: built.error
      };
    }

    // ---------------------------------------------------------
    // Proveedor 1: Haulmer OpenFactura API v2
    // ---------------------------------------------------------
    if (openFacturaKey) {
      const envMode = (process.env.OPENFACTURA_ENV || 'sandbox').toLowerCase().trim();
      const isProd = envMode === 'prod' || envMode === 'production';
      const customUrl = (process.env.OPENFACTURA_API_URL || '').trim();
      const endpoint = customUrl || (isProd ? OPENFACTURA_PROD_URL : OPENFACTURA_SANDBOX_URL);
      const baseOrigin = isProd ? 'https://api.haulmer.com' : 'https://dev-api.haulmer.com';

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'apikey': openFacturaKey
        },
        body: JSON.stringify(built.payload),
        signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(7000) : undefined
      });

      const rawText = await response.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch (eParse) {
        data = { raw: rawText };
      }

      if (!response.ok) {
        const msg = data.message || data.error || data.detail || `OpenFactura respondio HTTP ${response.status}`;
        console.warn('[ALZADO ROJO DTE] Error en OpenFactura:', msg);
        return {
          ok: false,
          provider: 'openfactura',
          docType: built.docType,
          tipoDte: built.tipoDte,
          error: msg
        };
      }

      const folio = data.FOLIO || data.folio || (data.dte && data.dte.folio) || null;
      const token = data.TOKEN || data.token || null;
      const directPdf = (typeof data.pdfUrl === 'string' && data.pdfUrl)
        || (typeof data.pdf_url === 'string' && data.pdf_url)
        || (typeof data.url === 'string' && data.url)
        || (typeof data.PDF === 'string' && data.PDF.startsWith('http') ? data.PDF : null);
      const pdfUrl = directPdf || (token ? `${baseOrigin}/v2/dte/document/${encodeURIComponent(token)}/pdf` : null);

      return {
        ok: true,
        provider: 'openfactura',
        env: isProd ? 'prod' : 'sandbox',
        docType: built.docType,
        tipoDte: built.tipoDte,
        folio: folio,
        pdfUrl: pdfUrl,
        token: token
      };
    }

    // ---------------------------------------------------------
    // Proveedor 2: SimpleAPI Chile
    // ---------------------------------------------------------
    const simpleUrl = (process.env.SIMPLEAPI_URL || SIMPLEAPI_DEFAULT_URL).trim();
    const simpleResponse = await fetch(simpleUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${simpleApiKey}`,
        'apikey': simpleApiKey
      },
      body: JSON.stringify({
        TipoDTE: built.tipoDte,
        Encabezado: built.payload.dte.Encabezado,
        Detalle: built.payload.dte.Detalle
      }),
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(7000) : undefined
    });

    const simpleRaw = await simpleResponse.text();
    let simpleData = {};
    try {
      simpleData = JSON.parse(simpleRaw);
    } catch (eParse) {
      simpleData = { raw: simpleRaw };
    }

    if (!simpleResponse.ok) {
      const msg = simpleData.message || simpleData.error || `SimpleAPI respondio HTTP ${simpleResponse.status}`;
      console.warn('[ALZADO ROJO DTE] Error en SimpleAPI:', msg);
      return {
        ok: false,
        provider: 'simpleapi',
        docType: built.docType,
        tipoDte: built.tipoDte,
        error: msg
      };
    }

    return {
      ok: true,
      provider: 'simpleapi',
      docType: built.docType,
      tipoDte: built.tipoDte,
      folio: simpleData.folio || simpleData.FOLIO || null,
      pdfUrl: simpleData.pdfUrl || simpleData.pdf_url || simpleData.urlPdf || null,
      token: simpleData.token || simpleData.trackId || null
    };
  } catch (err) {
    console.warn('[ALZADO ROJO DTE] Excepcion no bloqueante al emitir documento:', err.message);
    return {
      ok: false,
      error: err.message
    };
  }
}

/**
 * Verifica autorizacion interna cuando INTERNAL_API_SECRET esta configurado
 * @param {object} req
 * @returns {boolean}
 */
function isInternalAuthorized(req) {
  const secret = (process.env.INTERNAL_API_SECRET || process.env.DTE_INTERNAL_SECRET || '').trim();
  if (!secret) return true;

  const headerSecret = String(req.headers['x-internal-secret'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerSecret = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

  return headerSecret === secret || bearerSecret === secret;
}

/**
 * Handler Serverless Vercel para emision manual o interna de DTE
 */
async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Internal-Secret');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      error: 'Metodo no permitido. Se requiere POST.'
    });
  }

  if (!isInternalAuthorized(req)) {
    return res.status(401).json({
      ok: false,
      error: 'No autorizado para emitir documentos tributarios.'
    });
  }

  try {
    let payload = req.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (eParse) {
        return res.status(400).json({
          ok: false,
          error: 'Cuerpo JSON invalido.'
        });
      }
    }
    payload = payload || {};

    const result = await emitDteDocument(payload);
    if (!result.ok && !result.skipped && result.error && result.error.includes('monto total')) {
      return res.status(400).json(result);
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error('[ALZADO ROJO DTE] Error critico en endpoint dte-emit:', error);
    return res.status(500).json({
      ok: false,
      error: 'Error interno al procesar emision DTE: ' + error.message
    });
  }
}

module.exports = handler;
module.exports.emitDteDocument = emitDteDocument;
module.exports.buildOpenFacturaPayload = buildOpenFacturaPayload;
module.exports.isValidChileanRut = isValidChileanRut;
module.exports.cleanRut = cleanRut;
