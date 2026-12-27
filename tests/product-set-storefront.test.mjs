import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script, runInNewContext } from "node:vm";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const storefront = read("../index.html");
const admin = read("../admin.html");
const appCore = read("../app-core.js");
const checkout = read("../supabase/functions/create-order/index.ts");
const migration = read("../supabase/migrations/20261227230000_public_crafted_set_catalog.sql");
const galleryMigration = read("../supabase/migrations/20261228010000_product_set_image_gallery.sql");

test("storefront combines paired sets and separately sold products on one filterable page", () => {
  assert.ok(storefront.includes('id="handmade-page"'));
  const handmadeStart = storefront.indexOf('id="handmade-page"');
  const handmadeEnd = storefront.indexOf('<aside class="cart-summary">', handmadeStart);
  const handmadePage = storefront.slice(handmadeStart, handmadeEnd);
  assert.match(handmadePage, /<nav class="shop-page-switch" aria-label="เลือกหมวดสินค้า">/);
  assert.match(handmadePage, /onclick="showFlowerPage\(\)"/);
  assert.match(handmadePage, /onclick="showWrappingPage\(\)"/);
  assert.match(handmadePage, /onclick="showReadyMadePage\(\)"/);
  assert.match(handmadePage, /onclick="showHandmadePage\(\)"/);
  assert.equal((handmadePage.match(/<svg viewBox="0 0 24 24"/g) || []).length, 4);
  assert.match(storefront, /\.handmade-category-filters\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\);gap:6px\}/);
  assert.match(storefront, /\.handmade-filter-button\{[^}]*min-height:36px;[^}]*font-size:12px/s);
  assert.ok(storefront.includes('id="craftedProductsGrid"'));
  assert.ok(storefront.includes('id="productSetsGrid"'));
  assert.ok(storefront.includes('<h2>เซ็ตและสินค้าเพิ่มเติม</h2>'));
  assert.ok(storefront.includes('data-handmade-filter="all"'));
  assert.ok(storefront.includes('data-handmade-filter="sets"'));
  assert.ok(storefront.includes('data-handmade-filter="crafted"'));
  assert.ok(storefront.includes("function showHandmadePage(section = 'all')"));
  assert.ok(storefront.includes("function filterHandmadeCategory(category = 'all')"));
  assert.ok(storefront.includes('data-bottom-nav="handmade"'));
  assert.ok(storefront.includes('<span class="nav-label">เซ็ตและสินค้าเพิ่มเติม</span>'));
  assert.doesNotMatch(storefront, /data-bottom-nav="product-sets"/);
  assert.ok(storefront.includes('grid-template-columns:repeat(5,minmax(0,1fr))'));
  assert.ok(storefront.includes('.shop-page-switch{display:none!important}'));
  assert.match(appCore, /function loadCraftedSetStorefrontCatalog/);
  assert.ok(appCore.includes("rpc('get_public_product_catalog')"));
});

test("public catalog exposes only active customer-safe product fields", () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.get_public_product_catalog/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_public_product_catalog\(\) TO anon,authenticated/);
  assert.match(migration, /'component_flower_count'/);
  assert.match(migration, /production_settings/);
  assert.match(migration, /production_stage_templates/);
  assert.match(migration, /ready_made_bouquet_production_settings/);
  assert.doesNotMatch(migration, /jsonb_build_object\([\s\S]{0,500}'production_stages'/);
  assert.doesNotMatch(migration, /'production_standard_minutes'|'unit_cost'|'assembly_standard_minutes'|'assembly_stage_name'/);
  assert.doesNotMatch(migration, /'component_note'/);
});

test("crafted and Product Set checkout remain disabled until end-to-end approval", () => {
  assert.match(appCore, /CRAFTED_PRODUCT_STORE_CHECKOUT_ENABLED = false/);
  assert.match(appCore, /PRODUCT_SET_STORE_CHECKOUT_ENABLED = false/);
  assert.match(checkout, /CRAFTED_PRODUCT_CHECKOUT_ENABLED = false/);
  assert.match(checkout, /PRODUCT_SET_CHECKOUT_ENABLED = false/);
  assert.match(appCore, /ยังไม่เปิดรับออเดอร์/);
});

test("checkout sends distinct crafted and Product Set arrays with stale-price guards", () => {
  assert.match(storefront, /const crafted_products = cart\.filter\(item => item\.item_type === 'crafted_product'\)/);
  assert.match(storefront, /expected_catalog_version/);
  assert.match(storefront, /const product_sets = cart\.filter\(item => item\.item_type === 'product_set'\)/);
  assert.match(storefront, /expected_component_version/);
  assert.match(storefront, /    crafted_products,/);
  assert.match(storefront, /    product_sets,/);
});

test("discount excludes crafted products and Product Sets, and zero-flower shipping defaults to S", () => {
  assert.match(checkout, /const discountableSubtotal = flowerSubtotal \+ readyMadeBouquetSubtotal \+ wrappingSubtotal/);
  assert.match(checkout, /calculateDiscount\(discountableSubtotal, discount\)/);
  assert.doesNotMatch(checkout, /shipping_box_size_requires_flower_count/);
  assert.ok(checkout.includes("flowerCount <= 3 ? 'S'"));
  assert.match(storefront, /!\['ready_made_bouquet','crafted_product','product_set'\]\.includes\(item\.item_type\)/);
  assert.match(storefront, /craftedProductSum \+ productSetSum/);
});

test("cart and customer bill render crafted products and Product Sets separately", () => {
  assert.match(storefront, /id="craftedProductTotal"/);
  assert.match(storefront, /id="productSetTotal"/);
  assert.match(storefront, /id="billCraftedProductItems"/);
  assert.match(storefront, /id="billProductSetItems"/);
  assert.match(appCore, /const craftedItems = cart\.filter\(item => item\.item_type === 'crafted_product'\)/);
  assert.match(appCore, /const productSetItems = cart\.filter\(item => item\.item_type === 'product_set'\)/);
  assert.match(appCore, /billCraftedProductItems/);
  assert.match(appCore, /billProductSetItems/);
});

test("storefront and shared app scripts parse without JavaScript syntax errors", () => {
  assert.doesNotThrow(() => new Script(appCore));
  const inlineScripts = [...storefront.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(source => source.trim());
  assert.ok(inlineScripts.length > 0);
  for (const source of inlineScripts) {
    assert.doesNotThrow(() => new Script(source));
  }
});

test("shipping ignores crafted products and defaults to S without flowers", () => {
  const calculatorStart = storefront.indexOf("function calculateShippingBoxSize()");
  const calculatorEnd = storefront.indexOf("// ===== UPDATE CART TOTAL =====", calculatorStart);
  assert.ok(calculatorStart >= 0 && calculatorEnd > calculatorStart, "shipping box calculator must exist");
  const calculate = storefront.slice(calculatorStart, calculatorEnd).trim();
  const sizeFor = cart => runInNewContext(`${calculate}; calculateShippingBoxSize()`, { cart });

  assert.equal(sizeFor([]), "S");
  assert.equal(sizeFor([{item_type:"crafted_product",qty:12}]), "S");
  assert.equal(sizeFor([{item_type:"product_set",qty:2,shipping_flower_count:0}]), "S");
  assert.equal(sizeFor([
    {item_type:"crafted_product",qty:20},
    {item_type:"product_set",qty:1,shipping_flower_count:4}
  ]), "M");
  assert.equal(sizeFor([{item_type:"flower",qty:3}]), "S");
  assert.equal(sizeFor([{item_type:"flower",qty:4}]), "M");
  assert.equal(sizeFor([{item_type:"flower",qty:7}]), "L");
  assert.equal(sizeFor([{item_type:"flower",qty:11}]), "XL");
});

test("server shipping maps zero flowers to S and Product Set count includes flowers only", () => {
  assert.ok(checkout.includes("flowerCount <= 3 ? 'S' :"));
  assert.ok(checkout.includes("productSetSnapshots.reduce((sum: number, item: any) => sum + Number(item.component_flower_count || 0), 0)"));
  assert.ok(checkout.includes("const flowerCount = flowerItems.reduce"));
  assert.ok(checkout.includes("+ bouquetSnapshots.reduce"));
  assert.ok(checkout.includes("+ productSetSnapshots.reduce"));
  const flowerCountStart = checkout.indexOf("const flowerCount =");
  const shippingCalculationStart = checkout.indexOf("// คำนวณค่าจัดส่งจากฐานข้อมูล", flowerCountStart);
  assert.ok(flowerCountStart >= 0 && shippingCalculationStart > flowerCountStart);
  assert.doesNotMatch(checkout.slice(flowerCountStart, shippingCalculationStart), /craftedItems/);
});

test('paired set cover and gallery upload flow is wired',()=>{assert.match(admin,/product-set-cover-file/);assert.match(admin,/product-set-gallery-files/);assert.match(appCore,/save_product_set_image_gallery/);assert.match(appCore,/get_product_set_image_galleries/);assert.match(appCore,/productSetUploadImage/);});

test('paired set gallery thumbnails are rendered on storefront cards',()=>{assert.match(appCore,/\$\{galleryHtml\}/);assert.match(appCore,/handmade-set-gallery/);});

test('crafted product cards do not reference the Product Set-only gallery variable',()=>{
  const start=appCore.indexOf('function renderCraftedProductStorefrontCard(product)');
  const end=appCore.indexOf('function renderProductSetStorefrontCard(product)',start);
  assert.ok(start>=0&&end>start);
  assert.doesNotMatch(appCore.slice(start,end),/\$\{galleryHtml\}/);
  assert.match(appCore.slice(end),/const galleryHtml=/);
});

test('Product Set gallery edits protect existing images and enforce the 20-image limit',()=>{
  assert.match(appCore,/productSetGalleryLoadFailed=true/);
  assert.match(appCore,/productSetGalleryLoading\|\|/);
  assert.match(appCore,/productSetPendingGalleryUrls\.length\+galleryFiles\.length>20/);
});

test('Product Set gallery RPC rejects missing sets and malformed or oversized galleries',()=>{
  assert.match(galleryMigration,/p_set_id IS NULL OR NOT EXISTS/);
  assert.match(galleryMigration,/p_image_gallery IS NULL OR jsonb_typeof/);
  assert.match(galleryMigration,/jsonb_array_length\(p_image_gallery\)>20/);
  assert.match(galleryMigration,/product_set_not_found/);
});

test('paired set cards show existing component product images alongside the set cover',()=>{
  const start=appCore.indexOf('function renderProductSetStorefrontCard(product)');
  const end=appCore.indexOf('function renderCraftedSetStorefrontCatalog()',start);
  assert.ok(start>=0&&end>start);
  assert.match(appCore.slice(start,end),/component\.image_url/);
  assert.match(appCore.slice(start,end),/handmade-set-component-image/);
  assert.match(appCore.slice(start,end),/handmade-set-gallery/);
  assert.match(galleryMigration,/product_set_images/);
});

test('crafted and paired-set card renderers execute with real catalog-shaped data',()=>{
  const helperContext={
    escapeStorefrontHtml:value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])),
    safeStorefrontImageUrl:value=>String(value||'fallback.jpg'),
    storefrontMoney:value=>String(value??0)
  };
  const craftedStart=appCore.indexOf('function renderCraftedProductStorefrontCard(product)');
  const setStart=appCore.indexOf('function renderProductSetStorefrontCard(product)');
  const setEnd=appCore.indexOf('function renderCraftedSetStorefrontCatalog()',setStart);
  const craftedSource=appCore.slice(craftedStart,setStart);
  const setSource=appCore.slice(setStart,setEnd);
  const craftedHtml=runInNewContext(craftedSource+"; renderCraftedProductStorefrontCard({id:'c1',name:'งานแฮนด์เมด',retail_price:120})",helperContext);
  const setHtml=runInNewContext(setSource+"; renderProductSetStorefrontCard({id:'s1',name:'เซ็ตช่อคู่',image_url:'cover.jpg',image_gallery:['detail.jpg'],retail_price:900,skill_fee:100,components:[{product_name:'ช่อเจ้าสาว',image_url:'bouquet.jpg',quantity:1},{product_name:'ช่อเข็มกลัด',image_url:'boutonniere.jpg',quantity:1}]})",helperContext);
  assert.ok(craftedHtml.includes('งานแฮนด์เมด'));
  assert.ok(!craftedHtml.includes('undefined'));
  assert.ok(setHtml.includes('src="cover.jpg"'));
  assert.ok(setHtml.includes('src="bouquet.jpg"'));
  assert.ok(setHtml.includes('src="boutonniere.jpg"'));
  assert.ok(setHtml.includes('detail.jpg'));
});
