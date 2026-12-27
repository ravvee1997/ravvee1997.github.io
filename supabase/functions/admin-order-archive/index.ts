
import { withSupabase } from 'npm:@supabase/server@1';
import { zipSync, strToU8 } from 'npm:fflate@0.8.2';

const OWNER_UID = '3ee2f38f-0070-476f-b8fc-a15d7c20816c';

function response(data: unknown, status = 200) {
  return Response.json(data, { status });
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '""';

  let text = typeof value === 'object'
    ? JSON.stringify(value)
    : String(value);

  // ป้องกัน CSV Formula Injection
  if (/^[=+\-@\t\r]/.test(text)) {
    text = "'" + text;
  }

  return `"${text.replace(/"/g, '""')}"`;
}

function makeCSV(
  rows: Record<string, unknown>[],
  columns: string[]
): string {
  const header = columns.map(csvEscape).join(',');

  const body = rows.map(row =>
    columns.map(column => csvEscape(row[column])).join(',')
  );

  return '\uFEFF' + [header, ...body].join('\r\n');
}

function getMonthRange(month: string) {
  const [year, monthNumber] = month.split('-').map(Number);

  return {
    start: new Date(
      Date.UTC(year, monthNumber - 1, 1) - 7 * 60 * 60 * 1000
    ).toISOString(),

    end: new Date(
      Date.UTC(year, monthNumber, 1) - 7 * 60 * 60 * 1000
    ).toISOString()
  };
}

// ==================================
// LOAD ALL RELATED ROWS
// ==================================

async function getAllRows(
  db: any,
  table: string,
  column: string,
  ids: number[]
) {
  const result: any[] = [];
  const batchSize = 100;
  const pageSize = 1000;

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);

    if (!batch.length) continue;

    const { count, error: countError } = await db
      .from(table)
      .select('id', { count: 'exact', head: true })
      .in(column, batch);

    if (countError) throw countError;

    const batchRows: any[] = [];

    for (let from = 0; from < (count || 0); from += pageSize) {
      const { data, error } = await db
        .from(table)
        .select('*')
        .in(column, batch)
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) throw error;

      batchRows.push(...(data || []));
    }

    if (batchRows.length !== (count || 0)) {
      throw new Error(
        `จำนวนข้อมูล ${table} ไม่ตรงกัน: พบ ${batchRows.length} จาก ${count || 0} รายการ`
      );
    }

    result.push(...batchRows);
  }

  return result;
}

async function getAllRowsByColumn(
  db: any,
  table: string,
  filterColumn: string,
  ids: number[],
  orderColumn: string
) {
  const result: any[] = [];
  const batchSize = 100;
  const pageSize = 1000;

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    if (!batch.length) continue;

    const { count, error: countError } = await db
      .from(table)
      .select(orderColumn, { count: 'exact', head: true })
      .in(filterColumn, batch);
    if (countError) throw countError;

    const batchRows: any[] = [];
    for (let from = 0; from < (count || 0); from += pageSize) {
      const { data, error } = await db
        .from(table)
        .select('*')
        .in(filterColumn, batch)
        .order(orderColumn, { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw error;
      batchRows.push(...(data || []));
    }

    if (batchRows.length !== (count || 0)) {
      throw new Error(`จำนวนข้อมูล ${table} ไม่ตรงกัน: พบ ${batchRows.length} จาก ${count || 0} รายการ`);
    }
    result.push(...batchRows);
  }
  return result;
}


// ==================================
// DOWNLOAD STORAGE FILE
// ==================================

async function downloadStorageFile(
  db: any,
  bucket: string,
  path: string,
  files: Record<string, Uint8Array>
) {
  if (!path) return;

  const { data, error } = await db.storage
    .from(bucket)
    .download(path);

  if (error || !data) {
    throw new Error(
      `ดาวน์โหลดรูปภาพไม่สำเร็จ: ${bucket}/${path} — ${error?.message || 'ไม่พบไฟล์'}`
    );
  }

  const buffer = await data.arrayBuffer();

  const safeName = path
    .split('/')
    .map(part => part.replace(/[^a-zA-Z0-9._-]/g, '_'))
    .join('/');

  files[`images/${bucket}/${safeName}`] =
    new Uint8Array(buffer);
}

// ==================================
// GET STATUS PHOTO PATH
// ==================================

function getStatusPhotoPath(value: string) {
  if (!value) return null;

  const marker = '/order-status-photos/';
  const index = value.indexOf(marker);

  if (index >= 0) {
    return decodeURIComponent(
      value.slice(index + marker.length).split('?')[0]
    );
  }

  if (!value.startsWith('http')) {
    return value;
  }

  return null;
}

// ==================================
// LOAD ALL STORAGE REFERENCES
// ==================================

async function getAllStorageReferences(
  db: any,
  table: string,
  column: string
): Promise<string[]> {
  const result: string[] = [];
  const pageSize = 1000;

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from(table)
      .select(column)
      .not(column, 'is', null)
      .range(from, from + pageSize - 1);

    if (error) throw error;

    const rows = data || [];

    result.push(
      ...rows
        .map((row: any) => row[column])
        .filter((value: any) => typeof value === 'string')
    );

    if (rows.length < pageSize) break;
  }

  return result;
}

export default {
  fetch: withSupabase({ auth: 'user' }, async (req, ctx) => {

    // ==================================
    // OWNER AUTHENTICATION
    // ==================================

    const userId = ctx.userClaims?.id;

    if (userId !== OWNER_UID) {
      return response({
        success: false,
        message: 'ไม่มีสิทธิ์ใช้งาน'
      }, 403);
    }

    if (req.method !== 'POST') {
      return response({
        success: false,
        message: 'Method not allowed'
      }, 405);
    }

    try {
      const body = await req.json();

      const action = body.action;
      const db = ctx.supabaseAdmin;

      // ==================================
      // DELETE ARCHIVED ORDERS
      // ==================================

      if (action === 'delete') {
        const archiveId = String(body.archive_id || '');

        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            .test(archiveId)
        ) {
          return response({
            success: false,
            message: 'Archive ID ไม่ถูกต้อง'
          }, 400);
        }

        const { data: deleted, error: deleteError } = await db.rpc(
          'delete_archived_orders',
          {
            p_archive_id: archiveId
          }
        );

        if (deleteError) throw deleteError;

        if (!deleted?.success) {
          throw new Error('ไม่สามารถลบคำสั่งซื้อได้');
        }

        // ==================================
        // CHECK REMAINING STORAGE REFERENCES
        // ==================================

        const storageReport: any[] = [];
        let storageCleanupError: string | null = null;

        try {
          const [
            remainingSlips,
            remainingQRs,
            remainingHistoryImages
          ] = await Promise.all([
            getAllStorageReferences(
              db,
              'payment_submissions',
              'slip_path'
            ),

            getAllStorageReferences(
              db,
              'orders',
              'payment_qr_path'
            ),

            getAllStorageReferences(
              db,
              'order_status_history',
              'image_url'
            )
          ]);

          const remainingSlipSet = new Set(remainingSlips);
          const remainingQRSet = new Set(remainingQRs);

          const remainingHistorySet = new Set(
            remainingHistoryImages
              .map(value => getStatusPhotoPath(value))
              .filter((value): value is string => Boolean(value))
          );

          // ==================================
          // REMOVE UNUSED STORAGE FILES
          // ==================================

          async function removeFiles(
            bucket: string,
            paths: string[],
            remaining: Set<string>
          ) {
            const uniquePaths = [
              ...new Set(paths.filter(Boolean))
            ];

            const safePaths = uniquePaths.filter(
              path => !remaining.has(path)
            );

            const skippedPaths = uniquePaths.filter(
              path => remaining.has(path)
            );

            if (safePaths.length) {
              const { error } = await db.storage
                .from(bucket)
                .remove(safePaths);

              storageReport.push({
                bucket,
                deleted: error ? [] : safePaths,
                failed: error ? safePaths : [],
                skipped_in_use: skippedPaths,
                error: error?.message || null
              });
            } else {
              storageReport.push({
                bucket,
                deleted: [],
                failed: [],
                skipped_in_use: skippedPaths,
                error: null
              });
            }
          }

          await removeFiles(
            'payment-slips',
            deleted.payment_slips || [],
            remainingSlipSet
          );

          await removeFiles(
            'payment-qr',
            deleted.payment_qrs || [],
            remainingQRSet
          );

          const historyPaths = (
            deleted.history_images || []
          )
            .map((value: string) => getStatusPhotoPath(value))
            .filter(
              (value: string | null): value is string => Boolean(value)
            );

          await removeFiles(
            'order-status-photos',
            historyPaths,
            remainingHistorySet
          );

        } catch (storageError) {
          console.error('STORAGE CLEANUP ERROR:', storageError);

          storageCleanupError =
            storageError instanceof Error
              ? storageError.message
              : String(storageError);
        }

        // ==================================
        // DELETE RESULT
        // ==================================

        return response({
          success: true,
          archive_id: archiveId,
          deleted_count: deleted.deleted_count,
          storage: storageReport,
          storage_cleanup_error: storageCleanupError
        });
      }

      // ==================================
      // PREVIEW / DOWNLOAD
      // ==================================

      const month = String(body.month || '');

      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return response({
          success: false,
          message: 'กรุณาระบุเดือนให้ถูกต้อง'
        }, 400);
      }

      const { start, end } = getMonthRange(month);

      // ==================================
      // FIND ORDERS
      // ==================================

      const candidateOrders: any[] = [];

      const { count, error: countError } = await db
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .in('status', ['delivered', 'canceled'])
        .gte('created_at', start)
        .lt('created_at', end);

      if (countError) throw countError;

      for (let from = 0; from < (count || 0); from += 500) {
        const { data, error } = await db
          .from('orders')
          .select('*')
          .in('status', ['delivered', 'canceled'])
          .gte('created_at', start)
          .lt('created_at', end)
          .order('created_at', { ascending: true })
          .range(from, from + 499);

        if (error) throw error;

        candidateOrders.push(...(data || []));
      }

      // ตรวจสอบจำนวนคำสั่งซื้อ
      if (candidateOrders.length !== (count || 0)) {
        throw new Error(
          `จำนวนคำสั่งซื้อไม่ครบ: พบ ${candidateOrders.length} จาก ${count || 0} รายการ`
        );
      }

      const candidateOrderIds = candidateOrders.map(order => order.id);
      const allProductionOrders = await getAllRows(
        db,
        'production_orders',
        'order_id',
        candidateOrderIds
      );
      const candidateProductionOrderIds = allProductionOrders.map(row => row.id);
      const allProductionWorkpieces = await getAllRows(
        db,
        'production_workpieces',
        'production_order_id',
        candidateProductionOrderIds
      );

      const blockedOrderIds = new Set<number>();
      const blockingReasons = new Map<number, string>();
      candidateOrders.forEach(order => {
        const orderProductionOrders = allProductionOrders.filter(row => Number(row.order_id) === Number(order.id));
        const orderProductionOrderIds = new Set(orderProductionOrders.map(row => Number(row.id)));
        const orderWorkpieces = allProductionWorkpieces.filter(row => orderProductionOrderIds.has(Number(row.production_order_id)));
        const productionStillActive = orderProductionOrders.some(row =>
          !['completed','canceled'].includes(String(row.production_status))
        );
        const workpieceStillActive = orderWorkpieces.some(piece =>
          !['completed','canceled'].includes(String(piece.workpiece_status)) ||
          (piece.workpiece_status === 'completed' && piece.qc_status !== 'passed')
        );
        if (productionStillActive || workpieceStillActive) {
          blockedOrderIds.add(Number(order.id));
          blockingReasons.set(Number(order.id), productionStillActive
            ? 'ยังมีงานผลิตที่ต้องดำเนินการต่อ'
            : 'ยังมีชิ้นงานที่ต้องผ่าน QC ก่อนจัดเก็บ');
        }
      });

      const orders = candidateOrders.filter(order => !blockedOrderIds.has(Number(order.id)));
      const orderIds = orders.map(order => order.id);
      const eligibleProductionOrderIds = new Set(
        allProductionOrders
          .filter(row => orderIds.includes(row.order_id))
          .map(row => Number(row.id))
      );
      const productionOrders = allProductionOrders.filter(row => eligibleProductionOrderIds.has(Number(row.id)));
      const productionWorkpieces = allProductionWorkpieces.filter(row =>
        eligibleProductionOrderIds.has(Number(row.production_order_id))
      );
      const blockedOrders = candidateOrders
        .filter(order => blockedOrderIds.has(Number(order.id)))
        .map(order => ({
          order_id: order.id,
          order_number: order.order_number,
          status: order.status,
          reason: blockingReasons.get(Number(order.id))
        }));

      // ==================================
      // PREVIEW
      // ==================================

      if (action === 'preview') {
        return response({
          success: true,
          month,
          total: orders.length,
          orders: orders.map(order => {
            const { tracking_token, ...safeOrder } = order;
            return safeOrder;
          }),
          blocked_total: blockedOrders.length,
          blocked_orders: blockedOrders,
          message: orders.length
            ? `พบคำสั่งซื้อที่จัดเก็บได้ ${orders.length} รายการ${blockedOrders.length ? ` · มีอีก ${blockedOrders.length} รายการที่ต้องผลิต/QC ให้เสร็จก่อน` : ''}`
            : blockedOrders.length
              ? `ยังจัดเก็บไม่ได้ ${blockedOrders.length} รายการ เพราะมีงานผลิตหรือ QC ที่ต้องทำต่อ`
              : 'ไม่พบคำสั่งซื้อในเดือนนี้'
        });
      }

      if (action !== 'download') {
        return response({
          success: false,
          message: 'คำสั่งไม่ถูกต้อง'
        }, 400);
      }

      if (!orders.length) {
        return response({
          success: false,
          blocked_total: blockedOrders.length,
          blocked_orders: blockedOrders,
          message: blockedOrders.length
            ? 'มีคำสั่งซื้อที่ยังต้องทำงานผลิตและ QC ให้เสร็จก่อน จึงจะจัดเก็บได้'
            : 'ไม่พบคำสั่งซื้อสำหรับจัดเก็บ'
        }, blockedOrders.length ? 409 : 404);
      }

      // ==================================
      // LOAD RELATED TABLES
      // ==================================

      const [

        items,
        histories,
        payments
      ] = await Promise.all([
        getAllRows(db, 'order_items', 'order_id', orderIds),
        getAllRows(db, 'order_status_history', 'order_id', orderIds),
        getAllRows(db, 'payment_submissions', 'order_id', orderIds)
      ]);

      const orderItemIds = items.map(row => row.id);
      const bouquetSnapshots = await getAllRowsByColumn(
        db,
        'ready_made_bouquet_order_snapshots',
        'order_item_id',
        orderItemIds,
        'order_item_id'
      );

      const productSetSnapshots = await getAllRowsByColumn(
        db,
        'product_set_order_snapshots',
        'order_item_id',
        orderItemIds,
        'order_item_id'
      );
      const craftedProductSnapshots = await getAllRowsByColumn(
        db,
        'crafted_product_order_snapshots',
        'order_item_id',
        orderItemIds,
        'order_item_id'
      );

      // โหลดขั้นตอนการผลิต
      const productionOrderIds = productionOrders.map(row => row.id);

      const productionTasks = await getAllRows(
        db,
        'production_tasks',
        'production_order_id',
        productionOrderIds
      );

      const workpieceIds = productionWorkpieces.map(row => row.id);
      const bouquetWorkpieceComponents = await getAllRowsByColumn(
        db,
        'ready_made_bouquet_workpiece_components',
        'bouquet_workpiece_id',
        workpieceIds,
        'component_workpiece_id'
      );
      const productSetWorkpieceComponents = await getAllRowsByColumn(
        db,
        'product_set_workpiece_components',
        'product_set_workpiece_id',
        workpieceIds,
        'component_workpiece_id'
      );

      // โหลดประวัติขั้นตอนการผลิต
      const productionTaskIds = productionTasks.map(row => row.id);

      const productionTaskHistory = await getAllRows(
        db,
        'production_task_history',
        'task_id',
        productionTaskIds
      );

      // ==================================
      // BUILD ZIP
      // ==================================

      const files: Record<string, Uint8Array> = {};

      const safeOrders = orders.map(order => {
        const { tracking_token, ...safeOrder } = order;
        return safeOrder;
      });

      files['orders.csv'] = strToU8(makeCSV(
        safeOrders,
        Object.keys(safeOrders[0])
      ));

      files['order_items.csv'] = strToU8(makeCSV(
        items,
        [
          'id',
          'order_id',
          'item_type',
          'product_name',
          'product_slug',
          'image_url',
          'size',
          'color',
          'quantity',
          'unit',
          'unit_price',
          'line_total',
          'item_details',
          'created_at'
        ]
      ));

      files['ready_made_bouquet_order_snapshots.csv'] = strToU8(makeCSV(
        bouquetSnapshots,
        [
          'order_item_id',
          'bouquet_id',
          'recipe_version',
          'order_quantity',
          'retail_price',
          'retail_total',
          'recipe_cost_per_bouquet',
          'recipe_cost_total',
          'component_flower_count',
          'recipe_snapshot',
          'created_at'
        ]
      ));

      files['product_set_order_snapshots.csv'] = strToU8(makeCSV(
        productSetSnapshots,
        [
          'order_item_id','product_set_id','component_version','order_quantity',
          'set_unit_price','set_total','skill_fee','component_flower_count',
          'assembly_standard_minutes','assembly_stage_name','component_snapshot','created_at'
        ]
      ));

      files['crafted_product_order_snapshots.csv'] = strToU8(makeCSV(
        craftedProductSnapshots,
        [
          'order_item_id','crafted_product_id','catalog_version',
          'production_standard_minutes','production_stages','created_at'
        ]
      ));

      files['production_workpieces.csv'] = strToU8(makeCSV(
        productionWorkpieces,
        productionWorkpieces.length ? Object.keys(productionWorkpieces[0]) : ['id']
      ));

      files['ready_made_bouquet_workpiece_components.csv'] = strToU8(makeCSV(
        bouquetWorkpieceComponents,
        [
          'bouquet_workpiece_id',
          'component_workpiece_id',
          'recipe_component_snapshot',
          'created_at'
        ]
      ));

      files['product_set_workpiece_components.csv'] = strToU8(makeCSV(
        productSetWorkpieceComponents,
        [
          'product_set_workpiece_id',
          'component_workpiece_id',
          'component_snapshot',
          'created_at'
        ]
      ));

      // ไม่รวม image_url เพราะไม่เก็บรูปประวัติสถานะ
      files['order_status_history.csv'] = strToU8(makeCSV(
        histories,
        [
          'id',
          'order_id',
          'status',
          'note',
          'is_customer_visible',
          'created_at'
        ]
      ));

      files['payment_submissions.csv'] = strToU8(makeCSV(
        payments,
        [
          'id',
          'order_id',
          'slip_path',
          'review_status',
          'customer_note',
          'admin_note',
          'submitted_at',
          'reviewed_at',
          'created_at'
        ]
      ));

      files['production_orders.csv'] = strToU8(makeCSV(
        productionOrders,
        [
          'id',
          'order_id',
          'due_date',
          'priority_level',
          'production_status',
          'planned_minutes',
          'buffer_minutes',
          'created_by',
          'created_at',
          'updated_at'
        ]
      ));

      files['production_tasks.csv'] = strToU8(makeCSV(
        productionTasks,
        [
          'id',
          'production_order_id',
          'order_item_id',
          'stage_template_id',
          'product_name',
          'product_slug',
          'size',
          'quantity',
          'stage_name',
          'stage_order',
          'standard_unit_minutes',
          'estimated_minutes',
          'actual_minutes',
          'task_status',
          'started_at',
          'completed_at',
          'created_at',
          'updated_at'
        ]
      ));

      files['production_task_history.csv'] = strToU8(makeCSV(
        productionTaskHistory,
        [
          'id',
          'task_id',
          'old_status',
          'new_status',
          'note',
          'created_by',
          'created_at'
        ]
      ));

      // ==================================
      // DOWNLOAD PAYMENT SLIPS
      // ==================================

      for (const payment of payments) {
        if (payment.slip_path) {
          await downloadStorageFile(
            db,
            'payment-slips',
            payment.slip_path,
            files
          );
        }
      }

      // ==================================
      // DOWNLOAD PAYMENT QR
      // ==================================

      for (const order of orders) {
        if (order.payment_qr_path) {
          await downloadStorageFile(
            db,
            'payment-qr',
            order.payment_qr_path,
            files
          );
        }
      }

      // ไม่ดาวน์โหลดรูปภาพประวัติสถานะ

      // ==================================
      // ARCHIVE MANIFEST
      // ==================================

      const manifest = [
        'ravvee1997 ORDER ARCHIVE',
        `Month: ${month}`,
        `Orders: ${orders.length}`,
        `Order items: ${items.length}`,
        `Order status history: ${histories.length}`,
        `Payment submissions: ${payments.length}`,
        `Production orders: ${productionOrders.length}`,
        `Production tasks: ${productionTasks.length}`,
        `Production task history: ${productionTaskHistory.length}`,
        `Created: ${new Date().toISOString()}`,
        '',
        'Contains:',
        '- orders.csv',
        '- order_items.csv',
        '- order_status_history.csv',
        '- payment_submissions.csv',
        '- production_orders.csv',
        '- production_tasks.csv',
        '- production_task_history.csv',
        '- images/payment-slips/',
        '- images/payment-qr/',
        '',
        'Notes:',
        '- Tracking tokens are excluded.',
        '- Order status photos are not included.',
        '- Production history is preserved in CSV files.',
        '- This ZIP is an archive export, not an automatic restore package.'
      ].join('\r\n');

      files['README.txt'] = strToU8(manifest);

      // ==================================
      // CREATE ZIP
      // ==================================

      const zipData = zipSync(files, {
        level: 6
      });

      // ==================================
      // SAVE ARCHIVE BATCH
      // ==================================

      const { data: archiveBatch, error: archiveError } = await db
        .from('order_archive_batches')
        .insert({
          archive_month: month,

          order_ids: orders.map(order => order.id),

          order_versions: orders.map(order => ({
            id: order.id,
            status: order.status,
            updated_at: order.updated_at,
            created_at: order.created_at
          }))
        })
        .select('id')
        .single();

      if (archiveError) {
        throw archiveError;
      }

      // ==================================
      // DOWNLOAD ZIP
      // ==================================

      const zipBuffer = new ArrayBuffer(zipData.byteLength);
      new Uint8Array(zipBuffer).set(zipData);
      return new Response(zipBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition':
            `attachment; filename="ravvee1997-archive-${month}.zip"`,
          'Cache-Control': 'no-store',
          'Access-Control-Expose-Headers': 'X-Archive-Batch-Id',
          'X-Archive-Batch-Id': archiveBatch.id
        }
      });

    } catch (error) {
      console.error('ORDER ARCHIVE ERROR:', error);

      return response({
        success: false,
        message: error instanceof Error
          ? error.message
          : 'เกิดข้อผิดพลาด'
      }, 500);
    }
  })
};
