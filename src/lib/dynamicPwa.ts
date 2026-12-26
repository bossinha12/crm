import { Company } from '../types';

/**
 * Dynamically updates the browser favicon, apple-touch-icon, page title,
 * and Web App Manifest URL to point to the real HTTPS /api/manifest endpoint
 * with an isolated subpath `id`, `start_url`, and `scope` (`/app/<empresa>/<view>/`).
 *
 * Android Chrome deduplicates installed WebAPKs by path scope — giving each
 * store its own `/app/<slug>/<view>/` scope ensures installing Store B NEVER
 * says "Esse app já está instalado" or overwrites Store A.
 */
export function updateDynamicManifestAndIcons(company: Company | null, viewOverride?: string) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const pathMatch = window.location.pathname.match(/^\/app\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9_-]+))?\/?$/);
  const params = new URLSearchParams(window.location.search);
  const rawUrlCompany =
    (pathMatch && pathMatch[1]) ||
    params.get('empresa') ||
    params.get('company') ||
    params.get('e') ||
    params.get('c') ||
    params.get('slug') ||
    '';

  const slugSource =
    rawUrlCompany.trim() ||
    company?.slug?.trim() ||
    (company?.id && company.id !== 'atendepro_default' ? company.id.replace(/^company_/, '') : '');
  const normalizedSlug = slugSource.toLowerCase().replace(/[^a-z0-9_-]/g, '');

  const rawView = (
    viewOverride ||
    (pathMatch && pathMatch[2]) ||
    params.get('view') ||
    params.get('role') ||
    params.get('tipo') ||
    ''
  )
    .trim()
    .toLowerCase();

  const normalizedView =
    rawView === 'vendedor' || rawView === 'seller' || rawView === 'login'
      ? 'vendedor'
      : rawView === 'gerente' || rawView === 'dono' || rawView === 'owner' || rawView === 'admin'
      ? 'gerente'
      : rawView === 'portal'
      ? 'portal'
      : rawView === 'superadmin'
      ? 'superadmin'
      : rawView === 'client'
      ? 'client'
      : normalizedSlug
      ? 'client'
      : '';

  const companyName =
    company?.name?.trim() ||
    (normalizedSlug
      ? normalizedSlug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())
      : 'AtendePro');
  const rawLogo = company?.logoUrl?.trim() || '';
  const primaryColor = company?.primaryColor || '#4f46e5';

  // Fallback SVG icon with company initial if company has no custom logo
  const initial = companyName.charAt(0).toUpperCase() || 'A';
  const defaultSvgDataUrl = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="40" fill="%234f46e5"/><text x="50%25" y="58%25" dominant-baseline="middle" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="900" font-size="96" fill="%23ffffff">${initial}</text></svg>`;
  const isValidRemoteLogo =
    (rawLogo.startsWith('https://') || rawLogo.startsWith('http://')) &&
    !rawLogo.includes('8CdttXNK');
  const activeIconUrl = isValidRemoteLogo ? rawLogo : defaultSvgDataUrl;

  // 1. Update Document Title
  document.title = `${companyName} • Atendimento & Vendas`;

  // 2. Update Apple Web App Title (iOS Safari Home Screen name)
  let appleTitle = document.querySelector("meta[name='apple-mobile-web-app-title']") as HTMLMetaElement;
  if (!appleTitle) {
    appleTitle = document.createElement('meta');
    appleTitle.name = 'apple-mobile-web-app-title';
    document.head.appendChild(appleTitle);
  }
  appleTitle.content = companyName.length > 16 ? companyName.slice(0, 16) : companyName;

  // 3. Update Favicon (<link rel="icon">)
  let favicon = document.querySelector("link[rel~='icon']") as HTMLLinkElement;
  if (!favicon) {
    favicon = document.createElement('link');
    favicon.rel = 'icon';
    document.head.appendChild(favicon);
  }
  favicon.href = activeIconUrl;

  // 4. Update Apple Touch Icon (<link rel="apple-touch-icon">)
  let appleTouch = document.querySelector("link[rel='apple-touch-icon']") as HTMLLinkElement;
  if (!appleTouch) {
    appleTouch = document.createElement('link');
    appleTouch.rel = 'apple-touch-icon';
    document.head.appendChild(appleTouch);
  }
  appleTouch.href = activeIconUrl;

  // 5. Update Meta Theme Color
  let themeColorMeta = document.querySelector("meta[name='theme-color']") as HTMLMetaElement;
  if (themeColorMeta) {
    themeColorMeta.content = primaryColor;
  }

  // 6. Keep browser URL aligned to /app/<empresa>/<view>/ so it matches manifest scope
  if (normalizedSlug && normalizedView && normalizedView !== 'superadmin' && rawView !== 'master_login') {
    const targetPath = `/app/${normalizedSlug}/${normalizedView}/`;
    if (window.location.pathname !== targetPath) {
      const nextParams = new URLSearchParams(window.location.search);
      nextParams.delete('empresa');
      nextParams.delete('company');
      nextParams.delete('e');
      nextParams.delete('c');
      nextParams.delete('slug');
      nextParams.delete('view');
      nextParams.delete('role');
      nextParams.delete('tipo');
      const qs = nextParams.toString() ? `?${nextParams.toString()}` : '';
      window.history.replaceState({}, '', `${targetPath}${qs}${window.location.hash}`);
    }
  }

  // 7. Point <link rel="manifest"> to a real HTTPS same-origin URL unique to this company & view
  try {
    const manifestParams = new URLSearchParams();
    if (normalizedSlug) manifestParams.set('empresa', normalizedSlug);
    if (normalizedView) manifestParams.set('view', normalizedView);
    if (company?.name?.trim()) manifestParams.set('name', company.name.trim());
    if (/^#[0-9a-fA-F]{6}$/.test(primaryColor)) manifestParams.set('color', primaryColor);
    if (isValidRemoteLogo) manifestParams.set('logo', rawLogo);

    const manifestUrl = manifestParams.toString()
      ? `/api/manifest?${manifestParams.toString()}`
      : '/manifest.json';

    let manifestLink = document.querySelector("link[rel='manifest']") as HTMLLinkElement;
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
    }
    if (manifestLink.getAttribute('href') !== manifestUrl) {
      manifestLink.setAttribute('href', manifestUrl);
    }
  } catch (err) {
    console.warn("Aviso ao atualizar PWA Manifest dinâmico:", err);
  }
}
