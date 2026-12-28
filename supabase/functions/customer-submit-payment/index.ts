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
// VERIFY IMAGE TYPE
// ==========================================

async function detectImageType(file: File): Promise<string | null> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());

  // JPEG
  if (
    bytes[0] === 0xFF &&
    bytes[1] === 0xD8 &&
    bytes[2] === 0xFF
  ) {
    return 'image/jpeg';
  }

  // PNG
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4E &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0D &&
    bytes[5] === 0x0A &&
    bytes[6] === 0x1A &&
    bytes[7] === 0x0A
  ) {
    return 'image/png';
  }

  // WEBP
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

// ==========================================
// CUSTOMER SUBMIT PAYMENT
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

      let uploadedPath: string | null = null;

      try {

        // ==================================
        // READ FORM DATA
        // ==================================

        const form = await req.formData();

        const phone = normalizePhone(form.get('phone'));
        const trackingToken = clean(form.get('tracking_token'));
        const customerNote = clean(form.get('customer_note'));

        const slip = form.get('slip');

        if (!phone || !trackingToken || !(slip instanceof File)) {
          return fail(
            'กรุณาระบุเบอร์โทรศัพท์ Tracking Token และรูปสลิป'
          );
        }

        if (!/^0\d{8,9}$/.test(phone)) {
          return fail('เบอร์โทรศัพท์ไม่ถูกต้อง');
        }

        const uuidPattern =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (!uuidPattern.test(trackingToken)) {
          return fail('Tracking Token ไม่ถูกต้อง');
        }

        if (customerNote.length > 500) {
          return fail('หมายเหตุยาวเกินกำหนด');
        }

        if (slip.size <= 0 || slip.size > 5 * 1024 * 1024) {
          return fail('รูปสลิปต้องมีขนาดไม่เกิน 5 MB');
        }

        // ตรวจสอบชนิดไฟล์จากข้อมูลจริง
        const imageType = await detectImageType(slip);

        if (!imageType) {
          return fail('รองรับเฉพาะรูป JPEG, PNG และ WEBP');
        }

        // ==================================
        // VERIFY ORDER
        // ==================================

        const db = ctx.supabaseAdmin;

        const { data: order, error: orderError } =
          await db
            .from('orders')
            .select(`
              id,
              status,
              recipient_phone
            `)
            .eq('tracking_token', trackingToken)
            .maybeSingle();

        if (orderError) {
          console.error('FIND ORDER ERROR:', orderError);

          throw new Error('ไม่สามารถตรวจสอบคำสั่งซื้อได้');
        }

        if (
          !order ||
          normalizePhone(order.recipient_phone) !== phone
        ) {
          return fail(
            'ไม่พบคำสั่งซื้อ กรุณาตรวจสอบข้อมูลอีกครั้ง',
            404
          );
        }

        if (order.status !== 'awaiting_payment') {
          return fail(
            'คำสั่งซื้อนี้ยังไม่อยู่ในสถานะรอชำระเงิน',
            409
          );
        }

        // ==================================
        // CHECK DUPLICATE SUBMISSION
        // ==================================

        const { data: existing, error: existingError } =
          await db
            .from('payment_submissions')
            .select('id')
            .eq('order_id', order.id)
            .eq('review_status', 'pending')
            .maybeSingle();

        if (existingError) {
          console.error('CHECK PAYMENT ERROR:', existingError);

          throw new Error('ไม่สามารถตรวจสอบรายการแจ้งชำระเงินได้');
        }

        if (existing) {
          return fail(
            'คุณส่งสลิปแล้ว กรุณารอร้านตรวจสอบก่อนค่ะ',
            409
          );
        }

        // ==================================
        // UPLOAD SLIP
        // ==================================

        const extension = {
          'image/jpeg': 'jpg',
          'image/png': 'png',
          'image/webp': 'webp',
        }[imageType];

        const fileName = `${crypto.randomUUID()}.${extension}`;

        const filePath = `${order.id}/${fileName}`;

        const { error: uploadError } =
          await db.storage
            .from('payment-slips')
            .upload(filePath, slip, {
              contentType: imageType,
              upsert: false,
            });

        if (uploadError) {
          console.error('UPLOAD SLIP ERROR:', uploadError);

          throw new Error('ไม่สามารถอัปโหลดรูปสลิปได้');
        }

        uploadedPath = filePath;

        // ==================================
        // SAVE PAYMENT SUBMISSION
        // ==================================

        const { data: submission, error: insertError } = await db.rpc(
          'customer_submit_payment_transaction',
          {
            p_order_id: order.id,
            p_slip_path: filePath,
            p_customer_note: customerNote || null,
          }
        );

        if (insertError) {
          console.error('SAVE PAYMENT ERROR:', insertError);

          // ลบรูปที่อัปโหลดแล้ว หากบันทึกข้อมูลไม่สำเร็จ
          await db.storage
            .from('payment-slips')
            .remove([filePath]);

          uploadedPath = null;

          if (
            insertError.code === '23505' ||
            insertError.message?.includes('คุณส่งสลิปแล้ว') ||
            insertError.message?.includes('ยังไม่อยู่ในสถานะรอชำระเงิน')
          ) {
            return fail(
              insertError.message || 'คุณส่งสลิปแล้ว กรุณารอร้านตรวจสอบก่อนค่ะ',
              409
            );
          }

          throw new Error(insertError.message || 'ไม่สามารถบันทึกข้อมูลแจ้งชำระเงินได้');
        }

        // ==================================
        // SUCCESS
        // ==================================

        return response({
          success: true,
          message: 'ส่งหลักฐานการชำระเงินเรียบร้อยแล้วค่ะ',
          submission_id: submission.submission_id,
          submitted_at: submission.submitted_at,
        });

      } catch (error) {

        console.error('CUSTOMER SUBMIT PAYMENT ERROR:', error);

        // พยายามลบไฟล์ที่ค้างอยู่ หากเกิดข้อผิดพลาด
        if (uploadedPath) {
          await ctx.supabaseAdmin.storage
            .from('payment-slips')
            .remove([uploadedPath]);
        }

        return fail(
          error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการแจ้งชำระเงิน'
        );
      }
    }
  )
};