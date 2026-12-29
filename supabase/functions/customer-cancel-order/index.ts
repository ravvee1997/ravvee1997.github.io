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
// CUSTOMER CANCEL ORDER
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

        const phone = normalizePhone(body.phone);
        const trackingToken = clean(body.tracking_token);
        const reason = clean(body.reason);

        // ======================================
        // VALIDATE INPUT
        // ======================================

        if (!phone || !trackingToken || !reason) {
          return fail(
            'กรุณาระบุเบอร์โทรศัพท์ Tracking Token และเหตุผลในการยกเลิก'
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

        if (reason.length > 1000) {
          return fail('เหตุผลในการยกเลิกยาวเกินกำหนด');
        }

        // ======================================
        // VERIFY ORDER
        // ======================================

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

          throw new Error(
            'ไม่สามารถตรวจสอบคำสั่งซื้อได้'
          );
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

        // ======================================
        // CHECK CURRENT STATUS
        // ======================================

        const allowedStatuses = [
          'pending',
          'confirmed',
          'awaiting_payment'
        ];

        if (!allowedStatuses.includes(order.status)) {
          return fail(
            'คำสั่งซื้อนี้ไม่สามารถยกเลิกได้แล้ว',
            409
          );
        }

        // ======================================
        // CANCEL ORDER TRANSACTION
        // ======================================

        const { data, error } = await db.rpc(
          'customer_cancel_order_transaction',
          {
            p_order_id: order.id,
            p_reason: reason
          }
        );

        if (error) {
          console.error('CANCEL ORDER ERROR:', error);

          return fail(
            (error.message?.includes('ไม่สามารถยกเลิกได้') ||
              error.message?.includes('ส่งหลักฐานการชำระเงินแล้ว'))
              ? error.message
              : 'ไม่สามารถยกเลิกคำสั่งซื้อได้ กรุณาลองใหม่ค่ะ',
            409
          );
        }

        return response({
          success: true,
          message: 'ยกเลิกคำสั่งซื้อเรียบร้อยแล้วค่ะ',
          order_id: order.id,
          previous_status: data.previous_status,
          status: 'canceled'
        });

      } catch (error) {

        console.error('CUSTOMER CANCEL ORDER ERROR:', error);

        return fail(
          error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการยกเลิกคำสั่งซื้อ'
        );
      }
    }
  )
};