import { withSupabase } from 'npm:@supabase/server@1';

const OWNER_UID = '3ee2f38f-0070-476f-b8fc-a15d7c20816c';

const ALLOWED_STATUSES = [
  'confirmed',
  'awaiting_payment',
  'payment_confirmed',
  'preparing',
  'quality_check',
  'packed',
  'shipped',
  'delivered',
  'canceled'
];

const MAX_IMAGES = 5;
const BUCKET = 'order-status-photos';

function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export default {
  fetch: withSupabase(
    { auth: 'user' },
    async (req, ctx) => {
      try {
        if (req.method !== 'POST') {
          return response({
            success: false,
            message: 'Method not allowed'
          }, 405);
        }

        // ตรวจสอบเจ้าของร้าน
        if (ctx.userClaims?.id !== OWNER_UID) {
          return response({
            success: false,
            message: 'ไม่มีสิทธิ์จัดการคำสั่งซื้อ'
          }, 403);
        }

        const body = await req.json();
        const db = ctx.supabaseAdmin;

        if (body.action === 'review_payment_submission') {
          const submissionId = Number(body.submission_id);
          const decision = String(body.decision || '').trim();
          const adminNote = String(body.admin_note || '').trim();
          if (!Number.isSafeInteger(submissionId) || submissionId <= 0 ||
              !['approve', 'reject'].includes(decision) || adminNote.length > 1000 ||
              (decision === 'reject' && !adminNote)) {
            return response({
              success: false,
              message: 'กรุณาตรวจสอบข้อมูลการพิจารณาหลักฐานการชำระเงิน'
            }, 400);
          }

          const { data, error } = await db.rpc(
            'admin_review_payment_submission_transaction',
            {
              p_submission_id: submissionId,
              p_decision: decision,
              p_admin_note: adminNote || null
            }
          );
          if (error) {
            console.error('REVIEW PAYMENT SUBMISSION ERROR:', error);
            return response({ success: false, message: error.message }, 409);
          }

          return response({
            success: true,
            message: decision === 'approve'
              ? 'ยืนยันหลักฐานการชำระเงินและเปลี่ยนสถานะคำสั่งซื้อแล้ว'
              : 'ปฏิเสธหลักฐานการชำระเงินแล้ว',
            data
          });
        }

        const orderId = Number(body.order_id);
        const status = String(body.status || '').trim();
        const note = String(body.note || '').trim();

        const imageUrls = Array.isArray(body.image_urls)
          ? body.image_urls
          : [];

        const isCustomerVisible =
          body.is_customer_visible !== false;

        // ตรวจสอบข้อมูลคำสั่งซื้อ
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          return response({
            success: false,
            message: 'หมายเลขคำสั่งซื้อไม่ถูกต้อง'
          }, 400);
        }

        if (!ALLOWED_STATUSES.includes(status)) {
          return response({
            success: false,
            message: 'สถานะคำสั่งซื้อไม่ถูกต้อง'
          }, 400);
        }

        if (status === 'canceled' && !note) {
          return response({
            success: false,
            message: 'กรุณาระบุเหตุผลในการยกเลิกคำสั่งซื้อ'
          }, 400);
        }

        if (note.length > 2000) {
          return response({
            success: false,
            message: 'หมายเหตุยาวเกินกำหนด'
          }, 400);
        }

        if (imageUrls.length > MAX_IMAGES) {
          return response({
            success: false,
            message: 'แนบรูปภาพได้สูงสุด 5 รูป'
          }, 400);
        }

        // ตรวจสอบตำแหน่งไฟล์
        for (const path of imageUrls) {
          if (
            typeof path !== 'string' ||
            !path.startsWith(`${orderId}/`) ||
            path.length > 500 ||
            path.includes('..') ||
            path.startsWith('/')
          ) {
            return response({
              success: false,
              message: 'ตำแหน่งไฟล์รูปภาพไม่ถูกต้อง'
            }, 400);
          }
        }

        // ตรวจสอบว่ามีคำสั่งซื้อจริง
        const { data: order, error: orderError } = await db
          .from('orders')
          .select('id, status')
          .eq('id', orderId)
          .maybeSingle();

        if (orderError) {
          console.error('CHECK ORDER ERROR:', orderError);
          throw new Error('ไม่สามารถตรวจสอบคำสั่งซื้อได้');
        }

        if (!order) {
          return response({
            success: false,
            message: 'ไม่พบคำสั่งซื้อ'
          }, 404);
        }

        // ตรวจสอบว่าไฟล์ที่ส่งมามีอยู่จริงใน Bucket
        if (imageUrls.length > 0) {
          const { data: files, error: filesError } =
            await db.storage
              .from(BUCKET)
              .list(String(orderId));

          if (filesError) {
            console.error('CHECK IMAGE FILES ERROR:', filesError);
            throw new Error('ไม่สามารถตรวจสอบรูปภาพได้');
          }

          const existingNames = new Set(
            (files || []).map(file => `${orderId}/${file.name}`)
          );

          for (const path of imageUrls) {
            if (!existingNames.has(path)) {
              throw new Error(
                'ไม่พบไฟล์รูปภาพที่อัปโหลด กรุณาลองใหม่'
              );
            }
          }
        }

        // บันทึกสถานะและรูปภาพใน Transaction เดียวกัน
        const { data, error } = await db.rpc(
          'admin_update_order_status_transaction',
          {
            p_order_id: orderId,
            p_status: status,
            p_note: note || null,
            p_image_url: null,
            p_is_customer_visible: isCustomerVisible,
            p_image_urls: imageUrls
          }
        );

        if (error) {
          console.error('UPDATE ORDER STATUS ERROR:', error);
          throw new Error(
            error.message || 'ไม่สามารถบันทึกสถานะคำสั่งซื้อได้'
          );
        }

        return response({
          success: true,
          message: 'อัปเดตสถานะคำสั่งซื้อสำเร็จ',
          order_id: orderId,
          previous_status: order.status,
          status,
          data
        });

      } catch (error) {
        console.error('ADMIN UPDATE STATUS ERROR:', error);

        return response({
          success: false,
          message: error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการอัปเดตสถานะ'
        }, 500);
      }
    }
  )
};