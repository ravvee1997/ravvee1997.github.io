import { createReadyMadeRecipeSnapshot, validateReadyMadeRecipe } from '../_shared/ready-made-domain.mjs';
import { withSupabase } from 'npm:@supabase/server@1';

// ==========================================
// CONFIGURATION
// ==========================================

const BUCKET_NAME = 'flower-images';

// Keep these sale paths closed until storefront, bills, archive and Production Planner
// have all passed the end-to-end integration checks.
const CRAFTED_PRODUCT_CHECKOUT_ENABLED = false;
const PRODUCT_SET_CHECKOUT_ENABLED = false;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function fail(message: string, status = 400) {
  return response({
    success: false,
    message,
  }, status);
}

function numberValue(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function normalize(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

function validQuantity(value: unknown): number | null {
  const qty = Number(value);

  if (
    !Number.isInteger(qty) ||
    qty < 1 ||
    qty > 1000
  ) {
    return null;
  }

  return qty;
}

function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundMoney(value: number): number {
  return Math.round(value);
}

function calculateDiscount(
  subtotal: number,
  setting: any
): number {

  if (
    !setting ||
    !setting.is_enabled ||
    subtotal <= 0
  ) {
    return 0;
  }

  const value = numberValue(setting.discount_value);

  if (value <= 0) return 0;

  let discount = 0;

  if (setting.discount_type === 'percentage') {
    discount = subtotal * value / 100;
  } else if (setting.discount_type === 'fixed') {
    discount = value;
  }

  return roundMoney(
    Math.min(subtotal, Math.max(0, discount))
  );
}

// ==========================================
// ADMIN CLIENT
// ==========================================

// ==========================================
// ADDRESS VALIDATION
// ==========================================

function validateAddress(body: any) {

  const required = [
    'recipient_name',
    'recipient_phone',
    'house_number',
    'subdistrict',
    'district',
    'province',
    'postcode',
    'shipping_provider',
  ];

  for (const field of required) {
    if (!clean(body[field])) {
      throw new Error(`กรุณากรอกข้อมูล ${field}`);
    }
  }

  const phone = clean(body.recipient_phone)
    .replace(/\D/g, '');

  if (
    !/^0\d{8,9}$/.test(phone) &&
    !/^66\d{8,9}$/.test(phone)
  ) {
    throw new Error('เบอร์โทรศัพท์ไม่ถูกต้อง');
  }

  if (!/^\d{5}$/.test(clean(body.postcode))) {
    throw new Error('รหัสไปรษณีย์ไม่ถูกต้อง');
  }
}

// ==========================================
// FLOWER VALIDATION
// ==========================================

async function validateFlowers(
  db: any,
  items: any[]
) {

  const result = [];

  for (const item of items) {

    const slug = clean(item.product_slug);
    const sizeName = clean(item.size);
    const color = clean(item.color);
    const qty = validQuantity(item.quantity);

    if (!slug || !sizeName || qty === null) {
      throw new Error('ข้อมูลดอกไม้ไม่ถูกต้อง');
    }

    const { data: flower, error } = await db
      .from('flowers')
      .select('*')
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (error || !flower) {
      throw new Error(`ไม่พบสินค้าดอกไม้ ${slug}`);
    }

    const sizes = Array.isArray(flower.sizes)
      ? flower.sizes
      : [];

    const selectedSize = sizes.find(
      (s: any) => clean(s.name) === sizeName
    );

    if (!selectedSize) {
      throw new Error(`ไม่พบขนาด ${sizeName}`);
    }

    const colors = Array.isArray(flower.colors)
      ? flower.colors
      : [];

    if (!colors.includes(color)) {
      throw new Error('สีดอกไม้ที่เลือกไม่ถูกต้อง');
    }

    const unitPrice = numberValue(selectedSize.price);

    if (unitPrice < 0) {
      throw new Error('ราคาดอกไม้ไม่ถูกต้อง');
    }

    // ค้นหารูปหลักของสีที่เลือก
    const { data: imageRows } = await db
      .from('flower_image_settings')
      .select('image_filename,image_role')
      .eq('flower_slug', slug)
      .eq('color_slug', color.toLowerCase())
      .eq('item_type', 'flower')
      .eq('image_role', 'main')
      .order('display_order', { ascending: true })
      .limit(1);

    let imageUrl = null;

    if (imageRows?.[0]?.image_filename) {
      const { data: imageData } = db.storage
        .from(BUCKET_NAME)
        .getPublicUrl(imageRows[0].image_filename);

      imageUrl = imageData.publicUrl;
    }

    const productName =
      clean(flower.name_th) || clean(flower.name_en);

    result.push({
      item_type: 'flower',
      product_name: productName,
      product_slug: slug,
      image_url: imageUrl,
      size: sizeName,
      color,
      quantity: qty,
      unit: 'ชิ้น',
      unit_price: unitPrice,
      line_total: unitPrice * qty,
      item_details: {
        measurement_type:
          selectedSize.measurement_type || '',
        value: selectedSize.value || '',
        measurement_unit: selectedSize.unit || '',
      },
    });
  }

  return result;
}

// ==========================================
// WRAPPING VALIDATION
// ==========================================

async function validateWrapping(
  db: any,
  items: any[],
  includeServerItemDetails = false
) {

  const result = [];

  for (const item of items) {

    const slug = clean(item.product_slug);
    const color = clean(item.color);
    const qty = validQuantity(item.quantity);

    if (!slug || qty === null) {
      throw new Error('ข้อมูลวัสดุห่อไม่ถูกต้อง');
    }

    const { data: material, error } = await db
      .from('wrapping_materials')
      .select('*')
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (error || !material) {
      throw new Error(`ไม่พบวัสดุห่อ ${slug}`);
    }

    const colors = Array.isArray(material.colors)
      ? material.colors
      : [];

    if (colors.length > 0 && !colors.includes(color)) {
      throw new Error('สีวัสดุห่อที่เลือกไม่ถูกต้อง');
    }

    const unitPrice = numberValue(material.price);

    if (unitPrice < 0) {
      throw new Error('ราคาวัสดุห่อไม่ถูกต้อง');
    }

    // ค้นหารูปหลักของวัสดุและสีที่เลือก
    let imageUrl = material.image_url || null;

    let imageQuery = db
      .from('wrapping_image_settings')
      .select('image_filename')
      .eq('material_id', material.id)
      .eq('image_role', 'main');

    if (color) {
      imageQuery = imageQuery.eq('color', color);
    }

    const { data: imageRows } = await imageQuery
      .order('display_order', { ascending: true })
      .limit(1);

    if (imageRows?.[0]?.image_filename) {
      const { data: imageData } = db.storage
        .from(BUCKET_NAME)
        .getPublicUrl(imageRows[0].image_filename);

      imageUrl = imageData.publicUrl;
    }

    result.push({
      item_type: 'wrapping',
      product_name: clean(material.name),
      product_slug: slug,
      image_url: imageUrl,
      size: '',
      color,
      quantity: qty,
      unit: clean(item.unit) || 'ชิ้น',
      unit_price: unitPrice,
      line_total: unitPrice * qty,
      item_details: {
        material_id: material.id,
        description: material.description || '',
        ...(includeServerItemDetails && item.server_item_details && typeof item.server_item_details === 'object'
          ? item.server_item_details
          : {})
      },
    });
  }

  return result;
}


/* ==========================================
   READY-MADE BOUQUET VALIDATION
   All price and recipe data comes from the database.
   Private cost data is returned only in the server-side snapshot.
========================================== */

async function validateReadyMadeBouquets(db: any, items: any[]) {
  const result: any[] = [];
  const snapshots: any[] = [];
  const wrappingRequests: any[] = [];

  for (const item of items) {
    const slug = clean(item.product_slug);
    const qty = validQuantity(item.quantity);
    if (!slug || qty === null) throw new Error('ข้อมูลช่อสำเร็จรูปไม่ถูกต้อง');

    const { data: bouquet, error: bouquetError } = await db
      .from('ready_made_bouquets')
      .select('id,slug,name,description,image_url,retail_price,recipe_version,is_active')
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (bouquetError || !bouquet) throw new Error(`ไม่พบช่อสำเร็จรูป ${slug}`);

    const expectedPrice = Number(item.expected_unit_price);
    const expectedRecipeVersion = Number(item.expected_recipe_version);
    if (!Number.isFinite(expectedPrice) || expectedPrice !== Number(bouquet.retail_price) ||
        !Number.isSafeInteger(expectedRecipeVersion) ||
        expectedRecipeVersion !== Number(bouquet.recipe_version)) {
      throw new Error(`ราคา/สูตรของช่อ ${clean(bouquet.name)} มีการเปลี่ยนแปลง กรุณาโหลดหน้าใหม่ก่อนยืนยันคำสั่งซื้อ`);
    }

    const { data: recipeRows, error: recipeError } = await db
      .from('ready_made_bouquet_recipe_items')
      .select('id,flower_id,size,color,quantity,unit_cost,display_order,flowers(id,slug,name_th,name_en,is_active,colors,sizes)')
      .eq('bouquet_id', bouquet.id)
      .order('display_order', { ascending: true });

    if (recipeError || !Array.isArray(recipeRows) || recipeRows.length === 0) {
      throw new Error(`ช่อ ${clean(bouquet.name)} ยังไม่มีสูตรดอกไม้ที่สมบูรณ์`);
    }

    // Customer color choices are keyed to recipe rows, never individual flowers.
    // This preserves the shop's intentional grouping: quantity in one row shares one color.
    const requestedColorRows = Array.isArray(item.component_colors) ? item.component_colors : [];
    const requestedColors = new Map<string, string>();
    for (const choice of requestedColorRows) {
      const recipeItemId = clean(choice?.recipe_item_id);
      const selectedColor = clean(choice?.color);
      if (!recipeItemId || !selectedColor || requestedColors.has(recipeItemId)) {
        throw new Error(`ตัวเลือกสีของช่อ ${clean(bouquet.name)} ไม่ถูกต้อง`);
      }
      requestedColors.set(recipeItemId, selectedColor);
    }

    const recipeIds = new Set(recipeRows.map((row: any) => String(row.id)));
    if ([...requestedColors.keys()].some(id => !recipeIds.has(id))) {
      throw new Error(`พบรายการสีที่ไม่ได้อยู่ในสูตรช่อ ${clean(bouquet.name)}`);
    }

    const flowerCatalog = recipeRows.map((row: any) =>
      Array.isArray(row.flowers) ? row.flowers[0] : row.flowers
    ).filter(Boolean);

    const recipeItems = recipeRows.map((row: any) => {
      const flower = Array.isArray(row.flowers) ? row.flowers[0] : row.flowers;
      const originalColor = clean(row.color);
      const selectedColor = requestedColors.get(String(row.id)) || originalColor;
      return {
        recipe_item_id: row.id,
        flower_slug: flower?.slug || '',
        size: row.size,
        original_color: originalColor,
        color: selectedColor,
        quantity: row.quantity,
        unit_cost: row.unit_cost
      };
    });

    const validation = validateReadyMadeRecipe(bouquet, recipeItems, flowerCatalog);
    if (!validation.valid) {
      console.error('READY-MADE RECIPE VALIDATION:', validation.errors);
      throw new Error(`สูตรช่อ ${clean(bouquet.name)} ไม่ถูกต้อง กรุณาให้ร้านตรวจสอบ`);
    }

    const snapshot: any = createReadyMadeRecipeSnapshot(
      bouquet,
      recipeItems,
      flowerCatalog,
      new Date().toISOString(),
      qty
    );

    // Validate per-bouquet wrapping selections against the exact slots and
    // allowed material rows configured by the owner.
    const { data: wrappingSlots, error: wrappingSlotsError } = await db
      .from('ready_made_bouquet_wrapping_slots')
      .select('*')
      .eq('bouquet_id', bouquet.id)
      .order('display_order', { ascending: true });
    if (wrappingSlotsError) throw new Error('โหลดตัวเลือกวัสดุห่อของช่อไม่สำเร็จ');
    const defaultMaterialIds = [...new Set((wrappingSlots || []).map((slot: any) => Number(slot.default_material_id)))];
    const defaultMaterialsResult = defaultMaterialIds.length
      ? await db.from('wrapping_materials').select('id,name').in('id',defaultMaterialIds)
      : {data:[],error:null};
    if (defaultMaterialsResult.error) throw new Error('โหลดชื่อวัสดุห่อต้นฉบับไม่สำเร็จ');

    const requestedWrappingRows = Array.isArray(item.wrapping_choices) ? item.wrapping_choices : [];
    const requestedWrapping = new Map<string, any>();
    for (const choice of requestedWrappingRows) {
      const slotId = clean(choice?.slot_id);
      if (!slotId || requestedWrapping.has(slotId)) {
        throw new Error(`ตัวเลือกวัสดุห่อของช่อ ${clean(bouquet.name)} ไม่ถูกต้อง`);
      }
      requestedWrapping.set(slotId, choice);
    }
    const validSlotIds = new Set((wrappingSlots || []).map((slot: any) => String(slot.id)));
    if ([...requestedWrapping.keys()].some(id => !validSlotIds.has(id)) ||
        requestedWrapping.size !== (wrappingSlots || []).length) {
      throw new Error(`กรุณาเลือกวัสดุห่อให้ครบตามตัวเลือกของช่อ ${clean(bouquet.name)}`);
    }

    const wrappingSnapshot: any[] = [];
    for (const slot of wrappingSlots || []) {
      const choice = requestedWrapping.get(String(slot.id));
      const materialId = Number(choice?.material_id);
      const selectedColor = clean(choice?.color);
      if (!Number.isSafeInteger(materialId) || materialId <= 0) {
        throw new Error(`วัสดุห่อส่วน ${clean(slot.label)} ไม่ถูกต้อง`);
      }
      if (!slot.is_changeable && materialId !== Number(slot.default_material_id)) {
        throw new Error(`วัสดุห่อส่วน ${clean(slot.label)} ไม่อนุญาตให้เปลี่ยน`);
      }

      const { data: allowedChoice, error: allowedChoiceError } = await db
        .from('ready_made_bouquet_wrapping_choices')
        .select('material_id')
        .eq('slot_id', slot.id)
        .eq('material_id', materialId)
        .maybeSingle();
      if (allowedChoiceError || !allowedChoice) {
        throw new Error(`วัสดุที่เลือกไม่อยู่ในตัวเลือกของช่อ ${clean(bouquet.name)}`);
      }

      const { data: material, error: materialError } = await db
        .from('wrapping_materials')
        .select('id,slug,name,price,colors,is_active')
        .eq('id', materialId)
        .eq('is_active', true)
        .maybeSingle();
      if (materialError || !material) {
        throw new Error(`วัสดุห่อ ${clean(slot.label)} ปิดขายแล้ว กรุณาเลือกใหม่`);
      }

      const availableColors = Array.isArray(material.colors) ? material.colors : [];
      if (availableColors.length && !availableColors.includes(selectedColor)) {
        throw new Error(`สีวัสดุห่อส่วน ${clean(slot.label)} ไม่ถูกต้อง`);
      }
      if (!slot.is_changeable && selectedColor !== clean(slot.default_color)) {
        throw new Error(`สีวัสดุห่อส่วน ${clean(slot.label)} ไม่อนุญาตให้เปลี่ยน`);
      }

      const materialPrice = numberValue(material.price);
      const expectedMaterialPrice = Number(choice.expected_unit_price);
      if (!Number.isFinite(expectedMaterialPrice) || expectedMaterialPrice !== materialPrice) {
        throw new Error(`ราคาวัสดุห่อส่วน ${clean(slot.label)} เปลี่ยนแปลง กรุณาโหลดหน้าใหม่ก่อนยืนยันคำสั่งซื้อ`);
      }
      const lineQuantity = Number(slot.quantity) * qty;
      const isMaterialCustomized = materialId !== Number(slot.default_material_id);
      const isColorCustomized = materialId === Number(slot.default_material_id) &&
        selectedColor !== clean(slot.default_color);
      const wrappingDetail = {
        bouquet_slug: slug,
        bouquet_name: clean(bouquet.name),
        bouquet_wrapping_slot_id: slot.id,
        bouquet_wrapping_slot: clean(slot.label)
      };
      wrappingRequests.push({
        product_slug: clean(material.slug),
        color: selectedColor,
        quantity: lineQuantity,
        unit: 'ชิ้น',
        server_item_details: wrappingDetail
      });
      wrappingSnapshot.push({
        slot_id: slot.id,
        slot_key: clean(slot.slot_key),
        label: clean(slot.label),
        default_material_id: Number(slot.default_material_id),
        default_material_name: clean((defaultMaterialsResult.data || []).find((row: any) => Number(row.id) === Number(slot.default_material_id))?.name),
        default_color: clean(slot.default_color),
        material_id: materialId,
        material_slug: clean(material.slug),
        material_name: clean(material.name),
        color: selectedColor,
        quantity_per_bouquet: Number(slot.quantity),
        order_quantity: qty,
        unit_price: materialPrice,
        line_total: materialPrice * lineQuantity,
        is_material_customized: isMaterialCustomized,
        is_color_customized: isColorCustomized
      });
    }
    snapshot.wrapping_components = wrappingSnapshot;

    // Freeze component production times and stage templates at checkout so
    // later recipe/settings edits cannot alter this order's production plan.
    const componentSlugs = [...new Set(recipeItems.map((row: any) => row.flower_slug))];
    const [productionSettingsResult, stageTemplatesResult, assemblySettingsResult] = await Promise.all([
      db.from('production_settings')
        .select('product_slug,size,product_name,standard_minutes,is_active')
        .in('product_slug', componentSlugs)
        .eq('is_active', true),
      db.from('production_stage_templates')
        .select('product_slug,size,stage_name,stage_order,allocation_percent,is_active')
        .in('product_slug', componentSlugs)
        .eq('is_active', true)
        .order('stage_order', { ascending: true }),
      db.from('ready_made_bouquet_production_settings')
        .select('assembly_standard_minutes,assembly_stage_name')
        .eq('bouquet_id', bouquet.id)
        .maybeSingle()
    ]);

    if (productionSettingsResult.error || stageTemplatesResult.error || assemblySettingsResult.error) {
      throw new Error('โหลดการตั้งค่าเวลาผลิตช่อสำเร็จรูปไม่สำเร็จ');
    }

    const assemblySettings = assemblySettingsResult.data;
    if (!assemblySettings || Number(assemblySettings.assembly_standard_minutes) <= 0 || !clean(assemblySettings.assembly_stage_name)) {
      throw new Error(`ช่อ ${clean(bouquet.name)} ยังไม่ได้ตั้งค่าเวลาประกอบ`);
    }

    snapshot.components = snapshot.components.map((component: any) => {
      const setting = (productionSettingsResult.data || []).find((row: any) =>
        row.product_slug === component.flower_slug && row.size === component.size
      );
      const stages = (stageTemplatesResult.data || []).filter((row: any) =>
        row.product_slug === component.flower_slug && row.size === component.size
      );
      const stageTotal = stages.reduce((sum: number, row: any) => sum + Number(row.allocation_percent), 0);

      if (!setting || Number(setting.standard_minutes) <= 0 || !stages.length ||
          stages.some((row: any) => !clean(row.stage_name)) || stageTotal !== 100) {
        throw new Error(`ดอกไม้ ${component.flower_name} ยังตั้งค่าเวลาหรือขั้นตอนผลิตไม่ครบ`);
      }

      return {
        ...component,
        standard_minutes: Number(setting.standard_minutes),
        stages: stages.map((row: any) => ({
          stage_name: clean(row.stage_name),
          stage_order: Number(row.stage_order),
          allocation_percent: Number(row.allocation_percent)
        }))
      };
    });

    snapshot.assembly_standard_minutes = Number(assemblySettings.assembly_standard_minutes);
    snapshot.assembly_stage_name = clean(assemblySettings.assembly_stage_name);

    // Detect an owner edit that happened while checkout was reading the recipe.
    const { data: currentBouquet, error: currentBouquetError } = await db
      .from('ready_made_bouquets')
      .select('recipe_version,retail_price,is_active')
      .eq('id', bouquet.id)
      .maybeSingle();
    if (currentBouquetError || !currentBouquet || !currentBouquet.is_active ||
        Number(currentBouquet.recipe_version) !== Number(bouquet.recipe_version) ||
        Number(currentBouquet.retail_price) !== Number(bouquet.retail_price)) {
      throw new Error('ช่อสำเร็จรูปมีการเปลี่ยนแปลงระหว่างทำรายการ กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง');
    }

    const unitPrice = numberValue(bouquet.retail_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error('ราคาช่อสำเร็จรูปไม่ถูกต้อง');
    }

    result.push({
      item_type: 'ready_made_bouquet',
      product_name: clean(bouquet.name),
      product_slug: slug,
      image_url: bouquet.image_url || null,
      size: 'ช่อสำเร็จรูป',
      color: '',
      quantity: qty,
      unit: 'ช่อ',
      unit_price: unitPrice,
      line_total: unitPrice * qty,
      item_details: {
        description: clean(bouquet.description),
        customization_label: [
          ...(snapshot.components.some((component: any) =>
            String(component.original_color || '') !== String(component.color || '')
          ) ? ['ปรับแต่งสีดอกไม้'] : []),
          ...(wrappingSnapshot.some((component: any) => component.is_material_customized || component.is_color_customized)
            ? ['ปรับแต่งวัสดุห่อ'] : [])
        ].join(' · '),
        components: snapshot.components.map((component: any) => ({
          flower_name: component.flower_name,
          flower_slug: component.flower_slug,
          size: component.size,
          original_color: component.original_color || component.color || '',
          selected_color: component.color || '',
          quantity: Number(component.quantity || 0),
          is_color_customized: String(component.original_color || '') !== String(component.color || '')
        })),
        wrapping_choices: wrappingSnapshot
      }
    });

    snapshots.push({
      bouquet_id: bouquet.id,
      recipe_version: snapshot.recipe_version,
      order_quantity: snapshot.order_quantity,
      retail_price: snapshot.retail_price,
      retail_total: snapshot.retail_total,
      recipe_cost_per_bouquet: snapshot.recipe_cost_per_bouquet,
      recipe_cost_total: snapshot.recipe_cost_total,
      component_flower_count: snapshot.component_flower_count,
      recipe_snapshot: snapshot
    });
  }

  return { items: result, snapshots, wrappingRequests };
}



// ==========================================
// CRAFTED PRODUCT + PRODUCT SET CHECKOUT
// Production data is frozen into private order snapshots at checkout.
// ==========================================

async function getFlowerProductionSnapshot(db: any, flower: any, size: string) {
  const [settingResult, stagesResult] = await Promise.all([
    db.from('production_settings')
      .select('product_slug,size,product_name,standard_minutes,is_active')
      .eq('product_slug',flower.slug).eq('size',size).eq('is_active',true).maybeSingle(),
    db.from('production_stage_templates')
      .select('stage_name,stage_order,allocation_percent,is_active')
      .eq('product_slug',flower.slug).eq('size',size).eq('is_active',true)
      .order('stage_order',{ascending:true})
  ]);
  if (settingResult.error || stagesResult.error) throw new Error('โหลดเวลาผลิตดอกไม้ไม่สำเร็จ');
  const stages=stagesResult.data||[];
  const total=stages.reduce((sum:number,row:any)=>sum+Number(row.allocation_percent||0),0);
  if (!settingResult.data || Number(settingResult.data.standard_minutes)<=0 || !stages.length ||
      stages.some((row:any)=>!clean(row.stage_name)) || total!==100) {
    throw new Error('ดอกไม้ '+clean(flower.name_th||flower.name_en||flower.slug)+' ยังตั้งค่าเวลาหรือขั้นตอนผลิตไม่ครบ');
  }
  return {
    standard_minutes:Number(settingResult.data.standard_minutes),
    stages:stages.map((row:any)=>({
      stage_name:clean(row.stage_name),
      stage_order:Number(row.stage_order),
      allocation_percent:Number(row.allocation_percent)
    }))
  };
}

async function buildNestedBouquetProductionSnapshot(db: any, bouquet: any) {
  const {data:recipeRows,error:recipeError}=await db
    .from('ready_made_bouquet_recipe_items')
    .select('id,flower_id,size,color,quantity,unit_cost,display_order,flowers(id,slug,name_th,name_en,is_active,colors,sizes)')
    .eq('bouquet_id',bouquet.id)
    .order('display_order',{ascending:true});
  if(recipeError||!Array.isArray(recipeRows)||!recipeRows.length) {
    throw new Error('ช่อสำเร็จรูป '+clean(bouquet.name)+' ยังไม่มีสูตรที่สมบูรณ์');
  }
  const flowerCatalog=recipeRows.map((row:any)=>Array.isArray(row.flowers)?row.flowers[0]:row.flowers).filter(Boolean);
  const recipeItems=recipeRows.map((row:any)=>{
    const flower=Array.isArray(row.flowers)?row.flowers[0]:row.flowers;
    if(!flower||flower.is_active!==true) throw new Error('ดอกไม้ในสูตรช่อ '+clean(bouquet.name)+' ปิดขายแล้ว');
    return {
      recipe_item_id:row.id,flower_slug:flower.slug,size:row.size,
      original_color:clean(row.color),color:clean(row.color),
      quantity:Number(row.quantity),unit_cost:Number(row.unit_cost)
    };
  });
  const validation=validateReadyMadeRecipe(bouquet,recipeItems,flowerCatalog);
  if(!validation.valid) throw new Error('สูตรช่อ '+clean(bouquet.name)+' ไม่ถูกต้อง');
  const snapshot:any=createReadyMadeRecipeSnapshot(bouquet,recipeItems,flowerCatalog,new Date().toISOString(),1);

  snapshot.components=await Promise.all(snapshot.components.map(async(component:any)=>{
    const flower=flowerCatalog.find((row:any)=>row.slug===component.flower_slug);
    const production=await getFlowerProductionSnapshot(db,flower,component.size);
    return {...component,...production};
  }));
  const {data:assembly,error:assemblyError}=await db
    .from('ready_made_bouquet_production_settings')
    .select('assembly_standard_minutes,assembly_stage_name')
    .eq('bouquet_id',bouquet.id).maybeSingle();
  if(assemblyError||!assembly||Number(assembly.assembly_standard_minutes)<=0||!clean(assembly.assembly_stage_name)) {
    throw new Error('ช่อ '+clean(bouquet.name)+' ยังไม่ได้ตั้งค่าเวลาประกอบ');
  }
  snapshot.assembly_standard_minutes=Number(assembly.assembly_standard_minutes);
  snapshot.assembly_stage_name=clean(assembly.assembly_stage_name);

  const {data:current,error:currentError}=await db
    .from('ready_made_bouquets')
    .select('recipe_version,retail_price,is_active')
    .eq('id',bouquet.id).maybeSingle();
  if(currentError||!current||current.is_active!==true||
     Number(current.recipe_version)!==Number(bouquet.recipe_version)||
     Number(current.retail_price)!==Number(bouquet.retail_price)) {
    throw new Error('สูตรช่อสำเร็จรูปเปลี่ยนระหว่างทำรายการ กรุณาโหลดหน้าใหม่');
  }
  return snapshot;
}

async function validateCraftedProducts(db: any, items: any[]) {
  const result:any[]=[];
  const snapshots:any[]=[];
  for(const item of items) {
    const slug=clean(item.product_slug);
    const quantity=validQuantity(item.quantity);
    if(!slug||quantity===null) throw new Error('ข้อมูลสินค้าแฮนด์เมดไม่ถูกต้อง');
    const {data:product,error}=await db.from('crafted_products')
      .select('id,slug,name,description,image_url,retail_price,production_standard_minutes,production_stages,is_active,catalog_version')
      .eq('slug',slug).eq('is_active',true).maybeSingle();
    if(error||!product) throw new Error('ไม่พบสินค้าแฮนด์เมด '+slug);
    const expectedPrice=Number(item.expected_unit_price);
    const expectedVersion=Number(item.expected_catalog_version);
    if(!Number.isFinite(expectedPrice)||expectedPrice!==Number(product.retail_price)||
       !Number.isSafeInteger(expectedVersion)||expectedVersion!==Number(product.catalog_version)) {
      throw new Error('ราคา/ข้อมูลการผลิตของ '+clean(product.name)+' เปลี่ยนแปลง กรุณาโหลดหน้าใหม่');
    }
    const stages=Array.isArray(product.production_stages)?product.production_stages:[];
    const stageTotal=stages.reduce((sum:number,row:any)=>sum+Number(row.allocation_percent||0),0);
    if(Number(product.production_standard_minutes)<=0||!stages.length||stageTotal!==100||
       stages.some((row:any)=>!clean(row.stage_name)||Number(row.stage_order)<1)) {
      throw new Error('สินค้า '+clean(product.name)+' ยังตั้งค่าการผลิตไม่ครบ');
    }
    const {data:current,error:currentError}=await db.from('crafted_products')
      .select('retail_price,catalog_version,is_active')
      .eq('id',product.id).maybeSingle();
    if(currentError||!current||current.is_active!==true||
       Number(current.retail_price)!==Number(product.retail_price)||
       Number(current.catalog_version)!==Number(product.catalog_version)) {
      throw new Error('ข้อมูลสินค้าแฮนด์เมดเปลี่ยนระหว่างทำรายการ กรุณาโหลดหน้าใหม่');
    }
    result.push({
      item_type:'crafted_product',product_name:clean(product.name),product_slug:slug,
      image_url:product.image_url||null,size:'ชิ้น',color:'',quantity,unit:'ชิ้น',
      unit_price:Number(product.retail_price),line_total:roundCurrency(Number(product.retail_price)*quantity),
      item_details:{crafted_product_id:product.id,catalog_version:Number(product.catalog_version)}
    });
    snapshots.push({
      crafted_product_id:product.id,catalog_version:Number(product.catalog_version),
      production_standard_minutes:Number(product.production_standard_minutes),
      production_stages:stages.map((row:any)=>({
        stage_name:clean(row.stage_name),stage_order:Number(row.stage_order),
        allocation_percent:Number(row.allocation_percent)
      }))
    });
  }
  return {items:result,snapshots};
}

async function validateProductSets(db: any, items: any[]) {
  const result:any[]=[];
  const snapshots:any[]=[];
  for(const item of items) {
    const slug=clean(item.product_slug);
    const quantity=validQuantity(item.quantity);
    if(!slug||quantity===null||quantity>100) throw new Error('จำนวนชุดสินค้าต้องอยู่ระหว่าง 1–100 ชุด');
    const {data:set,error:setError}=await db.from('product_sets')
      .select('id,slug,name,description,image_url,skill_fee,retail_price,is_active,component_version,assembly_standard_minutes,assembly_stage_name')
      .eq('slug',slug).eq('is_active',true).maybeSingle();
    if(setError||!set) throw new Error('ไม่พบชุดสินค้า '+slug+' หรือชุดนี้ปิดขายแล้ว');
    const expectedPrice=Number(item.expected_unit_price);
    const expectedVersion=Number(item.expected_component_version);
    if(!Number.isFinite(expectedPrice)||expectedPrice!==Number(set.retail_price)||
       !Number.isSafeInteger(expectedVersion)||expectedVersion!==Number(set.component_version)) {
      throw new Error('ราคา/สูตรของชุด '+clean(set.name)+' เปลี่ยนแปลง กรุณาโหลดหน้าใหม่');
    }
    if(Number(set.assembly_standard_minutes)<=0||!clean(set.assembly_stage_name)) {
      throw new Error('ชุด '+clean(set.name)+' ยังไม่ได้ตั้งค่าเวลาประกอบ');
    }

    const {data:rows,error:rowsError}=await db.from('product_set_components')
      .select('*').eq('product_set_id',set.id)
      .order('display_order',{ascending:true}).order('created_at',{ascending:true});
    if(rowsError||!Array.isArray(rows)||!rows.length) throw new Error('ชุด '+clean(set.name)+' ยังไม่มีส่วนประกอบ');
    const componentSnapshot:any[]=[];
    const displayComponents:any[]=[];
    let componentRetailSubtotal=0;
    let componentFlowerCountPerSet=0;

    for(const component of rows) {
      const qty=Number(component.quantity);
      if(!Number.isSafeInteger(qty)||qty<1||qty>100) throw new Error('จำนวนส่วนประกอบในชุดไม่ถูกต้อง');
      let entry:any=null;
      if(component.component_type==='flower') {
        const {data:flower,error}=await db.from('flowers')
          .select('id,slug,name_th,name_en,colors,sizes,is_active')
          .eq('id',component.flower_id).maybeSingle();
        if(error||!flower||flower.is_active!==true) throw new Error('ดอกไม้ส่วนประกอบของชุดปิดขายแล้ว');
        const size=(flower.sizes||[]).find((row:any)=>clean(row.name)===clean(component.size));
        if(!size) throw new Error('ขนาดดอกไม้ในชุดไม่มีในแคตตาล็อกแล้ว');
        const color=clean(component.color);
        if(color && !(flower.colors||[]).includes(color)) throw new Error('สีดอกไม้ในชุดไม่มีในแคตตาล็อกแล้ว');
        const production=await getFlowerProductionSnapshot(db,flower,clean(component.size));
        const unitPrice=Number(size.price);
        entry={
          component_type:'flower',flower_id:flower.id,product_name:clean(flower.name_th||flower.name_en),
          product_slug:flower.slug,size:clean(component.size),color,quantity:qty,
          unit_price:unitPrice,line_total:roundCurrency(unitPrice*qty),...production,
          component_note:clean(component.component_note)
        };
        componentFlowerCountPerSet+=qty;
      } else if(component.component_type==='ready_made_bouquet') {
        const {data:bouquet,error}=await db.from('ready_made_bouquets')
          .select('id,slug,name,description,image_url,retail_price,recipe_version,is_active')
          .eq('id',component.ready_made_bouquet_id).maybeSingle();
        if(error||!bouquet||bouquet.is_active!==true) throw new Error('ช่อสำเร็จรูปที่เป็นส่วนประกอบของชุดปิดขายแล้ว');
        const recipeSnapshot=await buildNestedBouquetProductionSnapshot(db,bouquet);
        const unitPrice=Number(bouquet.retail_price);
        entry={
          component_type:'ready_made_bouquet',ready_made_bouquet_id:bouquet.id,
          product_name:clean(bouquet.name),product_slug:bouquet.slug,image_url:bouquet.image_url||null,quantity:qty,
          unit_price:unitPrice,line_total:roundCurrency(unitPrice*qty),recipe_version:Number(bouquet.recipe_version),
          recipe_snapshot:recipeSnapshot,component_flower_count_per_bouquet:Number(recipeSnapshot.component_flower_count_per_bouquet)
        };
        componentFlowerCountPerSet+=Number(recipeSnapshot.component_flower_count_per_bouquet)*qty;
      } else if(component.component_type==='crafted_product') {
        const {data:product,error}=await db.from('crafted_products')
          .select('id,slug,name,description,image_url,retail_price,production_standard_minutes,production_stages,is_active,catalog_version')
          .eq('id',component.crafted_product_id).maybeSingle();
        if(error||!product||product.is_active!==true) throw new Error('สินค้าแฮนด์เมดที่เป็นส่วนประกอบของชุดปิดขายแล้ว');
        const stages=Array.isArray(product.production_stages)?product.production_stages:[];
        const total=stages.reduce((sum:number,row:any)=>sum+Number(row.allocation_percent||0),0);
        if(!stages.length||total!==100||Number(product.production_standard_minutes)<=0) {
          throw new Error('สินค้า '+clean(product.name)+' ยังตั้งค่าการผลิตไม่ครบ');
        }
        const unitPrice=Number(product.retail_price);
        entry={
          component_type:'crafted_product',crafted_product_id:product.id,
          product_name:clean(product.name),product_slug:product.slug,image_url:product.image_url||null,quantity:qty,
          unit_price:unitPrice,line_total:roundCurrency(unitPrice*qty),
          catalog_version:Number(product.catalog_version),
          standard_minutes:Number(product.production_standard_minutes),
          stages:stages.map((row:any)=>({stage_name:clean(row.stage_name),stage_order:Number(row.stage_order),allocation_percent:Number(row.allocation_percent)}))
        };
      } else if(component.component_type==='wrapping_material') {
        const {data:material,error}=await db.from('wrapping_materials')
          .select('id,slug,name,price,colors,is_active')
          .eq('id',component.wrapping_material_id).maybeSingle();
        if(error||!material||material.is_active!==true) throw new Error('วัสดุห่อที่เป็นส่วนประกอบของชุดปิดขายแล้ว');
        const color=clean(component.color);
        const colors=Array.isArray(material.colors)?material.colors:[];
        if(colors.length&&(!color||!colors.includes(color))) throw new Error('สีวัสดุห่อของชุดไม่ถูกต้อง');
        const unitPrice=Number(material.price);
        entry={
          component_type:'wrapping_material',wrapping_material_id:material.id,
          product_name:clean(material.name),product_slug:material.slug,color,quantity:qty,
          unit_price:unitPrice,line_total:roundCurrency(unitPrice*qty)
        };
      } else {
        throw new Error('พบประเภทส่วนประกอบของชุดที่ไม่รองรับ');
      }
      if(!Number.isFinite(entry.unit_price)||entry.unit_price<0) throw new Error('ราคาส่วนประกอบในชุดไม่ถูกต้อง');
      entry.component_id=component.id;
      entry.display_order=Number(component.display_order||0);
      componentRetailSubtotal+=entry.line_total;
      componentSnapshot.push(entry);
      displayComponents.push({
        component_type:entry.component_type,product_name:entry.product_name,
        size:entry.size||'',color:entry.color||'',quantity:qty
      });
    }

    const skillFee=Number(set.skill_fee);
    const calculatedPrice=roundCurrency(componentRetailSubtotal+skillFee);
    if(!Number.isFinite(skillFee)||skillFee<0||calculatedPrice!==Number(set.retail_price)) {
      throw new Error('ราคาชุด '+clean(set.name)+' ไม่ตรงกับราคาส่วนประกอบปัจจุบัน กรุณาให้ร้านตรวจสอบ');
    }
    const {data:currentSet,error:currentSetError}=await db.from('product_sets')
      .select('retail_price,component_version,is_active')
      .eq('id',set.id).maybeSingle();
    if(currentSetError||!currentSet||currentSet.is_active!==true||
       Number(currentSet.retail_price)!==Number(set.retail_price)||
       Number(currentSet.component_version)!==Number(set.component_version)) {
      throw new Error('ชุดสินค้าเปลี่ยนระหว่างทำรายการ กรุณาโหลดหน้าใหม่');
    }

    const setUnitPrice=Number(set.retail_price);
    const setTotal=roundCurrency(setUnitPrice*quantity);
    result.push({
      item_type:'product_set',product_name:clean(set.name),product_slug:slug,
      image_url:set.image_url||null,size:'ชุดสินค้า',color:'',quantity,unit:'ชุด',
      unit_price:setUnitPrice,line_total:setTotal,
      item_details:{
        product_set_id:set.id,component_version:Number(set.component_version),
        components:displayComponents
      }
    });
    snapshots.push({
      product_set_id:set.id,component_version:Number(set.component_version),
      order_quantity:quantity,set_unit_price:setUnitPrice,set_total:setTotal,
      skill_fee:skillFee,component_flower_count:componentFlowerCountPerSet*quantity,
      assembly_standard_minutes:Number(set.assembly_standard_minutes),
      assembly_stage_name:clean(set.assembly_stage_name),
      component_snapshot:componentSnapshot
    });
  }
  return {items:result,snapshots};
}


// ==========================================
// SHIPPING CALCULATION
// ==========================================

async function calculateShipping(
  db: any,
  body: any,
  flowerCount: number
) {

  const provider = normalize(body.shipping_provider);

  if (provider !== 'flash' && provider !== 'ems') {
    throw new Error('บริษัทขนส่งไม่ถูกต้อง');
  }

  const boxSize =
    flowerCount <= 3 ? 'S' :
    flowerCount <= 6 ? 'M' :
    flowerCount <= 10 ? 'L' : 'XL';

  const { data: setting, error } = await db
    .from('shipping_settings')
    .select('*')
    .eq('provider', provider)
    .maybeSingle();

  if (
    error ||
    !setting ||
    !setting.is_enabled
  ) {
    throw new Error('บริษัทขนส่งนี้ยังไม่เปิดให้บริการ');
  }

  const rate = setting[`rate_${boxSize.toLowerCase()}`];

  if (rate === null || rate === undefined) {
    throw new Error('ยังไม่ได้กำหนดค่าจัดส่ง');
  }

  const baseFee = numberValue(rate);

  if (baseFee < 0) {
    throw new Error('ค่าจัดส่งไม่ถูกต้อง');
  }

  let remoteFee = 0;
  let touristFee = 0;
  let islandFee = 0;

  if (provider === 'flash') {

    const { data: rules, error: areaError } = await db
      .from('shipping_area_rules')
      .select('*')
      .eq('postcode', clean(body.postcode));

    if (areaError) {
      throw new Error('ตรวจสอบพื้นที่จัดส่งไม่สำเร็จ');
    }

    const matches = (rules || []).filter((rule: any) => {

      const subdistrictMatch =
        normalize(rule.subdistrict) === normalize(body.subdistrict) ||
        normalize(rule.subdistrict_en) === normalize(body.subdistrict);

      const districtMatch =
        normalize(rule.district) === normalize(body.district) ||
        normalize(rule.district_en) === normalize(body.district);

      const provinceMatch =
        normalize(rule.province) === normalize(body.province) ||
        normalize(rule.province_en) === normalize(body.province);

      return (
        subdistrictMatch &&
        districtMatch &&
        provinceMatch
      );
    });

    if (matches.length !== 1) {
      throw new Error(
        'ไม่สามารถตรวจสอบพื้นที่จัดส่งได้ กรุณาตรวจสอบที่อยู่อีกครั้ง'
      );
    }

    const area = matches[0];

    if (area.area_type === 'remote') {
      remoteFee = 50;
    }

    if (area.area_type === 'tourist') {

      const weightKg =
        (flowerCount * 100 + 200) / 1000;

      if (weightKg <= 7) {
        touristFee = 30;
      } else if (weightKg <= 20) {
        touristFee = 100;
      } else {
        touristFee = 200;
      }
    }

    if (area.is_island === true) {
      islandFee = 30;
    }
  }

  const surcharge =
    remoteFee + touristFee + islandFee;

  return {
    provider,
    box_size: boxSize,
    shipping_fee: baseFee,
    shipping_surcharge: surcharge,
  };
}

// ==========================================
// CREATE ORDER
// ==========================================

export default {
  fetch: withSupabase(
    { auth: 'publishable' },
    async (req, ctx) => {

      if (req.method !== 'POST') {
        return fail('Method not allowed', 405);
      }

      try {

        const body = await req.json();

        // ตรวจสอบข้อมูลผู้รับ
        validateAddress(body);

        const flowers = Array.isArray(body.flowers) ? body.flowers : [];
        const readyMadeBouquets = Array.isArray(body.ready_made_bouquets)
          ? body.ready_made_bouquets
          : [];
        const craftedProducts = Array.isArray(body.crafted_products) ? body.crafted_products : [];
        const productSets = Array.isArray(body.product_sets) ? body.product_sets : [];
        const wrapping = Array.isArray(body.wrapping) ? body.wrapping : [];

        if (craftedProducts.length && !CRAFTED_PRODUCT_CHECKOUT_ENABLED) {
          return fail('ระบบสั่งซื้อสินค้าแฮนด์เมดยังอยู่ระหว่างเชื่อมระบบผลิต', 403);
        }
        if (productSets.length && !PRODUCT_SET_CHECKOUT_ENABLED) {
          return fail('ระบบสั่งซื้อชุดสินค้ายังอยู่ระหว่างเชื่อมระบบผลิต', 403);
        }

        // ต้องมีสินค้าที่ผลิตได้อย่างน้อยหนึ่งรายการ ไม่อนุญาตให้สั่งวัสดุห่ออย่างเดียว
        if (flowers.length + readyMadeBouquets.length + craftedProducts.length + productSets.length === 0) {
          return fail('กรุณาเลือกสินค้าอย่างน้อย 1 รายการก่อนยืนยันคำสั่งซื้อ');
        }

        if (flowers.length + readyMadeBouquets.length + craftedProducts.length + productSets.length + wrapping.length > 100) {
          return fail('จำนวนรายการสินค้าเกินกำหนด');
        }

        const db = ctx.supabaseAdmin;

        // ตรวจสอบสินค้าและราคาทั้งหมดใหม่จากฐานข้อมูล
        const flowerItems = await validateFlowers(db, flowers);
        const readyMadeResult = await validateReadyMadeBouquets(db, readyMadeBouquets);
        const readyMadeItems = readyMadeResult.items;
        const craftedResult = await validateCraftedProducts(db, craftedProducts);
        const craftedItems = craftedResult.items;
        const productSetResult = await validateProductSets(db, productSets);
        const productSetItems = productSetResult.items;
        const bouquetWrappingItems = await validateWrapping(db, readyMadeResult.wrappingRequests || [], true);
        const wrappingItems = [
          ...(await validateWrapping(db, wrapping)),
          ...bouquetWrappingItems
        ];

        const allItems = [
          ...flowerItems,
          ...readyMadeItems,
          ...craftedItems,
          ...productSetItems,
          ...wrappingItems,
        ];

        const bouquetSnapshots = readyMadeResult.snapshots.map((snapshot: any, index: number) => ({
          ...snapshot,
          item_index: flowerItems.length + index
        }));
        const craftedProductSnapshots = craftedResult.snapshots.map((snapshot: any, index: number) => ({
          ...snapshot,
          item_index: flowerItems.length + readyMadeItems.length + index
        }));
        const productSetSnapshots = productSetResult.snapshots.map((snapshot: any, index: number) => ({
          ...snapshot,
          item_index: flowerItems.length + readyMadeItems.length + craftedItems.length + index
        }));

        const flowerSubtotal = flowerItems.reduce((sum, item) => sum + item.line_total, 0);
        const readyMadeBouquetSubtotal = readyMadeItems.reduce((sum, item) => sum + item.line_total, 0);
        const craftedProductSubtotal = craftedItems.reduce((sum, item) => sum + item.line_total, 0);
        const productSetSubtotal = productSetItems.reduce((sum, item) => sum + item.line_total, 0);
        const wrappingSubtotal = wrappingItems.reduce((sum, item) => sum + item.line_total, 0);
        const productSubtotal = flowerSubtotal + readyMadeBouquetSubtotal + craftedProductSubtotal + productSetSubtotal + wrappingSubtotal;

        // โหลดส่วนลดล่าสุด
        const { data: discount, error: discountError } =
          await db
            .from('discount_settings')
            .select('*')
            .eq('id', 1)
            .maybeSingle();

        if (discountError) {
          throw new Error('โหลดข้อมูลส่วนลดไม่สำเร็จ');
        }

        const discountableSubtotal = flowerSubtotal + readyMadeBouquetSubtotal + wrappingSubtotal;
        const discountAmount =
          calculateDiscount(discountableSubtotal, discount);

        const discountType =
          discount?.is_enabled
            ? discount.discount_type
            : null;

        const discountValue =
          discount?.is_enabled
            ? numberValue(discount.discount_value)
            : 0;

        // คำนวณจำนวนดอกไม้ทั้งหมด
        const flowerCount = flowerItems.reduce((sum, item) => sum + item.quantity, 0)
          + bouquetSnapshots.reduce((sum: number, item: any) => sum + Number(item.component_flower_count || 0), 0)
          + productSetSnapshots.reduce((sum: number, item: any) => sum + Number(item.component_flower_count || 0), 0);

        // calculateShipping maps a zero flower count to the default S box.
        // Crafted products do not affect the flower count; Product Sets contribute only their flower components.

        // คำนวณค่าจัดส่งจากฐานข้อมูล
        const shipping = await calculateShipping(
          db,
          body,
          flowerCount
        );

        const grandTotal =
          productSubtotal -
          discountAmount +
          shipping.shipping_fee +
          shipping.shipping_surcharge;

        // สร้างเลขคำสั่งซื้อ
        const randomSuffix = crypto.randomUUID()
          .replace(/-/g, '')
          .slice(0, 8)
          .toUpperCase();
          
        const orderNumber = `RV${Date.now()}${randomSuffix}`;

        const order = {

          order_number: orderNumber,
          status: 'pending',

          recipient_name: clean(body.recipient_name),
          recipient_phone: clean(body.recipient_phone),

          house_number: clean(body.house_number),
          village: clean(body.village),
          soi: clean(body.soi),
          road: clean(body.road),

          subdistrict: clean(body.subdistrict),
          district: clean(body.district),
          province: clean(body.province),
          postcode: clean(body.postcode),

          customer_note: clean(body.customer_note),

          shipping_provider: shipping.provider,
          box_size: shipping.box_size,

          shipping_fee: shipping.shipping_fee,
          shipping_surcharge: shipping.shipping_surcharge,

          flower_subtotal: flowerSubtotal,
          ready_made_bouquet_subtotal: readyMadeBouquetSubtotal,
          crafted_product_subtotal: craftedProductSubtotal,
          product_set_subtotal: productSetSubtotal,
          wrapping_subtotal: wrappingSubtotal,

          discount_type: discountType,
          discount_value: discountValue,
          discount_amount: discountAmount,

          product_subtotal: productSubtotal,
          grand_total: grandTotal,
        };

        // บันทึก Order + Items + History ใน Transaction เดียว
        const { data: savedOrder, error: saveError } =
          await db.rpc('create_order_transaction', {

            p_order: order,

            p_items: allItems,

            p_history: {
              status: 'pending',
              note: 'ได้รับคำสั่งซื้อแล้ว',
              image_url: null,
              is_customer_visible: true,
            },

            p_bouquet_snapshots: bouquetSnapshots,
            p_product_set_snapshots: productSetSnapshots,
            p_crafted_product_snapshots: craftedProductSnapshots,

          });

        if (saveError || !savedOrder?.success) {
          console.error('SAVE ORDER ERROR:', saveError);

          throw new Error('บันทึกคำสั่งซื้อไม่สำเร็จ');
        }

        return response({
          success: true,
          message: 'บันทึกคำสั่งซื้อสำเร็จ',
          order_number: savedOrder.order_number,
          tracking_token: savedOrder.tracking_token,
          grand_total: grandTotal,
        });

      } catch (error) {

        console.error('CREATE ORDER ERROR:', error);

        return fail(
          error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการสร้างคำสั่งซื้อ'
        );
      }
    }
  )
};