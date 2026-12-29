import { withSupabase } from 'npm:@supabase/server@1';

const OWNER_UID = '3ee2f38f-0070-476f-b8fc-a15d7c20816c';

function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export default {
  fetch: withSupabase(
    { auth: 'user' },
    async (req, ctx) => {

      try {
        // ตรวจสอบสิทธิ์เจ้าของร้าน
        const userId = ctx.userClaims?.id;

        if (userId !== OWNER_UID) {
          return response({
            success: false,
            message: 'ไม่มีสิทธิ์เข้าถึงข้อมูลคำสั่งซื้อ'
          }, 403);
        }

        if (req.method !== 'POST') {
          return response({
            success: false,
            message: 'Method not allowed'
          }, 405);
        }

        // รับคำค้นหาและชนิดรายการ
       const body = await req.json().catch(() => ({}));
       const db = ctx.supabaseAdmin;
       const action = String(body.action || 'list');

       if (action === 'dashboard_counts') {
         const statuses = ['pending','confirmed','awaiting_payment','payment_confirmed','preparing','quality_check','packed','shipped'];
         const [pendingPaymentsResult, pendingAmendmentsResult] = await Promise.all([
           db.from('payment_submissions').select('order_id').eq('review_status', 'pending').is('amendment_id', null).limit(1000),
           db.from('order_amendments').select('order_id').eq('status', 'pending').limit(1000)
         ]);
         if (pendingPaymentsResult.error || pendingAmendmentsResult.error) {
           throw pendingPaymentsResult.error || pendingAmendmentsResult.error;
         }
         const pendingPaymentOrderIds = [...new Set((pendingPaymentsResult.data || []).map((row: any) => Number(row.order_id)).filter(Number.isSafeInteger))];
         const amendmentReviewOrderIds = [...new Set((pendingAmendmentsResult.data || []).map((row: any) => Number(row.order_id)).filter(Number.isSafeInteger))];
         let eligiblePaymentOrderIds: number[] = [];
         if (pendingPaymentOrderIds.length) {
           const { data: eligibleOrders, error: eligibleOrdersError } = await db
             .from('orders')
             .select('id')
             .in('id', pendingPaymentOrderIds)
             .eq('status', 'awaiting_payment');
           if (eligibleOrdersError) throw eligibleOrdersError;
           eligiblePaymentOrderIds = (eligibleOrders || []).map((row: any) => Number(row.id)).filter(Number.isSafeInteger);
         }
         const countResults = await Promise.all(statuses.map(async status => {
           let query = db.from('orders').select('id', { count: 'exact', head: true }).eq('status', status);
           if (status === 'awaiting_payment' && eligiblePaymentOrderIds.length) {
             query = query.not('id', 'in', '(' + eligiblePaymentOrderIds.join(',') + ')');
           }
           const { count, error } = await query;
           if (error) throw error;
           return [status, Number(count || 0)];
         }));
         let paymentReviewCount = 0;
         if (eligiblePaymentOrderIds.length) {
           const { count, error: paymentError } = await db
             .from('payment_submissions')
             .select('id', { count: 'exact', head: true })
             .eq('review_status', 'pending')
             .is('amendment_id', null)
             .in('order_id', eligiblePaymentOrderIds);
           if (paymentError) throw paymentError;
           paymentReviewCount = Number(count || 0);
         }
         return response({
           success: true,
           status_counts: Object.fromEntries(countResults),
           payment_review_count: Number(paymentReviewCount || 0),
           amendment_review_count: amendmentReviewOrderIds.length
         });
       }

      const search = String(body.search || '').trim();
      const section = String(body.section || 'active').trim();
      const statusFilter = String(body.status_filter || '').trim();

      const allowedStatusFilters = ['pending','confirmed','awaiting_payment','payment_confirmed','preparing','quality_check','packed','shipped','delivered','canceled','payment_review','amendment_review'];
      if (statusFilter && !allowedStatusFilters.includes(statusFilter)) {
        return response({ success: false, message: 'สถานะที่ใช้กรองไม่ถูกต้อง' }, 400);
      }

      if (!['active', 'history'].includes(section)) {
        return response({
          success: false,
          message: 'ประเภทคำสั่งซื้อไม่ถูกต้อง'
        }, 400);
      }

        if (search.length > 50) {
          return response({
            success: false,
            message: 'คำค้นหายาวเกินไป'
          }, 400);
        }

        // ดึงข้อมูลคำสั่งซื้อ
        let query = db
          .from('orders')
          .select(`
            id,
            order_number,
            status,
            recipient_name,
            recipient_phone,
            shipping_provider,
            box_size,
            shipping_fee,
            shipping_surcharge,
            grand_total,
            created_at,
            updated_at
          `, { count: 'exact' })
          .order('created_at', { ascending: false })
          .limit(50);

        // กรองตามคิวที่ Dashboard เลือก หากไม่มี filter ให้แสดง Active/History ตามเดิม
        if (statusFilter === 'payment_review') {
          const { data: pendingPayments, error: pendingError } = await db
            .from('payment_submissions')
            .select('order_id')
            .eq('review_status', 'pending')
            .is('amendment_id', null)
            .order('submitted_at', { ascending: false })
            .limit(500);
          if (pendingError) throw pendingError;
          const orderIds = [...new Set((pendingPayments || []).map((row: any) => Number(row.order_id)).filter(Number.isSafeInteger))];
          if (!orderIds.length) {
            return response({ success: true, orders: [], total_count: 0 });
          }
          const { data: eligibleOrders, error: eligibleError } = await db
            .from('orders').select('id').in('id', orderIds).eq('status', 'awaiting_payment');
          if (eligibleError) throw eligibleError;
          const eligibleIds = (eligibleOrders || []).map((row: any) => Number(row.id)).filter(Number.isSafeInteger);
          query = eligibleIds.length ? query.in('id', eligibleIds) : query.eq('id', -1);
        } else if (statusFilter === 'awaiting_payment') {
          const { data: pendingRows, error: pendingRowsError } = await db
            .from('payment_submissions').select('order_id').eq('review_status', 'pending').is('amendment_id', null).limit(1000);
          if (pendingRowsError) throw pendingRowsError;
          const pendingIds = [...new Set((pendingRows || []).map((row: any) => Number(row.order_id)).filter(Number.isSafeInteger))];
          let eligibleIds: number[] = [];
          if (pendingIds.length) {
            const { data: eligibleOrders, error: eligibleError } = await db
              .from('orders').select('id').in('id', pendingIds).eq('status', 'awaiting_payment');
            if (eligibleError) throw eligibleError;
            eligibleIds = (eligibleOrders || []).map((row: any) => Number(row.id)).filter(Number.isSafeInteger);
          }
          query = query.eq('status', 'awaiting_payment');
          if (eligibleIds.length) query = query.not('id', 'in', '(' + eligibleIds.join(',') + ')');
        } else if (statusFilter === 'amendment_review') {
          const { data: pendingRows, error: pendingRowsError } = await db
            .from('order_amendments').select('order_id').eq('status', 'pending').limit(1000);
          if (pendingRowsError) throw pendingRowsError;
          const pendingIds = [...new Set((pendingRows || []).map((row: any) => Number(row.order_id)).filter(Number.isSafeInteger))];
          query = pendingIds.length ? query.in('id', pendingIds) : query.eq('id', -1);
        } else if (statusFilter) {
          query = query.eq('status', statusFilter);
        } else if (section === 'active') {
          query = query.in('status', ['pending','confirmed','awaiting_payment','payment_confirmed','preparing','quality_check','packed','shipped']);
        } else {
          query = query.in('status', ['delivered','canceled']);
        }

        // ค้นหาด้วยหมายเลขคำสั่งซื้อ
        if (search) {
          query = query.ilike('order_number', `%${search}%`);
        }

        const { data, error, count } = await query;

        if (error) {
          console.error('ADMIN ORDERS ERROR:', error);

          return response({
            success: false,
            message: 'ไม่สามารถโหลดรายการคำสั่งซื้อได้'
          }, 500);
        }

        let orders = data || [];
        const canceledIds = orders.filter((order: any) => order.status === 'canceled').map((order: any) => order.id);
        if (canceledIds.length) {
          const { data: cancelHistory, error: cancelHistoryError } = await db
            .from('order_status_history')
            .select('order_id,note,cancellation_actor,created_at')
            .in('order_id', canceledIds)
            .eq('status', 'canceled')
            .order('created_at', { ascending: false });
          if (cancelHistoryError) throw cancelHistoryError;
          const latestByOrder = new Map<number, any>();
          for (const row of cancelHistory || []) {
            if (!latestByOrder.has(Number(row.order_id))) latestByOrder.set(Number(row.order_id), row);
          }
          orders = orders.map((order: any) => {
            const history = latestByOrder.get(Number(order.id));
            return history ? {
              ...order,
              cancellation_actor: history.cancellation_actor,
              cancellation_reason: history.note,
              canceled_at: history.created_at
            } : order;
          });
        }

        return response({
          success: true,
          orders,
          total_count: count ?? orders.length
        });

      } catch (error) {
        console.error('ADMIN ORDERS ERROR:', error);

        return response({
          success: false,
          message: 'เกิดข้อผิดพลาดในการโหลดรายการคำสั่งซื้อ'
        }, 500);
      }
    }
  )
};