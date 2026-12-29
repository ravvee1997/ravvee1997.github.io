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

        const body = await req.json().catch(() => ({}));
        const orderId = Number(body.order_id);

        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          return response({
            success: false,
            message: 'หมายเลขคำสั่งซื้อไม่ถูกต้อง'
          }, 400);
        }

        const db = ctx.supabaseAdmin;

        // โหลดข้อมูลคำสั่งซื้อ
        const { data: order, error: orderError } = await db
          .from('orders')
          .select('*')
          .eq('id', orderId)
          .maybeSingle();

        if (orderError) {
          console.error('ADMIN ORDER DETAIL ERROR:', orderError);
          throw new Error('ไม่สามารถโหลดข้อมูลคำสั่งซื้อได้');
        }

        if (!order) {
          return response({
            success: false,
            message: 'ไม่พบคำสั่งซื้อ'
          }, 404);
        }

        // โหลดรายการสินค้า
        const { data: items, error: itemsError } = await db
          .from('order_items')
          .select(`
            id,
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
            item_details,
            created_at
          `)
          .eq('order_id', orderId)
          .order('id', { ascending: true });

        if (itemsError) {
          console.error('ADMIN ORDER ITEMS ERROR:', itemsError);
          throw new Error('ไม่สามารถโหลดรายการสินค้าได้');
        }

        // โหลด snapshot ต้นทุนสูตรช่อสำหรับเจ้าของร้านเท่านั้น
        const bouquetItemIds = (items || [])
          .filter((item) => item.item_type === 'ready_made_bouquet')
          .map((item) => item.id);

        let readyMadeBouquetSnapshots: any[] = [];
        if (bouquetItemIds.length) {
          const { data: snapshots, error: snapshotError } = await db
            .from('ready_made_bouquet_order_snapshots')
            .select('order_item_id,bouquet_id,recipe_version,order_quantity,retail_price,retail_total,recipe_cost_per_bouquet,recipe_cost_total,component_flower_count,recipe_snapshot,created_at')
            .in('order_item_id', bouquetItemIds);

          if (snapshotError) {
            console.error('ADMIN BOUQUET SNAPSHOT ERROR:', snapshotError);
            throw new Error('ไม่สามารถโหลดต้นทุนสูตรช่อสำเร็จรูปได้');
          }
          readyMadeBouquetSnapshots = snapshots || [];
          if (readyMadeBouquetSnapshots.length !== bouquetItemIds.length) {
            throw new Error('ไม่พบ snapshot สูตรและต้นทุนของช่อสำเร็จรูปครบทุกชิ้น');
          }
        }

        const productSetItemIds = (items || [])
          .filter((item) => item.item_type === 'product_set')
          .map((item) => item.id);
        let productSetSnapshots: any[] = [];
        if (productSetItemIds.length) {
          const { data: snapshots, error: snapshotError } = await db
            .from('product_set_order_snapshots')
            .select('order_item_id,product_set_id,component_version,order_quantity,set_unit_price,set_total,skill_fee,component_flower_count,component_snapshot,created_at')
            .in('order_item_id', productSetItemIds);
          if (snapshotError) throw new Error('ไม่สามารถโหลด snapshot ชุดสินค้าได้');
          productSetSnapshots = snapshots || [];
          if (productSetSnapshots.length !== productSetItemIds.length) {
            throw new Error('ไม่พบ snapshot ชุดสินค้าครบทุกชิ้น');
          }
        }

        const craftedProductItemIds = (items || [])
          .filter((item) => item.item_type === 'crafted_product')
          .map((item) => item.id);
        let craftedProductSnapshots: any[] = [];
        if (craftedProductItemIds.length) {
          const { data: snapshots, error: snapshotError } = await db
            .from('crafted_product_order_snapshots')
            .select('order_item_id,crafted_product_id,catalog_version,production_standard_minutes,production_stages,created_at')
            .in('order_item_id', craftedProductItemIds);
          if (snapshotError) throw new Error('ไม่สามารถโหลด snapshot สินค้าแฮนด์เมดได้');
          craftedProductSnapshots = snapshots || [];
          if (craftedProductSnapshots.length !== craftedProductItemIds.length) {
            throw new Error('ไม่พบ snapshot สินค้าแฮนด์เมดครบทุกชิ้น');
          }
        }

        // โหลดประวัติสถานะทั้งหมด
        const { data: history, error: historyError } = await db
          .from('order_status_history')
          .select(`
            id,
            status,
            note,
            image_url,
            cancellation_actor,
            is_customer_visible,
            created_at
          `)
          .eq('order_id', orderId)
          .order('created_at', { ascending: true });

        if (historyError) {
          console.error('ADMIN ORDER HISTORY ERROR:', historyError);
          throw new Error('ไม่สามารถโหลดประวัติสถานะได้');
        }

        // โหลดข้อมูลการแจ้งชำระเงิน
        const { data: payments, error: paymentsError } = await db
          .from('payment_submissions')
          .select(`
            id,
            order_id,
            slip_path,
            review_status,
            amount,
            customer_note,
            admin_note,
            amendment_id,
            submitted_at,
            reviewed_at,
            created_at
          `)
          .eq('order_id', orderId)
          .order('submitted_at', { ascending: false });

        if (paymentsError) {
          console.error('ADMIN PAYMENT SUBMISSIONS ERROR:', paymentsError);
          throw new Error('ไม่สามารถโหลดข้อมูลการแจ้งชำระเงินได้');
        }

        // สร้างลิงก์ชั่วคราวสำหรับเปิดดูสลิป
        const paymentSubmissions = await Promise.all(
          (payments || []).map(async (payment) => {
            const { data: signedData, error: signedError } =
              await db.storage
                .from('payment-slips')
                .createSignedUrl(payment.slip_path, 600);

            if (signedError) {
              console.error('CREATE PAYMENT SLIP URL ERROR:', signedError);
            }

            return {
              ...payment,
              slip_url: signedData?.signedUrl || null
            };
          })
        );
        
           return response({
              success: true,
              order,
              items: items || [],
              readyMadeBouquetSnapshots,
              productSetSnapshots,
              craftedProductSnapshots,
              history: history || [],
              paymentSubmissions: paymentSubmissions || []
            });

      } catch (error) {
        console.error('ADMIN ORDER DETAIL ERROR:', error);

        return response({
          success: false,
          message: error instanceof Error
            ? error.message
            : 'เกิดข้อผิดพลาดในการโหลดรายละเอียดคำสั่งซื้อ'
        }, 500);
      }
    }
  )
};