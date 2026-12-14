import { JWT } from 'google-auth-library';
import { handleRadarRequest } from '../../../lib/radar-core';
import { handleStructuredAiRequest } from '../../../lib/deepseek-structured';
import { applyDailySnapshot } from '../../../lib/radar-snapshot';
import { parseDailyOperational, parseProjection, emptyProjection, patchPayload, formatDate, requiredNumber } from '../../../lib/radar-operational.mjs';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const MANAGEMENT_ID = process.env.MANAGEMENT_SPREADSHEET_ID || '1atj9Gi-2uqsEJB-K3fbivZ8Jn9zoOpeSQRnW6SlnkMY';
let tokenCache = null;

const ALLOWED_ORIGINS = new Set([
  'https://operacionalcredvix.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function getCorsHeaders(request) {
  const origin = request.headers.get('origin');

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

function withCors(request, response) {
  const headers = new Headers(response.headers);

  Object.entries(getCorsHeaders(request)).forEach(
    ([key, value]) => {
      headers.set(key, value);
    },
  );

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function GET(request) {
  const mode = requestMode(request);

  let response;

  if (mode === 'ai' || mode === 'radar-ai') {
    response =
      await handleStructuredAiRequest(request);
  } else if (
    mode &&
    mode !== 'tv' &&
    mode !== 'painel'
  ) {
    response =
      await handleRadarRequest(request);
  } else {
    response =
      await handleVisualPayload(request);
  }

  return withCors(request, response);
}

export async function POST(request) {
  return GET(request);
}

export async function OPTIONS(request) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(request),
  });
}

async function handleVisualPayload(request) {
  try {
    const [dailyValues, projectionResult] = await Promise.all([
      getSheetValues("'DIÁRIA ESTÁTICA'!A1:N123", 'DIÁRIA ESTÁTICA'),
      getSheetValues("'PROJEÇÃO DE META'!A1:G127", 'PROJEÇÃO DE META')
        .then((values) => ({ values, error: null }))
        .catch((error) => {
          console.error('[RADAR_V16_PROJECTION_READ_ERROR]', error);
          return { values: null, error };
        })
    ]);

    const operational = parseDailyOperational(dailyValues);
    let projection = emptyProjection();

    if (projectionResult.values) {
      try {
        projection = parseProjection(projectionResult.values);
      } catch (error) {
        console.error('[RADAR_V16_PROJECTION_PARSE_ERROR]', error);
        projection = emptyProjection(error?.message || String(error));
      }
    } else {
      projection = emptyProjection(projectionResult.error?.message || String(projectionResult.error || 'Falha de leitura.'));
    }

    const payload = patchPayload({}, operational, projection);
    const url = new URL(request.url);
    if (url.searchParams.get('snapshotSource') === '1') {
      const [competenceValues, holidayValues] = await Promise.all([
        getSheetValues("'CONTROLE COMPETÊNCIA'!A1:B9", 'CONTROLE COMPETÊNCIA'),
        getSheetValues("'FERIADOS | GERAL'!A1:A100", 'FERIADOS | GERAL')
      ]);
      const calendar = {
        start: formatDate(competenceValues?.[2]?.[1]),
        end: formatDate(competenceValues?.[3]?.[1]),
        businessDays: requiredNumber(competenceValues?.[6]?.[1], 'CONTROLE COMPETÊNCIA!B7'),
        // B7 representa datas reais; B9 e opcional e representa a regua gerencial.
        calculationDays: competenceValues?.[8]?.[1] === undefined || competenceValues?.[8]?.[1] === null || competenceValues?.[8]?.[1] === ''
          ? requiredNumber(competenceValues?.[6]?.[1], 'CONTROLE COMPETÊNCIA!B7') : requiredNumber(competenceValues[8][1], 'CONTROLE COMPETÊNCIA!B9'),
        holidays: holidayValues.slice(1).map((row) => formatDate(row?.[0])).filter(Boolean)
      };
      return Response.json({ ...payload, calendar }, {
        headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      });
    }
    const staticPayload = await applyDailySnapshot(payload);

    return Response.json(staticPayload, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
    });
  } catch (error) {
    console.error('[RADAR_V16_DATA_ERROR]', error);

    return Response.json({
      ok: false,
      error: 'RADAR_V16_DATA_ERROR',
      message: error?.message || String(error)
    }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}

async function getSheetValues(range, label) {
  const token = await getAccessToken();
  const endpoint = `https://sheets.googleapis.com/v4/spreadsheets/${MANAGEMENT_ID}/values/${encodeURIComponent(range)}?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`;
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store'
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`${label} indisponível: Google Sheets HTTP ${response.status} ${detail}`);
  }

  const json = await response.json();
  return json.values || [];
}

async function getAccessToken() {
  const now = Date.now();
  if (tokenCache && tokenCache.expiresAt - now > 60_000) return tokenCache.token;

  const client = new JWT({
    email: process.env.GOOGLE_CLIENT_EMAIL,
    key: String(process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']
  });
  const auth = await client.authorize();
  tokenCache = {
    token: auth.access_token,
    expiresAt: auth.expiry_date || now + 3_000_000
  };
  return tokenCache.token;
}

function requestMode(request) {
  const url = new URL(request.url);
  return String(url.searchParams.get('mode') || url.searchParams.get('rota') || '').toLowerCase();
}
