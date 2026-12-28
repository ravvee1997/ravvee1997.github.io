import { withSupabase } from 'npm:@supabase/server@1';

const OWNER_UID = '3ee2f38f-0070-476f-b8fc-a15d7c20816c';

function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export default {
  fetch: withSupabase({ auth: 'user' }, async (req, ctx) => {

    try {

      // ตรวจสอบสิทธิ์เจ้าของร้าน
      const userId = ctx.userClaims?.id;

      if (userId !== OWNER_UID) {
        return response({
          success: false,
          message: 'ไม่มีสิทธิ์เข้าถึงข้อมูลคำขอกู้คืน'
        }, 403);
      }

      if (req.method !== 'POST') {
        return response({
          success: false,
          message: 'Method not allowed'
        }, 405);
      }

      const db = ctx.supabaseAdmin;
      const body = await req.json().catch(() => ({}));

      if (body.action === 'dashboard_counts') {
        const [pendingResult, approvedResult] = await Promise.all([
          db.from('tracking_recovery_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
          db.from('tracking_recovery_requests').select('id', { count: 'exact', head: true }).eq('status', 'approved')
        ]);
        if (pendingResult.error || approvedResult.error) {
          return response({ success: false, message: pendingResult.error?.message || approvedResult.error?.message }, 500);
        }
        const pendingCount = Number(pendingResult.count || 0);
        const approvedCount = Number(approvedResult.count || 0);
        return response({
          success: true,
          pending_count: pendingCount,
          approved_count: approvedCount,
          actionable_count: pendingCount + approvedCount
        });
      }

      // =====================================
      // ACTION: SEARCH ORDERS
      // =====================================
      if (body.action === 'search_orders') {

        const requestId = Number(body.request_id);

        if (!Number.isSafeInteger(requestId) || requestId <= 0) {
          return response({
            success: false,
            message: 'หมายเลขคำขอไม่ถูกต้อง'
          }, 400);
        }

        // โหลดคำขอที่ต้องการค้นหา
        const { data: recoveryRequest, error: requestError } = await db
          .from('tracking_recovery_requests')
          .select('id, phone, status')
          .eq('id', requestId)
          .maybeSingle();

        if (requestError || !recoveryRequest) {
          return response({
            success: false,
            message: 'ไม่พบคำขอกู้คืนนี้'
          }, 404);
        }

        if (recoveryRequest.status !== 'pending') {
          return response({
            success: false,
            message: 'คำขอนี้ไม่ได้อยู่ในสถานะรอตรวจสอบ'
          }, 400);
        }

        // ค้นหาเบอร์โทรผ่าน SQL Function
        const { data: orders, error: searchError } = await db.rpc(
          'admin_search_recovery_orders',
          {
            p_phone: recoveryRequest.phone
          }
        );

        if (searchError) {
          console.error('SEARCH RECOVERY ORDERS ERROR:', searchError);

          return response({
            success: false,
            message: 'ไม่สามารถค้นหาออเดอร์ได้'
          }, 500);
        }

        return response({
          success: true,
          orders: orders || []
        });
      }

      // =====================================
      // ACTION: LOAD RECOVERY REQUESTS
      // =====================================

      const { data: requests, error, count } = await db
        .from('tracking_recovery_requests')
        .select(`
          id,
          recipient_name,
          phone,
          details,
          contact_method,
          recovery_email,
          order_id,
          status,
          admin_note,
          created_at,
          updated_at
        `, { count: 'exact' })
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        console.error('RECOVERY REQUEST ERROR:', error);

        return response({
          success: false,
          message: 'ไม่สามารถโหลดคำขอกู้คืนได้'
        }, 500);
      }

      const recoveryRequests = requests || [];

      const orderIds = [
        ...new Set(
          recoveryRequests
            .map(item => item.order_id)
            .filter(id => id !== null)
        )
      ];

      let orderMap = new Map();

      if (orderIds.length > 0) {

        const { data: orders, error: orderError } = await db
          .from('orders')
          .select(`
            id,
            order_number,
            recipient_name,
            recipient_phone,
            status,
            grand_total
          `)
          .in('id', orderIds);

        if (orderError) {
          console.error('RECOVERY ORDER ERROR:', orderError);

          return response({
            success: false,
            message: 'ไม่สามารถโหลดข้อมูลออเดอร์ที่เกี่ยวข้องได้'
          }, 500);
        }

        orderMap = new Map(
          (orders || []).map(order => [order.id, order])
        );
      }

      const result = recoveryRequests.map(item => ({
        ...item,
        order: item.order_id
          ? orderMap.get(item.order_id) || null
          : null
      }));

      return response({
        success: true,
        requests: result,
        total_count: count ?? recoveryRequests.length
      });

    } catch (error) {

      console.error('ADMIN RECOVERY ERROR:', error);

      return response({
        success: false,
        message: 'เกิดข้อผิดพลาดในการจัดการคำขอกู้คืน'
      }, 500);

    }

  })
};