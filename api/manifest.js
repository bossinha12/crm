// Vercel Serverless Function: Dynamic per-company PWA Web App Manifest
// Allows installing multiple stores side-by-side on the same phone without one overwriting another.

function sanitizeSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 64);
}

function sanitizeView(raw, hasCompany) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'vendedor' || v === 'seller' || v === 'login') return 'vendedor';
  if (v === 'gerente' || v === 'dono' || v === 'owner' || v === 'admin') return 'gerente';
  if (v === 'portal') return 'portal';
  if (v === 'client') return 'client';
  if (v === 'superadmin') return 'superadmin';
  return hasCompany ? 'client' : '';
}

function formatNameFromSlug(slug) {
  if (!slug) return 'AtendePro';
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (l) => l.toUpperCase())
    .trim();
}

function inferImageMimeType(url) {
  const lower = String(url || '').toLowerCase();
  if (lower.endsWith('.svg') || lower.includes('.svg?')) return 'image/svg+xml';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.includes('.jpg?')) return 'image/jpeg';
  if (lower.endsWith('.webp') || lower.includes('.webp?')) return 'image/webp';
  return 'image/png';
}

export default function handler(req, res) {
  let parsedSearch = new URLSearchParams();
  try {
    parsedSearch = new URL(req.url || '/', 'http://localhost').searchParams;
  } catch (e) {}

  const query = req.query || {};
  const getParam = (key) => {
    const val = query[key];
    if (Array.isArray(val)) return val[0] || '';
    if (val !== undefined && val !== null) return String(val);
    return parsedSearch.get(key) || '';
  };

  const rawEmpresa = getParam('empresa') || getParam('company') || getParam('e') || getParam('c') || getParam('slug');
  const empresa = sanitizeSlug(rawEmpresa);
  const view = sanitizeView(getParam('view') || getParam('role') || getParam('tipo'), Boolean(empresa));

  const rawName = getParam('name').trim().slice(0, 60);
  const companyName = rawName || formatNameFromSlug(empresa);
  const shortName = companyName.length > 12 ? companyName.slice(0, 12).trim() : companyName;

  const rawColor = getParam('color').trim();
  const themeColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '#4f46e5';

  const rawLogo = getParam('logo').trim();
  const isValidLogo =
    (rawLogo.startsWith('https://') || rawLogo.startsWith('http://')) &&
    !rawLogo.includes('8CdttXNK');
  const iconSrc = isValidLogo ? rawLogo : '/icon.svg';
  const iconType = isValidLogo ? inferImageMimeType(rawLogo) : 'image/svg+xml';

  const hasDedicatedPath = Boolean(empresa) && view !== 'superadmin';
  const appPath = hasDedicatedPath
    ? `/app/${empresa}/${view || 'client'}/`
    : '/';

  const viewLabel =
    view === 'vendedor'
      ? 'Atendente'
      : view === 'gerente'
      ? 'Gerência'
      : view === 'superadmin'
      ? 'Super Admin'
      : 'Atendimento';

  const manifest = {
    id: appPath,
    short_name: shortName,
    name: `${companyName} - ${viewLabel}`,
    start_url: appPath,
    scope: appPath,
    display: 'standalone',
    background_color: '#0f172a',
    theme_color: themeColor,
    orientation: 'portrait',
    icons: [
      {
        src: iconSrc,
        sizes: '192x192',
        type: iconType,
        purpose: 'any'
      },
      {
        src: iconSrc,
        sizes: '512x512',
        type: iconType,
        purpose: 'any'
      }
    ]
  };

  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).send(JSON.stringify(manifest, null, 2));
}
