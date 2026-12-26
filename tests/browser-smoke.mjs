import { chromium } from 'playwright';

const baseURL = 'http://127.0.0.1:4173';
const browser = await chromium.launch({ headless: true });
const failures = [];

async function checkPage(path, checks) {
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const pageErrors = [];
  const appRequests = [];
  const supabaseResponses = [];

  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => {
    if (response.url().includes('baahpqngdxapttwbdvwt.supabase.co')) {
      supabaseResponses.push({ url: response.url(), status: response.status() });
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
    if (path === 'index.html' && !(await page.locator('.mobile-bottom-nav a[data-bottom-nav="admin"][href="admin.html"]').isVisible())) {
      throw new Error('Mobile bottom navigation has no working Admin login link');
    }
    if (path !== 'status.html' && !(await mobileEntry.isVisible())) {
      throw new Error('Owner/login entry is not visible at the mobile viewport');
    }

    if (pageErrors.length) {
      throw new Error(`Uncaught browser errors: ${pageErrors.join(' | ')}`);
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
});

await checkPage('admin.html', async (page, appRequests) => {
  await page.locator('#owner-panel').waitFor({ state: 'visible', timeout: 10000 });
  if (!(await page.locator('#admin-menu-toggle').isHidden())) throw new Error('Quick menu is visible without an owner session');
  if (!(await page.locator('#upload-area').isHidden())) throw new Error('Dashboard content is visible without an owner session');
  if (appRequests.some(url => /admin-orders|admin-order-detail|admin-tracking-recovery|admin-order-archive/.test(url))) {
    throw new Error('An owner-only Edge Function was called without an owner session');
  }
  if (!(await page.locator('#admin-menu-backdrop').count())) throw new Error('Admin menu backdrop is missing');
  if (!(await page.locator('.admin-menu-close').count())) throw new Error('Admin menu has no close control');
  const menuToggle = page.locator('#admin-menu-toggle');
  await menuToggle.evaluate(el => { el.hidden = false; });
  await menuToggle.click();
  if (!(await page.locator('#admin-navigation').evaluate(el => el.classList.contains('is-open')))) throw new Error('Admin quick menu did not open');
  if (await page.locator('#admin-menu-backdrop').isHidden()) throw new Error('Admin menu backdrop did not appear');
  await page.locator('.admin-menu-close').click();
  if (!(await page.locator('#admin-menu-backdrop').isHidden())) throw new Error('Admin menu did not close');
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileMenuLayout = await page.locator('#admin-navigation').evaluate(el => {
    const style = getComputedStyle(el);
    return style.bottom !== 'auto' && style.left === '0px' && style.width === '390px';
  });
  if (!mobileMenuLayout) throw new Error('Admin mobile menu is not configured as a full-width bottom sheet');
  for (const section of ['flower-admin','flower-upload-admin','flower-image-manager','wrapping-admin','wrapping-image-admin','shipping-admin','discount-admin','order-admin','tracking-recovery-admin','order-archive-admin']) {
    if (!(await page.locator(`#${section}`).count())) throw new Error(`Missing dashboard section: ${section}`);
  }
  if (!(await page.locator('button[onclick*="production-planner.html"]').count())) throw new Error('Admin page has no Production Planner navigation action');
});

await checkPage('production-planner.html', async page => {
  await page.locator('#owner-panel').waitFor({ state: 'visible', timeout: 10000 });
  if (!(await page.locator('#pp-finished-stock-list').count())) throw new Error('Finished-goods stock list is missing');
  const stockCardStyles = await page.locator('style').allTextContents();
  if (!stockCardStyles.join('\\n').includes('MOBILE FINISHED-GOODS CARD LAYOUT')) throw new Error('Finished-goods mobile card layout styles are missing');
  if (!(await page.locator('#planner-app').isHidden())) throw new Error('Planner content is visible without an owner session');
  if (!(await page.locator('button[onclick*="admin.html"]').count())) throw new Error('Planner has no Admin Dashboard navigation button');
  if (!(await page.locator('button[onclick*="index.html"]').count())) throw new Error('Planner has no storefront navigation button');
});

await checkPage('status.html', async page => {
  if (!(await page.locator('#trackingForm').count())) throw new Error('Customer tracking form is missing');
  if (!(await page.locator('#trackingPhone').count())) throw new Error('Tracking phone field is missing');
  if (!(await page.locator('#trackingToken').count())) throw new Error('Tracking token field is missing');
});

await browser.close();

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('All unauthenticated browser smoke tests passed.');
