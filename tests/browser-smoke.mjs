import { chromium } from 'playwright';

const baseURL = 'http://127.0.0.1:4173';
const browser = await chromium.launch({ headless: true });
const failures = [];

async function checkPage(path, checks) {
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const pageErrors = [];
  const appRequests = [];
  const supabaseResponses = [];
  const scriptResponses = [];
  const runtimeErrorEvents = [];

  await page.addInitScript(() => {
    window.__smokeRuntimeErrors = [];
    window.addEventListener('error', event => {
      window.__smokeRuntimeErrors.push({
        message: event.message,
        filename: event.filename,
        line: event.lineno,
        column: event.colno
      });
    });
  });
  page.on('pageerror', error => pageErrors.push(error.stack || error.message));
  page.on('console', message => {
    if (message.type() === 'error') {
      pageErrors.push(`${message.text()} @ ${JSON.stringify(message.location())}`);
    }
  });
  page.on('response', async response => {
    if (response.url().includes('baahpqngdxapttwbdvwt.supabase.co')) {
      supabaseResponses.push({ url: response.url(), status: response.status() });
    }
    if (response.request().resourceType() === 'script') {
      const headers = response.headers();
      let preview = '';
      try {
        const body = await response.text();
        preview = body.slice(0, 160).replace(/\\s+/g, ' ');
      } catch {}
      scriptResponses.push({
        url: response.url(),
        status: response.status(),
        contentType: headers['content-type'] || '',
        preview
      });
    }
  });
  page.on('request', request => {
    if (request.url().includes('/functions/v1/')) {
      appRequests.push(request.url());
    }
  });

  try {
    const response = await page.goto(`${baseURL}/${path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (!response || !response.ok()) {
      throw new Error(`HTTP response was ${response?.status() ?? 'missing'}`);
    }

    await page.waitForTimeout(3500);
    await checks(page, appRequests, supabaseResponses);

    // Verify the same entry state remains usable at a common mobile viewport.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const mobileEntry = path === 'index.html'
      ? page.locator('.owner-login-icon')
      : page.locator('#owner-panel');
    if (path === 'index.html' && !(await page.locator('.owner-login-icon[href="admin.html"]').isVisible())) {
      throw new Error('Owner login entry is not visible on mobile');
    }
    if (path !== 'status.html' && !(await mobileEntry.isVisible())) {
      throw new Error('Owner/login entry is not visible at the mobile viewport');
    }

    const runtimeErrors = await page.evaluate(() => window.__smokeRuntimeErrors || []);
    runtimeErrorEvents.push(...runtimeErrors);
    if (pageErrors.length || runtimeErrors.length) {
      throw new Error(`Uncaught browser errors: ${pageErrors.join(' | ')}; runtime locations: ${JSON.stringify(runtimeErrors)}; script responses: ${JSON.stringify(scriptResponses)}`);
    }

    console.log(`PASS ${path}`);
  } catch (error) {
    failures.push(`FAIL ${path}: ${error.message}`);
    console.error(`FAIL ${path}: ${error.message}`);
  } finally {
    await page.close();
  }
}

await checkPage('index.html', async (page, appRequests, supabaseResponses) => {
  await page.locator('.owner-login-icon').waitFor({ state: 'visible', timeout: 10000 });
  if (await page.locator('#owner-panel').count()) throw new Error('Storefront should not show the owner login form');
  if (!(await page.locator('#flower-page').count())) throw new Error('Storefront flower section is missing');
  if (!(await page.locator('#flowerGallery').count())) throw new Error('Flower gallery mount is missing');
  if (!(await page.locator('#wrappingGallery').count())) throw new Error('Wrapping gallery mount is missing');

  // Confirm that the public storefront actually reaches its live Supabase data.
  await page.waitForFunction(() => {
    const flowers = document.querySelector('#flowerGallery');
    const wrapping = document.querySelector('#wrappingGallery');
    return flowers && wrapping &&
      !flowers.textContent.includes('กำลังโหลด') &&
      !wrapping.textContent.includes('กำลังโหลด');
  }, null, { timeout: 15000 });

  const requiredBackendPaths = [
    '/rest/v1/flowers',
    '/rest/v1/wrapping_materials',
    '/storage/v1/object/list/flower-images'
  ];
  for (const path of requiredBackendPaths) {
    const response = supabaseResponses.find(item => item.url.includes(path));
    if (!response) throw new Error(`Storefront did not request Supabase endpoint: ${path}`);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Supabase endpoint ${path} returned HTTP ${response.status}`);
    }
  }

  const ownerLoginIcon = page.locator('.owner-login-icon[href="admin.html"]');
  if (!(await ownerLoginIcon.count())) throw new Error('Storefront has no central owner login icon');

  await page.setViewportSize({ width: 1280, height: 900 });
  const desktopShopWidth = await page.locator('main').evaluate(el => el.getBoundingClientRect().width);
  if (desktopShopWidth < 1200) throw new Error('Storefront desktop layout is not using the available width: ' + desktopShopWidth);
  const desktopSwitch = page.locator('#flower-page .shop-page-switch');
  if (!(await desktopSwitch.isVisible())) throw new Error('Desktop category navigation is hidden');
  const desktopButtonTops = await desktopSwitch.locator('button').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().top))
  );
  if (new Set(desktopButtonTops).size !== 1) {
    throw new Error('Desktop category buttons do not fit on one line: ' + desktopButtonTops.join(', '));
  }

  const readyMadeSwitch = page.locator('#flower-page .shop-page-switch button[onclick="showReadyMadePage()"]');
  if (!(await readyMadeSwitch.count())) throw new Error('Storefront has no Ready-made Bouquet page switch');
  await readyMadeSwitch.click();
  if (!(await page.locator('#ready-made-page').isVisible())) throw new Error('Ready-made Bouquet page did not open');
  if (!(await page.locator('#ready-made-product-grid').count())) throw new Error('Ready-made Bouquet catalog grid is missing');
  if (await page.locator('#ready-made-page').getByText('ช่อดอกไม้ที่ร้านออกแบบและจัดสูตรไว้ให้เรียบร้อย สามารถเลือกวัสดุห่อเพิ่มเติมได้', {exact:true}).count()) throw new Error('Redundant bouquet explanatory copy should be removed');
  if (!(await page.locator('#ready-made-selected-panel').count())) throw new Error('Ready-made Bouquet selection panel is missing');
  if (!(await page.locator('#billReadyMadeBouquetItems').count())) throw new Error('Customer order bill has no Ready-made Bouquet area');
  if (!(await page.locator('#readyMadeBouquetTotal').count())) throw new Error('Cart summary has no Ready-made Bouquet subtotal');
  await page.locator('#ready-made-page .shop-page-switch button[onclick="showFlowerPage()"]').click();
  if (!(await page.locator('#flower-page').isVisible())) throw new Error('Flower page did not reopen from Ready-made Bouquet');

  await page.setViewportSize({ width: 390, height: 844 });
  if (await page.locator('#flower-page .shop-page-switch').isVisible()) {
    throw new Error('Desktop category row should be hidden on mobile');
  }
  if (!(await page.locator('.mobile-bottom-nav').isVisible())) {
    throw new Error('Mobile bottom navigation is hidden');
  }
  const readyMadeBottomNav = page.locator('.mobile-bottom-nav [data-bottom-nav="ready-made"]');
  if (!(await readyMadeBottomNav.isVisible())) throw new Error('Mobile bottom navigation has no Ready-made Bouquet item');
  const expectedNavOrder = ['flowers', 'wrapping', 'ready-made', 'handmade', 'cart'];
  const actualNavOrder = await page.locator('.mobile-bottom-nav [data-bottom-nav]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-bottom-nav')));
  if (JSON.stringify(actualNavOrder) !== JSON.stringify(expectedNavOrder)) {
    throw new Error('Mobile bottom navigation order is incorrect: ' + actualNavOrder.join(', '));
  }
  if (await page.locator('.mobile-bottom-nav [data-bottom-nav="tracking"], .mobile-bottom-nav [data-bottom-nav="contact"]').count()) {
    throw new Error('Tracking or Contact should not appear in the mobile bottom navigation');
  }
  await readyMadeBottomNav.click();
  if (!(await page.locator('#ready-made-page').isVisible())) throw new Error('Mobile Ready-made Bouquet navigation did not open its page');
  const readyMadePageNav = page.locator('#ready-made-page .shop-page-switch');
  if (await readyMadePageNav.locator('.shop-switch-button svg').count() !== 4) throw new Error('Ready-made navigation must retain all four category icons');
  await page.locator('.mobile-bottom-nav [data-bottom-nav="handmade"]').click();
  if (!(await page.locator('#handmade-page').isVisible())) throw new Error('Mobile handmade category navigation did not open its page');
  const handmadePageNav = page.locator('#handmade-page .shop-page-switch');
  if (await handmadePageNav.count() !== 1) throw new Error('Handmade page must retain its shared category navigation in the document');
  if (await handmadePageNav.isVisible()) throw new Error('Mobile handmade page should use only the bottom navigation bar');
  if (await page.locator('.mobile-bottom-nav [data-bottom-nav="handmade"]').count() !== 1) throw new Error('Mobile bottom navigation must contain exactly one handmade entry');
  if (await handmadePageNav.locator('.shop-switch-button').count() !== 4) throw new Error('Handmade page must retain all four category navigation buttons');
  if (await handmadePageNav.locator('.shop-switch-button svg').count() !== 4) throw new Error('Every category navigation button must have its own icon');
  if (!(await page.locator('#handmadeMainImage').isVisible())) throw new Error('Handmade center panel is missing the brand-logo placeholder');
  const themeToggle = page.locator('#themeToggle');
  if (!(await themeToggle.isVisible())) throw new Error('Storefront theme toggle is missing');
  await themeToggle.click();
  if (await page.locator('body').getAttribute('data-store-theme') !== 'dark') throw new Error('Theme toggle did not switch to dark mode');
  const backgroundImage = await page.locator('body').evaluate(el => getComputedStyle(el).backgroundImage);
  if (!backgroundImage.includes('a_clean_minimalist_seamless_pattern_wallpaper_an.png')) throw new Error('Dark theme must preserve the patterned storefront background');
  const darkPanel = await page.locator('#handmade-page .gallery-panel').evaluate(el => ({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
  if (darkPanel.background !== 'rgb(255, 255, 255)') throw new Error('Dark theme should keep content panels white');
  const darkNote = await page.locator('#handmade-page .handmade-category-panel > .note').first().evaluate(el => getComputedStyle(el).color);
  if (darkNote !== 'rgb(85, 72, 63)') throw new Error('Dark theme supporting text contrast is too low: ' + darkNote);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.header-tracking-link')).color === 'rgb(255, 255, 255)');
  const trackingLink = await page.locator('.header-tracking-link').evaluate(el => ({color:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor}));
  if (trackingLink.color !== 'rgb(255, 255, 255)' || trackingLink.background === 'rgba(0, 0, 0, 0)') throw new Error('Tracking order button contrast failed: ' + JSON.stringify(trackingLink));
  const promiseTextColor = await page.locator('.ready-made-promise').evaluate(el => getComputedStyle(el).color);
  if (promiseTextColor === 'rgb(201, 190, 179)' || promiseTextColor === 'rgb(255, 255, 255)') throw new Error('Ready-made promise text must remain readable against its frame');
  await themeToggle.click();
  if (await page.locator('body').getAttribute('data-store-theme') !== 'light') throw new Error('Theme toggle did not switch back to light mode');
  const handmadeFilters = page.locator('#handmade-page [data-handmade-filter]');
  if (await handmadeFilters.count() !== 3) throw new Error('Combined handmade category must expose exactly three filters');
  if (await page.locator('#handmade-page .handmade-section-divider').count()) throw new Error('Redundant handmade section headings should be removed');
  await page.locator('#handmade-page [data-handmade-filter="sets"]').click();
  if (await page.locator('#handmade-page [data-handmade-filter="sets"]').getAttribute('aria-pressed') !== 'true') throw new Error('Paired-set filter did not become active');
  if (!(await page.locator('#craftedProductsGrid').getAttribute('hidden') !== null)) throw new Error('Paired-set filter should hide separately sold products');
  await page.locator('#handmade-page [data-handmade-filter="crafted"]').click();
  if (await page.locator('#handmade-page [data-handmade-filter="crafted"]').getAttribute('aria-pressed') !== 'true') throw new Error('Separately sold products filter did not become active');
  if (!(await page.locator('#productSetsGrid').getAttribute('hidden') !== null)) throw new Error('Separately sold products filter should hide paired sets');
  await page.locator('#handmade-page [data-handmade-filter="all"]').click();
  if (await page.locator('#handmade-page [data-handmade-filter="all"]').getAttribute('aria-pressed') !== 'true') throw new Error('All-products filter did not become active');
});

await checkPage('admin.html', async (page, appRequests) => {
  await page.locator('#owner-panel').waitFor({ state: 'visible', timeout: 10000 });
  const adminPanelTheme = await page.locator('#owner-panel').evaluate(el => ({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
  if (adminPanelTheme.background !== 'rgb(255, 255, 255)' || adminPanelTheme.color !== 'rgb(58, 42, 34)') throw new Error('Admin light login panel contrast failed: ' + JSON.stringify(adminPanelTheme));
  const adminHeaderTheme = await page.locator('.admin-page-header').evaluate(el => getComputedStyle(el).backgroundColor);
  if (adminHeaderTheme !== 'rgba(247, 244, 239, 0.97)') throw new Error('Admin light frame color is missing: ' + adminHeaderTheme);
  const adminDesktopWidth = await page.locator('.admin-page-header').evaluate(el => el.getBoundingClientRect().width);
  if (adminDesktopWidth < 1300) throw new Error('Admin header is not full width on desktop: ' + adminDesktopWidth);
  if (!(await page.locator('#admin-menu-toggle').isHidden())) throw new Error('Quick menu is visible without an owner session');
  if (!(await page.locator('#upload-area').isHidden())) throw new Error('Dashboard content is visible without an owner session');
  if (appRequests.some(url => /admin-orders|admin-order-detail|admin-tracking-recovery|admin-order-archive/.test(url))) {
    throw new Error('An owner-only Edge Function was called without an owner session');
  }
  for (const section of ['flower-admin','flower-upload-admin','flower-image-manager','wrapping-admin','wrapping-image-admin','ready-made-admin','shipping-admin','discount-admin','order-admin','tracking-recovery-admin','order-archive-admin']) {
    if (!(await page.locator(`#${section}`).count())) throw new Error(`Missing dashboard section: ${section}`);
  }
  if (!(await page.locator('button[onclick*="production-planner.html"]').count())) throw new Error('Admin page has no Production Planner navigation action');
  if (!(await page.locator('#admin-navigation [data-admin-section="ready-made-admin"]').count())) throw new Error('Admin quick menu has no Ready-made Bouquet section');
  for (const field of ['ready-made-name','ready-made-slug','ready-made-price','ready-made-recipe-rows','ready-made-assembly-minutes','ready-made-image-file']) {
    if (!(await page.locator('#' + field).count())) throw new Error('Ready-made Bouquet admin form is missing: ' + field);
  }
});

await checkPage('production-planner.html', async page => {
  await page.locator('#owner-panel').waitFor({ state: 'visible', timeout: 10000 });
  const plannerPanelTheme = await page.locator('#owner-panel').evaluate(el => ({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
  if (plannerPanelTheme.background !== 'rgb(255, 255, 255)' || plannerPanelTheme.color !== 'rgb(58, 42, 34)') throw new Error('Production Planner light login panel contrast failed: ' + JSON.stringify(plannerPanelTheme));
  const plannerDesktopWidth = await page.locator('main').evaluate(el => el.getBoundingClientRect().width);
  if (plannerDesktopWidth < 1200) throw new Error('Production Planner is not using the available desktop width: ' + plannerDesktopWidth);
  if (!(await page.locator('#planner-app').isHidden())) throw new Error('Planner content is visible without an owner session');
  if (await page.locator('#pp-daily-missions').count() !== 1) throw new Error('Production Planner daily mission checklist is missing');
  for (const widget of ['pp-widget-replacement','pp-widget-alerts','pp-widget-stock-decisions','pp-widget-due-date','pp-widget-today','pp-widget-week','pp-widget-month','pp-widget-active-queue','pp-widget-total-orders']) {
    if (await page.locator('#' + widget).count() !== 1) throw new Error('Production dashboard widget is missing: ' + widget);
  }
  if (!(await page.locator('script[src="production-dashboard.js"]').count())) throw new Error('Production dashboard aggregation logic is not loaded');
  if (await page.evaluate(() => typeof window.RavveeProductionDashboard?.buildDashboard) !== 'function') throw new Error('Production dashboard aggregation builder is unavailable');
  if (!(await page.locator('#pp-monthly-overview-dialog').count())) throw new Error('Monthly workpiece summary dialog is missing');
  if (!(await page.locator('#pp-order-detail-dialog').count())) throw new Error('Order and payment slip detail dialog is missing');
  if (!(await page.locator('#pp-replacement-plans-details').count())) throw new Error('Replacement plan panel is not collapsible');
  if (!(await page.locator('#pp-production-alerts-details').count())) throw new Error('Production alerts panel is not collapsible');
  if (!(await page.locator('#pp-schedule-body').count())) throw new Error('Production schedule container is missing');
  if (!(await page.locator('script').evaluateAll(scripts => scripts.some(script => script.textContent.includes('function ppRenderScheduleView'))))) throw new Error('Date-first collapsible schedule renderer is missing from the page');
  if (await page.locator('#pp-performance-section').count() !== 1) throw new Error('Production performance report is missing');
  if (await page.locator('#pp-performance-days').count() !== 1) throw new Error('Production performance range selector is missing');
  if (await page.locator('button[onclick*="ppExportDailyMissionsCsv"]').count() !== 1) throw new Error('Daily mission CSV export is missing');
  if (await page.locator('button[onclick*="ppExportProductionPerformanceCsv"]').count() !== 1) throw new Error('Production performance CSV export is missing');
  if (!(await page.locator('script[src="production-performance.js"]').count())) throw new Error('Production performance logic is not loaded');
  if (await page.evaluate(() => typeof window.RavveeProductionPerformance?.buildProductionPerformance) !== 'function') throw new Error('Production performance builder is unavailable');
  if (!(await page.locator('script[src="production-missions.js"]').count())) throw new Error('Production mission logic is not loaded');
  if (!(await page.locator('script[src="production-quality.js"]').count())) throw new Error('Production QC history logic is not loaded');
  if (await page.evaluate(() => typeof window.RavveeProductionQuality?.buildQualityHistory) !== 'function') throw new Error('Production QC history builder is unavailable');
  if (!(await page.locator('script[src="production-performance.js"]').count())) throw new Error('Production performance logic is not loaded');
  if (await page.evaluate(() => typeof window.RavveeProductionMissions?.buildDailyMissions) !== 'function') throw new Error('Production mission builder is unavailable');
  if (!(await page.locator('button[onclick*="admin.html"]').count())) throw new Error('Planner has no Admin Dashboard navigation button');
  if (!(await page.locator('button[onclick*="index.html"]').count())) throw new Error('Planner has no storefront navigation button');
});

await checkPage('status.html', async page => {
  const trackingPanelTheme = await page.locator('.status-container').evaluate(el => ({background:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color,width:el.getBoundingClientRect().width}));
  if (trackingPanelTheme.background !== 'rgb(255, 255, 255)' || trackingPanelTheme.color !== 'rgb(51, 42, 37)') throw new Error('Tracking page panel contrast failed: ' + JSON.stringify(trackingPanelTheme));
  if (trackingPanelTheme.width < 1200) throw new Error('Tracking page is not using the available desktop width: ' + trackingPanelTheme.width);
  if (!(await page.locator('#trackingForm').count())) throw new Error('Customer tracking form is missing');
  if (!(await page.locator('#trackingPhone').count())) throw new Error('Tracking phone field is missing');
  if (!(await page.locator('#trackingToken').count())) throw new Error('Tracking token field is missing');
  if (!(await page.locator('#savedBillReadyMadeBouquetItems').count())) throw new Error('Customer tracking bill has no Ready-made Bouquet area');
});

await browser.close();

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('All unauthenticated browser smoke tests passed.');
