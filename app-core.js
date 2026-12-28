const IS_ADMIN_PAGE = document.documentElement.dataset.page === 'admin';
const SUPABASE_URL = 'https://baahpqngdxapttwbdvwt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_lXFK8Ukx1k3ZWCrrWYzUZA_1Opx5HbC';

const supabaseClient = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_KEY
);

  // ===== SHIPPING AREA SYSTEM =====
let shippingAreaRule = null;
let shippingAreaStatus = 'incomplete';
let shippingSurcharge = 0;
let shippingBaseFee = 0;

// แยกค่าพื้นที่สำหรับแสดงในหน้าบิล
let shippingRemoteFee = 0;
let shippingTouristFee = 0;
let shippingIslandFee = 0;

let shippingLookupTimer = null;
let shippingLookupRequestId = 0;
  
// ===== CUSTOMER SHIPPING RATES =====
let customerShippingSettings = {};  

// ===== CUSTOMER DISCOUNT SETTINGS =====
let customerDiscountSettings = null;
let billDiscountAmount = 0;

const OWNER_UID = '3ee2f38f-0070-476f-b8fc-a15d7c20816c';

// ===== ADMIN ORDER LIST =====
async function loadAdminOrders(section = 'active', statusFilter = '') {

  const isHistory = section === 'history';

  const searchInput = document.getElementById(
    isHistory ? 'admin-history-search' : 'admin-active-search'
  );

  const statusBox = document.getElementById(
    isHistory ? 'admin-history-status' : 'admin-active-status'
  );

  const orderList = document.getElementById(
    isHistory ? 'admin-history-list' : 'admin-active-list'
  );

  if (!searchInput || !statusBox || !orderList) return;

  const search = searchInput.value.trim();

  statusBox.textContent = isHistory
    ? 'กำลังโหลดประวัติคำสั่งซื้อ...'
    : 'กำลังโหลดรายการคำสั่งซื้อ...';

  orderList.replaceChildren();

  try {

    const { data, error } = await supabaseClient.functions.invoke(
      'admin-orders',
      {
        body: {
          search,
          section,
          status_filter: statusFilter || ''
        }
      }
    );

    if (error) {
      console.error('ADMIN ORDERS ERROR:', error);
      throw new Error(error.message || 'ไม่สามารถโหลดรายการคำสั่งซื้อได้');
    }

    if (!data || !data.success) {
      throw new Error(data?.message || 'ไม่สามารถโหลดรายการคำสั่งซื้อได้');
    }

    const orders = data.orders || [];

    if (orders.length === 0) {
      statusBox.textContent = isHistory
        ? 'ยังไม่มีประวัติคำสั่งซื้อค่ะ'
        : 'ไม่มีคำสั่งซื้อที่กำลังดำเนินการค่ะ';
      return;
    }

    const filterLabel = statusFilter ? ` · กรองตาม ${statusFilter}` : '';
    statusBox.textContent = isHistory
      ? `พบประวัติคำสั่งซื้อ ${orders.length} รายการ${filterLabel}`
      : `พบคำสั่งซื้อที่กำลังดำเนินการ ${orders.length} รายการ${filterLabel}`;

    orders.forEach(order => {

      const card = document.createElement('div');
      card.className = 'admin-order-list-card';

      card.style.cssText = `
        background: #fffdfb;
        color: #332a25;
        border: 1px solid #eadfd8;
        border-radius: 12px;
        padding: 16px;
        margin-bottom: 12px;
      `;

      const number = document.createElement('strong');
      number.style.cssText = 'display:block;color:#332a25;font-weight:700;overflow-wrap:anywhere;';
      number.textContent = order.order_number || '-';

      const customer = document.createElement('p');
      customer.textContent = `ลูกค้า: ${order.recipient_name || '-'}`;

      const phone = document.createElement('p');
      phone.textContent = `โทรศัพท์: ${order.recipient_phone || '-'}`;

      const total = document.createElement('p');
      total.textContent =
        `ยอดรวม: ${Number(order.grand_total || 0).toLocaleString('th-TH')} บาท`;

      const status = document.createElement('p');
      status.textContent = `สถานะ: ${order.status || '-'}`;

      let cancellationInfo = null;
      if (order.status === 'canceled') {
        const actorLabel = order.cancellation_actor === 'customer' ? 'ลูกค้า' :
          order.cancellation_actor === 'store' ? 'ทางร้าน' : 'ไม่ระบุผู้ยกเลิก';
        const canceledAt = order.canceled_at
          ? new Date(order.canceled_at).toLocaleString('th-TH')
          : 'ไม่พบเวลา';
        cancellationInfo = document.createElement('p');
        cancellationInfo.className = 'admin-cancellation-meta';
        cancellationInfo.textContent = `ยกเลิกโดย ${actorLabel} · ${canceledAt}${order.cancellation_reason ? ' · เหตุผล: ' + order.cancellation_reason : ''}`;
      }

      const date = document.createElement('small');
      date.textContent = order.created_at
        ? new Date(order.created_at).toLocaleString('th-TH')
        : '-';

      const detailButton = document.createElement('button');
      detailButton.type = 'button';
      detailButton.textContent = 'ดูรายละเอียดออเดอร์';
      detailButton.style.marginTop = '12px';

      detailButton.addEventListener('click', () => {
        loadAdminOrderDetail(order.id);
      });

      card.append(
        number,
        customer,
        phone,
        total,
        status,
        ...(cancellationInfo ? [cancellationInfo] : []),
        date,
        detailButton
      );

      orderList.appendChild(card);

    });

  } catch (error) {

    console.error('LOAD ADMIN ORDERS ERROR:', error);

    statusBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการโหลดรายการคำสั่งซื้อ';

  }
}
  
// ===== TRACKING RECOVERY ADMIN =====
async function loadTrackingRecoveryRequests(statusFilter = '') {

  const statusBox = document.getElementById('tracking-recovery-status');
  const requestList = document.getElementById('tracking-recovery-list');

  if (!statusBox || !requestList) return;

  statusBox.textContent = 'กำลังโหลดคำขอกู้คืน...';
  requestList.replaceChildren();

  try {

  const { data, error } = await supabaseClient.functions.invoke(
    'admin-tracking-recovery',
    {
      body: {}
    }
  );

    if (error) throw new Error(error.message);

    if (!data?.success) {
      throw new Error(data?.message || 'ไม่สามารถโหลดคำขอกู้คืนได้');
    }

    const allRequests = data.requests || [];
    const requests = statusFilter
      ? allRequests.filter(item => String(item.status || '').toLowerCase() === statusFilter)
      : allRequests;

    if (!requests.length) {
      statusBox.textContent = statusFilter === 'pending'
        ? 'ไม่มีคำขอกู้คืนลิงก์ที่รอตรวจสอบค่ะ'
        : 'ยังไม่มีคำขอกู้คืนลิงก์ค่ะ';
      return;
    }

    statusBox.textContent = `พบคำขอกู้คืน ${requests.length} รายการ${statusFilter ? ' · เฉพาะสถานะ ' + statusFilter : ''}`;

    const statusLabels = {
      pending: 'รอตรวจสอบ',
      approved: 'อนุมัติแล้ว',
     completed: 'ส่งรหัสแล้ว',
      rejected: 'ไม่อนุมัติ'
    };

    requests.forEach(item => {

      const card = document.createElement('div');

      card.style.cssText = `
        background:#fff;
        border:1px solid #eadfd8;
        border-radius:12px;
        padding:16px;
        margin-bottom:12px;
      `;

      const addText = (tag, text) => {
        const el = document.createElement(tag);
        el.textContent = text;
        card.appendChild(el);
        return el;
      };

      addText('strong', `คำขอหมายเลข ${item.id}`);
      addText('p', `ชื่อลูกค้า: ${item.recipient_name || '-'}`);
      addText('p', `เบอร์โทรศัพท์: ${item.phone || '-'}`);
      // ======================================
// RECOVERY CONTACT INFORMATION
// ======================================

const contactMethodLabels = {
  line: 'LINE',
  email: 'EMAIL'
};

const contactMethod = item.contact_method || 'line';

addText(
  'p',
  `ช่องทางรับลิงก์: ${contactMethodLabels[contactMethod] || contactMethod}`
);

// แสดงอีเมลเฉพาะกรณีลูกค้าเลือก Email
if (contactMethod === 'email') {

  const emailText = addText(
    'p',
    `อีเมลลูกค้า: ${item.recovery_email || '-'}`
  );

  emailText.style.color = '#8b604c';
  emailText.style.fontWeight = '600';

}
      addText('p', `รายละเอียด: ${item.details || '-'}`);
      addText('p', `สถานะ: ${statusLabels[item.status] || item.status || '-'}`);

      // แสดงออเดอร์ที่เชื่อมไว้
      if (item.order) {

        addText(
          'p',
          `ออเดอร์ที่เชื่อมไว้: ${item.order.order_number}`
        );

      } else {

        addText('p', 'ยังไม่ได้เชื่อมกับออเดอร์');

      }

      if (item.admin_note) {
        addText('p', `หมายเหตุร้าน: ${item.admin_note}`);
      }

      addText(
        'small',
        item.created_at
          ? new Date(item.created_at).toLocaleString('th-TH')
          : '-'
      );


// =====================================
// เรียกรหัส Tracking Token
// =====================================

if (item.status === 'approved' && item.order_id && item.order) {

  const generateButton = document.createElement('button');

  generateButton.type = 'button';
  generateButton.textContent = 'เรียกรหัส Tracking Token';
  generateButton.style.marginTop = '12px';

  generateButton.addEventListener('click', async () => {

    generateButton.disabled = true;
    generateButton.textContent = 'กำลังเรียกรหัส...';

    try {

      const { data: tokenData, error: tokenError } =
        await supabaseClient.functions.invoke(
          'admin-link-tracking-recovery',
          {
            body: {
              action: 'generate_link',
              request_id: item.id
            }
          }
        );

      if (tokenError) {
        throw new Error(tokenError.message || 'เรียกรหัสไม่สำเร็จ');
      }

      console.log('TRACKING TOKEN RESPONSE:', tokenData);
      
      if (!tokenData?.success || !tokenData.tracking_token) {
        throw new Error(
          tokenData?.message || 'ไม่พบ Tracking Token'
        );
      }

      generateButton.remove();

      // แสดงข้อมูลออเดอร์และรหัส
      const infoBox = document.createElement('div');

      infoBox.style.cssText = `
        margin-top:14px;
        padding:14px;
        background:#faf7f3;
        border:1px solid #ded2c6;
        border-radius:10px;
      `;

      const orderText = document.createElement('p');
      orderText.textContent =
        `Order Number: ${tokenData.order_number || '-'}`;

      const phoneText = document.createElement('p');
      phoneText.textContent =
        `เบอร์โทรศัพท์: ${tokenData.recipient_phone || '-'}`;

      const tokenLabel = document.createElement('p');
      tokenLabel.textContent = 'Tracking Token:';
      tokenLabel.style.fontWeight = '600';

      const tokenInput = document.createElement('textarea');
      tokenInput.value = tokenData.tracking_token;
      tokenInput.readOnly = true;
      tokenInput.style.cssText = `
        width:100%;
        min-height:65px;
        padding:10px;
        box-sizing:border-box;
        border:1px solid #ded2c6;
        border-radius:8px;
        background:#fff;
        font-size:14px;
      `;

      infoBox.append(
        orderText,
        phoneText,
        tokenLabel,
        tokenInput
      );

      // ปุ่มคัดลอกรหัส
      const copyButton = document.createElement('button');

      copyButton.type = 'button';
      copyButton.textContent = 'คัดลอก Tracking Token';

      copyButton.addEventListener('click', async () => {

        try {

          await navigator.clipboard.writeText(
            tokenData.tracking_token
          );

          copyButton.textContent = 'คัดลอกแล้ว ✓';

        } catch (error) {

          tokenInput.focus();
          tokenInput.select();

          alert('กด Ctrl + C เพื่อคัดลอกรหัส');

        }

      });

      // ข้อความสำหรับส่งทาง LINE
      if (contactMethod === 'line') {

        const lineButton = document.createElement('button');

        lineButton.type = 'button';
        lineButton.textContent = 'คัดลอกข้อความสำหรับ LINE';
        lineButton.style.marginTop = '10px';

        lineButton.addEventListener('click', async () => {

       const lineMessage =
`สวัสดี ${item.recipient_name || 'คุณลูกค้า'}

ร้าน ravvee1997 ส่งรหัสสำหรับติดตามคำสั่งซื้อของคุณมาให้แล้ว

Order Number: ${tokenData.order_number || '-'}
เบอร์โทรศัพท์: ${tokenData.recipient_phone || '-'}

Tracking Token:
${tokenData.tracking_token}

เข้าเว็บไซต์ ravvee1997:
https://ravvee1997.github.io/status.html

แล้วกรอกเบอร์โทรศัพท์และ Tracking Token เพื่อติดตามคำสั่งซื้อ`;
          try {

            await navigator.clipboard.writeText(lineMessage);

            lineButton.textContent = 'คัดลอกข้อความแล้ว ✓';

          } catch (error) {

            tokenInput.focus();
            tokenInput.select();

            alert('กรุณาคัดลอกรหัส Tracking Token แล้วส่งให้ลูกค้าทาง LINE');

          }

        });

        infoBox.appendChild(lineButton);

      }

      // เปิดอีเมลเพื่อส่ง Tracking Token
      if (contactMethod === 'email' && item.recovery_email) {

        const emailButton = document.createElement('button');

        emailButton.type = 'button';
        emailButton.textContent = 'เปิดอีเมลเพื่อส่งรหัส';
        emailButton.style.marginTop = '10px';

        emailButton.addEventListener('click', () => {

          const emailSubject =
            'Your ravvee1997 Order Tracking Code';

         const emailBody =
`สวัสดี ${item.recipient_name || 'คุณลูกค้า'}

ร้าน ravvee1997 ส่งรหัสสำหรับติดตามคำสั่งซื้อของคุณมาให้แล้ว

Order Number: ${tokenData.order_number || '-'}
เบอร์โทรศัพท์: ${tokenData.recipient_phone || '-'}

Tracking Token:
${tokenData.tracking_token}

เข้าเว็บไซต์ ravvee1997:
https://ravvee1997.github.io/status.html

แล้วกรอกเบอร์โทรศัพท์และ Tracking Token เพื่อติดตามคำสั่งซื้อ`;
          
          const mailtoUrl =
            `mailto:${encodeURIComponent(item.recovery_email)}` +
            `?subject=${encodeURIComponent(emailSubject)}` +
            `&body=${encodeURIComponent(emailBody)}`;

          window.location.href = mailtoUrl;

        });

        infoBox.appendChild(emailButton);

      }

      // ปุ่มยืนยันส่งรหัสแล้ว
      const completeButton = document.createElement('button');

      completeButton.type = 'button';
      completeButton.textContent = 'ทำเครื่องหมายว่าส่งรหัสแล้ว';
      completeButton.style.marginTop = '10px';

      completeButton.addEventListener('click', async () => {

        const confirmed = confirm(
          `ยืนยันว่าคุณส่งรหัส Tracking Token ให้ลูกค้าแล้วหรือไม่?\n\n` +
          `คำขอหมายเลข ${item.id}`
        );

        if (!confirmed) return;

        completeButton.disabled = true;
        completeButton.textContent = 'กำลังบันทึก...';

        try {

          const { data: completeData, error: completeError } =
            await supabaseClient.functions.invoke(
              'admin-link-tracking-recovery',
              {
                body: {
                  action: 'complete',
                  request_id: item.id
                }
              }
            );

          if (completeError) {
            throw new Error(
              completeError.message || 'บันทึกสถานะไม่สำเร็จ'
            );
          }

          if (!completeData?.success) {
            throw new Error(
              completeData?.message || 'บันทึกสถานะไม่สำเร็จ'
            );
          }

          alert('บันทึกว่าส่งรหัส Tracking Token แล้วเรียบร้อย');

          await loadTrackingRecoveryRequests();
      await loadAdminDashboardSummary();
          await loadAdminDashboardSummary();

        } catch (error) {

          console.error('COMPLETE RECOVERY ERROR:', error);

          alert(error.message || 'เกิดข้อผิดพลาดในการบันทึก');

          completeButton.disabled = false;
          completeButton.textContent = 'ทำเครื่องหมายว่าส่งรหัสแล้ว';

        }

      });

      infoBox.append(
        copyButton,
        completeButton
      );

      card.appendChild(infoBox);

    } catch (error) {

      console.error('GENERATE TRACKING TOKEN ERROR:', error);

      alert(error.message || 'เกิดข้อผิดพลาดในการเรียกรหัส');

      generateButton.disabled = false;
      generateButton.textContent = 'เรียกรหัส Tracking Token';

    }

  });

  card.appendChild(generateButton);

}

      
      // ปุ่มค้นหาและเชื่อมออเดอร์
      if (item.status === 'pending' && !item.order_id) {

        const searchButton = document.createElement('button');

        searchButton.type = 'button';
        searchButton.textContent = 'ค้นหาออเดอร์จากเบอร์โทร';

        searchButton.style.marginTop = '12px';

        searchButton.addEventListener('click', () => {
          searchRecoveryOrder(item, card);
        });

        card.appendChild(searchButton);

      }


      // ปุ่มอนุมัติคำขอ เมื่อเชื่อมกับออเดอร์แล้ว
if (item.status === 'pending' && item.order_id && item.order) {

  const approveButton = document.createElement('button');

  approveButton.type = 'button';
  approveButton.textContent = 'อนุมัติคำขอ';

  approveButton.addEventListener('click', async () => {

    const confirmed = confirm(
      `ยืนยันอนุมัติคำขอหมายเลข ${item.id}\n` +
      `ออเดอร์: ${item.order.order_number}\n\n` +
      `กรุณาตรวจสอบชื่อและเบอร์โทรศัพท์ก่อนอนุมัติค่ะ`
    );

    if (!confirmed) return;

    approveButton.disabled = true;
    approveButton.textContent = 'กำลังอนุมัติ...';

    try {

      const { data, error } = await supabaseClient.functions.invoke(
        'admin-link-tracking-recovery',
        {
          body: {
            action: 'approve',
            request_id: item.id
          }
        }
      );

      if (error) {
        throw new Error(error.message || 'อนุมัติคำขอไม่สำเร็จ');
      }

      if (!data || !data.success) {
        throw new Error(data?.message || 'อนุมัติคำขอไม่สำเร็จ');
      }

      alert('อนุมัติคำขอเรียบร้อยแล้วค่ะ');

      await loadTrackingRecoveryRequests();

    } catch (error) {

      console.error('APPROVE RECOVERY ERROR:', error);

      alert(error.message || 'เกิดข้อผิดพลาดในการอนุมัติ');

      approveButton.disabled = false;
      approveButton.textContent = 'อนุมัติคำขอ';

    }

  });

  card.appendChild(approveButton);

}

      // =====================================
// ปุ่มปฏิเสธคำขอกู้คืน
// =====================================

if (item.status === 'pending') {

  const rejectButton = document.createElement('button');

  rejectButton.type = 'button';
  rejectButton.textContent = 'ปฏิเสธคำขอ';
  rejectButton.style.marginTop = '12px';
  rejectButton.style.marginLeft = '8px';

  rejectButton.addEventListener('click', async () => {

    const reason = prompt(
      `ระบุเหตุผลในการปฏิเสธคำขอหมายเลข ${item.id}`
    );

    if (reason === null) return;

    if (!reason.trim()) {
      alert('กรุณาระบุเหตุผลในการปฏิเสธค่ะ');
      return;
    }

    if (reason.trim().length > 500) {
      alert('เหตุผลต้องไม่เกิน 500 ตัวอักษรค่ะ');
      return;
    }

    const confirmed = confirm(
      `ยืนยันปฏิเสธคำขอหมายเลข ${item.id} หรือไม่?\n\n` +
      `เหตุผล: ${reason.trim()}`
    );

    if (!confirmed) return;

    rejectButton.disabled = true;
    rejectButton.textContent = 'กำลังบันทึก...';

    try {

      const { data, error } = await supabaseClient.functions.invoke(
        'admin-link-tracking-recovery',
        {
          body: {
            action: 'reject',
            request_id: item.id,
            reason: reason.trim()
          }
        }
      );

      if (error) {
        throw new Error(error.message || 'ปฏิเสธคำขอไม่สำเร็จ');
      }

      if (!data || !data.success) {
        throw new Error(data?.message || 'ปฏิเสธคำขอไม่สำเร็จ');
      }

      alert('ปฏิเสธคำขอเรียบร้อยแล้วค่ะ');

      await loadTrackingRecoveryRequests();

    } catch (error) {

      console.error('REJECT RECOVERY ERROR:', error);

      alert(error.message || 'เกิดข้อผิดพลาดในการปฏิเสธคำขอ');

      rejectButton.disabled = false;
      rejectButton.textContent = 'ปฏิเสธคำขอ';

    }

  });

  card.appendChild(rejectButton);
}
      
  requestList.appendChild(card);

    });

  } catch (error) {

    console.error('LOAD TRACKING RECOVERY ERROR:', error);

    statusBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการโหลดคำขอกู้คืน';

  }
}


// ===== SEARCH ORDER FOR RECOVERY =====
async function searchRecoveryOrder(item, card) {

  const oldResult = card.querySelector('.recovery-order-results');

  if (oldResult) oldResult.remove();

  const resultBox = document.createElement('div');
  resultBox.className = 'recovery-order-results';

  resultBox.style.cssText = `
    margin-top:12px;
    padding:12px;
    border:1px solid #eadfd8;
    border-radius:10px;
    background:#fffaf7;
  `;

  resultBox.textContent = 'กำลังค้นหาออเดอร์...';
  card.appendChild(resultBox);

  try {

    const { data, error } =
      await supabaseClient.functions.invoke(
        'admin-tracking-recovery',
        {
          body: {
            action: 'search_orders',
            request_id: item.id
          }
        }
      );

    if (error) {
      console.error('SEARCH RECOVERY ORDER ERROR:', error);
      throw new Error(error.message || 'ไม่สามารถค้นหาออเดอร์ได้');
    }

    if (!data?.success) {
      throw new Error(data?.message || 'ไม่สามารถค้นหาออเดอร์ได้');
    }

    resultBox.replaceChildren();

    const heading = document.createElement('strong');
    heading.textContent = 'ผลการค้นหาออเดอร์';
    resultBox.appendChild(heading);

    const orders = data.orders || [];

    if (orders.length === 0) {

      const empty = document.createElement('p');
      empty.textContent = 'ไม่พบออเดอร์จากเบอร์โทรนี้';
      resultBox.appendChild(empty);

      return;
    }

    orders.forEach(order => {

      const orderBox = document.createElement('div');

      orderBox.style.cssText = `
        padding:12px 0;
        border-bottom:1px solid #eadfd8;
      `;

      const info = document.createElement('p');

      info.textContent =
        `${order.order_number} · ${order.recipient_name} · ` +
        `${order.recipient_phone} · ` +
        `${Number(order.grand_total).toLocaleString('th-TH')} บาท`;

      orderBox.appendChild(info);

      const selectButton = document.createElement('button');

      selectButton.type = 'button';
      selectButton.textContent = 'เชื่อมกับคำขอนี้';

      selectButton.addEventListener('click', async () => {

        const confirmed = window.confirm(
          `ยืนยันเชื่อมคำขอหมายเลข ${item.id} ` +
          `กับออเดอร์ ${order.order_number} หรือไม่?`
        );

        if (!confirmed) return;

        selectButton.disabled = true;
        selectButton.textContent = 'กำลังเชื่อม...';

        try {

          const { data: linkData, error: linkError } =
            await supabaseClient.functions.invoke(
              'admin-link-tracking-recovery',
              {
                body: {
                  request_id: item.id,
                  order_id: order.id
                }
              }
            );

          if (linkError) throw linkError;

          if (!linkData?.success) {
            throw new Error(
              linkData?.message || 'ไม่สามารถเชื่อมออเดอร์ได้'
            );
          }

          window.alert('เชื่อมคำขอกับออเดอร์เรียบร้อยแล้วค่ะ');

          await loadTrackingRecoveryRequests();

        } catch (error) {

          console.error('LINK RECOVERY ORDER ERROR:', error);

          window.alert(
            error.message || 'เกิดข้อผิดพลาดในการเชื่อมออเดอร์'
          );

          selectButton.disabled = false;
          selectButton.textContent = 'เชื่อมกับคำขอนี้';

        }

      });

      orderBox.appendChild(selectButton);
      resultBox.appendChild(orderBox);

    });

  } catch (error) {

    console.error('SEARCH RECOVERY ORDER ERROR:', error);

    resultBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการค้นหาออเดอร์';

  }

}
// ===== END SEARCH ORDER FOR RECOVERY =====
  
// ===== ADMIN ORDER DETAIL =====
async function reviewAdminPaymentSubmission(submissionId, decision, orderId, actionButtons) {
  let adminNote = '';
  if (decision === 'approve') {
    if (!window.confirm('ยืนยันว่าตรวจสอบสลิปแล้วและยอดเงินถูกต้อง เพื่อยืนยันการชำระเงินและส่งออเดอร์เข้าสู่คิวดำเนินการหรือไม่?')) return;
  } else {
    const reason = window.prompt('ระบุเหตุผลที่ปฏิเสธหลักฐานการชำระเงิน');
    if (reason === null) return;
    adminNote = reason.trim();
    if (!adminNote) {
      window.alert('กรุณาระบุเหตุผลในการปฏิเสธหลักฐานค่ะ');
      return;
    }
  }

  const buttons = actionButtons ? [...actionButtons.querySelectorAll('button')] : [];
  buttons.forEach(button => { button.disabled = true; });
  try {
    const { data, error } = await supabaseClient.functions.invoke('admin-update-order-status', {
      body: {
        action: 'review_payment_submission',
        submission_id: submissionId,
        decision,
        admin_note: adminNote
      }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'ไม่สามารถบันทึกผลการตรวจสอบได้');
    window.alert(data.message || 'บันทึกผลการตรวจสอบหลักฐานแล้วค่ะ');
    await loadAdminOrderDetail(orderId);
    await loadAdminOrders('active', window.currentAdminOrderStatusFilter || '');
    await loadAdminDashboardSummary();
  } catch (error) {
    console.error('ADMIN PAYMENT REVIEW ERROR:', error);
    window.alert(error.message || 'เกิดข้อผิดพลาดในการตรวจสอบหลักฐาน');
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function loadAdminOrderDetail(orderId) {
  const detailBox = document.getElementById('admin-order-detail');

  detailBox.textContent = 'กำลังโหลดรายละเอียดคำสั่งซื้อ...';
  detailBox.scrollIntoView({ behavior: 'smooth', block: 'start' });

  try {
    const { data, error } = await supabaseClient.functions.invoke(
      'admin-order-detail',
      {
        body: { order_id: orderId }
      }
    );

    if (error) {
      console.error('ORDER DETAIL ERROR:', error);
      throw new Error(error.message || 'ไม่สามารถโหลดรายละเอียดได้');
    }

    if (!data || !data.success) {
      throw new Error(data?.message || 'ไม่พบข้อมูลคำสั่งซื้อ');
    }

    const {
  order,
  items,
  history,
  paymentSubmissions = [],
  readyMadeBouquetSnapshots = [],
  productSetSnapshots = [],
  craftedProductSnapshots = []
} = data;

// ตรวจสอบข้อมูลการแจ้งชำระเงินที่ได้รับจาก Server
console.log('PAYMENT SUBMISSIONS FROM SERVER:', paymentSubmissions);

detailBox.replaceChildren();

    // ===== HELPER FUNCTIONS =====

    const money = value =>
      Number(value || 0).toLocaleString('th-TH');

    const dateFormat = value =>
      value
        ? new Date(value).toLocaleString('th-TH')
        : '-';

    function element(tag, text, className = '') {
      const el = document.createElement(tag);

      if (text !== undefined && text !== null) {
        el.textContent = text;
      }

      if (className) el.className = className;

      return el;
    }

    function section(title, subtitle = '') {
      const box = element('section', '', 'admin-detail-section');

      const heading = element('div', '', 'admin-detail-heading');
      heading.appendChild(element('h3', title));

      if (subtitle) {
        heading.appendChild(element('p', subtitle));
      }

      box.appendChild(heading);

      return box;
    }

    function infoCard(label, value) {
      const box = element('div', '', 'admin-info-card');

      box.appendChild(element('span', label));
      box.appendChild(element('strong', value || '-'));

      return box;
    }

    function statusLabel(status) {
      const labels = {
        pending: 'รอดำเนินการ',
        confirmed: 'ยืนยันคำสั่งซื้อ',
        awaiting_payment: 'รอชำระเงิน',
        payment_confirmed: 'ยืนยันการชำระเงิน',
        preparing: 'กำลังจัดทำช่อดอกไม้',
        quality_check: 'ตรวจสอบคุณภาพ',
        packed: 'แพ็กด้วยความรัก',
        shipped: 'จัดส่งแล้ว',
        delivered: 'จัดส่งสำเร็จ'
      };

      return labels[status] || status || '-';
    }

    // ===== MAIN WRAPPER =====

    const wrapper = element('div', '', 'admin-order-detail-card');

    // ===== ORDER HEADER =====

    const header = element('div', '', 'admin-detail-header');

    const headerLeft = element('div');

    headerLeft.appendChild(
      element('span', 'ORDER DETAILS', 'admin-detail-eyebrow')
    );

    headerLeft.appendChild(
      element('h2', order.order_number)
    );

    headerLeft.appendChild(
      element('p', `วันที่สั่งซื้อ ${dateFormat(order.created_at)}`)
    );

    const badge = element(
      'span',
      statusLabel(order.status),
      'admin-order-status-badge'
    );
    badge.classList.add('admin-status-' + String(order.status || '').replace(/[^a-z0-9_-]/gi, ''));

   header.append(headerLeft, badge);
wrapper.appendChild(header);

// ===== ORDER BILL ACTIONS =====
const billActions = element('div', '', 'admin-bill-actions');

const viewBillButton = element(
  'button',
  'View Order Bill · ดูใบสั่งซื้อ',
  'admin-bill-view-button'
);
viewBillButton.type = 'button';

const printBillButton = element(
  'button',
  'Print / Save as PDF',
  'admin-bill-print-button'
);
printBillButton.type = 'button';

billActions.append(viewBillButton, printBillButton);
wrapper.appendChild(billActions);

    // ===== ADMIN SAVED ORDER BILL =====

const adminBillPage = element('section');
adminBillPage.id = 'adminSavedOrderBill';
adminBillPage.hidden = true;

adminBillPage.innerHTML = `
  <div class="admin-saved-bill">
    <header class="bill-header">
      <img
        src="images/LOGO_ravvee1997_black.jpg"
        alt="ravvee1997"
        class="bill-logo"
      >
      <p class="bill-brand-sub">HANDMADE BEADED FLOWERS</p>

      <div class="bill-title">
        <span>YOUR BOUQUET ORDER</span>
        <h1>Order Details</h1>
        <p>รายละเอียดคำสั่งซื้อ</p>
      </div>

      <div class="bill-order-number">
        <span>ORDER NUMBER</span>
        <strong id="adminSavedBillOrderNumber">-</strong>
      </div>

      <p id="adminSavedBillDate"></p>
    </header>

    <section class="bill-section">
      <div class="bill-section-heading">
        <span>01 / ORDER DETAILS</span>
        <h2>รายการสินค้า</h2>
      </div>
      <div id="adminSavedBillFlowerItems"></div>
      <div id="adminSavedBillReadyMadeBouquetItems"></div>
      <div id="adminSavedBillCraftedProductItems"></div>
      <div id="adminSavedBillProductSetItems"></div>
      <div id="adminSavedBillWrappingItems"></div>
      <div id="adminSavedBillProductSubtotal"></div>
    </section>

    <section class="bill-section">
      <div class="bill-section-heading">
        <span>02 / DISCOUNT</span>
        <h2>ส่วนลด</h2>
      </div>
      <div id="adminSavedBillDiscount"></div>
    </section>

    <section class="bill-section">
      <div class="bill-section-heading">
        <span>03 / SHIPPING DETAILS</span>
        <h2>รายละเอียดค่าจัดส่ง</h2>
      </div>
      <div id="adminSavedBillShipping"></div>
      <div class="bill-subtotal-row">
        <span>รวมค่าจัดส่ง</span>
        <strong id="adminSavedBillShippingTotal">-</strong>
      </div>
    </section>

    <section class="bill-total-section">
      <span>ORDER TOTAL</span>
      <p>ยอดสุทธิ</p>
      <strong id="adminSavedBillGrandTotal">-</strong>
    </section>

    <section class="bill-section">
      <div class="bill-section-heading">
        <span>04 / DELIVERY INFORMATION</span>
        <h2>ข้อมูลผู้รับและที่อยู่จัดส่ง</h2>
      </div>
      <div id="adminSavedBillCustomer"></div>
    </section>

    <p class="bill-footer-note">
      Thank you for choosing ravvee1997 ♡
    </p>
  </div>

  <div class="admin-saved-bill-actions">
    <button type="button" id="adminSavedBillBack">
      กลับไปหน้ารายละเอียดออเดอร์
    </button>
          
    <button type="button" id="adminSavedBillPrint">
      Print · พิมพ์ใบสั่งซื้อ
    </button>
  </div>
`;
  
// สร้างแถวข้อมูลในใบสั่งซื้อ
function addAdminBillRow(container, label, value, className = '') {
  if (value === null || value === undefined || value === '') return;

  const row = document.createElement('div');
  row.className = className || 'bill-customer-row';

  const labelElement = document.createElement('span');
  labelElement.textContent = label;

  const valueElement = document.createElement('span');
  valueElement.textContent = value;

  row.append(labelElement, valueElement);
  container.appendChild(row);
}

// แสดงข้อมูลจากออเดอร์ที่บันทึกไว้
function renderAdminSavedBill() {
  const billMoney = value =>
    `${Number(value || 0).toLocaleString('th-TH')} บาท`;

  const setBillText = (id, value) => {
    const target = adminBillPage.querySelector(`#${id}`);
    if (target) target.textContent = value ?? '-';
  };

  setBillText('adminSavedBillOrderNumber', order.order_number || '-');

  const orderDate = order.created_at
    ? new Date(order.created_at).toLocaleString('th-TH', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '-';

  setBillText('adminSavedBillDate', orderDate);

  const flowerContainer =
    adminBillPage.querySelector('#adminSavedBillFlowerItems');

  const bouquetContainer =
    adminBillPage.querySelector('#adminSavedBillReadyMadeBouquetItems');

  const craftedContainer =
    adminBillPage.querySelector('#adminSavedBillCraftedProductItems');

  const productSetContainer =
    adminBillPage.querySelector('#adminSavedBillProductSetItems');

  const wrappingContainer =
    adminBillPage.querySelector('#adminSavedBillWrappingItems');

  const subtotalContainer =
    adminBillPage.querySelector('#adminSavedBillProductSubtotal');

  const discountContainer =
    adminBillPage.querySelector('#adminSavedBillDiscount');

  const shippingContainer =
    adminBillPage.querySelector('#adminSavedBillShipping');

  const customerContainer =
    adminBillPage.querySelector('#adminSavedBillCustomer');

  [
    flowerContainer,
    bouquetContainer,
    craftedContainer,
    productSetContainer,
    wrappingContainer,
    subtotalContainer,
    discountContainer,
    shippingContainer,
    customerContainer
  ].forEach(container => container.replaceChildren());

  // เปลี่ยนเป็น 2 คอลัมน์เมื่อมีสินค้าเกิน 10 รายการ
adminBillPage.classList.toggle(
  'admin-bill-two-columns',
  items.length > 10
);
  
  // รายการสินค้า
  items.forEach(item => {
    const row = document.createElement('div');
    row.className = 'bill-product-row';

    const description = document.createElement('div');

    const name = document.createElement('strong');
    name.textContent = item.product_name || 'สินค้า';

    const details = document.createElement('div');
    details.textContent = [
      item.size ? `ขนาด ${item.size}` : '',
      item.color ? `สี ${item.color}` : '',
      `จำนวน ${item.quantity} ${item.unit || 'ชิ้น'}`
    ].filter(Boolean).join(' · ');

    description.append(name, details);

    if (item.item_type === 'wrapping' && item.item_details?.bouquet_name) {
      const linkedBouquet = document.createElement('small');
      linkedBouquet.textContent = 'สำหรับ ' + item.item_details.bouquet_name + ' · ' + (item.item_details.bouquet_wrapping_slot || '');
      description.appendChild(linkedBouquet);
    }

    if (item.item_type === 'ready_made_bouquet') {
      const snapshot = readyMadeBouquetSnapshots.find(row =>
        String(row.order_item_id) === String(item.id)
      );
      if (snapshot) {
        const costDetails = document.createElement('small');
        const margin = Number(snapshot.retail_total || 0) - Number(snapshot.recipe_cost_total || 0);
        costDetails.textContent =
          'สูตร v' + snapshot.recipe_version +
          ' · ต้นทุน/ช่อ ' + billMoney(snapshot.recipe_cost_per_bouquet) +
          ' · ต้นทุนรวม ' + billMoney(snapshot.recipe_cost_total) +
          ' · ส่วนต่างก่อนส่วนลดและค่าใช้จ่ายอื่น ' + billMoney(margin);
        description.appendChild(costDetails);

        const recipeComponents = Array.isArray(snapshot.recipe_snapshot?.components)
          ? snapshot.recipe_snapshot.components
          : [];
        if (recipeComponents.length) {
          const recipeDetails = document.createElement('small');
          recipeDetails.textContent = 'ส่วนประกอบ: ' + recipeComponents.map(component => {
            const originalColor = String(component.original_color || component.color || '');
            const selectedColor = String(component.selected_color || component.color || '');
            const colorText = originalColor === selectedColor
              ? (selectedColor ? ' · ' + selectedColor : '')
              : ' · ' + escapeBillHTML(originalColor) + ' → ' + escapeBillHTML(selectedColor);
            return (component.flower_name || component.flower_slug) + ' · ' +
              (component.size || '-') + colorText +
              ' × ' + Number(component.quantity || 0);
          }).join(' / ');
          description.appendChild(recipeDetails);
        }
        const wrappingComponents = Array.isArray(snapshot.recipe_snapshot?.wrapping_components)
          ? snapshot.recipe_snapshot.wrapping_components
          : [];
        if (wrappingComponents.length) {
          const wrappingDetails = document.createElement('small');
          wrappingDetails.textContent = 'วัสดุห่อ: ' + wrappingComponents.map(component =>
            (component.label || 'วัสดุห่อ') + ' · ' +
            (component.is_material_customized
              ? (component.default_material_name || 'วัสดุต้นฉบับ') + ' → ' + (component.material_name || '')
              : (component.material_name || '')) +
            (component.color ? ' · ' + (component.is_color_customized
              ? (component.default_color || '') + ' → ' + component.color
              : component.color) : '') +
            ' × ' + Number(component.quantity_per_bouquet || 0)
          ).join(' / ');
          description.appendChild(wrappingDetails);
        }
        const changedColors = recipeComponents.some(component =>
          String(component.original_color || component.color || '') !==
          String(component.selected_color || component.color || '')
        );
        const changedWrapping = wrappingComponents.some(component =>
          component.is_material_customized || component.is_color_customized
        );
        const customizationLabels = [
          ...(changedColors ? ['ปรับแต่งสีดอกไม้'] : []),
          ...(changedWrapping ? ['ปรับแต่งวัสดุห่อ'] : [])
        ];
        if (customizationLabels.length) {
          const customizationTag = document.createElement('strong');
          customizationTag.textContent = customizationLabels.join(' · ');
          customizationTag.className = 'bill-customization-tag';
          description.appendChild(customizationTag);
        }
      }
    }

    const price = document.createElement('strong');
    price.textContent = billMoney(item.line_total);

    row.append(description, price);

    if (item.item_type === 'flower') {
      flowerContainer.appendChild(row);
    } else if (item.item_type === 'ready_made_bouquet') {
      bouquetContainer.appendChild(row);
    } else if (item.item_type === 'crafted_product') {
      craftedContainer.appendChild(row);
      const snapshot = craftedProductSnapshots.find(row => String(row.order_item_id) === String(item.id));
      if (snapshot) description.appendChild(element('small','ขั้นตอนผลิต '+snapshot.production_stages.length+' ขั้น · '+snapshot.production_standard_minutes+' นาที/ชิ้น'));
    } else if (item.item_type === 'product_set') {
      productSetContainer.appendChild(row);
      const snapshot = productSetSnapshots.find(row => String(row.order_item_id) === String(item.id));
      if (snapshot) {
        description.appendChild(element('small','สูตร v'+snapshot.component_version+' · ค่าทักษะ '+billMoney(snapshot.skill_fee)+' · ประกอบ '+snapshot.order_quantity+' ชุด'));
        const components = Array.isArray(snapshot.component_snapshot) ? snapshot.component_snapshot : [];
        if (components.length) {
          description.appendChild(element('small','ส่วนประกอบ: '+components.map(component =>
            (component.product_name || component.product_slug || 'สินค้า')+
            (component.size ? ' · '+component.size : '')+
            (component.color ? ' · '+component.color : '')+
            ' × '+Number(component.quantity||0)
          ).join(' / ')));
        }
      }
    } else if (item.item_type === 'wrapping') {
      wrappingContainer.appendChild(row);
    }
  });

  if (!flowerContainer.children.length) {
    flowerContainer.textContent = 'ไม่มีรายการดอกไม้';
  }

  if (!bouquetContainer.children.length) {
    bouquetContainer.textContent = '';
  }
  if (!craftedContainer.children.length) craftedContainer.textContent = '';
  if (!productSetContainer.children.length) productSetContainer.textContent = '';

  if (!wrappingContainer.children.length) {
    wrappingContainer.textContent = 'ไม่มีรายการวัสดุห่อ';
  }

  // ยอดสินค้า
  addAdminBillRow(
    subtotalContainer,
    'ยอดดอกไม้',
    billMoney(order.flower_subtotal),
    'bill-subtotal-row'
  );

  addAdminBillRow(
    subtotalContainer,
    'ยอดช่อสำเร็จรูป',
    billMoney(order.ready_made_bouquet_subtotal),
    'bill-subtotal-row'
  );

  addAdminBillRow(
    subtotalContainer,
    'ยอดสินค้าแฮนด์เมด',
    billMoney(order.crafted_product_subtotal),
    'bill-subtotal-row'
  );

  addAdminBillRow(
    subtotalContainer,
    'ยอดชุดสินค้า',
    billMoney(order.product_set_subtotal),
    'bill-subtotal-row'
  );

  addAdminBillRow(
    subtotalContainer,
    'ยอดวัสดุห่อ',
    billMoney(order.wrapping_subtotal),
    'bill-subtotal-row'
  );

  addAdminBillRow(
    subtotalContainer,
    'รวมค่าสินค้า',
    billMoney(order.product_subtotal),
    'bill-subtotal-row'
  );

  // ส่วนลด
  const discountAmount = Number(order.discount_amount || 0);

  discountContainer.textContent = discountAmount > 0
    ? `ส่วนลด · ${billMoney(discountAmount)}`
    : 'ไม่มีส่วนลด';

  // ค่าจัดส่ง
  const providerNames = {
    flash: 'Flash Express',
    ems: 'ไปรษณีย์ไทย EMS'
  };

  addAdminBillRow(
    shippingContainer,
    'บริษัทขนส่ง',
    providerNames[order.shipping_provider] || order.shipping_provider || '-'
  );

  addAdminBillRow(
    shippingContainer,
    'ขนาดกล่อง',
    order.box_size || '-'
  );

  addAdminBillRow(
    shippingContainer,
    'ค่าจัดส่ง',
    billMoney(order.shipping_fee)
  );

  addAdminBillRow(
    shippingContainer,
    'ค่าพื้นที่เพิ่มเติม',
    billMoney(order.shipping_surcharge)
  );

  setBillText(
    'adminSavedBillShippingTotal',
    billMoney(
      Number(order.shipping_fee || 0) +
      Number(order.shipping_surcharge || 0)
    )
  );

  setBillText(
    'adminSavedBillGrandTotal',
    billMoney(order.grand_total)
  );

  // ข้อมูลผู้รับและที่อยู่
  const customerFields = [
    ['ชื่อผู้รับ', order.recipient_name],
    ['เบอร์โทรศัพท์', order.recipient_phone],
    ['บ้านเลขที่', order.house_number],
    ['หมู่', order.village],
    ['ซอย', order.soi],
    ['ถนน', order.road],
    ['ตำบล / แขวง', order.subdistrict],
    ['อำเภอ / เขต', order.district],
    ['จังหวัด', order.province],
    ['รหัสไปรษณีย์', order.postcode],
    ['หมายเหตุจากลูกค้า', order.customer_note]
  ];

  customerFields.forEach(([label, value]) => {
    addAdminBillRow(customerContainer, label, value);
  });
}

// เปิดใบสั่งซื้อ
viewBillButton.addEventListener('click', () => {
  renderAdminSavedBill();

  wrapper.hidden = true;
  adminBillPage.hidden = false;

  adminBillPage.scrollIntoView({
    behavior: 'smooth',
    block: 'start'
  });
});
// พิมพ์ใบสั่งซื้อจากปุ่มด้านนอก
printBillButton.addEventListener('click', () => {
  renderAdminSavedBill();

  wrapper.hidden = true;
  adminBillPage.hidden = false;

  document.body.classList.add('print-admin-order-bill');

  window.print();
});
    
// กลับไปหน้ารายละเอียดออเดอร์
adminBillPage.querySelector('#adminSavedBillBack')
  .addEventListener('click', () => {
    adminBillPage.hidden = true;
    wrapper.hidden = false;

    wrapper.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  });

// พิมพ์หรือบันทึกเป็น PDF
adminBillPage.querySelector('#adminSavedBillPrint')
  .addEventListener('click', () => {
    document.body.classList.add('print-admin-order-bill');

    window.print();
  });

// ล้างโหมดพิมพ์หลังปิดหน้าต่างพิมพ์
window.addEventListener('afterprint', () => {
  document.body.classList.remove('print-admin-order-bill');
});

// ===== END ADMIN SAVED ORDER BILL =====
    
// ===== CUSTOMER INFORMATION =====

    const customerSection = section(
      'ข้อมูลผู้รับ',
      'ข้อมูลสำหรับติดต่อและจัดส่งสินค้า'
    );

    const customerGrid = element('div', '', 'admin-detail-grid');

    customerGrid.append(
      infoCard('ชื่อผู้รับ', order.recipient_name),
      infoCard('เบอร์โทรศัพท์', order.recipient_phone)
    );

    customerSection.appendChild(customerGrid);

    const address = [
      order.house_number,
      order.village ? `หมู่ ${order.village}` : '',
      order.soi ? `ซอย ${order.soi}` : '',
      order.road ? `ถนน ${order.road}` : '',
      order.subdistrict,
      order.district,
      order.province,
      order.postcode
    ].filter(Boolean).join(' ');

    const addressBox = element('div', '', 'admin-address-card');
    addressBox.appendChild(element('span', 'ที่อยู่จัดส่ง'));
    addressBox.appendChild(element('p', address || '-'));

    customerSection.appendChild(addressBox);
    wrapper.appendChild(customerSection);

    // ===== ORDER ITEMS =====

    const itemSection = section(
      'รายการสินค้า',
      `${items.length} รายการในคำสั่งซื้อนี้`
    );

    const itemGrid = element('div', '', 'admin-order-item-grid');

    if (!items.length) {
      itemGrid.appendChild(
        element('p', 'ไม่มีรายการสินค้า')
      );
    }

    items.forEach(item => {
      const itemCard = element('article', '', 'admin-order-item');

      if (item.image_url) {
        const image = element('img');
        image.src = item.image_url;
        image.alt = item.product_name || 'รูปสินค้า';
        image.loading = 'lazy';

        itemCard.appendChild(image);
      }

      const itemContent = element('div', '', 'admin-order-item-content');

      const type = item.item_type === 'flower'
        ? 'FLOWER'
        : item.item_type === 'ready_made_bouquet'
          ? 'READY-MADE BOUQUET'
          : 'WRAPPING';

      itemContent.appendChild(
        element('span', type, 'admin-detail-eyebrow')
      );

      itemContent.appendChild(
        element('h4', item.product_name || '-')
      );

      const attributes = element('div', '', 'admin-item-attributes');

      if (item.size) {
        attributes.appendChild(
          element('span', `ขนาด ${item.size}`)
        );
      }

      if (item.color) {
        attributes.appendChild(
          element('span', `สี ${item.color}`)
        );
      }

      attributes.appendChild(
        element('span', `${item.quantity} ${item.unit || 'ชิ้น'}`)
      );

      itemContent.appendChild(attributes);

      if (item.item_type === 'ready_made_bouquet') {
        const components = Array.isArray(item.item_details?.components) ? item.item_details.components : [];
        if (components.length) {
          const componentText = components.map(component => {
            const originalColor = String(component.original_color || component.selected_color || '');
            const selectedColor = String(component.selected_color || originalColor);
            const colorText = originalColor === selectedColor ? (selectedColor ? ' · ' + selectedColor : '') : ' · ' + originalColor + ' → ' + selectedColor;
            return (component.flower_name || component.flower_slug || 'ดอกไม้') + ' ' +
              (component.size || '') + colorText + ' × ' + Number(component.quantity || 0);
          }).join(' / ');
          itemContent.appendChild(element('small','ส่วนประกอบ: ' + componentText,'admin-item-attributes'));
        }
        const wrappingChoices = Array.isArray(item.item_details?.wrapping_choices) ? item.item_details.wrapping_choices : [];
        if (wrappingChoices.length) {
          const wrappingText = wrappingChoices.map(choice =>
            (choice.label || 'วัสดุห่อ') + ' · ' +
            (choice.is_material_customized
              ? (choice.default_material_name || 'วัสดุต้นฉบับ') + ' → ' + (choice.material_name || '')
              : (choice.material_name || '')) +
            (choice.color ? ' · ' + (choice.is_color_customized
              ? (choice.default_color || '') + ' → ' + choice.color
              : choice.color) : '') + ' × ' + Number(choice.quantity_per_bouquet || 0)
          ).join(' / ');
          itemContent.appendChild(element('small','วัสดุห่อ: ' + wrappingText,'admin-item-attributes'));
        }
        if (item.item_details?.customization_label) {
          itemContent.appendChild(element('strong',item.item_details.customization_label,'admin-order-status-badge'));
        }
      } else if (item.item_details?.bouquet_name && item.item_details?.bouquet_wrapping_slot) {
        itemContent.appendChild(element('small',
          'สำหรับ ' + item.item_details.bouquet_name + ' · ' + item.item_details.bouquet_wrapping_slot,
          'admin-item-attributes'
        ));
      }

      const priceRow = element('div', '', 'admin-item-price');

      priceRow.appendChild(
        element('span', `ราคา ${money(item.unit_price)} บาท/หน่วย`)
      );

      priceRow.appendChild(
        element('strong', `${money(item.line_total)} บาท`)
      );

      itemContent.appendChild(priceRow);

      itemCard.appendChild(itemContent);
      itemGrid.appendChild(itemCard);
    });


    itemSection.appendChild(itemGrid);
    wrapper.appendChild(itemSection);

    // ===== ORDER AMENDMENT REQUEST (OWNER ONLY) =====
    const amendmentSection = section(
      'แก้ไขคำสั่งซื้อ',
      'ปรับรายการสินค้าและค่าจัดส่ง พร้อมตรวจสอบยอดใหม่ก่อนส่งคำขออนุมัติ'
    );
    const amendmentToggle = element('button', '＋ แสดงส่วนแก้ไขคำสั่งซื้อ', 'admin-amendment-toggle');
    amendmentToggle.type = 'button';
    amendmentToggle.setAttribute('aria-expanded', 'false');
    amendmentSection.querySelector('.admin-detail-heading').appendChild(amendmentToggle);

    const amendmentStatus = element('p', '', 'admin-amendment-message');
    const hasReadyMadeBouquetItems = items.some(item => item.item_type === 'ready_made_bouquet');
    if (hasReadyMadeBouquetItems) {
      amendmentToggle.disabled = true;
      amendmentToggle.textContent = 'ยังไม่เปิดแก้ไขออเดอร์ที่มีช่อสำเร็จรูป';
      amendmentStatus.textContent = 'เพื่อป้องกันการเปลี่ยนสูตรและงานผลิตโดยไม่ตั้งใจ การแก้ไขรายการออเดอร์ที่มีช่อสำเร็จรูปจะยังไม่เปิดใช้งาน';
    }
    const amendmentEditor = element('div', '', 'admin-amendment-editor');
    amendmentEditor.hidden = true;
    amendmentToggle.addEventListener('click', () => {
      const isOpening = amendmentEditor.hidden;
      amendmentEditor.hidden = !isOpening;
      amendmentToggle.textContent = isOpening
        ? '－ ซ่อนส่วนแก้ไขคำสั่งซื้อ'
        : '＋ แสดงส่วนแก้ไขคำสั่งซื้อ';
      amendmentToggle.setAttribute('aria-expanded', String(isOpening));
    });
    amendmentEditor.appendChild(element('p',
      'การแก้ไขในส่วนนี้ยังไม่เปลี่ยนคำสั่งซื้อจริง จนกว่าเจ้าของร้านจะตรวจสอบและอนุมัติคำขอ',
      'admin-amendment-help'
    ));
    const amendmentRows = element('div', '', 'admin-amendment-rows');
    const flowerRowsBox = element('div', '', 'admin-amendment-group');
    flowerRowsBox.appendChild(element('h4', 'รายการดอกไม้'));
    const flowerRowsList = element('div', '', 'admin-amendment-row-list');
    const addFlowerButton = element('button', '＋ เพิ่มดอกไม้', 'admin-amendment-add');
    addFlowerButton.type = 'button';
    flowerRowsBox.append(flowerRowsList, addFlowerButton);

    const wrappingRowsBox = element('div', '', 'admin-amendment-group');
    wrappingRowsBox.appendChild(element('h4', 'วัสดุห่อ'));
    const wrappingRowsList = element('div', '', 'admin-amendment-row-list');
    const addWrappingButton = element('button', '＋ เพิ่มวัสดุห่อ', 'admin-amendment-add');
    addWrappingButton.type = 'button';
    wrappingRowsBox.append(wrappingRowsList, addWrappingButton);

    const amendmentOptions = element('div', '', 'admin-amendment-options');
    const shippingLabel = element('label', 'บริษัทขนส่ง');
    const shippingSelect = element('select');
    shippingSelect.className = 'admin-amendment-control';
    shippingLabel.appendChild(shippingSelect);
    const reasonLabel = element('label', 'เหตุผลในการแก้ไข (จำเป็น)');
    const reasonInput = element('textarea');
    reasonInput.rows = 3;
    reasonInput.maxLength = 1000;
    reasonInput.placeholder = 'ระบุเหตุผลหรือรายละเอียดการแก้ไข';
    reasonInput.className = 'admin-amendment-control';
    reasonLabel.appendChild(reasonInput);
    amendmentOptions.append(shippingLabel, reasonLabel);

    const amendmentActions = element('div', '', 'admin-amendment-actions');
    const previewButton = element('button', 'ดูตัวอย่างยอดใหม่', 'admin-amendment-preview');
    previewButton.type = 'button';
    const resetButton = element('button', 'ยกเลิกการเปลี่ยนแปลง', 'admin-amendment-reset');
    resetButton.type = 'button';
    const requestButton = element('button', 'ส่งคำขออนุมัติ', 'admin-amendment-submit');
    requestButton.type = 'button';
    requestButton.disabled = true;
    amendmentActions.append(resetButton, previewButton, requestButton);

    const previewBox = element('div', '', 'admin-amendment-preview-box');
    previewBox.hidden = true;
    const amendmentHistory = element('div', '', 'admin-amendment-history');
    amendmentEditor.append(
      amendmentRows,
      amendmentOptions,
      amendmentActions,
      amendmentStatus,
      previewBox,
      amendmentHistory
    );
    amendmentRows.append(flowerRowsBox, wrappingRowsBox);
    amendmentSection.appendChild(amendmentEditor);
    wrapper.appendChild(amendmentSection);

    let amendmentFlowers = [];
    let amendmentWrapping = [];
    let amendmentPreviewReady = false;
    let amendmentCatalogReady = false;

    const amendmentMoney = value => `${Number(value || 0).toLocaleString('th-TH')} บาท`;
    const amendmentCall = async body => {
      const result = await supabaseClient.functions.invoke('admin-order-amendments', { body });
      if (result.error) throw new Error(result.error.message || 'เรียกใช้ระบบแก้ไขออเดอร์ไม่สำเร็จ');
      if (!result.data?.success) throw new Error(result.data?.error || result.data?.message || 'ดำเนินการไม่สำเร็จ');
      return result.data;
    };
    const amendmentChanged = () => {
      amendmentPreviewReady = false;
      requestButton.disabled = true;
      previewBox.hidden = true;
      amendmentStatus.textContent = 'มีการเปลี่ยนแปลงข้อมูล กรุณาดูตัวอย่างยอดใหม่อีกครั้ง';
    };
    const addSelectOption = (select, value, label) => {
      const option = element('option', label);
      option.value = value;
      select.appendChild(option);
    };
    const makeAmendmentSelect = (options, value, placeholder) => {
      const select = element('select');
      select.className = 'admin-amendment-control';
      addSelectOption(select, '', placeholder);
      options.forEach(option => addSelectOption(select, String(option.value), option.label));
      if (value && !Array.from(select.options).some(option => option.value === String(value))) {
        addSelectOption(select, String(value), String(value));
      }
      select.value = value == null ? '' : String(value);
      return select;
    };

    try {
      const [flowerResult, wrappingResult, shippingResult] = await Promise.all([
        supabaseClient.from('flowers').select('slug,name_th,name_en,sizes,colors').eq('is_active', true).order('display_order'),
        supabaseClient.from('wrapping_materials').select('slug,name,colors,price').order('name'),
        supabaseClient.from('shipping_settings').select('provider,is_enabled').eq('is_enabled', true)
      ]);
      if (flowerResult.error) throw flowerResult.error;
      if (wrappingResult.error) throw wrappingResult.error;
      if (shippingResult.error) throw shippingResult.error;
      amendmentFlowers = flowerResult.data || [];
      amendmentWrapping = wrappingResult.data || [];
      const providers = shippingResult.data || [];
      providers.forEach(provider => addSelectOption(
        shippingSelect,
        provider.provider,
        provider.provider === 'flash' ? 'Flash Express' : provider.provider === 'ems' ? 'ไปรษณีย์ไทย EMS' : provider.provider
      ));
      if (!providers.some(provider => provider.provider === order.shipping_provider)) {
        addSelectOption(shippingSelect, order.shipping_provider, order.shipping_provider || 'บริษัทขนส่งเดิม');
      }
      shippingSelect.value = order.shipping_provider || (providers[0]?.provider || '');
      amendmentCatalogReady = true;
    } catch (catalogError) {
      amendmentStatus.textContent = 'โหลดรายการสินค้าเพื่อแก้ไขไม่สำเร็จ: ' + (catalogError.message || 'กรุณาลองใหม่');
      previewButton.disabled = true;
      addFlowerButton.disabled = true;
      addWrappingButton.disabled = true;
    }

    const buildFlowerRow = (item = {}) => {
      const row = element('div', '', 'admin-amendment-row');
      const product = makeAmendmentSelect(
        amendmentFlowers.map(f => ({ value: f.slug, label: f.name_th || f.name_en || f.slug })),
        item.product_slug,
        'เลือกดอกไม้'
      );
      const size = makeAmendmentSelect([], item.size, 'เลือกขนาด');
      const color = makeAmendmentSelect([], item.color, 'เลือกสี');
      const quantity = element('input');
      quantity.type = 'number';
      quantity.min = '1';
      quantity.max = '1000';
      quantity.step = '1';
      quantity.value = String(item.quantity || 1);
      quantity.className = 'admin-amendment-control admin-amendment-quantity';
      quantity.setAttribute('aria-label', 'จำนวนดอกไม้');
      const remove = element('button', 'ลบ', 'admin-amendment-remove');
      remove.type = 'button';

      const refreshAttributes = (keepValues = true) => {
        const flower = amendmentFlowers.find(f => f.slug === product.value);
        const oldSize = keepValues ? size.value : '';
        const oldColor = keepValues ? color.value : '';
        size.replaceChildren();
        color.replaceChildren();
        addSelectOption(size, '', 'เลือกขนาด');
        addSelectOption(color, '', 'เลือกสี');
        (Array.isArray(flower?.sizes) ? flower.sizes : []).forEach(s => addSelectOption(size, s.name, `${s.name} · ${Number(s.price || 0).toLocaleString('th-TH')} บาท`));
        (Array.isArray(flower?.colors) ? flower.colors : []).forEach(c => addSelectOption(color, c, c));
        if (oldSize && !Array.from(size.options).some(o => o.value === oldSize)) addSelectOption(size, oldSize, oldSize);
        if (oldColor && !Array.from(color.options).some(o => o.value === oldColor)) addSelectOption(color, oldColor, oldColor);
        size.value = oldSize;
        color.value = oldColor;
      };
      refreshAttributes(true);
      product.addEventListener('change', () => { refreshAttributes(false); amendmentChanged(); });
      [size, color, quantity].forEach(control => control.addEventListener('change', amendmentChanged));
      remove.addEventListener('click', () => { row.remove(); amendmentChanged(); });
      row.append(product, size, color, quantity, remove);
      return row;
    };

    const buildWrappingRow = (item = {}) => {
      const row = element('div', '', 'admin-amendment-row');
      const product = makeAmendmentSelect(
        amendmentWrapping.map(w => ({ value: w.slug, label: w.name })),
        item.product_slug,
        'เลือกวัสดุห่อ'
      );
      const material = amendmentWrapping.find(w => w.slug === item.product_slug);
      const colors = makeAmendmentSelect(
        (Array.isArray(material?.colors) ? material.colors : []).map(c => ({ value: c, label: c })),
        item.color,
        'เลือกสี (ถ้ามี)'
      );
      const quantity = element('input');
      quantity.type = 'number';
      quantity.min = '1';
      quantity.max = '1000';
      quantity.step = '1';
      quantity.value = String(item.quantity || 1);
      quantity.className = 'admin-amendment-control admin-amendment-quantity';
      quantity.setAttribute('aria-label', 'จำนวนวัสดุห่อ');
      const remove = element('button', 'ลบ', 'admin-amendment-remove');
      remove.type = 'button';
      product.addEventListener('change', () => {
        const selected = amendmentWrapping.find(w => w.slug === product.value);
        colors.replaceChildren();
        addSelectOption(colors, '', 'เลือกสี (ถ้ามี)');
        (Array.isArray(selected?.colors) ? selected.colors : []).forEach(c => addSelectOption(colors, c, c));
        amendmentChanged();
      });
      [colors, quantity].forEach(control => control.addEventListener('change', amendmentChanged));
      remove.addEventListener('click', () => { row.remove(); amendmentChanged(); });
      row.append(product, colors, quantity, remove);
      return row;
    };

    const initialFlowers = items.filter(item => item.item_type === 'flower');
    const initialWrapping = items.filter(item => item.item_type === 'wrapping');
    initialFlowers.forEach(item => flowerRowsList.appendChild(buildFlowerRow(item)));
    initialWrapping.forEach(item => wrappingRowsList.appendChild(buildWrappingRow(item)));
    addFlowerButton.addEventListener('click', () => {
      flowerRowsList.appendChild(buildFlowerRow());
      amendmentChanged();
    });
    addWrappingButton.addEventListener('click', () => {
      wrappingRowsList.appendChild(buildWrappingRow());
      amendmentChanged();
    });
    shippingSelect.addEventListener('change', amendmentChanged);
    reasonInput.addEventListener('input', amendmentChanged);

    resetButton.addEventListener('click', () => {
      if (!window.confirm('ยกเลิกการเปลี่ยนแปลงที่กำลังแก้ไข และคืนข้อมูลเป็นออเดอร์เดิมหรือไม่?')) return;
      flowerRowsList.replaceChildren();
      wrappingRowsList.replaceChildren();
      initialFlowers.forEach(item => flowerRowsList.appendChild(buildFlowerRow(item)));
      initialWrapping.forEach(item => wrappingRowsList.appendChild(buildWrappingRow(item)));
      shippingSelect.value = order.shipping_provider || '';
      reasonInput.value = '';
      previewBox.replaceChildren();
      previewBox.hidden = true;
      amendmentPreviewReady = false;
      requestButton.disabled = true;
      amendmentStatus.textContent = 'คืนข้อมูลเป็นออเดอร์เดิมแล้ว';
    });

    const collectAmendmentItems = () => {
      const flowers = Array.from(flowerRowsList.children).map(row => {
        const controls = row.querySelectorAll('select, input');
        return {
          product_slug: controls[0].value,
          size: controls[1].value,
          color: controls[2].value,
          quantity: Number(controls[3].value)
        };
      });
      const wrapping = Array.from(wrappingRowsList.children).map(row => {
        const controls = row.querySelectorAll('select, input');
        return {
          product_slug: controls[0].value,
          color: controls[1].value,
          quantity: Number(controls[2].value),
          unit: 'ชิ้น'
        };
      });
      if (!flowers.length) throw new Error('ต้องมีดอกไม้อย่างน้อย 1 รายการ');
      if (flowers.some(x => !x.product_slug || !x.size || !x.color || !Number.isInteger(x.quantity) || x.quantity < 1)) {
        throw new Error('กรุณาเลือกชนิด ขนาด สี และจำนวนดอกไม้ให้ครบ');
      }
      if (wrapping.some(x => !x.product_slug || !Number.isInteger(x.quantity) || x.quantity < 1)) {
        throw new Error('กรุณาเลือกวัสดุห่อและจำนวนให้ครบ');
      }
      return { flowers, wrapping };
    };

    previewButton.addEventListener('click', async () => {
      if (!amendmentCatalogReady) return;
      previewButton.disabled = true;
      previewButton.textContent = 'กำลังคำนวณ...';
      requestButton.disabled = true;
      amendmentStatus.textContent = '';
      try {
        const proposedItems = collectAmendmentItems();
        const data = await amendmentCall({
          action: 'preview',
          order_id: order.id,
          items: proposedItems,
          shipping_provider: shippingSelect.value
        });
        const beforeTotal = Number(data.before_total || 0);
        const proposedTotal = Number(data.proposed_total || 0);
        const delta = Number(data.total_delta || 0);
        const impact = data.production_impact || {};
        previewBox.replaceChildren();
        previewBox.appendChild(element('h4', 'เปรียบเทียบยอดคำสั่งซื้อ'));
        const totalGrid = element('div', '', 'admin-amendment-total-grid');
        totalGrid.append(
          infoCard('ยอดเดิม', amendmentMoney(beforeTotal)),
          infoCard('ยอดใหม่', amendmentMoney(proposedTotal)),
          infoCard(delta > 0 ? 'ยอดเพิ่มขึ้น' : delta < 0 ? 'ยอดลดลง' : 'ผลต่าง', amendmentMoney(Math.abs(delta)))
        );
        previewBox.appendChild(totalGrid);
        const amendmentItemKey = item => [
          item.item_type || '',
          item.product_slug || item.product_name || '',
          item.size || '',
          item.color || ''
        ].join('|').toLowerCase();
        const summarizeAmendmentItems = items => {
          const summary = new Map();
          (items || []).forEach(item => {
            const key = amendmentItemKey(item);
            const current = summary.get(key) || { quantity: 0, total: 0 };
            current.quantity += Number(item.quantity || 0);
            current.total += Number(item.line_total || 0);
            summary.set(key, current);
          });
          return summary;
        };
        const beforeSummary = summarizeAmendmentItems(data.before?.items);
        const proposedSummary = summarizeAmendmentItems(data.proposed?.items);
        const changedAmendmentKeys = new Set(
          [...new Set([...beforeSummary.keys(), ...proposedSummary.keys()])]
            .filter(key => {
              const before = beforeSummary.get(key) || { quantity: 0, total: 0 };
              const proposed = proposedSummary.get(key) || { quantity: 0, total: 0 };
              return before.quantity !== proposed.quantity || before.total !== proposed.total;
            })
        );
        const renderAmendmentSnapshot = (heading, snapshotItems, snapshotOrder) => {
          const panel = element('div', '', 'admin-amendment-snapshot');
          panel.appendChild(element('h5', heading));
          (snapshotItems || []).forEach(snapshotItem => {
            const changed = changedAmendmentKeys.has(amendmentItemKey(snapshotItem));
            const line = element('div', '', changed
              ? 'admin-amendment-snapshot-line is-changed'
              : 'admin-amendment-snapshot-line');
            const description = [
              snapshotItem.size ? `ขนาด ${snapshotItem.size}` : '',
              snapshotItem.color ? `สี ${snapshotItem.color}` : '',
              `จำนวน ${snapshotItem.quantity} ${snapshotItem.unit || 'ชิ้น'}`
            ].filter(Boolean).join(' · ');
            const info = element('span', `${snapshotItem.product_name || 'สินค้า'} · ${description}`);
            if (changed) info.appendChild(element('small', 'มีการเปลี่ยนแปลง', 'admin-amendment-change-tag'));
            line.append(
              info,
              element('strong', amendmentMoney(snapshotItem.line_total))
            );
            panel.appendChild(line);
          });
          const shippingTotal = Number(snapshotOrder?.shipping_fee || 0) + Number(snapshotOrder?.shipping_surcharge || 0);
          panel.appendChild(element('p',
            `สินค้า ${amendmentMoney(snapshotOrder?.product_subtotal)} · ส่วนลด ${amendmentMoney(snapshotOrder?.discount_amount)} · จัดส่งรวม ${amendmentMoney(shippingTotal)}`,
            'admin-amendment-snapshot-footer'
          ));
          return panel;
        };
        const snapshotGrid = element('div', '', 'admin-amendment-snapshot-grid');
        snapshotGrid.append(
          renderAmendmentSnapshot('รายการเดิม', data.before?.items, data.before?.order),
          renderAmendmentSnapshot('รายการที่เสนอแก้ไข', data.proposed?.items, data.proposed?.order)
        );
        previewBox.appendChild(snapshotGrid);
        previewBox.appendChild(element('p',
          delta > 0 ? 'หากอนุมัติ จะมียอดเพิ่มขึ้น ร้านค้าสามารถเลือกเปิดรับชำระส่วนต่างภายหลังได้' :
          delta < 0 ? 'หากอนุมัติ ยอดรวมจะลดลง ระบบจะคำนวณยอดค้างใหม่ และหากมีเงินเกิน ร้านค้าจะบันทึกการคืนเงินแยกต่างหาก' :
          'ยอดรวมไม่เปลี่ยนแปลง',
          'admin-amendment-help'
        ));
        previewBox.appendChild(element('h4', 'ผลกระทบต่องานผลิต'));
        previewBox.appendChild(element('p',
          `งานที่เสร็จแล้ว ${impact.completed_tasks || 0} · รอดำเนินการ ${impact.pending_tasks || 0} · กำลังทำ ${impact.in_progress_tasks || 0} · ตารางที่ล็อกแล้ว ${impact.locked_schedule_entries || 0}`,
          'admin-amendment-help'
        ));
        if ((impact.active_sessions || []).length) {
          previewBox.appendChild(element('p', 'มี Timer กำลังทำงาน ต้องหยุด Timer ก่อนส่งคำขอ', 'admin-amendment-warning'));
        }
        previewBox.hidden = false;
        amendmentPreviewReady = true;
        requestButton.disabled = false;
        amendmentStatus.textContent = 'คำนวณตัวอย่างสำเร็จ ตรวจสอบข้อมูลแล้วจึงส่งคำขอได้';
      } catch (previewError) {
        amendmentPreviewReady = false;
        requestButton.disabled = true;
        amendmentStatus.textContent = previewError.message || 'ไม่สามารถคำนวณตัวอย่างได้';
      } finally {
        previewButton.disabled = false;
        previewButton.textContent = 'ดูตัวอย่างยอดใหม่';
      }
    });

    requestButton.addEventListener('click', async () => {
      if (!amendmentPreviewReady) {
        amendmentStatus.textContent = 'กรุณาดูตัวอย่างยอดใหม่ก่อนค่ะ';
        return;
      }
      if (!reasonInput.value.trim()) {
        amendmentStatus.textContent = 'กรุณาระบุเหตุผลในการแก้ไข';
        reasonInput.focus();
        return;
      }
      if (!window.confirm('ยืนยันส่งคำขอแก้ไขออเดอร์ให้ตรวจสอบหรือไม่? ข้อมูลออเดอร์จริงจะยังไม่เปลี่ยนจนกว่าจะอนุมัติ')) return;
      requestButton.disabled = true;
      requestButton.textContent = 'กำลังส่งคำขอ...';
      try {
        const data = await amendmentCall({
          action: 'request',
          order_id: order.id,
          items: collectAmendmentItems(),
          shipping_provider: shippingSelect.value,
          reason: reasonInput.value.trim()
        });
        amendmentStatus.textContent = data.message || 'ส่งคำขอแก้ไขเรียบร้อยแล้ว';
        amendmentPreviewReady = false;
        await loadAdminOrderDetail(orderId);
        await loadAdminDashboardSummary();
      } catch (requestError) {
        amendmentStatus.textContent = requestError.message || 'ส่งคำขอไม่สำเร็จ';
        requestButton.disabled = false;
      } finally {
        requestButton.textContent = 'ส่งคำขออนุมัติ';
      }
    });

    try {
      const amendmentData = await amendmentCall({ action: 'list', order_id: order.id });
      const records = amendmentData.amendments || [];
      amendmentHistory.appendChild(element('h4', 'ประวัติคำขอแก้ไข'));
      if (!records.length) {
        amendmentHistory.appendChild(element('p', 'ยังไม่มีคำขอแก้ไขออเดอร์', 'admin-amendment-help'));
      } else {
        records.forEach(record => {
          const card = element('article', '', 'admin-amendment-history-card');
          const statusNames = { pending: 'รออนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ไม่อนุมัติ', canceled: 'ยกเลิกคำขอ' };
          card.append(
            element('strong', `คำขอ #${record.id} · ${statusNames[record.status] || record.status}`),
            element('p', record.reason || '-'),
            element('small', `ยอดเดิม ${amendmentMoney(record.before_total)} → ยอดเสนอใหม่ ${amendmentMoney(record.proposed_total)} · ${dateFormat(record.requested_at)}`)
          );
          if (record.status === 'pending') {
            card.appendChild(element('p', 'การอนุมัติจะใช้ข้อมูลที่เสนอจริง โดยระบบจะป้องกันการเปลี่ยนแปลงดอกไม้หากยังไม่สามารถรักษางานผลิตเดิมได้', 'admin-amendment-help'));
            const approveButton = element('button', 'อนุมัติและใช้การเปลี่ยนแปลง', 'admin-amendment-approve');
            approveButton.type = 'button';
            approveButton.addEventListener('click', async () => {
              if (!window.confirm(`ยืนยันอนุมัติคำขอ #${record.id} และนำยอดใหม่ ${amendmentMoney(record.proposed_total)} ไปใช้กับออเดอร์จริงหรือไม่?`)) return;
              approveButton.disabled = true;
              approveButton.textContent = 'กำลังอนุมัติ...';
              try {
                const approved = await amendmentCall({ action: 'approve', order_id: order.id, amendment_id: record.id });
                amendmentStatus.textContent = approved.message || 'อนุมัติคำขอแก้ไขเรียบร้อยแล้ว';
                await loadAdminOrderDetail(orderId);
                await loadAdminDashboardSummary();
              } catch (approvalError) {
                amendmentStatus.textContent = approvalError.message || 'อนุมัติคำขอไม่สำเร็จ';
                approveButton.disabled = false;
                approveButton.textContent = 'อนุมัติและใช้การเปลี่ยนแปลง';
              }
            });
            card.appendChild(approveButton);
          }
          amendmentHistory.appendChild(card);
        });
      }
    } catch (historyError) {
      amendmentHistory.appendChild(element('p', 'โหลดประวัติคำขอแก้ไขไม่สำเร็จ', 'admin-amendment-warning'));
    }
    // ===== END ORDER AMENDMENT REQUEST =====

    // ===== PAYMENT SUMMARY =====

    const paymentSection = section(
      'สรุปยอดชำระ',
      'รายละเอียดค่าใช้จ่ายของคำสั่งซื้อ'
    );

    const summary = element('div', '', 'admin-payment-summary');

    function summaryRow(label, value, extraClass = '') {
      const row = element('div', '', `admin-summary-row ${extraClass}`);

      row.append(
        element('span', label),
        element('strong', value)
      );

      summary.appendChild(row);
    }

    summaryRow(
      'ยอดดอกไม้',
      `${money(order.flower_subtotal)} บาท`
    );

    summaryRow(
      'ยอดวัสดุห่อ',
      `${money(order.wrapping_subtotal)} บาท`
    );

    summaryRow(
      'ส่วนลด',
      `-${money(order.discount_amount)} บาท`
    );

    summaryRow(
      'ค่าจัดส่ง',
      `${money(order.shipping_fee)} บาท`
    );

    summaryRow(
      'ค่าพื้นที่เพิ่มเติม',
      `${money(order.shipping_surcharge)} บาท`
    );

    const shippingInfo = element('div', '', 'admin-shipping-info');

    shippingInfo.append(
      infoCard('บริษัทขนส่ง', order.shipping_provider),
      infoCard('ขนาดกล่อง', order.box_size)
    );

    summary.appendChild(shippingInfo);

    summaryRow(
      'ยอดชำระทั้งหมด',
      `${money(order.grand_total)} บาท`,
      'admin-grand-total'
    );

    paymentSection.appendChild(summary);
    wrapper.appendChild(paymentSection);

  // ===== PAYMENT SUBMISSIONS =====

const paymentSubmissionSection = section(
  'หลักฐานการชำระเงิน',
  `${paymentSubmissions.length} รายการแจ้งชำระเงิน`
);

if (!paymentSubmissions.length) {
  paymentSubmissionSection.appendChild(
    element(
      'p',
      'ยังไม่มีรายการแจ้งชำระเงินจากลูกค้าค่ะ',
      'admin-payment-empty'
    )
  );
} else {

  const paymentList = element(
    'div',
    '',
    'admin-payment-submission-list'
  );

  paymentSubmissions.forEach(payment => {

    const paymentCard = element(
      'article',
      '',
      'admin-payment-submission-card'
    );

    const reviewLabels = {
      pending: 'รอตรวจสอบ',
      approved: 'ยืนยันการชำระเงินแล้ว',
      rejected: 'ปฏิเสธสลิป'
    };

    const reviewStatus = element(
      'span',
      reviewLabels[payment.review_status] ||
        payment.review_status ||
        '-',
      `admin-payment-review-status ${payment.review_status || ''}`
    );

    paymentCard.appendChild(reviewStatus);

    paymentCard.appendChild(
      infoCard(
        'วันที่แจ้งชำระเงิน',
        dateFormat(payment.submitted_at)
      )
    );

    paymentCard.appendChild(
      infoCard(
        'หมายเหตุจากลูกค้า',
        payment.customer_note || 'ไม่มีหมายเหตุ'
      )
    );

    if (payment.admin_note) {
      paymentCard.appendChild(
        infoCard(
          'หมายเหตุจากร้าน',
          payment.admin_note
        )
      );
    }

    if (payment.slip_url) {
      const slipLink = element(
        'a',
        'เปิดดูหลักฐานการชำระเงิน',
        'admin-payment-slip-link'
      );

      slipLink.href = payment.slip_url;
      slipLink.target = '_blank';
      slipLink.rel = 'noopener noreferrer';

      paymentCard.appendChild(slipLink);

    } else {
      paymentCard.appendChild(
        element(
          'p',
          'ไม่สามารถเปิดรูปสลิปได้',
          'admin-payment-slip-error'
        )
      );
    }

    if (payment.amendment_id) {
      paymentCard.appendChild(infoCard('หลักฐานสำหรับคำขอแก้ไข', '#' + payment.amendment_id));
    }

    if (!payment.amendment_id && order.status === 'canceled' &&
        ['pending', 'approved'].includes(payment.review_status)) {
      paymentCard.appendChild(element(
        'p',
        'คำสั่งซื้อนี้ถูกยกเลิกแต่ยังมีหลักฐานการชำระเงินที่ต้องจัดการ กรุณาตรวจสอบยอดและดำเนินการคืนเงินตามนโยบายร้านแยกต่างหาก ระบบไม่คืนเงินให้อัตโนมัติ',
        'admin-payment-review-warning'
      ));
    }

    if (payment.review_status === 'pending' &&
        !payment.amendment_id &&
        order.status === 'awaiting_payment') {
      const reviewActions = element('div', '', 'admin-payment-review-actions');
      const approveButton = element('button', 'ยืนยันการชำระเงิน', 'admin-payment-approve');
      approveButton.type = 'button';
      approveButton.addEventListener('click', () =>
        reviewAdminPaymentSubmission(payment.id, 'approve', orderId, reviewActions)
      );
      const rejectButton = element('button', 'ปฏิเสธหลักฐาน', 'admin-payment-reject');
      rejectButton.type = 'button';
      rejectButton.addEventListener('click', () =>
        reviewAdminPaymentSubmission(payment.id, 'reject', orderId, reviewActions)
      );
      reviewActions.append(approveButton, rejectButton);
      paymentCard.appendChild(reviewActions);
    }

    paymentList.appendChild(paymentCard);
  });

  paymentSubmissionSection.appendChild(paymentList);
}

wrapper.appendChild(paymentSubmissionSection);

// ===== END PAYMENT SUBMISSIONS =====
// ===== PAYMENT QR CODE =====
const qrSection = section(
  'QR Code สำหรับชำระเงิน',
  'อัปโหลดหรือเปลี่ยน QR Code สำหรับคำสั่งซื้อนี้'
);

const qrUploadBox = element('div', '', 'admin-payment-qr-upload');

const qrDescription = element(
  'p',
  'ลูกค้าจะเห็น QR Code เมื่อคำสั่งซื้ออยู่ในสถานะรอชำระเงินเท่านั้น',
  'admin-payment-qr-description'
);

const qrFileInput = element('input', '', 'admin-payment-qr-input');
qrFileInput.type = 'file';
qrFileInput.accept = 'image/png,image/jpeg,image/webp';

const qrUploadButton = element(
  'button',
  'อัปโหลด QR Code',
  'admin-payment-qr-button'
);
qrUploadButton.type = 'button';

const qrUploadStatus = element(
  'div',
  '',
  'admin-payment-qr-status'
);

qrUploadBox.append(
  qrDescription,
  qrFileInput,
  qrUploadButton,
  qrUploadStatus
);

qrSection.appendChild(qrUploadBox);
wrapper.appendChild(qrSection);
// ===== UPLOAD PAYMENT QR CODE =====

qrUploadButton.addEventListener('click', async () => {
  const file = qrFileInput.files[0];

  if (!file) {
    qrUploadStatus.textContent = 'กรุณาเลือกภาพ QR Code ก่อนค่ะ';
    return;
  }

  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    qrUploadStatus.textContent = 'รองรับเฉพาะไฟล์ PNG, JPG และ WEBP ค่ะ';
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    qrUploadStatus.textContent = 'ไฟล์ภาพต้องมีขนาดไม่เกิน 5 MB ค่ะ';
    return;
  }

  const confirmed = window.confirm(
    'ยืนยันอัปโหลด QR Code สำหรับคำสั่งซื้อนี้หรือไม่?'
  );

  if (!confirmed) return;

  qrUploadButton.disabled = true;
  qrUploadButton.textContent = 'กำลังอัปโหลด...';
  qrUploadStatus.textContent = '';

  try {
    const formData = new FormData();

    formData.append('order_id', String(order.id));
    formData.append('file', file);

    const { data: uploadData, error: uploadError } =
      await supabaseClient.functions.invoke(
        'admin-upload-payment-qr',
        {
          body: formData
        }
      );

    if (uploadError) {
      console.error('UPLOAD PAYMENT QR ERROR:', uploadError);

      throw new Error(
        uploadError.message || 'ไม่สามารถอัปโหลด QR Code ได้'
      );
    }

    if (!uploadData || !uploadData.success) {
      throw new Error(
        uploadData?.message || 'ไม่สามารถบันทึก QR Code ได้'
      );
    }

    qrUploadStatus.textContent = 'อัปโหลด QR Code สำเร็จแล้วค่ะ';

    window.alert('อัปโหลด QR Code สำเร็จค่ะ');

    await loadAdminOrderDetail(orderId);

  } catch (error) {
    console.error('SAVE PAYMENT QR ERROR:', error);

    qrUploadStatus.textContent =
      error.message || 'เกิดข้อผิดพลาดในการอัปโหลด QR Code';

    qrUploadButton.disabled = false;
    qrUploadButton.textContent = 'อัปโหลด QR Code';
  }
});
// ===== END UPLOAD PAYMENT QR CODE =====    
    
    // ===== CUSTOMER NOTE =====
    const noteSection = section(
      'หมายเหตุจากลูกค้า',
      'รายละเอียดเพิ่มเติมจากคำสั่งซื้อ'
    );

    const noteBox = element(
      'div',
      order.customer_note || 'ไม่มีหมายเหตุจากลูกค้า',
      'admin-customer-note'
    );

    noteSection.appendChild(noteBox);
    wrapper.appendChild(noteSection);

 // ===== UPDATE ORDER STATUS =====
    const updateSection = section(
      'จัดการสถานะคำสั่งซื้อ',
      'เปลี่ยนสถานะและบันทึกประวัติคำสั่งซื้อ'
    );

    const statusForm = element('div', '', 'admin-status-form');

    const statusLabelText = element('label', 'สถานะใหม่');
    statusLabelText.htmlFor = 'admin-new-order-status';

    const statusSelect = element('select');
    statusSelect.id = 'admin-new-order-status';

       const statusOptions = [
      ['confirmed', 'ยืนยันคำสั่งซื้อ'],
      ['awaiting_payment', 'รอชำระเงิน'],
      ['payment_confirmed', 'ยืนยันการชำระเงิน'],
      ['preparing', 'กำลังจัดทำช่อดอกไม้'],
      ['quality_check', 'ตรวจสอบคุณภาพ'],
      ['packed', 'แพ็กด้วยความรัก'],
      ['shipped', 'จัดส่งแล้ว'],
      ['delivered', 'จัดส่งสำเร็จ'],
      ['canceled', 'ยกเลิกคำสั่งซื้อ']
    ];

    statusOptions.forEach(([value, label]) => {
      const option = element('option', label);
      option.value = value;
      statusSelect.appendChild(option);
    });

    // เลือกสถานะถัดจากสถานะปัจจุบันเป็นค่าเริ่มต้น
    const currentIndex = statusOptions.findIndex(
      item => item[0] === order.status
    );

    if (currentIndex >= 0 && currentIndex < statusOptions.length - 1) {
      statusSelect.value = statusOptions[currentIndex + 1][0];
    } else if (order.status === 'delivered') {
      statusSelect.value = 'delivered';
    }

    const noteLabel = element('label', 'หมายเหตุเพิ่มเติม');
    noteLabel.htmlFor = 'admin-status-note';

    const noteInput = element('textarea');
    noteInput.id = 'admin-status-note';
    noteInput.rows = 3;
    noteInput.placeholder = 'เขียนหมายเหตุเกี่ยวกับสถานะนี้ (ถ้ามี)';
    // ===== STATUS UPDATE IMAGES =====
const statusImagesLabel = element(
  'label',
  'แนบรูปภาพความคืบหน้า (สูงสุด 5 รูป)',
  'admin-status-image-label'
);

const statusImagesInput = element(
  'input',
  '',
  'admin-status-images'
);

statusImagesInput.type = 'file';
statusImagesInput.accept = 'image/jpeg,image/png,image/webp';
statusImagesInput.multiple = true;

const statusImagesPreview = element(
  'div',
  '',
  'admin-status-images-preview'
);

let selectedStatusImages = [];

statusImagesInput.addEventListener('change', () => {
  const files = Array.from(statusImagesInput.files || []);
  const allowedTypes = [
    'image/jpeg',
    'image/png',
    'image/webp'
  ];

  selectedStatusImages = [];

  for (const file of files) {
    if (!allowedTypes.includes(file.type)) {
      alert('รองรับเฉพาะไฟล์ JPG, PNG และ WEBP ค่ะ');
      continue;
    }

    if (file.size > 5 * 1024 * 1024) {
      alert(`ไฟล์ ${file.name} มีขนาดเกิน 5 MB`);
      continue;
    }

    if (selectedStatusImages.length >= 5) {
      alert('เลือกได้สูงสุด 5 รูปค่ะ');
      break;
    }

    selectedStatusImages.push(file);
  }

  statusImagesPreview.innerHTML = '';

  selectedStatusImages.forEach((file, index) => {
    const item = document.createElement('div');
    item.className = 'admin-status-image-item';

    const img = document.createElement('img');
    img.src = URL.createObjectURL(file);
    img.alt = file.name;

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.textContent = 'ลบรูป';
    removeButton.addEventListener('click', () => {
      selectedStatusImages.splice(index, 1);

      const dataTransfer = new DataTransfer();
      selectedStatusImages.forEach(f => dataTransfer.items.add(f));
      statusImagesInput.files = dataTransfer.files;

      statusImagesInput.dispatchEvent(new Event('change'));
    });

    item.append(img, removeButton);
    statusImagesPreview.appendChild(item);
  });
});
        // เปลี่ยนช่องหมายเหตุเป็นเหตุผลบังคับเมื่อเลือกยกเลิก
    statusSelect.addEventListener('change', () => {
      if (statusSelect.value === 'canceled') {
        noteLabel.textContent = 'เหตุผลในการยกเลิก (จำเป็น)';
        noteInput.placeholder = 'กรุณาระบุเหตุผลในการยกเลิกคำสั่งซื้อ';
        noteInput.required = true;
      } else {
        noteLabel.textContent = 'หมายเหตุเพิ่มเติม';
        noteInput.placeholder = 'เขียนหมายเหตุเกี่ยวกับสถานะนี้ (ถ้ามี)';
        noteInput.required = false;
      }
    });

    // ตรวจสอบสถานะเริ่มต้นด้วย
    statusSelect.dispatchEvent(new Event('change'));

    const visibilityRow = element('label', '', 'admin-status-visibility');

    const visibilityCheckbox = element('input');
    visibilityCheckbox.type = 'checkbox';
    visibilityCheckbox.checked = true;
    visibilityCheckbox.id = 'admin-status-visible';

    visibilityRow.append(
      visibilityCheckbox,
      element('span', 'แสดงหมายเหตุนี้ให้ลูกค้าเห็น')
    );

    const saveStatusButton = element(
      'button',
      'บันทึกสถานะ',
      ''
    );

    saveStatusButton.type = 'button';

    const updateMessage = element(
      'p',
      '',
      'admin-status-message'
    );

    statusForm.append(
    statusLabelText,
    statusSelect,
    noteLabel,
    noteInput,
    statusImagesLabel,
    statusImagesInput,
    statusImagesPreview,
    visibilityRow,
    saveStatusButton,
    updateMessage
  );

    updateSection.appendChild(statusForm);
    wrapper.appendChild(updateSection);

  // บันทึกสถานะ
saveStatusButton.addEventListener('click', async () => {
  const newStatus = statusSelect.value;
  const note = noteInput.value.trim();

  if (newStatus === order.status) {
    updateMessage.textContent =
      'สถานะนี้เป็นสถานะปัจจุบันอยู่แล้วค่ะ';
    return;
  }

  if (newStatus === 'canceled' && !note) {
    updateMessage.textContent =
      'กรุณาระบุเหตุผลในการยกเลิกคำสั่งซื้อค่ะ';

    noteInput.focus();
    return;
  }

  if (selectedStatusImages.length > 5) {
    updateMessage.textContent = 'เลือกได้สูงสุด 5 รูปค่ะ';
    return;
  }

  const hasSubmittedPaymentProof = paymentSubmissions.some(payment =>
    !payment.amendment_id && ['pending', 'approved'].includes(payment.review_status)
  );
  const cancelWarning = newStatus === 'canceled' && hasSubmittedPaymentProof
    ? '\\n\\nออเดอร์นี้มีหลักฐานการชำระเงินแล้ว ระบบจะไม่คืนเงินให้อัตโนมัติ กรุณาตรวจสอบและจัดการเรื่องคืนเงินแยกต่างหาก'
    : '';
  const confirmed = window.confirm(
    `ยืนยันการเปลี่ยนสถานะเป็น "${statusLabel(newStatus)}" หรือไม่?${cancelWarning}`
  );

  if (!confirmed) return;

  saveStatusButton.disabled = true;
  saveStatusButton.textContent = 'กำลังบันทึก...';
  updateMessage.textContent = '';

  const uploadedPaths = [];

  try {
    // 1. อัปโหลดรูปภาพ
    for (const file of selectedStatusImages) {
      updateMessage.textContent =
        `กำลังอัปโหลดรูป ${uploadedPaths.length + 1}/${selectedStatusImages.length}...`;

      const extension = file.name.split('.').pop().toLowerCase();

      const filePath =
        `${order.id}/${crypto.randomUUID()}.${extension}`;

      const { data: uploadData, error: uploadError } =
        await supabaseClient.storage
          .from('order-status-photos')
          .upload(filePath, file, {
            contentType: file.type,
            upsert: false
          });

      if (uploadError) {
        throw uploadError;
      }

      uploadedPaths.push(uploadData.path);
    }

    // 2. บันทึกสถานะและตำแหน่งรูปภาพ
    updateMessage.textContent = 'กำลังบันทึกสถานะ...';

    const { data: updateData, error: updateError } =
      await supabaseClient.functions.invoke(
        'admin-update-order-status',
        {
          body: {
            order_id: order.id,
            status: newStatus,
            note,
            is_customer_visible: visibilityCheckbox.checked,
            image_urls: uploadedPaths
          }
        }
      );

    if (updateError) {
      throw updateError;
    }

    if (!updateData || !updateData.success) {
      throw new Error(
        updateData?.message || 'ไม่สามารถบันทึกสถานะได้'
      );
    }

    window.alert('อัปเดตสถานะคำสั่งซื้อสำเร็จค่ะ');

    await loadAdminOrders('active', window.currentAdminOrderStatusFilter || '');
    await loadAdminOrderDetail(orderId);
    await loadAdminDashboardSummary();

  } catch (error) {
    console.error('SAVE ORDER STATUS ERROR:', error);

    // ลบรูปที่อัปโหลดแล้ว หากบันทึกสถานะไม่สำเร็จ
    if (uploadedPaths.length > 0) {
      const { error: removeError } =
        await supabaseClient.storage
          .from('order-status-photos')
          .remove(uploadedPaths);

      if (removeError) {
        console.error('REMOVE UPLOADED PHOTOS ERROR:', removeError);
      }
    }

    updateMessage.textContent =
      error.message || 'เกิดข้อผิดพลาดในการบันทึกสถานะ';

    saveStatusButton.disabled = false;
    saveStatusButton.textContent = 'บันทึกสถานะ';
  }
});
// ===== END UPDATE ORDER STATUS =====

    
    // ===== STATUS HISTORY =====
    const historySection = section(
      'ประวัติคำสั่งซื้อ',
      'บันทึกการเปลี่ยนแปลงสถานะ'
    );

    const timeline = element('div', '', 'admin-order-timeline');

    if (!history.length) {
      timeline.appendChild(
        element('p', 'ยังไม่มีประวัติสถานะ')
      );
    }

    history.forEach(entry => {
      const historyItem = element('div', '', 'admin-timeline-item');

      const dot = element('span', '', 'admin-timeline-dot');

      const content = element('div', '', 'admin-timeline-content');

      content.appendChild(
        element('strong', statusLabel(entry.status))
      );

      content.appendChild(
        element('small', dateFormat(entry.created_at))
      );

      if (entry.status === 'canceled' && entry.cancellation_actor) {
        const actorLabel = entry.cancellation_actor === 'customer' ? 'ลูกค้า' :
          entry.cancellation_actor === 'store' ? 'ทางร้าน' : entry.cancellation_actor;
        content.appendChild(element('strong', `ยกเลิกโดย ${actorLabel}`, 'admin-cancellation-actor'));
      }

      if (entry.note) {
        content.appendChild(
          element('p', entry.note)
        );
      }

      if (entry.image_url) {
        const image = element('img');
        image.src = entry.image_url;
        image.alt = 'รูปประกอบสถานะ';
        image.loading = 'lazy';

        content.appendChild(image);
      }

      if (!entry.is_customer_visible) {
        content.appendChild(
          element('span', 'เฉพาะเจ้าของร้าน', 'admin-private-note')
        );
      }

      historyItem.append(dot, content);
      timeline.appendChild(historyItem);
    });

    historySection.appendChild(timeline);
    wrapper.appendChild(historySection);

    // ===== CLOSE BUTTON =====

    const footer = element('div', '', 'admin-detail-footer');

    const closeButton = element(
      'button',
      'ปิดรายละเอียด',
      'secondary'
    );

    closeButton.type = 'button';

    closeButton.addEventListener('click', () => {
      detailBox.replaceChildren();
    });

    footer.appendChild(closeButton);
    wrapper.appendChild(footer);

    detailBox.appendChild(wrapper);
    detailBox.appendChild(adminBillPage);

  } catch (error) {
    console.error('LOAD ORDER DETAIL ERROR:', error);

    detailBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการโหลดรายละเอียด';
  }
}
// ===== END ADMIN ORDER DETAIL =====

// ===== ORDER PAGE NAVIGATION =====

function showOrderPage(page) {

  window.currentAdminOrderStatusFilter = '';

  const activePage = document.getElementById('active-orders-page');
  const historyPage = document.getElementById('order-history-page');

  const activeButton = document.getElementById('show-active-orders');
  const historyButton = document.getElementById('show-order-history');

  if (!activePage || !historyPage) return;

  if (page === 'history') {

    activePage.hidden = true;
    historyPage.hidden = false;

    activeButton.classList.add('secondary');
    historyButton.classList.remove('secondary');

    loadAdminOrders('history');

  } else {

    historyPage.hidden = true;
    activePage.hidden = false;

    historyButton.classList.add('secondary');
    activeButton.classList.remove('secondary');

    loadAdminOrders('active');

  }

}

// ปุ่ม Active Orders
document.getElementById('show-active-orders')
  ?.addEventListener('click', () => {
    showOrderPage('active');
  });

// ปุ่ม Order History
document.getElementById('show-order-history')
  ?.addEventListener('click', () => {
    showOrderPage('history');
  });

// Open only pending tracking-recovery requests from the dashboard queue.
async function openAdminRecoveryQueue() {
  await showAdminSection('tracking-recovery-admin');
  await loadTrackingRecoveryRequests('pending');
}

// Dashboard queue links open the active order list with a server-side status filter.
async function openAdminOrderQueue(statusFilter) {
  window.currentAdminOrderStatusFilter = statusFilter || '';
  await showAdminSection('order-admin', statusFilter || '');
}

// ===== END ORDER PAGE NAVIGATION =====

// ===== ADMIN ORDER LIST BUTTONS =====

// Active Orders: ปุ่มค้นหา
document.getElementById('admin-active-search-button')
  ?.addEventListener('click', () => {
    loadAdminOrders('active', window.currentAdminOrderStatusFilter || '');
  });

// Active Orders: กด Enter เพื่อค้นหา
document.getElementById('admin-active-search')
  ?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      loadAdminOrders('active');
    }
  });

// Active Orders: โหลดรายการใหม่
document.getElementById('admin-active-refresh-button')
  ?.addEventListener('click', () => {
    document.getElementById('admin-active-search').value = '';
    loadAdminOrders('active');
  });


// Order History: ปุ่มค้นหา
document.getElementById('admin-history-search-button')
  ?.addEventListener('click', () => {
    loadAdminOrders('history');
  });

// Order History: กด Enter เพื่อค้นหา
document.getElementById('admin-history-search')
  ?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      loadAdminOrders('history');
    }
  });

// Order History: โหลดรายการใหม่
document.getElementById('admin-history-refresh-button')
  ?.addEventListener('click', () => {
    document.getElementById('admin-history-search').value = '';
    loadAdminOrders('history');
  });

// ===== END ADMIN ORDER LIST BUTTONS =====
  


// ===== ADMIN QUICK MENU =====
function toggleAdminQuickMenu() {
  const menu = document.getElementById('admin-navigation');
  const button = document.getElementById('admin-menu-toggle');
  if (!menu || !button) return;
  const open = !menu.classList.contains('is-open');
  menu.classList.toggle('is-open', open);
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', open ? 'ปิดเมนูทางลัด' : 'เปิดเมนูทางลัด');
}
function closeAdminQuickMenu() {
  const menu = document.getElementById('admin-navigation');
  const button = document.getElementById('admin-menu-toggle');
  menu?.classList.remove('is-open');
  button?.setAttribute('aria-expanded', 'false');
  button?.setAttribute('aria-label', 'เปิดเมนูทางลัด');
}

// ===== ADMIN DASHBOARD SUMMARY =====
async function loadAdminDashboardSummary() {
  if (!IS_ADMIN_PAGE) return;
  if (typeof loadInventoryQuestSummary === 'function') void loadInventoryQuestSummary();
  const orderCount = document.getElementById('admin-total-orders');
  const recoveryCount = document.getElementById('admin-total-recovery');
  if (!orderCount || !recoveryCount) return;

  const setCount = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = Number(value || 0).toLocaleString('th-TH');
  };
  const setUnavailable = ids => ids.forEach(id => {
    const node = document.getElementById(id);
    if (node) node.textContent = '—';
  });

  orderCount.textContent = '…';
  recoveryCount.textContent = '…';

  try {
    const [activeResult, historyResult] = await Promise.all([
      supabaseClient.functions.invoke('admin-orders', { body: { search: '', section: 'active' } }),
      supabaseClient.functions.invoke('admin-orders', { body: { search: '', section: 'history' } })
    ]);
    if (activeResult.error) throw activeResult.error;
    if (historyResult.error) throw historyResult.error;
    if (!activeResult.data?.success || !historyResult.data?.success) {
      throw new Error('โหลดจำนวนคำสั่งซื้อไม่สำเร็จ');
    }
    const activeCount = Number(activeResult.data.total_count ?? (activeResult.data.orders || []).length);
    const historyCount = Number(historyResult.data.total_count ?? (historyResult.data.orders || []).length);
    orderCount.textContent = (activeCount + historyCount).toLocaleString('th-TH');
  } catch (error) {
    console.warn('โหลดจำนวนคำสั่งซื้อไม่สำเร็จ:', error);
    orderCount.textContent = '—';
  }

  try {
    const { data, error } = await supabaseClient.functions.invoke('admin-tracking-recovery', { body: {} });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'โหลดคำขอกู้คืนไม่สำเร็จ');
    const requests = data.requests || [];
    recoveryCount.textContent = Number(data.total_count ?? requests.length).toLocaleString('th-TH');
    setCount('admin-queue-recovery', requests.filter(request =>
      String(request.status || '').toLowerCase() === 'pending'
    ).length);
  } catch (error) {
    console.warn('โหลดคำขอกู้คืนไม่สำเร็จ:', error);
    recoveryCount.textContent = '—';
    setUnavailable(['admin-queue-recovery']);
  }

  const customerCountIds = [
    'admin-queue-pending','admin-queue-confirmed','admin-queue-awaiting-payment',
    'admin-queue-payment-review','admin-queue-payment-confirmed','admin-queue-preparing',
    'admin-queue-quality-check','admin-queue-packed','admin-queue-shipped','admin-queue-amendments'
  ];
  try {
    const { data, error } = await supabaseClient.functions.invoke('admin-orders', {
      body: { action: 'dashboard_counts' }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'โหลดคิวคำสั่งซื้อไม่สำเร็จ');
    const counts = data.status_counts || {};
    setCount('admin-queue-pending', counts.pending);
    setCount('admin-queue-confirmed', counts.confirmed);
    setCount('admin-queue-awaiting-payment', counts.awaiting_payment);
    setCount('admin-queue-payment-review', data.payment_review_count);
    setCount('admin-queue-payment-confirmed', counts.payment_confirmed);
    setCount('admin-queue-preparing', counts.preparing);
    setCount('admin-queue-quality-check', counts.quality_check);
    setCount('admin-queue-packed', counts.packed);
    setCount('admin-queue-shipped', counts.shipped);
    setCount('admin-queue-amendments', data.amendment_review_count);
  } catch (error) {
    console.warn('โหลดคิวคำสั่งซื้อไม่สำเร็จ:', error);
    setUnavailable(customerCountIds);
  }

  const productionCountIds = [
    'admin-prod-due','admin-prod-timers','admin-prod-qc','admin-prod-materials',
    'admin-prod-stock-decisions','admin-prod-stock-batches','admin-prod-rework',
    'admin-prod-replacements','admin-prod-issues','admin-prod-schedule-changes'
  ];
  try {
    const { data, error } = await supabaseClient.functions.invoke('production-planner', {
      body: { action: 'dashboard_counts' }
    });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || 'โหลดคิวการผลิตไม่สำเร็จ');
    const counts = data.data || {};
    setCount('admin-prod-due', counts.active_tasks);
    setCount('admin-prod-timers', counts.active_timers);
    setCount('admin-prod-qc', counts.pending_quality_checks);
    setCount('admin-prod-materials', Number(counts.material_checks_pending || 0) + Number(counts.material_checks_blocked || 0));
    setCount('admin-prod-stock-decisions', counts.pending_stock_decisions);
    setCount('admin-prod-stock-batches', counts.stock_batches_active);
    setCount('admin-prod-rework', counts.open_rework_cases);
    setCount('admin-prod-replacements', counts.pending_replacement_plans);
    setCount('admin-prod-issues', counts.open_production_alerts);
    setCount('admin-prod-schedule-changes', counts.pending_schedule_changes);
  } catch (error) {
    console.warn('โหลดคิวการผลิตไม่สำเร็จ:', error);
    setUnavailable(productionCountIds);
  }
}
// ===== END ADMIN QUICK MENU =====

// ===== ADMIN SECTION NAVIGATION =====
function scrollToAdminDashboard() {
  closeAdminQuickMenu();
  document.getElementById('admin-dashboard-summary')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function showAdminSection(sectionId, orderStatusFilter = '') {

  closeAdminQuickMenu();
  if (sectionId === 'order-admin' || sectionId === 'tracking-recovery-admin') {
    void loadAdminDashboardSummary();
  }

const adminSections = [
  'flower-admin',
  'flower-upload-admin',
  'flower-image-manager',
  'wrapping-admin',
  'wrapping-image-admin',
  'ready-made-admin',
  'product-set-admin',
  'shipping-admin',
  'discount-admin',
  'order-admin',
  'tracking-recovery-admin',
  'order-archive-admin',
  'production-materials-admin',
  'production-bom-admin',
  'cost-analysis-admin'
];

  // ซ่อนเฉพาะหน้าเนื้อหา ไม่ซ่อนเมนู
  adminSections.forEach(id => {
    const section = document.getElementById(id);
    if (section) section.hidden = true;
  });

  if (!adminSections.includes(sectionId)) {
    console.error('ไม่พบหน้า Admin:', sectionId);
    return;
  }

  const selectedSection = document.getElementById(sectionId);

  if (!selectedSection) {
    console.error('ไม่พบ element:', sectionId);
    return;
  }

 selectedSection.hidden = false;

  if (sectionId === 'order-archive-admin') {
  await initOrderArchive();
}

// หน้าจัดการข้อมูลดอกไม้
if (sectionId === 'flower-admin') {
  await loadAdminFlowers();
}

// โหลดรายการดอกไม้และสูตรเดิมก่อนแสดงตัวเลือกส่วนประกอบช่อสำเร็จรูป
if (sectionId === 'ready-made-admin') {
  await loadReadyMadeBouquetAdmin();
}

// Product Set / crafted product catalog (owner-only RPC).
if (sectionId === 'product-set-admin') {
  await loadProductSetAdminCatalog();
}

if ((sectionId === 'flower-upload-admin' || sectionId === 'flower-image-manager') && IS_ADMIN_PAGE) {
  await loadFlowerProducts();
}

// ทะเบียนวัตถุดิบสำหรับงานผลิต
if (sectionId === 'production-materials-admin') {
  await loadProductionMaterialsAdmin();
}

// BOM / สูตรวัสดุมาตรฐาน
if (sectionId === 'production-bom-admin') {
  await loadProductionMaterialRecipesAdmin();
}

// Cost Analysis จาก Actual Usage และ Rework
if (sectionId === 'cost-analysis-admin') {
  await loadProductionMaterialCostAnalysis();
}

// หน้าเพิ่มและจัดการวัสดุห่อ
if (sectionId === 'wrapping-admin') {
  await loadAdminWrappingMaterials();
}

  // หน้าแยกจัดการรูปภาพวัสดุห่อ
  if (sectionId === 'wrapping-image-admin') {
    await loadAdminWrappingMaterials();
  }

  // หน้าจัดการขนส่ง
  if (sectionId === 'shipping-admin') {
    await loadAdminShippingSettings();
  }

  // หน้าจัดการส่วนลด
  if (sectionId === 'discount-admin') {
    await loadAdminDiscountSettings();
  }
  
 // หน้าจัดการคำสั่งซื้อ
if (sectionId === 'order-admin') {
  if (orderStatusFilter) {
    const activePage = document.getElementById('active-orders-page');
    const historyPage = document.getElementById('order-history-page');
    const activeButton = document.getElementById('show-active-orders');
    const historyButton = document.getElementById('show-order-history');
    if (activePage) activePage.hidden = false;
    if (historyPage) historyPage.hidden = true;
    activeButton?.classList.remove('secondary');
    historyButton?.classList.add('secondary');
    window.currentAdminOrderStatusFilter = orderStatusFilter;
    await loadAdminOrders('active', orderStatusFilter);
  } else {
    showOrderPage('active');
  }
}
  
  // หน้าจัดการคำขอกู้คืนลิงก์
if (sectionId === 'tracking-recovery-admin') {
  await loadTrackingRecoveryRequests();
}
  // หน้าเก็บประวัติคำสั่งซื้อ — initOrderArchive ถูกเรียกด้านบนเพียงครั้งเดียว
  document.querySelectorAll('#admin-navigation [data-admin-section]').forEach(button => {
    const active = button.dataset.adminSection === sectionId;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  requestAnimationFrame(() => {
    selectedSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
// ===== END ADMIN SECTION NAVIGATION =====


/* ===== READY-MADE BOUQUET ADMIN ===== */
let readyMadeFlowerCatalog = [];
let readyMadeProductionCatalog = [];
let readyMadeWrappingCatalog = [];
let readyMadeWrappingSlotsCatalog = [];
let readyMadeRecipeCostCatalog = [];
let readyMadeDomainPromise = null;
let readyMadePriceManuallyEdited = false;

async function getReadyMadeDomain() {
  if (!readyMadeDomainPromise) readyMadeDomainPromise = import('./ready-made-domain.mjs');
  return readyMadeDomainPromise;
}

function readyMadeSetStatus(message, isError = false) {
  const status = document.getElementById('ready-made-admin-status');
  if (!status) return;
  status.textContent = message || '';
  status.style.color = isError ? '#e5a4a4' : '#a9d7bb';
}

function readyMadeCreateOption(select, value, label) {
  const option = document.createElement('option');
  option.value = String(value ?? '');
  option.textContent = String(label ?? '');
  select.appendChild(option);
}

function readyMadeRefreshVariants(row, selectedSize = '', selectedColor = '') {
  const flowerSelect = row.querySelector('[data-field="flower_id"]');
  const sizeSelect = row.querySelector('[data-field="size"]');
  const colorSelect = row.querySelector('[data-field="color"]');
  const flower = readyMadeFlowerCatalog.find(item => String(item.id) === String(flowerSelect?.value));
  sizeSelect.innerHTML = '';
  colorSelect.innerHTML = '';
  readyMadeCreateOption(sizeSelect, '', 'เลือกขนาด');
  readyMadeCreateOption(colorSelect, '', 'สีอัตโนมัติ / ไม่ระบุ');
  if (!flower) return;
  (Array.isArray(flower.sizes) ? flower.sizes : []).forEach(size => readyMadeCreateOption(sizeSelect, size.name, size.name));
  (Array.isArray(flower.colors) ? flower.colors : []).forEach(color => readyMadeCreateOption(colorSelect, color, color));
  if (selectedSize) sizeSelect.value = selectedSize;
  else if ((flower.sizes || []).length === 1) sizeSelect.value = flower.sizes[0].name;
  if (selectedColor) colorSelect.value = selectedColor;
  if ((flower.colors || []).length === 1 && !selectedColor) colorSelect.value = flower.colors[0];
}

function addReadyMadeWrappingSlot(values = {}) {
  const host = document.getElementById('ready-made-wrapping-slots');
  if (!host) return;
  const card = document.createElement('div');
  card.className = 'ready-made-wrapping-slot';
  card.dataset.slotKey = values.slot_key || ('slot-' + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())));

  const grid = document.createElement('div');
  grid.className = 'ready-made-wrapping-slot-grid';

  const labelWrap = document.createElement('label');
  labelWrap.textContent = 'ส่วนวัสดุห่อ';
  const labelInput = document.createElement('input');
  labelInput.type = 'text';
  labelInput.maxLength = 80;
  labelInput.placeholder = 'เช่น กระดาษห่อ';
  labelInput.value = values.label || '';
  labelInput.dataset.field = 'label';
  labelWrap.appendChild(labelInput);

  const defaultWrap = document.createElement('label');
  defaultWrap.textContent = 'วัสดุต้นฉบับ';
  const defaultSelect = document.createElement('select');
  defaultSelect.dataset.field = 'default_material_id';
  readyMadeCreateOption(defaultSelect,'','เลือกวัสดุ');
  readyMadeWrappingCatalog.forEach(material => {
    readyMadeCreateOption(defaultSelect,material.id,
      (material.is_active ? '' : 'ปิดขาย · ') + material.name);
  });
  if (values.default_material_id) defaultSelect.value = String(values.default_material_id);
  defaultWrap.appendChild(defaultSelect);

  const defaultColorWrap = document.createElement('label');
  defaultColorWrap.textContent = 'สีวัสดุต้นฉบับ';
  const defaultColorSelect = document.createElement('select');
  defaultColorSelect.dataset.field = 'default_color';
  const refreshDefaultColors = selectedColor => {
    defaultColorSelect.replaceChildren();
    const material = readyMadeWrappingCatalog.find(item => String(item.id) === String(defaultSelect.value));
    const colors = Array.isArray(material?.colors) ? material.colors : [];
    readyMadeCreateOption(defaultColorSelect,'','ไม่ระบุสี');
    colors.forEach(color => readyMadeCreateOption(defaultColorSelect,color,color));
    if (selectedColor && colors.includes(selectedColor)) defaultColorSelect.value = selectedColor;
    else if (colors.length) defaultColorSelect.value = colors[0];
  };
  refreshDefaultColors(values.default_color || '');
  defaultSelect.addEventListener('change',() => refreshDefaultColors(''));
  defaultColorWrap.appendChild(defaultColorSelect);

  const qtyWrap = document.createElement('label');
  qtyWrap.textContent = 'จำนวน';
  const qtyInput = document.createElement('input');
  qtyInput.type = 'number';
  qtyInput.min = '1';
  qtyInput.max = '20';
  qtyInput.step = '1';
  qtyInput.value = String(values.quantity || 1);
  qtyInput.dataset.field = 'quantity';
  qtyWrap.appendChild(qtyInput);

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary';
  remove.textContent = 'ลบ';
  remove.addEventListener('click',() => card.remove());

  grid.append(labelWrap,defaultWrap,defaultColorWrap,qtyWrap,remove);

  const changeableLabel = document.createElement('label');
  changeableLabel.className = 'ready-made-wrapping-changeable';
  const changeable = document.createElement('input');
  changeable.type = 'checkbox';
  changeable.checked = values.is_changeable !== false;
  changeable.dataset.field = 'is_changeable';
  changeableLabel.append(changeable,document.createTextNode('อนุญาตให้ลูกค้าเปลี่ยนวัสดุส่วนนี้'));

  const choices = document.createElement('div');
  choices.className = 'ready-made-wrapping-choices';
  const selectedIds = new Set((values.material_ids || [values.default_material_id]).map(String));
  readyMadeWrappingCatalog.forEach(material => {
    const choiceLabel = document.createElement('label');
    choiceLabel.className = 'ready-made-wrapping-choice';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = String(material.id);
    checkbox.dataset.field = 'material_choice';
    checkbox.checked = selectedIds.has(String(material.id));
    checkbox.disabled = material.is_active !== true && !checkbox.checked;
    const name = document.createElement('span');
    name.textContent = (material.is_active ? '' : 'ปิดขาย · ') + material.name;
    choiceLabel.append(checkbox,name);
    choices.appendChild(choiceLabel);
  });

  changeable.addEventListener('change',() => {
    if (!changeable.checked) {
      choices.querySelectorAll('[data-field="material_choice"]').forEach(input => {
        input.checked = input.value === defaultSelect.value;
      });
    }
  });
  defaultSelect.addEventListener('change',() => {
    const defaultChoice = [...choices.querySelectorAll('[data-field="material_choice"]')]
      .find(input => input.value === defaultSelect.value);
    if (defaultChoice) defaultChoice.checked = true;
  });

  card.append(grid,changeableLabel,choices);
  host.appendChild(card);
}

function addReadyMadeRecipeRow(values = {}) {
  const host = document.getElementById('ready-made-recipe-rows');
  if (!host) return;
  const row = document.createElement('div');
  row.className = 'ready-made-recipe-row';

  const flowerLabel = document.createElement('label');
  flowerLabel.textContent = 'ดอกไม้';
  const flowerSelect = document.createElement('select');
  flowerSelect.dataset.field = 'flower_id';
  readyMadeCreateOption(flowerSelect, '', 'เลือกดอกไม้');
  readyMadeFlowerCatalog.filter(item => item.is_active !== false).forEach(flower => {
    readyMadeCreateOption(flowerSelect, flower.id, flower.name_th || flower.name_en || flower.slug);
  });
  flowerLabel.appendChild(flowerSelect);

  const sizeLabel = document.createElement('label');
  sizeLabel.textContent = 'ขนาด';
  const sizeSelect = document.createElement('select');
  sizeSelect.dataset.field = 'size';
  sizeLabel.appendChild(sizeSelect);

  const colorLabel = document.createElement('label');
  colorLabel.textContent = 'สี';
  const colorSelect = document.createElement('select');
  colorSelect.dataset.field = 'color';
  colorLabel.appendChild(colorSelect);

  const qtyLabel = document.createElement('label');
  qtyLabel.textContent = 'จำนวนต่อช่อ';
  const qtyInput = document.createElement('input');
  qtyInput.type = 'number'; qtyInput.min = '1'; qtyInput.max = '100'; qtyInput.step = '1';
  qtyInput.value = String(values.quantity || 1); qtyInput.dataset.field = 'quantity';
  qtyLabel.appendChild(qtyInput);

  const costLabel = document.createElement('label');
  costLabel.textContent = 'ต้นทุนจริงต่อดอก (บาท)';
  const costInput = document.createElement('input');
  costInput.type = 'number'; costInput.min = '0'; costInput.step = '0.01'; costInput.placeholder = 'ต้นทุนซื้อ/ดอก'; costInput.required = true;
  if (values.unit_cost !== undefined && values.unit_cost !== null) costInput.value = String(values.unit_cost);
  costInput.dataset.field = 'unit_cost';
  costLabel.appendChild(costInput);

  const removeButton = document.createElement('button');
  removeButton.type = 'button'; removeButton.className = 'secondary'; removeButton.textContent = 'ลบ';
  removeButton.addEventListener('click', () => { row.remove(); updateReadyMadeCostPreview(); });

  row.append(flowerLabel, sizeLabel, colorLabel, qtyLabel, costLabel, removeButton);
  host.appendChild(row);
  flowerSelect.value = String(values.flower_id || '');
  readyMadeRefreshVariants(row, values.size || '', values.color || '');
  flowerSelect.addEventListener('change', () => { readyMadeRefreshVariants(row); updateReadyMadeCostPreview(); });
  sizeSelect.addEventListener('change', updateReadyMadeCostPreview);
  qtyInput.addEventListener('input', updateReadyMadeCostPreview);
  costInput.addEventListener('input', updateReadyMadeCostPreview);
  updateReadyMadeCostPreview();
}

async function uploadReadyMadeBouquetImage() {
  const fileInput = document.getElementById('ready-made-image-file');
  const file = fileInput?.files?.[0];
  const role = document.getElementById('ready-made-image-role')?.value || 'main';
  try {
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    if (sessionError) throw sessionError;
    const user = sessionData.session?.user;
    if (!user || user.id !== OWNER_UID) throw new Error('กรุณาเข้าสู่ระบบด้วยบัญชีเจ้าของร้าน');
    if (!file) throw new Error('กรุณาเลือกรูปช่อก่อน');
    if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('รองรับเฉพาะ JPG, PNG และ WEBP');
    if (file.size > 5 * 1024 * 1024) throw new Error('รูปต้องมีขนาดไม่เกิน 5 MB');

    const slug = document.getElementById('ready-made-slug').value.trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('กรุณากรอก Slug ภาษาอังกฤษก่อนอัปโหลด');
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'webp';
    let storagePath;
    if (role === 'main') {
      storagePath = 'ready-made-bouquets/' + slug + '-cover.' + extension;
    } else {
      const folder = 'ready-made-bouquets/' + slug;
      const { data: existing, error: listError } = await supabaseClient.storage.from('flower-images').list(folder,{limit:200});
      if (listError) throw listError;
      const numbers = (existing || []).map(item => {
        const match = item.name.match(/^detail-(\d+)\./i);
        return match ? Number(match[1]) : 0;
      });
      const nextNumber = Math.max(0,...numbers) + 1;
      storagePath = folder + '/detail-' + String(nextNumber).padStart(2,'0') + '.' + extension;
    }

    readyMadeSetStatus('กำลังอัปโหลดภาพช่อ...');
    const { data, error } = await supabaseClient.storage.from('flower-images')
      .upload(storagePath,file,{upsert:true,contentType:file.type});
    if (error) throw error;
    const { data: publicData } = supabaseClient.storage.from('flower-images').getPublicUrl(data.path);
    if (role === 'main') document.getElementById('ready-made-image-url').value = publicData.publicUrl;
    readyMadeSetStatus(role === 'main' ? 'อัปโหลดภาพหลักแล้ว อย่าลืมบันทึกช่อ' : 'เพิ่มภาพประกอบแล้ว');
    fileInput.value = '';
    await loadReadyMadeBouquetImages();
  } catch (error) {
    readyMadeSetStatus('อัปโหลดภาพไม่สำเร็จ: ' + (error.message || error),true);
  }
}

async function loadReadyMadeBouquetImages() {
  const host = document.getElementById('ready-made-image-list');
  const slug = document.getElementById('ready-made-slug')?.value.trim().toLowerCase();
  if (!host) return;
  host.innerHTML = '';
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    host.textContent = 'กรอก Slug ก่อนจัดการภาพ';
    return;
  }
  try {
    const folder = 'ready-made-bouquets/' + slug;
    const [detailResult,rootResult] = await Promise.all([
      supabaseClient.storage.from('flower-images').list(folder,{limit:200}),
      supabaseClient.storage.from('flower-images').list('ready-made-bouquets',{limit:500})
    ]);
    if (detailResult.error) throw detailResult.error;
    if (rootResult.error) throw rootResult.error;
    const files = [
      ...(rootResult.data || []).filter(item => item.name.startsWith(slug + '-cover.') && /\.(jpg|jpeg|png|webp)$/i.test(item.name)).map(file=>({file,path:'ready-made-bouquets/'+file.name})),
      ...(detailResult.data || []).filter(item => /\.(jpg|jpeg|png|webp)$/i.test(item.name)).map(file=>({file,path:folder+'/'+file.name}))
    ].sort((a,b)=>a.file.name.localeCompare(b.file.name));
    if (!files.length) {
      host.textContent = 'ยังไม่มีภาพเพิ่มเติม';
      return;
    }
    files.forEach(entry => {
      const file = entry.file, path = entry.path;
      const url = supabaseClient.storage.from('flower-images').getPublicUrl(path).data.publicUrl;
      const card = document.createElement('div');
      card.style.cssText = 'display:inline-flex;flex-direction:column;gap:6px;width:120px;margin:6px;padding:8px;border:1px solid #465159;border-radius:10px;';
      const image = document.createElement('img');
      image.src = withImageVersion(url); image.alt = file.name;
      image.style.cssText = 'width:100%;aspect-ratio:1;object-fit:cover;border-radius:7px;';
      const label = document.createElement('small'); label.textContent = file.name;
      const main = document.createElement('button');
      main.type = 'button'; main.textContent = 'ใช้เป็นภาพหลัก';
      main.addEventListener('click',()=>{document.getElementById('ready-made-image-url').value=url;readyMadeSetStatus('เลือกภาพหลักแล้ว อย่าลืมกดบันทึกช่อ');});
      const crop = document.createElement('button');
      crop.type = 'button'; crop.textContent = 'ครอปภาพ';
      crop.addEventListener('click',()=>openManagedImageCrop('bouquet',path,url,1,'ready-made-images-status'));
      card.append(image,label,main,crop); host.appendChild(card);
    });
  } catch(error) {
    host.textContent = 'โหลดรูปเพิ่มเติมไม่สำเร็จ: ' + (error.message || error);
  }
}

function readyMadeGetFlowerSize(flowerId, sizeName) {
  const flower = readyMadeFlowerCatalog.find(item => Number(item.id) === Number(flowerId));
  return (flower?.sizes || []).find(size => size.name === sizeName) || null;
}

function updateReadyMadeCostPreview() {
  const rows = [...document.querySelectorAll('#ready-made-recipe-rows .ready-made-recipe-row')];
  let cost = 0, retailPrice = 0, componentMinutes = 0;
  let priceComplete = rows.length > 0, costComplete = rows.length > 0, timeComplete = rows.length > 0;
  rows.forEach(row => {
    const flowerId = Number(row.querySelector('[data-field="flower_id"]')?.value);
    const sizeName = row.querySelector('[data-field="size"]')?.value || '';
    const quantity = Number(row.querySelector('[data-field="quantity"]')?.value);
    const unitCostRaw = row.querySelector('[data-field="unit_cost"]')?.value.trim();
    const unitCost = unitCostRaw === '' ? NaN : Number(unitCostRaw);
    const size = readyMadeGetFlowerSize(flowerId, sizeName);
    const flower = readyMadeFlowerCatalog.find(item => Number(item.id) === flowerId);
    const production = readyMadeProductionCatalog.find(item => item.product_slug === flower?.slug && item.size === sizeName && item.is_active === true);
    if (size && Number.isFinite(Number(size.price)) && Number.isFinite(quantity) && quantity > 0) retailPrice += Number(size.price) * quantity;
    else priceComplete = false;
    if (Number.isFinite(unitCost) && unitCost >= 0 && Number.isFinite(quantity) && quantity > 0) cost += unitCost * quantity;
    else costComplete = false;
    if (production && Number(production.standard_minutes) > 0 && Number.isFinite(quantity) && quantity > 0) componentMinutes += Number(production.standard_minutes) * quantity;
    else timeComplete = false;
  });
  const priceInput = document.getElementById('ready-made-price');
  if (priceInput && !readyMadePriceManuallyEdited) {
    priceInput.value = priceComplete ? String(retailPrice.toFixed(2).replace(/\.00$/,'')) : '';
  }
  const bouquetPrice = priceInput && priceInput.value.trim() !== '' ? Number(priceInput.value) : NaN;
  const priceDifferenceEl = document.getElementById('ready-made-price-difference-preview');
  const costEl = document.getElementById('ready-made-cost-preview');
  const marginEl = document.getElementById('ready-made-margin-preview');
  const priceEl = document.getElementById('ready-made-price-preview');
  const timeEl = document.getElementById('ready-made-component-minutes-preview');
  const totalTimeEl = document.getElementById('ready-made-total-minutes-preview');
  const assemblyMinutes = Number(document.getElementById('ready-made-assembly-minutes')?.value);
  if (costEl) costEl.textContent = costComplete ? cost.toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท' : 'กรอกต้นทุนดอกไม้จริงให้ครบ';
  if (priceEl) priceEl.textContent = priceComplete ? retailPrice.toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท' : 'เลือกดอกไม้และขนาดให้ครบ';
  if (priceDifferenceEl) {
    if (!priceComplete || !Number.isFinite(bouquetPrice)) priceDifferenceEl.textContent = 'รอข้อมูลราคา';
    else {
      const diff = bouquetPrice - retailPrice;
      priceDifferenceEl.textContent = (diff > 0 ? '+' : '') + diff.toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท ' + (diff > 0 ? '(สูงกว่า)' : diff < 0 ? '(ต่ำกว่า)' : '(เท่ากัน)');
    }
  }
  if (marginEl) marginEl.textContent = Number.isFinite(bouquetPrice) && costComplete ? (bouquetPrice - cost).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท' : 'รอข้อมูลราคาขาย/ต้นทุนให้ครบ';
  if (timeEl) timeEl.textContent = timeComplete ? componentMinutes.toLocaleString('th-TH') + ' นาที' : 'ยังตั้งค่าเวลาให้ส่วนประกอบไม่ครบ';
  if (totalTimeEl) totalTimeEl.textContent = timeComplete && Number.isFinite(assemblyMinutes) && assemblyMinutes > 0 ? (componentMinutes + assemblyMinutes).toLocaleString('th-TH') + ' นาที' : 'รอระบุเวลาประกอบช่อ';
}

function markReadyMadePriceManual() {
  readyMadePriceManuallyEdited = true;
  updateReadyMadeCostPreview();
}

function resetReadyMadePriceToReference() {
  readyMadePriceManuallyEdited = false;
  updateReadyMadeCostPreview();
}

function resetReadyMadeBouquetForm() {
  readyMadePriceManuallyEdited = false;
  const form = document.getElementById('ready-made-bouquet-form');
  const rows = document.getElementById('ready-made-recipe-rows');
  if (!form || !rows) return;
  form.reset();
  document.getElementById('ready-made-id').value = '';
  document.getElementById('ready-made-display-order').value = '0';
  document.getElementById('ready-made-assembly-stage').value = 'ประกอบช่อสำเร็จรูป';
  rows.innerHTML = '';
  const wrappingRows = document.getElementById('ready-made-wrapping-slots');
  if (wrappingRows) wrappingRows.innerHTML = '';
  addReadyMadeRecipeRow();
  readyMadeSetStatus('');
  updateReadyMadeCostPreview();
}

async function loadReadyMadeBouquetAdmin() {
  const list = document.getElementById('ready-made-admin-list');
  if (!list) return;
  readyMadeSetStatus('กำลังโหลดข้อมูลช่อสำเร็จรูป...');
  list.textContent = 'กำลังโหลด...';
  try {
    const [bouquetResult, flowerResult, recipeResult, productionResult, componentTimeResult, wrappingCatalogResult, wrappingSlotsResult, recipeCostResult] = await Promise.all([
      supabaseClient.from('ready_made_bouquets').select('*').order('display_order',{ascending:true}).order('name',{ascending:true}),
      supabaseClient.from('flowers').select('id,slug,name_th,name_en,colors,sizes,is_active').order('display_order',{ascending:true}),
      supabaseClient.from('ready_made_bouquet_recipe_items').select('id,bouquet_id,flower_id,size,color,quantity,display_order').order('display_order',{ascending:true}),
      supabaseClient.from('ready_made_bouquet_production_settings').select('*'),
      supabaseClient.from('production_settings').select('product_slug,size,standard_minutes,is_active'),
      supabaseClient.from('wrapping_materials').select('id,slug,name,price,colors,is_active').order('name',{ascending:true}),
      supabaseClient.from('ready_made_bouquet_wrapping_slots').select('*').order('display_order',{ascending:true}),
      supabaseClient.rpc('get_ready_made_bouquet_admin_costs')
    ]);
    const failure = [bouquetResult,flowerResult,recipeResult,productionResult,componentTimeResult,wrappingCatalogResult,wrappingSlotsResult,recipeCostResult].find(result => result.error);
    if (failure) throw failure.error;
    readyMadeFlowerCatalog = flowerResult.data || [];
    readyMadeProductionCatalog = componentTimeResult.data || [];
    readyMadeWrappingCatalog = wrappingCatalogResult.data || [];
    readyMadeWrappingSlotsCatalog = wrappingSlotsResult.data || [];
    readyMadeRecipeCostCatalog = recipeCostResult.data || [];
    const recipeCostsById = new Map(readyMadeRecipeCostCatalog.map(row => [String(row.recipe_item_id), Number(row.unit_cost)]));
    const bouquets = bouquetResult.data || [];
    const recipes = (recipeResult.data || []).map(row => ({
      ...row,
      unit_cost: recipeCostsById.get(String(row.id)) ?? 0
    }));
    const production = productionResult.data || [];
    list.innerHTML = '';
    if (!bouquets.length) {
      list.textContent = 'ยังไม่มีช่อสำเร็จรูป กรุณาเพิ่มสูตรช่อแรก';
    } else {
      bouquets.forEach(bouquet => {
        const parts = recipes.filter(row => row.bouquet_id === bouquet.id);
        const cost = parts.reduce((sum,row) => sum + Number(row.quantity) * Number(row.unit_cost), 0);
        const setting = production.find(row => row.bouquet_id === bouquet.id);
        const card = document.createElement('article');
        card.className = 'ready-made-list-item';
        const title = document.createElement('strong');
        title.textContent = (bouquet.is_active ? '🟢 ' : '⚪ ') + bouquet.name + ' · ' + Number(bouquet.retail_price).toLocaleString('th-TH') + ' บาท';
        const componentMinutes = parts.reduce((sum,part) => {
          const flower = readyMadeFlowerCatalog.find(item => Number(item.id) === Number(part.flower_id));
          const componentSetting = readyMadeProductionCatalog.find(item => item.product_slug === flower?.slug && item.size === part.size && item.is_active === true);
          return sum + Number(componentSetting?.standard_minutes || 0) * Number(part.quantity || 0);
        },0);
        const totalMinutes = componentMinutes + Number(setting?.assembly_standard_minutes || 0);
        const details = document.createElement('p');
        details.textContent = 'สูตร v' + bouquet.recipe_version + ' · ต้นทุน ' + cost.toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท/ช่อ · ส่วนต่าง ' + (Number(bouquet.retail_price)-cost).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท · ส่วนต่างนี้ยังไม่หักส่วนลดและค่าใช้จ่ายอื่น · ทำดอก ' + componentMinutes + ' นาที · ประกอบ ' + Number(setting?.assembly_standard_minutes || 0) + ' นาที · รวม ' + totalMinutes + ' นาที';
        const recipeText = document.createElement('p');
        recipeText.textContent = parts.map(part => {
          const flower = readyMadeFlowerCatalog.find(item => Number(item.id) === Number(part.flower_id));
          return (flower?.name_th || flower?.name_en || flower?.slug || 'ดอกไม้') + ' ' + part.size + (part.color ? ' · ' + part.color : '') + ' × ' + part.quantity;
        }).join(' / ') || 'ยังไม่มีสูตร';
        const edit = document.createElement('button');
        edit.type = 'button'; edit.textContent = 'แก้ไข';
        edit.addEventListener('click', () => editReadyMadeBouquet(bouquet.id));
        card.append(title,details,recipeText,edit);
        list.appendChild(card);
      });
    }
    const priceInput = document.getElementById('ready-made-price');
    if (priceInput) priceInput.readOnly = true;
    const assemblyInput = document.getElementById('ready-made-assembly-minutes');
    if (assemblyInput && !assemblyInput.dataset.bound) {
      assemblyInput.addEventListener('input', updateReadyMadeCostPreview);
      assemblyInput.dataset.bound = '1';
    }
    if (!document.querySelector('#ready-made-recipe-rows .ready-made-recipe-row')) resetReadyMadeBouquetForm();
    readyMadeSetStatus('โหลดข้อมูลช่อสำเร็จรูปแล้ว');
  } catch (error) {
    list.textContent = 'โหลดข้อมูลไม่สำเร็จ';
    readyMadeSetStatus('โหลดข้อมูลช่อสำเร็จรูปไม่สำเร็จ: ' + (error.message || error), true);
  }
}

async function editReadyMadeBouquet(bouquetId) {
  const [bouquetResult,recipeResult,productionResult,slotResult] = await Promise.all([
    supabaseClient.from('ready_made_bouquets').select('*').eq('id',bouquetId).single(),
    supabaseClient.from('ready_made_bouquet_recipe_items').select('id,bouquet_id,flower_id,size,color,quantity,display_order').eq('bouquet_id',bouquetId).order('display_order',{ascending:true}),
    supabaseClient.from('ready_made_bouquet_production_settings').select('*').eq('bouquet_id',bouquetId).maybeSingle(),
    supabaseClient.from('ready_made_bouquet_wrapping_slots').select('*').eq('bouquet_id',bouquetId).order('display_order',{ascending:true})
  ]);
  const error = bouquetResult.error || recipeResult.error || productionResult.error || slotResult.error;
  if (error) { readyMadeSetStatus('โหลดสูตรเพื่อแก้ไขไม่สำเร็จ: ' + error.message,true); return; }
  const slots = slotResult.data || [];
  const choiceResult = slots.length
    ? await supabaseClient.from('ready_made_bouquet_wrapping_choices').select('*').in('slot_id',slots.map(slot => slot.id))
    : {data:[],error:null};
  if (choiceResult.error) { readyMadeSetStatus('โหลดตัวเลือกวัสดุห่อไม่สำเร็จ: ' + choiceResult.error.message,true); return; }
  const recipeCostsById = new Map(readyMadeRecipeCostCatalog.map(row => [String(row.recipe_item_id), Number(row.unit_cost)]));
  const recipeRowsWithCosts = (recipeResult.data || []).map(row => ({
    ...row,
    unit_cost: recipeCostsById.get(String(row.id)) ?? 0
  }));
  const bouquet = bouquetResult.data;
  const setting = productionResult.data || {};
  document.getElementById('ready-made-id').value = bouquet.id;
  document.getElementById('ready-made-name').value = bouquet.name || '';
  document.getElementById('ready-made-slug').value = bouquet.slug || '';
  document.getElementById('ready-made-price').value = bouquet.retail_price ?? '';
  document.getElementById('ready-made-price').readOnly = false;
  readyMadePriceManuallyEdited = true;
  document.getElementById('ready-made-price').oninput = () => updateReadyMadeCostPreview();
  document.getElementById('ready-made-display-order').value = bouquet.display_order ?? 0;
  document.getElementById('ready-made-description').value = bouquet.description || '';
  document.getElementById('ready-made-image-url').value = bouquet.image_url || '';
  await loadReadyMadeBouquetImages();
  document.getElementById('ready-made-assembly-minutes').value = setting.assembly_standard_minutes || '';
  document.getElementById('ready-made-assembly-stage').value = setting.assembly_stage_name || 'ประกอบช่อสำเร็จรูป';
  document.getElementById('ready-made-active').checked = !!bouquet.is_active;
  document.getElementById('ready-made-recipe-rows').innerHTML = '';
  recipeRowsWithCosts.forEach(item => addReadyMadeRecipeRow(item));
  if (!recipeRowsWithCosts.length) addReadyMadeRecipeRow();
  const wrappingHost = document.getElementById('ready-made-wrapping-slots');
  if (wrappingHost) wrappingHost.innerHTML = '';
  slots.forEach(slot => addReadyMadeWrappingSlot({
    ...slot,
    material_ids: (choiceResult.data || []).filter(choice => choice.slot_id === slot.id).map(choice => choice.material_id)
  }));
  updateReadyMadeCostPreview();
  readyMadeSetStatus('กำลังแก้ไข ' + bouquet.name);
  document.getElementById('ready-made-bouquet-form').scrollIntoView({behavior:'smooth',block:'start'});
}

async function saveReadyMadeBouquet(event) {
  event.preventDefault();
  const submitButton = document.querySelector('#ready-made-bouquet-form button[type="submit"]');
  if (submitButton?.disabled) return;
  if (submitButton) submitButton.disabled = true;
  const rows = [...document.querySelectorAll('#ready-made-recipe-rows .ready-made-recipe-row')];
  const recipeItems = rows.map((row,index) => ({
    flower_id: Number(row.querySelector('[data-field="flower_id"]')?.value),
    size: row.querySelector('[data-field="size"]')?.value || '',
    color: row.querySelector('[data-field="color"]')?.value || '',
    quantity: Number(row.querySelector('[data-field="quantity"]')?.value),
    unit_cost: row.querySelector('[data-field="unit_cost"]')?.value.trim() === '' ? null : Number(row.querySelector('[data-field="unit_cost"]')?.value),
    display_order: index
  }));
  const recipeForValidation = recipeItems.map(item => {
    const flower = readyMadeFlowerCatalog.find(row => Number(row.id) === item.flower_id);
    return {...item, flower_slug: flower?.slug || ''};
  });
  try {
    const domain = await getReadyMadeDomain();
    const validation = domain.validateReadyMadeRecipe({
      name: document.getElementById('ready-made-name').value.trim(),
      slug: document.getElementById('ready-made-slug').value.trim(),
      retail_price: document.getElementById('ready-made-price').value,
      recipe_version: 1
    }, recipeForValidation, readyMadeFlowerCatalog);
    if (!validation.valid) {
      readyMadeSetStatus('กรุณาตรวจสอบชื่อ ราคา และสูตรดอกไม้ให้ครบ (รวมถึงสีของดอกไม้ที่มีหลายสี)',true);
      return;
    }
    readyMadeSetStatus('กำลังบันทึกช่อและสูตร...');
    const payload = {
      id: document.getElementById('ready-made-id').value || null,
      name: document.getElementById('ready-made-name').value.trim(),
      slug: document.getElementById('ready-made-slug').value.trim(),
      description: document.getElementById('ready-made-description').value.trim(),
      image_url: document.getElementById('ready-made-image-url').value.trim() || null,
      retail_price: Number(document.getElementById('ready-made-price').value),
      display_order: Number(document.getElementById('ready-made-display-order').value) || 0,
      is_active: document.getElementById('ready-made-active').checked
    };
    const production = {
      assembly_standard_minutes: Number(document.getElementById('ready-made-assembly-minutes').value),
      assembly_stage_name: document.getElementById('ready-made-assembly-stage').value.trim() || 'ประกอบช่อสำเร็จรูป'
    };
    const wrappingSlots = [...document.querySelectorAll('#ready-made-wrapping-slots .ready-made-wrapping-slot')].map((card,index) => {
      const label = card.querySelector('[data-field="label"]')?.value.trim() || '';
      const defaultMaterialId = Number(card.querySelector('[data-field="default_material_id"]')?.value);
      const quantity = Number(card.querySelector('[data-field="quantity"]')?.value);
      const isChangeable = !!card.querySelector('[data-field="is_changeable"]')?.checked;
      let materialIds = [...card.querySelectorAll('[data-field="material_choice"]:checked')].map(input => Number(input.value));
      if (!materialIds.includes(defaultMaterialId)) materialIds.unshift(defaultMaterialId);
      if (!isChangeable) materialIds = [defaultMaterialId];
      if (!label || !Number.isSafeInteger(defaultMaterialId) || defaultMaterialId <= 0 ||
          !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 20) {
        throw new Error('กรุณาตรวจสอบชื่อ วัสดุต้นฉบับ จำนวน และตัวเลือกวัสดุห่อ');
      }
      return {
        slot_key: card.dataset.slotKey || ('slot-' + (index + 1)),
        label,
        default_material_id: defaultMaterialId,
        default_color: card.querySelector('[data-field="default_color"]')?.value || '',
        quantity,
        is_changeable: isChangeable,
        material_ids: [...new Set(materialIds)]
      };
    });
    const {data,error} = await supabaseClient.rpc('save_ready_made_bouquet_with_wrapping',{
      p_bouquet:payload,p_recipe_items:recipeItems,p_production:production,p_wrapping_slots:wrappingSlots
    });
    if (error) throw error;
    if (!data?.success) throw new Error('บันทึกข้อมูลไม่สำเร็จ');
    readyMadeSetStatus('บันทึกช่อสำเร็จแล้ว · สูตร v' + data.recipe_version);
    resetReadyMadeBouquetForm();
    await loadReadyMadeBouquetAdmin();
  } catch (error) {
    const rawMessage = error.message || String(error);
    const friendlyMessage = rawMessage.includes('bouquet_component_production_settings_incomplete')
      ? 'ดอกไม้บางชนิดในสูตรยังไม่ได้ตั้งค่าเวลามาตรฐานหรือ Stage Template ให้ครบ 100% กรุณาตรวจหน้าตั้งค่าการผลิตก่อน'
      : rawMessage.includes('invalid_bouquet_component_count')
        ? 'สูตรช่อต้องมีจำนวนดอกรวม 1–100 ดอกต่อช่อ'
        : rawMessage.includes('invalid_bouquet_wrapping_slot')
          ? 'วัสดุต้นฉบับและตัวเลือกวัสดุห่อต้องเปิดขาย และต้องเลือกวัสดุต้นฉบับไว้ในตัวเลือกด้วย'
          : rawMessage;
    readyMadeSetStatus('บันทึกไม่สำเร็จ: ' + friendlyMessage,true);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}
/* ===== END READY-MADE BOUQUET ADMIN ===== */


// ==========================================
// RESTORE OWNER ADMIN SESSION
// ==========================================
async function restoreOwnerAdminSession() {
  const ownerPanel = document.getElementById('owner-panel');
  const uploadArea = document.getElementById('upload-area');
  const status = document.getElementById('owner-status');
  if (!ownerPanel) return;
  if (uploadArea) uploadArea.hidden = true;
  try {
    const { data: { session }, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    if (!session) {
      ownerPanel.hidden = false;
      return;
    }

    // ตรวจสอบตัวตนกับ Supabase Auth Server ก่อนเปิด Dashboard
    // session ที่อ่านจาก browser storage ใช้เป็นเพียงสัญญาณว่าควรตรวจสอบต่อเท่านั้น
    const { data: { user }, error: userError } = await supabaseClient.auth.getUser();
    if (userError) throw userError;
    if (!user) {
      ownerPanel.hidden = false;
      return;
    }
    if (user.id !== OWNER_UID) {
      await supabaseClient.auth.signOut();
      ownerPanel.hidden = false;
      return;
    }
    if (!IS_ADMIN_PAGE) {
      ownerPanel.hidden = false;
      if (status) status.textContent = 'เข้าสู่ระบบแล้วค่ะ เปิด Admin Dashboard เพื่อจัดการร้าน';
      return;
    }
    if (!uploadArea) throw new Error('ไม่พบพื้นที่ Dashboard');
    ownerPanel.hidden = true;
    if (uploadArea) uploadArea.hidden = false;
    const menuToggle = document.getElementById('admin-menu-toggle');
    if (menuToggle) menuToggle.hidden = false;
    await showAdminSection('order-admin');
    startAdminOrderNotifications();
  } catch (err) {
    console.error('ตรวจสอบ Admin Session ไม่สำเร็จ:', err);
    if (uploadArea) uploadArea.hidden = true;
    ownerPanel.hidden = false;
    if (status) status.textContent = 'กรุณาเข้าสู่ระบบใหม่ค่ะ';
  }
}

// ===== OWNER LOGIN =====
async function ownerLogin() {

  const email = document.getElementById('owner-email').value.trim();
  const password = document.getElementById('owner-password').value;
  const status = document.getElementById('owner-status');
  const ownerPanel = document.getElementById('owner-panel');
  const uploadArea = document.getElementById('upload-area');

  status.textContent = 'กำลังเข้าสู่ระบบ...';
  if (uploadArea) uploadArea.hidden = true;

  try {

    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (error) throw error;

    if (data.user.id !== OWNER_UID) {
      await supabaseClient.auth.signOut();
      throw new Error('บัญชีนี้ไม่มีสิทธิ์เจ้าของร้าน');
    }

    status.textContent = 'เข้าสู่ระบบเจ้าของร้านสำเร็จค่ะ';

    if (!IS_ADMIN_PAGE) {
      window.location.href = 'admin.html';
      return;
    }

    ownerPanel.hidden = true;
    if (uploadArea) uploadArea.hidden = false;
    const menuToggle = document.getElementById('admin-menu-toggle');
    if (menuToggle) menuToggle.hidden = false;

    await showAdminSection('order-admin');

    if ('Notification' in window) {
      if (Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    }

    startAdminOrderNotifications();

  } catch (err) {

    status.textContent = err.message || 'เกิดข้อผิดพลาด';
    ownerPanel.hidden = false;
    if (uploadArea) uploadArea.hidden = true;

  }
}
// Shared owner-session lifecycle.
async function stopAdminOrderNotifications() {
  adminRealtimeReady = false;
  if (adminOrderRealtimeChannel) {
    const channel = adminOrderRealtimeChannel;
    adminOrderRealtimeChannel = null;
    try { await supabaseClient.removeChannel(channel); }
    catch (error) { console.warn('หยุดการแจ้งเตือน Admin ไม่สำเร็จ:', error); }
  }
}

async function ownerLogout() {
  await stopAdminOrderNotifications();
  const { error } = await supabaseClient.auth.signOut();
  if (error) console.error('ออกจากระบบไม่สำเร็จ:', error);
  const ownerPanel = document.getElementById('owner-panel');
  const uploadArea = document.getElementById('upload-area');
  if (uploadArea) uploadArea.hidden = true;
  if (ownerPanel) ownerPanel.hidden = false;
  const menuToggle = document.getElementById('admin-menu-toggle');
  if (menuToggle) menuToggle.hidden = true;
  closeAdminQuickMenu();
  const status = document.getElementById('owner-status');
  if (status) status.textContent = error ? 'ออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง' : 'ออกจากระบบแล้วค่ะ';
}

supabaseClient.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') {
    void stopAdminOrderNotifications();
    const ownerPanel = document.getElementById('owner-panel');
    const uploadArea = document.getElementById('upload-area');
    if (uploadArea) uploadArea.hidden = true;
    if (ownerPanel) ownerPanel.hidden = false;
    const menuToggle = document.getElementById('admin-menu-toggle');
    if (menuToggle) menuToggle.hidden = true;
    closeAdminQuickMenu();
  }
});
window.addEventListener('pagehide', () => { void stopAdminOrderNotifications(); }, { once: true });

// ==========================================
// ADMIN REALTIME ORDER NOTIFICATIONS
// ==========================================

let adminOrderRealtimeChannel = null;
let adminRealtimeReady = false;

const adminNotifiedEvents = new Set();

function startAdminOrderNotifications() {

  if (adminOrderRealtimeChannel) {
    return;
  }

  // ฟังก์ชันกลางสำหรับแจ้งเตือน
  async function sendAdminNotification(key, title, body) {

    // ป้องกันการแจ้งเตือนเหตุการณ์เดิมซ้ำ
    if (adminNotifiedEvents.has(key)) return;

    adminNotifiedEvents.add(key);

    // จำกัดจำนวนรายการที่เก็บไว้
    if (adminNotifiedEvents.size > 200) {
      const firstKey = adminNotifiedEvents.values().next().value;
      adminNotifiedEvents.delete(firstKey);
    }

    console.log(title, body);

    // โหลดรายการออเดอร์ใหม่
    if (typeof loadAdminOrders === 'function') {
      await loadAdminOrders('active');
    }
    if (typeof loadAdminDashboardSummary === 'function') {
      void loadAdminDashboardSummary();
    }

    // แจ้งเตือนบนหน้าจอ
    if (
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      new Notification(title, {
        body,
        icon: 'images/LOGO_ravvee1997_black.jpg'
      });
    }

    // เล่นเสียงแจ้งเตือน
    playAdminOrderNotificationSound();
  }

  adminOrderRealtimeChannel = supabaseClient
    .channel('admin-order-notifications')

    // ======================================
    // 1. มีออเดอร์ใหม่
    // ======================================

    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'orders'
      },
      async (payload) => {

        if (!adminRealtimeReady) return;

        const order = payload.new;

        await sendAdminNotification(
          `new-order-${order.id}`,
          '🌷 ravvee1997 มีออเดอร์ใหม่',
          `หมายเลขออเดอร์ ${order.order_number || order.id}`
        );

      }
    )

    // ======================================
    // 2. ลูกค้าส่งหลักฐานการชำระเงิน
    // ======================================

    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'payment_submissions'
      },
      async (payload) => {

        if (!adminRealtimeReady) return;

        const payment = payload.new;

        await sendAdminNotification(
          `new-payment-${payment.id}`,
          '💌 ลูกค้าส่งหลักฐานการชำระเงิน',
          `มีหลักฐานการชำระเงินใหม่สำหรับออเดอร์ ID ${payment.order_id}`
        );

      }
    )

    // ======================================
    // 3. ออเดอร์ถูกยกเลิก
    // ======================================

    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'orders'
      },
      async (payload) => {

        if (!adminRealtimeReady) return;

        const order = payload.new;

        if (order.status !== 'canceled') return;

        await sendAdminNotification(
          `canceled-order-${order.id}`,
          '⚠️ มีออเดอร์ถูกยกเลิก',
          `หมายเลขออเดอร์ ${order.order_number || order.id}`
        );

      }
    )

    .subscribe((status) => {

      console.log('Admin Realtime:', status);

      if (status === 'SUBSCRIBED') {
        adminRealtimeReady = true;
        console.log('เชื่อมต่อระบบแจ้งเตือนสำเร็จ 🌷');
      }

      if (
        status === 'CHANNEL_ERROR' ||
        status === 'TIMED_OUT' ||
        status === 'CLOSED'
      ) {
        adminRealtimeReady = false;
        console.error('เชื่อมต่อระบบแจ้งเตือนไม่สำเร็จ');
      }

    });

}

// ==========================================
// ADMIN NOTIFICATION SOUND
// ==========================================

function playAdminOrderNotificationSound() {

  try {

    const AudioContext =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContext) return;

    const audioContext = new AudioContext();

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.type = 'sine';
    oscillator.frequency.value = 880;

    gain.gain.setValueAtTime(
      0.15,
      audioContext.currentTime
    );

    gain.gain.exponentialRampToValueAtTime(
      0.001,
      audioContext.currentTime + 0.5
    );

    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.5);

    oscillator.onended = () => {
      audioContext.close();
    };

  } catch (error) {

    console.error('Notification sound error:', error);

  }

}
// ===== END OWNER LOGIN =====


let flowerCropState = null;

function getFlowerCropRatio() {
  return document.getElementById('image-role')?.value === 'gallery'
    ? { width: 1, height: 1, label: 'สี่เหลี่ยมจัตุรัส 1:1' }
    : { width: 4, height: 3, label: 'สี่เหลี่ยมผืนผ้า 4:3' };
}

function drawFlowerCrop() {
  if (!flowerCropState) return;
  const { image, canvas, zoom, x, y, ratio } = flowerCropState;
  const ctx = canvas.getContext('2d');
  const base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
  const scale = base * zoom;
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const minX = canvas.width - width;
  const minY = canvas.height - height;
  flowerCropState.x = Math.min(0, Math.max(minX, x));
  flowerCropState.y = Math.min(0, Math.max(minY, y));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, flowerCropState.x, flowerCropState.y, width, height);
}

function resetFlowerCrop() {
  if (!flowerCropState) return;
  const { image, canvas } = flowerCropState;
  const base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
  flowerCropState.zoom = 1;
  flowerCropState.x = (canvas.width - image.naturalWidth * base) / 2;
  flowerCropState.y = (canvas.height - image.naturalHeight * base) / 2;
  document.getElementById('flower-crop-zoom').value = '1';
  drawFlowerCrop();
}

function setupFlowerCropEditor() {
  const input = document.getElementById('flower-image');
  const role = document.getElementById('image-role');
  const canvas = document.getElementById('flower-crop-canvas');
  if (!input || !role || !canvas || input.dataset.cropBound) return;
  input.dataset.cropBound = '1';

  const loadPreview = () => {
    const file = input.files?.[0];
    const editor = document.getElementById('flower-crop-editor');
    if (!file) {
      editor.style.display = 'none';
      flowerCropState = null;
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return;
    const ratio = getFlowerCropRatio();
    canvas.width = 800;
    canvas.height = Math.round(800 * ratio.height / ratio.width);
    canvas.style.aspectRatio = ratio.width + ' / ' + ratio.height;
    document.getElementById('flower-crop-ratio-label').textContent = 'สัดส่วนภาพ: ' + ratio.label;
    const image = new Image();
    image.onload = () => {
      flowerCropState = { image, canvas, zoom: 1, x: 0, y: 0, ratio };
      editor.style.display = 'block';
      resetFlowerCrop();
    };
    image.onerror = () => {
      editor.style.display = 'none';
      document.getElementById('upload-status').textContent = 'เปิดไฟล์ภาพตัวอย่างไม่สำเร็จ';
    };
    image.src = URL.createObjectURL(file);
  };

  input.addEventListener('change', loadPreview);
  role.addEventListener('change', () => {
    if (input.files?.[0]) loadPreview();
  });
  document.getElementById('flower-crop-zoom').addEventListener('input', event => {
    if (!flowerCropState) return;
    const oldZoom = flowerCropState.zoom;
    const nextZoom = Number(event.target.value);
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const factor = nextZoom / oldZoom;
    flowerCropState.x = cx - (cx - flowerCropState.x) * factor;
    flowerCropState.y = cy - (cy - flowerCropState.y) * factor;
    flowerCropState.zoom = nextZoom;
    drawFlowerCrop();
  });
  document.getElementById('flower-crop-reset').addEventListener('click', resetFlowerCrop);

  let dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', event => {
    if (!flowerCropState) return;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!dragging || !flowerCropState) return;
    const rect = canvas.getBoundingClientRect();
    flowerCropState.x += (event.clientX - lastX) * canvas.width / rect.width;
    flowerCropState.y += (event.clientY - lastY) * canvas.height / rect.height;
    lastX = event.clientX;
    lastY = event.clientY;
    drawFlowerCrop();
  });
  const stopDrag = () => { dragging = false; };
  canvas.addEventListener('pointerup', stopDrag);
  canvas.addEventListener('pointercancel', stopDrag);
}


// เพิ่มเวอร์ชันให้ URL ภาพ เพื่อป้องกันเบราว์เซอร์/CDN แสดงภาพเก่าหลังแก้ไขไฟล์เดิม
function withImageVersion(url) {
  if (!url) return url;
  return url + (url.includes('?') ? '&' : '?') + 'v=' + Date.now();
}

// ===== MANAGED IMAGE CROP EDITOR =====
let managedCropState = null;

function getManagedCropRatioLabel(ratio) {
  if (Math.abs(ratio - 1) < 0.0001) return 'สัดส่วนภาพ: 1:1 · จัตุรัส';
  return ratio > 1 ? 'สัดส่วนภาพ: 4:3 · แนวนอน' : 'สัดส่วนภาพ: 4:3 · แนวตั้ง';
}

function drawManagedImageCrop() {
  if (!managedCropState) return;
  const s = managedCropState;
  const ctx = s.canvas.getContext('2d');
  const base = Math.max(s.canvas.width / s.image.naturalWidth, s.canvas.height / s.image.naturalHeight);
  const scale = base * s.zoom;
  const width = s.image.naturalWidth * scale;
  const height = s.image.naturalHeight * scale;
  s.x = Math.min(0, Math.max(s.canvas.width - width, s.x));
  s.y = Math.min(0, Math.max(s.canvas.height - height, s.y));
  ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
  ctx.drawImage(s.image, s.x, s.y, width, height);
}

function resetManagedImageCrop() {
  if (!managedCropState) return;
  const s = managedCropState;
  const base = Math.max(s.canvas.width / s.image.naturalWidth, s.canvas.height / s.image.naturalHeight);
  s.zoom = 1;
  s.x = (s.canvas.width - s.image.naturalWidth * base) / 2;
  s.y = (s.canvas.height - s.image.naturalHeight * base) / 2;
  document.getElementById(s.prefix + '-zoom').value = '1';
  drawManagedImageCrop();
}

async function openManagedImageCrop(kind, storagePath, imageUrl, ratio, statusId) {
  const prefix = kind + '-managed-crop';
  const status = document.getElementById(statusId);
  try {
    const { data: authData, error: authError } = await supabaseClient.auth.getUser();
    if (authError) throw authError;
    if (authData.user?.id !== OWNER_UID) throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่ปรับรูปได้');
    status.textContent = 'กำลังเปิดภาพสำหรับปรับครอบ...';
    const { data: originalBlob, error } = await supabaseClient.storage.from('flower-images').download(storagePath);
    if (error) throw error;

    const canvas = document.getElementById(prefix + '-canvas');
    const aspect = document.getElementById(prefix + '-aspect');
    const initialRatio = Number(aspect?.value) || ratio || 1;
    if (aspect) aspect.value = String(initialRatio);
    canvas.width = 1200;
    canvas.height = Math.round(1200 / initialRatio);

    const image = new Image();
    const objectUrl = URL.createObjectURL(originalBlob);
    image.onload = () => {
      managedCropState = { kind, prefix, storagePath, originalBlob, mimeType: originalBlob.type || 'image/jpeg', canvas, image, objectUrl, ratio: initialRatio, zoom: 1, x: 0, y: 0, statusId };
      document.getElementById(prefix + '-ratio').textContent = getManagedCropRatioLabel(initialRatio);
      document.getElementById(prefix + '-editor').style.display = 'block';
      resetManagedImageCrop();
      document.getElementById(prefix + '-editor').scrollIntoView({ behavior: 'smooth', block: 'center' });
      status.textContent = 'จัดตำแหน่งภาพได้เลยค่ะ';
    };
    image.onerror = () => { URL.revokeObjectURL(objectUrl); status.textContent = 'เปิดภาพไม่สำเร็จ'; };
    image.src = objectUrl;

    const zoom = document.getElementById(prefix + '-zoom');
    if (!zoom.dataset.bound) {
      zoom.dataset.bound = '1';
      aspect?.addEventListener('change', event => {
        if (!managedCropState || managedCropState.prefix !== prefix) return;
        const nextRatio = Number(event.target.value);
        if (![1, 4 / 3, 3 / 4].some(value => Math.abs(value - nextRatio) < 0.0001)) return;
        managedCropState.ratio = nextRatio;
        managedCropState.canvas.width = 1200;
        managedCropState.canvas.height = Math.round(1200 / nextRatio);
        document.getElementById(prefix + '-ratio').textContent = getManagedCropRatioLabel(nextRatio);
        resetManagedImageCrop();
      });
      zoom.addEventListener('input', event => {
        if (!managedCropState || managedCropState.prefix !== prefix) return;
        const state = managedCropState, next = Number(event.target.value), factor = next / state.zoom;
        state.x = state.canvas.width / 2 - (state.canvas.width / 2 - state.x) * factor;
        state.y = state.canvas.height / 2 - (state.canvas.height / 2 - state.y) * factor;
        state.zoom = next;
        drawManagedImageCrop();
      });
      document.getElementById(prefix + '-reset').addEventListener('click', resetManagedImageCrop);
      document.getElementById(prefix + '-cancel').addEventListener('click', () => {
        if (managedCropState?.prefix !== prefix) return;
        URL.revokeObjectURL(managedCropState.objectUrl);
        managedCropState = null;
        document.getElementById(prefix + '-editor').style.display = 'none';
      });
      document.getElementById(prefix + '-save').addEventListener('click', () => saveManagedImageCrop(prefix));
      let dragging = false, lastX = 0, lastY = 0;
      canvas.addEventListener('pointerdown', event => {
        if (!managedCropState || managedCropState.prefix !== prefix) return;
        dragging = true; lastX = event.clientX; lastY = event.clientY; canvas.setPointerCapture(event.pointerId);
      });
      canvas.addEventListener('pointermove', event => {
        if (!dragging || !managedCropState || managedCropState.prefix !== prefix) return;
        const rect = canvas.getBoundingClientRect();
        managedCropState.x += (event.clientX - lastX) * canvas.width / rect.width;
        managedCropState.y += (event.clientY - lastY) * canvas.height / rect.height;
        lastX = event.clientX; lastY = event.clientY; drawManagedImageCrop();
      });
      const stop = () => { dragging = false; };
      canvas.addEventListener('pointerup', stop);
      canvas.addEventListener('pointercancel', stop);
    }
  } catch (error) {
    console.error('เปิดเครื่องมือครอบภาพไม่สำเร็จ:', error);
    status.textContent = error.message || 'เปิดเครื่องมือครอบภาพไม่สำเร็จ';
  }
}

async function saveManagedImageCrop(prefix) {
  const s = managedCropState;
  if (!s || s.prefix !== prefix) return;
  const status = document.getElementById(s.statusId);
  const button = document.getElementById(prefix + '-save');
  try {
    const { data: authData, error: authError } = await supabaseClient.auth.getUser();
    if (authError) throw authError;
    if (authData.user?.id !== OWNER_UID) throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่บันทึกรูปได้');

    button.disabled = true;
    status.textContent = 'กำลังตรวจสอบภาพต้นฉบับและบันทึกรูปที่ปรับแล้ว...';
    const mime = ['image/jpeg', 'image/png', 'image/webp'].includes(s.mimeType) ? s.mimeType : 'image/jpeg';
    const croppedBlob = await new Promise((resolve, reject) => {
      s.canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('สร้างภาพที่ครอบแล้วไม่สำเร็จ')), mime, 0.92);
    });
    const filename = s.storagePath.split('/').pop();

    // สำรองต้นฉบับเพียงครั้งเดียวต่อไฟล์ โดยตรวจพบทั้งชื่อสำรองแบบใหม่และแบบเก่า
    const { data: existingBackups, error: backupListError } = await supabaseClient.storage
      .from('flower-images')
      .list('originals', { search: filename, limit: 1000 });
    if (backupListError) throw new Error('ตรวจสอบภาพสำรองไม่สำเร็จ: ' + backupListError.message);

    const hasOriginalBackup = (existingBackups || []).some(file =>
      file.name === filename || file.name.endsWith('-' + filename)
    );

    if (!hasOriginalBackup) {
      status.textContent = 'กำลังสำรองภาพต้นฉบับครั้งแรก...';
      const backupPath = s.kind === 'bouquet' ? 'originals/ready-made-bouquets__' + s.storagePath.replace(/\//g, '__') : 'originals/' + filename;
      const { error: backupError } = await supabaseClient.storage
        .from('flower-images')
        .upload(backupPath, s.originalBlob, { upsert: false, contentType: s.mimeType });
      if (backupError) throw new Error('สำรองภาพต้นฉบับไม่สำเร็จ: ' + backupError.message);
    }

    status.textContent = 'กำลังบันทึกภาพที่ครอบแล้ว...';
    const { error: saveError } = await supabaseClient.storage
      .from('flower-images')
      .upload(s.storagePath, croppedBlob, { upsert: true, contentType: mime, cacheControl: '0' });
    if (saveError) throw saveError;

    URL.revokeObjectURL(s.objectUrl);
    document.getElementById(prefix + '-editor').style.display = 'none';
    managedCropState = null;
    status.textContent = 'บันทึกรูปที่ปรับแล้วเรียบร้อยค่ะ (สำรองต้นฉบับไว้ใน originals แล้ว)';
    if (s.kind === 'flower') await loadManageImages();
    else if (s.kind === 'wrapping') await loadManageWrappingImages();
    else if (s.kind === 'bouquet') await loadReadyMadeBouquetImages();
    else if (s.kind === 'overview') {
      const slug = filename.replace(/-\d+\.(jpg|jpeg|png|webp)$/i, '');
      await loadFlowerOverviewPreview(slug);
      await loadFlowerImages();
      await loadAdminFlowers();
    }
  } catch (error) {
    console.error('บันทึกรูปที่ครอบแล้วไม่สำเร็จ:', error);
    status.textContent = error.message || 'บันทึกรูปไม่สำเร็จ';
  } finally {
    button.disabled = false;
  }
}
// ===== END MANAGED IMAGE CROP EDITOR =====

async function uploadFlowerImage() {
  const status = document.getElementById('upload-status');
  const fileInput = document.getElementById('flower-image');
  const file = fileInput.files?.[0];
  const flowerCode = document.getElementById('flower-code').value.trim().toLowerCase();
  const flowerColor = document.getElementById('flower-color').value.trim().toLowerCase();
  const imageRole = document.getElementById('image-role').value;

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const user = sessionData.session?.user;
    if (!user || user.id !== OWNER_UID) throw new Error('กรุณาเข้าสู่ระบบด้วยบัญชีเจ้าของร้าน');
    if (!/^[a-z0-9-]+$/.test(flowerCode)) throw new Error('กรุณาใส่ชื่อดอกไม้ภาษาอังกฤษ เช่น hibiscus');
    if (!/^[a-z0-9-]+$/.test(flowerColor)) throw new Error('กรุณาใส่สีภาษาอังกฤษ เช่น pink, red หรือ mix');
    if (!file) throw new Error('กรุณาเลือกรูปก่อน');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('รองรับเฉพาะ JPG, PNG และ WEBP');
    if (file.size > 5 * 1024 * 1024) throw new Error('รูปต้นฉบับต้องมีขนาดไม่เกิน 5 MB');
    if (!flowerCropState) throw new Error('กรุณารอให้ภาพตัวอย่างพร้อมก่อนอัปโหลด');

    status.textContent = 'กำลังเตรียมภาพและสำรองต้นฉบับ...';
    const { data: storageFiles, error: listError } = await supabaseClient.storage.from('flower-images').list('', { limit: 1000 });
    if (listError) throw listError;

    const extension = file.name.split('.').pop().toLowerCase();
    const prefix = `${flowerCode}-`;
    const flowerFiles = (storageFiles || []).filter(item => item.name.startsWith(prefix));
    let imageNumber;

    if (imageRole === 'gallery') {
      if (flowerFiles.some(item => new RegExp('-0\\.(jpg|jpeg|png|webp)$', 'i').test(item.name))) {
        throw new Error('ดอกไม้นี้มีรูปแกลเลอรีเลข 0 แล้วค่ะ');
      }
      imageNumber = 0;
    } else {
      const existingNumbers = flowerFiles.map(item => {
        const match = item.name.match(/-(\\d+)\\.[^.]+$/);
        return match ? Number(match[1]) : 0;
      });
      imageNumber = Math.max(0, ...existingNumbers) + 1;
    }

    const filename = `${flowerCode}-${flowerColor}-${imageNumber}.${extension}`;
    if (flowerFiles.some(item => item.name === filename)) throw new Error('มีชื่อไฟล์นี้อยู่แล้ว กรุณาตรวจสอบอีกครั้งค่ะ');

    const backupPath = `originals/${Date.now()}-${filename}`;
    const { error: backupError } = await supabaseClient.storage.from('flower-images').upload(backupPath, file, { upsert: false, contentType: file.type });
    if (backupError) throw new Error('สำรองภาพต้นฉบับไม่สำเร็จ จึงยังไม่ได้อัปโหลดภาพที่ปรับแล้ว: ' + backupError.message);

    const mime = file.type;
    const croppedBlob = await new Promise((resolve, reject) => {
      document.getElementById('flower-crop-canvas').toBlob(blob => blob ? resolve(blob) : reject(new Error('สร้างภาพที่ครอบแล้วไม่สำเร็จ')), mime, 0.94);
    });

    status.textContent = 'กำลังอัปโหลดภาพที่ปรับตำแหน่งแล้ว...';
    const croppedFile = new File([croppedBlob], filename, { type: mime, lastModified: Date.now() });
    const { error: uploadError } = await supabaseClient.storage.from('flower-images').upload(filename, croppedFile, { upsert: false, contentType: mime });
    if (uploadError) throw uploadError;

    status.textContent = `อัปโหลดสำเร็จค่ะ 🌷 ภาพต้นฉบับสำรองไว้ที่ ${backupPath}`;
    fileInput.value = '';
    document.getElementById('flower-crop-editor').style.display = 'none';
    flowerCropState = null;
    await loadFlowerImages();
  } catch (err) {
    console.error('อัปโหลดรูปดอกไม้ไม่สำเร็จ:', err);
    status.textContent = err.message || 'อัปโหลดไม่สำเร็จ';
  }
}

async function loadManageImages() {
  const flowerCode = document.getElementById('manage-flower-code').value.trim();
  const flowerColor = document.getElementById('manage-flower-color').value.trim().toLowerCase();
  const list = document.getElementById('manage-image-list');
  const status = document.getElementById('manage-image-status');

  list.innerHTML = '';

  if (!flowerCode || !flowerColor) {
    status.textContent = 'กรุณาเลือกดอกไม้และกรอกสี';
    return;
  }

  status.textContent = 'กำลังโหลดรูปภาพ...';

  const { data, error } = await supabaseClient
    .storage
    .from('flower-images')
    .list('', { limit: 1000 });

  if (error) {
    status.textContent = 'โหลดรูปภาพไม่สำเร็จ: ' + error.message;
    return;
  }

  const images = (data || []).filter(file => {
    const match = file.name.match(/^(.+)-([a-z0-9-]+)-(\d+)\.(jpg|jpeg|png|webp)$/i);
    return match &&
      match[1].toLowerCase() === flowerCode.toLowerCase() &&
      match[2].toLowerCase() === flowerColor;
  });

  if (images.length === 0) {
    status.textContent = 'ยังไม่พบรูปภาพของดอกไม้สีนี้';
    return;
  }

  status.textContent = 'พบรูปภาพ ' + images.length + ' รูป';

  images.sort((a, b) => a.name.localeCompare(b.name));

  images.forEach(file => {
    const imageUrl = supabaseClient
      .storage
      .from('flower-images')
      .getPublicUrl(file.name).data.publicUrl;

    const card = document.createElement('div');
    card.style.cssText =
      'border:1px solid #e8e1d8;border-radius:12px;padding:10px;background:#fff;';

    const img = document.createElement('img');
    img.src = imageUrl + (imageUrl.includes('?') ? '&' : '?') + 'v=' + Date.now();
    img.alt = file.name;
    img.style.cssText =
      'width:100%;height:150px;object-fit:contain;border-radius:8px;';

    const name = document.createElement('p');
    name.textContent = file.name;
    name.style.cssText = 'font-size:11px;word-break:break-all;';

    card.appendChild(img);
   card.appendChild(name);

// ปุ่มกำหนดเป็นภาพหลัก
const mainButton = document.createElement('button');
mainButton.type = 'button';
mainButton.textContent = 'กำหนดเป็นภาพหลัก';
mainButton.style.cssText = 'width:100%;margin:4px 0;padding:8px;background:#554638;color:white;border:0;border-radius:8px;cursor:pointer;';
mainButton.onclick = () => setManageImageRole(file.name, 'main');
card.appendChild(mainButton);

// ปุ่มกำหนดเป็นภาพเพิ่มเติม
const detailButton = document.createElement('button');
detailButton.type = 'button';
detailButton.textContent = 'กำหนดเป็นภาพเพิ่มเติม';
detailButton.style.cssText = 'width:100%;margin:4px 0;padding:8px;background:#e8dfd2;color:#40372f;border:0;border-radius:8px;cursor:pointer;';
detailButton.onclick = () => setManageImageRole(file.name, 'detail');
card.appendChild(detailButton);

    const cropButton = document.createElement('button');
    cropButton.type = 'button';
    cropButton.textContent = 'ปรับครอบภาพ';
    cropButton.style.cssText = 'width:100%;margin:4px 0;padding:8px;background:#f3eee8;color:#554638;border:1px solid #d8c9bd;border-radius:8px;cursor:pointer;';
    cropButton.onclick = () => openManagedImageCrop(
      'flower', file.name, imageUrl,
      1,
      'manage-image-status'
    );
    card.appendChild(cropButton);

list.appendChild(card);
  });
}
async function setManageImageRole(filename, role) {
  const flowerCode =
    document.getElementById('manage-flower-code').value.trim().toLowerCase();

  const flowerColor =
    document.getElementById('manage-flower-color').value.trim().toLowerCase();

  const status = document.getElementById('manage-image-status');

  try {
    const { data: sessionData } =
      await supabaseClient.auth.getSession();

    const user = sessionData.session?.user;

    if (!user || user.id !== OWNER_UID) {
      throw new Error('กรุณาเข้าสู่ระบบด้วยบัญชีเจ้าของร้าน');
    }

if (role === 'main') {
  // เปลี่ยนภาพหลักเดิมของดอกไม้สีเดียวกัน
  // ให้กลายเป็นภาพเพิ่มเติมก่อน
  const { error: updateError } = await supabaseClient
    .from('flower_image_settings')
    .update({ image_role: 'detail' })
    .eq('item_type', 'flower')
    .eq('flower_slug', flowerCode)
    .eq('color_slug', flowerColor)
    .eq('image_role', 'main');

  if (updateError) throw updateError;
}
    const { error } = await supabaseClient
      .from('flower_image_settings')
      .upsert({
        item_type: 'flower',
        flower_slug: flowerCode,
        wrapping_slug: null,
        color_slug: flowerColor,
        image_filename: filename,
        image_role: role
      }, {
        onConflict: 'flower_slug,image_filename'
      });

    if (error) throw error;

    status.textContent =
      role === 'main'
        ? 'กำหนดภาพหลักเรียบร้อยแล้ว'
        : 'กำหนดภาพเพิ่มเติมเรียบร้อยแล้ว';

  } catch (err) {
    status.textContent = err.message || 'บันทึกไม่สำเร็จ';
  }
}

// ===== LOAD FLOWER PRODUCT DATA =====
let flowerProducts = {};
let selectedFlowerColor = '';
let selectedFlowerSize = null;

// เติมรายชื่อดอกไม้ลงใน Dropdown
function fillFlowerSelect(selectId) {
  const select = document.getElementById(selectId);
  if (!select) return;

  const oldValue = select.value;
  select.innerHTML = '<option value="">เลือกดอกไม้</option>';

  Object.values(flowerProducts).forEach(flower => {
    const option = document.createElement('option');
    option.value = flower.slug;
    option.textContent = flower.name_en || flower.name_th;
    select.appendChild(option);
  });

  if (oldValue && flowerProducts[oldValue]) {
    select.value = oldValue;
  }
}

// เติมสีตามดอกไม้ที่เลือก
function fillColorSelect(flowerSelectId, colorSelectId) {
  const flowerSelect = document.getElementById(flowerSelectId);
  const colorSelect = document.getElementById(colorSelectId);

  if (!flowerSelect || !colorSelect) return;

  const flower = flowerProducts[flowerSelect.value];

  colorSelect.innerHTML = '<option value="">เลือกสี</option>';

  if (!flower || !Array.isArray(flower.colors)) return;

  flower.colors.forEach(color => {
    const option = document.createElement('option');
    option.value = color;
    option.textContent = color;
    colorSelect.appendChild(option);
  });
}

async function loadFlowerProducts() {
  const { data, error } = await supabaseClient
    .from('flowers')
    .select('*')
    .eq('is_active', true);

  if (error) {
    console.error('โหลดข้อมูลดอกไม้ไม่สำเร็จ:', error);
    return;
  }

  flowerProducts = {};

  data.forEach(flower => {
    flowerProducts[flower.slug] = flower;
  });

  // เติมรายชื่อดอกไม้ทั้งสองส่วน
  fillFlowerSelect('flower-code');
  fillFlowerSelect('manage-flower-code');

  // เปลี่ยนสีตามดอกไม้ที่เลือก
  fillColorSelect('flower-code', 'flower-color');
  fillColorSelect('manage-flower-code', 'manage-flower-color');

  const flowerCodeSelect = document.getElementById('flower-code');
  if (flowerCodeSelect) {
    flowerCodeSelect.onchange = () => fillColorSelect('flower-code', 'flower-color');
  }

  const manageFlowerCodeSelect = document.getElementById('manage-flower-code');
  if (manageFlowerCodeSelect) {
    manageFlowerCodeSelect.onchange = () => fillColorSelect('manage-flower-code', 'manage-flower-color');
  }
}
// ===== END LOAD FLOWER PRODUCT DATA =====

// ===== WRAPPING MATERIAL SYSTEM =====

let wrappingMaterials = [];
let selectedWrappingMaterial = null;
let selectedWrappingColor = '';
  
// รายการวัสดุห่อในตะกร้า
let wrappingCart = [];

// เพิ่มวัสดุห่อลงตะกร้า
function addWrapping() {
  // ตรวจสอบว่าเลือกวัสดุห่อแล้วหรือยัง
  if (!selectedWrappingMaterial) {
    alert('กรุณาเลือกวัสดุห่อก่อน');
    return;
  }

  const material = selectedWrappingMaterial;

  // ตรวจสอบสีที่มีให้เลือก
  const availableColors = Array.isArray(material.colors)
    ? material.colors
    : [];

  // ถ้ามีหลายสี ต้องตรวจสอบว่าสีที่เลือกถูกต้อง
  if (
    availableColors.length > 0 &&
    !availableColors.includes(selectedWrappingColor)
  ) {
    alert('กรุณาเลือกสีวัสดุห่อก่อน');
    return;
  }

  const amount = Math.max(
    1,
    Math.floor(Number(document.getElementById('wrappingQty').value) || 1)
  );

  const materialName = material.name;
  const materialPrice = Number(material.price || 0);
  const materialColor = selectedWrappingColor || '';

  const existingItem = wrappingCart.find(item =>
    item.name === materialName &&
    item.price === materialPrice &&
    item.color === materialColor
  );

  if (existingItem) {
    existingItem.qty += amount;
    existingItem.line_total =
      existingItem.unit_price * existingItem.qty;
  } else {
    wrappingCart.push({
      name: materialName,
      price: materialPrice,
      color: materialColor,
      qty: amount,

      product_name: materialName,
      product_slug: material.slug || '',
      image_url: material.image_url || '',
      size: '',
      unit: material.unit || 'ชิ้น',

      unit_price: materialPrice,
      line_total: materialPrice * amount,

      item_details: {
        material_id: material.id || null,
        description: material.description || ''
      }
    });
  }

  renderWrappingCart();
}

// แสดงรายการวัสดุห่อ
function renderWrappingCart() {
  const area = document.getElementById('wrappingCart');

  if (!area) return;

  if (wrappingCart.length === 0) {
    area.innerHTML = '<p class="note">ยังไม่มีวัสดุในรายการ</p>';
  } else {
    area.innerHTML = wrappingCart.map((item, index) =>
      '<div class="cart-item">' +

        '<div class="cart-item-top">' +
          '<strong class="cart-item-name">' +
            item.name +
            (item.color ? ' · ' + item.color : '') +
          '</strong>' +
          '<strong class="cart-item-total">' +
            (item.qty * item.price) + ' บาท' +
          '</strong>' +
        '</div>' +

        '<div class="cart-item-bottom">' +
          '<div class="cart-item-controls">' +
            '<button type="button" onclick="changeWrappingQty(' + index + ',-1)">−</button>' +
            '<span>' + item.qty + ' ชิ้น</span>' +
            '<button type="button" onclick="changeWrappingQty(' + index + ',1)">+</button>' +
          '</div>' +
          '<button type="button" class="cart-delete" onclick="removeWrapping(' + index + ')">ลบ</button>' +
        '</div>' +

      '</div>'
    ).join('');
  }

  updateTotal();
  updateBottomNavCartCount();
}
// ลบวัสดุออกจากตะกร้า
function removeWrapping(index) {
  if (index < 0 || index >= wrappingCart.length) return;

  wrappingCart.splice(index, 1);
  renderWrappingCart();
}
  
function changeWrappingQty(index, change) {
  if (!wrappingCart[index]) return;

 wrappingCart[index].qty = Math.max(
  1,
  wrappingCart[index].qty + change
);

wrappingCart[index].line_total =
  wrappingCart[index].unit_price * wrappingCart[index].qty;
  renderWrappingCart();
}
 

// โหลดข้อมูลวัสดุห่อจาก Supabase
async function loadWrappingMaterials() {
  const gallery = document.getElementById('wrappingGallery');

  if (!gallery) return;

  gallery.textContent = 'กำลังโหลดวัสดุห่อ...';

  try {
    const { data, error } = await supabaseClient
      .from('wrapping_materials')
      .select('*')
      .eq('is_active', true)
      .order('created_at', { ascending: false });

    if (error) throw error;

    wrappingMaterials = data || [];
    gallery.innerHTML = '';

    if (wrappingMaterials.length === 0) {
      gallery.textContent = 'ยังไม่มีวัสดุห่อในระบบ';
      return;
    }

    wrappingMaterials.forEach(material => {
      const card = document.createElement('div');

      card.style.cssText =
        'width:100%;min-width:0;cursor:pointer;border:1px solid #e8e1d8;border-radius:10px;padding:6px;margin:0;background:white;';

      const image = document.createElement('img');

      image.src = withImageVersion(material.image_url || '');
      image.alt = 'Wrapping material';
      image.style.cssText =
        'width:100%;aspect-ratio:1/1;height:auto;object-fit:cover;border-radius:8px;';

      card.appendChild(image);

      card.onclick = () => selectWrappingMaterial(material);

      gallery.appendChild(card);
    });

  } catch (error) {
    gallery.textContent =
      'โหลดวัสดุห่อไม่สำเร็จ: ' + error.message;
  }
}


// เลือกวัสดุห่อ
async function selectWrappingMaterial(material) {
  selectedWrappingMaterial = material;
  selectedWrappingColor = '';
  
  const mainImage = document.getElementById('mainWrappingImage');
  const detailGallery = document.getElementById('wrappingDetailGallery');
  const colorOptions = document.getElementById('wrappingColorOptions');

  const logoUrl =
    'https://raw.githubusercontent.com/ravvee1997/ravvee1997.github.io/main/images/LOGO_ravvee1997_white.jpg';

  // ซ่อนชื่อวัสดุ ไม่ให้แสดงใต้รูป
const nameElement = document.getElementById('selectedWrappingName');
if (nameElement) {
  nameElement.textContent = material.name || '';
  nameElement.style.display = 'block';
}
  // แสดงรายละเอียดและราคา
  document.getElementById('selectedWrappingDescription').textContent =
    (material.description || '') +
    ' | ราคา ' +
    Number(material.price || 0).toLocaleString('th-TH') +
    ' บาท';

  document.getElementById('wrappingProductDetails')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // เริ่มต้นด้วยภาพรวมของวัสดุห่อ ก่อนเลือกสี
  mainImage.src = withImageVersion(material.image_url) || logoUrl;
  mainImage.alt = material.name || 'Wrapping material';

  detailGallery.innerHTML = '';

  // สร้างปุ่มเลือกสี
  colorOptions.innerHTML = '';

  const colors = Array.isArray(material.colors)
    ? material.colors
    : [];

  if (colors.length === 0) {
    colorOptions.textContent = 'วัสดุนี้ไม่มีตัวเลือกสี';

    await loadWrappingMaterialImages(material, null);
    return;
  }

  colors.forEach((color, index) => {
  const button = document.createElement('button');

  button.type = 'button';
  button.textContent = color;

  button.style.cssText =
    'padding:8px 16px;border:1px solid #d8cfc5;border-radius:20px;background:white;color:#555;cursor:pointer;';

  button.onclick = async event => {
    // แสดงสีที่กำลังเลือก
    Array.from(colorOptions.children).forEach(item => {
      item.style.background = 'white';
      item.style.color = '#555';
      item.style.borderColor = '#d8cfc5';
    });

    button.style.background = '#e9e1d8';
    button.style.color = '#333';
    button.style.borderColor = '#b9aa9a';

    selectedWrappingColor = color;

    await loadWrappingMaterialImages(material, color);
    if (event?.isTrusted) {
      document.getElementById('wrappingPurchaseControls')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  colorOptions.appendChild(button);

  // รอให้ลูกค้าเลือกสีเอง จึงค่อยโหลดภาพสินค้าของสีนั้น
});
}


// โหลดรูปภาพตามวัสดุและสีที่เลือก
async function loadWrappingMaterialImages(material, color) {
  const mainImage = document.getElementById('mainWrappingImage');
  const detailGallery = document.getElementById('wrappingDetailGallery');

  const logoUrl =
    'https://raw.githubusercontent.com/ravvee1997/ravvee1997.github.io/main/images/LOGO_ravvee1997_white.jpg';

  detailGallery.textContent = 'กำลังโหลดรูปภาพ...';

  try {
    let query = supabaseClient
      .from('wrapping_image_settings')
      .select('*')
      .eq('material_id', Number(material.id));

    if (color !== null) {
      query = query.eq('color', color);
    }

    const { data, error } = await query
      .order('display_order', { ascending: true });

    if (error) throw error;

    const images = data || [];

    const mainItem = images.find(
      item => item.image_role === 'main'
    );

    const detailItems = images.filter(
      item => item.image_role === 'detail'
    );

    // แสดงรูปหลักของสีที่เลือก
    if (mainItem) {
      const { data: imageData } = supabaseClient
        .storage
        .from('flower-images')
        .getPublicUrl(mainItem.image_filename);

      mainImage.src = imageData.publicUrl + (imageData.publicUrl.includes('?') ? '&' : '?') + 'v=' + Date.now();
    } else {
      mainImage.src = material.image_url ? material.image_url + (material.image_url.includes('?') ? '&' : '?') + 'v=' + Date.now() : logoUrl;
    }

    mainImage.alt = material.name || 'Wrapping material';

    detailGallery.innerHTML = '';

 if (detailItems.length === 0) {
  detailGallery.innerHTML = '';
  return;
}

    detailItems.forEach(item => {
      const { data: imageData } = supabaseClient
        .storage
        .from('flower-images')
        .getPublicUrl(item.image_filename);

      const card = document.createElement('div');

      card.style.cssText =
        'cursor:pointer;width:90px;border:1px solid #e8e1d8;border-radius:8px;padding:5px;background:white;';

      const image = document.createElement('img');

      image.src = imageData.publicUrl + (imageData.publicUrl.includes('?') ? '&' : '?') + 'v=' + Date.now();
      image.alt = material.name || 'Wrapping material';

      image.style.cssText =
        'width:100%;height:75px;object-fit:contain;border-radius:6px;';

      card.appendChild(image);

      card.onclick = () => {
        mainImage.src = imageData.publicUrl + (imageData.publicUrl.includes('?') ? '&' : '?') + 'v=' + Date.now();
      };

      detailGallery.appendChild(card);
    });

  } catch (error) {
    console.error('โหลดรูปวัสดุห่อไม่สำเร็จ:', error);

    mainImage.src = material.image_url || logoUrl;

    detailGallery.textContent =
      'โหลดรูปภาพไม่สำเร็จ: ' + error.message;
  }
}


async function deleteWrappingImage(imageId, filename) {
  if (!confirm('ยืนยันการลบรูปภาพนี้ใช่ไหม?')) return;

  try {
    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    if (!authData.user || authData.user.id !== OWNER_UID) {
      throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่ลบรูปได้');
    }

    // ตรวจสอบข้อมูลรูปก่อนลบ
    const { data: imageRecord, error: fetchError } =
      await supabaseClient
        .from('wrapping_image_settings')
        .select('*')
        .eq('id', imageId)
        .single();

    if (fetchError) throw fetchError;

    // ถ้าเป็นรูปหลัก ให้ล้างภาพหน้าปกด้วย
    if (imageRecord.image_role === 'main') {
      const { error: updateError } = await supabaseClient
        .from('wrapping_materials')
        .update({ image_url: null })
        .eq('id', imageRecord.material_id);

      if (updateError) throw updateError;
    }

    // ลบข้อมูลรูปจากฐานข้อมูล
    const { error: databaseError } = await supabaseClient
      .from('wrapping_image_settings')
      .delete()
      .eq('id', imageId);

    if (databaseError) throw databaseError;

    // ลบไฟล์รูปจาก Storage
    const { error: storageError } = await supabaseClient
      .storage
      .from('flower-images')
      .remove([filename]);

    if (storageError) {
      throw new Error(
        'ลบข้อมูลรูปแล้ว แต่ลบไฟล์ไม่สำเร็จ: ' + storageError.message
      );
    }

    alert('ลบรูปเรียบร้อยแล้ว');

    await loadManageWrappingImages();
    await loadWrappingMaterials();
    await loadAdminWrappingMaterials();

  } catch (error) {
    console.error('ลบรูป Wrapping ไม่สำเร็จ:', error);
    alert('ลบรูปไม่สำเร็จ: ' + error.message);
  }
}


async function loadManageWrappingImages() {
  const materialId = document.getElementById(
    'manage-wrapping-material'
  ).value;

  const color = document.getElementById(
    'manage-wrapping-color'
  ).value;

  const list = document.getElementById(
    'manage-wrapping-image-list'
  );

  if (!list) return;

  list.innerHTML = '';

  if (!materialId || !color) {
    list.textContent = 'กรุณาเลือกวัสดุและสีก่อน';
    return;
  }

  list.textContent = 'กำลังโหลดรูปภาพ...';

  try {
    const { data, error } = await supabaseClient
      .from('wrapping_image_settings')
      .select('*')
      .eq('material_id', Number(materialId))
      .eq('color', color)
      .order('display_order', { ascending: true });

    if (error) throw error;

    list.innerHTML = '';

    if (!data || data.length === 0) {
      list.textContent = 'ยังไม่มีรูปภาพของสีนี้';
      return;
    }

    data.forEach(item => {
      const { data: imageData } = supabaseClient
        .storage
        .from('flower-images')
        .getPublicUrl(item.image_filename);

      const card = document.createElement('div');
      card.style.cssText =
        'border:1px solid #e8e1d8;border-radius:10px;padding:8px;background:white;';

      const image = document.createElement('img');
      image.src = imageData.publicUrl + (imageData.publicUrl.includes('?') ? '&' : '?') + 'v=' + Date.now();
      image.alt = color;
      image.style.cssText =
        'width:100%;height:140px;object-fit:contain;border-radius:8px;';

      const label = document.createElement('p');
      label.textContent =
        item.image_role === 'main' ? 'รูปหลัก' : 'รูปเพิ่มเติม';

      label.style.fontWeight = 'bold';
      card.append(image, label);

      const mainButton = document.createElement('button');
      mainButton.type = 'button';
      mainButton.textContent = item.image_role === 'main' ? '✓ รูปหลักปัจจุบัน' : 'กำหนดเป็นรูปหลัก';
      mainButton.disabled = item.image_role === 'main';
      mainButton.style.cssText = 'display:block;width:100%;margin:6px 0;padding:7px 10px;background:#554638;color:white;border:0;border-radius:6px;cursor:pointer;';
      mainButton.onclick = () => setManageWrappingImageRole(item.id, 'main');
      card.appendChild(mainButton);

      const detailButton = document.createElement('button');
      detailButton.type = 'button';
      detailButton.textContent = item.image_role === 'detail' ? '✓ รูปเพิ่มเติม' : 'เปลี่ยนเป็นรูปเพิ่มเติม';
      detailButton.disabled = item.image_role === 'detail';
      detailButton.style.cssText = 'display:block;width:100%;margin:6px 0;padding:7px 10px;background:#e8dfd2;color:#40372f;border:0;border-radius:6px;cursor:pointer;';
      detailButton.onclick = () => setManageWrappingImageRole(item.id, 'detail');
      card.appendChild(detailButton);

const cropButton = document.createElement('button');
cropButton.type = 'button';
cropButton.textContent = 'ปรับครอบภาพ';
cropButton.style.cssText = 'display:block;width:100%;margin:8px auto 0;padding:7px 12px;background:#f3eee8;color:#554638;border:1px solid #d8c9bd;border-radius:6px;cursor:pointer;';
cropButton.onclick = () => openManagedImageCrop(
  'wrapping', item.image_filename, imageData.publicUrl,
  1,
  'manage-wrapping-image-status'
);
card.appendChild(cropButton);

// ปุ่มลบรูป
const deleteButton = document.createElement('button');
deleteButton.type = 'button';
deleteButton.textContent = 'ลบรูปภาพ';
deleteButton.style.cssText =
  'display:block;margin:8px auto 0;padding:7px 16px;background:#a94442;color:white;border:0;border-radius:6px;cursor:pointer;';

deleteButton.onclick = () => {
  deleteWrappingImage(item.id, item.image_filename);
};

card.appendChild(deleteButton);
list.appendChild(card);

    });

  } catch (error) {
    list.textContent =
      'โหลดรูปไม่สำเร็จ: ' + error.message;
  }
}

// تغييرบทบาทรูปวัสดุห่อภายหลัง: รูปหลักหนึ่งรูปต่อวัสดุและสี
async function setManageWrappingImageRole(imageId, role) {
  const materialId = Number(document.getElementById('manage-wrapping-material').value);
  const color = document.getElementById('manage-wrapping-color').value;
  const status = document.getElementById('manage-wrapping-image-status');
  try {
    const { data: authData, error: authError } = await supabaseClient.auth.getUser();
    if (authError) throw authError;
    if (authData.user?.id !== OWNER_UID) throw new Error('กรุณาเข้าสู่ระบบด้วยบัญชีเจ้าของร้าน');
    if (!materialId || !color || !['main', 'detail'].includes(role)) throw new Error('กรุณาเลือกวัสดุ สี และประเภทภาพให้ถูกต้อง');

    if (role === 'main') {
      const { error } = await supabaseClient.from('wrapping_image_settings').update({ image_role: 'detail' })
        .eq('material_id', materialId).eq('color', color).eq('image_role', 'main');
      if (error) throw error;
    }
    const { error: updateError } = await supabaseClient.from('wrapping_image_settings').update({ image_role: role })
      .eq('id', imageId).eq('material_id', materialId).eq('color', color);
    if (updateError) throw updateError;

    const { data: mainImage, error: mainError } = await supabaseClient.from('wrapping_image_settings')
      .select('image_filename').eq('material_id', materialId).eq('color', color).eq('image_role', 'main').maybeSingle();
    if (mainError) throw mainError;
    if (mainImage?.image_filename) {
      const { data: publicData } = supabaseClient.storage.from('flower-images').getPublicUrl(mainImage.image_filename);
      const { error: materialError } = await supabaseClient.from('wrapping_materials')
        .update({ image_url: publicData.publicUrl }).eq('id', materialId);
      if (materialError) throw materialError;
    } else if (role === 'detail') {
      const { error: clearError } = await supabaseClient.from('wrapping_materials')
        .update({ image_url: null }).eq('id', materialId);
      if (clearError) throw clearError;
    }
    status.textContent = role === 'main' ? 'เปลี่ยนรูปหลักเรียบร้อยแล้ว รูปหลักเดิมถูกเก็บเป็นรูปเพิ่มเติม' : 'เปลี่ยนเป็นรูปเพิ่มเติมเรียบร้อยแล้ว';
    await loadManageWrappingImages();
    await loadWrappingMaterials();
    await loadAdminWrappingMaterials();
  } catch (error) {
    console.error('เปลี่ยนประเภทภาพวัสดุห่อไม่สำเร็จ:', error);
    status.textContent = error.message || 'เปลี่ยนประเภทภาพไม่สำเร็จ';
  }
}

// ===== UPLOAD WRAPPING IMAGES =====

async function uploadWrappingImages() {
  const materialId = document.getElementById(
    'manage-wrapping-material'
  ).value;

  const color = document.getElementById(
    'manage-wrapping-color'
  ).value;

  const imageRole = document.getElementById(
    'manage-wrapping-image-role'
  ).value;

  const fileInput = document.getElementById(
    'manage-wrapping-images'
  );

  const status = document.getElementById(
    'manage-wrapping-image-status'
  );

  const files = Array.from(fileInput.files || []);

  if (!materialId) {
    status.textContent = 'กรุณาเลือกวัสดุห่อ';
    return;
  }

  if (!color) {
    status.textContent = 'กรุณาเลือกสีวัสดุ';
    return;
  }

  if (!['main', 'detail'].includes(imageRole)) {
    status.textContent = 'กรุณาเลือกประเภทภาพ';
    return;
  }

  if (imageRole === 'main' && files.length > 1) {
    status.textContent = 'ภาพหลักเลือกได้ครั้งละ 1 รูป';
    return;
  }

  if (files.length === 0) {
    status.textContent = 'กรุณาเลือกรูปภาพ';
    return;
  }

  try {
    status.textContent = 'กำลังตรวจสอบสิทธิ์...';

    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    if (!authData.user || authData.user.id !== OWNER_UID) {
      throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่อัปโหลดได้');
    }

    if (imageRole === 'main') {
      const { error: updateError } = await supabaseClient
        .from('wrapping_image_settings')
        .update({ image_role: 'detail' })
        .eq('material_id', Number(materialId))
        .eq('color', color)
        .eq('image_role', 'main');

      if (updateError) throw updateError;
    }

    const records = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];

      const extension = file.name
        .split('.')
        .pop()
        .toLowerCase();

      if (!['jpg', 'jpeg', 'png', 'webp'].includes(extension)) {
        throw new Error('รองรับเฉพาะ JPG, PNG และ WEBP');
      }

      if (file.size > 5 * 1024 * 1024) {
        throw new Error('รูปภาพต้องมีขนาดไม่เกิน 5 MB');
      }

      const filename =
        `wrapping-${materialId}-${Date.now()}-${i}.${extension}`;

      status.textContent =
        `กำลังอัปโหลดรูป ${i + 1}/${files.length}...`;

      const { error: uploadError } = await supabaseClient
        .storage
        .from('flower-images')
        .upload(filename, file);

      if (uploadError) throw uploadError;

      records.push({
        material_id: Number(materialId),
        color: color,
        image_filename: filename,
        image_role: imageRole,
        display_order: i
      });
    }

    const { error: insertError } = await supabaseClient
      .from('wrapping_image_settings')
      .insert(records);

    if (insertError) throw insertError;

    if (imageRole === 'main' && records[0]?.image_filename) {
      const { data: publicData } = supabaseClient.storage.from('flower-images')
        .getPublicUrl(records[0].image_filename);
      const { error: materialError } = await supabaseClient.from('wrapping_materials')
        .update({ image_url: publicData.publicUrl }).eq('id', Number(materialId));
      if (materialError) throw materialError;
    }

    status.textContent = `อัปโหลดสำเร็จ ${files.length} รูป`;

    await loadManageWrappingImages();
    fileInput.value = '';

  } catch (error) {
    console.error('อัปโหลดรูปวัสดุห่อไม่สำเร็จ:', error);
    status.textContent = 'อัปโหลดไม่สำเร็จ: ' + error.message;
  }
}

// ===== END UPLOAD WRAPPING IMAGES =====

// ===== END WRAPPING MATERIAL SYSTEM =====
  
  // ===== SHOW FLOWER SIZES =====
function showFlowerSizes(product) {
  const sizeArea = document.getElementById('selectedFlowerSizes');

  sizeArea.innerHTML = '';
  selectedFlowerSize = null;

  const sizes = product?.sizes || [];

  if (sizes.length === 0) {
    sizeArea.textContent = 'ยังไม่มีข้อมูลขนาดและราคา';
    return;
  }

  const heading = document.createElement('p');
  heading.textContent = 'เลือกขนาด';
  sizeArea.appendChild(heading);

  // มีขนาดเดียว: เลือกให้อัตโนมัติ
  if (sizes.length === 1) {
    selectedFlowerSize = sizes[0];

    const info = document.createElement('p');
    info.textContent =
      `${sizes[0].name} · ${Number(sizes[0].price).toLocaleString('th-TH')} บาท`;

    sizeArea.appendChild(info);
    updateUnitPrice();
    return;
  }

  // มีหลายขนาด: ให้ลูกค้าเลือก
  sizes.forEach(size => {
    const button = document.createElement('button');
    button.type = 'button';

    button.textContent =
      `${size.name} · ${Number(size.price).toLocaleString('th-TH')} บาท`;

    button.style.cssText =
      'margin:5px;padding:9px 18px;border:1.5px solid #9b8b78;border-radius:20px;background:#e8dfd2;color:#40372f;font-size:14px;font-weight:600;cursor:pointer;';

    button.onclick = () => {
      selectedFlowerSize = size;

      sizeArea.querySelectorAll('button').forEach(item => {
        item.style.background = '#e8dfd2';
        item.style.color = '#40372f';
        item.style.borderColor = '#9b8b78';
      });

      button.style.background = '#554638';
      button.style.color = '#ffffff';
      button.style.borderColor = '#554638';

      updateUnitPrice();
    };

    sizeArea.appendChild(button);
  });

  document.getElementById('unitPrice').textContent =
    'กรุณาเลือกขนาด';
}

// ===== UPDATE UNIT PRICE =====
function updateUnitPrice() {
  const priceArea = document.getElementById('unitPrice');

  if (!selectedFlowerSize) {
    priceArea.textContent = 'กรุณาเลือกขนาด';
    return;
  }

  priceArea.textContent =
    `ราคาต่อชิ้น ${Number(selectedFlowerSize.price).toLocaleString('th-TH')} บาท`;
}
  
// ลบรูปดอกไม้จาก Storage และข้อมูลที่เชื่อมโยง
async function deleteFlowerImage(filename) {
  if (!confirm('ต้องการลบรูปนี้ใช่ไหม? การลบไม่สามารถย้อนกลับได้')) {
    return;
  }

  try {
    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    if (!authData.user || authData.user.id !== OWNER_UID) {
      throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่ลบรูปได้');
    }

    // ลบไฟล์รูปจาก Storage
    const { error: storageError } = await supabaseClient
      .storage
      .from('flower-images')
      .remove([filename]);

    if (storageError) throw storageError;

    // ลบข้อมูลรูปที่เชื่อมอยู่ในฐานข้อมูล
    const { error: databaseError } = await supabaseClient
      .from('flower_image_settings')
      .delete()
      .eq('image_filename', filename);

    if (databaseError) throw databaseError;

    alert('ลบรูปเรียบร้อยแล้ว');

    await loadFlowerImages();

  } catch (error) {
    console.error('ลบรูปไม่สำเร็จ:', error);
    alert('ลบรูปไม่สำเร็จ: ' + error.message);
  }
}


async function loadFlowerImages() {
  const gallery = document.getElementById('flowerGallery');

  if (!gallery) return;

  gallery.textContent = 'กำลังโหลดรูปดอกไม้...';

  try {
    const { data: files, error } = await supabaseClient.storage
      .from('flower-images')
      .list('', { limit: 1000 });

    if (error) throw error;

    const imageFiles = (files || [])
      .filter(item =>
        !/^wrapping-/i.test(item.name) &&
        /^[a-z0-9-]+-[a-z0-9-]+-\d+\.(jpg|jpeg|png|webp)$/i.test(item.name)
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    const { data: overviewFiles, error: overviewError } = await supabaseClient.storage
      .from('flower-images').list('flower-overview', { limit: 1000 });
    if (overviewError) throw overviewError;
    const overviewGroups = {};
    (overviewFiles || []).forEach(file => {
      const match = file.name.match(/^(.+)-(\d+)\.(jpg|jpeg|png|webp)$/i);
      if (!match) return;
      const slug = match[1];
      const candidate = {
        createdAt: file.created_at || file.updated_at || '',
        url: withImageVersion(supabaseClient.storage.from('flower-images')
          .getPublicUrl('flower-overview/' + file.name).data.publicUrl)
      };
      if (!overviewGroups[slug] ||
          String(candidate.createdAt).localeCompare(String(overviewGroups[slug].createdAt)) > 0) {
        overviewGroups[slug] = candidate;
      }
    });

    const imageUrl = filename => {
      return withImageVersion(supabaseClient.storage
        .from('flower-images')
        .getPublicUrl(filename).data.publicUrl);
    };

    gallery.innerHTML = '';

    const flowerGroups = {};

    imageFiles.forEach(file => {
      const match = file.name.match(/^(.+)-([a-z0-9-]+)-(\d+)\./i);

      if (!match) return;

      const flowerCode = match[1];
      const imageNumber = Number(match[3]);

      if (!flowerGroups[flowerCode]) {
        flowerGroups[flowerCode] = [];
      }

      flowerGroups[flowerCode].push({
        name: file.name,
        number: imageNumber,
        url: imageUrl(file.name)
      });
    });

    // ตรวจสอบสิทธิ์เจ้าของร้านเพียงครั้งเดียว
    let isOwner = false;

    try {
      const { data: authData } = await supabaseClient.auth.getUser();
      isOwner = authData.user?.id === OWNER_UID;
    } catch (authError) {
      console.error('ตรวจสอบบัญชีไม่สำเร็จ:', authError);
    }

    // สร้างรูปย่อย
    function addThumbnail(container, filename, url, isOwner) {
      const card = document.createElement('div');
      card.style.cssText =
        'display:inline-block;width:90px;margin:5px;text-align:center;';

      const thumb = document.createElement('img');
      thumb.src = url;
      thumb.alt = filename;
      thumb.style.cssText =
        'width:85px;height:85px;object-fit:cover;border-radius:8px;cursor:pointer;';

      thumb.onclick = () => {
        document.getElementById('mainFlowerImage').src = url;
      };

      card.appendChild(thumb);

      if (isOwner) {
        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.textContent = 'ลบรูป';
        deleteButton.style.cssText =
          'margin-top:4px;padding:5px 8px;background:#a94442;color:white;font-size:11px;';

        deleteButton.onclick = event => {
          event.stopPropagation();
          deleteFlowerImage(filename);
        };

        card.appendChild(deleteButton);
      }

      container.appendChild(card);
    }

    // ใช้ภาพหลักรวมก่อนภาพแยกสีเดิม
    const flowerCodes = new Set([...Object.keys(flowerGroups), ...Object.keys(overviewGroups)]);
    for (const flowerCode of flowerCodes) {
      const images = flowerGroups[flowerCode] || [];
      const galleryImage = images.find(item => item.number === 0);
      const overviewImage = overviewGroups[flowerCode];
      const displayImage = overviewImage || galleryImage;
      if (!displayImage) continue;

      const card = document.createElement('div');
      card.style.cssText =
        'position:relative;display:inline-block;text-align:center;';

      const image = document.createElement('img');
      image.src = displayImage.url;
      image.alt = flowerCode;
      image.className = 'gallery-item';
      image.style.cursor = 'pointer';

      image.onclick = async () => {
        const mainImage = document.getElementById('mainFlowerImage');
        const thumbnails = document.getElementById('flowerThumbnails');

        mainImage.src = displayImage.url;
        document.querySelectorAll('#flowerGallery .gallery-item').forEach(item => {
          item.classList.toggle('is-selected', item === image);
        });
        thumbnails.innerHTML = '';

        if (!flowerProducts[flowerCode]) {
          await loadFlowerProducts();
        }

        const product = flowerProducts[flowerCode];

        document.getElementById('selectedFlowerName').textContent =
          product ? product.name_th : flowerCode;

        document.getElementById('selectedFlowerMeaning').textContent =
          product?.meaning || '';

        showFlowerSizes(product);

        const colorArea =
          document.getElementById('selectedFlowerColors');

        colorArea.innerHTML = '';
        selectedFlowerColor = '';

        // ก่อนเลือกสี แสดงเฉพาะภาพรวมที่เลือกจากแกลเลอรี่
        // ภาพเพิ่มเติมจะแสดงหลังจากลูกค้าเลือกสีแล้วเท่านั้น
        thumbnails.innerHTML = '';

        // แสดงปุ่มเลือกสี
        if (product?.colors?.length) {
          const heading = document.createElement('p');
          heading.textContent = 'เลือกสี';
          colorArea.appendChild(heading);

          product.colors.forEach(color => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = color;
            button.style.cssText =
              'margin:5px;padding:9px 18px;border:1.5px solid #9b8b78;border-radius:20px;background:#e8dfd2;color:#40372f;font-size:14px;font-weight:600;cursor:pointer;';

            button.onclick = async () => {
              selectedFlowerColor = color;

              colorArea.querySelectorAll('button').forEach(item => {
                item.style.background = '#e8dfd2';
                item.style.color = '#40372f';
                item.style.borderColor = '#9b8b78';
              });

              button.style.background = '#554638';
              button.style.color = '#ffffff';
              button.style.borderColor = '#554638';

              try {
                const { data, error } = await supabaseClient
                  .from('flower_image_settings')
                  .select('*')
                  .eq('flower_slug', flowerCode)
                  .eq('color_slug', color.toLowerCase())
                  .order('display_order', { ascending: true });

                if (error) throw error;

                // เมื่อเลือกสี แสดงภาพหลักและภาพเพิ่มเติมเฉพาะสีนั้น
                const selectedImages = data || [];
                const main = selectedImages.find(
                  item => item.image_role === 'main'
                );

                if (main) {
                  mainImage.src = imageUrl(main.image_filename);
                }

                thumbnails.innerHTML = '';
                const detailImages = selectedImages.filter(
                  item => item.image_role === 'detail'
                );

                if (detailImages.length) {
                  detailImages.forEach(item => {
                    addThumbnail(
                      thumbnails,
                      item.image_filename,
                      imageUrl(item.image_filename),
                      isOwner
                    );
                  });
                } else {
                  thumbnails.textContent = 'ยังไม่มีภาพเพิ่มเติมสำหรับสีนี้';
                }

              } catch (error) {
                console.error('โหลดรูปตามสีไม่สำเร็จ:', error);
                thumbnails.textContent =
                  'โหลดรูปไม่สำเร็จ: ' + error.message;
              }
            };

            colorArea.appendChild(button);
          });
        }

        // บนโทรศัพท์ให้เลื่อนไปยังรายละเอียดของดอกไม้ที่เลือกทันที
        if (window.matchMedia('(max-width: 800px)').matches) {
          document.querySelector('#flower-page .product-panel')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };

      card.appendChild(image);

      // ปุ่มลบรูปแกลเลอรีเดิม เฉพาะเจ้าของร้าน
      if (isOwner && galleryImage) {
        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.textContent = 'ลบรูป';
        deleteButton.style.cssText =
          'display:block;margin:5px auto;padding:5px 12px;background:#a94442;color:white;border:0;border-radius:6px;cursor:pointer;';

        deleteButton.onclick = event => {
          event.stopPropagation();
          deleteFlowerImage(galleryImage.name);
        };

        card.appendChild(deleteButton);
      }

      gallery.appendChild(card);
    }

    if (gallery.children.length === 0) {
      gallery.textContent = 'ยังไม่มีรูปแกลเลอรีดอกไม้ค่ะ';
    }

  } catch (error) {
    console.error('โหลดรูปดอกไม้ไม่สำเร็จ:', error);
    gallery.textContent = 'โหลดรูปไม่สำเร็จ: ' + error.message;
  }
}

setupFlowerCropEditor();
if (!IS_ADMIN_PAGE) {
  loadFlowerImages();
  loadFlowerProducts();
  loadWrappingMaterials();
  loadCustomerShippingSettings();
  loadCustomerDiscountSettings();
}
  
// ===== FLOWER ADMIN SYSTEM =====

const flowerAdmin = document.getElementById('flower-admin');
const flowerForm = document.getElementById('flower-form');
const flowerStatus = document.getElementById('admin-flower-status');
const flowerList = document.getElementById('admin-flower-list');

function resetFlowerForm() {
  flowerForm.reset();
  document.getElementById('edit-flower-id').value = '';
  flowerStatus.textContent = '';
}

async function loadFlowerOverviewPreview(slug) {
  const preview = document.getElementById('admin-flower-overview-preview');
  const status = document.getElementById('admin-flower-overview-status');
  preview.innerHTML = '';
  if (!slug) { preview.textContent = 'บันทึกชื่อระบบของดอกไม้ก่อนเพื่อจัดการภาพหลัก'; return; }
  try {
    const { data, error } = await supabaseClient.storage.from('flower-images')
      .list('flower-overview', { limit: 1000 });
    if (error) throw error;
    const candidates = (data || []).filter(file =>
      file.name.startsWith(slug + '-') && /\.(jpg|jpeg|png|webp)$/i.test(file.name)
    ).sort((a, b) => String(b.created_at || b.updated_at || '')
      .localeCompare(String(a.created_at || a.updated_at || '')));
    if (!candidates.length) { preview.textContent = 'ยังไม่มีภาพหลักของดอกไม้นี้'; return; }
    const path = 'flower-overview/' + candidates[0].name;
    const url = withImageVersion(supabaseClient.storage.from('flower-images').getPublicUrl(path).data.publicUrl);
    const image = document.createElement('img');
    image.src = url; image.alt = 'ภาพหลัก ' + slug;
    image.style.cssText = 'width:120px;height:120px;object-fit:cover;border-radius:10px;border:1px solid #e8e1d8;';
    preview.appendChild(image);
    const label = document.createElement('p'); label.className = 'note';
    label.textContent = 'ภาพหลักปัจจุบัน'; preview.appendChild(label);
    const cropButton = document.createElement('button');
    cropButton.type = 'button';
    cropButton.textContent = 'ปรับครอบภาพหน้าปก';
    cropButton.style.cssText = 'margin-top:6px;padding:8px 12px;background:#e9dfd6;color:#67564c;';
    cropButton.onclick = () => openManagedImageCrop(
      'overview', path, url, 1, 'admin-flower-overview-status'
    );
    preview.appendChild(cropButton);
  } catch (error) { status.textContent = 'โหลดภาพหลักไม่สำเร็จ: ' + error.message; }
}

async function loadAdminFlowers() {
  const { data, error } = await supabaseClient
    .from('flowers')
    .select('*')
    .order('display_order', { ascending: true });

  if (error) {
    flowerStatus.textContent = 'โหลดสินค้าไม่สำเร็จ: ' + error.message;
    return;
  }

  flowerList.innerHTML = '';
  let flowerImageFiles = [];
  let flowerOverviewFiles = [];

  try {
    const { data: files, error: filesError } = await supabaseClient.storage
      .from('flower-images')
      .list('', { limit: 1000 });
    if (filesError) throw filesError;
    flowerImageFiles = files || [];
    const { data: overviewFiles, error: overviewError } = await supabaseClient.storage
      .from('flower-images')
      .list('flower-overview', { limit: 1000 });
    if (overviewError) throw overviewError;
    flowerOverviewFiles = overviewFiles || [];
  } catch (imageError) {
    console.warn('โหลดภาพย่อดอกไม้ไม่สำเร็จ:', imageError);
  }

  if (!data || data.length === 0) {
    flowerList.textContent = 'ยังไม่มีข้อมูลสินค้า';
    return;
  }

  data.forEach(flower => {
    const item = document.createElement('details');
    item.style.cssText = 'padding:10px 12px;margin:8px 0;background:white;border:1px solid #e8e1d8;border-radius:10px;';

    const summary = document.createElement('summary');
    summary.style.cssText = 'display:flex;align-items:center;gap:10px;cursor:pointer;list-style:none;font-weight:600;';

    const thumb = document.createElement('img');
    const overviewImage = flowerOverviewFiles
      .filter(file => file.name.startsWith(String(flower.slug || '') + '-') &&
        /\.(jpg|jpeg|png|webp)$/i.test(file.name))
      .sort((a, b) => String(b.created_at || b.updated_at || '')
        .localeCompare(String(a.created_at || a.updated_at || '')))[0];
    const flowerImage = flowerImageFiles.find(file =>
      file.name.startsWith(String(flower.slug || '') + '-') &&
      /-0\.(jpg|jpeg|png|webp)$/i.test(file.name)
    );
    const overviewUrl = overviewImage
      ? withImageVersion(supabaseClient.storage.from('flower-images')
          .getPublicUrl('flower-overview/' + overviewImage.name).data.publicUrl)
      : '';
    const imageUrl = overviewUrl || (flowerImage
      ? withImageVersion(supabaseClient.storage.from('flower-images').getPublicUrl(flowerImage.name).data.publicUrl)
      : '');

    if (imageUrl) {
      thumb.src = imageUrl;
      thumb.alt = '';
      thumb.style.cssText = 'width:48px;height:48px;object-fit:cover;border-radius:8px;background:#f0e8e0;flex:0 0 48px;';
      summary.appendChild(thumb);
    }

    const title = document.createElement('span');
    title.textContent = (flower.is_active ? '' : '⏸ ปิดขาย · ') + (flower.name_th || '') + (flower.name_en ? ' (' + flower.name_en + ')' : '');
    summary.appendChild(title);

    const info = document.createElement('p');
    info.textContent = 'สี: ' + (flower.colors || []).join(', ');

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.textContent = 'แก้ไข';
    editButton.onclick = () => editFlower(flower);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.textContent = 'ลบ';
    deleteButton.style.marginLeft = '8px';
    deleteButton.onclick = () => deleteFlower(flower.id);

    const availabilityButton = document.createElement('button');
    availabilityButton.type = 'button';
    availabilityButton.textContent = flower.is_active ? 'ปิดขายบนหน้าร้าน' : 'เปิดขายบนหน้าร้าน';
    availabilityButton.style.marginLeft = '8px';
    availabilityButton.onclick = () => toggleFlowerAvailability(flower.id, !flower.is_active);

    const expanded = document.createElement('div');
    expanded.style.cssText = 'padding:10px 0 2px;';
    expanded.append(info, editButton, availabilityButton, deleteButton);
    item.append(summary, expanded);
    flowerList.appendChild(item);
  });
}

async function toggleFlowerAvailability(flowerId, nextActive) {
  const { data: authData, error: authError } = await supabaseClient.auth.getUser();
  if (authError) { alert('ตรวจสอบสิทธิ์ไม่สำเร็จ: ' + authError.message); return; }
  if (authData.user?.id !== OWNER_UID) { alert('เฉพาะเจ้าของร้านเท่านั้นที่เปลี่ยนสถานะขายได้'); return; }
  const { error } = await supabaseClient.from('flowers').update({is_active:nextActive}).eq('id',flowerId);
  if (error) { alert('เปลี่ยนสถานะขายไม่สำเร็จ: ' + error.message); return; }
  await loadAdminFlowers();
  await loadFlowerProducts();
  await loadFlowerImages();
}

function editFlower(flower) {
  document.getElementById('edit-flower-id').value = flower.id;
  document.getElementById('admin-name-th').value = flower.name_th || '';
  document.getElementById('admin-name-en').value = flower.name_en || '';
  document.getElementById('admin-slug').value = flower.slug || '';
  document.getElementById('admin-meaning').value = flower.meaning || '';
  document.getElementById('admin-colors').value =
    (flower.colors || []).join(', ');

  document.getElementById('admin-sizes').value =
    (flower.sizes || []).map(size =>
      [
        size.name,
        size.measurement_type,
        size.value ?? '',
        size.unit ?? '',
        size.price
      ].join(' | ')
    ).join('\n');

  document.getElementById('admin-flower-overview-image').value = '';
  document.getElementById('admin-flower-overview-status').textContent = '';
  loadFlowerOverviewPreview(flower.slug);
  flowerStatus.textContent = 'กำลังแก้ไข: ' + flower.name_th;
  flowerForm.scrollIntoView({ behavior: 'smooth' });
}

async function deleteFlower(id) {
  if (!confirm('ยืนยันลบข้อมูลดอกไม้นี้หรือไม่?')) return;

  const { error } = await supabaseClient
    .from('flowers')
    .delete()
    .eq('id', id);

  if (error) {
    flowerStatus.textContent = 'ลบไม่สำเร็จ: ' + error.message;
    return;
  }

  flowerStatus.textContent = 'ลบข้อมูลสำเร็จค่ะ';
  await loadAdminFlowers();
}

flowerForm?.addEventListener('submit', async event => {
  event.preventDefault();

  try {
    const id = document.getElementById('edit-flower-id').value;

    const slug = document.getElementById('admin-slug')
      .value.trim().toLowerCase();

    if (!/^[a-z0-9-]+$/.test(slug)) {
      throw new Error('ชื่อสำหรับระบบต้องเป็นภาษาอังกฤษ ตัวเลข หรือ - เท่านั้น');
    }

    const colors = document.getElementById('admin-colors')
      .value.split(',')
      .map(color => color.trim())
      .filter(Boolean);

    const sizeLines = document.getElementById('admin-sizes')
      .value.split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    const sizes = sizeLines.map(line => {
      const parts = line.split('|').map(part => part.trim());

      if (parts.length !== 5) {
        throw new Error('ข้อมูลขนาดต้องมี 5 ส่วน คั่นด้วย |');
      }

      const [name, measurement_type, value, unit, price] = parts;
      const validTypes = ['diameter', 'length', 'height', 'none'];

      if (!name || !validTypes.includes(measurement_type)) {
        throw new Error('กรุณาตรวจสอบชื่อขนาดและประเภทการวัด');
      }

      if (measurement_type !== 'none' &&
          (!value || Number(value) <= 0 || !unit)) {
        throw new Error('กรุณากรอกตัวเลขและหน่วยของขนาดให้ถูกต้อง');
      }

      if (!price || !Number.isFinite(Number(price)) || Number(price) < 0) {
        throw new Error('กรุณากรอกราคาให้ถูกต้อง');
      }

      return {
        name,
        measurement_type,
        value: measurement_type === 'none' ? null : Number(value),
        unit: measurement_type === 'none' ? null : unit,
        price: Number(price)
      };
    });

    const product = {
      slug,
      name_th: document.getElementById('admin-name-th').value.trim(),
      name_en: document.getElementById('admin-name-en').value.trim(),
      meaning: document.getElementById('admin-meaning').value.trim(),
      colors,
      sizes
    };

    if (!product.name_th) {
      throw new Error('กรุณากรอกชื่อดอกไม้ภาษาไทย');
    }

    flowerStatus.textContent = 'กำลังบันทึกข้อมูล...';

    let result;

    if (id) {
      result = await supabaseClient
        .from('flowers')
        .update(product)
        .eq('id', id);
    } else {
      result = await supabaseClient
        .from('flowers')
        .insert(product);
    }

    if (result.error) throw result.error;

    flowerStatus.textContent = 'บันทึกข้อมูลสำเร็จค่ะ 🌷';
    resetFlowerForm();
    await loadAdminFlowers();

  } catch (error) {
    flowerStatus.textContent = error.message || 'เกิดข้อผิดพลาด';
  }
});

document.getElementById('cancel-edit-flower')?.addEventListener('click', resetFlowerForm);

document.getElementById('upload-flower-overview')?.addEventListener('click', async () => {
  const status = document.getElementById('admin-flower-overview-status');
  const input = document.getElementById('admin-flower-overview-image');
  try {
    const { data: authData, error: authError } = await supabaseClient.auth.getUser();
    if (authError) throw authError;
    if (authData.user?.id !== OWNER_UID) throw new Error('เฉพาะเจ้าของร้านเท่านั้นที่อัปโหลดภาพได้');
    const slug = document.getElementById('admin-slug').value.trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('กรุณาเลือกดอกไม้ก่อน');
    const file = input.files?.[0];
    if (!file) throw new Error('กรุณาเลือกรูปภาพก่อน');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('รองรับเฉพาะ JPG, PNG และ WebP');
    if (file.size > 5 * 1024 * 1024) throw new Error('รูปภาพต้องมีขนาดไม่เกิน 5 MB');
    status.textContent = 'กำลังอัปโหลดภาพหลัก...';
    const { data: existing, error: listError } = await supabaseClient.storage.from('flower-images')
      .list('flower-overview', { limit: 1000 });
    if (listError) throw listError;
    const extension = file.name.split('.').pop().toLowerCase();
    const path = 'flower-overview/' + slug + '-' + Date.now() + '.' + extension;
    const { error: uploadError } = await supabaseClient.storage.from('flower-images')
      .upload(path, file, { upsert: false, contentType: file.type });
    if (uploadError) throw uploadError;
    const oldPaths = (existing || []).filter(item =>
      item.name.startsWith(slug + '-') && /\.(jpg|jpeg|png|webp)$/i.test(item.name)
    ).map(item => 'flower-overview/' + item.name);
    if (oldPaths.length) {
      const { error: removeError } = await supabaseClient.storage.from('flower-images').remove(oldPaths);
      if (removeError) console.warn('อัปโหลดภาพใหม่แล้ว แต่ลบภาพเก่าไม่สำเร็จ:', removeError);
    }
    status.textContent = 'อัปโหลดภาพหลักเรียบร้อยแล้ว 🌷';
    input.value = '';
    await loadFlowerOverviewPreview(slug);
    await loadFlowerImages();
    await loadAdminFlowers();
  } catch (error) {
    console.error('อัปโหลดภาพหลักดอกไม้ไม่สำเร็จ:', error);
    status.textContent = 'อัปโหลดไม่สำเร็จ: ' + (error.message || 'เกิดข้อผิดพลาด');
  }
});

// ===== SAVE SHIPPING SETTINGS =====
async function saveShippingRates() {
  const status = document.getElementById('shipping-admin-status');

  try {
    const { data: { user }, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    if (!user || user.id !== OWNER_UID) {
      throw new Error('ไม่มีสิทธิ์บันทึกค่าจัดส่ง');
    }

    status.textContent = 'กำลังบันทึกการตั้งค่าขนส่ง...';

    const providers = ['flash', 'ems'];

    for (const prefix of providers) {

      const rates = {
        rate_s: Number(document.getElementById(`${prefix}-rate-s`).value),
        rate_m: Number(document.getElementById(`${prefix}-rate-m`).value),
        rate_l: Number(document.getElementById(`${prefix}-rate-l`).value),
        rate_xl: Number(document.getElementById(`${prefix}-rate-xl`).value)
      };

      for (const [key, value] of Object.entries(rates)) {
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(`กรุณาตรวจสอบราคา ${prefix.toUpperCase()} ${key}`);
        }
      }

      const isEnabled = document.getElementById(
        `shipping-${prefix}-enabled`
      ).checked;

      const { error } = await supabaseClient
        .from('shipping_settings')
        .update({
          is_enabled: isEnabled,
          ...rates,
          updated_at: new Date().toISOString()
        })
        .eq('provider', prefix);

      if (error) throw error;
    }

    status.textContent = 'บันทึกการตั้งค่าขนส่งเรียบร้อยแล้วค่ะ 🌷';

  } catch (err) {
    console.error('Save shipping settings error:', err);
    status.textContent =
      err.message || 'ไม่สามารถบันทึกการตั้งค่าขนส่งได้';
  }
}
  
// ===== LOAD SHIPPING SETTINGS =====
async function loadAdminShippingSettings() {
  const status = document.getElementById('shipping-admin-status');

  try {
    status.textContent = 'กำลังโหลดการตั้งค่าขนส่ง...';

    const { data, error } = await supabaseClient
      .from('shipping_settings')
      .select('provider, is_enabled, rate_s, rate_m, rate_l, rate_xl');

    if (error) throw error;

    if (!data || data.length === 0) {
      status.textContent = 'ยังไม่มีข้อมูลการตั้งค่าขนส่ง';
      return;
    }

    data.forEach(item => {
      const prefix = item.provider;

      if (prefix !== 'flash' && prefix !== 'ems') return;

      document.getElementById(
        `shipping-${prefix}-enabled`
      ).checked = item.is_enabled;

      document.getElementById(`${prefix}-rate-s`).value =
        item.rate_s ?? 0;

      document.getElementById(`${prefix}-rate-m`).value =
        item.rate_m ?? 0;

      document.getElementById(`${prefix}-rate-l`).value =
        item.rate_l ?? 0;

      document.getElementById(`${prefix}-rate-xl`).value =
        item.rate_xl ?? 0;
    });

    status.textContent = 'โหลดค่าจัดส่งเรียบร้อยแล้วค่ะ';

  } catch (err) {
    console.error('Load shipping settings error:', err);
    status.textContent =
      err.message || 'ไม่สามารถโหลดการตั้งค่าขนส่งได้';
  }
}
  
// ===== DISCOUNT ADMIN SYSTEM =====
// โหลดการตั้งค่าส่วนลด
async function loadAdminDiscountSettings() {
  const status = document.getElementById('discount-admin-status');

  try {
    status.textContent = 'กำลังโหลดการตั้งค่าส่วนลด...';

    const { data, error } = await supabaseClient
      .from('discount_settings')
      .select('id, discount_name, is_enabled, discount_type, discount_value')
      .eq('id', 1)
      .single();

    if (error) throw error;

    document.getElementById('discount-name').value =
      data.discount_name || '';

    document.getElementById('discount-enabled').checked =
      data.is_enabled === true;

    document.getElementById('discount-type').value =
      data.discount_type || 'percentage';

    document.getElementById('discount-value').value =
      data.discount_value ?? 0;

    status.textContent = 'โหลดการตั้งค่าส่วนลดเรียบร้อยแล้วค่ะ';

  } catch (error) {
    console.error('Load discount settings error:', error);

    status.textContent =
      error.message || 'ไม่สามารถโหลดการตั้งค่าส่วนลดได้';
  }
}


// บันทึกการตั้งค่าส่วนลด
async function saveDiscountSettings() {
  const status = document.getElementById('discount-admin-status');

  try {
    status.textContent = 'กำลังบันทึกการตั้งค่าส่วนลด...';

    // ตรวจสอบสิทธิ์เจ้าของร้าน
    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError) throw authError;

    if (authData.user?.id !== OWNER_UID) {
      throw new Error('คุณไม่มีสิทธิ์จัดการส่วนลด');
    }

    const discountName = document
      .getElementById('discount-name')
      .value.trim();

    const discountEnabled = document
      .getElementById('discount-enabled')
      .checked;

    const discountType = document
      .getElementById('discount-type')
      .value;

    const discountValue = Number(
      document.getElementById('discount-value').value
    );

    if (!discountName) {
      throw new Error('กรุณากรอกชื่อส่วนลด');
    }

    if (!['percentage', 'fixed'].includes(discountType)) {
      throw new Error('ประเภทส่วนลดไม่ถูกต้อง');
    }

    if (!Number.isFinite(discountValue) || discountValue < 0) {
      throw new Error('กรุณากรอกมูลค่าส่วนลดให้ถูกต้อง');
    }

    if (discountType === 'percentage' && discountValue > 100) {
      throw new Error('ส่วนลดเปอร์เซ็นต์ต้องไม่เกิน 100%');
    }

    const { error } = await supabaseClient
      .from('discount_settings')
      .update({
        discount_name: discountName,
        is_enabled: discountEnabled,
        discount_type: discountType,
        discount_value: discountValue,
        updated_at: new Date().toISOString()
      })
      .eq('id', 1);

    if (error) throw error;

    status.textContent = 'บันทึกการตั้งค่าส่วนลดเรียบร้อยแล้วค่ะ 🌷';

  } catch (error) {
    console.error('Save discount settings error:', error);

    status.textContent =
      error.message || 'ไม่สามารถบันทึกการตั้งค่าส่วนลดได้';
  }
}
// ===== END DISCOUNT ADMIN SYSTEM =====

// ===== WRAPPING MATERIAL ADMIN SYSTEM =====
const wrappingForm = document.getElementById('wrapping-form');
const wrappingStatus = document.getElementById('admin-wrapping-status');
const wrappingList = document.getElementById('admin-wrapping-list');


async function loadAdminWrappingMaterials() {
  const { data, error } = await supabaseClient
    .from('wrapping_materials')
    .select('*')
    .order('id', { ascending: true });

  if (error) {
    wrappingStatus.textContent = 'โหลดวัสดุไม่สำเร็จ: ' + error.message;
    return;
  }

  wrappingList.innerHTML = '';

  const select = document.getElementById('manage-wrapping-material');
  if (select) {
    const oldValue = select.value;
    select.innerHTML = '<option value="">เลือกวัสดุห่อ</option>';
    (data || []).forEach(material => {
      const option = document.createElement('option');
      option.value = material.id;
      option.textContent = material.name;
      select.appendChild(option);
    });
    if (oldValue) select.value = oldValue;
  }

  if (!data || data.length === 0) {
    wrappingList.textContent = 'ยังไม่มีข้อมูลวัสดุห่อ';
    return;
  }

  data.forEach(material => {
    const item = document.createElement('details');
    item.style.cssText = 'padding:10px 12px;margin:8px 0;background:white;border:1px solid #e8e1d8;border-radius:10px;';

    const summary = document.createElement('summary');
    summary.style.cssText = 'display:flex;align-items:center;gap:10px;cursor:pointer;list-style:none;font-weight:600;';

    if (material.image_url) {
      const thumb = document.createElement('img');
      thumb.src = material.image_url;
      thumb.alt = '';
      thumb.style.cssText = 'width:48px;height:48px;object-fit:cover;border-radius:8px;background:#f0e8e0;flex:0 0 48px;';
      summary.appendChild(thumb);
    }

    const title = document.createElement('strong');
    title.textContent = (material.is_active === false ? '⏸ ปิดขาย · ' : '') + (material.name || '');
    summary.appendChild(title);

    const info = document.createElement('p');
    info.textContent =
      (material.description || '') +
      ' | ราคา ' + material.price + ' บาท' +
      ' | สี: ' + ((material.colors || []).join(', ') || 'ยังไม่ได้กำหนดสี');

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.textContent = 'แก้ไข';
    editButton.onclick = () => editWrappingMaterial(material);

    const availabilityButton = document.createElement('button');
    availabilityButton.type = 'button';
    availabilityButton.textContent = material.is_active === false ? 'เปิดขายบนหน้าร้าน' : 'ปิดขายบนหน้าร้าน';
    availabilityButton.style.marginLeft = '8px';
    availabilityButton.onclick = () => toggleWrappingAvailability(material.id, material.is_active === false);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.textContent = 'ลบ';
    deleteButton.style.marginLeft = '8px';
    deleteButton.onclick = () => deleteWrappingMaterial(material.id);

    const expanded = document.createElement('div');
    expanded.style.cssText = 'padding:10px 0 2px;';
    expanded.append(info);

    if (material.image_url) {
      const image = document.createElement('img');
      image.src = material.image_url;
      image.alt = material.name || '';
      image.style.cssText = 'width:100px;height:100px;object-fit:cover;border-radius:8px;margin-bottom:10px;';
      expanded.appendChild(image);
    }

    expanded.append(editButton, availabilityButton, deleteButton);
    item.append(summary, expanded);
    wrappingList.appendChild(item);
  });
}

async function toggleWrappingAvailability(materialId, nextActive) {
  const { data: authData, error: authError } = await supabaseClient.auth.getUser();
  if (authError) { wrappingStatus.textContent = 'ตรวจสอบสิทธิ์ไม่สำเร็จ: ' + authError.message; return; }
  if (authData.user?.id !== OWNER_UID) { wrappingStatus.textContent = 'เฉพาะเจ้าของร้านเท่านั้นที่เปลี่ยนสถานะขายได้'; return; }
  const { error } = await supabaseClient.from('wrapping_materials').update({is_active:nextActive}).eq('id',materialId);
  if (error) { wrappingStatus.textContent = 'เปลี่ยนสถานะขายไม่สำเร็จ: ' + error.message; return; }
  wrappingStatus.textContent = nextActive ? 'เปิดขายวัสดุนี้แล้ว' : 'ปิดขายวัสดุนี้แล้ว';
  await loadAdminWrappingMaterials();
  await loadWrappingMaterials();
}

// โหลดสีของวัสดุที่เลือกในระบบจัดการรูปภาพ
async function loadManageWrappingColors(materialId) {
  const colorSelect = document.getElementById(
    'manage-wrapping-color'
  );

  const imageList = document.getElementById(
    'manage-wrapping-image-list'
  );

  if (!colorSelect) return;

  colorSelect.innerHTML =
    '<option value="">กำลังโหลดสี...</option>';

  if (imageList) {
    imageList.innerHTML = '';
  }

  if (!materialId) {
    colorSelect.innerHTML =
      '<option value="">เลือกสี</option>';
    return;
  }

  try {
    const { data, error } = await supabaseClient
      .from('wrapping_materials')
      .select('colors')
      .eq('id', Number(materialId))
      .single();

    if (error) throw error;

    const colors = Array.isArray(data.colors)
      ? data.colors
      : [];

    colorSelect.innerHTML =
      '<option value="">เลือกสี</option>';

    if (colors.length === 0) {
      colorSelect.innerHTML =
        '<option value="">วัสดุนี้ยังไม่มีสี</option>';
      return;
    }

    colors.forEach(color => {
      const option = document.createElement('option');
      option.value = color;
      option.textContent = color;
      colorSelect.appendChild(option);
    });

  } catch (error) {
    console.error('โหลดสีวัสดุไม่สำเร็จ:', error);

    colorSelect.innerHTML =
      '<option value="">โหลดสีไม่สำเร็จ</option>';
  }
}

// เมื่อเลือกวัสดุ ให้โหลดสีของวัสดุนั้น
document.getElementById('manage-wrapping-material')?.addEventListener('change', event => {
    loadManageWrappingColors(event.target.value);
  });

// เมื่อเลือกสี ให้โหลดรายการรูปภาพของสีนั้น
document.getElementById('manage-wrapping-color')?.addEventListener('change', () => {
    loadManageWrappingImages();
  });

// แก้ไขข้อมูลวัสดุ

function editWrappingMaterial(material) {
  document.getElementById('edit-wrapping-id').value = material.id;

  document.getElementById('admin-wrapping-name').value =
    material.name || '';

  document.getElementById('admin-wrapping-slug').value =
    material.slug || '';

  document.getElementById('admin-wrapping-colors').value =
    (material.colors || []).join(', ');

  document.getElementById('admin-wrapping-description').value =
    material.description || '';

  document.getElementById('admin-wrapping-price').value =
    material.price ?? 0;

  // แสดงภาพรวมวัสดุที่เคยอัปโหลดไว้
  const preview = document.getElementById(
    'admin-wrapping-overview-preview'
  );

  if (material.image_url) {
    preview.innerHTML = '';

    const image = document.createElement('img');
    image.src = material.image_url;
    image.alt = 'ภาพรวม ' + material.name;
    image.style.cssText =
      'width:120px;height:120px;object-fit:cover;border-radius:8px;margin-top:10px;';

    preview.appendChild(image);
  } else {
    preview.textContent = 'ยังไม่มีภาพรวมวัสดุ';
  }

  document.getElementById(
    'admin-wrapping-overview-status'
  ).textContent = '';

  document.getElementById(
    'admin-wrapping-overview-image'
  ).value = '';

  wrappingStatus.textContent = 'กำลังแก้ไข: ' + material.name;
  wrappingForm.scrollIntoView({ behavior: 'smooth' });
}

// ล้างฟอร์มวัสดุ
function resetWrappingForm() {
  wrappingForm.reset();

  document.getElementById('edit-wrapping-id').value = '';
  wrappingStatus.textContent = '';

  document.getElementById('admin-wrapping-overview-preview').innerHTML = '';
  document.getElementById('admin-wrapping-overview-status').textContent = '';
  document.getElementById('admin-wrapping-overview-image').value = '';
}

// ลบข้อมูลวัสดุ
async function deleteWrappingMaterial(id) {
  if (!confirm('ยืนยันลบวัสดุห่อนี้หรือไม่?')) return;

  const { error } = await supabaseClient
    .from('wrapping_materials')
    .delete()
    .eq('id', id);

  if (error) {
    wrappingStatus.textContent = 'ลบไม่สำเร็จ: ' + error.message;
    return;
  }

  wrappingStatus.textContent = 'ลบข้อมูลวัสดุสำเร็จค่ะ';
  await loadAdminWrappingMaterials();
  await loadWrappingMaterials();
}

// ปุ่มยกเลิกการแก้ไข
document.getElementById('cancel-edit-wrapping')?.addEventListener('click', resetWrappingForm);

// เพิ่มหรือแก้ไขข้อมูลวัสดุ
wrappingForm?.addEventListener('submit', async event => {
  event.preventDefault();

  try {
    const { data: authData } = await supabaseClient.auth.getUser();

    if (authData.user?.id !== OWNER_UID) {
      throw new Error('คุณไม่มีสิทธิ์จัดการวัสดุ');
    }

    const id = document.getElementById('edit-wrapping-id').value;
    const name = document.getElementById('admin-wrapping-name')
      .value.trim();
const slug = document
  .getElementById('admin-wrapping-slug')
  .value.trim()
  .toLowerCase();

if (!/^[a-z0-9-]+$/.test(slug)) {
  throw new Error('Slug ใช้ได้เฉพาะภาษาอังกฤษตัวเล็ก ตัวเลข และ - เท่านั้น');
}
    const description = document
      .getElementById('admin-wrapping-description')
      .value.trim();
const colors = document
  .getElementById('admin-wrapping-colors')
  .value
  .split(',')
  .map(color => color.trim())
  .filter(color => color !== '');
    
const price = Number(
  document.getElementById('admin-wrapping-price').value
);

if (!name) {
  throw new Error('กรุณากรอกชื่อวัสดุห่อ');
}

if (!Number.isFinite(price) || price < 0) {
  throw new Error('กรุณากรอกราคาให้ถูกต้อง');
}

// เตรียมข้อมูลวัสดุสำหรับบันทึก
const material = {
  name,
  slug,
  description,
  colors,
  price
};

let result;

    if (id) {
      result = await supabaseClient
        .from('wrapping_materials')
        .update(material)
        .eq('id', id);
    } else {
      result = await supabaseClient
        .from('wrapping_materials')
        .insert(material);
    }

    if (result.error) throw result.error;

    wrappingStatus.textContent = 'บันทึกข้อมูลวัสดุสำเร็จค่ะ 🌷';

    resetWrappingForm();

    await loadAdminWrappingMaterials();
    await loadWrappingMaterials();

  } catch (error) {
    wrappingStatus.textContent =
      error.message || 'เกิดข้อผิดพลาดในการบันทึก';
  }
});

// ===== WRAPPING OVERVIEW IMAGE UPLOAD =====

document.getElementById('upload-wrapping-overview')?.addEventListener('click', async () => {

    const status = document.getElementById(
      'admin-wrapping-overview-status'
    );

    const fileInput = document.getElementById(
      'admin-wrapping-overview-image'
    );

    try {
      const { data: authData } =
        await supabaseClient.auth.getUser();

      if (authData.user?.id !== OWNER_UID) {
        throw new Error('คุณไม่มีสิทธิ์จัดการวัสดุ');
      }

      const id = document.getElementById(
        'edit-wrapping-id'
      ).value;

      if (!id) {
        throw new Error(
          'กรุณาบันทึกวัสดุห่อก่อน แล้วเลือกแก้ไขวัสดุนั้นเพื่ออัปโหลดภาพ'
        );
      }

      const file = fileInput.files[0];

      if (!file) {
        throw new Error('กรุณาเลือกรูปภาพก่อน');
      }

      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        throw new Error('รองรับเฉพาะ JPG, PNG และ WebP');
      }

      status.textContent = 'กำลังอัปโหลดภาพ...';

      const fileExt = file.name.split('.').pop().toLowerCase();
      const filePath =
        `wrapping-overview/${id}-${Date.now()}.${fileExt}`;

      const { error: uploadError } =
        await supabaseClient.storage
          .from('flower-images')
          .upload(filePath, file, {
            upsert: true
          });

      if (uploadError) throw uploadError;

      const { data: publicData } =
        supabaseClient.storage
          .from('flower-images')
          .getPublicUrl(filePath);

      const imageUrl = publicData.publicUrl;

      const { error: updateError } =
        await supabaseClient
          .from('wrapping_materials')
          .update({ image_url: imageUrl })
          .eq('id', id);

      if (updateError) throw updateError;

      status.textContent = 'อัปโหลดภาพรวมสำเร็จแล้ว 🌷';

      document.getElementById(
        'admin-wrapping-overview-preview'
      ).innerHTML = `
        <img
          src="${imageUrl}"
          alt="ภาพรวมวัสดุห่อ"
          style="width:120px;height:120px;object-fit:cover;border-radius:8px;margin-top:10px;"
        >
      `;

      fileInput.value = '';

      await loadAdminWrappingMaterials();
      await loadWrappingMaterials();

    } catch (error) {
      status.textContent =
        error.message || 'อัปโหลดภาพไม่สำเร็จ';
    }
  });

// ===== END WRAPPING OVERVIEW IMAGE UPLOAD =====
// ===== END WRAPPING MATERIAL ADMIN SYSTEM =====
// ===== RENDER ORDER BILL =====

function escapeBillHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[char]);
}

function formatBillPrice(price) {
  return Number(price || 0).toLocaleString('th-TH') + ' บาท';
}


// ===== CALCULATE BILL DISCOUNT =====
function calculateBillDiscount(productSubtotal) {

  billDiscountAmount = 0;

  const discount = customerDiscountSettings;

  if (!discount || !discount.is_enabled) {
    return 0;
  }

  const value = Number(discount.discount_value) || 0;

  if (value <= 0 || productSubtotal <= 0) {
    return 0;
  }

  if (discount.discount_type === 'percentage') {
    billDiscountAmount =
      productSubtotal * value / 100;

  } else if (discount.discount_type === 'fixed') {
    billDiscountAmount = value;
  }

  // ป้องกันส่วนลดมากกว่ายอดสินค้า
  billDiscountAmount = Math.min(
    productSubtotal,
    Math.max(0, billDiscountAmount)
  );

  // ปัดเศษเป็นจำนวนเต็มบาท
  billDiscountAmount = Math.round(billDiscountAmount);

  return billDiscountAmount;
}

  
function renderOrderBill() {
  const flowerArea = document.getElementById('billFlowerItems');
  const bouquetArea = document.getElementById('billReadyMadeBouquetItems');
  const craftedArea = document.getElementById('billCraftedProductItems');
  const productSetArea = document.getElementById('billProductSetItems');
  const wrappingArea = document.getElementById('billWrappingItems');
  const subtotalArea = document.getElementById('billProductSubtotal');

  if (!flowerArea || !bouquetArea || !craftedArea || !productSetArea || !wrappingArea || !subtotalArea) {
    console.error('ไม่พบพื้นที่แสดงรายการในหน้าบิล');
    return;
  }

  const flowerItems = cart.filter(item => !['ready_made_bouquet','crafted_product','product_set'].includes(item.item_type));
  const bouquetItems = cart.filter(item => item.item_type === 'ready_made_bouquet');
  const craftedItems = cart.filter(item => item.item_type === 'crafted_product');
  const productSetItems = cart.filter(item => item.item_type === 'product_set');

  const flowerSum = flowerItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0),
    0
  );
  const bouquetSum = bouquetItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0),
    0
  );
  const craftedSum = craftedItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0),
    0
  );
  const productSetSum = productSetItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0),
    0
  );

  if (flowerItems.length === 0) {
    flowerArea.innerHTML = '<p class="note">ไม่มีรายการดอกไม้</p>';
  } else {
    flowerArea.innerHTML = flowerItems.map(item => {
      const name = escapeBillHTML(item.name);
      const qty = Number(item.qty || 0);
      const total = Number(item.price || 0) * qty;
      return `
        <div class="bill-item">
          <div class="bill-item-info">
            <strong>${name}</strong>
            <span>จำนวน ${qty} ${escapeBillHTML(item.unit || 'ชิ้น')}</span>
          </div>
          <strong class="bill-item-price">${formatBillPrice(total)}</strong>
        </div>
      `;
    }).join('');
  }

  if (bouquetItems.length === 0) {
    bouquetArea.innerHTML = '';
  } else {
    bouquetArea.innerHTML = bouquetItems.map(item => {
      const name = escapeBillHTML(item.name);
      const qty = Number(item.qty || 0);
      const total = Number(item.price || 0) * qty;
      const componentDetails = Array.isArray(item.component_details) ? item.component_details : [];
      const componentText = componentDetails.map(component => {
        const originalColor = String(component.default_color || '');
        const selectedColor = String(component.color || '');
        const colorText = originalColor === selectedColor
          ? (selectedColor ? ' · ' + selectedColor : '')
          : ' · ' + originalColor + ' → ' + selectedColor;
        return escapeBillHTML(component.flower_name || 'ดอกไม้') + ' ' +
          escapeBillHTML(component.size || '') + colorText +
          ' × ' + Number(component.quantity || 0);
      }).join(' / ');
      const wrappingChoices = Array.isArray(item.wrapping_choices) ? item.wrapping_choices : [];
      const changedColor = componentDetails.some(component =>
        String(component.default_color || '') !== String(component.color || '')
      );
      const changedWrapping = wrappingChoices.some(choice =>
        choice.is_material_customized || choice.is_color_customized
      );
      const customizationLabels = [
        ...(changedColor ? ['ปรับแต่งสีดอกไม้'] : []),
        ...(changedWrapping ? ['ปรับแต่งวัสดุห่อ'] : [])
      ];
      return `
        <div class="bill-item">
          <div class="bill-item-info">
            <strong>${name}</strong>
            <span>จำนวน ${qty} ช่อ</span>
            ${componentText ? `<span>ส่วนประกอบ: ${componentText}</span>` : ''}
            ${customizationLabels.length
              ? customizationLabels.map(label => '<strong class="bill-customization-tag">' + label + '</strong>').join('')
              : '<span>แบบต้นฉบับ</span>'}
          </div>
          <strong class="bill-item-price">${formatBillPrice(total)}</strong>
        </div>
      `;
    }).join('');
  }

  craftedArea.innerHTML = craftedItems.length
    ? craftedItems.map(item => {
        const name = escapeBillHTML(item.name || item.product_name || 'สินค้าแฮนด์เมด');
        const qty = Number(item.qty || 0);
        const total = Number(item.price || 0) * qty;
        return `
          <div class="bill-item">
            <div class="bill-item-info">
              <strong>${name}</strong>
              <span>จำนวน ${qty} ชิ้น</span>
            </div>
            <strong class="bill-item-price">${formatBillPrice(total)}</strong>
          </div>`;
      }).join('')
    : '';

  productSetArea.innerHTML = productSetItems.length
    ? productSetItems.map(item => {
        const name = escapeBillHTML(item.name || item.product_name || 'ชุดสินค้า');
        const qty = Number(item.qty || 0);
        const total = Number(item.price || 0) * qty;
        const components = Array.isArray(item.component_details) ? item.component_details : [];
        const componentText = components.map(component => {
          const label = escapeBillHTML(component.product_name || 'ส่วนประกอบ');
          const size = component.size ? ' · ' + escapeBillHTML(component.size) : '';
          const color = component.color ? ' · ' + escapeBillHTML(component.color) : '';
          return label + size + color + ' × ' + Number(component.quantity || 0);
        }).join(' / ');
        return `
          <div class="bill-item">
            <div class="bill-item-info">
              <strong>${name}</strong>
              <span>จำนวน ${qty} ชุด</span>
              ${componentText ? `<span>ส่วนประกอบ: ${componentText}</span>` : ''}
            </div>
            <strong class="bill-item-price">${formatBillPrice(total)}</strong>
          </div>`;
      }).join('')
    : '';

  const bouquetWrappingItems = bouquetItems.flatMap(bouquet => (bouquet.wrapping_choices || []).map(choice => ({
    name: choice.material_name || 'วัสดุห่อ',
    default_name: choice.default_material_name || '',
    color: choice.color || '',
    default_color: choice.default_color || '',
    is_material_customized: !!choice.is_material_customized,
    is_color_customized: !!choice.is_color_customized,
    qty: Number(choice.quantity || 0) * Number(bouquet.qty || 0),
    price: Number(choice.unit_price || 0),
    unit: 'ชิ้น',
    bouquet_name: bouquet.name,
    slot_label: choice.slot_label
  })));
  const allWrappingItems = [
    ...wrappingCart.map(item => ({...item})),
    ...bouquetWrappingItems
  ];
  const wrappingSum = allWrappingItems.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0),
    0
  );

  if (allWrappingItems.length === 0) {
    wrappingArea.innerHTML = '<p class="note">ไม่มีรายการวัสดุห่อ</p>';
  } else {
    wrappingArea.innerHTML = allWrappingItems.map(item => {
      const nameText = item.is_material_customized && item.default_name
        ? item.default_name + ' → ' + item.name
        : item.name;
      const colorText = item.is_color_customized
        ? item.default_color + ' → ' + item.color
        : item.color;
      const name = escapeBillHTML(nameText);
      const color = colorText ? ' · ' + escapeBillHTML(colorText) : '';
      const qty = Number(item.qty || 0);
      const total = Number(item.price || 0) * qty;
      const linkedBouquet = item.bouquet_name
        ? '<span>สำหรับ ' + escapeBillHTML(item.bouquet_name) + ' · ' + escapeBillHTML(item.slot_label || '') + '</span>'
        : '';
      return `
        <div class="bill-item">
          <div class="bill-item-info">
            <strong>${name}${color}</strong>
            <span>จำนวน ${qty} ${escapeBillHTML(item.unit || 'ชิ้น')}</span>
            ${linkedBouquet}
          </div>
          <strong class="bill-item-price">${formatBillPrice(total)}</strong>
        </div>
      `;
    }).join('');
  }

  const discountableSubtotal = flowerSum + bouquetSum + wrappingSum;
  const productSubtotal = discountableSubtotal + craftedSum + productSetSum;
  const discountAmount = calculateBillDiscount(discountableSubtotal);
  const discountArea = document.getElementById('billDiscountDetails');

  if (discountArea) {
    if (discountAmount > 0) {
      const discountName = escapeBillHTML(customerDiscountSettings.discount_name || 'ส่วนลด');
      const discountType = customerDiscountSettings.discount_type === 'percentage'
        ? `${Number(customerDiscountSettings.discount_value)}%`
        : 'จำนวนเงินคงที่';
      discountArea.innerHTML = `
        <div class="bill-summary-row">
          <span>${discountName} (${discountType})</span>
          <strong>- ${formatBillPrice(discountAmount)}</strong>
        </div>
      `;
    } else {
      discountArea.innerHTML = '<p class="note">ไม่มีส่วนลด</p>';
    }
  }

  subtotalArea.innerHTML = `
    <div class="bill-summary-row">
      <span>รวมค่าดอกไม้</span>
      <strong>${formatBillPrice(flowerSum)}</strong>
    </div>
    <div class="bill-summary-row">
      <span>รวมค่าช่อสำเร็จรูป</span>
      <strong>${formatBillPrice(bouquetSum)}</strong>
    </div>
    <div class="bill-summary-row">
      <span>รวมค่าสินค้าประดิษฐ์</span>
      <strong>${formatBillPrice(craftedSum)}</strong>
    </div>
    <div class="bill-summary-row">
      <span>รวมค่า Product Set</span>
      <strong>${formatBillPrice(productSetSum)}</strong>
    </div>
    <div class="bill-summary-row">
      <span>รวมค่าวัสดุห่อ</span>
      <strong>${formatBillPrice(wrappingSum)}</strong>
    </div>
    <div class="bill-summary-row bill-summary-total">
      <span>รวมยอดสินค้า</span>
      <strong>${formatBillPrice(productSubtotal)}</strong>
    </div>
    <div class="bill-summary-row">
      <span>ส่วนลด</span>
      <strong>- ${formatBillPrice(discountAmount)}</strong>
    </div>
    <div class="bill-summary-row bill-summary-total">
      <span>ยอดสินค้าหลังหักส่วนลด</span>
      <strong>${formatBillPrice(productSubtotal - discountAmount)}</strong>
    </div>
  `;

  const grandTotalArea = document.getElementById('billGrandTotal');
  if (grandTotalArea) {
    const provider = document.getElementById('shippingProvider')?.value || '';
    const boxSize = calculateShippingBoxSize();
    const setting = customerShippingSettings[provider];
    let shippingReady = false;

    if (provider && setting?.is_enabled && boxSize) {
      if (provider === 'ems') shippingReady = true;
      else if (provider === 'flash' && shippingAreaStatus === 'success' && shippingAreaRule) shippingReady = true;
    }

    if (shippingReady) {
      const shippingTotal = shippingBaseFee + shippingSurcharge;
      grandTotalArea.textContent = formatBillPrice(productSubtotal - discountAmount + shippingTotal);
    } else {
      grandTotalArea.textContent = 'รอตรวจสอบค่าจัดส่ง';
    }
  }
}

// ===== VALIDATE BILL CUSTOMER INFORMATION =====
function validateBillCustomerForm() {

  const requiredFields = [
    {
      id: 'billRecipientName',
      message: 'กรุณากรอกชื่อผู้รับค่ะ'
    },
    {
      id: 'billRecipientPhone',
      message: 'กรุณากรอกเบอร์โทรศัพท์ค่ะ'
    },
    {
      id: 'billHouseNumber',
      message: 'กรุณากรอกบ้านเลขที่ค่ะ'
    },
    {
      id: 'billSubdistrict',
      message: 'กรุณากรอกตำบล / แขวงค่ะ'
    },
    {
      id: 'billDistrict',
      message: 'กรุณากรอกอำเภอ / เขตค่ะ'
    },
    {
      id: 'billProvince',
      message: 'กรุณากรอกจังหวัดค่ะ'
    },
    {
      id: 'billPostcode',
      message: 'กรุณากรอกรหัสไปรษณีย์ค่ะ'
    }
  ];

  // ตรวจสอบช่องที่จำเป็น
  for (const field of requiredFields) {
    const input = document.getElementById(field.id);

    if (!input || !input.value.trim()) {
      alert(field.message);
      input?.focus();
      return false;
    }
  }

  // ตรวจสอบเบอร์โทรศัพท์
  const phoneInput =
    document.getElementById('billRecipientPhone');

  const phone = phoneInput.value.replace(/\D/g, '');

  const validPhone =
    /^0\d{8,9}$/.test(phone) ||
    /^66\d{8,9}$/.test(phone);

  if (!validPhone) {
    alert('กรุณาตรวจสอบเบอร์โทรศัพท์อีกครั้งค่ะ');
    phoneInput.focus();
    return false;
  }

  // ตรวจสอบรหัสไปรษณีย์
  const postcodeInput =
    document.getElementById('billPostcode');

  const postcode = postcodeInput.value.trim();

  if (!/^\d{5}$/.test(postcode)) {
    alert('กรุณากรอกรหัสไปรษณีย์เป็นตัวเลข 5 หลักค่ะ');
    postcodeInput.focus();
    return false;
  }

  return true;
}
// ===== END VALIDATE BILL CUSTOMER INFORMATION =====

// ===== COPY ADDRESS FROM CART TO BILL =====
function fillBillAddressFromCart() {

  const addressFields = [
    {
      source: 'shippingSubdistrict',
      target: 'billSubdistrict'
    },
    {
      source: 'shippingDistrict',
      target: 'billDistrict'
    },
    {
      source: 'shippingProvince',
      target: 'billProvince'
    },
    {
      source: 'shippingPostcode',
      target: 'billPostcode'
    }
  ];

  addressFields.forEach(field => {

    const sourceInput =
      document.getElementById(field.source);

    const targetInput =
      document.getElementById(field.target);

    if (sourceInput && targetInput) {

      // เติมเฉพาะช่องที่ยังว่าง
      // เพื่อไม่เขียนทับข้อมูลที่ลูกค้าแก้ไขในหน้าบิล
      if (!targetInput.value.trim()) {
        targetInput.value = sourceInput.value.trim();
      }

    }

  });

}
// ===== END COPY ADDRESS =====

  
// ===== OPEN ORDER BILL =====
async function openOrderBill() {

  if (cart.length === 0) {
    alert('กรุณาเลือกดอกไม้หรือวัสดุห่อก่อนค่ะ');
    return;
  }

  const provider =
    document.getElementById('shippingProvider')?.value || '';

  if (!provider) {
    alert('กรุณาเลือกบริษัทขนส่งก่อนค่ะ');
    return;
  }

  // โหลดส่วนลดล่าสุดจาก Supabase
  await loadCustomerDiscountSettings();

  // คำนวณยอดและแสดงรายละเอียด
  updateTotal();
  fillBillAddressFromCart();
  renderOrderBill();
  renderBillShippingDetails();

  const billPage = document.getElementById('orderBillPage');

  if (!billPage) {
    alert('ไม่พบหน้าบิล กรุณาตรวจสอบ HTML ของหน้าบิลค่ะ');
    return;
  }

  document.querySelector('main').hidden = true;

  billPage.hidden = false;

  window.scrollTo({
    top: 0,
    behavior: 'smooth'
  });
}

// ===== ORDER ARCHIVE ADMIN WORKFLOW =====
// ORDER ARCHIVE - INITIALIZE
// ==========================================

async function initOrderArchive() {

  const monthInput = document.getElementById('archive-month');
  const previewButton = document.getElementById('archive-preview-button');
  const downloadButton = document.getElementById('archive-download-button');
  const deleteButton = document.getElementById('archive-delete-button');
  const verifyBox = document.getElementById('archive-verify');
  const verifyCheckbox = document.getElementById('archive-verified-checkbox');

  if (
    !monthInput ||
    !previewButton ||
    !downloadButton ||
    !deleteButton ||
    !verifyBox ||
    !verifyCheckbox
  ) return;

  if (!monthInput.value) {
    const now = new Date();

    monthInput.value =
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }

  previewButton.onclick = previewOrderArchive;
  downloadButton.onclick = downloadOrderArchive;
  deleteButton.onclick = deleteArchivedOrders;

  // เมื่อเปลี่ยนเดือน ต้องยืนยันและดาวน์โหลด ZIP ใหม่
  monthInput.onchange = () => {

    window.currentArchiveBatch = null;

    verifyCheckbox.checked = false;
    verifyBox.hidden = true;
    deleteButton.disabled = true;

  };

  // เมื่อยืนยันไฟล์ ZIP
  verifyCheckbox.onchange = () => {

    const batch = window.currentArchiveBatch;

    if (!batch) {
      verifyCheckbox.checked = false;
      deleteButton.disabled = true;
      return;
    }

    batch.verified = verifyCheckbox.checked;

    deleteButton.disabled = !batch.verified;

  };

}

// ==========================================
// PREVIEW ARCHIVE ORDERS
// ==========================================

async function previewOrderArchive() {
  const month = document.getElementById('archive-month').value;
  const statusBox = document.getElementById('archive-status');
  const previewBox = document.getElementById('archive-preview');
  const actionsBox = document.getElementById('archive-actions');
  const previewButton = document.getElementById('archive-preview-button');

  if (!month) {
    statusBox.textContent = 'กรุณาเลือกเดือนก่อน';
    return;
  }

  previewButton.disabled = true;
  previewButton.textContent = 'กำลังตรวจสอบ...';
  statusBox.textContent = 'กำลังค้นหาคำสั่งซื้อ...';
  previewBox.replaceChildren();
  actionsBox.hidden = true;
  window.currentArchiveBatch = null;

const verifyBox = document.getElementById('archive-verify');
const verifyCheckbox = document.getElementById('archive-verified-checkbox');
const deleteButton = document.getElementById('archive-delete-button');

verifyBox.hidden = true;
verifyCheckbox.checked = false;
deleteButton.disabled = true;

  try {
    const { data, error } = await supabaseClient.functions.invoke(
      'admin-order-archive',
      {
        body: {
          action: 'preview',
          month: month
        }
      }
    );

    if (error) throw error;

    if (!data || !data.success) {
      throw new Error(data?.message || 'ไม่สามารถตรวจสอบคำสั่งซื้อได้');
    }

    statusBox.textContent = data.message;

    if (Array.isArray(data.blocked_orders) && data.blocked_orders.length) {
      const blockedTitle = document.createElement('p');
      blockedTitle.textContent = 'รายการที่ยังจัดเก็บไม่ได้ เพราะต้องทำงานผลิตและ QC ให้เสร็จก่อน';
      previewBox.appendChild(blockedTitle);

      const blockedList = document.createElement('ul');
      data.blocked_orders.forEach(order => {
        const item = document.createElement('li');
        item.textContent = (order.order_number || 'ไม่ทราบเลขออเดอร์') + ' · ' + (order.reason || 'รอการผลิต/QC');
        blockedList.appendChild(item);
      });
      previewBox.appendChild(blockedList);
    }

    if (!data.orders || data.orders.length === 0) {
      return;
    }

    // ตารางแสดงรายการคำสั่งซื้อ
    const table = document.createElement('table');
    table.className = 'archive-preview-table';

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');

    [
      'หมายเลขคำสั่งซื้อ',
      'สถานะ',
      'ชื่อลูกค้า',
      'เบอร์โทรศัพท์',
      'ยอดรวม',
      'วันที่สั่งซื้อ'
    ].forEach(title => {
      const th = document.createElement('th');
      th.textContent = title;
      headerRow.appendChild(th);
    });

    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    data.orders.forEach(order => {
      const row = document.createElement('tr');

      const values = [
        order.order_number || '-',
        order.status === 'delivered' ? 'จัดส่งสำเร็จ' : 'ยกเลิก',
        order.recipient_name || '-',
        order.recipient_phone || '-',
        `${Number(order.grand_total || 0).toLocaleString('th-TH')} บาท`,
        order.created_at
          ? new Date(order.created_at).toLocaleDateString('th-TH')
          : '-'
      ];

      values.forEach(value => {
        const td = document.createElement('td');
        td.textContent = value;
        row.appendChild(td);
      });

      tbody.appendChild(row);
    });

    table.appendChild(tbody);
    previewBox.appendChild(table);

    // แสดงจำนวนรายการ
    const summary = document.createElement('p');
    summary.textContent = `พบทั้งหมด ${data.total} คำสั่งซื้อ`;
    previewBox.prepend(summary);

// เปิดปุ่มดาวน์โหลดเมื่อพบรายการ
actionsBox.hidden = false;

const downloadButton = document.getElementById(
  'archive-download-button'
);

downloadButton.disabled = false;

  } catch (error) {
    console.error('PREVIEW ORDER ARCHIVE ERROR:', error);
    statusBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการตรวจสอบ';
  } finally {
    previewButton.disabled = false;
    previewButton.textContent = 'ตรวจสอบคำสั่งซื้อ';
  }
}

// ==========================================
// DOWNLOAD ORDER ARCHIVE
// ==========================================

async function downloadOrderArchive() {

  const month = document.getElementById('archive-month').value;
  const statusBox = document.getElementById('archive-status');
  const downloadButton = document.getElementById('archive-download-button');

  if (!month) {
    statusBox.textContent = 'กรุณาเลือกเดือนก่อน';
    return;
  }

  downloadButton.disabled = true;
  downloadButton.textContent = 'กำลังสร้าง ZIP...';

  statusBox.textContent = 'กำลังรวบรวมข้อมูลและรูปภาพ กรุณารอสักครู่';

  try {

    const {
      data: { session },
      error: sessionError
    } = await supabaseClient.auth.getSession();

    if (sessionError) throw sessionError;

    if (!session) {
      throw new Error('กรุณาเข้าสู่ระบบ Admin ใหม่');
    }

    const response = await fetch(
      `${supabaseClient.supabaseUrl}/functions/v1/admin-order-archive`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': supabaseClient.supabaseKey
        },
        body: JSON.stringify({
          action: 'download',
          month: month
        })
      }
    );

    if (!response.ok) {
      const result = await response.json().catch(() => ({}));

      throw new Error(
        result.message || 'ไม่สามารถสร้างไฟล์ ZIP ได้'
      );
    }

    // รับ Archive Batch ID จาก Supabase
    const archiveBatchId =
      response.headers.get('X-Archive-Batch-Id');

    if (!archiveBatchId) {
      throw new Error(
        'ไม่พบ Archive Batch ID กรุณาตรวจสอบ Edge Function'
      );
    }

    const blob = await response.blob();

    if (!blob.size) {
      throw new Error('ไฟล์ ZIP ไม่มีข้อมูล');
    }

    // เก็บ Archive ID ไว้สำหรับขั้นตอนลบข้อมูล
    window.currentArchiveBatch = {
      id: archiveBatchId,
      month: month,
      downloadedAt: new Date().toISOString(),
      verified: false
    };

        const verifyBox = document.getElementById('archive-verify');
    const verifyCheckbox = document.getElementById('archive-verified-checkbox');
    const deleteButton = document.getElementById('archive-delete-button');
    
    verifyCheckbox.checked = false;
    verifyBox.hidden = false;
    deleteButton.disabled = true;

    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');

    link.href = url;
    link.download = `ravvee1997-archive-${month}.zip`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 60000);

    statusBox.textContent =
      `สร้างไฟล์ ZIP สำเร็จแล้ว กรุณาแตกไฟล์และตรวจสอบข้อมูลก่อนดำเนินการลบ`;

    console.log('ARCHIVE BATCH ID:', archiveBatchId);

  } catch (error) {

    console.error('DOWNLOAD ARCHIVE ERROR:', error);

    statusBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการดาวน์โหลด';

  } finally {

    downloadButton.disabled = false;
    downloadButton.textContent = 'Download Archive · ดาวน์โหลด ZIP';

  }
}

  // ==========================================
// DELETE ARCHIVED ORDERS
// ==========================================

async function deleteArchivedOrders() {

  const statusBox = document.getElementById('archive-status');
  const deleteButton = document.getElementById('archive-delete-button');
  const verifyCheckbox = document.getElementById('archive-verified-checkbox');

  const batch = window.currentArchiveBatch;

  // ตรวจสอบ Archive Batch
  if (!batch || !batch.id) {
    statusBox.textContent = 'ไม่พบ Archive Batch กรุณาดาวน์โหลด ZIP ใหม่';
    return;
  }

  // ตรวจสอบการยืนยัน
  if (!batch.verified || !verifyCheckbox.checked) {
    statusBox.textContent = 'กรุณายืนยันว่าได้ตรวจสอบไฟล์ ZIP แล้ว';
    return;
  }

  const confirmed = confirm(
    `คุณกำลังจะลบคำสั่งซื้อที่อยู่ใน Archive เดือน ${batch.month}\n\n` +
    `Archive ID:\n${batch.id}\n\n` +
    `การลบนี้ไม่สามารถย้อนกลับได้\n\n` +
    `ยืนยันว่าต้องการลบข้อมูลชุดนี้หรือไม่?`
  );

  if (!confirmed) return;

  deleteButton.disabled = true;
  deleteButton.textContent = 'กำลังลบข้อมูล...';

  statusBox.textContent = 'กำลังลบคำสั่งซื้อที่จัดเก็บไว้...';

  try {

    const {
      data: { session },
      error: sessionError
    } = await supabaseClient.auth.getSession();

    if (sessionError) throw sessionError;

    if (!session) {
      throw new Error('กรุณาเข้าสู่ระบบ Admin ใหม่');
    }

    const response = await fetch(
      `${supabaseClient.supabaseUrl}/functions/v1/admin-order-archive`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': supabaseClient.supabaseKey
        },
        body: JSON.stringify({
          action: 'delete',
          archive_id: batch.id
        })
      }
    );

    const result = await response.json().catch(() => ({}));

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || 'ไม่สามารถลบข้อมูลได้'
      );
    }

    // ป้องกันการใช้ Archive ID เดิมซ้ำ
    window.currentArchiveBatch = null;

    verifyCheckbox.checked = false;
    document.getElementById('archive-verify').hidden = true;

    statusBox.textContent =
      `ลบข้อมูลสำเร็จ ${result.deleted_count} คำสั่งซื้อ`;

    if (result.storage_cleanup_error) {

      statusBox.textContent +=
        `\nคำเตือน: ลบข้อมูลคำสั่งซื้อแล้ว แต่ลบรูปภาพบางส่วนไม่สำเร็จ: ${result.storage_cleanup_error}`;

    } else if (result.storage?.failed?.length) {

      statusBox.textContent +=
        `\nคำเตือน: มีรูปภาพ ${result.storage.failed.length} ไฟล์ที่ลบไม่สำเร็จ`;

    }

    deleteButton.textContent = 'ลบข้อมูลเรียบร้อยแล้ว';

  } catch (error) {

    console.error('DELETE ARCHIVE ERROR:', error);

    statusBox.textContent =
      error.message || 'เกิดข้อผิดพลาดในการลบข้อมูล';

    deleteButton.disabled = false;
    deleteButton.textContent = 'Delete Archived Orders · ลบข้อมูลที่จัดเก็บแล้ว';

  }

}


/* ===== PRODUCT SET + CRAFTED PRODUCT ADMIN ===== */
let productSetAdminCatalog = null;

function productSetAdminStatus(id, message) {
  const node = document.getElementById(id);
  if (node) node.textContent = message || '';
}

function productSetAdminMoney(value) {
  return Number(value || 0).toLocaleString('th-TH', {minimumFractionDigits:2, maximumFractionDigits:2}) + ' บาท';
}

async function loadProductSetAdminCatalog() {
  productSetBindImageInputs();
  productSetAdminStatus('crafted-product-status', 'กำลังโหลดแคตตาล็อก...');
  productSetAdminStatus('product-set-status', '');
  try {
    const {data, error} = await supabaseClient.rpc('get_product_set_admin_catalog');
    if (error) throw error;
    productSetAdminCatalog = data || {};
    renderCraftedProductAdminList();
    renderProductSetAdminList();
    if (!document.querySelector('#product-set-component-rows .product-set-component-row')) {
      addProductSetComponentRow();
    }
    productSetAdminStatus('crafted-product-status', '');
  } catch (error) {
    console.error('PRODUCT SET ADMIN LOAD:', error);
    productSetAdminStatus('crafted-product-status', 'โหลดแคตตาล็อกไม่สำเร็จ: ' + (error.message || 'เกิดข้อผิดพลาด'));
  }
}

function productSetAdminCreateButton(label, callback) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = label;
  button.addEventListener('click', callback);
  return button;
}

function renderCraftedProductAdminList() {
  const list = document.getElementById('crafted-product-list');
  if (!list) return;
  list.innerHTML = '';
  const rows = productSetAdminCatalog?.crafted_products || [];
  if (!rows.length) {
    list.textContent = 'ยังไม่มีสินค้าแฮนด์เมดอื่นๆ';
    return;
  }
  rows.forEach(product => {
    const card = document.createElement('article');
    card.className = 'catalog-admin-card';
    const title = document.createElement('strong');
    title.textContent = (product.is_active ? '🟢 ' : '⚪ ') + product.name + ' · ' + productSetAdminMoney(product.retail_price);
    const details = document.createElement('p');
    details.textContent = product.slug + ' · ผลิตมาตรฐาน ' + product.production_standard_minutes + ' นาที · ' + (product.production_stages || []).length + ' ขั้นตอน';
    const edit = productSetAdminCreateButton('แก้ไข', () => editCraftedProductAdmin(product.id));
    card.append(title, details, edit);
    list.appendChild(card);
  });
}

function resetCraftedProductForm() {
  const form = document.getElementById('crafted-product-form');
  if (form) form.reset();
  document.getElementById('crafted-product-id').value = '';
  document.getElementById('crafted-product-order').value = '0';
  productSetAdminStatus('crafted-product-status', '');
}

function editCraftedProductAdmin(id) {
  const product = (productSetAdminCatalog?.crafted_products || []).find(row => row.id === id);
  if (!product) return;
  document.getElementById('crafted-product-id').value = product.id;
  document.getElementById('crafted-product-name').value = product.name || '';
  document.getElementById('crafted-product-slug').value = product.slug || '';
  document.getElementById('crafted-product-price').value = product.retail_price ?? '';
  document.getElementById('crafted-product-minutes').value = product.production_standard_minutes ?? '';
  document.getElementById('crafted-product-description').value = product.description || '';
  document.getElementById('crafted-product-image').value = product.image_url || '';
  document.getElementById('crafted-product-stages').value = (product.production_stages || []).map(stage => stage.stage_name).join('\n');
  document.getElementById('crafted-product-active').checked = !!product.is_active;
  document.getElementById('crafted-product-order').value = product.display_order ?? 0;
  document.getElementById('crafted-product-form').scrollIntoView({behavior:'smooth',block:'start'});
}

async function saveCraftedProductAdmin(event) {
  event.preventDefault();
  const lines = document.getElementById('crafted-product-stages').value.split('\n').map(line => line.trim()).filter(Boolean);
  const baseAllocation = lines.length ? Number((100 / lines.length).toFixed(2)) : 0;
  const stages = lines.map((stageName,index) => ({
    stage_name:stageName,
    stage_order:index + 1,
    allocation_percent:index === lines.length - 1
      ? Number((100 - baseAllocation * (lines.length - 1)).toFixed(2))
      : baseAllocation
  }));
  if (stages.some(stage => !stage.stage_name)) {
    productSetAdminStatus('crafted-product-status','กรุณาระบุชื่อขั้นตอนผลิตให้ครบทุกบรรทัด');
    return;
  }
  const isActive = document.getElementById('crafted-product-active').checked;
  if (isActive && stages.length === 0) {
    productSetAdminStatus('crafted-product-status','ก่อนเปิดใช้งาน ต้องกำหนดขั้นตอนผลิตอย่างน้อย 1 ขั้นตอน');
    return;
  }
  if (stages.length && Math.abs(stages.reduce((sum,stage)=>sum+stage.allocation_percent,0)-100) > 0.01) {
    productSetAdminStatus('crafted-product-status','สัดส่วนเวลาของทุกขั้นตอนต้องรวมกันเท่ากับ 100%');
    return;
  }
  const payload = {
    id:document.getElementById('crafted-product-id').value || null,
    name:document.getElementById('crafted-product-name').value.trim(),
    slug:document.getElementById('crafted-product-slug').value.trim().toLowerCase(),
    description:document.getElementById('crafted-product-description').value.trim(),
    image_url:document.getElementById('crafted-product-image').value.trim() || null,
    retail_price:Number(document.getElementById('crafted-product-price').value),
    production_standard_minutes:Number(document.getElementById('crafted-product-minutes').value),
    production_stages:stages,
    is_active:isActive,
    display_order:Number(document.getElementById('crafted-product-order').value || 0)
  };
  productSetAdminStatus('crafted-product-status','กำลังบันทึก...');
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const {error} = await supabaseClient.rpc('save_crafted_product',{p_payload:payload});
    if (error) throw error;
    resetCraftedProductForm();
    await loadProductSetAdminCatalog();
    productSetAdminStatus('crafted-product-status','บันทึกสินค้าเรียบร้อย');
  } catch (error) {
    console.error('SAVE CRAFTED PRODUCT:',error);
    productSetAdminStatus('crafted-product-status','บันทึกไม่สำเร็จ: '+(error.message || 'เกิดข้อผิดพลาด'));
  } finally {
    if (submit) submit.disabled = false;
  }
}

function productSetComponentSourceRows(type) {
  const source = productSetAdminCatalog || {};
  if (type === 'flower') return source.flowers || [];
  if (type === 'ready_made_bouquet') return source.ready_made_bouquets || [];
  if (type === 'crafted_product') return source.crafted_products || [];
  if (type === 'wrapping_material') return source.wrapping_materials || [];
  return [];
}

function productSetComponentLabel(type,row) {
  const name = row.name_th || row.name || row.name_en || row.slug || 'สินค้า';
  const price = type === 'flower' ? null : (type === 'wrapping_material' ? row.price : row.retail_price);
  return (row.is_active === false ? '⏸ ' : '') + name + (price == null ? '' : ' · '+Number(price).toFixed(2)+' บาท');
}

function productSetComponentRowControl(labelText, field, control) {
  const label = document.createElement('label');
  label.textContent = labelText;
  control.dataset.field = field;
  label.appendChild(control);
  return label;
}

function addProductSetComponentRow(initial = {}) {
  const container = document.getElementById('product-set-component-rows');
  if (!container) return;
  const row = document.createElement('div');
  row.className = 'product-set-component-row';

  const type = document.createElement('select');
  type.dataset.field = 'component_type';
  [
    ['flower','ดอกไม้'],['ready_made_bouquet','ช่อสำเร็จรูป'],
    ['crafted_product','สินค้าแฮนด์เมด'],['wrapping_material','วัสดุห่อ']
  ].forEach(([value,label]) => {
    const option = document.createElement('option'); option.value=value; option.textContent=label; type.appendChild(option);
  });
  type.value = initial.component_type || 'flower';

  const source = document.createElement('select');
  source.dataset.field = 'source_id';
  const size = document.createElement('input'); size.dataset.field='size'; size.placeholder='ขนาด (ดอกไม้)';
  const color = document.createElement('input'); color.dataset.field='color'; color.placeholder='สี (ถ้ามี)';
  const quantity = document.createElement('input'); quantity.dataset.field='quantity'; quantity.type='number'; quantity.min='1'; quantity.max='100'; quantity.step='1'; quantity.value=String(initial.quantity || 1);
  const note = document.createElement('input'); note.dataset.field='component_note'; note.placeholder='หมายเหตุ (ไม่บังคับ)';
  const remove = document.createElement('button'); remove.type='button'; remove.className='secondary'; remove.textContent='ลบ';
  remove.addEventListener('click',()=>{row.remove();productSetRefreshPricePreview();});

  const refreshSource = () => {
    const selected = source.value;
    source.innerHTML='';
    productSetComponentSourceRows(type.value).forEach(item=>{
      const option=document.createElement('option');
      option.value=String(item.id);
      option.textContent=productSetComponentLabel(type.value,item);
      option.disabled=item.is_active===false;
      source.appendChild(option);
    });
    if (selected && Array.from(source.options).some(option=>option.value===selected)) source.value=selected;
    if (initial.source_id && !source.value) source.value=String(initial.source_id);
    size.disabled=type.value!=='flower';
    color.disabled=!(type.value==='flower'||type.value==='wrapping_material');
    if(type.value==='flower' && !size.value) size.placeholder='เช่น M';
    productSetRefreshPricePreview();
  };
  type.addEventListener('change',()=>{initial.source_id=null;refreshSource();});
  [source,size,color,quantity].forEach(control=>control.addEventListener('change',productSetRefreshPricePreview));
  source.addEventListener('input',productSetRefreshPricePreview);
  size.addEventListener('input',productSetRefreshPricePreview);
  color.addEventListener('input',productSetRefreshPricePreview);

  row.append(
    productSetComponentRowControl('ประเภท', 'component_type',type),
    productSetComponentRowControl('เลือกสินค้า', 'source_id',source),
    productSetComponentRowControl('ขนาด', 'size',size),
    productSetComponentRowControl('สี', 'color',color),
    productSetComponentRowControl('จำนวน', 'quantity',quantity),
    remove,
    productSetComponentRowControl('หมายเหตุ','component_note',note)
  );
  container.appendChild(row);
  refreshSource();
  if(initial.size) size.value=initial.size;
  if(initial.color) color.value=initial.color;
  if(initial.quantity) quantity.value=String(initial.quantity);
  if(initial.component_note) note.value=initial.component_note;
  if(initial.source_id) source.value=String(initial.source_id);
  productSetRefreshPricePreview();
}

function productSetGetComponentSourceId(row,type) {
  const sourceId=row.querySelector('[data-field="source_id"]')?.value;
  if (!sourceId) return null;
  if(type==='flower' || type==='wrapping_material') return Number(sourceId);
  return sourceId;
}

function productSetBuildComponentPayload(row,index) {
  const type=row.querySelector('[data-field="component_type"]').value;
  const sourceId=productSetGetComponentSourceId(row,type);
  const quantity=Number(row.querySelector('[data-field="quantity"]').value);
  if(!sourceId || !Number.isInteger(quantity) || quantity<1 || quantity>100) {
    throw new Error('กรุณาเลือกสินค้าและระบุจำนวน 1–100 ชิ้นในทุกส่วนประกอบ');
  }
  const item={
    component_type:type,quantity,display_order:index,
    component_note:row.querySelector('[data-field="component_note"]').value.trim()
  };
  item[type==='flower'?'flower_id':type==='ready_made_bouquet'?'ready_made_bouquet_id':type==='crafted_product'?'crafted_product_id':'wrapping_material_id']=sourceId;
  if(type==='flower') {
    item.size=row.querySelector('[data-field="size"]').value.trim();
    if(!item.size) throw new Error('กรุณาระบุขนาดของดอกไม้ทุกแถว');
  }
  const color=row.querySelector('[data-field="color"]').value.trim();
  if(color && (type==='flower'||type==='wrapping_material')) item.color=color;
  return item;
}

function productSetGetComponentPrice(type,sourceId,size) {
  const rows=productSetComponentSourceRows(type);
  const item=rows.find(row=>String(row.id)===String(sourceId));
  if(!item) return null;
  if(type==='flower') {
    const selected=(item.sizes||[]).find(value=>value.name===size);
    return selected ? Number(selected.price) : null;
  }
  return Number(type==='wrapping_material'?item.price:item.retail_price);
}

function productSetRefreshPricePreview() {
  const preview=document.getElementById('product-set-price-preview');
  if(!preview) return;
  let subtotal=0, valid=true, rowCount=0;
  document.querySelectorAll('#product-set-component-rows .product-set-component-row').forEach(row=>{
    rowCount++;
    const type=row.querySelector('[data-field="component_type"]').value;
    const id=row.querySelector('[data-field="source_id"]').value;
    const size=row.querySelector('[data-field="size"]').value.trim();
    const qty=Number(row.querySelector('[data-field="quantity"]').value||0);
    const price=productSetGetComponentPrice(type,id,size);
    if(price===null || !Number.isFinite(price) || !Number.isFinite(qty) || qty<1) valid=false;
    else subtotal+=price*qty;
  });
  const fee=Number(document.getElementById('product-set-skill-fee')?.value||0);
  if(!Number.isFinite(fee)||fee<0) valid=false;
  preview.textContent=valid && rowCount>0 ? productSetAdminMoney(subtotal+fee) : 'กรุณาเลือกส่วนประกอบให้ครบ';
}


let productSetPendingGalleryUrls=[];
let productSetGalleryLoading=false;
let productSetGalleryLoadFailed=false;
function productSetValidateImages(files){for(const f of files){if(!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>5242880)throw new Error('รูปภาพต้องเป็น JPG, PNG หรือ WEBP และไม่เกิน 5 MB ต่อไฟล์');}}
function productSetRenderGalleryPreview(urls){const box=document.getElementById('product-set-gallery-preview');if(!box)return;box.innerHTML='';urls.forEach(url=>{const img=document.createElement('img');img.src=url;img.alt='ภาพเพิ่มเติมของเซ็ต';img.loading='lazy';box.appendChild(img);});}
async function productSetUploadImage(file,slug,kind,index=0){productSetValidateImages([file]);const ext=file.type==='image/png'?'png':file.type==='image/webp'?'webp':'jpg';const token=globalThis.crypto?.randomUUID?.()||(Date.now()+'-'+Math.random().toString(36).slice(2));const path='product-sets/'+slug+'/'+kind+'-'+index+'-'+token+'.'+ext;const {error}=await supabaseClient.storage.from('flower-images').upload(path,file,{upsert:false,contentType:file.type,cacheControl:'31536000'});if(error)throw error;return supabaseClient.storage.from('flower-images').getPublicUrl(path).data.publicUrl;}
function productSetBindImageInputs(){const c=document.getElementById('product-set-cover-file'),g=document.getElementById('product-set-gallery-files');if(c&&!c.dataset.bound){c.dataset.bound='1';c.addEventListener('change',()=>{const f=c.files?.[0],p=document.getElementById('product-set-cover-preview');try{if(f)productSetValidateImages([f]);if(f&&p){p.src=URL.createObjectURL(f);p.hidden=false;}else if(p)p.hidden=true;}catch(e){productSetAdminStatus('product-set-status',e.message);c.value='';}});}if(g&&!g.dataset.bound){g.dataset.bound='1';g.addEventListener('change',()=>{try{const fs=Array.from(g.files||[]);productSetValidateImages(fs);productSetRenderGalleryPreview([...productSetPendingGalleryUrls,...fs.map(f=>URL.createObjectURL(f))]);}catch(e){productSetAdminStatus('product-set-status',e.message);g.value='';}});}}
async function productSetLoadGalleries(){const {data,error}=await supabaseClient.rpc('get_product_set_image_galleries');if(error)throw error;return new Map((Array.isArray(data)?data:[]).map(row=>[String(row.product_set_id),Array.isArray(row.image_gallery)?row.image_gallery:[]]));}

function resetProductSetForm() {
  const form=document.getElementById('product-set-form');
  if(form) form.reset();
  document.getElementById('product-set-id').value='';
  document.getElementById('product-set-order').value='0';
  document.getElementById('product-set-skill-fee').value='0';
  productSetPendingGalleryUrls=[];productSetGalleryLoading=false;productSetGalleryLoadFailed=false;productSetRenderGalleryPreview([]);
  const cp=document.getElementById('product-set-cover-preview');if(cp)cp.hidden=true;
  const ci=document.getElementById('product-set-cover-file');if(ci)ci.value='';
  const gi=document.getElementById('product-set-gallery-files');if(gi)gi.value='';
  document.getElementById('product-set-image').value='';
  const rows=document.getElementById('product-set-component-rows');
  if(rows) rows.innerHTML='';
  addProductSetComponentRow();
  productSetAdminStatus('product-set-status','');
  productSetRefreshPricePreview();
}

async function editProductSetAdmin(id) {
  const product=(productSetAdminCatalog?.product_sets||[]).find(row=>row.id===id);
  if(!product) return;
  document.getElementById('product-set-id').value=product.id;
  document.getElementById('product-set-name').value=product.name||'';
  document.getElementById('product-set-slug').value=product.slug||'';
  document.getElementById('product-set-description').value=product.description||'';
  document.getElementById('product-set-image').value=product.image_url||'';
  productSetGalleryLoading=true;productSetGalleryLoadFailed=false;
  try{const galleryMap=await productSetLoadGalleries();productSetPendingGalleryUrls=galleryMap.get(String(product.id))||[];productSetRenderGalleryPreview(productSetPendingGalleryUrls);}
  catch(error){productSetGalleryLoadFailed=true;productSetAdminStatus('product-set-status','โหลดภาพเพิ่มเติมไม่สำเร็จ กรุณาลองเปิดแก้ไขอีกครั้งก่อนบันทึก: '+error.message);}
  finally{productSetGalleryLoading=false;}
  const cp=document.getElementById('product-set-cover-preview');if(cp){cp.src=product.image_url||'';cp.hidden=!product.image_url;}
  const ci=document.getElementById('product-set-cover-file');if(ci)ci.value='';const gi=document.getElementById('product-set-gallery-files');if(gi)gi.value='';
  document.getElementById('product-set-skill-fee').value=product.skill_fee??0;
  document.getElementById('product-set-assembly-minutes').value=product.assembly_standard_minutes??1;
  document.getElementById('product-set-assembly-stage').value=product.assembly_stage_name||'ประกอบชุดสินค้า';
  document.getElementById('product-set-active').checked=!!product.is_active;
  document.getElementById('product-set-order').value=product.display_order??0;
  const rows=document.getElementById('product-set-component-rows');
  rows.innerHTML='';
  (product.components||[]).forEach(component=>{
    const sourceId=component.flower_id??component.ready_made_bouquet_id??component.crafted_product_id??component.wrapping_material_id;
    addProductSetComponentRow({...component,source_id:sourceId});
  });
  if(!(product.components||[]).length) addProductSetComponentRow();
  productSetRefreshPricePreview();
  document.getElementById('product-set-form').scrollIntoView({behavior:'smooth',block:'start'});
}

function renderProductSetAdminList() {
  const list=document.getElementById('product-set-list');
  if(!list) return;
  list.innerHTML='';
  const rows=productSetAdminCatalog?.product_sets||[];
  if(!rows.length) {list.textContent='ยังไม่มีชุดสินค้า';return;}
  rows.forEach(product=>{
    const card=document.createElement('article');card.className='catalog-admin-card';
    const title=document.createElement('strong');
    title.textContent=(product.is_active?'🟢 ':'⚪ ')+product.name+' · '+productSetAdminMoney(product.retail_price);
    const detail=document.createElement('p');
    detail.textContent='ค่าทักษะ '+productSetAdminMoney(product.skill_fee)+' · สูตร v'+product.component_version+' · '+(product.components||[]).length+' แถวส่วนประกอบ';
    const edit=productSetAdminCreateButton('แก้ไข',()=>editProductSetAdmin(product.id));
    card.append(title,detail,edit);list.appendChild(card);
  });
}

async function saveProductSetAdmin(event) {
  event.preventDefault();
  const rows=Array.from(document.querySelectorAll('#product-set-component-rows .product-set-component-row'));
  let components;
  try{components=rows.map((row,index)=>productSetBuildComponentPayload(row,index));}catch(error){productSetAdminStatus('product-set-status',error.message);return;}
  const slug=document.getElementById('product-set-slug').value.trim().toLowerCase();
  const coverFile=document.getElementById('product-set-cover-file')?.files?.[0]||null;
  const galleryFiles=Array.from(document.getElementById('product-set-gallery-files')?.files||[]);
  if(productSetGalleryLoading||(document.getElementById('product-set-id').value&&productSetGalleryLoadFailed)){productSetAdminStatus('product-set-status','ยังโหลดภาพเดิมไม่สำเร็จ กรุณาเปิดแก้ไขเซ็ตอีกครั้งก่อนบันทึก เพื่อป้องกันภาพเดิมสูญหาย');return;}
  if(productSetPendingGalleryUrls.length+galleryFiles.length>20){productSetAdminStatus('product-set-status','เซ็ตหนึ่งชุดมีภาพเพิ่มเติมได้ไม่เกิน 20 ภาพ');return;}
  try{productSetValidateImages([...(coverFile?[coverFile]:[]),...galleryFiles]);}catch(error){productSetAdminStatus('product-set-status',error.message);return;}
  const submit=event.submitter;if(submit)submit.disabled=true;
  productSetAdminStatus('product-set-status','กำลังอัปโหลดภาพและบันทึกเซ็ต...');
  try{
    let imageUrl=document.getElementById('product-set-image').value.trim()||null;
    if(coverFile)imageUrl=await productSetUploadImage(coverFile,slug,'cover');
    const payload={id:document.getElementById('product-set-id').value||null,name:document.getElementById('product-set-name').value.trim(),slug,description:document.getElementById('product-set-description').value.trim(),image_url:imageUrl,skill_fee:Number(document.getElementById('product-set-skill-fee').value),assembly_standard_minutes:Number(document.getElementById('product-set-assembly-minutes').value),assembly_stage_name:document.getElementById('product-set-assembly-stage').value.trim(),is_active:document.getElementById('product-set-active').checked,display_order:Number(document.getElementById('product-set-order').value||0),components};
    const {data,error}=await supabaseClient.rpc('save_product_set',{p_payload:payload});if(error)throw error;
    const setId=data?.id||data;if(!setId)throw new Error('ไม่พบรหัสเซ็ตหลังบันทึก');
    const urls=[...productSetPendingGalleryUrls];for(let i=0;i<galleryFiles.length;i++)urls.push(await productSetUploadImage(galleryFiles[i],slug,'gallery',i));
    const {error:galleryError}=await supabaseClient.rpc('save_product_set_image_gallery',{p_set_id:setId,p_image_gallery:urls});if(galleryError)throw galleryError;
    resetProductSetForm();await loadProductSetAdminCatalog();productSetAdminStatus('product-set-status','บันทึกเซ็ตและรูปภาพเรียบร้อย');
  }catch(error){console.error('SAVE PRODUCT SET:',error);productSetAdminStatus('product-set-status','บันทึกไม่สำเร็จ: '+(error.message||'เกิดข้อผิดพลาด'));}
  finally{if(submit)submit.disabled=false;}
}
/* ===== END PRODUCT SET + CRAFTED PRODUCT ADMIN ===== */


// ===== PUBLIC CRAFTED PRODUCT + PRODUCT SET STOREFRONT =====
let storefrontProductCatalog = { crafted_products: [], product_sets: [] };
let storefrontProductCatalogLoaded = false;
const CRAFTED_PRODUCT_STORE_CHECKOUT_ENABLED = false;
const PRODUCT_SET_STORE_CHECKOUT_ENABLED = false;

function escapeStorefrontHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[character]);
}

function safeStorefrontImageUrl(value) {
  const raw = String(value || '').trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(raw)) return raw;
  if (/^images\/[a-z0-9_./-]+$/i.test(raw)) return raw;
  return 'images/LOGO_ravvee1997_white.jpg';
}

function storefrontMoney(value) {
  return Math.max(0, Number(value) || 0).toLocaleString('th-TH');
}

function renderCraftedProductStorefrontCard(product) {
  const id = escapeStorefrontHtml(product.id);
  const image = escapeStorefrontHtml(safeStorefrontImageUrl(product.image_url));
  const name = escapeStorefrontHtml(product.name || 'สินค้าแฮนด์เมด');
  const description = escapeStorefrontHtml(product.description || '');
  return `
    <article class="handmade-product-card">
      <img src="${image}" alt="${name}" loading="lazy">
      <div class="handmade-product-card-body">
        <h3>${name}</h3>
        ${description ? `<p>${description}</p>` : ''}
        <div class="handmade-price">฿${storefrontMoney(product.retail_price)}</div>
        <button type="button" disabled aria-disabled="true"
          onclick="addCraftedProductToCart('${id}')">ยังไม่เปิดรับออเดอร์</button>
      </div>
    </article>`;
}

function renderProductSetStorefrontCard(product) {
  const id = escapeStorefrontHtml(product.id);
  const image = escapeStorefrontHtml(safeStorefrontImageUrl(product.image_url));
  const name = escapeStorefrontHtml(product.name || 'ชุดสินค้า');
  const description = escapeStorefrontHtml(product.description || '');
  const components = Array.isArray(product.components) ? product.components : [];
  const gallery=Array.isArray(product.image_gallery)?product.image_gallery:[];
  const galleryHtml=gallery.length?'<div class="handmade-set-gallery">'+gallery.map(url=>'<img src="'+escapeStorefrontHtml(safeStorefrontImageUrl(url))+'" alt="'+name+' ภาพเพิ่มเติม" loading="lazy">').join('')+'</div>':'';
  const componentHtml = components.map(component => {
    const label = escapeStorefrontHtml(component.product_name || 'ส่วนประกอบ');
    const size = component.size ? ' · ' + escapeStorefrontHtml(component.size) : '';
    const color = component.color ? ' · ' + escapeStorefrontHtml(component.color) : '';
    const componentImage = component.image_url
      ? '<img class="handmade-set-component-image" src="' + escapeStorefrontHtml(safeStorefrontImageUrl(component.image_url)) + '" alt="' + label + '" loading="lazy">'
      : '<span class="handmade-set-component-placeholder" aria-hidden="true">✿</span>';
    return '<div class="handmade-set-component">' + componentImage +
      '<span>' + label + size + color + ' × ' + Math.max(1,Number(component.quantity)||1) + '</span></div>';
  }).join('');
  const skillFee = Number(product.skill_fee) > 0
    ? `<p>ค่าฝีมือรวมในราคา ฿${storefrontMoney(product.skill_fee)}</p>`
    : '';
  return `
    <article class="handmade-product-card">
      <img src="${image}" alt="${name}" loading="lazy">
      ${galleryHtml}
      <div class="handmade-product-card-body">
        <h3>${name}</h3>
        ${description ? `<p>${description}</p>` : ''}
        <div class="handmade-components">${componentHtml || 'รายละเอียดส่วนประกอบจะแสดงที่นี่'}</div>
        ${skillFee}
        <div class="handmade-price">฿${storefrontMoney(product.retail_price)}</div>
        <button type="button" disabled aria-disabled="true"
          onclick="addProductSetToCart('${id}')">ยังไม่เปิดรับออเดอร์</button>
      </div>
    </article>`;
}

function renderCraftedSetStorefrontCatalog() {
  const craftedGrid = document.getElementById('craftedProductsGrid');
  const setsGrid = document.getElementById('productSetsGrid');
  const status = document.getElementById('handmadeCatalogStatus');
  if (!craftedGrid || !setsGrid) return;

  const crafted = Array.isArray(storefrontProductCatalog.crafted_products)
    ? storefrontProductCatalog.crafted_products : [];
  const sets = Array.isArray(storefrontProductCatalog.product_sets)
    ? storefrontProductCatalog.product_sets : [];

  craftedGrid.innerHTML = crafted.length
    ? crafted.map(renderCraftedProductStorefrontCard).join('')
    : '';
  setsGrid.innerHTML = sets.length
    ? sets.map(renderProductSetStorefrontCard).join('')
    : '';

  if (status) {
    const selectedFilter = document.querySelector('[data-handmade-filter].is-active')?.dataset.handmadeFilter || 'all';
    const hasVisibleItems = selectedFilter === 'sets'
      ? sets.length > 0
      : selectedFilter === 'crafted'
        ? crafted.length > 0
        : crafted.length > 0 || sets.length > 0;

    if (hasVisibleItems) {
      status.textContent = 'แสดงรายการสินค้าที่เปิดขาย';
    } else if (selectedFilter === 'sets') {
      status.textContent = 'ขณะนี้ยังไม่มีชุดสินค้าที่เปิดขาย';
    } else if (selectedFilter === 'crafted') {
      status.textContent = 'ขณะนี้ยังไม่มีสินค้าแยกชิ้นที่เปิดขาย';
    } else {
      status.textContent = 'ขณะนี้ยังไม่มีสินค้าประดิษฐ์หรือชุดสินค้าที่เปิดขาย';
    }
  }
}

async function loadCraftedSetStorefrontCatalog(force = false) {
  const status = document.getElementById('handmadeCatalogStatus');
  if (storefrontProductCatalogLoaded && !force) {
    renderCraftedSetStorefrontCatalog();
    return;
  }
  if (typeof supabaseClient === 'undefined' || !supabaseClient) {
    if (status) status.textContent = 'ระบบเชื่อมต่อสินค้าไม่พร้อมใช้งาน';
    return;
  }

  if (status) status.textContent = 'กำลังโหลดรายการสินค้า...';
  const { data, error } = await supabaseClient.rpc('get_public_product_catalog');
  if (error || !data || typeof data !== 'object') {
    console.error('PUBLIC PRODUCT CATALOG ERROR:', error);
    if (status) status.textContent = 'โหลดรายการสินค้าไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';
    storefrontProductCatalogLoaded = false;
    return;
  }

  let galleryMap=new Map();try{galleryMap=await productSetLoadGalleries();}catch(error){console.warn('PRODUCT SET GALLERY:',error);}
  storefrontProductCatalog = {
    crafted_products: Array.isArray(data.crafted_products) ? data.crafted_products : [],
    product_sets: (Array.isArray(data.product_sets) ? data.product_sets : []).map(item=>({...item,image_gallery:galleryMap.get(String(item.id))||[]}))
  };
  storefrontProductCatalogLoaded = true;
  renderCraftedSetStorefrontCatalog();
}

function addCraftedProductToCart(productId) {
  if (!CRAFTED_PRODUCT_STORE_CHECKOUT_ENABLED) {
    alert('สินค้ากลุ่มนี้ยังไม่เปิดรับออเดอร์ค่ะ');
    return;
  }
  const product = storefrontProductCatalog.crafted_products.find(item => String(item.id) === String(productId));
  if (!product || !Array.isArray(cart)) return;
  const existing = cart.find(item => item.item_type === 'crafted_product' &&
    item.product_slug === product.slug && Number(item.catalog_version) === Number(product.catalog_version));
  if (existing) {
    existing.qty = Math.min(100, Number(existing.qty || 0) + 1);
    existing.line_total = Number(existing.unit_price) * existing.qty;
  } else {
    const price = Number(product.retail_price) || 0;
    cart.push({
      item_type:'crafted_product',name:product.name,product_name:product.name,
      product_slug:product.slug,image_url:product.image_url || null,
      size:'ชิ้น',color:'',unit:'ชิ้น',qty:1,price,unit_price:price,line_total:price,
      catalog_version:Number(product.catalog_version),
      expected_catalog_version:Number(product.catalog_version)
    });
  }
  renderCart();updateTotal();updateBottomNavCartCount();
}

function addProductSetToCart(productId) {
  if (!PRODUCT_SET_STORE_CHECKOUT_ENABLED) {
    alert('ชุดสินค้ายังไม่เปิดรับออเดอร์ค่ะ');
    return;
  }
  const product = storefrontProductCatalog.product_sets.find(item => String(item.id) === String(productId));
  if (!product || !Array.isArray(cart)) return;
  const existing = cart.find(item => item.item_type === 'product_set' &&
    item.product_slug === product.slug && Number(item.component_version) === Number(product.component_version));
  if (existing) {
    existing.qty = Math.min(100, Number(existing.qty || 0) + 1);
    existing.line_total = Number(existing.unit_price) * existing.qty;
  } else {
    const price = Number(product.retail_price) || 0;
    cart.push({
      item_type:'product_set',name:product.name,product_name:product.name,
      product_slug:product.slug,image_url:product.image_url || null,
      size:'ชุดสินค้า',color:'',unit:'ชุด',qty:1,price,unit_price:price,line_total:price,
      skill_fee:Number(product.skill_fee)||0,
      component_version:Number(product.component_version),
      expected_component_version:Number(product.component_version),
      shipping_flower_count:Number(product.component_flower_count)||0,
      component_details:Array.isArray(product.components) ? product.components : []
    });
  }
  renderCart();updateTotal();updateBottomNavCartCount();
}
// ===== END PUBLIC CRAFTED PRODUCT + PRODUCT SET STOREFRONT =====
