import { withSupabase } from 'npm:@supabase/server@1';

// ==========================================
// CONFIGURATION
// ==========================================

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const STATUS_IMAGE_BUCKET = 'order-status-photos';
const SIGNED_URL_EXPIRY = 3600;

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

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizePhone(value: unknown): string {
  let phone = String(value ?? '').replace(/\D/g, '');

  if (phone.startsWith('66')) {
    phone = '0' + phone.slice(2);
  }

  return phone;
}

// ==========================================
// VALIDATE REQUEST
// ==========================================

function validateRequest(body: any) {
  const phone = normalizePhone(body.phone);
  const trackingToken = clean(body.tracking_token);

  if (!phone || !trackingToken) {
    throw new Error(
      'กรุณาระบุเบอร์โทรศัพท์และ Tracking Token'
    );
  }

  if (!/^0\d{8,9}$/.test(phone)) {
    throw new Error('เบอร์โทรศัพท์ไม่ถูกต้อง');
  }

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!uuidPattern.test(trackingToken)) {
    throw new Error('ข้อมูลติดตามคำสั่งซื้อไม่ถูกต้อง');
  }

  return {
    phone,
    trackingToken,
  };
}

// ==========================================
// GET SIGNED STATUS IMAGE
// ==========================================

async function createStatusImageUrl(
  db: any,
  imagePath: string,
  orderId: number
): Promise<string | null> {

  if (!imagePath) return null;

  // ไม่อนุญาตให้ใช้ URL ภายนอกหรือ Public URL
  if (/^https?:\/\//i.test(imagePath)) {
    console.error('REJECTED EXTERNAL STATUS IMAGE URL');
    return null;
  }

  // ตรวจสอบว่าไฟล์อยู่ในโฟลเดอร์ของออเดอร์นี้เท่านั้น
  if (
    !imagePath.startsWith(`${orderId}/`) ||
    imagePath.includes('..') ||
    imagePath.startsWith('/') ||
    imagePath.length > 500
  ) {
    console.error('INVALID STATUS IMAGE PATH');
    return null;
  }

  const { data, error } = await db.storage
    .from(STATUS_IMAGE_BUCKET)
    .createSignedUrl(
      imagePath,
      SIGNED_URL_EXPIRY
    );

  if (error) {
    console.error('STATUS IMAGE SIGNED URL ERROR:', error);
    return null;
  }

  return data.signedUrl;
}

// ==========================================
// GET ORDER STATUS
// ==========================================

export default {
  fetch: withSupabase(
    { auth: 'publishable' },
    async (req, ctx) => {

      if (req.method === 'OPTIONS') {
        return new Response('ok', {
          headers: corsHeaders,
        });
      }

      if (req.method !== 'POST') {
        return fail('Method not allowed', 405);
      }

      try {

        const body = await req.json();

        const {
          phone,
          trackingToken,
        } = validateRequest(body);

        const db = ctx.supabaseAdmin;

        // ======================================
        // 1. FIND ORDER
        // ======================================

        const { data: order, error: orderError } =
          await db
            .from('orders')
            .select(`
              id,
              order_number,
              status,
              recipient_name,
              recipient_phone,
              house_number,
              village,
              soi,
              road,
              subdistrict,
              district,
              province,
              postcode,
              customer_note,
              shipping_provider,
              box_size,
              shipping_fee,
              shipping_surcharge,
              flower_subtotal,
              ready_made_bouquet_subtotal,
              crafted_product_subtotal,
              product_set_subtotal,
              wrapping_subtotal,
              discount_type,
              discount_value,
              discount_amount,
              product_subtotal,
              grand_total,
              created_at,
              updated_at,
              payment_qr_path
            `)
            .eq('tracking_token', trackingToken)
            .maybeSingle();

        if (orderError) {
          console.error('GET ORDER ERROR:', orderError);
          throw new Error(
            'ไม่สามารถโหลดข้อมูลคำสั่งซื้อได้'
          );
        }

        // ตรวจสอบเบอร์โทรศัพท์
        if (
          !order ||
          normalizePhone(order.recipient_phone) !== phone
        ) {
          return fail(
            'ไม่พบคำสั่งซื้อ กรุณาตรวจสอบข้อมูลอีกครั้ง',
            404
          );
        }

        // ======================================
        // 2. PAYMENT QR CODE
        // ======================================

        let paymentQrUrl: string | null = null;

        if (
          order.status === 'awaiting_payment' &&
          order.payment_qr_path
        ) {
          const { data: signedUrlData, error: signedUrlError } =
            await db.storage
              .from('payment-qr')
              .createSignedUrl(
                order.payment_qr_path,
                SIGNED_URL_EXPIRY
              );

          if (signedUrlError) {
            console.error(
              'PAYMENT QR SIGNED URL ERROR:',
              signedUrlError
            );

            throw new Error(
              'ไม่สามารถโหลด QR Code สำหรับชำระเงินได้'
            );
          }

          paymentQrUrl = signedUrlData.signedUrl;
        }

        // ======================================
        // ======================================
        // 2B. GET LATEST PAYMENT EVIDENCE
        // ======================================

        let paymentSubmission: any = null;
        const { data: paymentRow, error: paymentError } = await db
          .from('payment_submissions')
          .select('id, slip_path, review_status, customer_note, submitted_at')
          .eq('order_id', order.id)
          .order('submitted_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (paymentError) {
          console.error('GET PAYMENT SUBMISSION ERROR:', paymentError);
          throw new Error('ไม่สามารถโหลดหลักฐานการชำระเงินได้');
        }

        if (paymentRow) {
          const { data: slipUrlData, error: slipUrlError } = await db.storage
            .from('payment-slips')
            .createSignedUrl(paymentRow.slip_path, SIGNED_URL_EXPIRY);

          if (slipUrlError) {
            console.error('PAYMENT SLIP SIGNED URL ERROR:', slipUrlError);
            throw new Error('ไม่สามารถเปิดหลักฐานการชำระเงินได้');
          }

          paymentSubmission = {
            id: paymentRow.id,
            review_status: paymentRow.review_status,
            customer_note: paymentRow.customer_note,
            submitted_at: paymentRow.submitted_at,
            slip_url: slipUrlData.signedUrl,
          };
          // Once any proof has been submitted, the customer's slip replaces the QR instruction.
          paymentQrUrl = null;
        }

        // 3. GET ORDER ITEMS
        // ======================================

        const { data: items, error: itemsError } =
          await db
            .from('order_items')
            .select(`
              item_type,
              product_name,
              product_slug,
              image_url,
              size,
              color,
              quantity,
              unit,
              unit_price,
              line_total,
              item_details
            `)
            .eq('order_id', order.id)
            .order('id', { ascending: true });

        if (itemsError) {
          console.error('GET ORDER ITEMS ERROR:', itemsError);
          throw new Error(
            'ไม่สามารถโหลดรายการสินค้าได้'
          );
        }

        // ======================================
        // 4. GET CUSTOMER-VISIBLE HISTORY
        // ======================================

        const { data: history, error: historyError } =
          await db
            .from('order_status_history')
            .select(`
              id,
              status,
              note,
              image_url,
              cancellation_actor,
              created_at
            `)
            .eq('order_id', order.id)
            .eq('is_customer_visible', true)
            .order('created_at', { ascending: true });

        if (historyError) {
          console.error('GET ORDER HISTORY ERROR:', historyError);
          throw new Error(
            'ไม่สามารถโหลดประวัติสถานะได้'
          );
        }

        // ======================================
        // 5. GET MULTIPLE STATUS IMAGES
        // ======================================

        const historyIds = (history || []).map(
          (entry: any) => entry.id
        );

        let statusImages: any[] = [];

        if (historyIds.length > 0) {

          const { data: imageRows, error: imageError } =
            await db
              .from('order_status_images')
              .select(`
                id,
                history_id,
                image_url,
                display_order
              `)
              .in('history_id', historyIds)
              .order('display_order', { ascending: true });

          if (imageError) {
            console.error(
              'GET STATUS IMAGES ERROR:',
              imageError
            );

            throw new Error(
              'ไม่สามารถโหลดรูปภาพความคืบหน้าได้'
            );
          }

          statusImages = imageRows || [];
        }

        // ======================================
        // 6. CREATE SIGNED URLS
        // ======================================

        const imagesByHistory = new Map<number, any[]>();

        for (const image of statusImages) {

          const signedUrl = await createStatusImageUrl(
            db,
            image.image_url,
            order.id
          );

          if (!signedUrl) continue;

          const imageItem = {
            id: image.id,
            image_url: signedUrl,
            display_order: image.display_order,
          };

          if (!imagesByHistory.has(image.history_id)) {
            imagesByHistory.set(image.history_id, []);
          }

          imagesByHistory.get(image.history_id)!.push(
            imageItem
          );
        }

        // ======================================
        // 7. PREPARE HISTORY
        // ======================================

        const historyWithImages = await Promise.all(
          (history || []).map(async (entry: any) => {

            const images =
              imagesByHistory.get(entry.id) || [];

            // รองรับรูปเก่าที่อยู่ใน image_url
            let legacyImageUrl: string | null = null;

            if (entry.image_url) {
              legacyImageUrl = await createStatusImageUrl(
                db,
                entry.image_url,
                order.id
              );
            }

            return {
              status: entry.status,
              note: entry.note,
              cancellation_actor: entry.cancellation_actor || null,
              created_at: entry.created_at,
              image_url: legacyImageUrl,
              images,
            };
          })
        );

        // ======================================
        // 8. RETURN ORDER DATA
        // ======================================

        return response({

          success: true,

          order: {
            ...order,
            payment_qr_url: paymentQrUrl,
            payment_submission: paymentSubmission,
          },

          items: items || [],
          history: historyWithImages,

        });

      } catch (error) {

        console.error('GET ORDER STATUS ERROR:', error);

        return fail(
          error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการโหลดข้อมูลคำสั่งซื้อ'
        );
      }
    }
  )
};